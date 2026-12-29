import jwt from "jsonwebtoken";
import User from "../models/Users.js";
import Buyer from "../models/Buyer.model.js";
import { resolveBuyerId } from "../utils/sessionToken.js";
import PlatformSubscription from "../models/PlatformSubscription.model.js";
import { resolveTier } from "../services/tier.service.js";
import { presentPayout } from "../utils/payoutPresenter.js";

// GET /auth/me — unified identity (2026-12-27). A single user session
// (`auth_token`) resolves to one User, which carries its own `activeRole`.
// Returns `{ user, vendorError }`. ALWAYS 200s for a missing/invalid cookie.
function isJwtError(err) {
  return (
    err?.name === "TokenExpiredError" ||
    err?.name === "JsonWebTokenError" ||
    err?.name === "NotBeforeError"
  );
}

export const profile = async (req, res, next) => {
  try {
    let user = null;
    let buyer = null;
    let vendorError = null;
    const token = req.cookies?.auth_token;
    if (token) {
      let decoded = null;
      try {
        decoded = jwt.verify(token, process.env.JWT_SECRET);
      } catch (err) {
        if (!isJwtError(err)) throw err;
      }
      if (decoded?.userId && decoded.type !== "buyer") {
        const raw = await User.findById(decoded.userId).select(
          "-password -emailOtp -changePasswordOtp +payout",
        );
        if (!raw && decoded.activeRole === "buyer") {
          // Buyer-only session: the unified auth_token's userId is the
          // Buyer id (no paired User document exists). Build the profile
          // from the Buyer so the frontend shell sees activeRole "buyer".
          const b = await Buyer.findById(decoded.buyerId || decoded.userId)
            .select("_id name email avatar phone")
            .lean();
          if (b) {
            buyer = b;
            user = {
              id: String(b._id),
              _id: b._id,
              name: b.name || "",
              email: b.email,
              avatar: b.avatar || null,
              phone: b.phone || null,
              activeRole: "buyer",
              roles: { buyer: true, vendor: false },
            };
          } else {
            vendorError = { status: 404, message: "User not found" };
          }
        } else if (!raw) {
          vendorError = { status: 404, message: "User not found" };
        } else if (!raw.accountVerified) {
          vendorError = {
            status: 403,
            message: "Your account is not verified. Please verify your email.",
            email: raw.email,
          };
        } else {
          const isBuyer = raw.activeRole === "buyer";
          const ownerType = isBuyer ? "buyer" : "vendor";
          const tier = await resolveTier({ id: raw._id, type: ownerType });
          const sub = await PlatformSubscription.findOne({
            ownerId: raw._id,
            ownerType,
            status: { $in: ["trialing", "active", "past_due", "cancelled"] },
            currentPeriodEnd: { $gt: new Date() },
          })
            .lean()
            .catch(() => null);

          const obj = raw.toObject();
          delete obj.password;
          delete obj.requestPhoneOtp;
          delete obj.requestPendingPhone;
          delete obj.requestPhone;
          delete obj.paystackSubaccount;
          obj.payout = presentPayout(raw.payout);
          delete obj.blockReason;
          delete obj.__v;
          if (obj.verification) delete obj.verification.kycReference;

          user = {
            ...obj,
            tier,
            subscription: sub
              ? {
                  _id: sub._id,
                  plan: sub.plan,
                  status: sub.status,
                  interval: sub.interval,
                  currentPeriodEnd: sub.currentPeriodEnd,
                  trialEndsAt: sub.trialEndsAt ?? null,
                }
              : null,
          };

          if (isBuyer) {
            const buyerId = decoded.buyerId || (await resolveBuyerId(raw));
            if (buyerId) {
              buyer = await Buyer.findById(buyerId).lean().catch(() => null);
            }
          }
        }
      }
    }

    res.status(200).json({ success: true, data: { user, buyer, vendorError } });
  } catch (err) {
    next(err);
  }
};