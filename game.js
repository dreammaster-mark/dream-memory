(() => {
  "use strict";

  const EARLY_COLS = 4;
  const EARLY_MAX_ROWS = 7; // 4×4 … 4×7
  const LATE_COLS = 5;
  const LATE_START_ROWS = 8; // eerste late level = 5×8
  const STORAGE_KEY = "dream-memory-settings-v1";
  const PLAYERS_KEY = "dream-memory-players-v1";
  const LEGACY_PROGRESS_KEY = "dream-memory-progress-v1";
  const LEGACY_BEST_KEY = "dream-memory-best-attempts-v1";
  const LOCAL_TOP_KEY = "dream-memory-top10-local-v1";
  const NAME_MAX = 10;
  const GAME_ID = "memory";
  const GAME_NAME = "Memory";

  /**
   * Gedeelde top 10 via jsonstorage.com (CORS open, geen Walter-account).
   * Aparte bin t.o.v. schuifspel/woordpuzzels. Schrijf-sleutel zit in de client:
   * kan alleen dit top-10-JSON overschrijven. Bins verlengen bij elke write;
   * verlopen na 30 dagen zonder write → keepalive als updatedAt > 20 dagen.
   */
  const REMOTE_BIN_URL = "https://jsonstorage.com/X0tDzmhEcQVsgB";
  const REMOTE_BIN_KEY = "LQ8-81uiz_NYpPkSF3BgtABsVmrd9iZk";
  const KEEP_ALIVE_MS = 20 * 24 * 60 * 60 * 1000;
  /**
   * Globale top-10-wipe. Verhoog RESET_EPOCH (+ zet RESET_AT) bij een volgende reset.
   * Clients met lagere lokale epoch wissen localStorage-top10 en syncen die niet terug.
   * Remote zonder/met lagere epoch (oude client) wordt gefilterd op scores vanaf RESET_AT.
   */
  const RESET_EPOCH = 1;
  const RESET_AT_MS = Date.parse("2026-12-11T10:45:26.669Z");
  /** Standaard roosters voor chips (late levels kunnen extra keys toevoegen). */
  const DEFAULT_GRID_KEYS = [
    "4x4",
    "4x5",
    "4x6",
    "4x7",
    "5x8",
    "5x9",
    "5x10",
    "5x11",
    "5x12",
  ];

  /** Pair symbols — original shapes/emoji, no copyrighted characters */
  const SYMBOLS = [
    "⭐", "🔷", "🔺", "🟢", "🔶", "💜", "🌙", "⚡",
    "🔥", "❄️", "🍀", "🎯", "💎", "🌈", "🎵", "🔑",
    "⚓", "🎪", "🧭", "🪐", "🌊", "☀️", "🎭", "🔔",
    "🧩", "🛡️", "🚀", "📡", "🎮", "🏆", "🎲", "🎁",
    "🎀", "🌺", "🌵", "🦊", "🦉", "🐝", "🐢", "🦋",
  ];

  const defaults = {
    flipDelayMs: 1000,
    startTimeLimitSec: 60,
    timeLimitEnabled: true,
  };

  /** @type {{ flipDelayMs: number, startTimeLimitSec: number }} */
  let settings = loadSettings();

  let level = 1;
  let cols = EARLY_COLS;
  let rows = 4;
  let scoreTotal = 0;
  /** @type {number[]} */
  let levelScores = [];
  let timeLeftMs = 0;
  let timerId = null;
  let lockBoard = false;
  /** @type {HTMLButtonElement | null} */
  let firstTile = null;
  let pairsFound = 0;
  let pairsNeeded = 0;
  let levelStartMs = 0;
  let levelTimeLimitMs = 0;
  let gameActive = false;
  /** Zetten deze poging (elke keer 2 tegels omgedraaid) */
  let levelMoves = 0;
  /** True nadat huidig level net gehaald is (score al bijgeschreven) */
  let pendingClearUndo = false;
  /** @type {Record<number, number>} level → beste (min) zetten bij clear */
  let bestAttempts = {};
  /** @type {string | null} */
  let currentPlayer = null;
  /** @type {"boot" | "switch" | "email"} */
  let authMode = "boot";
  /** @type {string | null} speler die e-mail moet aanvullen */
  let pendingEmailPlayer = null;
  /** Timer gepauzeerd terwijl level-menu open is (tijdens spelen) */
  let menuPaused = false;
  /** Menu geopend vanaf startscherm (niet midden in een level) */
  let menuFromStart = false;
  /** @type {number | null} level gekozen in menu, wacht op bevestiging */
  let pendingMenuLevel = null;
  /** @type {Record<string, Array<{name:string,timeMs:number,moves:number,at?:string}>>} */
  let topByGrid = emptyTopBoards();
  /** Geselecteerd rooster in Top 10-overlay */
  let top10GridKey = "4x4";
  let remoteOk = false;
  let remoteMessage = "";
  /** Laatst bekende remote updatedAt (ISO) voor keepalive */
  let remoteUpdatedAt = "";
  /** Laatst toegepaste reset-epoch (localStorage + remote) */
  let localResetEpoch = 0;

  /** @type {"solo" | "duo"} */
  let mode = "solo";
  /** @type {InstanceType<typeof window.MemoryDuo.DuoSession> | null} */
  let duo = null;
  let isHost = false;
  /** @type {"host" | "guest"} */
  let duoTurn = "host";
  let duoPairsHost = 0;
  let duoPairsGuest = 0;
  /** @type {string} */
  let duoHostName = "Host";
  /** @type {string} */
  let duoGuestName = "Gast";
  /** Gedeelde absolute deadline (ms epoch) — beide spelers tellen af */
  let duoEndsAt = 0;
  /** @type {Array<{ type: string, symbol?: string }> | null} */
  let duoDeck = null;
  let duoGotStart = false;
  let startRequestTimer = null;
  /** @type {object | null} */
  let lastStartPayload = null;
  let duoMoveSeq = 0;
  let duoFinished = false;
  /** Host-autoritaire monotone seq — enige waarheid */
  let duoStateSeq = 0;
  let lastAppliedStateSeq = 0;
  /** Speelronde (nieuw spel / rematch) */
  let duoRound = 0;
  /** @type {ReturnType<typeof setTimeout> | null} */
  let turnSyncTimer = null;
  /** @type {ReturnType<typeof setTimeout> | null} */
  let lockWatchTimer = null;
  /** @type {ReturnType<typeof setTimeout> | null} */
  let rematchRequestTimer = null;
  /** @type {ReturnType<typeof setTimeout> | null} */
  let duoResolveTimer = null;
  /** @type {ReturnType<typeof setTimeout> | null} */
  let stateBurstTimer = null;
  /** @type {"idle"|"one_open"|"resolve_wait"|"finished"} */
  let duoPhase = "idle";
  /** @type {number[]} */
  let duoOpenIndices = [];
  /** @type {number[]} */
  let duoMatchedIndices = [];
  let duoLockUntil = 0;
  /** @type {Set<string>} */
  let appliedReqIds = new Set();
  /** @type {object | null} */
  let lastStatePayload = null;
  let lastStateAt = 0;
  let guestAckSeq = 0;
  /** @type {string | null} */
  let guestPendingReqId = null;
  /** Host verwerkt flips strikt één voor één */
  let hostFlipBusy = false;
  /** @type {Array<{ role: "host"|"guest", index: number, reqId?: string }>} */
  let hostFlipQueue = [];

  const $ = (id) => document.getElementById(id);

  const screens = {
    start: $("screen-start"),
    duo: $("screen-duo"),
    settings: $("screen-settings"),
    play: $("screen-play"),
    clear: $("screen-clear"),
    over: $("screen-over"),
  };

  const boardEl = $("board");
  const hudLevel = $("hud-level");
  const hudTime = $("hud-time");
  const hudScore = $("hud-score");
  const hudMoves = $("hud-moves");
  const playHint = $("play-hint");
  const flipRange = $("setting-flip-delay");
  const timeRange = $("setting-time-limit");
  const outFlip = $("out-flip-delay");
  const outTime = $("out-time-limit");
  const timeToggleBtn = $("btn-time-limit-toggle");
  const timeLimitField = $("field-time-limit");

  function loadSettings() {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (!raw) return { ...defaults };
      const parsed = JSON.parse(raw);
      return {
        flipDelayMs: clamp(Number(parsed.flipDelayMs) || defaults.flipDelayMs, 400, 2000),
        startTimeLimitSec: clamp(Number(parsed.startTimeLimitSec) || defaults.startTimeLimitSec, 30, 120),
        timeLimitEnabled:
          typeof parsed.timeLimitEnabled === "boolean"
            ? parsed.timeLimitEnabled
            : defaults.timeLimitEnabled,
      };
    } catch {
      return { ...defaults };
    }
  }

  function saveSettings() {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(settings));
  }

  function progressKey(name) {
    return `dream-memory-progress-v1:${name}`;
  }

  function bestKey(name) {
    return `dream-memory-best-attempts-v1:${name}`;
  }

  function loadPlayersStore() {
    if (window.DreamPlayerAuth?.loadPlayersStore) {
      return window.DreamPlayerAuth.loadPlayersStore();
    }
    try {
      const raw = localStorage.getItem(PLAYERS_KEY);
      if (!raw) return { lastPlayer: null, accounts: {} };
      const parsed = JSON.parse(raw);
      return {
        lastPlayer: typeof parsed.lastPlayer === "string" ? parsed.lastPlayer : null,
        accounts:
          parsed.accounts && typeof parsed.accounts === "object" ? parsed.accounts : {},
      };
    } catch {
      return { lastPlayer: null, accounts: {} };
    }
  }

  function savePlayersStore(store) {
    if (window.DreamPlayerAuth?.savePlayersStore) {
      window.DreamPlayerAuth.savePlayersStore(store);
      return;
    }
    localStorage.setItem(PLAYERS_KEY, JSON.stringify(store));
  }

  function accountHasEmail(account) {
    if (window.DreamPlayerAuth?.accountHasEmail) {
      return window.DreamPlayerAuth.accountHasEmail(account);
    }
    return !!(account && typeof account.email === "string" && account.email.includes("@"));
  }

  function validateAuthEmail(raw) {
    if (window.DreamPlayerAuth?.validateEmail) {
      return window.DreamPlayerAuth.validateEmail(raw);
    }
    const email = String(raw || "").trim().toLowerCase();
    if (!email) return { ok: false, error: "Vul een e-mailadres in." };
    return { ok: true, email };
  }

  function notifyPlayerRegistration(store, playerName, email) {
    if (!window.DreamPlayerAuth?.notifyRegistration) return;
    window.DreamPlayerAuth
      .notifyRegistration({
        gameId: GAME_ID,
        gameName: GAME_NAME,
        playerName,
        email,
        store,
      })
      .catch(() => {});
  }

  async function hashPassword(name, password) {
    const data = new TextEncoder().encode(`${name.toLowerCase()}:${password}`);
    const buf = await crypto.subtle.digest("SHA-256", data);
    return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
  }

  function normalizeName(raw) {
    return String(raw || "").trim().slice(0, NAME_MAX);
  }

  function loadProgress() {
    if (!currentPlayer) return null;
    try {
      const raw = localStorage.getItem(progressKey(currentPlayer));
      if (!raw) return null;
      const p = JSON.parse(raw);
      const lvl = Math.max(1, Math.floor(Number(p.level) || 1));
      const scores = Array.isArray(p.levelScores)
        ? p.levelScores.map((n) => Math.max(0, Math.round(Number(n) || 0)))
        : [];
      const total = Math.max(0, Math.round(Number(p.scoreTotal) || scores.reduce((a, b) => a + b, 0)));
      return { level: lvl, levelScores: scores, scoreTotal: total };
    } catch {
      return null;
    }
  }

  function saveProgress() {
    if (!currentPlayer) return;
    localStorage.setItem(
      progressKey(currentPlayer),
      JSON.stringify({
        level,
        levelScores,
        scoreTotal,
        updatedAt: Date.now(),
      })
    );
  }

  function clearProgress() {
    if (!currentPlayer) return;
    localStorage.removeItem(progressKey(currentPlayer));
  }

  function loadBestAttempts() {
    if (!currentPlayer) return {};
    try {
      const raw = localStorage.getItem(bestKey(currentPlayer));
      if (!raw) return {};
      const parsed = JSON.parse(raw);
      /** @type {Record<number, number>} */
      const out = {};
      if (parsed && typeof parsed === "object") {
        for (const [k, v] of Object.entries(parsed)) {
          const lvl = Math.floor(Number(k));
          const moves = Math.floor(Number(v));
          if (lvl >= 1 && moves >= 1) out[lvl] = moves;
        }
      }
      return out;
    } catch {
      return {};
    }
  }

  function saveBestAttempts() {
    if (!currentPlayer) return;
    localStorage.setItem(bestKey(currentPlayer), JSON.stringify(bestAttempts));
  }

  function migrateLegacyIfNeeded(name) {
    const legacyProg = localStorage.getItem(LEGACY_PROGRESS_KEY);
    const legacyBest = localStorage.getItem(LEGACY_BEST_KEY);
    if (!legacyProg && !legacyBest) return;
    if (!localStorage.getItem(progressKey(name)) && legacyProg) {
      localStorage.setItem(progressKey(name), legacyProg);
    }
    if (!localStorage.getItem(bestKey(name)) && legacyBest) {
      localStorage.setItem(bestKey(name), legacyBest);
    }
    localStorage.removeItem(LEGACY_PROGRESS_KEY);
    localStorage.removeItem(LEGACY_BEST_KEY);
  }

  function applyPlayerSession(name) {
    currentPlayer = name;
    const store = loadPlayersStore();
    store.lastPlayer = name;
    savePlayersStore(store);
    bestAttempts = loadBestAttempts();
    const progress = loadProgress();
    if (progress) applyProgress(progress);
    else {
      level = 1;
      scoreTotal = 0;
      levelScores = [];
    }
    pendingClearUndo = false;
    updatePlayerBadges();
    syncStartButtons();
  }

  function updatePlayerBadges() {
    const startBadge = $("player-badge-start");
    const playBadge = $("player-badge-play");
    if (!currentPlayer) {
      if (startBadge) {
        startBadge.hidden = true;
        startBadge.setAttribute("hidden", "");
      }
      if (playBadge) {
        playBadge.hidden = true;
        playBadge.setAttribute("hidden", "");
      }
      return;
    }
    if (startBadge) {
      startBadge.textContent = `Speler: ${currentPlayer}`;
      startBadge.hidden = false;
      startBadge.removeAttribute("hidden");
    }
    if (playBadge) {
      playBadge.textContent = currentPlayer;
      playBadge.hidden = false;
      playBadge.removeAttribute("hidden");
    }
  }

  function setAuthEmailVisible(show) {
    const field = $("auth-field-email");
    const emailInput = /** @type {HTMLInputElement | null} */ ($("auth-email"));
    if (field) {
      field.hidden = !show;
      if (show) field.removeAttribute("hidden");
      else field.setAttribute("hidden", "");
    }
    if (emailInput && !show) emailInput.value = "";
  }

  function setAuthCredentialsVisible(show) {
    for (const id of ["auth-field-name", "auth-field-pass"]) {
      const el = $(id);
      if (!el) continue;
      el.hidden = !show;
      if (show) el.removeAttribute("hidden");
      else el.setAttribute("hidden", "");
    }
  }

  function showAuthOverlay(mode) {
    authMode = mode;
    const overlay = $("auth-overlay");
    const title = $("auth-title");
    const lead = $("auth-lead");
    const cancel = $("btn-auth-cancel");
    const err = $("auth-error");
    const nameInput = /** @type {HTMLInputElement | null} */ ($("auth-name"));
    const passInput = /** @type {HTMLInputElement | null} */ ($("auth-pass"));
    const emailInput = /** @type {HTMLInputElement | null} */ ($("auth-email"));
    const honey = /** @type {HTMLInputElement | null} */ ($("auth-honey"));
    if (!overlay) return;
    if (err) {
      err.hidden = true;
      err.textContent = "";
    }
    if (honey) honey.value = "";
    if (mode === "email") {
      setAuthCredentialsVisible(false);
      setAuthEmailVisible(true);
      if (emailInput) emailInput.value = "";
      if (title) title.textContent = "E-mailadres";
      if (lead)
        lead.textContent = pendingEmailPlayer
          ? `Welkom terug, ${pendingEmailPlayer}. Vul één keer je e-mailadres in om verder te spelen.`
          : "Vul je e-mailadres in om verder te spelen.";
      if (cancel) {
        cancel.hidden = true;
        cancel.setAttribute("hidden", "");
      }
      overlay.hidden = false;
      overlay.removeAttribute("hidden");
      emailInput?.focus();
      return;
    }
    pendingEmailPlayer = null;
    setAuthCredentialsVisible(true);
    // E-mail alleen verplicht bij nieuw profiel; veld blijft zichtbaar met hint
    setAuthEmailVisible(true);
    if (nameInput) nameInput.value = "";
    if (passInput) passInput.value = "";
    if (emailInput) emailInput.value = "";
    if (mode === "boot") {
      if (title) title.textContent = "Welkom";
      if (lead)
        lead.textContent =
          "Eerste keer? Kies een naam (max. 10), een wachtwoord en je e-mailadres.";
      if (cancel) {
        cancel.hidden = true;
        cancel.setAttribute("hidden", "");
      }
    } else {
      if (title) title.textContent = "Andere speler";
      if (lead)
        lead.textContent =
          "Bestaande naam + wachtwoord = inloggen. Nieuwe naam = registreren (dan ook e-mail).";
      if (cancel) {
        cancel.hidden = false;
        cancel.removeAttribute("hidden");
      }
    }
    overlay.hidden = false;
    overlay.removeAttribute("hidden");
    if (nameInput) nameInput.focus();
  }

  function showEmailCapture(name) {
    pendingEmailPlayer = name;
    showAuthOverlay("email");
  }

  function hideAuthOverlay() {
    const overlay = $("auth-overlay");
    if (!overlay) return;
    overlay.hidden = true;
    overlay.setAttribute("hidden", "");
  }

  function setAuthError(msg) {
    const err = $("auth-error");
    if (!err) return;
    err.textContent = msg;
    err.hidden = false;
    err.removeAttribute("hidden");
  }

  function findAccountName(store, name) {
    const lower = name.toLowerCase();
    return Object.keys(store.accounts).find((k) => k.toLowerCase() === lower) || null;
  }

  async function submitAuth() {
    const honey = String(/** @type {HTMLInputElement | null} */ ($("auth-honey"))?.value || "");
    if (honey) {
      // Stil negeren (bot)
      return;
    }

    if (authMode === "email") {
      const name = pendingEmailPlayer;
      if (!name) {
        setAuthError("Geen speler geselecteerd. Log opnieuw in.");
        return;
      }
      const emailCheck = validateAuthEmail($("auth-email")?.value);
      if (!emailCheck.ok) {
        setAuthError(emailCheck.error);
        return;
      }
      const store = loadPlayersStore();
      if (!store.accounts[name]) {
        setAuthError("Speler niet gevonden. Log opnieuw in.");
        return;
      }
      store.accounts[name].email = emailCheck.email;
      savePlayersStore(store);
      notifyPlayerRegistration(store, name, emailCheck.email);
      pendingEmailPlayer = null;
      if (currentPlayer && currentPlayer !== name) {
        saveProgress();
        saveBestAttempts();
      }
      applyPlayerSession(name);
      hideAuthOverlay();
      return;
    }

    let name = normalizeName($("auth-name")?.value);
    const password = String($("auth-pass")?.value || "");
    const emailRaw = $("auth-email")?.value;
    if (!name) {
      setAuthError("Vul een naam in (max. 10 tekens).");
      return;
    }
    if (!password) {
      setAuthError("Vul een wachtwoord in.");
      return;
    }
    const store = loadPlayersStore();
    const existingKey = findAccountName(store, name);
    const passHash = await hashPassword(name, password);

    if (existingKey) {
      name = existingKey;
      if (store.accounts[existingKey].passHash !== passHash) {
        setAuthError("Verkeerd wachtwoord voor deze speler.");
        return;
      }
      if (!accountHasEmail(store.accounts[existingKey])) {
        // Bestaand profiel zonder e-mail: eerst e-mail vragen
        if (currentPlayer && currentPlayer !== name) {
          saveProgress();
          saveBestAttempts();
        }
        // Sessie nog niet starten tot e-mail ok is
        showEmailCapture(name);
        return;
      }
    } else {
      const emailCheck = validateAuthEmail(emailRaw);
      if (!emailCheck.ok) {
        setAuthError(emailCheck.error);
        return;
      }
      store.accounts[name] = {
        passHash,
        createdAt: Date.now(),
        email: emailCheck.email,
      };
      savePlayersStore(store);
      if (Object.keys(store.accounts).length === 1) migrateLegacyIfNeeded(name);
      notifyPlayerRegistration(store, name, emailCheck.email);
    }

    if (currentPlayer && currentPlayer !== name) {
      saveProgress();
      saveBestAttempts();
    }
    applyPlayerSession(name);
    hideAuthOverlay();
  }

  /**
   * Bij een gehaald level: bewaar alleen het kleinste aantal zetten.
   * @returns {{ current: number, best: number, isNewBest: boolean }}
   */
  function recordBestAttempts(lvl, moves) {
    const prev = bestAttempts[lvl];
    const isNewBest = prev == null || moves < prev;
    if (isNewBest) {
      bestAttempts[lvl] = moves;
      saveBestAttempts();
    }
    return { current: moves, best: bestAttempts[lvl], isNewBest };
  }

  function clamp(n, min, max) {
    return Math.min(max, Math.max(min, n));
  }

  function updateMovesHud() {
    if (hudMoves) hudMoves.textContent = String(levelMoves);
  }

  function syncStartButtons() {
    const progress = loadProgress();
    const startBtn = $("btn-start");
    const freshBtn = $("btn-new-game");
    if (progress && progress.level >= 1) {
      startBtn.textContent = `Verder spelen (level ${progress.level})`;
      if (freshBtn) {
        freshBtn.hidden = false;
        freshBtn.removeAttribute("hidden");
      }
    } else {
      startBtn.textContent = "Start";
      if (freshBtn) {
        freshBtn.hidden = true;
        freshBtn.setAttribute("hidden", "");
      }
    }
  }

  function showScreen(name) {
    for (const [key, el] of Object.entries(screens)) {
      if (!el) continue;
      const on = key === name;
      el.classList.toggle("active", on);
      if (on) el.removeAttribute("hidden");
      else el.setAttribute("hidden", "");
    }
  }

  function formatTime(ms) {
    const s = Math.max(0, Math.ceil(ms / 1000));
    const m = Math.floor(s / 60);
    const r = s % 60;
    return `${m}:${String(r).padStart(2, "0")}`;
  }

  function formatPlayTime(ms) {
    const totalSec = Math.max(0, Math.round(Number(ms) / 1000));
    if (totalSec < 60) return `${totalSec} s`;
    const m = Math.floor(totalSec / 60);
    const r = totalSec % 60;
    return `${m}:${String(r).padStart(2, "0")}`;
  }

  function gridKeyFromDims(c, r) {
    return `${c}x${r}`;
  }

  function formatGridKey(key) {
    const parts = String(key || "").split("x");
    if (parts.length !== 2) return String(key || "");
    return `${parts[0]}×${parts[1]}`;
  }

  function parseGridKey(key) {
    const parts = String(key || "").toLowerCase().split("x");
    const c = Math.floor(Number(parts[0]));
    const r = Math.floor(Number(parts[1]));
    if (!(c >= 2 && r >= 2 && (c * r) % 2 === 0)) return null;
    return { cols: c, rows: r };
  }

  function emptyTopBoards() {
    /** @type {Record<string, Array<{name:string,timeMs:number,moves:number,at?:string}>>} */
    const o = {};
    for (const k of DEFAULT_GRID_KEYS) o[k] = [];
    return o;
  }

  function allGridKeys(boards) {
    const set = new Set(DEFAULT_GRID_KEYS);
    if (boards && typeof boards === "object") {
      for (const k of Object.keys(boards)) {
        if (parseGridKey(k)) set.add(k);
      }
    }
    return [...set].sort((a, b) => {
      const pa = parseGridKey(a);
      const pb = parseGridKey(b);
      if (!pa || !pb) return a.localeCompare(b);
      return pa.cols - pb.cols || pa.rows - pb.rows;
    });
  }

  function minPlausibleTimeMs(cols, rows) {
    const pairs = (cols * rows) / 2;
    // Absolute ondergrens: ~0,25 s per paar (anti-cheat / onzin)
    return Math.max(1000, Math.floor(pairs * 250));
  }

  function maxPlausibleTimeMs() {
    return 30 * 60 * 1000;
  }

  function normalizeName(raw) {
    return String(raw || "").trim().slice(0, NAME_MAX);
  }

  function compareTopEntries(a, b) {
    if (a.timeMs !== b.timeMs) return a.timeMs - b.timeMs;
    const ma = Number(a.moves) || 0;
    const mb = Number(b.moves) || 0;
    if (ma !== mb) return ma - mb;
    const atA = a.at ? Date.parse(a.at) : Number.POSITIVE_INFINITY;
    const atB = b.at ? Date.parse(b.at) : Number.POSITIVE_INFINITY;
    return atA - atB;
  }

  function sanitizeTopEntry(raw, gridKey) {
    if (!raw || typeof raw !== "object") return null;
    const dims = parseGridKey(gridKey);
    if (!dims) return null;
    const name = normalizeName(raw.name);
    const timeMs = Math.round(Number(raw.timeMs));
    const moves = Math.floor(Number(raw.moves));
    if (!name) return null;
    if (!(timeMs > 0)) return null;
    if (timeMs < minPlausibleTimeMs(dims.cols, dims.rows)) return null;
    if (timeMs > maxPlausibleTimeMs()) return null;
    if (!(moves > 0) || moves > dims.cols * dims.rows * 40) return null;
    const at = typeof raw.at === "string" ? raw.at : undefined;
    return at ? { name, timeMs, moves, at } : { name, timeMs, moves };
  }

  function sanitizeTopBoards(data) {
    const out = emptyTopBoards();
    const src =
      data && typeof data === "object" && data.boards && typeof data.boards === "object"
        ? data.boards
        : data && typeof data === "object"
          ? data
          : {};
    for (const key of Object.keys(src)) {
      if (!parseGridKey(key)) continue;
      const list = Array.isArray(src[key]) ? src[key] : [];
      const cleaned = [];
      for (const item of list) {
        const e = sanitizeTopEntry(item, key);
        if (e) cleaned.push(e);
      }
      cleaned.sort(compareTopEntries);
      out[key] = cleaned.slice(0, 10);
    }
    return out;
  }

  function mergeTopBoards(a, b) {
    const keys = new Set([...allGridKeys(a), ...allGridKeys(b)]);
    /** @type {Record<string, Array<{name:string,timeMs:number,moves:number,at?:string}>>} */
    const out = emptyTopBoards();
    for (const key of keys) {
      const map = new Map();
      for (const e of [...(a[key] || []), ...(b[key] || [])]) {
        const prev = map.get(e.name);
        if (!prev || compareTopEntries(e, prev) < 0) map.set(e.name, e);
      }
      out[key] = [...map.values()].sort(compareTopEntries).slice(0, 10);
    }
    return out;
  }

  function normalizeResetEpoch(value) {
    const n = Math.floor(Number(value));
    return Number.isFinite(n) && n > 0 ? n : 0;
  }

  function entryIsPostReset(entry) {
    if (!entry || typeof entry.at !== "string") return false;
    const t = Date.parse(entry.at);
    return Number.isFinite(t) && t >= RESET_AT_MS;
  }

  function filterBoardsAfterReset(boards) {
    const out = emptyTopBoards();
    const src = boards && typeof boards === "object" ? boards : {};
    for (const key of allGridKeys(src)) {
      const list = Array.isArray(src[key]) ? src[key] : [];
      out[key] = list.filter(entryIsPostReset).slice(0, 10);
    }
    return out;
  }

  function readLocalTopStore() {
    try {
      const raw = localStorage.getItem(LOCAL_TOP_KEY);
      if (!raw) return { resetEpoch: 0, boards: emptyTopBoards() };
      const parsed = JSON.parse(raw);
      return {
        resetEpoch: normalizeResetEpoch(parsed && parsed.resetEpoch),
        boards: sanitizeTopBoards(parsed),
      };
    } catch {
      return { resetEpoch: 0, boards: emptyTopBoards() };
    }
  }

  function loadLocalTop() {
    return readLocalTopStore().boards;
  }

  function saveLocalTop(boards, resetEpoch = localResetEpoch) {
    localResetEpoch = normalizeResetEpoch(resetEpoch) || localResetEpoch || 0;
    try {
      localStorage.setItem(
        LOCAL_TOP_KEY,
        JSON.stringify({ v: 1, resetEpoch: localResetEpoch, boards })
      );
    } catch {
      /* ignore quota */
    }
  }

  function setLeaderboardStatus(msg) {
    remoteMessage = msg || "";
    const el = $("leaderboard-status");
    if (el) el.textContent = remoteMessage;
    const sync = $("top10-sync");
    if (sync) sync.textContent = remoteMessage;
  }

  async function fetchRemoteTop() {
    const bust = `${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
    const res = await fetch(`${REMOTE_BIN_URL}?_=${bust}`, {
      cache: "no-store",
      headers: { Accept: "application/json" },
    });
    if (!res.ok) throw new Error(`GET ${res.status}`);
    const json = await res.json();
    if (json && typeof json.updatedAt === "string") remoteUpdatedAt = json.updatedAt;
    return {
      boards: sanitizeTopBoards(json),
      updatedAt: remoteUpdatedAt,
      resetEpoch: normalizeResetEpoch(json && json.resetEpoch),
    };
  }

  async function putRemoteTop(boards, resetEpoch) {
    const epoch = Math.max(
      RESET_EPOCH,
      normalizeResetEpoch(resetEpoch),
      localResetEpoch
    );
    const body = JSON.stringify({
      v: 1,
      game: "dream-memory-top10",
      resetEpoch: epoch,
      boards,
      updatedAt: new Date().toISOString(),
    });
    const res = await fetch(REMOTE_BIN_URL, {
      method: "PUT",
      cache: "no-store",
      headers: {
        "Content-Type": "application/json",
        "X-Bin-Key": REMOTE_BIN_KEY,
      },
      body,
    });
    if (!res.ok) throw new Error(`PUT ${res.status}`);
    remoteUpdatedAt = JSON.parse(body).updatedAt;
    localResetEpoch = epoch;
  }

  async function refreshTop10({ silent } = { silent: false }) {
    const localStore = readLocalTopStore();
    localResetEpoch = localStore.resetEpoch;
    let local = localStore.boards;
    topByGrid = local;
    try {
      const remote = await fetchRemoteTop();
      const remoteEpoch = remote.resetEpoch;
      const targetEpoch = Math.max(RESET_EPOCH, remoteEpoch);
      let remoteBoards = remote.boards;
      let mustRestamp = remoteEpoch < RESET_EPOCH;
      if (mustRestamp) {
        remoteBoards = filterBoardsAfterReset(remoteBoards);
      }
      if (localResetEpoch < targetEpoch) {
        local = emptyTopBoards();
        topByGrid = remoteBoards;
        saveLocalTop(topByGrid, targetEpoch);
      } else {
        topByGrid = mergeTopBoards(remoteBoards, local);
        saveLocalTop(topByGrid, targetEpoch);
      }
      const age = remote.updatedAt
        ? Date.now() - Date.parse(remote.updatedAt)
        : Number.POSITIVE_INFINITY;
      // Keepalive of epoch-herstemp: verleng bin / herstel resetEpoch na oude clients
      if (mustRestamp || !Number.isFinite(age) || age >= KEEP_ALIVE_MS) {
        try {
          await putRemoteTop(topByGrid, targetEpoch);
        } catch {
          /* lezen lukte; keepalive mag falen */
        }
      }
      remoteOk = true;
      setLeaderboardStatus("Top 10 online (gedeeld).");
    } catch (err) {
      remoteOk = false;
      if (localResetEpoch < RESET_EPOCH) {
        local = emptyTopBoards();
        topByGrid = local;
        saveLocalTop(local, RESET_EPOCH);
      } else {
        topByGrid = local;
      }
      setLeaderboardStatus(
        "Online top 10 niet bereikbaar — lokale top 10 als reserve."
      );
      if (!silent) console.warn("top10 remote", err);
    }
    renderTop10List();
    return topByGrid;
  }

  async function submitTopScore(gridKey, name, timeMs, moves) {
    const entry = sanitizeTopEntry(
      { name, timeMs, moves, at: new Date().toISOString() },
      gridKey
    );
    if (!entry) return { rank: null, saved: false };

    const localStore = readLocalTopStore();
    localResetEpoch = localStore.resetEpoch;
    let local = localStore.boards;
    if (localResetEpoch < RESET_EPOCH) {
      local = emptyTopBoards();
      localResetEpoch = RESET_EPOCH;
    }
    const mergedLocal = mergeTopBoards(local, {
      ...emptyTopBoards(),
      [gridKey]: [entry],
    });
    saveLocalTop(mergedLocal, Math.max(RESET_EPOCH, localResetEpoch));
    topByGrid = mergedLocal;

    let rank =
      mergedLocal[gridKey].findIndex(
        (e) => e.name === entry.name && e.timeMs === entry.timeMs
      ) + 1;
    const rankEl = $("clear-rank");

    try {
      for (let attempt = 0; attempt < 3; attempt++) {
        const remote = await fetchRemoteTop();
        const remoteEpoch = remote.resetEpoch;
        const targetEpoch = Math.max(RESET_EPOCH, remoteEpoch, localResetEpoch);
        const remoteBoards =
          remoteEpoch < RESET_EPOCH
            ? filterBoardsAfterReset(remote.boards)
            : remote.boards;
        const next = mergeTopBoards(remoteBoards, {
          ...emptyTopBoards(),
          [gridKey]: [entry],
        });
        await putRemoteTop(next, targetEpoch);
        topByGrid = mergeTopBoards(next, mergedLocal);
        saveLocalTop(topByGrid, targetEpoch);
        remoteOk = true;
        setLeaderboardStatus("Top 10 online (gedeeld).");
        rank =
          topByGrid[gridKey].findIndex(
            (e) => e.name === entry.name && e.timeMs === entry.timeMs
          ) + 1;
        break;
      }
    } catch {
      remoteOk = false;
      setLeaderboardStatus(
        "Score lokaal bewaard — online top 10 niet bereikbaar."
      );
    }

    if (rankEl) {
      if (rank >= 1 && rank <= 10) {
        rankEl.hidden = false;
        rankEl.removeAttribute("hidden");
        rankEl.textContent = `Je staat op plaats ${rank} in de top 10 voor ${formatGridKey(gridKey)}.`;
      } else {
        rankEl.hidden = true;
        rankEl.setAttribute("hidden", "");
        rankEl.textContent = "";
      }
    }
    renderTop10List();
    return { rank, saved: true };
  }

  function renderTop10List() {
    const list = $("top10-list");
    const empty = $("top10-empty");
    const lead = $("top10-lead");
    if (!list) return;
    const key = top10GridKey;
    const rows = topByGrid[key] || [];
    if (lead) {
      lead.textContent = `Top 10 voor ${formatGridKey(key)} — laagste speeltijd is beter (solo).`;
    }
    list.innerHTML = "";
    rows.forEach((e, i) => {
      const li = document.createElement("li");
      li.innerHTML =
        `<span class="top10-rank">${i + 1}.</span>` +
        `<span class="top10-name"></span>` +
        `<span class="top10-score"></span>`;
      li.querySelector(".top10-name").textContent = e.name;
      li.querySelector(".top10-score").textContent = formatPlayTime(e.timeMs);
      list.appendChild(li);
    });
    if (empty) {
      empty.hidden = rows.length > 0;
      if (rows.length === 0) empty.removeAttribute("hidden");
      else empty.setAttribute("hidden", "");
    }
  }

  function openTop10(preferKey) {
    const overlay = $("top10-overlay");
    const chips = $("top10-size-chips");
    if (preferKey && parseGridKey(preferKey)) top10GridKey = preferKey;
    else if (!parseGridKey(top10GridKey)) top10GridKey = "4x4";
    if (chips) {
      chips.innerHTML = "";
      for (const key of allGridKeys(topByGrid)) {
        const btn = document.createElement("button");
        btn.type = "button";
        btn.className = "size-chip" + (key === top10GridKey ? " is-active" : "");
        btn.dataset.grid = key;
        btn.setAttribute("aria-pressed", key === top10GridKey ? "true" : "false");
        btn.textContent = formatGridKey(key);
        btn.addEventListener("click", () => {
          top10GridKey = key;
          chips.querySelectorAll(".size-chip").forEach((el) => {
            const on = el.dataset.grid === top10GridKey;
            el.classList.toggle("is-active", on);
            el.setAttribute("aria-pressed", on ? "true" : "false");
          });
          renderTop10List();
        });
        chips.appendChild(btn);
      }
    }
    renderTop10List();
    if (overlay) {
      overlay.hidden = false;
      overlay.removeAttribute("hidden");
    }
    refreshTop10({ silent: true }).catch(() => {});
  }

  function closeTop10() {
    const overlay = $("top10-overlay");
    if (!overlay) return;
    overlay.hidden = true;
    overlay.setAttribute("hidden", "");
  }

  function getPlayElapsedMs() {
    if (!levelStartMs) return 0;
    return Math.max(1, Math.round(performance.now() - levelStartMs));
  }

  function formatNlSeconds(sec) {
    const whole = Math.floor(sec);
    const frac = Math.round((sec - whole) * 10);
    if (frac === 0) return `${whole} s`;
    return `${whole},${frac} s`;
  }

  function syncTimeToggleUI() {
    const on = settings.timeLimitEnabled;
    timeToggleBtn.textContent = on ? "Aan" : "Uit";
    timeToggleBtn.setAttribute("aria-pressed", on ? "true" : "false");
    timeLimitField.classList.toggle("is-disabled", !on);
    timeRange.disabled = !on;
  }

  function syncSettingsUI() {
    flipRange.value = String(settings.flipDelayMs);
    timeRange.value = String(settings.startTimeLimitSec);
    outFlip.textContent = formatNlSeconds(settings.flipDelayMs / 1000);
    outTime.textContent = `${settings.startTimeLimitSec} s`;
    syncTimeToggleUI();
  }

  /**
   * Time limit: base from settings, −3s per level after 1, floor 25s.
   * Extra tiles also need time: +2s per extra pair beyond level 1.
   */
  function timeLimitForLevel(lvl, pairCount) {
    const base = settings.startTimeLimitSec;
    const levelPenalty = (lvl - 1) * 3;
    const pairBonus = Math.max(0, pairCount - 8) * 2;
    return Math.max(25, base - levelPenalty + pairBonus) * 1000;
  }

  /**
   * Levels 1–4: 4×4 → 4×5 → 4×6 → 4×7
   * Vanaf level 5: 5×8 → 5×9 → 5×10 …
   */
  function gridForLevel(lvl) {
    if (lvl <= 4) {
      return { cols: EARLY_COLS, rows: 3 + lvl };
    }
    return { cols: LATE_COLS, rows: LATE_START_ROWS + (lvl - 5) };
  }

  function formatGrid(g) {
    return `${g.cols}×${g.rows}`;
  }

  /** Genoeg unieke paren, ook als grid groter is dan SYMBOLS */
  function pickSymbols(pairCount) {
    const base = shuffle([...SYMBOLS]);
    if (pairCount <= base.length) return base.slice(0, pairCount);
    const out = [];
    let i = 0;
    while (out.length < pairCount) {
      out.push(`${base[i % base.length]}${Math.floor(i / base.length) || ""}`);
      i += 1;
    }
    return out;
  }

  function shuffle(arr) {
    for (let i = arr.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [arr[i], arr[j]] = [arr[j], arr[i]];
    }
    return arr;
  }

  function stopTimer() {
    if (timerId != null) {
      clearInterval(timerId);
      timerId = null;
    }
  }

  function startTimer() {
    stopTimer();
    levelStartMs = performance.now();
    // Duo: gedeelde endsAt zodat beide toestellen dezelfde seconde zien
    if (mode === "duo" && duoEndsAt > 0) {
      timerId = setInterval(() => {
        timeLeftMs = Math.max(0, duoEndsAt - Date.now());
        hudTime.textContent = formatTime(timeLeftMs);
        hudTime.classList.toggle("urgent", timeLeftMs <= 10000);
        if (timeLeftMs <= 0) {
          timeLeftMs = 0;
          hudTime.textContent = formatTime(0);
          onTimeout();
        }
      }, 200);
      return;
    }
    if (!settings.timeLimitEnabled) {
      // Geen limiet: toon speeltijd (omhoog tellen) voor score + top 10
      timeLeftMs = levelTimeLimitMs;
      hudTime.textContent = formatTime(0);
      hudTime.classList.remove("urgent");
      timerId = setInterval(() => {
        const elapsed = performance.now() - levelStartMs;
        hudTime.textContent = formatTime(elapsed);
      }, 200);
      return;
    }
    timerId = setInterval(() => {
      const elapsed = performance.now() - levelStartMs;
      timeLeftMs = levelTimeLimitMs - elapsed;
      hudTime.textContent = formatTime(timeLeftMs);
      hudTime.classList.toggle("urgent", timeLeftMs <= 10000);
      if (timeLeftMs <= 0) {
        timeLeftMs = 0;
        hudTime.textContent = formatTime(0);
        onTimeout();
      }
    }, 200);
  }

  function renderScoreList(ul, opts = {}) {
    const { currentLevelMoves = null, failedLevel = null } = opts;
    ul.innerHTML = "";
    if (levelScores.length === 0 && failedLevel == null) {
      const li = document.createElement("li");
      li.innerHTML = "<span>Nog geen levels</span><span>0</span>";
      ul.appendChild(li);
      return;
    }
    levelScores.forEach((pts, i) => {
      const lvl = i + 1;
      const best = bestAttempts[lvl];
      const bestTxt =
        best != null ? `<span class="score-meta">beste: ${best} zetten</span>` : "";
      const li = document.createElement("li");
      li.innerHTML = `<span>Level ${lvl}</span><span>+${pts}${bestTxt}</span>`;
      ul.appendChild(li);
    });
    if (failedLevel != null) {
      const best = bestAttempts[failedLevel];
      const bestTxt =
        best != null
          ? `<span class="score-meta">beste ooit: ${best} zetten</span>`
          : `<span class="score-meta">nog geen clear</span>`;
      const cur =
        currentLevelMoves != null
          ? `<span class="score-meta">deze poging: ${currentLevelMoves} zetten</span>`
          : "";
      const li = document.createElement("li");
      li.innerHTML = `<span>Level ${failedLevel} (bezig)</span><span>${cur}${bestTxt}</span>`;
      ul.appendChild(li);
    }
    const total = document.createElement("li");
    total.innerHTML = `<span><strong>Totaal</strong></span><span>${scoreTotal}</span>`;
    ul.appendChild(total);
  }

  function buildDeck(totalCells) {
    const odd = totalCells % 2 === 1;
    const playable = odd ? totalCells - 1 : totalCells;
    const pairCount = playable / 2;
    const pool = pickSymbols(pairCount);
    const cards = shuffle(pool.flatMap((s) => [s, s]));
    /** @type {Array<{ type: 'pair'|'filler', symbol?: string }>} */
    const deck = cards.map((symbol) => ({ type: "pair", symbol }));
    if (odd) {
      // Insert filler at a stable visual spot (center-ish)
      const insertAt = Math.floor(totalCells / 2);
      deck.splice(insertAt, 0, { type: "filler" });
    }
    return { deck, pairCount };
  }

  function setLogoFace(frontEl, index, cols, rowCount) {
    const col = index % cols;
    const row = Math.floor(index / cols);
    frontEl.style.backgroundSize = `${cols * 100}% ${rowCount * 100}%`;
    frontEl.style.backgroundPosition = `${(col / (cols - 1)) * 100}% ${(row / (rowCount - 1 || 1)) * 100}%`;
    // For single-row edge case (shouldn't happen): center
    if (rowCount === 1) frontEl.style.backgroundPosition = `${(col / (cols - 1)) * 100}% 50%`;
  }

  /**
   * @param {Array<{ type: string, symbol?: string }>} deck
   * @param {number} pairCount
   * @param {{ keepDuoProgress?: boolean }} [opts]
   */
  function renderBoardFromDeck(deck, pairCount, opts = {}) {
    const keepDuoProgress = Boolean(opts.keepDuoProgress);
    pairsNeeded = pairCount;
    if (!keepDuoProgress) {
      pairsFound = 0;
      levelMoves = 0;
    }
    firstTile = null;
    lockBoard = false;
    updateMovesHud();

    boardEl.style.gridTemplateColumns = `repeat(${cols}, 1fr)`;
    boardEl.style.setProperty("--board-cols", String(cols));
    boardEl.style.setProperty("--board-rows", String(rows));
    boardEl.classList.toggle("board-dense", cols >= LATE_COLS || rows >= 7);
    boardEl.innerHTML = "";
    boardEl.classList.remove("level-clear-pulse");

    deck.forEach((card, index) => {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "tile";
      btn.dataset.index = String(index);

      if (card.type === "filler") {
        btn.classList.add("is-filler");
        btn.disabled = true;
        btn.setAttribute("aria-label", "Vulvak smiley");
        btn.innerHTML = `<div class="tile-inner"><div class="tile-face">😊</div></div>`;
        boardEl.appendChild(btn);
        return;
      }

      btn.dataset.symbol = card.symbol;
      btn.setAttribute("aria-label", "Gesloten tegel");
      btn.innerHTML = `
        <div class="tile-inner">
          <div class="tile-face tile-front" aria-hidden="true"></div>
          <div class="tile-face tile-back" aria-hidden="true">${card.symbol}</div>
        </div>
      `;
      const front = btn.querySelector(".tile-front");
      setLogoFace(front, index, cols, rows);
      btn.addEventListener("click", () => onTileClick(btn));
      boardEl.appendChild(btn);
    });

    hudLevel.textContent = String(level);
    if (mode === "duo") {
      hudScore.textContent = "—";
      updateDuoHud();
    } else {
      hudScore.textContent = String(scoreTotal);
      const best = bestAttempts[level];
      playHint.textContent =
        `${formatGrid({ cols, rows })} · ${pairCount} paren · zet = 2 tegels` +
        (best != null ? ` · beste: ${best}` : "");
    }
  }

  function buildBoard() {
    const grid = gridForLevel(level);
    cols = grid.cols;
    rows = grid.rows;
    const total = cols * rows;
    const { deck, pairCount } = buildDeck(total);
    duoDeck = deck.map((c) =>
      c.type === "filler" ? { type: "filler" } : { type: "pair", symbol: c.symbol }
    );
    renderBoardFromDeck(deck, pairCount);
  }

  function myDuoRole() {
    return isHost ? "host" : "guest";
  }

  function isMyDuoTurn() {
    return mode !== "duo" || duoTurn === myDuoRole();
  }

  function clearTurnSyncTimer() {
    if (turnSyncTimer != null) {
      window.clearTimeout(turnSyncTimer);
      turnSyncTimer = null;
    }
  }

  function clearLockWatch() {
    if (lockWatchTimer != null) {
      window.clearTimeout(lockWatchTimer);
      lockWatchTimer = null;
    }
  }

  function clearRematchRequestTimer() {
    if (rematchRequestTimer != null) {
      window.clearTimeout(rematchRequestTimer);
      rematchRequestTimer = null;
    }
  }

  function clearResolveTimer() {
    if (duoResolveTimer != null) {
      window.clearTimeout(duoResolveTimer);
      duoResolveTimer = null;
    }
  }

  function clearStateBurstTimer() {
    if (stateBurstTimer != null) {
      window.clearTimeout(stateBurstTimer);
      stateBurstTimer = null;
    }
  }

  function resetDuoSequencing() {
    duoStateSeq = 0;
    lastAppliedStateSeq = 0;
    duoMoveSeq = 0;
    appliedReqIds = new Set();
    lastStatePayload = null;
    duoOpenIndices = [];
    duoMatchedIndices = [];
    duoPhase = "idle";
    duoLockUntil = 0;
    guestPendingReqId = null;
    hostFlipBusy = false;
    hostFlipQueue = [];
    clearTurnSyncTimer();
    clearLockWatch();
    clearResolveTimer();
    clearStateBurstTimer();
  }

  function tileSymbol(index) {
    // Enige waarheid: host-deck uit start-snapshot — nooit DOM/local shuffle
    const card = duoDeck && duoDeck[index];
    if (card && card.type === "pair") return String(card.symbol || "");
    return "";
  }

  function syncPairsFoundFromModel() {
    const fromMatched = Math.floor(duoMatchedIndices.length / 2);
    if (fromMatched !== pairsFound) pairsFound = fromMatched;
  }

  function buildAuthoritySnapshot(extra) {
    return Object.assign(
      {
        type: "state",
        round: duoRound,
        stateSeq: duoStateSeq,
        duoTurn,
        endsAt: duoEndsAt || undefined,
        pairsHost: duoPairsHost,
        pairsGuest: duoPairsGuest,
        pairsFound,
        moves: levelMoves,
        matched: duoMatchedIndices.slice(),
        flipped: duoOpenIndices.slice(),
        phase: duoPhase,
        lockUntil: duoLockUntil || 0,
        finished: duoFinished,
        gameActive,
        hostName: duoHostName,
        guestName: duoGuestName,
      },
      extra || {}
    );
  }

  function updateDuoLinkHud(note) {
    const el = $("duo-link-status");
    if (!el) return;
    if (mode !== "duo") {
      el.hidden = true;
      el.setAttribute("hidden", "");
      return;
    }
    el.hidden = false;
    el.removeAttribute("hidden");
    const role = myDuoRole();
    const seq = lastAppliedStateSeq || duoStateSeq;
    const base = duoGotStart
      ? `verbonden · ${role} · seq ${seq}`
      : `verbinden · ${role}`;
    el.textContent = note ? `${base} · ${note}` : base;
  }

  /** Host: één snapshot per wijziging — geen burst (WebRTC is betrouwbaar). */
  function hostBroadcastState(extra) {
    if (!isHost || !duo) return null;
    duoStateSeq += 1;
    lastAppliedStateSeq = duoStateSeq;
    const payload = buildAuthoritySnapshot(extra);
    lastStatePayload = payload;
    lastStateAt = Date.now();
    duo.send(Object.assign({}, payload));
    // Alleen op onbetrouwbaar transport: één late herhaling (geen ntfy-spam)
    const reliable = typeof duo.isReliable === "function" ? duo.isReliable() : false;
    if (!reliable) {
      window.setTimeout(() => {
        if (!isHost || !duo || !lastStatePayload) return;
        if (lastStatePayload.stateSeq !== payload.stateSeq) return;
        if (guestAckSeq >= payload.stateSeq) return;
        duo.send(Object.assign({}, lastStatePayload));
      }, 1200);
    }
    updateDuoLinkHud(reliable ? "p2p" : "gezonden");
    armLockWatch();
    return payload;
  }

  /** Geen periodieke 2s-spam meer — alleen na disconnect / handmatige sync. */
  function scheduleGuestPollOrHostHeartbeat() {
    clearTurnSyncTimer();
  }

  function armLockWatch() {
    clearLockWatch();
    if (mode !== "duo" || duoFinished) return;
    const waitMs = Math.max(
      800,
      (duoLockUntil > Date.now() ? duoLockUntil - Date.now() : 0) + 900
    );
    lockWatchTimer = window.setTimeout(() => {
      lockWatchTimer = null;
      if (mode !== "duo" || duoFinished) return;
      if (duoLockUntil > 0 && Date.now() >= duoLockUntil) {
        // Time-out: lock mag niet blijven hangen op één verloren bericht
        if (isHost && duoPhase === "resolve_wait") {
          // Host mistimer faalde — forceer resolve
          hostFinishMissResolve();
        } else {
          lockBoard = false;
          guestPendingReqId = null;
          if (duoOpenIndices.length < 2) duoPhase = duoOpenIndices.length ? "one_open" : "idle";
          updateDuoHud();
        }
      } else if (lockBoard && !isHost) {
        // Guest: vraag snapshot i.p.v. lokaal gokken
        if (duo) {
          duo.send({
            type: "state-request",
            role: "guest",
            round: duoRound,
            haveSeq: lastAppliedStateSeq,
            stuck: true,
          });
        }
      }
    }, waitMs);
  }

  /**
   * Altijd DOM uit lokale model-arrays tekenen.
   * Host mag hierop nooit wachten via relay-echo.
   */
  function paintDuoBoardFromModel() {
    syncPairsFoundFromModel();
    // Deck → DOM symbolen (nooit lokaal herschudden)
    if (duoDeck && duoDeck.length) {
      const tiles = boardEl.querySelectorAll(".tile");
      if (tiles.length !== duoDeck.length) {
        // Bord desync — herbouw uit host-deck
        const pairCount = duoDeck.filter((c) => c && c.type === "pair").length / 2;
        const savedPairs = pairsFound;
        const savedMoves = levelMoves;
        renderBoardFromDeck(duoDeck, pairCount, { keepDuoProgress: true });
        pairsFound = savedPairs;
        levelMoves = savedMoves;
        updateMovesHud();
      } else {
        tiles.forEach((t, i) => {
          if (!(t instanceof HTMLElement) || t.classList.contains("is-filler")) return;
          const card = duoDeck[i];
          if (card && card.type === "pair" && t.dataset.symbol !== card.symbol) {
            t.dataset.symbol = card.symbol;
            const back = t.querySelector(".tile-back");
            if (back) back.textContent = card.symbol;
          }
        });
      }
    }
    const matched = new Set(duoMatchedIndices);
    const flipped = new Set(duoOpenIndices);
    boardEl.querySelectorAll(".tile").forEach((t) => {
      if (!(t instanceof HTMLElement) || t.classList.contains("is-filler")) return;
      const idx = Number(t.dataset.index);
      const isMatched = matched.has(idx);
      const isFlipped = isMatched || flipped.has(idx);
      t.classList.toggle("is-matched", isMatched);
      t.classList.toggle("is-flipped", isFlipped);
      t.disabled = isMatched;
      // Matched tegels blijven zichtbaar (geen hide/remove)
      t.style.visibility = "visible";
      t.style.opacity = isMatched ? "0.92" : "";
      if (isMatched) t.setAttribute("aria-label", `Match: ${t.dataset.symbol}`);
      else if (isFlipped) t.setAttribute("aria-label", `Open: ${t.dataset.symbol}`);
      else t.setAttribute("aria-label", "Gesloten tegel");
    });

    firstTile =
      duoOpenIndices.length === 1
        ? /** @type {HTMLButtonElement | null} */ (
            boardEl.querySelector(`.tile[data-index="${duoOpenIndices[0]}"]`)
          )
        : null;

    const resolving =
      duoPhase === "resolve_wait" ||
      (duoLockUntil > Date.now() && duoOpenIndices.length >= 2);
    if (isHost) {
      lockBoard = resolving;
      guestPendingReqId = null;
    } else {
      lockBoard = resolving || Boolean(guestPendingReqId);
      if (duoLockUntil > 0 && Date.now() >= duoLockUntil && duoOpenIndices.length < 2) {
        lockBoard = Boolean(guestPendingReqId);
      }
    }
    updateDuoHud();
    updateDuoLinkHud();
    armLockWatch();
  }

  function applyAuthorityState(data) {
    if (!data || typeof data !== "object") return false;
    const seq = typeof data.stateSeq === "number" ? data.stateSeq : -1;
    const force = Boolean(data.forcePaint);
    if (!force && seq >= 0 && seq < lastAppliedStateSeq) return false;
    if (!force && seq === lastAppliedStateSeq && data.type === "state") {
      // Idempotente herhaling: wél pending-lock vrijgeven (ack kan op deze seq zitten)
      if (!isHost) {
        guestPendingReqId = null;
        const resolving =
          duoPhase === "resolve_wait" ||
          (duoLockUntil > Date.now() && duoOpenIndices.length >= 2);
        lockBoard = resolving;
        if (duo) {
          duo.send({ type: "state-ack", round: duoRound, stateSeq: seq });
        }
        updateDuoHud();
      }
      return true;
    }
    if (seq > lastAppliedStateSeq) lastAppliedStateSeq = seq;
    if (seq > duoStateSeq) duoStateSeq = seq;
    if (typeof data.round === "number" && data.round > 0) duoRound = data.round;

    if (typeof data.endsAt === "number" && data.endsAt > Date.now()) {
      duoEndsAt = data.endsAt;
      timeLeftMs = Math.max(0, duoEndsAt - Date.now());
      if (hudTime) hudTime.textContent = formatTime(timeLeftMs);
    }
    if (data.duoTurn === "host" || data.duoTurn === "guest") duoTurn = data.duoTurn;
    if (typeof data.pairsHost === "number") duoPairsHost = data.pairsHost;
    if (typeof data.pairsGuest === "number") duoPairsGuest = data.pairsGuest;
    if (typeof data.pairsFound === "number") pairsFound = data.pairsFound;
    if (typeof data.moves === "number") {
      levelMoves = data.moves;
      updateMovesHud();
    }
    if (typeof data.phase === "string") duoPhase = data.phase;
    if (typeof data.lockUntil === "number") duoLockUntil = data.lockUntil;
    if (typeof data.hostName === "string" && data.hostName) duoHostName = data.hostName;
    if (typeof data.guestName === "string" && data.guestName) duoGuestName = data.guestName;

    if (Array.isArray(data.matched)) {
      duoMatchedIndices = data.matched.map((n) => Number(n));
    }
    if (Array.isArray(data.flipped)) {
      duoOpenIndices = data.flipped.map((n) => Number(n));
    }

    if (data.ackOf && guestPendingReqId && data.ackOf === guestPendingReqId) {
      guestPendingReqId = null;
    }
    // Guest: elke nieuwere state wist pending flip-lock
    if (!isHost && data.type === "state") {
      guestPendingReqId = null;
    }

    lastStateAt = Date.now();
    paintDuoBoardFromModel();

    if (!isHost && duo && seq >= 0) {
      duo.send({ type: "state-ack", round: duoRound, stateSeq: seq });
    }

    if (data.finished && !duoFinished) {
      finishDuoGame(data.reason === "timeout" ? "timeout" : "remote");
    }
    return true;
  }

  function updateDuoHud() {
    const turnEl = $("hud-duo-turn");
    const pairsEl = $("hud-duo-pairs");
    const duoStat = $("hud-duo-stat");
    const soloActions = $("solo-play-actions");
    const duoActions = $("duo-play-actions");
    if (mode !== "duo") {
      if (turnEl) {
        turnEl.hidden = true;
        turnEl.setAttribute("hidden", "");
      }
      if (duoStat) {
        duoStat.hidden = true;
        duoStat.setAttribute("hidden", "");
      }
      if (soloActions) {
        soloActions.hidden = false;
        soloActions.removeAttribute("hidden");
      }
      if (duoActions) {
        duoActions.hidden = true;
        duoActions.setAttribute("hidden", "");
      }
      updateDuoLinkHud();
      return;
    }
    if (duoStat) {
      duoStat.hidden = false;
      duoStat.removeAttribute("hidden");
    }
    if (pairsEl) {
      pairsEl.textContent = `${duoPairsHost}–${duoPairsGuest}`;
      pairsEl.title = `${duoHostName}: ${duoPairsHost} · ${duoGuestName}: ${duoPairsGuest}`;
    }
    if (turnEl) {
      const mine = isMyDuoTurn();
      turnEl.hidden = false;
      turnEl.removeAttribute("hidden");
      turnEl.classList.toggle("is-mine", mine);
      turnEl.classList.toggle("is-theirs", !mine);
      turnEl.textContent = mine
        ? `Jij bent aan de beurt (${currentPlayer || myDuoRole()})`
        : `Beurt: ${duoTurn === "host" ? duoHostName : duoGuestName}`;
    }
    if (soloActions) {
      soloActions.hidden = true;
      soloActions.setAttribute("hidden", "");
    }
    if (duoActions) {
      duoActions.hidden = false;
      duoActions.removeAttribute("hidden");
    }
    playHint.textContent = `${duoHostName} ${duoPairsHost} · ${duoGuestName} ${duoPairsGuest} · level ${level}`;
    updateDuoLinkHud();
  }

  function hostFinishMissResolve() {
    if (!isHost) return;
    // Idempotent: voorkom dubbele beurtwissel (timer + lock-watch)
    if (duoPhase !== "resolve_wait") return;
    clearResolveTimer();
    duoOpenIndices = [];
    duoPhase = "idle";
    duoLockUntil = 0;
    duoTurn = duoTurn === "host" ? "guest" : "host";
    lockBoard = false;
    firstTile = null;
    paintDuoBoardFromModel();
    hostBroadcastState();
    pumpHostFlipQueue();
  }

  function pumpHostFlipQueue() {
    if (!isHost || hostFlipBusy) return;
    if (duoPhase === "resolve_wait" || Date.now() < duoLockUntil) return;
    while (hostFlipQueue.length) {
      const next = hostFlipQueue.shift();
      if (!next) break;
      if (duoPhase === "resolve_wait" || Date.now() < duoLockUntil) {
        hostFlipQueue.unshift(next);
        break;
      }
      if (next.role !== duoTurn) {
        hostBroadcastState(next.reqId ? { ackOf: next.reqId } : undefined);
        continue;
      }
      hostApplyFlipCore(next.role, next.index, next.reqId);
      if (duoPhase === "resolve_wait") break;
    }
  }

  /**
   * @param {"host"|"guest"} role
   * @param {number} index
   * @param {string} [reqId]
   */
  function hostEnqueueFlip(role, index, reqId) {
    if (!isHost) return;
    if (duoPhase === "resolve_wait" || Date.now() < duoLockUntil) {
      // Tijdens resolve: negeren + actuele snapshot (geen queue van verkeerde beurt)
      paintDuoBoardFromModel();
      hostBroadcastState(reqId ? { ackOf: reqId } : undefined);
      return;
    }
    if (hostFlipBusy) {
      hostFlipQueue.push({ role, index, reqId });
      return;
    }
    hostApplyFlipCore(role, index, reqId);
    pumpHostFlipQueue();
  }

  /**
   * Host-autoriteit: enige plek die tegels opent/sluit/matched.
   * Host rendert ALTIJD eerst lokaal; snapshot is alleen voor de guest.
   * @param {"host"|"guest"} role
   * @param {number} index
   * @param {string} [reqId]
   */
  function hostApplyFlipCore(role, index, reqId) {
    hostFlipBusy = true;
    try {
      if (!isHost || !gameActive || duoFinished) {
        hostBroadcastState(reqId ? { ackOf: reqId } : undefined);
        return;
      }
      if (reqId) {
        if (appliedReqIds.has(reqId)) {
          paintDuoBoardFromModel();
          hostBroadcastState({ ackOf: reqId });
          return;
        }
        appliedReqIds.add(reqId);
        if (appliedReqIds.size > 200) {
          appliedReqIds = new Set(Array.from(appliedReqIds).slice(-100));
        }
      }
      if (duoTurn !== role) {
        paintDuoBoardFromModel();
        hostBroadcastState(reqId ? { ackOf: reqId } : undefined);
        return;
      }
      if (duoPhase === "resolve_wait" || Date.now() < duoLockUntil) {
        paintDuoBoardFromModel();
        hostBroadcastState(reqId ? { ackOf: reqId } : undefined);
        return;
      }
      const idx = Number(index);
      if (!Number.isFinite(idx)) return;
      if (duoMatchedIndices.includes(idx) || duoOpenIndices.includes(idx)) {
        paintDuoBoardFromModel();
        hostBroadcastState(reqId ? { ackOf: reqId } : undefined);
        return;
      }
      if (!duoDeck || !duoDeck[idx] || duoDeck[idx].type === "filler") {
        paintDuoBoardFromModel();
        hostBroadcastState(reqId ? { ackOf: reqId } : undefined);
        return;
      }

      duoOpenIndices.push(idx);
      if (duoOpenIndices.length === 1) {
        duoPhase = "one_open";
        lockBoard = false;
        paintDuoBoardFromModel();
        hostBroadcastState(reqId ? { ackOf: reqId } : undefined);
        return;
      }

      levelMoves += 1;
      updateMovesHud();
      const a = duoOpenIndices[0];
      const b = duoOpenIndices[1];
      const match = tileSymbol(a) === tileSymbol(b) && tileSymbol(a) !== "";
      if (match) {
        duoMatchedIndices.push(a, b);
        syncPairsFoundFromModel();
        if (role === "host") duoPairsHost += 1;
        else duoPairsGuest += 1;
        duoOpenIndices = [];
        duoPhase = "idle";
        duoLockUntil = 0;
        lockBoard = false;
        paintDuoBoardFromModel();
        hostBroadcastState(reqId ? { ackOf: reqId } : undefined);
        if (pairsFound >= pairsNeeded) {
          finishDuoGame("clear");
        }
        return;
      }

      duoPhase = "resolve_wait";
      duoLockUntil = Date.now() + settings.flipDelayMs;
      lockBoard = true;
      paintDuoBoardFromModel();
      hostBroadcastState(reqId ? { ackOf: reqId } : undefined);
      clearResolveTimer();
      duoResolveTimer = window.setTimeout(() => {
        duoResolveTimer = null;
        hostFinishMissResolve();
      }, settings.flipDelayMs);
    } finally {
      hostFlipBusy = false;
    }
  }

  /** @deprecated use hostEnqueueFlip */
  function hostApplyFlip(role, index, reqId) {
    hostEnqueueFlip(role, index, reqId);
  }

  function onTileClick(btn) {
    if (!gameActive) return;
    if (btn.classList.contains("is-flipped") || btn.classList.contains("is-matched")) return;

    if (mode === "duo") {
      if (duoFinished) return;
      if (!isMyDuoTurn()) return;
      if (lockBoard || guestPendingReqId) return;
      if (duoPhase === "resolve_wait" || Date.now() < duoLockUntil) return;
      const index = Number(btn.dataset.index);
      if (isHost) {
        hostEnqueueFlip("host", index, `host-${++duoMoveSeq}-${index}`);
      } else if (duo) {
        guestPendingReqId = `guest-${++duoMoveSeq}-${index}-${Date.now()}`;
        lockBoard = true;
        armLockWatch();
        updateDuoLinkHud("flip…");
        duo.send({
          type: "flip-request",
          role: "guest",
          index,
          reqId: guestPendingReqId,
          round: duoRound,
          haveSeq: lastAppliedStateSeq,
        });
        // Time-out: als host niet antwoordt, unlock + state vragen
        const pendingId = guestPendingReqId;
        window.setTimeout(() => {
          if (guestPendingReqId && guestPendingReqId === pendingId && mode === "duo" && !isHost) {
            guestPendingReqId = null;
            lockBoard =
              duoPhase === "resolve_wait" ||
              (duoLockUntil > Date.now() && duoOpenIndices.length >= 2);
            if (duo) {
              duo.send({
                type: "state-request",
                role: "guest",
                round: duoRound,
                haveSeq: lastAppliedStateSeq,
                stuck: true,
              });
            }
            paintDuoBoardFromModel();
            updateDuoHud();
          }
        }, settings.flipDelayMs + 1800);
      }
      return;
    }

    // ——— Solo ———
    if (lockBoard) return;
    btn.classList.add("is-flipped");
    btn.setAttribute("aria-label", `Open: ${btn.dataset.symbol}`);

    if (!firstTile) {
      firstTile = btn;
      return;
    }

    const a = firstTile;
    const b = btn;
    lockBoard = true;
    levelMoves += 1;
    updateMovesHud();

    if (a.dataset.symbol === b.dataset.symbol) {
      a.classList.add("is-matched");
      b.classList.add("is-matched");
      a.disabled = true;
      b.disabled = true;
      a.setAttribute("aria-label", `Match: ${a.dataset.symbol}`);
      b.setAttribute("aria-label", `Match: ${b.dataset.symbol}`);
      pairsFound += 1;
      firstTile = null;
      lockBoard = false;
      if (pairsFound >= pairsNeeded) {
        onLevelClear();
      }
      return;
    }

    const delay = settings.flipDelayMs;
    window.setTimeout(() => {
      a.classList.remove("is-flipped");
      b.classList.remove("is-flipped");
      a.setAttribute("aria-label", "Gesloten tegel");
      b.setAttribute("aria-label", "Gesloten tegel");
      firstTile = null;
      lockBoard = false;
    }, delay);
  }

  function scoreForClear() {
    let remainingMs = timeLeftMs;
    if (!settings.timeLimitEnabled) {
      // Virtuele resttijd t.o.v. wat de limiet zou zijn geweest (sneller = meer)
      const elapsed = performance.now() - levelStartMs;
      remainingMs = Math.max(0, levelTimeLimitMs - elapsed);
    }
    const remainingSec = Math.max(0, remainingMs / 1000);
    const base = Math.round(remainingSec * 10);
    const speedBonus = Math.round((remainingMs / levelTimeLimitMs) * 50);
    return Math.max(10, base + speedBonus);
  }

  function duoWinnerText() {
    if (duoPairsHost > duoPairsGuest) return `${duoHostName} wint (${duoPairsHost}–${duoPairsGuest})`;
    if (duoPairsGuest > duoPairsHost) return `${duoGuestName} wint (${duoPairsGuest}–${duoPairsHost})`;
    return `Gelijkspel (${duoPairsHost}–${duoPairsGuest})`;
  }

  function finishDuoGame(reason) {
    if (duoFinished) return;
    duoFinished = true;
    gameActive = false;
    duoPhase = "finished";
    stopTimer();
    clearTurnSyncTimer();
    clearLockWatch();
    clearResolveTimer();
    lockBoard = true;
    const winner =
      duoPairsHost === duoPairsGuest
        ? null
        : duoPairsHost > duoPairsGuest
          ? "host"
          : "guest";
    if (isHost && duo && reason !== "remote") {
      hostBroadcastState({
        finished: true,
        reason,
        winner,
        gameActive: false,
      });
    }
    const title = reason === "clear" ? "Alle paren gevonden!" : "Tijd om!";
    $("clear-title").textContent = title;
    $("clear-detail").textContent =
      duoWinnerText() + " — Tik op Nog een keer (beide toestellen blijven in de kamer).";
    const ul = $("score-list");
    if (ul) {
      ul.innerHTML = "";
      const a = document.createElement("li");
      a.innerHTML = `<span>${duoHostName}</span><span>${duoPairsHost} paren</span>`;
      const b = document.createElement("li");
      b.innerHTML = `<span>${duoGuestName}</span><span>${duoPairsGuest} paren</span>`;
      ul.appendChild(a);
      ul.appendChild(b);
    }
    const nextBtn = $("btn-next-level");
    const replayBtn = $("btn-clear-replay");
    if (nextBtn) {
      nextBtn.hidden = true;
      nextBtn.setAttribute("hidden", "");
    }
    if (replayBtn) {
      replayBtn.hidden = false;
      replayBtn.removeAttribute("hidden");
      replayBtn.textContent = "Nog een keer";
    }
    scheduleGuestPollOrHostHeartbeat();
    window.setTimeout(() => showScreen("clear"), 350);
  }

  function scheduleGuestRematchNudge() {
    clearRematchRequestTimer();
    if (mode !== "duo" || isHost || !duo || !duoFinished) return;
    duo.send({
      type: "rematch-request",
      role: "guest",
      name: currentPlayer || duoGuestName || "Gast",
      round: duoRound,
    });
    rematchRequestTimer = window.setTimeout(() => {
      rematchRequestTimer = null;
      scheduleGuestRematchNudge();
    }, 2500);
  }

  function requestOrHostRematch() {
    if (mode !== "duo" || !duo) return;
    if (isHost) {
      clearRematchRequestTimer();
      hostBuildAndStart({ rematch: true });
      return;
    }
    const detail = $("clear-detail");
    if (detail) {
      detail.textContent =
        duoWinnerText() + " — Wachten op nieuw bord van de host…";
    }
    scheduleGuestRematchNudge();
  }

  function requestDuoResync() {
    if (mode !== "duo" || !duo) return;
    updateDuoLinkHud("resync…");
    if (isHost) {
      if (lastStatePayload) duo.send(Object.assign({}, lastStatePayload));
      else hostBroadcastState({ reason: "manual-resync" });
    } else {
      duo.send({
        type: "state-request",
        role: "guest",
        round: duoRound,
        haveSeq: lastAppliedStateSeq,
        manual: true,
      });
      if (typeof duo.pollCatchUp === "function") {
        duo.pollCatchUp().catch(() => {});
      }
    }
  }

  function onLevelClear() {
    if (!gameActive) return;
    if (mode === "duo") {
      finishDuoGame("clear");
      return;
    }
    gameActive = false;
    const elapsedMs = getPlayElapsedMs();
    stopTimer();
    boardEl.classList.add("level-clear-pulse");
    const pts = scoreForClear();
    levelScores.push(pts);
    scoreTotal += pts;
    hudScore.textContent = String(scoreTotal);
    const attempt = recordBestAttempts(level, levelMoves);
    pendingClearUndo = true;
    // Voortgang bewaren op het volgende level (hervatten na menu)
    if (currentPlayer) {
      localStorage.setItem(
        progressKey(currentPlayer),
        JSON.stringify({
          level: level + 1,
          levelScores,
          scoreTotal,
          updatedAt: Date.now(),
        })
      );
    }

    $("clear-title").textContent = `Level ${level} gehaald!`;
    const timeBit = settings.timeLimitEnabled
      ? `resterende tijd ${formatTime(timeLeftMs)} · speeltijd ${formatPlayTime(elapsedMs)}`
      : `speeltijd ${formatPlayTime(elapsedMs)} (geen limiet)`;
    const movesBit = attempt.isNewBest
      ? `${attempt.current} zetten — nieuw record!`
      : `${attempt.current} zetten (beste: ${attempt.best})`;
    $("clear-detail").textContent =
      `+${pts} punten (${timeBit}). ${movesBit}. Volgend bord: ${formatGrid(gridForLevel(level + 1))}.`;
    const rankEl = $("clear-rank");
    if (rankEl) {
      rankEl.hidden = true;
      rankEl.setAttribute("hidden", "");
      rankEl.textContent = "";
    }
    renderScoreList($("score-list"));
    const nextBtn = $("btn-next-level");
    const replayBtn = $("btn-clear-replay");
    if (nextBtn) {
      nextBtn.hidden = false;
      nextBtn.removeAttribute("hidden");
    }
    if (replayBtn) {
      replayBtn.hidden = false;
      replayBtn.removeAttribute("hidden");
    }
    const gKey = gridKeyFromDims(cols, rows);
    top10GridKey = gKey;
    if (currentPlayer) {
      submitTopScore(gKey, currentPlayer, elapsedMs, levelMoves).catch(() => {});
    }
    window.setTimeout(() => showScreen("clear"), 450);
  }

  function onTimeout() {
    if (!gameActive) return;
    if (mode === "duo") {
      finishDuoGame("timeout");
      return;
    }
    if (!settings.timeLimitEnabled) return;
    gameActive = false;
    stopTimer();
    lockBoard = true;
    saveProgress();
    const best = bestAttempts[level];
    const bestBit = best != null ? ` Beste ooit: ${best} zetten.` : "";
    $("over-detail").textContent =
      `Level ${level} niet op tijd na ${levelMoves} zetten.${bestBit} Opnieuw proberen behoudt je beste aantal zetten.`;
    renderScoreList($("over-score-list"), {
      failedLevel: level,
      currentLevelMoves: levelMoves,
    });
    showScreen("over");
  }

  function startLevel() {
    stopTimer();
    buildBoard();
    levelTimeLimitMs = timeLimitForLevel(level, pairsNeeded);
    timeLeftMs = levelTimeLimitMs;
    hudTime.classList.remove("urgent");
    hudTime.textContent = settings.timeLimitEnabled
      ? formatTime(timeLeftMs)
      : formatTime(0);
    gameActive = true;
    saveProgress();
    showScreen("play");
    startTimer();
  }

  function applyProgress(progress) {
    level = progress.level;
    levelScores = progress.levelScores.slice();
    scoreTotal = progress.scoreTotal;
  }

  /**
   * Zelfde level opnieuw: reset bord/zetten/timer.
   * Beste zetten blijven. Optioneel: clear-score van dit level terugdraaien.
   */
  function replaySameLevel(opts = {}) {
    const { undoClear = false } = opts;
    stopTimer();
    gameActive = false;
    if (undoClear && pendingClearUndo && levelScores.length > 0) {
      const pts = levelScores.pop() || 0;
      scoreTotal = Math.max(0, scoreTotal - pts);
      hudScore.textContent = String(scoreTotal);
      pendingClearUndo = false;
    }
    // Voortgang blijft op dit level (niet level+1)
    saveProgress();
    startLevel();
  }

  /** Opnieuw het huidige (niet-voltooide) level — niet terug naar 1 */
  function retryCurrentLevel() {
    replaySameLevel({ undoClear: false });
  }

  function startNewGame() {
    clearProgress();
    pendingClearUndo = false;
    level = 1;
    scoreTotal = 0;
    levelScores = [];
    startLevel();
  }

  function continueOrStart() {
    const progress = loadProgress();
    if (progress) {
      applyProgress(progress);
      startLevel();
      return;
    }
    startNewGame();
  }

  function nextLevel() {
    pendingClearUndo = false;
    level += 1;
    saveProgress();
    startLevel();
  }

  /** Levels 1…huidig level (gespeeld of bezig); leeg als nog geen voortgang */
  function playedLevels() {
    const maxFromScores = levelScores.length;
    const hasProgress = maxFromScores > 0 || gameActive || Boolean(loadProgress());
    const max = hasProgress ? Math.max(maxFromScores, level, 1) : 0;
    /** @type {number[]} */
    const out = [];
    for (let i = 1; i <= max; i += 1) out.push(i);
    return out;
  }

  function hideLevelConfirm() {
    const overlay = $("level-confirm-overlay");
    if (!overlay) return;
    overlay.hidden = true;
    overlay.setAttribute("hidden", "");
    pendingMenuLevel = null;
  }

  function hideLevelMenu() {
    const overlay = $("level-menu-overlay");
    if (overlay) {
      overlay.hidden = true;
      overlay.setAttribute("hidden", "");
    }
    hideLevelConfirm();
    menuPaused = false;
    menuFromStart = false;
  }

  function goToStartFromMenu() {
    stopTimer();
    if (gameActive) {
      gameActive = false;
      saveProgress();
    }
    hideLevelMenu();
    syncStartButtons();
    showScreen("start");
  }

  function renderLevelMenuList() {
    const ul = $("level-menu-list");
    const empty = $("level-menu-empty");
    if (!ul) return;
    ul.innerHTML = "";
    const levels = playedLevels();
    if (empty) {
      if (levels.length === 0) {
        empty.hidden = false;
        empty.removeAttribute("hidden");
      } else {
        empty.hidden = true;
        empty.setAttribute("hidden", "");
      }
    }
    levels.forEach((lvl) => {
      const li = document.createElement("li");
      const btn = document.createElement("button");
      btn.type = "button";
      const isCurrent = gameActive && lvl === level;
      btn.className = "level-menu-btn" + (isCurrent ? " is-current" : "");
      btn.dataset.level = String(lvl);
      const scored = levelScores[lvl - 1];
      const best = bestAttempts[lvl];
      let meta = "";
      if (isCurrent) meta = "bezig";
      else if (scored != null) meta = `+${scored}`;
      if (best != null) meta += (meta ? " · " : "") + `beste ${best}`;
      btn.innerHTML = `<span>Level ${lvl}</span><span class="level-menu-meta">${meta}</span>`;
      btn.addEventListener("click", () => askReplayLevel(lvl));
      li.appendChild(btn);
      ul.appendChild(li);
    });
  }

  function showLevelMenuOverlay() {
    hideLevelConfirm();
    renderLevelMenuList();
    const overlay = $("level-menu-overlay");
    if (!overlay) return;
    overlay.hidden = false;
    overlay.removeAttribute("hidden");
  }

  function openLevelMenuFromPlay() {
    if (!gameActive) return;
    stopTimer();
    menuPaused = true;
    menuFromStart = false;
    showLevelMenuOverlay();
  }

  function openLevelMenuFromStart() {
    if (!currentPlayer) {
      showAuthOverlay("boot");
      return;
    }
    const progress = loadProgress();
    if (progress) applyProgress(progress);
    else {
      level = 1;
      scoreTotal = 0;
      levelScores = [];
    }
    menuPaused = false;
    menuFromStart = true;
    showLevelMenuOverlay();
  }

  function askReplayLevel(targetLevel) {
    pendingMenuLevel = targetLevel;
    const detail = $("level-confirm-detail");
    if (detail) detail.textContent = `Level ${targetLevel}`;
    const title = $("level-confirm-title");
    if (title) title.textContent = "Dit level opnieuw spelen?";
    const overlay = $("level-confirm-overlay");
    if (!overlay) return;
    overlay.hidden = false;
    overlay.removeAttribute("hidden");
  }

  /**
   * Spring naar een gespeeld level: scores vanaf dat level worden gewist,
   * eerdere levelscores blijven; beste zetten blijven.
   */
  function jumpToPlayedLevel(targetLevel) {
    const target = Math.max(1, Math.floor(Number(targetLevel) || 1));
    stopTimer();
    gameActive = false;
    pendingClearUndo = false;
    menuPaused = false;
    menuFromStart = false;
    levelScores = levelScores.slice(0, Math.max(0, target - 1));
    scoreTotal = levelScores.reduce((a, b) => a + b, 0);
    level = target;
    if (hudScore) hudScore.textContent = String(scoreTotal);
    saveProgress();
    hideLevelMenu();
    startLevel();
  }

  function clearStartRequestTimer() {
    if (startRequestTimer != null) {
      window.clearTimeout(startRequestTimer);
      startRequestTimer = null;
    }
  }

  function scheduleGuestStartRequest() {
    clearStartRequestTimer();
    if (mode !== "duo" || isHost || !duo || duoGotStart) return;
    duo.send({ type: "start-request", role: "guest", name: currentPlayer || "Gast" });
    const err = $("duo-join-error");
    if (err) {
      err.textContent = "Verbonden — wachten op het bord van de host…";
      err.hidden = false;
      err.removeAttribute("hidden");
    }
    startRequestTimer = window.setTimeout(() => {
      startRequestTimer = null;
      scheduleGuestStartRequest();
    }, 2200);
  }

  function burstSendStart(payload) {
    if (!duo || !payload) return;
    lastStartPayload = payload;
    duo.send(Object.assign({}, payload));
    // WebRTC: één keer genoeg. Anders max 1 late retry (geen ntfy-burst).
    const reliable = typeof duo.isReliable === "function" ? duo.isReliable() : false;
    if (!reliable) {
      window.setTimeout(() => {
        if (mode !== "duo" || !duo || !lastStartPayload) return;
        if (lastStartPayload.round !== payload.round) return;
        duo.send(Object.assign({}, lastStartPayload));
      }, 1500);
    }
  }

  function leaveDuo() {
    clearStartRequestTimer();
    clearRematchRequestTimer();
    clearTurnSyncTimer();
    clearLockWatch();
    clearResolveTimer();
    clearStateBurstTimer();
    stopTimer();
    gameActive = false;
    if (duo) {
      try {
        duo.destroy();
      } catch {
        /* ignore */
      }
      duo = null;
    }
    mode = "solo";
    duoGotStart = false;
    duoFinished = false;
    duoDeck = null;
    duoEndsAt = 0;
    lastStartPayload = null;
    guestAckSeq = 0;
    resetDuoSequencing();
    duoRound = 0;
    const replayBtn = $("btn-clear-replay");
    if (replayBtn) replayBtn.textContent = "Zelfde level opnieuw";
    updateDuoHud();
    syncStartButtons();
    showScreen("start");
  }

  function beginDuoFromStart(data) {
    clearStartRequestTimer();
    clearRematchRequestTimer();
    clearTurnSyncTimer();
    clearLockWatch();
    clearResolveTimer();
    duoGotStart = true;
    if (typeof data.level === "number") level = Math.max(1, Math.floor(data.level));
    if (typeof data.flipDelayMs === "number") {
      settings.flipDelayMs = clamp(data.flipDelayMs, 400, 2000);
    }
    if (typeof data.timeLimitEnabled === "boolean") {
      settings.timeLimitEnabled = data.timeLimitEnabled;
    }
    if (typeof data.startTimeLimitSec === "number") {
      settings.startTimeLimitSec = clamp(data.startTimeLimitSec, 30, 120);
    }
    if (typeof data.hostName === "string" && data.hostName) duoHostName = data.hostName;
    if (typeof data.guestName === "string" && data.guestName) duoGuestName = data.guestName;
    duoTurn = data.duoTurn === "guest" ? "guest" : "host";
    duoPairsHost = typeof data.pairsHost === "number" ? data.pairsHost : 0;
    duoPairsGuest = typeof data.pairsGuest === "number" ? data.pairsGuest : 0;
    duoFinished = false;
    pairsFound = typeof data.pairsFound === "number" ? data.pairsFound : 0;
    resetDuoSequencing();
    if (typeof data.round === "number" && data.round > 0) duoRound = Math.floor(data.round);
    if (typeof data.stateSeq === "number" && data.stateSeq >= 0) {
      duoStateSeq = data.stateSeq;
      lastAppliedStateSeq = data.stateSeq;
    }
    if (Array.isArray(data.matched)) duoMatchedIndices = data.matched.map((n) => Number(n));
    if (Array.isArray(data.flipped)) duoOpenIndices = data.flipped.map((n) => Number(n));
    firstTile = null;
    lockBoard = false;
    guestAckSeq = 0;

    const grid = gridForLevel(level);
    cols = grid.cols;
    rows = grid.rows;
    const deck = Array.isArray(data.deck) ? data.deck : null;
    if (!deck || !deck.length) {
      if ($("duo-join-error")) {
        $("duo-join-error").textContent = "Start zonder bord ontvangen — opnieuw joinen.";
      }
      return;
    }
    duoDeck = deck;
    const pairCount = deck.filter((c) => c && c.type === "pair").length / 2;
    const keepPairs = pairsFound;
    const keepMoves = levelMoves;
    renderBoardFromDeck(deck, pairCount, { keepDuoProgress: true });
    pairsFound = keepPairs;
    levelMoves = keepMoves;
    updateMovesHud();

    levelTimeLimitMs = timeLimitForLevel(level, pairsNeeded);
    if (typeof data.endsAt === "number" && data.endsAt > Date.now()) {
      duoEndsAt = data.endsAt;
    } else {
      duoEndsAt = Date.now() + levelTimeLimitMs;
    }
    timeLeftMs = Math.max(0, duoEndsAt - Date.now());
    hudTime.textContent = formatTime(timeLeftMs);
    gameActive = true;
    pendingClearUndo = false;
    lastStartPayload = {
      type: "start",
      round: duoRound,
      stateSeq: duoStateSeq,
      level,
      deck,
      hostName: duoHostName,
      guestName: duoGuestName,
      duoTurn,
      pairsHost: duoPairsHost,
      pairsGuest: duoPairsGuest,
      pairsFound,
      matched: duoMatchedIndices.slice(),
      flipped: duoOpenIndices.slice(),
      phase: duoPhase,
      flipDelayMs: settings.flipDelayMs,
      timeLimitEnabled: true,
      startTimeLimitSec: settings.startTimeLimitSec,
      endsAt: duoEndsAt,
      finished: false,
    };
    const err = $("duo-join-error");
    if (err) {
      err.hidden = true;
      err.setAttribute("hidden", "");
    }
    const replayBtn = $("btn-clear-replay");
    if (replayBtn) replayBtn.textContent = "Zelfde level opnieuw";
    // Direct lokaal tekenen (host/guest) — niet afhankelijk van seq-echo
    paintDuoBoardFromModel();
    showScreen("play");
    updateDuoHud();
    startTimer();
    scheduleGuestPollOrHostHeartbeat();
    if (!isHost && duo) {
      duo.send({ type: "state-ack", round: duoRound, stateSeq: lastAppliedStateSeq });
    }
  }

  /**
   * @param {{ rematch?: boolean }} [opts]
   */
  function hostBuildAndStart(opts = {}) {
    const rematch = Boolean(opts.rematch);
    const pick = $("duo-level-pick");
    if (!rematch) {
      level = pick ? clamp(Number(pick.value) || 1, 1, 12) : 1;
    }
    duoHostName = currentPlayer || "Host";
    duoTurn = "host";
    duoPairsHost = 0;
    duoPairsGuest = 0;
    duoGotStart = true;
    duoFinished = false;
    duoRound += 1;
    guestAckSeq = 0;
    resetDuoSequencing();
    clearRematchRequestTimer();
    const grid = gridForLevel(level);
    cols = grid.cols;
    rows = grid.rows;
    const built = buildDeck(cols * rows);
    duoDeck = built.deck.map((c) =>
      c.type === "filler" ? { type: "filler" } : { type: "pair", symbol: c.symbol }
    );
    renderBoardFromDeck(built.deck, built.pairCount);
    levelTimeLimitMs = timeLimitForLevel(level, pairsNeeded);
    duoEndsAt = Date.now() + levelTimeLimitMs;
    timeLeftMs = levelTimeLimitMs;
    duoStateSeq = 0;
    lastAppliedStateSeq = 0;
    const payload = {
      type: "start",
      round: duoRound,
      stateSeq: 0,
      level,
      deck: duoDeck,
      hostName: duoHostName,
      guestName: duoGuestName,
      duoTurn: "host",
      pairsHost: 0,
      pairsGuest: 0,
      pairsFound: 0,
      matched: [],
      flipped: [],
      phase: "idle",
      lockUntil: 0,
      flipDelayMs: settings.flipDelayMs,
      timeLimitEnabled: true,
      startTimeLimitSec: settings.startTimeLimitSec,
      endsAt: duoEndsAt,
      finished: false,
      gameActive: true,
    };
    lastStatePayload = Object.assign({}, payload, { type: "state" });
    burstSendStart(payload);
    gameActive = true;
    lockBoard = false;
    const replayBtn = $("btn-clear-replay");
    if (replayBtn) replayBtn.textContent = "Zelfde level opnieuw";
    showScreen("play");
    updateDuoHud();
    startTimer();
    scheduleGuestPollOrHostHeartbeat();
    const st = $("duo-host-status");
    if (st) st.textContent = rematch ? "Nieuw spel gestart" : "Verbonden — spel gestart";
    updateDuoLinkHud(rematch ? "rematch" : "start");
  }

  function ensureDuo() {
    if (!window.MemoryDuo || !window.MemoryDuo.DuoSession) {
      throw new Error("Multiplayer-module ontbreekt — Nu updaten?");
    }
    if (duo) {
      try {
        duo.destroy();
      } catch {
        /* ignore */
      }
    }
    duo = new window.MemoryDuo.DuoSession();
    try {
      window.__memoryDuo = duo;
    } catch {
      /* ignore */
    }
    duo.onStatus = (msg) => {
      const st = $("duo-host-status");
      const err = $("duo-join-error");
      if (isHost && st) st.textContent = msg;
      if (!isHost && err && !duoGotStart) {
        err.textContent = msg;
        err.hidden = false;
        err.removeAttribute("hidden");
      }
      updateDuoLinkHud(msg);
    };
    duo.onConnected = () => {
      if (isHost) {
        window.setTimeout(() => {
          if (mode === "duo" && isHost && duo && !gameActive && !duoGotStart) {
            hostBuildAndStart();
          } else if (mode === "duo" && isHost && duo && lastStartPayload) {
            burstSendStart(lastStartPayload);
            if (lastStatePayload) duo.send(Object.assign({}, lastStatePayload));
          }
        }, 350);
      } else {
        if (duo) {
          duo.send({
            type: "player-info",
            name: currentPlayer || "Gast",
            role: "guest",
          });
        }
        scheduleGuestStartRequest();
      }
      const stats = typeof duo.getStats === "function" ? duo.getStats() : null;
      updateDuoLinkHud(stats && stats.transport ? stats.transport : "peer ok");
    };
    duo.onDisconnected = () => {
      updateDuoLinkHud("verbroken");
      if (!isHost && duo && duoGotStart) {
        duo.send({
          type: "state-request",
          role: "guest",
          round: duoRound,
          haveSeq: lastAppliedStateSeq,
          reconnect: true,
        });
      } else if (isHost && lastStatePayload && duo) {
        duo.send(Object.assign({}, lastStatePayload));
      }
    };
    duo.onMessage = (data) => {
      if (!data || typeof data !== "object") return;
      if (
        data.type === "ping" ||
        data.type === "hello" ||
        data.type === "welcome" ||
        data.type === "peer-ready"
      ) {
        return;
      }

      if (data.type === "player-info" && data.role === "guest") {
        if (typeof data.name === "string" && data.name) duoGuestName = data.name;
        updateDuoHud();
        return;
      }

      if (data.type === "state-ack") {
        if (!isHost) return;
        if (typeof data.stateSeq === "number" && data.stateSeq > guestAckSeq) {
          guestAckSeq = data.stateSeq;
          updateDuoLinkHud(`ack ${guestAckSeq}`);
        }
        return;
      }

      if (data.type === "rematch-request") {
        if (typeof data.name === "string" && data.name) duoGuestName = data.name;
        if (isHost && duo && (duoFinished || !gameActive)) {
          hostBuildAndStart({ rematch: true });
        } else if (isHost && duo && lastStartPayload && gameActive) {
          burstSendStart(lastStartPayload);
          if (lastStatePayload) duo.send(Object.assign({}, lastStatePayload));
        }
        return;
      }

      if (data.type === "start-request") {
        if (typeof data.name === "string" && data.name) duoGuestName = data.name;
        if (isHost && lastStartPayload && duo) {
          burstSendStart(lastStartPayload);
          if (lastStatePayload) duo.send(Object.assign({}, lastStatePayload));
        }
        return;
      }

      if (data.type === "state-request") {
        if (!isHost || !duo) return;
        if (lastStatePayload) duo.send(Object.assign({}, lastStatePayload));
        else if (lastStartPayload) burstSendStart(lastStartPayload);
        else if (duoGotStart) hostBroadcastState({ reason: "state-request" });
        return;
      }

      if (data.type === "flip-request") {
        if (!isHost) return;
        if (typeof data.round === "number" && data.round !== duoRound) {
          if (lastStatePayload) duo.send(Object.assign({}, lastStatePayload));
          return;
        }
        hostEnqueueFlip(
          "guest",
          Number(data.index),
          typeof data.reqId === "string" ? data.reqId : undefined
        );
        return;
      }

      if (!duoGotStart && data.type !== "start") {
        if (!isHost) scheduleGuestStartRequest();
        return;
      }

      if (data.type === "start") {
        if (duoGotStart && gameActive) {
          const incomingRound =
            typeof data.round === "number" ? data.round : duoRound;
          if (incomingRound <= duoRound) return;
        }
        beginDuoFromStart(data);
        return;
      }

      if (data.type === "state") {
        // Host is autoriteit — nooit remote state toepassen
        if (isHost) return;
        if (typeof data.round === "number" && data.round !== duoRound) {
          if (data.round > duoRound) scheduleGuestStartRequest();
          return;
        }
        applyAuthorityState(data);
        return;
      }
    };
    return duo;
  }


  function requirePlayer() {
    if (currentPlayer) return true;
    showAuthOverlay("boot");
    return false;
  }

  async function hostRoom() {
    if (!requirePlayer()) return;
    const joinBox = $("duo-join-box");
    const hostBox = $("duo-host-box");
    if (joinBox) {
      joinBox.hidden = true;
      joinBox.setAttribute("hidden", "");
    }
    if (hostBox) {
      hostBox.hidden = false;
      hostBox.removeAttribute("hidden");
    }
    const codeEl = $("duo-room-code");
    const st = $("duo-host-status");
    if (codeEl) codeEl.textContent = "······";
    if (st) st.textContent = "Kamer maken…";
    const copyBtn = $("btn-copy-code");
    if (copyBtn) {
      copyBtn.hidden = true;
      copyBtn.setAttribute("hidden", "");
    }
    try {
      isHost = true;
      mode = "duo";
      duoGotStart = false;
      gameActive = false;
      lastStartPayload = null;
      const session = ensureDuo();
      const code = await session.host();
      if (codeEl) codeEl.textContent = code;
      if (st) {
        st.textContent = "Laat dit scherm open tot de ander verbonden is.";
      }
      if (copyBtn) {
        copyBtn.hidden = false;
        copyBtn.removeAttribute("hidden");
      }
    } catch (err) {
      if (st) {
        st.textContent =
          "Kon kamer niet maken: " + (err && err.message ? err.message : "fout");
      }
    }
  }

  async function joinRoom() {
    if (!requirePlayer()) return;
    const code = ($("duo-join-code") && $("duo-join-code").value) || "";
    const err = $("duo-join-error");
    if (err) {
      err.hidden = true;
      err.setAttribute("hidden", "");
    }
    try {
      isHost = false;
      mode = "duo";
      duoGotStart = false;
      gameActive = false;
      duoGuestName = currentPlayer || "Gast";
      const session = ensureDuo();
      await session.join(code);
      if (duoGotStart) return;
      scheduleGuestStartRequest();
    } catch (e) {
      if (err) {
        err.textContent = e && e.message ? e.message : "Verbinden mislukt";
        err.hidden = false;
        err.removeAttribute("hidden");
      }
    }
  }

  // ——— Events ———
  $("btn-start").addEventListener("click", () => {
    if (!currentPlayer) {
      showAuthOverlay("boot");
      return;
    }
    mode = "solo";
    continueOrStart();
  });
  const btnNewGame = $("btn-new-game");
  if (btnNewGame) {
    btnNewGame.addEventListener("click", () => {
      if (!currentPlayer) {
        showAuthOverlay("boot");
        return;
      }
      startNewGame();
    });
  }
  $("btn-settings").addEventListener("click", () => {
    syncSettingsUI();
    showScreen("settings");
  });
  $("btn-settings-back").addEventListener("click", () => {
    syncStartButtons();
    showScreen("start");
  });
  timeToggleBtn.addEventListener("click", () => {
    settings.timeLimitEnabled = !settings.timeLimitEnabled;
    syncTimeToggleUI();
  });
  $("btn-settings-save").addEventListener("click", () => {
    settings.flipDelayMs = Number(flipRange.value);
    settings.startTimeLimitSec = Number(timeRange.value);
    // timeLimitEnabled already toggled live on the button
    saveSettings();
    syncStartButtons();
    showScreen("start");
  });
  flipRange.addEventListener("input", () => {
    outFlip.textContent = formatNlSeconds(Number(flipRange.value) / 1000);
  });
  timeRange.addEventListener("input", () => {
    outTime.textContent = `${timeRange.value} s`;
  });
  $("btn-next-level").addEventListener("click", nextLevel);
  $("btn-clear-replay").addEventListener("click", () => {
    if (mode === "duo") {
      requestOrHostRematch();
      return;
    }
    replaySameLevel({ undoClear: true });
  });
  $("btn-play-replay").addEventListener("click", () => {
    if (!gameActive && !pendingClearUndo) return;
    replaySameLevel({ undoClear: false });
  });
  $("btn-play-menu")?.addEventListener("click", () => {
    if (!gameActive) return;
    openLevelMenuFromPlay();
  });
  $("btn-start-menu")?.addEventListener("click", () => {
    openLevelMenuFromStart();
  });
  $("btn-level-menu-home")?.addEventListener("click", () => {
    goToStartFromMenu();
  });
  $("btn-level-confirm-no")?.addEventListener("click", () => {
    hideLevelConfirm();
  });
  $("btn-level-confirm-yes")?.addEventListener("click", () => {
    if (pendingMenuLevel == null) return;
    jumpToPlayedLevel(pendingMenuLevel);
  });
  $("btn-clear-home").addEventListener("click", () => {
    stopTimer();
    gameActive = false;
    pendingClearUndo = false;
    if (mode === "duo") {
      leaveDuo();
      return;
    }
    // level is al voltooid; progress wijst al naar level+1 via onLevelClear save
    syncStartButtons();
    showScreen("start");
  });
  $("btn-retry").addEventListener("click", retryCurrentLevel);
  $("btn-over-home").addEventListener("click", () => {
    stopTimer();
    gameActive = false;
    if (mode === "duo") {
      leaveDuo();
      return;
    }
    saveProgress();
    syncStartButtons();
    showScreen("start");
  });

  $("btn-duo")?.addEventListener("click", () => {
    if (!requirePlayer()) return;
    mode = "duo";
    showScreen("duo");
    const hostBox = $("duo-host-box");
    const joinBox = $("duo-join-box");
    if (hostBox) {
      hostBox.hidden = true;
      hostBox.setAttribute("hidden", "");
    }
    if (joinBox) {
      joinBox.hidden = true;
      joinBox.setAttribute("hidden", "");
    }
    const progress = loadProgress();
    const pick = $("duo-level-pick");
    const out = $("out-duo-level");
    if (pick) {
      const lvl = progress ? clamp(progress.level, 1, 8) : 1;
      pick.value = String(lvl);
      if (out) out.textContent = String(lvl);
    }
  });
  $("btn-duo-back")?.addEventListener("click", () => leaveDuo());
  $("btn-host")?.addEventListener("click", () => {
    hostRoom().catch(() => {});
  });
  $("btn-join-show")?.addEventListener("click", () => {
    const hostBox = $("duo-host-box");
    const joinBox = $("duo-join-box");
    if (hostBox) {
      hostBox.hidden = true;
      hostBox.setAttribute("hidden", "");
    }
    if (joinBox) {
      joinBox.hidden = false;
      joinBox.removeAttribute("hidden");
    }
  });
  $("btn-join")?.addEventListener("click", () => {
    joinRoom().catch(() => {});
  });
  $("duo-join-code")?.addEventListener("input", (e) => {
    const el = e.target;
    if (!(el instanceof HTMLInputElement)) return;
    el.value = el.value.toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 6);
  });
  $("duo-level-pick")?.addEventListener("input", () => {
    const pick = $("duo-level-pick");
    const out = $("out-duo-level");
    if (pick && out) out.textContent = pick.value;
  });
  $("btn-copy-code")?.addEventListener("click", async () => {
    const code = $("duo-room-code")?.textContent || "";
    try {
      await navigator.clipboard.writeText(code);
      const st = $("duo-host-status");
      if (st) st.textContent = "Code gekopieerd.";
    } catch {
      /* ignore */
    }
  });
  $("btn-duo-resync")?.addEventListener("click", () => requestDuoResync());
  $("btn-duo-leave")?.addEventListener("click", () => leaveDuo());

  $("btn-switch-player")?.addEventListener("click", () => {
    if (gameActive) {
      stopTimer();
      gameActive = false;
      saveProgress();
      saveBestAttempts();
    }
    showAuthOverlay(currentPlayer ? "switch" : "boot");
  });
  $("btn-auth-ok")?.addEventListener("click", () => {
    submitAuth().catch(() => setAuthError("Inloggen mislukt. Probeer opnieuw."));
  });
  $("btn-auth-cancel")?.addEventListener("click", () => {
    if (authMode === "switch" && currentPlayer) hideAuthOverlay();
  });
  $("auth-pass")?.addEventListener("keydown", (e) => {
    if (e.key === "Enter") {
      submitAuth().catch(() => setAuthError("Inloggen mislukt. Probeer opnieuw."));
    }
  });
  $("auth-email")?.addEventListener("keydown", (e) => {
    if (e.key === "Enter") {
      submitAuth().catch(() => setAuthError("Inloggen mislukt. Probeer opnieuw."));
    }
  });

  $("btn-top10")?.addEventListener("click", () => openTop10());
  $("btn-top10-close")?.addEventListener("click", () => closeTop10());
  $("btn-top10-refresh")?.addEventListener("click", () => {
    refreshTop10({ silent: false }).catch(() => {});
  });
  $("btn-clear-top10")?.addEventListener("click", () => {
    openTop10(gridKeyFromDims(cols, rows));
  });

  syncSettingsUI();
  showScreen("start");
  refreshTop10({ silent: true }).catch(() => {});

  // Auto-login laatste speler, anders registratie vragen
  const bootStore = loadPlayersStore();
  if (bootStore.lastPlayer && bootStore.accounts[bootStore.lastPlayer]) {
    if (!accountHasEmail(bootStore.accounts[bootStore.lastPlayer])) {
      showEmailCapture(bootStore.lastPlayer);
    } else {
      applyPlayerSession(bootStore.lastPlayer);
    }
  } else if (Object.keys(bootStore.accounts).length === 0) {
    showAuthOverlay("boot");
  } else if (bootStore.lastPlayer) {
    // lastPlayer zonder account — vraag opnieuw
    showAuthOverlay("boot");
  } else {
    showAuthOverlay("switch");
  }

  /** Test-hook (Playwright): top 10 + speeltijd + auth. */
  window.__memoryTest = {
    refreshTop10,
    submitTopScore,
    getPlayElapsedMs,
    openTop10,
    getResetEpoch: () => localResetEpoch,
    getTopBoards: () => topByGrid,
    readLocalTopStore,
    isTimeLimitEnabled: () => settings.timeLimitEnabled,
    setTimeLimitEnabled: (on) => {
      settings.timeLimitEnabled = !!on;
      syncTimeToggleUI();
      saveSettings();
    },
    submitAuth,
    loadPlayersStore,
    getCurrentPlayer: () => currentPlayer,
    getAuthMode: () => authMode,
  };
})();
