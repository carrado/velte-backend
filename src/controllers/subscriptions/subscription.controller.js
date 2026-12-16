// src/controllers/subscription/subscription.controller.js
//
// Subscription tiers/billing are retired (Velte Connect pivots monetization to
// pay-per-lead via the Vendor Wallet — see docs/velte-connect-teardown-plan.md
// Bucket A9/D5). This file now only keeps the Paystack webhook endpoint alive,
// since its URL is registered with Paystack and can't just disappear — the
// order-vs-subscription discrimination it used to do is gone, replaced with
// wallet top-up crediting (the only Paystack event source left in the app).

import { AppError } from "../../middleware/errorHandler.js";
import { validateWebhookSignature } from "../../services/paystack.service.js";
import { creditWalletFromCharge } from "../wallet/wallet.controller.js";
import { creditFromCharge } from "../credits/credits.controller.js";
import { fulfillCartCharge } from "../cart/cart.controller.js";
import Order from "../../models/Order.model.js";
import { activateFromCharge } from "./platformSubscription.controller.js";

// ── POST /subscription/webhook ────────────────────────────────────────────────

export async function handleWebhook(req, res, next) {
  try {
    const signature = req.headers["x-paystack-signature"];

    if (!signature) {
      throw new AppError("Missing webhook signature.", 401);
    }

    const rawBody = req.body;
    const isValid = validateWebhookSignature(rawBody, signature);

    if (!isValid) {
      throw new AppError("Invalid webhook signature.", 401);
    }

    const event = JSON.parse(rawBody.toString());

    // Ack immediately — a webhook handler must not 500 Paystack into an
    // endless retry loop while we do DB work.
    res.status(200).json({ received: true });

    await processWebhookEvent(event);
  } catch (err) {
    next(err);
  }
}

async function processWebhookEvent(event) {
  const { event: eventType, data } = event;

  switch (eventType) {
    case "charge.success": {
      // Buyer PLANS are retired (2026-08-31) and nothing can open one any
      // more — the checkout route, the price table and the grant code are
      // all deleted. This branch stays as a TRAP rather than being removed
      // with them: a plan transaction opened just before the deploy can
      // still be paid after it, and without this it would fall through to
      // the wallet handler and either credit the wrong ledger or be logged
      // as unattributable and quietly lost. Refunding one real payment by
      // hand is fine; not knowing it happened is not.
      if (data.metadata?.type === "buyer_plan") {
        console.error(
          `[webhook] payment for the RETIRED buyer plan — refund by hand: ref ${data.reference}, ${data.amount} kobo, owner ${data.metadata?.ownerId ?? data.metadata?.buyerId ?? "unknown"} (${data.metadata?.ownerType ?? "buyer"})`,
        );
        break;
      }
      // Credit top-ups (2026-08-31), checked before the wallet handler for
      // the same reason: they carry their own metadata type, and falling
      // through would log a payment a buyer already made as unattributable
      // and silently drop it. The reference travels into the grant code, so
      // Paystack's routine retries are no-ops rather than double credits.
      if (data.metadata?.type === "credit_topup") {
        await creditFromCharge({
          ...data.metadata,
          reference: data.reference,
        });
        break;
      }
      if (data.metadata?.type === "platform_subscription") {
        await activateFromCharge(data);
        break;
      }
      if (data.metadata?.type === "cart_checkout") {
        await fulfillCartCharge(data);
        break;
      }
      if (data.metadata?.type === "gig_escrow") {
        const { markGigFunded } = await import("../../services/gigEscrow.service.js");
        await markGigFunded(data);
        break;
      }
      // Wallet top-ups are the only remaining untyped charge.success source —
      // card top-up (our metadata) or a DVA bank-transfer credit (no metadata,
      // identified by customer_code instead). creditWalletFromCharge branches
      // on which shape it is.
      await creditWalletFromCharge(data);
      break;
    }

    case "transfer.success":
    case "transfer.failed":
    case "transfer.reversed": {
      const reference = data.reference;
      // A logistics firm's delivery fee — its own transfer, its own reference.
      if (typeof reference === "string" && reference.startsWith("dpay_")) {
        const { applyTransferEvent } = await import("../../services/deliveryJobs.service.js");
        await applyTransferEvent(reference, eventType);
        break;
      }
      if (typeof reference === "string" && reference.startsWith("gigpay_")) {
        const { applyGigTransferEvent } = await import("../../services/gigEscrow.service.js");
        await applyGigTransferEvent(reference, eventType);
        break;
      }
      if (typeof reference !== "string" || !reference.startsWith("vpay_")) {
        break;
      }
      const order = await Order.findOne({
        $or: [{ transferReference: reference }, { _id: reference.slice(5) }],
      });
      if (!order) break;
      if (eventType === "transfer.success") {
        order.settlement = "released";
        order.releasedAt = new Date();
      } else {
        order.settlement = "failed";
      }
      await order.save();
      break;
    }

    default:
      console.log(`[webhook] unhandled Paystack event: ${eventType}`);
  }
}
