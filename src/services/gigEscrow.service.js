// Gig bounty escrow.
//
// The vendor pays the listed bounty (plus Paystack's collection fee) when
// the gig is posted. The money sits in Velte's Paystack balance. When the
// vendor approves the work, it is transferred to the buyer's bank account.
// An open gig that nobody has been assigned can be cancelled, and that
// charge is refunded.
//
// The lead wallet is not involved. That balance includes credits and
// bonuses, and a transfer has to be cash Velte actually holds.

import Gig from "../models/Gig.model.js";
import GigApplication from "../models/GigApplication.model.js";
import Buyer from "../models/Buyer.model.js";
import { AppError } from "../middleware/errorHandler.js";
import { grossUpPaystack } from "../utils/commission.js";
import {
  initializeTransaction,
  initiateTransfer,
  refundTransaction,
  verifyTransaction,
} from "./paystack.service.js";

export function quoteGigBounty(rewardKobo) {
  const quote = grossUpPaystack(Number(rewardKobo) / 100);
  return {
    rewardKobo: quote.bounty * 100,
    paystackFeeKobo: quote.paystackFee * 100,
    totalKobo: quote.total * 100,
  };
}

function frontendBase() {
  return (process.env.FRONTEND_URL || "").replace(/\/+$/, "");
}

/**
 * Open a Paystack charge for an unfunded gig. Replaces the charge reference
 * so a vendor who abandoned the first checkout can start a new one.
 */
export async function startGigFunding(gig, email) {
  if (!email) {
    throw new AppError("Your account needs an email before you can fund a gig.", 400);
  }
  const quote = quoteGigBounty(gig.rewardKobo);
  if (!(quote.totalKobo > 0)) {
    throw new AppError("Please specify a valid reward amount.", 400);
  }

  const reference = `gigfund_${gig._id}_${Date.now()}`;
  gig.escrow = {
    ...(gig.escrow?.toObject?.() ?? gig.escrow ?? {}),
    status: "unfunded",
    amountKobo: quote.rewardKobo,
    chargedKobo: quote.totalKobo,
    chargeReference: reference,
    fundedAt: null,
  };
  gig.status = "unfunded";
  await gig.save();

  let result;
  try {
    result = await initializeTransaction({
      email,
      amount: quote.totalKobo / 100,
      reference,
      callbackUrl: `${frontendBase()}/gigs-jobs?gig=funded`,
      metadata: {
        type: "gig_escrow",
        gigId: String(gig._id),
        vendorId: String(gig.vendorId),
      },
      channels: ["card", "bank", "bank_transfer", "ussd"],
    });
  } catch (err) {
    throw new AppError(
      err instanceof Error ? err.message : "Couldn't start the payment.",
      502,
    );
  }

  const authorizationUrl = result?.authorization_url;
  if (!authorizationUrl) {
    throw new AppError("Couldn't start the payment. Please try again.", 502);
  }

  return {
    authorizationUrl,
    reference,
    ...quote,
  };
}

/**
 * Confirm a charge from Paystack's verify API. The webhook is the normal
 * path; this is the same publish step for the return from checkout, where
 * the webhook may not have arrived yet.
 */
export async function confirmGigFunding(gig) {
  if (gig.escrow?.status === "funded" || gig.status === "open") {
    return { status: "open" };
  }
  if (gig.status !== "unfunded" || !gig.escrow?.chargeReference) {
    throw new AppError("This gig has no payment to confirm.", 400);
  }

  let transaction;
  try {
    transaction = await verifyTransaction(gig.escrow.chargeReference);
  } catch (err) {
    throw new AppError(
      err instanceof Error ? err.message : "Couldn't confirm the payment.",
      502,
    );
  }
  if (transaction?.status !== "success") {
    throw new AppError(
      `Payment ${transaction?.status || "incomplete"}.`,
      402,
    );
  }

  await markGigFunded({
    reference: transaction.reference || gig.escrow.chargeReference,
    amount: transaction.amount,
    metadata: transaction.metadata,
  });

  const fresh = await Gig.findById(gig._id).select("status escrow.status");
  if (fresh?.status !== "open" || fresh?.escrow?.status !== "funded") {
    throw new AppError(
      "The payment did not match this gig, so it is still unpublished.",
      409,
    );
  }
  return { status: "open" };
}

