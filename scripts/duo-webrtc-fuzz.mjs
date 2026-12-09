/**
 * Playwright fuzz: 20 volledige duo-spellen (host+guest).
 * Primair BroadcastChannel/local (zelfde context) = WebRTC-pad-equivalent betrouwbaar kanaal.
 * Meet berichten per spel; faalt bij tile-desync / verdwijnen / vastloper.
 */
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import { extname, join } from "node:path";
import { chromium } from "playwright";
import assert from "node:assert/strict";

const ROOT = "/workspace";
const GAMES = Number(process.env.DUO_FUZZ_GAMES || 20);
const MIME = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json",
  ".png": "image/png",
  ".webmanifest": "application/manifest+json",
};

function passHash(name, password) {
  return createHash("sha256")
    .update(`${name.toLowerCase()}:${password}`)
    .digest("hex");
}

function startServer() {
  const server = createServer(async (req, res) => {
    try {
      let urlPath = decodeURIComponent((req.url || "/").split("?")[0]);
      if (urlPath === "/") urlPath = "/index.html";
      const file = join(ROOT, urlPath.replace(/^\//, ""));
      const data = await readFile(file);
      res.writeHead(200, {
        "Content-Type": MIME[extname(file)] || "application/octet-stream",
      });
      res.end(data);
    } catch {
      res.writeHead(404);
      res.end("missing");
    }
  });
  return new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address();
      resolve({ server, base: `http://127.0.0.1:${port}` });
    });
  });
}

async function seed(context) {
  const hostHash = passHash("HostFuzz", "testpass1");
  const guestHash = passHash("GastFuzz", "testpass1");
  await context.addInitScript(
    ({ hostHash, guestHash }) => {
      localStorage.setItem(
        "dream-memory-players-v1",
        JSON.stringify({
          lastPlayer: "HostFuzz",
          accounts: {
            HostFuzz: { passHash: hostHash, createdAt: Date.now(), email: "hostfuzz@example.com" },
            GastFuzz: { passHash: guestHash, createdAt: Date.now(), email: "gastfuzz@example.com" },
          },
        })
      );
      localStorage.setItem(
        "dream-memory-settings-v1",
        JSON.stringify({
          flipDelayMs: 350,
          startTimeLimitSec: 180,
          timeLimitEnabled: true,
        })
      );
      localStorage.setItem("dream-memory-install-dismiss-v1", "1");
    },
    { hostHash, guestHash }
  );
}

async function dismiss(page) {
  await page.evaluate(() => {
    const b = document.getElementById("install-banner");
    if (b) {
      b.hidden = true;
      b.style.display = "none";
    }
  });
}

async function switchPlayer(page, name) {
  await dismiss(page);
  await page.click("#btn-switch-player", { force: true });
  await page.waitForSelector("#auth-overlay:not([hidden])");
  await page.fill("#auth-name", name);
  await page.fill("#auth-pass", "testpass1");
  await page.click("#btn-auth-ok", { force: true });
  await page.waitForFunction(() => {
    const el = document.getElementById("auth-overlay");
    return !el || el.hidden;
  });
  await dismiss(page);
}

async function boardState(page) {
  return page.evaluate(() => {
    const tiles = [...document.querySelectorAll("#board .tile")];
    const matched = [];
    const flipped = [];
    let gone = 0;
    for (const t of tiles) {
      const idx = Number(t.dataset.index);
      const cs = getComputedStyle(t);
      if (cs.display === "none" || cs.visibility === "hidden" || Number(cs.opacity) === 0) {
        gone += 1;
      }
      if (t.classList.contains("is-matched")) matched.push(idx);
      else if (t.classList.contains("is-flipped")) flipped.push(idx);
    }
    matched.sort((a, b) => a - b);
    flipped.sort((a, b) => a - b);
    const turnEl = document.getElementById("hud-duo-turn");
    const mine = turnEl && /Jij bent aan de beurt/i.test(turnEl.textContent || "");
    const stats =
      window.__memoryDuo && typeof window.__memoryDuo.getStats === "function"
        ? window.__memoryDuo.getStats()
        : null;
    return {
      count: tiles.length,
      matched,
      flipped,
      gone,
      mine,
      finished: Boolean(document.querySelector("#screen-clear:not([hidden])")),
      stats,
    };
  });
}

