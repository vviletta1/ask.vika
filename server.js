const path = require("path");
const fs = require("fs/promises");
const express = require("express");
const dotenv = require("dotenv");
const Stripe = require("stripe");

dotenv.config();

const app = express();
const port = Number(process.env.PORT || 5500);
const baseUrl = process.env.BASE_URL || `http://localhost:${port}`;
const dataDir = path.join(__dirname, "data");
const waitlistFile = path.join(dataDir, "waitlist-submissions.json");
const referralFile = path.join(dataDir, "referral-submissions.json");
const notificationEmail = process.env.NOTIFICATION_EMAIL || "violettabasdenn@gmail.com";
const googleSheetId = process.env.GOOGLE_SHEET_ID || "1asch8ivEwof9-Zp_2xiu01lVaYluzo80lPonX8tULoY";
const googleAppsScriptUrl =
  process.env.GOOGLE_APPS_SCRIPT_URL ||
  process.env.VITE_GOOGLE_APPS_SCRIPT_URL ||
  process.env.NEXT_PUBLIC_GOOGLE_APPS_SCRIPT_URL ||
  "";
const requiredAppsScriptUrl =
  "https://script.google.com/macros/s/AKfycbw4tN1KP3C1vz1rOMzIoeSf6W5kNXLvcOfAzmUyQ7i018h8iibUTl3uhScSo1KfUSA/exec";
const appsScriptExecPattern = /^https:\/\/script\.google\.com\/macros\/s\/[^/]+\/exec\/?$/i;

const priceMap = {
  starter: process.env.STRIPE_STARTER_PRICE_ID || "",
  growth: process.env.STRIPE_GROWTH_PRICE_ID || "",
  pro: process.env.STRIPE_PRO_PRICE_ID || "",
};

const trialPlan = (process.env.STRIPE_TRIAL_PLAN || "growth").toLowerCase();
const trialDays = Number(process.env.STRIPE_TRIAL_DAYS || 14);

const publishableKey = process.env.NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY || "";
const secretKey = process.env.STRIPE_SECRET_KEY || "";
const stripe = secretKey ? new Stripe(secretKey) : null;

app.use(express.json());
app.use(express.static(path.join(__dirname)));

app.get("/product.html", (_req, res) => {
  res.redirect(302, "/how-it-works.html");
});

async function ensureDataDir() {
  await fs.mkdir(dataDir, { recursive: true });
}

async function readJsonArray(filePath) {
  try {
    const raw = await fs.readFile(filePath, "utf8");
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch (error) {
    if (error.code === "ENOENT") return [];
    throw error;
  }
}

async function appendRecord(filePath, record) {
  await ensureDataDir();
  const records = await readJsonArray(filePath);
  records.push(record);
  await fs.writeFile(filePath, JSON.stringify(records, null, 2));
}

function isValidEmail(email) {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email);
}

function normalizeScriptUrl(url) {
  return String(url || "").trim().replace(/\/+$/, "");
}

async function sendToGoogleAppsScript(payload) {
  if (!googleAppsScriptUrl) {
    throw new Error("Google Apps Script URL is not configured.");
  }
  const resolvedScriptUrl = normalizeScriptUrl(googleAppsScriptUrl);
  if (!appsScriptExecPattern.test(resolvedScriptUrl)) {
    throw new Error("Google Apps Script URL is invalid. It must be a /exec deployment URL.");
  }
  if (resolvedScriptUrl !== normalizeScriptUrl(requiredAppsScriptUrl)) {
    throw new Error("Google Apps Script URL is misconfigured.");
  }

  if (process.env.NODE_ENV !== "production") {
    console.log("[AskVeyza Forms] Resolved Apps Script URL:", resolvedScriptUrl);
    console.log("[AskVeyza Forms] Request payload:", payload);
  }

  let response;
  try {
    response = await fetch(resolvedScriptUrl, {
      method: "POST",
      headers: { "Content-Type": "text/plain;charset=utf-8" },
      body: JSON.stringify(payload),
    });
  } catch {
    throw new Error("Unable to reach Apps Script endpoint");
  }

  const body = await response.text();
  if (process.env.NODE_ENV !== "production") {
    console.log("[AskVeyza Forms] Apps Script response status:", response.status);
    console.log("[AskVeyza Forms] Apps Script response body:", body);
  }
  const bodyLower = body.toLowerCase();
  const looksLikeGoogleDriveHtml =
    bodyLower.includes("<!doctype html") ||
    bodyLower.includes("<html") ||
    bodyLower.includes("google drive") ||
    bodyLower.includes("page not found") ||
    bodyLower.includes("unable to open the file at this time");

  if (looksLikeGoogleDriveHtml) {
    throw new Error("Wrong Apps Script endpoint or deployment access issue");
  }

  if (!response.ok) {
    throw new Error(`Apps Script sync failed (${response.status})`);
  }
}

