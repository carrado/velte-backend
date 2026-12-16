import mongoose from "mongoose";

// An application to become a Velte logistics provider (the BYOL onboarding
// form + KYC). It is an APPLICATION, not a live provider: nothing here is
// shown to buyers until a person on the team reviews it and sets `status`.
export const LOGISTICS_SERVICES = ["bike", "car", "van", "others"];
export const LOGISTICS_STATUSES = ["pending", "approved", "rejected"];
export const LOGISTICS_ID_TYPES = ["nin", "drivers_licence", "passport", "voters_card"];

const logisticsProviderSchema = new mongoose.Schema(
  {
    businessName: { type: String, required: true, trim: true, maxlength: 100 },
    contactEmail: {
      type: String,
      required: true,
      trim: true,
      lowercase: true,
      maxlength: 160,
      index: true,
    },
    phone: { type: String, required: true, trim: true, maxlength: 20 },
    coverageArea: { type: String, required: true, trim: true, maxlength: 60 },
    services: {
      type: [{ type: String, enum: LOGISTICS_SERVICES }],
      validate: (v) => Array.isArray(v) && v.length > 0,
    },
    description: { type: String, trim: true, maxlength: 1000, default: "" },

    // ── KYC (reviewed by Velte staff) ──────────────────────────────────
    registrationNumber: { type: String, required: true, trim: true, maxlength: 30 }, // CAC RC / BN number
    businessAddress: { type: String, required: true, trim: true, maxlength: 200 },
    directorName: { type: String, required: true, trim: true, maxlength: 80 },
    idType: { type: String, enum: LOGISTICS_ID_TYPES, required: true },
    idNumber: { type: String, required: true, trim: true, maxlength: 40 },

    status: {
      type: String,
      enum: LOGISTICS_STATUSES,
      default: "pending",
      index: true,
    },
    // Filled in by whoever reviews it.
    reviewNote: { type: String, default: null, maxlength: 500 },
    reviewedAt: { type: Date, default: null },

    // The buyer-sent invite this came from, if any.
    inviteId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "LogisticsInvite",
      default: null,
    },

    // Who submitted it, when they were signed in (vendor or buyer). Kept so a
    // reviewer can trace an application back to an account; never trusted for
    // anything else.
    submittedBy: {
      id: { type: mongoose.Schema.Types.ObjectId, default: null },
      // Named `kind`, not `type`: a nested `type` key is read by Mongoose as
      // the type declaration of the whole sub-object.
      kind: { type: String, enum: ["vendor", "buyer"], default: undefined },
    },
  },
  { timestamps: true },
);

export default mongoose.model("LogisticsProvider", logisticsProviderSchema);
