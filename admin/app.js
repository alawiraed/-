import { initializeApp } from "https://www.gstatic.com/firebasejs/10.14.1/firebase-app.js";
import {
  getAuth,
  GoogleAuthProvider,
  signInWithPopup,
  signInWithRedirect,
  getRedirectResult,
  signOut,
  onAuthStateChanged,
} from "https://www.gstatic.com/firebasejs/10.14.1/firebase-auth.js";
import {
  getFirestore,
  collection,
  query,
  where,
  orderBy,
  limit,
  getCountFromServer,
  getDocs,
  doc,
  updateDoc,
  deleteDoc,
  writeBatch,
  serverTimestamp,
  Timestamp,
} from "https://www.gstatic.com/firebasejs/10.14.1/firebase-firestore.js";

const FIREBASE_CONFIG = {
  apiKey: "AIzaSyAXFTNin45YIwAVMNBLKgn80ejlnzzY4fo",
  authDomain: "gen-lang-client-0003633829.firebaseapp.com",
  projectId: "gen-lang-client-0003633829",
  storageBucket: "gen-lang-client-0003633829.firebasestorage.app",
  messagingSenderId: "780220880208",
};
const DATABASE_ID = "ai-studio-android-47db4346-63d0-4a86-8473-e79459844bfe";
const ADMIN_EMAIL = "lwyrayd77@gmail.com";

const app = initializeApp(FIREBASE_CONFIG);
const auth = getAuth(app);
const db = getFirestore(app, DATABASE_ID);
const googleProvider = new GoogleAuthProvider();
googleProvider.setCustomParameters({ prompt: "select_account" });

const REASON_LABELS = {
  wrong_answer: "إجابة خاطئة أو غير دقيقة",
  ambiguous: "السؤال غامض أو يحتمل أكثر من إجابة",
  duplicate: "سؤال مكرر",
  inappropriate: "محتوى غير مناسب",
  other: "سبب آخر",
};

const FEEDBACK_TYPES = {
  complaint: { label: "شكوى", tone: "danger" },
  suggestion: { label: "اقتراح", tone: "sky" },
  bug: { label: "مشكلة تقنية", tone: "orange" },
};

const FEEDBACK_STATUSES = [
  { key: "new", label: "جديد", tone: "orange" },
  { key: "in_review", label: "قيد المراجعة", tone: "sky" },
  { key: "done", label: "مكتمل", tone: "success" },
  { key: "ignored", label: "متجاهل", tone: "neutral" },
];

const state = {
  user: null,
  activeTab: "overview",
  feedbackFilter: "all",
  reportsRaw: [],
  feedbackRaw: [],
  errorsRaw: [],
  pendingConfirm: null,
};

const dom = {
  authView: document.getElementById("authView"),
  dashboardView: document.getElementById("dashboardView"),
  authStatusBanner: document.getElementById("authStatusBanner"),
  btnGoogleSignIn: document.getElementById("btnGoogleSignIn"),
  btnGoogleSignInLabel: document.getElementById("btnGoogleSignInLabel"),
  adminEmailChip: document.getElementById("adminEmailChip"),
  btnRefreshTab: document.getElementById("btnRefreshTab"),
  btnSignOut: document.getElementById("btnSignOut"),
  globalAlert: document.getElementById("globalAlert"),
  tabButtons: Array.from(document.querySelectorAll(".tab-btn")),
  panels: {
    overview: document.getElementById("panel-overview"),
    reports: document.getElementById("panel-reports"),
    feedback: document.getElementById("panel-feedback"),
    errors: document.getElementById("panel-errors"),
  },
  overviewGrid: document.getElementById("overviewGrid"),
  overviewUpdatedAt: document.getElementById("overviewUpdatedAt"),
  reportsSummaryPill: document.getElementById("reportsSummaryPill"),
  reportsList: document.getElementById("reportsList"),
  feedbackSummaryPill: document.getElementById("feedbackSummaryPill"),
  feedbackFilters: document.getElementById("feedbackFilters"),
  feedbackList: document.getElementById("feedbackList"),
  errorsSummaryPill: document.getElementById("errorsSummaryPill"),
  errorsList: document.getElementById("errorsList"),
  confirmModal: document.getElementById("confirmModal"),
  confirmMessage: document.getElementById("confirmMessage"),
  btnConfirmCancel: document.getElementById("btnConfirmCancel"),
  btnConfirmProceed: document.getElementById("btnConfirmProceed"),
  toast: document.getElementById("toast"),
};

