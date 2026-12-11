(() => {
  "use strict";

  const SETTINGS_KEY = "woordpuzzels-settings-v1";
  /** Gedeeld met Memory/Schuifspel op dezelfde origin (migratie vanuit woordpuzzels-players-v1). */
  const PLAYERS_KEY = "dream-memory-players-v1";
  const CUSTOM_WORDS_KEY = "woordpuzzels-custom-words-v1";
  const LOCAL_TOP_KEY = "woordpuzzels-top10-local-v1";
  /** Gedeelde toegevoegde + verwijderde woorden (alle spelers); wachtwoord hoort hier niet in. */
  const LOCAL_SHARED_WORDS_KEY = "woordpuzzels-shared-words-v1";
  const NAME_MAX = 10;
  const GAME_ID = "woordpuzzels";
  const GAME_NAME = "Woordpuzzels";
  const MIN_LEN = 2;
  const MAX_LEN = 8;
  const SCORE_KEYS = ["2", "3", "4", "5", "6", "7", "8", "auto"];
  const WORD_LENS = [2, 3, 4, 5, 6, 7, 8];
  const KB_ROWS = ["QWERTYUIOP", "ASDFGHJKL", "ZXCVBNM"];
  /** SHA-256("qwerty12") — client-side hash-check, geen echte beveiliging. */
  const ADD_WORD_PASS_HASH =
    "9c6d405bba2db24bfbd22fc7ff74b39bd9c5e9c6ce66299c6519be517e6ed7c6";

  /**
   * Gedeelde top 10 via jsonstorage.com (aparte bin t.o.v. memory/schuifspel).
   * Schrijf-sleutel zit in de client: kan alleen dit top-10-JSON overschrijven.
   * Keepalive-write als updatedAt > 20 dagen (bin verloopt na 30 dagen stilte).
   */
  const REMOTE_BIN_URL = "https://jsonstorage.com/Euuy41uqX9X71J";
  const REMOTE_BIN_KEY = "ECWuEQwNYzHwN4tXFTGsJURGFZw4Ffhd";
  /**
   * Gedeelde toegevoegde/verwijderde woorden (aparte bin; geen wachtwoord in de payload).
   * Payload: { words, removed } — removed wordt bij laden van de effectieve lijst afgetrokken.
   */
  const WORDS_BIN_URL = "https://jsonstorage.com/LbXnMXdebaUg7v";
  const WORDS_BIN_KEY = "_IbpRwylcUc4atDngrvf2AmKV4jkerYp";
  const KEEP_ALIVE_MS = 20 * 24 * 60 * 60 * 1000;
  /** Globale top-10-wipe — verhoog bij volgende reset (zie memory/schuifspel). */
  const RESET_EPOCH = 1;
  const RESET_AT_MS = Date.parse("2026-12-11T10:45:26.669Z");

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
    hudPlayer: document.getElementById("hud-player"),
    hudScore: document.getElementById("hud-score"),
    hudLength: document.getElementById("hud-length"),
    hudTry: document.getElementById("hud-try"),
    hudDuo: document.getElementById("hud-duo-stat"),
    btnPlayNext: document.getElementById("btn-play-next"),
    resultOverlay: document.getElementById("result-overlay"),
    resultTitle: document.getElementById("result-title"),
    resultWord: document.getElementById("result-word"),
    resultDetail: document.getElementById("result-detail"),
    duoHostBox: document.getElementById("duo-host-box"),
    duoJoinBox: document.getElementById("duo-join-box"),
    duoRoomCode: document.getElementById("duo-room-code"),
    duoHostStatus: document.getElementById("duo-host-status"),
    duoJoinCode: document.getElementById("duo-join-code"),
    duoJoinError: document.getElementById("duo-join-error"),
    maxTriesRange: document.getElementById("setting-max-tries"),
    maxTriesOut: document.getElementById("out-max-tries"),
    duoTurnSecRange: document.getElementById("setting-duo-turn-sec"),
    duoTurnSecOut: document.getElementById("out-duo-turn-sec"),
    hudDuoTimerStat: document.getElementById("hud-duo-timer-stat"),
    hudDuoTimer: document.getElementById("hud-duo-timer"),
    playerBadgeStart: document.getElementById("player-badge-start"),
    startScores: document.getElementById("start-scores"),
    lengthChips: document.getElementById("length-chips"),
    hudLengthMode: document.getElementById("hud-length-mode"),
    btnWordlist: document.getElementById("btn-wordlist"),
    screenWordlist: document.getElementById("screen-wordlist"),
    wordlistTitle: document.getElementById("wordlist-title"),
    wordlistGrid: document.getElementById("wordlist-grid"),
    wordlistStatus: document.getElementById("wordlist-status"),
    wordlistBanner: document.getElementById("wordlist-banner"),
    btnWordlistSave: document.getElementById("btn-wordlist-save"),
    btnWordlistBack: document.getElementById("btn-wordlist-back"),
    btnAddWord: document.getElementById("btn-add-word"),
    screenAddWord: document.getElementById("screen-add-word"),
    addWordInput: document.getElementById("add-word-input"),
    addWordPass: document.getElementById("add-word-pass"),
    addWordStatus: document.getElementById("add-word-status"),
    btnAddWordSave: document.getElementById("btn-add-word-save"),
    btnAddWordBack: document.getElementById("btn-add-word-back"),
    btnRemoveWord: document.getElementById("btn-remove-word"),
    screenRemoveWord: document.getElementById("screen-remove-word"),
    removeWordLenChips: document.getElementById("remove-word-len-chips"),
    removeWordSearch: document.getElementById("remove-word-search"),
    removeWordList: document.getElementById("remove-word-list"),
    removeWordPass: document.getElementById("remove-word-pass"),
    removeWordStatus: document.getElementById("remove-word-status"),
    btnRemoveWordSave: document.getElementById("btn-remove-word-save"),
    btnRemoveWordBack: document.getElementById("btn-remove-word-back"),
  };

  /** @type {{ maxTries: number, duoTurnSec: number }} */
  let settings = loadSettings();
  let maxTries = settings.maxTries;

  /** Game state */
  let mode = "solo"; // "solo" | "duo"
  /** @type {"auto" | 2 | 3 | 4 | 5 | 6 | 7 | 8} */
  let lengthMode = "auto";
  let progressiveLen = MIN_LEN;
  /** Word length for the current round (solo or duo) */
  let playWordLen = MIN_LEN;
  /** @type {Record<string, number>} */
  let scores = emptyScores();
  let secret = "";
  let row = 0;
  let col = 0;
  let board = [];
  let keyState = {};
  let locked = false;
  let finished = false;
  let round = 1;
  let currentGuess = "";
  /** @type {(string|null)[]} letter known correct at index, or null */
  let knownLetters = [];
  /** @type {string | null} */
  let currentPlayer = null;
  /** @type {"boot" | "switch" | "email"} */
  let authMode = "boot";
  /** @type {string | null} */
  let pendingEmailPlayer = null;
  /** Word-list editor mode on start screen */
  let wordlistEditMode = false;
  /** @type {number | null} */
  let wordlistEditLen = null;
  /** @type {Set<string>} */
  let wordlistExcluded = new Set();
  /** Solo-ronde start (performance.now) voor top 10-tijd */
  let roundStartMs = 0;
  /** @type {Record<string, Array<{name:string,timeMs:number,attempts?:number,at?:string}>>} */
  let topByLen = emptyTopBoards();
  let top10LenKey = "5";
  let remoteOk = false;
  let remoteMessage = "";
  let remoteUpdatedAt = "";
  let localResetEpoch = 0;
  /** @type {Record<string, string[]>} */
  let sharedWordsByLen = emptySharedWords();
  /** @type {Record<string, string[]>} woorden die uit de effectieve lijst blijven (gedeeld). */
  let removedWordsByLen = emptySharedWords();
  let sharedWordsUpdatedAt = "";
  let sharedWordsRemoteOk = false;
  /** UI: lengte + geselecteerd woord in "Woord wissen". */
  let removeWordLen = 5;
  /** @type {string | null} */
  let removeWordSelected = null;
  /** Voorkomt dubbele submitGuess (auto-check + Enter / mobiel toetsenbord). */
  let submitInFlight = false;
  /** Na auto-check één Enter negeren (mobiel stuurt vaak Enter na de laatste letter). */
  let skipNextEnter = false;
  /** Timer: geweigerde rij (namen/afkortingen) automatisch wissen. */
  /** @type {ReturnType<typeof setTimeout> | null} */
  let bannedClearTimer = null;
  const BANNED_CLEAR_MS = 5000;

  /** @type {InstanceType<typeof window.WoordDuo.DuoSession> | null} */
  let duo = null;
  let duoReady = false;
  let isHost = false;
  /** Last start/new-round payload — either side can resent if peer missed it */
  /** @type {object | null} */
  let lastRoundPayload = null;
  /** @type {number | null} */
  let startRequestTimer = null;
  /** Non-winner waiting for winner to press Volgend woord / new-round */
  let waitingForWinnerRound = false;
  /** @type {number | null} */
  let roundRequestTimer = null;
  /** @type {number | null} */
  let roundResendTimer = null;
  /** Whose turn in duo: host starts after start / new-round */
  let duoTurn = "host";
  /** Current duo word length (climbs after 2 wins at current length) */
  let duoWordLen = MIN_LEN;
  /** Wins at duoWordLen (board-exhausted rounds without a winner do not count) */
  let duoRoundsAtLen = 0;
  /** @type {"host" | "guest" | null} */
  let duoLastWinner = null;
  /** Guesses that arrived while finished / before new-round applied */
  /** @type {object[]} */
  let pendingRemoteGuesses = [];
  /** Last guess we sent this round — resent if peer still waits on us */
  /** @type {object | null} */
  let lastSentGuess = null;
  /** @type {number} */
  let lastGuessResendAt = 0;
  /** Dedup remote guesses (dual-relay can deliver the same guess twice) */
  /** @type {Set<string>} */
  let appliedGuessKeys = new Set();
  /** @type {number | null} */
  let turnSyncTimer = null;
  /** Duo think-time: epoch ms when current turn ends */
  let duoTurnEndsAt = 0;
  /** @type {number | null} */
  let duoTimerInterval = null;
  /** Prevent double timeout fire */
  let duoTimeoutArmed = false;
  /** Last whole-second shown in play-status (live countdown) */
  /** @type {number | null} */
  let lastDuoStatusSec = null;

  function myDuoRole() {
    return isHost ? "host" : "guest";
  }

  /**
   * End a duo round: track winner and length progression (wins at current length only).
   * @param {{ winnerRole?: "host" | "guest" | null }} opts
   */
  function finishDuoRound(opts) {
    const winnerRole = opts && opts.winnerRole;
    if (winnerRole === "host" || winnerRole === "guest") {
      duoLastWinner = winnerRole;
      duoRoundsAtLen += 1; // only wins count
      if (duoRoundsAtLen >= 2) {
        duoWordLen = Math.min(MAX_LEN, duoWordLen + 1);
        duoRoundsAtLen = 0;
      }
    } else if (!duoLastWinner) {
      duoLastWinner = "host"; // exhausted, no winner — do NOT increment duoRoundsAtLen
    }
  }

  function duoResultHint() {
    const starter =
      duoLastWinner === myDuoRole()
        ? "Jij begint de volgende ronde."
        : "De winnaar begint de volgende ronde.";
    let lenHint = "";
    if (duoWordLen >= MAX_LEN) {
      lenHint = ` Volgende ronde: ${duoWordLen} letters. Maximaal 8 letters.`;
    } else if (duoRoundsAtLen === 1) {
      lenHint = ` Nog 1 goed antwoord op deze lengte, daarna ${duoWordLen + 1} letters.`;
    } else {
      lenHint = ` Volgende ronde: ${duoWordLen} letters.`;
    }
    return ` ${starter}${lenHint}`;
  }

  function isMyTurn() {
    return mode !== "duo" || duoTurn === myDuoRole();
  }

  function otherDuoRole() {
    return myDuoRole() === "host" ? "guest" : "host";
  }

  function duoTurnSec() {
    return Math.min(90, Math.max(15, settings.duoTurnSec || 30));
  }

  function applyDuoTurnLock() {
    if (finished) return;
    if (mode === "duo") {
      locked = !isMyTurn();
      scheduleTurnSync();
    }
  }

  /**
   * Pass the turn and ALWAYS (re)start denktijd for the new player.
   * @param {"host"|"guest"} next
   * @param {{ reason?: string, endsAt?: number, fromPeer?: boolean }} [opts]
   */
  function passDuoTurn(next, opts) {
    if (mode !== "duo" || finished) return;
    if (next !== "host" && next !== "guest") return;
    duoTurn = next;
    applyDuoTurnLock();
    const fromPeer = Boolean(opts && opts.fromPeer);
    const endsAt =
      opts && typeof opts.endsAt === "number" && opts.endsAt > Date.now()
        ? opts.endsAt
        : 0;
    if (endsAt) {
      // Shared absolute deadline (wrong guess / timeout packet)
      startDuoTurnTimer({
        endsAt,
        forceReset: false,
        broadcast: !fromPeer,
      });
    } else {
      // Brand-new full denktijd
      startDuoTurnTimer({ forceReset: true, broadcast: !fromPeer });
    }
    updateHud();
    setStatus(duoTurnStatus());
  }

  function duoTurnStatus() {
    if (mode !== "duo" || finished) return "";
    const left = duoTurnSecondsLeft();
    const timeBit = left != null ? ` — ${left}s` : "";
    return isMyTurn()
      ? `Jij bent aan de beurt${timeBit}`
      : `Tegenstander aan de beurt${timeBit}`;
  }

  function duoTurnSecondsLeft() {
    if (mode !== "duo" || finished || !duoTurnEndsAt) return null;
    return Math.max(0, Math.ceil((duoTurnEndsAt - Date.now()) / 1000));
  }

  function clearDuoTurnTimer() {
    if (duoTimerInterval != null) {
      window.clearInterval(duoTimerInterval);
      duoTimerInterval = null;
    }
    duoTurnEndsAt = 0;
    duoTimeoutArmed = false;
    lastDuoStatusSec = null;
    if (els.hudDuoTimer) {
      els.hudDuoTimer.textContent = "—";
      els.hudDuoTimer.classList.remove("is-urgent");
    }
    if (els.hudDuoTimerStat) {
      els.hudDuoTimerStat.hidden = true;
      els.hudDuoTimerStat.setAttribute("hidden", "");
    }
  }

  /**
   * Start/reset the visible think timer.
   * - Default: full denktijd opnieuw (forceReset).
   * - forceReset:false + endsAt: volg de klok van de peer.
   * @param {{ endsAt?: number, broadcast?: boolean, forceReset?: boolean }} [opts]
   */
  function startDuoTurnTimer(opts) {
    if (mode !== "duo" || finished) {
      clearDuoTurnTimer();
      return;
    }
    const sec = duoTurnSec();
    const peerEnds =
      opts && typeof opts.endsAt === "number" ? opts.endsAt : 0;
    const followPeer = opts && opts.forceReset === false && peerEnds > Date.now();
    duoTurnEndsAt = followPeer ? peerEnds : Date.now() + sec * 1000;
    duoTimeoutArmed = true;

    if (els.hudDuoTimerStat) {
      els.hudDuoTimerStat.hidden = false;
      els.hudDuoTimerStat.removeAttribute("hidden");
    }

    if (opts && opts.broadcast && duo) {
      // Bundle board repair: turn-clock alone used to unlock the peer without
      // the guess packet → correct letters never appeared for the other player.
      const lg = lastSentGuess;
      const includeGuess =
        lg &&
        sameRound(lg.round, round) &&
        lg.nextTurn === duoTurn;
      duo.send({
        type: "turn-clock",
        endsAt: duoTurnEndsAt,
        duoTurn,
        round,
        turnSec: sec,
        knownLetters: knownLetters.map((ch) => (ch ? String(ch) : null)),
        row,
        lastGuess: includeGuess
          ? {
              guess: lg.guess,
              states: lg.states,
              row: lg.row,
              player: lg.player,
            }
          : null,
      });
    }

    if (duoTimerInterval != null) {
      window.clearInterval(duoTimerInterval);
      duoTimerInterval = null;
    }
    lastDuoStatusSec = null;
    tickDuoTurnTimer();
    duoTimerInterval = window.setInterval(() => tickDuoTurnTimer(), 200);
  }

  function tickDuoTurnTimer() {
    if (mode !== "duo" || finished) {
      clearDuoTurnTimer();
      return;
    }
    const left = duoTurnSecondsLeft();
    if (els.hudDuoTimerStat) {
      els.hudDuoTimerStat.hidden = false;
      els.hudDuoTimerStat.removeAttribute("hidden");
    }
    if (els.hudDuoTimer) {
      els.hudDuoTimer.textContent = left == null ? "—" : String(left);
      els.hudDuoTimer.classList.toggle("is-urgent", left != null && left <= 5);
    }
    // Live countdown in the status line for BOTH players (active + waiting)
    if (left !== lastDuoStatusSec) {
      lastDuoStatusSec = left;
      const cur = els.playStatus ? String(els.playStatus.textContent || "") : "";
      const keepLive =
        !cur ||
        /\d+\s*s/.test(cur) ||
        /aan de beurt|Tegenstander|Tijd om|te laat|denktijd/i.test(cur);
      if (keepLive) setStatus(duoTurnStatus());
    }
    const leftMs = duoTurnEndsAt ? duoTurnEndsAt - Date.now() : 0;
    if (duoTimeoutArmed && isMyTurn() && leftMs <= 0) {
      duoTimeoutArmed = false;
      onDuoTurnTimeout();
      return;
    }
    // Peer packet lost? After 1.5s past deadline, take the turn locally with fresh timer
    if (
      !isMyTurn() &&
      !finished &&
      duoTurnEndsAt &&
      leftMs <= -1500 &&
      duoTimeoutArmed
    ) {
      duoTimeoutArmed = false;
      clearCurrentGuessDraft();
      passDuoTurn(myDuoRole(), { reason: "timeout-mirror" });
      setStatus(duoTurnStatus());
    }
  }

  function clearBannedClearTimer() {
    if (bannedClearTimer != null) {
      clearTimeout(bannedClearTimer);
      bannedClearTimer = null;
    }
  }

  /**
   * Na geweigerde gok: rij na 5s legen zodat de speler verder kan
   * (geen beurtverlies — zelfde als handmatig wissen).
   */
  function scheduleBannedRowClear() {
    clearBannedClearTimer();
    const clearAtRow = row;
    const clearRound = round;
    bannedClearTimer = setTimeout(() => {
      bannedClearTimer = null;
      if (finished || locked) return;
      if (row !== clearAtRow || round !== clearRound) return;
      // Duo: alleen eigen beurt wissen; geen sync (geen guess verstuurd).
      if (mode === "duo" && !isMyTurn()) return;
      clearCurrentGuessDraft();
      setStatus("");
    }, BANNED_CLEAR_MS);
  }

  /** Clear unfinished letters on the current row (keep green known letters). */
  function clearCurrentGuessDraft() {
    clearBannedClearTimer();
    const len = activeWordLen();
    for (let i = 0; i < len; i++) {
      if (knownLetters[i]) continue;
      setGuessChar(i, "");
    }
    col = 0;
    for (let i = 0; i < len; i++) {
      if (!knownLetters[i]) {
        col = i;
        break;
      }
    }
    syncCurrentRow();
  }

  function onDuoTurnTimeout() {
    if (mode !== "duo" || finished || !isMyTurn()) return;
    clearCurrentGuessDraft();
    const nextTurn = otherDuoRole();
    const sec = duoTurnSec();
    const endsAt = Date.now() + sec * 1000;
    if (duo) {
      duo.send({
        type: "turn-timeout",
        nextTurn,
        round,
        row,
        player: myDuoRole(),
        endsAt,
        turnSec: sec,
        knownLetters: knownLetters.map((ch) => (ch ? String(ch) : null)),
      });
    }
    passDuoTurn(nextTurn, { reason: "timeout", endsAt, fromPeer: false });
    setStatus(`Tijd om! ${duoTurnStatus()}`);
  }

  /**
   * @param {object} data
   */
  function applyRemoteTurnTimeout(data) {
    if (mode !== "duo" || finished) return;
    if (data.round != null && !sameRound(data.round, round)) return;
    if (data.player && data.player === myDuoRole()) return;
    clearCurrentGuessDraft();
    applyPeerBoardRepair(data);
    const next =
      data.nextTurn === "host" || data.nextTurn === "guest"
        ? data.nextTurn
        : myDuoRole();
    const endsAt =
      typeof data.endsAt === "number" && data.endsAt > Date.now()
        ? data.endsAt
        : 0;
    passDuoTurn(next, {
      reason: "timeout-remote",
      endsAt: endsAt || undefined,
      fromPeer: true,
    });
    setStatus(
      isMyTurn()
        ? `Tegenstander was te laat — ${duoTurnStatus()}`
        : duoTurnStatus()
    );
  }

  function clearTurnSyncTimer() {
    if (turnSyncTimer != null) {
      window.clearTimeout(turnSyncTimer);
      turnSyncTimer = null;
    }
  }

  function clearStartRequestTimer() {
    if (startRequestTimer != null) {
      window.clearTimeout(startRequestTimer);
      startRequestTimer = null;
    }
  }

  function clearRoundRequestTimer() {
    if (roundRequestTimer != null) {
      window.clearTimeout(roundRequestTimer);
      roundRequestTimer = null;
    }
  }

  function clearRoundResendTimer() {
    if (roundResendTimer != null) {
      window.clearTimeout(roundResendTimer);
      roundResendTimer = null;
    }
  }

  function scheduleGuestStartRequest() {
    clearStartRequestTimer();
    if (mode !== "duo" || isHost || !duo) return;
    if (secret && secret.length) return;
    // Immediate ask, then retry until the start word arrives
    duo.send({ type: "start-request", role: "guest" });
    if (els.duoJoinError) {
      els.duoJoinError.textContent =
        "Verbonden — wachten op het startwoord van de host…";
      els.duoJoinError.hidden = false;
      els.duoJoinError.removeAttribute("hidden");
    }
    setStatus("Verbonden — wachten op het startwoord…");
    startRequestTimer = window.setTimeout(() => {
      startRequestTimer = null;
      if (mode !== "duo" || isHost || !duo) return;
      if (secret && secret.length) return;
      scheduleGuestStartRequest();
    }, 2500);
  }

  /** Host: push start/new-round a few times so a flaky relay still delivers it. */
  function burstSendRoundPayload(payload) {
    if (!duo || !payload) return;
    lastRoundPayload = payload;
    duo.send(Object.assign({}, payload));
    [700, 1800, 4000].forEach((ms) => {
      window.setTimeout(() => {
        if (mode !== "duo" || !duo || !lastRoundPayload) return;
        if (lastRoundPayload.type !== payload.type) return;
        if (payload.round != null && lastRoundPayload.round !== payload.round) return;
        // Guest already playing with this secret — stop
        if (!isHost && secret && secret.length) return;
        duo.send(Object.assign({}, lastRoundPayload));
      }, ms);
    });
  }

  /** Non-winner: ask whoever started the next round to resent new-round. */
  function scheduleRoundRequest() {
    clearRoundRequestTimer();
    if (mode !== "duo" || !duo || !waitingForWinnerRound) return;
    roundRequestTimer = window.setTimeout(() => {
      roundRequestTimer = null;
      if (mode !== "duo" || !duo || !waitingForWinnerRound || !finished) return;
      duo.send({
        type: "round-request",
        role: myDuoRole(),
        round,
        wordLen: duoWordLen,
      });
      setStatus("Wachten tot de winnaar de volgende ronde start…");
      scheduleRoundRequest();
    }, 5000);
  }

  function beginWaitingForWinnerRound() {
    waitingForWinnerRound = true;
    clearDuoTurnTimer();
    if (els.resultTitle) els.resultTitle.textContent = "Even geduld";
    if (els.resultDetail) {
      els.resultDetail.textContent =
        "De winnaar start de volgende ronde. Dit venster sluit automatisch zodra die begint.";
    }
    if (els.resultOverlay) {
      els.resultOverlay.hidden = false;
      els.resultOverlay.removeAttribute("hidden");
    }
    const nextBtn = document.getElementById("btn-result-next");
    if (nextBtn) {
      nextBtn.textContent = "Wachten…";
      nextBtn.disabled = true;
    }
    setStatus("Wachten tot de winnaar de volgende ronde start…");
    scheduleRoundRequest();
  }

  function clearWaitingForWinnerRound() {
    waitingForWinnerRound = false;
    clearRoundRequestTimer();
    const nextBtn = document.getElementById("btn-result-next");
    if (nextBtn) {
      nextBtn.textContent = "Volgend woord";
      nextBtn.disabled = false;
    }
  }

  function sameRound(a, b) {
    if (a == null || b == null) return a == null && b == null;
    return Number(a) === Number(b);
  }

  function clearPendingRemoteGuesses() {
    pendingRemoteGuesses = [];
  }

  function queuePendingRemoteGuess(data) {
    if (!data || typeof data !== "object") return;
    pendingRemoteGuesses.push(data);
    // Keep a short queue; drop oldest if peer floods
    if (pendingRemoteGuesses.length > 6) {
      pendingRemoteGuesses.shift();
    }
  }

  function flushPendingRemoteGuesses() {
    if (!pendingRemoteGuesses.length) return;
    const queued = pendingRemoteGuesses.slice();
    pendingRemoteGuesses = [];
    for (const pending of queued) {
      if (pending.round == null || sameRound(pending.round, round)) {
        applyRemoteGuess(pending);
      } else if (Number(pending.round) > Number(round)) {
        // Still ahead of us — keep for a later new-round
        queuePendingRemoteGuess(pending);
      }
    }
  }

  function sendTurnSync() {
    if (mode !== "duo" || !duo || finished || !duoReady) return;
    duo.send({
      type: "turn-sync",
      round,
      row,
      duoTurn,
      role: myDuoRole(),
      wordLen: (secret && secret.length) || duoWordLen,
    });
  }

  /** While waiting on the opponent, rarely announce our view so a lost guess can be resent.
   * Keep this sparse — frequent syncs hit the free internet relay rate limit on phones. */
  function scheduleTurnSync() {
    clearTurnSyncTimer();
    if (mode !== "duo" || !duo || finished || isMyTurn()) return;
    turnSyncTimer = window.setTimeout(() => {
      turnSyncTimer = null;
      sendTurnSync();
      if (mode === "duo" && !finished && !isMyTurn()) {
        scheduleTurnSync();
      }
    }, 8000);
  }

  /**
   * Peer says they are still waiting on us — resend our last guess for this round.
   * @param {object} data
   */
  function handleTurnSync(data) {
    if (!data || mode !== "duo" || finished) return;
    if (!sameRound(data.round, round)) return;
    const peerRole = data.role === "host" || data.role === "guest" ? data.role : null;
    const peerTurn =
      data.duoTurn === "host" || data.duoTurn === "guest" ? data.duoTurn : null;
    if (!peerRole || !peerTurn) return;

    // Peer thinks it is still my turn, but I already moved → guess was lost
    if (peerTurn === myDuoRole() && !isMyTurn() && lastSentGuess) {
      if (sameRound(lastSentGuess.round, round)) {
        const now = Date.now();
        if (now - lastGuessResendAt > 1600) {
          lastGuessResendAt = now;
          duo.send(Object.assign({}, lastSentGuess));
        }
      }
      return;
    }

    // Peer is ahead on rows with an authoritative nextTurn — adopt their board progress via resync ask
    const peerRow = typeof data.row === "number" ? data.row : -1;
    if (peerTurn === myDuoRole() && isMyTurn() && peerRow > row) {
      // Peer already painted further; ask them to resend by echoing turn-sync
      sendTurnSync();
    }
  }

  function updateDuoTurnHud() {
    if (!els.hudDuo) return;
    if (mode === "duo") {
      els.hudDuo.hidden = false;
      els.hudDuo.removeAttribute("hidden");
      const label = els.hudDuo.querySelector(".stat-label");
      const value = els.hudDuo.querySelector(".stat-value") || document.getElementById("hud-mode");
      if (label) label.textContent = "Beurt";
      if (value) value.textContent = isMyTurn() ? "Jij" : "Tegenstander";
      if (els.hudDuoTimerStat) {
        els.hudDuoTimerStat.hidden = false;
        els.hudDuoTimerStat.removeAttribute("hidden");
        const tLabel = els.hudDuoTimerStat.querySelector(".stat-label");
        if (tLabel) {
          tLabel.textContent = isMyTurn() ? "Jouw tijd" : "Hun tijd";
        }
      }
    } else {
      els.hudDuo.hidden = true;
      els.hudDuo.setAttribute("hidden", "");
      if (els.hudDuoTimerStat) {
        els.hudDuoTimerStat.hidden = true;
        els.hudDuoTimerStat.setAttribute("hidden", "");
      }
    }
  }

  function loadSettings() {
    try {
      const raw = localStorage.getItem(SETTINGS_KEY);
      if (raw) {
        const p = JSON.parse(raw);
        const mt = Math.min(8, Math.max(5, parseInt(p.maxTries, 10) || 6));
        const dts = Math.min(
          90,
          Math.max(15, parseInt(p.duoTurnSec, 10) || 30)
        );
        // snap to 5s steps
        const duoTurnSec = Math.round(dts / 5) * 5;
        return { maxTries: mt, duoTurnSec };
      }
    } catch {
      /* ignore */
    }
    return { maxTries: 6, duoTurnSec: 30 };
  }

  function saveSettings() {
    try {
      localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings));
    } catch {
      /* ignore */
    }
  }

  function progressKey(name) {
    return `woordpuzzels-progress-v1:${name}`;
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

  function formatPlayTime(ms) {
    const totalSec = Math.max(0, Math.round(Number(ms) / 1000));
    if (totalSec < 60) return `${totalSec} s`;
    const m = Math.floor(totalSec / 60);
    const r = totalSec % 60;
    return `${m}:${String(r).padStart(2, "0")}`;
  }

  function emptyTopBoards() {
    /** @type {Record<string, Array<{name:string,timeMs:number,attempts?:number,at?:string}>>} */
    const o = {};
    for (const n of WORD_LENS) o[String(n)] = [];
    return o;
  }

  /** Geldige beurten (1–12), anders null = oude score zonder veld. */
  function normalizeAttempts(raw) {
    if (raw == null || raw === "") return null;
    const n = Math.floor(Number(raw));
    if (!(n > 0) || n > 12) return null;
    return n;
  }

  function formatAttempts(attempts) {
    const n = normalizeAttempts(attempts);
    return n == null ? "?" : String(n);
  }

  function sameTopEntry(a, b) {
    if (!a || !b) return false;
    if (a.name !== b.name || a.timeMs !== b.timeMs) return false;
    return normalizeAttempts(a.attempts) === normalizeAttempts(b.attempts);
  }

  function emptySharedWords() {
    /** @type {Record<string, string[]>} */
    const o = {};
    for (const n of WORD_LENS) o[String(n)] = [];
    return o;
  }

  function minPlausibleTimeMs(len) {
    return Math.max(2000, clampLen(len) * 400);
  }

  function maxPlausibleTimeMs() {
    return 30 * 60 * 1000;
  }

  function compareTopEntries(a, b) {
    const aa = normalizeAttempts(a && a.attempts);
    const ba = normalizeAttempts(b && b.attempts);
    const aKnown = aa != null;
    const bKnown = ba != null;
    // Ontbrekende beurten: achteraan (na alle scores mét beurten).
    if (aKnown !== bKnown) return aKnown ? -1 : 1;
    if (aKnown && ba != null && aa !== ba) return aa - ba;
    const ta = Number(a && a.timeMs) || 0;
    const tb = Number(b && b.timeMs) || 0;
    if (ta !== tb) return ta - tb;
    const atA = a && a.at ? Date.parse(a.at) : Number.POSITIVE_INFINITY;
    const atB = b && b.at ? Date.parse(b.at) : Number.POSITIVE_INFINITY;
    return atA - atB;
  }

  function sanitizeTopEntry(raw, lenKey) {
    if (!raw || typeof raw !== "object") return null;
    const lenNum = Math.floor(Number(lenKey));
    if (!(lenNum >= MIN_LEN && lenNum <= MAX_LEN)) return null;
    const len = lenNum;
    const name = normalizeName(raw.name);
    const timeMs = Math.round(Number(raw.timeMs));
    const attempts = normalizeAttempts(raw.attempts);
    if (!name) return null;
    if (!(timeMs > 0)) return null;
    if (timeMs < minPlausibleTimeMs(len)) return null;
    if (timeMs > maxPlausibleTimeMs()) return null;
    /** @type {{name:string,timeMs:number,attempts?:number,at?:string}} */
    const entry = { name, timeMs };
    if (attempts != null) entry.attempts = attempts;
    if (typeof raw.at === "string") entry.at = raw.at;
    return entry;
  }

  function sanitizeTopBoards(data) {
    const out = emptyTopBoards();
    const src =
      data && typeof data === "object" && data.boards && typeof data.boards === "object"
        ? data.boards
        : data && typeof data === "object"
          ? data
          : {};
    for (const n of WORD_LENS) {
      const key = String(n);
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
    const out = emptyTopBoards();
    for (const n of WORD_LENS) {
      const key = String(n);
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
    for (const n of WORD_LENS) {
      const key = String(n);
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
      /* ignore */
    }
  }

  function setLeaderboardStatus(msg) {
    remoteMessage = msg || "";
    const el = document.getElementById("leaderboard-status");
    if (el) el.textContent = remoteMessage;
    const sync = document.getElementById("top10-sync");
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
      game: "woordpuzzels-top10",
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
    topByLen = local;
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
        topByLen = remoteBoards;
        saveLocalTop(topByLen, targetEpoch);
      } else {
        topByLen = mergeTopBoards(remoteBoards, local);
        saveLocalTop(topByLen, targetEpoch);
      }
      const age = remote.updatedAt
        ? Date.now() - Date.parse(remote.updatedAt)
        : Number.POSITIVE_INFINITY;
      if (mustRestamp || !Number.isFinite(age) || age >= KEEP_ALIVE_MS) {
        try {
          await putRemoteTop(topByLen, targetEpoch);
        } catch {
          /* keepalive mag falen */
        }
      }
      remoteOk = true;
      setLeaderboardStatus("Top 10 online (gedeeld).");
    } catch (err) {
      remoteOk = false;
      if (localResetEpoch < RESET_EPOCH) {
        local = emptyTopBoards();
        topByLen = local;
        saveLocalTop(local, RESET_EPOCH);
      } else {
        topByLen = local;
      }
      setLeaderboardStatus(
        "Online top 10 niet bereikbaar — lokale top 10 als reserve."
      );
      if (!silent) console.warn("top10 remote", err);
    }
    renderTop10List();
    return topByLen;
  }

  async function submitTopScore(len, name, timeMs, attempts) {
    const key = String(clampLen(len));
    const entry = sanitizeTopEntry(
      { name, timeMs, attempts, at: new Date().toISOString() },
      key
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
      [key]: [entry],
    });
    saveLocalTop(mergedLocal, Math.max(RESET_EPOCH, localResetEpoch));
    topByLen = mergedLocal;

    const rankOf = (boards) => {
      const idx = (boards[key] || []).findIndex((e) => sameTopEntry(e, entry));
      return idx >= 0 ? idx + 1 : null;
    };
    let rank = rankOf(mergedLocal);
    const rankEl = document.getElementById("result-rank");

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
          [key]: [entry],
        });
        await putRemoteTop(next, targetEpoch);
        topByLen = mergeTopBoards(next, mergedLocal);
        saveLocalTop(topByLen, targetEpoch);
        remoteOk = true;
        setLeaderboardStatus("Top 10 online (gedeeld).");
        rank = rankOf(topByLen);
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
        rankEl.textContent = `Je staat op plaats ${rank} in de top 10 voor ${key} letters.`;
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
    const list = document.getElementById("top10-list");
    const empty = document.getElementById("top10-empty");
    const lead = document.getElementById("top10-lead");
    if (!list) return;
    const key = top10LenKey;
    const rows = topByLen[key] || [];
    if (lead) {
      lead.textContent =
        `Top 10 voor ${key} letters — eerst minste beurten, bij gelijk aantal de kortste tijd (solo en duo).`;
    }
    list.innerHTML = "";
    if (rows.length) {
      const head = document.createElement("li");
      head.className = "top10-head";
      head.setAttribute("aria-hidden", "true");
      head.innerHTML =
        `<span class="top10-rank"></span>` +
        `<span class="top10-name">Naam</span>` +
        `<span class="top10-attempts">Beurten</span>` +
        `<span class="top10-score">Tijd</span>`;
      list.appendChild(head);
    }
    rows.forEach((e, i) => {
      const li = document.createElement("li");
      li.innerHTML =
        `<span class="top10-rank">${i + 1}.</span>` +
        `<span class="top10-name"></span>` +
        `<span class="top10-attempts"></span>` +
        `<span class="top10-score"></span>`;
      li.querySelector(".top10-name").textContent = e.name;
      li.querySelector(".top10-attempts").textContent = formatAttempts(e.attempts);
      li.querySelector(".top10-score").textContent = formatPlayTime(e.timeMs);
      list.appendChild(li);
    });
    if (empty) {
      empty.hidden = rows.length > 0;
      if (rows.length === 0) empty.removeAttribute("hidden");
      else empty.setAttribute("hidden", "");
    }
  }

  function openTop10(preferLen) {
    const overlay = document.getElementById("top10-overlay");
    const chips = document.getElementById("top10-size-chips");
    if (preferLen != null) top10LenKey = String(clampLen(preferLen));
    if (chips) {
      chips.innerHTML = "";
      for (const n of WORD_LENS) {
        const key = String(n);
        const btn = document.createElement("button");
        btn.type = "button";
        btn.className =
          "length-chip" + (key === top10LenKey ? " is-selected" : "");
        btn.dataset.length = key;
        btn.setAttribute("aria-pressed", key === top10LenKey ? "true" : "false");
        btn.textContent = key;
        btn.addEventListener("click", () => {
          top10LenKey = key;
          chips.querySelectorAll(".length-chip").forEach((el) => {
            const on = el.dataset.length === top10LenKey;
            el.classList.toggle("is-selected", on);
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
    const overlay = document.getElementById("top10-overlay");
    if (!overlay) return;
    overlay.hidden = true;
    overlay.setAttribute("hidden", "");
  }

  function getRoundElapsedMs() {
    if (!roundStartMs) return 0;
    return Math.max(1, Math.round(performance.now() - roundStartMs));
  }

  function clampLen(n) {
    return Math.min(MAX_LEN, Math.max(MIN_LEN, Math.floor(Number(n) || MIN_LEN)));
  }

  function emptyScores() {
    /** @type {Record<string, number>} */
    const out = {};
    for (const k of SCORE_KEYS) out[k] = 0;
    return out;
  }

  function parseLengthMode(raw) {
    if (raw === "auto" || raw === "oplopend") return "auto";
    const n = Math.floor(Number(raw));
    if (n >= MIN_LEN && n <= MAX_LEN) return /** @type {2|3|4|5|6|7|8} */ (n);
    return "auto";
  }

  function normalizeScores(raw) {
    const out = emptyScores();
    if (raw && typeof raw === "object") {
      for (const k of SCORE_KEYS) {
        out[k] = Math.max(0, Math.round(Number(raw[k]) || 0));
      }
    }
    return out;
  }

  function defaultProgress() {
    return {
      lengthMode: /** @type {"auto"} */ ("auto"),
      progressiveLen: MIN_LEN,
      scores: emptyScores(),
      updatedAt: Date.now(),
    };
  }

  function migrateProgress(p) {
    // New schema
    if (p && (p.scores || p.lengthMode != null || p.progressiveLen != null)) {
      return {
        lengthMode: parseLengthMode(p.lengthMode),
        progressiveLen: clampLen(p.progressiveLen != null ? p.progressiveLen : p.wordLength),
        scores: normalizeScores(p.scores),
        updatedAt: Number(p.updatedAt) || Date.now(),
      };
    }
    // Old schema { scoreTotal, wordLength }
    const migrated = defaultProgress();
    if (p && typeof p === "object") {
      migrated.scores.auto = Math.max(0, Math.round(Number(p.scoreTotal) || 0));
      migrated.progressiveLen = clampLen(p.wordLength);
      migrated.lengthMode = "auto";
      migrated.updatedAt = Number(p.updatedAt) || Date.now();
    }
    return migrated;
  }

  function loadProgress() {
    if (!currentPlayer) return null;
    try {
      const raw = localStorage.getItem(progressKey(currentPlayer));
      if (!raw) return null;
      return migrateProgress(JSON.parse(raw));
    } catch {
      return null;
    }
  }

  function saveProgress() {
    if (!currentPlayer) return;
    localStorage.setItem(
      progressKey(currentPlayer),
      JSON.stringify({
        lengthMode,
        progressiveLen,
        scores,
        updatedAt: Date.now(),
      })
    );
  }

  function activeScoreKey() {
    return lengthMode === "auto" ? "auto" : String(lengthMode);
  }

  function getScore() {
    return scores[activeScoreKey()] || 0;
  }

  function addScore(pts) {
    const key = activeScoreKey();
    scores[key] = (scores[key] || 0) + Math.max(0, Math.round(Number(pts) || 0));
  }

  function lengthModeLabel() {
    if (mode === "duo") return `${activeWordLen()} letters`;
    return lengthMode === "auto" ? "Oplopend" : `Vast ${lengthMode}`;
  }

  function applyPlayerSession(name) {
    currentPlayer = name;
    const store = loadPlayersStore();
    store.lastPlayer = name;
    savePlayersStore(store);
    const progress = loadProgress();
    if (progress) {
      lengthMode = progress.lengthMode;
      progressiveLen = progress.progressiveLen;
      scores = progress.scores;
    } else {
      const fresh = defaultProgress();
      lengthMode = fresh.lengthMode;
      progressiveLen = fresh.progressiveLen;
      scores = fresh.scores;
      saveProgress();
    }
    syncLengthChips();
    updatePlayerBadges();
  }

  function formatStartScores() {
    const parts = SCORE_KEYS.map((k) => {
      const label = k === "auto" ? "Oplopend" : k;
      return `${label}:${scores[k] || 0}`;
    });
    return `Scores — ${parts.join("  ")}`;
  }

  function syncLengthChips() {
    if (!els.lengthChips) return;
    els.lengthChips.querySelectorAll(".length-chip").forEach((btn) => {
      const raw = btn.getAttribute("data-length");
      const selected =
        raw === "auto" ? lengthMode === "auto" : String(lengthMode) === String(raw);
      btn.classList.toggle("is-selected", selected);
      btn.setAttribute("aria-pressed", selected ? "true" : "false");
    });
  }

  function setLengthModeFromUi(raw) {
    lengthMode = parseLengthMode(raw);
    if (lengthMode === "auto" && (progressiveLen < MIN_LEN || progressiveLen > MAX_LEN)) {
      progressiveLen = MIN_LEN;
    }
    saveProgress();
    syncLengthChips();
    updatePlayerBadges();
  }

  function updatePlayerBadges() {
    if (els.playerBadgeStart) {
      if (currentPlayer) {
        els.playerBadgeStart.textContent = `Speler: ${currentPlayer}`;
        els.playerBadgeStart.hidden = false;
        els.playerBadgeStart.removeAttribute("hidden");
      } else {
        els.playerBadgeStart.hidden = true;
        els.playerBadgeStart.setAttribute("hidden", "");
      }
    }
    if (els.startScores) {
      if (currentPlayer) {
        els.startScores.textContent = formatStartScores();
        els.startScores.hidden = false;
        els.startScores.removeAttribute("hidden");
      } else {
        els.startScores.hidden = true;
        els.startScores.setAttribute("hidden", "");
      }
    }
    if (els.hudPlayer) {
      els.hudPlayer.textContent = currentPlayer || "—";
    }
    if (els.hudScore) {
      els.hudScore.textContent = String(getScore());
    }
  }

  function setAuthEmailVisible(show) {
    const field = document.getElementById("auth-field-email");
    const emailInput = document.getElementById("auth-email");
    if (field) {
      field.hidden = !show;
      if (show) field.removeAttribute("hidden");
      else field.setAttribute("hidden", "");
    }
    if (emailInput instanceof HTMLInputElement && !show) emailInput.value = "";
  }

  function setAuthCredentialsVisible(show) {
    for (const id of ["auth-field-name", "auth-field-pass"]) {
      const el = document.getElementById(id);
      if (!el) continue;
      el.hidden = !show;
      if (show) el.removeAttribute("hidden");
      else el.setAttribute("hidden", "");
    }
  }

  function showAuthOverlay(mode) {
    authMode = mode;
    const overlay = document.getElementById("auth-overlay");
    const title = document.getElementById("auth-title");
    const lead = document.getElementById("auth-lead");
    const cancel = document.getElementById("btn-auth-cancel");
    const err = document.getElementById("auth-error");
    const nameInput = document.getElementById("auth-name");
    const passInput = document.getElementById("auth-pass");
    const emailInput = document.getElementById("auth-email");
    const honey = document.getElementById("auth-honey");
    if (!overlay) return;
    if (err) {
      err.hidden = true;
      err.textContent = "";
      err.setAttribute("hidden", "");
    }
    if (honey instanceof HTMLInputElement) honey.value = "";
    if (mode === "email") {
      setAuthCredentialsVisible(false);
      setAuthEmailVisible(true);
      if (emailInput instanceof HTMLInputElement) emailInput.value = "";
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
      if (emailInput instanceof HTMLInputElement) emailInput.focus();
      return;
    }
    pendingEmailPlayer = null;
    setAuthCredentialsVisible(true);
    setAuthEmailVisible(true);
    if (nameInput instanceof HTMLInputElement) nameInput.value = "";
    if (passInput instanceof HTMLInputElement) passInput.value = "";
    if (emailInput instanceof HTMLInputElement) emailInput.value = "";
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
    if (nameInput instanceof HTMLInputElement) nameInput.focus();
  }

  function showEmailCapture(name) {
    pendingEmailPlayer = name;
    showAuthOverlay("email");
  }

  function hideAuthOverlay() {
    const overlay = document.getElementById("auth-overlay");
    if (!overlay) return;
    overlay.hidden = true;
    overlay.setAttribute("hidden", "");
  }

  function setAuthError(msg) {
    const err = document.getElementById("auth-error");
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
    const honeyEl = document.getElementById("auth-honey");
    const honey = honeyEl instanceof HTMLInputElement ? honeyEl.value : "";
    if (honey) return;

    if (authMode === "email") {
      const name = pendingEmailPlayer;
      if (!name) {
        setAuthError("Geen speler geselecteerd. Log opnieuw in.");
        return;
      }
      const emailCheck = validateAuthEmail(document.getElementById("auth-email")?.value);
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
      if (currentPlayer && currentPlayer !== name) saveProgress();
      applyPlayerSession(name);
      hideAuthOverlay();
      return;
    }

    let name = normalizeName(document.getElementById("auth-name")?.value);
    const password = String(document.getElementById("auth-pass")?.value || "");
    const emailRaw = document.getElementById("auth-email")?.value;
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
        if (currentPlayer && currentPlayer !== name) saveProgress();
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
    }

    if (currentPlayer && currentPlayer !== name) {
      saveProgress();
    }
    applyPlayerSession(name);
    hideAuthOverlay();
  }

  function requirePlayer() {
    if (currentPlayer) return true;
    showAuthOverlay("boot");
    return false;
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

  function resolveStartLen(optSecret) {
    if (mode === "duo") {
      // Guest/host: prefer length of the shared secret when present
      if (optSecret && String(optSecret).length) return clampLen(String(optSecret).length);
      return clampLen(duoWordLen);
    }
    if (lengthMode === "auto") return progressiveLen;
    return lengthMode;
  }

  function activeWordLen() {
    return playWordLen;
  }

  function customWordsStorageKey() {
    if (currentPlayer) return `${CUSTOM_WORDS_KEY}:${currentPlayer}`;
    return CUSTOM_WORDS_KEY;
  }

  function loadAllCustomWords() {
    try {
      const raw = localStorage.getItem(customWordsStorageKey());
      if (!raw) return {};
      const parsed = JSON.parse(raw);
      return parsed && typeof parsed === "object" ? parsed : {};
    } catch {
      return {};
    }
  }

  function saveAllCustomWords(store) {
    try {
      localStorage.setItem(customWordsStorageKey(), JSON.stringify(store));
    } catch {
      /* ignore */
    }
  }

  function normalizeWordList(words, len) {
    const n = Number(len);
    const seen = new Set();
    const out = [];
    if (!Array.isArray(words)) return out;
    for (const item of words) {
      const w = normalizeWord(String(item || ""), n);
      if (w.length !== n) continue;
      if (seen.has(w)) continue;
      seen.add(w);
      out.push(w);
    }
    return out;
  }

  function mergeWordLists(...lists) {
    const seen = new Set();
    const out = [];
    for (const list of lists) {
      if (!Array.isArray(list)) continue;
      for (const item of list) {
        const w = String(item || "").toUpperCase();
        if (!w || seen.has(w)) continue;
        seen.add(w);
        out.push(w);
      }
    }
    return out;
  }

  function sanitizeLenWordMap(raw) {
    const out = emptySharedWords();
    const src = raw && typeof raw === "object" ? raw : {};
    for (const n of WORD_LENS) {
      const key = String(n);
      out[key] = normalizeWordList(src[key], n);
    }
    return out;
  }

  function sanitizeSharedWords(raw) {
    const src =
      raw && typeof raw === "object"
        ? raw.words && typeof raw.words === "object"
          ? raw.words
          : raw
        : {};
    return sanitizeLenWordMap(src);
  }

  function sanitizeRemovedWords(raw) {
    if (raw && typeof raw === "object" && raw.removed && typeof raw.removed === "object") {
      return sanitizeLenWordMap(raw.removed);
    }
    return sanitizeLenWordMap(raw);
  }

  function loadLocalSharedBundle() {
    try {
      const raw = localStorage.getItem(LOCAL_SHARED_WORDS_KEY);
      if (!raw) {
        return { words: emptySharedWords(), removed: emptySharedWords() };
      }
      const json = JSON.parse(raw);
      return {
        words: sanitizeSharedWords(json),
        removed: sanitizeRemovedWords(json),
      };
    } catch {
      return { words: emptySharedWords(), removed: emptySharedWords() };
    }
  }

  function loadLocalSharedWords() {
    return loadLocalSharedBundle().words;
  }

  function saveLocalSharedWords(words, removed) {
    try {
      localStorage.setItem(
        LOCAL_SHARED_WORDS_KEY,
        JSON.stringify({
          v: 1,
          words,
          removed: removed || removedWordsByLen,
          updatedAt: sharedWordsUpdatedAt || null,
        })
      );
    } catch {
      /* ignore */
    }
  }

  function mergeSharedWordMaps(a, b) {
    const out = emptySharedWords();
    for (const n of WORD_LENS) {
      const key = String(n);
      out[key] = mergeWordLists(a[key] || [], b[key] || []);
    }
    return out;
  }

  function dropWordFromLenMap(map, word, len) {
    const out = emptySharedWords();
    const n = clampLen(len);
    for (const L of WORD_LENS) {
      const key = String(L);
      out[key] =
        L === n
          ? (map[key] || []).filter((w) => w !== word)
          : normalizeWordList(map[key] || [], L);
    }
    return out;
  }

  async function fetchRemoteSharedWords() {
    const bust = `${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
    const res = await fetch(`${WORDS_BIN_URL}?_=${bust}`, {
      cache: "no-store",
      headers: { Accept: "application/json" },
    });
    if (!res.ok) throw new Error(`GET words ${res.status}`);
    const json = await res.json();
    if (json && typeof json.updatedAt === "string") {
      sharedWordsUpdatedAt = json.updatedAt;
    }
    return {
      words: sanitizeSharedWords(json),
      removed: sanitizeRemovedWords(json),
      updatedAt: sharedWordsUpdatedAt,
    };
  }

  async function putRemoteSharedWords(words, removed) {
    const body = JSON.stringify({
      v: 1,
      game: "woordpuzzels-words",
      words,
      removed: removed || removedWordsByLen,
      updatedAt: new Date().toISOString(),
    });
    const res = await fetch(WORDS_BIN_URL, {
      method: "PUT",
      cache: "no-store",
      headers: {
        "Content-Type": "application/json",
        "X-Bin-Key": WORDS_BIN_KEY,
      },
      body,
    });
    if (!res.ok) throw new Error(`PUT words ${res.status}`);
    sharedWordsUpdatedAt = JSON.parse(body).updatedAt;
  }

  async function refreshSharedWords({ silent } = { silent: false }) {
    const local = loadLocalSharedBundle();
    sharedWordsByLen = local.words;
    removedWordsByLen = local.removed;
    try {
      const remote = await fetchRemoteSharedWords();
      sharedWordsByLen = mergeSharedWordMaps(remote.words, local.words);
      removedWordsByLen = mergeSharedWordMaps(remote.removed, local.removed);
      saveLocalSharedWords(sharedWordsByLen, removedWordsByLen);
      const age = remote.updatedAt
        ? Date.now() - Date.parse(remote.updatedAt)
        : Number.POSITIVE_INFINITY;
      if (!Number.isFinite(age) || age >= KEEP_ALIVE_MS) {
        try {
          await putRemoteSharedWords(sharedWordsByLen, removedWordsByLen);
        } catch {
          /* keepalive mag falen */
        }
      }
      sharedWordsRemoteOk = true;
    } catch (err) {
      sharedWordsRemoteOk = false;
      sharedWordsByLen = local.words;
      removedWordsByLen = local.removed;
      if (!silent) console.warn("shared words remote", err);
    }
    return sharedWordsByLen;
  }

  function loadCustomWords(len) {
    const store = loadAllCustomWords();
    const key = String(len);
    if (!Object.prototype.hasOwnProperty.call(store, key)) return null;
    const list = normalizeWordList(store[key], len);
    return list.length ? list : null;
  }

  function saveCustomWords(len, words) {
    const store = loadAllCustomWords();
    store[String(len)] = normalizeWordList(words, len);
    saveAllCustomWords(store);
  }

  function defaultWordList(len) {
    const n = len || activeWordLen();
    const map = window.NL_WORDS;
    if (map && Array.isArray(map[n]) && map[n].length) return map[n];
    if (n === 5 && Array.isArray(window.NL5_WORDS)) return window.NL5_WORDS;
    return [];
  }

  function sharedWordList(len) {
    const n = clampLen(len || activeWordLen());
    return normalizeWordList(sharedWordsByLen[String(n)] || [], n);
  }

  function removedWordList(len) {
    const n = clampLen(len || activeWordLen());
    return normalizeWordList(removedWordsByLen[String(n)] || [], n);
  }

  function withoutRemovedWords(list, len) {
    const rem = removedWordList(len);
    if (!rem.length) return list;
    const ban = new Set(rem);
    return list.filter((w) => !ban.has(w));
  }

  function wordList(len) {
    const n = len || activeWordLen();
    const custom = loadCustomWords(n);
    const base = custom && custom.length ? custom : defaultWordList(n);
    return withoutRemovedWords(mergeWordLists(base, sharedWordList(n)), n);
  }

  function allKnownWordsForLen(len) {
    const n = clampLen(len);
    return new Set(
      withoutRemovedWords(
        mergeWordLists(defaultWordList(n), sharedWordList(n), loadCustomWords(n) || []),
        n
      )
    );
  }

  /**
   * Verwijderd uit de gedeelde lijst — uitzondering: lopend doelwoord blijft speelbaar.
   */
  function isRemovedWord(word) {
    const w = normalizeWord(word, String(word || "").length);
    if (!w) return false;
    if (secret && w === secret) return false;
    return removedWordList(w.length).includes(w);
  }

  function editorSourceWords(len) {
    return wordList(len)
      .slice()
      .sort((a, b) => a.localeCompare(b, "nl"));
  }

  async function sha256Hex(text) {
    const data = new TextEncoder().encode(String(text || ""));
    const digest = await crypto.subtle.digest("SHA-256", data);
    return Array.from(new Uint8Array(digest))
      .map((b) => b.toString(16).padStart(2, "0"))
      .join("");
  }

  function setAddWordStatus(msg, isError) {
    if (!els.addWordStatus) return;
    els.addWordStatus.textContent = msg || "";
    els.addWordStatus.classList.toggle("is-error", !!isError);
  }

  function openAddWordOverlay() {
    if (!requirePlayer()) return;
    setAddWordStatus("");
    if (els.addWordInput) els.addWordInput.value = "";
    if (els.addWordPass) els.addWordPass.value = "";
    if (els.screenAddWord) {
      els.screenAddWord.hidden = false;
      els.screenAddWord.removeAttribute("hidden");
    }
    els.addWordInput?.focus();
  }

  function closeAddWordOverlay() {
    if (!els.screenAddWord) return;
    els.screenAddWord.hidden = true;
    els.screenAddWord.setAttribute("hidden", "");
    setAddWordStatus("");
    if (els.addWordPass) els.addWordPass.value = "";
  }

  /**
   * Valideert en voegt een gedeeld woord toe (wachtwoord via SHA-256, geen plaintext in opslag).
   * Stond het woord op de verwijderd-lijst, dan maakt toevoegen dat ongedaan.
   * @param {string} rawWord
   * @param {string} password
   */
  async function addSharedWord(rawWord, password) {
    const normalized = normalizeWord(rawWord, MAX_LEN);
    if (!normalized || !/^[A-Z]+$/.test(normalized)) {
      return { ok: false, error: "Alleen letters zijn toegestaan." };
    }
    if (normalized.length < MIN_LEN || normalized.length > MAX_LEN) {
      return {
        ok: false,
        error: `Woordlengte moet tussen ${MIN_LEN} en ${MAX_LEN} letters liggen.`,
      };
    }
    const n = normalized.length;
    const wasRemoved = removedWordList(n).includes(normalized);
    if (allKnownWordsForLen(n).has(normalized)) {
      return { ok: false, error: "Dit woord staat al in de lijst." };
    }
    const hash = await sha256Hex(password);
    if (hash !== ADD_WORD_PASS_HASH) {
      return {
        ok: false,
        error:
          "Verkeerd wachtwoord. Niets opgeslagen. (Client-side check — geen echte beveiliging.)",
      };
    }

    const localBundle = loadLocalSharedBundle();
    const inBuiltin =
      defaultWordList(n).includes(normalized) ||
      (loadCustomWords(n) || []).includes(normalized);
    const needSharedAdd = !inBuiltin;

    let nextLocalWords = localBundle.words;
    if (needSharedAdd) {
      nextLocalWords = mergeSharedWordMaps(localBundle.words, {
        ...emptySharedWords(),
        [String(n)]: [normalized],
      });
    }
    const nextLocalRemoved = dropWordFromLenMap(
      localBundle.removed,
      normalized,
      n
    );
    sharedWordsByLen = nextLocalWords;
    removedWordsByLen = nextLocalRemoved;
    saveLocalSharedWords(sharedWordsByLen, removedWordsByLen);

    try {
      for (let attempt = 0; attempt < 3; attempt++) {
        const remote = await fetchRemoteSharedWords();
        let nextWords = remote.words;
        if (needSharedAdd) {
          nextWords = mergeSharedWordMaps(remote.words, {
            ...emptySharedWords(),
            [String(n)]: [normalized],
          });
        }
        const nextRemoved = dropWordFromLenMap(remote.removed, normalized, n);
        await putRemoteSharedWords(nextWords, nextRemoved);
        sharedWordsByLen = mergeSharedWordMaps(nextWords, nextLocalWords);
        removedWordsByLen = mergeSharedWordMaps(nextRemoved, nextLocalRemoved);
        // Zeker wissen lokaal ook na merge (remote kon het woord nog hebben)
        removedWordsByLen = dropWordFromLenMap(removedWordsByLen, normalized, n);
        saveLocalSharedWords(sharedWordsByLen, removedWordsByLen);
        sharedWordsRemoteOk = true;
        break;
      }
    } catch {
      sharedWordsRemoteOk = false;
      return {
        ok: true,
        word: normalized,
        remote: false,
        restored: wasRemoved,
        message: wasRemoved
          ? "Verwijdering lokaal ongedaan gemaakt — online opslag niet bereikbaar."
          : "Woord lokaal bewaard — online opslag niet bereikbaar; later synct het mee.",
      };
    }
    return {
      ok: true,
      word: normalized,
      remote: true,
      restored: wasRemoved,
      message: wasRemoved
        ? `Teruggezet: ${normalized} (${n} letters) — weer beschikbaar voor alle spelers.`
        : `Toegevoegd: ${normalized} (${n} letters) — beschikbaar voor alle spelers.`,
    };
  }

  /**
   * Verwijdert een woord uit de effectieve lijst (wachtwoord via SHA-256).
   * Ingebouwde woorden via gedeelde removed-lijst; toegevoegde ook uit words.
   * @param {string} rawWord
   * @param {string} password
   */
  async function removeSharedWord(rawWord, password) {
    const normalized = normalizeWord(rawWord, MAX_LEN);
    if (!normalized || !/^[A-Z]+$/.test(normalized)) {
      return { ok: false, error: "Alleen letters zijn toegestaan." };
    }
    if (normalized.length < MIN_LEN || normalized.length > MAX_LEN) {
      return {
        ok: false,
        error: `Woordlengte moet tussen ${MIN_LEN} en ${MAX_LEN} letters liggen.`,
      };
    }
    const n = normalized.length;
    if (!allKnownWordsForLen(n).has(normalized)) {
      return { ok: false, error: "Dit woord staat niet in de lijst." };
    }
    const hash = await sha256Hex(password);
    if (hash !== ADD_WORD_PASS_HASH) {
      return {
        ok: false,
        error:
          "Verkeerd wachtwoord. Niets verwijderd. (Client-side check — geen echte beveiliging.)",
      };
    }

    const localBundle = loadLocalSharedBundle();
    const nextLocalWords = dropWordFromLenMap(localBundle.words, normalized, n);
    const nextLocalRemoved = mergeSharedWordMaps(localBundle.removed, {
      ...emptySharedWords(),
      [String(n)]: [normalized],
    });
    sharedWordsByLen = nextLocalWords;
    removedWordsByLen = nextLocalRemoved;
    saveLocalSharedWords(sharedWordsByLen, removedWordsByLen);

    try {
      for (let attempt = 0; attempt < 3; attempt++) {
        const remote = await fetchRemoteSharedWords();
        const nextWords = dropWordFromLenMap(remote.words, normalized, n);
        const nextRemoved = mergeSharedWordMaps(remote.removed, {
          ...emptySharedWords(),
          [String(n)]: [normalized],
        });
        await putRemoteSharedWords(nextWords, nextRemoved);
        sharedWordsByLen = mergeSharedWordMaps(nextWords, nextLocalWords);
        // Na merge opnieuw droppen zodat remote-copy het woord niet terugbrengt
        sharedWordsByLen = dropWordFromLenMap(sharedWordsByLen, normalized, n);
        removedWordsByLen = mergeSharedWordMaps(nextRemoved, nextLocalRemoved);
        saveLocalSharedWords(sharedWordsByLen, removedWordsByLen);
        sharedWordsRemoteOk = true;
        break;
      }
    } catch {
      sharedWordsRemoteOk = false;
      return {
        ok: true,
        word: normalized,
        remote: false,
        message:
          "Woord lokaal verwijderd — online opslag niet bereikbaar; later synct het mee.",
      };
    }
    return {
      ok: true,
      word: normalized,
      remote: true,
      message: `Verwijderd: ${normalized} (${n} letters) — geldt voor alle spelers.`,
    };
  }

  function setRemoveWordStatus(msg, isError) {
    if (!els.removeWordStatus) return;
    els.removeWordStatus.textContent = msg || "";
    els.removeWordStatus.classList.toggle("is-error", !!isError);
  }

  function renderRemoveWordLenChips() {
    const chips = els.removeWordLenChips;
    if (!chips) return;
    chips.innerHTML = "";
    for (const n of WORD_LENS) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className =
        "length-chip" + (n === removeWordLen ? " is-selected" : "");
      btn.dataset.length = String(n);
      btn.setAttribute("aria-pressed", n === removeWordLen ? "true" : "false");
      btn.textContent = String(n);
      btn.addEventListener("click", () => {
        removeWordLen = n;
        removeWordSelected = null;
        renderRemoveWordLenChips();
        renderRemoveWordChoices();
        setRemoveWordStatus("");
      });
      chips.appendChild(btn);
    }
  }

  function renderRemoveWordChoices() {
    const list = els.removeWordList;
    if (!list) return;
    const q = String(els.removeWordSearch?.value || "")
      .toUpperCase()
      .replace(/[^A-Z]/g, "");
    const words = wordList(removeWordLen)
      .slice()
      .sort((a, b) => a.localeCompare(b, "nl"))
      .filter((w) => !q || w.includes(q));
    list.innerHTML = "";
    if (!words.length) {
      const empty = document.createElement("p");
      empty.className = "field-note";
      empty.textContent = q
        ? "Geen woorden matchen de zoekterm."
        : "Geen woorden voor deze lengte.";
      list.appendChild(empty);
      return;
    }
    const frag = document.createDocumentFragment();
    for (const w of words.slice(0, 200)) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className =
        "word-chip" + (removeWordSelected === w ? " is-selected" : "");
      btn.textContent = w;
      btn.dataset.word = w;
      btn.setAttribute("aria-pressed", removeWordSelected === w ? "true" : "false");
      frag.appendChild(btn);
    }
    list.appendChild(frag);
    if (words.length > 200) {
      const more = document.createElement("p");
      more.className = "field-note";
      more.textContent = `Eerste 200 van ${words.length} — verfijn de zoekterm.`;
      list.appendChild(more);
    }
  }

  function openRemoveWordOverlay() {
    if (!requirePlayer()) return;
    removeWordLen = clampLen(playWordLen || 5);
    removeWordSelected = null;
    setRemoveWordStatus("");
    if (els.removeWordSearch) els.removeWordSearch.value = "";
    if (els.removeWordPass) els.removeWordPass.value = "";
    renderRemoveWordLenChips();
    renderRemoveWordChoices();
    if (els.screenRemoveWord) {
      els.screenRemoveWord.hidden = false;
      els.screenRemoveWord.removeAttribute("hidden");
    }
    els.removeWordSearch?.focus();
  }

  function closeRemoveWordOverlay() {
    if (!els.screenRemoveWord) return;
    els.screenRemoveWord.hidden = true;
    els.screenRemoveWord.setAttribute("hidden", "");
    setRemoveWordStatus("");
    if (els.removeWordPass) els.removeWordPass.value = "";
    removeWordSelected = null;
  }

  async function saveRemoveWordFromUi() {
    if (!removeWordSelected) {
      setRemoveWordStatus("Kies eerst een woord uit de lijst.", true);
      return { ok: false };
    }
    const pass = els.removeWordPass?.value || "";
    if (
      !window.confirm(
        `Woord “${removeWordSelected}” verwijderen voor alle spelers?`
      )
    ) {
      setRemoveWordStatus("Verwijderen geannuleerd.");
      return { ok: false, cancelled: true };
    }
    setRemoveWordStatus("Bezig met verwijderen…");
    const result = await removeSharedWord(removeWordSelected, pass);
    if (!result.ok) {
      setRemoveWordStatus(result.error || "Verwijderen mislukt.", true);
      return result;
    }
    if (els.removeWordPass) els.removeWordPass.value = "";
    removeWordSelected = null;
    renderRemoveWordChoices();
    setRemoveWordStatus(result.message || "Verwijderd.");
    setWordlistBanner(result.message || `Verwijderd: ${result.word}`);
    return result;
  }

  async function saveAddWordFromUi() {
    const word = els.addWordInput?.value || "";
    const pass = els.addWordPass?.value || "";
    setAddWordStatus("Bezig met opslaan…");
    const result = await addSharedWord(word, pass);
    if (!result.ok) {
      setAddWordStatus(result.error || "Opslaan mislukt.", true);
      return result;
    }
    if (els.addWordPass) els.addWordPass.value = "";
    if (els.addWordInput) els.addWordInput.value = "";
    setAddWordStatus(result.message || "Opgeslagen.");
    setWordlistBanner(result.message || `Toegevoegd: ${result.word}`);
    return result;
  }

  function syncWordlistButton() {
    if (!els.btnWordlist) return;
    els.btnWordlist.classList.toggle("is-active", wordlistEditMode);
    els.btnWordlist.setAttribute("aria-pressed", wordlistEditMode ? "true" : "false");
  }

  function setWordlistStatus(msg, isError) {
    if (!els.wordlistStatus) return;
    els.wordlistStatus.textContent = msg || "";
    els.wordlistStatus.classList.toggle("is-error", !!isError);
  }

  function setWordlistBanner(msg, isError) {
    if (!els.wordlistBanner) return;
    if (!msg) {
      els.wordlistBanner.textContent = "";
      els.wordlistBanner.hidden = true;
      els.wordlistBanner.setAttribute("hidden", "");
      els.wordlistBanner.classList.remove("is-error");
      return;
    }
    els.wordlistBanner.textContent = msg;
    els.wordlistBanner.classList.toggle("is-error", !!isError);
    els.wordlistBanner.hidden = false;
    els.wordlistBanner.removeAttribute("hidden");
  }

  function closeWordlistOverlay() {
    if (!els.screenWordlist) return;
    els.screenWordlist.hidden = true;
    els.screenWordlist.setAttribute("hidden", "");
    wordlistEditLen = null;
    wordlistExcluded = new Set();
    if (els.wordlistGrid) els.wordlistGrid.innerHTML = "";
    setWordlistStatus("");
  }

  function openWordlistEditor(len) {
    const n = clampLen(len);
    wordlistEditLen = n;
    wordlistExcluded = new Set();
    setWordlistBanner("");
    if (els.wordlistTitle) {
      els.wordlistTitle.textContent = `Woordenlijst — ${n} letters`;
    }
    setWordlistStatus("");
    const words = editorSourceWords(n);
    const grid = els.wordlistGrid;
    if (grid) {
      grid.innerHTML = "";
      const frag = document.createDocumentFragment();
      for (const w of words) {
        const btn = document.createElement("button");
        btn.type = "button";
        btn.className = "word-chip";
        btn.textContent = w;
        btn.dataset.word = w;
        btn.setAttribute("role", "listitem");
        frag.appendChild(btn);
      }
      grid.appendChild(frag);
    }
    if (els.screenWordlist) {
      els.screenWordlist.hidden = false;
      els.screenWordlist.removeAttribute("hidden");
    }
  }

  function toggleWordlistEditMode() {
    if (!requirePlayer()) return;
    wordlistEditMode = !wordlistEditMode;
    syncWordlistButton();
    if (!wordlistEditMode) {
      closeWordlistOverlay();
      setWordlistBanner("");
    } else {
      setWordlistStatus("");
      setWordlistBanner("Kies 2–8 letters om de woordenlijst te bewerken");
    }
  }

  function saveWordlistEditor() {
    if (wordlistEditLen == null) return;
    const n = wordlistEditLen;
    const kept = [];
    const chips = els.wordlistGrid
      ? els.wordlistGrid.querySelectorAll(".word-chip")
      : [];
    chips.forEach((chip) => {
      if (!(chip instanceof HTMLElement)) return;
      if (chip.classList.contains("is-excluded")) return;
      const w = (chip.dataset.word || chip.textContent || "").trim().toUpperCase();
      if (w.length === n) kept.push(w);
    });
    const unique = normalizeWordList(kept, n);
    if (!unique.length) {
      setWordlistStatus("Houd minstens 1 woord over", true);
      return;
    }
    saveCustomWords(n, unique);
    closeWordlistOverlay();
    // Prefer: leave Woordenlijst active until toggled off
    wordlistEditMode = true;
    syncWordlistButton();
    setWordlistBanner(`Opgeslagen: ${unique.length} woorden van ${n} letters`);
  }

  function wordSet(len) {
    const n = len || activeWordLen();
    if (window.NL_WORD_SETS && window.NL_WORD_SETS[n] instanceof Set) {
      return window.NL_WORD_SETS[n];
    }
    const guesses = window.NL_GUESSES && window.NL_GUESSES[n];
    if (Array.isArray(guesses)) return new Set(guesses);
    if (n === 5 && window.NL5_WORD_SET instanceof Set) return window.NL5_WORD_SET;
    return new Set(wordList(n));
  }

  function pickSecret(len) {
    const list = wordList(len);
    if (!list.length) {
      const fallbacks = {
        2: "IK",
        3: "ZON",
        4: "HUIS",
        5: "WOORD",
        6: "SPELEN",
        7: "SCHRIJF",
        8: "SCHRIJFT",
      };
      return fallbacks[len] || "WOORD";
    }
    return list[Math.floor(Math.random() * list.length)];
  }

  function normalizeWord(s, len) {
    const n = len || activeWordLen();
    return String(s || "")
      .toUpperCase()
      .normalize("NFC")
      .replace(/Ĳ/g, "IJ")
      .normalize("NFD")
      .replace(/[\u0300-\u036f]/g, "")
      .replace(/[^A-Z]/g, "")
      .slice(0, n);
  }

  /**
   * Lingo / Wordle-style feedback: green / yellow / gray
   * @param {string} guess
   * @param {string} target
   * @returns {("correct"|"present"|"absent")[]}
   */
  function scoreGuess(guess, target) {
    const len = target.length;
    const g = guess.split("");
    const t = target.split("");
    const result = Array(len).fill("absent");
    const remain = {};

    for (let i = 0; i < len; i++) {
      if (g[i] === t[i]) {
        result[i] = "correct";
      } else {
        remain[t[i]] = (remain[t[i]] || 0) + 1;
      }
    }
    for (let i = 0; i < len; i++) {
      if (result[i] === "correct") continue;
      if (remain[g[i]] > 0) {
        result[i] = "present";
        remain[g[i]]--;
      }
    }
    return result;
  }

  function pointsForWin(len, attemptsUsed) {
    return len * 10 + (maxTries - attemptsUsed) * 5;
  }

  function setStatus(msg) {
    if (els.playStatus) els.playStatus.textContent = msg || "";
  }

  function updateHud() {
    const len = activeWordLen();
    if (els.hudPlayer) els.hudPlayer.textContent = currentPlayer || "—";
    if (els.hudScore) els.hudScore.textContent = String(getScore());
    if (els.hudLength) els.hudLength.textContent = String(len);
    if (els.hudLengthMode) els.hudLengthMode.textContent = lengthModeLabel();
    if (els.hudTry) els.hudTry.textContent = `${Math.min(row + 1, maxTries)}/${maxTries}`;
    updateDuoTurnHud();
  }

  function buildGrid() {
    if (!els.grid) return;
    const len = activeWordLen();
    els.grid.style.setProperty("--rows", String(maxTries));
    els.grid.style.setProperty("--cols", String(len));
    els.grid.innerHTML = "";
    board = [];
    for (let r = 0; r < maxTries; r++) {
      const rowEl = document.createElement("div");
      rowEl.className = "lingo-row";
      rowEl.style.setProperty("--cols", String(len));
      rowEl.setAttribute("role", "row");
      const cells = [];
      for (let c = 0; c < len; c++) {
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

  function paintCell(r, c, letter, state, lockedCell) {
    const cell = board[r] && board[r][c];
    if (!cell) return;
    cell.textContent = letter || "";
    cell.classList.remove("filled", "correct", "present", "absent", "locked");
    if (letter) cell.classList.add("filled");
    if (state) cell.classList.add(state);
    if (lockedCell) cell.classList.add("locked");
  }

  /** Empty slots stored as space so currentGuess stays length = len */
  function guessChars() {
    const len = activeWordLen();
    const padded = (currentGuess + " ".repeat(len)).slice(0, len);
    return padded.split("").map((ch) => (ch === " " ? "" : ch));
  }

  function setGuessFromChars(chars) {
    const len = activeWordLen();
    const out = [];
    for (let i = 0; i < len; i++) {
      out.push(chars[i] || " ");
    }
    currentGuess = out.join("");
  }

  function setGuessChar(index, ch) {
    const chars = guessChars();
    chars[index] = ch || "";
    setGuessFromChars(chars);
  }

  function seedRowFromKnown() {
    const len = activeWordLen();
    const chars = Array(len).fill("");
    let firstEmpty = -1;
    for (let i = 0; i < len; i++) {
      if (knownLetters[i]) {
        chars[i] = knownLetters[i];
      } else if (firstEmpty < 0) {
        firstEmpty = i;
      }
    }
    setGuessFromChars(chars);
    col = firstEmpty < 0 ? len : firstEmpty;
    syncCurrentRow();
  }

  function syncCurrentRow() {
    const len = activeWordLen();
    const chars = guessChars();
    for (let c = 0; c < len; c++) {
      if (knownLetters[c]) {
        paintCell(row, c, knownLetters[c], "correct", true);
      } else {
        paintCell(row, c, chars[c] || "", null, false);
      }
    }
  }

  function upgradeKey(letter, state) {
    const rank = { absent: 1, present: 2, correct: 3 };
    const prev = keyState[letter];
    if (!prev || rank[state] > rank[prev]) keyState[letter] = state;
  }

  /**
   * @param {string} [optSecret]
   * @param {{ endsAt?: number }} [clockOpts] shared absolute deadline from peer/start packet
   */
  function startRound(optSecret, clockOpts) {
    clearBannedClearTimer();
    playWordLen = resolveStartLen(optSecret);
    secret = optSecret || pickSecret(playWordLen);
    if (secret && secret.length) playWordLen = secret.length;
    const len = playWordLen;
    row = 0;
    col = 0;
    currentGuess = "";
    knownLetters = Array(len).fill(null);
    keyState = {};
    finished = false;
    roundStartMs = performance.now();
    if (mode === "duo") {
      applyDuoTurnLock();
      const sharedEnds =
        clockOpts && typeof clockOpts.endsAt === "number" ? clockOpts.endsAt : 0;
      if (sharedEnds > Date.now()) {
        // endsAt already travels inside start/new-round — do NOT also blast
        // turn-clock here (it raced ahead of start and left the joiner without
        // a word while "connected").
        startDuoTurnTimer({
          endsAt: sharedEnds,
          forceReset: false,
          broadcast: false,
        });
      } else {
        // Starter owns the clock and broadcasts turn-clock
        startDuoTurnTimer({ forceReset: true, broadcast: isMyTurn() });
      }
    } else {
      locked = false;
    }
    buildGrid();
    refreshKeyboardColors();
    seedRowFromKnown();
    updateHud();
    if (els.btnPlayNext) {
      els.btnPlayNext.hidden = true;
      els.btnPlayNext.setAttribute("hidden", "");
    }
    hideResult();
    clearWaitingForWinnerRound();
    if (mode === "duo") {
      lastSentGuess = null;
      lastGuessResendAt = 0;
      appliedGuessKeys = new Set();
      setStatus(duoTurnStatus());
    } else {
      setStatus(`Typ een Nederlands woord van ${len} letters`);
    }
    flushPendingRemoteGuesses();
  }

  /**
   * Show the answer in a fixed-size block under the title (same size for 2–8 letters).
   * @param {string} [word]
   */
  function setResultWord(word) {
    if (!els.resultWord) return;
    const w = String(word || "").trim().toUpperCase();
    if (!w) {
      els.resultWord.textContent = "";
      els.resultWord.hidden = true;
      els.resultWord.setAttribute("hidden", "");
      return;
    }
    els.resultWord.textContent = w;
    els.resultWord.hidden = false;
    els.resultWord.removeAttribute("hidden");
  }

  /**
   * @param {boolean} won
   * @param {number} [earnedPoints]
   * @param {{ title?: string, detail?: string, word?: string }} [opts]
   */
  function showResult(won, earnedPoints, opts) {
    finished = true;
    locked = true;
    clearDuoTurnTimer();
    clearTurnSyncTimer();
    if (!els.resultOverlay) return;
    const custom = opts && typeof opts === "object" ? opts : null;
    const answer =
      (custom && custom.word) ||
      secret ||
      "";
    setResultWord(answer);
    const rankEl = document.getElementById("result-rank");
    if (rankEl && !won) {
      rankEl.hidden = true;
      rankEl.setAttribute("hidden", "");
      rankEl.textContent = "";
    }

    if (custom && (custom.title || custom.detail)) {
      els.resultTitle.textContent = custom.title || (won ? "Gewonnen!" : "Verloren");
      els.resultDetail.textContent = custom.detail || "";
    } else if (won) {
      els.resultTitle.textContent = "Gewonnen!";
      const pts = earnedPoints || 0;
      const nextLen = activeWordLen();
      const nextHint =
        mode === "solo"
          ? lengthMode === "auto"
            ? nextLen >= MAX_LEN
              ? " Je blijft op 8 letters."
              : ` Volgende ronde: ${nextLen} letters.`
            : ` Je blijft op ${nextLen} letters.`
          : "";
      els.resultDetail.textContent = `Opgelost in ${row + 1} ${
        row === 0 ? "poging" : "pogingen"
      }. +${pts} punten.${nextHint}`;
    } else {
      els.resultTitle.textContent = "Helaas…";
      const retryHint =
        mode === "solo" ? ` Probeer opnieuw met ${activeWordLen()} letters.` : "";
      els.resultDetail.textContent = `Volgende keer beter!${retryHint}`;
    }
    els.resultOverlay.hidden = false;
    els.resultOverlay.removeAttribute("hidden");
    if (els.btnPlayNext) {
      els.btnPlayNext.hidden = false;
      els.btnPlayNext.removeAttribute("hidden");
    }
    updateHud();
    updatePlayerBadges();
  }

  function hideResult() {
    if (!els.resultOverlay) return;
    els.resultOverlay.hidden = true;
    els.resultOverlay.setAttribute("hidden", "");
    setResultWord("");
  }

  function onWin() {
    const attemptsUsed = row + 1;
    const len = secret.length;
    const pts = pointsForWin(len, attemptsUsed);
    const elapsedMs = getRoundElapsedMs();
    top10LenKey = String(len);
    if (currentPlayer) {
      submitTopScore(len, currentPlayer, elapsedMs, attemptsUsed).catch(() => {});
    }
    if (mode === "solo") {
      addScore(pts);
      if (lengthMode === "auto") {
        progressiveLen = Math.min(MAX_LEN, progressiveLen + 1);
      }
      saveProgress();
      showResult(true, pts, {
        title: "Gewonnen!",
        detail: `Opgelost in ${formatPlayTime(elapsedMs)} (${attemptsUsed} ${
          attemptsUsed === 1 ? "poging" : "pogingen"
        }). +${pts} punten. Top 10: eerst beurten, dan tijd.`,
        word: secret,
      });
    } else if (mode === "duo") {
      finishDuoRound({ winnerRole: myDuoRole() });
      showResult(true, pts, {
        title: "Gewonnen!",
        detail: `Je raadde het in ${attemptsUsed} ${
          attemptsUsed === 1 ? "beurt" : "beurten"
        } (${formatPlayTime(elapsedMs)}).${duoResultHint()}`,
        word: secret,
      });
    }
  }

  /**
   * @param {{ reason?: "opponent" | "exhausted", secretWord?: string }} [opts]
   */
  function onLose(opts) {
    if (mode === "solo") {
      // Score unchanged; stay at same length (progressiveLen unchanged)
      saveProgress();
    }
    if (mode === "duo") {
      const word = (opts && opts.secretWord) || secret;
      if (opts && opts.reason === "opponent") {
        finishDuoRound({ winnerRole: otherDuoRole() });
        showResult(false, 0, {
          title: "Verloren",
          detail: `De tegenstander raadde het woord.${duoResultHint()}`,
          word,
        });
      } else {
        finishDuoRound({ winnerRole: null });
        showResult(false, 0, {
          title: "Verloren",
          detail: `Niemand raadde het woord.${duoResultHint()}`,
          word,
        });
      }
    } else {
      showResult(false, 0);
    }
  }

  /**
   * Namen/afkortingen/Romeinse cijfers blokkeren — maar nooit als het woord
   * in de woordenlijst staat (ingebouwd + custom + door spelers toegevoegd).
   */
  function guessIsBanned(word) {
    const w = normalizeWord(word, String(word || "").length);
    if (!w) return false;
    if (allKnownWordsForLen(w.length).has(w)) return false;
    if (typeof window.isBannedGuess === "function") {
      return window.isBannedGuess(w);
    }
    if (w.length >= 1 && /^[IVXLCDM]+$/.test(w)) return true;
    if (window.NL_BANNED instanceof Set && window.NL_BANNED.has(w)) return true;
    return false;
  }

  function submitGuess() {
    if (submitInFlight) return;
    if (finished) return;
    if (mode === "duo" && !isMyTurn()) {
      setStatus(duoTurnStatus() || "Wacht op de beurt van de ander");
      return;
    }
    if (locked) return;

    const len = activeWordLen();
    if (!secret || secret.length !== len) {
      setStatus("Nog geen woord — even wachten");
      return;
    }

    const chars = guessChars();
    if (chars.some((ch) => !ch)) {
      setStatus(`Vul ${len} letters in`);
      return;
    }
    const guess = chars.join("");

    submitInFlight = true;
    try {
      // Namen/afkortingen/Romeinse: weigeren zonder beurt/poging te verbruiken.
      // Lijstwoorden zijn al goedgekeurd in guessIsBanned().
      if (guessIsBanned(guess)) {
        const msg =
          (typeof window.bannedGuessMessage === "function" &&
            window.bannedGuessMessage()) ||
          "Namen, afkortingen en Romeinse cijfers zijn niet toegestaan";
        setStatus(msg);
        scheduleBannedRowClear();
        return;
      }
      // Gedeeld verwijderde woorden tellen niet als geldige gok (doelwoord van
      // een lopende ronde blijft speelbaar via isRemovedWord-uitzondering).
      if (isRemovedWord(guess)) {
        setStatus("Dit woord is verwijderd uit de lijst");
        scheduleBannedRowClear();
        return;
      }
      clearBannedClearTimer();

      const states = scoreGuess(guess, secret);
      for (let c = 0; c < len; c++) {
        paintCell(row, c, guess[c], states[c], false);
        upgradeKey(guess[c], states[c]);
      }
      refreshKeyboardColors();

      for (let c = 0; c < len; c++) {
        if (states[c] === "correct") knownLetters[c] = guess[c];
      }

      const won =
        secret.length === len &&
        states.length === len &&
        states.length > 0 &&
        states.every((s) => s === "correct");

      const nextTurn = otherDuoRole();
      const turnEndsAt = Date.now() + duoTurnSec() * 1000;
      if (mode === "duo" && duo) {
        const payload = {
          type: "guess",
          guess,
          states,
          row,
          knownLetters: knownLetters.map((ch) => (ch ? String(ch) : null)),
          player: myDuoRole(),
          round,
          wordLen: secret.length,
          nextTurn,
          endsAt: turnEndsAt,
          turnSec: duoTurnSec(),
        };
        lastSentGuess = payload;
        lastGuessResendAt = 0;
        duo.send(payload);
      }

      if (won) {
        clearTurnSyncTimer();
        clearDuoTurnTimer();
        onWin();
        if (mode === "duo" && duo) {
          duo.send({ type: "result", won: true, winner: myDuoRole(), secret });
        }
        return;
      }

      if (row >= maxTries - 1) {
        clearTurnSyncTimer();
        clearDuoTurnTimer();
        onLose({ reason: "exhausted", secretWord: secret });
        if (mode === "duo" && duo) {
          duo.send({ type: "result", won: false, secret });
        }
        return;
      }

      row++;
      seedRowFromKnown();
      if (mode === "duo") {
        // Wrong answer → other player + full timer reset.
        // turn-clock broadcast includes lastGuess + knownLetters so the peer
        // still gets green letters even if the guess packet was dropped.
        passDuoTurn(nextTurn, { reason: "wrong-guess", endsAt: turnEndsAt });
        setStatus(duoTurnStatus());
        sendTurnSync();
      } else {
        updateHud();
        setStatus("");
      }
    } finally {
      submitInFlight = false;
    }
  }

  function rowIsComplete() {
    return guessChars().every((ch) => !!ch);
  }

  function handleKey(key) {
    // Phantom Enter na auto-check eerst consumeren (ook als de ronde al klaar is).
    if (key === "ENTER" && skipNextEnter) {
      skipNextEnter = false;
      return;
    }
    if (finished) return;
    if (mode === "duo" && !isMyTurn()) {
      setStatus(duoTurnStatus() || "Wacht op de beurt van de ander");
      return;
    }
    if (locked) return;
    const len = activeWordLen();
    if (key === "ENTER") {
      submitGuess();
      return;
    }
    if (key === "⌫" || key === "BACKSPACE") {
      skipNextEnter = false;
      clearBannedClearTimer();
      // Remove last typed letter in a non-known position (search left from col-1)
      let i = Math.min(col, len) - 1;
      if (i < 0) i = len - 1;
      for (; i >= 0; i--) {
        if (knownLetters[i]) continue;
        if (guessChars()[i]) {
          setGuessChar(i, "");
          col = i;
          syncCurrentRow();
          break;
        }
      }
      return;
    }
    if (/^[A-Z]$/.test(key)) {
      skipNextEnter = false;
      clearBannedClearTimer();
      // Write into first empty non-known cell at/after col (wrap search)
      let start = col;
      if (start < 0 || start >= len) start = 0;
      for (let offset = 0; offset < len; offset++) {
        const i = (start + offset) % len;
        if (knownLetters[i]) continue;
        if (!guessChars()[i]) {
          setGuessChar(i, key);
          // Move col to next empty non-known after this cell
          let next = i + 1;
          while (next < len && (knownLetters[next] || guessChars()[next])) next++;
          col = next < len ? next : len;
          syncCurrentRow();
          setStatus("");
          // Zodra alle letters vol zijn: automatisch controleren (alsof Enter).
          if (rowIsComplete()) {
            skipNextEnter = true;
            submitGuess();
          }
          return;
        }
      }
    }
  }

  function onPhysicalKey(e) {
    if (!screens.play || !screens.play.classList.contains("active")) return;
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    // Don't steal keys while typing in auth / duo join fields
    const t = e.target;
    if (
      t &&
      (t.tagName === "INPUT" || t.tagName === "TEXTAREA" || /** @type {HTMLElement} */ (t).isContentEditable)
    ) {
      return;
    }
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
    closeAddWordOverlay();
    closeRemoveWordOverlay();
    clearTurnSyncTimer();
    clearStartRequestTimer();
    clearRoundRequestTimer();
    clearRoundResendTimer();
    clearDuoTurnTimer();
    clearWaitingForWinnerRound();
    if (duo) {
      duo.destroy();
      duo = null;
    }
    duoReady = false;
    isHost = false;
    duoTurn = "host";
    duoWordLen = MIN_LEN;
    duoRoundsAtLen = 0;
    duoLastWinner = null;
    clearPendingRemoteGuesses();
    lastSentGuess = null;
    lastRoundPayload = null;
    mode = "solo";
    // Reload solo mode from saved progress
    const progress = loadProgress();
    if (progress) {
      lengthMode = progress.lengthMode;
      progressiveLen = progress.progressiveLen;
      scores = progress.scores;
    }
    syncLengthChips();
    updatePlayerBadges();
    showScreen("start");
  }

  function nextWord() {
    if (mode === "duo" && duo) {
      const starter = duoLastWinner || "host";
      if (myDuoRole() !== starter) {
        // Do not hide into a dead finished board — wait visibly and request resent
        beginWaitingForWinnerRound();
        return;
      }
      clearWaitingForWinnerRound();
      round++;
      const next = pickSecret(duoWordLen);
      duoTurn = starter;
      lastSentGuess = null;
      clearTurnSyncTimer();
      const endsAt = Date.now() + duoTurnSec() * 1000;
      const payload = {
        type: "new-round",
        secret: next,
        round,
        maxTries,
        wordLen: duoWordLen,
        duoTurn: starter,
        duoRoundsAtLen,
        turnSec: settings.duoTurnSec,
        starter,
        endsAt,
      };
      burstSendRoundPayload(payload);
      startRound(next, { endsAt });
      locked = true;
      clearRoundResendTimer();
      window.setTimeout(() => {
        if (mode !== "duo" || finished) return;
        applyDuoTurnLock();
      }, 350);
    } else {
      round++;
      startRound();
    }
  }

  /**
   * Repair board from a peer turn-clock / guess bundle so correct letters
   * still appear if the original guess packet was lost or delayed.
   * @param {object} data
   */
  function applyPeerBoardRepair(data) {
    if (!data || mode !== "duo" || finished) return;
    if (data.round != null && !sameRound(data.round, round)) return;
    const len = (secret && secret.length) || data.wordLen || activeWordLen();
    if (!len) return;

    const repair = data.lastGuess;
    if (
      repair &&
      typeof repair.guess === "string" &&
      typeof repair.row === "number"
    ) {
      const key = `${round}:${repair.row}:${repair.player || ""}:${repair.guess}`;
      if (!appliedGuessKeys.has(key)) {
        appliedGuessKeys.add(key);
        const states = Array.isArray(repair.states) ? repair.states : [];
        for (let c = 0; c < len; c++) {
          const letter = repair.guess[c] || "";
          const state = states[c] || null;
          paintCell(repair.row, c, letter, state, false);
          if (letter && state) upgradeKey(letter, state);
        }
        refreshKeyboardColors();
        for (let c = 0; c < len; c++) {
          if (states[c] === "correct" && repair.guess[c]) {
            knownLetters[c] = repair.guess[c];
          }
        }
        if (row <= repair.row) row = repair.row + 1;
      }
    }

    if (Array.isArray(data.knownLetters) && data.knownLetters.length === len) {
      knownLetters = data.knownLetters.map((ch) => (ch ? String(ch) : null));
    }

    if (typeof data.row === "number" && data.row > row && data.row < maxTries) {
      row = data.row;
    }

    if (!finished && row < maxTries) {
      seedRowFromKnown();
    }
  }

  function applyRemoteGuess(data) {
    if (finished) {
      if (data.round != null && !sameRound(data.round, round)) {
        if (Number(data.round) > Number(round)) {
          queuePendingRemoteGuess(data);
        }
        // data.round < round → ignore stale
        return;
      }
      queuePendingRemoteGuess(data);
      return;
    }
    if (data.round != null && !sameRound(data.round, round)) {
      if (Number(data.round) > Number(round)) {
        queuePendingRemoteGuess(data);
      }
      // data.round < round → ignore stale
      return;
    }

    const guess = typeof data.guess === "string" ? data.guess : "";
    const states = Array.isArray(data.states) ? data.states : [];
    const guessRow = typeof data.row === "number" ? data.row : row;
    const len = (secret && secret.length) || data.wordLen || activeWordLen();
    const guessKey = `${round}:${guessRow}:${data.player || ""}:${guess}`;

    // Dual-relay / resent: already applied this exact guess
    if (appliedGuessKeys.has(guessKey)) {
      if (data.nextTurn === "host" || data.nextTurn === "guest") {
        const endsAt =
          typeof data.endsAt === "number" && data.endsAt > Date.now()
            ? data.endsAt
            : 0;
        passDuoTurn(data.nextTurn, {
          reason: "dup-guess-sync",
          endsAt: endsAt || undefined,
          fromPeer: Boolean(endsAt),
        });
        setStatus(duoTurnStatus());
      }
      return;
    }

    // Ignore stale row (e.g. resent guess we already applied under another key)
    if (guessRow < row) {
      if (data.nextTurn === "host" || data.nextTurn === "guest") {
        const endsAt =
          typeof data.endsAt === "number" && data.endsAt > Date.now()
            ? data.endsAt
            : 0;
        passDuoTurn(data.nextTurn, {
          reason: "stale-guess-sync",
          endsAt: endsAt || undefined,
          fromPeer: Boolean(endsAt),
        });
        setStatus(duoTurnStatus());
      }
      return;
    }

    appliedGuessKeys.add(guessKey);

    for (let c = 0; c < len; c++) {
      const letter = guess[c] || "";
      const state = states[c] || null;
      paintCell(guessRow, c, letter, state, false);
      if (letter && state) upgradeKey(letter, state);
    }
    refreshKeyboardColors();

    if (Array.isArray(data.knownLetters) && data.knownLetters.length === len) {
      knownLetters = data.knownLetters.map((ch) => (ch ? String(ch) : null));
    } else {
      for (let c = 0; c < len; c++) {
        if (states[c] === "correct" && guess[c]) knownLetters[c] = guess[c];
      }
    }

    row = guessRow;

    const remoteWon =
      secret.length === len &&
      states.length === len &&
      states.length > 0 &&
      states.every((s) => s === "correct");

    if (remoteWon) {
      clearTurnSyncTimer();
      if (data.secret) secret = data.secret;
      onLose({ reason: "opponent", secretWord: secret });
      return;
    }

    if (guessRow >= maxTries - 1) {
      clearTurnSyncTimer();
      onLose({ reason: "exhausted", secretWord: secret });
      return;
    }

    row = guessRow + 1;
    finished = false;
    const next =
      data.nextTurn === "host" || data.nextTurn === "guest"
        ? data.nextTurn
        : myDuoRole();
    const endsAt =
      typeof data.endsAt === "number" && data.endsAt > Date.now()
        ? data.endsAt
        : 0;
    // Wrong remote guess → our turn (or theirs) with fresh / synced denktijd
    passDuoTurn(next, {
      reason: "wrong-guess-remote",
      endsAt: endsAt || undefined,
      fromPeer: Boolean(endsAt),
    });
    seedRowFromKnown();
    setStatus(duoTurnStatus());
  }

  function startSolo() {
    if (!requirePlayer()) return;
    mode = "solo";
    round = 1;
    maxTries = settings.maxTries;
    const progress = loadProgress();
    if (progress) {
      lengthMode = progress.lengthMode;
      progressiveLen = progress.progressiveLen;
      scores = progress.scores;
    }
    buildKeyboard();
    showScreen("play");
    startRound();
  }

  function ensureDuo() {
    if (!window.WoordDuo) throw new Error("Duo-module ontbreekt");
    if (duo) duo.destroy();
    clearPendingRemoteGuesses();
    clearTurnSyncTimer();
    clearStartRequestTimer();
    clearRoundRequestTimer();
    clearRoundResendTimer();
    clearDuoTurnTimer();
    clearWaitingForWinnerRound();
    lastSentGuess = null;
    lastRoundPayload = null;
    duo = new window.WoordDuo.DuoSession();
    duo.onStatus = (msg) => {
      if (els.duoHostStatus) els.duoHostStatus.textContent = msg;
      setStatus(msg);
    };
    duo.onConnected = () => {
      duoReady = true;
      if (isHost) {
        try {
          duoWordLen = MIN_LEN; // always 2
          duoRoundsAtLen = 0;
          duoLastWinner = null;
          clearPendingRemoteGuesses();
          lastSentGuess = null;
          duoTurn = "host";
          const s = pickSecret(duoWordLen);
          const endsAt = Date.now() + duoTurnSec() * 1000;
          const payload = {
            type: "start",
            secret: s,
            round: 1,
            maxTries,
            wordLen: duoWordLen,
            duoTurn: "host",
            duoRoundsAtLen: 0,
            turnSec: settings.duoTurnSec,
            starter: "host",
            endsAt,
          };
          round = 1;
          maxTries = settings.maxTries;
          burstSendRoundPayload(payload);
          buildKeyboard();
          showScreen("play");
          startRound(s, { endsAt });
          if (els.duoHostStatus) {
            els.duoHostStatus.textContent = "Verbonden — spel gestart";
          }
        } catch (err) {
          console.warn("[duo] host start failed", err);
          if (els.duoHostStatus) {
            els.duoHostStatus.textContent =
              "Verbonden, maar starten mislukt — tip op Nu updaten / opnieuw joinen";
          }
          try {
            buildKeyboard();
            showScreen("play");
          } catch {
            /* ignore */
          }
        }
      } else {
        // Guest connected — keep lobby until start arrives; ask host to (re)send word
        if (els.duoJoinError) {
          els.duoJoinError.textContent =
            "Verbonden — wachten op het startwoord van de host…";
          els.duoJoinError.hidden = false;
          els.duoJoinError.removeAttribute("hidden");
        }
        setStatus("Verbonden — wachten op het woord…");
        scheduleGuestStartRequest();
      }
    };
    duo.onDisconnected = () => {
      setStatus("Tegenstander weg — terug naar menu");
      window.setTimeout(() => goHome(), 1500);
    };
    duo.onMessage = (data) => {
      if (!data || typeof data !== "object") return;
      if (
        data.type === "ping" ||
        data.type === "hello" ||
        data.type === "welcome"
      ) {
        return;
      }
      if (data.type === "start-request" || data.type === "round-request") {
        // Whoever last started a round can resent (host OR winning guest)
        if (lastRoundPayload && duo) {
          duo.send(Object.assign({}, lastRoundPayload));
          window.setTimeout(() => {
            if (lastRoundPayload && duo) {
              duo.send(Object.assign({}, lastRoundPayload));
            }
          }, 500);
        } else if (
          data.type === "start-request" &&
          isHost &&
          secret &&
          secret.length &&
          duo
        ) {
          // Rebuild if payload was lost but host already plays
          const rebuilt = {
            type: "start",
            secret,
            round,
            maxTries,
            wordLen: secret.length,
            duoTurn,
            duoRoundsAtLen,
            turnSec: settings.duoTurnSec,
            starter: duoLastWinner || "host",
            endsAt: duoTurnEndsAt || Date.now() + duoTurnSec() * 1000,
          };
          burstSendRoundPayload(rebuilt);
        }
        return;
      }
      if (data.type === "turn-sync") {
        // Guest still waiting for the word — ignore game sync
        if (!secret || !secret.length) {
          scheduleGuestStartRequest();
          return;
        }
        handleTurnSync(data);
        return;
      }
      if (data.type === "turn-clock") {
        // Premature clock before start left joiners "connected" without a word
        if (!secret || !secret.length) {
          scheduleGuestStartRequest();
          return;
        }
        if (typeof data.turnSec === "number") {
          settings.duoTurnSec = Math.min(
            90,
            Math.max(15, Math.round(data.turnSec / 5) * 5)
          );
        }
        // Heal missing guess packet: paint correct letters + advance row
        applyPeerBoardRepair(data);
        if (data.duoTurn === "host" || data.duoTurn === "guest") {
          duoTurn = data.duoTurn;
          applyDuoTurnLock();
        }
        if (typeof data.endsAt === "number" && data.endsAt > Date.now()) {
          // Follow peer's freshly reset clock for this beurt
          startDuoTurnTimer({
            endsAt: data.endsAt,
            forceReset: false,
            broadcast: false,
          });
        } else {
          startDuoTurnTimer({ forceReset: true, broadcast: false });
        }
        updateHud();
        setStatus(duoTurnStatus());
        return;
      }
      if (data.type === "turn-timeout") {
        applyRemoteTurnTimeout(data);
        return;
      }
      if (data.type === "start" || data.type === "new-round") {
        clearStartRequestTimer();
        clearRoundRequestTimer();
        clearWaitingForWinnerRound();
        if (els.duoJoinError) {
          els.duoJoinError.hidden = true;
          els.duoJoinError.setAttribute("hidden", "");
        }
        round = data.round != null ? Number(data.round) || round : round;
        if (data.maxTries) maxTries = data.maxTries;
        if (typeof data.turnSec === "number") {
          settings.duoTurnSec = Math.min(
            90,
            Math.max(15, Math.round(data.turnSec / 5) * 5)
          );
        }
        if (data.secret) secret = data.secret;
        if (data.wordLen != null) duoWordLen = clampLen(data.wordLen);
        if (data.duoTurn === "host" || data.duoTurn === "guest") {
          duoTurn = data.duoTurn;
        } else if (data.starter === "host" || data.starter === "guest") {
          duoTurn = data.starter;
        } else {
          duoTurn = "host";
        }
        if (data.starter === "host" || data.starter === "guest") {
          duoLastWinner = data.starter;
        }
        if (typeof data.duoRoundsAtLen === "number") {
          duoRoundsAtLen = Math.max(0, data.duoRoundsAtLen | 0);
        }
        // Remember payload so we can resent if the peer asks again
        const sharedEnds =
          typeof data.endsAt === "number" && data.endsAt > Date.now()
            ? data.endsAt
            : 0;
        lastRoundPayload = {
          type: data.type,
          secret: data.secret,
          round: data.round,
          maxTries: data.maxTries || maxTries,
          wordLen: data.wordLen != null ? data.wordLen : duoWordLen,
          duoTurn: duoTurn,
          duoRoundsAtLen,
          turnSec: settings.duoTurnSec,
          starter: data.starter || duoTurn,
          endsAt: sharedEnds || undefined,
        };
        lastSentGuess = null;
        buildKeyboard();
        showScreen("play");
        startRound(data.secret, sharedEnds ? { endsAt: sharedEnds } : undefined);
      } else if (data.type === "guess") {
        if (!secret || !secret.length) {
          scheduleGuestStartRequest();
          return;
        }
        if (data.player && data.player === myDuoRole()) return;
        applyRemoteGuess(data);
      } else if (data.type === "result") {
        if (finished) return;
        if (data.secret) secret = data.secret;
        if (data.won && data.winner && data.winner !== myDuoRole()) {
          onLose({ reason: "opponent", secretWord: secret });
        } else if (!data.won) {
          onLose({ reason: "exhausted", secretWord: secret });
        }
      }
    };
    return duo;
  }

  async function hostRoom() {
    if (!requirePlayer()) return;
    if (els.duoJoinError) {
      els.duoJoinError.hidden = true;
    }
    els.duoJoinBox.hidden = true;
    els.duoJoinBox.setAttribute("hidden", "");
    els.duoHostBox.hidden = false;
    els.duoHostBox.removeAttribute("hidden");
    els.duoRoomCode.textContent = "······";
    els.duoHostStatus.textContent = "Kamer maken…";
    const copyBtn = document.getElementById("btn-copy-code");
    if (copyBtn) {
      copyBtn.hidden = true;
      copyBtn.setAttribute("hidden", "");
    }

    try {
      isHost = true;
      mode = "duo";
      const session = ensureDuo();
      const code = await session.host();
      els.duoRoomCode.textContent = code;
      els.duoHostStatus.textContent =
        "Laat dit scherm open tot de ander verbonden is.";
      if (copyBtn) {
        copyBtn.hidden = false;
        copyBtn.removeAttribute("hidden");
      }
    } catch (err) {
      els.duoHostStatus.textContent =
        "Kon kamer niet maken: " + (err && err.message ? err.message : "fout");
    }
  }

  async function joinRoom() {
    if (!requirePlayer()) return;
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
      // Stay on duo lobby until "start" arrives — avoids empty keyboard-only play screen
      if (secret && secret.length) {
        // Start word already arrived during handshake
        if (els.duoJoinError) {
          els.duoJoinError.hidden = true;
          els.duoJoinError.setAttribute("hidden", "");
        }
        return;
      }
      setStatus("Verbonden — wachten op het woord…");
      if (els.duoJoinError) {
        els.duoJoinError.textContent =
          "Verbonden — wachten op het startwoord van de host…";
        els.duoJoinError.hidden = false;
        els.duoJoinError.removeAttribute("hidden");
      }
      scheduleGuestStartRequest();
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
  els.lengthChips?.addEventListener("click", (e) => {
    const t = e.target;
    if (!(t instanceof HTMLElement)) return;
    const btn = t.closest(".length-chip");
    if (!btn) return;
    if (!requirePlayer()) return;
    const raw = btn.getAttribute("data-length");
    if (raw == null) return;
    if (wordlistEditMode) {
      if (raw === "auto") {
        setWordlistBanner("Oplopend niet beschikbaar in woordenlijst");
        return;
      }
      openWordlistEditor(parseInt(raw, 10));
      return;
    }
    setLengthModeFromUi(raw);
  });

  els.btnWordlist?.addEventListener("click", () => {
    toggleWordlistEditMode();
  });

  els.btnAddWord?.addEventListener("click", () => {
    openAddWordOverlay();
  });

  els.btnAddWordSave?.addEventListener("click", () => {
    saveAddWordFromUi().catch(() =>
      setAddWordStatus("Opslaan mislukt. Probeer opnieuw.", true)
    );
  });

  els.btnAddWordBack?.addEventListener("click", () => {
    closeAddWordOverlay();
  });

  els.addWordPass?.addEventListener("keydown", (e) => {
    if (e.key === "Enter") {
      e.preventDefault();
      saveAddWordFromUi().catch(() =>
        setAddWordStatus("Opslaan mislukt. Probeer opnieuw.", true)
      );
    }
  });

  els.addWordInput?.addEventListener("keydown", (e) => {
    if (e.key === "Enter") {
      e.preventDefault();
      els.addWordPass?.focus();
    }
  });

  els.btnRemoveWord?.addEventListener("click", () => {
    openRemoveWordOverlay();
  });

  els.btnRemoveWordSave?.addEventListener("click", () => {
    saveRemoveWordFromUi().catch(() =>
      setRemoveWordStatus("Verwijderen mislukt. Probeer opnieuw.", true)
    );
  });

  els.btnRemoveWordBack?.addEventListener("click", () => {
    closeRemoveWordOverlay();
  });

  els.removeWordPass?.addEventListener("keydown", (e) => {
    if (e.key === "Enter") {
      e.preventDefault();
      saveRemoveWordFromUi().catch(() =>
        setRemoveWordStatus("Verwijderen mislukt. Probeer opnieuw.", true)
      );
    }
  });

  els.removeWordSearch?.addEventListener("input", () => {
    renderRemoveWordChoices();
  });

  els.removeWordList?.addEventListener("click", (e) => {
    const btn = e.target && e.target.closest ? e.target.closest(".word-chip") : null;
    if (!btn || !els.removeWordList.contains(btn)) return;
    const word = btn.dataset.word;
    if (!word) return;
    removeWordSelected = word;
    renderRemoveWordChoices();
    setRemoveWordStatus(`Geselecteerd: ${word}`);
    els.removeWordPass?.focus();
  });

  els.wordlistGrid?.addEventListener("click", (e) => {
    const t = e.target;
    if (!(t instanceof HTMLElement)) return;
    const chip = t.closest(".word-chip");
    if (!chip) return;
    const word = chip.dataset.word || chip.textContent || "";
    const excluded = chip.classList.toggle("is-excluded");
    if (excluded) wordlistExcluded.add(word);
    else wordlistExcluded.delete(word);
    setWordlistStatus("");
  });

  els.btnWordlistSave?.addEventListener("click", () => {
    saveWordlistEditor();
  });

  els.btnWordlistBack?.addEventListener("click", () => {
    closeWordlistOverlay();
    // Keep Woordenlijst active until toggled off
  });

  document.getElementById("btn-solo")?.addEventListener("click", () => startSolo());
  document.getElementById("btn-duo")?.addEventListener("click", () => {
    if (!requirePlayer()) return;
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
  els.duoJoinCode?.addEventListener("input", () => {
    const el = els.duoJoinCode;
    if (!el) return;
    const cleaned = String(el.value || "")
      .toUpperCase()
      .replace(/[^A-Z0-9]/g, "")
      .slice(0, 6);
    if (el.value !== cleaned) el.value = cleaned;
  });
  els.duoJoinCode?.addEventListener("keydown", (e) => {
    if (e.key === "Enter") {
      e.preventDefault();
      joinRoom().catch(() => {});
    }
  });
  document.getElementById("btn-copy-code")?.addEventListener("click", async () => {
    const code = (els.duoRoomCode && els.duoRoomCode.textContent) || "";
    const clean = code.replace(/[^A-Za-z0-9]/g, "");
    if (!clean || clean.indexOf("·") !== -1) return;
    try {
      await navigator.clipboard.writeText(clean);
      if (els.duoHostStatus) {
        els.duoHostStatus.textContent = "Code gekopieerd — laat dit scherm open.";
      }
    } catch {
      if (els.duoHostStatus) {
        els.duoHostStatus.textContent =
          "Kopiëren mislukt — noteer de code handmatig.";
      }
    }
  });

  document.getElementById("btn-settings")?.addEventListener("click", () => {
    if (els.maxTriesRange) els.maxTriesRange.value = String(settings.maxTries);
    if (els.maxTriesOut) els.maxTriesOut.textContent = String(settings.maxTries);
    if (els.duoTurnSecRange) {
      els.duoTurnSecRange.value = String(settings.duoTurnSec || 30);
    }
    if (els.duoTurnSecOut) {
      els.duoTurnSecOut.textContent = String(settings.duoTurnSec || 30);
    }
    showScreen("settings");
  });
  document.getElementById("btn-settings-back")?.addEventListener("click", () => {
    showScreen("start");
  });
  document.getElementById("btn-settings-save")?.addEventListener("click", () => {
    const v = parseInt(els.maxTriesRange?.value || "6", 10);
    settings.maxTries = Math.min(8, Math.max(5, v || 6));
    maxTries = settings.maxTries;
    const dts = parseInt(els.duoTurnSecRange?.value || "30", 10);
    settings.duoTurnSec = Math.min(90, Math.max(15, Math.round((dts || 30) / 5) * 5));
    saveSettings();
    showScreen("start");
  });
  els.maxTriesRange?.addEventListener("input", () => {
    if (els.maxTriesOut) els.maxTriesOut.textContent = els.maxTriesRange.value;
  });
  els.duoTurnSecRange?.addEventListener("input", () => {
    if (els.duoTurnSecOut) els.duoTurnSecOut.textContent = els.duoTurnSecRange.value;
  });

  document.getElementById("btn-play-home")?.addEventListener("click", () => goHome());
  document.getElementById("btn-play-next")?.addEventListener("click", () => nextWord());
  document.getElementById("btn-result-next")?.addEventListener("click", () => nextWord());
  document.getElementById("btn-result-home")?.addEventListener("click", () => goHome());

  document.getElementById("btn-switch-player")?.addEventListener("click", () => {
    if (currentPlayer) saveProgress();
    showAuthOverlay(currentPlayer ? "switch" : "boot");
  });
  document.getElementById("btn-auth-ok")?.addEventListener("click", () => {
    submitAuth().catch(() => setAuthError("Inloggen mislukt. Probeer opnieuw."));
  });
  document.getElementById("btn-auth-cancel")?.addEventListener("click", () => {
    if (authMode === "switch" && currentPlayer) hideAuthOverlay();
  });
  document.getElementById("auth-pass")?.addEventListener("keydown", (e) => {
    if (e.key === "Enter") {
      submitAuth().catch(() => setAuthError("Inloggen mislukt. Probeer opnieuw."));
    }
  });
  document.getElementById("auth-email")?.addEventListener("keydown", (e) => {
    if (e.key === "Enter") {
      submitAuth().catch(() => setAuthError("Inloggen mislukt. Probeer opnieuw."));
    }
  });

  window.addEventListener("keydown", onPhysicalKey);

  document.getElementById("btn-top10")?.addEventListener("click", () => openTop10());
  document.getElementById("btn-top10-close")?.addEventListener("click", () => closeTop10());
  document.getElementById("btn-top10-refresh")?.addEventListener("click", () => {
    refreshTop10({ silent: false }).catch(() => {});
  });
  document.getElementById("btn-result-top10")?.addEventListener("click", () => {
    openTop10(secret ? secret.length : playWordLen);
  });

  buildKeyboard();
  syncLengthChips();
  syncWordlistButton();
  showScreen("start");
  refreshTop10({ silent: true }).catch(() => {});
  refreshSharedWords({ silent: true }).catch(() => {});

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
    showAuthOverlay("boot");
  } else {
    showAuthOverlay("switch");
  }

  /** Test-hook (Playwright). */
  window.__woordTest = {
    refreshTop10,
    submitTopScore,
    compareTopEntries,
    sanitizeTopEntry,
    sanitizeTopBoards,
    mergeTopBoards,
    normalizeAttempts,
    formatAttempts,
    getResetEpoch: () => localResetEpoch,
    getTopBoards: () => topByLen,
    readLocalTopStore,
    applyTopBoardsForTest: (data) => {
      topByLen = sanitizeTopBoards(data);
      saveLocalTop(topByLen, Math.max(RESET_EPOCH, localResetEpoch));
      renderTop10List();
      return topByLen;
    },
    refreshSharedWords,
    addSharedWord,
    removeSharedWord,
    wordList,
    sharedWordList,
    removedWordList,
    isRemovedWord,
    allKnownWordsForLen,
    normalizeWord,
    guessIsBanned,
    pickSecret,
    openTop10,
    closeTop10,
    clearBannedClearTimer,
    scheduleBannedRowClear,
    clearCurrentGuessDraft,
    BANNED_CLEAR_MS,
    getBannedClearTimerActive: () => bannedClearTimer != null,
    submitGuess,
    handleKey,
    rowIsComplete,
    getBoardState: () => ({
      row,
      col,
      currentGuess,
      secret,
      finished,
      locked,
      mode,
      skipNextEnter,
      submitInFlight,
      bannedClearTimerActive: bannedClearTimer != null,
      playStatus: els.playStatus ? els.playStatus.textContent || "" : "",
    }),
    submitAuth,
    loadPlayersStore,
    getCurrentPlayer: () => currentPlayer,
    getAuthMode: () => authMode,
    startRoundWithSecret: (word) => {
      mode = "solo";
      lengthMode = clampLen(String(word || "").length);
      startRound(String(word || "").toUpperCase());
      showScreen("play");
    },
  };
})();
