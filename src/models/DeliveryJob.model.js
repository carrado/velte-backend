import mongoose from "mongoose";

// One delivery a logistics firm has been asked to do for a paid cart order.
//
// The buyer picks a firm at checkout and pays that firm's quote as part of the
// order, so a job is DIRECTED at one firm — it is not an open board. The firm
// accepts or declines; a declined or lapsed job leaves the order waiting for
// the buyer to choose another firm (cart.controller.js reassignDelivery), and
// the old job is kept as history. Hence an order can have several jobs but at
// most one ACTIVE one (the partial unique index below).
//
// The firm's money (`feeKobo`) is held in escrow with the rest of the order
// and paid out only when the order's own release fires — see
// services/deliveryJobs.service.js `releaseDeliveryFee`.
//
// Amounts are kobo.

export const JOB_STATUSES = [
  "offered", //     waiting for the firm to accept
  "accepted", //    firm will do it; heading to / waiting at the vendor
  "picked_up", //   vendor handed the goods over (their PIN check)
  "in_transit", //  firm is on the way to the buyer
  "delivered", //   firm entered the buyer's delivery code
  "completed", //   buyer confirmed (or the confirmation window closed): payout released
  "declined", //    firm said no
  "expired", //     firm never answered
  "cancelled", //   order cancelled / refunded around it
];

/** Statuses that still need someone to act, or are in flight. */
export const ACTIVE_JOB_STATUSES = [
  "offered",
  "accepted",
  "picked_up",
  "in_transit",
  "delivered",
];

export const PAYOUT_STATUSES = [
  "pending", //          not yet releasable (order still in escrow)
  "awaiting_account", // releasable, but the firm has no bank account on file
  "releasing", //        transfer sent, waiting for Paystack
  "paid",
  "failed",
  "withheld", //         order refunded or disputed against the firm
];

const eventSchema = new mongoose.Schema(
  {
    type: { type: String, required: true },
    at: { type: Date, default: Date.now },
    note: { type: String, default: null, maxlength: 300 },
  },
  { _id: false },
);

const deliveryJobSchema = new mongoose.Schema(
  {
    orderId: { type: mongoose.Schema.Types.ObjectId, ref: "Order", required: true },
    firmId: { type: mongoose.Schema.Types.ObjectId, ref: "LogisticsFirm", required: true, index: true },
    vendorId: { type: mongoose.Schema.Types.ObjectId, ref: "User", required: true },
    buyerId: { type: mongoose.Schema.Types.ObjectId, ref: "Buyer", required: true },

    status: { type: String, enum: JOB_STATUSES, default: "offered", index: true },
    // True while the job is a live one. A flag rather than a status list so the
    // uniqueness below can be a plain partial index.
    active: { type: Boolean, default: true },

    // What the firm is paid, fixed when the buyer chose it and charged in the
    // order total. Never recomputed afterwards.
    feeKobo: { type: Number, required: true, min: 0 },

    route: {
      fromState: { type: String, default: null },
      toState: { type: String, default: null },
      distanceKm: { type: Number, default: null },
      estimated: { type: Boolean, default: false },
    },

    // Snapshots taken when the job is created, so a later edit to a vendor's
    // store or a buyer's profile does not rewrite a delivery in progress.
    // The firm sees only the states until it accepts; the street addresses
    // and phone numbers are released on accept (see presentJob).
    pickup: {
      vendorName: { type: String, default: null },
      address: { type: String, default: null },
      area: { type: String, default: null },
      state: { type: String, default: null },
      phone: { type: String, default: null },
    },
    dropoff: {
      name: { type: String, default: null },
      phone: { type: String, default: null },
      address: { type: String, default: null },
      state: { type: String, default: null },
    },
    items: {
      type: [{ _id: false, name: String, quantity: Number }],
      default: [],
    },

    offerExpiresAt: { type: Date, default: null, index: true },

    acceptedAt: { type: Date, default: null },
    pickedUpAt: { type: Date, default: null },
    inTransitAt: { type: Date, default: null },
    deliveredAt: { type: Date, default: null },
    completedAt: { type: Date, default: null },
    declinedAt: { type: Date, default: null },
    declineReason: { type: String, default: null, maxlength: 200 },

    // Delivery-code guard, same shape as the order's pickup PIN guard.
    codeAttempts: { type: Number, default: 0 },
    codeLockedUntil: { type: Date, default: null },
    deliveryNote: { type: String, default: null, maxlength: 300 },

    events: { type: [eventSchema], default: [] },

    payout: {
      status: { type: String, enum: PAYOUT_STATUSES, default: "pending" },
      reference: { type: String, default: null },
      transferCode: { type: String, default: null },
      // Copied from the firm at the moment of release, like Order.payoutRecipientCode.
      recipientCode: { type: String, default: null },
      paidAt: { type: Date, default: null },
    },
  },
  { timestamps: true },
);

// One live job per order.
deliveryJobSchema.index(
  { orderId: 1 },
  { unique: true, partialFilterExpression: { active: true } },
);
deliveryJobSchema.index({ firmId: 1, status: 1, createdAt: -1 });
deliveryJobSchema.index({ "payout.reference": 1 }, { sparse: true });

export default mongoose.model("DeliveryJob", deliveryJobSchema);
