import User from "../../models/Users.js";
import { AppError } from "../../middleware/errorHandler.js";
import { sessionCookieOptions } from "../../utils/authCookies.js";
import { signSessionToken } from "../../utils/sessionToken.js";

// PATCH /auth/role — switch the account's activeRole. Reissues the single
// auth_token cookie with the new role so the UI routes on it immediately.
export const updateRole = async (req, res, next) => {
  try {
    const { role } = req.body || {};
    const allowed = ["buyer", "vendor", "provider", "employer", "seeker"];
    if (!allowed.includes(role)) {
      return next(new AppError("Invalid role", 400));
    }
    const user = await User.findById(req.user.userId);
    if (!user) return next(new AppError("Account not found", 404));
    if (!user.roles || !user.roles[role]) {
      return next(new AppError("Role not available on this account", 403));
    }
    user.activeRole = role;
    await user.save();
    const token = await signSessionToken(user, { activeRole: role });
    res.cookie("auth_token", token, sessionCookieOptions());
    res.json({
      success: true,
      data: { activeRole: user.activeRole, roles: user.roles },
    });
  } catch (err) {
    next(err);
  }
};
