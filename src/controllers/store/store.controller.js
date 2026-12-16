import Store from "../../models/Store.model.js";
import Product from "../../models/Product.model.js";
import Category from "../../models/Category.model.js";
import User from "../../models/Users.js";
import Review from "../../models/Review.model.js";
import HubAdvert from "../../models/HubAdvert.model.js";
import { AppError } from "../../middleware/errorHandler.js";
import { embedAndSaveStore } from "../../services/embedding.service.js";
import { sectorLabel, mergeBusinessTypeFromLabels } from "../../utils/sectorLabels.js";
import Wallet from "../../models/Wallet.model.js";
import { getOrCreateWallet, MIN_LEAD_COST_KOBO } from "../wallet/wallet.controller.js";
import PlatformSubscription from "../../models/PlatformSubscription.model.js";
import { isCheckoutEligible } from "../../utils/cartEligibility.js";
import { resolveTier } from "../../services/tier.service.js";
import { can } from "../../config/entitlements.js";
import { ensureProductSlug } from "../../utils/productSlug.js";

const LISTING_PUBLIC_FIELDS =
  "vendorId name slug kind quoteOnRequest price priceMax currency mainImageUrl thumbnailUrls videoUrl description attributes quantity categoryId sectorValue delivery";

// The old "notify buyers who follow this vendor" trigger
// (notifyFollowersOfStoreUpdate) is gone (2026-08-18) along with
// BuyerSavedItem/following itself — buyers have no account to follow a
// vendor with anymore.

const HANDLE_RE = /^[a-z0-9](?:[a-z0-9-]{1,28}[a-z0-9])?$/; // 2–30 chars, no edge hyphens
const MAX_GALLERY = 6;

function slugify(source) {
  return source
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[^\w\s-]/g, "")
    .trim()
    .replace(/[\s_]+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-|-$/g, "")
    .slice(0, 24);
}

// `seed` (signup's own description/sector/phone, see auth.js register) is
// only applied at first creation. An existing store is backfilled instead:
// any sector/WhatsApp still blank gets pulled from the signup profile — but
// never overwrites a value the vendor has already edited themselves — so
// stores created before this existed (or lazily, with no seed) still end up
// reflecting what the vendor already gave at signup.
export async function getOrCreateStore(vendorId, seed = {}) {
  const existing = await Store.findOne({ vendorId });
  if (existing) {
    let changed = false;

    // Self-heal stores seeded by the old bug, which wrote the raw signup
    // slug (e.g. "catering_event_food") into sectors instead of its display
    // label — the Store editor's chips only ever matched on the label, so
    // this silently showed as nothing selected. sectorLabel() is a no-op on
    // values that are already labels, so this is safe to run unconditionally.
    const normalizedSectors = existing.sectors.map(sectorLabel);
    if (
      JSON.stringify(normalizedSectors) !== JSON.stringify(existing.sectors)
    ) {
      existing.sectors = normalizedSectors;
      changed = true;
    }

    // Backfill for stores that predate signup auto-provisioning, or whose
    // seed was otherwise missed — never overwrites a value the vendor has
    // already set themselves via the Store editor.
    const needsSectors = existing.sectors.length === 0;
    const needsWhatsapp = !existing.whatsapp;
    if (needsSectors || needsWhatsapp) {
      const profile = await User.findById(vendorId).select("sectors phone");
      if (needsSectors && profile?.sectors?.length) {
        existing.sectors = profile.sectors.map(sectorLabel);
        changed = true;
      }
      if (needsWhatsapp && profile?.phone) {
        existing.whatsapp = profile.phone;
        changed = true;
      }
    }

    if (changed) await existing.save();
    return existing;
  }

  const user = await User.findById(vendorId).select(
    "company username name sectors phone",
  );
  if (!user) throw new AppError("User not found.", 404);

  const displayName = user.company?.name || user.name || "My Store";
  const base =
    slugify(user.company?.name || user.username || "store") || "store";

  // Find a free handle: base, then base-2, base-3, …
  let handle = base;
  for (let i = 2; await Store.exists({ handle }); i += 1) {
    handle = `${base}-${i}`;
  }

  const sectors = seed.sectors?.length
    ? seed.sectors.map(sectorLabel)
    : user.sectors?.length
      ? user.sectors.map(sectorLabel)
      : [];
  const whatsapp = seed.whatsapp || user.phone || null;

  try {
    const created = await Store.create({
      vendorId,
      handle,
      name: displayName,
      ...(seed.description ? { description: seed.description } : {}),
      ...(sectors.length ? { sectors } : {}),
      ...(whatsapp ? { whatsapp } : {}),
    });

    // Provision the vendor's wallet (incl. starter credit) right away rather
    // than lazily on first wallet-page visit or first search — staffly-ai-
    // backend's search-time wallet-eligibility filter only ever READS a
    // wallet, it never creates one (see that repo's README), so a vendor
    // whose store/products could now appear in search must already have one.
    // Fire-and-forget: a transient failure here shouldn't block store
    // creation, and getOrCreateWallet is idempotent — the wallet page's own
    // getWallet call would create it anyway on next visit.
    getOrCreateWallet(vendorId).catch((err) => {
      console.error(`[store] wallet provisioning failed for ${vendorId}:`, err.message);
    });

    return created;
  } catch (err) {
    // Concurrent first-visit race — the unique vendorId index makes the loser
    // land here; return the winner's document.
    if (err.code === 11000) {
      const store = await Store.findOne({ vendorId });
      if (store) return store;
    }
    throw err;
  }
}

function serializeConnectedCatalog(cat) {
  if (!cat) return null;
  return {
    sourceUrl: cat.sourceUrl,
    platform: cat.platform,
    status: cat.status,
    productCount: cat.productCount ?? 0,
    connectedAt: cat.connectedAt ?? null,
    lastSyncedAt: cat.lastSyncedAt ?? null,
  };
}

