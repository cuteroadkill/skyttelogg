// =================================================================
// Skyttelogg — app.js
// Google Identity Services (inloggning) + Sheets API (databas)
// + Google Picker (välja befintligt ark, krävs med drive.file-scopet)
// =================================================================

// ---------- Version och kanal ----------
// ÅÅ.M.N: år, månad och löpnummer inom månaden. Räknas upp vid varje
// leverans, även rättningar. Samma nummer i alpha och beta: uppflyttning
// till den publicerade appen görs utan att ändra någon fil.
// Den publicerade appen märks som beta så länge den utvecklas. Sätts till
// false när appen anses färdig.
const PUBLIC_BETA = true;
// alpha = testkanalen i mappen alpha/, beta = den publicerade appen.
const APP_CHANNEL = /\/alpha\//.test(location.pathname) ? "alpha" : (PUBLIC_BETA ? "beta" : "");

// Så som versionen visas, t.ex. "26.9.2 · beta".
const VERSION_LABEL = APP_VERSION + (APP_CHANNEL ? " · " + APP_CHANNEL : "");

function renderVersion() {
  if (APP_CHANNEL) {
    document.querySelectorAll("#channelTag, .start-tag").forEach(tag => {
      tag.textContent = APP_CHANNEL.toUpperCase();
      tag.classList.add("channel-tag--" + APP_CHANNEL);
      tag.classList.remove("hidden");
    });
  }
  document.getElementById("appVersion").textContent = VERSION_LABEL;
}

async function copyVersion() {
  try {
    await navigator.clipboard.writeText(VERSION_LABEL);
    showToast("Version kopierad: " + VERSION_LABEL, false);
  } catch (e) {
    showToast("Version: " + VERSION_LABEL, false);
  }
}

// Länkar direkt till rätt formulär på GitHub med versionen ifylld. Fältets
// id i mallen ("version") används som parameter i adressen.
function issueFormUrl(template) {
  const base = String(CONFIG.ISSUES_URL || "").replace(/\/new(\/choose)?\/?$/, "");
  return `${base}/new?template=${encodeURIComponent(template)}&version=${encodeURIComponent(VERSION_LABEL)}`;
}

// Standardvapen när fliken "Vapen" skapas. Därefter hanteras listan under
// Meny → Vapen.
const DEFAULT_WEAPONS = [
  "Vapengrupp C (.22 LR)",
  "Vapengrupp A (9mm)",
  "Vapengrupp R (Revolver)",
  "Gevär"
];
let weaponsList = [];
let weaponsRowCount = 0; // antal rader i Vapen-fliken senast vi läste/skrev

// Förinställda accentfärger, plus valfri egen färg. Temat påverkar bara
// accenten, aldrig bakgrund, ytor eller text. Mörk text på accentfärgen ska
// klara kontrastkravet 4,5:1.
const THEMES = [
  { id: "brass",  name: "Mässing", hex: "#C4915E", dim: "#8A6740", rgb: "196, 145, 94" },
  { id: "steel",  name: "Stål",    hex: "#6B9BC3", dim: "#4A6D8C", rgb: "107, 155, 195" },
  { id: "forest", name: "Skog",    hex: "#7FA65C", dim: "#5A7A3F", rgb: "127, 166, 92" },
  { id: "wine",   name: "Vinröd",  hex: "#C46E7F", dim: "#7A4550", rgb: "196, 110, 127" }
];

// Prefixet msf_ är kvar från appens tidigare namn. Nycklarna får inte döpas
// om: befintliga installationer skulle då tappa sitt ark, tema och sin kö.
const THEME_KEY = "msf_theme";
const LOCAL_SHEET_KEY = "msf_spreadsheet_id";
const QUEUE_KEY = "msf_pending_queue";
const OFFLINE_KEY = "skyttelogg_offline"; // vapenlista m.m. så att formuläret fungerar utan nät
const SUN_KEY = "skyttelogg_sunmode"; // "black" eller "light", saknas när solläget är av
const LOCATION_KEY = "skyttelogg_location";
const SESSION_KEY = "skyttelogg_session";  // sparad inloggning, högst en timme
const KNOWN_KEY = "skyttelogg_known";      // inloggad förut på enheten, ej utloggad
const NEWS_SEEN_KEY = "skyttelogg_news_seen"; // senaste version vars nyheter visats
const UNIT_PREF_KEY = "skyttelogg_units";      // senast använd enhet per vapennamn
const INSTALL_HINT_KEY = "skyttelogg_install_hint"; // installationskortet dolt till (ms)

let currentThemeId = "brass";

const DEFAULT_LOCATION = "Skjutbana";
const SPREADSHEET_FILE_NAME = "Skyttelogg";
const LOG_TAB_NAME = "Loggbok";
const WEAPONS_TAB_NAME = "Vapen";
const STATS_TAB_NAME = "Statistik";
const DEFAULT_BOX_SIZE = 50;     // skott per ask när inget annat angetts
const MAX_BOX_SIZE = 1000;
const HEADER_ROW = ["Datum", "Aktivitet", "Vapengrupp/Typ", "Antal skott", "Plats/Förening", "Notering"];
// Kolumn G och H, efter A–F. Används bara för tävlingspass och skrivs bara
// när arket inte redan har annat innehåll där (se ensureResultColumns).
const RESULT_HEADERS = ["Resultat", "Medalj"];
const MEDALS = ["Guld", "Silver", "Brons"];
const MEDAL_CLASS = { Guld: "gold", Silver: "silver", Brons: "bronze" };
// jsPDF 4.2.1, oförändrad från npm. Ligger i repot så att ingen tredje part kan
// köra kod i appen.
const JSPDF_URL = "jspdf.umd.min.js";
const GSI_URL = "https://accounts.google.com/gsi/client";
const GAPI_URL = "https://apis.google.com/js/api.js";

const MONTH_NAMES = ["januari", "februari", "mars", "april", "maj", "juni", "juli",
  "augusti", "september", "oktober", "november", "december"];
const WEEKDAY_NAMES = ["söndag", "måndag", "tisdag", "onsdag", "torsdag", "fredag", "lördag"];

// ---------- Anonym händelseräkning (GoatCounter) ----------
// Skickar bara händelsens namn, aldrig persondata. Är skriptet blockerat
// eller inte laddat görs ingenting.
function trackEvent(name) {
  try {
    if (window.goatcounter && window.goatcounter.count) {
      window.goatcounter.count({ path: name, event: true });
    }
  } catch (e) { /* ignoreras */ }
}

let accessToken = null;
let tokenExpiresAt = 0;
let tokenClient = null;
let spreadsheetId = null;      // från config.js, sparat på enheten, valt eller nyskapat
let spreadsheetTitle = "";     // arkets filnamn, visas under Meny → Ark
let sheetTitle = null;         // loggflikens namn, hämtas vid anslutning
let sheetGridId = null;        // numeriskt sheetId, används för sortering/radering
let weaponsSheetGridId = null; // numeriskt sheetId för "Vapen"-fliken
let appReady = false;          // true när ett ark är anslutet och laddat
let formReady = false;         // true när det går att logga, även utan kontakt med arket
let connecting = false;        // true medan connectSheet provar ett (nytt) ark
let sheetProblem = null;       // null, "unreachable" (403/404) eller "trashed"
let statsSheetGridId = null;   // numeriskt sheetId för "Statistik", null = saknas
let protectedKeys = new Set(); // beskrivningar på befintliga skydd i arket
let resultColumnsFree = false; // true när G/H är appens (tomma eller med appens rubriker)
let currentMode = "training";
let currentView = "log";

// ---------- Hjälpfunktioner ----------
function isHexColor(s) {
  return typeof s === "string" && /^#[0-9a-f]{6}$/i.test(s);
}

// A1-notation med citerat fliknamn - fungerar även för flikar med
// mellanslag eller specialtecken (t.ex. äldre ark med "Blad 1").
function a1(tab, range) {
  return encodeURIComponent(`'${String(tab).replace(/'/g, "''")}'!${range}`);
}

// Text som börjar med = + - @ tolkas annars som en formel av Google Sheets
// (t.ex. noteringen "-5 i sidvind" blir #ERROR!). Ett inledande ' tvingar
// fram ren text och syns inte i cellen.
function safeText(v) {
  const s = v === undefined || v === null ? "" : String(v);
  return /^[=+\-@]/.test(s) ? "'" + s : s;
}
function sanitizeRow(row) {
  return row.map((cell, i) => (i === 0 ? cell : safeText(cell)));
}

function localIsoDate(d) {
  const tzOffset = d.getTimezoneOffset() * 60000;
  return new Date(d - tzOffset).toISOString().slice(0, 10);
}
function todayLocalStr() {
  return localIsoDate(new Date());
}

// Läser datum som rådata (serienummer) istället för arkets formaterade text,
// så appen fungerar oavsett vilket språk/land arket är inställt på.
function cellToIsoDate(v) {
  if (typeof v === "number" && isFinite(v)) {
    // 25569 = antal dagar mellan 1899-12-30 (Sheets epok) och 1970-01-01
    return new Date(Math.round((Math.floor(v) - 25569) * 86400000)).toISOString().slice(0, 10);
  }
  return v === undefined || v === null ? "" : String(v).trim();
}
// A–F plus resultat (G) och medalj (H). Raderna läses alltid i hela bredden
// A–H, så att jämförelser före redigering och radering gäller hela passet.
function normalizeRow(row) {
  const out = [];
  for (let i = 0; i < 8; i++) {
    const v = row[i];
    if (i === 0) out.push(cellToIsoDate(v));
    else out.push(v === undefined || v === null ? "" : String(v));
  }
  return out;
}
function sameRow(a, b) {
  const norm = r => normalizeRow(r || []).map(s => s.trim());
  return JSON.stringify(norm(a)) === JSON.stringify(norm(b));
}

// Träning / Tävling / allt annat (även fritext efter redigering).
function activityType(activity) {
  const a = String(activity || "").trim();
  if (a === "Träning") return "training";
  if (a === "Tävling") return "competition";
  return "other";
}

function normalizeMedal(v) {
  const s = String(v || "").trim().toLowerCase();
  return MEDALS.find(m => m.toLowerCase() === s) || "";
}

// Resultat och medalj för en rad. Tomt för allt som inte är tävling, och
// när G/H i arket används till annat.
function rowResult(row) {
  if (!resultColumnsFree || activityType(row[1]) !== "competition") return { result: "", medal: "" };
  return { result: String(row[6] || "").trim(), medal: normalizeMedal(row[7]) };
}

// Inledande ' gör resultatet till text, så att t.ex. "47/50" inte tolkas
// som ett datum. Tecknet syns inte i cellen och kommer inte med vid läsning.
function resultCell(text) {
  const s = String(text || "").trim();
  return s ? "'" + s : "";
}

function medalLine(result, medal) {
  return [medal, result].filter(Boolean).join(" · ");
}

// Laddar ett skript en gång, vid behov (jsPDF, Google Picker).
const scriptPromises = {};
function loadScriptOnce(src) {
  if (!scriptPromises[src]) {
    scriptPromises[src] = new Promise((resolve, reject) => {
      const s = document.createElement("script");
      s.src = src;
      s.async = true;
      s.onload = resolve;
      s.onerror = () => {
        delete scriptPromises[src];
        s.remove();
        reject(new Error("Kunde inte ladda " + src));
      };
      document.head.appendChild(s);
    });
  }
  return scriptPromises[src];
}

// ---------- Start ----------
// DOMContentLoaded, inte load: load väntar på externa skript, och med svag
// täckning kan de dröja länge.
document.addEventListener("DOMContentLoaded", () => {
  renderVersion();
  loadSavedTheme();
  applySunMode(localStorage.getItem(SUN_KEY));
  setLogDate("today");
  wireDatePicker("editDateInput", "editDateDisplay");
  wireDatePicker("exportFromInput", "exportFromDisplay");
  wireDatePicker("exportToInput", "exportToDisplay");
  wireStaticEvents();
  wirePanelHistory();
  // Koppla ark går inte att stänga utan att välja, och därför inte att dra.
  document.querySelectorAll(".overlay:not(#sheetSetupOverlay)").forEach(wirePanelDrag);
  // iPhone visar bara :active när sidan lyssnar på tryck.
  document.addEventListener("touchstart", () => {}, { passive: true });
  updateQueueBadge();
  document.getElementById("locationInput").value =
    localStorage.getItem(LOCATION_KEY) || DEFAULT_LOCATION;
  window.addEventListener("online", () => { loadGoogleLib(); resume(); });
  window.addEventListener("offline", () => setContactLost(true));
  if (navigator.onLine === false) setContactLost(true);
  document.addEventListener("visibilitychange", () => {
    if (!document.hidden) refreshLogDate();
    resume();
  });
  setInterval(resume, RESUME_MS);
  renderInstallHint();

  if (CONFIG.ISSUES_URL) {
    const bug = document.getElementById("menuBugLink");
    const idea = document.getElementById("menuIdeaLink");
    bug.href = issueFormUrl("bug_report.yml");
    idea.href = issueFormUrl("feature_request.yml");
    bug.classList.remove("hidden");
    idea.classList.remove("hidden");
  }
  document.getElementById("appVersion").addEventListener("click", copyVersion);

  // Utan API-nyckel finns ingen filväljare: dölj dess knappar och visa den
  // manuella vägen direkt.
  if (!CONFIG.PICKER_API_KEY) {
    document.getElementById("sheetPickerBtn").classList.add("hidden");
    document.getElementById("setupPickerBtn").classList.add("hidden");
    document.getElementById("sheetManualDetails").open = true;
    document.getElementById("setupManualDetails").open = true;
    const createBtn = document.getElementById("setupCreateBtn");
    createBtn.classList.remove("btn-secondary");
    createBtn.classList.add("btn-primary");
  }

  // Sparad inloggning som fortfarande gäller: splash och rakt in. Annars
  // startsidan, med "Fortsätt" för den som loggat in här förut.
  const session = loadSession();
  if (session) {
    showSplash();
    onTokenReceived({
      access_token: session.token,
      expires_in: Math.floor((session.expiresAt - Date.now()) / 1000),
      restored: true
    });
  } else {
    showStartScreen();
  }

  loadGoogleLib();
});

// ---------- Sparad inloggning ----------
// Googles åtkomsttoken gäller ungefär en timme och ger bara åtkomst till
// appens eget ark (drive.file). Den sparas på enheten under den tiden så att
// appen kan öppnas igen utan ny inloggning; därefter krävs ett tryck, eftersom
// Google bara lämnar ut en ny token efter en handling från användaren.
function saveSession() {
  try {
    localStorage.setItem(SESSION_KEY, JSON.stringify({ token: accessToken, expiresAt: tokenExpiresAt }));
    localStorage.setItem(KNOWN_KEY, "1");
  } catch (e) { /* ignoreras */ }
}

function loadSession() {
  try {
    const s = JSON.parse(localStorage.getItem(SESSION_KEY) || "null");
    if (s && s.token && Number(s.expiresAt) - Date.now() > 120000) return s;
  } catch (e) { /* ignoreras */ }
  clearSession();
  return null;
}

function clearSession() {
  try { localStorage.removeItem(SESSION_KEY); } catch (e) { /* ignoreras */ }
}

function showStartScreen() {
  const known = localStorage.getItem(KNOWN_KEY) === "1";
  const signInBtn = document.getElementById("signInBtn");
  signInBtn.textContent = known ? "Fortsätt" : "Logga in med Google";
  document.getElementById("startIntro").classList.toggle("hidden", known);
  document.getElementById("startHint").classList.toggle("hidden", !known);
  document.getElementById("startPrivacy").classList.toggle("hidden", known);
  document.getElementById("appView").classList.add("hidden");
  document.getElementById("bottomNav").classList.add("hidden");
  document.getElementById("signedOutView").classList.remove("hidden");
  renderInAppNotice();

  // Dröjer Google går det ändå att fortsätta, om enheten har det som behövs.
  setTimeout(() => {
    if (!tokenClient && loadOfflineData()) signInBtn.disabled = false;
  }, 2500);
  setTimeout(() => {
    if (!tokenClient && signInBtn.disabled) signInBtn.textContent = "Väntar på Google… kontrollera uppkopplingen";
  }, 8000);
}

// Splashen visas minst 2 s så att animationen (ca 1,5 s) hinner klart,
// men aldrig längre än laddningen när den tar längre tid. Tryck hoppar över.
const SPLASH_MIN_MS = 2000;
let splashMinUntil = 0;
let splashHidePending = false;

function showSplash() {
  const splash = document.getElementById("splash");
  splash.classList.remove("hidden", "fading");
  splashMinUntil = Date.now() + SPLASH_MIN_MS;
  splashHidePending = false;
  splash.addEventListener("click", skipSplash, { once: true });
}

function skipSplash() {
  splashMinUntil = 0;
  if (splashHidePending) hideSplash();
}

function hideSplash() {
  const splash = document.getElementById("splash");
  if (splash.classList.contains("hidden")) return;
  const wait = splashMinUntil - Date.now();
  if (wait > 0) {
    if (!splashHidePending) {
      splashHidePending = true;
      setTimeout(() => { if (splashHidePending) hideSplash(); }, wait);
    }
    return;
  }
  splashHidePending = false;
  splash.classList.add("fading");
  setTimeout(() => splash.classList.add("hidden"), 260);
}

// Hämtar Googles inloggning och försöker igen tills det går. Appen väntar
// aldrig på den: den som har loggat in förut kan logga pass under tiden.
function loadGoogleLib() {
  if (tokenClient) return;
  loadScriptOnce(GSI_URL).then(() => {
    if (tokenClient) return;
    tokenClient = google.accounts.oauth2.initTokenClient({
      client_id: CONFIG.CLIENT_ID,
      scope: CONFIG.SCOPES,
      callback: onTokenReceived,
      // Fönstret stängdes eller gick inte att öppna, t.ex. för att det aldrig
      // laddade klart: släpp in den som kan logga utan nät.
      error_callback: () => { if (!accessToken && !formReady) openOffline(); }
    });
    const btn = document.getElementById("signInBtn");
    btn.disabled = false;
    if (/^Väntar/.test(btn.textContent)) btn.textContent = "Logga in med Google";
  }).catch(() => setTimeout(loadGoogleLib, 10000));
}


function formatDateDisplay(isoStr) {
  const [y, m, d] = String(isoStr).split("-");
  if (!m || !d) return String(isoStr);
  return `${y}/${m}/${d}`;
}

function setDateFor(inputId, displayId, isoStr) {
  document.getElementById(inputId).value = isoStr;
  document.getElementById(displayId).textContent = formatDateDisplay(isoStr);
}

function wireDatePicker(inputId, displayId) {
  const dateInput = document.getElementById(inputId);
  const dateDisplay = document.getElementById(displayId);

  dateDisplay.addEventListener("click", () => {
    if (dateInput.showPicker) {
      dateInput.showPicker();
    } else {
      dateInput.focus();
      dateInput.click();
    }
  });

  dateInput.addEventListener("change", () => {
    if (dateInput.value) dateDisplay.textContent = formatDateDisplay(dateInput.value);
  });
}

// ---------- Paneler och bakåt ----------
// Öppna paneler lägger steg i webbläsarens historik, så att bakåt (gesten på
// Android) stänger den översta panelen i stället för att lämna appen.
// Bekräftelsepanelen kan ligga ovanpå en annan panel, därav listan.
const openPanels = [];      // { id, close, steps, asks, returnFocus }, översta sist
const panelDrags = new Map(); // panelens id -> nollställer ett drag (se wirePanelDrag)
let historyDepth = 0;       // steg som appen har lagt i historiken
let ownBackPending = false; // history.go() som appen själv har anropat

// steps: Chrome hoppar över steg som läggs till utan att användaren rört
// skärmen. En panel som svarar på bakåt med en fråga tar därför två steg redan
// när den öppnas, så att ett andra bakåt stänger frågan och inte appen.
// asks: svarar true när close skulle fråga eller vägra i stället för att stänga.
function showPanel(id, close, steps = 1, asks = () => false) {
  const overlay = document.getElementById(id);
  const returnFocus = document.activeElement;
  overlay.classList.remove("hidden");
  openPanels.push({ id, close, steps, asks, returnFocus });
  updateInert();
  overlay.querySelector(".overlay-panel").focus({ preventScroll: true });
  syncPanelHistory();
}

