(() => {
  "use strict";

  const DISMISS_KEY = "dream-memory-install-dismiss-v1";

  const banner = document.getElementById("install-banner");
  const btnInstall = document.getElementById("btn-install");
  const btnDismiss = document.getElementById("btn-install-dismiss");
  const hint = document.getElementById("install-hint");

  /** @type {BeforeInstallPromptEvent | null} */
  let deferredPrompt = null;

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

  function setIosHint() {
    if (!hint) return;
    const ua = navigator.userAgent || "";
    const isIOS = /iPad|iPhone|iPod/.test(ua) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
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

  if ("serviceWorker" in navigator) {
    window.addEventListener("load", () => {
      navigator.serviceWorker.register("./sw.js", { scope: "./" }).catch(() => {
        /* SW optioneel bij file:// */
      });
    });
  }

  if (!isStandalone()) {
    setIosHint();
    // Desktop/Android: toon rustige hint ook zonder beforeinstallprompt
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
