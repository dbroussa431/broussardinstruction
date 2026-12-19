/**
 * functions/index.js — ALL BSA Cloud Functions in one place
 * =============================================================
 *  checkInactiveStudents  (daily)  7 / 14 / 30-day MailerLite reminders
 *  sendManualEmail        (admin)  the "Log 7-day / 14-day / 30-day" button
 *  + the login, enrollment-form and PayPal functions from
 *    payment-functions-index-new.js (keep that file in this folder)
 *
 * What changed in the email functions:
 *  - The MailerLite key is no longer written in the code. It's a Firebase
 *    secret (MAILERLITE_API_KEY), set once with:
 *        firebase functions:secrets:set MAILERLITE_API_KEY
 *  - sendManualEmail only works for YOUR signed-in admin account, only from
 *    your website, and it takes the email/name from the student's record
 *    (not from whoever sends the request). Before, anyone on the internet
 *    could use it to add any email address to your MailerLite lists.
 *  - Reminders skip students who are locked or have finished the course
 *    (matches "Completed – No Email Needed" on your dashboard).
 *
 * Deploy ONLY by name, never a plain "firebase deploy":
 *   firebase deploy --only functions:sendManualEmail,functions:checkInactiveStudents
 *   firebase deploy --only functions:studentLogin,functions:submitPurchaseRequest
 * =============================================================
 */

const { onSchedule } = require("firebase-functions/v2/scheduler");
const { onRequest } = require("firebase-functions/v2/https");
const { defineSecret } = require("firebase-functions/params");
const admin = require("firebase-admin");

if (!admin.apps.length) admin.initializeApp();
const db = admin.firestore();

// Node 18+ has fetch built in; older runtimes fall back to node-fetch.
const fetchFn = globalThis.fetch
  ? (...args) => globalThis.fetch(...args)
  : (...args) => import("node-fetch").then(({ default: f }) => f(...args));

// =========================
// SETTINGS
// =========================
const MAILERLITE_API_KEY = defineSecret("MAILERLITE_API_KEY");

const ADMIN_UID = "k04FGM8OebYeWOoIwSTzVWBH4xF2";

const ALLOWED_ORIGINS = [
  "https://broussardshootingacademy.com",
  "https://www.broussardshootingacademy.com",
];

// Number of lessons in the course (same as the Firestore rules).
const TOTAL_LESSONS = 8;

// MailerLite group IDs (not secret).
const GROUPS = {
  "7-day": "184368290705966860",
  "14-day": "184368308185728506",
  "30-day": "184368324694509540",
};

// =========================
// HELPERS
// =========================
function toDate(v) {
  if (!v) return null;
  if (typeof v.toDate === "function") return v.toDate();
  const d = new Date(v);
  return isNaN(d) ? null : d;
}

function courseFinished(data) {
  const done = Array.isArray(data.completedLessons)
    ? new Set(data.completedLessons.map(Number)).size
    : 0;
  return done >= TOTAL_LESSONS ||
    String(data.finalEvaluationStatus || "").toLowerCase() === "passed";
}

function isLocked(data) {
  return String(data.status || data.portalStatus || "active").toLowerCase() !== "active";
}

async function addToMailerLiteGroup(email, name, type) {
  const groupId = GROUPS[type];
  if (!groupId) throw new Error(`Invalid email type: ${type}`);

  const response = await fetchFn("https://connect.mailerlite.com/api/subscribers", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Accept: "application/json",
      Authorization: `Bearer ${MAILERLITE_API_KEY.value()}`,
    },
    body: JSON.stringify({
      email,
      fields: { name: name || "" },
      groups: [groupId],
    }),
  });

  let data = {};
  try { data = await response.json(); } catch { /* empty body */ }

  if (!response.ok) {
    // Log the error details, but never the key.
    throw new Error(`MailerLite API error ${response.status}: ${JSON.stringify(data)}`);
  }
  return data;
}

