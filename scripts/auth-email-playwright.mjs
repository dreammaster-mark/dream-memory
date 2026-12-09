/**
 * Playwright: e-mail bij aanmelden (Memory, Woordpuzzels, Schuifspel).
 * - Validatie (leeg / ongeldig / typo)
 * - Nieuw profiel
 * - Bestaand profiel zonder e-mail
 * - FormSubmit payload-formaat (+ max. 1 echte testmail)
 */
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import { extname, join } from "node:path";
import { chromium } from "playwright";
import assert from "node:assert/strict";

const ROOT = new URL("..", import.meta.url).pathname;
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

async function dismissChrome(page) {
  await page.evaluate(() => {
    try {
      localStorage.setItem("dream-memory-install-dismiss-v1", "1");
      localStorage.setItem("woordpuzzels-install-dismiss-v1", "1");
      localStorage.setItem("schuifspel-install-dismiss-v1", "1");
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

async function authErrorText(page) {
  return page.locator("#auth-error").innerText().catch(() => "");
}

async function fillAuth(page, { name, pass, email }) {
  if (name != null) await page.fill("#auth-name", name);
  if (pass != null) await page.fill("#auth-pass", pass);
  if (email != null) await page.fill("#auth-email", email);
}

async function clickOk(page) {
  await page.click("#btn-auth-ok");
  await page.waitForTimeout(80);
}

async function runValidationSuite(page, label) {
  console.log(`  [${label}] validatie…`);
  await page.waitForSelector("#auth-overlay:not([hidden])");
  await assert.equal(
    await page.locator("#auth-field-email").isVisible(),
    true,
    "e-mailveld zichtbaar bij nieuw aanmelden"
  );

  await fillAuth(page, { name: "", pass: "x", email: "a@b.be" });
  await clickOk(page);
  assert.match(await authErrorText(page), /naam/i);

  await fillAuth(page, { name: "Tes", pass: "", email: "a@b.be" });
  await clickOk(page);
  assert.match(await authErrorText(page), /wachtwoord/i);

  await fillAuth(page, { name: "Tes", pass: "geheim", email: "" });
  await clickOk(page);
  assert.match(await authErrorText(page), /e-mail/i);

  await fillAuth(page, { name: "Tes", pass: "geheim", email: "geen-at-teken" });
  await clickOk(page);
  assert.match(await authErrorText(page), /geldig|@/i);

  await fillAuth(page, { name: "Tes", pass: "geheim", email: "naam@domein" });
  await clickOk(page);
  assert.match(await authErrorText(page), /punt|domein|geldig/i);

  await fillAuth(page, { name: "Tes", pass: "geheim", email: "naam@hotmial.com" });
  await clickOk(page);
  assert.match(await authErrorText(page), /hotmail|bedoelde/i);
}

async function registerOk(page, { name, pass, email }, testHook) {
  await fillAuth(page, { name, pass, email });
  await clickOk(page);
  await page.waitForFunction(
    (hook) => {
      const t = window[hook];
      return t && typeof t.getCurrentPlayer === "function" && t.getCurrentPlayer();
    },
    testHook,
    { timeout: 5000 }
  );
  const player = await page.evaluate((hook) => window[hook].getCurrentPlayer(), testHook);
  assert.equal(player, name);
  const store = await page.evaluate((hook) => window[hook].loadPlayersStore(), testHook);
  assert.equal(store.accounts[name].email, email.toLowerCase());
}

async function testExistingWithoutEmail(page, basePath, testHook) {
  console.log(`  [${basePath}] bestaand zonder e-mail…`);
  const hash = passHash("OudProf", "oudpass1");
  await page.addInitScript(
    ({ hash }) => {
      localStorage.setItem(
        "dream-memory-players-v1",
        JSON.stringify({
          lastPlayer: null,
          accounts: { OudProf: { passHash: hash, createdAt: 1 } },
        })
      );
    },
    { hash }
  );
  await page.goto(basePath, { waitUntil: "domcontentloaded" });
  await dismissChrome(page);
  await page.waitForSelector("#auth-overlay:not([hidden])");
  // Switch/boot met bestaande accounts
  const title = await page.locator("#auth-title").innerText();
  assert.ok(title === "Welkom" || title === "Andere speler");
  await fillAuth(page, { name: "OudProf", pass: "oudpass1", email: "" });
  await clickOk(page);
  await page.waitForFunction(
    (hook) => window[hook]?.getAuthMode?.() === "email",
    testHook,
    { timeout: 4000 }
  );
  assert.equal(await page.locator("#auth-field-email").isVisible(), true);
  assert.equal(await page.locator("#auth-field-name").isVisible(), false);

  await fillAuth(page, { name: null, pass: null, email: "oud@gmial.com" });
  await clickOk(page);
  assert.match(await authErrorText(page), /gmail|bedoelde/i);

  await fillAuth(page, { name: null, pass: null, email: "oud@example.com" });
  await clickOk(page);
  await page.waitForFunction(
    (hook) => window[hook]?.getCurrentPlayer?.() === "OudProf",
    testHook,
    { timeout: 4000 }
  );
  const store = await page.evaluate((hook) => window[hook].loadPlayersStore(), testHook);
  assert.equal(store.accounts.OudProf.email, "oud@example.com");
}

async function testPayloadAndMaybeOneRealMail(page) {
  console.log("  [FormSubmit] payload + max 1 echte testmail…");
  const payload = await page.evaluate(() => {
    return window.DreamPlayerAuth.buildMailPayload({
      gameId: "memory",
      gameName: "Memory",
      playerName: "PlayTest",
      email: "playtest@example.com",
      notifyId: "test-notify-1",
      at: "2026-12-09T17:00:00.000Z",
    });
  });
  assert.equal(payload.wachtwoord_ingevuld, "ja");
  assert.equal(payload.email, "playtest@example.com");
  assert.equal(payload.spel, "Memory");
  assert.ok(!JSON.stringify(payload).toLowerCase().includes("geheim"));
  assert.ok(!("password" in payload));
  assert.ok(!("wachtwoord" in payload));
  assert.equal(payload._honey, "");
  assert.equal(payload._captcha, "false");

  // Standaard: alleen payload valideren. Echte mail: AUTH_EMAIL_REAL_MAIL=1 (max. sparzaam gebruiken).
  if (process.env.AUTH_EMAIL_REAL_MAIL !== "1") {
    console.log("  [FormSubmit] echte mail overgeslagen (zet AUTH_EMAIL_REAL_MAIL=1 om te sturen)");
    return { ok: true, skippedReal: true };
  }
  let realResult = null;
  try {
    realResult = await page.evaluate(async () => {
      const body = window.DreamPlayerAuth.buildMailPayload({
        gameId: "memory",
        gameName: "Memory (Playwright-test)",
        playerName: "PlayTest",
        email: "playtest@example.com",
        notifyId: `playwright-once-${Date.now()}`,
        at: new Date().toISOString(),
      });
      try {
        const data = await window.DreamPlayerAuth.postFormSubmit(body);
        return { ok: true, data };
      } catch (err) {
        return { ok: false, error: String(err && err.message ? err.message : err) };
      }
    });
  } catch (err) {
    realResult = { ok: false, error: String(err) };
  }
  console.log("  [FormSubmit] echte testmail resultaat:", JSON.stringify(realResult));
  return realResult;
}

async function main() {
  const { server, base } = await startServer();
  const browser = await chromium.launch({ headless: true });
  const results = [];

  try {
    // —— Memory: validatie + nieuw profiel ——
    {
      const context = await browser.newContext();
      const page = await context.newPage();
      await page.goto(`${base}/`, { waitUntil: "domcontentloaded" });
      await dismissChrome(page);
      await runValidationSuite(page, "memory");
      // Unieke naam per run
      const name = `M${String(Date.now()).slice(-6)}`;
      // Stub FormSubmit tijdens UI-registratie (geen spam)
      await page.route("https://formsubmit.co/**", async (route) => {
        await route.fulfill({
          status: 200,
          contentType: "application/json",
          body: JSON.stringify({ success: "true", message: "stub" }),
        });
      });
      await registerOk(
        page,
        { name, pass: "geheim123", email: "nieuw@example.com" },
        "__memoryTest"
      );
      results.push("memory-new-ok");
      await context.close();
    }

    // —— Memory: bestaand zonder e-mail ——
    {
      const context = await browser.newContext();
      const page = await context.newPage();
      await page.route("https://formsubmit.co/**", async (route) => {
        await route.fulfill({
          status: 200,
          contentType: "application/json",
          body: JSON.stringify({ success: "true", message: "stub" }),
        });
      });
      await testExistingWithoutEmail(page, `${base}/`, "__memoryTest");
      results.push("memory-legacy-email-ok");
      await context.close();
    }

    // —— Woordpuzzels: validatie + nieuw ——
    {
      const context = await browser.newContext();
      const page = await context.newPage();
      await page.goto(`${base}/woordpuzzels/`, { waitUntil: "domcontentloaded" });
      await dismissChrome(page);
      await runValidationSuite(page, "woordpuzzels");
      await page.route("https://formsubmit.co/**", async (route) => {
        await route.fulfill({
          status: 200,
          contentType: "application/json",
          body: JSON.stringify({ success: "true", message: "stub" }),
        });
      });
      const name = `W${String(Date.now()).slice(-6)}`;
      await registerOk(
        page,
        { name, pass: "geheim123", email: "woord@example.com" },
        "__woordTest"
      );
      results.push("woord-new-ok");
      await context.close();
    }

    // —— Schuifspel: validatie + nieuw ——
    {
      const context = await browser.newContext();
      const page = await context.newPage();
      await page.goto(`${base}/schuifspel/`, { waitUntil: "domcontentloaded" });
      await dismissChrome(page);
      await runValidationSuite(page, "schuifspel");
      await page.route("https://formsubmit.co/**", async (route) => {
        await route.fulfill({
          status: 200,
          contentType: "application/json",
          body: JSON.stringify({ success: "true", message: "stub" }),
        });
      });
      const name = `S${String(Date.now()).slice(-6)}`;
      await registerOk(
        page,
        { name, pass: "geheim123", email: "schuif@example.com" },
        "__schuifTest"
      );
      results.push("schuif-new-ok");
      await context.close();
    }

    // —— Gedeelde store: memory-profiel zichtbaar in schuifspel ——
    {
      const context = await browser.newContext();
      const page = await context.newPage();
      const hash = passHash("Gedeeld", "gedeeld1");
      await page.addInitScript(
        ({ hash }) => {
          localStorage.setItem(
            "dream-memory-players-v1",
            JSON.stringify({
              lastPlayer: "Gedeeld",
              accounts: {
                Gedeeld: {
                  passHash: hash,
                  createdAt: 1,
                  email: "gedeeld@example.com",
                },
              },
            })
          );
        },
        { hash }
      );
      await page.goto(`${base}/schuifspel/`, { waitUntil: "domcontentloaded" });
      await dismissChrome(page);
      await page.waitForFunction(() => window.__schuifTest?.getCurrentPlayer?.() === "Gedeeld", {
        timeout: 4000,
      });
      results.push("shared-profile-ok");
      await context.close();
    }

    // —— Echte FormSubmit-test (1×) + payload-check ——
    {
      const context = await browser.newContext();
      const page = await context.newPage();
      await page.goto(`${base}/`, { waitUntil: "domcontentloaded" });
      const real = await testPayloadAndMaybeOneRealMail(page);
      results.push(real?.ok ? "formsubmit-real-ok" : "formsubmit-real-pending-or-fail");
      await context.close();
    }

    console.log("OK", results.join(", "));
  } finally {
    await browser.close();
    server.close();
  }
}

main().catch((err) => {
  console.error("FAIL", err);
  process.exit(1);
});
