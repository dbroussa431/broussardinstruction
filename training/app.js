// app.js — BSA Student Portal (secure version)
// Same features and function names as before. What changed:
//   * Login: email + access code are checked by the server (studentLogin
//     Cloud Function). The browser never downloads anyone's record to compare.
//   * After login the student is signed in to Firebase, so the database
//     only lets them see and update THEIR OWN record.
import { db, auth } from "./firebase-config.js";
import {
  doc,
  getDoc,
  updateDoc,
  serverTimestamp
} from "https://www.gstatic.com/firebasejs/10.12.5/firebase-firestore.js";
import {
  signInWithCustomToken,
  signOut,
  onAuthStateChanged
} from "https://www.gstatic.com/firebasejs/10.12.5/firebase-auth.js";

const CURRENT_STUDENT_KEY = "bsaPortalCurrentStudent";
const ACTIVE_QUIZ_KEY = "bsaPortalActiveQuiz";
const PASSING_SCORE = 80;

// Cloud Functions address for this Firebase project.
const FUNCTIONS_BASE = "https://us-central1-bsa-training-admin.cloudfunctions.net";

// Firebase remembers the signed-in student between page loads. This waits
// until Firebase has finished checking, so we never ask too early.
const authStateKnown = new Promise((resolve) => {
  const stop = onAuthStateChanged(auth, () => {
    stop();
    resolve();
  });
});

async function signedInStudentId() {
  await authStateKnown;
  return auth.currentUser ? auth.currentUser.uid : null;
}

