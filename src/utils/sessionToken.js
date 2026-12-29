import jwt from "jsonwebtoken";

import Buyer from "../models/Buyer.model.js";

export const SESSION_TTL = "7d";

/** The Buyer document paired with a unified User (a buyer is a User too).
 * Prefers the explicit link, falls back to a verified-email match. */
export async function resolveBuyerId(user) {
  if (!user) return null;
  if (user.linkedBuyerId) return String(user.linkedBuyerId);
  if (user.email) {
    const buyer = await Buyer.findOne({
      email: String(user.email).toLowerCase(),
    })
      .select("_id")
      .lean();
    return buyer ? String(buyer._id) : null;
  }
  return null;
}

/** The ONE session token (unified identity, 2026-12-27). Carries the user's
 * id and activeRole so the frontend can route without a round-trip, plus
 * the buyerId when acting as a buyer so buyer-scoped records still resolve. */
export async function signSessionToken(user, overrides = {}) {
  const activeRole = overrides.activeRole || user.activeRole || "vendor";
  const payload = { userId: String(user._id), activeRole };
  if (activeRole === "buyer") {
    const buyerId = overrides.buyerId || (await resolveBuyerId(user));
    if (buyerId) payload.buyerId = buyerId;
  }
  return jwt.sign(payload, process.env.JWT_SECRET, { expiresIn: SESSION_TTL });
}
