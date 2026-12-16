import mongoose from "mongoose";
import Order from "../models/Order.model.js";
import User from "../models/Users.js";
import Store from "../models/Store.model.js";
import LogisticsFirm from "../models/LogisticsFirm.model.js";
import DeliveryJob, { ACTIVE_JOB_STATUSES } from "../models/DeliveryJob.model.js";
import { AppError } from "../middleware/errorHandler.js";
import { canonicalState } from "../utils/deliveryRules.js";
import { deliveryDistance, quoteFirm } from "../utils/deliveryPricing.js";
import {
  pickupPinFor,
  verifyDeliveryCode,
} from "../utils/pickupPin.js";
import { CONFIRMATION_WINDOW_HOURS, DELIVERY_OFFER_WINDOW_HOURS } from "../config/prices.js";
import { initiateTransfer } from "./paystack.service.js";
import { notifyOwner } from "./pushNotification.service.js";
import { sendLogisticsJobEmail } from "../helpers/logisticsEmails.js";
import { clientOrigin } from "../helpers/shortLinks.js";

// Everything about a delivery job except the HTTP layer: pricing a route
// across firms, opening a job when an order is paid, the firm's actions on it,
// the hooks the order flow calls, and paying the firm. The controllers
// (controllers/logistics/deliveryJobs.controller.js, cart.controller.js) stay
// thin over this.
//
// The money rule: a firm is paid only when the ORDER's escrow releases —
// `releaseFunds` in orders/vendorOrders.controller.js calls
// `releaseDeliveryFee` — never on the firm's own say-so. "Delivered" from the
// firm opens the buyer's confirmation window; it does not pay anyone.

const HOUR = 60 * 60 * 1000;
const MAX_CODE_ATTEMPTS = 5;
const CODE_LOCK_MS = 15 * 60 * 1000;

export const orderRef = (orderId) => `#${String(orderId).slice(-6).toUpperCase()}`;

const pushEvent = (type, note = null) => ({ type, at: new Date(), note });

// ── Quotes ───────────────────────────────────────────────────────────────────

/** Firms that are open for business: vetted, activated and not switched off. */
const OPEN_FIRM = { isActive: true, activatedAt: { $ne: null } };

function vendorStateOf(vendor) {
  return canonicalState(vendor?.state || vendor?.company?.state);
}

function toOption(firm, quote) {
  return {
    firmId: String(firm._id),
    companyName: firm.companyName,
    feeKobo: quote.feeKobo,
    distanceKm: quote.distanceKm,
    estimated: quote.estimated,
    vehicleTypes: firm.fleet?.types ?? [],
  };
}

/**
 * Every Velte firm that can carry goods from this vendor to this state, with
 * its price, cheapest first. `buyerCoords` ({lat,lng}) sharpens the distance;
 * without it the quote is flagged `estimated`.
 */
export async function quoteDeliveryOptions({ vendor, buyerState, buyerCoords, maxFeeKobo }) {
  const from = vendorStateOf(vendor);
  const to = canonicalState(buyerState);
  if (!from || !to) return { options: [], reason: !to ? "Choose where this is going." : "We can't confirm where this vendor is." };

  const distance = deliveryDistance({ vendor, vendorState: from, buyerState: to, buyerCoords });
  const firms = await LogisticsFirm.find({
    ...OPEN_FIRM,
    coverageAreas: { $elemMatch: { state: from, isActive: { $ne: false } } },
  }).select("companyName coverageAreas fleet");

  const options = [];
  for (const firm of firms) {
    const quote = quoteFirm(firm, { vendorState: from, buyerState: to, distance });
    if (!quote) continue;
    if (maxFeeKobo != null && quote.feeKobo > maxFeeKobo) continue;
    options.push(toOption(firm, quote));
  }
  options.sort((a, b) => a.feeKobo - b.feeKobo || a.companyName.localeCompare(b.companyName));
  return { options, distance };
}

