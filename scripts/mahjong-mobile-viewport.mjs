/**
 * Playwright: Mahjong-bord past / scrollt op gsm-viewports.
 * Controleert per lay-out dat alle tegels binnen viewport of scrollgebied liggen,
 * en dat tikken na zoom/scroll nog werkt.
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

const VIEWPORTS = [
  { w: 360, h: 640, label: "360x640-portrait" },
  { w: 640, h: 360, label: "360x640-landscape" },
  { w: 390, h: 844, label: "390x844-portrait" },
  { w: 844, h: 390, label: "390x844-landscape" },
  { w: 412, h: 915, label: "412x915-portrait" },
  { w: 915, h: 412, label: "412x915-landscape" },
];

const LAYOUTS = ["schildpad", "piramide", "draak", "kruis"];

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

async function prepareAuth(context) {
  const hash = passHash("MjMobile", "testpass1");
  await context.addInitScript(
    ({ hash }) => {
      localStorage.setItem(
        "dream-memory-players-v1",
        JSON.stringify({
          lastPlayer: "MjMobile",
          accounts: {
            MjMobile: {
              passHash: hash,
              createdAt: Date.now(),
              email: "mjmobile@example.com",
            },
          },
        })
      );
      localStorage.setItem("mahjong-install-dismiss-v1", "1");
    },
    { hash }
  );
}

/**
 * Alle .mj-tile getBoundingClientRect's moeten binnen de scroller-client-rect
 * liggen, of binnen het scrollbare content-gebied (niet afgesneden door overflow:hidden
 * buiten de scroller).
 */
async function assertTilesInScrollArea(page, label, { requireMinTile = true } = {}) {
  const result = await page.evaluate(() => {
    const scroller = document.getElementById("board-scroller");
    const wrap = document.getElementById("board-wrap");
    const tiles = [...document.querySelectorAll(".mj-tile")];
    if (!scroller || !wrap) {
      return { ok: false, reason: "missing scroller/wrap" };
    }
    const sRect = scroller.getBoundingClientRect();
    const style = getComputedStyle(scroller);
    const overflowOk =
      style.overflow === "auto" ||
      style.overflow === "scroll" ||
      (style.overflowX !== "hidden" && style.overflowY !== "hidden") ||
      style.overflowX === "auto" ||
      style.overflowY === "auto";
    const wrapStyle = getComputedStyle(wrap);
    const wrapNotClip =
      wrapStyle.overflow === "visible" ||
      wrapStyle.overflow === "auto" ||
      wrapStyle.overflow === "scroll" ||
      wrapStyle.overflowX !== "hidden" ||
      wrap.clientHeight >= scroller.clientHeight - 1;

    const eps = 1.5;
    const outliers = [];
    for (const tile of tiles) {
      const r = tile.getBoundingClientRect();
      if (r.width < 1 || r.height < 1) {
        outliers.push({ index: tile.dataset.index, reason: "zero-size", r });
        continue;
      }
      // Content-coördinaten t.o.v. scroller scrollport
      const leftInContent = r.left - sRect.left + scroller.scrollLeft;
      const topInContent = r.top - sRect.top + scroller.scrollTop;
      const rightInContent = leftInContent + r.width;
      const bottomInContent = topInContent + r.height;
      if (
        leftInContent < -eps ||
        topInContent < -eps ||
        rightInContent > scroller.scrollWidth + eps ||
        bottomInContent > scroller.scrollHeight + eps
      ) {
        outliers.push({
          index: tile.dataset.index,
          reason: "outside-scroll-content",
          leftInContent,
          topInContent,
          rightInContent,
          bottomInContent,
          scrollW: scroller.scrollWidth,
          scrollH: scroller.scrollHeight,
        });
      }
    }

    // Als bord "past": alle tegels moeten ook in de zichtbare scroller-rect liggen
    const info = window.__mahjongTest?.getBoardViewInfo?.() || {};
    const fits =
      info.scrollW <= info.clientW + 2 && info.scrollH <= info.clientH + 2;
    const clippedVisible = [];
    if (fits) {
      for (const tile of tiles) {
        const r = tile.getBoundingClientRect();
        if (
          r.left < sRect.left - eps ||
          r.top < sRect.top - eps ||
          r.right > sRect.right + eps ||
          r.bottom > sRect.bottom + eps
        ) {
          clippedVisible.push({
            index: tile.dataset.index,
            r: {
              left: r.left,
              top: r.top,
              right: r.right,
              bottom: r.bottom,
            },
            sRect: {
              left: sRect.left,
              top: sRect.top,
              right: sRect.right,
              bottom: sRect.bottom,
            },
          });
        }
      }
    }

    const minTileW = Math.min(...tiles.map((t) => t.getBoundingClientRect().width));
    return {
      ok: outliers.length === 0 && clippedVisible.length === 0,
      outliers: outliers.slice(0, 5),
      clippedVisible: clippedVisible.slice(0, 5),
      tileCount: tiles.length,
      overflowOk,
      wrapNotClip,
      fits,
      minTileW,
      info,
    };
  });

  assert.ok(
    result.ok,
    `${label}: tegels buiten gebied ${JSON.stringify(result, null, 2)}`
  );
  assert.ok(result.tileCount > 0, `${label}: geen tegels`);
  if (requireMinTile) {
    assert.ok(
      result.minTileW + 0.5 >= 28,
      `${label}: tegel te smal na auto-fit (${result.minTileW})`
    );
  }
  return result;
}

