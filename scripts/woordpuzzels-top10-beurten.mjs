/**
 * Woordpuzzels 2026038 — top 10: eerst beurten, dan tijd + oude-data-compat.
 * Node unit checks via Playwright-hooks op een lokale static server.
 */
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { extname, join } from "node:path";
import { chromium } from "playwright";
import assert from "node:assert/strict";

const ROOT = new URL("..", import.meta.url).pathname;
const EXPECTED_VERSION = "2026038";
const MIME = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json",
  ".png": "image/png",
  ".webmanifest": "application/manifest+json",
};

function startServer() {
  const server = createServer(async (req, res) => {
    try {
      let urlPath = decodeURIComponent((req.url || "/").split("?")[0]);
      if (urlPath.endsWith("/")) urlPath += "index.html";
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

async function dismissChrome(page) {
  await page.evaluate(() => {
    try {
      localStorage.setItem("woordpuzzels-install-dismiss-v1", "1");
    } catch {
      /* ignore */
    }
    for (const id of ["install-banner", "start-install-card", "start-update-card"]) {
      const el = document.getElementById(id);
      if (el) {
        el.hidden = true;
        el.setAttribute("hidden", "");
      }
    }
  });
}

async function login(page, name, pass, email) {
  await page.waitForTimeout(300);
  const overlay = page.locator("#auth-overlay");
  if (!(await overlay.isVisible())) return;
  await page.fill("#auth-name", name);
  await page.fill("#auth-pass", pass);
  const emailField = page.locator("#auth-field-email");
  if (await emailField.isVisible()) {
    await page.fill("#auth-email", email);
  }
  await page.click("#btn-auth-ok");
  await page.waitForFunction(
    () => document.getElementById("auth-overlay")?.hasAttribute("hidden"),
    null,
    { timeout: 10000 }
  );
}

async function main() {
  const { server, base } = await startServer();
  const browser = await chromium.launch({ headless: true });
  const page = await browser.newPage();
  page.on("pageerror", (err) => console.log("PAGEERROR", err.message));

  try {
    await page.goto(`${base}/woordpuzzels/`, { waitUntil: "networkidle" });
    await login(page, "SortA", "geheim1", "sorta@example.com");
    await dismissChrome(page);

    const ver = await page.evaluate(async () => {
      const r = await fetch("./version.json", { cache: "no-store" });
      return (await r.json()).version;
    });
    assert.equal(ver, EXPECTED_VERSION);

    const sortResult = await page.evaluate(() => {
      const t = window.__woordTest;
      const entries = [
        { name: "fast-time", timeMs: 5000, attempts: 4 },
        { name: "few-turns", timeMs: 20000, attempts: 2 },
        { name: "mid", timeMs: 9000, attempts: 3 },
        { name: "same-turns-slower", timeMs: 15000, attempts: 2 },
        { name: "legacy", timeMs: 6000 }, // geen attempts
        { name: "legacy-slow", timeMs: 8000 }, // geen attempts
      ];
      const ordered = [...entries].sort(t.compareTopEntries).map((e) => e.name);
      const boards = t.sanitizeTopBoards({
        boards: {
          "5": [
            { name: "Ok", timeMs: 12000, attempts: 3, at: "2026-01-01T00:00:00.000Z" },
            { name: "Oud", timeMs: 10000 }, // legacy zonder attempts — mag niet weg
            { name: "BadTime", timeMs: 100, attempts: 1 }, // te snel
            { name: "BadAtt", timeMs: 12000, attempts: 99 }, // ongeldig → zonder attempts bewaren
            { name: "", timeMs: 12000, attempts: 2 },
          ],
        },
      });
      const five = boards["5"].map((e) => ({
        name: e.name,
        attempts: e.attempts ?? null,
        timeMs: e.timeMs,
      }));

      const merged = t.mergeTopBoards(
        {
          "2": [],
          "3": [],
          "4": [],
          "5": [
            { name: "Alice", timeMs: 8000, attempts: 4 },
            { name: "Bob", timeMs: 20000, attempts: 2 },
          ],
          "6": [],
          "7": [],
          "8": [],
        },
        {
          "2": [],
          "3": [],
          "4": [],
          "5": [
            { name: "Alice", timeMs: 25000, attempts: 1 }, // beter op beurten
            { name: "Carol", timeMs: 7000 }, // legacy
          ],
          "6": [],
          "7": [],
          "8": [],
        }
      );
      const mergedNames = merged["5"].map((e) => e.name);
      return {
        ordered,
        five,
        mergedNames,
        formatUnknown: t.formatAttempts(undefined),
        formatThree: t.formatAttempts(3),
      };
    });

    // 2 beurten: 15s vóór 20s; daarna 3, 4 beurten; legacy zonder beurten achteraan
    assert.deepEqual(sortResult.ordered, [
      "same-turns-slower",
      "few-turns",
      "mid",
      "fast-time",
      "legacy",
      "legacy-slow",
    ]);
    assert.equal(sortResult.formatUnknown, "?");
    assert.equal(sortResult.formatThree, "3");

    const names = sortResult.five.map((e) => e.name);
    assert.ok(names.includes("Ok"), "geldige score blijft");
    assert.ok(names.includes("Oud"), "oude score zonder beurten blijft");
    assert.ok(!names.includes("BadTime"), "onrealistische tijd weg");
    assert.ok(!names.includes(""), "lege naam weg");
    const oud = sortResult.five.find((e) => e.name === "Oud");
    assert.equal(oud.attempts, null);
    // BadAtt: attempts 99 → genormaliseerd weg, entry blijft als legacy
    const badAtt = sortResult.five.find((e) => e.name === "BadAtt");
    assert.ok(badAtt, "ongeldige beurten → entry blijft zonder beurten");
    assert.equal(badAtt.attempts, null);

    // Na merge: Alice met 1 beurt wint van Alice met 4; legacy achteraan
    assert.deepEqual(sortResult.mergedNames, ["Alice", "Bob", "Carol"]);
    assert.equal(
      (
        await page.evaluate(() => {
          const m = window.__woordTest.mergeTopBoards(
            {
              "5": [{ name: "Alice", timeMs: 8000, attempts: 4 }],
            },
            {
              "5": [{ name: "Alice", timeMs: 25000, attempts: 1 }],
            }
          );
          return m["5"][0];
        })
      ).attempts,
      1
    );

    // UI: lead + kolommen (wacht tot refresh klaar is, dan lokaal injecteren)
    await page.locator("#btn-top10").click({ force: true });
    await page.waitForSelector("#top10-overlay:not([hidden])");
    await page.click('#top10-size-chips .length-chip[data-length="5"]');
    await page.evaluate(() => window.__woordTest.refreshTop10({ silent: true }));
    await page.evaluate(() => {
      window.__woordTest.applyTopBoardsForTest({
        boards: {
          "5": [
            { name: "UiFast", timeMs: 18000, attempts: 2 },
            { name: "UiOld", timeMs: 9000 },
            { name: "UiSlow", timeMs: 7000, attempts: 5 },
          ],
        },
      });
    });
    const lead = await page.locator("#top10-lead").innerText();
    assert.match(lead, /beurten/i);
    assert.match(lead, /tijd/i);
    const listText = await page.locator("#top10-list").innerText();
    assert.match(listText, /Beurten/i);
    assert.match(listText, /UiFast/);
    assert.match(listText, /\?/); // legacy als onbekend
    // Volgorde: 2 beurten vóór 5 beurten vóór legacy
    const posFast = listText.indexOf("UiFast");
    const posSlow = listText.indexOf("UiSlow");
    const posLeg = listText.indexOf("UiOld");
    assert.ok(posFast < posSlow, "minder beurten eerst");
    assert.ok(posSlow < posLeg, "legacy achteraan");

    // Nieuwe score alleen in top 10 als volgorde het toelaat
    const qualify = await page.evaluate(() => {
      const t = window.__woordTest;
      const empty = t.sanitizeTopBoards({ boards: {} });
      const boards = {
        ...empty,
        "5": Array.from({ length: 10 }, (_, i) => ({
          name: `P${i}`,
          timeMs: 10000 + i * 100,
          attempts: 2,
        })),
      };
      const worse = t.mergeTopBoards(boards, {
        ...empty,
        "5": [{ name: "ZNew", timeMs: 5000, attempts: 6 }],
      });
      const better = t.mergeTopBoards(boards, {
        ...empty,
        "5": [{ name: "ZNew", timeMs: 9000, attempts: 1 }],
      });
      return {
        worseIn: worse["5"].some((e) => e.name === "ZNew"),
        betterIn: better["5"].some((e) => e.name === "ZNew"),
        betterRank: better["5"].findIndex((e) => e.name === "ZNew") + 1,
      };
    });
    assert.equal(qualify.worseIn, false, "slechtere beurten komt niet in top 10");
    assert.equal(qualify.betterIn, true, "minder beurten komt wél binnen");
    assert.equal(qualify.betterRank, 1);

    console.log("OK woordpuzzels top10 beurten (2026038)");
  } finally {
    await browser.close();
    server.close();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