/** The price of ONE firm for this route, or a 400 saying why it can't. */
export async function quoteSingleFirm({ firmId, vendor, buyerState, buyerCoords }) {
  if (!mongoose.isValidObjectId(firmId)) {
    throw new AppError("That delivery company isn't available.", 400);
  }
  const from = vendorStateOf(vendor);
  const to = canonicalState(buyerState);
  if (!to) throw new AppError("Choose the state this order is going to.", 400);
  if (!from) throw new AppError("We can't confirm where this vendor is.", 400);

  const firm = await LogisticsFirm.findOne({ _id: firmId, ...OPEN_FIRM }).select(
    "companyName coverageAreas fleet",
  );
  if (!firm) throw new AppError("That delivery company isn't available.", 400);

  const distance = deliveryDistance({ vendor, vendorState: from, buyerState: to, buyerCoords });
  const quote = quoteFirm(firm, { vendorState: from, buyerState: to, distance });
  if (!quote) {
    throw new AppError(`${firm.companyName} doesn't cover this route.`, 400, {
      code: "delivery_not_covered",
    });
  }
  return { firm, quote, from, to };
}

// ── Opening a job ────────────────────────────────────────────────────────────

/**
 * Called when an order with a Velte firm is paid. Idempotent: the unique live
 * job per order means a second call (webhook racing /verify) is a no-op.
 */
export async function createJobForOrder(order, { route } = {}) {
  const firmId = order.byol?.logisticsFirmId;
  if (!firmId) return null;

  const existing = await DeliveryJob.findOne({ orderId: order._id, active: true });
  if (existing) return existing;

  const [vendor, store, firm] = await Promise.all([
    User.findById(order.vendorId).select("name phone area state company").lean(),
    Store.findOne({ vendorId: order.vendorId }).select("name whatsapp").lean(),
    LogisticsFirm.findById(firmId).select("companyName email"),
  ]);
  if (!firm) {
    console.error(`[delivery] order ${order._id} names a missing firm ${firmId}`);
    return null;
  }

  let job;
  try {
    job = await DeliveryJob.create({
      orderId: order._id,
      firmId,
      vendorId: order.vendorId,
      buyerId: order.buyerId,
      feeKobo: order.deliveryFeeKobo,
      route: {
        fromState: vendorStateOf(vendor),
        toState: order.fulfillment?.state ?? null,
        distanceKm: order.deliveryRoute?.distanceKm ?? null,
        estimated: Boolean(order.deliveryRoute?.estimated),
        ...(route ?? {}),
      },
      pickup: {
        vendorName: order.vendorName || store?.name || vendor?.company?.name || vendor?.name || null,
        address: vendor?.company?.location ?? null,
        area: vendor?.area ?? null,
        state: vendor?.state ?? vendor?.company?.state ?? null,
        phone: store?.whatsapp || vendor?.company?.phone || vendor?.phone || null,
      },
      dropoff: {
        name: order.fulfillment?.name ?? null,
        phone: order.fulfillment?.phone ?? null,
        address: order.fulfillment?.address ?? null,
        state: order.fulfillment?.state ?? null,
      },
      items: order.items.map((i) => ({ name: i.name, quantity: i.quantity })),
      offerExpiresAt: new Date(Date.now() + DELIVERY_OFFER_WINDOW_HOURS * HOUR),
      events: [pushEvent("offered")],
    });
  } catch (err) {
    if (err?.code === 11000) return DeliveryJob.findOne({ orderId: order._id, active: true });
    throw err;
  }

  sendLogisticsJobEmail({
    to: firm.email,
    companyName: firm.companyName,
    subject: `New delivery job ${orderRef(order._id)} · ₦${Math.round(job.feeKobo / 100).toLocaleString("en-NG")}`,
    headline: "You have a new delivery job",
    lines: [
      `${job.items.length === 1 ? job.items[0].name : `${job.items.length} items`} from ${job.pickup.vendorName ?? "a Velte vendor"} (${job.pickup.state ?? "—"}) to ${job.dropoff.state ?? "—"}.`,
      `Pays ₦${Math.round(job.feeKobo / 100).toLocaleString("en-NG")}. Accept within ${DELIVERY_OFFER_WINDOW_HOURS} hours or the buyer will be asked to choose another company.`,
    ],
    ctaLabel: "Review the job",
    ctaUrl: `${clientOrigin()}/logistics/jobs/${job._id}`,
  }).catch((err) => console.error("[delivery] job email failed:", err.message));

  return job;
}