function el(tag, className = "", text = "") {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined && text !== null && text !== "") {
    node.textContent = String(text);
  }
  return node;
}

function asCleanText(value, fallback = "") {
  if (typeof value !== "string") return fallback;
  const trimmed = value.trim();
  return trimmed || fallback;
}

function timestampToMs(ts) {
  if (!ts) return 0;
  if (typeof ts.toMillis === "function") return ts.toMillis();
  if (typeof ts.seconds === "number") return ts.seconds * 1000;
  if (typeof ts === "number" && Number.isFinite(ts)) return ts;
  return 0;
}

function formatDateTime(ms) {
  if (!ms) return "غير متوفر";
  try {
    return new Intl.DateTimeFormat("ar-SA", {
      dateStyle: "medium",
      timeStyle: "short",
    }).format(new Date(ms));
  } catch (_) {
    return new Date(ms).toLocaleString("ar");
  }
}

let toastTimer = null;
function showToast(message) {
  if (!dom.toast) return;
  dom.toast.textContent = String(message || "");
  dom.toast.classList.remove("hidden");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    dom.toast.classList.add("hidden");
  }, 3200);
}

function setBanner(target, message, isInfo = false) {
  if (!target) return;
  if (!message) {
    target.textContent = "";
    target.classList.add("hidden");
    target.classList.remove("info");
    return;
  }
  target.textContent = message;
  target.classList.remove("hidden");
  target.classList.toggle("info", Boolean(isInfo));
}

function translateFirebaseError(err, fallback = "حدث خطأ غير متوقع") {
  const code = String((err && err.code) || "").toLowerCase();
  if (code.includes("permission-denied")) {
    return "لا تملك صلاحية الوصول لهذه البيانات في قواعد Firestore.";
  }
  if (code.includes("unauthenticated") || code.includes("user-token-expired")) {
    return "انتهت صلاحية الجلسة. يرجى تسجيل الدخول مجدداً.";
  }
  if (code.includes("failed-precondition")) {
    return "يتطلب هذا الاستعلام فهرساً (Index) في Firestore.";
  }
  if (code.includes("unavailable") || code.includes("network-request-failed")) {
    return "تعذّر الاتصال بالخادم. تحقق من اتصال الإنترنت وحاول مجدداً.";
  }
  if (code.includes("unauthorized-domain")) {
    return `هذا النطاق (${window.location.hostname}) غير مضاف في النطاقات المصرّح بها في Firebase Auth.`;
  }
  if (code.includes("popup-closed-by-user")) {
    return "تم إغلاق نافذة تسجيل الدخول قبل إتمام العملية.";
  }
  if (code.includes("popup-blocked")) {
    return "المتصفح منع النافذة المنبثقة لتسجيل الدخول.";
  }
  if (err && typeof err.message === "string" && err.message.trim()) {
    return `${fallback}: ${err.message.trim()}`;
  }
  return fallback;
}

function isAuthorizedAdmin(user) {
  if (!user || user.isAnonymous) return false;
  if (user.emailVerified !== true) return false;
  const email = String(user.email || "").trim().toLowerCase();
  if (email !== ADMIN_EMAIL) return false;
  if (Array.isArray(user.providerData) && user.providerData.length > 0) {
    return user.providerData.some((p) => p && p.providerId === "google.com");
  }
  return true;
}

async function ensureActiveAdminSession() {
  const user = auth.currentUser;
  if (!isAuthorizedAdmin(user)) {
    setBanner(dom.authStatusBanner, "انتهت صلاحية الجلسة أو الحساب غير مصرّح. سجّل الدخول بحساب المشرف.");
    await signOut(auth).catch(() => {});
    return false;
  }
  return true;
}