function hidePanel(id) {
  document.getElementById(id).classList.add("hidden");
  resetPanelDrag(id);
  const i = openPanels.findIndex(p => p.id === id);
  if (i < 0) return;
  const [panel] = openPanels.splice(i, 1);
  updateInert();
  restoreFocus(panel.returnFocus);
  syncPanelHistory();
}

function hideAllPanels() {
  closeConfirm(false);
  openPanels.length = 0;
  document.querySelectorAll(".overlay").forEach(o => {
    o.classList.add("hidden");
    resetPanelDrag(o.id);
  });
  updateInert();
  syncPanelHistory();
}

// Allt bakom den översta panelen stängs av, så att fokus och skärmläsare
// stannar i den. Meddelanden och sessionsraden ligger ovanpå och berörs inte.
// <dialog> går inte att använda: Googles filväljare skulle hamna bakom den.
function updateInert() {
  const top = [...document.querySelectorAll(".overlay:not(.hidden)")].pop();
  document.querySelectorAll(".topbar, #updateBar, #signedOutView, #appView, #bottomNav, .overlay")
    .forEach(el => { el.inert = !!top && el !== top; });
}

// Textfält får inte tillbaka fokus, eftersom tangentbordet då öppnas.
function restoreFocus(el) {
  const top = openPanels[openPanels.length - 1];
  if (el && el.isConnected && !el.matches("input, textarea, body") && !el.closest("[inert]")) {
    el.focus({ preventScroll: true });
  } else if (top) {
    document.querySelector(`#${top.id} .overlay-panel`).focus({ preventScroll: true });
  }
}

function syncPanelHistory() {
  if (ownBackPending) return; // körs igen när steget bakåt är klart
  const wanted = openPanels.reduce((sum, p) => sum + p.steps, 0);
  while (historyDepth < wanted) history.pushState({ panel: ++historyDepth }, "");
  if (historyDepth > wanted) {
    ownBackPending = true;
    history.go(wanted - historyDepth);
  }
}

function wirePanelHistory() {
  const depth = () => Number(history.state && history.state.panel) || 0;
  window.addEventListener("popstate", () => {
    const before = historyDepth;
    historyDepth = depth();
    const own = ownBackPending;
    ownBackPending = false;
    const top = openPanels[openPanels.length - 1];
    // close kan låta panelen vara kvar; då läggs steget tillbaka nedan.
    if (!own && top && historyDepth < before) top.close();
    syncPanelHistory();
  });
  document.addEventListener("keydown", e => {
    const top = openPanels[openPanels.length - 1];
    if (e.key === "Escape" && top) top.close();
  });
  // Sidan laddades om med en panel öppen: ta bort stegen som blev kvar.
  historyDepth = depth();
  syncPanelHistory();
}

// ---------- Dra ned för att stänga ----------
// Panelen dras i rubriken, aldrig i innehållet, så att draget inte krockar med
// scrollning. Den stängs på samma sätt som med bakåt, med samma frågor.
const DRAG_CLOSE_PART = 0.35;   // andel av höjden som räcker för att stänga
const DRAG_CLOSE_SPEED = 400;   // px/s, ett snabbt svep räcker också
const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)");

function resetPanelDrag(id) {
  const reset = panelDrags.get(id);
  if (reset) reset();
}

function wirePanelDrag(overlay) {
  const panel = overlay.querySelector(".overlay-panel");
  const head = panel.querySelector("h2");
  let y = 0;        // panelens förskjutning, px
  let speed = 0;    // px/s
  let frame = 0;
  let grab = null;  // { pointerId, from }
  let trail = [];   // fingrets senaste lägen, för farten

  const draw = () => {
    panel.style.transform = y ? `translateY(${y}px)` : "";
    overlay.style.backgroundColor = y > 0
      ? `rgba(5, 6, 9, ${0.75 * Math.max(0, 1 - y / panel.offsetHeight)})` : "";
  };

  // Öppningsanimationen är avstängd tills panelen har dolts, annars spelas
  // den upp igen när draget är klart.
  panelDrags.set(overlay.id, () => {
    cancelAnimationFrame(frame);
    y = speed = 0;
    grab = null;
    draw();
    panel.classList.remove("dragging");
    overlay.classList.remove("dragged");
  });

  // Fjäder utan studs som tar över fingrets fart och går att fånga igen.
  const glide = (to, done = () => {}) => {
    cancelAnimationFrame(frame);
    const finish = () => { y = to; speed = 0; draw(); done(); };
    if (reducedMotion.matches) return finish();
    let last = performance.now();
    const step = now => {
      const dt = Math.min(0.032, Math.max(0, now - last) / 1000) / 4;
      last = now;
      for (let i = 0; i < 4; i++) {
        speed += (-420 * (y - to) - 41 * speed) * dt;
        y += speed * dt;
      }
      if ((to > 0 && y >= to - 2) || (Math.abs(y - to) < 0.5 && Math.abs(speed) < 20)) return finish();
      draw();
      frame = requestAnimationFrame(step);
    };
    frame = requestAnimationFrame(step);
  };

  const top = () => {
    const p = openPanels[openPanels.length - 1];
    return p && p.id === overlay.id ? p : null;
  };

  head.addEventListener("pointerdown", e => {
    if (grab || e.button || !top()) return;
    cancelAnimationFrame(frame);
    speed = 0;
    head.setPointerCapture(e.pointerId);
    grab = { pointerId: e.pointerId, from: e.clientY - y };
    trail = [[e.timeStamp, e.clientY]];
    overlay.classList.add("dragged");
    panel.classList.add("dragging");
  });

  head.addEventListener("pointermove", e => {
    if (!grab || e.pointerId !== grab.pointerId) return;
    const dy = e.clientY - grab.from;
    y = dy > 0 ? dy : dy * 0.15; // trögt uppåt: där finns inget mer
    draw();
    trail.push([e.timeStamp, e.clientY]);
    while (trail.length > 2 && e.timeStamp - trail[0][0] > 90) trail.shift();
  });

  const release = (e, cancelled) => {
    if (!grab || e.pointerId !== grab.pointerId) return;
    grab = null;
    panel.classList.remove("dragging");
    const [time, pos] = trail[0];
    const ms = e.timeStamp - time;
    speed = !cancelled && ms > 0 ? (e.clientY - pos) / ms * 1000 : 0;

    const current = top();
    const wantsClose = !cancelled && current && y > 8 && speed > -100 &&
      (y > panel.offsetHeight * DRAG_CLOSE_PART || speed > DRAG_CLOSE_SPEED);
    if (!wantsClose) return glide(0);
    if (current.asks()) {
      glide(0);
      current.close();
      return;
    }
    glide(panel.offsetHeight, () => {
      if (top() !== current) return;
      current.close();
      if (top() === current) glide(0); // stängdes inte ändå
    });
  };
  head.addEventListener("pointerup", e => release(e, false));
  head.addEventListener("pointercancel", e => release(e, true));
}

// ---------- Bekräftelse ----------
// Ersätter confirm(). Till skillnad från den pausas inte koden: den som frågar
// måste själv kontrollera att läget är detsamma när svaret kommer.
// Bakåt, Escape och tryck utanför ger alltid false.
let confirmResolve = null;

function askConfirm({ title, subject = "", lines = [], ok, cancel = "Avbryt", danger = false }) {
  if (confirmResolve) return Promise.resolve(false);
  document.getElementById("confirmTitle").textContent = title;
  const subjectEl = document.getElementById("confirmSubject");
  subjectEl.textContent = subject;
  subjectEl.classList.toggle("hidden", !subject);
  document.getElementById("confirmText").replaceChildren(...lines.map(line => {
    const p = document.createElement("p");
    p.textContent = line;
    return p;
  }));
  document.getElementById("confirmCancelBtn").textContent = cancel;
  const okBtn = document.getElementById("confirmOkBtn");
  okBtn.textContent = ok;
  okBtn.classList.toggle("btn-primary", !danger);
  okBtn.classList.toggle("btn-danger-fill", danger);
  return new Promise(resolve => {
    confirmResolve = resolve;
    showPanel("confirmOverlay", () => closeConfirm(false));
  });
}

function closeConfirm(answer) {
  if (!confirmResolve) return;
  const resolve = confirmResolve;
  confirmResolve = null;
  hidePanel("confirmOverlay");
  resolve(answer);
}

// Stänger ett overlay när man trycker på den mörka bakgrunden.
function wireBackdropClose(overlayId, closeFn) {
  document.getElementById(overlayId).addEventListener("click", e => {
    if (e.target.id === overlayId) closeFn();
  });
}

// ---------- Händelser ----------
function wireStaticEvents() {
  document.getElementById("signInBtn").addEventListener("click", () => {
    if (tokenClient) tokenClient.requestAccessToken({ prompt: "" });
    else openOffline();
  });
  document.getElementById("reauthBanner").addEventListener("click", () => {
    if (tokenClient) return tokenClient.requestAccessToken({ prompt: "" });
    loadGoogleLib();
    showToast("Ingen kontakt med Google. Dina pass är sparade i telefonen.", false);
  });
  document.getElementById("logBtn").addEventListener("click", submitLog);
  document.getElementById("refreshBtn").addEventListener("click", loadRecent);
  document.querySelectorAll(".mode-btn").forEach(btn => {
    btn.addEventListener("click", () => { setMode(btn.dataset.mode); closeLine(); });
  });
  document.getElementById("activityTypeInput").addEventListener("input", updateLogButton);
  document.getElementById("noteInput").addEventListener("input", updateRecentBlock);

  // Raderna i formuläret
  document.getElementById("dateLineBtn").addEventListener("click", () => toggleLine(document.getElementById("dateLine")));
  document.getElementById("modeLineBtn").addEventListener("click", () => toggleLine(document.getElementById("modeLine")));

  // Datum
  document.getElementById("dateTodayBtn").addEventListener("click", () => { setLogDate("today"); closeLine(); });
  document.getElementById("dateYesterdayBtn").addEventListener("click", () => { setLogDate("yesterday"); closeLine(); });
  document.getElementById("datePickBtn").addEventListener("click", () => {
    const input = document.getElementById("dateInput");
    if (input.showPicker) input.showPicker();
    else { input.focus(); input.click(); }
  });
  document.getElementById("dateInput").addEventListener("change", e => {
    // Datumväljaren kan tömma fältet. Ett pass utan datum får inte loggas.
    if (e.target.value) setLogDate("custom", e.target.value);
    else setLogDate("today");
    closeLine();
  });

  // Bottenmeny
  document.querySelectorAll(".nav-btn").forEach(btn => {
    btn.addEventListener("click", () => setView(btn.dataset.view));
  });

  // Kalender
  document.getElementById("calPrevBtn").addEventListener("click", () => shiftCalendarMonth(-1));
  document.getElementById("calNextBtn").addEventListener("click", () => shiftCalendarMonth(1));

  // Redigeringsoverlay
  document.getElementById("editCancelBtn").addEventListener("click", () => { if (!editBusy) closeEditOverlay(); });
  document.getElementById("editSaveBtn").addEventListener("click", saveEditedRow);
  document.getElementById("editDeleteBtn").addEventListener("click", deleteEditedRow);
  wireBackdropClose("editOverlay", tryCloseEdit);
  document.getElementById("confirmCancelBtn").addEventListener("click", () => closeConfirm(false));
  document.getElementById("confirmOkBtn").addEventListener("click", () => closeConfirm(true));
  wireBackdropClose("confirmOverlay", () => closeConfirm(false));
  const editMedalSlot = document.getElementById("editMedalSlot");
  editMedalSlot.innerHTML = medalSwitchHtml("Medalj");
  wireMedalSwitch(editMedalSlot.firstElementChild);
  document.getElementById("editActivity").addEventListener("input", updateEditResultBlock);

  // Statistik → PDF-export
  document.getElementById("statsExportBtn").addEventListener("click", openExportOverlay);
  document.getElementById("exportCancelBtn").addEventListener("click", closeExportOverlay);
  document.getElementById("exportGenerateBtn").addEventListener("click", generatePdf);
  document.getElementById("exportShareBtn").addEventListener("click", sharePdf);
  document.getElementById("exportSaveBtn").addEventListener("click", savePdf);
  document.getElementById("exportDoneCloseBtn").addEventListener("click", closeExportOverlay);
  wireBackdropClose("exportOverlay", closeExportOverlay);

  // Meny → Vapen
  document.getElementById("menuWeaponsBtn").addEventListener("click", openWeaponsOverlay);
  document.getElementById("weaponsCloseBtn").addEventListener("click", closeWeaponsOverlay);
  document.getElementById("addWeaponBtn").addEventListener("click", addWeapon);
  document.getElementById("newWeaponInput").addEventListener("keydown", e => {
    if (e.key === "Enter") { e.preventDefault(); addWeapon(); }
  });
  wireBackdropClose("weaponsOverlay", closeWeaponsOverlay);

  // Meny → Tema
  document.getElementById("menuThemeBtn").addEventListener("click", openThemeOverlay);
  document.querySelectorAll(".sun-btn").forEach(btn => {
    btn.addEventListener("click", () => selectSunMode(btn.dataset.sunMode));
  });
  document.getElementById("themeCloseBtn").addEventListener("click", closeThemeOverlay);
  wireBackdropClose("themeOverlay", closeThemeOverlay);

  // Meny → Ark
  document.getElementById("menuSheetBtn").addEventListener("click", openSheetOverlay);
  document.getElementById("sheetCloseBtn").addEventListener("click", closeSheetOverlay);
  document.getElementById("sheetPickerBtn").addEventListener("click", openDrivePicker);
  wireBackdropClose("sheetOverlay", closeSheetOverlay);
  wireManualSheetInput("reconnectSheetInput", "reconnectSheetBtn", closeSheetOverlay);

  // Meny → Om appen
  if (CONFIG.SWISH_PARTS && CONFIG.SWISH_PARTS.length > 0) {
    document.getElementById("menuCoffeeBtn").addEventListener("click", openCoffeeOverlay);
  } else {
    document.getElementById("menuCoffeeBtn").classList.add("hidden");
  }
  document.getElementById("coffeeCloseBtn").addEventListener("click", closeCoffeeOverlay);
  document.getElementById("swishPayBtn").addEventListener("click", openSwishApp);
  document.getElementById("copySwishBtn").addEventListener("click", copySwishNumber);
  wireBackdropClose("coffeeOverlay", closeCoffeeOverlay);

  // Meny → Nyheter
  document.getElementById("menuNewsBtn").addEventListener("click", openNewsOverlay);
  document.getElementById("newsCloseBtn").addEventListener("click", closeNewsOverlay);
  wireBackdropClose("newsOverlay", closeNewsOverlay);

  // Installera som app
  document.getElementById("installBtn").addEventListener("click", promptInstall);
  document.getElementById("installLaterBtn").addEventListener("click", snoozeInstallHint);
  document.getElementById("menuInstallBtn").addEventListener("click", () => {
    if (installMode() === "prompt") promptInstall();
    else openInstallOverlay();
  });
  document.getElementById("installCloseBtn").addEventListener("click", closeInstallOverlay);
  wireBackdropClose("installOverlay", closeInstallOverlay);

  // Öppnad i en annan apps inbyggda webbläsare
  document.getElementById("inAppOpenBtn").addEventListener("click", openInChrome);
  document.getElementById("inAppCopyBtn").addEventListener("click", copyAppLink);

  // Meny → Logga ut (med bekräftelse)
  document.getElementById("menuSignOutBtn").addEventListener("click", confirmSignOut);

  // Koppla ark (visas när enheten inte vet vilket ark som gäller)
  document.getElementById("setupPickerBtn").addEventListener("click", openDrivePicker);
  document.getElementById("setupCreateBtn").addEventListener("click", createNewSheetFromSetup);
  document.getElementById("setupSignOutBtn").addEventListener("click", signOut);
  wireManualSheetInput("setupSheetInput", "setupSheetBtn", closeSheetSetup);
}

function wireManualSheetInput(inputId, btnId, onSuccess) {
  const input = document.getElementById(inputId);
  const btn = document.getElementById(btnId);
  const run = async () => {
    if (!input.value.trim()) return;
    btn.disabled = true;
    try {
      await reconnectSheet(input.value);
      input.value = "";
      if (onSuccess) onSuccess();
      showToast("Nu pekar appen på det arket!", false);
    } catch (e) {
      showToast(sheetErrorText(e), true);
    } finally {
      btn.disabled = false;
    }
  };
  btn.addEventListener("click", run);
  input.addEventListener("keydown", e => {
    if (e.key === "Enter") { e.preventDefault(); run(); }
  });
}

// ---------- Vyer ----------
function setView(view) {
  currentView = view;
  document.getElementById("viewLog").classList.toggle("hidden", view !== "log");
  document.getElementById("viewCalendar").classList.toggle("hidden", view !== "calendar");
  document.getElementById("viewStats").classList.toggle("hidden", view !== "stats");
  document.getElementById("viewMenu").classList.toggle("hidden", view !== "menu");
  document.querySelectorAll(".nav-btn").forEach(btn => {
    const active = btn.dataset.view === view;
    btn.classList.toggle("active", active);
    if (active) btn.setAttribute("aria-current", "page");
    else btn.removeAttribute("aria-current");
  });
  window.scrollTo(0, 0);
  document.getElementById("viewLog").style.minHeight = ""; // se updateRecentBlock
  if (view === "calendar") loadCalendar();
  if (view === "stats") loadStats();
  if (view === "menu") { updateMenuMeta(); updateNewsBadge(); }
}

// Efter loggning, redigering, radering eller kösynk.
function refreshData() {
  allRowsWanted++; // läses om när kalendern eller statistiken visas
  loadRecent();
  if (currentView === "calendar") loadCalendar();
  if (currentView === "stats") loadStats();
}

// ---------- Logga utan nät ----------
// Vid varje lyckad anslutning sparas det formuläret behöver, så att det går
// att logga även när Google eller arket inte går att nå. Passen läggs i kön.
const RESUME_MS = 30000;

function saveOfflineData() {
  try {
    localStorage.setItem(OFFLINE_KEY, JSON.stringify({
      sheet: spreadsheetId,
      title: spreadsheetTitle,
      weapons: weaponsList,
      results: resultColumnsFree
    }));
  } catch (e) { /* ignoreras */ }
}

function knownSheetId() {
  return CONFIG.SPREADSHEET_ID || localStorage.getItem(LOCAL_SHEET_KEY);
}

function loadOfflineData() {
  try {
    const d = JSON.parse(localStorage.getItem(OFFLINE_KEY) || "null");
    if (d && d.sheet && d.sheet === knownSheetId() && Array.isArray(d.weapons)) return d;
  } catch (e) { /* ignoreras */ }
  return null;
}

function showApp() {
  document.getElementById("signedOutView").classList.add("hidden");
  document.getElementById("appView").classList.remove("hidden");
  document.getElementById("bottomNav").classList.remove("hidden");
}

// Fyller formuläret med det som sparats på enheten.
function fillFromDevice() {
  const d = loadOfflineData();
  if (!d) return false;
  weaponsList = d.weapons;
  resultColumnsFree = d.results === true;
  spreadsheetTitle = d.title || "";
  formReady = true;
  buildWeaponList();
  renderRecent(noSheetHtml());
  return true;
}

function openOffline() {
  if (!fillFromDevice()) return;
  showApp();
  showReauthBanner("Inte inloggad — tryck här för att logga in");
}

// Det som läses från arket sparas inte på enheten (L-092). Utan giltig
// inloggning hjälper det inte att vänta, därav två texter.
function noSheetHtml() {
  return `<p class="muted small">${tokenIsValid()
    ? "Väntar på anslutning. Dina pass visas när appen når ditt ark."
    : "Logga in för att se dina pass."}</p>`;
}

