(() => {
  "use strict";

  const PLAYERS_KEY = "dream-memory-players-v1";
  const LOCAL_TOP_KEY = "yahtzee-top10-local-v1";
  const NAME_MAX = 10;
  const GAME_ID = "yahtzee";
  const GAME_NAME = "Yahtzee";
  const MAX_ROLLS = 3;
  /** Basisduur volle 3D-rol (niet-reduced); effectief ~1,4–1,8 s per steen */
  const ROLL_ANIM_MS = 1600;
  const ROLL_ANIM_MS_REDUCED = 320;
  const TURNS_PER_PLAYER = 13;

  const REMOTE_BIN_URL = "https://jsonstorage.com/L1AI_iu6Jdz6no";
  const REMOTE_BIN_KEY = "3CUvDBybA39LwgU6h9GuQlyaLJ5besWw";
  const RESET_EPOCH = 1;
  const RESET_AT_MS = Date.parse("2026-12-11T10:45:26.669Z");
  const KEEP_ALIVE_MS = 20 * 24 * 60 * 60 * 1000;

  const S = () => window.YahtzeeScores;
  const $ = (id) => document.getElementById(id);

  /** @type {string | null} */
  let currentPlayer = null;
  /** @type {"boot" | "switch" | "email"} */
  let authMode = "boot";
  /** @type {string | null} */
  let pendingEmailPlayer = null;

  /** @type {"solo" | "hotseat" | "duo" | null} */
  let mode = null;
  /** @type {ReturnType<typeof S> extends never ? any : any} */
  let sheets = [];
  /** @type {string[]} */
  let playerNames = [];
  let activePlayer = 0;
  /** @type {number[]} */
  let dice = [1, 1, 1, 1, 1];
  /** @type {boolean[]} */
  let held = [false, false, false, false, false];
  let rollsLeft = MAX_ROLLS;
  let hasRolled = false;
  let phase = "idle"; // idle | rolling | scoring | done
  let turnIndex = 0; // 0..12 per player cycle count for active
  let rolling = false;
  let rollToken = 0;
  /** @type {ReturnType<typeof setTimeout> | null} */
  let rollTimer = null;

  /** @type {InstanceType<typeof window.YahtzeeDuo.DuoSession> | null} */
  let duo = null;
  let isHost = false;
  let duoSeq = 0;
  let lastAppliedSeq = 0;
  let duoGuestName = "Gast";
  let duoHostName = "Host";
  let lastSnapshot = null;
  let rematchPending = false;
  /** Pending join from ?room=CODE deep link */
  let pendingRoomCode = null;
  /** Active hosted room code (for shareable link) */
  let hostedRoomCode = null;

  /** @type {Array<{name:string,score:number,at?:string}>} */
  let topList = [];
  let remoteOk = false;
  let remoteMessage = "";
  let remoteUpdatedAt = "";
  let localResetEpoch = 0;

  const screens = {
    start: $("screen-start"),
    duo: $("screen-duo"),
    settings: $("screen-settings"),
    play: $("screen-play"),
    win: $("screen-win"),
  };

  const PIP_MAP = {
    1: [4],
    2: [0, 8],
    3: [0, 4, 8],
    4: [0, 2, 6, 8],
    5: [0, 2, 4, 6, 8],
    6: [0, 2, 3, 5, 6, 8],
  };

  /**
   * Kubusvlakken (tegengestelden som = 7):
   * top=1, bottom=6, front=3, back=4, left=2, right=5
   * Rotatie brengt het gekozen vlak naar voren (richting camera).
   */
  const FACE_ORDER = [
    { value: 1, cls: "face-top" },
    { value: 6, cls: "face-bottom" },
    { value: 3, cls: "face-front" },
    { value: 4, cls: "face-back" },
    { value: 2, cls: "face-left" },
    { value: 5, cls: "face-right" },
  ];

  /** Eindrotatie zodat `value` naar de camera wijst */
  const FACE_END_ROT = {
    1: { rx: -90, ry: 0, rz: 0 },
    2: { rx: 0, ry: 90, rz: 0 },
    3: { rx: 0, ry: 0, rz: 0 },
    4: { rx: 0, ry: 180, rz: 0 },
    5: { rx: 0, ry: -90, rz: 0 },
    6: { rx: 90, ry: 0, rz: 0 },
  };

  function prefersReducedMotion() {
    try {
      return Boolean(window.matchMedia?.("(prefers-reduced-motion: reduce)")?.matches);
    } catch {
      return false;
    }
  }

  /** Deterministische PRNG zodat host/guest dezelfde tuimeling zien */
  function mulberry32(seed) {
    let a = seed >>> 0;
    return () => {
      a = (a + 0x6d2b79f5) >>> 0;
      let t = a;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  function rollTimingForDie(rand, reduced) {
    if (reduced) {
      return {
        durationMs: ROLL_ANIM_MS_REDUCED + Math.floor(rand() * 80),
        delayMs: Math.floor(rand() * 40),
      };
    }
    // ~1,4–1,8 s + kleine stagger
    return {
      durationMs: 1400 + Math.floor(rand() * 400),
      delayMs: Math.floor(rand() * 160),
    };
  }

  function tumbleSpins(rand, reduced) {
    if (reduced) {
      return {
        sx: (rand() < 0.5 ? 1 : -1) * 360,
        sy: (rand() < 0.5 ? 1 : -1) * 180,
        sz: (rand() < 0.5 ? 1 : -1) * 90,
      };
    }
    const extra = (min, max) => (min + Math.floor(rand() * (max - min + 1))) * 360;
    const sign = () => (rand() < 0.5 ? 1 : -1);
    return {
      sx: sign() * extra(2, 4),
      sy: sign() * extra(2, 5),
      sz: sign() * extra(1, 3),
    };
  }

  function fillFacePips(faceEl, value) {
    const pips = PIP_MAP[value] || [];
    for (let p = 0; p < 9; p++) {
      const pip = document.createElement("span");
      pip.className = "pip" + (pips.includes(p) ? " on" : "");
      faceEl.appendChild(pip);
    }
  }

  function applyCubeOrientation(cube, value) {
    const end = FACE_END_ROT[value] || FACE_END_ROT[1];
    cube.style.setProperty("--end-rx", `${end.rx}deg`);
    cube.style.setProperty("--end-ry", `${end.ry}deg`);
    cube.style.setProperty("--end-rz", `${end.rz}deg`);
    cube.style.transform = `rotateX(${end.rx}deg) rotateY(${end.ry}deg) rotateZ(${end.rz}deg)`;
  }

  /* ——— auth helpers (zelfde flow als schuifspel) ——— */
  function loadPlayersStore() {
    if (window.DreamPlayerAuth?.loadPlayersStore) return window.DreamPlayerAuth.loadPlayersStore();
    try {
      const raw = localStorage.getItem(PLAYERS_KEY);
      if (!raw) return { lastPlayer: null, accounts: {} };
      const parsed = JSON.parse(raw);
      return {
        lastPlayer: typeof parsed.lastPlayer === "string" ? parsed.lastPlayer : null,
        accounts: parsed.accounts && typeof parsed.accounts === "object" ? parsed.accounts : {},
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
    if (window.DreamPlayerAuth?.accountHasEmail) return window.DreamPlayerAuth.accountHasEmail(account);
    return !!(account && typeof account.email === "string" && account.email.includes("@"));
  }

  function validateAuthEmail(raw) {
    if (window.DreamPlayerAuth?.validateEmail) return window.DreamPlayerAuth.validateEmail(raw);
    const email = String(raw || "").trim().toLowerCase();
    if (!email) return { ok: false, error: "Vul een e-mailadres in." };
    return { ok: true, email };
  }

  function notifyPlayerRegistration(store, playerName, email) {
    if (!window.DreamPlayerAuth?.notifyRegistration) return;
    window.DreamPlayerAuth
      .notifyRegistration({ gameId: GAME_ID, gameName: GAME_NAME, playerName, email, store })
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
    for (const id of ["player-badge-start", "player-badge-play"]) {
      const el = $(id);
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
    const emailInput = /** @type {HTMLInputElement|null} */ ($("auth-email"));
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

  function openAuth(modeIn) {
    authMode = modeIn;
    const overlay = $("auth-overlay");
    const title = $("auth-title");
    const lead = $("auth-lead");
    const cancel = $("btn-auth-cancel");
    const err = $("auth-error");
    const nameInput = /** @type {HTMLInputElement|null} */ ($("auth-name"));
    const passInput = /** @type {HTMLInputElement|null} */ ($("auth-pass"));
    const emailInput = /** @type {HTMLInputElement|null} */ ($("auth-email"));
    const honey = /** @type {HTMLInputElement|null} */ ($("auth-honey"));
    if (err) {
      err.hidden = true;
      err.setAttribute("hidden", "");
      err.textContent = "";
    }
    if (honey) honey.value = "";
    if (modeIn === "email") {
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
    if (title) title.textContent = modeIn === "switch" ? "Andere speler" : "Welkom";
    if (lead) {
      lead.textContent =
        modeIn === "switch"
          ? "Bestaande naam + wachtwoord = inloggen. Nieuwe naam = registreren (dan ook e-mail)."
          : "Eerste keer? Kies een naam (max. 10), een wachtwoord en je e-mailadres.";
    }
    if (cancel) {
      const showCancel = modeIn === "switch" && !!currentPlayer;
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
    const honey = String(/** @type {HTMLInputElement|null} */ ($("auth-honey"))?.value || "");
    if (honey) return;

    if (authMode === "email") {
      const name = pendingEmailPlayer;
      if (!name) {
        setAuthError("Geen speler geselecteerd. Log opnieuw in.");
        return;
      }
      const emailCheck = validateAuthEmail(/** @type {HTMLInputElement|null} */ ($("auth-email"))?.value);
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
      afterPlayerReady();
      return;
    }

    const name = normalizeName(/** @type {HTMLInputElement|null} */ ($("auth-name"))?.value);
    const pass = String(/** @type {HTMLInputElement|null} */ ($("auth-pass"))?.value || "");
    if (!name) {
      setAuthError("Vul een naam in (max. 10 tekens).");
      return;
    }
    if (pass.length < 4) {
      setAuthError("Wachtwoord minstens 4 tekens.");
      return;
    }
    const store = loadPlayersStore();
    const existing = findAccountName(store, name);
    const passHash = await hashPassword(existing || name, pass);

    if (existing) {
      if (store.accounts[existing].passHash !== passHash) {
        setAuthError("Verkeerd wachtwoord.");
        return;
      }
      if (!accountHasEmail(store.accounts[existing])) {
        pendingEmailPlayer = existing;
        openAuth("email");
        return;
      }
      applyPlayerSession(existing);
      closeAuth();
      afterPlayerReady();
      return;
    }

    const emailCheck = validateAuthEmail(/** @type {HTMLInputElement|null} */ ($("auth-email"))?.value);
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
    afterPlayerReady();
  }

  function requirePlayer() {
    if (currentPlayer) return true;
    openAuth("boot");
    return false;
  }

  /* ——— top 10 ——— */
  function emptyBoards() {
    return { solo: [] };
  }

  function sanitizeEntry(entry) {
    if (!entry || typeof entry !== "object") return null;
    const name = normalizeName(entry.name);
    const score = Math.floor(Number(entry.score));
    if (!name || !Number.isFinite(score) || score < 0 || score > 2000) return null;
    const at = typeof entry.at === "string" ? entry.at : new Date().toISOString();
    return { name, score, at };
  }

  function sanitizeBoards(json) {
    const out = emptyBoards();
    const src =
      json && json.boards && typeof json.boards === "object"
        ? json.boards
        : json && typeof json === "object"
          ? json
          : {};
    const list = Array.isArray(src.solo) ? src.solo : [];
    const map = new Map();
    for (const raw of list) {
      const e = sanitizeEntry(raw);
      if (!e) continue;
      const prev = map.get(e.name);
      if (!prev || e.score > prev.score) map.set(e.name, e);
    }
    out.solo = [...map.values()]
      .sort((a, b) => b.score - a.score || a.name.localeCompare(b.name, "nl") || String(a.at).localeCompare(String(b.at)))
      .slice(0, 10);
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
    const list = boards && Array.isArray(boards.solo) ? boards.solo : [];
    out.solo = list.filter(entryIsPostReset).slice(0, 10);
    return out;
  }

  function mergeBoards(a, b) {
    return sanitizeBoards({
      boards: { solo: [...(a.solo || []), ...(b.solo || [])] },
    });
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
    topList = local.solo || [];
    try {
      const remote = await fetchRemoteBoards();
      const remoteEpoch = remote.resetEpoch;
      const targetEpoch = Math.max(RESET_EPOCH, remoteEpoch);
      let remoteBoards = remote.boards;
      let mustRestamp = remoteEpoch < RESET_EPOCH;
      if (mustRestamp) remoteBoards = filterBoardsAfterReset(remoteBoards);
      if (localResetEpoch < targetEpoch) {
        local = emptyBoards();
        topList = remoteBoards.solo;
        saveLocalTop(remoteBoards, targetEpoch);
      } else {
        const merged = mergeBoards(remoteBoards, local);
        topList = merged.solo;
        saveLocalTop(merged, targetEpoch);
      }
      const age = remote.updatedAt ? Date.now() - Date.parse(remote.updatedAt) : Number.POSITIVE_INFINITY;
      if (mustRestamp || !Number.isFinite(age) || age >= KEEP_ALIVE_MS) {
        try {
          await putRemoteBoards({ solo: topList }, targetEpoch);
        } catch {
          /* ignore */
        }
      }
      remoteOk = true;
      setLeaderboardStatus("Top 10 online (gedeeld).");
    } catch (err) {
      remoteOk = false;
      if (localResetEpoch < RESET_EPOCH) {
        topList = [];
        saveLocalTop(emptyBoards(), RESET_EPOCH);
      }
      setLeaderboardStatus("Online top 10 niet bereikbaar — lokale top 10 als reserve.");
      if (!silent) console.warn("top10 remote", err);
    }
    renderTop10List();
    return topList;
  }

  async function submitScore(name, score) {
    const entry = sanitizeEntry({ name, score, at: new Date().toISOString() });
    if (!entry) return { rank: null, saved: false };

    const localStore = readLocalTopStore();
    localResetEpoch = localStore.resetEpoch;
    let local = localStore.boards;
    if (localResetEpoch < RESET_EPOCH) {
      local = emptyBoards();
      localResetEpoch = RESET_EPOCH;
    }
    const mergedLocal = mergeBoards(local, { solo: [entry] });
    saveLocalTop(mergedLocal, Math.max(RESET_EPOCH, localResetEpoch));
    topList = mergedLocal.solo;

    let rank = topList.findIndex((e) => e.name === entry.name && e.score === entry.score) + 1;
    const rankEl = $("win-rank");

    try {
      for (let attempt = 0; attempt < 3; attempt++) {
        const remote = await fetchRemoteBoards();
        const remoteEpoch = remote.resetEpoch;
        const targetEpoch = Math.max(RESET_EPOCH, remoteEpoch, localResetEpoch);
        const remoteBoards =
          remoteEpoch < RESET_EPOCH ? filterBoardsAfterReset(remote.boards) : remote.boards;
        const next = mergeBoards(remoteBoards, { solo: [entry] });
        await putRemoteBoards(next, targetEpoch);
        topList = mergeBoards(next, mergedLocal).solo;
        saveLocalTop({ solo: topList }, targetEpoch);
        remoteOk = true;
        setLeaderboardStatus("Top 10 online (gedeeld).");
        rank = topList.findIndex((e) => e.name === entry.name && e.score === entry.score) + 1;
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
        rankEl.textContent = `Je staat op plaats ${rank} in de top 10.`;
      } else {
        rankEl.hidden = true;
        rankEl.setAttribute("hidden", "");
        rankEl.textContent = "";
      }
    }
    renderTop10List();
    return { rank, saved: true };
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
    if (!list) return;
    list.innerHTML = "";
    topList.forEach((e, i) => {
      const li = document.createElement("li");
      li.innerHTML =
        `<span class="top10-rank">${i + 1}.</span>` +
        `<span class="top10-name"></span>` +
        `<span class="top10-score"></span>` +
        `<span class="top10-date"></span>`;
      li.querySelector(".top10-name").textContent = e.name;
      li.querySelector(".top10-score").textContent = String(e.score);
      li.querySelector(".top10-date").textContent = formatDateNl(e.at);
      list.appendChild(li);
    });
    if (empty) {
      empty.hidden = topList.length > 0;
      if (topList.length === 0) empty.removeAttribute("hidden");
      else empty.setAttribute("hidden", "");
    }
  }

  function openTop10() {
    const overlay = $("top10-overlay");
    if (!overlay) return;
    overlay.hidden = false;
    overlay.removeAttribute("hidden");
    refreshTop10({ silent: true }).catch(() => {});
    renderTop10List();
  }

  function closeTop10() {
    const overlay = $("top10-overlay");
    if (!overlay) return;
    overlay.hidden = true;
    overlay.setAttribute("hidden", "");
  }

  /* ——— game core ——— */
  function cloneSheet(sheet) {
    return {
      scores: { ...sheet.scores },
      yahtzeeBonuses: sheet.yahtzeeBonuses || 0,
    };
  }

  function freshSheets(n) {
    return Array.from({ length: n }, () => S().emptySheet());
  }

  function turnsCompleted(sheet) {
    return S().ALL_KEYS.length - S().openCategories(sheet).length;
  }

  function currentTurnDisplay() {
    const sheet = sheets[activePlayer];
    const done = turnsCompleted(sheet);
    return `${Math.min(done + 1, TURNS_PER_PLAYER)}/${TURNS_PER_PLAYER}`;
  }

  function iAmActive() {
    if (mode !== "duo") return true;
    if (isHost) return activePlayer === 0;
    return activePlayer === 1;
  }

  function canInteract() {
    if (phase === "done" || rolling) return false;
    if (mode === "duo") return iAmActive();
    return true;
  }

  function randomDie() {
    return 1 + Math.floor(Math.random() * 6);
  }

  function rollDiceValues(current, heldFlags) {
    return current.map((d, i) => (heldFlags[i] ? d : randomDie()));
  }

  function startNewGame(nextMode, names) {
    mode = nextMode;
    playerNames = names.slice();
    sheets = freshSheets(names.length);
    activePlayer = 0;
    dice = [1, 1, 1, 1, 1];
    held = [false, false, false, false, false];
    rollsLeft = MAX_ROLLS;
    hasRolled = false;
    phase = "scoring"; // wait for first roll — but scoring disabled until rolled
    phase = "rolling";
    turnIndex = 0;
    rolling = false;
    rematchPending = false;
    showScreen("play");
    updateDuoChrome();
    renderAll();
  }

  function updateDuoChrome() {
    const resync = $("btn-duo-resync");
    const leave = $("btn-duo-leave");
    const link = $("duo-link-hud");
    const show = mode === "duo";
    for (const el of [resync, leave, link]) {
      if (!el) continue;
      el.hidden = !show;
      if (show) el.removeAttribute("hidden");
      else el.setAttribute("hidden", "");
    }
  }

  function updateDuoLinkHud(extra) {
    const el = $("duo-link-hud");
    if (!el || mode !== "duo") return;
    const stats = duo && typeof duo.getStats === "function" ? duo.getStats() : null;
    const connected = stats && stats.connected;
    const bits = [];
    if (connected) bits.push("verbonden");
    else if (extra === "verbroken") bits.push("verbroken");
    else bits.push("verbinden…");
    bits.push(`seq ${lastAppliedSeq || duoSeq}`);
    if (extra && extra !== "verbroken") bits.push(String(extra));
    el.textContent = bits.join(" · ");
  }

  function normalizeRoomCode(raw) {
    if (window.YahtzeeDuo?.normalizeCode) return window.YahtzeeDuo.normalizeCode(raw);
    return String(raw || "")
      .toUpperCase()
      .replace(/[^A-Z0-9]/g, "")
      .slice(0, 6);
  }

  function roomShareUrl(code) {
    const clean = normalizeRoomCode(code);
    if (!clean || clean.length < 6) return "";
    try {
      const url = new URL(window.location.href);
      url.search = "";
      url.hash = "";
      url.searchParams.set("room", clean);
      return url.toString();
    } catch {
      return `?room=${clean}`;
    }
  }

  function updateShareLinkUi(code) {
    const linkEl = $("duo-share-link");
    const copyLink = $("btn-copy-link");
    const share = roomShareUrl(code);
    if (linkEl) {
      if (share) {
        linkEl.textContent = share;
        linkEl.hidden = false;
        linkEl.removeAttribute("hidden");
      } else {
        linkEl.textContent = "";
        linkEl.hidden = true;
        linkEl.setAttribute("hidden", "");
      }
    }
    if (copyLink) {
      if (share) {
        copyLink.hidden = false;
        copyLink.removeAttribute("hidden");
      } else {
        copyLink.hidden = true;
        copyLink.setAttribute("hidden", "");
      }
    }
  }

  function clearRoomQueryFromUrl() {
    try {
      const url = new URL(window.location.href);
      if (!url.searchParams.has("room") && !url.searchParams.has("hotseat")) return;
      url.searchParams.delete("room");
      // keep hotseat only for the current load; strip after boot so refresh is clean
      url.searchParams.delete("hotseat");
      window.history.replaceState({}, "", url.pathname + (url.search ? url.search : "") + url.hash);
    } catch {
      /* ignore */
    }
  }

  function readBootParams() {
    try {
      const params = new URLSearchParams(window.location.search);
      const room = normalizeRoomCode(params.get("room"));
      if (room && room.length === 6) pendingRoomCode = room;
      return {
        room: pendingRoomCode,
        hotseat: params.get("hotseat") === "1" || params.get("hotseat") === "true",
      };
    } catch {
      return { room: null, hotseat: false };
    }
  }

  /** PeerJS is loaded with defer — wait before WebRTC host/join (esp. ?room= deep link). */
  function waitForPeerJs(timeoutMs = 10000) {
    return new Promise((resolve, reject) => {
      if (typeof window.Peer === "function") {
        resolve();
        return;
      }
      const started = Date.now();
      const timer = window.setInterval(() => {
        if (typeof window.Peer === "function") {
          window.clearInterval(timer);
          resolve();
          return;
        }
        if (Date.now() - started >= timeoutMs) {
          window.clearInterval(timer);
          reject(new Error("PeerJS niet geladen. Vernieuw de pagina of tik Nu updaten."));
        }
      }, 40);
    });
  }

  function renderDice(rollOpts) {
    const row = $("dice-row");
    if (!row) return;
    const reduced = prefersReducedMotion();
    const animSeed = rollOpts?.seed ?? rollToken;
    const randBase = mulberry32((animSeed * 2654435761) >>> 0);
    row.innerHTML = "";
    for (let i = 0; i < 5; i++) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "die";
      btn.dataset.index = String(i);
      btn.dataset.value = String(dice[i]);
      btn.setAttribute("aria-label", `Dobbelsteen ${i + 1}: ${dice[i]}${held[i] ? ", vastgehouden" : ""}`);
      if (held[i]) btn.classList.add("is-held");
      const shouldRoll = Boolean(rolling && !held[i] && rollOpts?.animate);
      if (shouldRoll) btn.classList.add("is-rolling");
      btn.disabled = !canInteract() || !hasRolled || phase === "done";

      const scene = document.createElement("span");
      scene.className = "die-scene";
      const cube = document.createElement("span");
      cube.className = "die-cube";
      for (const faceDef of FACE_ORDER) {
        const face = document.createElement("span");
        face.className = `die-face ${faceDef.cls}`;
        face.dataset.face = String(faceDef.value);
        fillFacePips(face, faceDef.value);
        cube.appendChild(face);
      }
      applyCubeOrientation(cube, dice[i]);

      if (shouldRoll) {
        const rand = mulberry32(((animSeed + 1) * 10007 + i * 9176) >>> 0);
        // consume a bit from base so call order stays stable
        randBase();
        const { durationMs, delayMs } = rollTimingForDie(rand, reduced);
        const spins = tumbleSpins(rand, reduced);
        const end = FACE_END_ROT[dice[i]] || FACE_END_ROT[1];
        const midRx = end.rx + spins.sx * 0.45 + (rand() * 180 - 90);
        const midRy = end.ry + spins.sy * 0.55 + (rand() * 180 - 90);
        const midRz = end.rz + spins.sz * 0.4 + (rand() * 120 - 60);
        btn.style.setProperty("--roll-dur", `${durationMs}ms`);
        btn.style.setProperty("--roll-delay", `${delayMs}ms`);
        cube.style.setProperty("--roll-dur", `${durationMs}ms`);
        cube.style.setProperty("--roll-delay", `${delayMs}ms`);
        cube.style.setProperty("--mid-rx", `${midRx}deg`);
        cube.style.setProperty("--mid-ry", `${midRy}deg`);
        cube.style.setProperty("--mid-rz", `${midRz}deg`);
        cube.style.setProperty("--spin-rx", `${end.rx + spins.sx}deg`);
        cube.style.setProperty("--spin-ry", `${end.ry + spins.sy}deg`);
        cube.style.setProperty("--spin-rz", `${end.rz + spins.sz}deg`);
        cube.style.setProperty("--end-rx", `${end.rx}deg`);
        cube.style.setProperty("--end-ry", `${end.ry}deg`);
        cube.style.setProperty("--end-rz", `${end.rz}deg`);
      }

      scene.appendChild(cube);
      btn.appendChild(scene);
      btn.addEventListener("click", () => onToggleHold(i));
      row.appendChild(btn);
    }
    const hint = $("dice-hint");
    if (hint) {
      if (!hasRolled) hint.textContent = "Tik op Gooi om te beginnen. Max. 3 worpen per beurt.";
      else if (rollsLeft > 0) hint.textContent = "Tik op een steen om vast te houden of los te laten.";
      else hint.textContent = "Geen worpen meer — kies een vakje op het scoreblad.";
    }
    const rollBtn = /** @type {HTMLButtonElement|null} */ ($("btn-roll"));
    if (rollBtn) {
      rollBtn.disabled = !canInteract() || rollsLeft <= 0 || phase === "done" || rolling;
      rollBtn.textContent = hasRolled ? `Gooi (${rollsLeft})` : "Gooi";
    }
  }

  function renderHud() {
    const turn = $("hud-turn");
    const rolls = $("hud-rolls");
    if (turn) turn.textContent = currentTurnDisplay();
    if (rolls) rolls.textContent = String(rollsLeft);
    const label = $("active-player-label");
    if (label) {
      if (playerNames.length > 1) {
        const mine = iAmActive();
        label.textContent =
          mode === "duo"
            ? mine
              ? `Jouw beurt — ${playerNames[activePlayer]}`
              : `Beurt van ${playerNames[activePlayer]}`
            : `Aan de beurt: ${playerNames[activePlayer]}`;
      } else {
        label.textContent = playerNames[0] || "";
      }
    }
  }

  function renderScorecard() {
    const root = $("scorecard");
    if (!root || !S()) return;
    const labels = S().CATEGORY_LABELS_NL;
    const multi = playerNames.length > 1;
    const props = hasRolled && canInteract() ? S().proposals(dice, sheets[activePlayer]) : {};

    const headCols = multi
      ? playerNames
          .map(
            (n, i) =>
              `<th class="score-col${i === activePlayer ? " is-active" : ""}">${escapeHtml(n)}</th>`
          )
          .join("")
      : `<th class="score-col is-active">Score</th>`;

    let html = `<table class="score-table"><thead><tr><th class="cat">Categorie</th>${headCols}</tr></thead><tbody>`;

    const addSection = (title) => {
      html += `<tr class="section-head"><td colspan="${1 + playerNames.length}">${title}</td></tr>`;
    };

    const cellFor = (pi, key, kind) => {
      const sheet = sheets[pi];
      const filled = sheet.scores[key];
      const isActiveCol = pi === activePlayer;
      const open = filled === null && isActiveCol && hasRolled && canInteract() && kind === "cat";
      const proposed = open ? props[key] : null;
      const cls = [
        "score-cell",
        open ? "is-open" : "",
        open && proposed === 0 ? "is-scratch" : "",
        filled !== null ? "is-filled" : "",
      ]
        .filter(Boolean)
        .join(" ");
      const text =
        filled !== null
          ? String(filled)
          : open
            ? proposed === 0
              ? "0"
              : String(proposed)
            : "—";
      if (open) {
        return `<td class="score-col${isActiveCol ? " is-active" : ""}"><button type="button" class="${cls}" data-key="${key}" data-player="${pi}">${text}</button></td>`;
      }
      return `<td class="score-col${isActiveCol ? " is-active" : ""}"><span class="${cls}">${text}</span></td>`;
    };

    addSection("Bovenste deel");
    for (const key of S().UPPER_KEYS) {
      html += `<tr><td class="cat">${labels[key]}</td>`;
      for (let pi = 0; pi < playerNames.length; pi++) html += cellFor(pi, key, "cat");
      html += `</tr>`;
    }
    html += `<tr class="subtotal"><td class="cat">Subtotaal</td>`;
    for (let pi = 0; pi < playerNames.length; pi++) {
      html += `<td class="score-col${pi === activePlayer ? " is-active" : ""}">${S().upperSubtotal(sheets[pi])}</td>`;
    }
    html += `</tr><tr class="subtotal"><td class="cat">Bonus (≥63 → 35)</td>`;
    for (let pi = 0; pi < playerNames.length; pi++) {
      const b = S().upperBonus(sheets[pi]);
      const sub = S().upperSubtotal(sheets[pi]);
      html += `<td class="score-col${pi === activePlayer ? " is-active" : ""}">${b || (sub > 0 ? "0" : "—")}</td>`;
    }
    html += `</tr>`;

    addSection("Onderste deel");
    for (const key of S().LOWER_KEYS) {
      html += `<tr><td class="cat">${labels[key]}</td>`;
      for (let pi = 0; pi < playerNames.length; pi++) html += cellFor(pi, key, "cat");
      html += `</tr>`;
    }
    html += `<tr class="subtotal"><td class="cat">Yahtzee-bonus</td>`;
    for (let pi = 0; pi < playerNames.length; pi++) {
      const b = S().yahtzeeBonusPoints(sheets[pi]);
      html += `<td class="score-col${pi === activePlayer ? " is-active" : ""}">${b || "—"}</td>`;
    }
    html += `</tr><tr class="subtotal"><td class="cat">Subtotaal onder</td>`;
    for (let pi = 0; pi < playerNames.length; pi++) {
      html += `<td class="score-col${pi === activePlayer ? " is-active" : ""}">${S().lowerSubtotal(sheets[pi]) + S().yahtzeeBonusPoints(sheets[pi])}</td>`;
    }
    html += `</tr><tr class="total-row"><td class="cat">Totaal</td>`;
    for (let pi = 0; pi < playerNames.length; pi++) {
      html += `<td class="score-col${pi === activePlayer ? " is-active" : ""}">${S().grandTotal(sheets[pi])}</td>`;
    }
    html += `</tr></tbody></table>`;
    root.innerHTML = html;
    root.querySelectorAll("button.score-cell[data-key]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const key = btn.getAttribute("data-key");
        if (key) onScore(key);
      });
    });
  }

  function escapeHtml(s) {
    return String(s)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  function renderAll() {
    renderHud();
    renderDice();
    renderScorecard();
    updateDuoLinkHud();
  }

  function beginRollAnimation(nextDice) {
    rolling = true;
    rollToken += 1;
    const token = rollToken;
    phase = "rolling";
    // Finale waarden meteen zetten zodat duo-snapshots beide schermen gelijk houden
    dice = nextDice.slice();
    const reduced = prefersReducedMotion();
    // Wacht op langste steen (duur + delay); seed = rollToken → host/guest sync
    const rand = mulberry32((token * 2654435761) >>> 0);
    let longest = reduced ? ROLL_ANIM_MS_REDUCED : ROLL_ANIM_MS;
    for (let i = 0; i < 5; i++) {
      if (held[i]) continue;
      const dieRand = mulberry32(((token + 1) * 10007 + i * 9176) >>> 0);
      rand();
      const { durationMs, delayMs } = rollTimingForDie(dieRand, reduced);
      longest = Math.max(longest, durationMs + delayMs);
    }
    renderDice({ animate: true, seed: token });
    if (rollTimer) window.clearTimeout(rollTimer);
    rollTimer = window.setTimeout(() => {
      if (token !== rollToken) return;
      rolling = false;
      phase = "scoring";
      renderAll();
      if (mode === "duo" && isHost) broadcastSnapshot("roll-done");
    }, longest + 40);
  }

  function localDoRoll() {
    if (!canInteract() || rollsLeft <= 0 || rolling) return;
    const next = hasRolled ? rollDiceValues(dice, held) : rollDiceValues([1, 1, 1, 1, 1], [false, false, false, false, false]);
    if (!hasRolled) held = [false, false, false, false, false];
    hasRolled = true;
    rollsLeft -= 1;
    beginRollAnimation(next);
    if (mode === "duo" && isHost) broadcastSnapshot("roll");
  }

  function onToggleHold(index) {
    if (!canInteract() || !hasRolled || rolling || phase === "done") return;
    if (mode === "duo" && !isHost) {
      duo?.send({ type: "hold", index, round: turnIndex, player: activePlayer });
      return;
    }
    held[index] = !held[index];
    renderDice();
    if (mode === "duo" && isHost) broadcastSnapshot("hold");
  }

  function onRollClick() {
    if (!canInteract() || rollsLeft <= 0 || rolling) return;
    if (mode === "duo" && !isHost) {
      duo?.send({ type: "roll", round: turnIndex, player: activePlayer });
      return;
    }
    localDoRoll();
  }

  function onScore(key) {
    if (!canInteract() || !hasRolled || rolling) return;
    if (mode === "duo" && !isHost) {
      duo?.send({ type: "score", key, round: turnIndex, player: activePlayer });
      return;
    }
    applyScore(key);
  }

  function applyScore(key) {
    const sheet = sheets[activePlayer];
    const result = S().fillCategory(dice, sheet, key);
    if (result.error) {
      const hint = $("dice-hint");
      if (hint) hint.textContent = result.error;
      return;
    }
    sheets[activePlayer] = result.sheet;
    advanceAfterScore();
  }

  function advanceAfterScore() {
    held = [false, false, false, false, false];
    rollsLeft = MAX_ROLLS;
    hasRolled = false;
    dice = [1, 1, 1, 1, 1];
    rolling = false;

    const allDone = sheets.every((sh) => S().isComplete(sh));
    if (allDone) {
      phase = "done";
      if (mode === "duo" && isHost) broadcastSnapshot("done");
      finishGame();
      return;
    }

    if (playerNames.length > 1) {
      activePlayer = (activePlayer + 1) % playerNames.length;
    }
    phase = "rolling";
    turnIndex += 1;
    renderAll();
    if (mode === "duo" && isHost) broadcastSnapshot("score");
  }

  function finishGame() {
    phase = "done";
    showScreen("win");
    const totals = sheets.map((sh) => S().grandTotal(sh));
    const title = $("win-title");
    const detail = $("win-detail");
    const again = $("btn-win-again");
    if (again) again.textContent = mode === "duo" ? "Nog een keer" : "Opnieuw";

    if (playerNames.length === 1) {
      if (title) title.textContent = "Klaar!";
      if (detail) detail.textContent = `${playerNames[0]}: ${totals[0]} punten.`;
      submitScore(playerNames[0], totals[0]).catch(() => {});
      return;
    }

    let winner = 0;
    if (totals[1] > totals[0]) winner = 1;
    else if (totals[1] === totals[0]) winner = -1;
    if (title) {
      title.textContent = winner < 0 ? "Gelijkspel!" : `${playerNames[winner]} wint!`;
    }
    if (detail) {
      detail.textContent = playerNames.map((n, i) => `${n}: ${totals[i]}`).join(" · ");
    }
    // Top 10 alleen voor solo
  }

  /* ——— duo protocol ——— */
  function buildSnapshot(reason) {
    duoSeq += 1;
    const snap = {
      type: "snapshot",
      seq: duoSeq,
      reason: reason || "",
      names: playerNames.slice(),
      sheets: sheets.map(cloneSheet),
      activePlayer,
      dice: dice.slice(),
      held: held.slice(),
      rollsLeft,
      hasRolled,
      phase,
      turnIndex,
      rolling,
      rollToken,
      done: phase === "done",
    };
    lastSnapshot = snap;
    lastAppliedSeq = duoSeq;
    return snap;
  }

  function broadcastSnapshot(reason) {
    if (!duo || !isHost) return;
    const snap = buildSnapshot(reason);
    duo.send(snap);
    updateDuoLinkHud(reason);
  }

  function applySnapshot(data) {
    if (!data || typeof data.seq !== "number") return;
    if (data.seq < lastAppliedSeq) return;
    lastAppliedSeq = data.seq;
    playerNames = Array.isArray(data.names) ? data.names.slice() : playerNames;
    if (Array.isArray(data.sheets)) {
      sheets = data.sheets.map((sh) => ({
        scores: { ...(sh.scores || {}) },
        yahtzeeBonuses: sh.yahtzeeBonuses || 0,
      }));
    }
    activePlayer = Number(data.activePlayer) || 0;
    const nextDice = Array.isArray(data.dice) ? data.dice.map(Number) : dice;
    held = Array.isArray(data.held) ? data.held.map(Boolean) : held;
    rollsLeft = Number(data.rollsLeft) || 0;
    hasRolled = Boolean(data.hasRolled);
    phase = data.phase || phase;
    turnIndex = Number(data.turnIndex) || 0;

    const wasRolling = rolling;
    if (data.rolling && data.rollToken !== rollToken) {
      rollToken = data.rollToken;
      beginRollAnimation(nextDice);
    } else if (!data.rolling) {
      dice = nextDice;
      rolling = false;
      if (rollTimer) {
        window.clearTimeout(rollTimer);
        rollTimer = null;
      }
    } else if (!wasRolling) {
      dice = nextDice;
    }

    mode = "duo";
    showScreen(data.done ? "win" : "play");
    updateDuoChrome();
    if (data.done) {
      finishGame();
    } else {
      renderAll();
    }
    updateDuoLinkHud("snapshot");
  }

  function hostHandleAction(data) {
    if (!isHost || !duo) return;
    if (data.type === "hold") {
      if (activePlayer !== 1 || !hasRolled || rolling) {
        broadcastSnapshot("reject-hold");
        return;
      }
      const idx = Number(data.index);
      if (idx >= 0 && idx < 5) {
        held[idx] = !held[idx];
        broadcastSnapshot("hold");
        renderDice();
      }
      return;
    }
    if (data.type === "roll") {
      if (activePlayer !== 1 || rollsLeft <= 0 || rolling) {
        broadcastSnapshot("reject-roll");
        return;
      }
      localDoRoll();
      return;
    }
    if (data.type === "score") {
      if (activePlayer !== 1 || !hasRolled || rolling) {
        broadcastSnapshot("reject-score");
        return;
      }
      applyScore(String(data.key || ""));
      return;
    }
  }

  function ensureDuo() {
    if (!window.YahtzeeDuo || !window.YahtzeeDuo.DuoSession) {
      throw new Error("Multiplayer-module ontbreekt — Nu updaten?");
    }
    if (duo) {
      try {
        duo.destroy();
      } catch {
        /* ignore */
      }
    }
    duo = new window.YahtzeeDuo.DuoSession();
    duo.onStatus = (msg) => {
      const st = $("duo-host-status");
      const err = $("duo-join-error");
      if (isHost && st) st.textContent = msg;
      if (!isHost && err) {
        err.textContent = msg;
        err.hidden = false;
        err.removeAttribute("hidden");
      }
      updateDuoLinkHud(msg);
    };
    duo.onConnected = () => {
      updateDuoLinkHud("peer ok");
      if (isHost) {
        window.setTimeout(() => {
          if (isHost && duo && phase === "idle") hostStartDuoGame();
          else if (isHost && duo && lastSnapshot) duo.send(Object.assign({}, lastSnapshot));
        }, 350);
      } else {
        duo.send({ type: "player-info", name: currentPlayer || "Gast", role: "guest" });
        duo.send({ type: "state-request", role: "guest" });
      }
    };
    duo.onDisconnected = () => {
      updateDuoLinkHud("verbroken");
      if (!isHost && duo) duo.send({ type: "state-request", role: "guest", reconnect: true });
      else if (isHost && lastSnapshot && duo) duo.send(Object.assign({}, lastSnapshot));
    };
    duo.onMessage = (data) => {
      if (!data || typeof data !== "object") return;
      if (data.type === "ping" || data.type === "hello" || data.type === "welcome" || data.type === "peer-ready") {
        return;
      }
      if (data.type === "player-info" && data.role === "guest") {
        if (typeof data.name === "string" && data.name) duoGuestName = data.name;
        return;
      }
      if (data.type === "state-request") {
        if (isHost && lastSnapshot) duo.send(Object.assign({}, lastSnapshot));
        else if (isHost && phase !== "idle") broadcastSnapshot("state-request");
        return;
      }
      if (data.type === "rematch-request") {
        if (typeof data.name === "string" && data.name) duoGuestName = data.name;
        if (isHost) hostStartDuoGame({ rematch: true });
        return;
      }
      if (data.type === "snapshot") {
        applySnapshot(data);
        if (!isHost && duo) {
          duo.send({ type: "state-ack", stateSeq: data.seq });
        }
        return;
      }
      if (isHost && (data.type === "hold" || data.type === "roll" || data.type === "score")) {
        hostHandleAction(data);
      }
    };
  }

  function hostStartDuoGame(opts = {}) {
    duoHostName = currentPlayer || "Host";
    const guest = duoGuestName || "Gast";
    startNewGame("duo", [duoHostName, guest]);
    phase = "rolling";
    broadcastSnapshot(opts.rematch ? "rematch" : "start");
    const st = $("duo-host-status");
    if (st) st.textContent = opts.rematch ? "Nieuw spel gestart" : "Verbonden — spel gestart";
  }

  async function hostRoom() {
    if (!requirePlayer()) return;
    try {
      await waitForPeerJs();
    } catch (err) {
      const st = $("duo-host-status");
      if (st) st.textContent = err instanceof Error ? err.message : "PeerJS ontbreekt.";
      return;
    }
    ensureDuo();
    isHost = true;
    phase = "idle";
    mode = "duo";
    duoHostName = currentPlayer || "Host";
    hostedRoomCode = null;
    const hostBox = $("duo-host-box");
    const joinBox = $("duo-join-box");
    if (hostBox) {
      hostBox.hidden = false;
      hostBox.removeAttribute("hidden");
    }
    if (joinBox) {
      joinBox.hidden = true;
      joinBox.setAttribute("hidden", "");
    }
    const codeEl = $("duo-room-code");
    const copyBtn = $("btn-copy-code");
    const copyLink = $("btn-copy-link");
    const st = $("duo-host-status");
    if (codeEl) codeEl.textContent = "······";
    updateShareLinkUi("");
    if (copyBtn) {
      copyBtn.hidden = true;
      copyBtn.setAttribute("hidden", "");
    }
    if (copyLink) {
      copyLink.hidden = true;
      copyLink.setAttribute("hidden", "");
    }
    if (st) st.textContent = "Kamer maken…";
    try {
      const code = await duo.host();
      hostedRoomCode = code;
      if (codeEl) codeEl.textContent = code;
      updateShareLinkUi(code);
      if (copyBtn) {
        copyBtn.hidden = false;
        copyBtn.removeAttribute("hidden");
      }
      if (st) st.textContent = "Laat dit scherm open tot de ander verbonden is.";
    } catch (err) {
      if (st) st.textContent = err instanceof Error ? err.message : "Kamer maken mislukt.";
    }
  }

  async function joinRoom(codeOverride) {
    if (!requirePlayer()) return;
    const input = /** @type {HTMLInputElement|null} */ ($("duo-join-code"));
    const err = $("duo-join-error");
    const code = normalizeRoomCode(codeOverride ?? input?.value);
    if (!code || code.length < 6) {
      if (err) {
        err.textContent = "Voer een geldige 6-lettercode in.";
        err.hidden = false;
        err.removeAttribute("hidden");
      }
      return;
    }
    if (input && codeOverride) input.value = code;
    if (err) {
      err.hidden = true;
      err.setAttribute("hidden", "");
    }
    try {
      await waitForPeerJs();
      ensureDuo();
      isHost = false;
      mode = "duo";
      phase = "idle";
      await duo.join(code);
    } catch (e) {
      if (err) {
        err.textContent = e instanceof Error ? e.message : "Verbinden mislukt.";
        err.hidden = false;
        err.removeAttribute("hidden");
      }
    }
  }

  function openDuoLobby({ joinCode } = {}) {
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
    if (joinCode) {
      const input = /** @type {HTMLInputElement|null} */ ($("duo-join-code"));
      if (input) input.value = joinCode;
      if (joinBox) {
        joinBox.hidden = false;
        joinBox.removeAttribute("hidden");
      }
    }
  }

  function maybeAutoJoinFromLink() {
    if (!pendingRoomCode || !currentPlayer) return;
    const code = pendingRoomCode;
    pendingRoomCode = null;
    clearRoomQueryFromUrl();
    openDuoLobby({ joinCode: code });
    const st = $("duo-join-error");
    if (st) {
      st.textContent = "Verbinden…";
      st.hidden = false;
      st.removeAttribute("hidden");
    }
    joinRoom(code).catch(() => {});
  }

  function leaveDuo() {
    if (duo) {
      try {
        duo.destroy();
      } catch {
        /* ignore */
      }
    }
    duo = null;
    isHost = false;
    mode = null;
    phase = "idle";
    lastSnapshot = null;
    hostedRoomCode = null;
    updateShareLinkUi("");
    showScreen("start");
    updateDuoChrome();
  }

  function requestResync() {
    if (!duo) return;
    if (isHost && lastSnapshot) duo.send(Object.assign({}, lastSnapshot));
    else duo.send({ type: "state-request", role: "guest" });
    updateDuoLinkHud("resync");
  }

  function requestRematch() {
    if (mode === "duo") {
      if (isHost) hostStartDuoGame({ rematch: true });
      else duo?.send({ type: "rematch-request", name: currentPlayer || "Gast" });
      return;
    }
    if (mode === "hotseat") {
      startNewGame("hotseat", playerNames);
      return;
    }
    startNewGame("solo", [currentPlayer || "Speler"]);
  }

  /* ——— boot / bindings ——— */
  function maybeStartHotseatFromUrl(hotseatFlag) {
    if (!hotseatFlag || !currentPlayer) return false;
    // Hidden local test mode for Playwright — not shown in the player menu.
    const params = new URLSearchParams(window.location.search);
    const p2raw = params.get("p2") || "Speler 2";
    const name2 = normalizeName(p2raw) || "Speler 2";
    clearRoomQueryFromUrl();
    startNewGame("hotseat", [currentPlayer, name2]);
    return true;
  }

  function afterPlayerReady() {
    const boot = readBootParams();
    if (maybeStartHotseatFromUrl(boot.hotseat)) return;
    if (boot.room) {
      pendingRoomCode = boot.room;
      maybeAutoJoinFromLink();
      return;
    }
    clearRoomQueryFromUrl();
  }

  function bootSession() {
    readBootParams();
    const store = loadPlayersStore();
    if (store.lastPlayer && store.accounts[store.lastPlayer]) {
      if (!accountHasEmail(store.accounts[store.lastPlayer])) {
        pendingEmailPlayer = store.lastPlayer;
        openAuth("email");
        return;
      }
      applyPlayerSession(store.lastPlayer);
      afterPlayerReady();
      return;
    }
    openAuth("boot");
  }

  function bindUi() {
    $("btn-auth-ok")?.addEventListener("click", () => {
      submitAuth().catch((e) => setAuthError(e instanceof Error ? e.message : "Fout"));
    });
    $("btn-auth-cancel")?.addEventListener("click", () => {
      if (currentPlayer) closeAuth();
    });
    $("btn-switch-player")?.addEventListener("click", () => openAuth("switch"));

    $("btn-solo")?.addEventListener("click", () => {
      if (!requirePlayer()) return;
      startNewGame("solo", [currentPlayer]);
    });
    $("btn-duo")?.addEventListener("click", () => {
      if (!requirePlayer()) return;
      openDuoLobby();
    });
    $("btn-duo-back")?.addEventListener("click", () => {
      leaveDuo();
    });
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
    $("btn-copy-code")?.addEventListener("click", async () => {
      const code = hostedRoomCode || $("duo-room-code")?.textContent || "";
      try {
        await navigator.clipboard.writeText(code);
        const st = $("duo-host-status");
        if (st) st.textContent = "Code gekopieerd.";
      } catch {
        /* ignore */
      }
    });
    $("btn-copy-link")?.addEventListener("click", async () => {
      const code = hostedRoomCode || $("duo-room-code")?.textContent || "";
      const link = roomShareUrl(code);
      if (!link) return;
      try {
        await navigator.clipboard.writeText(link);
        const st = $("duo-host-status");
        if (st) st.textContent = "Link gekopieerd.";
      } catch {
        /* ignore */
      }
    });

    $("btn-roll")?.addEventListener("click", () => onRollClick());
    $("btn-play-home")?.addEventListener("click", () => {
      if (mode === "duo") leaveDuo();
      else {
        mode = null;
        showScreen("start");
      }
    });
    $("btn-duo-leave")?.addEventListener("click", () => leaveDuo());
    $("btn-duo-resync")?.addEventListener("click", () => requestResync());

    $("btn-top10")?.addEventListener("click", () => openTop10());
    $("btn-top10-close")?.addEventListener("click", () => closeTop10());
    $("btn-top10-refresh")?.addEventListener("click", () => {
      refreshTop10({ silent: false }).catch(() => {});
    });
    $("btn-win-top10")?.addEventListener("click", () => openTop10());
    $("btn-win-home")?.addEventListener("click", () => {
      if (mode === "duo") leaveDuo();
      else {
        mode = null;
        showScreen("start");
      }
    });
    $("btn-win-again")?.addEventListener("click", () => requestRematch());

    $("btn-settings")?.addEventListener("click", () => showScreen("settings"));
    $("btn-settings-back")?.addEventListener("click", () => showScreen("start"));

    $("btn-other-games")?.addEventListener("click", () => {
      const o = $("other-games-overlay");
      if (!o) return;
      o.hidden = false;
      o.removeAttribute("hidden");
    });
    $("btn-other-games-close")?.addEventListener("click", () => {
      const o = $("other-games-overlay");
      if (!o) return;
      o.hidden = true;
      o.setAttribute("hidden", "");
    });
  }

  // Test hooks
  window.__yahtzeeTest = {
    startSolo(name) {
      applyPlayerSession(name || currentPlayer || "Test");
      startNewGame("solo", [currentPlayer]);
    },
    /** Local hot-seat for Playwright only (no menu button). */
    startHotseat(name1, name2) {
      applyPlayerSession(name1 || currentPlayer || "Test");
      const p2 = normalizeName(name2 || "Speler 2") || "Speler 2";
      startNewGame("hotseat", [currentPlayer, p2]);
    },
    forceDice(values) {
      dice = values.slice();
      hasRolled = true;
      rollsLeft = Math.max(0, rollsLeft);
      phase = "scoring";
      rolling = false;
      renderAll();
    },
    score(key) {
      applyScore(key);
    },
    rematch() {
      requestRematch();
    },
    resync() {
      requestResync();
    },
    getState() {
      return {
        mode,
        dice: dice.slice(),
        held: held.slice(),
        rollsLeft,
        hasRolled,
        phase,
        rolling,
        activePlayer,
        sheets: sheets.map(cloneSheet),
        totals: sheets.map((sh) => S().grandTotal(sh)),
        duoSeq: lastAppliedSeq,
        isHost,
        playerNames: playerNames.slice(),
        connected: Boolean(duo && typeof duo.getStats === "function" && duo.getStats().connected),
      };
    },
    fillRemainingWithZero() {
      while (phase !== "done") {
        if (!hasRolled) {
          hasRolled = true;
          rollsLeft = 2;
          dice = [1, 2, 3, 4, 5];
        }
        const open = S().openCategories(sheets[activePlayer]);
        if (!open.length) break;
        applyScore(open[0]);
      }
    },
  };

  bindUi();
  bootSession();
  refreshTop10({ silent: true }).catch(() => {});
})();
