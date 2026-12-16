import mongoose from "mongoose";
import jwt from "jsonwebtoken";

import Gig from "../../models/Gig.model.js";
import GigApplication from "../../models/GigApplication.model.js";
import Store from "../../models/Store.model.js";
import User from "../../models/Users.js";
import Buyer from "../../models/Buyer.model.js";
import { notifyOwner, notifyUser } from "../../services/pushNotification.service.js";
import { AppError } from "../../middleware/errorHandler.js";
import { actingVendorId } from "../../utils/actingVendor.js";
import {
  quoteGigBounty,
  startGigFunding,
  confirmGigFunding,
  releaseGigPayout,
  refundOpenGig,
} from "../../services/gigEscrow.service.js";

function publicProofRejection(value) {
  const reason = typeof value?.reason === "string" ? value.reason.trim() : "";
  if (!reason) return null;
  return { reason, rejectedAt: value.rejectedAt || null };
}

/**
 * List all live gigs available on the platform
 */
export async function listGigs(req, res, next) {
  try {
    const { category, workMode, search } = req.query;
    const filter = {
      status: { $in: ["open", "assigned"] },
      "escrow.status": "funded",
    };

    if (category && category !== "all") {
      filter.category = category;
    }
    if (workMode && workMode !== "all") {
      filter.workMode = workMode;
    }
    if (search && typeof search === "string" && search.trim()) {
      filter.$or = [
        { title: { $regex: search.trim(), $options: "i" } },
        { description: { $regex: search.trim(), $options: "i" } },
        { location: { $regex: search.trim(), $options: "i" } },
      ];
    }

    const gigs = await Gig.find(filter)
      .sort({ createdAt: -1 })
      .limit(60)
      .lean();

    const vendorIds = [...new Set(gigs.map((g) => String(g.vendorId)))];
    const [stores, users] = await Promise.all([
      vendorIds.length
        ? Store.find({ vendorId: { $in: vendorIds } })
          .select("vendorId name handle avatar locations")
          .lean()
        : [],
      vendorIds.length
        ? User.find({ _id: { $in: vendorIds } })
          .select("name avatar company verification verificationStatus isVerified")
          .lean()
        : [],
    ]);

    const storeMap = new Map(stores.map((s) => [String(s.vendorId), s]));
    const userMap = new Map(users.map((u) => [String(u._id), u]));

    // If caller is an authenticated buyer, look up which gigs they've already applied to
    let myApplicationsMap = new Map();
    if (req.actor && req.actor.id) {
      const gigIds = gigs.map((g) => g._id);
      const myApps = await GigApplication.find({
        gigId: { $in: gigIds },
        buyerId: req.actor.id,
      })
        .select("gigId status")
        .lean();
      myApplicationsMap = new Map(
        myApps.map((a) => [String(a.gigId), a.status]),
      );
    }

    const results = gigs.map((g) => {
      const store = storeMap.get(String(g.vendorId));
      const user = userMap.get(String(g.vendorId));
      const myAppStatus = myApplicationsMap.get(String(g._id)) || null;
      const v = user?.verification || {};
      const isVerified = Boolean(
        v.ninVerifiedAt ||
        v.cacReviewedAt ||
        v.status === "verified" ||
        user?.verificationStatus === "verified" ||
        user?.isVerified
      );

      return {
        id: String(g._id),
        title: g.title,
        description: g.description,
        category: g.category,
        workMode: g.workMode,
        location: g.location,
        rewardType: g.rewardType,
        rewardKobo: g.rewardKobo,
        milestones: g.milestones,
        deadline: g.deadline,
        requiredSkills: g.requiredSkills,
        proposalAsks: g.proposalAsks || null,
        proofAsks: g.proofAsks || null,
        status: g.status,
        applicantCount: g.applicantCount || 0,
        imageUrl: g.imageUrl || store?.avatar || user?.avatar || null,
        images: g.images && g.images.length ? g.images : (store?.gallery || []),
        createdAt: g.createdAt,
        vendor: {
          vendorId: String(g.vendorId),
          name: store?.name || user?.company?.name || user?.name || "Verified Vendor",
          handle: store?.handle || null,
          avatar: store?.avatar || user?.avatar || null,
          verified: isVerified,
        },
        hasApplied: Boolean(myAppStatus),
        myApplicationStatus: myAppStatus,
      };
    });

    res.json({ success: true, data: results });
  } catch (err) {
    next(err);
  }
}

/**
 * Get details of a single gig
 */
