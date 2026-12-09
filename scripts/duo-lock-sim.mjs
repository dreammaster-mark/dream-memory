/**
 * Simuleert host/guest memory-duo state-seq + out-of-order flips.
 * Geen DOM: pure state-machine die de fix in game.js spiegelt.
 */
import assert from "node:assert/strict";

function makePeer(role) {
  return {
    role,
    round: 1,
    stateSeq: 0,
    lastApplied: 0,
    duoTurn: "host",
    lockBoard: false,
    open: /** @type {number[]} */ ([]),
    matched: /** @type {number[]} */ ([]),
    finished: false,
    gameActive: true,
  };
}

function bump(p) {
  p.stateSeq += 1;
  p.lastApplied = p.stateSeq;
  return p.stateSeq;
}

function adopt(p, msg, allowEqual = false) {
  const n = msg.stateSeq;
  if (typeof n !== "number") return true;
  if (allowEqual ? n < p.lastApplied : n <= p.lastApplied) return false;
  p.lastApplied = n;
  if (n > p.stateSeq) p.stateSeq = n;
  return true;
}

function applyBoard(p, board) {
  p.open = board.open.slice();
  p.matched = board.matched.slice();
  p.duoTurn = board.duoTurn;
  p.lockBoard = p.open.length >= 2;
}

function snapshot(p) {
  return {
    open: p.open.slice(),
    matched: p.matched.slice(),
    duoTurn: p.duoTurn,
  };
}

function sendFlip(from, to, index, inbox) {
  from.open.push(index);
  const seq = bump(from);
  if (from.open.length >= 2) from.lockBoard = true;
  inbox.push({
    type: "flip",
    from: from.role,
    stateSeq: seq,
    round: from.round,
    index,
    board: snapshot(from),
  });
}

function sendResolveMiss(from, to, inbox) {
  from.open = [];
  from.lockBoard = false;
  from.duoTurn = from.role === "host" ? "guest" : "host";
  const seq = bump(from);
  inbox.push({
    type: "resolve",
    from: from.role,
    stateSeq: seq,
    round: from.round,
    match: false,
    nextTurn: from.duoTurn,
    board: snapshot(from),
  });
}

function sendResolveMatch(from, indices, inbox) {
  from.matched.push(...indices);
  from.open = [];
  from.lockBoard = false;
  const seq = bump(from);
  inbox.push({
    type: "resolve",
    from: from.role,
    stateSeq: seq,
    round: from.round,
    match: true,
    nextTurn: from.duoTurn,
    board: snapshot(from),
  });
}

function deliver(to, msg) {
  if (msg.from === to.role) return;
  if (msg.round !== to.round) return;
  if (msg.type === "flip" || msg.type === "resolve" || msg.type === "turn-sync") {
    const allowEqual = msg.type === "turn-sync" || msg.type === "resolve";
    if (!adopt(to, msg, allowEqual && msg.type === "turn-sync")) {
      // stale — ignore (the bug fix)
      return { applied: false, stale: true };
    }
    if (msg.type === "flip" && !adopt(to, msg)) {
      return { applied: false, stale: true };
    }
    // flip already adopted above when not turn-sync — fix double adopt for flip
  }
  return null;
}

/** Corrected deliver matching game.js logic more closely */
function deliverFixed(to, msg) {
  if (msg.from === to.role) return { applied: false };

  if (msg.type === "start") {
    if (to.gameActive && typeof msg.round === "number" && msg.round <= to.round) {
      return { applied: false };
    }
    to.round = msg.round;
    to.stateSeq = 0;
    to.lastApplied = 0;
    to.open = [];
    to.matched = [];
    to.lockBoard = false;
    to.duoTurn = "host";
    to.finished = false;
    to.gameActive = true;
    return { applied: true };
  }

  if (msg.round !== to.round) return { applied: false };

  if (msg.type === "flip") {
    if (!adopt(to, msg, false)) return { applied: false, stale: true };
    applyBoard(to, msg.board);
    return { applied: true };
  }
  if (msg.type === "resolve") {
    if (!adopt(to, msg, false)) return { applied: false, stale: true };
    applyBoard(to, msg.board);
    to.lockBoard = false;
    to.open = msg.board.open.slice();
    if (msg.nextTurn) to.duoTurn = msg.nextTurn;
    return { applied: true };
  }
  if (msg.type === "turn-sync") {
    if (!adopt(to, msg, true)) return { applied: false, stale: true };
    applyBoard(to, msg.board);
    to.lockBoard = to.open.length >= 2;
    return { applied: true };
  }
  return { applied: false };
}

