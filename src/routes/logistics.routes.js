import express from "express";
import rateLimit from "express-rate-limit";
import { resolveActor } from "../middleware/resolveActor.js";
import {
  applyAsLogisticsProvider,
  checkDelivery,
  getCompanyInvite,
  inviteCompany,
  suggestRider,
} from "../controllers/logistics/logistics.controller.js";

const router = express.Router();

// Every write below creates a row, and two of them send an email or an SMS to
// a third party at Velte's cost — so each is bounded.
//
// The keys are NOT the IP. Browsers reach this API through the frontend's own
// server, so `req.ip` is one shared address for every user and an IP key
// would be a single global budget. Each limiter is keyed on the thing that
// is actually being protected: the signed-in account, or the link's token.
const limiter = (max, message, key) =>
  rateLimit({
    windowMs: 60 * 60 * 1000,
    max, // a number, or (req) => number
    standardHeaders: true,
    legacyHeaders: false,
    keyGenerator: key,
    message: { success: false, message },
  });

const byActor = (req) => (req.actor ? `${req.actor.type}:${req.actor.id}` : `ip:${req.ip}`);
const byToken = (req) => `t:${String(req.params?.token ?? req.body?.token ?? "").slice(0, 80) || req.ip}`;

// Applying is a once-ever action; this is generous for typos. Keyed on the
// invite link when there is one, otherwise the signed-in account. A visitor
// with neither (the public "sign up as a logistics firm" form) has nothing
// per-person to key on, so they share one bucket: wider, but still a ceiling
// on how much junk can reach the review queue in an hour.
const applyLimiter = limiter(
  (req) => (req.body?.inviteToken || req.actor ? 5 : 30),
  "Too many attempts. Please try again in an hour.",
  (req) =>
    req.body?.inviteToken
      ? byToken({ params: { token: req.body.inviteToken } })
      : req.actor
        ? byActor(req)
        : "anon-apply",
);
// A buyer inviting a company or naming a rider.
const inviteLimiter = limiter(10, "Too many invitations. Please try again in an hour.", byActor);
// Public link lookups — the pages that open from an email or SMS.
const lookupLimiter = limiter(60, "Too many requests. Please try again later.", byToken);

// resolveActor runs first on the keyed-by-account routes so the limiter can
// see who is asking.
router.post("/", resolveActor, applyLimiter, applyAsLogisticsProvider);

router.post("/company-invites", resolveActor, inviteLimiter, inviteCompany);
router.get("/company-invites/:token", lookupLimiter, getCompanyInvite);

// Public (a guest browsing a product asks too). Keyed on one shared bucket for
// the same reason the anonymous apply form is: the BFF is one IP.
router.post(
  "/delivery-check",
  limiter(600, "Too many requests. Please try again later.", () => "delivery-check"),
  checkDelivery,
);
router.post("/riders/suggest", resolveActor, inviteLimiter, suggestRider);

export default router;
