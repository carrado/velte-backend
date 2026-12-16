import mongoose from "mongoose";

// A buyer's invitation for a logistics COMPANY to join Velte. The buyer only
// supplies a company name and an email; the company then opens the emailed
// link and completes the full KYC form, which Velte staff review. The invite
// itself grants nothing.
const logisticsInviteSchema = new mongoose.Schema(
  {
    companyName: { type: String, required: true, trim: true, maxlength: 100 },
    email: {
      type: String,
      required: true,
      trim: true,
      lowercase: true,
      maxlength: 160,
      index: true,
    },
    // The unguessable part of the emailed link.
    token: { type: String, required: true, unique: true, index: true },
    status: {
      type: String,
      enum: ["sent", "submitted"],
      default: "sent",
      index: true,
    },
    expiresAt: { type: Date, required: true },
    invitedBy: {
      id: { type: mongoose.Schema.Types.ObjectId, default: null },
      kind: { type: String, enum: ["vendor", "buyer"], default: undefined },
      name: { type: String, default: "" },
    },
    providerId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "LogisticsProvider",
      default: null,
    },
  },
  { timestamps: true },
);

export default mongoose.model("LogisticsInvite", logisticsInviteSchema);