function switchTab(tabName) {
  if (!dom.panels[tabName]) return;
  state.activeTab = tabName;
  dom.tabButtons.forEach((btn) => {
    const active = btn.dataset.tab === tabName;
    btn.classList.toggle("active", active);
    btn.setAttribute("aria-selected", String(active));
  });
  Object.entries(dom.panels).forEach(([key, panel]) => {
    panel.classList.toggle("hidden", key !== tabName);
  });
  setBanner(dom.globalAlert, "");
  loadActiveTab();
}

async function loadActiveTab() {
  if (!isAuthorizedAdmin(state.user)) return;
  dom.btnRefreshTab.disabled = true;
  try {
    if (state.activeTab === "overview") await loadOverview();
    else if (state.activeTab === "reports") await loadReports();
    else if (state.activeTab === "feedback") await loadFeedback();
    else if (state.activeTab === "errors") await loadErrors();
  } finally {
    dom.btnRefreshTab.disabled = false;
  }
}

/* ================= تبويب نظرة عامة (Count Only) ================= */
async function loadOverview() {
  setBanner(dom.globalAlert, "");
  const cutoff24h = Timestamp.fromMillis(Date.now() - 24 * 60 * 60 * 1000);

  const metrics = [
    {
      label: "عدد اللاعبين المسجلين",
      accent: "accent-navy",
      note: "إجمالي حسابات اللاعبين في users",
      q: query(collection(db, "users")),
    },
    {
      label: "البلاغات الجديدة",
      accent: "accent-orange",
      note: "بلاغات الأسئلة بانتظار المراجعة",
      q: query(collection(db, "question_reports"), where("reviewed", "==", false)),
    },
    {
      label: "الرسائل الجديدة",
      accent: "accent-sky",
      note: "الشكاوي والاقتراحات بحالة new",
      q: query(collection(db, "feedback"), where("status", "==", "new")),
    },
    {
      label: "أخطاء آخر 24 ساعة",
      accent: "accent-orange",
      note: "السجلات المسجّلة خلال 24 ساعة",
      q: query(collection(db, "client_errors"), where("createdAt", ">=", cutoff24h)),
    },
    {
      label: "الغرف النشطة",
      accent: "accent-sky",
      note: "حالات waiting و ready و playing",
      q: query(collection(db, "rooms"), where("status", "in", ["waiting", "ready", "playing"])),
    },
    {
      label: "غرف المقدّم النشطة",
      accent: "accent-navy",
      note: "حالات lobby و playing و paused",
      q: query(collection(db, "presenter_rooms"), where("status", "in", ["lobby", "playing", "paused"])),
    },
  ];

  const loadingCards = metrics.map((m) => {
    const card = el("article", `kpi-card ${m.accent}`);
    card.append(
      el("div", "kpi-label", m.label),
      el("div", "kpi-value", "..."),
      el("div", "kpi-note", "جاري الحساب...")
    );
    return card;
  });
  dom.overviewGrid.replaceChildren(...loadingCards);

  const results = await Promise.allSettled(metrics.map((m) => getCountFromServer(m.q)));
  const renderedCards = metrics.map((m, idx) => {
    const res = results[idx];
    const card = el("article", `kpi-card ${m.accent}`);
    card.appendChild(el("div", "kpi-label", m.label));

    if (res.status === "fulfilled") {
      const count = res.value.data().count;
      card.append(
        el("div", "kpi-value", Number(count).toLocaleString("ar-SA")),
        el("div", "kpi-note", m.note)
      );
    } else {
      card.append(
        el("div", "kpi-value", "—"),
        el("div", "kpi-note error", translateFirebaseError(res.reason, "تعذّر العدّ"))
      );
    }
    return card;
  });

  dom.overviewGrid.replaceChildren(...renderedCards);
  dom.overviewUpdatedAt.textContent = `آخر تحديث: ${formatDateTime(Date.now())}`;
}

/* ================= تبويب البلاغات ================= */
async function loadReports() {
  setBanner(dom.globalAlert, "");
  dom.reportsList.replaceChildren(el("div", "empty-card", "جاري تحميل البلاغات..."));

  try {
    const q = query(collection(db, "question_reports"), orderBy("createdAt", "desc"), limit(200));
    const snap = await getDocs(q);
    state.reportsRaw = snap.docs.map((d) => ({ id: d.id, data: d.data() || {} }));
    renderReports();
  } catch (err) {
    setBanner(dom.globalAlert, translateFirebaseError(err, "تعذّر تحميل البلاغات"));
    dom.reportsList.replaceChildren(el("div", "empty-card", "تعذّر عرض البلاغات."));
  }
}

