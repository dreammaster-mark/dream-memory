/**
 * Gedeelde aanmeld-helpers voor Memory, Woordpuzzels en Schuifspel.
 * - Profielen: dream-memory-players-v1 (gedeeld op dezelfde origin)
 * - E-mail: alleen formaatcontrole + typo-hints (geen echte bestaanscontrole)
 * - Beheerder-mail via FormSubmit.co (geen API-sleutel; eenmalige bevestiging)
 */
(() => {
  "use strict";

  const PLAYERS_KEY = "dream-memory-players-v1";
  const LEGACY_WOORD_KEY = "woordpuzzels-players-v1";
  const MAIL_QUEUE_KEY = "dream-player-mail-queue-v1";
  const MAIL_RATE_KEY = "dream-player-mail-rate-v1";

  /**
   * FormSubmit-endpoint. Na bevestiging kan John/Walter dit vervangen door
   * de random alias uit de FormSubmit-activatiemail (e-mailadres verdwijnt dan
   * uit de client-code). Tot die tijd staat het ontvangstadres hier.
   */
  const FORMSUBMIT_ENDPOINT = "https://formsubmit.co/ajax/john-vd@hotmail.com";

  const EMAIL_MAX = 254;
  const LOCAL_MAX = 64;
  /** Strikte regex: geen spaties, één @, domein met punt, TLD ≥ 2. */
  const EMAIL_RE =
    /^[A-Za-z0-9.!#$%&'*+/=?^_`{|}~-]{1,64}@[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?)+$/;

  /** Bekende typo's → suggestie */
  const DOMAIN_TYPOS = {
    "gmial.com": "gmail.com",
    "gmal.com": "gmail.com",
    "gamil.com": "gmail.com",
    "gnail.com": "gmail.com",
    "gmai.com": "gmail.com",
    "gmail.con": "gmail.com",
    "gmail.co": "gmail.com",
    "hotmial.com": "hotmail.com",
    "hotmal.com": "hotmail.com",
    "hotmai.com": "hotmail.com",
    "hotamil.com": "hotmail.com",
    "hotmail.con": "hotmail.com",
    "hotmail.co": "hotmail.com",
    "outlok.com": "outlook.com",
    "outllok.com": "outlook.com",
    "outlook.con": "outlook.com",
    "iclod.com": "icloud.com",
    "icoud.com": "icloud.com",
    "icloud.con": "icloud.com",
    "yaho.com": "yahoo.com",
    "yahooo.com": "yahoo.com",
    "yahoo.con": "yahoo.com",
    "live.con": "live.com",
    "protonmal.com": "protonmail.com",
    "protonmail.con": "protonmail.com",
  };

  const RATE_LIMIT_MS = 45 * 1000;
  const MAX_QUEUE_ATTEMPTS = 5;
  const MAX_QUEUE_LEN = 20;

  function normalizeEmail(raw) {
    return String(raw || "")
      .trim()
      .toLowerCase()
      .replace(/\s+/g, "");
  }

  /**
   * @returns {{ ok: true, email: string } | { ok: false, error: string, suggestion?: string }}
   */
  function validateEmail(raw) {
    const email = normalizeEmail(raw);
    if (!email) {
      return { ok: false, error: "Vul een e-mailadres in." };
    }
    if (/\s/.test(String(raw || "").trim()) || String(raw || "").includes(" ")) {
      return { ok: false, error: "Een e-mailadres mag geen spaties bevatten." };
    }
    if (email.length > EMAIL_MAX) {
      return { ok: false, error: "Dit e-mailadres is te lang." };
    }
    const at = email.indexOf("@");
    if (at < 1 || email.indexOf("@", at + 1) !== -1) {
      return { ok: false, error: "Voer een geldig e-mailadres in (bijv. naam@voorbeeld.be)." };
    }
    const local = email.slice(0, at);
    const domain = email.slice(at + 1);
    if (local.length > LOCAL_MAX) {
      return { ok: false, error: "Het deel vóór de @ is te lang." };
    }
    if (!domain.includes(".") || domain.startsWith(".") || domain.endsWith(".")) {
      return { ok: false, error: "Het domein na de @ moet een punt bevatten (bijv. .be of .com)." };
    }
    if (!EMAIL_RE.test(email)) {
      return { ok: false, error: "Dit lijkt geen geldig e-mailadres. Controleer de spelling." };
    }
    const typo = DOMAIN_TYPOS[domain];
    if (typo) {
      return {
        ok: false,
        error: `Bedoelde je ${local}@${typo}? Controleer je e-mailadres.`,
        suggestion: `${local}@${typo}`,
      };
    }
    return { ok: true, email };
  }

  function accountHasEmail(account) {
    if (!account || typeof account !== "object") return false;
    const v = validateEmail(account.email);
    return v.ok;
  }

  function loadRawStore(key) {
    try {
      const raw = localStorage.getItem(key);
      if (!raw) return null;
      const parsed = JSON.parse(raw);
      if (!parsed || typeof parsed !== "object") return null;
      return parsed;
    } catch {
      return null;
    }
  }

  function emptyStore() {
    return { lastPlayer: null, accounts: {} };
  }

  function sanitizeStore(parsed) {
    const out = emptyStore();
    if (!parsed || typeof parsed !== "object") return out;
    out.lastPlayer = typeof parsed.lastPlayer === "string" ? parsed.lastPlayer : null;
    const accounts =
      parsed.accounts && typeof parsed.accounts === "object" ? parsed.accounts : {};
    for (const [name, acc] of Object.entries(accounts)) {
      if (!acc || typeof acc !== "object") continue;
      if (typeof acc.passHash !== "string" || !acc.passHash) continue;
      /** @type {Record<string, unknown>} */
      const clean = {
        passHash: acc.passHash,
        createdAt: Number(acc.createdAt) || Date.now(),
      };
      if (typeof acc.email === "string" && acc.email) {
        const v = validateEmail(acc.email);
        if (v.ok) clean.email = v.email;
      }
      if (typeof acc.mailNotifiedAt === "number") clean.mailNotifiedAt = acc.mailNotifiedAt;
      if (typeof acc.mailNotifyId === "string") clean.mailNotifyId = acc.mailNotifyId;
      out.accounts[name] = clean;
    }
    return out;
  }

  /** Merge legacy woordpuzzels-accounts in de gedeelde store (eenmalig). */
  function migrateLegacyWoordpuzzels(store) {
    const legacy = loadRawStore(LEGACY_WOORD_KEY);
    if (!legacy) return store;
    const leg = sanitizeStore(legacy);
    for (const [name, acc] of Object.entries(leg.accounts)) {
      const existing = store.accounts[name];
      if (!existing) {
        store.accounts[name] = { ...acc };
        continue;
      }
      // Zelfde naam: behoud e-mail als die ergens staat; wachtwoord van gedeelde store wint
      if (!accountHasEmail(existing) && accountHasEmail(acc)) {
        existing.email = acc.email;
      }
      if (!existing.mailNotifiedAt && acc.mailNotifiedAt) {
        existing.mailNotifiedAt = acc.mailNotifiedAt;
        existing.mailNotifyId = acc.mailNotifyId;
      }
    }
    if (!store.lastPlayer && leg.lastPlayer && store.accounts[leg.lastPlayer]) {
      store.lastPlayer = leg.lastPlayer;
    }
    try {
      localStorage.removeItem(LEGACY_WOORD_KEY);
    } catch {
      /* ignore */
    }
    return store;
  }

  function loadPlayersStore() {
    let store = sanitizeStore(loadRawStore(PLAYERS_KEY));
    store = migrateLegacyWoordpuzzels(store);
    return store;
  }

  function savePlayersStore(store) {
    localStorage.setItem(PLAYERS_KEY, JSON.stringify(store));
  }

  function setAccountEmail(store, name, email) {
    const acc = store.accounts[name];
    if (!acc) return store;
    acc.email = email;
    return store;
  }

  function loadMailQueue() {
    try {
      const raw = localStorage.getItem(MAIL_QUEUE_KEY);
      if (!raw) return [];
      const parsed = JSON.parse(raw);
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  }

  function saveMailQueue(queue) {
    try {
      localStorage.setItem(MAIL_QUEUE_KEY, JSON.stringify(queue.slice(0, MAX_QUEUE_LEN)));
    } catch {
      /* ignore */
    }
  }

  function underRateLimit() {
    try {
      const last = Number(localStorage.getItem(MAIL_RATE_KEY) || 0);
      return Date.now() - last < RATE_LIMIT_MS;
    } catch {
      return false;
    }
  }

  function markRate() {
    try {
      localStorage.setItem(MAIL_RATE_KEY, String(Date.now()));
    } catch {
      /* ignore */
    }
  }

  /**
   * Bouw payload voor FormSubmit. Geen wachtwoord — alleen "wachtwoord ingevuld: ja".
   * @param {{ gameId: string, gameName: string, playerName: string, email: string, at?: string, notifyId: string }} p
   */
  function buildMailPayload(p) {
    const at = p.at || new Date().toISOString();
    return {
      _subject: `Nieuwe speler: ${p.gameName} — ${p.playerName}`,
      _template: "table",
      _captcha: "false",
      _honey: "",
      spel: p.gameName,
      spel_id: p.gameId,
      spelersnaam: p.playerName,
      email: p.email,
      _replyto: p.email,
      tijdstip: at,
      tijdstip_lokaal: new Date(at).toLocaleString("nl-BE", {
        timeZone: "Europe/Brussels",
      }),
      wachtwoord_ingevuld: "ja",
      notify_id: p.notifyId,
    };
  }

  /**
   * Fallback zonder CORS/fetch: klassieke form-POST in verborgen iframe.
   * Werkt ook als Cloudflare AJAX vanaf sommige netwerken blokkeert.
   */
  function postFormSubmitViaIframe(payload) {
    return new Promise((resolve, reject) => {
      const frameName = `dream-fs-${Date.now()}`;
      const iframe = document.createElement("iframe");
      iframe.name = frameName;
      iframe.title = "mail";
      iframe.setAttribute("aria-hidden", "true");
      iframe.style.cssText = "position:absolute;width:0;height:0;border:0;clip:rect(0,0,0,0)";
      const form = document.createElement("form");
      form.method = "POST";
      form.action = "https://formsubmit.co/john-vd@hotmail.com";
      form.target = frameName;
      form.style.display = "none";
      for (const [key, value] of Object.entries(payload)) {
        if (value == null) continue;
        const input = document.createElement("input");
        input.type = "hidden";
        input.name = key;
        input.value = String(value);
        form.appendChild(input);
      }
      let settled = false;
      const cleanup = () => {
        try {
          form.remove();
        } catch {
          /* ignore */
        }
        try {
          iframe.remove();
        } catch {
          /* ignore */
        }
      };
      const done = (ok, detail) => {
        if (settled) return;
        settled = true;
        window.clearTimeout(timer);
        cleanup();
        if (ok) resolve(detail || { success: true, via: "iframe" });
        else reject(new Error(detail || "FormSubmit iframe mislukt"));
      };
      const timer = window.setTimeout(() => done(true, { success: true, via: "iframe-timeout" }), 8000);
      iframe.addEventListener("load", () => done(true, { success: true, via: "iframe-load" }));
      document.body.appendChild(iframe);
      document.body.appendChild(form);
      try {
        form.submit();
      } catch (err) {
        done(false, String(err && err.message ? err.message : err));
      }
    });
  }

  async function postFormSubmit(payload) {
    // 1) AJAX (voorkeur — JSON-antwoord)
    try {
      const res = await fetch(FORMSUBMIT_ENDPOINT, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Accept: "application/json",
        },
        body: JSON.stringify(payload),
      });
      let body = null;
      try {
        body = await res.json();
      } catch {
        body = null;
      }
      if (!res.ok) {
        throw new Error(`FormSubmit HTTP ${res.status}`);
      }
      // FormSubmit geeft success: "false" als string bij fouten
      if (body && (body.success === false || body.success === "false")) {
        const msg = String(body.message || "FormSubmit geweigerd");
        // Activatie nog nodig: telt als "geaccepteerd" (mail staat in wachtrij bij FormSubmit)
        if (/activat/i.test(msg)) {
          return { success: true, pendingActivation: true, message: msg };
        }
        throw new Error(msg);
      }
      return body || { success: true };
    } catch (ajaxErr) {
      // 2) iframe-fallback (geen CORS)
      try {
        return await postFormSubmitViaIframe(payload);
      } catch {
        throw ajaxErr;
      }
    }
  }

  function enqueueMail(entry) {
    const queue = loadMailQueue().filter((q) => q && q.notifyId !== entry.notifyId);
    queue.push({
      ...entry,
      attempts: Number(entry.attempts) || 0,
      queuedAt: entry.queuedAt || Date.now(),
    });
    saveMailQueue(queue);
  }

  /**
   * Verstuur of queue. Nooit een fout tonen aan de speler.
   * Eén mail per notifyId / nieuw profiel (of e-mail-aanvulling).
   */
  async function notifyRegistration({
    gameId,
    gameName,
    playerName,
    email,
    store,
  }) {
    const acc = store?.accounts?.[playerName];
    if (!acc) return { sent: false, queued: false };
    // Eén succesvolle mail per account (nieuw of e-mail aangevuld)
    if (acc.mailNotifiedAt) {
      return { sent: false, queued: false, skipped: true };
    }
    const notifyId =
      acc.mailNotifyId ||
      `${gameId}:${playerName.toLowerCase()}:${email}:${acc.createdAt || Date.now()}`;
    acc.mailNotifyId = notifyId;
    savePlayersStore(store);

    const at = new Date().toISOString();
    const payload = buildMailPayload({
      gameId,
      gameName,
      playerName,
      email,
      notifyId,
      at,
    });

    const queueEntry = {
      gameId,
      gameName,
      playerName,
      email,
      notifyId,
      at,
      attempts: 0,
    };

    try {
      if (underRateLimit()) {
        enqueueMail(queueEntry);
        return { sent: false, queued: true };
      }
      await postFormSubmit(payload);
      markRate();
      acc.mailNotifiedAt = Date.now();
      savePlayersStore(store);
      saveMailQueue(loadMailQueue().filter((q) => q.notifyId !== notifyId));
      return { sent: true, queued: false };
    } catch {
      enqueueMail(queueEntry);
      return { sent: false, queued: true };
    }
  }

  /** Achtergrond: probeer mislukte mails opnieuw (max MAX_QUEUE_ATTEMPTS). */
  async function flushMailQueue() {
    const queue = loadMailQueue();
    if (!queue.length) return;
    if (underRateLimit()) return;
    const next = queue[0];
    if (!next || !next.email || !next.notifyId) {
      saveMailQueue(queue.slice(1));
      return;
    }
    const attempts = Number(next.attempts) || 0;
    if (attempts >= MAX_QUEUE_ATTEMPTS) {
      saveMailQueue(queue.slice(1));
      return;
    }
    try {
      await postFormSubmit(
        buildMailPayload({
          gameId: next.gameId || "onbekend",
          gameName: next.gameName || "Spel",
          playerName: next.playerName || "?",
          email: next.email,
          notifyId: next.notifyId,
          at: next.at,
        })
      );
      markRate();
      const store = loadPlayersStore();
      const acc = store.accounts[next.playerName];
      if (acc && acc.mailNotifyId === next.notifyId) {
        acc.mailNotifiedAt = Date.now();
        savePlayersStore(store);
      }
      saveMailQueue(queue.slice(1));
    } catch {
      next.attempts = attempts + 1;
      queue[0] = next;
      saveMailQueue(queue);
    }
  }

  /** Privacyzin onder het e-mailveld (NL). */
  const EMAIL_PRIVACY_NL =
    "Je e-mailadres gebruiken we alleen voor de aanmelding bij het spel en delen we met de beheerder.";

  window.DreamPlayerAuth = {
    PLAYERS_KEY,
    FORMSUBMIT_ENDPOINT,
    EMAIL_PRIVACY_NL,
    normalizeEmail,
    validateEmail,
    accountHasEmail,
    loadPlayersStore,
    savePlayersStore,
    setAccountEmail,
    notifyRegistration,
    flushMailQueue,
    buildMailPayload,
    postFormSubmit,
  };

  // Stille herpoging bij laden (fouttolerant)
  try {
    setTimeout(() => {
      flushMailQueue().catch(() => {});
    }, 2500);
  } catch {
    /* ignore */
  }
})();
