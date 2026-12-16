// Vendor side of cart checkout: list paid orders, accept one, dispatch,
// and mark delivered. Payout is NOT on accept — it waits for courier
// (or vendor-as-courier) delivery approval. See
// docs/velte-order-tracking-settlement-plan.md.

import Order from "../../models/Order.model.js";
import { AppError } from "../../middleware/errorHandler.js";
import {
  BYOL_CONFIRMATION_WINDOW_HOURS,
  CONFIRMATION_WINDOW_HOURS,
} from "../../config/prices.js";
import { verifyPickupPin } from "../../utils/pickupPin.js";
import { initiateTransfer } from "../../services/paystack.service.js";
import { presentOrder } from "../cart/cart.controller.js";
import { notifyOwner } from "../../services/pushNotification.service.js";
import {
  assertFirmAcceptedForHandover,
  markPickedUp,
  releaseDeliveryFee,
} from "../../services/deliveryJobs.service.js";

const OPEN_STATUSES = [
  "paid",
  "accepted",
  "dispatched",
  "delivered",
  "received",
  "disputed",
  "confirmed",
];

export async function listVendorOrders(req, res, next) {
  try {
    const vendorId = req.user?.userId;
    if (!vendorId) throw new AppError("Not authenticated.", 401);

    const status = req.query.status;
    const filter = { vendorId };
    if (typeof status === "string" && OPEN_STATUSES.includes(status)) {
      filter.status = status;
    } else {
      filter.status = { $in: OPEN_STATUSES };
    }

    const orders = await Order.find(filter).sort({ createdAt: -1 }).limit(50);
    res.json({
      success: true,
      data: { orders: orders.map(presentOrder) },
    });
  } catch (err) {
    next(err);
  }
}

export async function getVendorOrder(req, res, next) {
  try {
    const vendorId = req.user?.userId;
    if (!vendorId) throw new AppError("Not authenticated.", 401);

    const order = await Order.findById(req.params.id);
    if (!order || String(order.vendorId) !== String(vendorId)) {
      throw new AppError("Order not found.", 404);
    }
    res.json({ success: true, data: { order: presentOrder(order) } });
  } catch (err) {
    next(err);
  }
}

function loadVendorOrder(req) {
  const vendorId = req.user?.userId;
  if (!vendorId) throw new AppError("Not authenticated.", 401);
  return vendorId;
}

// POST /api/vendor/orders/:id/confirm  (and /accept)
// NEW meaning: accept the order. Tracking starts. Money does not move.
// A stale client that still hits /confirm on an already-accepted order
// gets 409 with the current row rather than a second transfer.
export async function confirmVendorOrder(req, res, next) {
  try {
    const vendorId = loadVendorOrder(req);
    const order = await Order.findById(req.params.id);
    if (!order || String(order.vendorId) !== String(vendorId)) {
      throw new AppError("Order not found.", 404);
    }

    // Already past accept — including a legacy confirmed+transferred row.
    if (order.status !== "paid") {
      if (order.status === "confirmed" && order.transferReference) {
        res.json({ success: true, data: { order: presentOrder(order) } });
        return;
      }
      if (order.acceptedAt || OPEN_STATUSES.includes(order.status)) {
        throw new AppError("This order has already been accepted.", 409, {
          order: presentOrder(order),
        });
      }
      throw new AppError("Only a paid order can be accepted.", 409);
    }

    order.status = "accepted";
    order.acceptedAt = new Date();
    if (!order.settlement || order.settlement === "none") {
      order.settlement = "escrowed";
    }
    await order.save();

    notifyOwner(
      { ownerId: String(order.buyerId), ownerType: "buyer" },
      {
        title: "Vendor accepted your order",
        body: `${order.items[0]?.name ?? "Your order"} is being prepared.`,
        url: `/orders?tab=purchases`,
        tag: `order-accepted:${order._id}`,
        type: "new-order",
        metadata: { orderId: String(order._id) },
      },
    ).catch((err) => {
      console.error("[orders] buyer notify failed:", err.message);
    });

    res.json({ success: true, data: { order: presentOrder(order) } });
  } catch (err) {
    next(err);
  }
}

// A BYOL order is handed over ONLY against the buyer's pickup PIN. If the
// plain dispatch/deliver buttons still worked on it, the PIN could simply be
// skipped — and the vendor must never be able to mark delivered something
// that a courier the buyer chose is carrying.
function refuseIfByol(order) {
  if (order.byol?.courierKind) {
    throw new AppError(
      order.byol.courierKind === "self"
        ? "The buyer is collecting this order in person. Hand it over with the buyer's 6-digit pickup PIN."
        : "This order uses the buyer's own courier. Hand it over with the buyer's 6-digit pickup PIN.",
      409,
    );
  }
}

const MAX_PIN_ATTEMPTS = 5;
const PIN_LOCK_MS = 15 * 60 * 1000;