function groupReports(rows) {
  const map = new Map();
  for (const row of rows) {
    const d = row.data;
    const qId = asCleanText(d.questionId, row.id);
    let group = map.get(qId);
    if (!group) {
      group = {
        questionId: qId,
        questionLetter: asCleanText(d.questionLetter, ""),
        questionText: asCleanText(d.questionText, "سؤال بدون نص"),
        totalCount: 0,
        unreviewedCount: 0,
        reasonCounts: new Map(),
        notes: [],
        unreviewedIds: [],
        allIds: [],
        latestMs: 0,
      };
      map.set(qId, group);
    }
    group.totalCount += 1;
    group.allIds.push(row.id);

    const ms = timestampToMs(d.createdAt);
    if (ms > group.latestMs) group.latestMs = ms;

    if (d.reviewed !== true) {
      group.unreviewedCount += 1;
      group.unreviewedIds.push(row.id);
    }

    const reasonKey = asCleanText(d.reason, "other");
    const reasonLabel = REASON_LABELS[reasonKey] || asCleanText(d.reasonLabel, reasonKey);
    const existingReason = group.reasonCounts.get(reasonKey) || { label: reasonLabel, count: 0 };
    existingReason.count += 1;
    group.reasonCounts.set(reasonKey, existingReason);

    const noteText = asCleanText(d.note, "");
    if (noteText && group.notes.length < 3) {
      group.notes.push(noteText);
    }
  }

  return Array.from(map.values()).sort((a, b) => {
    if (b.unreviewedCount !== a.unreviewedCount) return b.unreviewedCount - a.unreviewedCount;
    if (b.totalCount !== a.totalCount) return b.totalCount - a.totalCount;
    return b.latestMs - a.latestMs;
  });
}

function renderReports() {
  const groups = groupReports(state.reportsRaw);
  const totalUnreviewed = groups.reduce((acc, g) => acc + g.unreviewedCount, 0);
  dom.reportsSummaryPill.textContent = `${groups.length} سؤال • ${totalUnreviewed} غير مراجَع`;

  if (groups.length === 0) {
    dom.reportsList.replaceChildren(el("div", "empty-card", "لا توجد بلاغات مسجّلة حالياً."));
    return;
  }

  const cards = groups.map((g) => {
    const card = el("article", "item-card");

    const header = el("div", "item-card-header");
    const badges = el("div", "badges-row");
    if (g.questionLetter) {
      badges.appendChild(el("span", "badge sky", `حرف ${g.questionLetter}`));
    }
    badges.appendChild(
      el(
        "span",
        g.unreviewedCount > 0 ? "badge orange" : "badge success",
        g.unreviewedCount > 0 ? `غير مراجَع: ${g.unreviewedCount}` : "تمت مراجعتها"
      )
    );
    badges.appendChild(el("span", "badge", `الإجمالي: ${g.totalCount}`));
    badges.appendChild(el("span", "badge", `#${g.questionId}`));

    header.append(badges, el("span", "meta-line", `آخر بلاغ: ${formatDateTime(g.latestMs)}`));

    const questionTitle = el("h3", "item-title", g.questionText);

    const reasonsRow = el("div", "badges-row");
    for (const info of g.reasonCounts.values()) {
      reasonsRow.appendChild(el("span", "badge", `${info.label}: ${info.count}`));
    }

    card.append(header, questionTitle, reasonsRow);

    if (g.notes.length > 0) {
      const notesBox = el("div", "notes-box");
      notesBox.appendChild(el("div", "notes-title", `أول ${g.notes.length} ملاحظات:`));
      const list = el("ul", "notes-list");
      g.notes.forEach((n) => list.appendChild(el("li", "", n)));
      notesBox.appendChild(list);
      card.appendChild(notesBox);
    }

    const actions = el("div", "actions-row");
    const btnMark = el("button", "btn btn-primary btn-sm", "تمت المراجعة");
    btnMark.type = "button";
    btnMark.disabled = g.unreviewedIds.length === 0;
    btnMark.addEventListener("click", () => markQuestionReportsReviewed(g, btnMark));

    const btnDelete = el("button", "btn btn-danger btn-sm", "حذف بلاغات السؤال");
    btnDelete.type = "button";
    btnDelete.addEventListener("click", () => {
      openConfirmModal(
        `سيتم حذف جميع بلاغات هذا السؤال (${g.allIds.length} بلاغ) نهائياً.`,
        () => deleteQuestionReports(g)
      );
    });

    actions.append(btnMark, btnDelete);
    card.appendChild(actions);
    return card;
  });

  dom.reportsList.replaceChildren(...cards);
}