// Shared, public-safe shape (also spread into the public storefront). The
// connected-catalog details are vendor-private — added only in getMyStore.
function serializeStore(store) {
  return {
    handle: store.handle,
    name: store.name,
    description: store.description,
    sectors: store.sectors,
    whatsapp: store.whatsapp,
    social: {
      instagram: store.social?.instagram || null,
      facebook: store.social?.facebook || null,
      tiktok: store.social?.tiktok || null,
      x: store.social?.x || null,
    },
    gallery: store.gallery,
    locations: (store.locations || []).map((loc) => ({
      label: loc.label || null,
      area: loc.area || null,
      state: loc.state || null,
    })),
  };
}

function presentPublicListing(p, vendor) {
  const method = p.delivery?.method;
  return {
    id: p._id,
    name: p.name,
    slug: p.slug || null,
    kind: p.kind ?? "product",
    quoteOnRequest: p.quoteOnRequest ?? false,
    price: p.price,
    priceMax: p.priceMax ?? null,
    currency: p.currency,
    mainImageUrl: p.mainImageUrl,
    thumbnailUrls: p.thumbnailUrls || [],
    videoUrl: p.videoUrl ?? null,
    description: p.description,
    quantity: p.quantity ?? null,
    sectorValue: p.sectorValue ?? null,
    category: (p.sectorValue && sectorLabel(p.sectorValue)) || p.categoryId || null,
    checkoutEligible: isCheckoutEligible(p, vendor),
    attributes: (p.attributes || []).map((a) => ({
      name: a.name,
      value: a.value,
    })),
    // Phase 2 delivery field — product page shows method/areas/note;
    // partner fees stay at checkout (see docs/delivery-integration-plan.md).
    delivery: {
      method:
        method === "included" || method === "byol" || method === "none"
          ? method
          : "none",
      areas: Array.isArray(p.delivery?.areas) ? p.delivery.areas : [],
      note: p.delivery?.note ?? null,
    },
  };
}

// ── GET /api/store/me ────────────────────────────────────────────────────────

export async function getMyStore(req, res, next) {
  try {
    const store = await getOrCreateStore(req.user.userId);
    res.json({
      success: true,
      data: {
        ...serializeStore(store),
        connectedCatalog: serializeConnectedCatalog(store.connectedCatalog),
      },
    });
  } catch (err) {
    next(err);
  }
}

// ── PUT /api/store/me ────────────────────────────────────────────────────────

