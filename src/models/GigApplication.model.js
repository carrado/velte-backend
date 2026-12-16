import mongoose from "mongoose";

import { realtimeSignal } from "../utils/realtime.js";

const gigApplicationSchema = new mongoose.Schema(
  {
    gigId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Gig",
      required: true,
      index: true,
    },
    buyerId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Buyer",
      required: true,
      index: true,
    },
    pitch: {
      type: String,
      required: true,
      trim: true,
      maxlength: 1500,
    },
    proposedDuration: {
      type: String,
      default: "2-3 days",
      trim: true,
    },
    phone: {
      type: String,
      default: null,
      trim: true,
    },
    experience: {
      type: String,
      default: "",
      trim: true,
      maxlength: 800,
    },
    approach: {
      type: String,
      default: "",
      trim: true,
      maxlength: 1500,
    },
    portfolioLinks: {
      type: [String],
      default: [],
    },
    portfolioImages: {
      type: [String],
      default: [],
    },
    startWhen: {
      type: String,
      default: "",
      trim: true,
      maxlength: 80,
    },
    canAttend: {
      type: Boolean,
      default: null,
    },
    status: {
      type: String,
      enum: ["pending", "accepted", "rejected", "submitted", "completed"],
      default: "pending",
      index: true,
    },
    submissionProof: {
      notes: { type: String, default: "", trim: true, maxlength: 3000 },
      photos: { type: [String], default: [] },
      links: { type: [String], default: [] },
      submittedAt: { type: Date, default: null },
    },
    // Set when the vendor cancels a proof. Cleared when the buyer sends
    // another one. An empty reason means there is no current cancellation.
    proofRejection: {
      reason: { type: String, default: "", trim: true, maxlength: 1000 },
      rejectedAt: { type: Date, default: null },
    },
    payoutKobo: {
      type: Number,
      default: 0,
      min: 0,
    },
    payoutStatus: {
      type: String,
      enum: ["unpaid", "released"],
      default: "unpaid",
    },
    reviewedAt: {
      type: Date,
      default: null,
    },
  },
  { timestamps: true },
);

// A new or changed proposal changes the gig page it belongs to.
gigApplicationSchema.plugin(realtimeSignal, {
  entity: "gig",
  idOf: (doc) => doc?.gigId,
  queries: false,
});

gigApplicationSchema.index({ gigId: 1, buyerId: 1 }, { unique: true });

export default mongoose.model("GigApplication", gigApplicationSchema);

