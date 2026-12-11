(() => {
  "use strict";

  const E = () => window.MahjongEngine;
  const PLAYERS_KEY = "dream-memory-players-v1";
  const SETTINGS_KEY = "mahjong-settings-v1";
  const LOCAL_TOP_KEY = "mahjong-top10-local-v1";
  const SAVE_KEY = "mahjong-save-v1";
  const NAME_MAX = 10;
  const GAME_ID = "mahjong";
  const GAME_NAME = "Mahjong";
  const MAX_SHUFFLES = 3;
  const TILE_W = 42;
  const TILE_H = 54;
  const TILE_GAP_X = 2;
  const TILE_GAP_Y = 2;
  /** Kleine 3D-offset zodat 10×10 + lagen nog netjes op gsm past. */
  const TILE_LIFT = 5;
  const TILE_Z_X = 3;
  const BOARD_PAD = 10;
  const SHADOW_X = 8;
  const SHADOW_Y = 10;
  const SELECT_LIFT = 6;
  const MIN_TILE_PX = 28;
  const ZOOM_STEP = 1.18;
  const SCROLL_PAD = 12;
  const TAP_MOVE_MAX = 12;

  const REMOTE_BIN_URL = "https://jsonstorage.com/gcX94D9EIV5CG2";
  const REMOTE_BIN_KEY = "-ZSAnIGvoH0AbyFzNtDBphURoWn_U_hr";
  const RESET_EPOCH = 1;
  const RESET_AT_MS = Date.parse("2026-12-11T10:45:26.669Z");
  const KEEP_ALIVE_MS = 20 * 24 * 60 * 60 * 1000;

  const $ = (id) => document.getElementById(id);

  const defaults = { sound: true };
  /** @type {{ sound: boolean }} */
  let settings = loadSettings();
  /** @type {string | null} */
  let currentPlayer = null;
  /** @type {"boot" | "switch" | "email"} */
  let authMode = "boot";
  /** @type {string | null} */
  let pendingEmailPlayer = null;

  let layoutId = "schildpad";
  let topLayoutId = "schildpad";
  let seed = 0;
  /** @type {ReturnType<ReturnType<typeof E>["getLayout"]> | null} */
  let layout = null;
  /** @type {Array<{slotIndex:number,typeId:string,removed:boolean}>} */
  let tiles = [];
  /** @type {Array<[number,number]> | null} */
  let solutionPath = null;
  let selected = -1;
  let moves = 0;
  let hintsUsed = 0;
  let undosUsed = 0;
  let shufflesLeft = MAX_SHUFFLES;
  let gameActive = false;
  let paused = false;
  let startedAt = 0;
  let elapsedMs = 0;
  /** @type {ReturnType<typeof setInterval> | null} */
  let timerId = null;
  /** @type {Array<{tiles:any[],moves:number,hintsUsed:number,undosUsed:number,shufflesLeft:number,elapsedMs:number}>} */
  let undoStack = [];
  let hintPair = null;
  let animating = false;
  /** Absolute board scale (1 = logical tile pixels). */
  let boardScale = 1;
  let boardLogicalW = 1;
  let boardLogicalH = 1;
  let lastBaseFit = 1;
  let suppressTileTapUntil = 0;
  /** @type {{ id: number, x: number, y: number, index: number } | null} */
  let tilePointer = null;
  /** @type {{ scale: number, dist: number } | null} */
  let pinchState = null;
  let boardUiBound = false;

  /** @type {Record<string, Array<{name:string,timeMs:number,hints:number,undos:number,at?:string}>>} */
  let topByLayout = emptyBoards();
  let remoteOk = false;
  let remoteMessage = "";
  let remoteUpdatedAt = "";
  let localResetEpoch = 0;

  const screens = {
    start: $("screen-start"),
    settings: $("screen-settings"),
    play: $("screen-play"),
    win: $("screen-win"),
  };

  function loadSettings() {
    try {
      const raw = localStorage.getItem(SETTINGS_KEY);
      if (!raw) return { ...defaults };
      const parsed = JSON.parse(raw);
      return {
        sound: typeof parsed.sound === "boolean" ? parsed.sound : defaults.sound,
      };
    } catch {
      return { ...defaults };
    }
  }

  function saveSettings() {
    localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings));
  }

  function emptyBoards() {
    /** @type {Record<string, any[]>} */
    const o = {};
    for (const id of E().MENU_LAYOUTS) o[id] = [];
    return o;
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

  function findAccountName(store, name) {
    const lower = name.toLowerCase();
    return Object.keys(store.accounts).find((k) => k.toLowerCase() === lower) || null;
  }

  async function hashPassword(name, password) {
    const data = new TextEncoder().encode(`${name.toLowerCase()}:${password}`);
    const buf = await crypto.subtle.digest("SHA-256", data);
    return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
  }

  function normalizeName(raw) {
    return String(raw || "").trim().slice(0, NAME_MAX);
  }

  function showScreen(name) {
    for (const [key, el] of Object.entries(screens)) {
      if (!el) continue;
      const on = key === name;
      el.classList.toggle("active", on);
      if (on) {
        el.hidden = false;
        el.removeAttribute("hidden");
      } else {
        el.hidden = true;
        el.setAttribute("hidden", "");
      }
    }
  }

  function setPlayerBadges(name) {
    const start = $("player-badge-start");
    const play = $("player-badge-play");
    for (const el of [start, play]) {
      if (!el) continue;
      if (name) {
        el.textContent = name;
        el.hidden = false;
        el.removeAttribute("hidden");
      } else {
        el.hidden = true;
        el.setAttribute("hidden", "");
      }
    }
  }

  function applyPlayerSession(name) {
    currentPlayer = name;
    const store = loadPlayersStore();
    store.lastPlayer = name;
    savePlayersStore(store);
    setPlayerBadges(name);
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

  function openAuth(mode) {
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
    if (err) {
      err.hidden = true;
      err.textContent = "";
    }
    if (honey) honey.value = "";
    if (nameInput) nameInput.value = "";
    if (passInput) passInput.value = "";
    if (emailInput) emailInput.value = "";

    if (mode === "email") {
      if (title) title.textContent = "E-mailadres";
      if (lead) {
        lead.textContent =
          "Vul je e-mailadres in om je bestaande profiel te vervolledigen.";
      }
      setAuthCredentialsVisible(false);
      setAuthEmailVisible(true);
      if (cancel) {
        cancel.hidden = false;
        cancel.removeAttribute("hidden");
      }
    } else {
      if (title) title.textContent = mode === "switch" ? "Andere speler" : "Welkom";
      if (lead) {
        lead.textContent =
          "Kies een naam (max. 10 tekens), een wachtwoord en je e-mailadres.";
      }
      setAuthCredentialsVisible(true);
      setAuthEmailVisible(true);
      if (cancel) {
        const showCancel = mode === "switch";
        cancel.hidden = !showCancel;
        if (showCancel) cancel.removeAttribute("hidden");
        else cancel.setAttribute("hidden", "");
      }
    }
    if (overlay) {
      overlay.hidden = false;
      overlay.removeAttribute("hidden");
    }
    setTimeout(() => {
      if (mode === "email") emailInput?.focus();
      else nameInput?.focus();
    }, 50);
  }

  function closeAuth() {
    const overlay = $("auth-overlay");
    if (!overlay) return;
    overlay.hidden = true;
    overlay.setAttribute("hidden", "");
  }

  async function submitAuth() {
    const err = $("auth-error");
    const honey = /** @type {HTMLInputElement | null} */ ($("auth-honey"));
    if (honey && honey.value) return;

    if (authMode === "email") {
      const emailInput = /** @type {HTMLInputElement | null} */ ($("auth-email"));
      const v = validateAuthEmail(emailInput?.value);
      if (!v.ok) {
        if (err) {
          err.textContent = v.error || "Ongeldig e-mailadres.";
          err.hidden = false;
          err.removeAttribute("hidden");
        }
        return;
      }
      const store = loadPlayersStore();
      const key = pendingEmailPlayer || store.lastPlayer;
      if (key && store.accounts[key]) {
        store.accounts[key].email = v.email;
        savePlayersStore(store);
        notifyPlayerRegistration(store, key, v.email);
        applyPlayerSession(key);
      }
      pendingEmailPlayer = null;
      closeAuth();
      afterPlayerReady();
      return;
    }

    const nameInput = /** @type {HTMLInputElement | null} */ ($("auth-name"));
    const passInput = /** @type {HTMLInputElement | null} */ ($("auth-pass"));
    const emailInput = /** @type {HTMLInputElement | null} */ ($("auth-email"));
    const name = normalizeName(nameInput?.value);
    const pass = String(passInput?.value || "");
    if (!name || name.length < 1) {
      if (err) {
        err.textContent = "Vul een naam in.";
        err.hidden = false;
        err.removeAttribute("hidden");
      }
      return;
    }
    if (pass.length < 4) {
      if (err) {
        err.textContent = "Wachtwoord minstens 4 tekens.";
        err.hidden = false;
        err.removeAttribute("hidden");
      }
      return;
    }
    const store = loadPlayersStore();
    const existing = findAccountName(store, name);
    const hash = await hashPassword(existing || name, pass);

    if (existing) {
      const acc = store.accounts[existing];
      if (acc.passHash !== hash) {
        if (err) {
          err.textContent = "Verkeerd wachtwoord.";
          err.hidden = false;
          err.removeAttribute("hidden");
        }
        return;
      }
      if (!accountHasEmail(acc)) {
        const v = validateAuthEmail(emailInput?.value);
        if (!v.ok) {
          if (err) {
            err.textContent = v.error || "E-mailadres verplicht.";
            err.hidden = false;
            err.removeAttribute("hidden");
          }
          return;
        }
        acc.email = v.email;
        notifyPlayerRegistration(store, existing, v.email);
      }
      savePlayersStore(store);
      applyPlayerSession(existing);
      closeAuth();
      afterPlayerReady();
      return;
    }

    const v = validateAuthEmail(emailInput?.value);
    if (!v.ok) {
      if (err) {
        err.textContent = v.error || "E-mailadres verplicht bij nieuwe naam.";
        err.hidden = false;
        err.removeAttribute("hidden");
      }
      return;
    }
    store.accounts[name] = {
      passHash: hash,
      createdAt: Date.now(),
      email: v.email,
    };
    savePlayersStore(store);
    notifyPlayerRegistration(store, name, v.email);
    applyPlayerSession(name);
    closeAuth();
    afterPlayerReady();
  }

  function requirePlayer() {
    if (currentPlayer) return true;
    openAuth("boot");
    return false;
  }

  function afterPlayerReady() {
    updateResumeButton();
    refreshTop10({ silent: true }).catch(() => {});
  }

  /* ——— sound ——— */
  function playTone(freq, dur, type = "sine", gain = 0.04) {
    if (!settings.sound) return;
    try {
      const Ctx = window.AudioContext || window.webkitAudioContext;
      if (!Ctx) return;
      const ctx = playTone._ctx || (playTone._ctx = new Ctx());
      const osc = ctx.createOscillator();
      const g = ctx.createGain();
      osc.type = type;
      osc.frequency.value = freq;
      g.gain.value = gain;
      osc.connect(g);
      g.connect(ctx.destination);
      osc.start();
      g.gain.exponentialRampToValueAtTime(0.0001, ctx.currentTime + dur);
      osc.stop(ctx.currentTime + dur);
    } catch {
      /* ignore */
    }
  }
  playTone._ctx = null;

  function soundMatch() {
    playTone(660, 0.08);
    setTimeout(() => playTone(880, 0.1), 60);
  }
  function soundWin() {
    playTone(523, 0.12);
    setTimeout(() => playTone(659, 0.12), 100);
    setTimeout(() => playTone(784, 0.18), 200);
  }
  function soundFail() {
    playTone(180, 0.15, "triangle", 0.05);
  }

  /* ——— top 10 ——— */
  function sanitizeEntry(entry) {
    if (!entry || typeof entry !== "object") return null;
    const name = normalizeName(entry.name);
    const timeMs = Math.floor(Number(entry.timeMs));
    const hints = Math.max(0, Math.floor(Number(entry.hints) || 0));
    const undos = Math.max(0, Math.floor(Number(entry.undos) || 0));
    if (!name || !Number.isFinite(timeMs) || timeMs < 1000 || timeMs > 24 * 3600 * 1000) {
      return null;
    }
    const at = typeof entry.at === "string" ? entry.at : new Date().toISOString();
    return { name, timeMs, hints, undos, at };
  }

  function compareScores(a, b) {
    return (
      a.timeMs - b.timeMs ||
      a.hints + a.undos - (b.hints + b.undos) ||
      a.hints - b.hints ||
      a.undos - b.undos ||
      String(a.at).localeCompare(String(b.at)) ||
      a.name.localeCompare(b.name, "nl")
    );
  }

  function sanitizeBoards(json) {
    const out = emptyBoards();
    const src =
      json && json.boards && typeof json.boards === "object"
        ? json.boards
        : json && typeof json === "object"
          ? json
          : {};
    for (const id of E().MENU_LAYOUTS) {
      const list = Array.isArray(src[id]) ? src[id] : [];
      const map = new Map();
      for (const raw of list) {
        const e = sanitizeEntry(raw);
        if (!e) continue;
        const prev = map.get(e.name);
        if (!prev || compareScores(e, prev) < 0) map.set(e.name, e);
      }
      out[id] = [...map.values()].sort(compareScores).slice(0, 10);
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
    const out = emptyBoards();
    for (const id of E().MENU_LAYOUTS) {
      const list = boards && Array.isArray(boards[id]) ? boards[id] : [];
      out[id] = list.filter(entryIsPostReset).slice(0, 10);
    }
    return out;
  }

  function mergeBoards(a, b) {
    const combined = emptyBoards();
    for (const id of E().MENU_LAYOUTS) {
      combined[id] = [...(a[id] || []), ...(b[id] || [])];
    }
    return sanitizeBoards({ boards: combined });
  }

  function readLocalTopStore() {
    try {
      const raw = localStorage.getItem(LOCAL_TOP_KEY);
      if (!raw) return { resetEpoch: 0, boards: emptyBoards() };
      const parsed = JSON.parse(raw);
      return {
        resetEpoch: normalizeResetEpoch(parsed && parsed.resetEpoch),
        boards: sanitizeBoards(parsed),
      };
    } catch {
      return { resetEpoch: 0, boards: emptyBoards() };
    }
  }

  function saveLocalTop(boards, resetEpoch = localResetEpoch) {
    localResetEpoch = normalizeResetEpoch(resetEpoch) || localResetEpoch || 0;
    try {
      localStorage.setItem(
        LOCAL_TOP_KEY,
        JSON.stringify({ v: 1, resetEpoch: localResetEpoch, boards })
      );
    } catch {
      /* ignore */
    }
  }

  function setLeaderboardStatus(msg) {
    remoteMessage = msg || "";
    const el = $("leaderboard-status");
    if (el) el.textContent = remoteMessage;
    const sync = $("top10-sync");
    if (sync) sync.textContent = remoteMessage;
  }

  async function fetchRemoteBoards() {
    const bust = `${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
    const res = await fetch(`${REMOTE_BIN_URL}?_=${bust}`, {
      cache: "no-store",
      headers: { Accept: "application/json" },
    });
    if (!res.ok) throw new Error(`GET ${res.status}`);
    const json = await res.json();
    if (json && typeof json.updatedAt === "string") remoteUpdatedAt = json.updatedAt;
    return {
      boards: sanitizeBoards(json),
      updatedAt: remoteUpdatedAt,
      resetEpoch: normalizeResetEpoch(json && json.resetEpoch),
    };
  }

  async function putRemoteBoards(boards, resetEpoch) {
    const epoch = Math.max(RESET_EPOCH, normalizeResetEpoch(resetEpoch), localResetEpoch);
    const body = JSON.stringify({
      v: 1,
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
    topByLayout = local;
    try {
      const remote = await fetchRemoteBoards();
      const remoteEpoch = remote.resetEpoch;
      const targetEpoch = Math.max(RESET_EPOCH, remoteEpoch);
      let remoteBoards = remote.boards;
      let mustRestamp = remoteEpoch < RESET_EPOCH;
      if (mustRestamp) remoteBoards = filterBoardsAfterReset(remoteBoards);
      if (localResetEpoch < targetEpoch) {
        local = emptyBoards();
        topByLayout = remoteBoards;
        saveLocalTop(topByLayout, targetEpoch);
      } else {
        topByLayout = mergeBoards(remoteBoards, local);
        saveLocalTop(topByLayout, targetEpoch);
      }
      const age = remote.updatedAt
        ? Date.now() - Date.parse(remote.updatedAt)
        : Number.POSITIVE_INFINITY;
      if (mustRestamp || !Number.isFinite(age) || age >= KEEP_ALIVE_MS) {
        try {
          await putRemoteBoards(topByLayout, targetEpoch);
        } catch {
          /* ignore */
        }
      }
      remoteOk = true;
      setLeaderboardStatus("Top 10 online (gedeeld).");
    } catch (err) {
      remoteOk = false;
      if (localResetEpoch < RESET_EPOCH) {
        local = emptyBoards();
        topByLayout = local;
        saveLocalTop(local, RESET_EPOCH);
      } else {
        topByLayout = local;
      }
      setLeaderboardStatus("Online top 10 niet bereikbaar — lokale top 10 als reserve.");
      if (!silent) console.warn("top10 remote", err);
    }
    renderTop10List();
    return topByLayout;
  }

  async function submitScore(layoutKey, name, timeMs, hints, undos) {
    const entry = sanitizeEntry({
      name,
      timeMs,
      hints,
      undos,
      at: new Date().toISOString(),
    });
    if (!entry || !E().MENU_LAYOUTS.includes(layoutKey)) {
      return { rank: null, saved: false };
    }

    const localStore = readLocalTopStore();
    localResetEpoch = localStore.resetEpoch;
    let local = localStore.boards;
    if (localResetEpoch < RESET_EPOCH) {
      local = emptyBoards();
      localResetEpoch = RESET_EPOCH;
    }
    const patch = emptyBoards();
    patch[layoutKey] = [entry];
    const mergedLocal = mergeBoards(local, patch);
    saveLocalTop(mergedLocal, Math.max(RESET_EPOCH, localResetEpoch));
    topByLayout = mergedLocal;

    let rank =
      mergedLocal[layoutKey].findIndex(
        (e) => e.name === entry.name && e.timeMs === entry.timeMs
      ) + 1;
    const rankEl = $("win-rank");

    try {
      for (let attempt = 0; attempt < 3; attempt++) {
        const remote = await fetchRemoteBoards();
        const remoteEpoch = remote.resetEpoch;
        const targetEpoch = Math.max(RESET_EPOCH, remoteEpoch, localResetEpoch);
        const remoteBoards =
          remoteEpoch < RESET_EPOCH
            ? filterBoardsAfterReset(remote.boards)
            : remote.boards;
        const next = mergeBoards(remoteBoards, patch);
        await putRemoteBoards(next, targetEpoch);
        topByLayout = mergeBoards(next, mergedLocal);
        saveLocalTop(topByLayout, targetEpoch);
        remoteOk = true;
        setLeaderboardStatus("Top 10 online (gedeeld).");
        rank =
          topByLayout[layoutKey].findIndex(
            (e) => e.name === entry.name && e.timeMs === entry.timeMs
          ) + 1;
        break;
      }
    } catch {
      remoteOk = false;
      setLeaderboardStatus("Score lokaal bewaard — online top 10 niet bereikbaar.");
    }

    if (rankEl) {
      if (rank >= 1 && rank <= 10) {
        rankEl.hidden = false;
        rankEl.removeAttribute("hidden");
        rankEl.textContent = `Je staat op plaats ${rank} in de top 10 (${E().LAYOUT_LABELS_NL[layoutKey]}).`;
      } else {
        rankEl.hidden = true;
        rankEl.setAttribute("hidden", "");
        rankEl.textContent = "";
      }
    }
    renderTop10List();
    return { rank, saved: true };
  }

  function formatTime(ms) {
    const s = Math.max(0, Math.floor(ms / 1000));
    const m = Math.floor(s / 60);
    const r = s % 60;
    return `${m}:${String(r).padStart(2, "0")}`;
  }

  function formatDateNl(iso) {
    const t = Date.parse(iso);
    if (!Number.isFinite(t)) return "";
    try {
      return new Intl.DateTimeFormat("nl-BE", {
        timeZone: "Europe/Brussels",
        day: "2-digit",
        month: "2-digit",
        year: "numeric",
      }).format(new Date(t));
    } catch {
      return "";
    }
  }

  function renderTop10List() {
    const list = $("top10-list");
    const empty = $("top10-empty");
    const lead = $("top10-lead");
    if (!list) return;
    const rows = topByLayout[topLayoutId] || [];
    if (lead) {
      lead.textContent = `Top 10 — ${E().LAYOUT_LABELS_NL[topLayoutId] || topLayoutId}: kortste tijd, dan minder hints/ongedaan.`;
    }
    list.innerHTML = "";
    rows.forEach((e, i) => {
      const li = document.createElement("li");
      li.innerHTML =
        `<span class="top10-rank">${i + 1}.</span>` +
        `<span class="top10-name"></span>` +
        `<span class="top10-score"></span>` +
        `<span class="top10-date"></span>`;
      li.querySelector(".top10-name").textContent = e.name;
      li.querySelector(".top10-score").textContent =
        `${formatTime(e.timeMs)} · h${e.hints}/u${e.undos}`;
      li.querySelector(".top10-date").textContent = formatDateNl(e.at);
      list.appendChild(li);
    });
    if (empty) {
      empty.hidden = rows.length > 0;
      if (rows.length === 0) empty.removeAttribute("hidden");
      else empty.setAttribute("hidden", "");
    }
  }

  function openTop10() {
    const overlay = $("top10-overlay");
    const chips = $("top10-layout-chips");
    topLayoutId = layoutId;
    if (chips) {
      chips.innerHTML = "";
      for (const id of E().MENU_LAYOUTS) {
        const btn = document.createElement("button");
        btn.type = "button";
        btn.className = "size-chip" + (id === topLayoutId ? " is-active" : "");
        btn.dataset.layout = id;
        btn.setAttribute("aria-pressed", id === topLayoutId ? "true" : "false");
        btn.textContent = E().LAYOUT_LABELS_NL[id];
        btn.addEventListener("click", () => {
          topLayoutId = id;
          chips.querySelectorAll(".size-chip").forEach((el) => {
            const on = el.dataset.layout === topLayoutId;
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

  /* ——— persistence ——— */
  function saveGame() {
    if (!gameActive || !layout) {
      try {
        localStorage.removeItem(SAVE_KEY);
      } catch {
        /* ignore */
      }
      return;
    }
    const payload = {
      v: 1,
      layoutId,
      seed,
      tiles,
      solutionPath,
      moves,
      hintsUsed,
      undosUsed,
      shufflesLeft,
      elapsedMs: elapsedMs + (paused || !startedAt ? 0 : Date.now() - startedAt),
      player: currentPlayer,
      at: Date.now(),
    };
    try {
      localStorage.setItem(SAVE_KEY, JSON.stringify(payload));
    } catch {
      /* ignore */
    }
  }

  function loadSave() {
    try {
      const raw = localStorage.getItem(SAVE_KEY);
      if (!raw) return null;
      const p = JSON.parse(raw);
      if (!p || p.v !== 1 || !Array.isArray(p.tiles)) return null;
      if (E().remainingTiles(p.tiles) <= 0) return null;
      // Oude layout-ids (turtle/…) of onbekende indelingen: netjes laten vervallen.
      if (!E().LAYOUT_IDS.includes(p.layoutId)) {
        localStorage.removeItem(SAVE_KEY);
        return null;
      }
      const expected = E().getLayout(p.layoutId).slots.length;
      if (p.tiles.length !== expected) {
        localStorage.removeItem(SAVE_KEY);
        return null;
      }
      return p;
    } catch {
      return null;
    }
  }

  function clearSave() {
    try {
      localStorage.removeItem(SAVE_KEY);
    } catch {
      /* ignore */
    }
    updateResumeButton();
  }

  function updateResumeButton() {
    const btn = $("btn-resume");
    const hint = $("resume-hint");
    const save = loadSave();
    if (btn) {
      btn.hidden = !save;
      if (save) btn.removeAttribute("hidden");
      else btn.setAttribute("hidden", "");
    }
    if (hint) {
      if (save) {
        hint.hidden = false;
        hint.removeAttribute("hidden");
        hint.textContent = `Opgeslagen spel: ${E().LAYOUT_LABELS_NL[save.layoutId] || save.layoutId} (${E().remainingTiles(save.tiles)} tegels).`;
      } else {
        hint.hidden = true;
        hint.setAttribute("hidden", "");
        hint.textContent = "";
      }
    }
  }

  /* ——— game flow ——— */
  function stopTimer() {
    if (timerId) {
      clearInterval(timerId);
      timerId = null;
    }
  }

  function startTimer() {
    stopTimer();
    startedAt = Date.now();
    timerId = setInterval(() => {
      if (!gameActive || paused) return;
      updateHud();
    }, 250);
  }

  function currentElapsed() {
    if (!gameActive) return elapsedMs;
    if (paused || !startedAt) return elapsedMs;
    return elapsedMs + (Date.now() - startedAt);
  }

  function updateHud() {
    const hudLayout = $("hud-layout");
    const hudTime = $("hud-time");
    const hudMoves = $("hud-moves");
    const hudLeft = $("hud-left");
    if (hudLayout) {
      hudLayout.textContent = E().LAYOUT_LABELS_NL[layoutId] || layoutId;
    }
    if (hudTime) hudTime.textContent = formatTime(currentElapsed());
    if (hudMoves) hudMoves.textContent = String(moves);
    if (hudLeft) hudLeft.textContent = String(E().remainingTiles(tiles));
    const shBtn = $("btn-shuffle");
    if (shBtn) shBtn.textContent = `Schudden (${shufflesLeft})`;
  }

  function pushUndo() {
    undoStack.push({
      tiles: tiles.map((t) => ({ ...t })),
      moves,
      hintsUsed,
      undosUsed,
      shufflesLeft,
      elapsedMs: currentElapsed(),
    });
    if (undoStack.length > 200) undoStack.shift();
  }

  function beginGame({ reuseSeed, fromSave } = {}) {
    if (!requirePlayer()) return;
    const eng = E();
    stopTimer();
    paused = false;
    selected = -1;
    hintPair = null;
    animating = false;
    undoStack = [];

    if (fromSave) {
      const save = loadSave();
      if (!save) return;
      layoutId = save.layoutId;
      seed = save.seed;
      layout = eng.getLayout(layoutId);
      tiles = save.tiles.map((t) => ({ ...t }));
      solutionPath = save.solutionPath || null;
      moves = save.moves || 0;
      hintsUsed = save.hintsUsed || 0;
      undosUsed = save.undosUsed || 0;
      shufflesLeft =
        typeof save.shufflesLeft === "number" ? save.shufflesLeft : MAX_SHUFFLES;
      elapsedMs = save.elapsedMs || 0;
    } else {
      if (!reuseSeed) seed = (Math.random() * 0xffffffff) >>> 0;
      const deal = eng.generateDeal(layoutId, seed, 80);
      if (!deal) {
        const hint = $("play-hint");
        if (hint) hint.textContent = "Kon geen oplosbaar spel maken. Probeer opnieuw.";
        return;
      }
      seed = deal.seed;
      layout = eng.getLayout(deal.layoutId);
      tiles = deal.tiles.map((t) => ({ ...t }));
      solutionPath = deal.solutionPath;
      moves = 0;
      hintsUsed = 0;
      undosUsed = 0;
      shufflesLeft = MAX_SHUFFLES;
      elapsedMs = 0;
    }

    gameActive = true;
    showScreen("play");
    renderBoard();
    updateHud();
    startTimer();
    saveGame();
    const ph = $("play-hint");
    if (ph) {
      ph.textContent = fromSave
        ? "Spel hervat. Tik twee gelijke vrije tegels."
        : "Tik twee gelijke vrije tegels.";
    }
  }

  function slotPixelRect(slot, bounds) {
    const left =
      (slot.x - bounds.minX) * (TILE_W + TILE_GAP_X) + slot.z * TILE_Z_X;
    const top =
      (slot.y - bounds.minY) * (TILE_H + TILE_GAP_Y) - slot.z * TILE_LIFT;
    return { left, top, right: left + TILE_W, bottom: top + TILE_H };
  }

  function computeBoardMetrics(slots) {
    const bounds = E().layoutBounds(slots);
    let minL = Infinity;
    let minT = Infinity;
    let maxR = -Infinity;
    let maxB = -Infinity;
    for (const slot of slots) {
      const r = slotPixelRect(slot, bounds);
      if (r.left < minL) minL = r.left;
      if (r.top < minT) minT = r.top;
      if (r.right > maxR) maxR = r.right;
      if (r.bottom > maxB) maxB = r.bottom;
    }
    const originX = BOARD_PAD - minL;
    const originY = BOARD_PAD + SELECT_LIFT - minT;
    const width = Math.ceil(originX + maxR + SHADOW_X + BOARD_PAD);
    const height = Math.ceil(originY + maxB + SHADOW_Y + BOARD_PAD);
    return { bounds, originX, originY, width, height };
  }

  function renderBoard() {
    const board = $("board");
    if (!board || !layout) return;
    const slots = layout.slots;
    const metrics = computeBoardMetrics(slots);
    boardLogicalW = metrics.width;
    boardLogicalH = metrics.height;

    board.style.width = `${metrics.width}px`;
    board.style.height = `${metrics.height}px`;
    board.innerHTML = "";

    const freeSet = new Set(E().listFreeIndices(slots, tiles));
    const order = slots
      .map((_, i) => i)
      .filter((i) => tiles[i] && !tiles[i].removed)
      .sort((a, b) => {
        const sa = slots[a];
        const sb = slots[b];
        return sa.z - sb.z || sa.y - sb.y || sa.x - sb.x;
      });

    for (const i of order) {
      const slot = slots[i];
      const type = E().CATALOG_BY_ID[tiles[i].typeId];
      const el = document.createElement("button");
      el.type = "button";
      el.className = "mj-tile";
      el.dataset.index = String(i);
      if (freeSet.has(i)) el.classList.add("is-free");
      if (selected === i) el.classList.add("is-selected");
      if (hintPair && (hintPair[0] === i || hintPair[1] === i)) {
        el.classList.add("is-hint");
      }
      const r = slotPixelRect(slot, metrics.bounds);
      el.style.left = `${r.left + metrics.originX}px`;
      el.style.top = `${r.top + metrics.originY}px`;
      el.style.width = `${TILE_W}px`;
      el.style.height = `${TILE_H}px`;
      el.style.zIndex = String(10 + slot.z * 20 + slot.y);
      el.setAttribute("aria-label", type ? type.label : "Tegel");
      el.innerHTML = renderTileFaceHtml(type);
      bindTilePointer(el, i);
      board.appendChild(el);
    }

    fitBoard("layout");
  }

  function shortCaption(type) {
    if (type.suit === "bamboo" || type.suit === "dots" || type.suit === "chars") {
      return String(type.value);
    }
    if (type.suit === "wind") {
      return { east: "O", south: "Z", west: "W", north: "N" }[type.value] || "";
    }
    if (type.suit === "dragon") {
      return { red: "R", green: "G", white: "W" }[type.value] || "";
    }
    if (type.suit === "flower") return "B";
    if (type.suit === "season") return "S";
    return "";
  }

  /**
   * Dikkere, gsm-vriendelijke tegeltekening (SVG) i.p.v. fijne unicode-glyphs.
   */
  function renderTileFaceHtml(type) {
    if (!type) {
      return `<span class="mj-tile-face"><span class="mj-glyph">?</span></span>`;
    }
    const color = type.color || "#333";
    const art = tileArtSvg(type);
    const cap = shortCaption(type);
    return (
      `<span class="mj-tile-face" style="color:${color}">` +
      `<span class="mj-art" aria-hidden="true">${art}</span>` +
      `<span class="mj-caption">${cap}</span>` +
      `</span>`
    );
  }

  function tileArtSvg(type) {
    const c = type.color || "#333";
    if (type.suit === "bamboo") return svgBamboo(Number(type.value), c);
    if (type.suit === "dots") return svgDots(Number(type.value), c);
    if (type.suit === "chars") return svgChars(Number(type.value), c);
    if (type.suit === "wind") return svgWind(String(type.value), c);
    if (type.suit === "dragon") return svgDragon(String(type.value), c);
    if (type.suit === "flower") return svgFlower(String(type.value), c);
    if (type.suit === "season") return svgSeason(String(type.value), c);
    return `<svg viewBox="0 0 40 40" class="mj-svg"><text x="20" y="26" text-anchor="middle" font-size="18" font-weight="800" fill="${c}">?</text></svg>`;
  }

  function svgBamboo(n, c) {
    const layouts = {
      1: [[20, 8, 20, 32]],
      2: [
        [14, 8, 14, 32],
        [26, 8, 26, 32],
      ],
      3: [
        [12, 8, 12, 32],
        [20, 8, 20, 32],
        [28, 8, 28, 32],
      ],
      4: [
        [12, 6, 12, 18],
        [28, 6, 28, 18],
        [12, 22, 12, 34],
        [28, 22, 28, 34],
      ],
      5: [
        [12, 6, 12, 18],
        [28, 6, 28, 18],
        [20, 14, 20, 26],
        [12, 22, 12, 34],
        [28, 22, 28, 34],
      ],
      6: [
        [12, 6, 12, 18],
        [20, 6, 20, 18],
        [28, 6, 28, 18],
        [12, 22, 12, 34],
        [20, 22, 20, 34],
        [28, 22, 28, 34],
      ],
      7: [
        [20, 4, 20, 14],
        [12, 16, 12, 26],
        [20, 16, 20, 26],
        [28, 16, 28, 26],
        [12, 28, 12, 36],
        [20, 28, 20, 36],
        [28, 28, 28, 36],
      ],
      8: [
        [12, 4, 12, 14],
        [20, 4, 20, 14],
        [28, 4, 28, 14],
        [12, 16, 12, 24],
        [28, 16, 28, 24],
        [12, 26, 12, 36],
        [20, 26, 20, 36],
        [28, 26, 28, 36],
      ],
      9: [
        [12, 4, 12, 14],
        [20, 4, 20, 14],
        [28, 4, 28, 14],
        [12, 16, 12, 24],
        [20, 16, 20, 24],
        [28, 16, 28, 24],
        [12, 26, 12, 36],
        [20, 26, 20, 36],
        [28, 26, 28, 36],
      ],
    };
    const lines = layouts[n] || layouts[1];
    const sticks = lines
      .map(
        ([x1, y1, x2, y2]) =>
          `<line x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}" stroke="${c}" stroke-width="4.2" stroke-linecap="round"/>` +
          `<line x1="${x1}" y1="${(y1 + y2) / 2 - 2}" x2="${x2}" y2="${(y1 + y2) / 2 + 2}" stroke="#0a4a24" stroke-width="1.6" stroke-linecap="round" opacity="0.55"/>`
      )
      .join("");
    return `<svg viewBox="0 0 40 40" class="mj-svg">${sticks}</svg>`;
  }

  function svgDots(n, c) {
    const pos = {
      1: [[20, 20]],
      2: [
        [13, 13],
        [27, 27],
      ],
      3: [
        [12, 12],
        [20, 20],
        [28, 28],
      ],
      4: [
        [13, 13],
        [27, 13],
        [13, 27],
        [27, 27],
      ],
      5: [
        [12, 12],
        [28, 12],
        [20, 20],
        [12, 28],
        [28, 28],
      ],
      6: [
        [13, 10],
        [27, 10],
        [13, 20],
        [27, 20],
        [13, 30],
        [27, 30],
      ],
      7: [
        [12, 9],
        [28, 9],
        [20, 15],
        [12, 22],
        [28, 22],
        [12, 31],
        [28, 31],
      ],
      8: [
        [12, 9],
        [28, 9],
        [12, 17],
        [28, 17],
        [12, 25],
        [28, 25],
        [12, 33],
        [28, 33],
      ],
      9: [
        [11, 10],
        [20, 10],
        [29, 10],
        [11, 20],
        [20, 20],
        [29, 20],
        [11, 30],
        [20, 30],
        [29, 30],
      ],
    };
    const r = n === 1 ? 7.5 : n <= 5 ? 5.2 : 4.4;
    const dots = (pos[n] || pos[1])
      .map(
        ([x, y]) =>
          `<circle cx="${x}" cy="${y}" r="${r}" fill="${c}"/>` +
          `<circle cx="${x - r * 0.28}" cy="${y - r * 0.28}" r="${r * 0.28}" fill="#fff" opacity="0.45"/>`
      )
      .join("");
    return `<svg viewBox="0 0 40 40" class="mj-svg">${dots}</svg>`;
  }

  function svgChars(n, c) {
    const glyphs = {
      1: "一",
      2: "二",
      3: "三",
      4: "四",
      5: "五",
      6: "六",
      7: "七",
      8: "八",
      9: "九",
    };
    const g = glyphs[n] || String(n);
    return (
      `<svg viewBox="0 0 40 40" class="mj-svg">` +
      `<text x="20" y="22" text-anchor="middle" dominant-baseline="middle" font-size="22" font-weight="900" fill="${c}" font-family="Georgia,serif">${g}</text>` +
      `<text x="20" y="35" text-anchor="middle" font-size="9" font-weight="800" fill="${c}" opacity="0.9">萬</text>` +
      `</svg>`
    );
  }

  function svgWind(id, c) {
    const map = { east: "東", south: "南", west: "西", north: "北" };
    const g = map[id] || "?";
    return (
      `<svg viewBox="0 0 40 40" class="mj-svg">` +
      `<rect x="5" y="5" width="30" height="30" rx="3" fill="none" stroke="${c}" stroke-width="3"/>` +
      `<text x="20" y="23" text-anchor="middle" dominant-baseline="middle" font-size="20" font-weight="900" fill="${c}" font-family="Georgia,serif">${g}</text>` +
      `</svg>`
    );
  }

  function svgDragon(id, c) {
    if (id === "white") {
      return (
        `<svg viewBox="0 0 40 40" class="mj-svg">` +
        `<rect x="7" y="7" width="26" height="26" rx="2" fill="none" stroke="${c}" stroke-width="4.5"/>` +
        `<rect x="12" y="12" width="16" height="16" rx="1" fill="none" stroke="${c}" stroke-width="2.5" opacity="0.55"/>` +
        `</svg>`
      );
    }
    const g = id === "red" ? "中" : "發";
    const fill = id === "red" ? "#c62828" : "#1b7a3d";
    return (
      `<svg viewBox="0 0 40 40" class="mj-svg">` +
      `<text x="20" y="24" text-anchor="middle" dominant-baseline="middle" font-size="24" font-weight="900" fill="${fill}" font-family="Georgia,serif">${g}</text>` +
      `</svg>`
    );
  }

  function svgFlower(id, c) {
    const marks = { plum: "梅", orchid: "蘭", chrys: "菊", bamboo: "竹" };
    const g = marks[id] || "花";
    return (
      `<svg viewBox="0 0 40 40" class="mj-svg">` +
      `<circle cx="20" cy="16" r="9" fill="none" stroke="${c}" stroke-width="3.2"/>` +
      `<circle cx="20" cy="16" r="3.2" fill="${c}"/>` +
      `<text x="20" y="34" text-anchor="middle" font-size="11" font-weight="800" fill="${c}" font-family="Georgia,serif">${g}</text>` +
      `</svg>`
    );
  }

  function svgSeason(id, c) {
    const marks = { spring: "春", summer: "夏", autumn: "秋", winter: "冬" };
    const g = marks[id] || "季";
    return (
      `<svg viewBox="0 0 40 40" class="mj-svg">` +
      `<polygon points="20,5 33,33 7,33" fill="none" stroke="${c}" stroke-width="3.2" stroke-linejoin="round"/>` +
      `<text x="20" y="27" text-anchor="middle" font-size="11" font-weight="800" fill="${c}" font-family="Georgia,serif">${g}</text>` +
      `</svg>`
    );
  }

  function syncAppHeight() {
    const vv = window.visualViewport;
    const h = Math.round(vv?.height || window.innerHeight || 0);
    if (h > 0) {
      document.documentElement.style.setProperty("--app-height", `${h}px`);
    }
  }

  function measureBoardViewport() {
    const wrap = $("board-wrap");
    if (!wrap) return { ww: 1, wh: 1 };
    const ww = Math.max(1, wrap.clientWidth);
    const wh = Math.max(1, wrap.clientHeight);
    return { ww, wh };
  }

  function computeBaseFit() {
    const { ww, wh } = measureBoardViewport();
    const bw = Math.max(1, boardLogicalW);
    const bh = Math.max(1, boardLogicalH);
    const pad = SCROLL_PAD * 2;
    return Math.min((ww - pad) / bw, (wh - pad) / bh);
  }

  /** Staand: vul de breedte (~10 tegels); liggend: kleinste van breedte/hoogte. */
  function computeWidthPreferFit() {
    const { ww, wh } = measureBoardViewport();
    const bw = Math.max(1, boardLogicalW);
    const bh = Math.max(1, boardLogicalH);
    const pad = SCROLL_PAD * 2;
    const widthFit = (ww - pad) / bw;
    const heightFit = (wh - pad) / bh;
    if (ww > wh) return Math.min(widthFit, heightFit);
    return widthFit;
  }

  function minTileScale() {
    return MIN_TILE_PX / TILE_W;
  }

  function defaultBoardScale() {
    return Math.max(computeWidthPreferFit(), minTileScale());
  }

  function maxBoardScale() {
    return Math.max(defaultBoardScale() * 3, 2.5);
  }

  function clampBoardScale(scale) {
    const floor = Math.min(computeBaseFit(), minTileScale());
    return Math.min(maxBoardScale(), Math.max(floor, scale));
  }

  /**
   * @param {"layout"|"resize"|"fit"|"zoom"} mode
   */
  function fitBoard(mode = "resize") {
    syncAppHeight();
    const board = $("board");
    const scaler = $("board-scaler");
    const scroller = $("board-scroller");
    if (!board || !scaler || !scroller || !layout) return;

    const baseFit = computeBaseFit();
    if (mode === "layout") {
      boardScale = defaultBoardScale();
    } else if (mode === "fit") {
      boardScale = baseFit;
    } else if (mode === "resize") {
      const prev = lastBaseFit || baseFit;
      if (prev > 0) {
        boardScale = clampBoardScale(boardScale * (baseFit / prev));
      } else {
        boardScale = defaultBoardScale();
      }
    } else {
      boardScale = clampBoardScale(boardScale);
    }
    lastBaseFit = baseFit;
    applyBoardTransform();
    if (mode === "layout" || mode === "fit") {
      centerBoardScroll();
    }
  }

  function applyBoardTransform() {
    const board = $("board");
    const scaler = $("board-scaler");
    const scroller = $("board-scroller");
    if (!board || !scaler) return;
    const scaledW = boardLogicalW * boardScale;
    const scaledH = boardLogicalH * boardScale;
    const viewW = scroller?.clientWidth || scaledW;
    const viewH = scroller?.clientHeight || scaledH;
    const padX = Math.max(SCROLL_PAD, (viewW - scaledW) / 2);
    const padY = Math.max(SCROLL_PAD, (viewH - scaledH) / 2);
    scaler.style.width = `${Math.ceil(scaledW + padX * 2)}px`;
    scaler.style.height = `${Math.ceil(scaledH + padY * 2)}px`;
    board.style.left = `${padX}px`;
    board.style.top = `${padY}px`;
    board.style.transform = `scale(${boardScale})`;
    board.style.transformOrigin = "0 0";
  }

  function centerBoardScroll() {
    const scroller = $("board-scroller");
    const scaler = $("board-scaler");
    if (!scroller || !scaler) return;
    const maxX = Math.max(0, scaler.offsetWidth - scroller.clientWidth);
    const maxY = Math.max(0, scaler.offsetHeight - scroller.clientHeight);
    scroller.scrollLeft = maxX / 2;
    scroller.scrollTop = maxY / 2;
  }

  function zoomBy(factor, anchorClientX, anchorClientY) {
    const scroller = $("board-scroller");
    if (!scroller) return;
    const prev = boardScale;
    const next = clampBoardScale(prev * factor);
    if (Math.abs(next - prev) < 0.0001) return;

    const rect = scroller.getBoundingClientRect();
    const ax =
      anchorClientX == null ? rect.left + scroller.clientWidth / 2 : anchorClientX;
    const ay =
      anchorClientY == null ? rect.top + scroller.clientHeight / 2 : anchorClientY;
    const contentX = scroller.scrollLeft + (ax - rect.left);
    const contentY = scroller.scrollTop + (ay - rect.top);
    const ratio = next / prev;
    boardScale = next;
    applyBoardTransform();
    scroller.scrollLeft = contentX * ratio - (ax - rect.left);
    scroller.scrollTop = contentY * ratio - (ay - rect.top);
    suppressTileTapUntil = Date.now() + 280;
  }

  function bindTilePointer(el, index) {
    el.addEventListener("pointerdown", (e) => {
      if (e.pointerType === "mouse" && e.button !== 0) return;
      tilePointer = {
        id: e.pointerId,
        x: e.clientX,
        y: e.clientY,
        index,
      };
    });
    el.addEventListener("pointerup", (e) => {
      if (!tilePointer || tilePointer.id !== e.pointerId) return;
      const start = tilePointer;
      tilePointer = null;
      if (Date.now() < suppressTileTapUntil) return;
      if (pinchState) return;
      const dist = Math.hypot(e.clientX - start.x, e.clientY - start.y);
      if (dist > TAP_MOVE_MAX) return;
      onTileClick(start.index);
    });
    el.addEventListener("pointercancel", (e) => {
      if (tilePointer && tilePointer.id === e.pointerId) tilePointer = null;
    });
    el.addEventListener("click", (e) => {
      // Native click na pointer-pad: voorkom dubbele actie / ghost clicks.
      e.preventDefault();
    });
  }

  function touchDistance(touches) {
    const a = touches[0];
    const b = touches[1];
    return Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY);
  }

  function touchMidpoint(touches) {
    return {
      x: (touches[0].clientX + touches[1].clientX) / 2,
      y: (touches[0].clientY + touches[1].clientY) / 2,
    };
  }

  function bindBoardUi() {
    if (boardUiBound) return;
    boardUiBound = true;
    const scroller = $("board-scroller");
    if (scroller) {
      scroller.addEventListener(
        "scroll",
        () => {
          suppressTileTapUntil = Date.now() + 220;
          tilePointer = null;
        },
        { passive: true }
      );
      scroller.addEventListener(
        "touchstart",
        (e) => {
          if (e.touches.length === 2) {
            pinchState = {
              scale: boardScale,
              dist: touchDistance(e.touches),
            };
            tilePointer = null;
          }
        },
        { passive: true }
      );
      scroller.addEventListener(
        "touchmove",
        (e) => {
          if (!pinchState || e.touches.length !== 2) return;
          e.preventDefault();
          const dist = touchDistance(e.touches);
          if (pinchState.dist < 1) {
            pinchState.dist = dist;
            return;
          }
          const mid = touchMidpoint(e.touches);
          const factor = dist / pinchState.dist;
          const target = pinchState.scale * factor;
          const prev = boardScale;
          const next = clampBoardScale(target);
          if (Math.abs(next - prev) < 0.0001) return;
          const ratio = next / prev;
          const rect = scroller.getBoundingClientRect();
          const contentX = scroller.scrollLeft + (mid.x - rect.left);
          const contentY = scroller.scrollTop + (mid.y - rect.top);
          boardScale = next;
          applyBoardTransform();
          scroller.scrollLeft = contentX * ratio - (mid.x - rect.left);
          scroller.scrollTop = contentY * ratio - (mid.y - rect.top);
          suppressTileTapUntil = Date.now() + 280;
        },
        { passive: false }
      );
      const endPinch = () => {
        pinchState = null;
      };
      scroller.addEventListener("touchend", endPinch, { passive: true });
      scroller.addEventListener("touchcancel", endPinch, { passive: true });
    }

    $("btn-zoom-in")?.addEventListener("click", () => zoomBy(ZOOM_STEP));
    $("btn-zoom-out")?.addEventListener("click", () => zoomBy(1 / ZOOM_STEP));
    $("btn-zoom-fit")?.addEventListener("click", () => fitBoard("fit"));
  }

  function getBoardViewInfo() {
    const scroller = $("board-scroller");
    const wrap = $("board-wrap");
    return {
      boardScale,
      boardLogicalW,
      boardLogicalH,
      baseFit: computeBaseFit(),
      minTileScale: minTileScale(),
      wrapW: wrap?.clientWidth || 0,
      wrapH: wrap?.clientHeight || 0,
      scrollW: scroller?.scrollWidth || 0,
      scrollH: scroller?.scrollHeight || 0,
      clientW: scroller?.clientWidth || 0,
      clientH: scroller?.clientHeight || 0,
      scrollLeft: scroller?.scrollLeft || 0,
      scrollTop: scroller?.scrollTop || 0,
    };
  }

  function onTileClick(index) {
    if (!gameActive || paused || animating) return;
    if (!layout) return;
    if (!E().isFree(layout.slots, tiles, index)) {
      soundFail();
      const ph = $("play-hint");
      if (ph) ph.textContent = "Die tegel is niet vrij.";
      return;
    }
    hintPair = null;
    if (selected < 0) {
      selected = index;
      renderBoard();
      return;
    }
    if (selected === index) {
      selected = -1;
      renderBoard();
      return;
    }
    const a = selected;
    const b = index;
    if (!E().tilesMatch(tiles[a].typeId, tiles[b].typeId)) {
      selected = index;
      soundFail();
      const ph = $("play-hint");
      if (ph) ph.textContent = "Tegels horen niet bij elkaar.";
      renderBoard();
      return;
    }
    // Match!
    pushUndo();
    animating = true;
    selected = -1;
    const board = $("board");
    const elA = board?.querySelector(`[data-index="${a}"]`);
    const elB = board?.querySelector(`[data-index="${b}"]`);
    elA?.classList.add("is-removing");
    elB?.classList.add("is-removing");
    soundMatch();
    setTimeout(() => {
      E().removePair(tiles, a, b);
      moves += 1;
      animating = false;
      renderBoard();
      updateHud();
      saveGame();
      checkEnd();
    }, 280);
  }

  function checkEnd() {
    const left = E().remainingTiles(tiles);
    if (left === 0) {
      endGame(true);
      return;
    }
    const movesLeft = E().countMoves(layout.slots, tiles);
    if (movesLeft === 0) {
      const ph = $("play-hint");
      if (ph) {
        ph.textContent =
          shufflesLeft > 0
            ? "Geen zetten meer — gebruik Schudden of Ongedaan maken."
            : "Vastgelopen — geen zetten meer.";
      }
      if (shufflesLeft <= 0) {
        // Soft loss after a beat if truly stuck
        setTimeout(() => {
          if (
            gameActive &&
            E().countMoves(layout.slots, tiles) === 0 &&
            E().remainingTiles(tiles) > 0 &&
            shufflesLeft <= 0
          ) {
            endGame(false);
          }
        }, 600);
      }
    }
  }

  async function endGame(won) {
    gameActive = false;
    stopTimer();
    const timeMs = currentElapsed();
    elapsedMs = timeMs;
    clearSave();
    soundWin();
    showScreen("win");
    const eyebrow = $("end-eyebrow");
    const title = $("win-title");
    const detail = $("win-detail");
    const rankEl = $("win-rank");
    if (rankEl) {
      rankEl.hidden = true;
      rankEl.setAttribute("hidden", "");
    }
    if (won) {
      if (eyebrow) eyebrow.textContent = "Gewonnen";
      if (title) title.textContent = "Bord leeg!";
      if (detail) {
        detail.textContent = `${E().LAYOUT_LABELS_NL[layoutId]} · ${formatTime(timeMs)} · ${moves} zetten · ${hintsUsed} hints · ${undosUsed}× ongedaan`;
      }
      const celebrate = document.querySelector("#screen-win .panel");
      celebrate?.classList.add("mj-win-pop");
      if (currentPlayer && E().MENU_LAYOUTS.includes(layoutId)) {
        await submitScore(layoutId, currentPlayer, timeMs, hintsUsed, undosUsed);
      }
    } else {
      if (eyebrow) eyebrow.textContent = "Vastgelopen";
      if (title) title.textContent = "Geen zetten meer";
      if (detail) {
        detail.textContent = `Nog ${E().remainingTiles(tiles)} tegels. Probeer opnieuw of schud eerder.`;
      }
    }
  }

  function doHint() {
    if (!gameActive || paused || !layout) return;
    const pair = E().findHint(layout.slots, tiles);
    if (!pair) {
      const ph = $("play-hint");
      if (ph) ph.textContent = "Geen hint beschikbaar.";
      soundFail();
      return;
    }
    hintsUsed += 1;
    moves += 1; // strafpunt
    hintPair = pair;
    selected = -1;
    renderBoard();
    updateHud();
    saveGame();
    const ph = $("play-hint");
    if (ph) ph.textContent = "Hint: gemarkeerde tegels vormen een paar.";
  }

  function doUndo() {
    if (!gameActive || paused || undoStack.length === 0) return;
    const snap = undoStack.pop();
    tiles = snap.tiles.map((t) => ({ ...t }));
    moves = snap.moves + 1; // undo telt als zet/straf
    hintsUsed = snap.hintsUsed;
    undosUsed = snap.undosUsed + 1;
    shufflesLeft = snap.shufflesLeft;
    // tijd blijft lopen; elapsed niet terugdraaien
    selected = -1;
    hintPair = null;
    renderBoard();
    updateHud();
    saveGame();
    const ph = $("play-hint");
    if (ph) ph.textContent = "Zet ongedaan gemaakt.";
  }

  function doShuffle() {
    if (!gameActive || paused || !layout) return;
    if (shufflesLeft <= 0) {
      const ph = $("play-hint");
      if (ph) ph.textContent = "Geen schudden meer over.";
      soundFail();
      return;
    }
    pushUndo();
    const result = E().shuffleRemaining(
      layout.slots,
      tiles,
      (seed + moves + Date.now()) >>> 0
    );
    if (!result.ok) {
      const ph = $("play-hint");
      if (ph) ph.textContent = "Schudden lukte niet — probeer opnieuw.";
      undoStack.pop();
      soundFail();
      return;
    }
    tiles = result.tiles;
    shufflesLeft -= 1;
    moves += 1;
    // tijdstraf 15s
    elapsedMs = currentElapsed() + 15000;
    startedAt = Date.now();
    selected = -1;
    hintPair = null;
    renderBoard();
    updateHud();
    saveGame();
    const ph = $("play-hint");
    if (ph) ph.textContent = `Geschud (+15s). Nog ${shufflesLeft} schudden.`;
  }

  function setPaused(on) {
    if (!gameActive) return;
    if (on) {
      elapsedMs = currentElapsed();
      startedAt = 0;
      paused = true;
      stopTimer();
      saveGame();
      const overlay = $("pause-overlay");
      if (overlay) {
        overlay.hidden = false;
        overlay.removeAttribute("hidden");
      }
    } else {
      paused = false;
      const overlay = $("pause-overlay");
      if (overlay) {
        overlay.hidden = true;
        overlay.setAttribute("hidden", "");
      }
      startTimer();
    }
  }

  function syncLayoutChips() {
    document.querySelectorAll("#layout-chips .size-chip").forEach((el) => {
      const on = el.dataset.layout === layoutId;
      el.classList.toggle("is-active", on);
      el.setAttribute("aria-pressed", on ? "true" : "false");
    });
  }

  function syncSoundToggle() {
    const btn = $("btn-sound-toggle");
    if (!btn) return;
    btn.textContent = settings.sound ? "Aan" : "Uit";
    btn.setAttribute("aria-pressed", settings.sound ? "true" : "false");
  }

  function goHome() {
    if (gameActive) {
      elapsedMs = currentElapsed();
      saveGame();
    }
    stopTimer();
    paused = false;
    const po = $("pause-overlay");
    if (po) {
      po.hidden = true;
      po.setAttribute("hidden", "");
    }
    showScreen("start");
    updateResumeButton();
  }

  /* ——— wire UI ——— */
  function bind() {
    $("btn-auth-ok")?.addEventListener("click", () => {
      submitAuth().catch(() => {});
    });
    $("btn-auth-cancel")?.addEventListener("click", () => {
      if (authMode === "switch" || authMode === "email") closeAuth();
    });
    $("btn-switch-player")?.addEventListener("click", () => openAuth("switch"));

    document.querySelectorAll("#layout-chips .size-chip").forEach((btn) => {
      btn.addEventListener("click", () => {
        layoutId = btn.dataset.layout || "schildpad";
        syncLayoutChips();
      });
    });

    $("btn-start")?.addEventListener("click", () => beginGame({ reuseSeed: false }));
    $("btn-resume")?.addEventListener("click", () => beginGame({ fromSave: true }));
    $("btn-top10")?.addEventListener("click", () => {
      if (!requirePlayer()) return;
      openTop10();
    });
    $("btn-top10-close")?.addEventListener("click", closeTop10);
    $("btn-top10-refresh")?.addEventListener("click", () => {
      refreshTop10({ silent: false }).catch(() => {});
    });
    $("btn-other-games")?.addEventListener("click", () => {
      const overlay = $("other-games-overlay");
      if (overlay) {
        overlay.hidden = false;
        overlay.removeAttribute("hidden");
      }
    });
    $("btn-other-games-close")?.addEventListener("click", () => {
      const overlay = $("other-games-overlay");
      if (overlay) {
        overlay.hidden = true;
        overlay.setAttribute("hidden", "");
      }
    });

    $("btn-settings")?.addEventListener("click", () => {
      syncSoundToggle();
      showScreen("settings");
    });
    $("btn-settings-back")?.addEventListener("click", () => showScreen("start"));
    $("btn-settings-save")?.addEventListener("click", () => {
      saveSettings();
      showScreen("start");
    });
    $("btn-sound-toggle")?.addEventListener("click", () => {
      settings.sound = !settings.sound;
      syncSoundToggle();
    });

    $("btn-hint")?.addEventListener("click", doHint);
    $("btn-undo")?.addEventListener("click", doUndo);
    $("btn-shuffle")?.addEventListener("click", doShuffle);
    $("btn-pause")?.addEventListener("click", () => setPaused(true));
    $("btn-pause-resume")?.addEventListener("click", () => setPaused(false));
    $("btn-pause-home")?.addEventListener("click", () => {
      setPaused(false);
      goHome();
    });
    $("btn-same-seed")?.addEventListener("click", () => {
      beginGame({ reuseSeed: true });
    });
    $("btn-play-home")?.addEventListener("click", goHome);

    $("btn-win-again")?.addEventListener("click", () => beginGame({ reuseSeed: false }));
    $("btn-win-same")?.addEventListener("click", () => beginGame({ reuseSeed: true }));
    $("btn-win-top10")?.addEventListener("click", openTop10);
    $("btn-win-home")?.addEventListener("click", goHome);

    bindBoardUi();
    syncAppHeight();
    const onViewportChange = () => {
      syncAppHeight();
      if (gameActive || (screens.play && !screens.play.hidden)) {
        fitBoard("resize");
      }
    };
    window.addEventListener("resize", onViewportChange);
    window.addEventListener("orientationchange", () => {
      setTimeout(onViewportChange, 200);
    });
    if (window.visualViewport) {
      window.visualViewport.addEventListener("resize", onViewportChange);
      window.visualViewport.addEventListener("scroll", syncAppHeight);
    }
    document.addEventListener("visibilitychange", () => {
      if (document.hidden && gameActive) {
        elapsedMs = currentElapsed();
        startedAt = 0;
        saveGame();
      } else if (!document.hidden && gameActive && !paused) {
        startTimer();
      }
    });

    // Deep link / test layout
    try {
      const params = new URLSearchParams(location.search);
      const qLayout = params.get("layout");
      if (qLayout && E().LAYOUT_IDS.includes(qLayout)) {
        layoutId = qLayout;
        syncLayoutChips();
      }
      const qSeed = params.get("seed");
      if (qSeed) seed = E().hashSeed(qSeed);
    } catch {
      /* ignore */
    }
  }

  function boot() {
    bind();
    syncLayoutChips();
    syncSoundToggle();
    updateResumeButton();

    const store = loadPlayersStore();
    if (store.lastPlayer && store.accounts[store.lastPlayer]) {
      const acc = store.accounts[store.lastPlayer];
      if (!accountHasEmail(acc)) {
        pendingEmailPlayer = store.lastPlayer;
        applyPlayerSession(store.lastPlayer);
        openAuth("email");
      } else {
        applyPlayerSession(store.lastPlayer);
        afterPlayerReady();
      }
    } else {
      openAuth("boot");
    }

    // Test hooks
    window.__mahjongTest = {
      getState: () => ({
        layoutId,
        seed,
        tiles: tiles.map((t) => ({ ...t })),
        moves,
        hintsUsed,
        undosUsed,
        shufflesLeft,
        gameActive,
        remaining: E().remainingTiles(tiles),
        free: layout ? E().listFreeIndices(layout.slots, tiles) : [],
        solutionPath,
        boardScale,
        boardLogicalW,
        boardLogicalH,
      }),
      beginGame,
      playPair: (a, b) => {
        selected = a;
        onTileClick(b);
      },
      hint: doHint,
      undo: doUndo,
      shuffle: doShuffle,
      submitScore,
      fitBoard,
      zoomBy,
      getBoardViewInfo,
      E,
    };
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", boot);
  } else {
    boot();
  }
})();
