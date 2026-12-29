import Store from "../../models/Store.model.js";
import User from "../../models/Users.js";
import JobPosting from "../../models/JobPosting.model.js";
import { AppError } from "../../middleware/errorHandler.js";
import { actingVendorId } from "../../utils/actingVendor.js";

const EMPLOYMENT_TYPES = new Set([
  "full_time",
  "part_time",
  "contract",
  "internship",
]);
const WORK_MODES = new Set(["remote", "on-site", "hybrid"]);
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function presentJob(job, { isOwner = false } = {}) {
  const closed =
    job.status === "closed" ||
    (job.status === "open" &&
      job.deadline &&
      new Date(job.deadline).getTime() < Date.now());
  return {
    id: String(job._id),
    title: job.title,
    description: job.description,
    employmentType: job.employmentType,
    workMode: job.workMode,
    location: job.location,
    salaryMinKobo: job.salaryMinKobo,
    salaryMaxKobo: job.salaryMaxKobo,
    salaryPeriod: job.salaryPeriod,
    salaryNegotiable: Boolean(job.salaryNegotiable),
    // Closed jobs don't expose the poster's email anywhere.
    ...(closed && !isOwner ? {} : { applicationEmail: job.applicationEmail }),
    deadline: job.deadline,
    status: closed ? "closed" : job.status,
    createdAt: job.createdAt,
  };
}

async function businessFor(vendorId) {
  const [store, user] = await Promise.all([
    Store.findOne({ vendorId }).select("name handle avatar").lean(),
    User.findById(vendorId).select("name avatar company").lean(),
  ]);
  return {
    name: store?.name || user?.company?.name || user?.name || "Verified business",
    handle: store?.handle || null,
    avatar: store?.avatar || user?.avatar || null,
  };
}

export async function listOpenJobs(req, res, next) {
  try {
    const jobs = await JobPosting.find({ status: "open" })
      .sort({ createdAt: -1 })
      .limit(60)
      .lean();

    const vendorIds = [...new Set(jobs.map((job) => String(job.vendorId)))];
    const [stores, users] = await Promise.all([
      vendorIds.length
        ? Store.find({ vendorId: { $in: vendorIds } })
            .select("vendorId name handle avatar")
            .lean()
        : [],
      vendorIds.length
        ? User.find({ _id: { $in: vendorIds } })
            .select("name avatar company")
            .lean()
        : [],
    ]);
    const storeMap = new Map(stores.map((store) => [String(store.vendorId), store]));
    const userMap = new Map(users.map((user) => [String(user._id), user]));

    res.json({
      success: true,
      data: {
        jobs: jobs.map((job) => {
          const store = storeMap.get(String(job.vendorId));
          const user = userMap.get(String(job.vendorId));
          return {
            ...presentJob(job),
            business: {
              name:
                store?.name ||
                user?.company?.name ||
                user?.name ||
                "Verified business",
              handle: store?.handle || null,
              avatar: store?.avatar || user?.avatar || null,
            },
          };
        }),
      },
    });
  } catch (err) {
    next(err);
  }
}

export async function listMyJobs(req, res, next) {
  try {
    const vendorId = await actingVendorId(req);
    if (!vendorId) {
      throw new AppError("Only a vendor can view posted jobs.", 403);
    }

    const jobs = await JobPosting.find({ vendorId })
      .sort({ createdAt: -1 })
      .lean();

    res.json({ success: true, data: { jobs: jobs.map((job) => presentJob(job, { isOwner: true })) } });
  } catch (err) {
    next(err);
  }
}

export async function createJob(req, res, next) {
  try {
    const vendorId = await actingVendorId(req);
    if (!vendorId) {
      throw new AppError("Only a vendor can post a job.", 403);
    }

    const {
      title,
      description,
      employmentType,
      workMode = "on-site",
      location = "",
      salaryMinKobo = null,
      salaryMaxKobo = null,
      salaryPeriod = "month",
      salaryNegotiable = false,
      applicationEmail,
      deadline = null,
    } = req.body || {};

    const role = typeof title === "string" ? title.trim() : "";
    const details = typeof description === "string" ? description.trim() : "";
    const email =
      typeof applicationEmail === "string"
        ? applicationEmail.trim().toLowerCase()
        : "";

    if (role.length < 5) {
      throw new AppError("The job title needs at least 5 characters.", 400);
    }
    if (details.length < 20) {
      throw new AppError(
        "Describe the role in at least a few sentences.",
        400,
      );
    }
    if (!EMPLOYMENT_TYPES.has(employmentType)) {
      throw new AppError("Choose the kind of employment.", 400);
    }
    if (!WORK_MODES.has(workMode)) {
      throw new AppError("Choose where the work happens.", 400);
    }
    if (!EMAIL_RE.test(email)) {
      throw new AppError("Add the email applications should go to.", 400);
    }
    if (!["month", "year"].includes(salaryPeriod)) {
      throw new AppError("Choose whether pay is monthly or yearly.", 400);
    }

    const negotiable = Boolean(salaryNegotiable);
    const min =
      salaryMinKobo == null || salaryMinKobo === ""
        ? null
        : Number(salaryMinKobo);
    const max =
      salaryMaxKobo == null || salaryMaxKobo === ""
        ? null
        : Number(salaryMaxKobo);

    if (!negotiable) {
      if (!(min > 0)) {
        throw new AppError("Add a salary, or mark pay as negotiable.", 400);
      }
      if (max != null && (!(max > 0) || max < min)) {
        throw new AppError("The top of the salary range is below the start.", 400);
      }
    }

    const place =
      workMode === "remote"
        ? location.trim() || "Remote"
        : location.trim() || "Nigeria";

    const store = await Store.findOne({ vendorId }).select("_id").lean();

    const job = await JobPosting.create({
      vendorId,
      storeId: store?._id || null,
      title: role,
      description: details,
      employmentType,
      workMode,
      location: place,
      salaryMinKobo: negotiable ? null : min,
      salaryMaxKobo: negotiable ? null : max,
      salaryPeriod,
      salaryNegotiable: negotiable,
      applicationEmail: email,
      deadline: deadline ? new Date(deadline) : null,
      status: "open",
    });

    res.status(201).json({ success: true, data: presentJob(job) });
  } catch (err) {
    next(err);
  }
}

export async function getJob(req, res, next) {
  try {
    const job = await JobPosting.findById(req.params.id).lean();
    if (!job) throw new AppError("Job not found.", 404);

    const vendorId = await actingVendorId(req);
    if (vendorId && String(job.vendorId) === vendorId) {
      res.json({ success: true, data: presentJob(job, { isOwner: true }) });
      return;
    }

    if (job.status !== "open") {
      throw new AppError("This job is no longer open.", 404);
    }

    res.json({
      success: true,
      data: {
        ...presentJob(job),
        business: await businessFor(job.vendorId),
      },
    });
  } catch (err) {
    next(err);
  }
}

export async function closeJob(req, res, next) {
  try {
    const vendorId = await actingVendorId(req);
    if (!vendorId) {
      throw new AppError("Only a vendor can close a job.", 403);
    }

    const job = await JobPosting.findById(req.params.id);
    if (!job) throw new AppError("Job not found.", 404);
    if (String(job.vendorId) !== vendorId) {
      throw new AppError("You can only close your own jobs.", 403);
    }

    job.status = "closed";
    await job.save();

    res.json({ success: true, data: presentJob(job, { isOwner: true }) });
  } catch (err) {
    next(err);
  }
}