// POST /api/vendor/orders/:id/handover   { pin }
// The courier the buyer chose arrives, checks the goods, and says the PIN the
// buyer gave them. The vendor types it here. A correct PIN is the handover:
// the order goes out with the buyer's courier and the buyer's confirmation
// window starts. A wrong one counts against a short lockout.
export async function handoverVendorOrder(req, res, next) {
  try {
    const vendorId = loadVendorOrder(req);
    const order = await Order.findById(req.params.id);
    if (!order || String(order.vendorId) !== String(vendorId)) {
      throw new AppError("Order not found.", 404);
    }
    if (!order.byol?.courierKind) {
      throw new AppError("This order isn't using the buyer's own courier.", 409);
    }
    if (order.status === "paid") {
      throw new AppError("Accept the order before handing it over.", 409);
    }
    if (order.status !== "accepted") {
      throw new AppError("This order has already been handed over.", 409);
    }
    // A Velte delivery company must have taken the job before it can collect.
    await assertFirmAcceptedForHandover(order);

    const now = new Date();
    if (order.pinLockedUntil && order.pinLockedUntil > now) {
      const minutes = Math.ceil((order.pinLockedUntil - now) / 60000);
      throw new AppError(
        `Too many wrong PINs. Try again in ${minutes} minute${minutes === 1 ? "" : "s"}.`,
        429,
      );
    }

    const pin = String(req.body?.pin ?? "").replace(/\D/g, "");
    if (pin.length !== 6) {
      throw new AppError("Enter the buyer's 6-digit pickup PIN.", 400);
    }

    // Every guess is counted BEFORE it is checked and counted atomically, so
    // two requests racing can't each get a free try.
    const counted = await Order.findOneAndUpdate(
      { _id: order._id, status: "accepted" },
      { $inc: { pinAttempts: 1 } },
      { new: true },
    );
    if (!counted) {
      throw new AppError("This order has already been handed over.", 409);
    }

    if (!verifyPickupPin(counted, pin)) {
      if (counted.pinAttempts >= MAX_PIN_ATTEMPTS) {
        await Order.updateOne(
          { _id: order._id },
          { $set: { pinAttempts: 0, pinLockedUntil: new Date(now.getTime() + PIN_LOCK_MS) } },
        );
        throw new AppError(
          "Too many wrong PINs. Handover is locked for 15 minutes.",
          429,
        );
      }
      const left = MAX_PIN_ATTEMPTS - counted.pinAttempts;
      // 403, not 401: the frontend treats any 401 as a dead session.
      throw new AppError(
        `That PIN isn't right. ${left} attempt${left === 1 ? "" : "s"} left.`,
        403,
      );
    }

    // Correct. Only one request can win the move out of "accepted".
    const confirmBy = new Date(
      now.getTime() + BYOL_CONFIRMATION_WINDOW_HOURS * 60 * 60 * 1000,
    );
    const handed = await Order.findOneAndUpdate(
      { _id: order._id, status: "accepted" },
      {
        $set: {
          status: "dispatched",
          dispatchedAt: now,
          courierApprovedAt: now,
          handoverVerifiedAt: now,
          confirmBy,
          pinAttempts: 0,
          pinLockedUntil: null,
          dispatch: {
            method: "courier",
            carrier: counted.byol.courierName,
            trackingCode: null,
            note:
              counted.byol.courierKind === "self"
                ? "Collected in person by the buyer (pickup PIN verified)."
                : "Handed to the buyer's own courier (pickup PIN verified).",
            photoUrls: [],
          },
        },
      },
      { new: true },
    );
    if (!handed) {
      throw new AppError("This order has already been handed over.", 409);
    }

    // The firm's job moves to "picked up" on the vendor's PIN check — the
    // strongest proof there is that the goods are now in its hands.
    await markPickedUp(handed).catch((err) => {
      console.error("[orders] couldn't mark the delivery picked up:", err.message);
    });

    notifyOwner(
      { ownerId: String(handed.buyerId), ownerType: "buyer" },
      {
        title:
          handed.byol.courierKind === "self"
            ? "Order handed over to you"
            : "Your courier collected your order",
        body:
          handed.byol.courierKind === "self"
            ? `${handed.items[0]?.name ?? "Your order"} was handed to you. Confirm receipt once you have checked it.`
            : `${handed.items[0]?.name ?? "Your order"} was handed to ${handed.byol.courierName}. Confirm receipt once it arrives.`,
        url: `/orders?tab=purchases`,
        tag: `order-handover:${handed._id}`,
        type: "new-order",
        metadata: { orderId: String(handed._id) },
      },
    ).catch((err) => {
      console.error("[orders] buyer notify failed:", err.message);
    });

    res.json({ success: true, data: { order: presentOrder(handed) } });
  } catch (err) {
    next(err);
  }
}

