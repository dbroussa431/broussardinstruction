// admin.js — BSA Admin Dashboard (your full dashboard, now secured)
// Same features as before. Added: Firebase admin sign-in, login-access
// column, payment confirmation, approval, secure codes, purchase requests.
import { db, auth } from "./firebase-config.js";
import {
  collection,
  getDocs,
  addDoc,
  updateDoc,
  deleteDoc,
  doc,
  serverTimestamp
} from "https://www.gstatic.com/firebasejs/10.12.5/firebase-firestore.js";
import {
  onAuthStateChanged,
  signOut
} from "https://www.gstatic.com/firebasejs/10.12.5/firebase-auth.js";

// The ONE admin account (the Firestore rules enforce this too).
const ADMIN_UID = "k04FGM8OebYeWOoIwSTzVWBH4xF2";

let allStudents = [];
let filteredStudents = [];
let editingId = null;

// ---------- DOM ----------
const els = {
  tableBody: document.getElementById("studentTableBody"),
  statTotalStudents: document.getElementById("statTotalStudents"),
  statPendingPayments: document.getElementById("statPendingPayments"),
  statPaidStudents: document.getElementById("statPaidStudents"),
  statRevenue: document.getElementById("statRevenue"),
  statPassedFinal: document.getElementById("statPassedFinal"),
  statCritical: document.getElementById("statCritical"),

  addStudentBtn: document.getElementById("addStudentBtn"),
  refreshBtn: document.getElementById("refreshBtn"),
  exportBtn: document.getElementById("exportBtn"),
  logoutBtn: document.getElementById("logoutBtn"),

  searchInput: document.getElementById("searchInput"),
  paymentFilter: document.getElementById("paymentFilter"),
  portalFilter: document.getElementById("portalFilter"),
  courseFilter: document.getElementById("courseFilter"),
  detailModal: document.getElementById("detailModal"),
  detailTitle: document.getElementById("detailTitle"),
  detailBody: document.getElementById("detailBody"),
  closeDetailBtn: document.getElementById("closeDetailBtn"),
  sortBy: document.getElementById("sortBy"),
  applyFiltersBtn: document.getElementById("applyFiltersBtn"),
  clearFiltersBtn: document.getElementById("clearFiltersBtn"),

  studentModal: document.getElementById("studentModal"),
  studentFormWrap: document.getElementById("studentFormWrap"),
  modalTitle: document.getElementById("modalTitle"),
  closeModalBtn: document.getElementById("closeModalBtn"),
  cancelModalBtn: document.getElementById("cancelModalBtn"),
  modalMessage: document.getElementById("modalMessage"),

  studentName: document.getElementById("studentName"),
  studentEmail: document.getElementById("studentEmail"),
  studentCourse: document.getElementById("studentCourse"),
  studentPrice: document.getElementById("studentPrice"),
  studentPaymentMethod: document.getElementById("studentPaymentMethod"),
  studentPaymentStatus: document.getElementById("studentPaymentStatus"),
  studentPortalStatus: document.getElementById("studentPortalStatus"),
  studentTier: document.getElementById("studentTier"),
  generatedCode: document.getElementById("generatedCode"),
  studentPaymentVerified: document.getElementById("studentPaymentVerified"),
  studentEnrollmentApproved: document.getElementById("studentEnrollmentApproved"),
  requestRows: document.getElementById("requestRows"),
  regenCodeBtn: document.getElementById("regenCodeBtn"),
  saveStudentBtn: document.getElementById("saveStudentBtn")
};

// ---------- Helpers ----------
function escapeHtml(value) {
  return String(value ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#039;");
}

function normalizeText(value) {
  return String(value ?? "").trim().toLowerCase();
}

function safeDate(value) {
  if (!value) return null;

  if (typeof value?.toDate === "function") {
    try {
      return value.toDate();
    } catch {
      return null;
    }
  }

  if (value instanceof Date) return value;

  if (typeof value === "string" || typeof value === "number") {
    const d = new Date(value);
    return Number.isNaN(d.getTime()) ? null : d;
  }

  if (typeof value?.seconds === "number") {
    const d = new Date(value.seconds * 1000);
    return Number.isNaN(d.getTime()) ? null : d;
  }

  return null;
}

function formatNiceDate(value) {
  const date = safeDate(value);
  if (!date) return "—";

  const diff = Date.now() - date.getTime();
  const minute = 60 * 1000;
  const hour = 60 * minute;
  const day = 24 * hour;

  if (diff < minute) return "Just now";
  if (diff < hour) return `${Math.floor(diff / minute)} min ago`;
  if (diff < day) return `${Math.floor(diff / hour)} hr ago`;
  if (diff < 7 * day) return `${Math.floor(diff / day)} day(s) ago`;

  return date.toLocaleString();
}

function formatFullDate(value) {
  const date = safeDate(value);
  return date ? date.toLocaleString() : "—";
}

function currency(value) {
  return `$${Number(value || 0).toLocaleString()}`;
}

// Same look: BSA-{TIER}-{NAME4}-{XXXXXX}. Secure random ending
// (no 0/O/1/I so students don't mix them up). Old codes still display fine.
const CODE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
function generateAccessCode(tier = "FULL", name = "") {
  const prefix = `BSA-${tier}`;
  const cleanName = (name || "STUDENT")
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, "")
    .slice(0, 4) || "STUD";

  const bytes = crypto.getRandomValues(new Uint32Array(6));
  let tail = "";
  for (const b of bytes) tail += CODE_ALPHABET[b % CODE_ALPHABET.length];
  return `${prefix}-${cleanName}-${tail}`;
}

// ---------- Login access (same rule the login server uses) ----------
function isApproved(s) {
  return s.paymentVerified === true
    || normalizeText(s.paymentStatus) === "waived"
    || s.enrollmentApproved === true;
}
function codeIsCurrent(s) {
  return Number(s.codeVersion || 0) >= 1 || s.legacyCodeAllowed === true;
}
function loginAccess(s) {
  if (normalizeText(getPortalStatus(s)) === "locked") return { label: "Locked", cls: "locked", sub: "Portal locked" };
  if (!isApproved(s)) return { label: "Needs approval", cls: "warning", sub: "Confirm payment or approve" };
  if (!codeIsCurrent(s)) return { label: "Needs new code", cls: "warning", sub: "Old code — Regen or Keep" };
  return { label: "Can log in", cls: "active", sub: s.legacyCodeAllowed && !(Number(s.codeVersion || 0) >= 1) ? "Using old code" : "" };
}

