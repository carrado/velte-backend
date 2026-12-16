import { Router } from "express";

import { resolveActor } from "../middleware/resolveActor.js";
import { asBuyerAudience } from "../middleware/buyerAudience.js";
import { verifyAuth } from "../middleware/auth.js";
import {
  createReview,
  finops,
  listCommunity,
  listVendorReviews,
  openDispute,
  postCommunity,
  replyToReview,
  reportCommunity,
} from "../controllers/trust/trust.controller.js";

const router = Router();

router.get("/reviews/:vendorId", listVendorReviews);
router.post("/reviews", resolveActor, asBuyerAudience, createReview);
router.post("/reviews/:id/reply", verifyAuth, replyToReview);
router.post("/disputes", resolveActor, openDispute);
router.get("/community", resolveActor, listCommunity);
router.post("/community", resolveActor, asBuyerAudience, postCommunity);
router.post("/community/:id/report", resolveActor, asBuyerAudience, reportCommunity);
router.get("/finops", verifyAuth, finops);

export default router;