export async function updateMyStore(req, res, next) {
  try {
    const store = await getOrCreateStore(req.user.userId);
    const { handle, name, description, sectors, whatsapp, gallery, social } =
      req.body ?? {};

    // Sectors are no longer edited here — they're canonical on User.sectors
    // (set at signup, edited via PATCH /auth/sectors) and this store's own
    // `sectors` is just that list's derived display-label cache. Reject
    // rather than silently ignore, so a stale client build fails loudly
    // instead of writing to a field nothing else reads from anymore.
    if (sectors !== undefined) {
      throw new AppError(
        "Sectors are managed via your account's sectors, not the store profile.",
        400,
      );
    }

    if (handle !== undefined) {
      const next_ = String(handle).toLowerCase().trim();
      if (!HANDLE_RE.test(next_)) {
        throw new AppError(
          "Handle must be 2–30 characters: lowercase letters, numbers and hyphens.",
          400,
        );
      }
      if (next_ !== store.handle) {
        if (await Store.exists({ handle: next_ })) {
          throw new AppError("That handle is already taken.", 409);
        }
        store.handle = next_;
      }
    }

    if (name !== undefined) {
      const trimmed = String(name).trim();
      if (!trimmed || trimmed.length > 80) {
        throw new AppError("Store name must be 1–80 characters.", 400);
      }
      store.name = trimmed;
    }

    if (description !== undefined) {
      const trimmed = String(description).trim();
      if (trimmed.length > 600) {
        throw new AppError("Description must be 600 characters or fewer.", 400);
      }
      store.description = trimmed;
    }

    if (whatsapp !== undefined) {
      let digits = String(whatsapp).replace(/[^\d]/g, "");
      if (digits && (digits.length < 7 || digits.length > 15)) {
        throw new AppError("WhatsApp number looks invalid.", 400);
      }
      // wa.me deep links need the full international number (country code,
      // no leading 0) — a vendor typing their number in local Nigerian
      // format ("0801...") would otherwise save a value that silently
      // breaks every "Chat on WhatsApp" link (see velte's buildWhatsappLink,
      // which normalizes defensively at render time too).
      if (digits.startsWith("0")) digits = `234${digits.slice(1)}`;
      store.whatsapp = digits || null;
    }

    if (social !== undefined) {
      if (!social || typeof social !== "object") {
        throw new AppError("Social links must be a set of https URLs.", 400);
      }
      const next = { ...(store.social?.toObject?.() ?? store.social ?? {}) };
      for (const key of ["instagram", "facebook", "tiktok", "x"]) {
        if (social[key] === undefined) continue;
        const raw = social[key];
        if (raw == null || raw === "") {
          next[key] = null;
          continue;
        }
        let parsed;
        try {
          parsed = new URL(String(raw).trim());
        } catch {
          throw new AppError("Enter a full https link.", 400);
        }
        if (parsed.protocol !== "https:" || parsed.href.length > 200) {
          throw new AppError("Links must be https and under 200 characters.", 400);
        }
        next[key] = parsed.href;
      }
      store.social = next;
      store.markModified("social");
    }

    if (gallery !== undefined) {
      if (!Array.isArray(gallery) || gallery.length > MAX_GALLERY) {
        throw new AppError(
          `Gallery can hold at most ${MAX_GALLERY} photos.`,
          400,
        );
      }
      if (!gallery.every((u) => /^https:\/\//.test(String(u)))) {
        throw new AppError("Gallery entries must be https image URLs.", 400);
      }
      store.gallery = gallery;
    }

    await store.save();
    // Description/sectors/name may have changed — re-embed. Fire-and-forget:
    // never block the store update on a third-party AI call.
    embedAndSaveStore(store);
    res.json({
      success: true,
      data: {
        ...serializeStore(store),
        connectedCatalog: serializeConnectedCatalog(store.connectedCatalog),
      },
    });
  } catch (err) {
    next(err);
  }
}

// ── POST /api/store/connect-catalog ──────────────────────────────────────────
// Connected Catalogs (spec §16.1). The vendor pastes their own store URL; we
// probe it to detect the platform and count products, then record the source so
// the sync-mirror pipeline can ingest it. Sync-mirror, not live proxy — the
// vendor's site stays the source of truth.

const PROBE_TIMEOUT_MS = 6000;

/** Reject non-http(s) URLs and obvious internal targets (basic SSRF guard). */
function normalizeSourceUrl(raw) {
  let value = String(raw || "").trim();
  if (!value) throw new AppError("Enter your website address.", 400);
  if (!/^https?:\/\//i.test(value)) value = `https://${value}`;

  let url;
  try {
    url = new URL(value);
  } catch {
    throw new AppError("That doesn't look like a valid website address.", 400);
  }
  if (!/^https?:$/.test(url.protocol)) {
    throw new AppError("Only http and https addresses are supported.", 400);
  }
  const host = url.hostname.toLowerCase();
  const isPrivate =
    host === "localhost" ||
    host === "127.0.0.1" ||
    host === "0.0.0.0" ||
    host.endsWith(".local") ||
    /^10\./.test(host) ||
    /^192\.168\./.test(host) ||
    /^172\.(1[6-9]|2\d|3[01])\./.test(host);
  if (isPrivate) {
    throw new AppError("That address can't be reached publicly.", 400);
  }
  // Store the origin — adapters build their own paths off it.
  return url.origin;
}

async function fetchWithTimeout(url, options = {}) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), PROBE_TIMEOUT_MS);
  try {
    return await fetch(url, {
      ...options,
      signal: controller.signal,
      redirect: "follow",
      headers: { "User-Agent": "VelteConnect/1.0 (+catalog-sync)" },
    });
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Detect the catalog platform behind `origin` and count products. Supported
 * platforms today: WooCommerce (Store API) and Shopify (products.json). Custom
 * sites and other builders aren't auto-readable yet, so anything else is
 * recorded as "review" (not a live connection). The first-party `/velte-feed`
 * adapter (spec §16.1) is intentionally left out until we open up custom sites.
 */
async function probeCatalog(origin) {
  // 1. WooCommerce Store API — public, no auth. Total lives in X-WP-Total.
  try {
    const res = await fetchWithTimeout(
      `${origin}/wp-json/wc/store/products?per_page=1`,
    );
    if (res.ok) {
      const total = parseInt(res.headers.get("x-wp-total") || "", 10);
      const body = await res.json().catch(() => null);
      if (Array.isArray(body)) {
        return {
          platform: "woocommerce",
          status: "connected",
          productCount: Number.isFinite(total) ? total : body.length,
        };
      }
    }
  } catch {
    /* fall through to the next adapter */
  }

  // 2. Shopify — /products.json (public, page-paginated at 250/page). Walk the
  //    pages for an exact count, capped so a huge store can't stall the request.
  try {
    const SHOPIFY_PAGE_SIZE = 250;
    const SHOPIFY_MAX_PAGES = 20; // safety cap: counts up to 5,000 products
    let total = 0;
    let isShopify = false;

    for (let page = 1; page <= SHOPIFY_MAX_PAGES; page += 1) {
      const res = await fetchWithTimeout(
        `${origin}/products.json?limit=${SHOPIFY_PAGE_SIZE}&page=${page}`,
      );
      if (!res.ok) break;
      const body = await res.json().catch(() => null);
      if (!body || !Array.isArray(body.products)) break;
      if (page === 1) isShopify = true; // first valid page confirms Shopify
      total += body.products.length;
      // A short (or empty) page is the last one — stop walking.
      if (body.products.length < SHOPIFY_PAGE_SIZE) break;
    }

    if (isShopify) {
      return { platform: "shopify", status: "connected", productCount: total };
    }
  } catch {
    /* fall through */
  }

  // Not a supported platform — record it as "review" (a demand signal for which
  // builders vendors want) but don't claim a live connection.
  return { platform: "unknown", status: "review", productCount: 0 };
}

export async function connectCatalog(req, res, next) {
  try {
    const sourceUrl = normalizeSourceUrl(req.body?.source_url);
    const probe = await probeCatalog(sourceUrl);

    const store = await getOrCreateStore(req.user.userId);
    store.connectedCatalog = {
      sourceUrl,
      platform: probe.platform,
      status: probe.status,
      productCount: probe.productCount,
      connectedAt: new Date(),
      lastSyncedAt: null,
    };
    await store.save();

    res.json({
      success: true,
      data: serializeConnectedCatalog(store.connectedCatalog),
    });
  } catch (err) {
    next(err);
  }
}

// ── GET /api/store/by-vendor/:vendorId ───────────────────────────────────────
// Public — no auth. Used by /api/search (velte frontend) to attach the
// matched product's own vendor storefront alongside its product card — a
// buyer asking "where can I find this" wants both the item AND who sells it,
// not just a WhatsApp number buried in the product card (Velte Connect's own
// "the store is the unit of the marketplace" point). Deliberately a plain
// data lookup, not a searchStores tool call: the LLM never needs to decide
// to fetch this, so it can't burn tool-call budget on it either.

export async function getStoreByVendorId(req, res, next) {
  try {
    const store = await Store.findOne({ vendorId: req.params.vendorId });
    if (!store) throw new AppError("Store not found.", 404);

    // Same User-avatar join getPublicStore already does below — the search
    // flow's "Sold by" store card wants the vendor's own profile picture
    // too, not just the store's gallery (already in serializeStore).
    const user = await User.findById(store.vendorId).select("avatar");

    res.json({
      success: true,
      data: {
        storeId: store._id,
        ...serializeStore(store),
        avatar: user?.avatar ?? null,
      },
    });
  } catch (err) {
    next(err);
  }
}

// ── GET /api/store/by-handle/:handle ─────────────────────────────────────────
// Public — no auth. Powers the /store/:handle page: store profile + vendor
// display bits + a slice of their catalog.

export async function getPublicStore(req, res, next) {
  try {
    const handle = String(req.params.handle).toLowerCase();
    const store = await Store.findOne({ handle });
    if (!store) throw new AppError("Store not found.", 404);

    const [user, products, vendorRatings, recentReviews, activeAdverts, tier] = await Promise.all([
      User.findById(store.vendorId).select("avatar area state company country verification accountVerified +payout"),
      Product.find({ vendorId: store.vendorId, isSuspended: { $ne: true } })
        .sort({ isFeatured: -1, createdAt: -1 })
        .limit(24)
        .select(LISTING_PUBLIC_FIELDS)
        .lean(),
      Review.aggregate([
        {
          $match: {
            vendorId: store.vendorId,
            $or: [{ kind: "vendor" }, { kind: { $exists: false } }],
          },
        },
        { $group: { _id: "$rating", count: { $sum: 1 } } },
      ]),
      Review.find({
        vendorId: store.vendorId,
        $or: [{ kind: "vendor" }, { kind: { $exists: false } }],
      })
        .sort({ createdAt: -1 })
        .limit(20)
        .populate("buyerId", "name avatar")
        .lean(),
      HubAdvert.find({
        vendorId: store.vendorId,
        status: "active",
      })
        .sort({ createdAt: -1 })
        .select("_id headline blurb imageUrl productId")
        .lean(),
      resolveTier({ id: store.vendorId, type: "vendor" }).catch(() => "vendor_free"),
    ]);

    const vendorReviews = ratingSummary(vendorRatings);
    const isEnterprise = tier === "vendor_enterprise";

    const hasPhysicalLocation = Boolean(
      (store.locations && store.locations.length > 0) ||
      user?.area ||
      user?.state
    );

    res.json({
      success: true,
      data: {
        ...serializeStore(store),
        // Needed by the search flow's getVendorProducts tool result so a
        // buyer's later "Chat on WhatsApp" click can bill the right vendor's
        // wallet (see search.controller.js's chargeLead) — not exposed via
        // the shared serializeStore since getMyStore has no such use for it.
        vendorId: store.vendorId,
        avatar: user?.avatar ?? null,
        area: user?.area ?? null,
        state: user?.state ?? null,
        country: user?.country ?? "Nigeria",
        companyLocation: user?.company?.location ?? null,
        storeType: hasPhysicalLocation ? "physical" : "online",
        tier: tier || "vendor_free",
        isEnterprise,
        enterprise: isEnterprise,
        verified: Boolean(
          user?.verification?.phoneVerifiedAt ||
          user?.verification?.addressVerifiedAt ||
          user?.accountVerified
        ),
        addressVerified: Boolean(user?.verification?.addressVerifiedAt),
        ratingAvg: vendorReviews.avg,
        ratingCount: vendorReviews.count,
        ratingDistribution: vendorReviews.distribution,
        reviews: (recentReviews || []).map((r) => ({
          id: String(r._id),
          rating: r.rating,
          text: r.text || "",
          createdAt: r.createdAt ? r.createdAt.toISOString() : null,
          buyerName: r.buyerId?.name || "Verified Customer",
          buyerAvatar: r.buyerId?.avatar || null,
          reply: r.reply || null,
          repliedAt: r.repliedAt ? r.repliedAt.toISOString() : null,
        })),
        adverts: (activeAdverts || []).map((ad) => ({
          id: String(ad._id),
          headline: ad.headline,
          blurb: ad.blurb || "",
          imageUrl: ad.imageUrl,
          productId: ad.productId ? String(ad.productId) : null,
        })),
        // Shim: keeps the API response shape stable for the frontend (which
        // still reads PublicStore.businessType) now that the account no
        // longer stores one frozen businessType — derived fresh from the
        // store's current sectors instead, so it also reflects any sectors
        // added/removed after signup.
        businessType: mergeBusinessTypeFromLabels(store.sectors) ?? "retail",
        products: products.map((p) => presentPublicListing(p, user)),
      },
    });
  } catch (err) {
    next(err);
  }
}

// Fisher-Yates, in place. Used only to vary DISPLAY order after a fair
// selection — never to decide WHICH items get picked (that's always
// strictly oldest-lastFeaturedAt-first, see the two callers below), so a
// reload still looks fresh without weakening the rotation guarantee.
export function shuffleInPlace(arr) {
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
}

// Shared by every buyer-facing browse/preview surface below (marketplace
// preview, vendors preview, full marketplace browse) — a vendor excluded
// here never surfaces to a buyer through ANY of them. Two independent
// reasons to exclude:
//   • hidden/blocked — the vendor opted out of discovery, or was blocked.
//   • underfunded wallet — same rule AI search enforces (staffly-ai-
//     backend's retrieval.service.js filterWalletEligible): a browse-
//     sourced "Chat" click bills the vendor's wallet exactly like a
//     search-sourced one (see MarketplaceCard's reportLead), so a vendor
//     who can't cover MIN_LEAD_COST_KOBO — the flat per-lead rate,
//     the only floor that actually matters for "can they afford even ONE
//     more lead" (see that constant's own doc comment in
//     utils/leadPricing.js for why one flat floor covers every tier) —
//     shouldn't surface here either. `$in`, not `$nin`, on the funded
//     set — a vendor with NO wallet row at all must also be excluded,
//     same "no wallet = 0 balance, ineligible" semantics as
//     retrieval.service.js's own comment on this.
export async function getVendorEligibilityFilter(extraExcludeIds = []) {
  const [hiddenVendorIds, fundedVendorIds, exemptVendorIds] = await Promise.all([
    User.find({
      $or: [{ hiddenFromSearch: true }, { isBlocked: true }],
    }).distinct("_id"),
    Wallet.find({ balanceKobo: { $gte: MIN_LEAD_COST_KOBO } }).distinct(
      "vendorId",
    ),
    // Q6: Enterprise vendors stay discoverable even with a dry wallet —
    // they don't pay the lead fee.
    PlatformSubscription.find({
      ownerType: "vendor",
      plan: "vendor_enterprise",
      status: { $in: ["trialing", "active", "past_due", "cancelled"] },
      currentPeriodEnd: { $gt: new Date() },
    }).distinct("ownerId"),
  ]);
  return {
    $nin: [...hiddenVendorIds, ...extraExcludeIds],
    $in: [...fundedVendorIds, ...exemptVendorIds],
  };
}

// ── GET /api/store/marketplace-preview ───────────────────────────────────────
// Public — no auth. Powers the "/" homepage's marketplace preview: a flat
// product/service grid (Instagram-shop style, vendor shown as a small
// byline) — deliberately browse-first, not AI search. Decided 2026-08-05:
// at 14 vendors / ~17 listings, AI chat (/search) alone wasn't converting —
// an open-text box over a thin catalog misses more often than it hits. This
// gives buyers something real to look at and act on immediately; "See more"
// on the page hands off to /search for AI-assisted discovery once they've
// scrolled past what's shown here. Revisit (drop this, lean fully on
// /search) once the catalog is big enough that browsing stops being viable.
//
// Fair rotation (2026-08-06), not $sample: pure random sampling has no
// memory, so nothing stops the same handful of products going unshown for
// an unlucky streak — worse the bigger the catalog gets relative to
// MARKETPLACE_PREVIEW_LIMIT. Sorting by lastFeaturedAt ascending (null/
// missing sorts first, i.e. "never shown" always wins) always surfaces
// whoever's waited longest, then marks them just-shown — a real guarantee
// every product cycles through within ceil(catalogSize / LIMIT) requests,
// not a probabilistic hope. Display order is still shuffled afterward
// (shuffleInPlace) so a reload doesn't look identically ordered.
const MARKETPLACE_PREVIEW_LIMIT = 12;

export async function getMarketplacePreview(req, res, next) {
  try {
    const vendorFilter = await getVendorEligibilityFilter();

    const products = await Product.find({
      isSuspended: { $ne: true },
      vendorId: vendorFilter,
    })
      .sort({ lastFeaturedAt: 1, createdAt: 1 })
      .limit(MARKETPLACE_PREVIEW_LIMIT)
      .select(LISTING_PUBLIC_FIELDS)
      .lean();

    if (products.length > 0) {
      await Product.updateMany(
        { _id: { $in: products.map((p) => p._id) } },
        { $set: { lastFeaturedAt: new Date() } },
      );
    }
    shuffleInPlace(products);

    const vendorIds = [...new Set(products.map((p) => String(p.vendorId)))];
    const [stores, users] = await Promise.all([
      Store.find({ vendorId: { $in: vendorIds } })
        .select("vendorId name handle whatsapp tier")
        .lean(),
      // Avatar + payout (select:false) so checkoutEligible can include the
      // recipient check without leaking account details onto the card JSON.
      User.find({ _id: { $in: vendorIds } })
        .select("avatar tier +payout")
        .lean(),
    ]);
    const storeByVendorId = new Map(
      stores.map((s) => [String(s.vendorId), s]),
    );
    const userById = new Map(users.map((u) => [String(u._id), u]));

    // A product whose vendor has no store yet (shouldn't happen in practice —
    // getOrCreateStore runs on first dashboard visit — but the byline has
    // nothing to attach to without one) is dropped rather than shown with a
    // blank vendor name.
    const items = products
      .map((p) => {
        const store = storeByVendorId.get(String(p.vendorId));
        if (!store) return null;
        const vendor = userById.get(String(p.vendorId));
        const listing = presentPublicListing(p, vendor);
        const vendorTier = vendor?.tier || store.tier || "vendor_free";
        const isEnt = vendorTier === "vendor_enterprise";
        return {
          ...listing,
          vendorId: p.vendorId,
          storeName: store.name,
          storeHandle: store.handle,
          storeAvatar: vendor?.avatar ?? null,
          tier: vendorTier,
          isEnterprise: isEnt,
          enterprise: isEnt,
          whatsapp: isEnt ? store.whatsapp : null,
        };
      })
      .filter(Boolean);

    res.json({ success: true, data: items });
  } catch (err) {
    next(err);
  }
}

// ── GET /api/store/vendors-preview ───────────────────────────────────────────
// Public — no auth. Powers the "/" homepage's Vendors section — a Twitter-
// profile-style card per vendor (sliding cover of the store's own gallery
// photos, avatar overlapping the bottom edge, name + verified badge). Sits
// alongside getMarketplacePreview (which shows individual listings): this
// one shows the vendors themselves, so a buyer scanning the homepage sees
// who's actually behind the products, not just the products in isolation.
//
// Fair rotation, not $sample — same reasoning and mechanism as
// getMarketplacePreview above (lastFeaturedAt-ascending selection,
// shuffled display order): guarantees every vendor rotates through the
// homepage instead of trusting pure randomness not to strand one.
const VENDORS_PREVIEW_LIMIT = 12;

export async function getVendorsPreview(req, res, next) {
  try {
    const vendorFilter = await getVendorEligibilityFilter();

    const stores = await Store.find({
      vendorId: vendorFilter,
    })
      .sort({ lastFeaturedAt: 1, createdAt: 1 })
      .limit(VENDORS_PREVIEW_LIMIT)
      .select("vendorId name handle description sectors whatsapp gallery")
      .lean();

    if (stores.length > 0) {
      await Store.updateMany(
        { _id: { $in: stores.map((s) => s._id) } },
        { $set: { lastFeaturedAt: new Date() } },
      );
    }
    shuffleInPlace(stores);

    const users = await User.find({
      _id: { $in: stores.map((s) => s.vendorId) },
    })
      .select("avatar tier")
      .lean();
    const userByVendorId = new Map(
      users.map((u) => [String(u._id), u]),
    );

    const items = stores.map((s) => {
      const u = userByVendorId.get(String(s.vendorId));
      const vendorTier = u?.tier || s.tier || "vendor_free";
      const isEnt = vendorTier === "vendor_enterprise";
      return {
        vendorId: s.vendorId,
        name: s.name,
        handle: s.handle,
        description: s.description || null,
        sectors: s.sectors || [],
        tier: vendorTier,
        isEnterprise: isEnt,
        enterprise: isEnt,
        whatsapp: isEnt ? s.whatsapp : null,
        gallery: s.gallery || [],
        avatar: u?.avatar ?? null,
      };
    });

    res.json({ success: true, data: items });
  } catch (err) {
    next(err);
  }
}

// ── GET /api/store/vendors ────────────────────────────────────────────────────
// Public — no auth. The FULL vendor directory for the /marketplace browse
// page — same relationship to getVendorsPreview that getMarketplaceBrowse
// has to getMarketplacePreview: no cap, no lastFeaturedAt bookkeeping
// (that's purely for making repeated teaser-sized SLICES rotate fairly),
// shuffled per request instead.
export async function getVendorsBrowse(req, res, next) {
  try {
    const vendorFilter = await getVendorEligibilityFilter();

    const stores = await Store.find({ vendorId: vendorFilter })
      .select("vendorId name handle description sectors whatsapp gallery")
      .lean();

    shuffleInPlace(stores);

    const users = await User.find({
      _id: { $in: stores.map((s) => s.vendorId) },
    })
      .select("avatar tier")
      .lean();
    const userByVendorId = new Map(
      users.map((u) => [String(u._id), u]),
    );

    const items = stores.map((s) => {
      const u = userByVendorId.get(String(s.vendorId));
      const vendorTier = u?.tier || s.tier || "vendor_free";
      const isEnt = vendorTier === "vendor_enterprise";
      return {
        vendorId: s.vendorId,
        name: s.name,
        handle: s.handle,
        description: s.description || null,
        sectors: s.sectors || [],
        tier: vendorTier,
        isEnterprise: isEnt,
        enterprise: isEnt,
        whatsapp: isEnt ? s.whatsapp : null,
        gallery: s.gallery || [],
        avatar: u?.avatar ?? null,
      };
    });

    res.json({ success: true, data: items });
  } catch (err) {
    next(err);
  }
}

// ── GET /api/store/by-handle/:handle/similar ─────────────────────────────────
// Public — no auth. Powers the /store/:handle page's "Other vendors you may
// like" section — other discoverable vendors sharing at least one of this
// store's sectors, so a buyer browsing one storefront can hop to comparable
// ones instead of dead-ending on it. Same VendorPreviewItem shape as
// getVendorsPreview/getVendorsBrowse (the frontend reuses VendorCard as-is).
const SIMILAR_VENDORS_LIMIT = 6;

function serializeVendorPreview(store, avatarByVendorId) {
  return {
    vendorId: store.vendorId,
    name: store.name,
    handle: store.handle,
    description: store.description || null,
    sectors: store.sectors || [],
    whatsapp: store.whatsapp,
    gallery: store.gallery || [],
    avatar: avatarByVendorId.get(String(store.vendorId)) ?? null,
  };
}

export async function getSimilarVendors(req, res, next) {
  try {
    const handle = String(req.params.handle).toLowerCase();
    const store = await Store.findOne({ handle }).select("vendorId sectors");
    if (!store) throw new AppError("Store not found.", 404);

    let matches = [];
    if (store.sectors.length > 0) {
      const vendorFilter = await getVendorEligibilityFilter([store.vendorId]);
      matches = await Store.find({
        vendorId: vendorFilter,
        sectors: { $in: store.sectors },
      })
        .select("vendorId name handle description sectors whatsapp gallery")
        .lean();
      shuffleInPlace(matches);
      matches = matches.slice(0, SIMILAR_VENDORS_LIMIT);
    }

    // Pad with other eligible vendors (no shared sector) when overlap alone
    // doesn't fill the section — still excludes the store itself and anyone
    // already picked above, so the section never repeats a vendor.
    if (matches.length < SIMILAR_VENDORS_LIMIT) {
      const excludeIds = [store.vendorId, ...matches.map((s) => s.vendorId)];
      const fillerFilter = await getVendorEligibilityFilter(excludeIds);
      const filler = await Store.find({ vendorId: fillerFilter })
        .select("vendorId name handle description sectors whatsapp gallery")
        .limit(SIMILAR_VENDORS_LIMIT - matches.length)
        .lean();
      matches = [...matches, ...filler];
    }

    const users = await User.find({
      _id: { $in: matches.map((s) => s.vendorId) },
    })
      .select("avatar")
      .lean();
    const avatarByVendorId = new Map(
      users.map((u) => [String(u._id), u.avatar ?? null]),
    );

    res.json({
      success: true,
      data: matches.map((s) => serializeVendorPreview(s, avatarByVendorId)),
    });
  } catch (err) {
    next(err);
  }
}

// ── GET /api/store/categories ────────────────────────────────────────────────
// Public — no auth. Mirrors listCategories (categories.routes.js is
// vendor-authenticated, used by the Add-Offering wizard's own category
// picker) but exposed here for buyer-facing surfaces — the marketplace
// browse page's category rail shows every real category, including ones
// with zero current listings, so the taxonomy itself communicates breadth.
export async function getPublicCategories(req, res, next) {
  try {
    const categories = await Category.find().sort({ name: 1 }).lean();
    res.json({
      success: true,
      data: categories.map((c) => ({ id: c._id, name: c.name, emoji: c.emoji })),
    });
  } catch (err) {
    next(err);
  }
}

// ── GET /api/store/marketplace ───────────────────────────────────────────────
// Public — no auth. The FULL buyer-facing catalog (unlike
// getMarketplacePreview's capped, rotating teaser) — every eligible
// product/service, no limit. No lastFeaturedAt bookkeeping here either:
// that mechanism exists purely to make repeated teaser-sized SLICES of the
// catalog rotate fairly, which stops applying once nothing is being sliced.
// Display order is still shuffled per request (shuffleInPlace) so a reload
// doesn't look static.
export async function getMarketplaceBrowse(req, res, next) {
  try {
    const vendorFilter = await getVendorEligibilityFilter();

    const products = await Product.find({
      isSuspended: { $ne: true },
      vendorId: vendorFilter,
    })
      .select(LISTING_PUBLIC_FIELDS)
      .lean();

    shuffleInPlace(products);

    const vendorIds = [...new Set(products.map((p) => String(p.vendorId)))];
    const [stores, users] = await Promise.all([
      Store.find({ vendorId: { $in: vendorIds } })
        .select("vendorId name handle whatsapp tier")
        .lean(),
      User.find({ _id: { $in: vendorIds } })
        .select("avatar tier +payout")
        .lean(),
    ]);
    const storeByVendorId = new Map(stores.map((s) => [String(s.vendorId), s]));
    const userById = new Map(users.map((u) => [String(u._id), u]));

    // Same "no store yet = drop it" rule as getMarketplacePreview.
    const items = products
      .map((p) => {
        const store = storeByVendorId.get(String(p.vendorId));
        if (!store) return null;
        const vendor = userById.get(String(p.vendorId));
        const listing = presentPublicListing(p, vendor);
        const vendorTier = vendor?.tier || store.tier || "vendor_free";
        const isEnt = vendorTier === "vendor_enterprise";
        return {
          ...listing,
          categoryId: p.categoryId ?? null,
          vendorId: p.vendorId,
          storeName: store.name,
          storeHandle: store.handle,
          storeAvatar: vendor?.avatar ?? null,
          tier: vendorTier,
          isEnterprise: isEnt,
          enterprise: isEnt,
          whatsapp: isEnt ? store.whatsapp : null,
        };
      })
      .filter(Boolean);

    res.json({ success: true, data: items });
  } catch (err) {
    next(err);
  }
}

function verifiedOf(user) {
  const v = user?.verification || {};
  return Boolean(v.ninVerifiedAt || v.cacReviewedAt);
}

function ratingSummary(rows) {
  const distribution = { 1: 0, 2: 0, 3: 0, 4: 0, 5: 0 };
  let total = 0;
  let sum = 0;
  for (const row of rows) {
    const rating = Number(row._id);
    const count = row.count || 0;
    if (rating >= 1 && rating <= 5) {
      distribution[rating] = count;
      total += count;
      sum += rating * count;
    }
  }
  return {
    avg: total > 0 ? Math.round((sum / total) * 10) / 10 : null,
    count: total,
    distribution,
  };
}

async function buildPublicProductPayload(product, req) {
  await ensureProductSlug(product);

  const store = await Store.findOne({ vendorId: product.vendorId });
  if (!store) throw new AppError("Store not found.", 404);

  const [user, productRatingRows, vendorRatings, vendorTier] =
    await Promise.all([
      User.findById(store.vendorId).select(
        "avatar state country verification hiddenFromSearch isBlocked +payout",
      ),
      Review.aggregate([
        { $match: { kind: "product", productId: product._id } },
        { $group: { _id: "$rating", count: { $sum: 1 } } },
      ]),
      Review.aggregate([
        {
          $match: {
            vendorId: store.vendorId,
            $or: [{ kind: "vendor" }, { kind: { $exists: false } }],
          },
        },
        { $group: { _id: "$rating", count: { $sum: 1 } } },
      ]),
      // Same source as getPublicStore — User/Store have no denormalised tier;
      // enterprise lives on PlatformSubscription.
      resolveTier({ id: store.vendorId, type: "vendor" }).catch(
        () => "vendor_basic",
      ),
    ]);

  if (!user || user.hiddenFromSearch || user.isBlocked) {
    throw new AppError("Product not found.", 404);
  }

  const signedIn = Boolean(req.actor?.id);
  const tier = await resolveTier(req.actor);
  // Contact vendor: Buyer Premium or Vendor Enterprise only — Basic stays gated.
  const canContact = can(tier, "hub_social_contact");
  const productReviews = ratingSummary(productRatingRows);
  const vendorReviews = ratingSummary(vendorRatings);

  const state = user.state?.trim() || null;
  const country = user.country?.trim() || "Nigeria";

  const isEnterprise = vendorTier === "vendor_enterprise";

  return {
    product: presentPublicListing(product, user),
    store: {
      handle: store.handle,
      name: store.name,
      description: store.description || null,
      sectors: store.sectors || [],
      vendorId: String(store.vendorId),
      avatar: user.avatar ?? null,
      verified: verifiedOf(user),
      tier: vendorTier,
      isEnterprise,
      enterprise: isEnterprise,
      // State + country only — never neighbourhood/street (area).
      state,
      country,
      locationLabel:
        state && country
          ? `${state}, ${country}`
          : state || country || null,
      ratingAvg: vendorReviews.avg,
      ratingCount: vendorReviews.count,
      whatsapp: (canContact && isEnterprise) ? store.whatsapp || null : null,
    },
    reviews: {
      product: productReviews,
      vendor: vendorReviews,
    },
    viewer: {
      signedIn,
      premium: canContact,
      tier,
    },
  };
}

// ── GET /api/store/products/by-slug/:slug ────────────────────────────────────
// Public product detail for /{slug}. resolveActor optional (never 401s).
// Contact/order need a signed-in viewer — WhatsApp is stripped for guests.
export async function getPublicProductBySlug(req, res, next) {
  try {
    const slug = String(req.params.slug || "")
      .trim()
      .toLowerCase();
    if (!slug) throw new AppError("Product not found.", 404);

    let product = await Product.findOne({
      slug,
      isSuspended: { $ne: true },
    })
      .select(LISTING_PUBLIC_FIELDS)
      .lean();

    // Legacy rows may still be addressed by ObjectId while slug backfill
    // catches up — only accept a 24-hex id so random words don't hit findById.
    if (!product && /^[a-f0-9]{24}$/i.test(slug)) {
      product = await Product.findOne({
        _id: slug,
        isSuspended: { $ne: true },
      })
        .select(LISTING_PUBLIC_FIELDS)
        .lean();
    }

    if (!product) throw new AppError("Product not found.", 404);

    const data = await buildPublicProductPayload(product, req);
    res.json({ success: true, data });
  } catch (err) {
    next(err);
  }
}

// ── GET /api/store/by-handle/:handle/products/:productId ─────────────────────
// Kept for old /store/:handle/:id links — returns the same payload (incl.
// slug) so the frontend can redirect to /{slug}.
export async function getPublicProduct(req, res, next) {
  try {
    const handle = String(req.params.handle).toLowerCase();
    const productId = String(req.params.productId);
    const store = await Store.findOne({ handle });
    if (!store) throw new AppError("Store not found.", 404);

    const product = await Product.findOne({
      _id: productId,
      vendorId: store.vendorId,
      isSuspended: { $ne: true },
    })
      .select(LISTING_PUBLIC_FIELDS)
      .lean();
    if (!product) throw new AppError("Product not found.", 404);

    const data = await buildPublicProductPayload(product, req);
    res.json({ success: true, data });
  } catch (err) {
    next(err);
  }
}

// ── GET /api/store/products/:id/image ────────────────────────────────────────
// Public — no auth. Backs velte's /s/p/:id short-link redirector — a
// WhatsApp click-to-chat pre-filled message can only carry TEXT (wa.me has
// no attachment param), so the workaround is a short, branded link in the
// message text that redirects straight to the product's photo, instead of
// pasting a long raw Cloudinary URL into the chat. Resolved server-side by
// id (never a client-supplied URL) specifically so this can't become an
// open redirect — the only possible destinations are Velte's own product
// photos, same suspended/hidden filtering as everywhere else buyer-facing.
export async function getProductImage(req, res, next) {
  try {
    const product = await Product.findOne({
      _id: req.params.id,
      isSuspended: { $ne: true },
    }).select("mainImageUrl vendorId");
    if (!product || !product.mainImageUrl) {
      throw new AppError("Image not found.", 404);
    }

    const vendor = await User.findById(product.vendorId).select(
      "hiddenFromSearch isBlocked",
    );
    if (!vendor || vendor.hiddenFromSearch || vendor.isBlocked) {
      throw new AppError("Image not found.", 404);
    }

    res.json({ success: true, data: { mainImageUrl: product.mainImageUrl } });
  } catch (err) {
    next(err);
  }
}

// ── GET /api/store/sitemap-handles ───────────────────────────────────────────
// Public — no auth. Feeds velte's src/app/sitemap.ts so every storefront is
// discoverable by search engines, not just the ones a crawler happens to
// stumble onto via a link. Deliberately minimal (handle + updatedAt only,
// same shape a sitemap <url> entry needs) — this is not a general "list
// stores" API. Excludes vendors hidden from search or blocked, same filter
// discovery already applies elsewhere (see retrieval.service.js's
// hiddenFromSearch check) — a page search engines shouldn't be surfacing
// buyers to anyway shouldn't be in the sitemap either.
export async function listStoreHandlesForSitemap(req, res, next) {
  try {
    const hiddenVendorIds = await User.find({
      $or: [{ hiddenFromSearch: true }, { isBlocked: true }],
    }).distinct("_id");

    const stores = await Store.find({ vendorId: { $nin: hiddenVendorIds } })
      .select("handle updatedAt")
      .lean();

    res.json({
      success: true,
      data: stores.map((s) => ({ handle: s.handle, updatedAt: s.updatedAt })),
    });
  } catch (err) {
    next(err);
  }
}
