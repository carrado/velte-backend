import "./loadEnv.js";

import express from "express";
import mongoose from "mongoose";
import cookieParser from "cookie-parser";
import cors from "cors";
import helmet from "helmet";
import rateLimit from "express-rate-limit";
import mongoSanitize from "express-mongo-sanitize";
import hpp from "hpp";
import authRoutes from "./routes/auth.js";
import buyerAuthRoutes from "./routes/buyerAuth.routes.js";
import buyerRequestsRoutes from "./routes/buyerRequests.routes.js";
import buyerServicesRoutes from "./routes/buyerServices.routes.js";
import creditsRoutes from "./routes/credits.routes.js";
import vendorBuyerRequestsRoutes from "./routes/vendorBuyerRequests.routes.js";
import subscriptionRoutes from "./routes/subscription.routes.js";
import { errorHandler, notFound } from "./middleware/errorHandler.js";
import usersRoutes from "./routes/users.routes.js";
import productsRoutes from "./routes/products.routes.js";
import modifiersRoutes from "./routes/modifiers.routes.js";
import categoriesRoutes from "./routes/categories.routes.js";
import walletRoutes from "./routes/wallet.routes.js";
import payoutsRoutes from "./routes/payouts.routes.js";
import buyerPayoutsRoutes from "./routes/buyerPayouts.routes.js";
import logisticsRoutes from "./routes/logistics.routes.js";
import logisticsAuthRoutes from "./routes/logisticsAuth.routes.js";
import logisticsFirmRoutes from "./routes/logisticsFirm.routes.js";
import internalLogisticsRoutes from "./routes/internalLogistics.routes.js";
import cartRoutes from "./routes/cart.routes.js";
import deliveryRoutes from "./routes/delivery.routes.js";
import vendorOrdersRoutes from "./routes/vendorOrders.routes.js";
import storeRoutes from "./routes/store.routes.js";
import hubRoutes from "./routes/hub.routes.js";
import gigsRoutes from "./routes/gigs.routes.js";
import jobsRoutes from "./routes/jobs.routes.js";
import searchRoutes from "./routes/search.routes.js";
import notificationsRoutes from "./routes/notifications.routes.js";
import pushRoutes from "./routes/push.routes.js";
import referralsRoutes from "./routes/referrals.routes.js";
import shortlinksRoutes from "./routes/shortlinks.routes.js";
import shoppingPlanRoutes from "./routes/shoppingPlan.routes.js";
import platformSubscriptionRoutes from "./routes/platformSubscription.routes.js";
import trustRoutes from "./routes/trust.routes.js";
import { startKeepAlive } from "./initializers/keepAlive.js";
import { startWalletLowBalanceCron } from "./initializers/walletLowBalanceCron.js";
import { startUnverifiedUsersCleanupCron } from "./initializers/unverifiedUsersCleanupCron.js";
import { startAutoRechargeRetryCron } from "./initializers/autoRechargeRetryCron.js";
import { startBuyerRequestExpiryCron } from "./initializers/buyerRequestExpiryCron.js";
import { startBuyerRequestNotificationsCron } from "./jobs/buyerRequestNotifications.job.js";
import { startBuyerRequestVendorReminderCron } from "./jobs/buyerRequestVendorReminder.job.js";
import { startShoppingPlanCron } from "./jobs/shoppingPlan.job.js";
import { startOrderReleaseCron } from "./jobs/orderRelease.job.js";
import { startRiderCleanupCron } from "./jobs/riderCleanup.job.js";
import { startDeliveryOffersCron } from "./jobs/deliveryOffers.job.js";
import { startSubscriptionExpiryCron } from "./initializers/subscriptionExpiryCron.js";


const app = express();

// On Render (and similar PaaS) the app runs behind exactly ONE reverse proxy that
// sets X-Forwarded-For. Trust a single hop so req.ip is the real client IP — which
// express-rate-limit needs to key on (it errors when X-Forwarded-For is present but
// trust proxy is the default `false`). Deliberately `1`, not `true`: trusting every
// hop would let a client spoof X-Forwarded-For and slip the rate limiter.
app.set("trust proxy", 1);

app.use(helmet());
app.use(hpp());

// Detect current environment
const env = process.env.NODE_ENV || "development";

// Middleware
app.use(
  cors({
    // origin: process.env.ALLOWED_ORIGINS?.split(',') || '*',
    origin: [
      "http://localhost:4001",
      "https://velte-dev.vercel.app",
      "https://velte.ng",
    ],
    credentials: true,
  }),
);

// Paystack posts webhooks as application/json and signs the RAW request body.
// This route MUST see the unparsed bytes to verify the HMAC signature, so it has
// to bypass the global express.json() below — otherwise the JSON parser consumes
// the stream first, req.body becomes a parsed object, the signature check runs
// over the wrong data, fails (401), and no order is ever created. Mounting
// express.raw() for this exact path first leaves req.body as a Buffer and flags
// the body as already read, so the global express.json() then skips it.
app.use("/api/subscription/webhook", express.raw({ type: "application/json" }));

app.use(express.json({ limit: "10kb" }));
app.use(express.urlencoded({ extended: true, limit: "10kb" }));
app.use(cookieParser());

app.use(mongoSanitize());

app.use(
  rateLimit({
    windowMs: 15 * 60 * 1000, // 15 minutes
    max: 100,
    standardHeaders: true,
    legacyHeaders: false,
    message: {
      success: false,
      message: "Too many requests, please try again later.",
    },
  }),
);