function assertBoardsEqual(hostS, guestS, label) {
  assert.equal(hostS.count, guestS.count, `${label}: tile count`);
  assert.equal(hostS.gone, 0, `${label}: host gone tiles`);
  assert.equal(guestS.gone, 0, `${label}: guest gone tiles`);
  assert.deepEqual(hostS.matched, guestS.matched, `${label}: matched`);
  assert.deepEqual(hostS.flipped, guestS.flipped, `${label}: flipped`);
  assert.notEqual(hostS.mine, guestS.mine, `${label}: exactly one turn`);
}

async function openRoom(host, guest, level) {
  await dismiss(host);
  await dismiss(guest);
  await host.click("#btn-duo", { force: true });
  await host.waitForSelector("#screen-duo:not([hidden])");
  if (level != null) {
    await host.evaluate((lvl) => {
      const pick = document.getElementById("duo-level-pick");
      if (pick) {
        pick.value = String(lvl);
        pick.dispatchEvent(new Event("input", { bubbles: true }));
      }
    }, level);
  }
  await host.click("#btn-host", { force: true });
  await host.waitForFunction(() => {
    const t = document.getElementById("duo-room-code")?.textContent?.trim() || "";
    return t.length === 6 && t !== "······";
  }, null, { timeout: 20000 });
  const code = (await host.locator("#duo-room-code").innerText()).trim();
  await guest.click("#btn-duo", { force: true });
  await guest.waitForSelector("#screen-duo:not([hidden])");
  await guest.click("#btn-join-show", { force: true });
  await guest.fill("#duo-join-code", code);
  await guest.click("#btn-join", { force: true });
  await host.waitForSelector("#screen-play:not([hidden])", { timeout: 30000 });
  await guest.waitForSelector("#screen-play:not([hidden])", { timeout: 30000 });
  return code;
}

async function leaveBoth(host, guest) {
  for (const p of [host, guest]) {
    await dismiss(p);
    const leave = p.locator("#btn-duo-leave");
    if (await leave.isVisible().catch(() => false)) {
      await leave.click({ force: true });
    }
    const home = p.locator("#btn-clear-home");
    if (await home.isVisible().catch(() => false)) {
      await home.click({ force: true });
    }
  }
  await host.waitForSelector("#btn-duo", { timeout: 8000 });
  await guest.waitForSelector("#btn-duo", { timeout: 8000 });
}

async function fuzzClick(page) {
  return page.evaluate(() => {
    const closed = [
      ...document.querySelectorAll(
        "#board .tile:not(.is-filler):not(.is-matched):not(.is-flipped)"
      ),
    ];
    const all = [...document.querySelectorAll("#board .tile:not(.is-filler)")];
    const open = [
      ...document.querySelectorAll("#board .tile.is-flipped:not(.is-matched)"),
    ];
    const roll = Math.random();
    // 15%: fuzz-ruis op matched/open
    if (roll < 0.15 && all.length) {
      const pick = all[Math.floor(Math.random() * all.length)];
      pick.click();
      if (Math.random() < 0.5) pick.click();
      return Number(pick.dataset.index);
    }
    // Als één open: zoek match, anders random closed
    if (open.length === 1 && closed.length) {
      const sym = open[0].dataset.symbol;
      const match = closed.find((t) => t.dataset.symbol === sym);
      const pick = match || closed[Math.floor(Math.random() * closed.length)];
      pick.click();
      return Number(pick.dataset.index);
    }
    if (closed.length) {
      const pick = closed[Math.floor(Math.random() * closed.length)];
      pick.click();
      if (Math.random() < 0.2) pick.click();
      return Number(pick.dataset.index);
    }
    return null;
  });
}

