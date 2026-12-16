import express from "express";

import { resolveActor } from "../middleware/resolveActor.js";
import {
  closeJob,
  createJob,
  getJob,
  listMyJobs,
  listOpenJobs,
} from "../controllers/hub/jobs.controller.js";

const router = express.Router();

router.get("/", resolveActor, listOpenJobs);
router.get("/mine", resolveActor, listMyJobs);
router.get("/:id", resolveActor, getJob);
router.post("/", resolveActor, createJob);
router.post("/:id/close", resolveActor, closeJob);

export default router;
