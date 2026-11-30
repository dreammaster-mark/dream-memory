(() => {
  "use strict";

  const SETTINGS_KEY = "woordpuzzels-settings-v1";
  const WORD_LEN = 5;
  const KB_ROWS = ["QWERTYUIOP", "ASDFGHJKL", "ZXCVBNM"];

  const screens = {
    start: document.getElementById("screen-start"),
    duo: document.getElementById("screen-duo"),
    settings: document.getElementById("screen-settings"),
    play: document.getElementById("screen-play"),
  };

  const els = {
    grid: document.getElementById("grid"),
    keyboard: document.getElementById("keyboard"),
    playStatus: document.getElementById("play-status"),
    hudRound: document.getElementById("hud-round"),
    hudTry: document.getElementById("hud-try"),
    hudDuo: document.getElementById("hud-duo-stat"),
    btnPlayNext: document.getElementById("btn-play-next"),
    resultOverlay: document.getElementById("result-overlay"),
    resultTitle: document.getElementById("result-title"),
    resultDetail: document.getElementById("result-detail"),
    duoHostBox: document.getElementById("duo-host-box"),
    duoJoinBox: document.getElementById("duo-join-box"),
    duoRoomCode: document.getElementById("duo-room-code"),
    duoHostStatus: document.getElementById("duo-host-status"),
    duoJoinCode: document.getElementById("duo-join-code"),
    duoJoinError: document.getElementById("duo-join-error"),
    maxTriesRange: document.getElementById("setting-max-tries"),
    maxTriesOut: document.getElementById("out-max-tries"),
  };

  /** @type {{ maxTries: number }} */
  let settings = loadSettings();
  let maxTries = settings.maxTries;

  /** Game state */
  let mode = "solo"; // "solo" | "duo"
  let secret = "";
  let row = 0;
  let col = 0;
  let board = [];
  let keyState = {};
  let locked = false;
  let finished = false;
  let round = 1;
  let currentGuess = "";

  /** @type {InstanceType<typeof window.WoordDuo.DuoSession> | null} */
  let duo = null;
  let duoReady = false;
  let isHost = false;

  function loadSettings() {
    try {
      const raw = localStorage.getItem(SETTINGS_KEY);
      if (raw) {
        const p = JSON.parse(raw);
        const mt = Math.min(8, Math.max(5, parseInt(p.maxTries, 10) || 6));
        return { maxTries: mt };
      }
    } catch {
      /* ignore */
    }
    return { maxTries: 6 };
  }

  function saveSettings() {
    try {
      localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings));
    } catch {
      /* ignore */
    }
  }

  function showScreen(name) {
    Object.entries(screens).forEach(([key, el]) => {
      if (!el) return;
      const on = key === name;
      el.classList.toggle("active", on);
      if (on) {
        el.hidden = false;
        el.removeAttribute("hidden");
      } else {
        el.hidden = true;
        el.setAttribute("hidden", "");
      }
    });
  }

  function wordList() {
    return Array.isArray(window.NL5_WORDS) ? window.NL5_WORDS : [];
  }

  function wordSet() {
    return window.NL5_WORD_SET instanceof Set
      ? window.NL5_WORD_SET
      : new Set(wordList());
  }

  function pickSecret() {
    const list = wordList();
    if (!list.length) return "WOORD";
    return list[Math.floor(Math.random() * list.length)];
  }

  function normalizeWord(s) {
    return String(s || "")
      .toUpperCase()
      .normalize("NFC")
      .replace(/[^A-ZÀ-ÖØ-Ý]/g, "")
      .slice(0, WORD_LEN);
  }

  /**
   * Lingo / Wordle-style feedback: green / yellow / gray
   * @param {string} guess
   * @param {string} target
   * @returns {("correct"|"present"|"absent")[]}
   */
  function scoreGuess(guess, target) {
    const g = guess.split("");
    const t = target.split("");
    const result = Array(WORD_LEN).fill("absent");
    const remain = {};

    for (let i = 0; i < WORD_LEN; i++) {
      if (g[i] === t[i]) {
        result[i] = "correct";
      } else {
        remain[t[i]] = (remain[t[i]] || 0) + 1;
      }
    }
    for (let i = 0; i < WORD_LEN; i++) {
      if (result[i] === "correct") continue;
      if (remain[g[i]] > 0) {
        result[i] = "present";
        remain[g[i]]--;
      }
    }
    return result;
  }

  function setStatus(msg) {
    if (els.playStatus) els.playStatus.textContent = msg || "";
  }

  function updateHud() {
    if (els.hudRound) els.hudRound.textContent = String(round);
    if (els.hudTry) els.hudTry.textContent = `${Math.min(row + 1, maxTries)}/${maxTries}`;
    if (els.hudDuo) {
      if (mode === "duo") {
        els.hudDuo.hidden = false;
        els.hudDuo.removeAttribute("hidden");
      } else {
        els.hudDuo.hidden = true;
        els.hudDuo.setAttribute("hidden", "");
      }
    }
  }

  function buildGrid() {
    if (!els.grid) return;
    els.grid.style.setProperty("--rows", String(maxTries));
    els.grid.innerHTML = "";
    board = [];
    for (let r = 0; r < maxTries; r++) {
      const rowEl = document.createElement("div");
      rowEl.className = "lingo-row";
      rowEl.setAttribute("role", "row");
      const cells = [];
      for (let c = 0; c < WORD_LEN; c++) {
        const cell = document.createElement("div");
        cell.className = "lingo-cell";
        cell.setAttribute("role", "gridcell");
        cell.dataset.row = String(r);
        cell.dataset.col = String(c);
        rowEl.appendChild(cell);
        cells.push(cell);
      }
      els.grid.appendChild(rowEl);
      board.push(cells);
    }
  }

  function buildKeyboard() {
    if (!els.keyboard) return;
    els.keyboard.innerHTML = "";
    const rows = [
      KB_ROWS[0].split(""),
      KB_ROWS[1].split(""),
      ["ENTER", ...KB_ROWS[2].split(""), "⌫"],
    ];
    rows.forEach((keys) => {
      const rowEl = document.createElement("div");
      rowEl.className = "kb-row";
      keys.forEach((k) => {
        const btn = document.createElement("button");
        btn.type = "button";
        btn.className = "kb-key" + (k.length > 1 ? " wide" : "");
        btn.textContent = k;
        btn.dataset.key = k;
        btn.addEventListener("click", () => handleKey(k));
        rowEl.appendChild(btn);
      });
      els.keyboard.appendChild(rowEl);
    });
  }

  function refreshKeyboardColors() {
    if (!els.keyboard) return;
    els.keyboard.querySelectorAll(".kb-key").forEach((btn) => {
      const k = btn.dataset.key;
      btn.classList.remove("correct", "present", "absent");
      if (k && keyState[k]) btn.classList.add(keyState[k]);
    });
  }

  function paintCell(r, c, letter, state) {
    const cell = board[r] && board[r][c];
    if (!cell) return;
    cell.textContent = letter || "";
    cell.classList.remove("filled", "correct", "present", "absent");
    if (letter) cell.classList.add("filled");
    if (state) cell.classList.add(state);
  }

  function syncCurrentRow() {
    for (let c = 0; c < WORD_LEN; c++) {
      paintCell(row, c, currentGuess[c] || "", null);
    }
  }

  function upgradeKey(letter, state) {
    const rank = { absent: 1, present: 2, correct: 3 };
    const prev = keyState[letter];
    if (!prev || rank[state] > rank[prev]) keyState[letter] = state;
  }

  function startRound(optSecret) {
    secret = optSecret || pickSecret();
    row = 0;
    col = 0;
    currentGuess = "";
    keyState = {};
    locked = false;
    finished = false;
    buildGrid();
    refreshKeyboardColors();
    updateHud();
    if (els.btnPlayNext) {
      els.btnPlayNext.hidden = true;
      els.btnPlayNext.setAttribute("hidden", "");
    }
    hideResult();
    if (mode === "duo") {
      setStatus(isHost ? "Jij bent host — raad het woord!" : "Duo — raad hetzelfde woord!");
    } else {
      setStatus("Typ een Nederlands woord van 5 letters");
    }
  }

  function showResult(won) {
    finished = true;
    locked = true;
    if (!els.resultOverlay) return;
    els.resultTitle.textContent = won ? "Gewonnen!" : "Helaas…";
    els.resultDetail.textContent = won
      ? `Het woord was ${secret}. Opgelost in ${row + 1} ${row === 0 ? "poging" : "pogingen"}.`
      : `Het woord was ${secret}. Volgende keer beter!`;
    els.resultOverlay.hidden = false;
    els.resultOverlay.removeAttribute("hidden");
    if (els.btnPlayNext) {
      els.btnPlayNext.hidden = false;
      els.btnPlayNext.removeAttribute("hidden");
    }
  }

  function hideResult() {
    if (!els.resultOverlay) return;
    els.resultOverlay.hidden = true;
    els.resultOverlay.setAttribute("hidden", "");
  }

  function submitGuess() {
    if (locked || finished) return;
    if (currentGuess.length !== WORD_LEN) {
      setStatus("Vul 5 letters in");
      return;
    }
    const guess = currentGuess;
    if (!wordSet().has(guess)) {
      setStatus("Onbekend woord — probeer een ander");
      return;
    }

    const states = scoreGuess(guess, secret);
    for (let c = 0; c < WORD_LEN; c++) {
      paintCell(row, c, guess[c], states[c]);
      upgradeKey(guess[c], states[c]);
    }
    refreshKeyboardColors();

    if (mode === "duo" && duo) {
      duo.send({ type: "guess", guess, states, row, player: isHost ? "host" : "guest" });
    }

    const won = states.every((s) => s === "correct");
    if (won) {
      showResult(true);
      if (mode === "duo" && duo) duo.send({ type: "result", won: true, secret });
      return;
    }

    if (row >= maxTries - 1) {
      showResult(false);
      if (mode === "duo" && duo) duo.send({ type: "result", won: false, secret });
      return;
    }

    row++;
    col = 0;
    currentGuess = "";
    updateHud();
    setStatus("");
  }

  function handleKey(key) {
    if (locked || finished) return;
    if (key === "ENTER") {
      submitGuess();
      return;
    }
    if (key === "⌫" || key === "BACKSPACE") {
      if (col > 0) {
        col--;
        currentGuess = currentGuess.slice(0, -1);
        syncCurrentRow();
      }
      return;
    }
    if (/^[A-Z]$/.test(key) && col < WORD_LEN) {
      currentGuess += key;
      col++;
      syncCurrentRow();
      setStatus("");
    }
  }

  function onPhysicalKey(e) {
    if (!screens.play || !screens.play.classList.contains("active")) return;
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    const k = e.key;
    if (k === "Enter") {
      e.preventDefault();
      handleKey("ENTER");
    } else if (k === "Backspace") {
      e.preventDefault();
      handleKey("⌫");
    } else if (/^[a-zA-Z]$/.test(k)) {
      e.preventDefault();
      handleKey(k.toUpperCase());
    }
  }

  function goHome() {
    hideResult();
    if (duo) {
      duo.destroy();
      duo = null;
    }
    duoReady = false;
    mode = "solo";
    showScreen("start");
  }

  function nextWord() {
    round++;
    if (mode === "duo" && duo && isHost) {
      const next = pickSecret();
      duo.send({ type: "new-round", secret: next, round, maxTries });
      startRound(next);
    } else if (mode === "duo" && !isHost) {
      setStatus("Wachten op host voor volgend woord…");
      hideResult();
    } else {
      startRound();
    }
  }

  function startSolo() {
    mode = "solo";
    round = 1;
    maxTries = settings.maxTries;
    buildKeyboard();
    showScreen("play");
    startRound();
  }

  function ensureDuo() {
    if (!window.WoordDuo) throw new Error("Duo-module ontbreekt");
    if (duo) duo.destroy();
    duo = new window.WoordDuo.DuoSession();
    duo.onStatus = (msg) => {
      if (els.duoHostStatus) els.duoHostStatus.textContent = msg;
      setStatus(msg);
    };
    duo.onConnected = () => {
      duoReady = true;
      if (isHost) {
        const s = pickSecret();
        duo.send({ type: "start", secret: s, round: 1, maxTries });
        round = 1;
        maxTries = settings.maxTries;
        buildKeyboard();
        showScreen("play");
        startRound(s);
      }
    };
    duo.onDisconnected = () => {
      setStatus("Tegenstander weg — terug naar menu");
      window.setTimeout(() => goHome(), 1500);
    };
    duo.onMessage = (data) => {
      if (!data || typeof data !== "object") return;
      if (data.type === "start" || data.type === "new-round") {
        round = data.round || round;
        if (data.maxTries) maxTries = data.maxTries;
        buildKeyboard();
        showScreen("play");
        startRound(data.secret);
      } else if (data.type === "guess" && !isHost) {
        // optional: could show opponent progress; keep simple
      } else if (data.type === "result") {
        // peer finished — local game may still continue
      }
    };
    return duo;
  }

  async function hostRoom() {
    if (els.duoJoinError) {
      els.duoJoinError.hidden = true;
    }
    els.duoJoinBox.hidden = true;
    els.duoJoinBox.setAttribute("hidden", "");
    els.duoHostBox.hidden = false;
    els.duoHostBox.removeAttribute("hidden");
    els.duoRoomCode.textContent = "····";
    els.duoHostStatus.textContent = "Kamer maken…";

    try {
      isHost = true;
      mode = "duo";
      const session = ensureDuo();
      const code = await session.host();
      els.duoRoomCode.textContent = code;
      els.duoHostStatus.textContent = "Wachten op speler…";
    } catch (err) {
      els.duoHostStatus.textContent =
        "Kon kamer niet maken: " + (err && err.message ? err.message : "fout");
    }
  }

  async function joinRoom() {
    const code = (els.duoJoinCode && els.duoJoinCode.value) || "";
    if (els.duoJoinError) {
      els.duoJoinError.hidden = true;
      els.duoJoinError.setAttribute("hidden", "");
    }
    try {
      isHost = false;
      mode = "duo";
      const session = ensureDuo();
      await session.join(code);
      setStatus("Verbonden — wachten op woord…");
      buildKeyboard();
      showScreen("play");
    } catch (err) {
      if (els.duoJoinError) {
        els.duoJoinError.textContent =
          err && err.message ? err.message : "Verbinden mislukt";
        els.duoJoinError.hidden = false;
        els.duoJoinError.removeAttribute("hidden");
      }
    }
  }

  // ——— Bind UI ———
  document.getElementById("btn-solo")?.addEventListener("click", () => startSolo());
  document.getElementById("btn-duo")?.addEventListener("click", () => {
    showScreen("duo");
    els.duoHostBox.hidden = true;
    els.duoHostBox.setAttribute("hidden", "");
    els.duoJoinBox.hidden = true;
    els.duoJoinBox.setAttribute("hidden", "");
  });
  document.getElementById("btn-duo-back")?.addEventListener("click", () => {
    if (duo) {
      duo.destroy();
      duo = null;
    }
    showScreen("start");
  });
  document.getElementById("btn-host")?.addEventListener("click", () => {
    hostRoom().catch(() => {});
  });
  document.getElementById("btn-join-show")?.addEventListener("click", () => {
    els.duoHostBox.hidden = true;
    els.duoHostBox.setAttribute("hidden", "");
    els.duoJoinBox.hidden = false;
    els.duoJoinBox.removeAttribute("hidden");
  });
  document.getElementById("btn-join")?.addEventListener("click", () => {
    joinRoom().catch(() => {});
  });

  document.getElementById("btn-settings")?.addEventListener("click", () => {
    if (els.maxTriesRange) els.maxTriesRange.value = String(settings.maxTries);
    if (els.maxTriesOut) els.maxTriesOut.textContent = String(settings.maxTries);
    showScreen("settings");
  });
  document.getElementById("btn-settings-back")?.addEventListener("click", () => {
    showScreen("start");
  });
  document.getElementById("btn-settings-save")?.addEventListener("click", () => {
    const v = parseInt(els.maxTriesRange?.value || "6", 10);
    settings.maxTries = Math.min(8, Math.max(5, v || 6));
    maxTries = settings.maxTries;
    saveSettings();
    showScreen("start");
  });
  els.maxTriesRange?.addEventListener("input", () => {
    if (els.maxTriesOut) els.maxTriesOut.textContent = els.maxTriesRange.value;
  });

  document.getElementById("btn-play-home")?.addEventListener("click", () => goHome());
  document.getElementById("btn-play-next")?.addEventListener("click", () => nextWord());
  document.getElementById("btn-result-next")?.addEventListener("click", () => nextWord());
  document.getElementById("btn-result-home")?.addEventListener("click", () => goHome());

  window.addEventListener("keydown", onPhysicalKey);

  // Init keyboard once for DOM readiness
  buildKeyboard();
})();
