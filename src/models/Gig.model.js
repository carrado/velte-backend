import mongoose from "mongoose";

import { realtimeSignal } from "../utils/realtime.js";

// A task, job, or bounty posted by a vendor for buyers/agents to win and complete.
const gigMilestoneSchema = new mongoose.Schema(
  {
    title: { type: String, required: true, trim: true },
    amountKobo: { type: Number, required: true, min: 0 },
    completed: { type: Boolean, default: false },
  },
  { _id: true },
);

const gigSchema = new mongoose.Schema(
  {
    vendorId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      required: true,
      index: true,
    },
    storeId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Store",
      default: null,
    },
    title: {
      type: String,
      required: true,
      trim: true,
      maxlength: 120,
    },
    description: {
      type: String,
      required: true,
      trim: true,
      maxlength: 3000,
    },
    category: {
      type: String,
      enum: [
        "audit_kyc",
        "delivery_logistics",
        "photography_media",
        "marketing_promotion",
        "technical_service",
        "inventory_warehouse",
        "job",
        "service",
        "custom",
      ],
      default: "custom",
      index: true,
    },
    imageUrl: {
      type: String,
      default: null,
    },
    images: {
      type: [String],
      default: [],
    },
    workMode: {
      type: String,
      enum: ["remote", "on-site", "hybrid"],
      default: "on-site",
    },
    location: {
      type: String,
      default: "Nigeria",
      trim: true,
    },
    rewardType: {
      type: String,
      enum: ["instant", "milestone"],
      default: "instant",
    },
    rewardKobo: {
      type: Number,
      required: true,
      min: 0,
      default: 0,
    },
    milestones: {
      type: [gigMilestoneSchema],
      default: [],
    },
    deadline: {
      type: Date,
      default: null,
    },
    requiredSkills: {
      type: [String],
      default: [],
    },
    // Optional questions on the proposal. Off unless the vendor turns one
    // on and writes what the buyer should provide.
    proposalAsks: {
      experience: {
        enabled: { type: Boolean, default: false },
        instruction: { type: String, default: "", trim: true, maxlength: 300 },
      },
      portfolio: {
        enabled: { type: Boolean, default: false },
        instruction: { type: String, default: "", trim: true, maxlength: 300 },
        format: { type: String, enum: ["link", "image"], default: "link" },
        // How many photos a proposal must include when format is "image".
        // The vendor picks it per gig. Fewer than this is rejected.
        maxImages: { type: Number, min: 1, max: 10, default: 5 },
      },
    },
    // How the vendor wants finished work shown. A completion note is always
    // required and is not stored here. Missing on gigs posted before this
    // choice: those still take a note, and a link if the buyer has one.
    proofAsks: {
      photos: {
        enabled: { type: Boolean, default: false },
        maxImages: { type: Number, min: 1, max: 10, default: 1 },
      },
      link: {
        enabled: { type: Boolean, default: false },
      },
    },
    status: {
      type: String,
      enum: ["unfunded", "open", "assigned", "submitted", "completed", "cancelled"],
      default: "open",
      index: true,
    },
    // The bounty is real money. The vendor pays it when the gig is posted,
    // Velte holds it, and approval transfers it to the buyer's bank account.
    // `unfunded` gigs are not listed and cannot be applied to.
    escrow: {
      status: {
        type: String,
        enum: ["unfunded", "funded", "releasing", "released", "refunded", "failed"],
        default: "unfunded",
      },
      amountKobo: { type: Number, default: 0, min: 0 },
      chargedKobo: { type: Number, default: 0, min: 0 },
      chargeReference: { type: String, default: null },
      transferReference: { type: String, default: null },
      transferCode: { type: String, default: null },
      fundedAt: { type: Date, default: null },
      releasedAt: { type: Date, default: null },
      refundedAt: { type: Date, default: null },
    },
    assignedBuyerId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Buyer",
      default: null,
      index: true,
    },
    assignedApplicationId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "GigApplication",
      default: null,
    },
    applicantCount: {
      type: Number,
      default: 0,
    },
  },
  { timestamps: true },
);

gigSchema.plugin(realtimeSignal, { entity: "gig" });

gigSchema.index({ status: 1, createdAt: -1 });
gigSchema.index({ "escrow.chargeReference": 1 });
gigSchema.index({ "escrow.transferReference": 1 });

export default mongoose.model("Gig", gigSchema);

