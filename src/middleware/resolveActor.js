import jwt from "jsonwebtoken";

import Buyer from "../models/Buyer.model.js";
import User from "../models/Users.js";
import { resolveBuyerId } from "../utils/sessionToken.js";

// Resolves whoever is making the request from the single session cookie
// (2026-12-27). The JWT's activeRole decides the actor:
// - "buyer"  -> { id: Buyer._id, type: "buyer" }  (buyer-scoped records key on it)
// - anything else -> { id: User._id, type: "vendor" }
// Falls back to the legacy buyer_auth_token until those sessions expire.
// Never 401s: an unauthenticated caller gets req.actor = null (guest).
export const resolveActor = async (req, _res, next) => {
  req.actor = null;

  const token = req.cookies?.auth_token;
  if (token) {
    try {
      const decoded = jwt.verify(token, process.env.JWT_SECRET);
      if (decoded.userId && decoded.type !== "buyer") {
        if (decoded.activeRole === "buyer") {
          let buyerId = decoded.buyerId || null;
          if (!buyerId) {
            const user = await User.findById(decoded.userId)
              .select("_id email linkedBuyerId")
              .lean();
            buyerId = await resolveBuyerId(user);
          }
          if (buyerId) {
            const buyer = await Buyer.findById(buyerId).select("_id").lean();
            if (buyer) {
              req.actor = { id: String(buyer._id), type: "buyer" };
              return next();
            }
          }
          // No Buyer doc paired — fall through to vendor resolution below.
        }
        const user = await User.findById(decoded.userId).select("_id").lean();
        if (user) {
          req.actor = { id: decoded.userId, type: "vendor" };
          return next();
        }
      }
    } catch {
      // invalid session is a guest, not an error
    }
  }

  // (Legacy buyer_auth_token fallback removed 2026-12-29 — buyers now use
  // the unified auth_token with activeRole "buyer".)

  return next();
};
