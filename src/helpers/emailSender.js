// import sgMail from "@sendgrid/mail";
import dotenv from 'dotenv-flow';
import { Resend } from "resend";
dotenv.config();

import fs from "fs";
import path from "path";


// sgMail.setApiKey(process.env.SENDGRID_API_KEY);
const resend = new Resend(process.env.RESEND_API_KEY);

export const sendVerificationEmail = async (to, name, otp) => {
  try {
    // Load the updated HTML template
    const templatePath = path.join(
      process.cwd(),
      "src",
      "emailTemplates",
      "verifyEmail.html"
    );

    let htmlContent = fs.readFileSync(templatePath, "utf8");

    // Replace placeholders
    htmlContent = htmlContent
      .replace(/{{name}}/g, name)
      .replace(/{{otp}}/g, otp)
      .replace(/{{email}}/g, encodeURIComponent(to))
      .replace(/{{clientUrl}}/g, process.env.CLIENT_URL);

    // Build email message
    const msg = {
      to,
      from: "no-reply@velte.ng",
      subject: "Verify Your Velte Account",
      html: htmlContent,
    };

    // Send the email — Resend's SDK resolves normally (doesn't throw) on an
    // API-level rejection (unverified domain, bad recipient, etc.); it comes
    // back as `error` in the response instead, so it must be checked here or
    // a rejected send silently logs as a success.
    const { error } = await resend.emails.send(msg);
    if (error) throw new Error(error.message);
    console.log(`✅ Verification email sent to ${to}`);
  } catch (error) {
    console.error("❌ Error sending verification email:", error);
    throw new Error("Failed to send verification email");
  }
};



export const sendPasswordChangeEmail = async (to, name, otp) => {
  try {
    const templatePath = path.join(
      process.cwd(),
      "src",
      "emailTemplates",
      "passwordChange.html"
    );

    let htmlContent = fs.readFileSync(templatePath, "utf8");

    htmlContent = htmlContent
      .replace(/{{name}}/g, name)
      .replace(/{{otp}}/g, otp);

    const { error } = await resend.emails.send({
      to,
      from: "no-reply@velte.ng",
      subject: "Velte Password Change Verification",
      html: htmlContent,
    });
    if (error) throw new Error(error.message);

    console.log(`✅ Password change email sent to ${to}`);
  } catch (error) {
    console.error("❌ Error sending password change email:", error);
    throw new Error("Failed to send password change email");
  }
};


/**
 * Emails the customer the secret key for the public order-tracking page. Sent on
 * order creation. The matching tracking link is delivered separately to the
 * customer's WhatsApp (via staffly) — the customer needs both to view the order.
 *
 * Throws on failure; callers should fire-and-forget so a mail outage never blocks
 * order creation or the Paystack webhook.
 */
export const sendOrderTrackingEmail = async (to, name, key, orderRef) => {
  try {
    const templatePath = path.join(
      process.cwd(),
      "src",
      "emailTemplates",
      "orderTracking.html"
    );

    let htmlContent = fs.readFileSync(templatePath, "utf8");

    htmlContent = htmlContent
      .replace(/{{name}}/g, name || "there")
      .replace(/{{key}}/g, key)
      .replace(/{{orderRef}}/g, orderRef || "");

    const { error } = await resend.emails.send({
      to,
      from: "no-reply@velte.ng",
      subject: "Your order tracking key",
      html: htmlContent,
    });
    if (error) throw new Error(error.message);

    console.log(`✅ Order tracking email sent to ${to}`);
  } catch (error) {
    console.error("❌ Error sending order tracking email:", error);
    throw new Error("Failed to send order tracking email");
  }
};


/**
 * Emails the customer their receipt after a successful payment. The rendered
 * receipt PDF is attached so the customer keeps a copy; a "View receipt" link to
 * the hosted PDF is also included as a fallback.
 *
 * Throws on failure; callers should fire-and-forget so a mail outage never blocks
 * the Paystack webhook (the order + payment are already recorded).
 */
export const sendReceiptEmail = async (
  to,
  name,
  { orderRef, receiptNumber, amount, receiptUrl, pdfBuffer } = {},
) => {
  try {
    const templatePath = path.join(
      process.cwd(),
      "src",
      "emailTemplates",
      "orderReceipt.html"
    );

    let htmlContent = fs.readFileSync(templatePath, "utf8");

    const amountText =
      typeof amount === "number" ? `₦${amount.toLocaleString()}` : amount || "";

    htmlContent = htmlContent
      .replace(/{{name}}/g, name || "there")
      .replace(/{{orderRef}}/g, orderRef || "")
      .replace(/{{receiptNumber}}/g, receiptNumber || "")
      .replace(/{{amount}}/g, amountText)
      .replace(/{{receiptUrl}}/g, receiptUrl || "#");

    const msg = {
      to,
      from: "no-reply@velte.ng",
      subject: `Your receipt${orderRef ? ` for order ${orderRef}` : ""}`,
      html: htmlContent,
    };

    // Attach the PDF when we have the rendered buffer; Resend accepts a Buffer
    // (or base64) as the attachment content.
    if (pdfBuffer) {
      msg.attachments = [
        {
          filename: `receipt-${receiptNumber || orderRef || "velte"}.pdf`,
          content: pdfBuffer,
        },
      ];
    }

    const { error } = await resend.emails.send(msg);
    if (error) throw new Error(error.message);
    console.log(`✅ Receipt email sent to ${to}`);
  } catch (error) {
    console.error("❌ Error sending receipt email:", error);
    throw new Error("Failed to send receipt email");
  }
};


