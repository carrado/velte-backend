import express from "express";
import rateLimit from "express-rate-limit";
import { verifyBuyerAuth } from "../middleware/buyerAuth.js";
import {
  createService,
  listMine,
  removeService,
  searchCasualServices,
  updateService,
} from "../controllers/buyerServices/buyerServices.controller.js";

const router = express.Router();

const searchLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: 30,
  standardHeaders: true,
  legacyHeaders: false,
  message: {
    success: false,
    message: "Too many searches. Please wait a moment and try again.",
  },
});

// Public. Search results are what a buyer is allowed to see about a side
// listing. Everything else on this router needs the owner's own session.
router.post("/search", searchLimiter, searchCasualServices);

// Buyer session only. A vendor's professional catalogue is a different
// account and a different surface; this route is the three-listing side
// offering a buyer can keep beside shopping.
router.use(verifyBuyerAuth);

const writeLimiter = rateLimit({
  windowMs: 60 * 60 * 1000,
  max: 30,
  standardHeaders: true,
  legacyHeaders: false,
  message: {
    success: false,
    message: "Too many service updates. Please wait a little and try again.",
  },
});

router.get("/mine", listMine);
router.post("/", writeLimiter, createService);
router.patch("/:id", writeLimiter, updateService);
router.delete("/:id", writeLimiter, removeService);

export default router;
