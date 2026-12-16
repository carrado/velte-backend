import jwt from "jsonwebtoken";
import LogisticsFirm from "../models/LogisticsFirm.model.js";

// The logistics firm's session, mirroring verifyAuth and verifyBuyerAuth: its
// own cookie (`logistics_auth_token`) so a firm, a vendor and a buyer can be
// signed in side by side in one browser, plus a `type: "logistics"` claim as a
// second guard so a vendor or buyer token can never be replayed here.
//
// Sets req.logistics = { firmId }. Handlers load the document themselves —
// the middleware only proves the account exists, has been activated (the firm
// chose its password), and is not deactivated.
export const verifyLogisticsAuth = async (req, res, next) => {
  const token = req.cookies?.logistics_auth_token;
  if (!token) {
    return res
      .status(401)
      .json({ success: false, message: "Not authenticated" });
  }

  let decoded;
  try {
    decoded = jwt.verify(token, process.env.JWT_SECRET);
  } catch {
    return res
      .status(401)
      .json({ success: false, message: "Session expired. Please sign in again." });
  }

  if (decoded.type !== "logistics" || !decoded.firmId) {
    return res
      .status(401)
      .json({ success: false, message: "Not authenticated" });
  }

  let firm;
  try {
    firm = await LogisticsFirm.findById(decoded.firmId)
      .select("_id activatedAt isActive")
      .lean();
  } catch {
    return res
      .status(500)
      .json({ success: false, message: "Something went wrong." });
  }

  if (!firm || !firm.activatedAt) {
    return res
      .status(401)
      .json({ success: false, message: "Account not found. Please sign in again." });
  }
  if (!firm.isActive) {
    return res.status(423).json({
      success: false,
      message: "This account has been deactivated. Please contact support.",
      blocked: true,
    });
  }

  req.logistics = { firmId: String(firm._id) };
  next();
};
