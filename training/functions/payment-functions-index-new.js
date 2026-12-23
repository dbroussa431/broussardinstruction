/**
 * BSA Portal Cloud Functions  (payment-functions-index-new.js)
 * =============================================================
 * Same idea as before — email + access code to get into the class,
 * PayPal to pay — but the important checks now happen HERE on the
 * server, where a visitor can't change them:
 *
 *   studentLogin           Checks email + access code against Firestore,
 *                          then hands the browser a signed Firebase login
 *                          token for THAT student only. Access codes are
 *                          never sent to a browser that didn't type them.
 *                          Too many wrong tries = short lockout.
 *
 *   (Enrollment form moved to purchase-request-new.js.)
 *
 *   (PayPal checkout moved to paypal-checkout-new.js.)
 *
 * HOW TO ADD THIS (do NOT replace your existing functions/index.js — your
 * scheduled/manual email functions live there):
 *   1. Put this file in your `functions` folder.
 *   2. Add this ONE line at the bottom of functions/index.js:
 *        Object.assign(exports, require("./payment-functions-index-new.js"));
 *      If index.js ALREADY has createPayPalOrder / capturePayPalOrder in it,
 *      delete those two old blocks first (keep everything else).
 *   3. Deploy ONLY these by name (never a plain `firebase deploy`):
 *        firebase deploy --only functions:studentLogin,functions:submitPurchaseRequest
 *      Later, once PayPal LIVE credentials are saved as secrets:
 *        firebase deploy --only functions:createPayPalOrder,functions:capturePayPalOrder
 * =============================================================
 */

const { onRequest } = require("firebase-functions/v2/https");
const { defineSecret } = require("firebase-functions/params");
const admin = require("firebase-admin");
const crypto = require("crypto");

if (!admin.apps.length) admin.initializeApp();
const db = admin.firestore();

// ── PayPal credentials (Firebase secrets — never in code) ─────────────
const PAYPAL_CLIENT_ID = defineSecret("PAYPAL_CLIENT_ID");
const PAYPAL_SECRET = defineSecret("PAYPAL_SECRET");

// ── Settings ──────────────────────────────────────────────────────────
// LIVE = real money. The secrets above MUST be your LIVE app credentials,
// and pay-config.js must use the matching LIVE client ID.
const PAYPAL_LIVE = true;
const PAYPAL_BASE = PAYPAL_LIVE
  ? "https://api-m.paypal.com"
  : "https://api-m.sandbox.paypal.com";

const COURSE_PRICE = "150.00";
const COURSE_CURRENCY = "USD";
const COURSE_NAME = "Broussard Shooting Academy";

const ALLOWED_ORIGINS = [
  "https://broussardshootingacademy.com",
  "https://www.broussardshootingacademy.com",
];

// Login lockout: this many wrong tries per email within the window.
const MAX_FAILED_LOGINS = 8;
const LOCKOUT_WINDOW_MS = 15 * 60 * 1000;

// ── Helpers ───────────────────────────────────────────────────────────
function normalizeEmail(v) {
  return String(v || "").trim().toLowerCase();
}
function normalizeAccessCode(v) {
  return String(v || "").trim().toUpperCase().replace(/\s+/g, "");
}

// Same look as before: BSA-{TIER}-{NAME4}-{XXXXXX}
// The ending is now 6 random letters/numbers from a secure generator
// (no 0/O/1/I so students don't mix them up). Old 4-digit codes still work.
const CODE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
function generateAccessCode(tier = "FULL", name = "") {
  const cleanName =
    (name || "STUDENT").toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 4) || "STUD";
  let tail = "";
  for (let i = 0; i < 6; i++) tail += CODE_ALPHABET[crypto.randomInt(CODE_ALPHABET.length)];
  return `BSA-${tier}-${cleanName}-${tail}`;
}

function safeEqual(a, b) {
  const ba = Buffer.from(String(a));
  const bb = Buffer.from(String(b));
  return ba.length === bb.length && crypto.timingSafeEqual(ba, bb);
}

function emailKey(email) {
  return crypto.createHash("sha256").update(email).digest("hex");
}

async function getPayPalAccessToken() {
  const auth = Buffer.from(
    `${PAYPAL_CLIENT_ID.value()}:${PAYPAL_SECRET.value()}`
  ).toString("base64");
  const resp = await fetch(`${PAYPAL_BASE}/v1/oauth2/token`, {
    method: "POST",
    headers: {
      Authorization: `Basic ${auth}`,
      "Content-Type": "application/x-www-form-urlencoded",
    },
    body: "grant_type=client_credentials",
  });
  if (!resp.ok) throw new Error(`PayPal auth failed (${resp.status})`);
  return (await resp.json()).access_token;
}