export async function getGigDetails(req, res, next) {
  try {
    const gig = await Gig.findById(req.params.id).lean();
    if (!gig) throw new AppError("Gig not found.", 404);

    const [store, user] = await Promise.all([
      Store.findOne({ vendorId: gig.vendorId })
        .select("vendorId name handle avatar locations whatsapp")
        .lean(),
      User.findById(gig.vendorId)
        .select("name avatar company verification")
        .lean(),
    ]);

    let myApplication = null;
    if (req.actor && req.actor.id) {
      myApplication = await GigApplication.findOne({
        gigId: gig._id,
        buyerId: req.actor.id,
      }).lean();
    }

    // If caller is the vendor who owns this gig, load all applicant proposals
    let applications = null;
    const vendorActorId = await actingVendorId(req);

    if (vendorActorId && String(gig.vendorId) === String(vendorActorId)) {
      const apps = await GigApplication.find({ gigId: gig._id })
        .sort({ createdAt: -1 })
        .lean();
      const buyerIds = apps.map((a) => a.buyerId);
      const buyers = await Buyer.find({ _id: { $in: buyerIds } })
        .select("name avatar")
        .lean();
      const buyerMap = new Map(buyers.map((b) => [String(b._id), b]));
      applications = apps.map((a) => {
        const buyer = buyerMap.get(String(a.buyerId));
        return {
        id: String(a._id),
        buyerId: String(a.buyerId),
        buyerName: buyer?.name?.trim() || "Buyer",
        buyerAvatar: buyer?.avatar || null,
        pitch: a.pitch,
        proposedDuration: a.proposedDuration,
        contactPhone: a.phone || null,
        experience: a.experience || "",
        approach: a.approach || "",
        portfolioLinks: Array.isArray(a.portfolioLinks) ? a.portfolioLinks : [],
        portfolioImages: Array.isArray(a.portfolioImages) ? a.portfolioImages : [],
        startWhen: a.startWhen || "",
        canAttend: a.canAttend ?? null,
        status: a.status,
        submissionProof: a.submissionProof,
        proofRejection: publicProofRejection(a.proofRejection),
        createdAt: a.createdAt,
      };
      });
    }

    res.json({
      success: true,
      data: {
        id: String(gig._id),
        title: gig.title,
        description: gig.description,
        category: gig.category,
        workMode: gig.workMode,
        location: gig.location,
        rewardType: gig.rewardType,
        rewardKobo: gig.rewardKobo,
        milestones: gig.milestones,
        deadline: gig.deadline,
        requiredSkills: gig.requiredSkills,
        proposalAsks: gig.proposalAsks || null,
        proofAsks: gig.proofAsks || null,
        status: gig.status,
        applicantCount: gig.applicantCount || 0,
        imageUrl: gig.imageUrl || store?.avatar || user?.avatar || null,
        images: gig.images && gig.images.length ? gig.images : (store?.gallery || []),
        createdAt: gig.createdAt,
        vendor: {
          vendorId: String(gig.vendorId),
          name: store?.name || user?.company?.name || user?.name || "Verified Vendor",
          handle: store?.handle || null,
          avatar: store?.avatar || user?.avatar || null,
          verified: Boolean(user?.verification?.status === "verified"),
        },
        applications,
        myApplication: myApplication
          ? {
            id: String(myApplication._id),
            status: myApplication.status,
            pitch: myApplication.pitch,
            proposedDuration: myApplication.proposedDuration,
            submissionProof: myApplication.submissionProof,
            payoutStatus: myApplication.payoutStatus,
            payoutKobo: myApplication.payoutKobo,
            createdAt: myApplication.createdAt,
          }
          : null,
      },
    });
  } catch (err) {
    next(err);
  }
}

// Photos a proposal must include. The vendor picks the number per gig, up to
// the ceiling; gigs made before the setting existed use the default.
const DEFAULT_PORTFOLIO_IMAGES = 5;
const MAX_PORTFOLIO_IMAGES = 10;
const DEFAULT_PROOF_PHOTOS = 1;
const MAX_PROOF_PHOTOS = 10;

function readProposalAsk(raw, label) {
  const enabled = Boolean(raw?.enabled);
  const instruction =
    typeof raw?.instruction === "string" ? raw.instruction.trim().slice(0, 300) : "";
  if (enabled && instruction.length < 5) {
    throw new AppError(`Say what ${label} should include.`, 400);
  }
  return { enabled, instruction: enabled ? instruction : "" };
}

function readProposalAsks(proposalAsks) {
  const format = proposalAsks?.portfolio?.format === "image" ? "image" : "link";
  if (
    proposalAsks?.portfolio?.enabled &&
    proposalAsks?.portfolio?.format &&
    proposalAsks.portfolio.format !== "link" &&
    proposalAsks.portfolio.format !== "image"
  ) {
    throw new AppError("Choose whether past work is a link or a photo.", 400);
  }
  const rawMax = proposalAsks?.portfolio?.maxImages;
  let maxImages = DEFAULT_PORTFOLIO_IMAGES;
  if (rawMax !== undefined && rawMax !== null && rawMax !== "") {
    maxImages = Number(rawMax);
    if (
      proposalAsks?.portfolio?.enabled &&
      format === "image" &&
      (!Number.isInteger(maxImages) ||
        maxImages < 1 ||
        maxImages > MAX_PORTFOLIO_IMAGES)
    ) {
      throw new AppError(
        `Choose between 1 and ${MAX_PORTFOLIO_IMAGES} photos.`,
        400,
      );
    }
    if (!Number.isInteger(maxImages) || maxImages < 1 || maxImages > MAX_PORTFOLIO_IMAGES) {
      maxImages = DEFAULT_PORTFOLIO_IMAGES;
    }
  }
  return {
    experience: readProposalAsk(proposalAsks?.experience, "relevant experience"),
    portfolio: {
      ...readProposalAsk(proposalAsks?.portfolio, "past work"),
      format,
      maxImages,
    },
  };
}

function readProofAsks(raw) {
  const photosEnabled = Boolean(raw?.photos?.enabled);
  const linkEnabled = Boolean(raw?.link?.enabled);
  let maxImages = DEFAULT_PROOF_PHOTOS;
  if (photosEnabled) {
    maxImages = Number(raw?.photos?.maxImages);
    if (
      !Number.isInteger(maxImages) ||
      maxImages < 1 ||
      maxImages > MAX_PROOF_PHOTOS
    ) {
      throw new AppError(
        `Choose between 1 and ${MAX_PROOF_PHOTOS} proof photos.`,
        400,
      );
    }
  }
  return {
    photos: { enabled: photosEnabled, maxImages },
    link: { enabled: linkEnabled },
  };
}

