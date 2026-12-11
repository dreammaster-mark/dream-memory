/**
 * Playwright: Woordpuzzels 2026037
 * - Auto-check zodra alle letters vol zijn (geen dubbele Enter)
 * - Woord toevoegen: fout/goed wachtwoord
 * - Samenvoegen gedeelde woorden met ingebouwde lijst
 */
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { createHash, randomBytes } from "node:crypto";
import { extname, join } from "node:path";
import { chromium } from "playwright";
import assert from "node:assert/strict";

const ROOT = new URL("..", import.meta.url).pathname;
const EXPECTED_VERSION = "2026037";
const WORDS_REMOTE = "https://jsonstorage.com/LbXnMXdebaUg7v";
const ADD_PASS = "qwerty12";
const ADD_PASS_HASH =
  "9c6d405bba2db24bfbd22fc7ff74b39bd9c5e9c6ce66299c6519be517e6ed7c6";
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
    { timeout: 8000 }
  );
}

function uniqueTestWord(len = 6) {
  const letters = "BCDFGHJKLMNPQRSTVWXZ";
  for (let attempt = 0; attempt < 40; attempt++) {
    const bytes = randomBytes(len);
    let w = "";
    for (let i = 0; i < len; i++) w += letters[bytes[i] % letters.length];
    if (!/[AEIOU]/.test(w)) return w;
  }
  return `ZQ${randomBytes(2).toString("hex").toUpperCase().slice(0, len - 2)}`;
}

