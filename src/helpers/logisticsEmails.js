import dotenv from "dotenv-flow";
import { Resend } from "resend";
import fs from "fs";
import path from "path";

dotenv.config();

const resend = new Resend(process.env.RESEND_API_KEY);

const esc = (s) =>
  String(s ?? "").replace(
    /[&<>"']/g,
    (c) =>
      ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c],
  );

/**
 * Tells an approved logistics company how to open its account. Throws on
 * failure — the caller must know the link never left, so it does not mark
 * the application approved with nobody able to sign in.
 */
export async function sendLogisticsApprovedEmail({
  to,
  companyName,
  setupUrl,
  expiresInDays,
}) {
  try {
    const templatePath = path.join(
      process.cwd(),
      "src",
      "emailTemplates",
      "logisticsApproved.html",
    );
    const html = fs
      .readFileSync(templatePath, "utf8")
      .replace(/{{companyName}}/g, esc(companyName))
      .replace(/{{setupUrl}}/g, setupUrl)
      .replace(/{{expiresInDays}}/g, String(expiresInDays));

    const { error } = await resend.emails.send({
      to,
      from: "no-reply@velte.ng",
      subject: "Your Velte logistics application is approved",
      html,
    });
    if (error) throw new Error(error.message);
    console.log(`Logistics approval email sent to ${to}`);
  } catch (err) {
    console.error("Error sending logistics approval email:", err.message || err);
    throw new Error("Failed to send logistics approval email");
  }
}

/**
 * A short operational email to a logistics firm (a new job, and the like).
 * Inline HTML rather than a template file: it is one headline, a few lines and
 * a button. Throws on failure; callers treat it as best-effort — a firm that
 * misses the email still sees the job on its dashboard.
 */
export async function sendLogisticsJobEmail({
  to,
  companyName,
  subject,
  headline,
  lines,
  ctaLabel,
  ctaUrl,
}) {
  const body = (lines ?? [])
    .map((l) => `<p style="margin:0 0 12px;color:#475569;font-size:15px;line-height:1.55">${esc(l)}</p>`)
    .join("");
  const html = `<!doctype html><html><body style="margin:0;background:#f8fafc;font-family:-apple-system,Segoe UI,Roboto,Helvetica,Arial,sans-serif">
<div style="max-width:520px;margin:0 auto;padding:32px 20px">
<div style="background:#ffffff;border:1px solid #e2e8f0;border-radius:16px;padding:28px">
<p style="margin:0 0 4px;color:#94a3b8;font-size:12px;font-weight:700;letter-spacing:.06em;text-transform:uppercase">Velte Logistics</p>
<h1 style="margin:0 0 16px;color:#0f172a;font-size:20px">${esc(headline)}</h1>
<p style="margin:0 0 12px;color:#475569;font-size:15px">Hi ${esc(companyName)},</p>
${body}
<a href="${esc(ctaUrl)}" style="display:inline-block;margin-top:8px;background:#ff5500;color:#ffffff;text-decoration:none;font-weight:700;font-size:14px;padding:12px 22px;border-radius:12px">${esc(ctaLabel)}</a>
</div></div></body></html>`;

  const { error } = await resend.emails.send({
    to,
    from: "no-reply@velte.ng",
    subject,
    html,
  });
  if (error) throw new Error(error.message);
}
