// Logistics onboarding for BYOL (Bring Your Own Logistics).
//
// Three ways in, all of which only RECORD something — approval is a human
// decision made later, so nothing here makes a courier discoverable or
// bookable on its own:
//
//  1. A logistics COMPANY applies (full KYC) — directly, or from the link in
//     an invite email a buyer triggered.
//  2. A buyer INVITES a company with just a name and an email.
//  3. A buyer names a personal dispatch RIDER (name + phone). There is no rider
//     sign-up or page: the rider is just texted that they were chosen, and the
//     details are kept on the order only until it is fully resolved.

import crypto from "crypto";
import mongoose from "mongoose";
import Product from "../../models/Product.model.js";
import { evaluateOwnLogistics } from "../../utils/deliveryRules.js";
import Buyer from "../../models/Buyer.model.js";
import User from "../../models/Users.js";
import LogisticsProvider, {
  LOGISTICS_ID_TYPES,
  LOGISTICS_SERVICES,
} from "../../models/LogisticsProvider.model.js";
import LogisticsInvite from "../../models/LogisticsInvite.model.js";
import RiderNotice from "../../models/RiderNotice.model.js";
import { AppError } from "../../middleware/errorHandler.js";
import { clientOrigin } from "../../helpers/shortLinks.js";
import { sendLogisticsInviteEmail } from "../../helpers/emailSender.js";
import { sendRiderOrderAlertSms } from "../../helpers/riderSms.js";
import { displayNgPhone, normalizeNgMobile } from "../../utils/ngPhone.js";

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const DAY_MS = 24 * 60 * 60 * 1000;
const COMPANY_INVITE_DAYS = 14;
const RIDER_TEXT_COOLDOWN_MS = 10 * 60 * 1000;

const newToken = () => crypto.randomBytes(24).toString("base64url");
const clean = (v, max) => String(v ?? "").trim().slice(0, max);

// Free text from a buyer that ends up in an SMS or an email: one line, no
// control characters.
const oneLine = (v, max) =>
  clean(v, max * 2)
    .replace(/[\u0000-\u001f\u007f]+/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, max);

function requireActor(req) {
  if (!req.actor) throw new AppError("Sign in to continue.", 401);
  return req.actor;
}

/** Who is inviting, as the recipient will read it. A buyer's phone only
 *  counts once they have verified it: the recipient is told "call this
 *  number", so it has to be one that provably belongs to that person. */
async function describeInviter(actor) {
  if (actor.type === "buyer") {
    const buyer = await Buyer.findById(actor.id)
      .select("name phone phoneVerified")
      .lean();
    if (!buyer) throw new AppError("Account not found.", 404);
    const phone = buyer.phoneVerified ? buyer.phone : null;
    return {
      kind: "buyer",
      id: actor.id,
      name: oneLine(buyer.name, 60) || "A Velte buyer",
      phone: phone ? displayNgPhone(normalizeNgMobile(phone) ?? phone) : null,
    };
  }
  const vendor = await User.findById(actor.id)
    .select("name phone company")
    .lean();
  if (!vendor) throw new AppError("Account not found.", 404);
  return {
    kind: "vendor",
    id: actor.id,
    name: oneLine(vendor.company?.name || vendor.name, 60) || "A Velte vendor",
    phone: vendor.phone
      ? displayNgPhone(normalizeNgMobile(vendor.phone) ?? vendor.phone)
      : null,
  };
}

// ── POST /api/logistics-providers  (company application + KYC) ──────────────

