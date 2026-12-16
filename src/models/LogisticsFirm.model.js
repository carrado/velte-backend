import mongoose from "mongoose";
import bcrypt from "bcryptjs";

// A logistics firm ACCOUNT — the third account type next to buyer and vendor
// (Phase 0B). A firm signs in, says which states it covers and at what price,
// and later receives delivery jobs.
//
// There is no public sign-up. A firm gets in through the existing BYOL
// onboarding: the KYC application (LogisticsProvider.model.js — CAC number,
// director ID, reviewed by Velte staff). Approving that application creates
// this account and emails the firm a one-time link to choose a password, so
// every firm that can sign in has already been vetted.
//
// Money is in kobo, like every other amount in this codebase.

export const FLEET_VEHICLE_TYPES = ["bike", "car", "van", "truck"];

const coverageAreaSchema = new mongoose.Schema(
  {
    // Canonical state name (utils/deliveryRules.js canonicalState). One area
    // per state per firm — enforced in the controller, because a Mongoose
    // subdocument array has no unique index of its own.
    state: { type: String, required: true, trim: true, maxlength: 40 },
    cities: { type: [{ type: String, trim: true, maxlength: 60 }], default: [] },
    pricePerKmKobo: { type: Number, required: true, min: 0, max: 100_000_00 },
    minimumChargeKobo: { type: Number, required: true, min: 0, max: 1_000_000_00 },
    isActive: { type: Boolean, default: true },
  },
  { timestamps: true },
);

const payoutSchema = new mongoose.Schema(
  {
    bankCode: { type: String, default: null },
    bankName: { type: String, default: null },
    accountNumber: { type: String, default: null },
    accountName: { type: String, default: null },
    recipientCode: { type: String, default: null },
    verifiedAt: { type: Date, default: null },
  },
  { _id: false },
);

const logisticsFirmSchema = new mongoose.Schema(
  {
    // The approved application this account came from. Unique, so one
    // application can only ever produce one account.
    applicationId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "LogisticsProvider",
      required: true,
      unique: true,
    },
    email: {
      type: String,
      required: true,
      unique: true,
      lowercase: true,
      trim: true,
      maxlength: 160,
    },
    // Unset until the firm follows its setup link. select:false — never rides
    // along on an ordinary read; login asks for it with .select("+password").
    password: { type: String, select: false, minlength: 8 },
    companyName: { type: String, required: true, trim: true, maxlength: 100 },
    phoneNumber: { type: String, trim: true, maxlength: 20, default: null },

    coverageAreas: { type: [coverageAreaSchema], default: [] },

    fleet: {
      vehicles: { type: Number, default: 0, min: 0, max: 100_000 },
      drivers: { type: Number, default: 0, min: 0, max: 100_000 },
      types: {
        type: [{ type: String, enum: FLEET_VEHICLE_TYPES }],
        default: [],
      },
    },

    // Where delivery fees are paid. Same shape and same rule as
    // User.payout: the account NAME comes from Paystack's resolve, never from
    // the firm, and the full number is never returned once stored.
    // select:false — read it with .select("+payout").
    payout: { type: payoutSchema, select: false, default: () => ({}) },

    // The one-time "choose your password" link. Only the SHA-256 of the token
    // is stored, so a database read cannot be turned into a working link.
    setup: {
      tokenHash: { type: String, default: null, select: false },
      expiresAt: { type: Date, default: null },
    },
    // Set when the firm picks its password. Null means "approved, never
    // signed in" — such an account cannot sign in or hold a session.
    activatedAt: { type: Date, default: null },
    isActive: { type: Boolean, default: true },
  },
  { timestamps: true },
);

logisticsFirmSchema.pre("save", async function hashPassword(next) {
  if (!this.isModified("password") || !this.password) return next();
  this.password = await bcrypt.hash(this.password, 10);
  next();
});

logisticsFirmSchema.methods.comparePassword = function comparePassword(plain) {
  if (!this.password) return Promise.resolve(false);
  return bcrypt.compare(plain, this.password);
};

export default mongoose.model("LogisticsFirm", logisticsFirmSchema);
