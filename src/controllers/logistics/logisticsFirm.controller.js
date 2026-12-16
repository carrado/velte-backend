import LogisticsFirm, {
  FLEET_VEHICLE_TYPES,
} from "../../models/LogisticsFirm.model.js";
import { AppError } from "../../middleware/errorHandler.js";
import { canonicalState, stateKey } from "../../utils/deliveryRules.js";

// Coverage areas and fleet for a signed-in logistics firm (Phase 0B, week 3).
// Every handler works on req.logistics.firmId only — a firm can never read or
// change another firm's rows.

const MAX_AREAS = 40;
const MAX_CITIES = 30;
const MAX_PRICE_PER_KM_KOBO = 100_000_00;
const MAX_MINIMUM_KOBO = 1_000_000_00;
const MAX_FLEET = 100_000;

const area = (a) => ({
  id: String(a._id),
  state: a.state,
  cities: a.cities ?? [],
  pricePerKmKobo: a.pricePerKmKobo,
  minimumChargeKobo: a.minimumChargeKobo,
  isActive: a.isActive,
});

function parseKobo(value, field, max) {
  if (!Number.isInteger(value) || value < 0 || value > max) {
    throw new AppError(
      `${field} must be a whole amount in kobo between 0 and ${max}.`,
      400,
    );
  }
  return value;
}

function parseCities(value) {
  if (!Array.isArray(value)) {
    throw new AppError("Cities must be a list.", 400);
  }
  const cleaned = [];
  const seen = new Set();
  for (const raw of value) {
    if (typeof raw !== "string") {
      throw new AppError("Each city must be text.", 400);
    }
    const city = raw.trim();
    if (!city) continue;
    if (city.length > 60) throw new AppError("A city name is too long.", 400);
    const key = city.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    cleaned.push(city);
  }
  if (cleaned.length > MAX_CITIES) {
    throw new AppError(`List at most ${MAX_CITIES} cities per state.`, 400);
  }
  return cleaned;
}

async function loadFirm(req) {
  const firm = await LogisticsFirm.findById(req.logistics.firmId);
  if (!firm) throw new AppError("Account not found.", 404);
  return firm;
}

// ── GET /api/logistics/coverage ─────────────────────────────────────────────
export async function listCoverage(req, res, next) {
  try {
    const firm = await loadFirm(req);
    res.json({
      success: true,
      data: { areas: firm.coverageAreas.map(area), limit: MAX_AREAS },
    });
  } catch (err) {
    next(err);
  }
}

// ── POST /api/logistics/coverage ────────────────────────────────────────────
export async function addCoverage(req, res, next) {
  try {
    const body = req.body ?? {};
    const state = canonicalState(body.state);
    if (!state) throw new AppError("Choose a Nigerian state.", 400);

    const cities = body.cities === undefined ? [] : parseCities(body.cities);
    const pricePerKmKobo = parseKobo(
      body.pricePerKmKobo,
      "Price per km",
      MAX_PRICE_PER_KM_KOBO,
    );
    const minimumChargeKobo = parseKobo(
      body.minimumChargeKobo,
      "Minimum charge",
      MAX_MINIMUM_KOBO,
    );

    const firm = await loadFirm(req);
    if (firm.coverageAreas.length >= MAX_AREAS) {
      throw new AppError(`You can cover at most ${MAX_AREAS} states.`, 400);
    }
    if (firm.coverageAreas.some((a) => stateKey(a.state) === stateKey(state))) {
      throw new AppError(
        `${state} is already in your coverage. Edit it instead.`,
        409,
      );
    }

    firm.coverageAreas.push({
      state,
      cities,
      pricePerKmKobo,
      minimumChargeKobo,
      isActive: body.isActive === undefined ? true : Boolean(body.isActive),
    });
    await firm.save();

    const created = firm.coverageAreas[firm.coverageAreas.length - 1];
    res.status(201).json({
      success: true,
      data: { area: area(created), areas: firm.coverageAreas.map(area) },
    });
  } catch (err) {
    next(err);
  }
}

// ── PATCH /api/logistics/coverage/:id ───────────────────────────────────────
// Partial: only the fields sent change. The state itself is fixed — to move a
// price to another state, add that state and remove this one.
export async function updateCoverage(req, res, next) {
  try {
    const body = req.body ?? {};
    const firm = await loadFirm(req);
    const target = firm.coverageAreas.id(req.params.id);
    if (!target) throw new AppError("Coverage area not found.", 404);

    if (body.cities !== undefined) target.cities = parseCities(body.cities);
    if (body.pricePerKmKobo !== undefined) {
      target.pricePerKmKobo = parseKobo(
        body.pricePerKmKobo,
        "Price per km",
        MAX_PRICE_PER_KM_KOBO,
      );
    }
    if (body.minimumChargeKobo !== undefined) {
      target.minimumChargeKobo = parseKobo(
        body.minimumChargeKobo,
        "Minimum charge",
        MAX_MINIMUM_KOBO,
      );
    }
    if (body.isActive !== undefined) {
      if (typeof body.isActive !== "boolean") {
        throw new AppError("isActive must be true or false.", 400);
      }
      target.isActive = body.isActive;
    }
    await firm.save();

    res.json({
      success: true,
      data: { area: area(target), areas: firm.coverageAreas.map(area) },
    });
  } catch (err) {
    next(err);
  }
}

// ── DELETE /api/logistics/coverage/:id ──────────────────────────────────────
export async function removeCoverage(req, res, next) {
  try {
    const firm = await loadFirm(req);
    const target = firm.coverageAreas.id(req.params.id);
    if (!target) throw new AppError("Coverage area not found.", 404);
    target.deleteOne();
    await firm.save();
    res.json({
      success: true,
      data: { areas: firm.coverageAreas.map(area) },
    });
  } catch (err) {
    next(err);
  }
}

// ── GET /api/logistics/fleet ────────────────────────────────────────────────
export async function getFleet(req, res, next) {
  try {
    const firm = await loadFirm(req);
    res.json({ success: true, data: { fleet: firm.fleet } });
  } catch (err) {
    next(err);
  }
}

// ── PATCH /api/logistics/fleet ──────────────────────────────────────────────
export async function updateFleet(req, res, next) {
  try {
    const body = req.body ?? {};
    const firm = await loadFirm(req);

    for (const key of ["vehicles", "drivers"]) {
      if (body[key] === undefined) continue;
      if (!Number.isInteger(body[key]) || body[key] < 0 || body[key] > MAX_FLEET) {
        throw new AppError(
          `${key[0].toUpperCase()}${key.slice(1)} must be a whole number between 0 and ${MAX_FLEET}.`,
          400,
        );
      }
      firm.fleet[key] = body[key];
    }

    if (body.types !== undefined) {
      if (
        !Array.isArray(body.types) ||
        body.types.some((t) => !FLEET_VEHICLE_TYPES.includes(t))
      ) {
        throw new AppError(
          `Vehicle types can be: ${FLEET_VEHICLE_TYPES.join(", ")}.`,
          400,
        );
      }
      firm.fleet.types = [...new Set(body.types)];
    }

    await firm.save();
    res.json({ success: true, data: { fleet: firm.fleet } });
  } catch (err) {
    next(err);
  }
}