export async function dispatchVendorOrder(req, res, next) {
  try {
    const vendorId = loadVendorOrder(req);
    const order = await Order.findById(req.params.id);
    if (!order || String(order.vendorId) !== String(vendorId)) {
      throw new AppError("Order not found.", 404);
    }
    refuseIfByol(order);
    if (order.status !== "accepted") {
      throw new AppError("Accept the order before dispatching it.", 409);
    }

    const method = req.body?.method === "courier" ? "courier" : "self";
    order.status = "dispatched";
    order.dispatchedAt = new Date();
    order.dispatch = {
      method,
      carrier: typeof req.body?.carrier === "string" ? req.body.carrier : null,
      trackingCode:
        typeof req.body?.trackingCode === "string" ? req.body.trackingCode : null,
      note: typeof req.body?.note === "string" ? req.body.note : null,
      photoUrls: Array.isArray(req.body?.photoUrls) ? req.body.photoUrls : [],
    };
    await order.save();

    notifyOwner(
      { ownerId: String(order.buyerId), ownerType: "buyer" },
      {
        title: "Your order is on the way",
        body: `${order.items[0]?.name ?? "Your order"} has been dispatched.`,
        url: `/orders?tab=purchases`,
        tag: `order-dispatched:${order._id}`,
        type: "new-order",
        metadata: { orderId: String(order._id) },
      },
    ).catch((err) => {
      console.error("[orders] buyer notify failed:", err.message);
    });

    res.json({ success: true, data: { order: presentOrder(order) } });
  } catch (err) {
    next(err);
  }
}

export async function deliverVendorOrder(req, res, next) {
  try {
    const vendorId = loadVendorOrder(req);
    const order = await Order.findById(req.params.id);
    if (!order || String(order.vendorId) !== String(vendorId)) {
      throw new AppError("Order not found.", 404);
    }
    refuseIfByol(order);
    if (order.status !== "dispatched" && order.status !== "accepted") {
      throw new AppError("This order is not out for delivery.", 409);
    }

    // Self-as-courier shortcut: accepted → handed over in one tap.
    if (order.status === "accepted") {
      order.dispatchedAt = order.dispatchedAt ?? new Date();
      order.dispatch = {
        method: "self",
        carrier: null,
        trackingCode: null,
        note: typeof req.body?.note === "string" ? req.body.note : null,
        photoUrls: Array.isArray(req.body?.photoUrls) ? req.body.photoUrls : [],
      };
    }

    order.status = "delivered";
    order.deliveredAt = new Date();
    order.courierApprovedAt = new Date();
    order.confirmBy = new Date(
      order.deliveredAt.getTime() + CONFIRMATION_WINDOW_HOURS * 60 * 60 * 1000,
    );
    await order.save();

    notifyOwner(
      { ownerId: String(order.buyerId), ownerType: "buyer" },
      {
        title: "Your order was delivered",
        body: `${order.items[0]?.name ?? "Your order"} was delivered. Confirm receipt within ${CONFIRMATION_WINDOW_HOURS} hours, or raise a dispute. If you do neither, the payout releases.`,
        url: `/orders?tab=purchases`,
        tag: `order-delivered:${order._id}`,
        type: "new-order",
        metadata: { orderId: String(order._id) },
      },
    ).catch((err) => {
      console.error("[orders] buyer notify failed:", err.message);
    });

    res.json({ success: true, data: { order: presentOrder(order) } });
  } catch (err) {
    next(err);
  }
}

/** Pay the vendor. Only after accept + courier approval, and only while
 *  still escrowed. Buyer confirm never calls this. */
export async function releaseFunds(order) {
  if (!order.acceptedAt || !order.courierApprovedAt) return order;
  // The delivery company, if there is one, is paid the moment the escrow
  // lets go — independent of whether the vendor's own transfer then succeeds.
  // It never throws: the vendor's payout below must not depend on it.
  await releaseDeliveryFee(order).catch((err) => {
    console.error(`[orders] delivery fee release failed for ${order._id}:`, err.message);
  });
  if (order.settlement !== "escrowed") return order;
  if (!order.payoutRecipientCode) {
    order.settlement = "failed";
    await order.save();
    console.error(`[orders] DISPUTE-ready: no payout recipient on ${order._id}`);
    return order;
  }

  const transferReference = `vpay_${order._id}`;
  try {
    const transfer = await initiateTransfer({
      recipientCode: order.payoutRecipientCode,
      amountNaira: order.subtotalKobo / 100,
      reason: `Velte order ${order._id}`,
      reference: transferReference,
    });
    order.settlement = transfer?.status === "otp" ? "failed" : "releasing";
    order.transferReference = transferReference;
    order.transferCode = transfer?.transferCode ?? null;
    if (transfer?.status === "otp") {
      console.error(`[orders] transfer OTP required for ${order._id}`);
    }
    await order.save();
  } catch (err) {
    order.settlement = "failed";
    await order.save();
    throw new AppError(
      err instanceof Error
        ? err.message
        : "Couldn't send the payout. Try again in a moment.",
      502,
    );
  }
  return order;
}