export const sendPasswordResetEmail = async (to, name, otp) => {
  try {
    // Load the updated HTML template
    const templatePath = path.join(
      process.cwd(),
      "src",
      "emailTemplates",
      "passwordReset.html"
    );

    let htmlContent = fs.readFileSync(templatePath, "utf8");

    // Replace placeholders
    htmlContent = htmlContent
      .replace(/{{name}}/g, name)
      .replace(/{{otp}}/g, otp)

    // Build email message
    const msg = {
      to,
      from: "no-reply@velte.ng",
      subject: "Password Reset",
      html: htmlContent,
    };

    // Send the email
    const { error } = await resend.emails.send(msg);
    if (error) throw new Error(error.message);
    console.log(`✅ Password Reset email sent to ${to}`);
  } catch (error) {
    console.error("❌ Error sending password reset email:", error);
    throw new Error("Failed to send password reser email");
  }
};
export const sendSubscriptionExpiryEmail = async ({
  to,
  name,
  planName,
  intervalLabel,
  daysRemaining,
  expiryDate,
  renewUrl,
}) => {
  try {
    const templatePath = path.join(
      process.cwd(),
      "src",
      "emailTemplates",
      "subscriptionExpiry.html"
    );

    let htmlContent = fs.readFileSync(templatePath, "utf8");

    htmlContent = htmlContent
      .replace(/{{name}}/g, name || "there")
      .replace(/{{planName}}/g, planName)
      .replace(/{{intervalLabel}}/g, intervalLabel)
      .replace(/{{daysRemaining}}/g, daysRemaining)
      .replace(/{{expiryDate}}/g, expiryDate)
      .replace(/{{renewUrl}}/g, renewUrl);

    const msg = {
      to,
      from: "no-reply@velte.ng",
      subject: `Your Velte ${planName} subscription expires in ${daysRemaining}`,
      html: htmlContent,
    };

    const { error } = await resend.emails.send(msg);
    if (error) throw new Error(error.message);
    console.log(`✅ Subscription expiry email sent to ${to} (${daysRemaining})`);
  } catch (error) {
    console.error("❌ Error sending subscription expiry email:", error.message || error);
  }
};

export const sendBuyerSponsoredAdvertEmail = async ({
  to,
  vendorName,
  buyerName,
  headline,
  blurb,
  imageUrl,
  listingTitle,
  hubUrl,
}) => {
  try {
    if (!process.env.RESEND_API_KEY) {
      console.warn("⚠️ RESEND_API_KEY unset — skipping buyer sponsored advert email");
      return;
    }
    const templatePath = path.join(
      process.cwd(),
      "src",
      "emailTemplates",
      "buyerSponsoredAdvert.html"
    );

    let htmlContent = fs.readFileSync(templatePath, "utf8");

    const imageBlock = imageUrl
      ? `<img src="${imageUrl}" alt="Advert Poster" class="advert-img" />`
      : "";
    const blurbBlock = blurb
      ? `<p class="advert-blurb">${blurb}</p>`
      : "";

    htmlContent = htmlContent
      .replace(/{{vendorName}}/g, vendorName || "Vendor")
      .replace(/{{buyerName}}/g, buyerName || "A Premium Buyer")
      .replace(/{{headline}}/g, headline || "Sponsored Listing")
      .replace(/{{listingTitle}}/g, listingTitle || "Featured Catalog Listing")
      .replace(/{{imageBlock}}/g, imageBlock)
      .replace(/{{blurbBlock}}/g, blurbBlock)
      .replace(/{{hubUrl}}/g, hubUrl || `${process.env.CLIENT_URL || "https://velte.ng"}/hub`);

    const msg = {
      to,
      from: "no-reply@velte.ng",
      subject: `🎉 ${buyerName || "A Premium Buyer"} sponsored your listing on Velte Hub!`,
      html: htmlContent,
    };

    const { error } = await resend.emails.send(msg);
    if (error) throw new Error(error.message);
    console.log(`✅ Buyer-sponsored advert email delivered to ${to}`);
  } catch (error) {
    console.error("❌ Error sending buyer sponsored advert email:", error.message || error);
  }
};

/**
 * Invites a logistics company to join Velte (a buyer suggested them). Throws
 * on failure � the caller needs to know the invite never left, so it can
 * undo the invite row and tell the buyer.
 */
export const sendLogisticsInviteEmail = async ({
  to,
  companyName,
  inviterName,
  inviteUrl,
  expiresInDays,
}) => {
  try {
    const templatePath = path.join(
      process.cwd(),
      "src",
      "emailTemplates",
      "logisticsInvite.html"
    );

    let htmlContent = fs.readFileSync(templatePath, "utf8");

    // companyName and inviterName are typed by a buyer, so they are escaped
    // before they go into HTML.
    const esc = (s) =>
      String(s ?? "").replace(
        /[&<>"']/g,
        (c) =>
          ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c],
      );

    htmlContent = htmlContent
      .replace(/{{companyName}}/g, esc(companyName))
      .replace(/{{inviterName}}/g, esc(inviterName))
      .replace(/{{inviteUrl}}/g, inviteUrl)
      .replace(/{{expiresInDays}}/g, String(expiresInDays));

    const { error } = await resend.emails.send({
      to,
      from: "no-reply@velte.ng",
      subject: `${String(inviterName).replace(/[\r\n]+/g, " ")} invited you to deliver on Velte`,
      html: htmlContent,
    });
    if (error) throw new Error(error.message);
    console.log(`? Logistics invite email sent to ${to}`);
  } catch (error) {
    console.error("? Error sending logistics invite email:", error.message || error);
    throw new Error("Failed to send logistics invite email");
  }
};
