// Where a buyer's own rider, or an in-person pickup, is allowed.
//
// A personal dispatch rider, and a buyer collecting in person, only make sense
// inside the vendor's own state and not too far from the vendor. Anything that
// crosses a state border goes through a logistics company — a delivery
// company, or the buyer's own (BYOL) company — never a personal rider.
//
// Two checks, deliberately different in strength:
//   - STATE is a hard rule. It needs nothing but the vendor's state on file
//     and the state the buyer picked.
//   - DISTANCE only applies when both ends have coordinates (the vendor's pin,
//     and the buyer's address resolved by the frontend). If either is missing
//     it is skipped rather than guessed: a missing geocode must not block a
//     buyer who is plainly next door.
// The vendor's coordinates never leave the server; callers only get the
// verdict, so a street-level pin is never handed to a buyer.

export const NIGERIA_STATES = [
  "Abia", "Adamawa", "Akwa Ibom", "Anambra", "Bauchi", "Bayelsa", "Benue",
  "Borno", "Cross River", "Delta", "Ebonyi", "Edo", "Ekiti", "Enugu", "Gombe",
  "Imo", "Jigawa", "Kaduna", "Kano", "Katsina", "Kebbi", "Kogi", "Kwara",
  "Lagos", "Nasarawa", "Niger", "Ogun", "Ondo", "Osun", "Oyo", "Plateau",
  "Rivers", "Sokoto", "Taraba", "Yobe", "Zamfara", "Federal Capital Territory",
];

/** A personal rider is only allowed this far from the vendor. */
export const OWN_RIDER_MAX_KM = 50;

/** "Lagos State", "lagos", "FCT", "Abuja" -> a comparable key. */
export function stateKey(raw) {
  const cleaned = String(raw ?? "")
    .trim()
    .toLowerCase()
    .replace(/\s+state$/, "")
    .replace(/\s+/g, " ");
  if (!cleaned) return null;
  if (["fct", "abuja", "federal capital territory", "fct abuja"].includes(cleaned)) {
    return "federal capital territory";
  }
  return cleaned;
}

/** The canonical display name of a state, or null if it isn't one. */
export function canonicalState(raw) {
  const key = stateKey(raw);
  if (!key) return null;
  return NIGERIA_STATES.find((s) => s.toLowerCase() === key) ?? null;
}

export function haversineKm(a, b) {
  const rad = (d) => (d * Math.PI) / 180;
  const dLat = rad(b.lat - a.lat);
  const dLng = rad(b.lng - a.lng);
  const h =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 6371 * 2 * Math.asin(Math.sqrt(h));
}

function vendorPoint(vendor) {
  const c = vendor?.geo?.coordinates;
  if (!Array.isArray(c) || c.length !== 2) return null;
  const [lng, lat] = c;
  return Number.isFinite(lat) && Number.isFinite(lng) ? { lat, lng } : null;
}

/**
 * Whether this buyer may use their own personal rider, or collect in person.
 * `vendor` needs `state`, `company.state` and `geo`; `state` is where the
 * buyer wants it; `coords` ({lat, lng}) is optional.
 */
export function evaluateOwnLogistics({ vendor, state, coords }) {
  const vendorState = canonicalState(vendor?.state || vendor?.company?.state);
  const buyerState = canonicalState(state);

  const verdict = {
    vendorState,
    needsState: !buyerState,
    sameState: false,
    distanceKm: null,
    personalRider: false,
    pickup: false,
    reason: null,
  };

  if (!buyerState) {
    verdict.reason = "Choose the state this order is going to.";
    return verdict;
  }
  if (!vendorState) {
    verdict.reason =
      "We can't confirm where this vendor is, so use a delivery company for this order.";
    return verdict;
  }

  verdict.sameState = stateKey(buyerState) === stateKey(vendorState);
  if (!verdict.sameState) {
    verdict.reason = `Your own rider and in-person pickup only work inside ${vendorState}. For deliveries to other states, use a delivery company.`;
    return verdict;
  }

  // Same state: pickup is fine (the buyer decides how far to travel); a rider
  // is checked for distance when both ends are known.
  verdict.pickup = true;
  verdict.personalRider = true;

  const from = vendorPoint(vendor);
  if (from && coords && Number.isFinite(coords.lat) && Number.isFinite(coords.lng)) {
    verdict.distanceKm = Math.round(haversineKm(from, coords));
    if (verdict.distanceKm > OWN_RIDER_MAX_KM) {
      verdict.personalRider = false;
      verdict.reason = `That's about ${verdict.distanceKm} km from the vendor, too far for your own rider. Use a delivery company, or collect it yourself.`;
    }
  }
  return verdict;
}
