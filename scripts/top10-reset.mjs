/**
 * Playwright: top-10 reset-epoch — oude lokale scores worden gewist en niet
 * teruggesynct; nieuwe scores komen daarna normaal in de gedeelde bins.
 *
 * Start lokaal met bv.:
 *   python3 -m http.server 8765
 *   node scripts/top10-reset.mjs
 *
 * Of tegen live: TOP10_BASE=https://dreammaster-mark.github.io/dream-memory node scripts/top10-reset.mjs
 */
import { chromium } from "playwright";
import assert from "node:assert/strict";

const BASE = process.env.TOP10_BASE || "http://127.0.0.1:8765";
const MEM_REMOTE = "https://jsonstorage.com/X0tDzmhEcQVsgB";
const WP_REMOTE = "https://jsonstorage.com/Euuy41uqX9X71J";
const SCH_REMOTE = "https://jsonstorage.com/tSOTff_jl1vfQC";
const EXPECT_MEM = "2026.0020";
const EXPECT_WP = "2026039";
const EXPECT_SCH = "2026.0003";

async function fetchBin(url) {
  const res = await fetch(`${url}?_=${Date.now()}`, {
    cache: "no-store",
    headers: { Accept: "application/json" },
  });
  assert.equal(res.ok, true, `GET ${url}`);
  return res.json();
}

function countEntries(boards) {
  return Object.values(boards || {}).reduce(
    (n, list) => n + (Array.isArray(list) ? list.length : 0),
    0
  );
}

async function login(page, name, pass) {
  await page.waitForTimeout(400);
  const overlay = page.locator("#auth-overlay");
  if (await overlay.isVisible()) {
    await page.fill("#auth-name", name);
    await page.fill("#auth-pass", pass);
    const email = page.locator("#auth-email");
    if (await email.isVisible()) {
      await email.fill(`${name.toLowerCase()}@example.com`);
    }
    await page.click("#btn-auth-ok");
    await page.waitForFunction(
      () => document.getElementById("auth-overlay")?.hasAttribute("hidden"),
      null,
      { timeout: 10000 }
    );
  }
}

async function dismissChrome(page, dismissKey) {
  await page.evaluate((key) => {
    try {
      localStorage.setItem(key, "1");
    } catch {}
    const b = document.getElementById("install-banner");
    if (b) b.remove();
  }, dismissKey);
}

async function seedOldLocal(page, storageKey, boards) {
  await page.evaluate(
    ({ key, boards }) => {
      localStorage.setItem(
        key,
        JSON.stringify({ v: 1, resetEpoch: 0, boards })
      );
    },
    { key: storageKey, boards }
  );
}