async function assertTapWorksAfterZoomScroll(page, label) {
  const before = await page.evaluate(() => window.__mahjongTest.getState());
  assert.ok(before.gameActive, `${label}: spel niet actief`);

  // Zoom in, scroll een stuk, tik daarna een vrije tegel
  await page.evaluate(() => {
    window.__mahjongTest.zoomBy(1.35);
  });
  await sleep(80);
  await page.evaluate(() => {
    const scroller = document.getElementById("board-scroller");
    if (!scroller) return;
    scroller.scrollLeft = Math.min(
      scroller.scrollLeft + 40,
      Math.max(0, scroller.scrollWidth - scroller.clientWidth)
    );
    scroller.scrollTop = Math.min(
      scroller.scrollTop + 30,
      Math.max(0, scroller.scrollHeight - scroller.clientHeight)
    );
  });
  await sleep(80);

  // Breng een vrije tegel in beeld (apart van tik, zodat scroll-suppress verloopt)
  const targetIndex = await page.evaluate(() => {
    const api = window.__mahjongTest;
    const free = api.getState().free;
    if (!free.length) return -1;
    const scroller = document.getElementById("board-scroller");
    const index = free[0];
    const el = document.querySelector(`.mj-tile[data-index="${index}"]`);
    if (!scroller || !el) return -1;
    const sRect = scroller.getBoundingClientRect();
    const tr = el.getBoundingClientRect();
    scroller.scrollLeft +=
      tr.left + tr.width / 2 - (sRect.left + scroller.clientWidth / 2);
    scroller.scrollTop +=
      tr.top + tr.height / 2 - (sRect.top + scroller.clientHeight / 2);
    return index;
  });
  assert.ok(targetIndex >= 0, `${label}: geen vrije tegel om te tikken`);
  await sleep(280);

  const tap = await page.evaluate((index) => {
    const scroller = document.getElementById("board-scroller");
    const el = document.querySelector(`.mj-tile[data-index="${index}"]`);
    if (!scroller || !el) return { ok: false, reason: "tegel-dom ontbreekt" };
    const sRect = scroller.getBoundingClientRect();
    const r = el.getBoundingClientRect();
    const cx = r.left + r.width / 2;
    const cy = r.top + r.height / 2;
    if (
      cx < sRect.left ||
      cx > sRect.right ||
      cy < sRect.top ||
      cy > sRect.bottom
    ) {
      return {
        ok: false,
        reason: "tegel niet in zicht na scroll",
        cx,
        cy,
        sRect: {
          left: sRect.left,
          top: sRect.top,
          right: sRect.right,
          bottom: sRect.bottom,
        },
      };
    }
    const topEl = document.elementFromPoint(cx, cy);
    const hitTile = topEl?.closest?.(".mj-tile");
    const target = hitTile || el;
    const tRect = target.getBoundingClientRect();
    const tx = tRect.left + tRect.width / 2;
    const ty = tRect.top + tRect.height / 2;
    target.dispatchEvent(
      new PointerEvent("pointerdown", {
        bubbles: true,
        clientX: tx,
        clientY: ty,
        pointerId: 1,
        pointerType: "touch",
      })
    );
    target.dispatchEvent(
      new PointerEvent("pointerup", {
        bubbles: true,
        clientX: tx,
        clientY: ty,
        pointerId: 1,
        pointerType: "touch",
      })
    );
    return {
      ok: !!document.querySelector(".mj-tile.is-selected"),
      hit: !!hitTile || topEl === el,
      index: Number(target.dataset.index),
      hasSelectedClass: !!document.querySelector(".mj-tile.is-selected"),
      cx: tx,
      cy: ty,
      topTag: topEl?.tagName,
      topClass: String(topEl?.className || ""),
    };
  }, targetIndex);

  assert.ok(tap.ok, `${label}: hit-test/tik faalde ${JSON.stringify(tap)}`);
  assert.ok(
    tap.hasSelectedClass,
    `${label}: tegel niet geselecteerd na tik ${JSON.stringify(tap)}`
  );

  // Reset zoom voor volgende checks
  await page.evaluate(() => window.__mahjongTest.fitBoard("layout"));
  await sleep(50);
}