app.get("/api/config", (_req, res) => {
  res.json({
    publishableKey,
    plans: Object.keys(priceMap),
  });
});

app.post("/api/create-checkout-session", async (req, res) => {
  try {
    const { plan, source } = req.body || {};
    const requestedPlan = String(plan || "").toLowerCase();
    const isTrial = requestedPlan === "trial";
    const normalizedPlan = isTrial ? trialPlan : requestedPlan;

    if (!stripe) {
      return res.status(500).json({ error: "Stripe secret key is not configured." });
    }

    if (!Object.prototype.hasOwnProperty.call(priceMap, normalizedPlan)) {
      return res.status(400).json({ error: "Invalid plan selection." });
    }

    const priceId = priceMap[normalizedPlan];
    if (!priceId) {
      return res.status(500).json({ error: `Missing Stripe price ID for plan: ${normalizedPlan}` });
    }

    const sessionPayload = {
      mode: "subscription",
      line_items: [{ price: priceId, quantity: 1 }],
      success_url: `${baseUrl}/success.html?session_id={CHECKOUT_SESSION_ID}`,
      cancel_url: `${baseUrl}/cancel.html?plan=${encodeURIComponent(normalizedPlan)}`,
      allow_promotion_codes: true,
      billing_address_collection: "auto",
      metadata: {
        plan: normalizedPlan,
        source: source ? String(source) : "website",
        checkoutType: isTrial ? "trial" : "paid",
      },
    };

    if (isTrial && trialDays > 0) {
      sessionPayload.subscription_data = { trial_period_days: trialDays };
    }

    const session = await stripe.checkout.sessions.create(sessionPayload);
    return res.json({ sessionId: session.id });
  } catch (error) {
    return res.status(500).json({ error: error.message || "Unable to start checkout." });
  }
});

app.post("/api/waitlist", async (req, res) => {
  try {
    const {
      name = "",
      email = "",
      business = "",
      businessType = "",
      website = "",
    } = req.body || {};

    const payload = {
      name: String(name).trim(),
      email: String(email).trim().toLowerCase(),
      business: String(business).trim(),
      businessType: String(businessType).trim(),
      website: String(website).trim(),
      source: "Waitlist",
      timestamp: new Date().toISOString(),
    };

    if (!payload.name || !payload.email || !payload.business || !payload.businessType) {
      return res.status(400).json({ error: "Please complete all required fields." });
    }
    if (!isValidEmail(payload.email)) {
      return res.status(400).json({ error: "Please enter a valid email address." });
    }

    try {
      await sendToGoogleAppsScript({
        sheetId: googleSheetId,
        notifyEmail: notificationEmail,
        source: payload.source,
        timestamp: payload.timestamp,
        name: payload.name,
        email: payload.email,
        business: payload.business,
        businessType: payload.businessType,
        website: payload.website,
      });
      await appendRecord(waitlistFile, payload);
    } catch (error) {
      return res.status(502).json({
        error: `Google Sheet sync failed: ${error.message}`,
      });
    }

    return res.json({ ok: true, message: "You're on the list. We'll keep you updated." });
  } catch (error) {
    return res.status(500).json({ error: error.message || "Unable to save waitlist submission." });
  }
});

app.post("/api/referral", async (req, res) => {
  try {
    const {
      referrerName = "",
      referrerEmail = "",
      referredName = "",
      referredEmail = "",
    } = req.body || {};

    const payload = {
      referrerName: String(referrerName).trim(),
      referrerEmail: String(referrerEmail).trim().toLowerCase(),
      referredName: String(referredName).trim(),
      referredEmail: String(referredEmail).trim().toLowerCase(),
      source: "Referral",
      timestamp: new Date().toISOString(),
    };

    if (!payload.referrerName || !payload.referrerEmail || !payload.referredName || !payload.referredEmail) {
      return res.status(400).json({ error: "Please complete all referral fields." });
    }
    if (!isValidEmail(payload.referrerEmail) || !isValidEmail(payload.referredEmail)) {
      return res.status(400).json({ error: "Please enter valid email addresses." });
    }

    try {
      await sendToGoogleAppsScript({
        sheetId: googleSheetId,
        notifyEmail: notificationEmail,
        source: payload.source,
        timestamp: payload.timestamp,
        referrerName: payload.referrerName,
        referrerEmail: payload.referrerEmail,
        referredName: payload.referredName,
        referredEmail: payload.referredEmail,
      });
      await appendRecord(referralFile, payload);
    } catch (error) {
      return res.status(502).json({
        error: `Google Sheet sync failed: ${error.message}`,
      });
    }

    return res.json({ ok: true, message: "Thanks! Your referral has been submitted." });
  } catch (error) {
    return res.status(500).json({ error: error.message || "Unable to save referral submission." });
  }
});

app.listen(port, () => {
  console.log(`chatbotv server running on ${baseUrl}`);
});
