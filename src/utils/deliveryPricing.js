import { canonicalState, stateKey, haversineKm } from "./deliveryRules.js";

// What a logistics firm charges to carry one order, from the firm's own
// coverage rates (LogisticsFirm.coverageAreas) and the distance involved.
//
//   fee = max(minimumCharge, pricePerKm × distanceKm)
//
// Which area's rate applies: the firm collects the goods in the VENDOR's
// state, so a firm must cover the vendor's state to take the job at all, and
// that area's rates price it. A job that crosses a state border also needs the
// firm to cover the DESTINATION state — otherwise it would be quoting for a
// place it does not serve — and takes the dearer of the two areas' rates.
//
// Money is in kobo throughout.

/** Straight-line distance understates a road journey; this is the usual allowance. */
export const ROAD_FACTOR = 1.3;

// State capitals, used to estimate a journey when the buyer's address could
// not be geocoded. Approximate by design — they only ever stand in for a real
// pin, and a quote built on them is flagged `estimated`.
const STATE_CAPITALS = {
  abia: [5.53, 7.49],
  adamawa: [9.2, 12.48],
  "akwa ibom": [5.05, 7.93],
  anambra: [6.21, 7.07],
  bauchi: [10.31, 9.84],
  bayelsa: [4.92, 6.26],
  benue: [7.73, 8.52],
  borno: [11.83, 13.15],
  "cross river": [4.96, 8.33],
  delta: [6.2, 6.73],
  ebonyi: [6.32, 8.11],
  edo: [6.34, 5.63],
  ekiti: [7.62, 5.22],
  enugu: [6.46, 7.55],
  gombe: [10.29, 11.17],
  imo: [5.49, 7.03],
  jigawa: [11.76, 9.34],
  kaduna: [10.52, 7.44],
  kano: [12.0, 8.52],
  katsina: [12.99, 7.6],
  kebbi: [12.45, 4.2],
  kogi: [7.8, 6.74],
  kwara: [8.5, 4.55],
  lagos: [6.52, 3.38],
  nasarawa: [8.49, 8.52],
  niger: [9.61, 6.55],
  ogun: [7.16, 3.35],
  ondo: [7.25, 5.19],
  osun: [7.77, 4.56],
  oyo: [7.38, 3.95],
  plateau: [9.9, 8.86],
  rivers: [4.82, 7.03],
  sokoto: [13.06, 5.24],
  taraba: [8.89, 11.36],
  yobe: [11.75, 11.96],
  zamfara: [12.17, 6.66],
  "federal capital territory": [9.06, 7.49],
};

function capitalPoint(state) {
  const c = STATE_CAPITALS[stateKey(state) ?? ""];
  return c ? { lat: c[0], lng: c[1] } : null;
}

function vendorPoint(vendor) {
  const c = vendor?.geo?.coordinates;
  if (!Array.isArray(c) || c.length !== 2) return null;
  const [lng, lat] = c;
  return Number.isFinite(lat) && Number.isFinite(lng) ? { lat, lng } : null;
}

/**
 * The road distance of one delivery, in km, and how much to trust it.
 *  - `exact`: both ends are real pins (the vendor's, and the buyer's geocoded address).
 *  - `estimated`: one end is only a state capital.
 *  - null distance: same state and no pins — nothing to measure, so the
 *    firm's minimum charge applies.
 */
export function deliveryDistance({ vendor, vendorState, buyerState, buyerCoords }) {
  const from = vendorPoint(vendor);
  const hasBuyer =
    buyerCoords && Number.isFinite(buyerCoords.lat) && Number.isFinite(buyerCoords.lng);

  if (from && hasBuyer) {
    return {
      km: Math.max(1, Math.round(haversineKm(from, buyerCoords) * ROAD_FACTOR)),
      estimated: false,
    };
  }

  const sameState = stateKey(vendorState) === stateKey(buyerState);
  if (sameState) return { km: null, estimated: true };

  const a = from ?? capitalPoint(vendorState);
  const b = hasBuyer ? buyerCoords : capitalPoint(buyerState);
  if (!a || !b) return { km: null, estimated: true };
  return { km: Math.max(1, Math.round(haversineKm(a, b) * ROAD_FACTOR)), estimated: true };
}

const activeArea = (firm, state) =>
  (firm.coverageAreas ?? []).find(
    (a) => a.isActive !== false && stateKey(a.state) === stateKey(state),
  ) ?? null;

/**
 * What `firm` would charge for this route, or null when it does not cover it.
 * @returns {{ feeKobo:number, distanceKm:number|null, estimated:boolean, pricedBy:string } | null}
 */
export function quoteFirm(firm, { vendorState, buyerState, distance }) {
  const from = canonicalState(vendorState);
  const to = canonicalState(buyerState);
  if (!from || !to) return null;

  const pickupArea = activeArea(firm, from);
  if (!pickupArea) return null;
  const crossesBorder = stateKey(from) !== stateKey(to);
  const dropArea = crossesBorder ? activeArea(firm, to) : pickupArea;
  if (!dropArea) return null;

  const perKm = Math.max(pickupArea.pricePerKmKobo, dropArea.pricePerKmKobo);
  const minimum = Math.max(pickupArea.minimumChargeKobo, dropArea.minimumChargeKobo);
  const km = distance?.km ?? null;

  const byDistance = km == null ? 0 : Math.round(perKm * km);
  // Whole naira, rounded up: quotes are shown and charged in naira.
  const feeKobo = Math.ceil(Math.max(minimum, byDistance) / 100) * 100;

  return {
    feeKobo,
    distanceKm: km,
    estimated: Boolean(distance?.estimated) || km == null,
    pricedBy: pickupArea.state,
  };
}
