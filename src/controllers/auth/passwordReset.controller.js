import {
  requestPasswordReset,
  verifyResetCode,
  resetPassword as applyPasswordReset,
} from "../../services/passwordReset.service.js";

// Forgot password, for vendors, buyers and logistics firms alike. See
// services/passwordReset.service.js for the rules.

// POST /api/auth/getPasswordOTP  { email }
// Always the same answer for a well-formed address, whether or not an account
// exists — a public form must not double as a way to look people up.
export async function sendResetCode(req, res, next) {
  try {
    await requestPasswordReset(req.body?.email);
    res.status(200).json({
      success: true,
      message: "If an account exists for that email, a code is on its way.",
    });
  } catch (err) {
    next(err);
  }
}

// POST /api/auth/verify-reset-otp  { email, otp }
export async function verifyResetOtp(req, res, next) {
  try {
    await verifyResetCode(req.body?.email, req.body?.otp);
    res.status(200).json({ success: true, message: "Code verified." });
  } catch (err) {
    next(err);
  }
}

// POST /api/auth/reset-password  { email, otp, password }
// `accountTypes` tells the page where to send the person afterwards — a
// logistics firm signs in somewhere else than a vendor or buyer.
export async function resetPassword(req, res, next) {
  try {
    const accountTypes = await applyPasswordReset(
      req.body?.email,
      req.body?.otp,
      req.body?.password,
    );
    res.status(200).json({
      success: true,
      message: "Password reset successful. You can now sign in with your new password.",
      accountTypes,
    });
  } catch (err) {
    next(err);
  }
}