function cleanProposalText(value, max) {
  if (typeof value !== "string") return "";
  return value.trim().slice(0, max);
}

function cleanPortfolioLinks(value) {
  const raw = Array.isArray(value)
    ? value
    : typeof value === "string"
      ? value.split(/[\n,]/)
      : [];
  const links = [];
  for (const item of raw) {
    let link = String(item || "").trim();
    if (!link) continue;
    if (!/^https?:\/\//i.test(link)) link = `https://${link}`;
    let parsed;
    try {
      parsed = new URL(link);
    } catch {
      throw new Error("Past work links need to be web addresses.");
    }
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      throw new Error("Past work links need to be web addresses.");
    }
    links.push(parsed.toString().slice(0, 500));
    if (links.length === 5) break;
  }
  return links;
}

function cleanPortfolioImages(value, max = DEFAULT_PORTFOLIO_IMAGES) {
  const raw = Array.isArray(value) ? value : [];
  const images = [];
  for (const item of raw) {
    const link = String(item || "").trim();
    if (!link) continue;
    let parsed;
    try {
      parsed = new URL(link);
    } catch {
      throw new Error("Upload the past-work photos on this form.");
    }
    if (parsed.protocol !== "https:" || !parsed.hostname.endsWith("cloudinary.com")) {
      throw new Error("Upload the past-work photos on this form.");
    }
    images.push(parsed.toString().slice(0, 500));
    if (images.length === max) break;
  }
  return images;
}

/**
 * Buyer applies for a gig
 */
export async function applyForGig(req, res, next) {
  try {
    if (!req.actor || !req.actor.id) {
      throw new AppError("Sign in to apply for this gig.", 401);
    }

    const gig = await Gig.findById(req.params.id);
    if (!gig) throw new AppError("Gig not found.", 404);
    if (gig.status !== "open" || gig.escrow?.status !== "funded") {
      throw new AppError("This gig is no longer accepting applications.", 400);
    }

    // Check if buyer has already applied
    const existing = await GigApplication.findOne({
      gigId: gig._id,
      buyerId: req.actor.id,
    });
    if (existing) {
      throw new AppError("You have already submitted a proposal for this gig.", 400);
    }

    const pitch = typeof req.body?.pitch === "string" ? req.body.pitch.trim() : "";
    if (pitch.length < 10) {
      throw new AppError("Please write a pitch of at least 10 characters explaining why you're a good fit.", 400);
    }
    const proposedDuration = typeof req.body?.proposedDuration === "string"
      ? req.body.proposedDuration.trim()
      : "2-3 days";
    const phoneSource = req.body?.phone ?? req.body?.contactPhone;
    const phone = typeof phoneSource === "string" ? phoneSource.trim() : null;
    const approach = cleanProposalText(req.body?.approach, 1500);
    const startWhen = cleanProposalText(req.body?.startWhen, 80);
    if (!startWhen) {
      throw new AppError("Say when you can start.", 400);
    }
    const asks = gig.proposalAsks || {};
    let experience = "";
    if (asks.experience?.enabled) {
      experience = cleanProposalText(req.body?.experience, 800);
      if (experience.length < 10) {
        throw new AppError("Add the experience this gig asks for.", 400);
      }
    }
    let portfolioLinks = [];
    let portfolioImages = [];
    if (asks.portfolio?.enabled) {
      if (asks.portfolio.format === "image") {
        const requiredImages =
          asks.portfolio.maxImages || DEFAULT_PORTFOLIO_IMAGES;
        try {
          portfolioImages = cleanPortfolioImages(
            req.body?.portfolioImages,
            requiredImages,
          );
        } catch (err) {
          throw new AppError(
            err instanceof Error ? err.message : "Check the past-work photos.",
            400,
          );
        }
        // The vendor's number is the count the proposal must include.
        // Fewer than that is not a complete application. cleanPortfolioImages
        // already drops anything past the count.
        if (portfolioImages.length !== requiredImages) {
          const noun = requiredImages === 1 ? "photo" : "photos";
          throw new AppError(
            `This gig asks for ${requiredImages} past-work ${noun}.`,
            400,
          );
        }
      } else {
        try {
          portfolioLinks = cleanPortfolioLinks(req.body?.portfolioLinks);
        } catch (err) {
          throw new AppError(
            err instanceof Error ? err.message : "Check the past-work links.",
            400,
          );
        }
        if (portfolioLinks.length === 0) {
          throw new AppError("Add the past-work links this gig asks for.", 400);
        }
      }
    }
    const needsAttendance = gig.workMode === "on-site" || gig.workMode === "hybrid";
    if (needsAttendance && req.body?.canAttend !== true) {
      throw new AppError("Confirm you can be at the gig location.", 400);
    }

    const application = await GigApplication.create({
      gigId: gig._id,
      buyerId: req.actor.id,
      pitch,
      proposedDuration,
      phone,
      experience,
      approach,
      portfolioLinks,
      portfolioImages,
      startWhen,
      canAttend: needsAttendance ? true : null,
      status: "pending",
      payoutKobo: gig.rewardKobo,
    });

    await Gig.updateOne({ _id: gig._id }, { $inc: { applicantCount: 1 } });

    // Notify vendor
    try {
      const buyer = await Buyer.findById(req.actor.id).select("name").lean();
      await notifyUser(String(gig.vendorId), {
        title: "New Gig Proposal Received",
        body: `${buyer?.name || "A buyer"} applied for your task: "${gig.title}". Review their proposal now!`,
        url: `/gigs-jobs/gigs/${gig._id}`,
        tag: `gig_app_${gig._id}`,
        type: "system",
      });
    } catch (notifErr) {
      console.warn("⚠️ Failed to notify vendor of gig application:", notifErr.message);
    }

    res.status(201).json({
      success: true,
      data: {
        id: String(application._id),
        status: application.status,
        message: "Application submitted successfully! The vendor will review your proposal.",
      },
    });
  } catch (err) {
    next(err);
  }
}

