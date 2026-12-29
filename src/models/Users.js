import mongoose from 'mongoose';
import bcrypt from 'bcryptjs';

// Where a vendor's sales money is released to. Its own schema rather than an
// inline nested object (the style everything else here uses) for one reason:
// `select: false` is only reliable on a single schema-typed path, and these
// fields should never ride along on an ordinary user read — /auth/me returns
// the whole document, and a bank account is not something every consumer of a
// user object needs a copy of. Read it with .select("+payout").
//
// `accountName` is never typed by the vendor: it comes back from Paystack's
// /bank/resolve, so what is stored is what the bank itself says owns the
// number. `recipientCode` is what a payout is actually sent to.
const payoutSchema = new mongoose.Schema(
  {
    bankCode:      { type: String, default: null },
    bankName:      { type: String, default: null },
    accountNumber: { type: String, default: null },
    accountName:   { type: String, default: null },
    recipientCode: { type: String, default: null },
    verifiedAt:    { type: Date,   default: null },
  },
  { _id: false },
);

const userSchema = new mongoose.Schema({
  name: {
    type: String,
    required: true,
    trim: true
  },
  email: {
    type: String,
    required: true,
    unique: true,
    lowercase: true,
    trim: true
  },
  password: {
    type: String,
    required: true,
    minlength: 6
  },
  company: {
    name: {
    type: String,
    default: null,
    },
    location: {
      type: String,
      default: null,  
    },
    phone: {
      type: String,
      default: null,
    },
    services: {
      type: [String],
      default: null
    },
    state: {
      type: String,
      default: null,
    },
  },
  country: {
    type: String,
    default: null
  },
  avatar: {
    type: String,
    default: null,
  },
  roles: {
    buyer: { type: Boolean, default: true },
    vendor: { type: Boolean, default: false },
    provider: { type: Boolean, default: false },
    employer: { type: Boolean, default: false },
    seeker: { type: Boolean, default: false },
  },
  activeRole: {
    type: String,
    enum: ['buyer','vendor','provider','employer','seeker'],
    default: 'buyer',
  },
  profileCompletion: { type: Number, default: 0 },
  phone: {
    type: String,
    default: null,
  },
  // ── A request-scoped alternate number (2026-09-27) ────────────────────
  //
  // A vendor posting a Buyer Request is offered their signup number (the
  // WhatsApp they trade under, above) as the default, and may prove a
  // DIFFERENT number for that request by OTP. Deliberately NOT written to
  // `phone`: that field is the vendor's business WhatsApp, and overwriting it
  // because they once bought something for a relative would change the
  // number customers already reach them on.
  //
  // `requestPhone` is only ever set by a successful OTP, so its presence IS
  // the proof — no separate verified flag, and nothing accepts a number the
  // client typed. It is CLEARED once a request consumes it (see
  // buyerRequests.controller.js), so the next request again defaults to the
  // signup number and asks, rather than silently reusing the alternate.
  requestPendingPhone: {
    type: String,
    default: null,
  },
  requestPhone: {
    type: String,
    default: null,
  },
  requestPhoneOtp: {
    code: {
      type: Number,
      default: null,
    },
    expiresAt: {
      type: Date,
      default: null,
    },
  },
  username: {
    type: String,
    default: null,
  },
  emailOtp: {
    code: {
      type: Number,
      default: null
    },
    expiresAt: {
      type: Number,
      default: null
    }
  },
  changePasswordOtp: {
    code: {
      type: Number,
      default: null
    },
    expiresAt: {
      type: Date,
      default: null
    }
  },
  accountVerified: {
    type: Boolean,
    default: false
  },
  // Admin-side account block (super admin panel) — checked at login. Distinct
  // from the broken, unpersisted `activeStatus` self-deactivation flow in
  // deleteAccount (that field isn't in this schema, so it silently no-ops).
  isBlocked: {
    type: Boolean,
    default: false
  },
  // The message the super admin typed when blocking — shown to the user in
  // the block modal (login rejection and mid-session force-logout both
  // surface this same string).
  blockReason: {
    type: String,
    default: null
  },
  kycStatus: {
    type: String,
    required: false,
    default: 'not-verified'
  },
  // Phase 1.2 — checks that have actually passed. verificationLevel is
  // DERIVED from these, never written by a client. Badges ("Verified
  // vendor") read the derived level, never a self-selected flag.
  verification: {
    phoneVerifiedAt: { type: Date, default: null },
    addressVerifiedAt: { type: Date, default: null },
    cacUploadedAt: { type: Date, default: null },
    cacReviewedAt: { type: Date, default: null },
    ninVerifiedAt: { type: Date, default: null },
    kycProvider: { type: String, default: null },
    kycReference: { type: String, default: null },
  },
  phoneVerified: {
    type: Boolean,
    default: false,
  },
  onboarding: {
    type: Boolean,
    default: true
  },
  // The vendor's operating sectors (taxonomy slugs, e.g. "phones_accessories")
  // — chosen at signup, editable later from the Store editor. Drives listing
  // shape per-listing (see Product.sectorValue) rather than one frozen
  // account-wide businessType. Capped at 5 (enforced in the controller).
  sectors: {
    type: [String],
    default: [],
  },
  // How many Buyer Requests a basic vendor has been delivered this Lagos
  // month. Enterprise vendors are never counted — they receive every related
  // request. `month` is "YYYY-MM"; a different month starts the count over.
  // Claimed in requestDelivery.service.js before the vendor is notified.
  requestInbox: {
    month: { type: String, default: null },
    count: { type: Number, default: 0 },
  },
  description: {
    type: String,
    default: '',
    maxlength: 600,
  },
  preferences: {
    defaultCurrency: {
      type: String,
      default: '₦'
    },
    foodSettings: {
      estimatedPrepMins: { type: Number, default: 20 },
      autoAccept:        { type: Boolean, default: false },
    },
  },

  // ── Velte Connect vendor fields (discovery matching: geo + trust + payouts) ──
  geo: {
    type:        { type: String, enum: ['Point'] },
    coordinates: { type: [Number], default: undefined }, // [lng, lat]
  },
  area:               { type: String, default: null }, // neighbourhood/market tag
  state:              { type: String, default: null }, // Nigerian state — structured part of the address
  // When area/state/geo was last changed — gates how often a vendor can move
  // their pinned location, since discovery matching ranks by proximity and an
  // instantly-movable address is an easy way to game "nearest vendor" results.
  addressChangedAt:   { type: Date, default: null },
  trustScore:         { type: Number, default: 0, min: 0, max: 100 },
  // Dead field: written by nothing, read by nothing. Settlement is by transfer
  // out of Velte's balance after an order is confirmed, not by a split at
  // charge time — see payoutSchema above.
  paystackSubaccount: { type: String, default: null },
  // Settlement destination. Absent until the vendor completes payout
  // onboarding, which is what makes their products checkout-able at all.
  payout:             { type: payoutSchema, default: () => ({}), select: false },
  hiddenFromSearch:   { type: Boolean, default: false },

  // ── Referrals ──────────────────────────────────────────────────────────────
  // Every vendor gets one at signup (see auth.js register) so they always have
  // something to share, whether or not they ever use it.
  referralCode: { type: String, default: null, unique: true, sparse: true },
  // Set once, at signup, from whatever referral code (if any) they signed up
  // with — never changes after. null for a vendor who signed up organically.
  referredBy:   { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },

  // NOTE: a vendor could hold a BUYER PLAN on this identity between
  // 2026-08-29 and 2026-08-31 (`plan`, `planExpiresAt`, `planCycle`,
  // `lastPlanReference`). Subscriptions are retired; the replacement is a
  // credit balance in models/Credits.model.js, keyed on
  // (ownerId, ownerType) so it covers either kind of account without fields
  // on either document. Stale values may still sit on old vendor rows;
  // nothing reads them, and Mongoose will not return them now they are
  // undeclared.

  // The buyer account belonging to the SAME PERSON, when there is one. The
  // mirror of Buyer.linkedVendorId, written at the same moment (Google
  // sign-in, on a Firebase-verified email that matches this login address).
  //
  // KEPT through the credits switch even though the plan it carried is gone
  // — see Buyer.linkedVendorId for why. Denormalised onto both sides so any
  // future cross-account read is a keyed findById rather than a query over
  // the other collection.
  linkedBuyerId:      { type: mongoose.Schema.Types.ObjectId, ref: 'Buyer', default: null },
}, {
  timestamps: true
});

