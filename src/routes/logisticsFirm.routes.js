import express from "express";
import rateLimit from "express-rate-limit";
import { verifyLogisticsAuth } from "../middleware/logisticsAuth.js";
import {
  listCoverage,
  addCoverage,
  updateCoverage,
  removeCoverage,
  getFleet,
  updateFleet,
} from "../controllers/logistics/logisticsFirm.controller.js";
import {
  listJobs,
  getJob,
  accept,
  decline,
  start,
  deliver,
  overview,
} from "../controllers/logistics/deliveryJobs.controller.js";
import {
  getBanks,
  getPayout,
  resolve as resolvePayout,
  savePayout,
  removePayout,
} from "../controllers/logistics/logisticsPayout.controller.js";

const router = express.Router();

router.use(verifyLogisticsAuth);

// Keyed on the signed-in firm, which is what is being protected.
const byFirm = (req) => `f:${req.logistics?.firmId ?? req.ip}`;
const limiter = (max, message) =>
  rateLimit({
    windowMs: 60 * 60 * 1000,
    max,
    standardHeaders: true,
    legacyHeaders: false,
    keyGenerator: byFirm,
    message: { success: false, message },
  });

const writeLimiter = limiter(120, "Too many changes. Try again later.");
// Job actions are frequent on a busy day, but a wrong delivery code is a
// guess — those are also capped per job inside the service.
const jobLimiter = limiter(600, "Too many requests. Try again later.");
// Saving or previewing a bank account is a Paystack lookup on a typed number.
const payoutLimiter = limiter(20, "Too many attempts. Try again in an hour.");

router.get("/coverage", listCoverage);
router.post("/coverage", writeLimiter, addCoverage);
router.patch("/coverage/:id", writeLimiter, updateCoverage);
router.delete("/coverage/:id", writeLimiter, removeCoverage);

router.get("/fleet", getFleet);
router.patch("/fleet", writeLimiter, updateFleet);

router.get("/overview", overview);
router.get("/jobs", listJobs);
router.get("/jobs/:id", getJob);
router.post("/jobs/:id/accept", jobLimiter, accept);
router.post("/jobs/:id/decline", jobLimiter, decline);
router.post("/jobs/:id/start", jobLimiter, start);
router.post("/jobs/:id/deliver", jobLimiter, deliver);

router.get("/payout/banks", getBanks);
router.get("/payout", getPayout);
router.post("/payout/resolve", payoutLimiter, resolvePayout);
router.post("/payout", payoutLimiter, savePayout);
router.delete("/payout", payoutLimiter, removePayout);

export default router;