/**
 * Gigs this buyer won. A proposal that is still pending, or was rejected,
 * is not a task yet and stays off this list.
 */
export async function listMyBuyerGigs(req, res, next) {
  try {
    if (!req.actor || !req.actor.id) {
      throw new AppError("Sign in to view your gigs.", 401);
    }

    const candidateIds = [req.actor.id];
    if (req.actor.type === "buyer") {
      const b = await Buyer.findById(req.actor.id).select("linkedVendorId").lean();
      if (b?.linkedVendorId) candidateIds.push(String(b.linkedVendorId));
    }

    const applications = await GigApplication.find({
      buyerId: { $in: candidateIds },
      status: { $in: ["accepted", "submitted", "completed"] },
    })
      .sort({ createdAt: -1 })
      .lean();

    const gigIds = applications.map((a) => a.gigId);
    const gigs = await Gig.find({ _id: { $in: gigIds } }).lean();
    const gigMap = new Map(gigs.map((g) => [String(g._id), g]));

    const vendorIds = [...new Set(gigs.map((g) => String(g.vendorId)))];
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
    const storeMap = new Map(stores.map((s) => [String(s.vendorId), s]));
    const userMap = new Map(users.map((u) => [String(u._id), u]));

    const list = applications.map((app) => {
      const gig = gigMap.get(String(app.gigId));
      const store = gig ? storeMap.get(String(gig.vendorId)) : null;
      const user = gig ? userMap.get(String(gig.vendorId)) : null;

      return {
        applicationId: String(app._id),
        gigId: String(app.gigId),
        title: gig?.title || "Vendor Task",
        category: gig?.category || "custom",
        workMode: gig?.workMode || "on-site",
        location: gig?.location || "Nigeria",
        rewardKobo: gig?.rewardKobo || app.payoutKobo || 0,
        rewardType: gig?.rewardType || "instant",
        status: app.status, // "pending" | "accepted" | "rejected" | "submitted" | "completed"
        isWon: ["accepted", "submitted", "completed"].includes(app.status),
        payoutStatus: app.payoutStatus,
        pitch: app.pitch,
        proposedDuration: app.proposedDuration,
        proofAsks: gig?.proofAsks || null,
        submissionProof: app.submissionProof,
        proofRejection: publicProofRejection(app.proofRejection),
        createdAt: app.createdAt,
        updatedAt: app.updatedAt,
        vendor: {
          vendorId: gig ? String(gig.vendorId) : "",
          name: store?.name || user?.company?.name || user?.name || "Vendor",
          handle: store?.handle || null,
          avatar: store?.avatar || user?.avatar || null,
        },
      };
    });

    const totalWon = list.filter((g) => g.isWon).length;
    const activeTasks = list.filter((g) => ["accepted", "submitted"].includes(g.status)).length;
    const completedTasks = list.filter((g) => g.status === "completed").length;
    const totalEarnedKobo = list
      .filter((g) => {
        const gig = gigMap.get(String(g.gigId));
        return gig?.escrow?.status === "released";
      })
      .reduce((sum, g) => sum + (g.rewardKobo || 0), 0);

    res.json({
      success: true,
      data: {
        gigs: list,
        metrics: {
          totalWon,
          activeTasks,
          completedTasks,
          totalEarnedKobo,
        },
      },
    });
  } catch (err) {
    next(err);
  }
}

/**
 * Buyer submits proof of work for an assigned/won gig
 */
