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
  const NAME_MAX = 10;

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
  /** @type {"boot" | "switch"} */
  let authMode = "boot";
  /** Timer gepauzeerd terwijl level-menu open is (tijdens spelen) */
  let menuPaused = false;
  /** Menu geopend vanaf startscherm (niet midden in een level) */
  let menuFromStart = false;
  /** @type {number | null} level gekozen in menu, wacht op bevestiging */
  let pendingMenuLevel = null;

  const $ = (id) => document.getElementById(id);

  const screens = {
    start: $("screen-start"),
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
    localStorage.setItem(PLAYERS_KEY, JSON.stringify(store));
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

  function showAuthOverlay(mode) {
    authMode = mode;
    const overlay = $("auth-overlay");
    const title = $("auth-title");
    const lead = $("auth-lead");
    const cancel = $("btn-auth-cancel");
    const err = $("auth-error");
    const nameInput = $("auth-name");
    const passInput = $("auth-pass");
    if (!overlay) return;
    if (err) {
      err.hidden = true;
      err.textContent = "";
    }
    if (nameInput) nameInput.value = "";
    if (passInput) passInput.value = "";
    if (mode === "boot") {
      if (title) title.textContent = "Welkom";
      if (lead) lead.textContent = "Eerste keer? Kies een naam (max. 10) en een wachtwoord.";
      if (cancel) {
        cancel.hidden = true;
        cancel.setAttribute("hidden", "");
      }
    } else {
      if (title) title.textContent = "Andere speler";
      if (lead)
        lead.textContent =
          "Bestaande naam + wachtwoord = inloggen. Nieuwe naam = nieuwe speler registreren.";
      if (cancel) {
        cancel.hidden = false;
        cancel.removeAttribute("hidden");
      }
    }
    overlay.hidden = false;
    overlay.removeAttribute("hidden");
    if (nameInput) nameInput.focus();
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
    let name = normalizeName($("auth-name")?.value);
    const password = String($("auth-pass")?.value || "");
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
    } else {
      store.accounts[name] = { passHash, createdAt: Date.now() };
      savePlayersStore(store);
      if (Object.keys(store.accounts).length === 1) migrateLegacyIfNeeded(name);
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
    if (!settings.timeLimitEnabled) {
      timeLeftMs = levelTimeLimitMs;
      hudTime.textContent = "∞";
      hudTime.classList.remove("urgent");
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

  function buildBoard() {
    const grid = gridForLevel(level);
    cols = grid.cols;
    rows = grid.rows;
    const total = cols * rows;
    const { deck, pairCount } = buildDeck(total);
    pairsNeeded = pairCount;
    pairsFound = 0;
    levelMoves = 0;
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
    hudScore.textContent = String(scoreTotal);
    const best = bestAttempts[level];
    playHint.textContent =
      `${formatGrid(grid)} · ${pairCount} paren · zet = 2 tegels` +
      (best != null ? ` · beste: ${best}` : "");
  }

  function onTileClick(btn) {
    if (!gameActive || lockBoard) return;
    if (btn.classList.contains("is-flipped") || btn.classList.contains("is-matched")) return;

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

    window.setTimeout(() => {
      a.classList.remove("is-flipped");
      b.classList.remove("is-flipped");
      a.setAttribute("aria-label", "Gesloten tegel");
      b.setAttribute("aria-label", "Gesloten tegel");
      firstTile = null;
      lockBoard = false;
    }, settings.flipDelayMs);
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

  function onLevelClear() {
    if (!gameActive) return;
    gameActive = false;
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
      ? `resterende tijd ${formatTime(timeLeftMs)}`
      : "zonder tijdslimiet";
    const movesBit = attempt.isNewBest
      ? `${attempt.current} zetten — nieuw record!`
      : `${attempt.current} zetten (beste: ${attempt.best})`;
    $("clear-detail").textContent =
      `+${pts} punten (${timeBit}). ${movesBit}. Volgend bord: ${formatGrid(gridForLevel(level + 1))}.`;
    renderScoreList($("score-list"));
    window.setTimeout(() => showScreen("clear"), 450);
  }

  function onTimeout() {
    if (!gameActive || !settings.timeLimitEnabled) return;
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
    hudTime.textContent = settings.timeLimitEnabled ? formatTime(timeLeftMs) : "∞";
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

  // ——— Events ———
  $("btn-start").addEventListener("click", () => {
    if (!currentPlayer) {
      showAuthOverlay("boot");
      return;
    }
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
    // level is al voltooid; progress wijst al naar level+1 via onLevelClear save
    syncStartButtons();
    showScreen("start");
  });
  $("btn-retry").addEventListener("click", retryCurrentLevel);
  $("btn-over-home").addEventListener("click", () => {
    stopTimer();
    gameActive = false;
    saveProgress();
    syncStartButtons();
    showScreen("start");
  });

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

  syncSettingsUI();
  showScreen("start");

  // Auto-login laatste speler, anders registratie vragen
  const bootStore = loadPlayersStore();
  if (bootStore.lastPlayer && bootStore.accounts[bootStore.lastPlayer]) {
    applyPlayerSession(bootStore.lastPlayer);
  } else if (Object.keys(bootStore.accounts).length === 0) {
    showAuthOverlay("boot");
  } else if (bootStore.lastPlayer) {
    // lastPlayer zonder account — vraag opnieuw
    showAuthOverlay("boot");
  } else {
    showAuthOverlay("switch");
  }
})();
