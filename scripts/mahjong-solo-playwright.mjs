/**
 * Playwright: klein Mahjong-spel (oefening) tot einde + top-10 + hint/undo/schudden.
 */
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import { extname, join } from "node:path";
import { chromium } from "playwright";
import assert from "node:assert/strict";

const ROOT = join(import.meta.dirname, "..");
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
      if (urlPath.endsWith("/")) urlPath += "index.html";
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

async function sleep(ms) {
  await new Promise((r) => setTimeout(r, ms));
}

async function main() {
  const { server, base } = await startServer();
  const browser = await chromium.launch({ headless: true });
  const context = await browser.newContext({
    viewport: { width: 390, height: 844 },
  });
  const hash = passHash("MjSolo", "testpass1");
  await context.addInitScript(
    ({ hash }) => {
      localStorage.setItem(
        "dream-memory-players-v1",
        JSON.stringify({
          lastPlayer: "MjSolo",
          accounts: {
            MjSolo: {
              passHash: hash,
              createdAt: Date.now(),
              email: "mjsolo@example.com",
            },
          },
        })
      );
      localStorage.setItem("mahjong-install-dismiss-v1", "1");
    },
    { hash }
  );

  const page = await context.newPage();
  page.on("pageerror", (err) => console.log("PAGEERROR", err.message));
  await page.goto(`${base}/mahjong/?layout=oefening&seed=playwright`, {
    waitUntil: "networkidle",
  });
  await page.waitForSelector("#screen-start.active", { timeout: 10000 });

  const ver = await page.evaluate(async () => {
    const r = await fetch("./version.json", { cache: "no-store" });
    return (await r.json()).version;
  });
  assert.equal(ver, "2026.0003");

  await page.evaluate(() => {
    window.__mahjongTest.beginGame({ reuseSeed: true });
  });
  await page.waitForFunction(
    () => {
      const st = window.__mahjongTest?.getState?.();
      return st && st.gameActive && st.layoutId === "oefening" && st.remaining === 16;
    },
    null,
    { timeout: 8000 }
  );

  // Speel het oplossingpad na
  const finished = await page.evaluate(async () => {
    const api = window.__mahjongTest;
    const eng = window.MahjongEngine;
    const wait = (ms) => new Promise((r) => setTimeout(r, ms));
    let guard = 0;
    while (api.getState().remaining > 0 && guard < 40) {
      guard++;
      const st = api.getState();
      const slots = eng.getLayout(st.layoutId).slots;
      const path = st.solutionPath || [];
      let played = false;
      for (const [a, b] of path) {
        const tiles = api.getState().tiles;
        if (tiles[a].removed || tiles[b].removed) continue;
        if (
          eng.isFree(slots, tiles, a) &&
          eng.isFree(slots, tiles, b) &&
          eng.tilesMatch(tiles[a].typeId, tiles[b].typeId)
        ) {
          api.playPair(a, b);
          await wait(320);
          played = true;
          break;
        }
      }
      if (!played) {
        const hint = eng.findHint(slots, api.getState().tiles);
        if (!hint) {
          return { ok: false, reason: "stuck", left: api.getState().remaining };
        }
        api.playPair(hint[0], hint[1]);
        await wait(320);
      }
    }
    return {
      ok: api.getState().remaining === 0,
      left: api.getState().remaining,
      moves: api.getState().moves,
    };
  });

  assert.equal(finished.ok, true, `speel tot einde: ${JSON.stringify(finished)}`);
  await page.waitForSelector("#screen-win:not([hidden])", { timeout: 8000 });
  const winText = await page.locator("#win-title").textContent();
  assert.ok(/leeg|goed|gewonnen/i.test(winText || ""), winText);

  // Top 10 vanuit eindscherm (oefening telt niet mee, overlay moet wel openen)
  await page.click("#btn-win-top10");
  await page.waitForSelector("#top10-overlay:not([hidden])");
  assert.ok(await page.locator("#top10-list").count());
  await page.click("#btn-top10-close");

  // Nieuw oefening-spel: hint, match, undo, schudden
  await page.evaluate(() => {
    window.__mahjongTest.beginGame({ reuseSeed: false });
  });
  await page.waitForFunction(() => window.__mahjongTest.getState().gameActive);

  await page.click("#btn-hint");
  await sleep(150);
  let st = await page.evaluate(() => window.__mahjongTest.getState());
  assert.ok(st.hintsUsed >= 1, "hint telt");

  const remBefore = st.remaining;
  await page.evaluate(async () => {
    const api = window.__mahjongTest;
    const eng = window.MahjongEngine;
    const cur = api.getState();
    const hint = eng.findHint(eng.getLayout(cur.layoutId).slots, cur.tiles);
    if (hint) {
      api.playPair(hint[0], hint[1]);
      await new Promise((r) => setTimeout(r, 350));
    }
  });
  const remAfterMatch = await page.evaluate(
    () => window.__mahjongTest.getState().remaining
  );
  assert.equal(remAfterMatch, remBefore - 2);

  await page.click("#btn-undo");
  await sleep(120);
  st = await page.evaluate(() => window.__mahjongTest.getState());
  assert.ok(st.undosUsed >= 1);
  assert.equal(st.remaining, remBefore);

  await page.click("#btn-shuffle");
  await sleep(120);
  st = await page.evaluate(() => window.__mahjongTest.getState());
  assert.ok(st.shufflesLeft < 3);

  // Simuleer top-10 score-invoer voor schildpad (winst-pad)
  const submitted = await page.evaluate(async () => {
    return window.__mahjongTest.submitScore("schildpad", "MjSolo", 125000, 1, 0);
  });
  assert.equal(submitted.saved, true);
  await page.click("#btn-play-home");
  await page.waitForSelector("#screen-start.active");
  await page.click("#btn-top10");
  await page.waitForSelector("#top10-overlay:not([hidden])");
  // Kies schildpad-chip
  await page.locator('#top10-layout-chips [data-layout="schildpad"]').click();
  await sleep(200);
  const listText = await page.locator("#top10-list").textContent();
  assert.ok(/MjSolo/.test(listText || ""), `top10 bevat MjSolo: ${listText}`);

  await page.click("#btn-top10-close");
  await page.click("#btn-other-games");
  await page.waitForSelector("#other-games-overlay:not([hidden])");
  const links = await page.locator("#other-games-overlay a").allTextContents();
  assert.ok(links.some((t) => /Memory/i.test(t)));
  assert.ok(links.some((t) => /Yahtzee/i.test(t)));
  assert.ok(links.some((t) => /Schuifspel/i.test(t)));

  console.log("mahjong playwright OK", finished, submitted);
  await browser.close();
  server.close();
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