export async function submitGigWork(req, res, next) {
  try {
    if (!req.actor || !req.actor.id) {
      throw new AppError("Sign in to submit your work.", 401);
    }

    const notes = typeof req.body?.notes === "string" ? req.body.notes.trim() : "";
    if (notes.length < 5) {
      throw new AppError("Please provide a summary of the work completed.", 400);
    }

    const gig = await Gig.findById(req.params.id);
    if (!gig) throw new AppError("Gig not found.", 404);

    const buyerAccount = await Buyer.findById(req.actor.id).select("+payout");
    if (!buyerAccount?.payout?.recipientCode) {
      throw new AppError(
        "Add the bank account we'll pay before you submit proof.",
        403,
        { code: "payout_required" },
      );
    }

    const application = await GigApplication.findOne({
      gigId: gig._id,
      buyerId: req.actor.id,
      status: { $in: ["accepted", "submitted"] },
    });

    if (!application) {
      throw new AppError("You have not been awarded this gig or it is not currently in progress.", 403);
    }

    // Gigs posted before the vendor could choose a method have no proofAsks.
    // Those still take a note, and a link when the buyer includes one.
    // Read it lean so a missing field stays missing. A hydrated document
    // would fill the schema defaults and look like "note only".
    const storedProof = await Gig.findById(gig._id).select("proofAsks").lean();
    const asks = storedProof?.proofAsks || null;
    const photosRequired = Boolean(asks?.photos?.enabled);
    const linkRequired = Boolean(asks?.link?.enabled);
    const photoMax = photosRequired
      ? asks.photos.maxImages || DEFAULT_PROOF_PHOTOS
      : MAX_PROOF_PHOTOS;

    let photos = [];
    const sentPhotos = Array.isArray(req.body?.photos) && req.body.photos.length > 0;
    if (photosRequired || (!asks && sentPhotos)) {
      try {
        photos = cleanPortfolioImages(req.body?.photos, photoMax);
      } catch (err) {
        throw new AppError(
          err instanceof Error ? err.message : "Check the proof photos.",
          400,
        );
      }
      if (photosRequired && photos.length !== photoMax) {
        const noun = photoMax === 1 ? "photo" : "photos";
        throw new AppError(`This gig asks for ${photoMax} proof ${noun}.`, 400);
      }
    }

    let links = [];
    const rawLinks = req.body?.links;
    const sentLinks = Array.isArray(rawLinks)
      ? rawLinks.some((item) => String(item || "").trim())
      : typeof rawLinks === "string" && rawLinks.trim().length > 0;
    if (linkRequired || !asks || sentLinks) {
      if (sentLinks || linkRequired) {
        try {
          links = cleanPortfolioLinks(rawLinks);
        } catch (err) {
          throw new AppError(
            err instanceof Error ? err.message : "Check the proof link.",
            400,
          );
        }
      }
      if (linkRequired && links.length === 0) {
        throw new AppError("Add the proof link this gig asks for.", 400);
      }
      if (asks && !linkRequired) links = [];
    }

    application.status = "submitted";
    application.proofRejection = { reason: "", rejectedAt: null };
    application.submissionProof = {
      notes,
      photos,
      links,
      submittedAt: new Date(),
    };
    await application.save();

    gig.status = "submitted";
    await gig.save();

    // Notify vendor
    try {
      const buyer = await Buyer.findById(req.actor.id).select("name").lean();
      await notifyUser(String(gig.vendorId), {
        title: "Proof of Work Submitted!",
        body: `${buyer?.name || "Your gig agent"} submitted completion proof for "${gig.title}". Review and release payout.`,
        url: `/gigs-jobs/gigs/${gig._id}`,
        tag: `gig_sub_${gig._id}`,
        type: "system",
      });
    } catch (notifErr) {
      console.warn("⚠️ Failed to notify vendor of submission:", notifErr.message);
    }

    res.json({
      success: true,
      data: {
        message: "Work submitted successfully! The vendor has been notified to inspect and release your payout.",
        applicationStatus: "submitted",
      },
    });
  } catch (err) {
    next(err);
  }
}

/**
 * Vendor awards/assigns the gig to a specific applicant ("Buyer Wins Gig")
 */
export async function assignGig(req, res, next) {
  try {
    const { applicationId } = req.body;
    if (!applicationId) throw new AppError("Specify an applicant to assign.", 400);

    const gig = await Gig.findById(req.params.id);
    if (!gig) throw new AppError("Gig not found.", 404);
    const vendorId = await actingVendorId(req);
    if (!vendorId || String(gig.vendorId) !== String(vendorId)) {
      throw new AppError("You can only assign your own gigs.", 403);
    }

    const application = await GigApplication.findById(applicationId);
    if (!application || String(application.gigId) !== String(gig._id)) {
      throw new AppError("Application not found for this gig.", 404);
    }

    // Set application to accepted and gig to assigned
    application.status = "accepted";
    await application.save();

    // Reject other pending applications for this gig
    await GigApplication.updateMany(
      { gigId: gig._id, _id: { $ne: application._id }, status: "pending" },
      { $set: { status: "rejected" } },
    );

    gig.status = "assigned";
    gig.assignedBuyerId = application.buyerId;
    gig.assignedApplicationId = application._id;
    await gig.save();

    // Notify Buyer that they won the gig!
    try {
      await notifyOwner(
        { ownerId: String(application.buyerId), ownerType: "buyer" },
        {
          title: "🎉 Congratulations! You Won the Gig!",
          body: `You have been selected for the task: "${gig.title}". Open your Gigs dashboard to start work.`,
          url: `/gigs-jobs`,
          tag: `gig_won_${gig._id}`,
          type: "system",
        },
      );
    } catch (notifErr) {
      console.warn("⚠️ Failed to notify buyer of gig win:", notifErr.message);
    }

    res.json({
      success: true,
      data: {
        message: "Gig successfully assigned to applicant! They have been notified to commence work.",
        gigStatus: "assigned",
      },
    });
  } catch (err) {
    next(err);
  }
}

/**
 * Vendor approves work and releases payout
 */