async function runBatchChunks(docIds, applyOp) {
  const CHUNK_SIZE = 450;
  for (let i = 0; i < docIds.length; i += CHUNK_SIZE) {
    const slice = docIds.slice(i, i + CHUNK_SIZE);
    const batch = writeBatch(db);
    slice.forEach((id) => applyOp(batch, doc(db, ...id)));
    await batch.commit();
  }
}

async function markQuestionReportsReviewed(group, btn) {
  if (!(await ensureActiveAdminSession())) return;
  if (!group.unreviewedIds.length) return;
  btn.disabled = true;
  try {
    await runBatchChunks(
      group.unreviewedIds.map((id) => ["question_reports", id]),
      (batch, ref) => batch.update(ref, { reviewed: true })
    );
    const idSet = new Set(group.unreviewedIds);
    state.reportsRaw.forEach((r) => {
      if (idSet.has(r.id)) r.data.reviewed = true;
    });
    renderReports();
    showToast("تم تعليم بلاغات السؤال كمراجعة.");
  } catch (err) {
    btn.disabled = false;
    setBanner(dom.globalAlert, translateFirebaseError(err, "تعذّر تحديث حالة البلاغات"));
  }
}

async function deleteQuestionReports(group) {
  if (!(await ensureActiveAdminSession())) return;
  try {
    await runBatchChunks(
      group.allIds.map((id) => ["question_reports", id]),
      (batch, ref) => batch.delete(ref)
    );
    const idSet = new Set(group.allIds);
    state.reportsRaw = state.reportsRaw.filter((r) => !idSet.has(r.id));
    renderReports();
    showToast("تم حذف بلاغات السؤال.");
  } catch (err) {
    setBanner(dom.globalAlert, translateFirebaseError(err, "تعذّر حذف بلاغات السؤال"));
  }
}

/* ================= تبويب الشكاوي والاقتراحات ================= */
async function loadFeedback() {
  setBanner(dom.globalAlert, "");
  dom.feedbackList.replaceChildren(el("div", "empty-card", "جاري تحميل الشكاوي والاقتراحات..."));

  try {
    const q = query(collection(db, "feedback"), orderBy("createdAt", "desc"), limit(200));
    const snap = await getDocs(q);
    state.feedbackRaw = snap.docs.map((d) => ({ id: d.id, data: d.data() || {} }));
    renderFeedback();
  } catch (err) {
    setBanner(dom.globalAlert, translateFirebaseError(err, "تعذّر تحميل الشكاوي والاقتراحات"));
    dom.feedbackList.replaceChildren(el("div", "empty-card", "تعذّر عرض الرسائل."));
  }
}

function getFeedbackStatusMeta(statusKey) {
  return FEEDBACK_STATUSES.find((s) => s.key === statusKey) || { key: statusKey, label: statusKey || "جديد", tone: "neutral" };
}