async function main() {
  const browser = await chromium.launch({ headless: true });
  const stamp = Date.now();
  const unique = `R${String(stamp).slice(-6)}`;

  // ——— Memory ———
  {
    const ctx = await browser.newContext({ viewport: { width: 390, height: 844 } });
    const page = await ctx.newPage();
    await page.goto(`${BASE}/`, { waitUntil: "networkidle" });
    await dismissChrome(page, "dream-memory-install-dismiss-v1");
    await seedOldLocal(page, "dream-memory-top10-local-v1", {
      "4x4": [
        {
          name: "OudMem",
          timeMs: 5000,
          moves: 8,
          at: "2026-12-01T00:00:00.000Z",
        },
      ],
    });
    await page.reload({ waitUntil: "networkidle" });
    await login(page, `Mem${unique}`, "geheim1");
    const memVer = await page.evaluate(async () => {
      const r = await fetch("./version.json", { cache: "no-store" });
      return (await r.json()).version;
    });
    assert.equal(memVer, EXPECT_MEM);

    await page.waitForFunction(
      () => window.__memoryTest && typeof window.__memoryTest.refreshTop10 === "function"
    );
    // Marker: refreshTop10 mag spelersprofielen niet wissen
    await page.evaluate(() => {
      const raw = localStorage.getItem("dream-memory-players-v1");
      const store = raw ? JSON.parse(raw) : { lastPlayer: null, accounts: {} };
      store.accounts.KeepMe = {
        passHash: "keep",
        email: "keep@example.com",
        createdAt: Date.now(),
      };
      localStorage.setItem("dream-memory-players-v1", JSON.stringify(store));
    });
    await page.evaluate(() => window.__memoryTest.refreshTop10({ silent: true }));
    const afterRefresh = await page.evaluate(() => ({
      epoch: window.__memoryTest.getResetEpoch(),
      boards: window.__memoryTest.getTopBoards(),
      local: window.__memoryTest.readLocalTopStore(),
      players: localStorage.getItem("dream-memory-players-v1"),
    }));
    assert.equal(afterRefresh.epoch, 1);
    assert.ok(
      !(afterRefresh.boards["4x4"] || []).some((e) => e.name === "OudMem"),
      "old memory local wiped"
    );
    assert.equal(afterRefresh.local.resetEpoch, 1);
    assert.ok(
      !(afterRefresh.local.boards["4x4"] || []).some((e) => e.name === "OudMem")
    );
    assert.match(afterRefresh.players || "", /KeepMe/, "players profile preserved");

    const submitted = await page.evaluate(async (name) => {
      return window.__memoryTest.submitTopScore("4x4", name, 9000, 14);
    }, `Mem${unique}`);
    assert.equal(submitted.saved, true);
    assert.ok(submitted.rank >= 1 && submitted.rank <= 10);

    const bin = await fetchBin(MEM_REMOTE);
    assert.equal(bin.resetEpoch, 1);
    assert.equal(countEntries(bin.boards), 1);
    assert.equal(bin.boards["4x4"][0].name, `Mem${unique}`);
    assert.ok(!bin.boards["4x4"].some((e) => e.name === "OudMem"));
    await ctx.close();
  }

  // ——— Woordpuzzels ———
  {
    const ctx = await browser.newContext({ viewport: { width: 390, height: 844 } });
    const page = await ctx.newPage();
    await page.goto(`${BASE}/woordpuzzels/`, { waitUntil: "networkidle" });
    await dismissChrome(page, "woordpuzzels-install-dismiss-v1");
    await seedOldLocal(page, "woordpuzzels-top10-local-v1", {
      "5": [
        {
          name: "OudWp",
          timeMs: 12000,
          attempts: 3,
          at: "2026-12-01T00:00:00.000Z",
        },
      ],
    });
    await page.evaluate(() => {
      localStorage.setItem(
        "woordpuzzels-custom-words-v1",
        JSON.stringify({ "5": ["ZZZZZ"] })
      );
    });
    await page.reload({ waitUntil: "networkidle" });
    await login(page, `Wp${unique}`, "geheim1");
    const wpVer = await page.evaluate(async () => {
      const r = await fetch("./version.json", { cache: "no-store" });
      return (await r.json()).version;
    });
    assert.equal(wpVer, EXPECT_WP);

    await page.waitForFunction(
      () => window.__woordTest && typeof window.__woordTest.refreshTop10 === "function"
    );
    await page.evaluate(() => window.__woordTest.refreshTop10({ silent: true }));
    const afterRefresh = await page.evaluate(() => ({
      epoch: window.__woordTest.getResetEpoch(),
      boards: window.__woordTest.getTopBoards(),
      local: window.__woordTest.readLocalTopStore(),
      custom: localStorage.getItem("woordpuzzels-custom-words-v1"),
    }));
    assert.equal(afterRefresh.epoch, 1);
    assert.ok(
      !(afterRefresh.boards["5"] || []).some((e) => e.name === "OudWp"),
      "old woordpuzzels local wiped"
    );
    assert.match(afterRefresh.custom || "", /ZZZZZ/, "custom words preserved");

    const submitted = await page.evaluate(async (name) => {
      return window.__woordTest.submitTopScore(5, name, 15000, 4);
    }, `Wp${unique}`);
    assert.equal(submitted.saved, true);

    const bin = await fetchBin(WP_REMOTE);
    assert.equal(bin.resetEpoch, 1);
    assert.ok((bin.boards["5"] || []).some((e) => e.name === `Wp${unique}`));
    assert.ok(!(bin.boards["5"] || []).some((e) => e.name === "OudWp"));
    await ctx.close();
  }

  // ——— Schuifspel ———
  {
    const ctx = await browser.newContext({ viewport: { width: 390, height: 844 } });
    const page = await ctx.newPage();
    await page.goto(`${BASE}/schuifspel/`, { waitUntil: "networkidle" });
    await dismissChrome(page, "schuifspel-install-dismiss-v1");
    await seedOldLocal(page, "schuifspel-top10-local-v1", {
      "4": [
        {
          name: "OudSch",
          moves: 12,
          at: "2026-12-01T00:00:00.000Z",
        },
      ],
    });
    await page.reload({ waitUntil: "networkidle" });
    await login(page, `Sch${unique}`, "geheim1");
    const schVer = await page.evaluate(async () => {
      const r = await fetch("./version.json", { cache: "no-store" });
      return (await r.json()).version;
    });
    assert.equal(schVer, EXPECT_SCH);

    await page.waitForFunction(
      () => window.__schuifTest && typeof window.__schuifTest.refreshTop10 === "function"
    );
    await page.evaluate(() => window.__schuifTest.refreshTop10({ silent: true }));
    const afterRefresh = await page.evaluate(() => ({
      epoch: window.__schuifTest.getResetEpoch(),
      boards: window.__schuifTest.getTopBoards(),
      local: window.__schuifTest.readLocalTopStore(),
    }));
    assert.equal(afterRefresh.epoch, 1);
    assert.ok(
      !(afterRefresh.boards["4"] || []).some((e) => e.name === "OudSch"),
      "old schuifspel local wiped"
    );

    const submitted = await page.evaluate(async (name) => {
      return window.__schuifTest.submitScore(4, name, 42);
    }, `Sch${unique}`);
    assert.equal(submitted.saved, true);

    const bin = await fetchBin(SCH_REMOTE);
    assert.equal(bin.resetEpoch, 1);
    assert.ok((bin.boards["4"] || []).some((e) => e.name === `Sch${unique}`));
    assert.ok(!(bin.boards["4"] || []).some((e) => e.name === "OudSch"));
    await ctx.close();
  }

  await browser.close();
  console.log("OK top10-reset passed (epochs wiped local + new scores accepted)");
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