export async function approveGigWork(req, res, next) {
  try {
    const gig = await Gig.findById(req.params.id);
    if (!gig) throw new AppError("Gig not found.", 404);
    const vendorId = await actingVendorId(req);
    if (!vendorId || String(gig.vendorId) !== String(vendorId)) {
      throw new AppError("You can only approve work for your own gigs.", 403);
    }

    const application = await GigApplication.findOne({
      gigId: gig._id,
      status: "submitted",
    });

    if (!application) {
      throw new AppError("No submitted work pending approval for this gig.", 400);
    }

    application.status = "completed";
    application.payoutKobo = gig.rewardKobo;
    application.reviewedAt = new Date();
    await application.save();

    gig.status = "completed";
    await gig.save();

    const release = await releaseGigPayout(gig);
    const rewardNaira = Math.round((gig.rewardKobo || 0) / 100).toLocaleString();
    const buyerBody =
      release.state === "releasing"
        ? `Your submission for "${gig.title}" was approved. ₦${rewardNaira} is on the way to your bank account.`
        : release.state === "no_account"
          ? `Your submission for "${gig.title}" was approved. ₦${rewardNaira} is held until you add the bank account we'll pay.`
          : `Your submission for "${gig.title}" was approved. The payout of ₦${rewardNaira} is held and will be sent again shortly.`;

    try {
      await notifyOwner(
        { ownerId: String(application.buyerId), ownerType: "buyer" },
        {
          title: release.state === "releasing"
            ? "Gig approved. Your payout is on the way."
            : "Gig approved. Your payout is held.",
          body: buyerBody,
          url: `/gigs-jobs`,
          tag: `gig_approved_${gig._id}`,
          type: "system",
        },
      );
    } catch (notifErr) {
      console.warn("⚠️ Failed to notify buyer of gig approval:", notifErr.message);
    }

    res.json({
      success: true,
      data: {
        message: release.state === "releasing"
          ? "Work approved. The payout is on the way to the buyer's bank account."
          : release.state === "no_account"
            ? "Work approved. The payout is held until the buyer adds a bank account."
            : "Work approved. The payout is held and can be sent again.",
        gigStatus: "completed",
        payout: release.state,
      },
    });
  } catch (err) {
    next(err);
  }
}

/**
 * Vendor cancels a submitted proof and says why. The buyer keeps the gig
 * and can send proof again, unless the vendor also reopens it. Reopening
 * clears the assignment and puts every proposal back up for review.
 */
export async function declineGigProof(req, res, next) {
  try {
    const gig = await Gig.findById(req.params.id);
    if (!gig) throw new AppError("Gig not found.", 404);
    const vendorId = await actingVendorId(req);
    if (!vendorId || String(gig.vendorId) !== String(vendorId)) {
      throw new AppError("You can only review proof on your own gigs.", 403);
    }
    if (gig.status !== "submitted") {
      throw new AppError("There is no proof waiting on this gig.", 400);
    }

    const reason = typeof req.body?.reason === "string" ? req.body.reason.trim() : "";
    if (reason.length < 10) {
      throw new AppError("Say why this proof is being cancelled, in at least 10 characters.", 400);
    }
    if (reason.length > 1000) {
      throw new AppError("Keep the reason under 1000 characters.", 400);
    }
    const reopen = req.body?.reopen === true;

    const application = await GigApplication.findOne({
      gigId: gig._id,
      status: "submitted",
    });
    if (!application) {
      throw new AppError("There is no proof waiting on this gig.", 400);
    }

    application.proofRejection = { reason, rejectedAt: new Date() };
    application.markModified("proofRejection");
    if (reopen) {
      await GigApplication.updateMany(
        { gigId: gig._id, _id: { $ne: application._id }, status: "rejected" },
        { $set: { status: "pending" } },
      );
      application.status = "pending";
      gig.status = "open";
      gig.assignedBuyerId = null;
      gig.assignedApplicationId = null;
    } else {
      application.status = "accepted";
      gig.status = "assigned";
    }
    await application.save();
    await gig.save();

    try {
      await notifyOwner(
        { ownerId: String(application.buyerId), ownerType: "buyer" },
        {
          title: reopen ? "Your proof was cancelled" : "Send proof again",
          body: reopen
            ? `Your proof for "${gig.title}" was cancelled: ${reason} The gig is open for proposals again.`
            : `Your proof for "${gig.title}" was cancelled: ${reason} You still have the gig and can send proof again.`,
          url: `/gigs-jobs`,
          tag: `gig_proof_declined_${gig._id}`,
          type: "system",
        },
      );
    } catch (notifErr) {
      console.warn("⚠️ Failed to notify buyer of cancelled proof:", notifErr.message);
    }

    res.json({
      success: true,
      data: {
        message: reopen
          ? "Proof cancelled. The gig is open for proposals again."
          : "Proof cancelled. The buyer can send proof again.",
        gigStatus: gig.status,
      },
    });
  } catch (err) {
    next(err);
  }
}

/**
 * Vendor creates a new gig
 */
