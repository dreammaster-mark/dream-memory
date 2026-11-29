(() => {
  "use strict";

  const DISMISS_KEY = "dream-memory-install-dismiss-v1";
  const LOCAL_VERSION_KEY = "dream-memory-running-version";
  /** Ingebouwde fallback; echte bron is version.json */
  const EMBEDDED_VERSION = "2026.0001";

  const banner = document.getElementById("install-banner");
  const btnInstall = document.getElementById("btn-install");
  const btnDismiss = document.getElementById("btn-install-dismiss");
  const hint = document.getElementById("install-hint");
  const versionLabel = document.getElementById("app-version-label");
  const updateStatus = document.getElementById("update-status");
  const btnCheckUpdate = document.getElementById("btn-check-update");

  /** @type {BeforeInstallPromptEvent | null} */
  let deferredPrompt = null;
  let runningVersion = EMBEDDED_VERSION;

  function isStandalone() {
    return (
      window.matchMedia("(display-mode: standalone)").matches ||
      /** @type {any} */ (window.navigator).standalone === true
    );
  }

  function wasDismissed() {
    try {
      return localStorage.getItem(DISMISS_KEY) === "1";
    } catch {
      return false;
    }
  }

  function showBanner() {
    if (!banner || isStandalone() || wasDismissed()) return;
    banner.hidden = false;
    banner.removeAttribute("hidden");
  }

  function hideBanner() {
    if (!banner) return;
    banner.hidden = true;
    banner.setAttribute("hidden", "");
  }

  function setStatus(text) {
    if (!updateStatus) return;
    updateStatus.textContent = text;
  }

  function setVersionLabel(current, remote) {
    if (!versionLabel) return;
    if (remote && remote !== current) {
      versionLabel.textContent = `Versie ${current} → beschikbaar ${remote}`;
    } else {
      versionLabel.textContent = `Versie ${current}`;
    }
  }

  function cmpVersion(a, b) {
    // "2026.0001" → [2026, 1]
    const pa = String(a).split(".").map((x) => parseInt(x, 10) || 0);
    const pb = String(b).split(".").map((x) => parseInt(x, 10) || 0);
    const n = Math.max(pa.length, pb.length);
    for (let i = 0; i < n; i++) {
      const da = pa[i] || 0;
      const db = pb[i] || 0;
      if (da !== db) return da < db ? -1 : 1;
    }
    return 0;
  }

  async function fetchRemoteVersion() {
    const res = await fetch(`./version.json?t=${Date.now()}`, { cache: "no-store" });
    if (!res.ok) throw new Error("version fetch failed");
    const data = await res.json();
    return String(data.version || "").trim();
  }

  async function loadRunningVersion() {
    try {
      const cached = await fetch("./version.json", { cache: "force-cache" }).then((r) =>
        r.ok ? r.json() : null
      );
      if (cached && cached.version) {
        runningVersion = String(cached.version);
      }
    } catch {
      try {
        const stored = localStorage.getItem(LOCAL_VERSION_KEY);
        if (stored) runningVersion = stored;
      } catch {
        /* ignore */
      }
    }
    try {
      localStorage.setItem(LOCAL_VERSION_KEY, runningVersion);
    } catch {
      /* ignore */
    }
    setVersionLabel(runningVersion);
  }

  async function waitForControllerChange(timeoutMs) {
    return new Promise((resolve) => {
      let done = false;
      const finish = () => {
        if (done) return;
        done = true;
        navigator.serviceWorker.removeEventListener("controllerchange", onChange);
        resolve();
      };
      const onChange = () => finish();
      navigator.serviceWorker.addEventListener("controllerchange", onChange);
      window.setTimeout(finish, timeoutMs);
    });
  }

  async function activateWaitingWorker(reg) {
    if (reg.waiting) {
      reg.waiting.postMessage({ type: "SKIP_WAITING" });
      await waitForControllerChange(4000);
      return true;
    }
    return false;
  }

  async function checkForUpdate() {
    setStatus("Bezig met controleren…");
    let remote = null;
    let versionNewer = false;
    let swUpdated = false;

    try {
      remote = await fetchRemoteVersion();
      if (remote) {
        versionNewer = cmpVersion(runningVersion, remote) < 0;
        setVersionLabel(runningVersion, versionNewer ? remote : null);
      }
    } catch {
      setStatus("Kon versie niet ophalen (offline?). Probeer later opnieuw.");
    }

    if ("serviceWorker" in navigator) {
      try {
        const reg = await navigator.serviceWorker.getRegistration("./");
        if (reg) {
          await reg.update();
          swUpdated = await activateWaitingWorker(reg);
          // Nieuwe install kan nog lopen
          if (reg.installing) {
            await new Promise((resolve) => {
              const w = reg.installing;
              if (!w) return resolve();
              w.addEventListener("statechange", () => {
                if (w.state === "installed" || w.state === "activated") resolve();
              });
              window.setTimeout(resolve, 5000);
            });
            swUpdated = (await activateWaitingWorker(reg)) || swUpdated;
          }
        }
      } catch {
        /* ignore SW errors */
      }
    }

    if (versionNewer || swUpdated) {
      const tip = remote ? `Nieuwe versie ${remote} beschikbaar.` : "Er is een update klaar.";
      setStatus(`${tip} App wordt vernieuwd…`);
      window.setTimeout(() => {
        window.location.reload();
      }, 600);
      return;
    }

    if (remote) {
      setStatus(`Je hebt de nieuwste versie (${runningVersion}).`);
      setVersionLabel(runningVersion);
    } else if (!updateStatus?.textContent.includes("offline")) {
      setStatus(`Geen update gevonden. Huidige versie: ${runningVersion}.`);
    }
  }

  function setIosHint() {
    if (!hint) return;
    const ua = navigator.userAgent || "";
    const isIOS =
      /iPad|iPhone|iPod/.test(ua) ||
      (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
    if (isIOS && !isStandalone()) {
      hint.hidden = false;
      hint.removeAttribute("hidden");
      hint.textContent =
        "Op iPhone/iPad: tik Delen → “Zet op beginscherm” om Memory te installeren.";
      showBanner();
      if (btnInstall) btnInstall.hidden = true;
    }
  }

  window.addEventListener("beforeinstallprompt", (e) => {
    e.preventDefault();
    deferredPrompt = /** @type {BeforeInstallPromptEvent} */ (e);
    if (btnInstall) {
      btnInstall.hidden = false;
      btnInstall.removeAttribute("hidden");
    }
    showBanner();
  });

  window.addEventListener("appinstalled", () => {
    deferredPrompt = null;
    hideBanner();
    try {
      localStorage.setItem(DISMISS_KEY, "1");
    } catch {
      /* ignore */
    }
  });

  if (btnInstall) {
    btnInstall.addEventListener("click", async () => {
      if (!deferredPrompt) {
        if (hint) {
          hint.hidden = false;
          hint.textContent =
            "Gebruik het browsermenu: “App installeren” of “Toevoegen aan startscherm”.";
        }
        return;
      }
      deferredPrompt.prompt();
      try {
        await deferredPrompt.userChoice;
      } catch {
        /* ignore */
      }
      deferredPrompt = null;
      hideBanner();
    });
  }

  if (btnDismiss) {
    btnDismiss.addEventListener("click", () => {
      try {
        localStorage.setItem(DISMISS_KEY, "1");
      } catch {
        /* ignore */
      }
      hideBanner();
    });
  }

  if (btnCheckUpdate) {
    btnCheckUpdate.addEventListener("click", () => {
      checkForUpdate().catch(() => setStatus("Update-controle mislukt."));
    });
  }

  if ("serviceWorker" in navigator) {
    window.addEventListener("load", () => {
      navigator.serviceWorker.register("./sw.js", { scope: "./" }).catch(() => {
        /* SW optioneel bij file:// */
      });
    });
  }

  loadRunningVersion();

  if (!isStandalone()) {
    setIosHint();
    if (!wasDismissed() && banner) {
      window.setTimeout(() => {
        if (!deferredPrompt && hint && !hint.textContent) {
          hint.hidden = false;
          hint.textContent =
            "Tip: voeg Memory toe aan je startscherm via het browsermenu voor offline spelen.";
        }
        showBanner();
      }, 1800);
    }
  } else {
    hideBanner();
  }
})();