// ── Presenting a job ─────────────────────────────────────────────────────────

/**
 * A job as the firm sees it. Until the firm accepts, it sees the business and
 * the two states only — the vendor's street address and the buyer's name,
 * phone and address are released on accept, so a firm cannot browse offers
 * for contact details it has not committed to.
 */
export function presentJob(job, order) {
  const accepted = !["offered", "declined", "expired"].includes(job.status);
  const stage = {
    awaitingVendor: job.status === "accepted" && order?.status === "paid",
    readyForPickup: job.status === "accepted" && order?.status === "accepted",
  };
  const showPin =
    stage.readyForPickup && !order?.handoverVerifiedAt && order?.byol?.logisticsFirmId;

  return {
    id: String(job._id),
    orderId: String(job.orderId),
    ref: orderRef(job.orderId),
    status: job.status,
    active: job.active,
    feeKobo: job.feeKobo,
    route: {
      fromState: job.route?.fromState ?? job.pickup?.state ?? null,
      toState: job.route?.toState ?? job.dropoff?.state ?? null,
      distanceKm: job.route?.distanceKm ?? null,
      estimated: Boolean(job.route?.estimated),
    },
    items: job.items ?? [],
    pickup: {
      vendorName: job.pickup?.vendorName ?? null,
      state: job.pickup?.state ?? null,
      area: job.pickup?.area ?? null,
      address: accepted ? (job.pickup?.address ?? null) : null,
      phone: accepted ? (job.pickup?.phone ?? null) : null,
    },
    dropoff: {
      state: job.dropoff?.state ?? null,
      name: accepted ? (job.dropoff?.name ?? null) : null,
      phone: accepted ? (job.dropoff?.phone ?? null) : null,
      address: accepted ? (job.dropoff?.address ?? null) : null,
    },
    offerExpiresAt: job.offerExpiresAt ?? null,
    acceptedAt: job.acceptedAt ?? null,
    pickedUpAt: job.pickedUpAt ?? null,
    inTransitAt: job.inTransitAt ?? null,
    deliveredAt: job.deliveredAt ?? null,
    completedAt: job.completedAt ?? null,
    declinedAt: job.declinedAt ?? null,
    declineReason: job.declineReason ?? null,
    createdAt: job.createdAt,
    stage,
    // What the firm says to the vendor at the counter. Only while there is a
    // handover left to make.
    pickupPin: showPin ? pickupPinFor(order) : null,
    codeLockedUntil:
      job.codeLockedUntil && job.codeLockedUntil > new Date() ? job.codeLockedUntil : null,
    events: (job.events ?? []).map((e) => ({ type: e.type, at: e.at, note: e.note ?? null })),
    payout: {
      status: job.payout?.status ?? "pending",
      paidAt: job.payout?.paidAt ?? null,
    },
  };
}

// ── The firm's actions ───────────────────────────────────────────────────────

async function loadOwnJob(firmId, jobId) {
  if (!mongoose.isValidObjectId(jobId)) throw new AppError("Job not found.", 404);
  const job = await DeliveryJob.findById(jobId);
  if (!job || String(job.firmId) !== String(firmId)) throw new AppError("Job not found.", 404);
  return job;
}

const notifyBuyer = (order, payload) =>
  notifyOwner({ ownerId: String(order.buyerId), ownerType: "buyer" }, {
    url: "/orders?tab=purchases",
    type: "new-order",
    metadata: { orderId: String(order._id) },
    ...payload,
  }).catch((err) => console.error("[delivery] buyer notify failed:", err.message));

