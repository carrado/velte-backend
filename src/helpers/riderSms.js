import { sendSms } from "../services/sendchamp.service.js";
import { toGsmSafe } from "./vendorRequestSms.js";

// The one text a buyer's personal dispatch rider (BYOL) receives: who chose
// them (name and verified phone, so the rider can tell it is not a stranger),
// and what for. No link and no sign-up — the rider just calls the buyer.
//
// Everything typed by a buyer goes through toGsmSafe so one emoji cannot turn
// a 160-character text into several.

const CAP = 160;

function clip(text, room) {
  if (text.length <= room) return text;
  return `${text.slice(0, Math.max(room - 3, 0)).trimEnd()}...`;
}

export async function sendRiderOrderAlertSms({ rider, inviter, productTitle, vendorName }) {
  const head = "Velte: ";
  const who = `${toGsmSafe(inviter.name) || "A buyer"} (${inviter.phone})`;
  const item = toGsmSafe(productTitle || "");
  const from = toGsmSafe(vendorName || "");
  const what = item && from ? `${item} from ${from}` : item || from || "an order";
  const tail = " Expect their call.";
  const mid = ` picked you as their rider for: `;
  const room = CAP - head.length - who.length - mid.length - tail.length - 1;
  await sendSms(
    rider.phone,
    `${head}${who}${mid}${clip(what, room)}.${tail}`,
  );
}