// Tar upp det som väntar: ansluter till arket om det inte gick förut och
// skickar kön. Körs när nätet kommer tillbaka, när appen öppnas igen och med
// jämna mellanrum.
async function resume() {
  // Inloggad men utan formulär: den första anslutningen blev aldrig klar.
  // Då ska den också försökas igen, om inte ett ark håller på att väljas.
  const choosing = !document.getElementById("sheetSetupOverlay").classList.contains("hidden");
  if (document.hidden || (!formReady && (!tokenIsValid() || choosing))) return;
  if (!tokenIsValid()) {
    // Utan inloggning görs inga anrop som kan visa att kontakten är tillbaka.
    if (navigator.onLine) setContactLost(false);
    updateQueueBadge();
    if (getQueue().length > 0) showReauthBanner();
    return;
  }
  if (connectRun) return;
  if (appReady) {
    const n = await trySyncQueue();
    if (n) showToast("Väntande pass är skickade!", false);
    else if (contactLost && getQueue().length === 0) refreshData();
    return;
  }
  const id = knownSheetId();
  if (id) connectSheet(id).catch(() => {}); // nytt försök vid nästa tillfälle
}

// ---------- Inloggning / session ----------
async function onTokenReceived(resp) {
  if (resp.error) {
    showToast("Inloggning misslyckades: " + resp.error, true);
    return;
  }
  accessToken = resp.access_token;
  tokenExpiresAt = Date.now() + (Number(resp.expires_in) || 3600) * 1000;
  if (!resp.restored) saveSession();
  hideReauthBanner();

  showApp();

  // Förnyad session: allt är redan laddat, synka bara kön.
  if (appReady) {
    hideSplash();
    if (await trySyncQueue()) showToast("Väntande pass är skickade!", false);
    else refreshData();
    return;
  }

  // Vilket ark gäller?
  // 1. Ett fast ark i config.js (fristående installation).
  // 2. Arket enheten använde senast.
  // 3. Okänt: användaren väljer befintligt ark eller skapar ett nytt.
  //    drive.file tillåter inte sökning i Drive, så ett automatiskt nytt ark
  //    skulle bli en tom dubblett för den som redan har historik.
  const knownId = knownSheetId();
  if (!knownId) {
    hideSplash();
    openSheetSetup();
    return;
  }

  // Formuläret visas direkt med det som finns på enheten, arket ansluts bakom.
  if (formReady || fillFromDevice()) {
    hideSplash();
    if (!appReady) renderRecent(LOADING_HTML);
  }

  try {
    await connectSheet(knownId);
    hideSplash();
  } catch (e) {
    hideSplash();
    if (e.signedOut) return;
    if (formReady && (e.offline || e.authExpired)) {
      renderRecent(noSheetHtml());
      if (e.offline) showToast("Svag täckning. Du kan logga ändå, passen skickas senare.", false);
    } else if (e.offline) {
      builtWeapons = "";
      document.getElementById("weaponList").innerHTML =
        `<p class="muted small">Väntar på anslutning. Dina vapen visas när appen når ditt ark.</p>`;
      renderRecent(noSheetHtml());
    } else if (e.authExpired) {
      // Den sparade inloggningen godtogs inte längre: tillbaka till startsidan.
      clearSession();
      hideReauthBanner();
      showStartScreen();
    } else if (isSheetUnreachable(e)) {
      openSheetSetup(
        "Appen kommer inte åt arket den här enheten använde senast " +
        "(vanligt efter byte av telefon eller behörighet). Välj ditt " +
        "befintliga ark för att behålla historiken — skapa bara ett nytt " +
        "om du vill börja om."
      );
    } else {
      showToast("Kunde inte läsa kalkylarket: " + e.message, true);
    }
  }
}

function isSheetUnreachable(e) {
  return e && (e.status === 404 || (e.status === 403 && /permission/i.test(e.message || "")));
}

function sheetErrorText(e) {
  if (isSheetUnreachable(e)) {
    return "Appen har inte åtkomst till det arket. Välj det via Google Drive-knappen istället.";
  }
  return "Kunde inte använda det arket: " + e.message;
}

function tokenIsValid() {
  return !!accessToken && Date.now() < tokenExpiresAt - 60000;
}

function sessionExpiredError() {
  accessToken = null;
  clearSession();
  showReauthBanner();
  const err = new Error("Sessionen gick ut. Tryck på bannern överst för att logga in igen.");
  err.authExpired = true;
  return err;
}

function showReauthBanner(text) {
  const banner = document.getElementById("reauthBanner");
  if (text || banner.classList.contains("hidden")) {
    banner.textContent = text || "Sessionen gick ut — tryck här för att logga in igen";
  }
  banner.classList.remove("hidden");
}
function hideReauthBanner() {
  document.getElementById("reauthBanner").classList.add("hidden");
}

async function confirmSignOut() {
  const n = getQueue().length;
  const ok = await askConfirm({
    title: "Logga ut?",
    lines: [n === 0
      ? "Dina pass ligger kvar i ditt ark."
      : n === 1
        ? "1 pass väntar på att skickas. Det ligger kvar i telefonen och skickas när du loggar in igen."
        : `${n} pass väntar på att skickas. De ligger kvar i telefonen och skickas när du loggar in igen.`],
    ok: "Logga ut"
  });
  if (ok) signOut();
}

function signOut() {
  if (accessToken && window.google && google.accounts && google.accounts.oauth2) {
    google.accounts.oauth2.revoke(accessToken, () => {});
  }
  clearSession();
  try {
    localStorage.removeItem(KNOWN_KEY);
    localStorage.removeItem(OFFLINE_KEY);
  } catch (e) { /* ignoreras */ }
  signOutCount++;
  formReady = false;
  accessToken = null;
  tokenExpiresAt = 0;
  appReady = false;
  spreadsheetId = null;
  spreadsheetTitle = "";
  rowCache = {};
  recent = null;
  recentRun++;     // en läsning som pågår gäller inte längre
  allRows = null;
  allRowsWanted++;
  lastStatsJson = null;
  setSheetProblem(null);
  hideReauthBanner();
  hideAllPanels();
  resetForm();
  setView("log");
  hideSplash();
  showStartScreen();
}

// ---------- Ark-problem (indikator) ----------
// "unreachable": arket svarar 403/404 under en session, t.ex. raderat eller
// åtkomst återkallad. "trashed": arket ligger i papperskorgen i Drive och
// raderas automatiskt efter 30 dagar. Släcks när ett ark kopplats utan fel.
const SHEET_PROBLEM_TEXT = {
  unreachable: {
    menu: "Appen kommer inte åt arket — tryck för att koppla om",
    box: "Appen kommer inte åt arket just nu. Välj ditt ark igen via Google Drive nedan."
  },
  trashed: {
    menu: "Arket ligger i papperskorgen — tryck för mer info",
    box: "Arket ligger i papperskorgen i Google Drive och raderas automatiskt efter 30 dagar. " +
      "Återställ det i Google Drive (Papperskorg → Återställ) så försvinner varningen nästa gång du öppnar appen."
  }
};

function setSheetProblem(kind) {
  sheetProblem = kind || null;
  const on = !!sheetProblem;
  document.getElementById("menuAlertDot").classList.toggle("hidden", !on);
  const box = document.getElementById("sheetProblemBox");
  box.classList.toggle("hidden", !on);
  if (on) box.textContent = SHEET_PROBLEM_TEXT[sheetProblem].box;
  document.getElementById("menuSheetBtn").classList.toggle("has-problem", on);
  updateMenuMeta();
}

// Kontrollerar via Drive API om arket ligger i papperskorgen. Sheets API
// svarar normalt även för slängda ark, så det syns inte annars. Fel här
// (t.ex. Drive API ej aktiverat) ignoreras - appen fungerar som vanligt.
async function checkTrashed() {
  const id = spreadsheetId;
  if (!id || !tokenIsValid()) return;
  try {
    const res = await fetch(`${DRIVE_BASE}/files/${encodeURIComponent(id)}?fields=trashed`, {
      headers: { Authorization: `Bearer ${accessToken}` }
    });
    if (!res.ok) return;
    const data = await res.json();
    if (id === spreadsheetId && data.trashed === true) setSheetProblem("trashed");
  } catch (e) { /* ignoreras */ }
}

// ---------- Koppla ark ----------
// Ansluter appen till ett ark: verifierar åtkomst, ser till att Vapen-
// fliken finns, laddar vapen och senaste pass. Misslyckas verifieringen
// behåller appen det ark den hade innan.
let connectRun = null; // pågående anslutning, en i taget
let signOutCount = 0;  // avbryter en anslutning som pågår vid utloggning

async function connectSheet(id) {
  while (connectRun) await connectRun.catch(() => {});
  const run = connectRun = runConnect(id);
  updateQueueBadge();
  try { await run; } finally { connectRun = null; updateQueueBadge(); }
  const n = await trySyncQueue();
  if (n) showToast("Väntande pass är skickade!", false);
  else refreshData();
}

async function runConnect(id) {
  const session = signOutCount;
  const previousId = spreadsheetId;
  spreadsheetId = id;
  connecting = true;
  try {
    await loadSheetMeta(); // verifierar samtidigt att ID:t är giltigt och nåbart
  } catch (e) {
    spreadsheetId = previousId;
    throw e;
  } finally {
    connecting = false;
  }
  try {
    await ensureWeaponsSheet();
    try { await ensureProtections(); } catch (e) { /* ej kritiskt */ }
    // Går läsningen fel stängs resultat och medalj av tills nästa anslutning,
    // hellre än att skriva i kolumner vi inte vet vad de innehåller.
    try { await ensureResultColumns(); } catch (e) {
      if (e.offline || e.authExpired) throw e;
      resultColumnsFree = false;
    }
    await loadWeapons();
  } catch (e) {
    // Avbrutet halvvägs: flikarnas id hör redan till det nya arket, så inget
    // får skrivas förrän en anslutning har gått hela vägen.
    spreadsheetId = previousId;
    appReady = false;
    throw e;
  }
  if (session !== signOutCount) {
    spreadsheetId = null;
    throw Object.assign(new Error("Utloggad"), { signedOut: true });
  }

  // Valda vapen ligger kvar när listan ritas om, utom när arket har bytts.
  const switched = previousId && previousId !== id;
  if (switched) clearWeaponLines();
  if (switched || weaponSignature() !== builtWeapons) buildWeaponList();
  refreshForm();
  if (!CONFIG.SPREADSHEET_ID) localStorage.setItem(LOCAL_SHEET_KEY, spreadsheetId);
  document.getElementById("menuSheetLink").href =
    `https://docs.google.com/spreadsheets/d/${spreadsheetId}/edit`;
  appReady = true;
  formReady = true;
  saveOfflineData();
  rowCache = {};
  recent = null;
  recentRun++;     // en läsning som pågår gäller inte längre
  allRows = null;
  allRowsWanted++;
  lastStatsJson = null;
  setSheetProblem(null);
  checkTrashed();
}

async function reconnectSheet(idOrUrl) {
  let id = String(idOrUrl).trim();
  const match = id.match(/\/d\/([a-zA-Z0-9-_]+)/);
  if (match) id = match[1];
  if (!id) throw new Error("Inget ID angavs.");
  await connectSheet(id);
}

function openSheetSetup(message) {
  document.getElementById("sheetSetupMsg").textContent = message ||
    "Den här enheten vet inte vilket ark den ska använda. Har du loggat " +
    "pass förut — välj ditt befintliga ark så fortsätter historiken där. " +
    "Första gången? Skapa ett nytt.";
  const overlay = document.getElementById("sheetSetupOverlay");
  overlay.classList.remove("hidden");
  updateInert();
  overlay.querySelector(".overlay-panel").focus({ preventScroll: true });
}

function closeSheetSetup() {
  document.getElementById("sheetSetupOverlay").classList.add("hidden");
  updateInert();
}

async function createNewSheetFromSetup() {
  const btn = document.getElementById("setupCreateBtn");
  btn.disabled = true;
  try {
    const id = await createSpreadsheet();
    await connectSheet(id);
    closeSheetSetup();
    showToast("Ditt kalkylark är klart!", false);
  } catch (e) {
    showToast("Kunde inte skapa arket: " + e.message, true);
  } finally {
    btn.disabled = false;
  }
}

async function createSpreadsheet() {
  showToast("Skapar ditt kalkylark...", false);

  // Svensk locale gör att datum, decimaler m.m. beter sig likadant för
  // alla, oavsett vilket språk Google-kontot är inställt på.
  const created = await sheetsFetch("", {
    method: "POST",
    timeout: 0, // ett avbrott kunde ge två ark
    body: JSON.stringify({
      properties: { title: SPREADSHEET_FILE_NAME, locale: "sv_SE", timeZone: "Europe/Stockholm" },
      sheets: [{ properties: { title: LOG_TAB_NAME } }]
    })
  });
  const id = created.spreadsheetId;
  const firstSheet = created.sheets && created.sheets[0] && created.sheets[0].properties;
  const gridId = firstSheet ? firstSheet.sheetId : 0;

  await sheetsFetch(
    `${id}/values/${a1(LOG_TAB_NAME, "A1:H1")}?valueInputOption=RAW`,
    { method: "PUT", body: JSON.stringify({ values: [[...HEADER_ROW, ...RESULT_HEADERS]] }) }
  );

  // Fetstil på rubrikraden. Ett fel här stoppar inte skapandet.
  try {
    await sheetsFetch(`${id}:batchUpdate`, {
      method: "POST",
      body: JSON.stringify({
        requests: [{
          repeatCell: {
            range: { sheetId: gridId, startRowIndex: 0, endRowIndex: 1 },
            cell: { userEnteredFormat: { textFormat: { bold: true } } },
            fields: "userEnteredFormat.textFormat.bold"
          }
        }]
      })
    });
  } catch (e) { /* ej kritiskt */ }

  return id;
}

// ---------- Google Picker (filväljare) ----------
// Laddas först vid behov.
let pickerReady = null;

function loadPicker() {
  if (!pickerReady) {
    pickerReady = loadScriptOnce(GAPI_URL)
      .then(() => new Promise(resolve => gapi.load("picker", resolve)))
      .catch(e => { pickerReady = null; throw e; });
  }
  return pickerReady;
}

// Projektnumret är siffrorna först i OAuth-klientens ID. Picker behöver det
// (setAppId) för att en vald fil ska räknas som "öppnad av appen" - utan det
// ger drive.file-scopet ingen åtkomst till filen man valt.
function getCloudProjectNumber() {
  const m = String(CONFIG.CLIENT_ID || "").match(/^(\d+)-/);
  return m ? m[1] : null;
}

async function openDrivePicker() {
  if (!CONFIG.PICKER_API_KEY) {
    showToast("Filväljaren är inte konfigurerad (saknar API-nyckel).", true);
    return;
  }
  if (!tokenIsValid()) {
    showReauthBanner();
    showToast("Sessionen har gått ut — logga in igen först.", true);
    return;
  }
  try {
    await loadPicker();
  } catch (e) {
    showToast("Kunde inte ladda Googles filväljare. Kontrollera uppkopplingen.", true);
    return;
  }

  const view = new google.picker.DocsView(google.picker.ViewId.SPREADSHEETS)
    .setMode(google.picker.DocsViewMode.LIST);

  const builder = new google.picker.PickerBuilder()
    .addView(view)
    .setOAuthToken(accessToken)
    .setDeveloperKey(CONFIG.PICKER_API_KEY)
    .setLocale("sv")
    .setCallback(pickerCallback);

  const projectNumber = getCloudProjectNumber();
  if (projectNumber) builder.setAppId(projectNumber);

  builder.build().setVisible(true);
}

async function pickerCallback(data) {
  if (data.action !== google.picker.Action.PICKED) return;
  const fileId = data.docs[0].id;
  try {
    await reconnectSheet(fileId);
    closeSheetSetup();
    closeSheetOverlay();
    showToast("Nu pekar appen på det arket!", false);
  } catch (e) {
    showToast(sheetErrorText(e), true);
  }
}

// ---------- Sheets API ----------
const SHEETS_BASE = "https://sheets.googleapis.com/v4/spreadsheets";
const DRIVE_BASE = "https://www.googleapis.com/drive/v3";

const READ_TIMEOUT_MS = 20000;
const WRITE_TIMEOUT_MS = 30000;

// timeout: 0 = ingen gräns. statusOnly: svarets innehåll behövs inte, så ett
// avbrott efter att Google har svarat räknas inte som ett misslyckande.
async function sheetsFetch(path, { timeout, statusOnly, ...options } = {}) {
  if (!tokenIsValid()) throw sessionExpiredError();

  const url = path ? `${SHEETS_BASE}/${path}` : SHEETS_BASE;
  const isRead = !options.method || options.method === "GET";
  const limit = timeout === undefined ? (isRead ? READ_TIMEOUT_MS : WRITE_TIMEOUT_MS) : timeout;
  const abort = new AbortController();
  const timer = limit ? setTimeout(() => abort.abort(), limit) : null;
  let res, body;
  try {
    res = await fetch(url, {
      ...options,
      signal: abort.signal,
      headers: {
        Authorization: `Bearer ${accessToken}`,
        "Content-Type": "application/json",
        ...(options.headers || {})
      }
    });
    setContactLost(false);
    if (!res.ok) body = await res.json().catch(() => ({}));
    else body = statusOnly ? {} : await res.json();
  } catch (e) {
    setContactLost(true);
    throw Object.assign(new Error("Ingen kontakt med Google. Kontrollera uppkopplingen."), { offline: true });
  } finally {
    clearTimeout(timer);
  }
  if (res.status === 401) throw sessionExpiredError();
  if (!res.ok) {
    const err = new Error((body.error && body.error.message) || `HTTP ${res.status}`);
    err.status = res.status;
    // Det kopplade arket svarar inte längre: tänd indikatorn. Gäller inte
    // när ett nytt ark provas, där hanteras felet av anroparen.
    if (appReady && !connecting && spreadsheetId && path.startsWith(spreadsheetId) &&
        isSheetUnreachable(err)) {
      setSheetProblem("unreachable");
    }
    throw err;
  }
  return body;
}

// Läser loggrader som rådata och normaliserar dem till 8 textceller (A–H) med
// datum i ISO-format (ÅÅÅÅ-MM-DD), oberoende av arkets språkinställning.
async function readLogRows(range) {
  const data = await sheetsFetch(
    `${spreadsheetId}/values/${a1(sheetTitle, range)}` +
    `?valueRenderOption=UNFORMATTED_VALUE&dateTimeRenderOption=SERIAL_NUMBER`
  );
  return (data.values || []).map(normalizeRow);
}

async function loadSheetMeta() {
  const data = await sheetsFetch(
    `${spreadsheetId}?fields=properties.title,sheets(properties,protectedRanges(description))`
  );
  spreadsheetTitle = (data.properties && data.properties.title) || "";
  const all = data.sheets.map(s => s.properties);
  const logSheet =
    all.find(s => s.title === LOG_TAB_NAME) ||
    all.find(s => s.title !== WEAPONS_TAB_NAME && s.title !== STATS_TAB_NAME) ||
    all[0];
  sheetTitle = logSheet.title;
  sheetGridId = logSheet.sheetId;
  const weaponsSheet = all.find(s => s.title === WEAPONS_TAB_NAME);
  weaponsSheetGridId = weaponsSheet ? weaponsSheet.sheetId : null;
  const statsSheet = all.find(s => s.title === STATS_TAB_NAME);
  statsSheetGridId = statsSheet ? statsSheet.sheetId : null;
  protectedKeys = new Set();
  data.sheets.forEach(s => (s.protectedRanges || []).forEach(p => {
    if (p.description) protectedKeys.add(p.description);
  }));
}

// ---------- Skydd i arket ----------
// Varningsskydd: alla kan fortfarande redigera, men Google Sheets ber om
// bekräftelse. Appens egna skrivningar via API påverkas inte. Läggs till en
// gång per ark, känns igen på beskrivningen.
const PROTECTION = {
  header: "Skyttelogg: kolumnrubriker",
  weapons: "Skyttelogg: vapenlista",
  stats: "Skyttelogg: statistik"
};

const WEAPONS_HELP = [
  ["Hanteras av Skyttelogg"],
  ["Ändra vapen i appen: Meny → Vapen."],
  ["A: vapnets namn"],
  ["B: 1 = favorit"],
  ["C: skott per ask"],
  ["D: 1 = dold i loggningen"]
];

function protectRequest(description, range) {
  return { addProtectedRange: { protectedRange: { description, range, warningOnly: true } } };
}