function renderFeedback() {
  const counts = { all: state.feedbackRaw.length, new: 0, in_review: 0, done: 0, ignored: 0 };
  state.feedbackRaw.forEach((r) => {
    const st = asCleanText(r.data.status, "new");
    if (st in counts) counts[st] += 1;
  });

  Array.from(dom.feedbackFilters.querySelectorAll(".filter-btn")).forEach((btn) => {
    const st = btn.dataset.status;
    btn.classList.toggle("active", st === state.feedbackFilter);
    const baseLabel =
      st === "all"
        ? "الكل"
        : (FEEDBACK_STATUSES.find((s) => s.key === st)?.label || st);
    btn.textContent = `${baseLabel} (${counts[st] ?? 0})`;
  });

  const filtered = state.feedbackFilter === "all"
    ? state.feedbackRaw
    : state.feedbackRaw.filter((r) => asCleanText(r.data.status, "new") === state.feedbackFilter);

  dom.feedbackSummaryPill.textContent = `المعروض: ${filtered.length} من ${state.feedbackRaw.length}`;

  if (filtered.length === 0) {
    dom.feedbackList.replaceChildren(el("div", "empty-card", "لا توجد رسائل مطابقة للتصفية الحالية."));
    return;
  }

  const cards = filtered.map((item) => {
    const d = item.data;
    const rawType = asCleanText(d.type, "suggestion");
    const typeInfo = FEEDBACK_TYPES[rawType] || { label: rawType, tone: "sky" };
    const statusKey = asCleanText(d.status, "new");
    const statusMeta = getFeedbackStatusMeta(statusKey);
    const bodyText =
      asCleanText(d.message, "") ||
      asCleanText(d.text, "") ||
      asCleanText(d.body, "") ||
      asCleanText(d.content, "") ||
      "بدون نص";
    const contactEmail =
      asCleanText(d.contactEmail, "") ||
      asCleanText(d.email, "") ||
      asCleanText(d.contact, "");

    const card = el("article", "item-card");

    const header = el("div", "item-card-header");
    const badges = el("div", "badges-row");
    badges.appendChild(el("span", `badge ${typeInfo.tone}`, typeInfo.label));
    badges.appendChild(el("span", `badge ${statusMeta.tone === "neutral" ? "" : statusMeta.tone}`, statusMeta.label));

    header.append(badges, el("span", "meta-line", formatDateTime(timestampToMs(d.createdAt))));

    const bodyEl = el("p", "item-body", bodyText);

    const metaRow = el("div", "meta-line");
    const emailLabel = el("span", "", `بريد التواصل: ${contactEmail || "غير مذكور"}`);
    metaRow.appendChild(emailLabel);
    if (d.updatedAt) {
      metaRow.appendChild(el("span", "", `آخر تعديل: ${formatDateTime(timestampToMs(d.updatedAt))}`));
    }

    const actions = el("div", "actions-row");
    FEEDBACK_STATUSES.forEach((st) => {
      const btn = el("button", `btn btn-sm ${st.key === statusKey ? "btn-sky" : "btn-outline"}`, st.label);
      btn.type = "button";
      btn.disabled = st.key === statusKey;
      btn.addEventListener("click", () => updateFeedbackStatus(item, st.key, actions));
      actions.appendChild(btn);
    });

    const btnDelete = el("button", "btn btn-danger btn-sm", "حذف");
    btnDelete.type = "button";
    btnDelete.addEventListener("click", () => {
      openConfirmModal("سيتم حذف هذه الرسالة نهائياً من قاعدة البيانات.", () => deleteFeedbackItem(item.id));
    });
    actions.appendChild(btnDelete);

    card.append(header, bodyEl, metaRow, actions);
    return card;
  });

  dom.feedbackList.replaceChildren(...cards);
}

async function updateFeedbackStatus(item, newStatus, actionsEl) {
  if (!(await ensureActiveAdminSession())) return;
  const buttons = Array.from(actionsEl.querySelectorAll("button"));
  buttons.forEach((b) => { b.disabled = true; });
  try {
    await updateDoc(doc(db, "feedback", item.id), {
      status: newStatus,
      updatedAt: serverTimestamp(),
    });
    item.data.status = newStatus;
    item.data.updatedAt = Timestamp.now();
    renderFeedback();
    showToast("تم تحديث حالة الرسالة.");
  } catch (err) {
    renderFeedback();
    setBanner(dom.globalAlert, translateFirebaseError(err, "تعذّر تحديث الحالة"));
  }
}

