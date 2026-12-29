import jwt from "jsonwebtoken";

import { AppError } from "./errorHandler.js";
import Buyer from "../models/Buyer.model.js";
import User from "../models/Users.js";
import { resolveBuyerId } from "../utils/sessionToken.js";

// The buyer Hub asks for the buyer even when that Google account is linked
// to a vendor. On the single session this means the request must be acting
// as a buyer: activeRole "buyer" on auth_token carries the Buyer id.
export async function asBuyerAudience(req, _res, next) {
  if (req.query.audience !== "buyer") return next();
  try {
    const token = req.cookies?.auth_token;
    let buyerId = null;
    if (token) {
      let decoded;
      try {
        decoded = jwt.verify(token, process.env.JWT_SECRET);
      } catch {
        decoded = null;
      }
      if (decoded?.activeRole === "buyer" && decoded.userId) {
        buyerId = decoded.buyerId || null;
        if (!buyerId) {
          const user = await User.findById(decoded.userId)
            .select("_id email linkedBuyerId")
            .lean();
          buyerId = await resolveBuyerId(user);
        }
      }
    }
    if (!buyerId) {
      throw new AppError("Sign in to open the Hub.", 401, {
        code: "auth_required",
      });
    }
    const buyer = await Buyer.findById(buyerId).select("_id").lean();
    if (!buyer) {
      throw new AppError("Sign in to open the Hub.", 401, {
        code: "auth_required",
      });
    }
    req.actor = { id: String(buyer._id), type: "buyer" };
    req.buyer = { buyerId: String(buyer._id) };
    next();
  } catch (err) {
    next(err);
  }
}