export async function applyAsLogisticsProvider(req, res, next) {
  try {
    const inviteToken = clean(req.body?.inviteToken, 80);
    let invite = null;
    if (inviteToken) {
      invite = await LogisticsInvite.findOne({ token: inviteToken });
      if (!invite) throw new AppError("This invitation link isn't valid.", 404);
      if (invite.status === "submitted") {
        throw new AppError("This invitation has already been used.", 409);
      }
      if (invite.expiresAt < new Date()) {
        throw new AppError(
          "This invitation has expired. Ask the buyer to send a new one.",
          410,
        );
      }
    }
    // A direct application (the "sign up as a logistics firm" path) needs no
    // account: it only queues a pending row for Velte to review, and nothing
    // goes live on its own. `submittedBy` is recorded when a session exists.

    const businessName = clean(req.body?.businessName, 100) || invite?.companyName || "";
    // On an invite the email is the one the invite went to — never retyped, or
    // the link could be used to register an address nobody invited.
    const contactEmail = (invite?.email ?? clean(req.body?.contactEmail, 160)).toLowerCase();
    const phone = clean(req.body?.phone, 30).replace(/[^\d+]/g, "");
    const coverageArea = clean(req.body?.coverageArea, 60);
    const description = clean(req.body?.description, 1100);
    const services = Array.isArray(req.body?.services)
      ? [...new Set(req.body.services.map((s) => String(s)))]
      : [];
    const registrationNumber = clean(req.body?.registrationNumber, 30);
    const businessAddress = clean(req.body?.businessAddress, 200);
    const directorName = clean(req.body?.directorName, 80);
    const idType = clean(req.body?.idType, 30);
    const idNumber = clean(req.body?.idNumber, 40);

    if (businessName.length < 2) throw new AppError("Enter your business name.", 400);
    if (!EMAIL_RE.test(contactEmail)) throw new AppError("Enter a valid contact email.", 400);
    if (phone.replace(/\D/g, "").length < 10) throw new AppError("Enter a valid phone number.", 400);
    if (coverageArea.length < 2) throw new AppError("Select your service coverage area.", 400);
    if (services.length === 0 || services.some((s) => !LOGISTICS_SERVICES.includes(s))) {
      throw new AppError("Choose at least one delivery service.", 400);
    }
    if (description.length > 1000) {
      throw new AppError("Keep the description under 1000 characters.", 400);
    }
    if (registrationNumber.length < 4) {
      throw new AppError("Enter your CAC registration number.", 400);
    }
    if (businessAddress.length < 5) throw new AppError("Enter your business address.", 400);
    if (directorName.length < 2) throw new AppError("Enter the director's full name.", 400);
    if (!LOGISTICS_ID_TYPES.includes(idType)) throw new AppError("Choose an ID type.", 400);
    if (idNumber.length < 5) throw new AppError("Enter the ID number.", 400);

    // One open application per email. A second submit while the first is
    // still waiting is almost always a double tap, not a second business.
    const open = await LogisticsProvider.exists({ contactEmail, status: "pending" });
    if (open) {
      throw new AppError(
        "We already have an application from this email. We will be in touch once it has been reviewed.",
        409,
      );
    }

    const application = await LogisticsProvider.create({
      businessName,
      contactEmail,
      phone,
      coverageArea,
      services,
      description,
      registrationNumber,
      businessAddress,
      directorName,
      idType,
      idNumber,
      inviteId: invite?._id ?? null,
      submittedBy: req.actor ? { id: req.actor.id, kind: req.actor.type } : undefined,
    });

    if (invite) {
      invite.status = "submitted";
      invite.providerId = application._id;
      await invite.save();
    }

    res.status(201).json({
      success: true,
      data: { id: String(application._id), status: application.status },
    });
  } catch (err) {
    next(err);
  }
}

// ── POST /api/logistics-providers/company-invites  (buyer suggests a company) ─

export async function inviteCompany(req, res, next) {
  try {
    const actor = requireActor(req);
    const companyName = oneLine(req.body?.companyName, 100);
    const email = clean(req.body?.email, 160).toLowerCase();

    if (companyName.length < 2) throw new AppError("Enter the company's name.", 400);
    if (!EMAIL_RE.test(email)) throw new AppError("Enter a valid company email.", 400);

    const inviter = await describeInviter(actor);

    // Already through (or in) the door — no point emailing them again.
    const known = await LogisticsProvider.findOne({
      contactEmail: email,
      status: { $in: ["pending", "approved"] },
    })
      .select("status")
      .lean();
    if (known) {
      return res.json({
        success: true,
        data: {
          status: known.status === "approved" ? "already_onboarded" : "already_applied",
        },
      });
    }

    // An invite sent in the last couple of weeks is still good.
    const live = await LogisticsInvite.findOne({
      email,
      status: "sent",
      expiresAt: { $gt: new Date() },
    })
      .select("_id")
      .lean();
    if (live) {
      return res.json({ success: true, data: { status: "already_invited" } });
    }

    const invite = await LogisticsInvite.create({
      companyName,
      email,
      token: newToken(),
      expiresAt: new Date(Date.now() + COMPANY_INVITE_DAYS * DAY_MS),
      invitedBy: { id: inviter.id, kind: inviter.kind, name: inviter.name },
    });

    try {
      await sendLogisticsInviteEmail({
        to: email,
        companyName,
        inviterName: inviter.name,
        inviteUrl: `${clientOrigin()}/logistics/join/${invite.token}`,
        expiresInDays: COMPANY_INVITE_DAYS,
      });
    } catch {
      // The invite never left, so it must not sit there blocking a retry.
      await LogisticsInvite.deleteOne({ _id: invite._id });
      throw new AppError(
        "We couldn't send the invitation email. Check the address and try again.",
        502,
      );
    }

    res.status(201).json({ success: true, data: { status: "invited" } });
  } catch (err) {
    next(err);
  }
}

