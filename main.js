/* =========================
   HERYTECH – Mobile-first
   Resume + per-session Nali travel
   ========================= */

/* ---------- CONFIG ---------- */
const MIN_FULL_DAY = 3600;
const MAX_DAYS_PER_WEEK = 6;
const ENFORCE_WEEKLY_LIMIT = false;

const VOICE_LANG = {
  en: "en-US",
  fr: "fr-FR",
  es: "es-ES",
  zh: "zh-CN",
  ja: "ja-JP",
  ru: "ru-RU",
  mg: "mg-MG"
};

const SKIP_SILENCE_MS = 900;
const INTRO_DEBOUNCE_MS = 650;

/* ---------- NALI CONFIG ---------- */
const TRAVEL_URL = "https://nali.kahiether.com/";
const TRAVEL_ORIGIN = "https://nali.kahiether.com";
const TRAVEL_FREQUENCY_MS = 60000;
const TRAVEL_COMMAND_TIMEOUT_MS = 15000;
const TRAVEL_RETRY_DELAY_MS = 5000;
const TRAVEL_MAX_ATTEMPTS = 3;

/* ---------- GLOBAL STATE ---------- */
let db, profile = null, trainings = null, voicesReady = false;
let skipMuteUntil = 0, introTimer = null, exerciseRunId = 0;
let wakeLock = null;
let workoutStarting = false;

let exerciseSel = null;
let sessionWeightEl = null;
let sessionHeightEl = null;
let historyWeightEl = null;
let historyBmiEl = null;

let workout = {
  running: false,
  startedAt: null,
  sessionSecs: 0,
  globalSec: 0,
  currentSport: null,
  sportMode: "random",
  exerciseMode: "random",

  // Actual measurements for this session only.
  weight: 0,
  height: 0,
  bmi: null,
  measurementAt: null,
  previousWeight: 0,

  // Reference values are not new session measurements.
  referenceWeight: 0,
  referenceHeight: 0,

  queue: [],
  queueSport: null,
  ex: null,
  rep: 0,
  repTime: 0,
  inPause: false,
  pauseTime: 0,
  displayLang: "en",
  tickId: null
};

/* ---------- TRAVEL STATE ---------- */
let travelTrackerFrame = null;
let travelViewerFrame = null;
let activeTravelName = null;
let travelStartPromise = null;
let travelRetryTimer = null;
let travelViewerRunId = 0;

const travelRequests = new Map();

/* ---------- DOM ---------- */
const $ = (sel) => document.querySelector(sel);

const screenOnboarding = $("#screen-onboarding");
const screenMain = $("#screen-main");

const obGender = $("#ob-gender");
const obWeight = $("#ob-weight");
const obHeight = $("#ob-height");
const obSave = $("#ob-save");

const sportSel = $("#sport");
const langModeSel = $("#langMode");
const timerEl = $("#timer");
const subtimerEl = $("#subtimer");
const statusEl = $("#status");
const exTitleEl = $("#exTitle");
const exExplainEl = $("#exExplain");

const playBtn = $("#playBtn");
const skipBtn = $("#skipBtn");
const stopBtn = $("#stopBtn");

const caloriesEl = $("#calories");
const lastPerfEl = $("#lastPerf");
const weeklyChipEl = $("#weeklyChip");

const historyBtn = $("#historyBtn");
const historyModal = $("#historyModal");
const closeHistory = $("#closeHistory");
const historyList = $("#historyList");
const modalBackdrop = $("#modalBackdrop");

const travelViewerModal = $("#travelViewerModal");
const travelViewerTitle = $("#travelViewerTitle");
const travelViewerContainer = $("#travelViewerContainer");
const closeTravelViewer = $("#closeTravelViewer");

/* ---------- INDEXEDDB ---------- */
const request = indexedDB.open("HerytechDB", 4);

request.onupgradeneeded = (e) => {
  db = e.target.result;
  const upgradeTx = e.target.transaction;

  if (!db.objectStoreNames.contains("history")) {
    db.createObjectStore("history", { keyPath: "id" });
  }

  if (!db.objectStoreNames.contains("profile")) {
    db.createObjectStore("profile", { keyPath: "id" });
  }

  if (!db.objectStoreNames.contains("runtime")) {
    db.createObjectStore("runtime", { keyPath: "id" });
  }

  if (!db.objectStoreNames.contains("travelState")) {
    const travelStateStore = db.createObjectStore("travelState", {
      keyPath: "id"
    });

    if (db.objectStoreNames.contains("history")) {
      const historyCursor = upgradeTx.objectStore("history").openCursor();

      historyCursor.onsuccess = () => {
        const cursor = historyCursor.result;
        if (!cursor) return;

        if (cursor.value?.travelName) {
          travelStateStore.put({
            id: String(cursor.value.travelName),
            status: "available",
            error: null,
            updatedAt: Date.now()
          });
        }

        cursor.continue();
      };
    }
  }
};

request.onsuccess = async (e) => {
  db = e.target.result;

  db.onversionchange = () => {
    try { db.close(); } catch {}
    console.warn("DB version change; closed.");
  };

  profile = await loadProfile();
  toggleScreens(!!profile);
  trainings = await loadTrainings();

  installSessionControls();
  updateTrainingFooter();
  await syncMeasurementInputs();

  if (trainings?.sports) {
    sportSel.replaceChildren();

    const randomOption = document.createElement("option");
    randomOption.value = "random";
    randomOption.textContent = "Random sport";
    sportSel.appendChild(randomOption);

    Object.keys(trainings.sports).forEach((key) => {
      const opt = document.createElement("option");
      opt.value = key;
      opt.textContent = capitalize(key);
      sportSel.appendChild(opt);
    });
  }

  sportSel.value = "random";
  populateExerciseOptions();

  await resumeIfRuntimeActive();
  await applyLaunchParamsFromHash();
  await updateWeeklyChip();
};

request.onerror = () => {
  console.error("IndexedDB open failed");
};

/* ---------- INIT ---------- */
document.addEventListener("DOMContentLoaded", () => {
  [historyModal, travelViewerModal].forEach((modal) => {
    modal.classList.add("hidden");
    modal.style.display = "none";
    modal.setAttribute("aria-hidden", "true");
  });

  function initVoices() {
    voicesReady = true;
  }

  window.speechSynthesis.onvoiceschanged = initVoices;

  if (speechSynthesis.getVoices().length) {
    initVoices();
  }

  obSave.addEventListener("click", handleSaveProfile);
  playBtn.addEventListener("click", startWorkout);
  stopBtn.addEventListener("click", stopWorkout);
  skipBtn.addEventListener("click", skipExercise);

  historyBtn.addEventListener("click", openHistory);
  closeHistory.addEventListener("click", closeHistoryModal);
  modalBackdrop.addEventListener("click", closeHistoryModal);

  closeTravelViewer.addEventListener("click", closeTravelViewerModal);
  installTravelViewerControls();

  document.addEventListener("keydown", (event) => {
    if (event.key !== "Escape") return;

    if (travelViewerModal.getAttribute("aria-hidden") === "false") {
      event.preventDefault();
      closeTravelViewerModal();
    } else if (historyModal.getAttribute("aria-hidden") === "false") {
      event.preventDefault();
      closeHistoryModal();
    }
  });

  document.addEventListener("visibilitychange", onVisibilityChange, {
    passive: true
  });

  window.addEventListener("pagehide", releaseScreenWakeLock, {
    passive: true
  });

  window.addEventListener("hashchange", async () => {
    if (!workout.running) {
      await applyLaunchParamsFromHash();
    }
  });
});

/* ---------- SESSION OPTIONS / MEASUREMENTS ---------- */
function installSessionControls() {
  if (exerciseSel) return;

  const style = document.createElement("style");
  style.id = "hery-session-styles";
  style.textContent = `
    .hery-session-options {
      display:grid;
      gap:8px;
      margin-top:12px;
    }

    .hery-measurements {
      display:grid;
      grid-template-columns:repeat(2,minmax(0,1fr));
      gap:8px;
    }

    .hery-session-options input,
    .hery-session-options select {
      padding:8px 10px;
      min-width:0;
    }

    .hery-session-options input::placeholder {
      color:var(--muted);
      opacity:.8;
      font-size:13px;
    }

    .hery-measurement-note {
      color:var(--muted);
      font-size:11px;
      margin:0;
      line-height:1.4;
    }

    .hery-hist-right {
      display:flex;
      flex-direction:column;
      align-items:flex-end;
      gap:4px;
      flex-shrink:0;
      margin-left:8px;
    }

    .hery-history-weight {
      color:var(--muted);
      font-size:12px;
      white-space:nowrap;
      font-variant-numeric:tabular-nums;
    }

    #historyModal .modal-head {
      display:flex;
      align-items:center;
      justify-content:space-between;
      gap:8px;
      position:sticky;
      top:0;
      z-index:2;
      background:var(--card);
    }

    #historyModal .modal-title {
      flex:1;
      min-width:0;
    }

    .hery-history-header-metrics {
      display:flex;
      align-items:center;
      justify-content:flex-end;
      flex-shrink:0;
      gap:9px;
      margin-left:auto;
    }

    .hery-current-weight,
    .hery-bmi {
      color:var(--muted);
      font-size:12px;
      white-space:nowrap;
      font-variant-numeric:tabular-nums;
    }

    .hery-bmi {
      display:flex;
      flex-direction:column;
      align-items:flex-end;
      gap:2px;
    }

    .hery-bmi-date {
      font-size:10px;
      color:var(--muted);
    }

    .hery-current-weight[hidden],
    .hery-bmi[hidden],
    .hery-history-header-metrics[hidden] {
      display:none !important;
    }

    #closeHistory {
      flex-shrink:0;
      min-width:32px;
      min-height:36px;
      color:var(--text);
    }

    #closeHistory svg {
      stroke:currentColor;
      stroke-width:2;
      stroke-linecap:round;
      fill:none;
    }

    #travelViewerModal { z-index:100; }
    #travelViewerModal .backdrop { z-index:100; }

    #travelViewerModal .modal-card {
      z-index:101;
      position:relative;
      display:flex;
      flex-direction:column;
      overflow:hidden;
      max-height:90vh;
    }

    #travelViewerModal .modal-head {
      position:relative;
      z-index:102;
      flex:0 0 auto;
      display:flex;
      align-items:center;
      justify-content:space-between;
      gap:10px;
      background:var(--card);
      min-height:52px;
    }

    #travelViewerTitle {
      flex:1;
      min-width:0;
      overflow:hidden;
      text-overflow:ellipsis;
      white-space:nowrap;
    }

    #closeTravelViewer {
      display:inline-flex !important;
      visibility:visible !important;
      opacity:1 !important;
      align-items:center;
      justify-content:center;
      flex-shrink:0;
      gap:5px;
      min-height:44px;
      min-width:76px;
      padding:7px 10px;
      background:#1f2937;
      border:1px solid var(--stroke);
      border-radius:10px;
      color:var(--text);
      font-size:13px;
      font-weight:600;
      cursor:pointer;
      pointer-events:auto;
    }

    #closeTravelViewer svg {
      width:16px;
      height:16px;
      stroke:currentColor;
      stroke-width:2;
      stroke-linecap:round;
      fill:none;
    }

    #travelViewerContainer {
      position:relative;
      z-index:1;
      flex:1 1 0;
      min-height:0;
      overflow:hidden;
    }

    #travelViewerContainer iframe {
      display:block;
      width:100%;
      height:100%;
      min-height:0 !important;
      border:0;
    }

    @media (max-width:380px) {
      #historyModal .modal-head { padding:10px; gap:5px; }
      #historyModal .modal-title { font-size:14px; }
      .hery-history-header-metrics { gap:5px; }
      .hery-current-weight,
      .hery-bmi,
      .hery-history-weight { font-size:11px; }
      .hery-bmi-date { font-size:9px; }
    }
  `;

  document.head.appendChild(style);

  const container = document.createElement("div");
  container.className = "hery-session-options";
  container.innerHTML = `
    <label class="field">
      <span>Exercise</span>
      <select id="sessionExercise">
        <option value="random">Random exercise</option>
      </select>
    </label>

    <div class="hery-measurements">
      <label class="field">
        <span>Weight (kg) — optional</span>
        <input id="sessionWeight" type="number" min="0" step="any"
          inputmode="decimal" placeholder="0" autocomplete="off" />
      </label>
      <label class="field">
        <span>Height (cm) — optional</span>
        <input id="sessionHeight" type="number" min="0" step="any"
          inputmode="decimal" placeholder="0" autocomplete="off" />
      </label>
    </div>

    <p class="hery-measurement-note">Leave empty if not measured today.</p>
  `;

  sportSel.closest(".row").after(container);

  exerciseSel = $("#sessionExercise");
  sessionWeightEl = $("#sessionWeight");
  sessionHeightEl = $("#sessionHeight");

  sportSel.addEventListener("change", () => {
    populateExerciseOptions();
  });

  const headerMetrics = document.createElement("div");
  headerMetrics.className = "hery-history-header-metrics";
  headerMetrics.id = "historyHeaderMetrics";
  headerMetrics.hidden = true;

  historyWeightEl = document.createElement("span");
  historyWeightEl.id = "historyCurrentWeight";
  historyWeightEl.className = "hery-current-weight";
  historyWeightEl.hidden = true;

  historyBmiEl = document.createElement("span");
  historyBmiEl.id = "historyBmi";
  historyBmiEl.className = "hery-bmi";
  historyBmiEl.hidden = true;

  headerMetrics.appendChild(historyWeightEl);
  headerMetrics.appendChild(historyBmiEl);
  closeHistory.before(headerMetrics);

  installTravelViewerControls();
}

