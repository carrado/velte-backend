import express from 'express';
import {
  register,
  registerBuyer,
  login,
  logout,
  verifyEmail,
  deleteAccount,
} from '../controllers/auth/auth.js';
import rateLimit from "express-rate-limit";
import {
  sendResetCode,
  verifyResetOtp,
  resetPassword,
} from '../controllers/auth/passwordReset.controller.js';
import { verifyAuth } from "../middleware/auth.js";
import { profile } from '../controllers/userProfile.js';
import { updateProfile } from '../controllers/auth/updateProfile.js';
import { resendOTP } from '../controllers/auth/resend-verification.js';
import { requestPasswordChange, confirmPasswordChange } from '../controllers/auth/changePassword.js';
import { updateSectors, updateFoodSettings } from '../controllers/auth/sectors.js';
import { updateRole } from '../controllers/auth/role.js';

const router = express.Router();

// Define routes and map to controller functions
router.post('/register', register);
router.post('/register-buyer', registerBuyer);
router.post('/login', login);
router.post("/verify", verifyEmail);
router.post("/resend-verification", resendOTP)
// Forgot password — all account types (vendor, buyer, logistics firm). Keyed
// on the email, not the IP: the Next BFF is the only caller, so every visitor
// shares one address and an IP key would be one global budget.
const resetLimiter = (max, message) =>
  rateLimit({
    windowMs: 60 * 60 * 1000,
    max,
    standardHeaders: true,
    legacyHeaders: false,
    keyGenerator: (req) =>
      `reset:${String(req.body?.email ?? "").toLowerCase().trim().slice(0, 160) || req.ip}`,
    message: { success: false, message },
  });
router.post("/getPasswordOTP", resetLimiter(5, "Too many reset requests. Try again in an hour."), sendResetCode)
router.post("/logout", logout)
router.delete("/delete-account", verifyAuth, deleteAccount)
router.put("/profile", verifyAuth, updateProfile);
router.post("/verify-reset-otp", resetLimiter(15, "Too many attempts. Try again in an hour."), verifyResetOtp)
router.post("/reset-password", resetLimiter(15, "Too many attempts. Try again in an hour."), resetPassword);
// NOT verifyAuth (2026-09-16) — "the single auth API": this now reads BOTH
// the vendor and buyer cookies itself and returns whichever exist together
// (see userProfile.js's own header). The strict "vendor required or 401"
// behavior callers like the dashboard still need lives in the FRONTEND's
// own requireAuth() gate (src/app/api/auth/me/route.ts in the velte repo),
// not here — this route has to stay permissive so the same endpoint also
// serves lenient callers (src/app/api/auth/whoami/route.ts).
router.get("/me", profile)

// Account settings — password change (two-step)
router.post("/change-password/request", verifyAuth, requestPasswordChange);
router.post("/change-password/confirm", verifyAuth, confirmPasswordChange);

// Vendor sectors
router.patch("/sectors", verifyAuth, updateSectors);
router.patch("/role", verifyAuth, updateRole);

// Food vendor settings
router.put("/settings/food", verifyAuth, updateFoodSettings);

export default router;