// ── GET /api/logistics-providers/company-invites/:token  (public) ───────────

export async function getCompanyInvite(req, res, next) {
  try {
    const invite = await LogisticsInvite.findOne({ token: clean(req.params.token, 80) })
      .select("companyName email status expiresAt invitedBy")
      .lean();
    if (!invite) throw new AppError("This invitation link isn't valid.", 404);
    res.json({
      success: true,
      data: {
        companyName: invite.companyName,
        email: invite.email,
        status: invite.status,
        expired: invite.expiresAt < new Date(),
        invitedBy: invite.invitedBy?.name || null,
      },
    });
  } catch (err) {
    next(err);
  }
}

// ── POST /api/logistics-providers/delivery-check  (public) ──────────────────
//
// Where may a buyer use their own rider, or collect in person? Only inside the
// vendor's state, and a rider only when it is close. Anything across a state
// border is a logistics company. Answers with the verdict only — the vendor's
// coordinates stay on the server.

async function vendorForProduct(productId) {
  if (!mongoose.isValidObjectId(productId)) {
    throw new AppError("That listing isn't valid.", 400);
  }
  const product = await Product.findById(productId).select("vendorId").lean();
  if (!product) throw new AppError("That listing no longer exists.", 404);
  const vendor = await User.findById(product.vendorId)
    .select("state company geo")
    .lean();
  if (!vendor) throw new AppError("That store no longer exists.", 404);
  return vendor;
}

export async function checkDelivery(req, res, next) {
  try {
    const vendor = await vendorForProduct(String(req.body?.productId ?? ""));
    const v = evaluateOwnLogistics({ vendor, state: req.body?.state, coords: null });
    res.json({
      success: true,
      data: {
        vendorState: v.vendorState,
        needsState: v.needsState,
        sameState: v.sameState,
        personalRider: v.personalRider,
        pickup: v.pickup,
        reason: v.reason,
      },
    });
  } catch (err) {
    next(err);
  }
}

// ── POST /api/logistics-providers/riders/suggest  (buyer names a rider) ─────
//
// A personal rider never signs up and never visits a page. The buyer gives a
// name and a number; the rider gets one text saying who chose them, with the
// buyer's verified number to call. The rider's details live on the ORDER (and
// are scrubbed when it resolves — see jobs/riderCleanup.job.js); the only
// other trace is a phone + timestamp in RiderNotice that expires by itself.

export async function suggestRider(req, res, next) {
  try {
    const actor = requireActor(req);
    const name = oneLine(req.body?.name, 80);
    const phone = normalizeNgMobile(req.body?.phone);
    const productTitle = oneLine(req.body?.productTitle, 80);
    const vendorName = oneLine(req.body?.vendorName, 60);

    if (name.length < 2) throw new AppError("Enter the rider's name.", 400);
    if (!phone) throw new AppError("Enter a valid Nigerian phone number for the rider.", 400);

    // A personal rider is only for deliveries inside the vendor's state. The
    // product page already disables the option elsewhere; this stops a rider
    // being texted for a delivery that would be refused at checkout anyway.
    const vendor = await vendorForProduct(String(req.body?.productId ?? ""));
    const verdict = evaluateOwnLogistics({ vendor, state: req.body?.state, coords: null });
    if (!verdict.personalRider) throw new AppError(verdict.reason, 400);

    const inviter = await describeInviter(actor);
    if (!inviter.phone) {
      // The rider is told "call this number". An unverified one would send
      // them to a stranger.
      throw new AppError(
        "Verify your phone number before adding a rider, so the rider can reach you.",
        403,
      );
    }
    if (normalizeNgMobile(inviter.phone) === phone) {
      throw new AppError("The rider's number can't be your own.", 400);
    }

    // A number texted a moment ago is not texted again: the first message is
    // still on their phone, and a stranger's number is not a place to repeat
    // ourselves.
    const now = new Date();
    const recent = await RiderNotice.findOne({ phone }).lean();
    if (recent && now.getTime() - recent.lastTextedAt.getTime() < RIDER_TEXT_COOLDOWN_MS) {
      return res.json({ success: true, data: { status: "already_notified", riderName: name } });
    }

    try {
      await sendRiderOrderAlertSms({ rider: { phone }, inviter, productTitle, vendorName });
    } catch (err) {
      console.error(`[logistics] rider SMS failed for ${phone}:`, err?.message ?? err);
      throw new AppError("We couldn't text the rider. Check the number and try again.", 502);
    }
    await RiderNotice.updateOne({ phone }, { $set: { lastTextedAt: now } }, { upsert: true });

    res.status(201).json({ success: true, data: { status: "notified", riderName: name } });
  } catch (err) {
    next(err);
  }
}