function buildStudentRecord({ name, email, accessCode, orderId, captureId }) {
  const now = admin.firestore.FieldValue.serverTimestamp();
  return {
    name: name || "",
    email: normalizeEmail(email),
    course: COURSE_NAME,
    price: Number(COURSE_PRICE),
    tier: "FULL",
    paymentMethod: "PayPal",
    paymentStatus: "paid",
    paid: true,
    paymentVerified: true, // set ONLY by the server after PayPal confirmed
    portalStatus: "active",
    status: "active",
    accessCode,
    codeVersion: 1,
    enrollmentApproved: true,
    createdAt: now,
    updatedAt: now,
    completedLessons: [],
    progress: {},
    totalQuizTimeSeconds: 0,
    lastLoginAt: null,
    lastEmailType: null,
    lastEmailSentAt: null,
    lastEmail7At: null,
    lastEmail14At: null,
    lastEmail30At: null,
    inactiveEmailSent7: false,
    inactiveEmailSent14: false,
    inactiveEmailSent30: false,
    source: "paypal-verified",
    paypalOrderId: orderId || null,
    paypalCaptureId: captureId || null,
  };
}

// =====================================================================
// STUDENT LOGIN  — email + access code, checked on the server
// =====================================================================
exports.studentLogin = onRequest({ cors: ALLOWED_ORIGINS }, async (req, res) => {
  if (req.method !== "POST") return res.status(405).json({ ok: false });

  const email = normalizeEmail(req.body?.email);
  const code = normalizeAccessCode(req.body?.code);
  const GENERIC = "Email and access code do not match.";

  if (!email || !code || email.length > 200 || code.length > 60) {
    return res.status(400).json({ ok: false, message: "Please enter your email and access code." });
  }

  const attemptsRef = db.collection("loginAttempts").doc(emailKey(email));

  try {
    // Lockout: every try "uses up" one attempt BEFORE the code is checked,
    // inside a transaction, so many tries sent at the same moment can't
    // slip past the limit. A successful login clears the counter.
    const now = Date.now();
    const allowed = await db.runTransaction(async (tx) => {
      const s = await tx.get(attemptsRef);
      const a = s.exists ? s.data() : null;
      const fresh = !a || now - (a.windowStart || 0) >= LOCKOUT_WINDOW_MS;
      const used = fresh ? 0 : (a.count || 0);
      if (used >= MAX_FAILED_LOGINS) return false;
      tx.set(attemptsRef, { windowStart: fresh ? now : a.windowStart, count: used + 1 });
      return true;
    });
    if (!allowed) {
      return res.status(429).json({
        ok: false,
        message: "Too many attempts. Please wait 15 minutes or contact your instructor.",
      });
    }

    const snap = await db.collection("portalStudents").where("email", "==", email).limit(10).get();
    const match = snap.docs.find((d) =>
      safeEqual(normalizeAccessCode(d.get("accessCode")), code)
    );

    if (!match) {
      return res.status(401).json({ ok: false, message: GENERIC });
    }

    const status = String(match.get("status") || "active").trim().toLowerCase();
    if (status !== "active") {
      return res.status(403).json({ ok: false, message: "This portal access is not active yet." });
    }

    // Enrollment must be approved by David: payment confirmed (PayPal/cash),
    // a waiver, or "approved — pays later". A code alone is not enough.
    const approved =
      match.get("paymentVerified") === true ||
      String(match.get("paymentStatus") || "").toLowerCase() === "waived" ||
      match.get("enrollmentApproved") === true;
    // Codes from before the security fix were exposed. They only work if
    // David re-issued the code (codeVersion >= 1) or deliberately chose
    // "Keep old code" for this student.
    const codeCurrent =
      Number(match.get("codeVersion") || 0) >= 1 || match.get("legacyCodeAllowed") === true;

    if (!approved || !codeCurrent) {
      return res.status(403).json({
        ok: false,
        message: "Your access is being updated for security. Please contact your instructor at 504-289-6605 for your current code.",
      });
    }

    await attemptsRef.delete().catch(() => {});
    await match.ref.update({
      lastLoginAt: admin.firestore.FieldValue.serverTimestamp(),
      updatedAt: admin.firestore.FieldValue.serverTimestamp(),
    });

    // Token is good for this ONE student record (uid = student document id).
    // cv = code version. When you press "New code", the version goes up and
    // every older sign-in for this student stops working immediately.
    const token = await admin.auth().createCustomToken(match.id, {
      role: "student",
      cv: Number(match.get("codeVersion") || 0),
    });
    return res.json({ ok: true, token, studentId: match.id });
  } catch (err) {
    console.error("studentLogin error:", err);
    return res.status(500).json({ ok: false, message: "Unable to log in right now. Please try again." });
  }
});

// The enrollment request form (submitPurchaseRequest) now lives in
// purchase-request-new.js.

// PayPal checkout (createPayPalOrder / capturePayPalOrder) now lives in
// paypal-checkout-new.js so deploying it never touches studentLogin.