function showModalMessage(message, isOk = true) {
  if (!els.modalMessage) return;
  els.modalMessage.textContent = message;
  els.modalMessage.classList.remove("hidden", "ok", "bad");
  els.modalMessage.classList.add(isOk ? "ok" : "bad");
}

function clearModalMessage() {
  if (!els.modalMessage) return;
  els.modalMessage.textContent = "";
  els.modalMessage.classList.add("hidden");
  els.modalMessage.classList.remove("ok", "bad");
}

function getTotalLessons() {
  const candidates = [
    window.LESSONS,
    window.lessonContent,
    window.lessonData,
    window.lessons,
    window.courseLessons,
    window.trainingLessons
  ];

  for (const candidate of candidates) {
    if (Array.isArray(candidate) && candidate.length) return candidate.length;
  }

  if (window.BSA_LESSON_COUNT && Number(window.BSA_LESSON_COUNT) > 0) {
    return Number(window.BSA_LESSON_COUNT);
  }

  return 10;
}

function getProgressObject(student) {
  return student.progress && typeof student.progress === "object" ? student.progress : {};
}

function getCompletedLessons(student) {
  const values = Array.isArray(student.completedLessons) ? student.completedLessons : [];
  return values
    .map((n) => Number(n))
    .filter((n) => Number.isFinite(n))
    .sort((a, b) => a - b);
}

function getCompletedCount(student) {
  return getCompletedLessons(student).length;
}

// ---------- Ready for live fire ----------
// Every lesson passed (1 through the last lesson in data.js), and the
// final evaluation is not marked failed or critical.
function readyForLiveFire(student) {
  const total = getTotalLessons();
  const done = new Set(getCompletedLessons(student));
  for (let n = 1; n <= total; n++) {
    if (!done.has(n)) return false;
  }
  const finalEval = normalizeText(student.finalEvaluationStatus || student.finalEvaluation);
  if (finalEval.includes("fail") || finalEval.includes("crit")) return false;
  return true;
}

function lessonTitle(n) {
  const lessons = Array.isArray(window.LESSONS) ? window.LESSONS : [];
  const l = lessons.find((x) => Number(x.id) === Number(n));
  return l?.title ? String(l.title) : "";
}

function getCourseStatus(student) {
  const completed = getCompletedCount(student);
  const total = getTotalLessons();

  if (completed >= total) return "Complete";
  if (completed === 0 && !Object.keys(getProgressObject(student)).length) return "Not Started";
  return "In Progress";
}

function isCourseComplete(student) {
  return normalizeText(getCourseStatus(student)) === "complete";
}

function getLessonNumbers(student) {
  const fromProgress = Object.keys(getProgressObject(student))
    .map((k) => Number(k))
    .filter((n) => Number.isFinite(n));

  const fromCompleted = getCompletedLessons(student);

  return [...new Set([...fromProgress, ...fromCompleted])].sort((a, b) => a - b);
}

function getCurrentLessonNumber(student) {
  const total = getTotalLessons();
  const completedCount = getCompletedCount(student);

  if (completedCount >= total) {
    return null;
  }

  if (Number.isFinite(Number(student.currentLessonNumber))) {
    const n = Number(student.currentLessonNumber);
    return Math.min(Math.max(n, 1), total);
  }

  if (typeof student.currentLesson === "string") {
    const match = student.currentLesson.match(/(\d+)/);
    if (match) {
      const n = Number(match[1]);
      return Math.min(Math.max(n, 1), total);
    }
  }

  const lessonNumbers = getLessonNumbers(student);
  if (!lessonNumbers.length) return 1;

  const completed = new Set(getCompletedLessons(student));
  const firstIncomplete = lessonNumbers.find((n) => !completed.has(n));

  return firstIncomplete || lessonNumbers[lessonNumbers.length - 1];
}

function getCurrentLessonLabel(student) {
  const status = normalizeText(getCourseStatus(student));

  if (status === "complete") return "Course Complete";
  if (status === "not started") return "Not Started";

  const n = getCurrentLessonNumber(student);
  return n ? `Lesson ${n}` : "—";
}

function getCurrentStage(student) {
  const finalEval = normalizeText(student.finalEvaluationStatus || student.finalEvaluation);
  if (finalEval.includes("pass")) return "Passed";
  if (finalEval.includes("critical")) return "Critical";
  if (finalEval.includes("fail")) return "Failed";

  const status = normalizeText(getCourseStatus(student));
  if (status === "complete") return "Completed";
  if (status === "not started") return "Not Started";

  if (student.currentStage) return String(student.currentStage);
  if (student.stage) return String(student.stage);

  const lessonNum = getCurrentLessonNumber(student);
  if (!lessonNum) return "—";

  const p = getProgressObject(student)[lessonNum] || {};

  if (p.completedAt) return "Completed";
  if (p.attempts > 0) return "Quiz Started";
  if (p.scenarioCompleted) return "Scenario Completed";
  if (p.contentViewed) return "Lesson Opened";

  return "In Progress";
}

function totalAttempts(student) {
  if (Number.isFinite(Number(student.attempts))) return Number(student.attempts);

  return Object.values(getProgressObject(student)).reduce((sum, p) => {
    return sum + Number(p?.attempts || 0);
  }, 0);
}

function totalQuizTimeSeconds(student) {
  // Quiz time lives per lesson (progress.N.totalQuizTimeSeconds). Use the
  // top-level number only if it's actually filled in (older records).
  const perLesson = Object.values(getProgressObject(student)).reduce(
    (sum, p) => sum + Number(p?.totalQuizTimeSeconds || 0), 0);
  if (perLesson > 0) return perLesson;

  if (Number(student.totalQuizTimeSeconds) > 0) {
    return Number(student.totalQuizTimeSeconds);
  }

  if (Number.isFinite(Number(student.totalTimeSeconds))) {
    return Number(student.totalTimeSeconds);
  }

  if (Number.isFinite(Number(student.totalOnlineMinutes))) {
    return Number(student.totalOnlineMinutes) * 60;
  }

  return Object.values(getProgressObject(student)).reduce((sum, p) => {
    return sum
      + Number(p?.totalQuizTimeSeconds || 0)
      + Number(p?.quizTimeSeconds || 0)
      + Number(p?.timeSpentSeconds || 0)
      + (Number(p?.lessonTimeMinutes || 0) * 60);
  }, 0);
}

