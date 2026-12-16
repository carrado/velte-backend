import { expireStaleOffers } from "../services/deliveryJobs.service.js";

// Lapses delivery offers a logistics firm never answered, and tells the buyer
// to choose another company. The firm's accept is also guarded by the offer's
// own deadline, so this sweep only decides WHEN the buyer hears about it, not
// whether a late accept can succeed.

export function startDeliveryOffersCron() {
  const tick = () => {
    expireStaleOffers().catch((err) => {
      console.error("[delivery] offer sweep failed:", err.message);
    });
  };
  setInterval(tick, 5 * 60 * 1000);
  setTimeout(tick, 25_000);
}
