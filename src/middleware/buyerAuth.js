import jwt from "jsonwebtoken";

import Buyer from "../models/Buyer.model.js";
import User from "../models/Users.js";
import { resolveBuyerId } from "../utils/sessionToken.js";

// Buyer auth on the single session (unified identity, 2026-12-27).
//
// The `buyer_auth_token` cookie is no longer issued. A buyer is a User whose
// activeRole is "buyer"; the auth_token JWT carries that role plus the
// paired Buyer document's id. Buyer-scoped controllers still read
// `req.buyer.buyerId`, so this resolves it onto the request.

async function resolveBuyer(req) {
  const token = req.cookies?.auth_token;
  if (token) {
    try {
      const decoded = jwt.verify(token, process.env.JWT_SECRET);
      if (decoded.activeRole === "buyer" && decoded.userId) {
        let buyerId = decoded.buyerId || null;
        if (!buyerId) {
          const user = await User.findById(decoded.userId)
            .select("_id email linkedBuyerId")
            .lean();
          buyerId = await resolveBuyerId(user);
        }
        if (buyerId) {
          const buyer = await Buyer.findById(buyerId).select("_id").lean();
          if (buyer) return { buyerId: String(buyer._id) };
        }
      }
    } catch {
      // fall through to the legacy cookie below
    }
  }

  // (Legacy buyer_auth_token fallback removed 2026-12-29 — buyers now use
  // the unified auth_token with activeRole "buyer".)
  return null;
}

export const verifyBuyerAuth = async (req, res, next) => {
  const buyer = await resolveBuyer(req);
  if (!buyer) {
    return res.status(401).json({ success: false, message: "Not authenticated." });
  }
  req.buyer = buyer;
  next();
};

export const attachBuyerIfPresent = async (req, _res, next) => {
  const buyer = await resolveBuyer(req);
  if (buyer) req.buyer = buyer;
  next();
};