export async function acceptJob(firmId, jobId) {
  const job = await loadOwnJob(firmId, jobId);
  const now = new Date();
  const order = await Order.findById(job.orderId);
  if (!order || !["paid", "accepted"].includes(order.status)) {
    throw new AppError("This order is no longer waiting for a courier.", 409);
  }

  // Atomic, so a double tap or two devices cannot accept twice, and an offer
  // that has lapsed cannot be accepted by a late request.
  const accepted = await DeliveryJob.findOneAndUpdate(
    { _id: job._id, firmId, status: "offered", offerExpiresAt: { $gt: now } },
    { $set: { status: "accepted", acceptedAt: now, offerExpiresAt: null }, $push: { events: pushEvent("accepted") } },
    { new: true },
  );
  if (!accepted) {
    throw new AppError(
      job.status === "offered"
        ? "This offer has expired."
        : "This job isn't waiting for an answer any more.",
      409,
    );
  }

  notifyBuyer(order, {
    title: "A delivery company took your order",
    body: `${(await LogisticsFirm.findById(firmId).select("companyName"))?.companyName ?? "Your delivery company"} will collect ${order.items[0]?.name ?? "your order"} from the vendor.`,
    tag: `delivery-accepted:${order._id}`,
  });
  return { job: accepted, order };
}

export async function declineJob(firmId, jobId, reason) {
  const job = await loadOwnJob(firmId, jobId);
  const order = await Order.findById(job.orderId);
  const now = new Date();
  const cleanReason =
    typeof reason === "string" && reason.trim() ? reason.trim().slice(0, 200) : null;

  // A firm may back out of an offer, or of an accepted job it has not yet
  // collected — never of goods already in its hands.
  const declined = await DeliveryJob.findOneAndUpdate(
    { _id: job._id, firmId, status: { $in: ["offered", "accepted"] } },
    {
      $set: { status: "declined", active: false, declinedAt: now, declineReason: cleanReason, offerExpiresAt: null },
      $push: { events: pushEvent("declined", cleanReason) },
    },
    { new: true },
  );
  if (!declined) throw new AppError("This job can't be declined any more.", 409);

  if (order) {
    notifyBuyer(order, {
      title: "Choose another delivery company",
      body: "The company you picked couldn't take this delivery. Pick another one and your order carries on — you won't pay more.",
      tag: `delivery-declined:${order._id}`,
    });
  }
  return { job: declined, order };
}

export async function startTransit(firmId, jobId) {
  const job = await loadOwnJob(firmId, jobId);
  const now = new Date();
  const updated = await DeliveryJob.findOneAndUpdate(
    { _id: job._id, firmId, status: "picked_up" },
    { $set: { status: "in_transit", inTransitAt: now }, $push: { events: pushEvent("in_transit") } },
    { new: true },
  );
  if (!updated) throw new AppError("Collect the goods from the vendor first.", 409);
  const order = await Order.findById(job.orderId);
  if (order) {
    notifyBuyer(order, {
      title: "Your order is on the move",
      body: `${order.items[0]?.name ?? "Your order"} is on its way to you. Have your delivery code ready.`,
      tag: `delivery-transit:${order._id}`,
    });
  }
  return { job: updated, order };
}

/**
 * The firm closes the delivery by typing the buyer's 6-digit delivery code.
 * That is the proof the goods reached the person who paid; without it the
 * buyer can still confirm receipt themselves in the app.
 */
