// admin.js — BSA Admin Dashboard (secure version)
// You sign in with your admin email + password (Firebase Authentication).
// The database rules only allow YOUR admin account to see or change students.
import { db, auth } from "./firebase-config.js";
import {
  collection,
  getDocs,
  doc,
  addDoc,
  updateDoc,
  serverTimestamp
} from "https://www.gstatic.com/firebasejs/10.12.5/firebase-firestore.js";
import {
  signInWithEmailAndPassword,
  signOut,
  onAuthStateChanged
} from "https://www.gstatic.com/firebasejs/10.12.5/firebase-auth.js";

const $ = (id) => document.getElementById(id);
// The ONE admin account (the Firestore rules enforce this too).
const ADMIN_UID = "k04FGM8OebYeWOoIwSTzVWBH4xF2";
const PRICES = { FULL: 150, DISC: 100 };
let students = [];

// ── Small helpers ─────────────────────────────────────────────────────
function show(el, on = true) { el.classList.toggle("adm-hidden", !on); }
function message(el, text) { el.textContent = text; show(el, !!text); }

function cell(text, className) {
  const td = document.createElement("td");
  if (className) td.className = className;
  td.textContent = text == null ? "" : String(text);
  return td;
}
function badge(text, kind) {
  const td = document.createElement("td");
  const span = document.createElement("span");
  span.className = `adm-badge adm-${kind}`;
  span.textContent = text;
  td.append(span);
  return td;
}
function fmtDate(v) {
  if (!v) return "—";
  const d = typeof v.toDate === "function" ? v.toDate() : new Date(v);
  return isNaN(d) ? "—" : d.toLocaleString();
}

// Same look as the server: BSA-{TIER}-{NAME4}-{XXXXXX}, secure random.
const CODE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
function generateAccessCode(tier = "FULL", name = "") {
  const cleanName = (name || "STUDENT").toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 4) || "STUD";
  const bytes = crypto.getRandomValues(new Uint32Array(6));
  let tail = "";
  for (const b of bytes) tail += CODE_ALPHABET[b % CODE_ALPHABET.length];
  return `BSA-${tier}-${cleanName}-${tail}`;
}

// How each payment choice is saved on the student record.
// Access is NEVER tied to payment — only Activate/Deactivate controls login.
const PAYMENT_TYPES = {
  paypal:  { label: "PayPal ✓",        paymentMethod: "PayPal",     paymentStatus: "paid",   paid: true,  paymentVerified: true },
  cash:    { label: "Cash ✓",          paymentMethod: "Cash",       paymentStatus: "paid",   paid: true,  paymentVerified: true },
  comp:    { label: "Waiver (free)",   paymentMethod: "Waiver",     paymentStatus: "waived", paid: false, paymentVerified: true },
  pending: { label: "Not paid yet",    paymentMethod: "PayPal",     paymentStatus: "pending",paid: false, paymentVerified: false }
};
function paymentFields(type) {
  const { label, ...fields } = PAYMENT_TYPES[type] || PAYMENT_TYPES.pending;
  return fields;
}

// Payment status in plain words:
//   confirmed  — server verified with PayPal, or you recorded PayPal/cash
//   waived     — free enrollment you approved
//   check      — marked paid but never confirmed (e.g. the old sandbox buttons)
//   unpaid     — not paid yet
// Same rule the login server uses: may this student log in?
function isApproved(s) {
  return s.paymentVerified === true || s.paymentStatus === "waived" || s.enrollmentApproved === true;
}
function codeIsCurrent(s) {
  return Number(s.codeVersion || 0) >= 1 || s.legacyCodeAllowed === true;
}
function canLogIn(s) {
  const active = String(s.status || "active").toLowerCase() === "active";
  return active && isApproved(s) && codeIsCurrent(s);
}

function paymentState(s) {
  if (s.paymentStatus === "waived") return "waived";
  if (s.paymentVerified === true) return "confirmed";
  if (s.paid === true || s.paymentStatus === "paid") return "check";
  return "unpaid";
}

// ── Sign in / out ─────────────────────────────────────────────────────
$("adminLoginForm").addEventListener("submit", async (e) => {
  e.preventDefault();
  message($("loginError"), "");
  try {
    await signInWithEmailAndPassword(auth, $("adminEmail").value.trim(), $("adminPassword").value);
    $("adminPassword").value = "";
  } catch (err) {
    console.error(err);
    message($("loginError"), "Sign-in failed. Check your admin email and password.");
  }
});

