import express from "express";
import rateLimit from "express-rate-limit";
import { verifyLogisticsAuth } from "../middleware/logisticsAuth.js";
import {
  getSetup,
  completeSetup,
  login,
  logout,
  me,
} from "../controllers/logistics/logisticsAuth.controller.js";

const router = express.Router();

// Browsers reach this API through the frontend's own server, so `req.ip` is
// one shared address for every visitor and an IP key would be a single global
// budget (same reasoning as routes/logistics.routes.js). Each limiter is keyed
// on the thing being protected: the email being tried, or the setup link.
const byEmail = (req) =>
  `e:${String(req.body?.email ?? "").toLowerCase().trim().slice(0, 160) || req.ip}`;
const byToken = (req) =>
  `t:${String(req.params?.token ?? req.body?.token ?? "").slice(0, 100) || req.ip}`;

const limiter = (max, message, key) =>
  rateLimit({
    windowMs: 60 * 60 * 1000,
    max,
    standardHeaders: true,
    legacyHeaders: false,
    keyGenerator: key,
    message: { success: false, message },
  });

router.get("/setup/:token", limiter(60, "Too many requests. Try again later.", byToken), getSetup);
router.post("/setup", limiter(10, "Too many attempts. Try again later.", byToken), completeSetup);
router.post("/login", limiter(20, "Too many attempts. Try again in an hour.", byEmail), login);
router.post("/logout", logout);
router.get("/me", verifyLogisticsAuth, me);

export default router;
