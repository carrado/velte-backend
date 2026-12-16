import mongoose from "mongoose";

// A pending forgot-password code, one per email address.
//
// This lives in its own collection rather than on User / Buyer / LogisticsFirm
// for two reasons. The reset has to work for every account type behind an
// email, and keeping it here means the three models don't each grow the same
// field. And the old `User.emailOtp` was shared with the signup verification
// code, so asking to reset a password silently overwrote the code a
// half-registered vendor was about to type.
//
// Only a hash of the code is stored. `attempts` caps guessing: a six-digit
// code has a million values, so without a cap an attacker who knows an email
// could simply enumerate them inside the ten-minute window.
const passwordResetSchema = new mongoose.Schema(
  {
    email: { type: String, required: true, unique: true, lowercase: true, trim: true },
    codeHash: { type: String, required: true },
    attempts: { type: Number, default: 0 },
    expiresAt: { type: Date, required: true },
  },
  { timestamps: true },
);

// Mongo deletes the document itself shortly after `expiresAt`.
passwordResetSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });

export default mongoose.models.PasswordReset ||
  mongoose.model("PasswordReset", passwordResetSchema);