/* ---------- TRAVEL VIEWER CONTROLS ---------- */
function installTravelViewerControls() {
  if (!closeTravelViewer || !travelViewerModal) return;

  closeTravelViewer.type = "button";
  closeTravelViewer.setAttribute("aria-label", "Close travel viewer");
  closeTravelViewer.setAttribute("title", "Close travel viewer");

  closeTravelViewer.innerHTML = `
    <svg viewBox="0 0 24 24" width="16" height="16" stroke="currentColor"
      stroke-width="2" stroke-linecap="round" fill="none" aria-hidden="true">
      <path d="M6 6l12 12M6 18L18 6"></path>
    </svg>
    <span>Close</span>
  `;

  Object.assign(closeTravelViewer.style, {
    display: "inline-flex",
    visibility: "visible",
    opacity: "1",
    alignItems: "center",
    justifyContent: "center",
    flexShrink: "0",
    gap: "5px",
    minHeight: "44px",
    minWidth: "76px",
    color: "var(--text)",
    background: "#1f2937",
    pointerEvents: "auto"
  });

  travelViewerModal.style.zIndex = "100";

  const modalCard = travelViewerModal.querySelector(".modal-card");
  const modalHead = travelViewerModal.querySelector(".modal-head");

  if (modalCard) {
    Object.assign(modalCard.style, {
      position: "relative",
      zIndex: "101",
      display: "flex",
      flexDirection: "column",
      overflow: "hidden"
    });
  }

  if (modalHead) {
    Object.assign(modalHead.style, {
      position: "relative",
      zIndex: "102",
      flexShrink: "0",
      minHeight: "52px"
    });
  }

  Object.assign(travelViewerContainer.style, {
    position: "relative",
    zIndex: "1",
    flex: "1 1 0",
    minHeight: "0",
    overflow: "hidden"
  });

  const backdrop = travelViewerModal.querySelector(".backdrop");

  if (backdrop) {
    backdrop.style.zIndex = "100";
    if (backdrop.dataset.closeBound !== "1") {
      backdrop.addEventListener("click", closeTravelViewerModal);
      backdrop.dataset.closeBound = "1";
    }
  }
}

/* ---------- MEASUREMENT UTILITIES ---------- */
function normalizeMeasurement(value) {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? n : 0;
}

function normalizeMeasurementDate(value) {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 && !Number.isNaN(new Date(n).getTime())
    ? n : null;
}

function formatMeasurement(value) {
  return new Intl.NumberFormat(undefined, {
    maximumFractionDigits: 2
  }).format(value);
}

function formatMeasurementDate(value) {
  const timestamp = normalizeMeasurementDate(value);
  if (!timestamp) return "";

  return new Date(timestamp).toLocaleDateString(undefined, {
    day: "2-digit",
    month: "2-digit",
    year: "numeric"
  });
}

function calculateBmi(rawWeight, rawHeight) {
  const weight = normalizeMeasurement(rawWeight);
  const height = normalizeMeasurement(rawHeight);
  if (!weight || !height) return null;

  const bmi = weight / ((height / 100) ** 2);
  return Number.isFinite(bmi) && bmi > 0 ? bmi : null;
}

function getRecordMeasurementDate(record) {
  return normalizeMeasurementDate(record?.measurementAt) ||
    normalizeMeasurementDate(record?.date) || null;
}

function getRecordBmi(record) {
  const weight = normalizeMeasurement(record?.weight);
  if (!weight) return null;

  if (Object.prototype.hasOwnProperty.call(record, "bmi")) {
    return normalizeMeasurement(record.bmi) || null;
  }

  return calculateBmi(record.weight, record.height);
}

/* ---------- LAST KNOWN MEASUREMENTS ---------- */
function getMeasurementReference(items = []) {
  const sorted = [...items].sort(
    (a, b) => (getRecordMeasurementDate(b) || 0) -
      (getRecordMeasurementDate(a) || 0)
  );

  const measuredWeights = sorted.filter(
    (item) => normalizeMeasurement(item.weight) > 0
  );

  const latestWeightRecord = measuredWeights[0] || null;
  const previousWeightRecord = measuredWeights[1] || null;
  const historyWeight = normalizeMeasurement(latestWeightRecord?.weight);
  const historyWeightDate = getRecordMeasurementDate(latestWeightRecord);

  let weight = normalizeMeasurement(profile?.weight);
  let weightMeasuredAt = normalizeMeasurementDate(profile?.weightMeasuredAt);
  let previousWeight = normalizeMeasurement(profile?.previousWeight);

  if (historyWeight &&
      (!weight || !weightMeasuredAt || (historyWeightDate || 0) > weightMeasuredAt)) {
    weight = historyWeight;
    weightMeasuredAt = historyWeightDate;
    previousWeight = normalizeMeasurement(
      previousWeightRecord?.weight || latestWeightRecord?.previousWeight
    );
  }

  let height = normalizeMeasurement(profile?.height);
  let heightMeasuredAt = normalizeMeasurementDate(profile?.heightMeasuredAt);

  const latestHeightRecord = sorted.find((item) => {
    if (!normalizeMeasurement(item.height)) return false;

    if (Object.prototype.hasOwnProperty.call(item, "heightMeasured")) {
      return item.heightMeasured === true;
    }

    return true;
  });

  if (latestHeightRecord) {
    const historyHeightDate = getRecordMeasurementDate(latestHeightRecord);
    if (!height || (heightMeasuredAt && (historyHeightDate || 0) > heightMeasuredAt)) {
      height = normalizeMeasurement(latestHeightRecord.height);
      heightMeasuredAt = historyHeightDate;
    }
  }

  let lastBmi = null;

  if (normalizeMeasurement(profile?.lastBmi?.value)) {
    lastBmi = {
      value: Number(profile.lastBmi.value),
      measuredAt: normalizeMeasurementDate(profile.lastBmi.measuredAt),
      weight: normalizeMeasurement(profile.lastBmi.weight),
      height: normalizeMeasurement(profile.lastBmi.height)
    };
  }

  for (const item of sorted) {
    const value = getRecordBmi(item);
    if (!value) continue;

    const measuredAt = getRecordMeasurementDate(item);
    const historicalBmi = {
      value,
      measuredAt,
      weight: normalizeMeasurement(item.weight),
      height: normalizeMeasurement(item.height)
    };

    if (!lastBmi || (measuredAt || 0) > (lastBmi.measuredAt || 0)) {
      lastBmi = historicalBmi;
    }

    break;
  }

  if (!lastBmi && profile) {
    const legacyWeight = normalizeMeasurement(profile.weight);
    const legacyHeight = normalizeMeasurement(profile.height);
    const legacyBmi = calculateBmi(legacyWeight, legacyHeight);

    if (legacyBmi) {
      lastBmi = {
        value: legacyBmi,
        measuredAt: normalizeMeasurementDate(profile.weightMeasuredAt),
        weight: legacyWeight,
        height: legacyHeight
      };
    }
  }

  return {
    weight,
    height,
    weightMeasuredAt,
    heightMeasuredAt,
    previousWeight,
    lastBmi
  };
}

async function syncMeasurementInputs(reference = null) {
  const ref = reference || getMeasurementReference(await getHistoryAll());

  if (sessionWeightEl) {
    sessionWeightEl.value = "";
    sessionWeightEl.placeholder = ref.weight > 0
      ? `Last: ${formatMeasurement(ref.weight)} kg` : "0";
  }

  if (sessionHeightEl) {
    sessionHeightEl.value = "";
    sessionHeightEl.placeholder = ref.height > 0
      ? `Last: ${formatMeasurement(ref.height)} cm` : "0";
  }

  return ref;
}

/* ---------- EXERCISE SELECTION ---------- */
function populateExerciseOptions(preferred = "random") {
  if (!exerciseSel) return;

  exerciseSel.replaceChildren();
  const option = document.createElement("option");
  option.value = "random";
  option.textContent = "Random exercise";
  exerciseSel.appendChild(option);

  const sports = trainings?.sports || {};
  const mode = sportSel.value;
  const keys = mode === "random" ? Object.keys(sports) : [mode];

  keys.forEach((sport) => {
    const exercises = sports[sport]?.exercises;
    if (!Array.isArray(exercises)) return;

    exercises.forEach((exercise, index) => {
      const opt = document.createElement("option");
      opt.value = JSON.stringify([sport, index]);
      opt.textContent = (mode === "random" ? `${capitalize(sport)} • ` : "") +
        (exercise.name || `Exercise ${index + 1}`);
      exerciseSel.appendChild(opt);
    });
  });

  exerciseSel.value = preferred;
  if (!exerciseSel.value) exerciseSel.value = "random";
}