userSchema.index({ geo: '2dsphere' });

// 0 email · 1 phone OTP · 2 address · 3 CAC reviewed or NIN. Never stored.
userSchema.virtual("verificationLevel").get(function () {
  const v = this.verification || {};
  if (v.ninVerifiedAt || v.cacReviewedAt) return 3;
  if (v.addressVerifiedAt) return 2;
  if (v.phoneVerifiedAt || this.phoneVerified) return 1;
  return 0;
});

// Two accounts can't share a phone number — a `unique: true` shorthand on
// the field itself would break the moment a SECOND user registered with no
// phone at all (Mongoose writes an explicit `null`, and a plain unique
// index treats every null as a duplicate of every other null; `sparse`
// alone doesn't fix this either, since sparse only skips a field that's
// truly MISSING, not one explicitly set to null). A partial index sidesteps
// both: only documents where phone is an actual string are ever compared,
// so any number of null-phone accounts coexist fine, and only genuine
// duplicate real numbers get rejected. Also enforced at the application
// layer with a friendly error before this ever fires — see auth.js
// register() and updateProfile.js — this is the DB-level backstop.
userSchema.index(
  { phone: 1 },
  { unique: true, partialFilterExpression: { phone: { $type: "string" } } },
);

// Serialise the document with a string `id` (mirrors the shape login returns) so
// every consumer of a user — /auth/me included — gets `id`, not just `_id`. The
// frontend's `User.id` (and push-subscribe) depend on it. `_id` is kept for any
// existing reader. Also strip secrets defensively, in case a query forgets to
// .select() them out.
userSchema.set('toJSON', {
  virtuals: true,
  versionKey: false,
  transform: (_doc, ret) => {
    delete ret.password;
    delete ret.emailOtp;
    delete ret.changePasswordOtp;
    return ret;
  },
});

// Hash password before saving
userSchema.pre('save', async function (next) {
  if (!this.isModified('password')) return next();
  this.password = await bcrypt.hash(this.password, 12);
  next();
});

// Compare password method
userSchema.methods.comparePassword = async function (candidatePassword) {
  return await bcrypt.compare(candidatePassword, this.password);
};

export default mongoose.model('User', userSchema);