async function ensureProtections() {
  const requests = [];
  let weaponsAdded = false;
  if (!protectedKeys.has(PROTECTION.header) && sheetGridId !== null) {
    requests.push(protectRequest(PROTECTION.header, { sheetId: sheetGridId, startRowIndex: 0, endRowIndex: 1 }));
  }
  if (!protectedKeys.has(PROTECTION.weapons) && weaponsSheetGridId !== null) {
    requests.push(protectRequest(PROTECTION.weapons, { sheetId: weaponsSheetGridId }));
    weaponsAdded = true;
  }
  if (!protectedKeys.has(PROTECTION.stats) && statsSheetGridId !== null) {
    requests.push(protectRequest(PROTECTION.stats, { sheetId: statsSheetGridId }));
  }
  if (requests.length === 0) return;

  await sheetsFetch(`${spreadsheetId}:batchUpdate`, {
    method: "POST",
    body: JSON.stringify({ requests })
  });
  requests.forEach(r => protectedKeys.add(r.addProtectedRange.protectedRange.description));

  // Förklaring bredvid vapenlistan. Kolumn F läses och skrivs aldrig annars.
  if (weaponsAdded) {
    await sheetsFetch(
      `${spreadsheetId}/values/${a1(WEAPONS_TAB_NAME, `F1:F${WEAPONS_HELP.length}`)}?valueInputOption=RAW`,
      { method: "PUT", body: JSON.stringify({ values: WEAPONS_HELP }) }
    );
  }
}

// ---------- Kolumner för resultat och medalj ----------
// G och H tas bara i bruk om de är tomma eller redan har appens rubriker.
// Har användaren eget innehåll där används de inte alls: varken rubriker
// eller pass skrivs dit, och inget i dem visas som resultat. Saknade
// rubriker skrivs bara i tomma celler.
async function ensureResultColumns() {
  resultColumnsFree = await claimResultColumns();
}

async function claimResultColumns() {
  const data = await sheetsFetch(
    `${spreadsheetId}/values/${a1(sheetTitle, "G1:H")}?valueRenderOption=UNFORMATTED_VALUE`
  );
  const values = data.values || [];
  const head = values[0] || [];
  const cell = (r, i) => String(r[i] === undefined || r[i] === null ? "" : r[i]).trim();
  const g1 = cell(head, 0);
  const h1 = cell(head, 1);
  if ((g1 && g1 !== RESULT_HEADERS[0]) || (h1 && h1 !== RESULT_HEADERS[1])) return false;

  // Tom rubrik men innehåll under: kolumnen används redan till annat.
  const hasData = i => values.slice(1).some(r => cell(r, i) !== "");
  if ((!g1 && hasData(0)) || (!h1 && hasData(1))) return false;

  if (!g1 || !h1) {
    const range = !g1 && !h1 ? "G1:H1" : (!g1 ? "G1" : "H1");
    const row = !g1 && !h1 ? RESULT_HEADERS : [!g1 ? RESULT_HEADERS[0] : RESULT_HEADERS[1]];
    await sheetsFetch(
      `${spreadsheetId}/values/${a1(sheetTitle, range)}?valueInputOption=RAW`,
      { method: "PUT", body: JSON.stringify({ values: [row] }) }
    );
  }
  return true;
}

// Skapar fliken "Vapen" om den inte redan finns, med standardvapnen.
async function ensureWeaponsSheet() {
  if (weaponsSheetGridId !== null) return;

  const result = await sheetsFetch(`${spreadsheetId}:batchUpdate`, {
    method: "POST",
    body: JSON.stringify({
      requests: [{ addSheet: { properties: { title: WEAPONS_TAB_NAME } } }]
    })
  });
  weaponsSheetGridId = result.replies[0].addSheet.properties.sheetId;

  await sheetsFetch(
    `${spreadsheetId}/values/${a1(WEAPONS_TAB_NAME, `A1:D${DEFAULT_WEAPONS.length}`)}?valueInputOption=RAW`,
    { method: "PUT", body: JSON.stringify({ values: DEFAULT_WEAPONS.map(w => [w, "", DEFAULT_BOX_SIZE, ""]) }) }
  );
  weaponsRowCount = DEFAULT_WEAPONS.length;
}

async function loadWeapons() {
  try {
    const data = await sheetsFetch(`${spreadsheetId}/values/${a1(WEAPONS_TAB_NAME, "A:D")}`);
    const raw = data.values || [];
    weaponsRowCount = raw.length;
    const values = raw
      .map(r => ({
        name: String(r[0] || "").trim(),
        favorite: r[1] === "1",
        box: parseBoxSize(r[2]),
        hidden: r[3] === "1"
      }))
      .filter(w => w.name);
    weaponsList = values.length > 0
      ? values
      : DEFAULT_WEAPONS.map(name => ({ name, favorite: false, box: DEFAULT_BOX_SIZE, hidden: false }));
  } catch (e) {
    // Utan kontakt vet vi inget om listan: standardvapnen får inte ersätta den.
    if (e.offline || e.authExpired) throw e;
    weaponsList = DEFAULT_WEAPONS.map(name => ({ name, favorite: false, box: DEFAULT_BOX_SIZE, hidden: false }));
    weaponsRowCount = 100; // okänt antal: töm med marginal vid nästa sparning
  }
}

// Skott per ask: heltal 1–1000, annars standardvärdet.
function parseBoxSize(v) {
  const n = parseInt(v, 10);
  return n >= 1 && n <= MAX_BOX_SIZE ? n : DEFAULT_BOX_SIZE;
}

// Sparar hela listan i ett anrop i stället för att först rensa, så att
// listan aldrig blir tom i arket om skrivningen misslyckas. Överskjutande
// rader töms. Sparningar köas, så att snabba ändringar inte krockar.
let weaponsSaveChain = Promise.resolve();

function saveWeapons(list) {
  const snapshot = list.map(w => [w.name, w.favorite ? "1" : "", w.box || DEFAULT_BOX_SIZE, w.hidden ? "1" : ""]);
  const run = async () => {
    const total = Math.max(snapshot.length, weaponsRowCount, 1);
    const values = snapshot.concat(
      Array.from({ length: total - snapshot.length }, () => ["", "", "", ""])
    );
    await sheetsFetch(
      `${spreadsheetId}/values/${a1(WEAPONS_TAB_NAME, `A1:D${total}`)}?valueInputOption=RAW`,
      { method: "PUT", body: JSON.stringify({ values }) }
    );
    weaponsRowCount = snapshot.length;
  };
  const p = weaponsSaveChain.then(run, run);
  weaponsSaveChain = p.catch(() => {});
  return p;
}

// ---------- Radcache ----------
// radnummer (1-indexerat i arket) -> normaliserad rad, så som den såg ut när
// den senast lästes. Fylls av både Senaste och Kalendern och används för att
// föreslå enhet per vapen.
let rowCache = {};

// ---------- Senaste pass ----------
// Listan består av väntande pass, det som senast lästes från arket och en text
// om läget. Det lästa ligger kvar medan listan uppdateras och om det misslyckas.
const LOADING_HTML = `<p class="muted small">Laddar...</p>`;
let recent = null;             // { rows: [{ row, rowNumber }], at: "10:42" }, null = inte läst
let recentNote = LOADING_HTML; // texten under passen
let recentRun = 0;             // bara den senast startade läsningen får visas

function clockNow() {
  return new Date().toLocaleTimeString("sv-SE", { hour: "2-digit", minute: "2-digit" });
}

function renderRecent(note = recentNote) {
  recentNote = note;
  const list = document.getElementById("recentList");
  const rows = recent ? recent.rows : [];
  list.innerHTML = getQueue().slice().reverse().map(queuedCards).join("") +
    rows.map(r => rowToCard(r.row, r.rowNumber)).join("") + note;
  wireCardClicks(list, rows);
}

async function loadRecent() {
  if (!appReady) return renderRecent(noSheetHtml());
  const run = ++recentRun;
  const btn = document.getElementById("refreshBtn");
  btn.textContent = "Uppdaterar...";
  renderRecent(recent ? "" : LOADING_HTML);
  let note = "";
  try {
    // Arket sorteras nyast-först vid varje loggning (se sortSheetByDateDesc),
    // så rad 2–9 är de åtta senaste.
    const read = (await readLogRows("A2:H9"))
      .map((row, i) => ({ row, rowNumber: i + 2 }))
      .filter(r => r.row.some(c => c.trim()));
    if (run !== recentRun) return;
    read.forEach(r => { rowCache[r.rowNumber] = r.row; });
    recent = { rows: read, at: clockNow() };
    if (read.length === 0 && getQueue().length === 0) {
      note = `<p class="muted small">Inga pass än. Välj vapen och logga ditt första.</p>`;
    }
  } catch (e) {
    if (run !== recentRun) return;
    note = readErrorHtml(e, recent && recent.at);
  }
  btn.textContent = "Uppdatera";
  renderRecent(note);
}

// Vad som hände när arket inte gick att läsa. "at" är när det som fortfarande
// visas hämtades, tomt om inget visas.
function readErrorHtml(e, at) {
  if (!e.offline && !e.authExpired) console.warn("Läsning av arket:", e);
  if (!at) {
    return e.offline || e.authExpired ? noSheetHtml()
      : `<p class="muted small">Kunde inte hämta dina pass. Försök igen om en stund.</p>`;
  }
  return `<p class="muted small">${e.authExpired ? "Logga in för att uppdatera." : "Kunde inte uppdatera."} Visar passen från ${at}.</p>`;
}

// Korten öppnar det pass de visar. rowCache kan ha lästs om sedan listan
// ritades, och då kan samma radnummer vara ett annat pass.
function wireCardClicks(container, rows) {
  container.querySelectorAll(".recent-item[data-row]").forEach(el => {
    const rowNumber = parseInt(el.dataset.row, 10);
    const shown = rows.find(r => r.rowNumber === rowNumber);
    el.addEventListener("click", () => openEditOverlay(rowNumber, shown.row));
  });
}

// Pass i kön, ett kort per rad. De går inte att öppna: raden kan redan vara
// på väg till arket.
function queuedCards(item) {
  return item.rows.map(raw => {
    const row = queuedRow(raw);
    const line3 = medalLine(row[6], row[7]);
    return `
    <div class="recent-item recent-item--waiting">
      <span class="recent-date">${escapeHtml(row[0])}</span>
      <span class="recent-body">
        <span class="recent-activity" style="display:block">${escapeHtml(row[1])}</span>
        ${row[2] || row[3] ? `<span class="recent-detail muted" style="display:block">${escapeHtml([row[2], row[3]].filter(Boolean).join(" · "))}</span>` : ""}
        ${line3 ? `<span class="recent-detail muted" style="display:block">${medalDot(row[7])}${escapeHtml(line3)}</span>` : ""}
        ${row[5] ? `<span class="recent-note muted" style="display:block">${escapeHtml(row[5])}</span>` : ""}
        <span class="recent-waiting" style="display:block">${waitingText()}</span>
      </span>
    </div>`;
  }).join("");
}

// Texten på ett väntande pass. Anslutning nämns bara när det är den som saknas.
function waitingText() {
  const e = lastSyncError;
  if (!tokenIsValid()) return "Väntar på inloggning";
  if (!contactLost && (syncRun || connectRun)) return "Skickar...";
  if (!contactLost && e && e.status && e.status !== 429 && e.status < 500) return "Inte i arket än";
  return "Väntar på anslutning";
}

// Köad rad som åtta texter, utan apostrofen som skyddar resultatet i arket.
function queuedRow(raw) {
  const row = Array.from({ length: 8 }, (_, i) => String(raw[i] === undefined || raw[i] === null ? "" : raw[i]));
  row[6] = row[6].replace(/^'/, "");
  return row;
}

function medalDot(medal) {
  return medal ? `<span class="medal-dot medal-dot--${MEDAL_CLASS[medal]}" aria-hidden="true"></span>` : "";
}

function rowToCard(row, rowNumber) {
  const [date, activity, weapon, amount, , note] = row;
  const line2 = [weapon, amount].filter(Boolean).join(" · ");
  const { result, medal } = rowResult(row);
  const line3 = medalLine(result, medal);
  return `
    <button type="button" class="recent-item" data-row="${rowNumber}">
      <span class="recent-date">${escapeHtml(date || "")}</span>
      <span class="recent-body">
        <span class="recent-activity" style="display:block">${escapeHtml(activity || "")}</span>
        ${line2 ? `<span class="recent-detail muted" style="display:block">${escapeHtml(line2)}</span>` : ""}
        ${line3 ? `<span class="recent-detail muted" style="display:block">${medalDot(medal)}${escapeHtml(line3)}</span>` : ""}
        ${note ? `<span class="recent-note muted" style="display:block">${escapeHtml(note)}</span>` : ""}
      </span>
    </button>`;
}

function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, m => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
  }[m]));
}

// ---------- Hela loggboken (kalender, statistik) ----------
// Efter en ändring ligger det gamla kvar tills en ny läsning har lyckats.
// allRowsWanted räknas upp vid varje ändring; är allRowsRead lägre är det som
// visas inaktuellt.
let allRowsWanted = 0;
let allRowsRead = -1;
let allRowsAt = "";
let allRows = null;         // [{ row, rowNumber }], null = inte läst än
let allRowsLoading = null;  // pågående läsning, så att flera anrop delar samma

function allRowsFresh() {
  return allRows !== null && allRowsRead === allRowsWanted;
}

async function ensureAllRows() {
  if (allRowsFresh()) return allRows;
  if (!allRowsLoading) {
    const wanted = allRowsWanted;
    allRowsLoading = (async () => {
      try {
        const rows = await readLogRows("A2:H");
        const parsed = [];
        rows.forEach((row, i) => {
          if (!row[0] || row.every(c => !c.trim())) return;
          const rowNumber = i + 2;
          rowCache[rowNumber] = row;
          parsed.push({ row, rowNumber });
        });
        allRows = parsed;
        allRowsRead = wanted;
        allRowsAt = clockNow();
        return parsed;
      } finally {
        allRowsLoading = null;
      }
    })();
  }
  return allRowsLoading;
}

// ---------- Kalender ----------
let calMonth = null;         // Date, första dagen i visad månad
let calSelected = null;      // ISO-datum för vald dag

function ensureCalendarState() {
  if (!calSelected) calSelected = todayLocalStr();
  if (!calMonth) {
    const [y, m] = calSelected.split("-").map(Number);
    calMonth = new Date(y, m - 1, 1);
  }
}

async function loadCalendar() {
  ensureCalendarState();
  renderCalendar(); // rita direkt (tomt eller med tidigare data)
  if (!appReady) { document.getElementById("calDayList").innerHTML = noSheetHtml(); return; }
  if (allRowsFresh()) return;

  if (!allRows) document.getElementById("calDayList").innerHTML = LOADING_HTML;
  try {
    await ensureAllRows();
  } catch (e) {
    const note = readErrorHtml(e, allRows && allRowsAt);
    if (allRows) {
      renderCalendar();
      document.getElementById("calDayList").insertAdjacentHTML("beforeend", note);
    } else document.getElementById("calDayList").innerHTML = note;
    return;
  }
  if (currentView === "calendar") renderCalendar();
}

function shiftCalendarMonth(delta) {
  ensureCalendarState();
  calMonth = new Date(calMonth.getFullYear(), calMonth.getMonth() + delta, 1);
  renderCalendar();
}

function selectCalendarDay(iso) {
  calSelected = iso;
  const [y, m] = iso.split("-").map(Number);
  if (y !== calMonth.getFullYear() || m - 1 !== calMonth.getMonth()) {
    calMonth = new Date(y, m - 1, 1);
  }
  renderCalendar();
}

function renderCalendar() {
  const year = calMonth.getFullYear();
  const month = calMonth.getMonth();
  const today = todayLocalStr();
  document.getElementById("calMonthLabel").textContent =
    MONTH_NAMES[month].charAt(0).toUpperCase() + MONTH_NAMES[month].slice(1) + " " + year;

  // Typer per datum (unika, i ordningen träning, tävling, annat)
  const typesByDate = {};
  (allRows || []).forEach(({ row }) => {
    const d = row[0];
    if (!typesByDate[d]) typesByDate[d] = new Set();
    typesByDate[d].add(activityType(row[1]));
  });
  const ORDER = ["training", "competition", "other"];
  const LABEL = { training: "träning", competition: "tävling", other: "annat" };

  // Rutnät: måndag först, 6 veckor om det behövs
  const first = new Date(year, month, 1);
  const offset = (first.getDay() + 6) % 7;
  const start = new Date(year, month, 1 - offset);
  const daysInMonth = new Date(year, month + 1, 0).getDate();
  const cells = Math.ceil((offset + daysInMonth) / 7) * 7;

  let html = "";
  for (let i = 0; i < cells; i++) {
    const d = new Date(start.getFullYear(), start.getMonth(), start.getDate() + i);
    const iso = localIsoDate(d);
    const types = typesByDate[iso] ? ORDER.filter(t => typesByDate[iso].has(t)) : [];
    const cls = ["cal-day"];
    if (d.getMonth() !== month) cls.push("cal-day--outside");
    if (iso === calSelected) cls.push("cal-day--selected");
    if (iso === today) cls.push("cal-day--today");
    const label = `${d.getDate()} ${MONTH_NAMES[d.getMonth()]}` +
      (types.length ? ", " + types.map(t => LABEL[t]).join(" och ") : "");
    html += `
      <button type="button" class="${cls.join(" ")}" data-date="${iso}" aria-label="${label}"${iso === calSelected ? ' aria-pressed="true"' : ""}>
        <span class="cal-num">${d.getDate()}</span>
        <span class="cal-dots">${types.map(t => `<span class="dot dot--${t}"></span>`).join("")}</span>
      </button>`;
  }
  const grid = document.getElementById("calGrid");
  grid.innerHTML = html;
  grid.querySelectorAll(".cal-day").forEach(btn => {
    btn.addEventListener("click", () => selectCalendarDay(btn.dataset.date));
  });

  // Summering: antal dagar per typ i visad månad
  const prefix = `${year}-${String(month + 1).padStart(2, "0")}-`;
  const counts = { training: 0, competition: 0, other: 0 };
  Object.keys(typesByDate).forEach(iso => {
    if (!iso.startsWith(prefix)) return;
    typesByDate[iso].forEach(t => { counts[t]++; });
  });
  const loaded = allRows !== null;
  document.getElementById("calSummaryLabel").textContent = `Dagar i ${MONTH_NAMES[month]}`;
  document.getElementById("calCountTraining").textContent = loaded ? counts.training : "–";
  document.getElementById("calCountCompetition").textContent = loaded ? counts.competition : "–";
  document.getElementById("calCountOther").textContent = loaded ? counts.other : "–";

  const [sy, sm, sd] = calSelected.split("-").map(Number);
  const selDate = new Date(sy, sm - 1, sd);
  const wd = WEEKDAY_NAMES[selDate.getDay()];
  document.getElementById("calDayTitle").textContent =
    `${wd.charAt(0).toUpperCase() + wd.slice(1)} ${sd} ${MONTH_NAMES[sm - 1]}`;

  if (!loaded) return; // "Laddar..." eller felmeddelande står kvar
  const list = document.getElementById("calDayList");
  const dayRows = allRows.filter(r => r.row[0] === calSelected);
  if (dayRows.length === 0) {
    list.innerHTML = `<p class="muted small">Inga pass den här dagen.</p>`;
    return;
  }
  list.innerHTML = dayRows.map(r => rowToCard(r.row, r.rowNumber)).join("");
  wireCardClicks(list, dayRows);
}

// ---------- Statistik ----------
// Beräknas ur hela loggboken. Pass i askar räknas om med vapnets askstorlek
// och markeras som uppskattning (≈). Samma siffror skrivs till fliken
// Statistik i arket, som värden och inte formler: formlers syntax beror på
// arkets språkinställning.
let lastStatsJson = null;   // senast skrivna innehåll, så att oförändrat inte skrivs om
let statsWriting = false;

function daysSince(iso) {
  const [y, m, d] = iso.split("-").map(Number);
  const then = new Date(y, m - 1, d);
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  return Math.round((today - then) / 86400000);
}

