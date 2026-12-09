/**
 * Playwright smoke test for schuifspel: auth, sizes, slide, win, shared top 10.
 */
import { chromium } from "playwright";
import assert from "node:assert/strict";

const BASE = process.env.SCHUIF_BASE || "http://127.0.0.1:8765/schuifspel/";
const REMOTE = "https://jsonstorage.com/tSOTff_jl1vfQC";

async function login(page, name, pass) {
  await page.waitForTimeout(400);
  const overlay = page.locator("#auth-overlay");
  if (await overlay.isVisible()) {
    await page.fill("#auth-name", name);
    await page.fill("#auth-pass", pass);
    await page.click("#btn-auth-ok");
    await page.waitForFunction(
      () => document.getElementById("auth-overlay")?.hasAttribute("hidden"),
      null,
      { timeout: 8000 }
    );
  }
}

async function main() {
  const browser = await chromium.launch({ headless: true });
  const contextA = await browser.newContext({
    viewport: { width: 390, height: 844 },
    userAgent:
      "Mozilla/5.0 (Linux; Android 13) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Mobile Safari/537.36",
  });
  const page = await contextA.newPage();
  page.on("pageerror", (err) => console.log("PAGEERROR", err.message));

  await page.goto(BASE, { waitUntil: "networkidle" });
  await login(page, "TestA", "geheim1");
  await page.waitForSelector("#screen-start.active");

  const ver = await page.evaluate(async () => {
    const r = await fetch("./version.json", { cache: "no-store" });
    return (await r.json()).version;
  });
  assert.equal(ver, "2026.0001");
  assert.ok(await page.locator('link[rel="manifest"]').count());

  for (const n of [4, 5, 6, 7, 8]) {
    await page.click(`.size-chip[data-size="${n}"]`);
    await page.click("#btn-start");
    await page.waitForSelector("#screen-play.active");
    const count = await page.locator(".slide-tile").count();
    assert.equal(count, n * n, `tiles for ${n}`);
    const numbers = await page.locator(".slide-tile:not(.is-empty)").allTextContents();
    assert.equal(numbers.length, n * n - 1);
    const nums = numbers.map((x) => Number(x)).sort((a, b) => a - b);
    assert.equal(nums[0], 10);
    assert.equal(nums[nums.length - 1], 10 + n * n - 2);
    const solved = await page.evaluate((sz) => {
      const tiles = [...document.querySelectorAll(".slide-tile")].map((el) =>
        el.classList.contains("is-empty") ? null : Number(el.textContent)
      );
      for (let i = 0; i < sz * sz - 1; i++) {
        if (tiles[i] !== 10 + i) return false;
      }
      return tiles[sz * sz - 1] === null;
    }, n);
    assert.equal(solved, false, `${n}x${n} must not start solved`);
    // Adjacent slide increments moves
    const moved = await page.evaluate(() => {
      const tiles = [...document.querySelectorAll(".slide-tile")];
      const emptyIdx = tiles.findIndex((t) => t.classList.contains("is-empty"));
      const n2 = Math.sqrt(tiles.length);
      const er = Math.floor(emptyIdx / n2);
      const ec = emptyIdx % n2;
      const candidates = [];
      for (const [dr, dc] of [
        [-1, 0],
        [1, 0],
        [0, -1],
        [0, 1],
      ]) {
        const r = er + dr;
        const c = ec + dc;
        if (r >= 0 && r < n2 && c >= 0 && c < n2) candidates.push(r * n2 + c);
      }
      return candidates[0] ?? -1;
    });
    assert.ok(moved >= 0);
    const before = Number(await page.locator("#hud-moves").innerText());
    await page.locator(`.slide-tile[data-index="${moved}"]`).click();
    const after = Number(await page.locator("#hud-moves").innerText());
    assert.equal(after, before + 1);
    await page.click("#btn-play-home");
    await page.waitForSelector("#screen-start.active");
  }

  // Win path + shared top 10
  await page.click('.size-chip[data-size="4"]');
  await page.evaluate(() => window.__schuifTest.setAlmostSolved(4));
  await page.waitForSelector("#screen-play.active");
  const emptyIdx = await page.evaluate(() =>
    [...document.querySelectorAll(".slide-tile")].findIndex((t) =>
      t.classList.contains("is-empty")
    )
  );
  // Empty is at index 14; tile 15 (last number) is at 15 — click index 15
  await page.locator(`.slide-tile[data-index="${emptyIdx + 1}"]`).click();
  await page.waitForSelector("#screen-win.active", { timeout: 5000 });
  const winText = await page.locator("#win-detail").innerText();
  assert.match(winText, /opgelost/i);

  await page.waitForTimeout(2000);
  await page.click("#btn-win-top10");
  await page.waitForSelector("#top10-overlay:not([hidden])");
  await page.click("#btn-top10-refresh");
  await page.waitForTimeout(1500);
  const listText = await page.locator("#top10-list").innerText();
  assert.match(listText, /TestA/);

  const contextB = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const pageB = await contextB.newPage();
  await pageB.goto(BASE, { waitUntil: "networkidle" });
  await login(pageB, "TestB", "geheim2");
  await pageB.click("#btn-top10");
  await pageB.waitForSelector("#top10-overlay:not([hidden])");
  await pageB.click("#btn-top10-refresh");
  await pageB.waitForTimeout(1500);
  const listB = await pageB.locator("#top10-list").innerText();
  assert.match(listB, /TestA/, "shared top10 visible in other session");

  const remote = await fetch(`${REMOTE}?_=${Date.now()}`, { cache: "no-store" }).then((r) =>
    r.json()
  );
  const names = (remote.boards?.["4"] || []).map((e) => e.name);
  assert.ok(names.includes("TestA"), `remote has TestA: ${JSON.stringify(remote.boards?.["4"])}`);

  // Cross-game links
  await page.goto("http://127.0.0.1:8765/", { waitUntil: "domcontentloaded" });
  assert.ok(await page.locator('a[href="./schuifspel/"]').count());
  const memVer = await page.evaluate(async () => {
    const r = await fetch("./version.json", { cache: "no-store" });
    return (await r.json()).version;
  });
  assert.equal(memVer, "2026.0017");

  await page.goto("http://127.0.0.1:8765/woordpuzzels/", { waitUntil: "domcontentloaded" });
  assert.ok(await page.locator('a[href="../schuifspel/"]').count());
  const wpVer = await page.evaluate(async () => {
    const r = await fetch("./version.json", { cache: "no-store" });
    return (await r.json()).version;
  });
  assert.equal(wpVer, "2026034");

  await page.goto(BASE, { waitUntil: "domcontentloaded" });
  if (await page.locator("#auth-overlay").isVisible()) {
    await login(page, "TestA", "geheim1");
  }
  // Install-banner kan knoppen blokkeren — dismiss + force
  if (await page.locator("#btn-install-dismiss").isVisible()) {
    await page.click("#btn-install-dismiss");
  }
  await page.evaluate(() => {
    try {
      localStorage.setItem("schuifspel-install-dismiss-v1", "1");
    } catch {}
    const b = document.getElementById("install-banner");
    if (b) b.remove();
  });
  await page.locator("#btn-other-games").click({ force: true });
  await page.waitForSelector("#other-games-overlay:not([hidden])");
  assert.ok(await page.locator('#other-games-overlay a[href="../"]').count());
  assert.ok(await page.locator('#other-games-overlay a[href="../woordpuzzels/"]').count());

  // Multi-tile slide in same row
  await page.click("#btn-other-games-close");
  await page.evaluate(() => window.__schuifTest.setAlmostSolved(5));
  const multi = await page.evaluate(() => {
    const tiles = [...document.querySelectorAll(".slide-tile")];
    const emptyIdx = tiles.findIndex((t) => t.classList.contains("is-empty"));
    const n = Math.sqrt(tiles.length);
    const er = Math.floor(emptyIdx / n);
    let best = -1;
    let bestDist = 0;
    for (let i = 0; i < tiles.length; i++) {
      if (i === emptyIdx) continue;
      const r = Math.floor(i / n);
      const c = i % n;
      const ec = emptyIdx % n;
      if (r === er) {
        const d = Math.abs(c - ec);
        if (d > bestDist) {
          bestDist = d;
          best = i;
        }
      }
    }
    return { best, bestDist };
  });
  if (multi.best >= 0 && multi.bestDist >= 2) {
    const movesBefore = Number(await page.locator("#hud-moves").innerText());
    await page.locator(`.slide-tile[data-index="${multi.best}"]`).click();
    const movesAfter = Number(await page.locator("#hud-moves").innerText());
    assert.equal(movesAfter, movesBefore + 1);
  }

  // Service worker registration
  const sw = await page.evaluate(async () => {
    if (!("serviceWorker" in navigator)) return null;
    await new Promise((r) => setTimeout(r, 1200));
    const reg = await navigator.serviceWorker.getRegistration("./");
    return reg ? reg.scope : null;
  });
  assert.ok(sw && sw.includes("/schuifspel/"), `SW scope ${sw}`);

  console.log("OK schuifspel smoke passed");
  await browser.close();
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