async function deleteFeedbackItem(docId) {
  if (!(await ensureActiveAdminSession())) return;
  try {
    await deleteDoc(doc(db, "feedback", docId));
    state.feedbackRaw = state.feedbackRaw.filter((r) => r.id !== docId);
    renderFeedback();
    showToast("تم حذف الرسالة.");
  } catch (err) {
    setBanner(dom.globalAlert, translateFirebaseError(err, "تعذّر حذف الرسالة"));
  }
}

/* ================= تبويب الأخطاء ================= */
async function loadErrors() {
  setBanner(dom.globalAlert, "");
  dom.errorsList.replaceChildren(el("div", "empty-card", "جاري تحميل سجل الأخطاء..."));

  try {
    const q = query(collection(db, "client_errors"), orderBy("createdAt", "desc"), limit(200));
    const snap = await getDocs(q);
    state.errorsRaw = snap.docs.map((d) => ({ id: d.id, data: d.data() || {} }));
    renderErrors();
  } catch (err) {
    setBanner(dom.globalAlert, translateFirebaseError(err, "تعذّر تحميل سجل الأخطاء"));
    dom.errorsList.replaceChildren(el("div", "empty-card", "تعذّر عرض الأخطاء."));
  }
}

function groupErrors(rows) {
  const map = new Map();
  for (const row of rows) {
    const d = row.data;
    const errType =
      asCleanText(d.errorType, "") ||
      asCleanText(d.type, "") ||
      asCleanText(d.name, "") ||
      "خطأ عام";
    const errMsg =
      asCleanText(d.message, "") ||
      asCleanText(d.errorMessage, "") ||
      asCleanText(d.msg, "") ||
      "بدون تفاصيل رسالة";

    const key = `${errType}\u0000${errMsg}`;
    let group = map.get(key);
    if (!group) {
      group = {
        type: errType,
        message: errMsg,
        count: 0,
        lastSeenMs: 0,
        docIds: [],
      };
      map.set(key, group);
    }
    group.count += 1;
    group.docIds.push(row.id);
    const ms = timestampToMs(d.createdAt);
    if (ms > group.lastSeenMs) group.lastSeenMs = ms;
  }

  return Array.from(map.values()).sort((a, b) => {
    if (b.lastSeenMs !== a.lastSeenMs) return b.lastSeenMs - a.lastSeenMs;
    return b.count - a.count;
  });
}

function renderErrors() {
  const groups = groupErrors(state.errorsRaw);
  dom.errorsSummaryPill.textContent = `${groups.length} مجموعة • ${state.errorsRaw.length} سجل`;

  if (groups.length === 0) {
    dom.errorsList.replaceChildren(el("div", "empty-card", "لا توجد أخطاء مسجّلة في آخر 200 سجل."));
    return;
  }

  const cards = groups.map((g) => {
    const card = el("article", "item-card");

    const header = el("div", "item-card-header");
    const badges = el("div", "badges-row");
    badges.appendChild(el("span", "badge danger", g.type));
    badges.appendChild(el("span", "badge orange", `التكرار: ${g.count}`));

    header.append(badges, el("span", "meta-line", `آخر ظهور: ${formatDateTime(g.lastSeenMs)}`));

    const body = el("p", "item-body", g.message);

    const actions = el("div", "actions-row");
    const btnDelete = el("button", "btn btn-danger btn-sm", "حذف");
    btnDelete.type = "button";
    btnDelete.addEventListener("click", () => {
      openConfirmModal(
        `سيتم حذف جميع سجلات هذا الخطأ (${g.docIds.length} سجل) نهائياً.`,
        () => deleteErrorGroup(g)
      );
    });
    actions.appendChild(btnDelete);

    card.append(header, body, actions);
    return card;
  });

  dom.errorsList.replaceChildren(...cards);
}

async function deleteErrorGroup(group) {
  if (!(await ensureActiveAdminSession())) return;
  try {
    await runBatchChunks(
      group.docIds.map((id) => ["client_errors", id]),
      (batch, ref) => batch.delete(ref)
    );
    const idSet = new Set(group.docIds);
    state.errorsRaw = state.errorsRaw.filter((r) => !idSet.has(r.id));
    renderErrors();
    showToast("تم حذف سجلات الخطأ.");
  } catch (err) {
    setBanner(dom.globalAlert, translateFirebaseError(err, "تعذّر حذف سجلات الخطأ"));
  }
}