export async function completeDelivery(firmId, jobId, { code, note }) {
  const job = await loadOwnJob(firmId, jobId);
  if (!["picked_up", "in_transit"].includes(job.status)) {
    throw new AppError(
      job.status === "delivered" || job.status === "completed"
        ? "This delivery is already marked as done."
        : "Collect the goods from the vendor first.",
      409,
    );
  }
  const order = await Order.findById(job.orderId);
  if (!order || order.status !== "dispatched") {
    throw new AppError("This order isn't out for delivery.", 409);
  }

  const now = new Date();
  if (job.codeLockedUntil && job.codeLockedUntil > now) {
    const minutes = Math.ceil((job.codeLockedUntil - now) / 60000);
    throw new AppError(
      `Too many wrong codes. Try again in ${minutes} minute${minutes === 1 ? "" : "s"}.`,
      429,
    );
  }
  const typed = String(code ?? "").replace(/\D/g, "");
  if (typed.length !== 6) throw new AppError("Enter the buyer's 6-digit delivery code.", 400);

  // Count the guess before comparing it, atomically, so racing requests
  // cannot each get a free try (same guard as the pickup PIN).
  const counted = await DeliveryJob.findOneAndUpdate(
    { _id: job._id, status: { $in: ["picked_up", "in_transit"] } },
    { $inc: { codeAttempts: 1 } },
    { new: true },
  );
  if (!counted) throw new AppError("This delivery is already marked as done.", 409);

  if (!verifyDeliveryCode(order, typed)) {
    if (counted.codeAttempts >= MAX_CODE_ATTEMPTS) {
      await DeliveryJob.updateOne(
        { _id: job._id },
        { $set: { codeAttempts: 0, codeLockedUntil: new Date(now.getTime() + CODE_LOCK_MS) } },
      );
      throw new AppError("Too many wrong codes. Delivery is locked for 15 minutes.", 429);
    }
    const left = MAX_CODE_ATTEMPTS - counted.codeAttempts;
    // 403, not 401: the frontend treats any 401 as a dead session.
    throw new AppError(`That code isn't right. ${left} attempt${left === 1 ? "" : "s"} left.`, 403);
  }

  const delivered = await DeliveryJob.findOneAndUpdate(
    { _id: job._id, status: { $in: ["picked_up", "in_transit"] } },
    {
      $set: {
        status: "delivered",
        deliveredAt: now,
        codeAttempts: 0,
        codeLockedUntil: null,
        deliveryNote: typeof note === "string" && note.trim() ? note.trim().slice(0, 300) : null,
      },
      $push: { events: pushEvent("delivered") },
    },
    { new: true },
  );
  if (!delivered) throw new AppError("This delivery is already marked as done.", 409);

  // The order moves to "delivered" and the buyer's confirmation window opens;
  // silence releases the money when it closes (jobs/orderRelease.job.js).
  const moved = await Order.findOneAndUpdate(
    { _id: order._id, status: "dispatched" },
    {
      $set: {
        status: "delivered",
        deliveredAt: now,
        confirmBy: new Date(now.getTime() + CONFIRMATION_WINDOW_HOURS * HOUR),
      },
    },
    { new: true },
  );

  notifyBuyer(order, {
    title: "Your order was delivered",
    body: `${order.items[0]?.name ?? "Your order"} was delivered. Confirm receipt within ${CONFIRMATION_WINDOW_HOURS} hours, or raise a dispute. If you do neither, the payout releases.`,
    tag: `delivery-done:${order._id}`,
  });
  return { job: delivered, order: moved ?? order };
}

// ── Hooks the order flow calls ───────────────────────────────────────────────

/** The vendor verified the PIN: the firm now has the goods. */
export async function markPickedUp(order) {
  if (!order.byol?.logisticsFirmId) return;
  const now = new Date();
  await DeliveryJob.findOneAndUpdate(
    { orderId: order._id, active: true, status: "accepted" },
    { $set: { status: "picked_up", pickedUpAt: now }, $push: { events: pushEvent("picked_up") } },
  );
}

/** Throws unless the firm on this order has said it will carry it. */
export async function assertFirmAcceptedForHandover(order) {
  if (!order.byol?.logisticsFirmId) return;
  const job = await DeliveryJob.findOne({ orderId: order._id, active: true }).select("status");
  if (!job || job.status !== "accepted") {
    throw new AppError(
      job?.status === "offered"
        ? "The delivery company hasn't accepted this job yet."
        : "No delivery company is assigned to this order right now.",
      409,
    );
  }
}

