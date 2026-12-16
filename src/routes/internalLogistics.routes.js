import express from "express";
import mongoose from "mongoose";
import { verifyInternalSecret } from "../middleware/internalSecret.js";
import { AppError } from "../middleware/errorHandler.js";
import {
  approveApplication,
  rejectApplication,
} from "../services/logisticsApproval.service.js";

const router = express.Router();

router.use(verifyInternalSecret);

function applicationId(req) {
  if (!mongoose.isValidObjectId(req.params.id)) {
    throw new AppError("Application not found.", 404);
  }
  return req.params.id;
}

// POST /api/internal/logistics-applications/:id/approve  { note? }
router.post("/:id/approve", async (req, res, next) => {
  try {
    const data = await approveApplication(applicationId(req), {
      note: req.body?.note,
    });
    res.json({ success: true, data });
  } catch (err) {
    next(err);
  }
});

// POST /api/internal/logistics-applications/:id/reject  { note? }
router.post("/:id/reject", async (req, res, next) => {
  try {
    const data = await rejectApplication(applicationId(req), {
      note: req.body?.note,
    });
    res.json({ success: true, data });
  } catch (err) {
    next(err);
  }
});

export default router;
