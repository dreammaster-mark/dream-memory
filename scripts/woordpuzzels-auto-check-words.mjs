/**
 * Playwright: Woordpuzzels 2026040
 * - Auto-check zodra alle letters vol zijn (geen dubbele Enter)
 * - Woord toevoegen: fout/goed wachtwoord
 * - Samenvoegen gedeelde woorden met ingebouwde lijst
 * - Lijstwoorden (o.a. EL) altijd goedgekeurd ondanks NL_BANNED
 * - Ongeldig/banned woord: melding + rij wist na 5 s
 * - Alle 2- en 3-letterlijstwoorden passeren guessIsBanned
 */
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { createHash, randomBytes } from "node:crypto";
import { extname, join } from "node:path";
import { chromium } from "playwright";
import assert from "node:assert/strict";

const ROOT = new URL("..", import.meta.url).pathname;
const EXPECTED_VERSION = "2026040";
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
  assert.match(label, /2026040/);
  const duoHint = await page.locator("#duo-version-hint").innerText();
  assert.equal(duoHint, "2026040");

  // ——— Lijst-first: EL + alle 2/3-letter woorden ———
  console.log("  lijstwoorden vs ban-heuristiek…");
  const listCheck = await page.evaluate(() => {
    const t = window.__woordTest;
    const elInList = t.allKnownWordsForLen(2).has("EL");
    const elBannedHeuristic =
      typeof window.isBannedGuess === "function" && window.isBannedGuess("EL");
    const elGameBanned = t.guessIsBanned("EL");
    const failed = [];
    for (const len of [2, 3]) {
      for (const w of t.wordList(len)) {
        if (t.guessIsBanned(w)) failed.push(w);
      }
    }
    return {
      elInList,
      elBannedHeuristic,
      elGameBanned,
      failed,
      list2: t.wordList(2).length,
      list3: t.wordList(3).length,
    };
  });
  assert.equal(listCheck.elInList, true, "EL moet in 2-letterlijst staan");
  assert.equal(
    listCheck.elBannedHeuristic,
    true,
    "EL blijft in NL_BANNED (heuristiek) — whitelist moet redden"
  );
  assert.equal(listCheck.elGameBanned, false, "EL mag niet geweigerd worden door het spel");
  assert.deepEqual(
    listCheck.failed,
    [],
    `lijstwoorden onterecht geweigerd: ${listCheck.failed.join(",")}`
  );
  assert.ok(listCheck.list2 >= 80, "2-letterlijst verwacht");
  assert.ok(listCheck.list3 >= 30, "3-letterlijst verwacht");

  // Speel EL: geen ban-melding, wel score/rij-vooruit
  await page.evaluate(() => {
    window.__woordTest.startRoundWithSecret("IK");
  });
  await page.waitForSelector("#screen-play.active, #screen-play:not([hidden])");
  for (const ch of "EL") {
    await page.evaluate((letter) => window.__woordTest.handleKey(letter), ch);
  }
  await page.waitForFunction(() => window.__woordTest.getBoardState().row === 1, null, {
    timeout: 3000,
  });
  const afterEl = await page.evaluate(() => window.__woordTest.getBoardState());
  assert.equal(afterEl.row, 1, "EL moet als geldige gok tellen");
  assert.equal(afterEl.finished, false);
  assert.ok(
    !/namen|afkortingen|romeinse/i.test(afterEl.playStatus || ""),
    "geen ban-melding voor EL"
  );

  // ——— Ongeldig (banned, niet in lijst): melding + auto-wis 5s ———
  console.log("  banned woord auto-wis…");
  await page.evaluate(() => {
    window.__woordTest.startRoundWithSecret("IK");
  });
  // "XL" is Romeins/banned en niet in de 2-letter woordenlijst
  const xlMeta = await page.evaluate(() => {
    const t = window.__woordTest;
    return {
      inList: t.allKnownWordsForLen(2).has("XL"),
      banned: t.guessIsBanned("XL"),
      clearMs: t.BANNED_CLEAR_MS,
    };
  });
  assert.equal(xlMeta.inList, false, "XL mag niet in de lijst");
  assert.equal(xlMeta.banned, true, "XL moet geweigerd worden");
  assert.equal(xlMeta.clearMs, 5000);

  for (const ch of "XL") {
    await page.evaluate((letter) => window.__woordTest.handleKey(letter), ch);
  }
  await page.waitForFunction(
    () => {
      const s = window.__woordTest.getBoardState();
      return /namen|afkortingen|romeinse/i.test(s.playStatus || "");
    },
    null,
    { timeout: 3000 }
  );
  const bannedState = await page.evaluate(() => window.__woordTest.getBoardState());
  assert.equal(bannedState.row, 0, "banned gok verbruikt geen poging");
  assert.equal(bannedState.bannedClearTimerActive, true);
  assert.match(
    bannedState.playStatus,
    /Namen, afkortingen en Romeinse cijfers zijn niet toegestaan/i
  );
  // Letters nog zichtbaar tot de timer
  assert.match(bannedState.currentGuess.replace(/ /g, ""), /XL/);

  await page.waitForFunction(
    () => {
      const s = window.__woordTest.getBoardState();
      return (
        !s.bannedClearTimerActive &&
        s.currentGuess.replace(/ /g, "") === "" &&
        (s.playStatus || "") === ""
      );
    },
    null,
    { timeout: 7000 }
  );
  const cleared = await page.evaluate(() => window.__woordTest.getBoardState());
  assert.equal(cleared.row, 0);
  assert.equal(cleared.currentGuess.replace(/ /g, ""), "");
  assert.equal(cleared.playStatus, "");

  // Timer opruimen bij typen vóór 5s
  console.log("  timer cancel bij typen…");
  for (const ch of "XL") {
    await page.evaluate((letter) => window.__woordTest.handleKey(letter), ch);
  }
  await page.waitForFunction(
    () => window.__woordTest.getBoardState().bannedClearTimerActive === true,
    null,
    { timeout: 3000 }
  );
  await page.evaluate(() => window.__woordTest.handleKey("BACKSPACE"));
  const afterType = await page.evaluate(() => window.__woordTest.getBoardState());
  assert.equal(afterType.bannedClearTimerActive, false, "typen/wissen annuleert auto-wis");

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

  console.log("OK woordpuzzels auto-check + validatie 2026040");
  await browser.close();
  server.close();
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
