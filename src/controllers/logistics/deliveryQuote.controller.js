import mongoose from "mongoose";
import User from "../../models/Users.js";
import { AppError } from "../../middleware/errorHandler.js";
import { canonicalState } from "../../utils/deliveryRules.js";
import { quoteDeliveryOptions } from "../../services/deliveryJobs.service.js";

// POST /api/delivery/quote  { vendorId, state, coords? }   (buyer session)
//
// The Velte logistics firms that can carry this vendor's goods to `state`,
// with each one's price for the journey, cheapest first. `coords` is the
// buyer's address, geocoded by the frontend's server (never by the browser);
// without it, prices are estimates from the two states and say so.
//
// The prices here are what the cart quote and checkout will charge, because
// all three go through quoteSingleFirm / quoteFirm.
export async function quote(req, res, next) {
  try {
    const { vendorId, state } = req.body ?? {};
    if (!mongoose.isValidObjectId(vendorId)) throw new AppError("Vendor not found.", 404);
    const buyerState = canonicalState(state);
    if (!buyerState) throw new AppError("Choose the state this order is going to.", 400);

    const vendor = await User.findById(vendorId).select("state company geo").lean();
    if (!vendor) throw new AppError("Vendor not found.", 404);

    const lat = Number(req.body?.coords?.lat);
    const lng = Number(req.body?.coords?.lng);
    const { options, reason } = await quoteDeliveryOptions({
      vendor,
      buyerState,
      buyerCoords: Number.isFinite(lat) && Number.isFinite(lng) ? { lat, lng } : null,
    });
    res.json({ success: true, data: { options, reason: reason ?? null } });
  } catch (err) {
    next(err);
  }
}
