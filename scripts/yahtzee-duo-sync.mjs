/**
 * Playwright: Yahtzee duo via kamer-flow (twee aparte browsercontexts).
 * Dekking: connect, dobbel/hold/score-sync, HUD, rematch, reconnect/resync, room-link.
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

async function seed(context, name) {
  const hash = passHash(name, "testpass1");
  await context.addInitScript(
    ({ hash, name }) => {
      localStorage.setItem(
        "dream-memory-players-v1",
        JSON.stringify({
          lastPlayer: name,
          accounts: {
            [name]: {
              passHash: hash,
              createdAt: Date.now(),
              email: `${name.toLowerCase()}@example.com`,
            },
          },
        })
      );
      localStorage.setItem("yahtzee-install-dismiss-v1", "1");
    },
    { hash, name }
  );
}

async function waitPlay(page) {
  await page.waitForSelector("#screen-play.active", { timeout: 20000 });
}

async function waitScoring(page) {
  await page.waitForFunction(
    () => window.__yahtzeeTest?.getState?.()?.phase === "scoring",
    null,
    { timeout: 8000 }
  );
}

async function main() {
  const { server, base } = await startServer();
  const browser = await chromium.launch({ headless: true });

  const ctxHost = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const ctxGuest = await browser.newContext({ viewport: { width: 390, height: 844 } });
  await seed(ctxHost, "YzHost");
  await seed(ctxGuest, "YzGast");

  const host = await ctxHost.newPage();
  const guest = await ctxGuest.newPage();
  host.on("pageerror", (e) => console.log("HOSTERR", e.message));
  guest.on("pageerror", (e) => console.log("GUESTERR", e.message));

  await host.goto(`${base}/yahtzee/`, { waitUntil: "networkidle" });
  await guest.goto(`${base}/yahtzee/`, { waitUntil: "networkidle" });
  await host.waitForSelector("#screen-start.active");
  await guest.waitForSelector("#screen-start.active");

  // Geen lokale hot-seat in het menu
  assert.equal(await host.locator("#btn-hotseat").count(), 0);
  assert.equal(await host.locator("#btn-duo").innerText(), "Twee spelers");

  await host.click("#btn-duo");
  await host.waitForSelector("#screen-duo.active");
  assert.match(await host.locator("#screen-duo h2").innerText(), /Twee spelers/i);
  await host.click("#btn-host");
  await host.waitForFunction(() => {
    const t = document.getElementById("duo-room-code")?.textContent || "";
    return t.length === 6 && t !== "······";
  });
  const code = (await host.locator("#duo-room-code").innerText()).trim();
  assert.equal(code.length, 6);
  await host.waitForSelector("#duo-share-link:not([hidden])");
  const shareLink = await host.locator("#duo-share-link").innerText();
  assert.match(shareLink, new RegExp(`[?&]room=${code}`, "i"));
  assert.equal(await host.locator("#btn-copy-link").isVisible(), true);

  // Gast joint via deelbare link (?room=)
  await guest.goto(`${base}/yahtzee/?room=${code}`, { waitUntil: "networkidle" });
  await waitPlay(host);
  await waitPlay(guest);

  const namesHost = await host.evaluate(() => window.__yahtzeeTest.getState().playerNames);
  const namesGuest = await guest.evaluate(() => window.__yahtzeeTest.getState().playerNames);
  assert.deepEqual(namesHost, ["YzHost", "YzGast"]);
  assert.deepEqual(namesGuest, ["YzHost", "YzGast"]);

  // Host gooit — knop uit tijdens animatie; beide wachten op einde
  const hostRoll = host.locator("#btn-roll");
  await hostRoll.click();
  assert.equal(await hostRoll.isDisabled(), true, "host Gooi uit tijdens rol");
  await waitScoring(host);
  await guest.waitForFunction(
    () => {
      const st = window.__yahtzeeTest?.getState?.();
      return st && st.hasRolled && st.phase === "scoring";
    },
    null,
    { timeout: 8000 }
  );
  await host.waitForTimeout(100);
  await guest.waitForTimeout(100);

  const hostDice = await host.evaluate(() => window.__yahtzeeTest.getState().dice);
  const guestDice = await guest.evaluate(() => window.__yahtzeeTest.getState().dice);
  assert.deepEqual(guestDice, hostDice, "dobbelstenen synchroon na worp");

  const hostShown = await host.evaluate(() =>
    [...document.querySelectorAll("#dice-row .die")].map((el) => Number(el.dataset.value))
  );
  const guestShown = await guest.evaluate(() =>
    [...document.querySelectorAll("#dice-row .die")].map((el) => Number(el.dataset.value))
  );
  assert.deepEqual(hostShown, hostDice, "host getoonde ogen = worp");
  assert.deepEqual(guestShown, guestDice, "guest getoonde ogen = worp");

  // Host houdt steen 0 vast
  await host.locator('.die[data-index="0"]').click();
  await host.waitForTimeout(300);
  const hostHeld = await host.evaluate(() => window.__yahtzeeTest.getState().held);
  const guestHeld = await guest.evaluate(() => window.__yahtzeeTest.getState().held);
  assert.deepEqual(guestHeld, hostHeld, "hold synchroon");
  assert.equal(hostHeld[0], true);

  // Host scoort eerste open vak
  await host.evaluate(() => {
    const st = window.__yahtzeeTest.getState();
    const open = window.YahtzeeScores.openCategories(st.sheets[0]);
    window.__yahtzeeTest.score(open[0]);
  });
  await host.waitForTimeout(400);
  await guest.waitForTimeout(200);

  const hostActive = await host.evaluate(() => window.__yahtzeeTest.getState().activePlayer);
  const guestActive = await guest.evaluate(() => window.__yahtzeeTest.getState().activePlayer);
  assert.equal(hostActive, 1);
  assert.equal(guestActive, 1);

  // Resync-knop + HUD
  assert.equal(await host.locator("#btn-duo-resync").isVisible(), true);
  assert.equal(await guest.locator("#btn-duo-resync").isVisible(), true);
  const hostHud = await host.locator("#duo-link-hud").innerText();
  assert.match(hostHud, /verbonden/i);
  assert.match(hostHud, /seq/i);

  // Reconnect/resync: guest divergeren, dan Opnieuw synchroniseren
  await guest.evaluate(() => {
    window.__yahtzeeTest.forceDice([6, 6, 6, 6, 6]);
  });
  const diverged = await guest.evaluate(() => window.__yahtzeeTest.getState().dice);
  assert.deepEqual(diverged, [6, 6, 6, 6, 6]);
  await guest.click("#btn-duo-resync");
  await guest.waitForFunction(
    () => {
      const st = window.__yahtzeeTest?.getState?.();
      return st && st.activePlayer === 1 && JSON.stringify(st.dice) !== JSON.stringify([6, 6, 6, 6, 6]);
    },
    null,
    { timeout: 8000 }
  );
  const hostAfterResync = await host.evaluate(() => window.__yahtzeeTest.getState());
  const guestAfterResync = await guest.evaluate(() => window.__yahtzeeTest.getState());
  assert.deepEqual(guestAfterResync.dice, hostAfterResync.dice, "resync herstelt dice");
  assert.equal(guestAfterResync.activePlayer, hostAfterResync.activePlayer);
  assert.equal(guestAfterResync.duoSeq, hostAfterResync.duoSeq);

  // Speel tot einde (host-authoritative snapshots) + rematch
  await host.evaluate(() => window.__yahtzeeTest.fillRemainingWithZero());
  await host.waitForSelector("#screen-win.active", { timeout: 10000 });
  await guest.waitForSelector("#screen-win.active", { timeout: 10000 });
  assert.equal(await host.locator("#btn-win-again").innerText(), "Nog een keer");
  assert.equal(await guest.locator("#btn-win-again").innerText(), "Nog een keer");

  await guest.click("#btn-win-again");
  await host.waitForSelector("#screen-play.active", { timeout: 10000 });
  await guest.waitForSelector("#screen-play.active", { timeout: 10000 });
  const rematchHost = await host.evaluate(() => window.__yahtzeeTest.getState());
  const rematchGuest = await guest.evaluate(() => window.__yahtzeeTest.getState());
  assert.equal(rematchHost.mode, "duo");
  assert.equal(rematchGuest.mode, "duo");
  assert.equal(rematchHost.activePlayer, 0);
  assert.equal(rematchGuest.activePlayer, 0);
  assert.equal(rematchHost.hasRolled, false);
  assert.equal(rematchGuest.hasRolled, false);
  assert.deepEqual(rematchHost.playerNames, ["YzHost", "YzGast"]);
  assert.deepEqual(rematchGuest.playerNames, ["YzHost", "YzGast"]);
  assert.match(await host.locator("#duo-link-hud").innerText(), /verbonden|seq/i);

  // Verborgen hotseat-URL blijft werken (niet in menu)
  const ctxLocal = await browser.newContext({ viewport: { width: 390, height: 844 } });
  await seed(ctxLocal, "YzLocal");
  const local = await ctxLocal.newPage();
  await local.goto(`${base}/yahtzee/?hotseat=1&p2=GastTest`, { waitUntil: "networkidle" });
  await local.waitForSelector("#screen-play.active", { timeout: 10000 });
  const localState = await local.evaluate(() => window.__yahtzeeTest.getState());
  assert.equal(localState.mode, "hotseat");
  assert.deepEqual(localState.playerNames, ["YzLocal", "GastTest"]);

  console.log("yahtzee-duo-sync.mjs: OK (kamer + rematch + reconnect + room-link)");
  await browser.close();
  server.close();
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