/* ================= نافذة التأكيد ================= */
function openConfirmModal(message, onConfirm) {
  state.pendingConfirm = onConfirm;
  dom.confirmMessage.textContent = message;
  dom.confirmModal.classList.remove("hidden");
}

function closeConfirmModal() {
  state.pendingConfirm = null;
  dom.confirmModal.classList.add("hidden");
  dom.btnConfirmProceed.disabled = false;
}

dom.btnConfirmCancel.addEventListener("click", closeConfirmModal);
dom.confirmModal.addEventListener("click", (e) => {
  if (e.target === dom.confirmModal) closeConfirmModal();
});
dom.btnConfirmProceed.addEventListener("click", async () => {
  const fn = state.pendingConfirm;
  if (!fn) return closeConfirmModal();
  dom.btnConfirmProceed.disabled = true;
  try {
    await fn();
  } finally {
    closeConfirmModal();
  }
});

/* ================= الأحداث والمصادقة ================= */
dom.tabButtons.forEach((btn) => {
  btn.addEventListener("click", () => switchTab(btn.dataset.tab));
});

dom.feedbackFilters.addEventListener("click", (e) => {
  const btn = e.target.closest(".filter-btn");
  if (!btn || !btn.dataset.status) return;
  state.feedbackFilter = btn.dataset.status;
  renderFeedback();
});

dom.btnRefreshTab.addEventListener("click", () => loadActiveTab());

dom.btnSignOut.addEventListener("click", async () => {
  setBanner(dom.authStatusBanner, "");
  await signOut(auth).catch(() => {});
});

dom.btnGoogleSignIn.addEventListener("click", async () => {
  setBanner(dom.authStatusBanner, "");
  dom.btnGoogleSignIn.disabled = true;
  dom.btnGoogleSignInLabel.textContent = "جاري فتح تسجيل الدخول...";
  try {
    await signInWithPopup(auth, googleProvider);
  } catch (err) {
    const code = String((err && err.code) || "").toLowerCase();
    if (code.includes("popup-blocked") || code.includes("operation-not-supported")) {
      try {
        await signInWithRedirect(auth, googleProvider);
        return;
      } catch (redirErr) {
        setBanner(dom.authStatusBanner, translateFirebaseError(redirErr, "تعذّر تسجيل الدخول"));
      }
    } else {
      setBanner(dom.authStatusBanner, translateFirebaseError(err, "تعذّر تسجيل الدخول"));
    }
  } finally {
    dom.btnGoogleSignIn.disabled = false;
    dom.btnGoogleSignInLabel.textContent = "تسجيل الدخول بحساب Google";
  }
});

getRedirectResult(auth).catch((err) => {
  if (err) {
    setBanner(dom.authStatusBanner, translateFirebaseError(err, "تعذّر إكمال تسجيل الدخول"));
  }
});

onAuthStateChanged(auth, async (user) => {
  if (!user) {
    state.user = null;
    state.reportsRaw = [];
    state.feedbackRaw = [];
    state.errorsRaw = [];
    dom.overviewGrid.replaceChildren();
    dom.reportsList.replaceChildren();
    dom.feedbackList.replaceChildren();
    dom.errorsList.replaceChildren();
    dom.dashboardView.classList.add("hidden");
    dom.authView.classList.remove("hidden");
    return;
  }

  if (!isAuthorizedAdmin(user)) {
    state.user = null;
    dom.dashboardView.classList.add("hidden");
    dom.authView.classList.remove("hidden");
    setBanner(dom.authStatusBanner, "غير مصرّح — يُسمح فقط لحساب المشرف الموثّق بالوصول لهذه اللوحة.");
    await signOut(auth).catch(() => {});
    return;
  }

  state.user = user;
  setBanner(dom.authStatusBanner, "");
  setBanner(dom.globalAlert, "");
  dom.adminEmailChip.textContent = user.email || ADMIN_EMAIL;
  dom.authView.classList.add("hidden");
  dom.dashboardView.classList.remove("hidden");
  switchTab(state.activeTab || "overview");
});