/** Bug reproduction WITHOUT stateSeq guard */
function deliverBuggy(to, msg) {
  if (msg.from === to.role) return;
  applyBoard(to, msg.board);
  if (msg.type === "resolve") {
    to.lockBoard = false;
    if (msg.nextTurn) to.duoTurn = msg.nextTurn;
  }
}

function canClick(p) {
  return p.gameActive && !p.finished && !p.lockBoard && p.duoTurn === p.role;
}

// ——— Test 1: late flip after resolve (the reported freeze) ———
{
  const host = makePeer("host");
  const guest = makePeer("guest");
  const out = [];
  // Host opens two cards then misses
  sendFlip(host, guest, 0, out);
  sendFlip(host, guest, 1, out);
  const flip1 = out[0];
  const flip2 = out[1];
  sendResolveMiss(host, guest, out);
  const resolve = out[2];

  // BUG path: flip1, resolve, then late flip2
  const buggyGuest = makePeer("guest");
  deliverBuggy(buggyGuest, flip1);
  deliverBuggy(buggyGuest, resolve);
  deliverBuggy(buggyGuest, flip2);
  assert.equal(buggyGuest.lockBoard, true, "bug: late flip locks board");
  assert.equal(buggyGuest.duoTurn, "host", "bug: turn rolled back to host");
  assert.equal(canClick(buggyGuest), false);
  assert.equal(canClick(host), false, "host already passed turn");
  // Both stuck in real game: host thinks guest's turn, guest locked + thinks host's turn

  // FIX path
  const fixedGuest = makePeer("guest");
  assert.equal(deliverFixed(fixedGuest, flip1).applied, true);
  assert.equal(deliverFixed(fixedGuest, resolve).applied, true);
  const late = deliverFixed(fixedGuest, flip2);
  assert.equal(late.stale, true, "late flip ignored");
  assert.equal(fixedGuest.lockBoard, false);
  assert.equal(fixedGuest.duoTurn, "guest");
  assert.equal(canClick(fixedGuest), true, "guest can play after miss");
  console.log("OK late-flip-after-resolve");
}

// ——— Test 2: lost resolve recovered via turn-sync ———
{
  const host = makePeer("host");
  const guest = makePeer("guest");
  const out = [];
  sendFlip(host, guest, 2, out);
  sendFlip(host, guest, 3, out);
  sendResolveMiss(host, guest, out);
  deliverFixed(guest, out[0]);
  deliverFixed(guest, out[1]);
  // resolve lost
  assert.equal(guest.lockBoard, true);
  assert.equal(canClick(guest), false);
  // host heartbeat
  const sync = {
    type: "turn-sync",
    from: "host",
    stateSeq: host.stateSeq,
    round: 1,
    board: snapshot(host),
  };
  deliverFixed(guest, sync);
  assert.equal(guest.lockBoard, false);
  assert.equal(guest.duoTurn, "guest");
  assert.equal(canClick(guest), true);
  console.log("OK lost-resolve-resync");
}

// ——— Test 3: multiple turns + rematch ———
{
  const host = makePeer("host");
  const guest = makePeer("guest");

  function playMiss(attacker, defender) {
    const box = [];
    const a = attacker.open.length; // unused
    void a;
    const i0 = attacker.matched.length * 2;
    sendFlip(attacker, defender, i0, box);
    sendFlip(attacker, defender, i0 + 1, box);
    sendResolveMiss(attacker, defender, box);
    for (const m of box) deliverFixed(defender, m);
  }

  playMiss(host, guest);
  assert.equal(canClick(guest), true);
  playMiss(guest, host);
  assert.equal(canClick(host), true);
  playMiss(host, guest);
  assert.equal(canClick(guest), true);

  // finish + rematch start
  host.finished = true;
  host.gameActive = false;
  guest.finished = true;
  guest.gameActive = false;
  host.round = 2;
  host.stateSeq = 0;
  host.lastApplied = 0;
  host.open = [];
  host.matched = [];
  host.lockBoard = false;
  host.duoTurn = "host";
  host.finished = false;
  host.gameActive = true;
  deliverFixed(guest, {
    type: "start",
    from: "host",
    round: 2,
    board: snapshot(host),
  });
  assert.equal(guest.round, 2);
  assert.equal(guest.lockBoard, false);
  assert.equal(canClick(host), true);
  assert.equal(canClick(guest), false);
  playMiss(host, guest);
  assert.equal(canClick(guest), true);
  console.log("OK multi-turn-and-rematch");
}

console.log("All duo lock simulations passed.");