function relativeDays(n) {
  if (n <= 0) return "idag";
  if (n === 1) return "igår";
  if (n < 14) return `${n} dagar sedan`;
  if (n < 60) return `${Math.round(n / 7)} veckor sedan`;
  if (n < 730) return `${Math.round(n / 30.44)} mån sedan`;
  return `${Math.floor(n / 365.25)} år sedan`;
}

function formatCount(n, approx) {
  const s = Math.round(n).toLocaleString("sv-SE");
  return approx ? "≈ " + s : s;
}

// Samma tal som HTML, med ≈ i ett eget element så att det kan stylas.
function countHtml(n, approx) {
  return (approx ? `<span class="approx">≈</span>` : "") + formatCount(n, false);
}

function boxSizeFor(key) {
  const w = weaponsList.find(w => normalizeWeaponName(w.name) === key);
  return w ? (w.box || DEFAULT_BOX_SIZE) : DEFAULT_BOX_SIZE;
}

function shotsFor(amount, box) {
  const p = parseAmount(amount);
  if (p.unit === "skott") return { shots: p.value, approx: false };
  if (p.unit === "ask") return { shots: p.value * box, approx: true };
  return { shots: 0, approx: false };
}

function computeStats(rows) {
  const cut = new Date();
  cut.setFullYear(cut.getFullYear() - 1);
  const cutoff = localIsoDate(cut);

  const weapons = {};
  const sessions = new Set();
  const comps = new Set();
  const months = {};
  const medalYears = {}; // år -> { Guld, Silver, Brons }
  let since = null;
  let totalShots = 0;
  let totalApprox = false;

  rows.forEach(({ row }) => {
    const [date, activity, rawWeapon, amount] = row;
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return;
    const type = activityType(activity);
    if (!since || date < since) since = date;
    sessions.add(date + "|" + type);
    if (type === "competition") comps.add(date);

    const mk = date.slice(0, 7);
    if (!months[mk]) {
      months[mk] = { training: new Set(), competition: new Set(), other: new Set(), shots: 0 };
    }
    months[mk][type].add(date);

    // En medalj per rad, och en rad per vapen och tävlingspass.
    const { medal } = rowResult(row);
    if (medal) {
      const yk = date.slice(0, 4);
      if (!medalYears[yk]) medalYears[yk] = { Guld: 0, Silver: 0, Brons: 0 };
      medalYears[yk][medal]++;
    }

    // Annat-aktiviteter utan mängd (t.ex. äldre rader med fritext i
    // vapenkolumnen) räknas inte som vapen.
    const key = normalizeWeaponName(rawWeapon);
    if (!key || (type === "other" && parseAmount(amount).unit === null)) return;
    const { shots, approx } = shotsFor(amount, boxSizeFor(key));
    totalShots += shots;
    if (approx) totalApprox = true;
    months[mk].shots += shots;

    if (!weapons[key]) {
      weapons[key] = { name: key, pass: 0, pass12: 0, shots: 0, shots12: 0,
        approx: false, approx12: false, last: date, first: date };
    }
    const w = weapons[key];
    w.pass++;
    w.shots += shots;
    if (approx) w.approx = true;
    if (date > cutoff) {
      w.pass12++;
      w.shots12 += shots;
      if (approx) w.approx12 = true;
    }
    if (date > w.last) w.last = date;
    if (date < w.first) w.first = date;
  });

  return {
    since,
    passCount: sessions.size,
    compCount: comps.size,
    totalShots,
    totalApprox,
    weapons: Object.values(weapons).sort((a, b) =>
      b.last.localeCompare(a.last) || a.name.localeCompare(b.name, "sv")),
    months: Object.keys(months).sort().reverse().map(k => ({
      month: k,
      training: months[k].training.size,
      competition: months[k].competition.size,
      other: months[k].other.size,
      shots: months[k].shots
    })),
    medalYears: Object.keys(medalYears).sort().reverse().map(y => ({ year: y, ...medalYears[y] }))
  };
}

async function loadStats() {
  const list = document.getElementById("statsWeaponList");
  if (!appReady) { list.innerHTML = noSheetHtml(); return; }
  if (!allRows) list.innerHTML = `<p class="muted small">Laddar...</p>`;
  let rows;
  try {
    rows = await ensureAllRows();
  } catch (e) {
    const note = readErrorHtml(e, allRows && allRowsAt);
    if (allRows) {
      renderStats(computeStats(allRows));
      list.insertAdjacentHTML("beforeend", note);
    } else list.innerHTML = note;
    return;
  }
  if (currentView !== "stats") return;
  const stats = computeStats(rows);
  renderStats(stats);
  writeStatsSheet(stats);
}

function renderStats(stats) {
  document.getElementById("statsSince").textContent = stats.since ? `Sedan ${stats.since}` : "";
  document.getElementById("statsPass").textContent = formatCount(stats.passCount, false);
  document.getElementById("statsShots").innerHTML = countHtml(stats.totalShots, stats.totalApprox);
  document.getElementById("statsComps").textContent = formatCount(stats.compCount, false);
  renderMedalStats(stats.medalYears);

  const list = document.getElementById("statsWeaponList");
  if (stats.weapons.length === 0) {
    list.innerHTML = `<p class="muted small">Inga pass med vapen loggade ännu.</p>`;
    return;
  }
  const column = (pass, shots, approx) => `
        <div class="stat-num"><b>${formatCount(pass, false)}</b> pass<small>${countHtml(shots, approx)} skott</small></div>`;
  list.innerHTML = stats.weapons.map(w => `
      <div class="stat-row">
        <div>
          <span class="stat-name">${escapeHtml(w.name)}</span>
          <span class="stat-last">${relativeDays(daysSince(w.last))}</span>
        </div>${column(w.pass, w.shots, w.approx)}${column(w.pass12, w.shots12, w.approx12)}
      </div>`).join("");
}

// Medaljer per år, nyast först. Visas bara när det finns minst en.
function renderMedalStats(years) {
  const block = document.getElementById("statsMedalBlock");
  block.classList.toggle("hidden", years.length === 0);
  if (years.length === 0) return;
  const order = ["Guld", "Silver", "Brons"];
  document.getElementById("statsMedalList").innerHTML = years.map(y => `
    <div class="medal-year">
      <span class="medal-year-label">${escapeHtml(y.year)}</span>
      ${order.map(m => `
        <span class="medal-count${y[m] ? "" : " medal-count--zero"}" aria-label="${y[m]} ${m.toLowerCase()}">
          ${medalDot(m)}<span>${y[m]}</span>
        </span>`).join("")}
    </div>`).join("");
}

// Fliken Statistik ägs av appen och skrivs om helt. Fel här påverkar inte
// statistiken i appen och visas därför inte.
async function writeStatsSheet(stats) {
  const table = [
    ["Vapen", "Pass", "Pass 12 mån", "Skott", "Skott 12 mån", "Senast"],
    ...stats.weapons.map(w => [w.name, w.pass, w.pass12, Math.round(w.shots), Math.round(w.shots12), w.last]),
    [],
    ["Månad", "Träning (dagar)", "Tävling (dagar)", "Annat (dagar)", "Skott"],
    ...stats.months.map(m => [m.month, m.training, m.competition, m.other, Math.round(m.shots)]),
    [],
    ...(stats.medalYears.length ? [
      ["År", "Guld", "Silver", "Brons"],
      ...stats.medalYears.map(y => [y.year, y.Guld, y.Silver, y.Brons]),
      []
    ] : []),
    ["Skott från pass i askar är beräknade med askstorleken i fliken Vapen."]
  ];
  const json = JSON.stringify(table);
  if (json === lastStatsJson || statsWriting) return;

  const now = new Date();
  const stamp = `${todayLocalStr()} ${String(now.getHours()).padStart(2, "0")}:${String(now.getMinutes()).padStart(2, "0")}`;
  const values = [
    ["Statistik"],
    [`Skapas och skrivs om av Skyttelogg varje gång statistiken öppnas i appen. Ändra inget här – bygg egna beräkningar i en annan flik. Senast uppdaterad ${stamp}.`],
    [],
    ...table
  ];

  const id = spreadsheetId;
  statsWriting = true;
  try {
    if (statsSheetGridId === null) {
      try {
        const result = await sheetsFetch(`${id}:batchUpdate`, {
          method: "POST",
          body: JSON.stringify({ requests: [{ addSheet: { properties: { title: STATS_TAB_NAME } } }] })
        });
        statsSheetGridId = result.replies[0].addSheet.properties.sheetId;
      } catch (e) {
        if (!/already exists|finns redan/i.test(e.message || "")) throw e;
        await loadSheetMeta(); // skapad från en annan enhet under tiden
      }
    }
    try { await ensureProtections(); } catch (e) { /* ej kritiskt */ }
    await sheetsFetch(`${id}/values/${a1(STATS_TAB_NAME, "A:Z")}:clear`, { method: "POST", body: "{}" });
    await sheetsFetch(
      `${id}/values/${a1(STATS_TAB_NAME, "A1")}?valueInputOption=RAW`,
      { method: "PUT", body: JSON.stringify({ values }) }
    );
    if (id === spreadsheetId) lastStatsJson = json;
  } catch (e) {
    /* ignoreras */
  } finally {
    statsWriting = false;
  }
}

// ---------- Skriva ----------
async function appendRows(rows) {
  await sheetsFetch(
    `${spreadsheetId}/values/${a1(sheetTitle, "A:H")}:append?valueInputOption=USER_ENTERED`,
    { method: "POST", statusOnly: true, body: JSON.stringify({ values: rows.map(sanitizeRow) }) }
  );
}

async function sortSheetByDateDesc() {
  await sheetsFetch(`${spreadsheetId}:batchUpdate`, {
    method: "POST",
    body: JSON.stringify({
      requests: [{
        sortRange: {
          range: {
            sheetId: sheetGridId,
            startRowIndex: 1,   // hoppa över rubrikraden
            startColumnIndex: 0
            // Inget endColumnIndex: hela raden sorteras, så att kolumner efter
            // F (appens egna och användarens) följer med rätt pass.
          },
          sortSpecs: [{ dimensionIndex: 0, sortOrder: "DESCENDING" }]
        }
      }]
    })
  });
}

// ---------- Kö ----------
// Varje pass sparas först på enheten och skickas sedan till arket. Det
// försvinner ur kön först när Google har bekräftat raden.
function getQueue() {
  try { return JSON.parse(localStorage.getItem(QUEUE_KEY) || "[]"); }
  catch (e) { return []; }
}

function setQueue(queue) {
  localStorage.setItem(QUEUE_KEY, JSON.stringify(queue));
  updateQueueBadge();
}

// Kön läses om vid varje ändring: ett nytt pass kan ha lagts till medan ett
// annat skickades.
function updateQueued(id, fields) {
  setQueue(getQueue().map(q => (q.id === id ? { ...q, ...fields } : q)));
}
function removeQueued(id) {
  setQueue(getQueue().filter(q => q.id !== id));
}

function updateQueueBadge() {
  const queue = getQueue();
  document.getElementById("queueRow").classList.toggle("hidden", queue.length === 0);
  if (queue.length > 0) {
    document.getElementById("queueTitle").textContent = queue.length === 1
      ? queuedTitle(queue[0].rows) : `${queue.length} pass i telefonen`;
    document.getElementById("queueStatus").textContent = queueStatus(queue.length);
  }
  renderRecent();
}

function queuedTitle(rows) {
  const [, activity, weapon, amount] = queuedRow(rows[0]);
  return (rows.length > 1 ? [activity, `${rows.length} vapen`] : [activity, weapon, amount])
    .filter(Boolean).join(" · ");
}

// Var passen är och vad som krävs för att de ska skickas.
function queueStatus(n) {
  const e = lastSyncError;
  const here = n === 1 ? "I telefonen. " : "";
  if (!tokenIsValid()) return here + "Skickas när du har loggat in.";
  if (contactLost) return here + "Skickas när du har täckning.";
  if (syncRun || connectRun) return "Sparat i telefonen. Skickar...";
  if (e && isSheetUnreachable(e)) return here + "Appen kommer inte åt arket. Se Meny → Ark.";
  if (e && e.status && e.status !== 429 && e.status < 500) return here + "Arket tog inte emot. Appen försöker igen.";
  return here + "Skickas när du har täckning.";
}

// ---------- Kontakt ----------
// Bygger på hur anropen till arket faktiskt går. Webbläsarens egen signal
// används bara åt ena hållet: "offline" stämmer, "online" lovar ingenting.
let contactLost = false;

function setContactLost(lost) {
  if (lost === contactLost) return;
  contactLost = lost;
  document.querySelector(".topbar").classList.toggle("no-contact", lost);
  document.querySelector(".contact-label").textContent = lost ? "Ingen anslutning" : "";
  updateQueueBadge();
}

// Returnerar passets id, eller null om enheten inte kunde spara det.
function queueRows(rows) {
  const id = Date.now() + "-" + Math.random().toString(36).slice(2);
  try {
    setQueue([...getQueue(), { id, rows }]);
  } catch (e) { return null; }
  return id;
}

// Räknar rader per datum, aktivitet och mängd. Vapen och notering tas inte med,
// eftersom Sheets kan tolka om dem (".22" blir ett tal).
function countRows(rows) {
  const counts = {};
  rows.forEach(r => {
    const key = [r[0], r[1], r[3]].map(c => String(c === undefined ? "" : c).trim().toLowerCase()).join("|");
    counts[key] = (counts[key] || 0) + 1;
  });
  return counts;
}

