import crypto from "crypto";
import LogisticsProvider from "../models/LogisticsProvider.model.js";
import LogisticsFirm, {
  FLEET_VEHICLE_TYPES,
} from "../models/LogisticsFirm.model.js";
import { AppError } from "../middleware/errorHandler.js";
import { clientOrigin } from "../helpers/shortLinks.js";
import { sendLogisticsApprovedEmail } from "../helpers/logisticsEmails.js";

// Turning a reviewed BYOL application into a logistics firm account.
//
// Review itself is a human decision made outside this API (the super admin
// panel). When a reviewer approves, this creates the account — prefilled from
// the application they just vetted — and emails the firm a one-time link to
// choose a password. Nobody can sign in as a firm without going through it.

export const SETUP_LINK_DAYS = 7;
const DAY_MS = 24 * 60 * 60 * 1000;

export const hashSetupToken = (token) =>
  crypto.createHash("sha256").update(String(token)).digest("hex");

function newSetupLink() {
  const token = crypto.randomBytes(32).toString("base64url");
  return {
    token,
    tokenHash: hashSetupToken(token),
    expiresAt: new Date(Date.now() + SETUP_LINK_DAYS * DAY_MS),
    url: `${clientOrigin()}/logistics/setup/${token}`,
  };
}

/** Application services -> fleet vehicle types ("others" has no equivalent). */
function fleetTypesFrom(services) {
  return [...new Set((services ?? []).filter((s) => FLEET_VEHICLE_TYPES.includes(s)))];
}

/**
 * Approves an application: creates the firm account, emails the setup link,
 * then marks the application approved. The email goes first so a failure
 * leaves the application pending to retry, rather than approved with nobody
 * able to sign in.
 *
 * Safe to call again for an approved application whose firm never activated:
 * it issues a fresh link (the old one stops working). An activated firm is
 * never touched.
 */
export async function approveApplication(applicationId, { note } = {}) {
  const application = await LogisticsProvider.findById(applicationId);
  if (!application) throw new AppError("Application not found.", 404);
  if (application.status === "rejected") {
    throw new AppError("This application was rejected.", 409);
  }

  const link = newSetupLink();
  let firm = await LogisticsFirm.findOne({ applicationId: application._id }).select(
    "+setup.tokenHash",
  );

  if (firm?.activatedAt) {
    throw new AppError("This firm has already set up its account.", 409);
  }

  const clash = await LogisticsFirm.exists({
    email: application.contactEmail,
    applicationId: { $ne: application._id },
  });
  if (clash) {
    throw new AppError("A logistics account already exists for this email.", 409);
  }

  const created = !firm;
  if (created) {
    firm = new LogisticsFirm({
      applicationId: application._id,
      email: application.contactEmail,
      companyName: application.businessName,
      phoneNumber: application.phone,
      fleet: { types: fleetTypesFrom(application.services) },
    });
  }
  firm.setup = { tokenHash: link.tokenHash, expiresAt: link.expiresAt };
  await firm.save();

  try {
    await sendLogisticsApprovedEmail({
      to: firm.email,
      companyName: firm.companyName,
      setupUrl: link.url,
      expiresInDays: SETUP_LINK_DAYS,
    });
  } catch {
    if (created) await LogisticsFirm.deleteOne({ _id: firm._id });
    throw new AppError(
      "The approval email could not be sent, so the application stays pending. Try again.",
      502,
    );
  }

  application.status = "approved";
  application.reviewedAt = new Date();
  if (note) application.reviewNote = String(note).slice(0, 500);
  await application.save();

  return { firmId: String(firm._id), status: application.status };
}

export async function rejectApplication(applicationId, { note } = {}) {
  const application = await LogisticsProvider.findById(applicationId);
  if (!application) throw new AppError("Application not found.", 404);
  if (application.status === "approved") {
    throw new AppError("This application was already approved.", 409);
  }
  application.status = "rejected";
  application.reviewedAt = new Date();
  application.reviewNote = note ? String(note).slice(0, 500) : null;
  await application.save();
  return { status: application.status };
}
