import LogisticsFirm from "../../models/LogisticsFirm.model.js";
import { AppError } from "../../middleware/errorHandler.js";
import {
  listBanks,
  resolveAccountNumber,
  createTransferRecipient,
} from "../../services/paystack.service.js";
import { settlePendingPayouts } from "../../services/deliveryJobs.service.js";

// Where a logistics firm's delivery fees are paid. Same rules as the vendor's
// payout account (controllers/payouts/payout.controller.js, read it for the
// reasoning): the account NAME always comes from Paystack's resolve, never
// from the firm, so a mistyped number fails there rather than becoming a
// recipient that pays a stranger; saving the identical account twice is a
// no-op, because Paystack does not dedupe recipients.

const BANKS_TTL_MS = 24 * 60 * 60 * 1000;
let banksCache = null;
let banksCachedAt = 0;

async function getCachedBanks() {
  if (banksCache && Date.now() - banksCachedAt < BANKS_TTL_MS) return banksCache;
  banksCache = await listBanks();
  banksCachedAt = Date.now();
  return banksCache;
}

// The full number is never returned once stored.
function present(payout) {
  if (!payout?.recipientCode) return null;
  return {
    bankCode: payout.bankCode,
    bankName: payout.bankName,
    accountNumberMasked: `******${String(payout.accountNumber).slice(-4)}`,
    accountName: payout.accountName,
    verifiedAt: payout.verifiedAt,
  };
}

function readBody(req) {
  const bankCode = String(req.body?.bankCode ?? "").trim();
  const accountNumber = String(req.body?.accountNumber ?? "").trim();
  if (!bankCode) throw new AppError("Select your bank.", 400);
  if (!/^\d{10}$/.test(accountNumber)) {
    throw new AppError("Account number must be 10 digits.", 400);
  }
  return { bankCode, accountNumber };
}

async function resolveOrThrow({ accountNumber, bankCode }) {
  try {
    return await resolveAccountNumber({ accountNumber, bankCode });
  } catch {
    throw new AppError("We couldn't find that account. Check the number and bank.", 400);
  }
}

// GET /api/logistics/payout/banks
export async function getBanks(_req, res, next) {
  try {
    res.json({ success: true, data: { banks: await getCachedBanks() } });
  } catch (err) {
    next(err);
  }
}

// GET /api/logistics/payout
export async function getPayout(req, res, next) {
  try {
    const firm = await LogisticsFirm.findById(req.logistics.firmId).select("+payout");
    if (!firm) throw new AppError("Account not found.", 404);
    res.json({ success: true, data: { payout: present(firm.payout) } });
  } catch (err) {
    next(err);
  }
}

// POST /api/logistics/payout/resolve  { bankCode, accountNumber }
// Name-only preview; stores nothing.
export async function resolve(req, res, next) {
  try {
    const { bankCode, accountNumber } = readBody(req);
    const banks = await getCachedBanks();
    if (!banks.some((b) => b.code === bankCode)) {
      throw new AppError("That bank isn't supported for payouts.", 400);
    }
    const resolved = await resolveOrThrow({ accountNumber, bankCode });
    res.json({ success: true, data: { accountName: resolved.accountName } });
  } catch (err) {
    next(err);
  }
}

// POST /api/logistics/payout  { bankCode, accountNumber }
export async function savePayout(req, res, next) {
  try {
    const { bankCode, accountNumber } = readBody(req);
    const banks = await getCachedBanks();
    const bank = banks.find((b) => b.code === bankCode);
    if (!bank) throw new AppError("That bank isn't supported for payouts.", 400);

    const firm = await LogisticsFirm.findById(req.logistics.firmId).select("+payout");
    if (!firm) throw new AppError("Account not found.", 404);

    if (
      firm.payout?.recipientCode &&
      firm.payout.bankCode === bankCode &&
      firm.payout.accountNumber === accountNumber
    ) {
      res.json({ success: true, data: { payout: present(firm.payout) } });
      return;
    }

    const resolved = await resolveOrThrow({ accountNumber, bankCode });
    let recipientCode;
    try {
      recipientCode = await createTransferRecipient({
        accountName: resolved.accountName,
        accountNumber,
        bankCode,
      });
    } catch {
      throw new AppError("We couldn't set up payouts to that account. Please try again.", 502);
    }

    firm.payout = {
      bankCode,
      bankName: bank.name,
      accountNumber,
      accountName: resolved.accountName,
      recipientCode,
      verifiedAt: new Date(),
    };
    await firm.save();

    // Fees that finished while there was nowhere to send them go out now.
    settlePendingPayouts(firm._id).catch((err) =>
      console.error("[delivery] settle after payout save failed:", err.message),
    );

    res.json({ success: true, data: { payout: present(firm.payout) } });
  } catch (err) {
    next(err);
  }
}

// DELETE /api/logistics/payout
// Money already owed keeps the recipient it was claimed with; this only stops
// the NEXT fee being sent to the old account.
export async function removePayout(req, res, next) {
  try {
    const firm = await LogisticsFirm.findById(req.logistics.firmId).select("+payout");
    if (!firm) throw new AppError("Account not found.", 404);
    firm.payout = {};
    await firm.save();
    res.json({ success: true, message: "Payout account removed." });
  } catch (err) {
    next(err);
  }
}
