/**
 * Browser UI-test: host-klik moet tegel direct omdraaien (zonder relay-echo).
 * Twee pages in ZELFDE context → BroadcastChannel duo.
 */
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import { extname, join } from "node:path";
import { chromium } from "playwright";
import assert from "node:assert/strict";

const ROOT = "/workspace";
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
      res.writeHead(200, { "Content-Type": MIME[extname(file)] || "application/octet-stream" });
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

async function seedAccounts(context) {
  const hostHash = passHash("HostUI", "testpass1");
  const guestHash = passHash("GastUI", "testpass1");
  await context.addInitScript(
    ({ hostHash, guestHash }) => {
      localStorage.setItem(
        "dream-memory-players-v1",
        JSON.stringify({
          lastPlayer: "HostUI",
          accounts: {
            HostUI: { passHash: hostHash, createdAt: Date.now(), email: "hostui@example.com" },
            GastUI: { passHash: guestHash, createdAt: Date.now(), email: "gastui@example.com" },
          },
        })
      );
      localStorage.setItem(
        "dream-memory-settings-v1",
        JSON.stringify({
          flipDelayMs: 400,
          startTimeLimitSec: 120,
          timeLimitEnabled: true,
        })
      );
      localStorage.setItem("dream-memory-install-dismiss-v1", "1");
    },
    { hostHash, guestHash }
  );
}

async function dismissChrome(page) {
  await page.evaluate(() => {
    localStorage.setItem("dream-memory-install-dismiss-v1", "1");
    const banner = document.getElementById("install-banner");
    if (banner) {
      banner.hidden = true;
      banner.setAttribute("hidden", "");
      banner.style.display = "none";
    }
    const auth = document.getElementById("auth-overlay");
    if (auth && auth.querySelector("#auth-name")?.value === "") {
      /* keep if user mid-login */
    }
  });
}

async function switchPlayer(page, name) {
  await dismissChrome(page);
  await page.click("#btn-switch-player", { force: true });
  await page.waitForSelector("#auth-overlay:not([hidden])");
  await page.fill("#auth-name", name);
  await page.fill("#auth-pass", "testpass1");
  await page.click("#btn-auth-ok");
  await page.waitForFunction(() => {
    const el = document.getElementById("auth-overlay");
    return !el || el.hidden;
  }, null, { timeout: 8000 });
  await dismissChrome(page);
}

async function openDuoHost(page) {
  await dismissChrome(page);
  await page.click("#btn-duo", { force: true });
  await page.waitForSelector("#screen-duo:not([hidden])");
  await page.click("#btn-host", { force: true });
  await page.waitForFunction(() => {
    const el = document.getElementById("duo-room-code");
    const t = el && el.textContent ? el.textContent.trim() : "";
    return t.length === 6 && t !== "······";
  }, null, { timeout: 20000 });
  return (await page.locator("#duo-room-code").innerText()).trim();
}

async function joinDuoGuest(page, code) {
  await dismissChrome(page);
  await page.click("#btn-duo", { force: true });
  await page.waitForSelector("#screen-duo:not([hidden])");
  await page.click("#btn-join-show", { force: true });
  await page.fill("#duo-join-code", code);
  await dismissChrome(page);
  await page.click("#btn-join", { force: true });
}

async function waitPlay(page) {
  await page.waitForSelector("#screen-play:not([hidden])", { timeout: 30000 });
  await page.waitForSelector("#board .tile:not(.is-filler)", { timeout: 10000 });
}

async function countFlipped(page) {
  return page.locator("#board .tile.is-flipped:not(.is-matched)").count();
}

async function clickClosedTile(page, preferIndex = null) {
  return page.evaluate((want) => {
    const tiles = [...document.querySelectorAll("#board .tile:not(.is-filler)")];
    const pick =
      (want != null &&
        tiles.find(
          (t) =>
            Number(t.dataset.index) === want &&
            !t.classList.contains("is-flipped") &&
            !t.classList.contains("is-matched")
        )) ||
      tiles.find(
        (t) => !t.classList.contains("is-flipped") && !t.classList.contains("is-matched")
      );
    if (!pick) return null;
    pick.click();
    return Number(pick.dataset.index);
  }, preferIndex);
}

async function findMatchPair(page) {
  return page.evaluate(() => {
    const tiles = [...document.querySelectorAll("#board .tile:not(.is-filler):not(.is-matched)")];
    for (let i = 0; i < tiles.length; i++) {
      for (let j = i + 1; j < tiles.length; j++) {
        if (tiles[i].dataset.symbol === tiles[j].dataset.symbol) {
          return [Number(tiles[i].dataset.index), Number(tiles[j].dataset.index)];
        }
      }
    }
    return null;
  });
}

async function findMismatchPair(page) {
  return page.evaluate(() => {
    const tiles = [...document.querySelectorAll("#board .tile:not(.is-filler):not(.is-matched)")];
    for (let i = 0; i < tiles.length; i++) {
      for (let j = i + 1; j < tiles.length; j++) {
        if (tiles[i].dataset.symbol !== tiles[j].dataset.symbol) {
          return [Number(tiles[i].dataset.index), Number(tiles[j].dataset.index)];
        }
      }
    }
    return null;
  });
}

const { server, base } = await startServer();
const browser = await chromium.launch({
  headless: true,
  executablePath: "/usr/local/bin/google-chrome",
  args: ["--no-sandbox", "--disable-dev-shm-usage"],
});