// Active time counted by tracking.js (pauses when the tab is hidden).
function totalActiveSeconds(student) {
  if (Number(student.totalActiveSeconds) > 0) return Number(student.totalActiveSeconds);
  return Object.values(getProgressObject(student)).reduce(
    (sum, p) => sum + Number(p?.activeSeconds || 0), 0);
}

function formatSeconds(seconds = 0) {
  const s = Math.max(0, Number(seconds || 0));
  const hours = Math.floor(s / 3600);
  const minutes = Math.floor((s % 3600) / 60);
  const secs = s % 60;

  if (hours > 0) return `${hours}h ${minutes}m ${secs}s`;
  return `${minutes}m ${secs}s`;
}

function progressLabel(student) {
  const completed = getCompletedCount(student);
  const total = getTotalLessons();

  if (completed === 0) return "—";
  return `${Math.min(completed, total)}/${total}`;
}

function getFinalEvaluationLabel(student) {
  const value = normalizeText(student.finalEvaluationStatus || student.finalEvaluation);

  if (!value) return "None";
  if (value.includes("pass")) return "Passed";
  if (value.includes("fail")) return "Failed";
  if (value.includes("critical")) return "Critical";

  return student.finalEvaluationStatus || student.finalEvaluation || "None";
}

function lastActivity(student) {
  const progressDates = Object.values(getProgressObject(student))
    .map((p) => safeDate(p?.lastActivityAt || p?.completedAt))
    .filter(Boolean)
    .sort((a, b) => a - b);

  return (
    progressDates.pop()
    || safeDate(student.lastActivityAt)
    || safeDate(student.lastLoginAt)
    || safeDate(student.updatedAt)
    || safeDate(student.createdAt)
    || null
  );
}

function getPortalStatus(student) {
  return student.portalStatus || student.status || "active";
}

function normalizePaymentStatus(value, paid = false) {
  const raw = normalizeText(value);
  if (raw === "paid") return "paid";
  if (raw === "waived") return "waived";
  if (raw === "pending") return "pending";
  if (raw === "unpaid") return "pending";
  if (!raw) return paid ? "paid" : "pending";
  return raw;
}

function getPaymentStatus(student) {
  const raw = normalizeText(student.paymentStatus);

  if (raw === "paid") return "paid";
  if (raw === "waived") return "waived";
  if (raw === "pending") return "pending";

  if (student.paid === true) return "paid";

  return "pending";
}

function isPaid(student) {
  return getPaymentStatus(student) === "paid" || student.paid === true;
}

// ---------- Email Tracking / Due Logic ----------
function getDueEmailType(student) {
  const last = lastActivity(student);

  if (!last) return "7-day";

  const diffDays = Math.floor(
    (Date.now() - last.getTime()) / (1000 * 60 * 60 * 24)
  );

  if (diffDays >= 30) return "30-day";
  if (diffDays >= 14) return "14-day";
  if (diffDays >= 7) return "7-day";

  return "None";
}

function getLastLoggedEmailType(student) {
  if (student.lastEmailType) return String(student.lastEmailType);
  if (student.lastEmail30At) return "30-day";
  if (student.lastEmail14At) return "14-day";
  if (student.lastEmail7At) return "7-day";
  if (student.lastEmailSentAt) return "sent";
  return "None";
}

function getLastLoggedEmailDate(student) {
  return (
    student.lastEmailSentAt ||
    student.lastEmail30At ||
    student.lastEmail14At ||
    student.lastEmail7At ||
    null
  );
}

function getEmailStatusDisplay(student) {
  const dueType = getDueEmailType(student);
  const loggedType = getLastLoggedEmailType(student);
  const loggedDate = getLastLoggedEmailDate(student);

  if (loggedType !== "None" && loggedType !== "sent") {
    const dueRank = emailTypeRank(dueType);
    const loggedRank = emailTypeRank(loggedType);

    if (loggedRank >= dueRank) {
      return {
        type: loggedType,
        cls: emailTypeClass(loggedType),
        label: loggedType,
        subLabel: loggedDate ? `Sent ${formatFullDate(loggedDate)}` : "Sent"
      };
    }
  }

  if (dueType !== "None") {
    const dueDate =
      lastActivity(student) ||
      student.createdAt ||
      null;

    return {
      type: dueType,
      cls: emailTypeClass(dueType),
      label: dueType,
      subLabel: dueDate ? `Due from ${formatFullDate(dueDate)}` : "Due now"
    };
  }

  return {
    type: "None",
    cls: "none",
    label: "None",
    subLabel: "No email due"
  };
}

function emailTypeRank(type) {
  const t = normalizeText(type);
  if (t === "7-day") return 1;
  if (t === "14-day") return 2;
  if (t === "30-day") return 3;
  return 0;
}

function emailTypeClass(type) {
  const t = normalizeText(type);
  if (t === "7-day") return "pending";
  if (t === "14-day") return "warning";
  if (t === "30-day") return "danger";
  return "none";
}

function getNextLoggableEmailType(student) {
  const dueType = getDueEmailType(student);
  const loggedType = getLastLoggedEmailType(student);

  if (dueType === "None") return null;
  if (emailTypeRank(loggedType) >= emailTypeRank(dueType)) return null;

  return dueType;
}

function emailStatusHtml(student) {
  const display = getEmailStatusDisplay(student);

  return `
    <div class="email-status-wrap">
      <span class="status-pill ${escapeHtml(display.cls)}">${escapeHtml(display.label)}</span>
      <small>${escapeHtml(display.subLabel)}</small>
    </div>
  `;
}

function badgeClassForValue(value) {
  const v = normalizeText(value);
  if (!v || v === "none") return "none";
  if (["active", "passed", "paid"].includes(v)) return v;
  if (["locked", "critical", "failed", "danger"].includes(v)) return v;
  if (["pending", "warning"].includes(v)) return v;
  if (v === "waived") return "waived";
  if (v === "complete") return "active";
  if (v === "in progress") return "pending";
  if (v === "not started") return "none";
  return "none";
}

function badgeHtml(value) {
  const label = value || "None";
  return `<span class="status-pill ${badgeClassForValue(label)}">${escapeHtml(label)}</span>`;
}

function studentForEdit(id) {
  return allStudents.find((s) => s.id === id) || null;
}