export async function createGig(req, res, next) {
  try {
    const vendorId = await actingVendorId(req);
    if (!vendorId) {
      throw new AppError("Only vendors can post tasks and gigs.", 403);
    }

    const {
      title,
      description,
      category,
      workMode = "on-site",
      location = "Nigeria",
      rewardType = "instant",
      rewardKobo = 0,
      milestones = [],
      deadline = null,
      requiredSkills = [],
      proposalAsks = {},
      proofAsks = {},
      imageUrl = null,
      images = [],
    } = req.body || {};

    const gigCategories = new Set([
      "audit_kyc",
      "delivery_logistics",
      "photography_media",
      "marketing_promotion",
      "technical_service",
      "inventory_warehouse",
      "custom",
    ]);
    if (!category || !gigCategories.has(category)) {
      throw new AppError(
        "Please choose an assignment category. Jobs and service offers are not posted as gigs.",
        400,
      );
    }
    if (!["remote", "on-site", "hybrid"].includes(workMode)) {
      throw new AppError("Choose how the gig is done.", 400);
    }
    if (!["instant", "milestone"].includes(rewardType)) {
      throw new AppError("Choose how the bounty is paid.", 400);
    }

    if (!title || title.trim().length < 5) {
      throw new AppError("Gig title must be at least 5 characters.", 400);
    }
    if (!description || description.trim().length < 10) {
      throw new AppError("Gig description must be at least 10 characters.", 400);
    }

    let milestoneRows = [];
    let payoutKobo = Number(rewardKobo);
    if (rewardType === "milestone") {
      if (!Array.isArray(milestones) || milestones.length === 0) {
        throw new AppError("Add at least one milestone.", 400);
      }
      milestoneRows = milestones.map((row) => ({
        title: typeof row?.title === "string" ? row.title.trim() : "",
        amountKobo: Number(row?.amountKobo),
      }));
      if (milestoneRows.some((row) => !row.title || !(row.amountKobo > 0))) {
        throw new AppError("Each milestone needs a deliverable and an amount.", 400);
      }
      payoutKobo = milestoneRows.reduce((sum, row) => sum + row.amountKobo, 0);
    } else if (!(payoutKobo > 0)) {
      throw new AppError("Please specify a valid reward amount.", 400);
    }

    const proposalAskRows = readProposalAsks(proposalAsks);
    const proofAskRows = readProofAsks(proofAsks);

    const store = await Store.findOne({ vendorId }).select("_id").lean();

    const vendor = await User.findById(vendorId).select("email");
    const gig = await Gig.create({
      vendorId,
      storeId: store?._id || null,
      title: title.trim(),
      description: description.trim(),
      category,
      workMode,
      location: location.trim(),
      rewardType,
      rewardKobo: payoutKobo,
      milestones: milestoneRows,
      deadline: deadline ? new Date(deadline) : null,
      requiredSkills: Array.isArray(requiredSkills) ? requiredSkills : [],
      proposalAsks: proposalAskRows,
      proofAsks: proofAskRows,
      imageUrl: imageUrl || null,
      images: Array.isArray(images) ? images : [],
      status: "unfunded",
    });

    let funding;
    try {
      funding = await startGigFunding(gig, vendor?.email);
    } catch (err) {
      await Gig.deleteOne({ _id: gig._id, status: "unfunded" });
      throw err;
    }

    res.status(201).json({
      success: true,
      data: {
        id: String(gig._id),
        authorizationUrl: funding.authorizationUrl,
        reference: funding.reference,
        rewardKobo: funding.rewardKobo,
        paystackFeeKobo: funding.paystackFeeKobo,
        totalKobo: funding.totalKobo,
        message: "Pay the bounty to publish this gig.",
      },
    });
  } catch (err) {
    next(err);
  }
}

/**
 * Gigs this vendor posted, with the pitches buyers sent.
 */
export async function listPostedGigs(req, res, next) {
  try {
    const vendorId = await actingVendorId(req);
    if (!vendorId) {
      throw new AppError("Only a vendor can view posted gigs.", 403);
    }

    const gigs = await Gig.find({ vendorId }).sort({ createdAt: -1 }).lean();
    const gigIds = gigs.map((gig) => gig._id);
    const applications = gigIds.length
      ? await GigApplication.find({ gigId: { $in: gigIds } })
          .sort({ createdAt: -1 })
          .lean()
      : [];

    const buyerIds = [...new Set(applications.map((app) => String(app.buyerId)))];
    const buyers = buyerIds.length
      ? await Buyer.find({ _id: { $in: buyerIds } }).select("name avatar").lean()
      : [];
    const buyerMap = new Map(buyers.map((buyer) => [String(buyer._id), buyer]));

    const byGig = new Map();
    for (const app of applications) {
      const key = String(app.gigId);
      const row = {
        id: String(app._id),
        buyerId: String(app.buyerId),
        buyerName: buyerMap.get(String(app.buyerId))?.name || "Buyer",
        buyerAvatar: buyerMap.get(String(app.buyerId))?.avatar || null,
        pitch: app.pitch,
        proposedDuration: app.proposedDuration,
        status: app.status,
        submissionProof: app.submissionProof || null,
        createdAt: app.createdAt,
      };
      const list = byGig.get(key) || [];
      list.push(row);
      byGig.set(key, list);
    }

    res.json({
      success: true,
      data: {
        gigs: gigs.map((gig) => ({
          id: String(gig._id),
          title: gig.title,
          description: gig.description,
          category: gig.category,
          workMode: gig.workMode,
          location: gig.location,
          rewardType: gig.rewardType,
          rewardKobo: gig.rewardKobo,
          deadline: gig.deadline,
          status: gig.status,
          applicantCount: gig.applicantCount || 0,
          createdAt: gig.createdAt,
          applications: byGig.get(String(gig._id)) || [],
        })),
      },
    });
  } catch (err) {
    next(err);
  }
}

const GIG_CATEGORIES = new Set([
  "audit_kyc",
  "delivery_logistics",
  "photography_media",
  "marketing_promotion",
  "technical_service",
  "inventory_warehouse",
  "custom",
]);

/**
 * Vendor edits a gig until the first person applies. The bounty stays as paid.
 */
