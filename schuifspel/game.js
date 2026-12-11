(() => {
  "use strict";

  /** Gedeeld met Memory/Woordpuzzels op dezelfde origin (zelfde wachtwoord-hash). */
  const PLAYERS_KEY = "dream-memory-players-v1";
  const SETTINGS_KEY = "schuifspel-settings-v1";
  const LOCAL_TOP_KEY = "schuifspel-top10-local-v1";
  const NAME_MAX = 10;
  const GAME_ID = "schuifspel";
  const GAME_NAME = "Schuifspel";
  const BOARD_SIZES = [4, 5, 6, 7, 8];
  const START_NUMBER = 10;

  /**
   * Gedeelde top 10 via jsonstorage.com (CORS open, geen Walter-account).
   * Schrijf-sleutel zit in de client: kan alleen dit top-10-bin overschrijven.
   * Bins verlengen bij elke write; verlopen na 30 dagen zonder write.
   */
  const REMOTE_BIN_URL = "https://jsonstorage.com/tSOTff_jl1vfQC";
  const REMOTE_BIN_KEY = "O88YH-UOEhE4GJgzadBtPC3d7eGjijkL";
  /** Globale top-10-wipe — verhoog bij volgende reset (zie memory/woordpuzzels). */
  const RESET_EPOCH = 1;
  const RESET_AT_MS = Date.parse("2026-12-11T10:45:26.669Z");
  const KEEP_ALIVE_MS = 20 * 24 * 60 * 60 * 1000;

  const defaults = { showTimer: true };

  /** @type {{ showTimer: boolean }} */
  let settings = loadSettings();
  /** @type {string | null} */
  let currentPlayer = null;
  /** @type {"boot" | "switch" | "email"} */
  let authMode = "boot";
  /** @type {string | null} */
  let pendingEmailPlayer = null;
  let boardSize = 4;
  /** @type {(number | null)[]} flat row-major; null = leeg */
  let tiles = [];
  let emptyIndex = 0;
  let moves = 0;
  let gameActive = false;
  let animating = false;
  let startedAt = 0;
  /** @type {ReturnType<typeof setInterval> | null} */
  let timerId = null;
  let elapsedSec = 0;
  /** @type {Record<string, Array<{name:string,moves:number,at?:string}>>} */
  let topBySize = emptyBoards();
  let remoteOk = false;
  let remoteMessage = "";
  let remoteUpdatedAt = "";
  let localResetEpoch = 0;

  const $ = (id) => document.getElementById(id);

  const screens = {
    start: $("screen-start"),
    settings: $("screen-settings"),
    play: $("screen-play"),
    win: $("screen-win"),
  };

  const boardEl = $("board");
  const hudSize = $("hud-size");
  const hudTime = $("hud-time");
  const hudMoves = $("hud-moves");
  const hudTimeStat = $("hud-time-stat");
  const playHint = $("play-hint");

  function emptyBoards() {
    /** @type {Record<string, Array<{name:string,moves:number,at?:string}>>} */
    const o = {};
    for (const n of BOARD_SIZES) o[String(n)] = [];
    return o;
  }

  function loadSettings() {
    try {
      const raw = localStorage.getItem(SETTINGS_KEY);
      if (!raw) return { ...defaults };
      const parsed = JSON.parse(raw);
      return {
        showTimer:
          typeof parsed.showTimer === "boolean" ? parsed.showTimer : defaults.showTimer,
      };
    } catch {
      return { ...defaults };
    }
  }

  function saveSettings() {
    localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings));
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

  function clamp(n, lo, hi) {
    return Math.max(lo, Math.min(hi, n));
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
    if (start) {
      if (name) {
        start.textContent = name;
        start.hidden = false;
        start.removeAttribute("hidden");
      } else {
        start.hidden = true;
        start.setAttribute("hidden", "");
      }
    }
    if (play) {
      if (name) {
        play.textContent = name;
        play.hidden = false;
        play.removeAttribute("hidden");
      } else {
        play.hidden = true;
        play.setAttribute("hidden", "");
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
      err.setAttribute("hidden", "");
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
      if (overlay) {
        overlay.hidden = false;
        overlay.removeAttribute("hidden");
      }
      emailInput?.focus();
      return;
    }
    pendingEmailPlayer = null;
    setAuthCredentialsVisible(true);
    setAuthEmailVisible(true);
    if (title) {
      title.textContent = mode === "switch" ? "Andere speler" : "Welkom";
    }
    if (lead) {
      lead.textContent =
        mode === "switch"
          ? "Bestaande naam + wachtwoord = inloggen. Nieuwe naam = registreren (dan ook e-mail)."
          : "Eerste keer? Kies een naam (max. 10), een wachtwoord en je e-mailadres.";
    }
    if (cancel) {
      const showCancel = mode === "switch" && !!currentPlayer;
      cancel.hidden = !showCancel;
      if (showCancel) cancel.removeAttribute("hidden");
      else cancel.setAttribute("hidden", "");
    }
    if (nameInput) nameInput.value = "";
    if (passInput) passInput.value = "";
    if (emailInput) emailInput.value = "";
    if (overlay) {
      overlay.hidden = false;
      overlay.removeAttribute("hidden");
    }
    nameInput?.focus();
  }

  function showEmailCapture(name) {
    pendingEmailPlayer = name;
    openAuth("email");
  }

  function closeAuth() {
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

  async function submitAuth() {
    const honey = String(/** @type {HTMLInputElement | null} */ ($("auth-honey"))?.value || "");
    if (honey) return;

    if (authMode === "email") {
      const name = pendingEmailPlayer;
      if (!name) {
        setAuthError("Geen speler geselecteerd. Log opnieuw in.");
        return;
      }
      const emailCheck = validateAuthEmail(
        /** @type {HTMLInputElement | null} */ ($("auth-email"))?.value
      );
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
      applyPlayerSession(name);
      closeAuth();
      return;
    }

    let name = normalizeName(/** @type {HTMLInputElement} */ ($("auth-name")).value);
    const password = String(/** @type {HTMLInputElement} */ ($("auth-pass")).value || "");
    const emailRaw = /** @type {HTMLInputElement | null} */ ($("auth-email"))?.value;
    if (!name) {
      setAuthError("Vul een naam in (max. 10 tekens).");
      return;
    }
    if (!password) {
      setAuthError("Vul een wachtwoord in.");
      return;
    }
    const store = loadPlayersStore();
    const passHash = await hashPassword(name, password);
    const existingKey = findAccountName(store, name);
    if (existingKey) {
      name = existingKey;
      if (store.accounts[existingKey].passHash !== passHash) {
        setAuthError("Verkeerd wachtwoord voor deze speler.");
        return;
      }
      if (!accountHasEmail(store.accounts[existingKey])) {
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
      notifyPlayerRegistration(store, name, emailCheck.email);
      applyPlayerSession(name);
      closeAuth();
      return;
    }
    savePlayersStore(store);
    applyPlayerSession(name);
    closeAuth();
  }

  function bootPlayer() {
    const store = loadPlayersStore();
    if (store.lastPlayer && store.accounts[store.lastPlayer]) {
      if (!accountHasEmail(store.accounts[store.lastPlayer])) {
        showEmailCapture(store.lastPlayer);
        return;
      }
      applyPlayerSession(store.lastPlayer);
      return;
    }
    openAuth("boot");
  }

  function solvedTiles(n) {
    const total = n * n;
    /** @type {(number | null)[]} */
    const arr = [];
    for (let i = 0; i < total - 1; i++) arr.push(START_NUMBER + i);
    arr.push(null);
    return arr;
  }

  function isSolved(arr, n) {
    const target = solvedTiles(n);
    if (arr.length !== target.length) return false;
    for (let i = 0; i < arr.length; i++) {
      if (arr[i] !== target[i]) return false;
    }
    return true;
  }

  function neighbors(index, n) {
    const r = Math.floor(index / n);
    const c = index % n;
    /** @type {number[]} */
    const out = [];
    if (r > 0) out.push(index - n);
    if (r < n - 1) out.push(index + n);
    if (c > 0) out.push(index - 1);
    if (c < n - 1) out.push(index + 1);
    return out;
  }

  function shuffleSolvable(n) {
    const arr = solvedTiles(n);
    let empty = n * n - 1;
    const scrambleMoves = Math.max(80, n * n * 12);
    let last = -1;
    for (let i = 0; i < scrambleMoves; i++) {
      const opts = neighbors(empty, n).filter((x) => x !== last);
      const pick = opts[Math.floor(Math.random() * opts.length)];
      arr[empty] = arr[pick];
      arr[pick] = null;
      last = empty;
      empty = pick;
    }
    if (isSolved(arr, n)) {
      // één extra zet zodat nooit opgelost start
      const opts = neighbors(empty, n);
      const pick = opts[0];
      arr[empty] = arr[pick];
      arr[pick] = null;
      empty = pick;
    }
    return { tiles: arr, emptyIndex: empty };
  }

  function formatTime(sec) {
    const s = Math.max(0, Math.floor(sec));
    const m = Math.floor(s / 60);
    const r = s % 60;
    return `${m}:${String(r).padStart(2, "0")}`;
  }

  function stopTimer() {
    if (timerId) {
      clearInterval(timerId);
      timerId = null;
    }
  }

  function startTimer() {
    stopTimer();
    startedAt = Date.now();
    elapsedSec = 0;
    if (hudTime) hudTime.textContent = "0:00";
    timerId = setInterval(() => {
      elapsedSec = Math.floor((Date.now() - startedAt) / 1000);
      if (hudTime) hudTime.textContent = formatTime(elapsedSec);
    }, 250);
  }

  function updateHud() {
    if (hudSize) hudSize.textContent = `${boardSize}×${boardSize}`;
    if (hudMoves) hudMoves.textContent = String(moves);
    if (hudTimeStat) {
      hudTimeStat.hidden = !settings.showTimer;
      if (settings.showTimer) hudTimeStat.removeAttribute("hidden");
      else hudTimeStat.setAttribute("hidden", "");
    }
  }

  function renderBoard(animateFrom) {
    if (!boardEl) return;
    boardEl.style.setProperty("--board-n", String(boardSize));
    boardEl.dataset.size = String(boardSize);
    boardEl.innerHTML = "";
    tiles.forEach((value, index) => {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "slide-tile";
      btn.dataset.index = String(index);
      if (value == null) {
        btn.classList.add("is-empty");
        btn.setAttribute("aria-label", "Leeg vakje");
        btn.tabIndex = -1;
        btn.disabled = true;
      } else {
        btn.textContent = String(value);
        btn.setAttribute("aria-label", `Tegel ${value}`);
        if (animateFrom && animateFrom.has(index)) {
          btn.classList.add("is-sliding");
        }
      }
      boardEl.appendChild(btn);
    });
  }

  /**
   * Schuif één of meer tegels in dezelfde rij/kolom naar het lege vak.
   * @returns {number} aantal tegels dat schoof (0 = ongeldig)
   */
  function slideTowardEmpty(tileIndex) {
    if (!gameActive || animating) return 0;
    if (tileIndex === emptyIndex) return 0;
    const n = boardSize;
    const er = Math.floor(emptyIndex / n);
    const ec = emptyIndex % n;
    const tr = Math.floor(tileIndex / n);
    const tc = tileIndex % n;
    if (er !== tr && ec !== tc) return 0;

    /** @type {number[]} indices die van waarde wisselen, van leeg naar tegel */
    const path = [];
    if (er === tr) {
      const step = tc > ec ? 1 : -1;
      for (let c = ec + step; ; c += step) {
        path.push(tr * n + c);
        if (c === tc) break;
      }
    } else {
      const step = tr > er ? 1 : -1;
      for (let r = er + step; ; r += step) {
        path.push(r * n + ec);
        if (r === tr) break;
      }
    }
    if (!path.length) return 0;

    // Schuif: elke tegel op path[i] gaat naar vorige positie (richting leeg)
    let prev = emptyIndex;
    const moved = new Set();
    for (const idx of path) {
      tiles[prev] = tiles[idx];
      moved.add(prev);
      prev = idx;
    }
    tiles[tileIndex] = null;
    emptyIndex = tileIndex;
    moves += 1;
    updateHud();
    renderBoard(moved);
    window.setTimeout(() => {
      boardEl?.querySelectorAll(".is-sliding").forEach((el) => el.classList.remove("is-sliding"));
    }, 160);
    return path.length;
  }

  function checkWin() {
    if (!isSolved(tiles, boardSize)) return;
    gameActive = false;
    stopTimer();
    elapsedSec = Math.floor((Date.now() - startedAt) / 1000);
    const detail = $("win-detail");
    if (detail) {
      const timePart = settings.showTimer ? ` in ${formatTime(elapsedSec)}` : "";
      detail.textContent = `${boardSize}×${boardSize} opgelost in ${moves} zet${moves === 1 ? "" : "ten"}${timePart}.`;
    }
    showScreen("win");
    submitScore(boardSize, currentPlayer || "Speler", moves).catch(() => {});
  }

  function startGame() {
    if (!currentPlayer) {
      openAuth("boot");
      return;
    }
    const scrambled = shuffleSolvable(boardSize);
    tiles = scrambled.tiles;
    emptyIndex = scrambled.emptyIndex;
    moves = 0;
    gameActive = true;
    animating = false;
    updateHud();
    renderBoard();
    if (playHint) playHint.textContent = "Tik een tegel in dezelfde rij of kolom als het lege vakje.";
    showScreen("play");
    startTimer();
  }

  function maxPlausibleMoves(n) {
    // Ruime maar eindige bovengrens tegen onzin-scores
    return n * n * n * 40;
  }

  function sanitizeEntry(raw, n) {
    if (!raw || typeof raw !== "object") return null;
    const name = normalizeName(raw.name);
    const m = Math.floor(Number(raw.moves));
    if (!name || !(m > 0) || m > maxPlausibleMoves(n)) return null;
    const at = typeof raw.at === "string" ? raw.at : undefined;
    return at ? { name, moves: m, at } : { name, moves: m };
  }

  function sanitizeBoards(data) {
    const out = emptyBoards();
    const src =
      data && typeof data === "object" && data.boards && typeof data.boards === "object"
        ? data.boards
        : data && typeof data === "object"
          ? data
          : {};
    for (const n of BOARD_SIZES) {
      const key = String(n);
      const list = Array.isArray(src[key]) ? src[key] : [];
      const cleaned = [];
      for (const item of list) {
        const e = sanitizeEntry(item, n);
        if (e) cleaned.push(e);
      }
      cleaned.sort((a, b) => a.moves - b.moves || a.name.localeCompare(b.name, "nl"));
      out[key] = cleaned.slice(0, 10);
    }
    return out;
  }

  function mergeBoards(a, b) {
    const out = emptyBoards();
    for (const n of BOARD_SIZES) {
      const key = String(n);
      const map = new Map();
      for (const e of [...(a[key] || []), ...(b[key] || [])]) {
        const prev = map.get(e.name);
        if (!prev || e.moves < prev.moves) map.set(e.name, e);
      }
      out[key] = [...map.values()]
        .sort((x, y) => x.moves - y.moves || x.name.localeCompare(y.name, "nl"))
        .slice(0, 10);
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
    const src = boards && typeof boards === "object" ? boards : {};
    for (const n of BOARD_SIZES) {
      const key = String(n);
      const list = Array.isArray(src[key]) ? src[key] : [];
      out[key] = list.filter(entryIsPostReset).slice(0, 10);
    }
    return out;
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
    const epoch = Math.max(
      RESET_EPOCH,
      normalizeResetEpoch(resetEpoch),
      localResetEpoch
    );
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
    topBySize = local;
    try {
      const remote = await fetchRemoteBoards();
      const remoteEpoch = remote.resetEpoch;
      const targetEpoch = Math.max(RESET_EPOCH, remoteEpoch);
      let remoteBoards = remote.boards;
      let mustRestamp = remoteEpoch < RESET_EPOCH;
      if (mustRestamp) {
        remoteBoards = filterBoardsAfterReset(remoteBoards);
      }
      if (localResetEpoch < targetEpoch) {
        local = emptyBoards();
        topBySize = remoteBoards;
        saveLocalTop(topBySize, targetEpoch);
      } else {
        topBySize = mergeBoards(remoteBoards, local);
        saveLocalTop(topBySize, targetEpoch);
      }
      const age = remote.updatedAt
        ? Date.now() - Date.parse(remote.updatedAt)
        : Number.POSITIVE_INFINITY;
      // Epoch-herstemp of keepalive (bin verloopt na 30 dagen stilte)
      if (mustRestamp || !Number.isFinite(age) || age >= KEEP_ALIVE_MS) {
        try {
          await putRemoteBoards(topBySize, targetEpoch);
        } catch {
          /* lezen lukte; schrijven mag falen */
        }
      }
      remoteOk = true;
      setLeaderboardStatus("Top 10 online (gedeeld).");
    } catch (err) {
      remoteOk = false;
      if (localResetEpoch < RESET_EPOCH) {
        local = emptyBoards();
        topBySize = local;
        saveLocalTop(local, RESET_EPOCH);
      } else {
        topBySize = local;
      }
      setLeaderboardStatus(
        "Online top 10 niet bereikbaar — lokale top 10 als reserve."
      );
      if (!silent) console.warn("top10 remote", err);
    }
    renderTop10List();
    return topBySize;
  }

  async function submitScore(n, name, moveCount) {
    const entry = sanitizeEntry(
      { name, moves: moveCount, at: new Date().toISOString() },
      n
    );
    if (!entry) return { rank: null, saved: false };

    const localStore = readLocalTopStore();
    localResetEpoch = localStore.resetEpoch;
    let local = localStore.boards;
    if (localResetEpoch < RESET_EPOCH) {
      local = emptyBoards();
      localResetEpoch = RESET_EPOCH;
    }
    const key = String(n);
    const mergedLocal = mergeBoards(local, { ...emptyBoards(), [key]: [entry] });
    saveLocalTop(mergedLocal, Math.max(RESET_EPOCH, localResetEpoch));
    topBySize = mergedLocal;

    let rank = mergedLocal[key].findIndex((e) => e.name === entry.name && e.moves === entry.moves) + 1;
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
        const next = mergeBoards(remoteBoards, { ...emptyBoards(), [key]: [entry] });
        await putRemoteBoards(next, targetEpoch);
        topBySize = mergeBoards(next, mergedLocal);
        saveLocalTop(topBySize, targetEpoch);
        remoteOk = true;
        setLeaderboardStatus("Top 10 online (gedeeld).");
        rank = topBySize[key].findIndex((e) => e.name === entry.name && e.moves === entry.moves) + 1;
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
        rankEl.textContent = `Je staat op plaats ${rank} in de top 10 voor ${n}×${n}.`;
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
    const key = String(boardSize);
    const rows = topBySize[key] || [];
    if (lead) {
      lead.textContent = `Top 10 voor ${boardSize}×${boardSize} — minder zetten is beter.`;
    }
    list.innerHTML = "";
    rows.forEach((e, i) => {
      const li = document.createElement("li");
      li.innerHTML = `<span class="top10-rank">${i + 1}.</span><span class="top10-name"></span><span class="top10-moves"></span>`;
      li.querySelector(".top10-name").textContent = e.name;
      li.querySelector(".top10-moves").textContent = `${e.moves} zetten`;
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
    const chips = $("top10-size-chips");
    if (chips) {
      chips.innerHTML = "";
      for (const n of BOARD_SIZES) {
        const btn = document.createElement("button");
        btn.type = "button";
        btn.className = "size-chip" + (n === boardSize ? " is-active" : "");
        btn.dataset.size = String(n);
        btn.setAttribute("aria-pressed", n === boardSize ? "true" : "false");
        btn.textContent = `${n}×${n}`;
        btn.addEventListener("click", () => {
          boardSize = n;
          syncSizeChips();
          chips.querySelectorAll(".size-chip").forEach((el) => {
            const on = Number(el.dataset.size) === boardSize;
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

  function openOtherGames() {
    const overlay = $("other-games-overlay");
    if (!overlay) return;
    overlay.hidden = false;
    overlay.removeAttribute("hidden");
  }

  function closeOtherGames() {
    const overlay = $("other-games-overlay");
    if (!overlay) return;
    overlay.hidden = true;
    overlay.setAttribute("hidden", "");
  }

  function syncSizeChips() {
    document.querySelectorAll("#size-chips .size-chip").forEach((el) => {
      const on = Number(el.dataset.size) === boardSize;
      el.classList.toggle("is-active", on);
      el.setAttribute("aria-pressed", on ? "true" : "false");
    });
  }

  function syncTimerToggle() {
    const btn = $("btn-show-timer-toggle");
    if (!btn) return;
    btn.setAttribute("aria-pressed", settings.showTimer ? "true" : "false");
    btn.textContent = settings.showTimer ? "Aan" : "Uit";
  }

  // ——— Events ———
  $("size-chips")?.addEventListener("click", (ev) => {
    const t = /** @type {HTMLElement} */ (ev.target);
    const btn = t.closest(".size-chip");
    if (!btn) return;
    const n = Number(btn.dataset.size);
    if (!BOARD_SIZES.includes(n)) return;
    boardSize = n;
    syncSizeChips();
  });

  boardEl?.addEventListener("click", (ev) => {
    const t = /** @type {HTMLElement} */ (ev.target);
    const btn = t.closest(".slide-tile");
    if (!btn || btn.classList.contains("is-empty")) return;
    const index = Number(btn.dataset.index);
    if (!Number.isFinite(index)) return;
    const slid = slideTowardEmpty(index);
    if (slid > 0) checkWin();
  });

  $("btn-start")?.addEventListener("click", () => startGame());
  $("btn-top10")?.addEventListener("click", () => openTop10());
  $("btn-top10-close")?.addEventListener("click", () => closeTop10());
  $("btn-top10-refresh")?.addEventListener("click", () => {
    refreshTop10({ silent: false }).catch(() => {});
  });
  $("btn-other-games")?.addEventListener("click", () => openOtherGames());
  $("btn-other-games-close")?.addEventListener("click", () => closeOtherGames());
  $("btn-settings")?.addEventListener("click", () => {
    syncTimerToggle();
    showScreen("settings");
  });
  $("btn-settings-back")?.addEventListener("click", () => showScreen("start"));
  $("btn-settings-save")?.addEventListener("click", () => {
    saveSettings();
    showScreen("start");
  });
  $("btn-show-timer-toggle")?.addEventListener("click", () => {
    settings.showTimer = !settings.showTimer;
    syncTimerToggle();
  });
  $("btn-switch-player")?.addEventListener("click", () => openAuth("switch"));
  $("btn-auth-ok")?.addEventListener("click", () => {
    submitAuth().catch(() => setAuthError("Kon niet inloggen. Probeer opnieuw."));
  });
  $("btn-auth-cancel")?.addEventListener("click", () => {
    if (currentPlayer) closeAuth();
  });
  $("auth-pass")?.addEventListener("keydown", (ev) => {
    if (ev.key === "Enter") {
      submitAuth().catch(() => setAuthError("Kon niet inloggen. Probeer opnieuw."));
    }
  });
  $("auth-email")?.addEventListener("keydown", (ev) => {
    if (ev.key === "Enter") {
      submitAuth().catch(() => setAuthError("Kon niet inloggen. Probeer opnieuw."));
    }
  });
  $("btn-play-home")?.addEventListener("click", () => {
    gameActive = false;
    stopTimer();
    showScreen("start");
  });
  $("btn-play-restart")?.addEventListener("click", () => startGame());
  $("btn-win-again")?.addEventListener("click", () => startGame());
  $("btn-win-home")?.addEventListener("click", () => showScreen("start"));
  $("btn-win-top10")?.addEventListener("click", () => {
    showScreen("start");
    openTop10();
  });

  /** Test-hook (Playwright): bord één geldige zet van opgelost. */
  function setAlmostSolvedForTest(n) {
    boardSize = n;
    const arr = solvedTiles(n);
    const empty = n * n - 1;
    const left = empty - 1;
    arr[empty] = arr[left];
    arr[left] = null;
    tiles = arr;
    emptyIndex = left;
    moves = 0;
    gameActive = true;
    animating = false;
    updateHud();
    renderBoard();
    showScreen("play");
    startTimer();
  }

  // Boot
  syncSizeChips();
  syncTimerToggle();
  bootPlayer();
  showScreen("start");
  refreshTop10({ silent: true }).catch(() => {});

  window.__schuifTest = {
    setAlmostSolved: setAlmostSolvedForTest,
    isSolved: () => isSolved(tiles, boardSize),
    getMoves: () => moves,
    refreshTop10,
    submitScore,
    getResetEpoch: () => localResetEpoch,
    getTopBoards: () => topBySize,
    readLocalTopStore,
    submitAuth,
    loadPlayersStore,
    getCurrentPlayer: () => currentPlayer,
    getAuthMode: () => authMode,
  };
})();