// ── Paying the firm ──────────────────────────────────────────────────────────

/**
 * Called from `releaseFunds` — the moment the order's escrow lets go. Marks
 * the job complete and sends the firm its fee. Safe to call repeatedly: the
 * claim below only succeeds once per job.
 */
export async function releaseDeliveryFee(order) {
  if (!order.byol?.logisticsFirmId) return;

  const job = await DeliveryJob.findOne({
    orderId: order._id,
    status: { $in: ["picked_up", "in_transit", "delivered", "completed"] },
  }).sort({ createdAt: -1 });
  if (!job) return;

  if (job.status !== "completed") {
    job.status = "completed";
    job.active = false;
    job.completedAt = new Date();
    job.events.push(pushEvent("completed"));
    await job.save();
  }
  await payOutJob(job._id);
}

/** Sends one job's fee to its firm, or parks it until the firm adds a bank account. */
export async function payOutJob(jobId) {
  const job = await DeliveryJob.findById(jobId);
  if (!job || job.status !== "completed") return;
  if (!["pending", "awaiting_account", "failed"].includes(job.payout?.status ?? "pending")) return;

  // A firm that quoted nothing has nothing to be paid.
  if (!(job.feeKobo > 0)) {
    await DeliveryJob.updateOne(
      { _id: job._id },
      { $set: { "payout.status": "paid", "payout.paidAt": new Date() } },
    );
    return;
  }

  const firm = await LogisticsFirm.findById(job.firmId).select("+payout companyName");
  const recipientCode = firm?.payout?.recipientCode;
  if (!recipientCode) {
    await DeliveryJob.updateOne({ _id: job._id }, { $set: { "payout.status": "awaiting_account" } });
    return;
  }

  // Claim first, so two sweeps cannot both send it.
  const reference = `dpay_${job._id}`;
  const claimed = await DeliveryJob.findOneAndUpdate(
    { _id: job._id, "payout.status": { $in: ["pending", "awaiting_account", "failed"] } },
    { $set: { "payout.status": "releasing", "payout.reference": reference, "payout.recipientCode": recipientCode } },
    { new: true },
  );
  if (!claimed) return;

  try {
    const transfer = await initiateTransfer({
      recipientCode,
      amountNaira: job.feeKobo / 100,
      reason: `Velte delivery ${orderRef(job.orderId)}`,
      reference,
    });
    const failed = transfer?.status === "otp" || transfer?.status === "failed";
    if (transfer?.status === "otp") console.error(`[delivery] transfer OTP required for job ${job._id}`);
    await DeliveryJob.updateOne(
      { _id: job._id },
      {
        $set: {
          "payout.status": failed ? "failed" : transfer?.status === "success" ? "paid" : "releasing",
          "payout.transferCode": transfer?.transferCode ?? null,
          ...(transfer?.status === "success" ? { "payout.paidAt": new Date() } : {}),
        },
      },
    );
  } catch (err) {
    await DeliveryJob.updateOne({ _id: job._id }, { $set: { "payout.status": "failed" } });
    console.error(`[delivery] payout failed for job ${job._id}:`, err.message);
  }
}

/** A firm just saved a bank account: pay everything that was waiting for one. */
export async function settlePendingPayouts(firmId) {
  const waiting = await DeliveryJob.find({
    firmId,
    status: "completed",
    "payout.status": { $in: ["awaiting_account", "failed"] },
  }).select("_id");
  for (const { _id } of waiting) await payOutJob(_id);
}

/** Paystack's transfer webhook for a `dpay_` reference. */
export async function applyTransferEvent(reference, eventType) {
  const job = await DeliveryJob.findOne({ "payout.reference": reference });
  if (!job) return;
  if (eventType === "transfer.success") {
    job.payout.status = "paid";
    job.payout.paidAt = new Date();
  } else {
    job.payout.status = "failed";
  }
  await job.save();
}

