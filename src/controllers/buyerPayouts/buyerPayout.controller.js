// Where a buyer's gig bounty is sent. Same rules as a vendor payout:
// the buyer types a bank and a number, Paystack's resolve supplies the
// name, and the stored recipient code is what a transfer is sent to.

import Buyer from "../../models/Buyer.model.js";
import { AppError } from "../../middleware/errorHandler.js";
import { presentPayout } from "../../utils/payoutPresenter.js";
import {
  listBanks,
  resolveAccountNumber,
  createTransferRecipient,
} from "../../services/paystack.service.js";
import { releaseHeldPayoutsForBuyer } from "../../services/gigEscrow.service.js";

const BANKS_TTL_MS = 24 * 60 * 60 * 1000;
let banksCache = null;
let banksCachedAt = 0;

async function getCachedBanks() {
  if (banksCache && Date.now() - banksCachedAt < BANKS_TTL_MS) return banksCache;
  banksCache = await listBanks();
  banksCachedAt = Date.now();
  return banksCache;
}

export async function getBuyerBanks(req, res, next) {
  try {
    res.json({ success: true, data: { banks: await getCachedBanks() } });
  } catch (err) {
    next(err);
  }
}

export async function resolveBuyerAccount(req, res, next) {
  try {
    const bankCode = String(req.body?.bankCode ?? "").trim();
    const accountNumber = String(req.body?.accountNumber ?? "").trim();
    if (!bankCode) throw new AppError("Select your bank.", 400);
    if (!/^\d{10}$/.test(accountNumber)) {
      throw new AppError("Account number must be 10 digits.", 400);
    }
    const banks = await getCachedBanks();
    if (!banks.some((b) => b.code === bankCode)) {
      throw new AppError("That bank isn't supported for payouts.", 400);
    }
    let resolved;
    try {
      resolved = await resolveAccountNumber({ accountNumber, bankCode });
    } catch {
      throw new AppError(
        "We couldn't find that account. Check the number and bank.",
        400,
      );
    }
    res.json({ success: true, data: { accountName: resolved.accountName } });
  } catch (err) {
    next(err);
  }
}

export async function saveBuyerPayoutAccount(req, res, next) {
  try {
    const bankCode = String(req.body?.bankCode ?? "").trim();
    const accountNumber = String(req.body?.accountNumber ?? "").trim();
    if (!bankCode) throw new AppError("Select your bank.", 400);
    if (!/^\d{10}$/.test(accountNumber)) {
      throw new AppError("Account number must be 10 digits.", 400);
    }
    const banks = await getCachedBanks();
    const bank = banks.find((b) => b.code === bankCode);
    if (!bank) throw new AppError("That bank isn't supported for payouts.", 400);

    const buyer = await Buyer.findById(req.buyer.buyerId).select("+payout");
    if (!buyer) throw new AppError("Account not found.", 404);

    if (
      buyer.payout?.recipientCode &&
      buyer.payout.bankCode === bankCode &&
      buyer.payout.accountNumber === accountNumber
    ) {
      releaseHeldPayoutsForBuyer(buyer._id).catch((err) => {
        console.error("[gigs] held payout release failed:", err.message);
      });
      res.json({ success: true, data: { payout: presentPayout(buyer.payout) } });
      return;
    }

    let resolved;
    try {
      resolved = await resolveAccountNumber({ accountNumber, bankCode });
    } catch {
      throw new AppError(
        "We couldn't find that account. Check the number and bank and try again.",
        400,
      );
    }

    let recipientCode;
    try {
      recipientCode = await createTransferRecipient({
        accountName: resolved.accountName,
        accountNumber,
        bankCode,
      });
    } catch {
      throw new AppError(
        "We couldn't set up payouts to that account. Please try again.",
        502,
      );
    }

    buyer.payout = {
      bankCode,
      bankName: bank.name,
      accountNumber,
      accountName: resolved.accountName,
      recipientCode,
      verifiedAt: new Date(),
    };
    await buyer.save();

    // A bounty approved before this account existed is still held. Send it now.
    releaseHeldPayoutsForBuyer(buyer._id).catch((err) => {
      console.error("[gigs] held payout release failed:", err.message);
    });

    res.json({ success: true, data: { payout: presentPayout(buyer.payout) } });
  } catch (err) {
    next(err);
  }
}
