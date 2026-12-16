import mongoose from "mongoose";

// A number a personal-rider text was just sent to — nothing more. It exists
// only to stop the same stranger being texted again within a few minutes, and
// it deletes itself after a day (TTL index on `lastTextedAt`).
//
// A personal rider has no account and no profile. The details a buyer typed
// (name, phone) live on the order and are scrubbed when it resolves; see
// jobs/riderCleanup.job.js.
const riderNoticeSchema = new mongoose.Schema({
  phone: { type: String, required: true, unique: true },
  lastTextedAt: { type: Date, required: true, expires: 24 * 60 * 60 },
});

export default mongoose.model("RiderNotice", riderNoticeSchema);