// ---------- Render ----------
function renderStats(rows) {
  const totalStudents = rows.length;
  const pendingPayments = rows.filter((s) => getPaymentStatus(s) === "pending").length;
  const paidStudents = rows.filter((s) => isPaid(s)).length;
  // Only money you've confirmed (live PayPal or cash) counts as revenue.
  const revenue = rows
    .filter((s) => isPaid(s) && s.paymentVerified === true)
    .reduce((sum, s) => sum + Number(s.price || 0), 0);

  const passedFinal = rows.filter((s) => normalizeText(getFinalEvaluationLabel(s)).includes("pass")).length;
  const critical = rows.filter((s) => normalizeText(getFinalEvaluationLabel(s)).includes("critical")).length;

  if (els.statTotalStudents) els.statTotalStudents.textContent = totalStudents;
  if (els.statPendingPayments) els.statPendingPayments.textContent = pendingPayments;
  if (els.statPaidStudents) els.statPaidStudents.textContent = paidStudents;
  if (els.statRevenue) els.statRevenue.textContent = currency(revenue);
  if (els.statPassedFinal) els.statPassedFinal.textContent = passedFinal;
  if (els.statCritical) els.statCritical.textContent = critical;
}

function renderRows(rows) {
  if (!els.tableBody) return;

  if (!rows.length) {
    els.tableBody.innerHTML = `<tr><td colspan="19">No student records found.</td></tr>`;
    return;
  }

  els.tableBody.innerHTML = rows.map((s) => {
    const portalStatus = getPortalStatus(s);
    const paymentStatus = getPaymentStatus(s);
    const finalEval = getFinalEvaluationLabel(s);
    const courseStatus = getCourseStatus(s);
    const isLocked = normalizeText(portalStatus) === "locked";
    const loggableType = getNextLoggableEmailType(s);
    const isCompleted = getCourseStatus(s) === "Complete";
    const access = loginAccess(s);

    return `
      <tr>
        <td class="cell-wrap"><button class="name-link" data-action="details" data-id="${s.id}" type="button" title="Open student details">${escapeHtml(s.name || "—")}</button></td>
        <td class="cell-wrap">${escapeHtml(s.email || "—")}</td>
        <td class="cell-wrap">${escapeHtml(s.course || "Louisiana Concealed Carry")}</td>
        <td>${escapeHtml(String(Number(s.price || 0)))}</td>
        <td>${escapeHtml(s.paymentMethod || "—")}</td>
        <td>${badgeHtml(paymentStatus)}</td>
        <td>${badgeHtml(portalStatus)}</td>
        <td>
          <span class="status-pill ${access.cls}">${escapeHtml(access.label)}</span>
          ${access.sub ? `<span class="access-sub">${escapeHtml(access.sub)}</span>` : ""}
        </td>
        <td class="cell-wrap">${escapeHtml(s.accessCode || "—")}</td>
        <td>${escapeHtml(getCurrentLessonLabel(s))}</td>
        <td>${escapeHtml(getCurrentStage(s))}</td>
        <td>${totalAttempts(s)}</td>
        <td>
          ${formatSeconds(totalQuizTimeSeconds(s))}
          ${totalActiveSeconds(s) > 0 ? `<span class="access-sub">Active: ${formatSeconds(totalActiveSeconds(s))}</span>` : ""}
        </td>
        <td>${escapeHtml(progressLabel(s))}</td>
        <td>${readyForLiveFire(s)
          ? `<span class="status-pill ready">Ready for Range</span>`
          : badgeHtml(courseStatus)}</td>
        <td>${badgeHtml(finalEval)}</td>
        <td>
          <div class="cell-small">${escapeHtml(formatNiceDate(lastActivity(s)))}</div>
          <div class="cell-small">${escapeHtml(formatFullDate(lastActivity(s)))}</div>
        </td>
        <td>${emailStatusHtml(s)}</td>
        <td>
          <div class="mini-actions">
            <button class="btn btn-blue" data-action="details" data-id="${s.id}" type="button">Details</button>
            <button class="btn btn-outline" data-action="edit" data-id="${s.id}" type="button">Edit</button>
            <button class="btn btn-outline" data-action="regen" data-id="${s.id}" type="button">Regen</button>
            ${!isApproved(s) && !isLocked ? `<button class="btn btn-outline" data-action="approve" data-id="${s.id}" type="button">Approve</button>` : ""}
            ${!codeIsCurrent(s) ? `<button class="btn btn-outline" data-action="keep-code" data-id="${s.id}" type="button">Keep Old Code</button>` : ""}
            <button class="btn ${isLocked ? "btn-light" : "btn-outline"}" data-action="toggle-lock" data-id="${s.id}" type="button">${isLocked ? "Unlock" : "Lock"}</button>
      ${isCompleted ? `
  <span style="
    background-color: #d4edda;
    color: #155724;
    padding: 4px 10px;
    border-radius: 12px;
    font-size: 12px;
    font-weight: 600;
  ">
    Completed – No Email Needed
  </span>
` : `
  <button class="btn btn-outline" data-action="log-email" data-id="${s.id}" type="button" ${loggableType ? "" : "disabled"}>
    ${loggableType ? `Log ${loggableType}` : "No Email Due"}
  </button>
`}
            <button class="btn btn-outline" data-action="delete" data-id="${s.id}" type="button">Delete</button>
          </div>
        </td>
      </tr>
    `;
  }).join("");
}

function applyFiltersAndSort() {
  const search = normalizeText(els.searchInput?.value || "");
  const paymentFilter = els.paymentFilter?.value || "all";
  const portalFilter = els.portalFilter?.value || "all";
  const courseFilter = els.courseFilter?.value || "all";
  const sortBy = els.sortBy?.value || "newest";

  filteredStudents = [...allStudents].filter((s) => {
    const haystack = [
      s.name,
      s.email,
      s.accessCode,
      s.course
    ].map(normalizeText).join(" ");

    const paymentMatch = paymentFilter === "all" || getPaymentStatus(s) === paymentFilter;
    const portalMatch = portalFilter === "all" || normalizeText(getPortalStatus(s)) === portalFilter;
    const cs = normalizeText(getCourseStatus(s));
    const courseMatch =
      courseFilter === "all" ||
      (courseFilter === "ready" && readyForLiveFire(s)) ||
      (courseFilter === "progress" && !readyForLiveFire(s) && cs !== "not started") ||
      (courseFilter === "notstarted" && cs === "not started");
    const searchMatch = !search || haystack.includes(search);

    return paymentMatch && portalMatch && courseMatch && searchMatch;
  });

  filteredStudents.sort((a, b) => {
    if (sortBy === "name") {
      return String(a.name || "").localeCompare(String(b.name || ""));
    }

    if (sortBy === "progress") {
      return getCompletedCount(b) - getCompletedCount(a);
    }

    const aDate = safeDate(a.createdAt || a.updatedAt)?.getTime() || 0;
    const bDate = safeDate(b.createdAt || b.updatedAt)?.getTime() || 0;
    return bDate - aDate;
  });

  renderStats(filteredStudents);
  renderRows(filteredStudents);
}