try {
  const ctx = await browser.newContext();
  await seedAccounts(ctx);
  const host = await ctx.newPage();
  const guest = await ctx.newPage();

  await host.goto(base + "/");
  await guest.goto(base + "/");
  await host.waitForSelector("#btn-duo");
  await guest.waitForSelector("#btn-duo");
  await dismissChrome(host);
  await dismissChrome(guest);
  await switchPlayer(guest, "GastUI");
  await dismissChrome(host);
  await dismissChrome(guest);

  const code = await openDuoHost(host);
  console.log("room", code);
  await joinDuoGuest(guest, code);

  await waitPlay(host);
  await waitPlay(guest);

  const first = await clickClosedTile(host);
  assert.notEqual(first, null, "host kon geen tegel kiezen");
  await host.waitForFunction(
    (idx) => {
      const t = document.querySelector(`#board .tile[data-index="${idx}"]`);
      return t && t.classList.contains("is-flipped");
    },
    first,
    { timeout: 2000 }
  );
  assert.equal(await countFlipped(host), 1, "host moet 1 open tegel zien");
  console.log("OK host first flip paints locally", first);

  await guest.waitForFunction(
    (idx) => {
      const t = document.querySelector(`#board .tile[data-index="${idx}"]`);
      return t && t.classList.contains("is-flipped");
    },
    first,
    { timeout: 8000 }
  );
  console.log("OK guest sees host flip");

  const secondIdx = await host.evaluate((openIdx) => {
    const open = document.querySelector(`#board .tile[data-index="${openIdx}"]`);
    const openSym = open && open.dataset.symbol;
    const tiles = [...document.querySelectorAll("#board .tile:not(.is-filler):not(.is-matched)")];
    const other = tiles.find(
      (t) => Number(t.dataset.index) !== openIdx && t.dataset.symbol !== openSym
    );
    return other ? Number(other.dataset.index) : null;
  }, first);
  assert.notEqual(secondIdx, null, "mismatch second tile");
  await clickClosedTile(host, secondIdx);
  await host.waitForFunction(
    (idx) => {
      const t = document.querySelector(`#board .tile[data-index="${idx}"]`);
      return t && t.classList.contains("is-flipped");
    },
    secondIdx,
    { timeout: 2000 }
  );
  assert.ok((await countFlipped(host)) >= 2, "host toont twee open tegels vóór resolve");
  console.log("OK host second flip paints", secondIdx);

  await host.waitForFunction(() => {
    const open = document.querySelectorAll("#board .tile.is-flipped:not(.is-matched)");
    const banner = document.getElementById("hud-duo-turn");
    return open.length === 0 && banner && /Beurt:/i.test(banner.textContent || "");
  }, null, { timeout: 5000 });
  console.log("OK host miss resolved, turn passed");

  await guest.waitForFunction(() => {
    const banner = document.getElementById("hud-duo-turn");
    return banner && /Jij bent aan de beurt/i.test(banner.textContent || "");
  }, null, { timeout: 8000 });

  const gPair = await findMatchPair(guest);
  assert.ok(gPair, "guest match pair");
  await clickClosedTile(guest, gPair[0]);
  await guest.waitForFunction(
    (idx) => {
      const t = document.querySelector(`#board .tile[data-index="${idx}"]`);
      return t && t.classList.contains("is-flipped");
    },
    gPair[0],
    { timeout: 8000 }
  );
  await host.waitForFunction(
    (idx) => {
      const t = document.querySelector(`#board .tile[data-index="${idx}"]`);
      return t && t.classList.contains("is-flipped");
    },
    gPair[0],
    { timeout: 8000 }
  );
  await clickClosedTile(guest, gPair[1]);
  await guest.waitForFunction(
    (idx) => {
      const t = document.querySelector(`#board .tile[data-index="${idx}"]`);
      return t && t.classList.contains("is-matched");
    },
    gPair[0],
    { timeout: 8000 }
  );
  console.log("OK guest match via host authority");

  const guestStill = await guest.evaluate(() =>
    /Jij bent aan de beurt/i.test(document.getElementById("hud-duo-turn")?.textContent || "")
  );
  if (guestStill) {
    const mm = await findMismatchPair(guest);
    if (mm) {
      await clickClosedTile(guest, mm[0]);
      await guest.waitForTimeout(250);
      await clickClosedTile(guest, mm[1]);
    }
  }
  await host.waitForFunction(() => {
    const banner = document.getElementById("hud-duo-turn");
    return banner && /Jij bent aan de beurt/i.test(banner.textContent || "");
  }, null, { timeout: 8000 });

  const again = await clickClosedTile(host);
  assert.notEqual(again, null);
  await host.waitForFunction(
    (idx) => {
      const t = document.querySelector(`#board .tile[data-index="${idx}"]`);
      return t && t.classList.contains("is-flipped");
    },
    again,
    { timeout: 2000 }
  );
  console.log("OK host flips again after turn cycle");

  await host.click("#btn-duo-leave");
  await guest.click("#btn-duo-leave");
  await host.waitForSelector("#btn-duo", { timeout: 5000 });
  await guest.waitForSelector("#btn-duo", { timeout: 5000 });
  const code2 = await openDuoHost(host);
  await joinDuoGuest(guest, code2);
  await waitPlay(host);
  await waitPlay(guest);
  const f2 = await clickClosedTile(host);
  await host.waitForFunction(
    (idx) => {
      const t = document.querySelector(`#board .tile[data-index="${idx}"]`);
      return t && t.classList.contains("is-flipped");
    },
    f2,
    { timeout: 2000 }
  );
  console.log("OK second game host flip paints", f2);

  console.log("All host UI playwright checks passed.");
} finally {
  await browser.close();
  server.close();
}
