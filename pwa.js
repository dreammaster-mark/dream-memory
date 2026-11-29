(() => {
  "use strict";

  const DISMISS_KEY = "dream-memory-install-dismiss-v1";
  const LOCAL_VERSION_KEY = "dream-memory-running-version";
  const PENDING_UPDATE_KEY = "dream-memory-pending-update";
  const UPDATE_RETRY_KEY = "dream-memory-update-retry";
  /** Versie van déze geladen build — bump bij elke feature-release */
  const EMBEDDED_VERSION = "2026.0010";
  const UP_TO_DATE_MSG = "Spel up to date";
  const JUST_INSTALLED_MSG = "Laatste versie geïnstalleerd";

  const banner = document.getElementById("install-banner");
  const btnInstall = document.getElementById("btn-install");
  const btnDismiss = document.getElementById("btn-install-dismiss");
  const hint = document.getElementById("install-hint");
  const versionLabel = document.getElementById("app-version-label");
  const updateStatus = document.getElementById("update-status");
  const btnCheckUpdate = document.getElementById("btn-check-update");
  const startUpdateCard = document.getElementById("start-update-card");
  const startUpdateDetail = document.getElementById("start-update-detail");
  const btnStartUpdate = document.getElementById("btn-start-update");
  const startUptodate = document.getElementById("start-uptodate");
  const startInstallCard = document.getElementById("start-install-card");
  const startInstallHint = document.getElementById("start-install-hint");
  const btnStartInstall = document.getElementById("btn-start-install");
  const btnStopStart = document.getElementById("btn-stop-start");
  const btnStopSettings = document.getElementById("btn-stop-settings");
  const stopOverlay = document.getElementById("stop-overlay");
  const stopMessage = document.getElementById("stop-message");
  const btnStopClose = document.getElementById("btn-stop-close");
  const btnStopDismiss = document.getElementById("btn-stop-dismiss");

  /** @type {BeforeInstallPromptEvent | null} */
  let deferredPrompt = null;
  let runningVersion = EMBEDDED_VERSION;
  /** @type {string | null} */
  let availableVersion = null;
  /** Na succesvolle update: blijf “Laatste versie geïnstalleerd” tonen (niet overschrijven door silent probe) */
  let justUpdated = false;
  let updateInFlight = false;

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

  function showStartUpdate(remote) {
    availableVersion = remote;
    justUpdated = false;
    if (startUptodate) {
      startUptodate.hidden = true;
      startUptodate.setAttribute("hidden", "");
    }
    if (!startUpdateCard) return;
    startUpdateCard.hidden = false;
    startUpdateCard.removeAttribute("hidden");
    if (startUpdateDetail) {
      startUpdateDetail.textContent =
        `Er is een nieuwe versie (${remote}). Jij draait nu ${runningVersion}. Tik om te updaten en te herladen.`;
    }
    setVersionLabel(runningVersion, remote);
  }

  function hideStartUpdate() {
    if (!startUpdateCard) return;
    startUpdateCard.hidden = true;
    startUpdateCard.setAttribute("hidden", "");
  }

  function showVersionOk(message) {
    hideStartUpdate();
    availableVersion = null;
    setVersionLabel(runningVersion);
    setStatus(message);
    if (startUptodate) {
      startUptodate.textContent = message;
      startUptodate.hidden = false;
      startUptodate.removeAttribute("hidden");
    }
  }

  function showUpToDate() {
    showVersionOk(UP_TO_DATE_MSG);
  }

  function showJustInstalled() {
    justUpdated = true;
    showVersionOk(JUST_INSTALLED_MSG);
  }

  function cmpVersion(a, b) {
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

  /** Altijd de nieuwste version.json (cache-bust + no-store) */
  async function fetchRemoteVersion() {
    const bust = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    const res = await fetch(`./version.json?_=${bust}`, {
      cache: "no-store",
      headers: { "Cache-Control": "no-cache", Pragma: "no-cache" },
    });
    if (!res.ok) throw new Error("version fetch failed");
    const data = await res.json();
    return String(data.version || "").trim();
  }

  function initRunningVersion() {
    // Bron van waarheid voor “wat draait nu”: de geladen JS-build
    runningVersion = EMBEDDED_VERSION;
    try {
      localStorage.setItem(LOCAL_VERSION_KEY, runningVersion);
    } catch {
      /* ignore */
    }
    setVersionLabel(runningVersion);
    hideStartUpdate();

    // Na “Nu updaten” + reload: toon bevestiging i.p.v. opnieuw “Update beschikbaar”
    try {
      const pending = localStorage.getItem(PENDING_UPDATE_KEY);
      if (pending && cmpVersion(runningVersion, pending) >= 0) {
        localStorage.removeItem(PENDING_UPDATE_KEY);
        try {
          sessionStorage.removeItem(UPDATE_RETRY_KEY);
        } catch {
          /* ignore */
        }
        showJustInstalled();
      }
    } catch {
      /* ignore */
    }
  }

  async function clearAppCaches() {
    if (!("caches" in window)) return;
    try {
      const keys = await caches.keys();
      await Promise.all(keys.map((k) => caches.delete(k)));
    } catch {
      /* ignore */
    }
  }

  async function unregisterServiceWorkers() {
    if (!("serviceWorker" in navigator)) return;
    try {
      const regs = await navigator.serviceWorker.getRegistrations();
      await Promise.all(regs.map((r) => r.unregister()));
    } catch {
      /* ignore */
    }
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

  async function refreshServiceWorker() {
    if (!("serviceWorker" in navigator)) return false;
    let swUpdated = false;
    try {
      const reg = await navigator.serviceWorker.getRegistration("./");
      if (!reg) return false;
      await reg.update();
      swUpdated = await activateWaitingWorker(reg);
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
    } catch {
      /* ignore */
    }
    return swUpdated;
  }

  /**
   * Altijd direct naar de nieuwste server-versie (geen tussenstappen).
   * Unregister SW + caches legen → hard reload met cache-bust.
   */
  async function applyUpdateAndReload() {
    if (updateInFlight) return;
    updateInFlight = true;
    setStatus("Update wordt geïnstalleerd…");
    if (startUpdateDetail) {
      startUpdateDetail.textContent = "Bezig met updaten… even geduld.";
    }

    let target = availableVersion || EMBEDDED_VERSION;
    try {
      const latest = await fetchRemoteVersion();
      if (latest) target = latest;
    } catch {
      /* behoud availableVersion / embedded */
    }

    try {
      localStorage.setItem(PENDING_UPDATE_KEY, target);
      localStorage.setItem(LOCAL_VERSION_KEY, target);
    } catch {
      /* ignore */
    }

    try {
      await refreshServiceWorker();
      await unregisterServiceWorkers();
      await clearAppCaches();
    } catch {
      /* ignore */
    }

    const url = new URL(window.location.href);
    url.searchParams.set("v", target);
    url.searchParams.set("_", String(Date.now()));
    window.location.replace(url.pathname + url.search + url.hash);
  }

  async function probeForUpdate({ silent }) {
    let remote = null;
    try {
      remote = await fetchRemoteVersion();
    } catch {
      if (!silent) setStatus("Kon versie niet ophalen (offline?). Probeer later opnieuw.");
      try {
        const pending = localStorage.getItem(PENDING_UPDATE_KEY);
        if (pending && cmpVersion(runningVersion, pending) >= 0) {
          localStorage.removeItem(PENDING_UPDATE_KEY);
          showJustInstalled();
          return { remote: null, newer: false };
        }
      } catch {
        /* ignore */
      }
      if (justUpdated) showJustInstalled();
      return { remote: null, newer: false };
    }

    // Local = EMBEDDED (geladen build); remote = verse version.json
    const newer = cmpVersion(runningVersion, remote) < 0;
    if (newer) {
      // Mislukte/halve update: één keer auto-retry naar laatste remote
      let pending = null;
      try {
        pending = localStorage.getItem(PENDING_UPDATE_KEY);
      } catch {
        /* ignore */
      }
      if (pending && cmpVersion(pending, remote) <= 0) {
        let alreadyRetried = false;
        try {
          alreadyRetried = sessionStorage.getItem(UPDATE_RETRY_KEY) === remote;
        } catch {
          /* ignore */
        }
        if (!alreadyRetried) {
          try {
            sessionStorage.setItem(UPDATE_RETRY_KEY, remote);
          } catch {
            /* ignore */
          }
          availableVersion = remote;
          await applyUpdateAndReload();
          return { remote, newer: true };
        }
      }
      showStartUpdate(remote);
      if (!silent) setStatus(`Nieuwe versie ${remote} beschikbaar.`);
      return { remote, newer: true };
    }

    // Up to date
    let markJustInstalled = justUpdated;
    try {
      const pending = localStorage.getItem(PENDING_UPDATE_KEY);
      if (pending && cmpVersion(runningVersion, pending) >= 0) {
        localStorage.removeItem(PENDING_UPDATE_KEY);
        markJustInstalled = true;
      }
      try {
        sessionStorage.removeItem(UPDATE_RETRY_KEY);
      } catch {
        /* ignore */
      }
    } catch {
      /* ignore */
    }
    if (markJustInstalled) showJustInstalled();
    else showUpToDate();
    return { remote, newer: false };
  }

  async function checkForUpdate() {
    setStatus("Bezig met controleren…");
    const { remote, newer } = await probeForUpdate({ silent: false });
    if (updateInFlight) return;
    const swUpdated = await refreshServiceWorker();
    if (newer || swUpdated) {
      const tip = remote ? `Nieuwe versie ${remote} beschikbaar.` : "Er is een update klaar.";
      setStatus(`${tip} Tik “Nu updaten” op het startscherm, of wacht…`);
      if (remote && cmpVersion(runningVersion, remote) < 0) showStartUpdate(remote);
      await applyUpdateAndReload();
    }
  }

  function isIOSDevice() {
    const ua = navigator.userAgent || "";
    return (
      /iPad|iPhone|iPod/.test(ua) ||
      (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1)
    );
  }

  function fallbackInstallText() {
    if (isIOSDevice()) {
      return "Op iPhone/iPad (Safari): tik Delen → “Zet op beginscherm” → Voeg toe.";
    }
    return "Geen automatische install-prompt. Gebruik het browsermenu: “App installeren” of “Toevoegen aan startscherm”.";
  }

  function showStartInstall() {
    if (!startInstallCard || isStandalone()) {
      hideStartInstall();
      return;
    }
    startInstallCard.hidden = false;
    startInstallCard.removeAttribute("hidden");
    if (startInstallHint) {
      startInstallHint.textContent = deferredPrompt
        ? "Installeer Memory op je gsm, tablet of pc om offline te spelen."
        : fallbackInstallText();
    }
    if (btnStartInstall) {
      btnStartInstall.hidden = false;
      btnStartInstall.removeAttribute("hidden");
      btnStartInstall.textContent = deferredPrompt ? "Installeren" : "Toevoegen aan startscherm";
    }
  }

  function hideStartInstall() {
    if (!startInstallCard) return;
    startInstallCard.hidden = true;
    startInstallCard.setAttribute("hidden", "");
  }

  async function promptInstall() {
    if (deferredPrompt) {
      deferredPrompt.prompt();
      try {
        await deferredPrompt.userChoice;
      } catch {
        /* ignore */
      }
      deferredPrompt = null;
      hideBanner();
      showStartInstall();
      return;
    }
    const msg = fallbackInstallText();
    if (startInstallHint) startInstallHint.textContent = msg;
    if (hint) {
      hint.hidden = false;
      hint.removeAttribute("hidden");
      hint.textContent = msg;
    }
    showBanner();
  }

  function setIosHint() {
    if (!isIOSDevice() || isStandalone()) return;
    const msg = fallbackInstallText();
    if (hint) {
      hint.hidden = false;
      hint.removeAttribute("hidden");
      hint.textContent = msg;
    }
    if (btnInstall) {
      btnInstall.hidden = false;
      btnInstall.removeAttribute("hidden");
      btnInstall.textContent = "Toevoegen aan startscherm";
    }
    showBanner();
    showStartInstall();
  }

  window.addEventListener("beforeinstallprompt", (e) => {
    e.preventDefault();
    deferredPrompt = /** @type {BeforeInstallPromptEvent} */ (e);
    if (btnInstall) {
      btnInstall.hidden = false;
      btnInstall.removeAttribute("hidden");
      btnInstall.textContent = "Installeren";
    }
    showBanner();
    showStartInstall();
  });

  window.addEventListener("appinstalled", () => {
    deferredPrompt = null;
    hideBanner();
    hideStartInstall();
    try {
      localStorage.setItem(DISMISS_KEY, "1");
    } catch {
      /* ignore */
    }
  });

  if (btnInstall) {
    btnInstall.addEventListener("click", () => {
      promptInstall().catch(() => {});
    });
  }

  if (btnStartInstall) {
    btnStartInstall.addEventListener("click", () => {
      promptInstall().catch(() => {});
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

  if (btnStartUpdate) {
    btnStartUpdate.addEventListener("click", () => {
      applyUpdateAndReload().catch(() => {
        if (startUpdateDetail) {
          startUpdateDetail.textContent = "Update mislukt. Probeer opnieuw of herlaad handmatig.";
        }
        updateInFlight = false;
      });
    });
  }

  function showStopOverlay(message) {
    if (!stopOverlay) return;
    if (stopMessage && message) stopMessage.textContent = message;
    stopOverlay.hidden = false;
    stopOverlay.removeAttribute("hidden");
  }

  function hideStopOverlay() {
    if (!stopOverlay) return;
    stopOverlay.hidden = true;
    stopOverlay.setAttribute("hidden", "");
  }

  function tryCloseApp() {
    const standalone = isStandalone();
    try {
      window.close();
    } catch {
      /* ignore */
    }
    window.setTimeout(() => {
      if (!window.closed) {
        if (standalone) {
          showStopOverlay(
            "Sluit de Memory-app via de systeemnavigatie (recente apps / venster sluiten), of tik hieronder op “Venster sluiten”."
          );
        } else {
          showStopOverlay(
            "Deze browser laat het tabblad niet automatisch sluiten. Sluit de tab zelf, of tik op “Venster sluiten”."
          );
        }
      }
    }, 150);
  }

  function bindStop(btn) {
    if (!btn) return;
    btn.addEventListener("click", () => tryCloseApp());
  }

  bindStop(btnStopStart);
  bindStop(btnStopSettings);

  if (btnStopClose) {
    btnStopClose.addEventListener("click", () => {
      try {
        window.close();
      } catch {
        /* ignore */
      }
      window.setTimeout(() => {
        if (!window.closed && stopMessage) {
          stopMessage.textContent =
            "Sluiten lukte niet automatisch. Gebruik de knop of het menu van je browser/app om dit venster of deze tab te sluiten.";
        }
      }, 150);
    });
  }

  if (btnStopDismiss) {
    btnStopDismiss.addEventListener("click", () => hideStopOverlay());
  }

  if ("serviceWorker" in navigator) {
    window.addEventListener("load", () => {
      navigator.serviceWorker
        .register(`./sw.js?v=${encodeURIComponent(EMBEDDED_VERSION)}`, { scope: "./" })
        .catch(() => {
          /* SW optioneel bij file:// */
        });
      window.setTimeout(() => {
        probeForUpdate({ silent: true }).catch(() => {});
      }, 900);
    });
  } else {
    window.setTimeout(() => {
      probeForUpdate({ silent: true }).catch(() => {});
    }, 900);
  }

  initRunningVersion();

  if (!isStandalone()) {
    showStartInstall();
    setIosHint();
    if (banner) {
      if (btnInstall) {
        btnInstall.hidden = false;
        btnInstall.removeAttribute("hidden");
        if (!deferredPrompt) btnInstall.textContent = "Toevoegen aan startscherm";
      }
      if (!wasDismissed()) {
        window.setTimeout(() => {
          if (!deferredPrompt && hint && !hint.textContent) {
            hint.hidden = false;
            hint.removeAttribute("hidden");
            hint.textContent = fallbackInstallText();
          }
          showBanner();
          showStartInstall();
        }, 600);
      }
    }
  } else {
    hideBanner();
    hideStartInstall();
  }
})();