// ---------- Data ----------
async function loadStudents() {
  if (els.tableBody) {
    els.tableBody.innerHTML = `<tr><td colspan="19">Loading student records...</td></tr>`;
  }

  try {
    const snap = await getDocs(collection(db, "portalStudents"));
    allStudents = snap.docs.map((docSnap) => ({
      id: docSnap.id,
      ...docSnap.data()
    }));

    applyFiltersAndSort();
    loadRequests();
  } catch (error) {
    console.error("LOAD ERROR:", error);
    if (els.tableBody) {
      els.tableBody.innerHTML = `<tr><td colspan="19">Error loading student records.</td></tr>`;
    }
  }
}

// ---------- Modal ----------
function openAddModal() {
  editingId = null;
  if (els.modalTitle) els.modalTitle.textContent = "Add Student";
  if (els.studentFormWrap) els.studentFormWrap.reset();
  if (els.studentCourse) els.studentCourse.value = "Louisiana Concealed Carry";
  if (els.studentPrice) els.studentPrice.value = 150;
  if (els.studentPaymentMethod) els.studentPaymentMethod.value = "PayPal";
  if (els.studentPaymentStatus) els.studentPaymentStatus.value = "pending";
  if (els.studentPortalStatus) els.studentPortalStatus.value = "active";
  if (els.studentTier) els.studentTier.value = "FULL";
  if (els.studentPaymentVerified) els.studentPaymentVerified.checked = false;
  if (els.studentEnrollmentApproved) els.studentEnrollmentApproved.checked = false;
  if (els.generatedCode) {
    els.generatedCode.value = generateAccessCode(
      els.studentTier?.value || "FULL",
      els.studentName?.value || ""
    );
  }
  clearModalMessage();
  els.studentModal?.showModal();
}

function openEditModal(student) {
  editingId = student.id;
  if (els.modalTitle) els.modalTitle.textContent = "Edit Student";
  if (els.studentName) els.studentName.value = student.name || "";
  if (els.studentEmail) els.studentEmail.value = student.email || "";
  if (els.studentCourse) els.studentCourse.value = student.course || "Louisiana Concealed Carry";
  if (els.studentPrice) els.studentPrice.value = Number(student.price || 0);
  if (els.studentPaymentMethod) els.studentPaymentMethod.value = student.paymentMethod || "PayPal";
  if (els.studentPaymentStatus) els.studentPaymentStatus.value = getPaymentStatus(student);
  if (els.studentPortalStatus) els.studentPortalStatus.value = getPortalStatus(student);
  if (els.studentPaymentVerified) els.studentPaymentVerified.checked = student.paymentVerified === true;
  if (els.studentEnrollmentApproved) els.studentEnrollmentApproved.checked = student.enrollmentApproved === true;

  const tierMatch = String(student.accessCode || "").match(/^BSA-([A-Z]+)-/);
  if (els.studentTier) els.studentTier.value = tierMatch?.[1] || "FULL";
  if (els.generatedCode) {
    els.generatedCode.value = student.accessCode || generateAccessCode(
      els.studentTier?.value || "FULL",
      student.name || ""
    );
  }

  clearModalMessage();
  els.studentModal?.showModal();
}

function closeModal() {
  els.studentModal?.close();
  clearModalMessage();
}

// ---------- Actions ----------
async function saveStudent(event) {
  event.preventDefault();
  clearModalMessage();

  const paymentStatus = normalizePaymentStatus(els.studentPaymentStatus?.value || "pending");
  const existing = editingId ? studentForEdit(editingId) : null;
  const newCode = (els.generatedCode?.value || "").trim();
  const codeChanged = !existing || newCode !== String(existing.accessCode || "");

  // "Paid" alone doesn't let someone in — you tick "Payment confirmed"
  // after you SEE the money. Waived is its own approval.
  const paymentVerified = paymentStatus !== "pending" && !!els.studentPaymentVerified?.checked;

  const payload = {
    name: (els.studentName?.value || "").trim(),
    email: (els.studentEmail?.value || "").trim(),
    course: (els.studentCourse?.value || "").trim() || "Louisiana Concealed Carry",
    price: Number(els.studentPrice?.value || 0),
    paymentMethod: els.studentPaymentMethod?.value || "PayPal",
    paymentStatus,
    paid: paymentStatus === "paid",
    portalStatus: els.studentPortalStatus?.value || "active",
    status: els.studentPortalStatus?.value || "active",
    accessCode: newCode || generateAccessCode(
      els.studentTier?.value || "FULL",
      els.studentName?.value || ""
    ),
    tier: els.studentTier?.value || "FULL",
    paymentVerified,
    enrollmentApproved: !!els.studentEnrollmentApproved?.checked,
    updatedAt: serverTimestamp()
  };
  // A new or changed code ends every older sign-in for this student.
  if (codeChanged) payload.codeVersion = Number(existing?.codeVersion || 0) + 1;
  payload.email = payload.email.toLowerCase();

  try {
    if (editingId) {
      await updateDoc(doc(db, "portalStudents", editingId), payload);
      showModalMessage(codeChanged
        ? `Student updated. New access code: ${payload.accessCode} — send it to the student.`
        : "Student updated.");
    } else {
      await addDoc(collection(db, "portalStudents"), {
        ...payload,
        createdAt: serverTimestamp(),
        completedLessons: [],
        progress: {},
        totalQuizTimeSeconds: 0,
        paid: payload.paymentStatus === "paid",
        lastLoginAt: null,
        lastEmailType: null,
        lastEmailSentAt: null,
        lastEmail7At: null,
        lastEmail14At: null,
        lastEmail30At: null,
        inactiveEmailSent7: false,
        inactiveEmailSent14: false,
        inactiveEmailSent30: false
      });
      showModalMessage(`Student added. Access code: ${payload.accessCode} — send it to ${payload.email || "the student"}.`);
    }

    await loadStudents();
    setTimeout(closeModal, codeChanged ? 6000 : 450);
  } catch (error) {
    console.error("SAVE ERROR:", error);
    showModalMessage(`Save failed: ${error.message}`, false);
  }
}

