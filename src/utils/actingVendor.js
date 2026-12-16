import jwt from "jsonwebtoken";

import User from "../models/Users.js";

/**
 * The vendor account behind this request.
 * resolveActor prefers a buyer cookie when both sessions exist, so a vendor
 * who is also signed in as a buyer would otherwise be invisible here.
 * The vendor cookie is the authority for posting and managing their own work.
 */
export async function actingVendorId(req) {
  if (req.actor?.type === "vendor" && req.actor.id) {
    return String(req.actor.id);
  }

  const token = req.cookies?.auth_token;
  if (!token || !process.env.JWT_SECRET) return null;

  try {
    const decoded = jwt.verify(token, process.env.JWT_SECRET);
    if (!decoded?.userId || decoded.type === "buyer") return null;
    const user = await User.findById(decoded.userId).select("_id").lean();
    return user ? String(user._id) : null;
  } catch {
    return null;
  }
}
