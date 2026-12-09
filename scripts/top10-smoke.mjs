/**
 * Playwright: gedeelde Top 10 Memory + Woordpuzzels over twee browsercontexts.
 */
import { chromium } from "playwright";
import assert from "node:assert/strict";

const BASE = process.env.TOP10_BASE || "http://127.0.0.1:8765";
const MEM_REMOTE = "https://jsonstorage.com/X0tDzmhEcQVsgB";
const WP_REMOTE = "https://jsonstorage.com/Euuy41uqX9X71J";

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

async function dismissChrome(page, dismissKey) {
  await page.evaluate((key) => {
    try {
      localStorage.setItem(key, "1");
    } catch {}
    const b = document.getElementById("install-banner");
    if (b) b.remove();
  }, dismissKey);
}

async function main() {
  const browser = await chromium.launch({ headless: true });
  const ctxA = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const page = await ctxA.newPage();
  page.on("pageerror", (err) => console.log("PAGEERROR", err.message));

  // ——— Memory ———
  await page.goto(`${BASE}/`, { waitUntil: "networkidle" });
  await login(page, "MemTopA", "geheim1");
  await dismissChrome(page, "dream-memory-install-dismiss-v1");
  const memVer = await page.evaluate(async () => {
    const r = await fetch("./version.json", { cache: "no-store" });
    return (await r.json()).version;
  });
  assert.equal(memVer, "2026.0018");
  assert.ok(await page.locator("#btn-top10").count());

  const memSubmit = await page.evaluate(async () => {
    return window.__memoryTest.submitTopScore("4x4", "MemTopA", 8500, 12);
  });
  assert.equal(memSubmit.saved, true);
  assert.ok(memSubmit.rank >= 1 && memSubmit.rank <= 10);

  await page.locator("#btn-top10").click({ force: true });
  await page.waitForSelector("#top10-overlay:not([hidden])");
  await page.click('#top10-size-chips .size-chip[data-grid="4x4"]');
  await page.click("#btn-top10-refresh");
  await page.waitForTimeout(1500);
  const memList = await page.locator("#top10-list").innerText();
  assert.match(memList, /MemTopA/);

  // Timer zonder limiet: speeltijd telt omhoog
  await page.click("#btn-top10-close");
  await page.evaluate(() => {
    window.__memoryTest.setTimeLimitEnabled(false);
  });
  await page.locator("#btn-start").click({ force: true });
  await page.waitForSelector("#screen-play:not([hidden])");
  await page.waitForTimeout(1200);
  const hudTime = await page.locator("#hud-time").innerText();
  assert.notEqual(hudTime, "∞");
  assert.match(hudTime, /\d+:\d+/);

  const ctxB = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const pageB = await ctxB.newPage();
  await pageB.goto(`${BASE}/`, { waitUntil: "networkidle" });
  await login(pageB, "MemTopB", "geheim2");
  await dismissChrome(pageB, "dream-memory-install-dismiss-v1");
  await pageB.locator("#btn-top10").click({ force: true });
  await pageB.waitForSelector("#top10-overlay:not([hidden])");
  await pageB.click('#top10-size-chips .size-chip[data-grid="4x4"]');
  await pageB.click("#btn-top10-refresh");
  await pageB.waitForTimeout(1500);
  const memListB = await pageB.locator("#top10-list").innerText();
  assert.match(memListB, /MemTopA/, "memory top10 shared across sessions");

  const memRemote = await fetch(`${MEM_REMOTE}?_=${Date.now()}`, { cache: "no-store" }).then(
    (r) => r.json()
  );
  const memNames = (memRemote.boards?.["4x4"] || []).map((e) => e.name);
  assert.ok(memNames.includes("MemTopA"), JSON.stringify(memRemote.boards?.["4x4"]));

  // ——— Woordpuzzels ———
  await page.goto(`${BASE}/woordpuzzels/`, { waitUntil: "networkidle" });
  await login(page, "WpTopA", "geheim1");
  await dismissChrome(page, "woordpuzzels-install-dismiss-v1");
  const wpVer = await page.evaluate(async () => {
    const r = await fetch("./version.json", { cache: "no-store" });
    return (await r.json()).version;
  });
  assert.equal(wpVer, "2026035");
  assert.ok(await page.locator("#btn-top10").count());

  const wpSubmit = await page.evaluate(async () => {
    return window.__woordTest.submitTopScore(5, "WpTopA", 12000, 3);
  });
  assert.equal(wpSubmit.saved, true);

  await page.locator("#btn-top10").click({ force: true });
  await page.waitForSelector("#top10-overlay:not([hidden])");
  await page.click('#top10-size-chips .length-chip[data-length="5"]');
  await page.click("#btn-top10-refresh");
  await page.waitForTimeout(1500);
  const wpList = await page.locator("#top10-list").innerText();
  assert.match(wpList, /WpTopA/);
  const lead = await page.locator("#top10-lead").innerText();
  assert.match(lead, /geraden/i);

  const pageC = await ctxB.newPage();
  await pageC.goto(`${BASE}/woordpuzzels/`, { waitUntil: "networkidle" });
  await login(pageC, "WpTopB", "geheim2");
  await dismissChrome(pageC, "woordpuzzels-install-dismiss-v1");
  await pageC.locator("#btn-top10").click({ force: true });
  await pageC.waitForSelector("#top10-overlay:not([hidden])");
  await pageC.click('#top10-size-chips .length-chip[data-length="5"]');
  await pageC.click("#btn-top10-refresh");
  await pageC.waitForTimeout(1500);
  const wpListB = await pageC.locator("#top10-list").innerText();
  assert.match(wpListB, /WpTopA/, "woordpuzzels top10 shared across sessions");

  const wpRemote = await fetch(`${WP_REMOTE}?_=${Date.now()}`, { cache: "no-store" }).then((r) =>
    r.json()
  );
  const wpNames = (wpRemote.boards?.["5"] || []).map((e) => e.name);
  assert.ok(wpNames.includes("WpTopA"), JSON.stringify(wpRemote.boards?.["5"]));

  console.log("OK top10 smoke passed");
  await browser.close();
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