async function deleteStudent(id) {
  const s = studentForEdit(id);
  const typed = window.prompt(
    `Delete ${s?.name || "this student"} and ALL their progress? This cannot be undone.\n\n` +
    `Tip: "Lock" keeps their record but blocks login.\n\nType DELETE to confirm:`);
  if (typed !== "DELETE") return;

  try {
    await deleteDoc(doc(db, "portalStudents", id));
    await loadStudents();
  } catch (error) {
    console.error("DELETE ERROR:", error);
    alert(`Delete failed: ${error.message}`);
  }
}

async function toggleLockStudent(id) {
  const student = studentForEdit(id);
  if (!student) return;

  const locked = normalizeText(getPortalStatus(student)) === "locked";
  const nextStatus = locked ? "active" : "locked";

  try {
    await updateDoc(doc(db, "portalStudents", id), {
      portalStatus: nextStatus,
      status: nextStatus,
      updatedAt: serverTimestamp()
    });
    await loadStudents();
  } catch (error) {
    console.error("LOCK ERROR:", error);
    alert(`Lock update failed: ${error.message}`);
  }
}

async function regenStudentCode(id) {
  const student = studentForEdit(id);
  if (!student) return;

  const tierMatch = String(student.accessCode || "").match(/^BSA-([A-Z]+)-/);
  const tier = tierMatch?.[1] || "FULL";
  const newCode = generateAccessCode(tier, student.name || "");
  if (!window.confirm(`Give ${student.name || "this student"} a new access code?\n\nTheir old code AND any open sign-in stop working right away. Their progress is kept.`)) return;

  try {
    await updateDoc(doc(db, "portalStudents", id), {
      accessCode: newCode,
      codeVersion: Number(student.codeVersion || 0) + 1,
      updatedAt: serverTimestamp()
    });
    await loadStudents();
    window.prompt(`New code for ${student.name || "student"} — copy it and send it to ${student.email || "them"}:`, newCode);
  } catch (error) {
    console.error("REGEN ERROR:", error);
    alert(`Code regeneration failed: ${error.message}`);
  }
}

async function logEmailForStudent(id) {

  const student = studentForEdit(id);

  if (!student) {
    alert("Student record not found.");
    return;
  }

  // ---------- VALIDATION ----------
  const email = String(student.email || "").trim();
  const name = String(student.name || "").trim();

  if (!email || !name) {
    console.error("❌ Missing required fields", {
      email,
      name,
      student
    });

    alert("Student record missing email or name.");
    return;
  }

  // ---------- EMAIL FORMAT VALIDATION ----------
  const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

  if (!emailRegex.test(email)) {
    console.error("❌ Invalid email format:", email);

    alert("Invalid email address for this student.");
    return;
  }

  // ---------- DETERMINE EMAIL TYPE ----------
  const type = getNextLoggableEmailType(student);

  if (!type) {
    alert("No email is currently due for this student.");
    return;
  }

  try {

    console.log("📡 Sending request to Firebase...", {
      email,
      name,
      type,
      studentId: student.id
    });

    // ---------- SEND REQUEST ----------
    const response = await fetch(
      "https://us-central1-bsa-training-admin.cloudfunctions.net/sendManualEmail",
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          // Proof this came from the signed-in BSA admin. The sendManualEmail
          // function should check it (see notes) so strangers can't use it.
          "Authorization": `Bearer ${await auth.currentUser.getIdToken()}`
        },
        body: JSON.stringify({
          email,
          name,
          type,
          studentId: student.id
        })
      }
    );

    console.log("📡 Response status:", response.status);

    const rawText = await response.text();

    console.log("📡 Raw response:", rawText);

    let result = {};

    try {
      result = JSON.parse(rawText);
    } catch (jsonError) {

      console.error("❌ Invalid JSON response:", jsonError);

      throw new Error("Server returned invalid response.");
    }

    // ---------- HANDLE FAILURE ----------
    if (!response.ok) {

      console.error("❌ Firebase returned error:", result);

      throw new Error(
        result.error ||
        result.message ||
        `Server error (${response.status})`
      );
    }

    // ---------- SUCCESS ----------
    console.log("✅ Email sent successfully:", result);

    alert(`${type} email sent successfully`);

    // ---------- RELOAD TABLE ----------
    await loadStudents();

  } catch (error) {

    console.error("❌ Manual send error:", error);

    alert(
      "Failed to send email:\n\n" +
      (error.message || "Unknown error")
    );
  }
}

