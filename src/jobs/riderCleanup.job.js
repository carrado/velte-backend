import Order from "../models/Order.model.js";

// A personal dispatch rider has no Velte account and no profile. The details a
// buyer typed for them (their phone number) live on the order that names them,
// and are removed once that order is fully resolved.
//
// "Fully resolved" is the order's own terminal state, not just "delivered":
//   - the buyer confirmed (or the window auto-confirmed) AND the payout has
//     left escrow, or
//   - the order was refunded / cancelled, or
//   - it was never paid (an abandoned checkout).
// An order still holding money (escrowed, frozen, releasing, refunding,
// failed) or still moving (paid … delivered, disputed) keeps the number.
//
// What goes: the rider's phone on the order. The rider's name stays (the
// buyer's history still reads "With your courier Ibrahim"); a name alone
// identifies no one. The only other trace of a rider, RiderNotice, expires by
// itself after a day.

const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;
// An unpaid `pending` order this old is an abandoned checkout, not a live one.
const PENDING_STALE_MS = 2 * DAY_MS;

export async function sweepRiderDetails() {
  const now = Date.now();
  const open = [
    { status: { $in: ["paid", "accepted", "dispatched", "delivered", "disputed"] } },
    { status: "pending", createdAt: { $gte: new Date(now - PENDING_STALE_MS) } },
    { settlement: { $in: ["escrowed", "frozen", "releasing", "refunding", "failed"] } },
  ];

  const { modifiedCount } = await Order.updateMany(
    { "byol.courierPhone": { $type: "string" }, $nor: open },
    { $set: { "byol.courierPhone": null } },
  );
  if (modifiedCount) {
    console.log(`[rider-cleanup] removed the rider phone from ${modifiedCount} resolved order(s)`);
  }
}

export function startRiderCleanupCron() {
  const tick = () => {
    sweepRiderDetails().catch((err) => {
      console.error("[rider-cleanup] sweep failed:", err.message);
    });
  };
  setInterval(tick, HOUR_MS);
  setTimeout(tick, 45_000);
}
