import express from "express";
import rateLimit from "express-rate-limit";

import { verifyBuyerAuth } from "../middleware/buyerAuth.js";
import {
  getBuyerBanks,
  resolveBuyerAccount,
  saveBuyerPayoutAccount,
} from "../controllers/buyerPayouts/buyerPayout.controller.js";

const router = express.Router();

router.use(verifyBuyerAuth);

const saveLimiter = rateLimit({
  windowMs: 60 * 60 * 1000,
  max: 10,
  standardHeaders: true,
  legacyHeaders: false,
  message: {
    success: false,
    message: "Too many attempts. Please try again in an hour.",
  },
});

const resolveLimiter = rateLimit({
  windowMs: 60 * 60 * 1000,
  max: 30,
  standardHeaders: true,
  legacyHeaders: false,
  message: {
    success: false,
    message: "Too many lookups. Please try again in a little while.",
  },
});

router.get("/banks", getBuyerBanks);
router.post("/resolve", resolveLimiter, resolveBuyerAccount);
router.post("/", saveLimiter, saveBuyerPayoutAccount);

export default router;