function getSelectedExercise(value, sportMode) {
  if (!value || value === "random") return null;

  try {
    const [sport, index] = JSON.parse(value);
    if (sportMode !== "random" && sportMode !== sport) return null;
    if (!Number.isInteger(index) || index < 0) return null;

    const exercise = trainings?.sports?.[sport]?.exercises?.[index];
    return exercise ? { sport, exercise } : null;
  } catch {
    return null;
  }
}

function updateTrainingFooter() {
  const footer = screenMain.querySelector(".foot small");
  if (!footer) return;

  const hours = MIN_FULL_DAY / 3600;
  const duration = Number.isInteger(hours)
    ? `${hours} ${hours === 1 ? "hour" : "hours"}`
    : `${formatMeasurement(MIN_FULL_DAY / 60)} min`;
  const weeklyText = ENFORCE_WEEKLY_LIMIT
    ? `Max ${MAX_DAYS_PER_WEEK} full training days/week`
    : `Weekly limit disabled (configured: ${MAX_DAYS_PER_WEEK} days)`;

  footer.textContent = `${weeklyText} • ${duration} = full day`;
}

/* ---------- HISTORY WEIGHT / BMI ---------- */
function renderWeightArrow(rawWeight, rawPreviousWeight) {
  const weight = normalizeMeasurement(rawWeight);
  const previous = normalizeMeasurement(rawPreviousWeight);
  if (!weight || !previous) return "";

  if (weight < previous) {
    return `<span style="color:#22c55e;font-weight:700"
      aria-label="Weight decreased" title="Weight decreased">↓</span>`;
  }

  if (weight > previous) {
    return `<span style="color:#eab308;font-weight:700"
      aria-label="Weight increased" title="Weight increased">↑</span>`;
  }

  return "";
}

function renderHistoryWeight(rawWeight, rawPreviousWeight) {
  const weight = normalizeMeasurement(rawWeight);
  if (!weight) return "";

  const arrow = renderWeightArrow(weight, rawPreviousWeight);
  return `<span class="hery-history-weight">
    ${escapeHtml(formatMeasurement(weight))} kg ${arrow}
  </span>`;
}

function updateHistoryBmi(items = []) {
  if (!historyBmiEl || !historyWeightEl) return;

  const reference = getMeasurementReference(items);
  const weight = reference.weight;
  const previousWeight = reference.previousWeight;
  const bmi = reference.lastBmi;

  historyWeightEl.hidden = !weight;
  historyWeightEl.innerHTML = weight
    ? `${escapeHtml(formatMeasurement(weight))} kg ${renderWeightArrow(weight, previousWeight)}`
    : "";

  const weightDate = formatMeasurementDate(reference.weightMeasuredAt);
  historyWeightEl.title = weightDate
    ? `Last weight measurement: ${weightDate}` : "Last known weight";

  const visible = Boolean(weight && normalizeMeasurement(bmi?.value));
  historyBmiEl.hidden = !visible;

  if (visible) {
    const measuredAt = formatMeasurementDate(bmi.measuredAt);

    historyBmiEl.innerHTML = `
      <span>BMI ${Number(bmi.value).toFixed(1)}</span>
      ${measuredAt
        ? `<span class="hery-bmi-date">(${escapeHtml(measuredAt)})</span>`
        : ""}
    `;

    historyBmiEl.title = "Last measured BMI" +
      (measuredAt ? ` — ${measuredAt}` : " — measurement date unknown");
  } else {
    historyBmiEl.textContent = "";
    historyBmiEl.title = "";
  }

  const headerMetrics = $("#historyHeaderMetrics");
  if (headerMetrics) headerMetrics.hidden = !weight && !visible;
}

/* ---------- LOADERS ---------- */
async function loadProfile() {
  return new Promise((resolve) => {
    const tx = db.transaction("profile", "readonly");
    const req = tx.objectStore("profile").get("user");
    req.onsuccess = () => resolve(req.result?.data || null);
    req.onerror = () => resolve(null);
  });
}

async function saveProfile(data) {
  return new Promise((resolve) => {
    const tx = db.transaction("profile", "readwrite");
    tx.objectStore("profile").put({ id: "user", data });
    tx.oncomplete = () => resolve(true);
    tx.onerror = () => resolve(false);
    tx.onabort = () => resolve(false);
  });
}

async function loadTrainings() {
  try {
    const r = await fetch("trainings.json", { cache: "no-store" });
    if (!r.ok) throw new Error("HTTP " + r.status);
    return await r.json();
  } catch (err) {
    console.warn("Failed to fetch trainings.json, using fallback.", err);
    return TRAININGS_FALLBACK;
  }
}

/* ---------- RUNTIME ---------- */
async function readRuntime() {
  return new Promise((resolve) => {
    const tx = db.transaction("runtime", "readonly");
    const req = tx.objectStore("runtime").get("current");
    req.onsuccess = () => resolve(req.result || null);
    req.onerror = () => resolve(null);
  });
}

async function writeRuntime(payload) {
  return new Promise((resolve) => {
    const tx = db.transaction("runtime", "readwrite");
    tx.objectStore("runtime").put({ id: "current", ...payload });
    tx.oncomplete = () => resolve(true);
    tx.onerror = () => resolve(false);
    tx.onabort = () => resolve(false);
  });
}

async function clearRuntime() {
  return new Promise((resolve) => {
    const tx = db.transaction("runtime", "readwrite");
    tx.objectStore("runtime").delete("current");
    tx.oncomplete = () => resolve(true);
  });
}

/* ---------- TRAVEL STATE ---------- */
async function readTravelStates() {
  if (!db?.objectStoreNames.contains("travelState")) return new Map();

  return new Promise((resolve) => {
    const tx = db.transaction("travelState", "readonly");
    const req = tx.objectStore("travelState").getAll();

    req.onsuccess = () => {
      resolve(new Map((req.result || []).map((state) => [
        String(state.id), state
      ])));
    };

    req.onerror = () => resolve(new Map());
  });
}

async function writeTravelState(travelName, status, error = null) {
  if (!travelName || !db?.objectStoreNames.contains("travelState")) return false;

  return new Promise((resolve) => {
    const tx = db.transaction("travelState", "readwrite");
    tx.objectStore("travelState").put({
      id: String(travelName),
      status,
      error: error ? String(error) : null,
      updatedAt: Date.now()
    });
    tx.oncomplete = () => resolve(true);
    tx.onerror = () => resolve(false);
    tx.onabort = () => resolve(false);
  });
}

