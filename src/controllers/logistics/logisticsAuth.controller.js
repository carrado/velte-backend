import jwt from "jsonwebtoken";
import LogisticsFirm from "../../models/LogisticsFirm.model.js";
import { AppError } from "../../middleware/errorHandler.js";
import {
  sessionCookieOptions,
  clearSessionCookieOptions,
} from "../../utils/authCookies.js";
import { hashSetupToken } from "../../services/logisticsApproval.service.js";

// Logistics firm sign-in (Phase 0B). There is no public sign-up: a firm is
// created when Velte approves its BYOL application, and opens the account
// through the one-time link in the approval email (setup below). After that
// it signs in with email + password on its own cookie, `logistics_auth_token`.

const MIN_PASSWORD_LENGTH = 8;

function publicFirm(firm) {
  return {
    id: String(firm._id),
    email: firm.email,
    companyName: firm.companyName,
    phoneNumber: firm.phoneNumber ?? null,
  };
}

function setSession(res, firm) {
  const token = jwt.sign(
    { firmId: firm._id, type: "logistics" },
    process.env.JWT_SECRET,
    { expiresIn: "7d" },
  );
  res.cookie("logistics_auth_token", token, sessionCookieOptions());
}

// A setup link is good when it matches an account that has not been
// activated and has not expired. Everything else is the same "not valid"
// answer, so the endpoint cannot be used to probe which links ever existed.
async function firmForSetupToken(token) {
  if (typeof token !== "string" || token.length < 20 || token.length > 100) {
    return null;
  }
  const firm = await LogisticsFirm.findOne({
    "setup.tokenHash": hashSetupToken(token),
    activatedAt: null,
    "setup.expiresAt": { $gt: new Date() },
  }).select("+setup.tokenHash");
  return firm;
}

// ── GET /api/logistics-auth/setup/:token  (public) ──────────────────────────
// Lets the setup page greet the company by name before it picks a password.
export async function getSetup(req, res, next) {
  try {
    const firm = await firmForSetupToken(req.params.token);
    if (!firm) throw new AppError("This setup link isn't valid or has expired.", 404);
    res.json({
      success: true,
      data: { companyName: firm.companyName, email: firm.email },
    });
  } catch (err) {
    next(err);
  }
}

// ── POST /api/logistics-auth/setup  { token, password } ─────────────────────
// Spends the link: sets the password, activates the account, signs in.
export async function completeSetup(req, res, next) {
  try {
    const { token, password } = req.body ?? {};
    if (typeof password !== "string" || password.length < MIN_PASSWORD_LENGTH) {
      throw new AppError(
        `Password must be at least ${MIN_PASSWORD_LENGTH} characters.`,
        400,
      );
    }

    const firm = await firmForSetupToken(token);
    if (!firm) throw new AppError("This setup link isn't valid or has expired.", 404);
    if (!firm.isActive) {
      throw new AppError(
        "This account has been deactivated. Please contact support.",
        423,
        { blocked: true },
      );
    }

    firm.password = password;
    firm.activatedAt = new Date();
    firm.setup = { tokenHash: null, expiresAt: null };
    await firm.save();

    setSession(res, firm);
    res.json({
      success: true,
      message: "Your account is ready.",
      data: { firm: publicFirm(firm) },
    });
  } catch (err) {
    next(err);
  }
}

// ── POST /api/logistics-auth/login ──────────────────────────────────────────
export async function login(req, res, next) {
  try {
    const email =
      typeof req.body?.email === "string" ? req.body.email.toLowerCase().trim() : "";
    const password = req.body?.password;
    if (!email || typeof password !== "string" || !password) {
      throw new AppError("Email and password are required.", 400);
    }

    const firm = await LogisticsFirm.findOne({ email }).select("+password");
    // Also covers an approved firm that has not set a password yet: it has
    // none to compare, so it reads as invalid like any other miss.
    if (!firm || !firm.activatedAt || !(await firm.comparePassword(password))) {
      throw new AppError("Invalid credentials", 401);
    }

    if (!firm.isActive) {
      throw new AppError(
        "This account has been deactivated. Please contact support.",
        423,
        { blocked: true },
      );
    }

    setSession(res, firm);
    res.json({
      success: true,
      message: "Login successful",
      data: { firm: publicFirm(firm) },
    });
  } catch (err) {
    next(err);
  }
}

// ── POST /api/logistics-auth/logout ─────────────────────────────────────────
export function logout(_req, res) {
  res.clearCookie("logistics_auth_token", clearSessionCookieOptions());
  res.json({ success: true, message: "Logout successful" });
}

// ── GET /api/logistics-auth/me ──────────────────────────────────────────────
export async function me(req, res, next) {
  try {
    const firm = await LogisticsFirm.findById(req.logistics.firmId).lean();
    if (!firm) throw new AppError("Account not found.", 404);
    res.json({
      success: true,
      data: {
        firm: {
          ...publicFirm(firm),
          fleet: firm.fleet,
          coverageCount: firm.coverageAreas?.length ?? 0,
        },
      },
    });
  } catch (err) {
    next(err);
  }
}
