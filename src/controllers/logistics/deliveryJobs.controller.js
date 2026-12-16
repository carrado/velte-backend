import mongoose from "mongoose";
import DeliveryJob from "../../models/DeliveryJob.model.js";
import Order from "../../models/Order.model.js";
import LogisticsFirm from "../../models/LogisticsFirm.model.js";
import { AppError } from "../../middleware/errorHandler.js";
import {
  presentJob,
  acceptJob,
  declineJob,
  startTransit,
  completeDelivery,
} from "../../services/deliveryJobs.service.js";

// The firm's side of delivery jobs (all behind verifyLogisticsAuth, which sets
// req.logistics.firmId). The rules live in services/deliveryJobs.service.js;
// this file turns them into responses.

const TABS = {
  offers: { status: "offered" },
  active: { status: { $in: ["accepted", "picked_up", "in_transit", "delivered"] } },
  history: { status: { $in: ["completed", "declined", "expired", "cancelled"] } },
};
const PAGE_SIZE = 20;

const firmId = (req) => new mongoose.Types.ObjectId(String(req.logistics.firmId));

// Pairs jobs with their orders (one query), which the presenter needs for the
// pickup PIN and the "waiting for the vendor" stage.
async function present(jobs) {
  const orders = await Order.find({ _id: { $in: jobs.map((j) => j.orderId) } });
  const byId = new Map(orders.map((o) => [String(o._id), o]));
  return jobs.map((job) => presentJob(job, byId.get(String(job.orderId))));
}

// GET /api/logistics/jobs?tab=offers|active|history&page=
export async function listJobs(req, res, next) {
  try {
    const tab = TABS[req.query.tab] ? req.query.tab : "offers";
    const page = Math.max(1, parseInt(req.query.page, 10) || 1);
    const filter = { firmId: firmId(req), ...TABS[tab] };
    const sort =
      tab === "offers"
        ? { offerExpiresAt: 1 }
        : tab === "active"
          ? { updatedAt: -1 }
          : { createdAt: -1 };

    const [jobs, total, grouped] = await Promise.all([
      DeliveryJob.find(filter)
        .sort(sort)
        .skip((page - 1) * PAGE_SIZE)
        .limit(PAGE_SIZE),
      DeliveryJob.countDocuments(filter),
      DeliveryJob.aggregate([
        { $match: { firmId: firmId(req) } },
        { $group: { _id: "$status", count: { $sum: 1 } } },
      ]),
    ]);

    const n = Object.fromEntries(grouped.map((g) => [g._id, g.count]));
    const sum = (...keys) => keys.reduce((t, k) => t + (n[k] ?? 0), 0);
    res.json({
      success: true,
      data: {
        jobs: await present(jobs),
        counts: {
          offers: sum("offered"),
          active: sum("accepted", "picked_up", "in_transit", "delivered"),
          history: sum("completed", "declined", "expired", "cancelled"),
        },
        pagination: { page, total, totalPages: Math.max(1, Math.ceil(total / PAGE_SIZE)) },
      },
    });
  } catch (err) {
    next(err);
  }
}

async function ownJobOr404(req) {
  if (!mongoose.isValidObjectId(req.params.id)) throw new AppError("Job not found.", 404);
  const job = await DeliveryJob.findById(req.params.id);
  if (!job || String(job.firmId) !== String(req.logistics.firmId)) {
    throw new AppError("Job not found.", 404);
  }
  return job;
}

// GET /api/logistics/jobs/:id
export async function getJob(req, res, next) {
  try {
    const job = await ownJobOr404(req);
    const [presented] = await present([job]);
    res.json({ success: true, data: { job: presented } });
  } catch (err) {
    next(err);
  }
}

const respondWith = (res, job, order) =>
  res.json({ success: true, data: { job: presentJob(job, order) } });

// POST /api/logistics/jobs/:id/accept
export async function accept(req, res, next) {
  try {
    const { job, order } = await acceptJob(req.logistics.firmId, req.params.id);
    respondWith(res, job, order);
  } catch (err) {
    next(err);
  }
}

// POST /api/logistics/jobs/:id/decline  { reason? }
export async function decline(req, res, next) {
  try {
    const { job, order } = await declineJob(req.logistics.firmId, req.params.id, req.body?.reason);
    respondWith(res, job, order);
  } catch (err) {
    next(err);
  }
}

// POST /api/logistics/jobs/:id/start
export async function start(req, res, next) {
  try {
    const { job, order } = await startTransit(req.logistics.firmId, req.params.id);
    respondWith(res, job, order);
  } catch (err) {
    next(err);
  }
}

// POST /api/logistics/jobs/:id/deliver  { code, note? }
export async function deliver(req, res, next) {
  try {
    const { job, order } = await completeDelivery(req.logistics.firmId, req.params.id, {
      code: req.body?.code,
      note: req.body?.note,
    });
    respondWith(res, job, order);
  } catch (err) {
    next(err);
  }
}

// GET /api/logistics/overview — the dashboard's numbers.
export async function overview(req, res, next) {
  try {
    const id = firmId(req);
    const [byStatus, money, firm, urgent] = await Promise.all([
      DeliveryJob.aggregate([
        { $match: { firmId: id } },
        { $group: { _id: "$status", count: { $sum: 1 } } },
      ]),
      DeliveryJob.aggregate([
        { $match: { firmId: id, status: { $in: ["accepted", "picked_up", "in_transit", "delivered", "completed"] } } },
        {
          $group: {
            _id: {
              bucket: {
                $switch: {
                  branches: [
                    { case: { $eq: ["$payout.status", "paid"] }, then: "paid" },
                    { case: { $in: ["$status", ["delivered", "completed"]] }, then: "releasing" },
                  ],
                  default: "escrow",
                },
              },
            },
            total: { $sum: "$feeKobo" },
          },
        },
      ]),
      LogisticsFirm.findById(id).select("+payout"),
      DeliveryJob.find({ firmId: id, status: { $in: ["offered", "accepted", "picked_up", "in_transit"] } })
        .sort({ offerExpiresAt: 1, updatedAt: -1 })
        .limit(5),
    ]);

    const n = Object.fromEntries(byStatus.map((g) => [g._id, g.count]));
    const total = (key) => money.find((m) => m._id.bucket === key)?.total ?? 0;
    const answered = (n.accepted ?? 0) + (n.picked_up ?? 0) + (n.in_transit ?? 0) + (n.delivered ?? 0) + (n.completed ?? 0);
    const missed = (n.declined ?? 0) + (n.expired ?? 0);

    res.json({
      success: true,
      data: {
        counts: {
          offers: n.offered ?? 0,
          active: (n.accepted ?? 0) + (n.picked_up ?? 0) + (n.in_transit ?? 0) + (n.delivered ?? 0),
          completed: n.completed ?? 0,
        },
        earnings: {
          paidKobo: total("paid"),
          // Delivered or finished, waiting on the buyer's confirmation or the transfer.
          pendingKobo: total("releasing"),
          // Accepted but not yet delivered.
          inProgressKobo: total("escrow"),
        },
        acceptanceRate: answered + missed === 0 ? null : Math.round((answered / (answered + missed)) * 100),
        hasPayoutAccount: Boolean(firm?.payout?.recipientCode),
        queue: await present(urgent),
      },
    });
  } catch (err) {
    next(err);
  }
}
