import crypto from "crypto";
import { AppError } from "../middleware/errorHandler.js";

// The 6-digit pickup PIN for a BYOL (bring-your-own-logistics) order.
//
// The PIN is DERIVED, not stored: HMAC-SHA256 over the order and buyer ids,
// keyed with a server secret, folded to six digits. So:
//  - there is no plaintext PIN sitting in the database to leak;
//  - the buyer can see it again any time (it just recomputes the same value);
//  - the vendor can verify one without ever being shown it.
// It is only meaningful for an order that has a BYOL courier, and only
// while the order is accepted and not yet handed over (see the callers).

function secret() {
  const key = process.env.PICKUP_PIN_SECRET || process.env.JWT_SECRET;
  if (!key) throw new AppError("Pickup PIN is not configured.", 500);
  return key;
}

/** The order's PIN as a zero-padded 6-digit string. */
export function pickupPinFor(order) {
  const digest = crypto
    .createHmac("sha256", secret())
    .update(`pickup-pin:${order._id}:${order.buyerId}`)
    .digest();
  return String(digest.readUInt32BE(0) % 1_000_000).padStart(6, "0");
}

/**
 * The 6-digit DELIVERY code for an order carried by a Velte logistics firm.
 * The mirror image of the pickup PIN: the buyer holds it and gives it to the
 * courier at the door, and the courier types it to close the delivery — so a
 * delivery can only be marked done by someone the buyer actually met. Derived
 * the same way and for the same reasons (nothing stored, always recomputable),
 * under its own label so the two codes are unrelated.
 */
export function deliveryCodeFor(order) {
  const digest = crypto
    .createHmac("sha256", secret())
    .update(`delivery-code:${order._id}:${order.buyerId}`)
    .digest();
  return String(digest.readUInt32BE(0) % 1_000_000).padStart(6, "0");
}

export function verifyDeliveryCode(order, input) {
  const typed = Buffer.from(String(input ?? "").replace(/\D/g, ""));
  const real = Buffer.from(deliveryCodeFor(order));
  return typed.length === real.length && crypto.timingSafeEqual(typed, real);
}

/** Constant-time comparison of a typed PIN against the order's. */
export function verifyPickupPin(order, input) {
  const typed = Buffer.from(String(input ?? "").replace(/\D/g, ""));
  const real = Buffer.from(pickupPinFor(order));
  return typed.length === real.length && crypto.timingSafeEqual(typed, real);
}