$("signOutBtn").addEventListener("click", () => signOut(auth));
$("refreshAdmin").addEventListener("click", loadAll);

onAuthStateChanged(auth, (user) => {
  // A student session (custom token) is not an admin.
  if (user && user.uid !== ADMIN_UID && user.providerData.some((p) => p.providerId === "password")) {
    signOut(auth);
    message($("loginError"), "This account is not the BSA admin account.");
    return;
  }
  const isPasswordUser = !!user && user.uid === ADMIN_UID;
  show($("loginPanel"), !isPasswordUser);
  show($("dashboard"), isPasswordUser);
  show($("refreshAdmin"), isPasswordUser);
  show($("signOutBtn"), isPasswordUser);
  if (isPasswordUser) loadAll();
});

// ── Load + draw ───────────────────────────────────────────────────────
async function loadAll() {
  message($("adminError"), "");
  try {
    const snap = await getDocs(collection(db, "portalStudents"));
    students = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
    students.sort((a, b) => String(a.name || "").localeCompare(String(b.name || "")));
    drawStudents();
  } catch (err) {
    console.error("ADMIN ERROR:", err);
    message($("adminError"),
      String(err?.code || "").includes("permission")
        ? "This account isn't allowed to view student records. Make sure its UID is in the Firestore rules."
        : "Error loading student records.");
  }
  loadRequests();
}

function drawStudents() {
  let active = 0, revenue = 0, unverified = 0;
  const rows = $("adminRows");
  rows.replaceChildren();

  for (const s of students) {
    const state = paymentState(s);
    const status = String(s.status || "active").toLowerCase();
    if (status === "active") active++;
    if (state === "confirmed") revenue += Number(s.price || PRICES[s.tier] || 0);
    // (waived students are never counted as revenue)
    if (state === "check") unverified++;

    const tr = document.createElement("tr");
    tr.append(
      cell(s.name || "—"),
      cell(s.email || "—"),
      cell(s.accessCode || "—", "adm-code"),
      cell(s.tier || "FULL"),
      status !== "active" ? badge("Deactivated", "bad")
        : canLogIn(s) ? badge("Can log in", "ok")
        : !isApproved(s) ? badge("Needs approval", "warn")
        : badge("Needs new code", "warn"),
      state === "confirmed" ? badge(String(s.paymentMethod || "").toLowerCase() === "cash" ? "Cash ✓" : "Confirmed", "ok")
        : state === "waived" ? badge("Waiver (free)", "ok")
        : state === "check" ? badge("Check PayPal", "warn")
        : badge("Unpaid", "bad"),
      cell(Array.isArray(s.completedLessons) ? s.completedLessons.length : 0),
      cell(fmtDate(s.lastLoginAt))
    );

    const actions = document.createElement("td");
    actions.className = "adm-actions";
    const btn = (label, fn) => {
      const b = document.createElement("button");
      b.type = "button";
      b.textContent = label;
      b.addEventListener("click", fn);
      actions.append(b);
    };
    btn(status === "active" ? "Deactivate" : "Activate", () =>
      updateStudent(s, { status: status === "active" ? "locked" : "active",
                         portalStatus: status === "active" ? "locked" : "active" }));
    if (state !== "confirmed" && state !== "waived") {
      btn("PayPal received", () => {
        if (confirm(`Only do this if you SEE ${s.name || s.email}'s payment in your LIVE PayPal account. Continue?`)) {
          updateStudent(s, paymentFields("paypal"));
        }
      });
      btn("Cash received", () => updateStudent(s, paymentFields("cash")));
      btn("Waiver (free)", () => updateStudent(s, paymentFields("comp")));
    }
    if (!isApproved(s) && status === "active") {
      btn("Approve (pays later)", () => {
        if (confirm(`Let ${s.name || s.email} into the class before payment is confirmed?`)) {
          updateStudent(s, { enrollmentApproved: true });
        }
      });
    }
    if (!codeIsCurrent(s)) {
      btn("Keep old code", () => {
        if (confirm(`Let ${s.name || s.email} keep using their OLD code?\n\nOld codes could be read while the database was open. Only do this if you're comfortable with that risk — "New code" is safer.`)) {
          updateStudent(s, { legacyCodeAllowed: true });
        }
      });
    }
    btn("New code", () => {
      if (confirm(`Give ${s.name || s.email} a new access code? Their old code AND any open sign-in stop working right away. Their progress is kept. Send them the new code right after.`)) {
        updateStudent(s, {
          accessCode: generateAccessCode(s.tier || "FULL", s.name),
          codeVersion: Number(s.codeVersion || 0) + 1
        });
      }
    });
    tr.append(actions);
    rows.append(tr);
  }

  if (!students.length) {
    const tr = document.createElement("tr");
    const td = cell("No student records yet.");
    td.colSpan = 9;
    tr.append(td);
    rows.append(tr);
  }

  $("totalStudents").textContent = students.length;
  $("activeStudents").textContent = active;
  $("totalRevenue").textContent = "$" + revenue.toLocaleString();
  $("unverifiedCount").textContent = unverified;
}

