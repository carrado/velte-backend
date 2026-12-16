import mongoose from "mongoose";
import Buyer from "../../models/Buyer.model.js";
import { AppError } from "../../middleware/errorHandler.js";

export const CASUAL_SERVICE_CATEGORIES = [
  "home_services",
  "beauty",
  "tech",
  "tutoring",
  "auto",
];

const CONTACT_PREFERENCES = ["whatsapp", "email", "phone"];

function presentService(service) {
  return {
    id: String(service._id),
    title: service.title,
    description: service.description,
    category: service.category,
    priceRange: service.priceRange || null,
    location: service.location || null,
    contactPreference: service.contactPreference || "whatsapp",
    isActive: service.isActive !== false,
    createdAt: service.createdAt,
    updatedAt: service.updatedAt,
  };
}

function presentList(buyer) {
  const services = (buyer.casualServices || []).map(presentService);
  const limit = buyer.casualServicesLimit || 3;
  return { services, limit, remaining: Math.max(0, limit - services.length) };
}

function optionalText(value, max, label) {
  if (value === undefined || value === null || value === "") return null;
  if (typeof value !== "string") {
    throw new AppError(`${label} must be text.`, 400);
  }
  const trimmed = value.trim();
  if (!trimmed) return null;
  if (trimmed.length > max) {
    throw new AppError(`${label} must be ${max} characters or fewer.`, 400);
  }
  return trimmed;
}

function parsePayload(body, { partial = false } = {}) {
  const source = body ?? {};
  const out = {};

  if (!partial || source.title !== undefined) {
    if (typeof source.title !== "string" || source.title.trim().length < 10) {
      throw new AppError("Give the service a title of at least 10 characters.", 400);
    }
    if (source.title.trim().length > 100) {
      throw new AppError("The title must be 100 characters or fewer.", 400);
    }
    out.title = source.title.trim();
  }

  if (!partial || source.description !== undefined) {
    if (
      typeof source.description !== "string" ||
      source.description.trim().length < 50
    ) {
      throw new AppError(
        "Describe the service in at least 50 characters so a buyer knows what they are getting.",
        400,
      );
    }
    if (source.description.trim().length > 500) {
      throw new AppError("The description must be 500 characters or fewer.", 400);
    }
    out.description = source.description.trim();
  }

  if (!partial || source.category !== undefined) {
    if (!CASUAL_SERVICE_CATEGORIES.includes(source.category)) {
      throw new AppError("Choose one of the launch categories.", 400, {
        code: "invalid_category",
      });
    }
    out.category = source.category;
  }

  if (!partial || source.priceRange !== undefined) {
    out.priceRange = optionalText(source.priceRange, 60, "Price range");
  }
  if (!partial || source.location !== undefined) {
    out.location = optionalText(source.location, 80, "Location");
  }

  if (!partial || source.contactPreference !== undefined) {
    const preference = source.contactPreference || "whatsapp";
    if (!CONTACT_PREFERENCES.includes(preference)) {
      throw new AppError("Choose WhatsApp, email, or phone.", 400);
    }
    out.contactPreference = preference;
  }

  if (source.isActive !== undefined) {
    if (typeof source.isActive !== "boolean") {
      throw new AppError("Active must be true or false.", 400);
    }
    out.isActive = source.isActive;
  }

  return out;
}

async function loadBuyer(buyerId) {
  const buyer = await Buyer.findById(buyerId);
  if (!buyer) throw new AppError("Buyer not found.", 404);
  return buyer;
}

function findService(buyer, id) {
  if (!mongoose.Types.ObjectId.isValid(id)) {
    throw new AppError("That service was not found.", 404);
  }
  const service = buyer.casualServices.id(id);
  if (!service) throw new AppError("That service was not found.", 404);
  return service;
}

const CATEGORY_HINTS = [
  {
    category: "home_services",
    words: ["plumb", "electric", "clean", "carpenter", "painter", "fumig", "ac repair", "air condition"],
  },
  {
    category: "beauty",
    words: ["hair", "makeup", "nail", "barber", "spa", "braid", "lash"],
  },
  {
    category: "tech",
    words: ["phone", "laptop", "computer", "printer", "website", "gadget"],
  },
  {
    category: "tutoring",
    words: ["tutor", "lesson", "jamb", "waec", "teach", "lectur"],
  },
  {
    category: "auto",
    words: ["mechanic", "car wash", "detailing", "vulcaniz", "auto"],
  },
];

const SEARCH_STOPWORDS = new Set([
  "a", "an", "the", "and", "or", "for", "near", "me", "in", "at", "to",
  "shop", "store", "service", "services", "vendor", "business", "someone",
  "who", "can", "need", "looking", "find",
]);

function searchTokens(query) {
  return query
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((word) => word.length >= 3 && !SEARCH_STOPWORDS.has(word));
}