// =========================
// DAILY REMINDERS
// =========================
exports.checkInactiveStudents = onSchedule(
  { schedule: "every 24 hours", timeZone: "America/Chicago", secrets: [MAILERLITE_API_KEY] },
  async () => {
    const snapshot = await db.collection("portalStudents").get();
    const now = Date.now();

    for (const docSnap of snapshot.docs) {
      const data = docSnap.data() || {};

      if (!data.email) continue;
      if (isLocked(data)) continue;          // deactivated / not approved
      if (courseFinished(data)) continue;    // finished — no reminder needed

      // Last time they were actually working: login OR lesson activity.
      const lastSeen = [toDate(data.lastLoginAt), toDate(data.lastActivityAt)]
        .filter(Boolean)
        .sort((a, b) => b - a)[0];
      if (!lastSeen) continue;

      const daysInactive = Math.floor((now - lastSeen.getTime()) / 86400000);

      let emailTypeToSend = null;
      let sentFlagField = null;
      if (daysInactive >= 30 && !data.inactiveEmailSent30) {
        emailTypeToSend = "30-day"; sentFlagField = "inactiveEmailSent30";
      } else if (daysInactive >= 14 && !data.inactiveEmailSent14) {
        emailTypeToSend = "14-day"; sentFlagField = "inactiveEmailSent14";
      } else if (daysInactive >= 7 && !data.inactiveEmailSent7) {
        emailTypeToSend = "7-day"; sentFlagField = "inactiveEmailSent7";
      }
      if (!emailTypeToSend) continue;

      try {
        await addToMailerLiteGroup(data.email, data.name, emailTypeToSend);
        const nowIso = new Date().toISOString();
        await docSnap.ref.update({
          [sentFlagField]: true,
          lastEmailType: emailTypeToSend,
          lastEmailSentAt: nowIso,
          [`lastEmail${emailTypeToSend.split("-")[0]}At`]: nowIso,
          updatedAt: admin.firestore.FieldValue.serverTimestamp(),
        });
        console.log(`Sent ${emailTypeToSend} reminder to student ${docSnap.id}`);
      } catch (error) {
        console.error(`Failed ${emailTypeToSend} for student ${docSnap.id}:`, error.message);
      }
    }
    return null;
  }
);

// =========================
// MANUAL EMAIL (admin button)
// =========================
exports.sendManualEmail = onRequest(
  { cors: ALLOWED_ORIGINS, secrets: [MAILERLITE_API_KEY] },
  async (req, res) => {
    if (req.method !== "POST") return res.status(405).json({ error: "Method not allowed" });

    // 1) Must be YOUR signed-in admin account.
    const match = String(req.get("Authorization") || "").match(/^Bearer (.+)$/);
    if (!match) return res.status(401).json({ error: "Please sign in to the admin dashboard." });
    let decoded;
    try {
      decoded = await admin.auth().verifyIdToken(match[1]);
    } catch {
      return res.status(401).json({ error: "Your admin sign-in has expired. Please sign in again." });
    }
    if (decoded.uid !== ADMIN_UID || decoded.firebase?.sign_in_provider !== "password") {
      return res.status(403).json({ error: "Not allowed." });
    }

    try {
      // 2) Only a real student, and only one of the three email types.
      const { type, studentId } = req.body || {};
      if (!GROUPS[type]) return res.status(400).json({ error: "Invalid email type." });
      if (typeof studentId !== "string" || !studentId || studentId.length > 128) {
        return res.status(400).json({ error: "Missing student." });
      }

      const ref = db.collection("portalStudents").doc(studentId);
      const snap = await ref.get();
      if (!snap.exists) return res.status(404).json({ error: "Student not found." });

      // 3) Email + name come from the student's record, not the request.
      const s = snap.data() || {};
      const email = String(s.email || "").trim().toLowerCase();
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
        return res.status(400).json({ error: "This student's email address is not valid." });
      }

      await addToMailerLiteGroup(email, s.name, type);

      const nowIso = new Date().toISOString();
      await ref.update({
        lastEmailType: type,
        lastEmailSentAt: nowIso,
        [`lastEmail${type.split("-")[0]}At`]: nowIso,
        updatedAt: admin.firestore.FieldValue.serverTimestamp(),
      });

      console.log(`Manual ${type} email for student ${studentId}`);
      return res.json({ success: true });
    } catch (error) {
      console.error("Manual email error:", error.message);
      return res.status(500).json({ error: "Could not send the email. Check the function logs." });
    }
  }
);

// =========================
// LOGIN, ENROLLMENT FORM, PAYPAL
// =========================
Object.assign(exports, require("./payment-functions-index-new.js"));
