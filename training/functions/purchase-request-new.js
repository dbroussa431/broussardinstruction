/**
 * BSA enrollment request form  (purchase-request-new.js)
 * =============================================================
 * The "I've paid — send my access code" form on the purchase page.
 * Saves a request for David to review in the admin dashboard
 * (Purchase Requests). It never creates a student or an access code.
 *
 *  - One request per email address. A repeat updates it (max 3 a day).
 *  - Same reply for everyone, so the form never reveals who is enrolled.
 *  - A request David already marked Done is REOPENED by a new submission
 *    (another class, a family member) instead of being silently dropped.
 *  - Earlier submissions are kept in a short history, so a resubmission
 *    never erases what was sent before.
 *  - Hidden "website" field catches bots. Only plain text is accepted.
 *
 * Deploy ONLY this function, by name:
 *   firebase deploy --only functions:submitPurchaseRequest
 * =============================================================
 */
"use strict";

const { onRequest } = require("firebase-functions/v2/https");
const { getApps, initializeApp } = require("firebase-admin/app");
const { getFirestore, FieldValue } = require("firebase-admin/firestore");
const { createHash } = require("node:crypto");

if (!getApps().length) initializeApp();
const db = getFirestore();

const ALLOWED_ORIGINS = [
  "https://broussardshootingacademy.com",
  "https://www.broussardshootingacademy.com",
];

const COURSE_NAME = "Broussard Shooting Academy";
const COURSE_PRICE = 150;
const MAX_SUBMITS_PER_DAY = 3;
const HISTORY_KEEP = 5;

const REPLY =
  "Thank you. Your enrollment request will be reviewed. Access is issued after payment is confirmed. " +
  "If you already paid, do not pay again; contact your instructor if you need help.";

function clip(value, max) {
  return typeof value === "string" ? value.trim().slice(0, max) : "";
}

exports.submitPurchaseRequest = onRequest(
  { region: "us-central1", cors: ALLOWED_ORIGINS, maxInstances: 3 },
  async (req, res) => {
    res.set("Cache-Control", "no-store");

    if (req.method !== "POST") {
      return res.status(405).json({ ok: false, message: "Method not allowed." });
    }
    if (!req.is("application/json")) {
      return res.status(415).json({ ok: false, message: "JSON required." });
    }

    const body = req.body || {};

    // Bot trap: people never see this field.
    if (clip(body.website, 200)) {
      return res.json({ ok: true, message: REPLY });
    }

    const name = clip(body.name, 120);
    const email = clip(body.email, 254).toLowerCase();
    const phone = clip(body.phone, 40);
    const notes = clip(body.notes, 1000);
    const paypalReference = clip(body.paypalReference, 80);

    if (!name) {
      return res.status(400).json({ ok: false, message: "Please enter your full name." });
    }
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      return res.status(400).json({ ok: false, message: "Please enter a valid email address." });
    }

    try {
      const id = createHash("sha256").update(email).digest("hex");
      const ref = db.collection("purchaseRequests").doc(id);
      const day = new Date().toISOString().slice(0, 10);
      const submission = { name, phone, notes, paypalReference, at: new Date().toISOString() };

      const accepted = await db.runTransaction(async (tx) => {
        const snap = await tx.get(ref);
        const old = snap.exists ? snap.data() : {};
        const history = [...(Array.isArray(old.history) ? old.history : []), submission].slice(-HISTORY_KEEP);
        const fields = {
          name, email, phone, notes, paypalReference,
          course: COURSE_NAME,
          price: COURSE_PRICE,
          status: "new",
          day,
          history,
          updatedAt: FieldValue.serverTimestamp(),
        };

        // Already handled before → this is a NEW request. Reopen it.
        if (old.status && old.status !== "new") {
          tx.set(ref, {
            ...fields,
            previousStatus: old.status,
            submitsToday: 1,
            createdAt: FieldValue.serverTimestamp(),
          }, { merge: true });
          return true;
        }

        const n = old.day === day && Number.isFinite(old.submitsToday) ? Math.max(0, old.submitsToday) : 0;
        if (n >= MAX_SUBMITS_PER_DAY) return false;

        tx.set(ref, {
          ...fields,
          submitsToday: n + 1,
          createdAt: old.createdAt || FieldValue.serverTimestamp(),
        }, { merge: true });
        return true;
      });

      if (!accepted) {
        return res.status(429).json({
          ok: false,
          message: "We received your request today. Please contact your instructor if you need help. Do not pay again.",
        });
      }
      return res.json({ ok: true, message: REPLY });
    } catch (error) {
      // Log the kind of error only — never names or emails.
      console.error("submitPurchaseRequest failed:", error?.code || error?.name || "unknown");
      return res.status(503).json({
        ok: false,
        message: "We could not save your request. If you already paid, do not pay again. Please contact your instructor with your receipt.",
      });
    }
  }
);
