/**
 * Playwright: solo Yahtzee tot einde + top-10 invoer + dobbel-animatie/ogen.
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

const PIP_COUNTS = { 1: 1, 2: 2, 3: 3, 4: 4, 5: 5, 6: 6 };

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

async function main() {
  const { server, base } = await startServer();
  const browser = await chromium.launch({ headless: true });
  const context = await browser.newContext({
    viewport: { width: 390, height: 844 },
  });
  const hash = passHash("YzSolo", "testpass1");
  await context.addInitScript(
    ({ hash }) => {
      localStorage.setItem(
        "dream-memory-players-v1",
        JSON.stringify({
          lastPlayer: "YzSolo",
          accounts: {
            YzSolo: { passHash: hash, createdAt: Date.now(), email: "yzsolo@example.com" },
          },
        })
      );
      localStorage.setItem("yahtzee-install-dismiss-v1", "1");
    },
    { hash }
  );

  const page = await context.newPage();
  page.on("pageerror", (err) => console.log("PAGEERROR", err.message));
  await page.goto(`${base}/yahtzee/`, { waitUntil: "networkidle" });
  await page.waitForSelector("#screen-start.active", { timeout: 10000 });

  const ver = await page.evaluate(async () => {
    const r = await fetch("./version.json", { cache: "no-store" });
    return (await r.json()).version;
  });
  assert.equal(ver, "2026.0002");

  await page.click("#btn-solo");
  await page.waitForSelector("#screen-play.active");

  // Echte worp: Gooi uit tijdens animatie, daarna ogen = worp
  const rollBtn = page.locator("#btn-roll");
  assert.equal(await rollBtn.isDisabled(), false);
  await rollBtn.click();
  await page.waitForFunction(
    () => document.getElementById("btn-roll")?.disabled === true,
    null,
    { timeout: 2000 }
  );
  await page.waitForFunction(
    () => {
      const st = window.__yahtzeeTest?.getState?.();
      const btn = document.getElementById("btn-roll");
      return st && st.hasRolled && st.phase === "scoring" && btn && !btn.disabled;
    },
    null,
    { timeout: 5000 }
  );

  const afterRoll = await page.evaluate(() => {
    const st = window.__yahtzeeTest.getState();
    const diceEls = [...document.querySelectorAll("#dice-row .die")];
    return {
      stateDice: st.dice,
      shown: diceEls.map((el) => {
        const value = Number(el.dataset.value);
        const face = el.querySelector(`.die-face[data-face="${value}"]`);
        const pipOn = face ? face.querySelectorAll(".pip.on").length : -1;
        return { value, pipOn, faces: el.querySelectorAll(".die-face").length };
      }),
    };
  });
  assert.equal(afterRoll.shown.length, 5);
  for (let i = 0; i < 5; i++) {
    assert.equal(afterRoll.shown[i].value, afterRoll.stateDice[i], `steen ${i} data-value`);
    assert.equal(afterRoll.shown[i].faces, 6, `steen ${i} heeft 6 vlakken`);
    assert.equal(
      afterRoll.shown[i].pipOn,
      PIP_COUNTS[afterRoll.stateDice[i]],
      `steen ${i} ogen op resultaatvlak`
    );
  }

  // Speel alle 13 beurten via test-hook (snelle deterministische route)
  await page.evaluate(() => {
    const keys = window.YahtzeeScores.ALL_KEYS;
    for (let t = 0; t < 13; t++) {
      window.__yahtzeeTest.forceDice([6, 6, 6, 6, 6]);
      const open = window.YahtzeeScores.openCategories(window.__yahtzeeTest.getState().sheets[0]);
      window.__yahtzeeTest.score(open[0]);
    }
  });

  await page.waitForSelector("#screen-win.active", { timeout: 8000 });
  const detail = await page.locator("#win-detail").innerText();
  assert.match(detail, /YzSolo/);
  assert.match(detail, /\d+/);

  await page.waitForTimeout(1500);
  await page.click("#btn-win-top10");
  await page.waitForSelector("#top10-overlay:not([hidden])");
  await page.click("#btn-top10-refresh");
  await page.waitForTimeout(1500);
  const listText = await page.locator("#top10-list").innerText();
  assert.match(listText, /YzSolo/);

  // Geen horizontaal scrollen op speelscherm
  await page.click("#btn-top10-close");
  await page.click("#btn-win-home");
  await page.click("#btn-solo");
  await page.waitForSelector("#screen-play.active");
  const overflow = await page.evaluate(() => {
    return document.documentElement.scrollWidth > document.documentElement.clientWidth + 1;
  });
  assert.equal(overflow, false, "geen horizontaal scrollen");

  console.log("yahtzee-solo-playwright.mjs: OK");
  await browser.close();
  server.close();
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