async function runViewport(browser, base, vp) {
  const context = await browser.newContext({
    viewport: { width: vp.w, height: vp.h },
    isMobile: vp.w <= 500,
    hasTouch: true,
  });
  await prepareAuth(context);
  const page = await context.newPage();
  page.on("pageerror", (err) => console.log("PAGEERROR", vp.label, err.message));

  await page.goto(`${base}/mahjong/?seed=mobile-viewport`, {
    waitUntil: "networkidle",
  });
  await page.waitForSelector("#screen-start.active", { timeout: 10000 });

  const ver = await page.evaluate(async () => {
    const r = await fetch("./version.json", { cache: "no-store" });
    return (await r.json()).version;
  });
  assert.equal(ver, "2026.0003", `${vp.label}: version`);

  for (const layoutId of LAYOUTS) {
    const label = `${vp.label}/${layoutId}`;
    await page.evaluate((id) => {
      const chip = document.querySelector(
        `#layout-chips [data-layout="${id}"]`
      );
      chip?.click();
    }, layoutId);
    await sleep(40);
    await page.evaluate(() => {
      window.__mahjongTest.beginGame({ reuseSeed: false });
    });
    await page.waitForFunction(
      (id) => {
        const st = window.__mahjongTest?.getState?.();
        return st && st.gameActive && st.layoutId === id && st.remaining > 0;
      },
      layoutId,
      { timeout: 10000 }
    );
    await sleep(120);
    await page.evaluate(() => window.__mahjongTest.fitBoard("layout"));
    await sleep(80);

    // Staand: tegelbreedte ≈ wrap/10. Liggend: hoogte mag beperken (min van w/h).
    const tileWInfo = await page.evaluate(() => {
      const tile = document.querySelector(".mj-tile");
      const wrap = document.getElementById("board-wrap");
      if (!tile || !wrap) return null;
      return {
        tileW: tile.getBoundingClientRect().width,
        wrapW: wrap.clientWidth,
        wrapH: wrap.clientHeight,
        viewportW: window.innerWidth,
        viewportH: window.innerHeight,
      };
    });
    assert.ok(tileWInfo, `${label}: geen tegelmeting`);
    const portrait = tileWInfo.viewportH >= tileWInfo.viewportW;
    if (portrait) {
      const expectedApprox = tileWInfo.wrapW / 10;
      assert.ok(
        tileWInfo.tileW > expectedApprox * 0.55 &&
          tileWInfo.tileW < expectedApprox * 1.35,
        `${label}: tegelbreedte ${tileWInfo.tileW.toFixed(1)} niet ~ wrap/10 (${expectedApprox.toFixed(1)})`
      );
    } else {
      assert.ok(
        tileWInfo.tileW + 0.5 >= 28,
        `${label}: liggend tegel te smal (${tileWInfo.tileW})`
      );
      assert.ok(
        tileWInfo.tileW <= tileWInfo.wrapW / 10 + 2,
        `${label}: liggend tegel breder dan wrap/10 (${tileWInfo.tileW})`
      );
    }

    await assertTilesInScrollArea(page, label);
    await assertTapWorksAfterZoomScroll(page, label);

    // Na zoom-out / passend: tegels opnieuw binnen gebied
    await page.click("#btn-zoom-fit");
    await sleep(80);
    await assertTilesInScrollArea(page, `${label}/fit-btn`, {
      requireMinTile: false,
    });
  }

  // Startscherm niet horizontaal afgesneden
  await page.click("#btn-play-home");
  await page.waitForSelector("#screen-start.active");
  const startOverflow = await page.evaluate(() => {
    const doc = document.documentElement;
    return {
      x: doc.scrollWidth > doc.clientWidth + 2,
      yNeeded: doc.scrollHeight > doc.clientHeight + 2,
    };
  });
  assert.equal(
    startOverflow.x,
    false,
    `${vp.label}: startscherm horizontaal overflow`
  );

  console.log("OK", vp.label);
  await context.close();
}

async function main() {
  const { server, base } = await startServer();
  const browser = await chromium.launch({ headless: true });
  try {
    for (const vp of VIEWPORTS) {
      await runViewport(browser, base, vp);
    }
    console.log("mahjong mobile viewport OK", VIEWPORTS.length, "viewports");
  } finally {
    await browser.close();
    server.close();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
