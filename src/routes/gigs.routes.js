import express from "express";

import { resolveActor } from "../middleware/resolveActor.js";
import { asBuyerAudience } from "../middleware/buyerAudience.js";
import {
  listGigs,
  getGigDetails,
  createGig,
  applyForGig,
  listMyBuyerGigs,
  submitGigWork,
  assignGig,
  approveGigWork,
  declineGigProof,
  listPostedGigs,
  quoteGigCharge,
  confirmGigPayment,
  payGig,
  cancelGig,
  updateGig,
} from "../controllers/hub/gigs.controller.js";

const router = express.Router();

// Public / Buyer browsing
router.get("/", resolveActor, listGigs);
router.get("/mine", resolveActor, asBuyerAudience, listMyBuyerGigs);
router.get("/posted", resolveActor, listPostedGigs);
router.get("/:id", resolveActor, getGigDetails);

// Actions
router.post("/quote", resolveActor, quoteGigCharge);
router.post("/confirm", resolveActor, confirmGigPayment);
router.post("/", resolveActor, createGig);
router.post("/:id/pay", resolveActor, payGig);
router.post("/:id/cancel", resolveActor, cancelGig);
router.post("/:id/apply", resolveActor, asBuyerAudience, applyForGig);
router.post("/:id/submit", resolveActor, asBuyerAudience, submitGigWork);
router.post("/:id/assign", resolveActor, assignGig);
router.post("/:id/approve", resolveActor, approveGigWork);
router.post("/:id/decline-proof", resolveActor, declineGigProof);
router.patch("/:id", resolveActor, updateGig);

export default router;