// ── Lapsed offers ────────────────────────────────────────────────────────────

export async function expireStaleOffers() {
  const now = new Date();
  const stale = await DeliveryJob.find({ status: "offered", offerExpiresAt: { $lte: now } });
  for (const job of stale) {
    const expired = await DeliveryJob.findOneAndUpdate(
      { _id: job._id, status: "offered" },
      { $set: { status: "expired", active: false, offerExpiresAt: null }, $push: { events: pushEvent("expired") } },
      { new: true },
    );
    if (!expired) continue;
    const order = await Order.findById(job.orderId);
    if (order) {
      notifyBuyer(order, {
        title: "Choose another delivery company",
        body: "The company you picked didn't answer in time. Pick another one and your order carries on — you won't pay more.",
        tag: `delivery-expired:${order._id}`,
      });
    }
  }
  return stale.length;
}

// ── Reassigning ──────────────────────────────────────────────────────────────

/**
 * The buyer picks another firm after the first declined or lapsed. Allowed
 * only while nothing has been handed over, and only to a firm whose own price
 * for the same journey is no more than what the buyer already paid — so the
 * order total never has to change. The firm is paid the fee on the receipt.
 */
export async function reassignableOptions(order) {
  assertReassignable(order);
  const last = await DeliveryJob.findOne({ orderId: order._id }).sort({ createdAt: -1 });
  const vendor = await User.findById(order.vendorId).select("state company geo").lean();
  const from = vendorStateOf(vendor);
  const to = canonicalState(order.fulfillment?.state);
  if (!from || !to) return { options: [], last };

  const distance = {
    km: last?.route?.distanceKm ?? null,
    estimated: Boolean(last?.route?.estimated),
  };
  const firms = await LogisticsFirm.find({
    ...OPEN_FIRM,
    _id: { $ne: last?.firmId },
    coverageAreas: { $elemMatch: { state: from, isActive: { $ne: false } } },
  }).select("companyName coverageAreas fleet");

  const options = [];
  for (const firm of firms) {
    const quote = quoteFirm(firm, { vendorState: from, buyerState: to, distance });
    if (quote && quote.feeKobo <= order.deliveryFeeKobo) options.push(toOption(firm, quote));
  }
  options.sort((a, b) => a.feeKobo - b.feeKobo);
  return { options, last };
}

function assertReassignable(order) {
  if (!order.byol?.logisticsFirmId) {
    throw new AppError("This order isn't using a Velte delivery company.", 409);
  }
  if (!["paid", "accepted"].includes(order.status) || order.handoverVerifiedAt) {
    throw new AppError("This order has already been handed over.", 409);
  }
}

export async function reassignDelivery(order, firmId) {
  assertReassignable(order);
  const live = await DeliveryJob.exists({ orderId: order._id, active: true });
  if (live) throw new AppError("A delivery company is already handling this order.", 409);

  const { options, last } = await reassignableOptions(order);
  if (!options.some((o) => o.firmId === String(firmId))) {
    throw new AppError("That company can't take this delivery for what you've paid.", 400);
  }

  const swapped = await Order.findOneAndUpdate(
    { _id: order._id, "byol.logisticsFirmId": order.byol.logisticsFirmId },
    { $set: { "byol.logisticsFirmId": firmId } },
    { new: true },
  );
  if (!swapped) throw new AppError("This order changed. Refresh and try again.", 409);

  const firm = await LogisticsFirm.findById(firmId).select("companyName");
  swapped.byol.courierName = firm?.companyName ?? swapped.byol.courierName;
  await swapped.save();

  await createJobForOrder(swapped, {
    route: last?.route
      ? {
          fromState: last.route.fromState,
          toState: last.route.toState,
          distanceKm: last.route.distanceKm,
          estimated: last.route.estimated,
        }
      : undefined,
  });
  return swapped;
}

export const isActiveStatus = (status) => ACTIVE_JOB_STATUSES.includes(status);
