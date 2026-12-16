import crypto from "crypto";

// Service-to-service guard: the caller sends INTERNAL_SERVICE_SECRET in the
// `x-internal-secret` header. For callers that are not a signed-in user — the
// super admin panel approving a logistics application, for instance. Refuses
// everything when the secret is not configured, rather than letting an empty
// header match an empty value.
export function verifyInternalSecret(req, res, next) {
  const expected = process.env.INTERNAL_SERVICE_SECRET;
  const given = req.get("x-internal-secret");
  if (!expected || !given) {
    return res.status(401).json({ success: false, message: "Not authorised" });
  }
  const a = Buffer.from(expected);
  const b = Buffer.from(given);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
    return res.status(401).json({ success: false, message: "Not authorised" });
  }
  next();
}