async function main() {
  const hashCheck = createHash("sha256").update(ADD_PASS).digest("hex");
  assert.equal(hashCheck, ADD_PASS_HASH, "SHA-256 van qwerty12 moet matchen");

  const { server, base } = await startServer();
  const browser = await chromium.launch({ headless: true });
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const page = await ctx.newPage();
  page.on("pageerror", (err) => console.log("PAGEERROR", err.message));

  const player = `WpA${Date.now().toString(36).slice(-4)}`;
  await page.goto(`${base}/woordpuzzels/`, { waitUntil: "networkidle" });
  await login(page, player, "geheim1", `${player.toLowerCase()}@example.com`);
  await dismissChrome(page);

  const ver = await page.evaluate(async () => {
    const r = await fetch("./version.json", { cache: "no-store" });
    return (await r.json()).version;
  });
  assert.equal(ver, EXPECTED_VERSION);
  const label = await page.locator("#app-version-label").innerText();
  assert.match(label, /2026037/);
  const duoHint = await page.locator("#duo-version-hint").innerText();
  assert.equal(duoHint, "2026037");

  // ——— Auto-check ———
  console.log("  auto-check…");
  await page.evaluate(() => {
    window.__woordTest.startRoundWithSecret("BAARD");
  });
  await page.waitForSelector("#screen-play.active, #screen-play:not([hidden])");

  const before = await page.evaluate(() => window.__woordTest.getBoardState());
  assert.equal(before.row, 0);
  assert.equal(before.secret, "BAARD");

  for (const ch of "BAARD") {
    await page.evaluate((letter) => window.__woordTest.handleKey(letter), ch);
  }

  await page.waitForFunction(
    () => {
      const s = window.__woordTest.getBoardState();
      return s.finished === true || s.row > 0;
    },
    null,
    { timeout: 3000 }
  );
  const afterFill = await page.evaluate(() => window.__woordTest.getBoardState());
  assert.equal(afterFill.finished, true, "vol woord moet auto-controleren en winnen");
  assert.equal(afterFill.skipNextEnter, true);

  // Dubbele Enter mag niets tweede keer doen
  await page.evaluate(() => window.__woordTest.handleKey("ENTER"));
  const afterEnter = await page.evaluate(() => window.__woordTest.getBoardState());
  assert.equal(afterEnter.finished, true);
  assert.equal(afterEnter.skipNextEnter, false, "één Enter na auto-check wordt genegeerd");

  // ——— Fout wachtwoord ———
  console.log("  fout wachtwoord…");
  await page.click("#btn-result-home");
  await page.waitForSelector("#screen-start.active, #screen-start:not([hidden])");
  await page.click("#btn-add-word");
  await page.waitForSelector("#screen-add-word:not([hidden])");

  const candidate = uniqueTestWord(6);
  // Zorg dat het woord nog niet bekend is; anders opnieuw
  let testWord = candidate;
  for (let i = 0; i < 10; i++) {
    const known = await page.evaluate(
      (w) => window.__woordTest.allKnownWordsForLen(w.length).has(w),
      testWord
    );
    if (!known) break;
    testWord = uniqueTestWord(6);
  }

  const bad = await page.evaluate(
    async ({ word }) => window.__woordTest.addSharedWord(word, "verkeerd"),
    { word: testWord }
  );
  assert.equal(bad.ok, false);
  assert.match(bad.error || "", /wachtwoord/i);

  const stillMissing = await page.evaluate(
    (w) => !window.__woordTest.allKnownWordsForLen(w.length).has(w),
    testWord
  );
  assert.ok(stillMissing, "bij fout wachtwoord mag het woord niet in de lijst");

  // ——— Goed wachtwoord + merge ———
  console.log("  goed wachtwoord + merge…");
  const good = await page.evaluate(
    async ({ word, pass }) => window.__woordTest.addSharedWord(word, pass),
    { word: testWord, pass: ADD_PASS }
  );
  assert.equal(good.ok, true, JSON.stringify(good));
  assert.equal(good.word, testWord);

  const merged = await page.evaluate((w) => {
    const list = window.__woordTest.wordList(w.length);
    const shared = window.__woordTest.sharedWordList(w.length);
    return {
      inList: list.includes(w),
      inShared: shared.includes(w),
      // basislijst blijft aanwezig (niet vervangen)
      hasBuiltin: list.includes("BAARD") || list.length > 1,
      size: list.length,
    };
  }, testWord);
  assert.equal(merged.inList, true);
  assert.equal(merged.inShared, true);
  assert.ok(merged.hasBuiltin, "ingebouwde woorden blijven in de samengevoegde lijst");

  // UI-status na opslaan via overlay
  await page.fill("#add-word-input", testWord);
  await page.fill("#add-word-pass", "fout");
  await page.click("#btn-add-word-save");
  await page.waitForTimeout(400);
  const uiErr = await page.locator("#add-word-status").innerText();
  assert.match(uiErr, /wachtwoord|al in de lijst/i);

  // Refresh vanuit remote (best-effort; lokaal blijft sowieso)
  await page.evaluate(() => window.__woordTest.refreshSharedWords({ silent: true }));
  const afterRefresh = await page.evaluate(
    (w) => window.__woordTest.sharedWordList(w.length).includes(w),
    testWord
  );
  assert.equal(afterRefresh, true);

  // Remote bin bevat het woord of lokale fallback dekt het (netwerk mag falen in CI)
  try {
    const remote = await fetch(`${WORDS_REMOTE}?_=${Date.now()}`, {
      cache: "no-store",
    }).then((r) => r.json());
    const remoteList = remote?.words?.[String(testWord.length)] || [];
    if (Array.isArray(remoteList) && remoteList.includes(testWord)) {
      console.log("  remote bin bevat testwoord");
    } else {
      console.log("  remote bin nog zonder testwoord (lokaal wel OK)");
    }
  } catch {
    console.log("  remote bin niet bereikbaar in test — lokale merge OK");
  }

  // Auto-check op niet-winnend woord: rij schuift door, Enter erna skip
  console.log("  auto-check misser…");
  await page.click("#btn-add-word-back");
  await page.evaluate(() => {
    window.__woordTest.startRoundWithSecret("APPEL");
  });
  for (const ch of "BAARD") {
    await page.evaluate((letter) => window.__woordTest.handleKey(letter), ch);
  }
  await page.waitForFunction(() => window.__woordTest.getBoardState().row === 1, null, {
    timeout: 3000,
  });
  const miss = await page.evaluate(() => window.__woordTest.getBoardState());
  assert.equal(miss.row, 1);
  assert.equal(miss.finished, false);
  assert.equal(miss.skipNextEnter, true);
  await page.evaluate(() => window.__woordTest.handleKey("ENTER"));
  const missEnter = await page.evaluate(() => window.__woordTest.getBoardState());
  assert.equal(missEnter.row, 1, "Enter na auto-check mag geen tweede poging kosten");
  assert.equal(missEnter.finished, false);

  console.log("OK woordpuzzels auto-check + woorden 2026037");
  await browser.close();
  server.close();
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