async function playOneGame(host, guest, gameIndex, level) {
  await openRoom(host, guest, level);
  let moves = 0;
  const maxMoves = 500;
  let stagnant = 0;
  let lastKey = "";
  while (moves < maxMoves) {
    const hs = await boardState(host);
    const gs = await boardState(guest);
    if (hs.finished || gs.finished) break;
    assert.equal(hs.count, gs.count, `g${gameIndex} m${moves} count`);
    assert.equal(hs.gone, 0, `g${gameIndex} host gone`);
    assert.equal(gs.gone, 0, `g${gameIndex} guest gone`);
    assert.deepEqual(hs.matched, gs.matched, `g${gameIndex} m${moves} matched`);
    assert.deepEqual(hs.flipped, gs.flipped, `g${gameIndex} m${moves} flipped`);
    const key = `${hs.matched.join(",")}|${hs.flipped.join(",")}|${hs.mine}`;
    if (key === lastKey) stagnant += 1;
    else stagnant = 0;
    lastKey = key;
    assert.ok(stagnant < 60, `g${gameIndex} stuck after ${moves} moves: ${key}`);
    const actor = hs.mine ? host : guest;
    await fuzzClick(actor);
    moves += 1;
    let synced = false;
    for (let i = 0; i < 50; i++) {
      await host.waitForTimeout(30);
      const a = await boardState(host);
      const b = await boardState(guest);
      if (a.finished || b.finished) {
        synced = true;
        break;
      }
      if (
        a.count === b.count &&
        a.gone === 0 &&
        b.gone === 0 &&
        JSON.stringify(a.matched) === JSON.stringify(b.matched) &&
        JSON.stringify(a.flipped) === JSON.stringify(b.flipped)
      ) {
        synced = true;
        break;
      }
    }
    assert.ok(synced, `g${gameIndex} desync after move ${moves}`);
  }
  await host.waitForSelector("#screen-clear:not([hidden])", { timeout: 20000 });
  const endH = await boardState(host);
  const endG = await boardState(guest);
  assert.equal(endH.gone, 0, "host tiles gone at end");
  assert.equal(endG.gone, 0, "guest tiles gone at end");
  assert.ok(endH.matched.length >= 8, "board cleared enough matches");
  const statsH = await host.evaluate(() =>
    window.__memoryDuo && window.__memoryDuo.getStats
      ? window.__memoryDuo.getStats()
      : null
  );
  const statsG = await guest.evaluate(() =>
    window.__memoryDuo && window.__memoryDuo.getStats
      ? window.__memoryDuo.getStats()
      : null
  );
  const stats = {
    transport: (statsH && statsH.transport) || (statsG && statsG.transport),
    sent: ((statsH && statsH.sent) || 0) + ((statsG && statsG.sent) || 0),
    recv: ((statsH && statsH.recv) || 0) + ((statsG && statsG.recv) || 0),
  };
  await leaveBoth(host, guest);
  return { moves, stats };
}

const { server, base } = await startServer();
const browser = await chromium.launch({
  headless: true,
  executablePath: "/usr/local/bin/google-chrome",
  args: ["--no-sandbox", "--disable-dev-shm-usage"],
});

try {
  const ctx = await browser.newContext();
  await seed(ctx);
  const host = await ctx.newPage();
  const guest = await ctx.newPage();
  await host.goto(base + "/");
  await guest.goto(base + "/");
  await host.waitForSelector("#btn-duo");
  await guest.waitForSelector("#btn-duo");
  await dismiss(host);
  await dismiss(guest);
  await switchPlayer(guest, "GastFuzz");
  await dismiss(host);
  await dismiss(guest);

  const results = [];
  for (let g = 1; g <= GAMES; g++) {
    const level = g <= 12 ? 1 : 3; // klein + groter grid
    const r = await playOneGame(host, guest, g, level);
    results.push(r);
    const s = r.stats || {};
    console.log(
      `OK game ${g}/${GAMES} moves=${r.moves} transport=${s.transport || "local?"} sent=${s.sent ?? "?"} recv=${s.recv ?? "?"}`
    );
  }

  const sent = results.map((r) => (r.stats && r.stats.sent) || 0);
  const avgSent = sent.reduce((a, b) => a + b, 0) / Math.max(1, sent.length);
  console.log(
    JSON.stringify(
      {
        games: GAMES,
        allPassed: true,
        avgMessagesSent: Math.round(avgSent),
        maxMessagesSent: Math.max(...sent, 0),
        note: "Local BroadcastChannel path (same-origin). WebRTC used cross-device; ntfy not used for game traffic.",
      },
      null,
      2
    )
  );
  console.log(`All ${GAMES} fuzz games passed.`);
} finally {
  await browser.close();
  server.close();
}
