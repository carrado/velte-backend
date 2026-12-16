import crypto from "crypto";
import User from "../models/Users.js";
import Buyer from "../models/Buyer.model.js";
import LogisticsFirm from "../models/LogisticsFirm.model.js";
import PasswordReset from "../models/PasswordReset.model.js";
import { AppError } from "../middleware/errorHandler.js";
import { sendPasswordResetEmail } from "../helpers/emailSender.js";

// Forgot password for EVERY account type — vendor (User), buyer (Buyer) and
// logistics firm (LogisticsFirm) — behind one email-and-code flow.
//
// The code proves control of an inbox, and nothing else. So rather than
// asking the person which kind of account they mean (or guessing, and
// resetting the wrong one), a successful reset sets the new password on every
// password-bearing account registered to that address. The same address
// proving itself three times over is the same person, which is also the
// reasoning behind the verified-email identity link.

export const MIN_PASSWORD_LENGTH = 8;
const CODE_TTL_MS = 10 * 60 * 1000;
const MAX_ATTEMPTS = 5;

export const normalizeEmail = (value) =>
  typeof value === "string" ? value.toLowerCase().trim().slice(0, 254) : "";

const hashCode = (code) =>
  crypto.createHash("sha256").update(String(code)).digest("hex");

function safeEqual(a, b) {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && crypto.timingSafeEqual(x, y);
}

// The accounts a reset may touch. Each has to be one that could actually sign
// in with a password today:
//  - vendor: email-verified (registration creates the row BEFORE the OTP, so
//    an unverified row holds an address nobody has proved they own);
//  - buyer: has a password at all (Google-only buyers do not, and handing
//    one a password here would mint a login method they never had);
//  - firm: activated (an approved firm that has not used its setup link
//    finishes through that link, not through here).
async function accountsFor(email) {
  const [vendor, buyer, firm] = await Promise.all([
    User.findOne({ email, accountVerified: true }).select("+password"),
    Buyer.findOne({ email, accountVerified: true }).select("+password"),
    LogisticsFirm.findOne({ email, activatedAt: { $ne: null } }).select("+password"),
  ]);
  return {
    vendor,
    buyer: buyer?.password ? buyer : null,
    firm,
  };
}

const typesOf = ({ vendor, buyer, firm }) => [
  ...(vendor ? ["vendor"] : []),
  ...(buyer ? ["buyer"] : []),
  ...(firm ? ["logistics"] : []),
];

// Sends a code if the address belongs to any resettable account. Resolves the
// same way whether or not it does, so this cannot be used to find out who has
// an account.
export async function requestPasswordReset(rawEmail) {
  const email = normalizeEmail(rawEmail);
  if (!email || !email.includes("@")) {
    throw new AppError("Enter a valid email address.", 400);
  }

  const accounts = await accountsFor(email);
  if (typesOf(accounts).length === 0) return;

  const name =
    accounts.vendor?.name ||
    accounts.buyer?.name ||
    accounts.firm?.companyName ||
    "there";
  const code = String(crypto.randomInt(100000, 1000000));

  // Email first: a code that was stored but never delivered would lock out
  // the previous, still-valid one for nothing.
  await sendPasswordResetEmail(email, name, code);

  await PasswordReset.findOneAndUpdate(
    { email },
    {
      $set: {
        codeHash: hashCode(code),
        attempts: 0,
        expiresAt: new Date(Date.now() + CODE_TTL_MS),
      },
    },
    { upsert: true, new: true },
  );
}

// Checks a code against the stored hash, counting the attempt. Returns the
// pending reset; throws the same plain message for a wrong, missing or
// expired code so a guess learns nothing.
async function checkCode(email, code) {
  const invalid = () => new AppError("That code is invalid or has expired.", 400);
  if (!/^\d{6}$/.test(String(code ?? ""))) throw invalid();

  // Count the attempt BEFORE comparing, atomically, so parallel guesses
  // cannot all slip under the cap.
  const pending = await PasswordReset.findOneAndUpdate(
    { email, expiresAt: { $gt: new Date() }, attempts: { $lt: MAX_ATTEMPTS } },
    { $inc: { attempts: 1 } },
    { new: true },
  );
  if (!pending || !safeEqual(pending.codeHash, hashCode(code))) throw invalid();
  return pending;
}

// Lets the reset page confirm a code before the person types a password.
// Does not consume it.
export async function verifyResetCode(rawEmail, code) {
  const email = normalizeEmail(rawEmail);
  const pending = await checkCode(email, code);
  // A right guess should not use up one of the five.
  await PasswordReset.updateOne({ _id: pending._id }, { $inc: { attempts: -1 } });
}

export async function resetPassword(rawEmail, code, password) {
  const email = normalizeEmail(rawEmail);
  if (typeof password !== "string" || password.length < MIN_PASSWORD_LENGTH) {
    throw new AppError(
      `Password must be at least ${MIN_PASSWORD_LENGTH} characters.`,
      400,
    );
  }
  if (password.length > 128) throw new AppError("That password is too long.", 400);

  const pending = await checkCode(email, code);

  const accounts = await accountsFor(email);
  const types = typesOf(accounts);
  if (types.length === 0) throw new AppError("That code is invalid or has expired.", 400);

  // Spend the code first: if a save below fails midway, a retry needs a new
  // code, which is better than leaving a usable one behind.
  await PasswordReset.deleteOne({ _id: pending._id });

  for (const account of [accounts.vendor, accounts.buyer, accounts.firm]) {
    if (!account) continue;
    account.password = password; // hashed by each model's pre-save hook
    await account.save();
  }
  return types;
}