/** Webhook: charge.success for a gig bounty. Idempotent. Never throws. */
export async function markGigFunded(data) {
  try {
    const reference = data?.reference;
    const gigId = data?.metadata?.gigId;
    const gig = reference
      ? await Gig.findOne({ "escrow.chargeReference": reference })
      : null;
    const found = gig || (gigId ? await Gig.findById(gigId) : null);
    if (!found) {
      console.error(`[gigs] charge.success for unknown gig reference ${reference}`);
      return;
    }
    if (found.escrow?.status === "funded" || found.status === "open") return;
    if (found.status !== "unfunded") return;
    if (Number(data.amount) !== Number(found.escrow?.chargedKobo)) {
      console.error(
        `[gigs] amount mismatch on ${reference}: paystack ${data.amount} vs gig ${found.escrow?.chargedKobo}`,
      );
      return;
    }
    found.escrow.status = "funded";
    found.escrow.fundedAt = new Date();
    found.status = "open";
    await found.save();
  } catch (err) {
    console.error("[gigs] markGigFunded failed:", err.message);
  }
}

/**
 * Send the held bounty to the assigned buyer's bank account.
 * Safe to call more than once. A missing account leaves the money held.
 */
export async function releaseGigPayout(gig) {
  if (!gig?.escrow) return { state: "unfunded" };
  if (gig.escrow.status === "released" || gig.escrow.status === "releasing") {
    return { state: gig.escrow.status };
  }
  if (gig.escrow.status !== "funded" && gig.escrow.status !== "failed") {
    return { state: gig.escrow.status || "unfunded" };
  }

  const application = await GigApplication.findOne({
    gigId: gig._id,
    status: "completed",
  });
  if (!application) return { state: "no_approval" };

  const buyer = await Buyer.findById(application.buyerId).select("+payout");
  const recipientCode = buyer?.payout?.recipientCode;
  if (!recipientCode) return { state: "no_account" };

  const reference =
    gig.escrow.status === "failed"
      ? `gigpay_${gig._id}_${Date.now()}`
      : gig.escrow.transferReference || `gigpay_${gig._id}`;

  try {
    const transfer = await initiateTransfer({
      recipientCode,
      amountNaira: gig.rewardKobo / 100,
      reason: `Velte gig ${gig.title}`.slice(0, 100),
      reference,
    });
    gig.escrow.transferReference = reference;
    gig.escrow.transferCode = transfer?.transferCode ?? null;
    gig.escrow.status = transfer?.status === "failed" || transfer?.status === "otp"
      ? "failed"
      : "releasing";
    await gig.save();
    if (gig.escrow.status === "failed") return { state: "failed" };
    return { state: "releasing" };
  } catch (err) {
    gig.escrow.status = "failed";
    gig.escrow.transferReference = reference;
    await gig.save();
    console.error(`[gigs] transfer failed for ${gig._id}:`, err.message);
    return { state: "failed" };
  }
}

/** After a buyer saves a bank account, send any bounty that was waiting on it. */
export async function releaseHeldPayoutsForBuyer(buyerId) {
  const gigs = await Gig.find({
    assignedBuyerId: buyerId,
    status: "completed",
    "escrow.status": { $in: ["funded", "failed"] },
  });
  for (const gig of gigs) {
    await releaseGigPayout(gig);
  }
}

/** Webhook: transfer.success / failed / reversed for a gigpay_ reference. */
export async function applyGigTransferEvent(reference, eventType) {
  const gig = await Gig.findOne({ "escrow.transferReference": reference });
  if (!gig) return;
  if (eventType === "transfer.success") {
    if (gig.escrow.status === "released") return;
    gig.escrow.status = "released";
    gig.escrow.releasedAt = new Date();
    await gig.save();
    await GigApplication.updateOne(
      { gigId: gig._id, status: "completed" },
      { $set: { payoutStatus: "released", payoutKobo: gig.rewardKobo } },
    );
    return;
  }
  if (gig.escrow.status === "released") return;
  gig.escrow.status = "failed";
  await gig.save();
}

/** Refund a funded gig that is still open and unassigned. */
export async function refundOpenGig(gig) {
  if (gig.status !== "open" || gig.assignedBuyerId) {
    throw new AppError(
      "A gig can only be refunded before someone is assigned to it.",
      400,
    );
  }
  if (gig.escrow?.status !== "funded" || !gig.escrow.chargeReference) {
    throw new AppError("This gig has no payment to refund.", 400);
  }
  try {
    await refundTransaction(gig.escrow.chargeReference);
  } catch (err) {
    throw new AppError(
      err instanceof Error ? err.message : "Couldn't refund this payment.",
      502,
    );
  }
  gig.status = "cancelled";
  gig.escrow.status = "refunded";
  gig.escrow.refundedAt = new Date();
  await gig.save();
  return gig;
}
