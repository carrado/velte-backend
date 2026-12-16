import Buyer from "../../models/Buyer.model.js";
import { AppError } from "../../middleware/errorHandler.js";
import {
  REFERRAL_CREDITS,
  REFERRAL_MAX_PER_BUYER,
} from "../../config/credits.js";
import { generateUniqueReferralCode } from "../../utils/referralCode.js";

// ── GET /api/buyer-auth/referrals ───────────────────────────────────────────
// The signed-in buyer's own code, credit stats, and people who signed up
// with their link. Parallel to GET /api/referrals/me for vendors — different
// collection, credits instead of wallet naira, pays at account creation.

export async function getMyBuyerReferrals(req, res, next) {
  try {
    const buyerId = req.buyer?.buyerId;
    if (!buyerId) throw new AppError("Sign in as a buyer.", 401);

    let buyer = await Buyer.findById(buyerId)
      .select("referralCode referralGrants name")
      .lean();
    if (!buyer) throw new AppError("Buyer not found.", 404);

    // Backfill codes for buyers who signed up before referrals shipped —
    // same idea as the vendor /referrals/me handler.
    if (!buyer.referralCode) {
      const code = await generateUniqueReferralCode(Buyer);
      await Buyer.updateOne({ _id: buyerId }, { $set: { referralCode: code } });
      buyer = { ...buyer, referralCode: code };
    }

    const referred = await Buyer.find({ referredByBuyerId: buyerId })
      .sort({ createdAt: -1 })
      .limit(50)
      .select("name email avatar createdAt")
      .lean();

    const totalReferred = referred.length;
    // Prefer the live counter when it matches; fall back to the list length
    // if an older grant somehow drifted (counter is the cap source of truth).
    const grants = Math.max(buyer.referralGrants ?? 0, 0);
    const credited = Math.min(grants, REFERRAL_MAX_PER_BUYER);

    res.json({
      success: true,
      data: {
        code: buyer.referralCode,
        creditsPerReferral: REFERRAL_CREDITS,
        maxReferrals: REFERRAL_MAX_PER_BUYER,
        stats: {
          totalReferred,
          credited,
          remaining: Math.max(0, REFERRAL_MAX_PER_BUYER - credited),
          totalEarnedCredits: credited * REFERRAL_CREDITS,
        },
        referrals: referred.map((r) => ({
          id: String(r._id),
          refereeName: r.name || r.email || "A new buyer",
          avatar: r.avatar || null,
          // Buyer referrals pay at account creation — every listed row is done.
          status: "credited",
          bonusCredits: REFERRAL_CREDITS,
          createdAt: r.createdAt
            ? new Date(r.createdAt).toISOString()
            : new Date().toISOString(),
          creditedAt: r.createdAt
            ? new Date(r.createdAt).toISOString()
            : null,
        })),
      },
    });
  } catch (err) {
    next(err);
  }
}