// Arket äger inte längre G/H: resultatet läggs i noteringen i stället för i
// kolumner som används till annat.
function fitRow(row) {
  if (resultColumnsFree || row.length <= 6) return row;
  const extra = [String(row[6] || "").replace(/^'/, ""), row[7]].filter(Boolean).join(" · ");
  return [...row.slice(0, 5), [row[5], extra].filter(Boolean).join(" · ")];
}

// Skickar ett köat pass. Bryts förbindelsen vet vi inte om raden hann sparas.
// Därför noteras före första försöket hur många likadana rader arket har, och
// ett nytt försök skickar bara om de inte har blivit fler.
async function sendQueued(item) {
  const rows = item.rows.map(fitRow);
  const now = countRows(await readLogRows("A2:D"));
  const own = countRows(rows);
  const retry = item.tried && item.sheet === spreadsheetId && item.before;
  if (retry && Object.keys(own).every(k => (now[k] || 0) >= (item.before[k] || 0) + own[k])) return;
  if (!retry) {
    const before = {};
    Object.keys(own).forEach(k => { before[k] = now[k] || 0; });
    updateQueued(item.id, { tried: true, sheet: spreadsheetId, before });
  }
  try {
    await appendRows(rows);
  } catch (e) {
    // Avvisat av Google (4xx): raden är säkert inte sparad.
    if (e.authExpired || (e.status >= 400 && e.status < 500)) updateQueued(item.id, { tried: false });
    throw e;
  }
}

let syncRun = null;       // pågående synk, delas av alla som anropar
let lastSyncError = null; // varför kön inte tömdes, null = den tömdes

// Skickar kön och returnerar antalet skickade pass.
function trySyncQueue() {
  if (!appReady || !tokenIsValid() || !spreadsheetId || connectRun) return Promise.resolve(0);
  if (!syncRun) {
    syncRun = runSync().finally(() => { syncRun = null; updateQueueBadge(); });
    updateQueueBadge();
  }
  return syncRun;
}

async function runSync() {
  let sent = 0;
  lastSyncError = null;
  for (let item; (item = getQueue()[0]);) {
    try {
      await sendQueued(item);
    } catch (e) {
      lastSyncError = e;
      break;
    }
    removeQueued(item.id);
    sent++;
  }
  if (sent) {
    try { await sortSheetByDateDesc(); } catch (e) { /* ej kritiskt */ }
    refreshData();
  }
  return sent;
}

// ---------- Datum för nytt pass ----------
// Idag · Igår · Välj datum. Ett eget datum som råkar vara idag eller igår
// markerar motsvarande val.
function shortDate(iso) {
  const [y, m, d] = iso.split("-").map(Number);
  const s = `${d}/${m}`;
  return y === new Date().getFullYear() ? s : `${s} ${y}`;
}

function setLogDate(kind, iso) {
  const today = todayLocalStr();
  const y = new Date();
  y.setDate(y.getDate() - 1);
  const yesterday = localIsoDate(y);
  if (kind === "today") iso = today;
  if (kind === "yesterday") iso = yesterday;
  if (iso === today) kind = "today";
  else if (iso === yesterday) kind = "yesterday";

  document.getElementById("dateInput").value = iso;
  document.getElementById("dateLineDay").textContent =
    kind === "today" ? "Idag" : kind === "yesterday" ? "Igår" : weekdayName(iso);
  document.getElementById("dateLineDate").textContent = shortDate(iso);
  [["dateTodayBtn", "today"], ["dateYesterdayBtn", "yesterday"], ["datePickBtn", "custom"]].forEach(([id, k]) => {
    const btn = document.getElementById(id);
    btn.classList.toggle("active", kind === k);
    btn.setAttribute("aria-pressed", kind === k ? "true" : "false");
  });
  updateRecentBlock();
}

function weekdayName(iso) {
  const [y, m, d] = iso.split("-").map(Number);
  const s = new Date(y, m - 1, d).toLocaleDateString("sv-SE", { weekday: "long" });
  return s[0].toUpperCase() + s.slice(1);
}

// Har användaren börjat fylla i ett pass? Används även av update.js.
function formStarted() {
  return weaponLines.length > 0 ||
    ["noteInput", "activityTypeInput"].some(id => document.getElementById(id).value.trim());
}

// Senaste göms medan ett pass fylls i, så att formuläret får skärmen för sig
// själv. Typ och datum räknas också som ifyllda här, men inte i formStarted:
// där avgör svaret vilket datum passet får efter midnatt.
function updateRecentBlock() {
  const away = formStarted() || currentMode !== "training" ||
    document.getElementById("dateInput").value !== todayLocalStr();
  const block = document.getElementById("recentBlock");
  if (block.classList.contains("recent-block--away") === away) return;
  // Utan listan blir sidan kortare. Är den scrollad behåller vyn den höjd som
  // behövs, annars flyttar sig formuläret under fingret.
  const view = document.getElementById("viewLog");
  const below = document.documentElement.scrollHeight - window.innerHeight - window.scrollY;
  view.style.minHeight = away && currentView === "log" && window.scrollY > 0
    ? `${view.offsetHeight - below}px` : "";
  block.classList.toggle("recent-block--away", away);
}

// Appen kan ligga öppen i bakgrunden över midnatt. Då får raden inte säga Idag
// om gårdagen. Ett tomt formulär följer med till den nya dagen, ett påbörjat
// behåller sitt datum och visar rätt dag.
function refreshLogDate() {
  const wasToday = document.getElementById("dateLineDay").textContent === "Idag";
  const iso = document.getElementById("dateInput").value;
  if (wasToday && iso === todayLocalStr()) return;
  if (wasToday && !formStarted()) setLogDate("today");
  else setLogDate("custom", iso);
}

// ---------- Rader som fälls ut ----------
let openLine = null; // högst en rad är öppen åt gången

function toggleLine(line) {
  if (openLine === line) return closeLine();
  closeLine();
  openLine = line;
  line.classList.add("open");
  line.querySelector(".line-btn").setAttribute("aria-expanded", "true");
}

function closeLine() {
  if (!openLine) return;
  openLine.classList.remove("open");
  openLine.querySelector(".line-btn").setAttribute("aria-expanded", "false");
  openLine = null;
}

// ---------- Vapen ----------
// Varje valt vapen är en rad i formuläret, precis som i arket. Övriga vapen
// ligger som knappar under. Mängden anges i askar (stegare, ½-steg) eller skott
// (sifferfält). Förval vid val: senast använda enhet för vapnet, härledd ur
// redan inlästa loggrader, annars sparad lokalt, annars askar. Radformatet i
// arket är oförändrat ("2 askar", "½ ask", "20 skott").
const UNIT_ICON = '<svg viewBox="0 0 24 24" aria-hidden="true"><polyline points="17 1 21 5 17 9"></polyline><path d="M3 11V9a4 4 0 0 1 4-4h14"></path><polyline points="7 23 3 19 7 15"></polyline><path d="M21 13v2a4 4 0 0 1-4 4H3"></path></svg>';
const LINE_CHEV = '<svg class="line-chev" viewBox="0 0 14 14" aria-hidden="true"><path d="M2 5l5 5 5-5"></path></svg>';

let builtWeapons = "";  // vapenlistan som knapparna visar just nu
let weaponLines = [];   // valda vapen: { el, name, custom, unit, val, shots, result, medal }
let weaponLineId = 0;

function weaponSignature() {
  return JSON.stringify(weaponsList.map(w => [w.name, w.box, w.hidden]));
}

// Ritar knapparna för de vapen som inte är valda.
function buildWeaponList() {
  builtWeapons = weaponSignature();
  const container = document.getElementById("weaponList");
  container.innerHTML = "";
  const picked = new Set(weaponLines.filter(l => !l.custom).map(l => l.name));
  weaponsList.filter(w => !w.hidden && !picked.has(w.name)).forEach(w => {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "weapon-btn";
    btn.textContent = w.name;
    btn.addEventListener("click", () => addWeaponLine(w.name));
    container.appendChild(btn);
  });
  const other = document.createElement("button");
  other.type = "button";
  other.className = "weapon-btn weapon-btn--custom";
  other.textContent = "+ Annat vapen";
  other.addEventListener("click", () => addWeaponLine("", true));
  container.appendChild(other);
  refreshForm();
}

// Askstorlek, typ av pass och om arket tar emot resultat kan ha ändrats.
function refreshForm() {
  weaponLines.forEach(updateWeaponLine);
  updateLogButton();
}

// Nya rader läggs sist, så att det som redan är valt inte flyttar sig.
function addWeaponLine(name, custom = false) {
  const line = {
    el: document.createElement("div"), name, custom,
    unit: preferredUnit(name), val: 1, shots: "", result: "", medal: ""
  };
  const panelId = `weaponPanel${++weaponLineId}`;
  line.el.className = "line weapon-line" + (custom ? " weapon-line--custom" : "");
  line.el.innerHTML = `
    ${custom ? `<div class="line-field line-field--name">
      <input type="text" class="line-input custom-name" placeholder="Vapnets namn" aria-label="Vapnets namn">
      <span class="line-side" aria-hidden="true"></span>
      <button type="button" class="line-close" aria-label="Stäng raden">${LINE_CHEV}</button>
    </div>` : ""}
    <button type="button" class="line-btn" aria-expanded="false" aria-controls="${panelId}">
      <span class="line-main line-main--weapon"></span>
      <span class="line-side"></span>
      ${LINE_CHEV}
      <span class="line-sub hidden"></span>
    </button>
    <div id="${panelId}" class="line-panel">
      <div class="line-controls">
        <span class="stepper">
          <button type="button" class="step-btn" data-delta="-0.5" aria-label="Minska">−</button>
          <span class="step-value"><span class="step-amount"></span><span class="step-approx"></span></span>
          <button type="button" class="step-btn" data-delta="0.5" aria-label="Öka">+</button>
        </span>
        <input type="number" class="input shots-input" inputmode="numeric" min="1" placeholder="Antal skott" aria-label="Antal skott">
        <button type="button" class="unit-pill" aria-label="Byt enhet"><span class="unit-text"></span>${UNIT_ICON}</button>
        <button type="button" class="remove-line">Ta bort</button>
      </div>
      <div class="line-result hidden">
        <label class="result-field">
          <input type="text" class="input result-input" maxlength="60" placeholder="Poäng eller placering">
          <span>Resultat</span>
        </label>
        ${medalSwitchHtml("Medalj")}
      </div>
    </div>`;
  wireWeaponLine(line);
  weaponLines.push(line);
  document.getElementById("weaponLines").appendChild(line.el);
  buildWeaponList();
  toggleLine(line.el);
  // Knappen som trycktes finns inte längre: fokus följer med till raden.
  line.el.querySelector(custom ? ".custom-name" : ".line-btn").focus({ preventScroll: !custom });
}

function wireWeaponLine(line) {
  const find = sel => line.el.querySelector(sel);
  const changed = () => { updateWeaponLine(line); updateLogButton(); };
  find(".line-btn").addEventListener("click", () => toggleLine(line.el));
  if (line.custom) {
    const name = find(".custom-name");
    name.addEventListener("input", () => { line.name = name.value.trim(); changed(); });
    name.addEventListener("keydown", e => { if (e.key === "Enter") { e.preventDefault(); name.blur(); } });
    find(".line-close").addEventListener("click", () => {
      closeLine();
      find(".line-btn").focus({ preventScroll: true });
    });
  }
  line.el.querySelectorAll(".step-btn").forEach(btn => {
    btn.addEventListener("click", () => {
      line.val = Math.min(10, Math.max(0.5, line.val + parseFloat(btn.dataset.delta)));
      changed();
    });
  });
  const shots = find(".shots-input");
  shots.addEventListener("input", () => { line.shots = shots.value; changed(); });
  // Byte av enhet nollställer mängden (1 ask / tomt skottfält).
  find(".unit-pill").addEventListener("click", () => {
    line.unit = line.unit === "skott" ? "ask" : "skott";
    line.val = 1;
    line.shots = shots.value = "";
    changed();
    if (line.unit === "skott") shots.focus();
  });
  find(".remove-line").addEventListener("click", () => removeWeaponLine(line));
  const result = find(".result-input");
  result.addEventListener("input", () => { line.result = result.value; changed(); });
  const medals = find(".medal-switch");
  setMedalSwitch(medals, "");
  wireMedalSwitch(medals, medal => { line.medal = medal; changed(); });
}

function removeWeaponLine(line) {
  if (openLine === line.el) closeLine();
  weaponLines = weaponLines.filter(l => l !== line);
  line.el.remove();
  buildWeaponList();
  const btns = Array.from(document.querySelectorAll("#weaponList .weapon-btn"));
  (btns.find(b => b.textContent === line.name) || btns[btns.length - 1]).focus({ preventScroll: true });
}

function clearWeaponLines() {
  if (openLine && openLine.classList.contains("weapon-line")) closeLine();
  weaponLines.forEach(l => l.el.remove());
  weaponLines = [];
}

// Mängden så som den skrivs i arket. Tom sträng när antal skott saknas.
function lineAmount(line) {
  if (line.unit !== "skott") return amountText(line.val);
  const shots = parseInt(line.shots, 10);
  return shots > 0 ? `${shots} skott` : "";
}

function usesResults() {
  return currentMode === "competition" && resultColumnsFree;
}

function updateWeaponLine(line) {
  const find = sel => line.el.querySelector(sel);
  const amount = lineAmount(line);
  const main = find(".line-main");
  main.textContent = line.name || "Vapnets namn";
  main.classList.toggle("line-missing", !line.name);
  line.el.querySelectorAll(".line-side").forEach(side => {
    side.textContent = amount || "Antal?";
    side.classList.toggle("line-missing", !amount);
  });

  line.el.dataset.unit = line.unit;
  find(".step-amount").textContent = fractionText(line.val);
  find(".unit-text").textContent = line.unit === "skott" ? "skott" : "askar";
  // "≈ N skott" bara för vapen med askstorlek i listan.
  const key = normalizeWeaponName(line.name);
  const w = key && weaponsList.find(x => normalizeWeaponName(x.name) === key);
  find(".step-approx").textContent = w
    ? `≈ ${formatCount(line.val * (w.box || DEFAULT_BOX_SIZE), false)} skott` : "";

  // Resultat och medalj, bara för tävling
  find(".line-result").classList.toggle("hidden", !usesResults());
  const sub = find(".line-sub");
  const text = [line.result.trim(), line.medal].filter(Boolean).join(" · ");
  sub.classList.toggle("hidden", !usesResults());
  sub.classList.toggle("line-missing", !text);
  sub.innerHTML = text ? medalDot(line.medal) + escapeHtml(text) : "+ Resultat";
}

function loadUnitPrefs() {
  try { return JSON.parse(localStorage.getItem(UNIT_PREF_KEY) || "{}") || {}; }
  catch (e) { return {}; }
}

function saveUnitPrefs(rows) {
  const prefs = loadUnitPrefs();
  rows.forEach(r => {
    const key = normalizeWeaponName(r[2]);
    const unit = parseAmount(r[3]).unit;
    if (key && unit) prefs[key] = unit;
  });
  try { localStorage.setItem(UNIT_PREF_KEY, JSON.stringify(prefs)); } catch (e) { /* ignoreras */ }
}

// Senast använda enhet: inlästa loggrader (nyast först) → lokalt sparad → askar.
function preferredUnit(name) {
  const key = normalizeWeaponName(name);
  if (!key) return "ask";
  const fromRows = list => {
    for (const row of list) {
      if (normalizeWeaponName(row[2]) !== key) continue;
      const unit = parseAmount(row[3]).unit;
      if (unit) return unit;
    }
    return null;
  };
  let unit = null;
  if (allRows) unit = fromRows(allRows.map(r => r.row));
  if (!unit) {
    const cached = Object.keys(rowCache).map(Number).sort((a, b) => a - b).map(n => rowCache[n]);
    unit = fromRows(cached);
  }
  return unit || loadUnitPrefs()[key] || "ask";
}

// ---------- Logga-knappen ----------

function updateLogButton() {
  const btn = document.getElementById("logBtn");
  let missing = "";
  if (currentMode === "other") {
    btn.textContent = "Logga pass";
    btn.disabled = !document.getElementById("activityTypeInput").value.trim();
  } else {
    // Knappen säger vad som saknas. En rad som syns får aldrig hoppas över.
    if (weaponLines.length === 0) missing = "Välj vapen för att logga";
    else if (weaponLines.some(l => !l.name)) missing = "Skriv vapnets namn för att logga";
    else if (weaponLines.some(l => !lineAmount(l))) missing = "Ange antal skott för att logga";
    btn.textContent = missing || `Logga pass · ${weaponLines.length} vapen`;
    btn.disabled = !!missing;
  }
  document.getElementById("resultBlocked").classList.toggle("hidden",
    currentMode !== "competition" || resultColumnsFree || weaponLines.length === 0);
  updateRecentBlock();
  document.dispatchEvent(new Event("formchange")); // update.js
}

// ---------- Medaljväljare ----------
function medalSwitchHtml(label) {
  const options = ["", "Brons", "Silver", "Guld"];
  return `<div class="medal-switch" role="radiogroup" aria-label="${escapeHtml(label)}">` +
    options.map(m => `<button type="button" class="medal-btn${m ? " medal-btn--" + MEDAL_CLASS[m] : ""}" data-medal="${m}" role="radio" aria-checked="false">${m || "Ingen"}</button>`).join("") +
    `</div>`;
}

function setMedalSwitch(sw, medal) {
  sw.querySelectorAll(".medal-btn").forEach(b => {
    const on = b.dataset.medal === medal;
    b.classList.toggle("active", on);
    b.setAttribute("aria-checked", on ? "true" : "false");
  });
}

function getMedalSwitch(sw) {
  const b = sw.querySelector(".medal-btn.active");
  return b ? b.dataset.medal : "";
}

function wireMedalSwitch(sw, onChange) {
  sw.addEventListener("click", e => {
    const b = e.target.closest(".medal-btn");
    if (!b) return;
    setMedalSwitch(sw, b.dataset.medal);
    if (onChange) onChange(b.dataset.medal);
  });
}

// ---------- Tema ----------
function hexToRgbTriple(hex) {
  const h = hex.replace("#", "");
  const r = parseInt(h.substr(0, 2), 16);
  const g = parseInt(h.substr(2, 2), 16);
  const b = parseInt(h.substr(4, 2), 16);
  return `${r}, ${g}, ${b}`;
}

function darkenHex(hex, factor) {
  const h = hex.replace("#", "");
  const toHex = n => Math.max(0, Math.min(255, Math.round(n))).toString(16).padStart(2, "0");
  const r = parseInt(h.substr(0, 2), 16) * factor;
  const g = parseInt(h.substr(2, 2), 16) * factor;
  const b = parseInt(h.substr(4, 2), 16) * factor;
  return `#${toHex(r)}${toHex(g)}${toHex(b)}`;
}

function applyThemeColors(hex, dim, rgb, id) {
  const root = document.documentElement.style;
  root.setProperty("--brass", hex);
  root.setProperty("--brass-dim", dim);
  root.setProperty("--brass-rgb", rgb);
  currentThemeId = id;
  updateActiveSwatch();
}

function selectPresetTheme(id) {
  const t = THEMES.find(t => t.id === id);
  if (!t) return;
  applyThemeColors(t.hex, t.dim, t.rgb, t.id);
  localStorage.setItem(THEME_KEY, JSON.stringify({ id: t.id, hex: t.hex }));
}

// Relativ luminans enligt WCAG.
function luminance(hex) {
  const [r, g, b] = hexToRgbTriple(hex).split(", ").map(v => {
    const c = Number(v) / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

// En egen färg justeras stegvis till ett läsbart intervall. För mörk: texten
// på knapparna går inte att läsa. För ljus: menyns text syns dåligt när en
// fylld knapp ligger under glaset. Vald färg sparas oförändrad.
const ACCENT_MIN_LUM = 0.22;
const ACCENT_MAX_LUM = 0.62;

function readableAccent(hex) {
  const mix = (h, target) => "#" + hexToRgbTriple(h).split(", ")
    .map(v => Math.round(Number(v) + (target - Number(v)) * 0.05).toString(16).padStart(2, "0")).join("");
  let out = hex;
  for (let i = 0; i < 60 && luminance(out) < ACCENT_MIN_LUM; i++) out = mix(out, 255);
  for (let i = 0; i < 60 && luminance(out) > ACCENT_MAX_LUM; i++) out = mix(out, 0);
  return out;
}

function applyCustomTheme(hex) {
  const accent = readableAccent(hex);
  applyThemeColors(accent, darkenHex(accent, 0.62), hexToRgbTriple(accent), "custom");
}

function selectCustomTheme(hex) {
  if (!isHexColor(hex)) return;
  applyCustomTheme(hex);
  localStorage.setItem(THEME_KEY, JSON.stringify({ id: "custom", hex }));
}

function getSavedTheme() {
  try { return JSON.parse(localStorage.getItem(THEME_KEY) || "null"); }
  catch (e) { return null; }
}

function loadSavedTheme() {
  const saved = getSavedTheme();
  if (!saved) return;

  if (saved.id === "custom" && isHexColor(saved.hex)) {
    applyCustomTheme(saved.hex);
  } else {
    // Förinställda teman läses från THEMES, så ändrade färgvärden slår
    // igenom även för tidigare sparade val.
    const t = THEMES.find(t => t.id === saved.id);
    if (t) applyThemeColors(t.hex, t.dim, t.rgb, t.id);
  }
}

// ---------- Solläge ----------
// Svartvitt i hela appen. Färgerna finns i style.css, under data-sun på <html>.
// theme-color är telefonens statusfält.
const SUN_BAR_COLOR = { black: "#050608", light: "#FFFFFF" };
const DEFAULT_BAR_COLOR = document.querySelector('meta[name="theme-color"]').content;

function applySunMode(mode) {
  if (!SUN_BAR_COLOR[mode]) mode = "";
  if (mode) document.documentElement.dataset.sun = mode;
  else delete document.documentElement.dataset.sun;
  document.querySelector('meta[name="theme-color"]').content = SUN_BAR_COLOR[mode] || DEFAULT_BAR_COLOR;
  document.querySelectorAll(".sun-btn").forEach(btn => {
    const active = btn.dataset.sunMode === mode;
    btn.classList.toggle("active", active);
    btn.setAttribute("aria-pressed", active ? "true" : "false");
  });
  document.getElementById("menuThemeSun").classList.toggle("hidden", !mode);
  document.getElementById("themeSunNote").classList.toggle("hidden", !mode);
}

function selectSunMode(mode) {
  applySunMode(mode);
  try {
    if (mode) localStorage.setItem(SUN_KEY, mode);
    else localStorage.removeItem(SUN_KEY);
  } catch (e) { /* gäller tills appen stängs */ }
}

function renderThemeSwatches() {
  const container = document.getElementById("themeSwatches");
  const saved = getSavedTheme();
  const customHex = currentThemeId === "custom" && saved && isHexColor(saved.hex)
    ? saved.hex
    : "#C4915E";

  container.innerHTML = THEMES.map(t => `
    <button type="button" class="theme-swatch" data-theme="${t.id}" style="background:${t.hex}" title="${t.name}" aria-label="${t.name}"></button>
  `).join("") + `
    <label class="theme-swatch theme-swatch--custom" title="Egen färg" aria-label="Egen färg">
      <input type="color" id="customThemeInput" value="${customHex}">
    </label>
  `;

  container.querySelectorAll(".theme-swatch[data-theme]").forEach(btn => {
    btn.addEventListener("click", () => selectPresetTheme(btn.dataset.theme));
  });
  document.getElementById("customThemeInput").addEventListener("input", e => {
    selectCustomTheme(e.target.value);
  });
  updateActiveSwatch();
}

function updateActiveSwatch() {
  document.querySelectorAll(".theme-swatch[data-theme]").forEach(btn => {
    btn.classList.toggle("active", btn.dataset.theme === currentThemeId);
  });
  const customSwatch = document.querySelector(".theme-swatch--custom");
  if (customSwatch) customSwatch.classList.toggle("active", currentThemeId === "custom");
}

function openThemeOverlay() {
  renderThemeSwatches();
  showPanel("themeOverlay", closeThemeOverlay);
}
function closeThemeOverlay() {
  hidePanel("themeOverlay");
}

// ---------- Installera som app ----------
// Kortet i Logga-vyn och raden i Meny visas bara när appen kan installeras
// men inte redan körs installerad. Android (Chrome, Edge, Samsung Internet)
// skickar beforeinstallprompt och får en riktig knapp. iOS har inget
// motsvarande API, där visas instruktionen för Dela-menyn (i iOS 26
// under •••). Övriga
// webbläsare får ingenting. "Inte nu" döljer kortet en tid, menyraden finns
// kvar.
const INSTALL_SNOOZE_DAYS = 30;
let deferredInstallPrompt = null;

function isStandalone() {
  return window.matchMedia("(display-mode: standalone)").matches ||
    window.navigator.standalone === true;
}

// iPadOS utger sig för att vara en Mac, men har pekskärm.
function isIos() {
  const ua = navigator.userAgent;
  return /iPhone|iPad|iPod/.test(ua) || (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1);
}

// "prompt" (Android), "ios" eller null när inget ska visas.
function installMode() {
  if (isStandalone() || inAppBrowser()) return null;
  if (deferredInstallPrompt) return "prompt";
  if (isIos()) return "ios";
  return null;
}

function installHintSnoozed() {
  try {
    return Number(localStorage.getItem(INSTALL_HINT_KEY) || 0) > Date.now();
  } catch (e) {
    return false;
  }
}

function renderInstallHint() {
  const mode = installMode();
  document.getElementById("menuInstallBtn").classList.toggle("hidden", !mode);
  const card = document.getElementById("installCard");
  if (!mode || installHintSnoozed()) {
    card.classList.add("hidden");
    return;
  }
  const ios = mode === "ios";
  document.getElementById("installTitle").textContent =
    ios ? "Lägg Skyttelogg på hemskärmen" : "Installera Skyttelogg";
  document.getElementById("installText").textContent = ios
    ? "Då startar den som en egen app med egen ikon, och appens inställningar ligger kvar även om du inte loggar på ett tag."
    : "Då startar den som en egen app med egen ikon, utan webbläsarens adressfält.";
  document.getElementById("installIosStep").classList.toggle("hidden", !ios);
  document.getElementById("installBtn").classList.toggle("hidden", ios);
  card.classList.remove("hidden");
}

function snoozeInstallHint() {
  try {
    localStorage.setItem(INSTALL_HINT_KEY, String(Date.now() + INSTALL_SNOOZE_DAYS * 86400000));
  } catch (e) { /* ignoreras, kortet döljs ändå tills vidare */ }
  document.getElementById("installCard").classList.add("hidden");
}

// Webbläsarens dialog kan bara visas en gång per händelse. Avbryter
// användaren skickar webbläsaren normalt en ny händelse senare.
async function promptInstall() {
  const evt = deferredInstallPrompt;
  if (!evt) return;
  deferredInstallPrompt = null;
  try {
    evt.prompt();
    await evt.userChoice;
  } catch (e) { /* ignoreras */ }
  renderInstallHint();
}

function openInstallOverlay() {
  showPanel("installOverlay", closeInstallOverlay);
}
function closeInstallOverlay() {
  hidePanel("installOverlay");
}

// ---------- Inbyggd webbläsare i en annan app ----------
// Länkar i Facebook, Messenger, Instagram, Telegram m.fl. öppnas ofta i
// appens egen webbläsare. Där blockerar Google inloggning
// (disallowed_useragent) och appen går inte att installera. Android:
// alla inbyggda WebViews har "; wv)" i användaragenten. iOS: inbyggda
// webbläsare saknar "Safari/", liksom en installerad hemskärmsapp, som
// därför undantas först. Inget blockeras: inloggningen finns kvar ifall
// upptäckten slår fel.
const IN_APP_MARKERS = /FBAN|FBAV|FB_IAB|Instagram|Line\/|Telegram/i;

function inAppBrowser() {
  if (isStandalone()) return null;
  const ua = navigator.userAgent;
  if (/Android/.test(ua) && (/; wv\)/.test(ua) || IN_APP_MARKERS.test(ua))) return "android";
  if (isIos() && (IN_APP_MARKERS.test(ua) || !/Safari\//.test(ua))) return "ios";
  return null;
}

let inAppTracked = false;

function renderInAppNotice() {
  const mode = inAppBrowser();
  document.getElementById("inAppNotice").classList.toggle("hidden", !mode);
  if (!mode) return;
  const android = mode === "android";
  document.getElementById("inAppTitle").textContent = android ? "Öppna i Chrome" : "Öppna i Safari";
  document.getElementById("inAppIosStep").classList.toggle("hidden", android);
  document.getElementById("inAppOpenBtn").classList.toggle("hidden", !android);
  document.getElementById("startIntro").classList.add("hidden");
  const btn = document.getElementById("signInBtn");
  btn.classList.remove("btn-primary");
  btn.classList.add("btn-secondary");
  btn.textContent = "Logga in med Google ändå";
  if (!inAppTracked) {
    inAppTracked = true;
    trackEvent("inbyggd-webblasare");
  }
}

// Ber Android öppna samma adress i Chrome. Fungerar i många men inte alla
// appar; Kopiera länk är reserven.
function openInChrome() {
  const u = new URL(location.href);
  location.href = `intent://${u.host}${u.pathname}#Intent;scheme=https;` +
    `package=com.android.chrome;S.browser_fallback_url=${encodeURIComponent(u.origin + u.pathname)};end`;
}

async function copyAppLink() {
  const link = location.origin + location.pathname;
  try {
    await navigator.clipboard.writeText(link);
    showToast("Länken är kopierad. Klistra in den i webbläsaren.", false);
  } catch (e) {
    showToast("Kunde inte kopiera. Adressen är " + link, true);
  }
}

// Registreras direkt när skriptet läses, eftersom händelsen kan komma
// innan sidan laddats klart.
window.addEventListener("beforeinstallprompt", e => {
  e.preventDefault();
  deferredInstallPrompt = e;
  if (document.readyState !== "loading") renderInstallHint();
});

window.addEventListener("appinstalled", () => {
  deferredInstallPrompt = null;
  trackEvent("app-installerad");
  renderInstallHint();
});

// ---------- Nyheter ----------
// Innehållet hämtas från CHANGELOG.md bredvid appen, så att changeloggen på
// GitHub och i appen alltid är samma text. Stöder det som filen använder:
// ## rubriker, - punkter (med indragna fortsättningsrader) och **fetstil**.
// Varje rubrik blir ett hopfällbart avsnitt; bara ett är öppet åt gången,
// från början det senaste.
let newsLoaded = false;

function renderChangelog(md) {
  const inline = s => escapeHtml(s).replace(/\*\*(.+?)\*\*/g, "<strong>$1</strong>");
  let html = "";
  let inList = false;
  let item = null;
  const flushItem = () => { if (item !== null) { html += `<li>${inline(item)}</li>`; item = null; } };
  const closeList = () => { flushItem(); if (inList) { html += "</ul>"; inList = false; } };

  let sections = 0;
  const closeSection = () => { closeList(); if (sections) html += "</div></div></div>"; };

  md.split(/\r?\n/).forEach(line => {
    if (/^## /.test(line)) {
      closeSection();
      const open = sections === 0;
      sections++;
      html += `<div class="news-item${open ? " open" : ""}">` +
        `<button type="button" class="news-head" aria-expanded="${open}">` +
        `<span>${inline(line.slice(3).trim())}</span><span class="news-chev" aria-hidden="true">›</span></button>` +
        `<div class="news-body"><div class="news-inner">`;
    } else if (/^- /.test(line)) {
      flushItem();
      if (!inList) { html += "<ul>"; inList = true; }
      item = line.slice(2).trim();
    } else if (item !== null && /^\s+\S/.test(line)) {
      item += " " + line.trim();
    } else if (!line.trim() || /^(#|---)/.test(line)) {
      flushItem();
    }
  });
  closeSection();
  return html;
}

function wireNewsAccordion(box) {
  box.querySelectorAll(".news-head").forEach(head => {
    head.addEventListener("click", () => {
      const item = head.parentElement;
      const opening = !item.classList.contains("open");
      box.querySelectorAll(".news-item.open").forEach(other => {
        other.classList.remove("open");
        other.querySelector(".news-head").setAttribute("aria-expanded", "false");
      });
      if (opening) {
        item.classList.add("open");
        head.setAttribute("aria-expanded", "true");
        setTimeout(() => head.scrollIntoView({ block: "nearest", behavior: "smooth" }), 280);
      }
    });
  });
}

async function openNewsOverlay() {
  showPanel("newsOverlay", closeNewsOverlay);
  localStorage.setItem(NEWS_SEEN_KEY, APP_VERSION);
  updateNewsBadge();
  if (newsLoaded) return;
  const box = document.getElementById("newsContent");
  try {
    const res = await fetch("CHANGELOG.md");
    if (!res.ok) throw new Error("HTTP " + res.status);
    box.innerHTML = renderChangelog(await res.text());
    wireNewsAccordion(box);
    newsLoaded = true;
  } catch (e) {
    box.innerHTML = `<p class="muted small">Kunde inte hämta nyheterna. Kontrollera uppkopplingen.</p>`;
  }
}

function closeNewsOverlay() {
  hidePanel("newsOverlay");
}

function updateNewsBadge() {
  const seen = localStorage.getItem(NEWS_SEEN_KEY);
  document.getElementById("menuNewsBadge").classList.toggle("hidden", seen === APP_VERSION);
}

// ---------- Meny ----------
function updateMenuMeta() {
  const n = weaponsList.length;
  const hiddenCount = weaponsList.filter(w => w.hidden).length;
  document.getElementById("menuWeaponsCount").textContent =
    n ? `${n} st` + (hiddenCount ? ` · ${hiddenCount} dolda` : "") : "";
  document.getElementById("menuSheetSub").textContent = sheetProblem
    ? SHEET_PROBLEM_TEXT[sheetProblem].menu
    : (spreadsheetTitle ? `Kopplad: ${spreadsheetTitle}` : "");
}

// ---------- Meny → Ark ----------
// Alla nya ark heter "Skyttelogg". De sista tecknen i ID:t gör det möjligt
// att jämföra med adressraden i Google Sheets.
function openSheetOverlay() {
  const shortId = spreadsheetId ? ` · …${spreadsheetId.slice(-4)}` : "";
  document.getElementById("currentSheetName").textContent =
    spreadsheetTitle ? spreadsheetTitle + shortId : "–";
  showPanel("sheetOverlay", closeSheetOverlay);
}
function closeSheetOverlay() {
  hidePanel("sheetOverlay");
  document.getElementById("reconnectSheetInput").value = "";
}

// ---------- Bjud mig på en kaffe (Swish) ----------
function getSwishNumber() {
  return (CONFIG.SWISH_PARTS || []).join("");
}

function openCoffeeOverlay() {
  document.getElementById("swishNumberDisplay").textContent = getSwishNumber();
  showPanel("coffeeOverlay", closeCoffeeOverlay);
}

function closeCoffeeOverlay() {
  hidePanel("coffeeOverlay");
}

function openSwishApp() {
  const number = getSwishNumber();
  if (!number) return;
  // Internationellt format utan inledande nolla, som Swish-länkar förväntar sig.
  const intNumber = "46" + number.replace(/^0/, "");
  const payload = {
    version: 1,
    payee: { value: intNumber, editable: false },
    amount: { value: "20", editable: true },
    message: { value: "Tack för Skyttelogg!", editable: true }
  };
  const url = "swish://payment?data=" + encodeURIComponent(JSON.stringify(payload));
  // Öppnas inte Swish-appen finns numret för manuell betalning i samma panel.
  window.location.href = url;
}

async function copySwishNumber() {
  try {
    await navigator.clipboard.writeText(getSwishNumber());
    showToast("Numret kopierat!", false);
  } catch (e) {
    showToast("Kunde inte kopiera - markera numret manuellt.", true);
  }
}

// ---------- Meny → Vapen ----------
function openWeaponsOverlay() {
  if (!appReady) return showToast("Vapenlistan går att ändra när appen har kontakt med ditt ark.", true);
  renderWeaponsManageList();
  showPanel("weaponsOverlay", closeWeaponsOverlay);
}

function closeWeaponsOverlay() {
  hidePanel("weaponsOverlay");
  document.getElementById("newWeaponInput").value = "";
}

function renderWeaponsManageList() {
  const container = document.getElementById("weaponsManageList");
  if (weaponsList.length === 0) {
    container.innerHTML = `<p class="muted small">Inga vapen tillagda än.</p>`;
    return;
  }
  container.innerHTML = weaponsList.map((w, i) => `
    <div class="weapon-manage-row${w.favorite ? " favorite" : ""}${w.hidden ? " is-hidden" : ""}" data-index="${i}">
      <span class="weapon-drag-handle" aria-label="Dra för att ändra ordning">
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round">
          <line x1="4" y1="8" x2="20" y2="8"></line>
          <line x1="4" y1="16" x2="20" y2="16"></line>
        </svg>
      </span>
      <button type="button" class="weapon-star-btn" data-index="${i}" aria-label="${w.favorite ? "Ta bort favorit" : "Gör till favorit"}">${w.favorite ? "★" : "☆"}</button>
      <span class="weapon-manage-name">${escapeHtml(w.name)}</span>
      <label class="weapon-box">
        <input type="number" class="weapon-box-input" data-index="${i}" inputmode="numeric" min="1" max="${MAX_BOX_SIZE}" value="${w.box || DEFAULT_BOX_SIZE}" aria-label="Skott per ask för ${escapeHtml(w.name)}">
        <span class="weapon-box-unit">/ask</span>
      </label>
      <button type="button" class="weapon-hide-btn" data-index="${i}" aria-pressed="${w.hidden ? "true" : "false"}" aria-label="${w.hidden ? "Visa i loggningen" : "Dölj i loggningen"}">
        <svg viewBox="0 0 24 24" aria-hidden="true">${w.hidden ? EYE_OFF_ICON : EYE_ICON}</svg>
      </button>
      <button type="button" class="weapon-remove-btn" data-index="${i}" aria-label="Ta bort">×</button>
    </div>`).join("");

  container.querySelectorAll(".weapon-hide-btn").forEach(btn => {
    btn.addEventListener("click", () => toggleHidden(parseInt(btn.dataset.index, 10)));
  });

  container.querySelectorAll(".weapon-box-input").forEach(input => {
    input.addEventListener("change", () => setBoxSize(parseInt(input.dataset.index, 10), input.value));
  });

  container.querySelectorAll(".weapon-remove-btn").forEach(btn => {
    btn.addEventListener("click", () => removeWeapon(parseInt(btn.dataset.index, 10)));
  });
  container.querySelectorAll(".weapon-star-btn").forEach(btn => {
    btn.addEventListener("click", () => toggleFavorite(parseInt(btn.dataset.index, 10)));
  });
  container.querySelectorAll(".weapon-manage-row").forEach(row => {
    wireDragHandle(row);
  });
}

const EYE_ICON = '<path d="M1 12s4-7 11-7 11 7 11 7-4 7-11 7-11-7-11-7z"></path><circle cx="12" cy="12" r="3"></circle>';
const EYE_OFF_ICON = '<path d="M17.94 17.94A10.1 10.1 0 0 1 12 19c-7 0-11-7-11-7a18.5 18.5 0 0 1 5.06-5.94"></path><path d="M9.9 5.24A9.1 9.1 0 0 1 12 5c7 0 11 7 11 7a18.5 18.5 0 0 1-2.16 3.19"></path><path d="M14.12 14.12a3 3 0 1 1-4.24-4.24"></path><line x1="2" y1="2" x2="22" y2="22"></line>';

// Dolda vapen visas inte i loggningen men finns kvar i listan och i
// statistiken.
function toggleHidden(index) {
  const w = weaponsList[index];
  if (!w) return;
  w.hidden = !w.hidden;
  persistAndRefreshWeapons();
}

function toggleFavorite(index) {
  const item = weaponsList[index];
  item.favorite = !item.favorite;
  if (item.favorite) {
    weaponsList.splice(index, 1);
    weaponsList.unshift(item);
  }
  persistAndRefreshWeapons();
}

// ---------- Dra för att ändra ordning ----------
// Pointer Events (touch + mus). Endast handtaget startar en dragning.
let dragState = null;

function wireDragHandle(row) {
  const handle = row.querySelector(".weapon-drag-handle");

  handle.addEventListener("pointerdown", e => {
    e.preventDefault();
    const container = document.getElementById("weaponsManageList");
    const rows = Array.from(container.querySelectorAll(".weapon-manage-row"));
    dragState = {
      row,
      pointerId: e.pointerId,
      startY: e.clientY,
      startIndex: rows.indexOf(row),
      rowHeight: row.getBoundingClientRect().height
    };
    row.classList.add("dragging");
    handle.setPointerCapture(e.pointerId);
  });

  handle.addEventListener("pointermove", e => {
    if (!dragState || dragState.row !== row || e.pointerId !== dragState.pointerId) return;
    const dy = e.clientY - dragState.startY;
    row.style.transform = `translateY(${dy}px)`;
  });

  const endDrag = e => {
    if (!dragState || dragState.row !== row || e.pointerId !== dragState.pointerId) return;
    const dy = e.clientY - dragState.startY;
    const moveBy = Math.round(dy / dragState.rowHeight);
    const newIndex = Math.max(0, Math.min(weaponsList.length - 1, dragState.startIndex + moveBy));

    row.style.transform = "";
    row.classList.remove("dragging");

    if (newIndex !== dragState.startIndex) {
      const [moved] = weaponsList.splice(dragState.startIndex, 1);
      weaponsList.splice(newIndex, 0, moved);
      persistAndRefreshWeapons();
    }
    dragState = null;
  };

  handle.addEventListener("pointerup", endDrag);
  handle.addEventListener("pointercancel", endDrag);
}

async function persistAndRefreshWeapons() {
  renderWeaponsManageList();
  buildWeaponList();
  updateMenuMeta();
  try {
    await saveWeapons(weaponsList);
  } catch (e) {
    showToast("Kunde inte spara vapenlistan: " + e.message, true);
  }
}

async function addWeapon() {
  const input = document.getElementById("newWeaponInput");
  const name = input.value.trim();
  if (!name) return;
  if (weaponsList.some(w => w.name === name)) {
    showToast("Det vapnet finns redan i listan.", true);
    return;
  }
  weaponsList.push({ name, favorite: false, box: DEFAULT_BOX_SIZE, hidden: false });
  input.value = "";
  await persistAndRefreshWeapons();
}

function setBoxSize(index, value) {
  const w = weaponsList[index];
  if (!w) return;
  const n = parseInt(value, 10);
  if (!(n >= 1 && n <= MAX_BOX_SIZE)) {
    showToast(`Skott per ask ska vara ett heltal mellan 1 och ${MAX_BOX_SIZE}.`, true);
    renderWeaponsManageList();
    return;
  }
  if (n === w.box) return;
  w.box = n;
  persistAndRefreshWeapons();
}

function normalizeWeaponName(s) {
  return String(s || "").replace(/\s+/g, " ").trim();
}

// Har vapnet loggade pass informeras användaren om att historiken ligger
// kvar under det gamla namnet. Loggboken skrivs aldrig om.
async function removeWeapon(index) {
  const w = weaponsList[index];
  if (!w) return;
  let count = 0;
  try {
    const rows = await ensureAllRows();
    const key = normalizeWeaponName(w.name);
    count = rows.filter(r => normalizeWeaponName(r.row[2]) === key).length;
  } catch (e) { /* utan uppkoppling: ta bort utan räkning */ }

  if (count > 0) {
    const ok = await askConfirm({
      title: `Ta bort ${w.name}?`,
      lines: [
        `${count === 1 ? "1 loggat pass" : `${count} loggade pass`} ligger kvar i arket och i statistiken under det här namnet.`,
        "Vill du bara byta namn? Lägg till det nya namnet först. Äldre pass räknas då på det gamla."
      ],
      ok: "Ta bort"
    });
    if (!ok) return;
  }
  const i = weaponsList.indexOf(w);
  if (i < 0) return;
  weaponsList.splice(i, 1);
  await persistAndRefreshWeapons();
}

function fractionText(v) {
  if (v === 0.5) return "½";
  if (v % 1 === 0.5) return Math.floor(v) + "½";
  return String(v);
}
function amountText(v) {
  return fractionText(v) + (v > 1 ? " askar" : " ask");
}

// ---------- Läge ----------
function setMode(mode) {
  currentMode = mode;
  document.querySelectorAll(".mode-btn").forEach(btn => {
    const active = btn.dataset.mode === mode;
    btn.classList.toggle("active", active);
    btn.setAttribute("aria-pressed", active ? "true" : "false");
    if (active) document.getElementById("modeLineName").textContent = btn.textContent;
  });
  document.getElementById("weaponBlock").classList.toggle("hidden", mode === "other");
  document.getElementById("otherActivityBlock").classList.toggle("hidden", mode !== "other");
  refreshForm();
}

// ---------- Toast ----------
let toastTimer;
function showToast(msg, isError, ms = isError ? 4500 : 2800) {
  const toast = document.getElementById("toast");
  toast.textContent = msg;
  toast.classList.remove("toast-error", "toast-success");
  toast.classList.add(isError ? "toast-error" : "toast-success");
  toast.classList.add("visible");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => toast.classList.remove("visible"), ms);
}

// ---------- Återställ formulär ----------
function resetForm() {
  document.getElementById("noteInput").value = "";
  document.getElementById("activityTypeInput").value = "";
  setLogDate("today");
  closeLine();
  clearWeaponLines();
  setMode("training");
  buildWeaponList();
}

// ---------- Redigera / radera loggat pass ----------
let editingRow = null;
let editingOriginal = null; // passet så som det såg ut när det öppnades

function openEditOverlay(rowNumber, row) {
  editingRow = rowNumber;
  editingOriginal = row.slice();
  const [date, activity, weapon, amount, location, note] = row;
  setDateFor("editDateInput", "editDateDisplay",
    /^\d{4}-\d{2}-\d{2}$/.test(date) ? date : todayLocalStr());
  document.getElementById("editActivity").value = activity || "";
  document.getElementById("editWeapon").value = weapon || "";
  document.getElementById("editLocation").value = location || DEFAULT_LOCATION;
  document.getElementById("editAmount").value = amount || "";
  document.getElementById("editNote").value = note || "";
  const { result, medal } = rowResult(row);
  document.getElementById("editResult").value = result;
  setMedalSwitch(document.querySelector("#editMedalSlot .medal-switch"), medal);
  updateEditResultBlock();
  editSnapshot = editFormState();
  showPanel("editOverlay", tryCloseEdit, 2, () => editBusy || editChanged());
}

function updateEditResultBlock() {
  const show = resultColumnsFree &&
    activityType(document.getElementById("editActivity").value) === "competition";
  document.getElementById("editResultBlock").classList.toggle("hidden", !show);
}

let editSnapshot = ""; // formuläret så som det såg ut när det öppnades
let editBusy = false;  // sparar eller raderar just nu

function editFormState() {
  const fields = ["editDateInput", "editActivity", "editWeapon", "editLocation", "editAmount", "editNote", "editResult"]
    .map(id => document.getElementById(id).value);
  return JSON.stringify([...fields, getMedalSwitch(document.querySelector("#editMedalSlot .medal-switch"))]);
}

const editChanged = () => editFormState() !== editSnapshot;

// Bakåt, dra ned och tryck utanför panelen sker lätt av misstag: fråga om
// något har ändrats, och stäng inte medan arket skrivs.
async function tryCloseEdit() {
  if (editBusy) return;
  if (editChanged()) {
    const ok = await askConfirm({
      title: "Kasta ändringarna?",
      lines: ["Det du har ändrat i passet är inte sparat."],
      cancel: "Fortsätt redigera",
      ok: "Kasta",
      danger: true
    });
    if (!ok || editBusy) return;
  }
  closeEditOverlay();
}

function closeEditOverlay() {
  hidePanel("editOverlay");
  editingRow = null;
  editingOriginal = null;
}

// Radnumret kommer från när listan laddades. Har arket ändrats sedan dess
// (kösynk, annan enhet, sortering) kan samma nummer peka på ett annat pass -
// kontrollera därför att raden fortfarande är exakt densamma innan vi
// skriver över eller raderar den. Jämförelsen görs mot passet som öppnades,
// inte mot rowCache, som kan ha lästs om medan panelen var öppen.
async function assertRowUnchanged(rowNumber, original) {
  const [current] = await readLogRows(`A${rowNumber}:H${rowNumber}`);
  if (!current || !original || !sameRow(current, original)) {
    const err = new Error("Arket har ändrats sedan listan laddades. Listan är uppdaterad — öppna passet igen.");
    err.rowChanged = true;
    throw err;
  }
}

function handleEditError(e) {
  showToast(e.rowChanged ? e.message : "Ett fel uppstod: " + e.message, true);
  if (e.rowChanged) {
    closeEditOverlay();
    refreshData();
  }
}

async function saveEditedRow() {
  if (!editingRow || editBusy) return;
  // Radnumret låses här, så att anropen nedan alltid gäller samma pass.
  const rowNumber = editingRow;
  const original = editingOriginal;
  const date = document.getElementById("editDateInput").value;
  const activity = document.getElementById("editActivity").value.trim();
  const weapon = document.getElementById("editWeapon").value.trim();
  const location = document.getElementById("editLocation").value.trim() || DEFAULT_LOCATION;
  const amount = document.getElementById("editAmount").value.trim();
  const note = document.getElementById("editNote").value;

  if (!date || !activity) {
    return showToast("Datum och aktivitet krävs.", true);
  }

  const btn = document.getElementById("editSaveBtn");
  btn.disabled = true;
  editBusy = true;
  // G/H skrivs bara när de är appens. Är passet inte längre en tävling
  // töms de, så att ingen medalj blir kvar på t.ex. ett träningspass.
  const values = [date, activity, weapon, amount, location, note];
  let lastCol = "F";
  if (resultColumnsFree) {
    const isComp = activityType(activity) === "competition";
    const result = isComp ? document.getElementById("editResult").value.trim() : "";
    const medal = isComp ? normalizeMedal(getMedalSwitch(document.querySelector("#editMedalSlot .medal-switch"))) : "";
    values.push(resultCell(result), medal);
    lastCol = "H";
  }

  try {
    await assertRowUnchanged(rowNumber, original);
    await sheetsFetch(
      `${spreadsheetId}/values/${a1(sheetTitle, `A${rowNumber}:${lastCol}${rowNumber}`)}?valueInputOption=USER_ENTERED`,
      { method: "PUT", body: JSON.stringify({ values: [sanitizeRow(values)] }) }
    );
  } catch (e) {
    editBusy = false;
    handleEditError(e);
    btn.disabled = false;
    return;
  }

  try { await sortSheetByDateDesc(); } catch (e) { /* ej kritiskt */ }
  showToast("Passet uppdaterat!", false);
  editBusy = false;
  closeEditOverlay();
  rowCache = {};
  refreshData();
  btn.disabled = false;
}

async function deleteEditedRow() {
  if (!editingRow || editBusy) return;
  const rowNumber = editingRow;
  const original = editingOriginal;
  const [date, activity, weapon, amount] = original;
  const ok = await askConfirm({
    title: "Radera passet?",
    subject: [formatDateDisplay(date), activity, weapon, amount].filter(Boolean).join(" · "),
    lines: ["Raden tas bort ur ditt ark. Det går inte att ångra i appen."],
    ok: "Radera",
    danger: true
  });
  if (!ok || editBusy || editingOriginal !== original) return;

  const btn = document.getElementById("editDeleteBtn");
  btn.disabled = true;
  editBusy = true;
  try {
    await assertRowUnchanged(rowNumber, original);
    await sheetsFetch(`${spreadsheetId}:batchUpdate`, {
      method: "POST",
      body: JSON.stringify({
        requests: [{
          deleteDimension: {
            range: { sheetId: sheetGridId, dimension: "ROWS", startIndex: rowNumber - 1, endIndex: rowNumber }
          }
        }]
      })
    });
    showToast("Passet raderat.", false);
    closeEditOverlay();
    rowCache = {};
    refreshData();
  } catch (e) {
    handleEditError(e);
  } finally {
    btn.disabled = false;
    editBusy = false;
  }
}

// ---------- PDF-export ----------
// Tolkar "1 ask", "2½ askar", "½ ask" och "43 skott" till värde och enhet.
// Askar och skott summeras var för sig.
function parseAmount(str) {
  if (!str) return { value: 0, unit: null };
  const s = String(str).trim();
  if (/skott$/.test(s)) {
    const n = parseInt(s, 10);
    return { value: isNaN(n) ? 0 : n, unit: "skott" };
  }
  if (s.startsWith("½")) return { value: 0.5, unit: "ask" };
  const m = s.match(/^(\d+)(½)?/);
  if (!m) return { value: 0, unit: null };
  let n = parseInt(m[1], 10);
  if (m[2]) n += 0.5;
  return { value: n, unit: "ask" };
}

function buildSummary(rows) {
  const weaponStats = {}; // vapen -> { sessions, tavling, askTotal, skottTotal }
  const otherStats = {};  // aktivitet -> antal

  rows.forEach(row => {
    const [, activity, rawWeapon, amount] = row;
    // Normalisera bort dubbla mellanslag, så att olika skrivsätt slås ihop.
    const weapon = (rawWeapon || "").replace(/\s+/g, " ").trim();
    if (weapon) {
      if (!weaponStats[weapon]) weaponStats[weapon] = { sessions: 0, tavling: 0, medaljer: 0, askTotal: 0, skottTotal: 0 };
      weaponStats[weapon].sessions++;
      if (activity === "Tävling") weaponStats[weapon].tavling++;
      if (rowResult(row).medal) weaponStats[weapon].medaljer++;
      const parsed = parseAmount(amount);
      if (parsed.unit === "skott") weaponStats[weapon].skottTotal += parsed.value;
      else if (parsed.unit === "ask") weaponStats[weapon].askTotal += parsed.value;
    } else {
      const key = activity || "Övrigt";
      otherStats[key] = (otherStats[key] || 0) + 1;
    }
  });

  return { weaponStats, otherStats };
}

// Senast skapade PDF, för Dela/Spara. Delning kräver ett färskt tryck från
// användaren, därför skapas filen först och delas i ett andra steg.
let lastPdf = null; // { doc, blob, name }

function openExportOverlay() {
  if (!appReady) return showToast("PDF:en går att skapa när appen har kontakt med ditt ark.", true);
  const d = new Date();
  d.setFullYear(d.getFullYear() - 1);
  setDateFor("exportFromInput", "exportFromDisplay", localIsoDate(d));
  setDateFor("exportToInput", "exportToDisplay", todayLocalStr());
  lastPdf = null;
  document.getElementById("exportForm").classList.remove("hidden");
  document.getElementById("exportDone").classList.add("hidden");
  showPanel("exportOverlay", closeExportOverlay);
}

function closeExportOverlay() {
  hidePanel("exportOverlay");
  lastPdf = null;
}

function pdfFile() {
  return new File([lastPdf.blob], lastPdf.name, { type: "application/pdf" });
}

function canSharePdf() {
  try {
    return !!(lastPdf && navigator.canShare && navigator.share && navigator.canShare({ files: [pdfFile()] }));
  } catch (e) {
    return false;
  }
}

function showExportDone(from, to) {
  document.getElementById("exportDonePeriod").textContent =
    `${formatDateDisplay(from)} – ${formatDateDisplay(to)}`;
  document.getElementById("exportFileName").textContent = lastPdf.name;
  document.getElementById("exportShareBtn").classList.toggle("hidden", !canSharePdf());
  document.getElementById("exportShareHint").classList.toggle("hidden", canSharePdf());
  document.getElementById("exportForm").classList.add("hidden");
  document.getElementById("exportDone").classList.remove("hidden");
}

async function sharePdf() {
  if (!lastPdf) return;
  try {
    await navigator.share({ files: [pdfFile()], title: "Skyttelogg" });
    trackEvent("pdf-delad");
  } catch (e) {
    if (e && e.name === "AbortError") return; // användaren stängde delningen
    showToast("Kunde inte dela filen – använd Spara istället.", true);
  }
}

function savePdf() {
  if (!lastPdf) return;
  lastPdf.doc.save(lastPdf.name);
}

async function generatePdf() {
  const from = document.getElementById("exportFromInput").value;
  const to = document.getElementById("exportToInput").value;
  if (!from || !to) return showToast("Välj både från- och till-datum.", true);
  if (from > to) return showToast("Från-datum måste vara före till-datum.", true);

  const btn = document.getElementById("exportGenerateBtn");
  btn.disabled = true;
  showToast("Skapar PDF...", false);

  try {
    // jsPDF laddas först här, så appens start inte tyngs av den.
    try {
      await loadScriptOnce(JSPDF_URL);
    } catch (e) {
      throw new Error("Kunde inte ladda PDF-verktyget. Kontrollera uppkopplingen.");
    }

    const rows = (await readLogRows("A2:H"))
      .filter(r => r[0] && r[0] >= from && r[0] <= to)
      .sort((a, b) => a[0].localeCompare(b[0])); // kronologisk i PDF:en, äldst först

    if (rows.length === 0) {
      showToast("Inga pass i det valda intervallet.", true);
      return;
    }

    const doc = buildPdf(rows, from, to);
    lastPdf = { doc, blob: doc.output("blob"), name: `skyttelogg-${from}-till-${to}.pdf` };
    trackEvent("pdf-exporterad");
    showExportDone(from, to);
  } catch (e) {
    showToast("Ett fel uppstod: " + e.message, true);
  } finally {
    btn.disabled = false;
  }
}

function buildPdf(rows, from, to) {
  const { jsPDF } = window.jspdf;
  const doc = new jsPDF({ unit: "mm", format: "a4" });
  const pageWidth = doc.internal.pageSize.getWidth();
  const marginX = 18;
  let y = 20;

  doc.setFont("helvetica", "bold");
  doc.setFontSize(18);
  doc.setTextColor(20, 20, 20);
  doc.text("Skyttelogg", marginX, y);
  y += 8;

  doc.setFont("helvetica", "normal");
  doc.setFontSize(10);
  doc.setTextColor(110, 110, 110);
  doc.text(`Period: ${formatDateDisplay(from)} \u2013 ${formatDateDisplay(to)}`, marginX, y);
  y += 5;
  doc.text(`Skapad: ${formatDateDisplay(todayLocalStr())}`, marginX, y);
  y += 9;

  // ---- Sammanställning ----
  const { weaponStats, otherStats } = buildSummary(rows);
  const weaponNames = Object.keys(weaponStats);

  if (weaponNames.length > 0 || Object.keys(otherStats).length > 0) {
    doc.setFont("helvetica", "bold");
    doc.setFontSize(11);
    doc.setTextColor(20, 20, 20);
    doc.text("Sammanställning", marginX, y);
    y += 6;

    doc.setFont("helvetica", "normal");
    doc.setFontSize(9.5);
    doc.setTextColor(50, 50, 50);

    const nameColWidth = 62;
    const passColX = marginX + 66;
    const totalColX = marginX + 110;
    const totalColWidth = pageWidth - marginX - totalColX;
    const summaryLineHeight = 4.2;

    weaponNames.forEach(name => {
      const s = weaponStats[name];
      const passText = s.sessions === 1 ? "1 pass" : `${s.sessions} pass`;
      const medalText = s.medaljer > 0 ? `, ${s.medaljer} ${s.medaljer === 1 ? "medalj" : "medaljer"}` : "";
      const tavlingText = s.tavling > 0 ? ` (varav ${s.tavling} tävling${medalText})` : "";
      const askText = s.askTotal > 0
        ? `${fractionText(s.askTotal)} ${s.askTotal > 1 ? "askar" : "ask"}`
        : "";
      const skottText = s.skottTotal > 0 ? `${s.skottTotal} skott` : "";
      const totalText = [askText, skottText].filter(Boolean).join(" + ");

      const nameLines = doc.splitTextToSize(name, nameColWidth);
      const totalLines = totalText ? doc.splitTextToSize(totalText, totalColWidth) : [];
      const rowHeight = Math.max(nameLines.length, totalLines.length, 1) * summaryLineHeight;

      if (y + rowHeight > 275) {
        doc.addPage();
        y = 20;
      }

      doc.text(nameLines, marginX, y);
      doc.text(passText + tavlingText, passColX, y);
      if (totalLines.length) doc.text(totalLines, totalColX, y);

      y += rowHeight + 1.3;
    });

    const otherKeys = Object.keys(otherStats);
    if (otherKeys.length > 0) {
      const otherLine = "Övrigt: " + otherKeys.map(k => `${k} (${otherStats[k]})`).join(", ");
      const otherLines = doc.splitTextToSize(otherLine, pageWidth - marginX * 2);
      doc.text(otherLines, marginX, y);
      y += otherLines.length * summaryLineHeight;
    }

    y += 6;
  }

  doc.setDrawColor(196, 145, 94);
  doc.setLineWidth(0.5);
  doc.line(marginX, y, pageWidth - marginX, y);
  y += 9;

  const cols = [
    { label: "Datum", x: marginX, w: 22 },
    { label: "Aktivitet", x: marginX + 24, w: 24 },
    { label: "Vapengrupp/Typ", x: marginX + 50, w: 58 },
    { label: "Antal", x: marginX + 110, w: 20 },
    { label: "Notering", x: marginX + 132, w: pageWidth - marginX - (marginX + 132) }
  ];

  function drawHeader() {
    doc.setFont("helvetica", "bold");
    doc.setFontSize(9);
    doc.setTextColor(30, 30, 30);
    cols.forEach(c => doc.text(c.label, c.x, y));
    y += 3;
    doc.setDrawColor(190, 190, 190);
    doc.setLineWidth(0.2);
    doc.line(marginX, y, pageWidth - marginX, y);
    y += 6;
    doc.setFont("helvetica", "normal");
    doc.setTextColor(50, 50, 50);
  }

  drawHeader();

  const lineHeight = 4.2; // mm per textrad vid 9pt

  rows.forEach(row => {
    const [date, activity, weapon, amount, , note] = row;
    // Medalj och resultat först i noteringen, så att kolumnerna är oförändrade.
    const { result, medal } = rowResult(row);
    const noteText = [medalLine(result, medal), note].filter(Boolean).join(" · ");
    const cells = [date || "", activity || "", weapon || "", amount || "", noteText];

    const splitCells = cells.map((text, idx) => doc.splitTextToSize(text, cols[idx].w));
    const rowLines = Math.max(...splitCells.map(lines => lines.length), 1);
    const rowHeight = rowLines * lineHeight;

    // Sidbryt före raden om den inte får plats, så att den inte delas.
    if (y + rowHeight > 275) {
      doc.addPage();
      y = 20;
      drawHeader();
    }

    splitCells.forEach((lines, idx) => doc.text(lines, cols[idx].x, y));

    const rowBottom = y + rowHeight;
    doc.setDrawColor(232, 232, 232);
    doc.setLineWidth(0.15);
    doc.line(marginX, rowBottom + 1.5, pageWidth - marginX, rowBottom + 1.5);

    y = rowBottom + 5;
  });

  y += 6;
  doc.setDrawColor(196, 145, 94);
  doc.setLineWidth(0.5);
  doc.line(marginX, y, pageWidth - marginX, y);
  y += 7;
  doc.setFont("helvetica", "bold");
  doc.setFontSize(10);
  doc.setTextColor(20, 20, 20);
  doc.text(`Totalt antal loggade poster: ${rows.length}`, marginX, y);

  return doc;
}

// ---------- Logga pass ----------
async function submitLog() {
  if (!formReady) {
    return showToast(knownSheetId() ? "Väntar på anslutning till ditt ark." : "Koppla ett kalkylark först.", true);
  }

  const note = document.getElementById("noteInput").value;
  const dateVal = document.getElementById("dateInput").value;
  const locationInput = document.getElementById("locationInput");
  const location = locationInput.value.trim() || DEFAULT_LOCATION;

  const rows = [];
  let activity;

  if (currentMode === "training" || currentMode === "competition") {
    activity = (currentMode === "competition") ? "Tävling" : "Träning";
    // Knappen är spärrad när något saknas, det här är reserven.
    if (weaponLines.length === 0) return showToast("Välj minst ett vapen!", true);
    if (weaponLines.some(l => !l.name)) return showToast("Skriv vapnets namn.", true);
    if (weaponLines.some(l => !lineAmount(l))) return showToast("Ange antal skott för alla valda vapen.", true);

    weaponLines.forEach(line => {
      // Resultat och medalj bara när något angetts: övriga rader har samma
      // format som tidigare (A–F).
      const result = usesResults() ? line.result.trim() : "";
      const medal = usesResults() ? normalizeMedal(line.medal) : "";
      const row = [dateVal, activity, line.name, lineAmount(line), location, note];
      if (result || medal) row.push(resultCell(result), medal);
      rows.push(row);
    });
  } else {
    activity = document.getElementById("activityTypeInput").value.trim();
    if (!activity) return showToast("Skriv vad aktiviteten gäller!", true);
    rows.push([dateVal, activity, "", "", location, note]);
  }

  localStorage.setItem(LOCATION_KEY, location);
  saveUnitPrefs(rows);

  const id = queueRows(rows);
  if (!id) return showToast("Telefonen kunde inte spara passet. Frigör utrymme och försök igen.", true);
  trackEvent("pass-loggat");
  resetForm();
  reportLogged(id);
}

const LOG_WAIT_MS = 6000;

// Passet är redan sparat på enheten. Väntar en stund på arket, så att
// meddelandet stämmer med hur det gick.
async function reportLogged(id) {
  const waiting = () => getQueue().some(q => q.id === id);
  const saved = "Sparat i telefonen. ";
  if (!tokenIsValid()) {
    showReauthBanner();
    return showToast(saved + "Skickas när du har loggat in.", false);
  }
  showToast("Loggar...", false, LOG_WAIT_MS + 1000); // ligger kvar tills svaret ersätter det
  if (!appReady) resume();
  const sync = (async () => {
    if (connectRun) await connectRun.catch(() => {});
    // Pågick redan en synk kan den ha hunnit förbi passet: kör en till.
    await trySyncQueue();
    if (waiting()) await trySyncQueue();
  })();
  await Promise.race([sync, new Promise(done => setTimeout(done, LOG_WAIT_MS))]);

  if (!waiting()) return showToast("Passet är loggat!", false);
  const e = lastSyncError;
  if (e && isSheetUnreachable(e)) {
    showToast(saved + "Appen kommer inte åt arket — se Meny → Ark.", true);
  } else if (e && e.authExpired) {
    showToast(saved + "Skickas när du har loggat in.", false);
  } else if (e && e.status && e.status !== 429 && e.status < 500) {
    showToast(saved + "Arket tog inte emot det: " + e.message, true);
  } else {
    showToast(saved + "Skickas när täckningen är bättre.", false);
    sync.then(() => { if (!waiting()) showToast("Väntande pass är skickade!", false); });
  }
}