async function updateStudent(s, patch) {
  message($("adminError"), "");
  try {
    await updateDoc(doc(db, "portalStudents", s.id), { ...patch, updatedAt: serverTimestamp() });
    message($("adminNotice"), `Updated ${s.name || s.email}.` + (patch.accessCode ? ` New code: ${patch.accessCode}` : ""));
    await loadAll();
  } catch (err) {
    console.error(err);
    message($("adminError"), "Could not update that student.");
  }
}

// ── Add student ───────────────────────────────────────────────────────
$("addStudentForm").addEventListener("submit", async (e) => {
  e.preventDefault();
  const name = $("newName").value.trim();
  const email = $("newEmail").value.trim().toLowerCase();
  const tier = $("newTier").value;
  const payType = $("newPayment").value;
  if (!name || !email.includes("@")) return message($("adminError"), "Enter a name and a valid email.");

  if (students.some((s) => String(s.email || "").toLowerCase() === email) &&
      !confirm("A student with this email already exists. Add another record anyway?")) return;

  const accessCode = generateAccessCode(tier, name);
  try {
    await addDoc(collection(db, "portalStudents"), {
      name, email, tier,
      course: "Louisiana Concealed Carry",
      price: PRICES[tier] || 150,
      ...paymentFields(payType),
      enrollmentApproved: payType !== "pending",
      codeVersion: 1,
      status: "active",
      portalStatus: "active",
      accessCode,
      progress: {},
      completedLessons: [],
      totalQuizTimeSeconds: 0,
      lastLoginAt: null,
      source: "admin",
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp()
    });
    e.target.reset();
    message($("adminNotice"), `Added ${name}. Access code: ${accessCode} — send it to ${email}.`);
    await loadAll();
  } catch (err) {
    console.error(err);
    message($("adminError"), "Could not add the student.");
  }
});

// ── Purchase requests ─────────────────────────────────────────────────
async function loadRequests() {
  const rows = $("requestRows");
  rows.replaceChildren();
  try {
    const snap = await getDocs(collection(db, "purchaseRequests"));
    const reqs = snap.docs.map((d) => ({ id: d.id, ...d.data() }))
      .sort((a, b) => (b.createdAt?.seconds || 0) - (a.createdAt?.seconds || 0));
    if (!reqs.length) {
      const tr = document.createElement("tr");
      const td = cell("No purchase requests.");
      td.colSpan = 8;
      tr.append(td);
      rows.append(tr);
      return;
    }
    for (const r of reqs) {
      const tr = document.createElement("tr");
      tr.append(
        cell(fmtDate(r.createdAt)), cell(r.name), cell(r.email), cell(r.phone),
        cell(r.paypalReference), cell(r.notes),
        badge(r.status || "new", r.status === "done" ? "ok" : "warn")
      );
      const td = document.createElement("td");
      td.className = "adm-actions";
      if (r.status !== "done") {
        const fill = document.createElement("button");
        fill.type = "button";
        fill.textContent = "Use in Add Student";
        fill.addEventListener("click", () => {
          $("newName").value = r.name || "";
          $("newEmail").value = r.email || "";
          $("newName").scrollIntoView({ behavior: "smooth", block: "center" });
        });
        const done = document.createElement("button");
        done.type = "button";
        done.textContent = "Mark done";
        done.addEventListener("click", async () => {
          await updateDoc(doc(db, "purchaseRequests", r.id), { status: "done" });
          loadRequests();
        });
        td.append(fill, done);
      }
      tr.append(td);
      rows.append(tr);
    }
  } catch (err) {
    console.error(err);
    const tr = document.createElement("tr");
    const td = cell("Could not load purchase requests.");
    td.colSpan = 8;
    tr.append(td);
    rows.append(tr);
  }
}
