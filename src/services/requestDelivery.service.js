// Who a Buyer Request is actually delivered to.
//
// Semantic search finds vendors whose listings or store text already match.
// A vendor who only tagged the sector — plumbing, phone repair, cakes —
// and never uploaded that exact product or service is still the person the
// buyer is asking for, so they are unioned in from the sector taxonomy.
//
// Delivery is then split by tier (2026-12-01):
//   vendor_enterprise — every related request
//   vendor_basic      — 5 per Lagos calendar month
// The cap is per vendor, claimed atomically, so two requests at once cannot
// both take the fifth slot. A vendor over the cap is left off this request
// entirely: they are not texted, pushed, or shown it.

import User from "../models/Users.js";
import Store from "../models/Store.model.js";
import {
  SECTOR_KEYWORDS_BY_VALUE,
  SECTOR_LABEL_BY_VALUE,
} from "../utils/sectorLabels.js";
import { resolveTier } from "./tier.service.js";

export const BASIC_VENDOR_REQUESTS_PER_MONTH = 5;

const LAGOS_OFFSET_MS = 60 * 60 * 1000;

/** "YYYY-MM" in Africa/Lagos, which is UTC+1 all year. */
export function lagosMonthKey(now = new Date()) {
  const shifted = new Date(now.getTime() + LAGOS_OFFSET_MS);
  const month = String(shifted.getUTCMonth() + 1).padStart(2, "0");
  return `${shifted.getUTCFullYear()}-${month}`;
}

function queryTokens(text) {
  return new Set(
    String(text)
      .toLowerCase()
      .replace(/[^a-z0-9\s]/g, " ")
      .split(/\s+/)
      .filter((token) => token.length >= 3),
  );
}

/**
 * Sectors whose buyer-facing keywords actually appear in the request.
 * A multi-word phrase ("phone repair") outranks a single shared word
 * ("phone"), and a lone short word never qualifies a sector on its own.
 * At most three sectors, all close to the best score, so a vague query
 * does not fan out across the whole taxonomy.
 */
export function sectorsForQuery(queryText) {
  const query = String(queryText || "").toLowerCase().trim();
  if (query.length < 3) return [];
  const tokens = queryTokens(query);
  const scored = [];

  for (const [slug, keywords] of Object.entries(SECTOR_KEYWORDS_BY_VALUE)) {
    const label = SECTOR_LABEL_BY_VALUE[slug] || "";
    let score = 0;
    if (label && query.includes(label.toLowerCase())) score += 12;

    for (const raw of String(keywords || "").split(",")) {
      const phrase = raw.trim().toLowerCase();
      if (phrase.length < 4) continue;
      const words = phrase.split(/\s+/);
      if (words.length >= 2 && query.includes(phrase)) {
        score += 10;
        continue;
      }
      if (words.length === 1 && tokens.has(phrase)) {
        score += phrase.length >= 6 ? 8 : 3;
      }
    }

    if (score >= 8) scored.push({ slug, label, score });
  }

  scored.sort((a, b) => b.score - a.score);
  if (!scored.length) return [];
  const best = scored[0].score;
  return scored.filter((sector) => sector.score >= best - 4).slice(0, 3);
}

/**
 * Vendors who tagged one of these sectors, whether or not they listed the
 * exact item. Store.sectors holds labels; User.sectors holds slugs.
 */
export async function vendorIdsInSectors(sectors, { excludeVendorId } = {}) {
  if (!sectors?.length) return [];
  const labels = sectors.map((sector) => sector.label).filter(Boolean);
  const slugs = sectors.map((sector) => sector.slug).filter(Boolean);
  const excluded = excludeVendorId ? String(excludeVendorId) : null;

  const [stores, users] = await Promise.all([
    labels.length
      ? Store.find({ sectors: { $in: labels } }).select("vendorId").lean()
      : [],
    slugs.length
      ? User.find({
          sectors: { $in: slugs },
          accountVerified: true,
          isBlocked: { $ne: true },
        })
          .select("_id")
          .lean()
      : [],
  ]);

  const ids = [];
  const seen = new Set();
  const add = (id) => {
    if (!id) return;
    const key = String(id);
    if (excluded && key === excluded) return;
    if (seen.has(key)) return;
    seen.add(key);
    ids.push(key);
  };
  for (const store of stores) add(store.vendorId);
  for (const user of users) add(user._id);
  return ids;
}

export async function vendorIdsForQuery(queryText, options) {
  return vendorIdsInSectors(sectorsForQuery(queryText), options);
}

function underCapFilter(month) {
  return {
    $or: [
      { requestInbox: null },
      { "requestInbox.month": { $ne: month } },
      { "requestInbox.count": { $lt: BASIC_VENDOR_REQUESTS_PER_MONTH } },
    ],
  };
}

/** True when at least one of these vendors can still be delivered a request. Does not consume a slot. */
export async function hasDeliverableVendor(vendorIds) {
  if (!vendorIds?.length) return false;
  const month = lagosMonthKey();
  const tiers = await Promise.all(
    vendorIds.map((id) => resolveTier({ id, type: "vendor" })),
  );
  if (tiers.some((tier) => tier === "vendor_enterprise")) return true;
  const open = await User.exists({
    _id: { $in: vendorIds },
    ...underCapFilter(month),
  });
  return Boolean(open);
}

async function claimBasicSlot(vendorId, month) {
  const result = await User.updateOne(
    { _id: vendorId, ...underCapFilter(month) },
    [
      {
        $set: {
          requestInbox: {
            month,
            count: {
              $cond: [
                { $eq: ["$requestInbox.month", month] },
                { $add: [{ $ifNull: ["$requestInbox.count", 0] }, 1] },
                1,
              ],
            },
          },
        },
      },
    ],
  );
  return result.modifiedCount === 1;
}

/**
 * Enterprise vendors stay. Basic vendors stay only when this month still
 * has a free slot, and that slot is taken now so the notify loop cannot
 * exceed it. Input order is preserved (semantic matches before sector-only).
 */
export async function vendorsToNotify(vendorIds) {
  if (!vendorIds?.length) return [];
  const month = lagosMonthKey();
  const decisions = await Promise.all(
    vendorIds.map(async (id) => {
      const tier = await resolveTier({ id, type: "vendor" });
      if (tier === "vendor_enterprise") return id;
      return (await claimBasicSlot(id, month)) ? id : null;
    }),
  );
  return decisions.filter(Boolean);
}