export async function updateGig(req, res, next) {
  try {
    const vendorId = await actingVendorId(req);
    if (!vendorId) {
      throw new AppError("Only vendors can edit a gig.", 403);
    }
    if (!mongoose.Types.ObjectId.isValid(req.params.id)) {
      throw new AppError("Gig not found.", 404);
    }

    const gig = await Gig.findOne({ _id: req.params.id, vendorId });
    if (!gig) throw new AppError("Gig not found.", 404);
    if (gig.status !== "unfunded" && gig.status !== "open") {
      throw new AppError("This gig can no longer be edited.", 400);
    }
    const applied = await GigApplication.countDocuments({ gigId: gig._id });
    if (applied > 0) {
      throw new AppError("Editing is closed. Someone has already applied.", 409);
    }

    const {
      title,
      description,
      category,
      workMode = "on-site",
      location = "Nigeria",
      deadline = null,
      requiredSkills = [],
      proposalAsks = {},
      proofAsks,
    } = req.body || {};

    if (!category || !GIG_CATEGORIES.has(category)) {
      throw new AppError("Please choose an assignment category.", 400);
    }
    if (!["remote", "on-site", "hybrid"].includes(workMode)) {
      throw new AppError("Choose how the gig is done.", 400);
    }
    if (!title || title.trim().length < 5) {
      throw new AppError("Gig title must be at least 5 characters.", 400);
    }
    if (!description || description.trim().length < 10) {
      throw new AppError("Gig description must be at least 10 characters.", 400);
    }

    gig.title = title.trim();
    gig.description = description.trim();
    gig.category = category;
    gig.workMode = workMode;
    gig.location = typeof location === "string" && location.trim() ? location.trim() : "Nigeria";
    gig.deadline = deadline ? new Date(deadline) : null;
    gig.requiredSkills = Array.isArray(requiredSkills)
      ? requiredSkills
          .filter((skill) => typeof skill === "string" && skill.trim())
          .map((skill) => skill.trim())
          .slice(0, 12)
      : [];
    gig.proposalAsks = readProposalAsks(proposalAsks);
    gig.markModified("proposalAsks");
    if (proofAsks !== undefined) {
      gig.proofAsks = readProofAsks(proofAsks);
      gig.markModified("proofAsks");
    }
    await gig.save();

    res.json({ success: true, data: { id: String(gig._id) } });
  } catch (err) {
    next(err);
  }
}

/** What publishing this bounty will charge, before a gig is created. */
export async function quoteGigCharge(req, res, next) {
  try {
    const vendorId = await actingVendorId(req);
    if (!vendorId) throw new AppError("Only vendors can post gigs.", 403);
    const rewardKobo = Number(req.body?.rewardKobo);
    if (!(rewardKobo > 0)) {
      throw new AppError("Please specify a valid reward amount.", 400);
    }
    res.json({ success: true, data: quoteGigBounty(rewardKobo) });
  } catch (err) {
    next(err);
  }
}

/** Publish a gig once Paystack confirms the bounty charge. */
export async function confirmGigPayment(req, res, next) {
  try {
    const vendorId = await actingVendorId(req);
    if (!vendorId) throw new AppError("Only vendors can fund a gig.", 403);
    const reference = String(req.body?.reference ?? "").trim();
    if (!reference.startsWith("gigfund_")) {
      throw new AppError("That payment does not belong to a gig.", 400);
    }
    const gig = await Gig.findOne({ "escrow.chargeReference": reference });
    if (!gig || String(gig.vendorId) !== String(vendorId)) {
      throw new AppError("Gig not found.", 404);
    }
    const result = await confirmGigFunding(gig);
    res.json({ success: true, data: { id: String(gig._id), ...result } });
  } catch (err) {
    next(err);
  }
}

/** Restart checkout for a gig whose payment was never completed. */
export async function payGig(req, res, next) {
  try {
    const vendorId = await actingVendorId(req);
    if (!vendorId) throw new AppError("Only vendors can fund a gig.", 403);
    const gig = await Gig.findById(req.params.id);
    if (!gig) throw new AppError("Gig not found.", 404);
    if (String(gig.vendorId) !== String(vendorId)) {
      throw new AppError("You can only fund your own gigs.", 403);
    }
    if (gig.status !== "unfunded") {
      throw new AppError("This gig is already funded.", 400);
    }
    const vendor = await User.findById(vendorId).select("email");
    const funding = await startGigFunding(gig, vendor?.email);
    res.json({ success: true, data: { id: String(gig._id), ...funding } });
  } catch (err) {
    next(err);
  }
}

/** Cancel an open, unassigned gig and refund the bounty. */
export async function cancelGig(req, res, next) {
  try {
    const vendorId = await actingVendorId(req);
    if (!vendorId) throw new AppError("Only vendors can cancel a gig.", 403);
    const gig = await Gig.findById(req.params.id);
    if (!gig) throw new AppError("Gig not found.", 404);
    if (String(gig.vendorId) !== String(vendorId)) {
      throw new AppError("You can only cancel your own gigs.", 403);
    }
    if (gig.status === "unfunded") {
      gig.status = "cancelled";
      await gig.save();
      res.json({ success: true, data: { status: "cancelled" } });
      return;
    }
    await refundOpenGig(gig);
    res.json({ success: true, data: { status: "cancelled", refunded: true } });
  } catch (err) {
    next(err);
  }
}