function exportCsv() {
  const rows = filteredStudents.length ? filteredStudents : allStudents;
  const header = [
    "Name",
    "Email",
    "Course",
    "Price",
    "Payment Method",
    "Payment Status",
    "Portal Status",
    "Access Code",
    "Current Lesson",
    "Current Stage",
    "Attempts",
    "Total Quiz Time",
    "Progress",
    "Course Status",
    "Final Evaluation",
    "Ready for Live Fire",
    "Last Activity",
    "Email Due/Status",
    "Last Email Logged At",
    "Last Email 7 At",
    "Last Email 14 At",
    "Last Email 30 At"
  ];

  const csvRows = [
    header.join(","),
    ...rows.map((s) => [
      csvSafe(s.name),
      csvSafe(s.email),
      csvSafe(s.course || "Louisiana Concealed Carry"),
      csvSafe(Number(s.price || 0)),
      csvSafe(s.paymentMethod || ""),
      csvSafe(getPaymentStatus(s)),
      csvSafe(getPortalStatus(s)),
      csvSafe(s.accessCode || ""),
      csvSafe(getCurrentLessonLabel(s)),
      csvSafe(getCurrentStage(s)),
      csvSafe(totalAttempts(s)),
      csvSafe(formatSeconds(totalQuizTimeSeconds(s))),
      csvSafe(progressLabel(s)),
      csvSafe(getCourseStatus(s)),
      csvSafe(getFinalEvaluationLabel(s)),
      csvSafe(readyForLiveFire(s) ? "Yes" : "No"),
      csvSafe(formatFullDate(lastActivity(s))),
      csvSafe(getEmailStatusDisplay(s).label),
      csvSafe(formatFullDate(getLastLoggedEmailDate(s))),
      csvSafe(formatFullDate(s.lastEmail7At)),
      csvSafe(formatFullDate(s.lastEmail14At)),
      csvSafe(formatFullDate(s.lastEmail30At))
    ].join(","))
  ];

  const blob = new Blob([csvRows.join("\n")], { type: "text/csv;charset=utf-8;" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = "bsa-students.csv";
  a.click();
  URL.revokeObjectURL(url);
}

function csvSafe(value) {
  const str = String(value ?? "");
  return `"${str.replaceAll('"', '""')}"`;
}

// ---------- Events ----------
function bindEvents() {
  els.addStudentBtn?.addEventListener("click", openAddModal);
  els.refreshBtn?.addEventListener("click", loadStudents);
  els.exportBtn?.addEventListener("click", exportCsv);
  els.closeModalBtn?.addEventListener("click", closeModal);
  els.cancelModalBtn?.addEventListener("click", closeModal);
  els.studentFormWrap?.addEventListener("submit", saveStudent);

  els.regenCodeBtn?.addEventListener("click", () => {
    if (els.generatedCode) {
      els.generatedCode.value = generateAccessCode(
        els.studentTier?.value || "FULL",
        els.studentName?.value || ""
      );
    }
  });

  els.studentName?.addEventListener("input", () => {
    if (!editingId && els.generatedCode) {
      els.generatedCode.value = generateAccessCode(
        els.studentTier?.value || "FULL",
        els.studentName?.value || ""
      );
    }
  });

  els.studentTier?.addEventListener("change", () => {
    if (!editingId && els.generatedCode) {
      els.generatedCode.value = generateAccessCode(
        els.studentTier?.value || "FULL",
        els.studentName?.value || ""
      );
    }
  });

  els.applyFiltersBtn?.addEventListener("click", applyFiltersAndSort);
  els.clearFiltersBtn?.addEventListener("click", () => {
    if (els.searchInput) els.searchInput.value = "";
    if (els.paymentFilter) els.paymentFilter.value = "all";
    if (els.portalFilter) els.portalFilter.value = "all";
    if (els.courseFilter) els.courseFilter.value = "all";
    if (els.sortBy) els.sortBy.value = "newest";
    applyFiltersAndSort();
  });

  els.searchInput?.addEventListener("input", applyFiltersAndSort);
  els.paymentFilter?.addEventListener("change", applyFiltersAndSort);
  els.portalFilter?.addEventListener("change", applyFiltersAndSort);
  els.courseFilter?.addEventListener("change", applyFiltersAndSort);
  els.closeDetailBtn?.addEventListener("click", () => els.detailModal?.close());
  els.detailModal?.addEventListener("click", (e) => {
    if (e.target === els.detailModal) els.detailModal.close();   // click outside to close
    const t = e.target.closest("[data-missed]");
    if (t) {
      const list = document.getElementById(t.dataset.missed);
      if (list) {
        list.hidden = !list.hidden;
        t.textContent = list.hidden ? t.dataset.showLabel : "Hide";
      }
    }
  });
  els.sortBy?.addEventListener("change", applyFiltersAndSort);

  els.logoutBtn?.addEventListener("click", async () => {
    localStorage.removeItem("bsa_admin_auth");
    await signOut(auth).catch(() => {});
    window.location.href = "admin-login.html";
  });

  els.tableBody?.addEventListener("click", async (event) => {
    const button = event.target.closest("[data-action]");
    if (!button) return;

    const { action, id } = button.dataset;

    if (action === "details") {
      const student = studentForEdit(id);
      if (student) openDetail(student);
      return;
    }

    if (action === "edit") {
      const student = studentForEdit(id);
      if (student) openEditModal(student);
      return;
    }

    if (action === "regen") {
      await regenStudentCode(id);
      return;
    }

    if (action === "approve") {
      const s = studentForEdit(id);
      if (s && window.confirm(`Let ${s.name || "this student"} into the class before payment is confirmed?`)) {
        await quickUpdate(id, { enrollmentApproved: true });
      }
      return;
    }

    if (action === "keep-code") {
      const s = studentForEdit(id);
      if (s && window.confirm(`Let ${s.name || "this student"} keep using their OLD code?\n\nOld codes could be read while the database was open. "Regen" is safer.`)) {
        await quickUpdate(id, { legacyCodeAllowed: true });
      }
      return;
    }

    if (action === "toggle-lock") {
      await toggleLockStudent(id);
      return;
    }

    if (action === "log-email") {
      await logEmailForStudent(id);
      return;
    }

    if (action === "delete") {
      await deleteStudent(id);
    }
  });
}

// ---------- Student detail view ----------
function lessonState(p, completed) {
  if (!p || !Object.keys(p).length) return "Not Started";
  if (completed) return "Passed";
  if (p.criticalFail) return "Critical";
  if (Number(p.attempts || 0) > 0 && !p.quizPassed) return "Failed";
  if (p.scenarioCompleted) return "Ready for Quiz";
  if (p.contentViewed) return "In Progress";
  return "Not Started";
}

function openDetail(s) {
  const total = getTotalLessons();
  const progress = getProgressObject(s);
  const done = new Set(getCompletedLessons(s));
  const access = loginAccess(s);
  const ready = readyForLiveFire(s);

  const summary = [
    ["Email", s.email || "—"],
    ["Access Code", s.accessCode || "—"],
    ["Login Access", access.label],
    ["Payment", `${getPaymentStatus(s)}${s.paymentVerified ? " (confirmed)" : ""} · ${s.paymentMethod || "—"}`],
    ["Progress", `${Math.min(done.size, total)} of ${total} lessons`],
    ["Quiz Time", formatSeconds(totalQuizTimeSeconds(s))],
    ["Active Time", totalActiveSeconds(s) > 0 ? formatSeconds(totalActiveSeconds(s)) : "—"],
    ["Last Activity", formatFullDate(lastActivity(s))],
  ].map(([k, v]) => `<div><small>${escapeHtml(k)}</small><strong>${escapeHtml(v)}</strong></div>`).join("");

  const rows = [];
  for (let n = 1; n <= total; n++) {
    const p = progress[n] || progress[String(n)] || {};
    const state = lessonState(p, done.has(n));
    const pill = state === "Passed" ? "passed" : state === "Critical" ? "critical" : state === "Failed" ? "failed"
      : state === "Not Started" ? "none" : "pending";
    const details = Array.isArray(p.quizDetails) ? p.quizDetails : [];
    const missed = details.filter((d) => d && d.isCorrect === false);
    const listId = `missed-${n}`;
    const showLabel = `${missed.length} missed — show`;

    rows.push(`
      <tr>
        <td><strong>${n}</strong>${lessonTitle(n) ? `<br><span class="cell-small">${escapeHtml(lessonTitle(n))}</span>` : ""}</td>
        <td><span class="status-pill ${pill}">${escapeHtml(state)}</span>
            ${p.finalEvaluation ? `<br><span class="cell-small">Final evaluation</span>` : ""}</td>
        <td>${Number(p.attempts || 0) > 0 ? `${Number(p.quizScore || 0)}%` : "—"}</td>
        <td>${Number(p.attempts || 0)}</td>
        <td>${formatSeconds(Number(p.totalQuizTimeSeconds || 0))}
            ${Number(p.activeSeconds || 0) > 0 ? `<br><span class="cell-small">Active ${formatSeconds(Number(p.activeSeconds))}</span>` : ""}</td>
        <td><span class="cell-small">${escapeHtml(formatFullDate(p.lastActivityAt || p.completedAt))}</span></td>
        <td>${!details.length ? `<span class="cell-small">—</span>`
          : !missed.length ? `<span class="cell-small">None missed</span>`
          : `<button class="missed-toggle" type="button" data-missed="${listId}" data-show-label="${escapeHtml(showLabel)}">${escapeHtml(showLabel)}</button>
             <ol class="missed-list" id="${listId}" hidden>
               ${missed.map((d) => `
                 <li>${escapeHtml(d.question || "")}<br>
                   <span class="your">Answered: ${escapeHtml(d.your || "No answer")}</span><br>
                   <span class="right">Correct: ${escapeHtml(d.correct || "")}</span></li>`).join("")}
             </ol>`}</td>
      </tr>`);
  }

  if (els.detailTitle) els.detailTitle.textContent = s.name || "Student Details";
  els.detailBody.innerHTML = `
    <div class="detail-summary">${summary}</div>
    <div class="detail-ready ${ready ? "yes" : "no"}">
      ${ready ? "✓ Ready for live fire — every lesson passed with no critical fail."
              : `Not ready for live fire yet — ${Math.min(done.size, total)} of ${total} lessons passed.`}
    </div>
    <div class="table-scroll">
      <table class="lesson-table">
        <thead><tr><th>Lesson</th><th>Status</th><th>Last Score</th><th>Attempts</th><th>Quiz Time</th><th>Last Activity</th><th>Missed Questions (latest attempt)</th></tr></thead>
        <tbody>${rows.join("")}</tbody>
      </table>
    </div>
    <p class="cell-small" style="margin-top:12px;">Online scores are self-graded in the student's browser — use them to prep, and confirm knowledge in class before live fire.</p>`;
  els.detailModal?.showModal();
}

async function quickUpdate(id, patch) {
  try {
    await updateDoc(doc(db, "portalStudents", id), { ...patch, updatedAt: serverTimestamp() });
    await loadStudents();
  } catch (error) {
    console.error("UPDATE ERROR:", error);
    alert(`Update failed: ${error.message}`);
  }
}

// ---------- Purchase requests ----------
async function loadRequests() {
  if (!els.requestRows) return;
  try {
    const snap = await getDocs(collection(db, "purchaseRequests"));
    const reqs = snap.docs.map((d) => ({ id: d.id, ...d.data() }))
      .sort((a, b) => (safeDate(b.createdAt)?.getTime() || 0) - (safeDate(a.createdAt)?.getTime() || 0));

    if (!reqs.length) {
      els.requestRows.innerHTML = `<tr><td colspan="8">No purchase requests.</td></tr>`;
      return;
    }

    els.requestRows.innerHTML = reqs.map((r) => `
      <tr>
        <td>${escapeHtml(formatFullDate(r.createdAt))}</td>
        <td class="cell-wrap">${escapeHtml(r.name || "—")}</td>
        <td class="cell-wrap">${escapeHtml(r.email || "—")}</td>
        <td>${escapeHtml(r.phone || "—")}</td>
        <td class="cell-wrap">${escapeHtml(r.paypalReference || "—")}</td>
        <td class="cell-wrap">${escapeHtml(r.notes || "")}</td>
        <td>${badgeHtml(r.status === "done" ? "Paid" : "Pending")}</td>
        <td>
          <div class="mini-actions">
            ${r.status === "done" ? "" : `
              <button class="btn btn-outline" data-req="add" data-id="${escapeHtml(r.id)}" type="button">Add Student</button>
              <button class="btn btn-outline" data-req="done" data-id="${escapeHtml(r.id)}" type="button">Mark Done</button>`}
          </div>
        </td>
      </tr>`).join("");

    els.requestRows.onclick = async (event) => {
      const b = event.target.closest("[data-req]");
      if (!b) return;
      const r = reqs.find((x) => x.id === b.dataset.id);
      if (!r) return;
      if (b.dataset.req === "add") {
        openAddModal();
        if (els.studentName) els.studentName.value = r.name || "";
        if (els.studentEmail) els.studentEmail.value = r.email || "";
        if (els.generatedCode) els.generatedCode.value = generateAccessCode("FULL", r.name || "");
        showModalMessage("Check LIVE PayPal for this payment, then set Payment Status = Paid and tick Payment confirmed.", true);
      } else {
        await updateDoc(doc(db, "purchaseRequests", r.id), { status: "done" });
        loadRequests();
      }
    };
  } catch (error) {
    console.error("REQUESTS ERROR:", error);
    els.requestRows.innerHTML = `<tr><td colspan="8">Could not load purchase requests.</td></tr>`;
  }
}

// ---------- Start: only after Firebase confirms the BSA admin ----------
let started = false;
onAuthStateChanged(auth, (user) => {
  if (!user || user.uid !== ADMIN_UID) {
    window.location.href = "admin-login.html";
    return;
  }
  document.documentElement.classList.remove("auth-pending");
  if (started) return;
  started = true;
  bindEvents();
  loadStudents();
});