function wait(ms) {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

/* ---------- RESUME ACTIVE SESSION ---------- */
async function resumeIfRuntimeActive() {
  const rt = await readRuntime();
  if (!rt?.running || !rt.startedAt) return;

  const reference = getMeasurementReference(await getHistoryAll());

  workout.running = true;
  workout.startedAt = Number(rt.startedAt);
  workout.currentSport = rt.sport || Object.keys(trainings?.sports || { bike: 1 })[0];
  workout.sportMode = rt.sportMode ?? workout.currentSport;
  workout.exerciseMode = rt.exerciseMode ?? "random";
  workout.weight = normalizeMeasurement(rt.weight);
  workout.height = normalizeMeasurement(rt.height);
  workout.heightMeasured = rt.heightMeasured === true;

  workout.bmi = workout.weight
    ? (Object.prototype.hasOwnProperty.call(rt, "bmi")
      ? normalizeMeasurement(rt.bmi) || null
      : calculateBmi(rt.weight, rt.height))
    : null;

  workout.measurementAt = workout.weight
    ? normalizeMeasurementDate(rt.measurementAt) || workout.startedAt : null;
  workout.previousWeight = normalizeMeasurement(rt.previousWeight);
  workout.referenceWeight = normalizeMeasurement(rt.referenceWeight || reference.weight);
  workout.referenceHeight = normalizeMeasurement(rt.referenceHeight || reference.height);

  if (sessionWeightEl) {
    sessionWeightEl.value = workout.weight ? String(workout.weight) : "";
  }

  if (sessionHeightEl) {
    sessionHeightEl.value = workout.heightMeasured && workout.height
      ? String(workout.height) : "";
  }

  sportSel.value = workout.currentSport;
  populateExerciseOptions(workout.exerciseMode);
  langModeSel.value = rt.langPref || "random";
  setWorkoutSelectorsLocked(true);

  playBtn.disabled = true;
  stopBtn.disabled = true;
  skipBtn.disabled = true;

  exTitleEl.textContent = "Active session";
  exExplainEl.textContent = "Resumed after reload.";
  statusEl.textContent = "Session resumed.";

  activeTravelName = rt.travelName ||
    buildTravelName(workout.startedAt, workout.currentSport);

  if (!rt.travelName) {
    await writeRuntime({
      ...rt,
      running: true,
      startedAt: workout.startedAt,
      sport: workout.currentSport,
      langPref: langModeSel.value || "random",
      travelName: activeTravelName,
      sportMode: workout.sportMode,
      exerciseMode: workout.exerciseMode,
      weight: workout.weight,
      height: workout.height,
      heightMeasured: workout.heightMeasured,
      bmi: workout.bmi,
      measurementAt: workout.measurementAt,
      previousWeight: workout.previousWeight,
      referenceWeight: workout.referenceWeight,
      referenceHeight: workout.referenceHeight
    });
  }

  if (workout.tickId) clearInterval(workout.tickId);
  workout.tickId = setInterval(backgroundTick, 1000);

  renderElapsedIntoUI();
  updateMetrics();
  await requestScreenWakeLock();

  stopBtn.disabled = false;
  scheduleTravelTracking(activeTravelName);
}

/* ---------- UTILS ---------- */
function getElapsedSecs() {
  if (!workout.startedAt) return 0;
  return Math.max(0, Math.floor((Date.now() - workout.startedAt) / 1000));
}

function renderElapsedIntoUI() {
  const secs = workout.running ? getElapsedSecs() : workout.sessionSecs;
  timerEl.textContent = formatMMSS(secs);
}

function toggleScreens(hasProfile) {
  screenOnboarding.classList.toggle("hidden", !!hasProfile);
  screenMain.classList.toggle("hidden", !hasProfile);
}

function capitalize(s) {
  return s ? s.charAt(0).toUpperCase() + s.slice(1) : "";
}

function formatMMSS(totalSec) {
  totalSec = Math.max(0, Math.floor(Number(totalSec) || 0));
  const m = Math.floor(totalSec / 60).toString().padStart(2, "0");
  const s = (totalSec % 60).toString().padStart(2, "0");
  return `${m}:${s}`;
}

function setWorkoutSelectorsLocked(locked) {
  sportSel.disabled = !!locked;
  langModeSel.disabled = !!locked;
  if (exerciseSel) exerciseSel.disabled = !!locked;
  if (sessionWeightEl) sessionWeightEl.disabled = !!locked;
  if (sessionHeightEl) sessionHeightEl.disabled = !!locked;
}

async function getTodayTotalSeconds() {
  const now = new Date();
  const startOfDay = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const endOfDay = startOfDay + 24 * 60 * 60 * 1000;

  return new Promise((resolve) => {
    const tx = db.transaction("history", "readonly");
    const req = tx.objectStore("history").getAll();

    req.onsuccess = () => {
      const total = (req.result || [])
        .filter((r) => Number(r.date) >= startOfDay && Number(r.date) < endOfDay)
        .reduce((sum, r) => sum + Number(r.duration || 0), 0);
      resolve(total);
    };

    req.onerror = () => resolve(0);
  });
}

/* ---------- HASH PRECONFIG ---------- */
function parseHashParams() {
  const raw = (window.location.hash || "").replace(/^#/, "").trim();
  if (!raw) return {};

  const params = {};

  raw.split("&").forEach((pair) => {
    const [k, v = ""] = pair.split("=");
    const key = decodeURIComponent((k || "").trim()).toLowerCase();
    const value = decodeURIComponent((v || "").trim());
    if (key) params[key] = value;
  });

  return params;
}

function normalizeStartNow(value) {
  if (value == null || String(value).trim() === "") return true;
  const v = String(value).trim().toLowerCase();
  return v === "yes" || v === "true";
}

function normalizeLanguage(value) {
  const langs = Object.keys(VOICE_LANG);
  if (value == null || String(value).trim() === "") return "random";
  const v = String(value).trim().toLowerCase();
  return langs.includes(v) ? v : "en";
}

function normalizeSport(value) {
  if (!value) return null;
  const v = String(value).trim().toLowerCase();
  return trainings?.sports?.[v] ? v : null;
}

async function applyLaunchParamsFromHash() {
  if (workout.running || !profile || !trainings?.sports) return;

  const params = parseHashParams();
  if (!Object.keys(params).length) return;

  const requestedSportRaw = params.sport;
  const requestedSport = normalizeSport(requestedSportRaw);
  const requestedLang = normalizeLanguage(params.language);
  const autoStart = normalizeStartNow(params.startnow);

  langModeSel.value = requestedLang;

  if (!requestedSportRaw) {
    statusEl.textContent = "Launch URL invalid: sport parameter is required.";
    return;
  }

  if (!requestedSport) {
    statusEl.textContent = `Launch URL invalid: unknown sport "${requestedSportRaw}".`;
    return;
  }

  sportSel.value = requestedSport;
  populateExerciseOptions();
  workout.currentSport = requestedSport;

  const coach = requestedLang === "random" ? "random" : requestedLang;
  statusEl.textContent = autoStart
    ? `Auto-launch configured: ${capitalize(requestedSport)} • coach ${coach}`
    : `Preselected: ${capitalize(requestedSport)} • coach ${coach}`;

  if (autoStart && !workout.running) await startWorkout();
}

/* ---------- SPEECH ---------- */
function pickVoice(lang) {
  const list = speechSynthesis.getVoices() || [];
  const bcp47 = VOICE_LANG[lang] || "en-US";
  const female = list.filter(
    (v) => v.lang === bcp47 && /female|woman|google.*female/i.test(v.name)
  );

  if (female.length) return female[0];
  return list.find((v) => v.lang === bcp47) || list[0] || null;
}

function speakText(text, langPref = "random") {
  const langs = Object.keys(VOICE_LANG);
  const chosen = langPref === "random"
    ? langs[Math.floor(Math.random() * langs.length)] : langPref;

  const u = new SpeechSynthesisUtterance(text);
  u.lang = VOICE_LANG[chosen] || "en-US";
  const voice = pickVoice(chosen);
  if (voice) u.voice = voice;
  speechSynthesis.speak(u);
}

function speakFromMap(map, langPref = "random") {
  const langs = Object.keys(VOICE_LANG);
  const chosen = langPref === "random"
    ? langs[Math.floor(Math.random() * langs.length)] : langPref;
  const text = map[chosen] || map.en || Object.values(map)[0];
  speakText(text, chosen);
  return { lang: chosen, text };
}

function speakCommon(bucket, langPref = "random") {
  const pool = {};
  Object.keys(VOICE_LANG).forEach((lang) => {
    const arr = trainings.commonPhrases[bucket][lang] || [];
    pool[lang] = arr.length ? arr[Math.floor(Math.random() * arr.length)] : null;
  });
  return speakFromMap(pool, langPref);
}

function canSpeak() {
  return Date.now() >= skipMuteUntil;
}

/* ---------- HISTORY / RULES ---------- */
async function getThisWeekHistory() {
  const weekAgo = Date.now() - 7 * 24 * 60 * 60 * 1000;

  return new Promise((resolve) => {
    const tx = db.transaction("history", "readonly");
    const req = tx.objectStore("history").getAll();
    req.onsuccess = () => {
      resolve((req.result || []).filter((r) => Number(r.date) > weekAgo));
    };
    req.onerror = () => resolve([]);
  });
}

async function updateWeeklyChip() {
  const hist = await getThisWeekHistory();
  const fullDays = hist.filter((h) => h.fullDay).length;

  if (ENFORCE_WEEKLY_LIMIT) {
    weeklyChipEl.textContent = `${fullDays} / ${MAX_DAYS_PER_WEEK} days`;
    playBtn.disabled = fullDays >= MAX_DAYS_PER_WEEK || workout.running;
  } else {
    weeklyChipEl.textContent = `${fullDays} days this week`;
    playBtn.disabled = workout.running;
  }
}

async function canTrainToday() {
  if (!ENFORCE_WEEKLY_LIMIT) return true;
  const hist = await getThisWeekHistory();
  return hist.filter((h) => h.fullDay).length < MAX_DAYS_PER_WEEK;
}

async function saveSession(seconds, travelName = null) {
  const now = Date.now();

  const sessionWeight = normalizeMeasurement(workout.weight);
  const sessionHeight = normalizeMeasurement(workout.height);
  const sessionBmi = sessionWeight ? normalizeMeasurement(workout.bmi) || null : null;
  const sessionMeasurementAt = workout.measurementAt;
  const sessionPreviousWeight = workout.previousWeight;
  const sessionHeightMeasured = workout.heightMeasured === true;
  const sessionSport = workout.currentSport;

  const todayTotalBefore = await getTodayTotalSeconds();
  const fullDay = todayTotalBefore + seconds >= MIN_FULL_DAY - 1;

  return new Promise((resolve) => {
    const tx = db.transaction("history", "readwrite");
    const record = {
      id: now,
      date: now,
      duration: seconds,
      fullDay,
      sport: sessionSport,
      travelName: travelName || null
    };

    if (sessionWeight > 0) {
      record.weight = sessionWeight;
      record.measurementAt = sessionMeasurementAt || now;
      record.previousWeight = sessionPreviousWeight || 0;
    }

    if (sessionHeight > 0) {
      record.height = sessionHeight;
      record.heightMeasured = sessionHeightMeasured;
    }

    record.bmi = sessionBmi;
    tx.objectStore("history").put(record);
    tx.oncomplete = () => resolve(fullDay);
  });
}

/* ---------- METRICS ---------- */
function calcCalories(sport, weightKg, durationSec) {
  const MET = {
    boxing: 9, judo: 8, wushu: 7.5, bike: 7, pushups: 5, abs: 4
  }[sport] || 6;

  return Math.round((MET * 3.5 * weightKg / 200) * (durationSec / 60));
}

function estimateDistance(sport, durationSec) {
  if (sport !== "bike") return null;
  return +(22 * (durationSec / 3600)).toFixed(2);
}

function updateMetrics() {
  const sport = workout.currentSport || sportSel.value ||
    Object.keys(trainings?.sports || { bike: 1 })[0];
  const elapsed = workout.running ? getElapsedSecs() : workout.sessionSecs;

  const estimationWeight = normalizeMeasurement(workout.weight) ||
    normalizeMeasurement(workout.referenceWeight) ||
    normalizeMeasurement(profile?.weight) || 70;

  const cals = calcCalories(sport, estimationWeight, elapsed);
  const km = estimateDistance(sport, elapsed);

  let msg = `Calories ≈ ${cals}`;
  if (km != null) msg += ` • Distance ≈ ${km} km`;

  const measuredWeight = normalizeMeasurement(workout.weight);
  const referenceWeight = normalizeMeasurement(workout.referenceWeight) ||
    normalizeMeasurement(profile?.weight);

  if (measuredWeight) {
    msg += ` • Weight: ${formatMeasurement(measuredWeight)} kg`;
  } else if (referenceWeight) {
    msg += ` • Last weight: ${formatMeasurement(referenceWeight)} kg`;
  }

  caloriesEl.textContent = msg;
}

/* ---------- ONBOARDING ---------- */
async function handleSaveProfile() {
  const gender = obGender.value;
  const weight = normalizeMeasurement(obWeight.value);
  const height = normalizeMeasurement(obHeight.value);

  const invalidWeight = obWeight.validity.badInput || Number(obWeight.value) < 0 ||
    (weight > 0 && (obWeight.validity.rangeUnderflow || obWeight.validity.rangeOverflow));
  const invalidHeight = obHeight.validity.badInput || Number(obHeight.value) < 0 ||
    (height > 0 && (obHeight.validity.rangeUnderflow || obHeight.validity.rangeOverflow));

  if (invalidWeight || invalidHeight) {
    speakText("Please enter valid measurements or leave them empty.", "en");
    return;
  }

  const now = Date.now();
  const bmi = calculateBmi(weight, height);
  const nextProfile = {
    gender, weight, height,
    weightMeasuredAt: weight ? now : null,
    heightMeasuredAt: height ? now : null,
    previousWeight: 0,
    lastBmi: bmi ? { value: bmi, measuredAt: now, weight, height } : null
  };

  if (!(await saveProfile(nextProfile))) {
    speakText("Profile could not be saved.", "en");
    return;
  }

  profile = nextProfile;
  await syncMeasurementInputs();
  toggleScreens(true);
  playBtn.disabled = false;
  await updateWeeklyChip();
  await applyLaunchParamsFromHash();
}

/* ---------- QUEUE ---------- */
function buildQueueForSport(sportKey) {
  const list = trainings.sports[sportKey].exercises.slice();

  for (let i = list.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [list[i], list[j]] = [list[j], list[i]];
  }

  return list;
}

/* ---------- INTRO ---------- */
function scheduleIntroForCurrentExercise(pref) {
  if (introTimer) {
    clearTimeout(introTimer);
    introTimer = null;
  }

  const myRunId = ++exerciseRunId;
  const delay = Math.max(INTRO_DEBOUNCE_MS, skipMuteUntil - Date.now());

  introTimer = setTimeout(() => {
    if (!workout.running || myRunId !== exerciseRunId) return;

    if (Date.now() < skipMuteUntil) {
      scheduleIntroForCurrentExercise(pref);
      return;
    }

    const { lang } = speakFromMap(workout.ex.explanation, pref);
    workout.displayLang = lang;
    speakCommon("start", pref);
  }, Math.max(0, delay));
}

/* ---------- NALI TRAVEL BRIDGE ---------- */
function makeTravelRequestId() {
  return `hery-${Date.now()}-` + Math.random().toString(36).slice(2);
}

function buildTravelName(startedAt, sport) {
  const d = new Date(Number(startedAt));
  const datePart = [
    d.getFullYear(),
    String(d.getMonth() + 1).padStart(2, "0"),
    String(d.getDate()).padStart(2, "0")
  ].join("-");

  const timePart = [
    String(d.getHours()).padStart(2, "0"),
    String(d.getMinutes()).padStart(2, "0"),
    String(d.getSeconds()).padStart(2, "0")
  ].join("-");

  return `Herytech ${sport || "training"} ${datePart} ${timePart}`;
}

function createHiddenTravelIframe() {
  if (travelTrackerFrame?.isConnected) return travelTrackerFrame;

  const frame = document.createElement("iframe");
  frame.src = TRAVEL_URL;
  frame.title = "Herytech travel tracker";
  frame.allow = "geolocation";
  frame.setAttribute("aria-hidden", "true");

  Object.assign(frame.style, {
    position: "fixed",
    width: "1px",
    height: "1px",
    left: "-10000px",
    top: "-10000px",
    border: "0",
    opacity: "0",
    pointerEvents: "none"
  });

  frame.addEventListener("load", () => {
    frame.dataset.loaded = "1";
  });

  document.body.appendChild(frame);
  travelTrackerFrame = frame;
  return frame;
}

function rejectTravelRequestsForFrame(frame, reason = "Travel iframe closed.") {
  for (const [requestId, pending] of travelRequests.entries()) {
    if (pending.frame !== frame) continue;

    clearTimeout(pending.timeout);
    travelRequests.delete(requestId);
    pending.reject(new Error(reason));
  }
}

function destroyHiddenTravelIframe() {
  if (!travelTrackerFrame) return;

  const frame = travelTrackerFrame;
  travelTrackerFrame = null;
  rejectTravelRequestsForFrame(frame);
  try { frame.remove(); } catch {}
}

function waitForIframeLoad(frame) {
  return new Promise((resolve, reject) => {
    if (!frame) {
      reject(new Error("Travel iframe unavailable."));
      return;
    }

    if (frame.dataset.loaded === "1") {
      resolve();
      return;
    }

    let finished = false;
    const timeout = setTimeout(() => {
      if (finished) return;
      finished = true;
      reject(new Error("Travel iframe load timeout."));
    }, TRAVEL_COMMAND_TIMEOUT_MS);

    frame.addEventListener("load", () => {
      if (finished) return;
      finished = true;
      clearTimeout(timeout);
      frame.dataset.loaded = "1";
      resolve();
    }, { once: true });
  });
}

async function sendTravelCommand(frame, command, params = {}) {
  if (!frame?.contentWindow) throw new Error("Travel iframe is not available.");

  await waitForIframeLoad(frame);

  return new Promise((resolve, reject) => {
    if (!frame?.contentWindow) {
      reject(new Error("Travel iframe is not available."));
      return;
    }

    const requestId = makeTravelRequestId();
    const timeout = setTimeout(() => {
      travelRequests.delete(requestId);
      reject(new Error(`Travel command timeout: ${command}`));
    }, TRAVEL_COMMAND_TIMEOUT_MS);

    travelRequests.set(requestId, { resolve, reject, timeout, frame });

    frame.contentWindow.postMessage({
      type: "travel-command", requestId, command, params
    }, TRAVEL_ORIGIN);
  });
}

window.addEventListener("message", (event) => {
  if (event.origin !== TRAVEL_ORIGIN) return;

  const data = event.data;
  if (!data || data.type !== "travel-response" || !data.requestId) return;

  const pending = travelRequests.get(data.requestId);
  if (!pending || event.source !== pending.frame?.contentWindow) return;

  clearTimeout(pending.timeout);
  travelRequests.delete(data.requestId);

  if (data.ok) {
    pending.resolve(data.result);
    return;
  }

  pending.reject(new Error(
    data.error?.message || data.error ||
    `Travel command failed: ${data.command || "unknown"}`
  ));
});

async function startTravelTracking(travelName) {
  if (!travelName) return;

  activeTravelName = travelName;
  await writeTravelState(travelName, "pending");
  let lastError = null;

  for (let attempt = 1; attempt <= TRAVEL_MAX_ATTEMPTS; attempt += 1) {
    if (!workout.running || activeTravelName !== travelName) return false;

    const frame = createHiddenTravelIframe();
    try {
      await sendTravelCommand(frame, "startTravel", {
        name: travelName,
        frequencyMs: TRAVEL_FREQUENCY_MS
      });

      await writeTravelState(travelName, "available");
      return true;
    } catch (err) {
      lastError = err;
      destroyHiddenTravelIframe();
      if (attempt < TRAVEL_MAX_ATTEMPTS) await wait(TRAVEL_RETRY_DELAY_MS);
    }
  }

  await writeTravelState(travelName, "pending", lastError?.message || lastError);

  if (workout.running && activeTravelName === travelName) {
    clearTimeout(travelRetryTimer);
    travelRetryTimer = setTimeout(
      () => beginTravelTracking(travelName), TRAVEL_FREQUENCY_MS
    );
  }

  return false;
}

function beginTravelTracking(travelName) {
  clearTimeout(travelRetryTimer);
  travelRetryTimer = null;

  travelStartPromise = startTravelTracking(travelName).catch((err) => {
    console.info("Travel start/resume:", err?.message || err);
    return false;
  });

  return travelStartPromise;
}

function scheduleTravelTracking(travelName) {
  queueMicrotask(() => {
    if (workout.running && activeTravelName === travelName) {
      beginTravelTracking(travelName);
    }
  });
}

async function endTravelTracking(travelName, frame, startPromise) {
  if (startPromise) {
    try { await startPromise; } catch {}
  }

  if (!travelName) {
    if (frame) frame.remove();
    return;
  }

  try {
    if (frame?.contentWindow) {
      await sendTravelCommand(frame, "endTravel", { name: travelName });
      await writeTravelState(travelName, "available");
    }
  } catch (err) {
    console.warn("Travel end failed:", err);
  } finally {
    rejectTravelRequestsForFrame(frame);
    try { frame?.remove(); } catch {}
  }
}

function finishTravelTrackingInBackground(travelName) {
  const frame = travelTrackerFrame;
  const startPromise = travelStartPromise;

  travelTrackerFrame = null;
  travelStartPromise = null;
  activeTravelName = null;
  clearTimeout(travelRetryTimer);
  travelRetryTimer = null;

  Promise.resolve()
    .then(() => endTravelTracking(travelName, frame, startPromise))
    .catch((err) => console.warn("Travel finalization failed:", err));
}

/* ---------- WORKOUT ---------- */
async function startWorkout() {
  if (workoutStarting || workout.running) return;

  workoutStarting = true;
  try {
    await startWorkoutInternal();
  } finally {
    workoutStarting = false;
  }
}

async function startWorkoutInternal() {
  if (!trainings?.sports) {
    statusEl.textContent = "Trainings not loaded.";
    return;
  }

  if (workout.running) return;

  if (!(await canTrainToday())) {
    statusEl.textContent = "Weekly limit reached. Rest soldier!";
    playBtn.disabled = true;
    return;
  }

  const sportMode = sportSel.value || "random";
  const exerciseMode = exerciseSel?.value || "random";

  const availableSports = Object.keys(trainings.sports).filter(
    (key) => Array.isArray(trainings.sports[key]?.exercises) &&
      trainings.sports[key].exercises.length
  );

  const selected = getSelectedExercise(exerciseMode, sportMode);
  const selectedSport = selected?.sport || (sportMode === "random"
    ? availableSports[Math.floor(Math.random() * availableSports.length)]
    : sportMode);

  if (!availableSports.includes(selectedSport)) {
    statusEl.textContent = "No exercises available for this sport.";
    return;
  }

  if (!sessionWeightEl?.checkValidity() || !sessionHeightEl?.checkValidity()) {
    statusEl.textContent = "Enter valid measurements or leave them empty.";
    return;
  }

  const enteredWeight = normalizeMeasurement(sessionWeightEl.value);
  const enteredHeight = normalizeMeasurement(sessionHeightEl.value);

  setWorkoutSelectorsLocked(true);
  playBtn.disabled = true;

  const reference = getMeasurementReference(await getHistoryAll());
  const measurementDate = Date.now();
  const effectiveWeight = enteredWeight || reference.weight;
  const effectiveHeight = enteredHeight || reference.height;
  const sessionBmi = enteredWeight ? calculateBmi(enteredWeight, effectiveHeight) : null;

  const nextProfile = {
    ...profile,
    weight: effectiveWeight,
    height: effectiveHeight,
    weightMeasuredAt: enteredWeight ? measurementDate : reference.weightMeasuredAt,
    heightMeasuredAt: enteredHeight ? measurementDate : reference.heightMeasuredAt,
    previousWeight: enteredWeight ? reference.weight : reference.previousWeight,
    lastBmi: sessionBmi ? {
      value: sessionBmi,
      measuredAt: measurementDate,
      weight: enteredWeight,
      height: effectiveHeight
    } : reference.lastBmi
  };

  if (!(await saveProfile(nextProfile))) {
    setWorkoutSelectorsLocked(false);
    playBtn.disabled = false;
    statusEl.textContent = "Measurements could not be saved. Please retry.";
    return;
  }

  profile = nextProfile;

  workout.weight = enteredWeight;
  workout.height = enteredHeight || (enteredWeight ? effectiveHeight : 0);
  workout.heightMeasured = enteredHeight > 0;
  workout.bmi = sessionBmi;
  workout.measurementAt = enteredWeight ? measurementDate : null;
  workout.previousWeight = enteredWeight ? reference.weight : 0;
  workout.referenceWeight = effectiveWeight;
  workout.referenceHeight = effectiveHeight;
  workout.sportMode = sportMode;
  workout.exerciseMode = exerciseMode;
  workout.currentSport = selectedSport;

  sportSel.value = selectedSport;
  populateExerciseOptions(exerciseMode);

  if (selected) {
    workout.queue = buildQueueForSport(selectedSport).filter(
      (ex) => ex !== selected.exercise
    );
    workout.queue.push(selected.exercise);
    workout.queueSport = selectedSport;
  } else if (!workout.queue.length || workout.currentSport !== workout.queueSport) {
    workout.queue = buildQueueForSport(workout.currentSport);
    workout.queueSport = workout.currentSport;
  }

  workout.startedAt = Date.now();
  workout.sessionSecs = 0;
  workout.globalSec = 0;
  workout.running = true;
  setWorkoutSelectorsLocked(true);

  activeTravelName = buildTravelName(workout.startedAt, workout.currentSport);

  playBtn.disabled = true;
  stopBtn.disabled = true;
  skipBtn.disabled = true;

  const runtimeSaved = await writeRuntime({
    running: true,
    startedAt: workout.startedAt,
    sport: workout.currentSport,
    langPref: langModeSel.value || "random",
    travelName: activeTravelName,
    sportMode: workout.sportMode,
    exerciseMode: workout.exerciseMode,
    weight: workout.weight,
    height: workout.height,
    heightMeasured: workout.heightMeasured,
    bmi: workout.bmi,
    measurementAt: workout.measurementAt,
    previousWeight: workout.previousWeight,
    referenceWeight: workout.referenceWeight,
    referenceHeight: workout.referenceHeight
  });

  if (!runtimeSaved) {
    workout.running = false;
    activeTravelName = null;
    sportSel.value = sportMode;
    populateExerciseOptions(exerciseMode);
    setWorkoutSelectorsLocked(false);
    playBtn.disabled = false;
    statusEl.textContent = "Session could not be initialized. Please retry.";
    return;
  }

  stopBtn.disabled = false;
  skipBtn.disabled = false;

  nextExercise();
  updateMetrics();
  scheduleTravelTracking(activeTravelName);
  await requestScreenWakeLock();
}

function nextExercise() {
  if (!workout.running) return;
  if (!workout.queue.length) workout.queue = buildQueueForSport(workout.currentSport);

  workout.ex = workout.queue.pop();
  workout.rep = 1;
  workout.repTime = 0;
  workout.pauseTime = 0;
  workout.inPause = false;

  const pref = langModeSel.value || "random";
  const langs = Object.keys(VOICE_LANG);
  const chosen = pref === "random"
    ? langs[Math.floor(Math.random() * langs.length)] : pref;

  workout.displayLang = chosen;
  exTitleEl.textContent = workout.ex.name;
  exExplainEl.textContent = workout.ex.explanation[workout.displayLang] ||
    workout.ex.explanation.en || "—";
  statusEl.textContent = `${workout.ex.reps} reps • ` +
    `${workout.ex.duration}s / rep • pause ${workout.ex.pause || 0}s`;

  scheduleIntroForCurrentExercise(pref);

  if (workout.tickId) clearInterval(workout.tickId);
  workout.tickId = setInterval(tick, 1000);
}

function tick() {
  if (!workout.running) return;
  renderElapsedIntoUI();

  if (workout.inPause) {
    workout.pauseTime++;
    subtimerEl.textContent = `Pause ${workout.pauseTime}/${workout.ex.pause || 0}s`;

    if (workout.pauseTime >= (workout.ex.pause || 0)) {
      workout.inPause = false;
      workout.repTime = 0;
      if (canSpeak()) speakCommon("start", langModeSel.value);
    }
  } else {
    workout.repTime++;
    subtimerEl.textContent = `Rep ${workout.rep}/${workout.ex.reps} • ` +
      `${workout.repTime}/${workout.ex.duration}s`;

    if (workout.repTime === Math.floor(workout.ex.duration / 2) && canSpeak()) {
      speakCommon("encourage", langModeSel.value);
    }

    if (workout.repTime >= workout.ex.duration) {
      if (canSpeak()) speakCommon("stop", langModeSel.value);

      if (workout.rep < workout.ex.reps) {
        workout.rep++;
        workout.inPause = !!workout.ex.pause;
        workout.pauseTime = 0;
      } else {
        updateMetrics();
        nextExercise();
      }
    }
  }

  const elapsed = getElapsedSecs();
  if (elapsed === 1800 && canSpeak()) speakText("Thirty minutes. Ping.", "en");
  if (elapsed === 5400 && canSpeak()) speakText("One hour thirty. Ping.", "en");
  if (elapsed === 7200 && canSpeak()) speakText("Two hours reached. Warning.", "en");

  updateMetrics();
}

function backgroundTick() {
  if (!workout.running) return;
  renderElapsedIntoUI();
  subtimerEl.textContent = "Running in background…";
  updateMetrics();
}

function skipExercise() {
  if (!workout.running || !workout.ex) return;

  try { speechSynthesis.cancel(); } catch {}

  if (introTimer) {
    clearTimeout(introTimer);
    introTimer = null;
  }

  skipMuteUntil = Date.now() + SKIP_SILENCE_MS;
  updateMetrics();
  nextExercise();
}

async function stopWorkout() {
  if (!workout.running) return;

  const realSecs = getElapsedSecs();
  const travelForHistory = activeTravelName;
  workout.running = false;

  sportSel.value = workout.sportMode;
  if (!sportSel.value) sportSel.value = "random";
  populateExerciseOptions(workout.exerciseMode);

  if (workout.tickId) clearInterval(workout.tickId);
  workout.tickId = null;

  try { speechSynthesis.cancel(); } catch {}

  if (introTimer) {
    clearTimeout(introTimer);
    introTimer = null;
  }

  stopBtn.disabled = true;
  playBtn.disabled = true;
  skipBtn.disabled = true;

  finishTravelTrackingInBackground(travelForHistory);

  const [fullDay] = await Promise.all([
    saveSession(realSecs, travelForHistory),
    clearRuntime(),
    releaseScreenWakeLock()
  ]);

  const reference = await syncMeasurementInputs();
  workout.referenceWeight = reference.weight;
  workout.referenceHeight = reference.height;
  setWorkoutSelectorsLocked(false);

  await updateWeeklyChip();

  const hist = await getThisWeekHistory();
  hist.sort((a, b) => Number(a.date) - Number(b.date));

  if (hist.length >= 2) {
    const prev = hist[hist.length - 2];
    const diff = realSecs - Number(prev.duration || 0);
    const sign = diff >= 0 ? "+" : "–";

    lastPerfEl.textContent = `Last: ${formatMMSS(Number(prev.duration || 0))} • ` +
      `Today: ${formatMMSS(realSecs)} (${sign}${formatMMSS(Math.abs(diff))})`;
  } else {
    lastPerfEl.textContent = `Today: ${formatMMSS(realSecs)}`;
  }

  if (ENFORCE_WEEKLY_LIMIT) {
    statusEl.textContent = fullDay
      ? "Full day logged. Hydrate and recover."
      : `Session logged (under ${MIN_FULL_DAY / 60} min).`;
  } else {
    statusEl.textContent = fullDay ? "Full day logged!" : "Session logged!";
  }

  workout.sessionSecs = realSecs;
  renderElapsedIntoUI();
  updateMetrics();

  if (historyModal.getAttribute("aria-hidden") === "false") {
    await openHistory();
  }
}

/* ---------- HISTORY STORAGE ---------- */
async function getHistoryAll() {
  return new Promise((resolve) => {
    const tx = db.transaction("history", "readonly");
    const req = tx.objectStore("history").getAll();
    req.onsuccess = () => resolve(req.result || []);
    req.onerror = () => resolve([]);
  });
}

async function updateHistoryRecord(id, patch) {
  return new Promise((resolve) => {
    const tx = db.transaction("history", "readwrite");
    const store = tx.objectStore("history");
    const g = store.get(id);

    g.onsuccess = () => {
      const row = g.result;
      if (!row) {
        resolve(false);
        return;
      }
      store.put({ ...row, ...patch });
    };

    g.onerror = () => resolve(false);
    tx.oncomplete = () => resolve(true);
  });
}

async function recomputeFullDayForEndTs(endTs) {
  const d = new Date(Number(endTs));
  const start = new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  const end = start + 24 * 60 * 60 * 1000;
  const all = await getHistoryAll();
  const dayItems = all.filter((r) => Number(r.date) >= start && Number(r.date) < end);
  const dayTotal = dayItems.reduce((sum, r) => sum + Number(r.duration || 0), 0);
  const fullDayFlag = dayTotal >= MIN_FULL_DAY - 1;

  await new Promise((resolve) => {
    const tx = db.transaction("history", "readwrite");
    const store = tx.objectStore("history");

    dayItems.forEach((r) => {
      store.put({ ...r, fullDay: fullDayFlag });
    });

    tx.oncomplete = () => resolve(true);
    tx.onerror = () => resolve(true);
  });
}

/* ---------- EDIT HISTORY ---------- */
async function editHistoryDurationById(id) {
  const all = await getHistoryAll();
  const it = all.find((x) => String(x.id) === String(id));
  if (!it) return;

  const currentMin = Math.max(15, Math.min(240,
    Math.round((Number(it.duration || 0) / 60) / 15) * 15 || 15
  ));

  const raw = prompt("Duration (minutes) — 15 to 240, step 15", String(currentMin));
  if (raw == null) return;

  const m = Number(raw);
  if (!Number.isFinite(m)) return;

  const snapped = Math.round(m / 15) * 15;
  const clamped = Math.max(15, Math.min(240, snapped));
  const newSec = clamped * 60;
  const oldEnd = Number(it.date);
  const oldSec = Number(it.duration || 0);
  const newEnd = oldEnd - ((oldSec - newSec) * 1000);

  const ok = await updateHistoryRecord(it.id, { duration: newSec, date: newEnd });
  if (!ok) return;

  await recomputeFullDayForEndTs(oldEnd);
  await recomputeFullDayForEndTs(newEnd);
  await updateWeeklyChip();
  await openHistory();
}

/* ---------- HISTORY POPUP ---------- */
async function openHistory() {
  historyModal.classList.remove("hidden");
  historyModal.style.display = "grid";
  historyModal.setAttribute("aria-hidden", "false");
  document.body.classList.add("modal-open");

  historyList.innerHTML = `
    <div class="hist-item"><div>Loading history…</div></div>
  `;

  const headerMetrics = $("#historyHeaderMetrics");
  if (headerMetrics) headerMetrics.hidden = true;

  const [items, travelStates] = await Promise.all([
    getHistoryAll(),
    readTravelStates()
  ]);

  items.sort((a, b) => Number(b.date) - Number(a.date));
  updateHistoryBmi(items);
  trainingHistoryChart.setRows(items);

  const previousWeights = new Map();
  let previousWeight = 0;

  const measurementItems = [...items].sort(
    (a, b) => (getRecordMeasurementDate(a) || 0) -
      (getRecordMeasurementDate(b) || 0)
  );

  for (const item of measurementItems) {
    const weight = normalizeMeasurement(item.weight);
    if (!weight) continue;

    previousWeights.set(
      item.id, previousWeight || normalizeMeasurement(item.previousWeight)
    );
    previousWeight = weight;
  }

  if (!items.length) {
    historyList.innerHTML = `<div class="hist-item"><div>No sessions yet.</div></div>`;
    return;
  }

  let html = "";
  let lastDay = null;

  for (const it of items) {
    const d = new Date(Number(it.date));
    const dayKey = d.toLocaleDateString(undefined, {
      year: "numeric", month: "short", day: "numeric"
    });

    if (dayKey !== lastDay) {
      html += `<div class="hist-day-sep"><strong>${escapeHtml(dayKey)}</strong></div>`;
      lastDay = dayKey;
    }

    const travelStatus = it.travelName
      ? travelStates.get(String(it.travelName))?.status || "pending"
      : "unavailable";

    html += renderHistItem(it, travelStatus, previousWeights.get(it.id));
  }

  historyList.innerHTML = html;

  historyList.querySelectorAll(".hist-item[data-id]").forEach((el) => {
    el.addEventListener("click", (ev) => {
      if (ev.target.closest(".travel-view-btn")) return;
      ev.stopPropagation();
      editHistoryDurationById(el.getAttribute("data-id"));
    });
  });

  historyList.querySelectorAll(".travel-view-btn:not([disabled])").forEach((button) => {
    button.addEventListener("click", (ev) => {
      ev.preventDefault();
      ev.stopPropagation();
      const travelName = button.getAttribute("data-travel-name");
      if (travelName) openTravelViewer(travelName);
    });
  });
}

function renderHistItem(it, travelStatus, previousWeight = 0) {
  const d = new Date(Number(it.date));
  const when = d.toLocaleString();
  const dur = formatMMSS(Number(it.duration || 0));

  const badge = it.fullDay
    ? `<span class="badge green">🥇Full day</span>`
    : `<span class="badge gray">Partial</span>`;

  const sportInitial = it.sport ? ([...it.sport][0] || "").toUpperCase() : "";
  const travelName = String(it.travelName || "");

  const travelButton = travelStatus === "available"
    ? `<button type="button" class="chip travel-view-btn"
         data-travel-name="${escapeHtmlAttribute(travelName)}"
         aria-label="View travel">View travel</button>`
    : it.travelName
      ? `<button type="button" class="chip travel-view-btn"
           aria-label="Travel pending" disabled>Travel pending</button>`
      : `<button type="button" class="chip travel-view-btn"
           aria-label="Travel unavailable" disabled>View travel</button>`;

  return `
    <div class="hist-item" data-id="${escapeHtmlAttribute(String(it.id))}"
         style="cursor:pointer">
      <div class="hist-left">
        <strong>${escapeHtml(when)}</strong>
        <span>Duration: ${escapeHtml(dur)}
          ${sportInitial ? ` • ${escapeHtml(sportInitial)}` : ""}
        </span>
        ${travelButton}
      </div>
      <div class="hery-hist-right">
        ${renderHistoryWeight(it.weight, previousWeight)}
        ${badge}
      </div>
    </div>
  `;
}

function closeHistoryModal() {
  historyModal.classList.add("hidden");
  historyModal.style.display = "none";
  historyModal.setAttribute("aria-hidden", "true");

  if (!isAnyModalOpen()) document.body.classList.remove("modal-open");
}

/* ---------- TRAVEL VIEWER ---------- */
async function openTravelViewer(name) {
  if (!name) return;

  const currentViewerRunId = ++travelViewerRunId;
  destroyTravelViewerFrame();
  installTravelViewerControls();

  travelViewerTitle.textContent = name;
  travelViewerTitle.title = name;
  travelViewerModal.classList.remove("hidden");
  travelViewerModal.style.display = "grid";
  travelViewerModal.setAttribute("aria-hidden", "false");
  document.body.classList.add("modal-open");

  closeTravelViewer.disabled = false;
  closeTravelViewer.focus({ preventScroll: true });

  let lastError = null;

  for (let attempt = 1; attempt <= TRAVEL_MAX_ATTEMPTS; attempt += 1) {
    if (currentViewerRunId !== travelViewerRunId ||
        travelViewerModal.getAttribute("aria-hidden") === "true") return;

    destroyTravelViewerFrame();
    travelViewerContainer.innerHTML = `
      <div class="hist-item">
        <div>Loading travel… (${attempt}/${TRAVEL_MAX_ATTEMPTS})</div>
      </div>
    `;

    const frame = document.createElement("iframe");
    frame.src = TRAVEL_URL;
    frame.title = `Travel: ${name}`;
    frame.allow = "geolocation";

    Object.assign(frame.style, {
      display: "block",
      width: "100%",
      height: "100%",
      minHeight: "0",
      border: "0",
      position: "relative",
      zIndex: "1"
    });

    frame.addEventListener("load", () => {
      frame.dataset.loaded = "1";
    });

    travelViewerContainer.innerHTML = "";
    travelViewerContainer.appendChild(frame);
    travelViewerFrame = frame;

    try {
      await sendTravelCommand(frame, "openTravel", { name });

      if (currentViewerRunId !== travelViewerRunId ||
          travelViewerModal.getAttribute("aria-hidden") === "true") return;

      await writeTravelState(name, "available");
      return;
    } catch (err) {
      if (currentViewerRunId !== travelViewerRunId ||
          travelViewerModal.getAttribute("aria-hidden") === "true") return;

      lastError = err;
      destroyTravelViewerFrame();

      if (attempt < TRAVEL_MAX_ATTEMPTS) {
        travelViewerContainer.innerHTML = `
          <div class="hist-item">
            <div>Travel unavailable. Retrying in ${TRAVEL_RETRY_DELAY_MS / 1000}s…</div>
          </div>
        `;
        await wait(TRAVEL_RETRY_DELAY_MS);
      }
    }
  }

  if (currentViewerRunId !== travelViewerRunId ||
      travelViewerModal.getAttribute("aria-hidden") === "true") return;

  await writeTravelState(name, "pending", lastError?.message || lastError);

  if (currentViewerRunId !== travelViewerRunId ||
      travelViewerModal.getAttribute("aria-hidden") === "true") return;

  travelViewerContainer.innerHTML = `
    <div class="hist-item"><div>Travel unavailable. Close and retry.</div></div>
  `;
  console.error("Unable to open travel:", lastError);
}

function destroyTravelViewerFrame() {
  if (!travelViewerFrame) {
    travelViewerContainer.innerHTML = "";
    return;
  }

  const frame = travelViewerFrame;
  travelViewerFrame = null;
  rejectTravelRequestsForFrame(frame);
  try { frame.remove(); } catch {}

  travelViewerContainer.innerHTML = "";
}

function closeTravelViewerModal() {
  travelViewerRunId++;

  travelViewerModal.classList.add("hidden");
  travelViewerModal.style.display = "none";
  travelViewerModal.setAttribute("aria-hidden", "true");

  destroyTravelViewerFrame();

  if (historyModal.getAttribute("aria-hidden") === "false") {
    closeHistory.focus({ preventScroll: true });
  }

  if (!isAnyModalOpen()) document.body.classList.remove("modal-open");
}

function isAnyModalOpen() {
  return historyModal?.style.display !== "none" ||
    travelViewerModal?.style.display !== "none";
}

/* ---------- HTML ESCAPING ---------- */
function escapeHtml(value) {
  return String(value).replace(/[&<>"']/g, (char) => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    '"': "&quot;",
    "'": "&#039;"
  })[char]);
}

function escapeHtmlAttribute(value) {
  return escapeHtml(value);
}

/* ---------- WAKE LOCK ---------- */
async function requestScreenWakeLock() {
  try {
    if ("wakeLock" in navigator) {
      wakeLock = await navigator.wakeLock.request("screen");
      wakeLock.addEventListener?.("release", () => {});
    }
  } catch {}
}

async function releaseScreenWakeLock() {
  try { await wakeLock?.release(); } catch {}
  wakeLock = null;
}

async function onVisibilityChange() {
  if (document.hidden) {
    try { speechSynthesis.cancel(); } catch {}
    return;
  }

  if (!workout.running) return;

  renderElapsedIntoUI();
  updateMetrics();
  await requestScreenWakeLock();

  if (!introTimer && workout.ex) {
    scheduleIntroForCurrentExercise(langModeSel.value || "random");
  }
}

/* ---------- TRAININGS FALLBACK ---------- */
const TRAININGS_FALLBACK = {
  commonPhrases: {
    start: {
      en: ["Start!", "Go!"],
      fr: ["Commence!", "C'est parti!"],
      es: ["¡Empieza!", "¡Vamos!"],
      zh: ["开始!", "出发!"],
      ja: ["開始!", "行こう!"],
      ru: ["Начинай!", "Вперед!"],
      mg: ["Atombohy!", "Andao!"]
    },
    encourage: {
      en: ["Keep going!", "Stay strong!"],
      fr: ["Continue!", "Tiens bon!"],
      es: ["¡Sigue!", "¡Fuerza!"],
      zh: ["坚持!", "加油!"],
      ja: ["続けて!", "頑張れ!"],
      ru: ["Продолжай!", "Держись!"],
      mg: ["Tohizo!", "Mahereza!"]
    },
    stop: {
      en: ["Stop!", "Rest!"],
      fr: ["Stop!", "Repos!"],
      es: ["¡Para!", "¡Descansa!"],
      zh: ["停!", "休息!"],
      ja: ["止めて!", "休息!"],
      ru: ["Стоп!", "Отдых!"],
      mg: ["Ajanony!", "Mialà sasatra!"]
    }
  },

  sports: {
    boxing: {
      exercises: [{
        name: "Jab–Cross Flow",
        duration: 90, reps: 4, pause: 20,
        explanation: {
          en: "Left jab then right cross. Guard up, pivot rear foot.",
          fr: "Direct gauche puis croisé droit. Garde haute, pivote.",
          es: "Jab izq y cruzado der. Guarda alta.",
          zh: "左刺拳接右直拳，保持防守，后脚转体。",
          ja: "左ジャブ→右クロス。ガード高く、後足でピボット。",
          ru: "Левый джеб – правый кросс. Держи защиту, разворот стопы.",
          mg: "Jab havia avy eo cross havanana. Tazomy ambony ny fiarovana ary ahodino ny tongotra aoriana."
        }
      }]
    },

    judo: {
      exercises: [{
        name: "Uchi-komi (entries)",
        duration: 180, reps: 5, pause: 20,
        explanation: {
          en: "Repeat entries: kuzushi then tsukuri. Sleeve–lapel grips.",
          fr: "Entrées: kuzushi puis tsukuri. Manche–revers.",
          es: "Entradas: kuzushi y tsukuri. Manga–solapa.",
          zh: "先崩再入身；抓袖抓领。",
          ja: "崩してから作りへ。袖・襟取り。",
          ru: "Кузуси, затем цукури. Рукав-отворот.",
          mg: "Avereno ny fidirana: kuzushi avy eo tsukuri. Tazomy ny tanany sy ny vozon'akanjo."
        }
      }]
    },

    wushu: {
      exercises: [{
        name: "Ma Bu (horse stance)",
        duration: 180, reps: 3, pause: 20,
        explanation: {
          en: "Low stance, knees out, back straight.",
          fr: "Posture basse, genoux ouverts, dos droit.",
          es: "Postura baja, rodillas hacia fuera.",
          zh: "马步下沉，膝外撑，背直。",
          ja: "馬歩を低く、膝を外へ。",
          ru: "Ма бу низко, колени наружу.",
          mg: "Mijanòna ambany, avoahy ny lohalika ary mahitsio ny lamosina."
        }
      }]
    },

    pushups: {
      exercises: [{
        name: "Standard push-ups",
        duration: 60, reps: 4, pause: 15,
        explanation: {
          en: "Body straight, chest close to floor, lockout.",
          fr: "Corps gainé, poitrine proche du sol, extension.",
          es: "Cuerpo alineado, extensión completa.",
          zh: "身体成一直线，完全伸直。",
          ja: "体を一直線に、肘を伸ばす。",
          ru: "Корпус прямой, полная фиксация.",
          mg: "Mahitsy ny vatana, manakaiky ny tany ny tratra ary ahitsio tanteraka ny sandry."
        }
      }]
    },

    abs: {
      exercises: [{
        name: "Plank hold",
        duration: 90, reps: 3, pause: 20,
        explanation: {
          en: "Elbows under shoulders, core tight, back flat.",
          fr: "Coudes sous épaules, gainage serré, dos plat.",
          es: "Codos bajo hombros, core firme.",
          zh: "肘在肩下，核心收紧，背平直。",
          ja: "肘を肩の真下に、体幹を締める。",
          ru: "Локти под плечами, корпус в тонусе.",
          mg: "Ataovy eo ambanin'ny soroka ny kiho, henjana ny kibo ary mahitsy ny lamosina."
        }
      }]
    },

    bike: {
      exercises: [{
        name: "Endurance ride",
        duration: 1800, reps: 1, pause: 0,
        explanation: {
          en: "Steady cadence ~90 RPM, moderate resistance.",
          fr: "Cadence régulière ~90 RPM, résistance modérée.",
          es: "Cadencia estable ~90 RPM.",
          zh: "踏频约90，中等阻力稳骑。",
          ja: "約90RPMで安定、適度な負荷。",
          ru: "Каденс ~90, среднее сопротивление.",
          mg: "Tazomy ho eo amin'ny 90 RPM ny fihodinana ary ampiasao fanoherana antonony."
        }
      }]
    }
  }
};

/* ---------- TRAINING HISTORY CHART ---------- */
const trainingHistoryChart = (() => {
  const title = historyModal.querySelector(".modal-title");

  const button = document.createElement("button");
  button.type = "button";
  button.className = "chip";
  button.textContent = "Show chart";
  button.setAttribute("aria-expanded", "false");
  button.setAttribute("aria-controls", "trainingChart");
  title.after(button);

  const chart = document.createElement("div");
  chart.id = "trainingChart";
  chart.className = "modal-body";
  chart.hidden = true;
  chart.innerHTML = `
    <p class="tc-note" role="status"></p>
    <div class="tc-scroll" tabindex="0" role="region"
         aria-label="Training dates, newest first">
      <div class="tc-pages"></div>
      <button type="button" class="chip tc-more" hidden>Older sessions</button>
    </div>
  `;
  historyList.after(chart);

  const style = document.createElement("style");
  style.textContent = `
    #trainingChart[hidden],
    #historyList[hidden],
    #trainingChart [hidden] {
      display:none;
    }

    #trainingChart .tc-note {
      margin:0 0 10px;
      color:var(--muted);
      font-size:12px;
    }

    #trainingChart .tc-scroll {
      display:flex;
      align-items:flex-start;
      gap:12px;
      max-width:100%;
      overflow-x:auto;
      overscroll-behavior-x:contain;
      padding-bottom:8px;
    }

    #trainingChart .tc-pages,
    #trainingChart .tc-days {
      display:flex;
      gap:8px;
    }

    #trainingChart .tc-page {
      flex:none;
      padding:0 8px;
      border-left:1px solid var(--stroke);
    }

    #trainingChart .tc-heading {
      margin:0 0 8px;
      color:var(--muted);
      font-size:12px;
    }

    #trainingChart .tc-day {
      width:102px;
      text-align:center;
      font-size:12px;
      font-variant-numeric:tabular-nums;
    }

    #trainingChart .tc-plot {
      height:180px;
      position:relative;
      background:#0c1320;
      border-bottom:1px solid var(--muted);
      margin-bottom:5px;
    }

    #trainingChart .tc-stack {
      position:absolute;
      inset:auto 10% 0;
      display:flex;
      flex-direction:column;
    }

    #trainingChart .tc-block {
      flex-basis:0;
      min-height:0;
      overflow:hidden;
      display:grid;
      place-items:center;
      white-space:nowrap;
      color:#101722;
      font-weight:700;
    }

    #trainingChart .tc-min {
      position:absolute;
      left:0;
      right:0;
      border-top:1px dashed var(--muted);
      pointer-events:none;
    }

    #trainingChart .tc-key {
      margin:4px 0;
      padding:0;
      list-style:none;
      text-align:left;
    }

    #trainingChart .tc-key li {
      border-left:4px solid;
      padding-left:4px;
      margin:2px 0;
    }

    #trainingChart .tc-more {
      flex:none;
      cursor:pointer;
    }

    #historyModal button[aria-controls="trainingChart"] {
      cursor:pointer;
    }

    @media (max-width:480px) {
      #historyModal .modal-head { flex-wrap:wrap; }
      #historyModal button[aria-controls="trainingChart"] { order:1; }
    }
  `;
  document.head.append(style);

  const rail = chart.querySelector(".tc-scroll");
  const pages = chart.querySelector(".tc-pages");
  const more = chart.querySelector(".tc-more");
  const note = chart.querySelector(".tc-note");

  const dates = new Intl.DateTimeFormat(undefined, {
    day: "numeric",
    month: "short",
    year: "numeric"
  });

  // Preserve entire emoji such as 🏃🏽‍♀️ when grapheme segmentation is available.
  const emoji = typeof Intl.Segmenter === "function"
    ? new Intl.Segmenter(undefined, { granularity: "grapheme" })
    : null;

  const colors = ["#6ee7a2", "#88baff", "#ffc27d", "#d9a8ff", "#76dfdf"];
  let rows = null;
  let next = 0;

  function node(tag, className, text) {
    const el = document.createElement(tag);
    el.className = className;
    if (text !== undefined) el.textContent = text;
    return el;
  }

  function skipEmpty() {
    while (next < rows.length) {
      const row = rows[next];
      const seconds = Number(row.duration);
      const timestamp = new Date(Number(row.date)).getTime();

      if (row.date != null && Number.isFinite(timestamp) &&
          Number.isFinite(seconds) && seconds > 0) {
        break;
      }

      next++;
    }
  }

  function dayOf(stamp) {
    const d = new Date(Number(stamp));
    return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  }

  function renderDay(day, min, max) {
    const column = node("div", "tc-day");
    const plot = node("div", "tc-plot");
    const stack = node("div", "tc-stack");
    const line = node("div", "tc-min");
    const key = node("ul", "tc-key");

    stack.setAttribute("aria-hidden", "true");
    stack.style.height = (100 * day.total / max) + "%";
    line.style.bottom = (100 * min / max) + "%";

    day.sessions.forEach((row, i) => {
      const name = String(row.exerciseTitle || row.sport || "•").trim() || "•";
      const first = emoji
        ? emoji.segment(name)[Symbol.iterator]().next().value.segment
        : Array.from(name)[0];

      const seconds = Number(row.duration);
      const duration = formatMMSS(seconds);
      const label = first + " " + duration;
      const color = colors[i % colors.length];

      const block = node("div", "tc-block");
      block.style.flexGrow = String(seconds);
      block.style.backgroundColor = color;
      block.title = name + " · " + duration;

      // Preserve proportional height even for a session lasting just seconds.
      if (180 * seconds / max >= 18) block.textContent = label;
      stack.append(block);

      const entry = node("li", "", label);
      entry.style.borderColor = color;
      entry.title = block.title;
      entry.setAttribute("aria-label", block.title);
      key.append(entry);
    });

    plot.append(stack, line);
    column.append(
      plot,
      node("strong", "", dates.format(day.date)),
      node("div", "", formatMMSS(day.total)),
      key
    );

    return column;
  }

  function loadPage(jump = false) {
    if (!rows) {
      note.textContent = "Loading history…";
      return;
    }

    skipEmpty();

    if (next === rows.length) {
      more.hidden = true;
      if (!pages.childElementCount) note.textContent = "No recorded exercise time yet.";
      return;
    }

    // Start at the most recent remaining session, even after months of inactivity.
    const newest = new Date(dayOf(rows[next].date));
    const start = new Date(newest.getFullYear(), newest.getMonth() - 3, 1);
    const monthEnd = new Date(start.getFullYear(), start.getMonth() + 1, 0).getDate();
    start.setDate(Math.min(newest.getDate(), monthEnd) + 1);

    const days = new Map();

    while (next < rows.length && Number(rows[next].date) >= start.getTime()) {
      const row = rows[next++];
      const date = dayOf(row.date);

      if (!days.has(date)) {
        days.set(date, { date, total: 0, sessions: [] });
      }

      const day = days.get(date);
      day.total += Number(row.duration);
      day.sessions.push(row);
      skipEmpty();
    }

    const totals = Array.from(days.values(), day => day.total);
    const min = Math.min(...totals);
    const max = Math.max(...totals);
    const page = node("section", "tc-page");
    const columns = node("div", "tc-days");

    for (const day of days.values()) {
      columns.append(renderDay(day, min, max));
    }

    page.append(
      node("div", "tc-heading",
        dates.format(start) + " – " + dates.format(newest) +
        " · Min " + formatMMSS(min) + " · Max " + formatMMSS(max)),
      columns
    );

    pages.append(page);
    more.hidden = next === rows.length;
    note.textContent = "Newest first · mm:ss · Dashed line = minimum daily total";

    if (jump) {
      rail.scrollLeft += page.getBoundingClientRect().left -
        rail.getBoundingClientRect().left;
    }
  }

  button.addEventListener("click", () => {
    const open = chart.hidden;

    chart.hidden = !open;
    historyList.hidden = open;
    button.textContent = open ? "Show list" : "Show chart";
    button.setAttribute("aria-expanded", String(open));

    if (open && !pages.childElementCount) loadPage();
  });

  rail.addEventListener("scroll", () => {
    const remaining = rail.scrollWidth - rail.clientWidth - rail.scrollLeft;

    if (!chart.hidden && !more.hidden && rail.scrollLeft > 0 && remaining <= 48) {
      loadPage();
    }
  }, { passive: true });

  // A sparse window may fit on screen without a scrollbar.
  more.addEventListener("click", () => loadPage(true));

  return {
    setRows(items) {
      rows = items;
      next = 0;
      pages.replaceChildren();
      rail.scrollLeft = 0;
      more.hidden = true;

      if (!chart.hidden) loadPage();
    }
  };
})();
