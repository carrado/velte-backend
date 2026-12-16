import express from "express";
import rateLimit from "express-rate-limit";
import { verifyBuyerAuth } from "../middleware/buyerAuth.js";
import { quote } from "../controllers/logistics/deliveryQuote.controller.js";

const router = express.Router();

router.use(verifyBuyerAuth);

// Keyed on the signed-in buyer: the BFF is one IP, so an IP key would be one
// shared budget for everybody.
const quoteLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 120,
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: (req) => `dq:${req.buyer?.buyerId ?? req.ip}`,
  message: { success: false, message: "Too many price checks. Please wait a moment." },
});

router.post("/quote", quoteLimiter, quote);

export default router;