async function postJson(path, body) {
  const resp = await fetch(`${FUNCTIONS_BASE}/${path}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body)
  });
  let data = {};
  try { data = await resp.json(); } catch { /* empty body */ }
  return { status: resp.status, data };
}

function getLessons() {
  return Array.isArray(window.LESSONS) ? window.LESSONS : [];
}

function normalizeAccessCode(value) {
  return String(value || "").trim().toUpperCase().replace(/\s+/g, "");
}

function normalizeEmail(value) {
  return String(value || "").trim().toLowerCase();
}

function normalizeStatus(value) {
  return String(value || "active").trim().toLowerCase();
}

function freshProgressForLesson(existing = {}) {
  return {
    contentViewed: !!existing.contentViewed,
    scenarioCompleted: !!existing.scenarioCompleted,
    quizPassed: !!existing.quizPassed,
    quizScore: Number(existing.quizScore || 0),
    attempts: Number(existing.attempts || 0),
    quizDetails: Array.isArray(existing.quizDetails) ? existing.quizDetails : [],
    completedAt: existing.completedAt || null,
    lastLessonVisited: Number(existing.lastLessonVisited || 0),
    totalQuizTimeSeconds: Number(existing.totalQuizTimeSeconds || 0),
    lastActivityAt: existing.lastActivityAt || null,
    stage: String(existing.stage || ""),                 // tracking.js — keep it
    activeSeconds: Number(existing.activeSeconds || 0),  // tracking.js — keep it

    // Final evaluation support
    criticalFail: !!existing.criticalFail,
    finalEvaluation: !!existing.finalEvaluation,
    evaluationType: String(existing.evaluationType || "").trim(),
    evaluationNotes: String(existing.evaluationNotes || "").trim()
  };
}

function normalizeStudent(rawStudent = {}) {
  const progress = {};
  if (rawStudent.progress && typeof rawStudent.progress === "object") {
    for (const [key, value] of Object.entries(rawStudent.progress)) {
      progress[Number(key)] = freshProgressForLesson(value || {});
    }
  }

  const completedLessons = Array.isArray(rawStudent.completedLessons)
    ? [...new Set(rawStudent.completedLessons.map(Number).filter(Boolean))].sort((a, b) => a - b)
    : Object.entries(progress)
        .filter(([, value]) => value && value.quizPassed)
        .map(([key]) => Number(key))
        .sort((a, b) => a - b);

  return {
    id: String(rawStudent.id || "").trim(),
    name: String(rawStudent.name || "").trim() || "Student",
    email: normalizeEmail(rawStudent.email || ""),
    accessCode: normalizeAccessCode(rawStudent.accessCode || ""),
    tier: String(rawStudent.tier || "FULL").trim().toUpperCase(),
    paid: !!rawStudent.paid,
    paymentStatus: String(rawStudent.paymentStatus || "").trim().toLowerCase(),
    status: normalizeStatus(rawStudent.status),
    course: String(rawStudent.course || "Louisiana Concealed Carry"),
    progress,
    completedLessons,
    lastLoginAt: rawStudent.lastLoginAt || null,
    updatedAt: rawStudent.updatedAt || null
  };
}

function cacheStudent(student) {
  const normalized = normalizeStudent(student);
  localStorage.setItem(CURRENT_STUDENT_KEY, JSON.stringify(normalized));
  return normalized;
}

function getCurrentStudent() {
  try {
    const raw = localStorage.getItem(CURRENT_STUDENT_KEY);
    if (!raw) return null;
    return normalizeStudent(JSON.parse(raw));
  } catch (error) {
    console.error("Failed to parse student session:", error);
    return null;
  }
}

function clearCurrentStudent() {
  localStorage.removeItem(CURRENT_STUDENT_KEY);
  clearActiveQuiz();
}

function qs(name) {
  return new URLSearchParams(window.location.search).get(name);
}

function randomSample(items, count) {
  const copy = [...items];
  for (let i = copy.length - 1; i > 0; i -= 1) {
    const j = Math.floor(Math.random() * (i + 1));
    [copy[i], copy[j]] = [copy[j], copy[i]];
  }
  return copy.slice(0, Math.min(count, copy.length));
}

function isLessonAllowedByTier(lessonId, tier = "FULL") {
  return Number(lessonId) >= 1;
}

function lessonSequenceUnlocked(lessonId, student = getCurrentStudent()) {
  if (!student) return false;
  if (!isLessonAllowedByTier(lessonId, student.tier)) return false;
  if (lessonId <= 1) return true;
  return !!student.completedLessons.includes(Number(lessonId) - 1);
}

function getLessonProgress(lessonId, student = getCurrentStudent()) {
  if (!student) return freshProgressForLesson();
  return freshProgressForLesson(student.progress?.[lessonId] || {});
}

function lessonStatus(lessonId, student = getCurrentStudent()) {
  const progress = getLessonProgress(lessonId, student);

  if (!isLessonAllowedByTier(lessonId, student?.tier || "FULL")) {
    return { locked: true, className: "locked", label: "Upgrade Required" };
  }
  if (!lessonSequenceUnlocked(lessonId, student)) {
    return { locked: true, className: "locked", label: "Locked" };
  }
  if (progress.quizPassed) {
    return { locked: false, className: "passed", label: `Passed • ${progress.quizScore || PASSING_SCORE}%` };
  }
  if (progress.criticalFail) {
    return { locked: false, className: "retake", label: "Critical Fail" };
  }
  if (progress.scenarioCompleted) {
    return { locked: false, className: "in-progress", label: "Ready for Quiz" };
  }
  if (progress.contentViewed) {
    return { locked: false, className: "in-progress", label: "Scenario Review Next" };
  }
  return { locked: false, className: "not-started", label: "Start Lesson" };
}

function overallProgress(student = getCurrentStudent()) {
  const total = getLessons().length || 8;
  const passed = Array.isArray(student?.completedLessons) ? student.completedLessons.length : 0;
  return {
    total,
    passed,
    percent: total ? Math.round((passed / total) * 100) : 0
  };
}

function allLessonsComplete(student = getCurrentStudent()) {
  const lessons = getLessons();
  return !!student && lessons.length > 0 && student.completedLessons.length >= lessons.length;
}

async function login(email, code) {
  const cleanEmail = normalizeEmail(email);
  const cleanCode = normalizeAccessCode(code);

  if (!cleanEmail) {
    return { ok: false, message: "Please enter your email address." };
  }
  if (!cleanCode) {
    return { ok: false, message: "Please enter your access code." };
  }

  try {
    // 1) Server checks email + code (and locks out after too many tries).
    const { data } = await postJson("studentLogin", { email: cleanEmail, code: cleanCode });
    if (!data.ok || !data.token) {
      return { ok: false, message: data.message || "Email and access code do not match." };
    }

    // 2) Sign in as this student, then load ONLY their own record.
    await signInWithCustomToken(auth, data.token);
    const snap = await getDoc(doc(db, "portalStudents", auth.currentUser.uid));
    if (!snap.exists()) {
      await signOut(auth);
      return { ok: false, message: "No student record was found." };
    }

    const student = cacheStudent({ id: snap.id, ...snap.data() });
    return { ok: true, student };
  } catch (error) {
    console.error("Login failed:", error);
    const message = String(error?.message || "").toLowerCase();
    if (message.includes("permission")) {
      return { ok: false, message: "Firebase permissions are blocking login." };
    }
    if (message.includes("network") || message.includes("offline") || message.includes("failed to fetch")) {
      return { ok: false, message: "Could not connect to Firebase." };
    }
    return { ok: false, message: "Unable to log in right now. Please try again." };
  }
}

function logout() {
  clearCurrentStudent();
  return signOut(auth).catch(() => {});
}

// True only if this browser is really signed in as the cached student.
async function hasActiveSession() {
  const current = getCurrentStudent();
  if (!current?.id || current.status !== "active") return false;
  const uid = await signedInStudentId();
  if (uid !== current.id) {
    clearCurrentStudent();
    return false;
  }
  return true;
}

function requireLogin() {
  const student = getCurrentStudent();
  if (!student || !student.id || !student.accessCode || !student.email) {
    window.location.href = "login.html";
    return null;
  }
  // Background double-check: the saved session must match a real sign-in.
  hasActiveSession().then((ok) => {
    if (!ok) window.location.href = "login.html";
  });
  return student;
}

async function refreshCurrentStudentFromFirestore() {
  const current = getCurrentStudent();
  if (!current?.id) return null;

  // Old saved session from before the secure login (or signed out): send
  // them back to log in once with email + code.
  const uid = await signedInStudentId();
  if (uid !== current.id) {
    clearCurrentStudent();
    return null;
  }

  try {
    const snap = await getDoc(doc(db, "portalStudents", current.id));
    if (!snap.exists()) {
      clearCurrentStudent();
      return null;
    }
    const student = normalizeStudent({ id: snap.id, ...snap.data() });
    if (student.status !== "active") {
      clearCurrentStudent();
      return null;
    }
    return cacheStudent(student);
  } catch (error) {
    console.error("Refresh failed:", error);
    // Access was turned off for this record — end the session.
    if (String(error?.code || error?.message || "").includes("permission")) {
      clearCurrentStudent();
      return null;
    }
    return current; // temporary network problem: keep working
  }
}

async function updateStudentProgress(lessonId, patch = {}) {
  const student = getCurrentStudent();
  if (!student?.id) throw new Error("No active student session.");

  const refreshed = await refreshCurrentStudentFromFirestore();
  if (!refreshed) {
    window.location.href = "login.html";
    throw new Error("Session ended. Please log in again.");
  }
  const existing = freshProgressForLesson(refreshed.progress?.[lessonId] || {});
  // Time is ADDED to the freshly loaded total (not a stale copy), so seconds
  // counted by tracking.js while the student worked are never overwritten.
  const { addQuizTimeSeconds = 0, ...cleanPatch } = patch;
  const merged = {
    ...existing,
    ...cleanPatch,
    totalQuizTimeSeconds: Number(existing.totalQuizTimeSeconds || 0) + Math.max(0, Number(addQuizTimeSeconds) || 0),
    lastLessonVisited: Number(cleanPatch.lastLessonVisited || lessonId || existing.lastLessonVisited || 0),
    lastActivityAt: new Date().toISOString()
  };

  const progress = { ...refreshed.progress, [lessonId]: merged };
  const completedSet = new Set(refreshed.completedLessons || []);
  if (merged.quizPassed) completedSet.add(Number(lessonId));
  else completedSet.delete(Number(lessonId));
  const completedLessons = [...completedSet].sort((a, b) => a - b);

  await updateDoc(doc(db, "portalStudents", refreshed.id), {
    progress,
    completedLessons,
    updatedAt: serverTimestamp()
  });

  return cacheStudent({ ...refreshed, progress, completedLessons });
}

async function setLessonContentViewed(lessonId) {
  const progress = getLessonProgress(lessonId);
  if (progress.contentViewed) return getCurrentStudent();
  return updateStudentProgress(lessonId, {
    contentViewed: true,
    lastLessonVisited: Number(lessonId)
  });
}

async function setScenarioCompleted(lessonId) {
  return updateStudentProgress(lessonId, {
    scenarioCompleted: true,
    lastLessonVisited: Number(lessonId)
  });
}

function getAttemptCount(lessonId, student = getCurrentStudent()) {
  return Number(getLessonProgress(lessonId, student).attempts || 0);
}

async function recordQuizResult(lessonId, score, details, totalQuizTimeSeconds = 0, options = {}) {
  const current = getLessonProgress(lessonId);
  const attempts = Number(current.attempts || 0) + 1;
  const criticalFail = !!options.criticalFail;
  const passed = !criticalFail && Number(score || 0) >= PASSING_SCORE;

  clearActiveQuiz(lessonId);

  return updateStudentProgress(lessonId, {
    attempts,
    quizScore: Number(score || 0),
    quizPassed: passed,
    quizDetails: Array.isArray(details) ? details : [],
    completedAt: new Date().toISOString(),
    addQuizTimeSeconds: Number(totalQuizTimeSeconds || 0),
    lastLessonVisited: Number(lessonId),

    // Final evaluation support
    criticalFail,
    finalEvaluation: !!options.finalEvaluation,
    evaluationType: String(options.evaluationType || ""),
    evaluationNotes: String(options.evaluationNotes || "")
  });
}

async function setLessonQuizPassed(lessonId, score = PASSING_SCORE, details = [], totalQuizTimeSeconds = 0, options = {}) {
  clearActiveQuiz(lessonId);

  return updateStudentProgress(lessonId, {
    attempts: Number(getLessonProgress(lessonId).attempts || 0) + 1,
    quizScore: Number(score || PASSING_SCORE),
    quizPassed: true,
    quizDetails: Array.isArray(details) ? details : [],
    completedAt: new Date().toISOString(),
    addQuizTimeSeconds: Number(totalQuizTimeSeconds || 0),
    lastLessonVisited: Number(lessonId),

    criticalFail: false,
    finalEvaluation: !!options.finalEvaluation,
    evaluationType: String(options.evaluationType || ""),
    evaluationNotes: String(options.evaluationNotes || "")
  });
}

async function recordFinalEvaluation(lessonId, score, details = [], totalQuizTimeSeconds = 0, options = {}) {
  return recordQuizResult(
    lessonId,
    score,
    details,
    totalQuizTimeSeconds,
    {
      finalEvaluation: true,
      evaluationType: String(options.evaluationType || "final"),
      evaluationNotes: String(options.evaluationNotes || ""),
      criticalFail: !!options.criticalFail
    }
  );
}

function getActiveQuizStore() {
  try {
    const raw = localStorage.getItem(ACTIVE_QUIZ_KEY);
    return raw ? JSON.parse(raw) : {};
  } catch {
    return {};
  }
}

function saveActiveQuizStore(store) {
  localStorage.setItem(ACTIVE_QUIZ_KEY, JSON.stringify(store));
}

function getActiveQuiz(lessonId) {
  const store = getActiveQuizStore();
  return store[String(lessonId)] || null;
}

function setActiveQuiz(lessonId, questions) {
  const store = getActiveQuizStore();
  store[String(lessonId)] = {
    lessonId: Number(lessonId),
    startedAt: Date.now(),
    questions
  };
  saveActiveQuizStore(store);
  return store[String(lessonId)];
}

function clearActiveQuiz(lessonId = null) {
  if (lessonId === null || lessonId === undefined) {
    localStorage.removeItem(ACTIVE_QUIZ_KEY);
    return;
  }
  const store = getActiveQuizStore();
  delete store[String(lessonId)];
  saveActiveQuizStore(store);
}

function getQuizQuestionsForLesson(lessonId, count = 20) {
  const existing = getActiveQuiz(lessonId);
  if (existing?.questions?.length) return existing.questions;

  const pool = Array.isArray(window.QUIZ_BANK?.[lessonId]) ? window.QUIZ_BANK[lessonId] : [];
  const selected = randomSample(pool, count).map((q, idx) => ({
    id: q.id || `L${lessonId}-Q${idx + 1}`,
    ...q
  }));
  setActiveQuiz(lessonId, selected);
  return selected;
}

function getScenarioQuestionsForLesson(lessonId, count = 2) {
  const lesson = getLessons().find((entry) => Number(entry.id) === Number(lessonId));

  // Primary source: the lesson's curated decision scenarios.
  const out = [];
  const scenarios = Array.isArray(lesson?.scenarios) ? lesson.scenarios : [];
  scenarios.forEach((item, idx) => {
    if (item && item.prompt && Array.isArray(item.choices) && item.choices.length >= 2) {
      out.push({
        id: item.id || `L${lessonId}-S${idx + 1}`,
        prompt: item.prompt,
        choices: item.choices,
        answer: Number(item.answer),
        explanation: item.explanation || ""
      });
    }
  });

  // Fallback / top-up: draw from the lesson's quiz bank so the page never
  // ends up with "0 of 0" when a lesson has no curated scenarios, or needs
  // more than it has (e.g. the final-evaluation prep asks for 5).
  if (out.length < count) {
    const bank = Array.isArray(window.QUIZ_BANK?.[lessonId]) ? window.QUIZ_BANK[lessonId] : [];
    const extra = randomSample(bank, count - out.length)
      .map((q, idx) => {
        const base = { id: q.id || `L${lessonId}-SB${idx + 1}`, prompt: q.q, explanation: q.explanation || "" };
        if (q.type === "tf") {
          return { ...base, choices: ["True", "False"], answer: q.answer ? 0 : 1 };
        }
        return { ...base, choices: Array.isArray(q.choices) ? q.choices : [], answer: Number(q.answer) };
      })
      .filter((s) => Array.isArray(s.choices) && s.choices.length >= 2);
    out.push(...extra);
  }

  return out.slice(0, count);
}

function formatSeconds(totalSeconds = 0) {
  const safe = Math.max(0, Number(totalSeconds || 0));
  const minutes = Math.floor(safe / 60);
  const seconds = safe % 60;
  return `${minutes}m ${seconds}s`;
}

async function submitPurchaseRequest(form = {}) {
  const name = String(form.name || "").trim();
  const email = normalizeEmail(form.email || "");
  const phone = String(form.phone || "").trim();
  const notes = String(form.notes || "").trim();
  const course = String(form.course || "Louisiana Concealed Carry");
  const price = Number(form.price || 150);

  if (!name) return { ok: false, message: "Please enter your full name." };
  if (!email || !email.includes("@")) return { ok: false, message: "Please enter a valid email address." };

  try {
    // Saved by the server into a separate review list. It can no longer
    // change an existing student's record.
    const { data } = await postJson("submitPurchaseRequest", {
      name, email, phone, notes, course, price,
      paypalReference: String(form.paypalReference || "").trim()
    });
    if (!data.ok) {
      return { ok: false, message: data.message || "Could not save your purchase request right now." };
    }
    return {
      ok: true,
      message: data.message || "Purchase request saved. Once payment is verified, your access code will be issued."
    };
  } catch (error) {
    console.error("Purchase request failed:", error);
    return { ok: false, message: "Could not save your purchase request right now." };
  }
}

const api = {
  CURRENT_STUDENT_KEY,
  PASSING_SCORE,
  login,
  logout,
  hasActiveSession,
  requireLogin,
  getCurrentStudent,
  clearCurrentStudent,
  refreshCurrentStudentFromFirestore,
  normalizeStudent,
  cacheStudent,
  updateStudentProgress,
  setLessonContentViewed,
  setScenarioCompleted,
  recordQuizResult,
  setLessonQuizPassed,
  recordFinalEvaluation,
  getAttemptCount,
  getLessonProgress,
  lessonStatus,
  overallProgress,
  allLessonsComplete,
  lessonSequenceUnlocked,
  isLessonAllowedByTier,
  qs,
  randomSample,
  formatSeconds,
  getQuizQuestionsForLesson,
  getScenarioQuestionsForLesson,
  getActiveQuiz,
  clearActiveQuiz,
  submitPurchaseRequest
};

window.BSA = api;

export {
  CURRENT_STUDENT_KEY,
  PASSING_SCORE,
  login,
  logout,
  hasActiveSession,
  requireLogin,
  getCurrentStudent,
  clearCurrentStudent,
  refreshCurrentStudentFromFirestore,
  normalizeStudent,
  cacheStudent,
  updateStudentProgress,
  setLessonContentViewed,
  setScenarioCompleted,
  recordQuizResult,
  setLessonQuizPassed,
  recordFinalEvaluation,
  getAttemptCount,
  getLessonProgress,
  lessonStatus,
  overallProgress,
  allLessonsComplete,
  lessonSequenceUnlocked,
  isLessonAllowedByTier,
  qs,
  randomSample,
  formatSeconds,
  getQuizQuestionsForLesson,
  getScenarioQuestionsForLesson,
  getActiveQuiz,
  clearActiveQuiz,
  submitPurchaseRequest
};