// Determine which MongoDB URI to use
let dbUri = "";

if (env === "production") {
  // Live site (velte.ng)
  dbUri = process.env.MONGODB_URI_PRODUCTION;
} else {
  // Localhost + Staging share same DB
  dbUri = process.env.MONGODB_URI;
}

// Connect to MongoDB
mongoose
  .connect(dbUri)
  .then(async () => {
    console.log(`✅ Connected to MongoDB (${env})`);
    const { ensureReviewIndexes } = await import("./models/Review.model.js");
    await ensureReviewIndexes();
  })
  .catch((err) => console.error("❌ MongoDB connection error:", err.message));

// Routes
app.use("/api/auth", authRoutes);
app.use("/api/buyer-auth", buyerAuthRoutes);
app.use("/api/buyer-requests", buyerRequestsRoutes);
app.use("/api/buyer-services", buyerServicesRoutes);
app.use("/api/credits", creditsRoutes);
app.use("/api/vendor/buyer-requests", vendorBuyerRequestsRoutes);
app.use("/api/subscription", subscriptionRoutes);
app.use("/api/platform-subscriptions", platformSubscriptionRoutes);
app.use("/api/trust", trustRoutes);
app.use("/api/users", usersRoutes);
app.use("/api/products", productsRoutes);
app.use("/api/modifiers", modifiersRoutes);
app.use("/api/categories", categoriesRoutes);
app.use("/api/wallet", walletRoutes);
app.use("/api/payouts", payoutsRoutes);
app.use("/api/buyer-payouts", buyerPayoutsRoutes);
app.use("/api/logistics-providers", logisticsRoutes);
app.use("/api/logistics-auth", logisticsAuthRoutes);
app.use("/api/logistics", logisticsFirmRoutes);
app.use("/api/internal/logistics-applications", internalLogisticsRoutes);
app.use("/api/cart", cartRoutes);
app.use("/api/delivery", deliveryRoutes);
app.use("/api/vendor/orders", vendorOrdersRoutes);
app.use("/api/store", storeRoutes);
app.use("/api/hub", hubRoutes);
app.use("/api/hub/gigs", gigsRoutes);
app.use("/api/hub/jobs", jobsRoutes);
app.use("/api/search", searchRoutes);
app.use("/api/notifications", notificationsRoutes);
app.use("/api/push", pushRoutes);
app.use("/api/referrals", referralsRoutes);
app.use("/api/shortlinks", shortlinksRoutes);
app.use("/api/shopping-plans", shoppingPlanRoutes);

// Health check route
app.get("/health", (req, res) => {
  res.json({
    status: "OK",
    environment: env,
    database: env === "production" ? "Production DB" : "Staging DB",
    timestamp: new Date().toISOString(),
  });
});

app.use(notFound);
app.use(errorHandler);

// Start server
const PORT = process.env.PORT || 7000;
app.listen(PORT, () => {
  console.log(`🚀 Server running on port ${PORT} (${env})`);

  // Keep free-tier hosting from idling the instance to sleep
  startKeepAlive();

  // Hourly sweep — notifies any vendor whose wallet has drifted low, not
  // just the ones who happen to trigger a new debit (see [[vendor_wallet]]).
  startWalletLowBalanceCron();

  // Daily sweep — deletes signups that never verified their email within
  // 7 days, freeing their email/username for a fresh registration.
  startUnverifiedUsersCleanupCron();

  // 15-min sweep — retries a failing auto-recharge on a schedule (5h retry /
  // 20h notify / 7-notification cap, all in maybeAutoRecharge), so a vendor
  // whose leads dry up mid-episode still gets retried and eventually
  // notified again, not just the ones lucky enough to get a new lead.
  startAutoRechargeRetryCron();

  // The old "vendor responded" 3h-batched buyer SMS sweep
  // (docs/velte_buyer_requests_mvp_spec.md §30-34,
  // jobs/buyerRequestNotifications.job.js) is gone for good (2026-08-18) —
  // buyers have no account/inbox to notify into anymore. A vendor who wants
  // to reach a buyer now does so directly on WhatsApp, immediately, after
  // Accepting a request (see vendorBuyerRequests.controller.js's
  // decideOnRequest) — there's no async "someone responded" gap left to
  // batch-notify about.

  // Hourly sweep — flips active Buyer Requests past their expiresAt to
  // "expired" (spec §11/§36).
  startBuyerRequestExpiryCron();

  // 3-hourly sweep — tells a buyer when vendors have accepted their Buyer
  // Request, batched into one notification per request. RESTORED 2026-09-03:
  // the version deleted on 2026-08-18 was removed because buyers had no
  // account to notify into, which stopped being true on 2026-08-26. Without
  // it a request is a one-way broadcast and the vendor quotes are never read.
  startBuyerRequestNotificationsCron();

  // Hourly sweep — nudges vendors who were matched to a Buyer Request but
  // have neither accepted nor declined, once per request, at that
  // request's own halfway point. The one gap left in the quote loop after
  // everything else in it turned out to already be built (2026-09-14).
  startBuyerRequestVendorReminderCron();

  // 5-minute sweep — advances every Shopping Plan whose next monitoring
  // cycle is due (deadline 7+ days away, recurring roughly every 24h with
  // a per-plan jitter — see shoppingPlan.job.js's own header for why this
  // lives here rather than as a frontend route/`after()` callback).
  startShoppingPlanCron();
  startOrderReleaseCron();
  startRiderCleanupCron();
  startDeliveryOffersCron();
  startSubscriptionExpiryCron();
});