function hintedCategories(query) {
  const text = query.toLowerCase();
  return CATEGORY_HINTS.filter((hint) =>
    hint.words.some((word) => text.includes(word)),
  ).map((hint) => hint.category);
}

function serviceHaystack(service) {
  return [service.title, service.description, service.location, service.category]
    .filter(Boolean)
    .join(" ")
    .toLowerCase();
}

function locationMatches(serviceLocation, requested) {
  if (!requested) return true;
  if (!serviceLocation) return true;
  const want = requested.toLowerCase();
  const have = serviceLocation.toLowerCase();
  return have.includes(want) || want.includes(have);
}

export async function searchCasualServices(req, res, next) {
  try {
    const query = typeof req.body?.query === "string" ? req.body.query.trim() : "";
    const location =
      typeof req.body?.location === "string" ? req.body.location.trim() : "";
    const category =
      typeof req.body?.category === "string" ? req.body.category : "";
    if (!query) {
      return next(new AppError("A search query is required.", 400));
    }
    if (category && !CASUAL_SERVICE_CATEGORIES.includes(category)) {
      return next(new AppError("Choose one of the launch categories.", 400, {
        code: "invalid_category",
      }));
    }

    const tokens = searchTokens(query);
    const categories = category ? [category] : hintedCategories(query);
    const buyers = await Buyer.find({
      "casualServices.isActive": true,
      ...(category ? { "casualServices.category": category } : {}),
    })
      .select("name casualServices phone phoneVerified email")
      .lean();

    const ranked = [];
    for (const buyer of buyers) {
      for (const service of buyer.casualServices || []) {
        if (service.isActive === false) continue;
        if (category && service.category !== category) continue;
        if (!locationMatches(service.location, location)) continue;
        const haystack = serviceHaystack(service);
        const tokenHits = tokens.reduce(
          (score, token) => score + (haystack.includes(token) ? (service.title?.toLowerCase().includes(token) ? 2 : 1) : 0),
          0,
        );
        const categoryHit = categories.includes(service.category) ? 2 : 0;
        const score = tokenHits + categoryHit;
        if (score <= 0) continue;
        ranked.push({ score, buyer, service });
      }
    }

    ranked.sort((a, b) => b.score - a.score);
    const results = ranked.slice(0, 8).map(({ buyer, service }) => {
      const phone =
        buyer.phoneVerified && buyer.phone ? String(buyer.phone) : null;
      const wantsPhone =
        service.contactPreference === "whatsapp" ||
        service.contactPreference === "phone";
      return {
        id: String(service._id),
        title: service.title,
        description: service.description,
        category: service.category,
        priceRange: service.priceRange || null,
        location: service.location || null,
        contactPreference: service.contactPreference || "whatsapp",
        providerId: String(buyer._id),
        providerName: buyer.name || "Individual",
        providerType: "individual",
        badge: "Individual",
        phone: wantsPhone ? phone : null,
        email:
          service.contactPreference === "email" && buyer.email
            ? buyer.email
            : null,
      };
    });

    res.json({ success: true, data: { results } });
  } catch (err) {
    next(err);
  }
}

export async function listMine(req, res, next) {
  try {
    const buyer = await loadBuyer(req.buyer.buyerId);
    res.json({ success: true, data: presentList(buyer) });
  } catch (err) {
    next(err);
  }
}

export async function createService(req, res, next) {
  try {
    const buyer = await loadBuyer(req.buyer.buyerId);
    const limit = buyer.casualServicesLimit || 3;
    if ((buyer.casualServices || []).length >= limit) {
      return next(
        new AppError(
          `You can list up to ${limit} services. Remove one to add another.`,
          400,
          { code: "casual_service_limit" },
        ),
      );
    }

    const payload = parsePayload(req.body);
    buyer.casualServices.push(payload);
    await buyer.save();
    const created = buyer.casualServices[buyer.casualServices.length - 1];
    res.status(201).json({
      success: true,
      data: { service: presentService(created), ...presentList(buyer) },
    });
  } catch (err) {
    next(err);
  }
}

export async function updateService(req, res, next) {
  try {
    const buyer = await loadBuyer(req.buyer.buyerId);
    const service = findService(buyer, req.params.id);
    const payload = parsePayload(req.body, { partial: true });
    Object.assign(service, payload);
    await buyer.save();
    res.json({
      success: true,
      data: { service: presentService(service), ...presentList(buyer) },
    });
  } catch (err) {
    next(err);
  }
}

export async function removeService(req, res, next) {
  try {
    const buyer = await loadBuyer(req.buyer.buyerId);
    const service = findService(buyer, req.params.id);
    service.deleteOne();
    await buyer.save();
    res.json({ success: true, data: presentList(buyer) });
  } catch (err) {
    next(err);
  }
}
