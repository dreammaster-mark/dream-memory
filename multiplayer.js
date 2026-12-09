(() => {
  "use strict";

  /**
   * === MEMORY DUO CONNECT (afgeleid van Woordpuzzels) — (niet wijzigen tenzij expliciet gevraagd) ===
   * Werkt sinds 2026023/2026024 voor: PC-tabs én gsm ↔ S12.
   * 2026030: dual-relay (publish+listen op ALLE ntfy-servers) — geen gesplitste
   *          failover meer, wél redundantie als één relay 429 geeft.
   * 2026033: guest blijft pollen tot startwoord binnen is (niet stoppen bij welcome).
   *
   * HOU DIT ZO BIJ UPDATES:
   * 1) Zelfde browser/tabs: BroadcastChannel + localStorage (lokaal, geen ntfy).
   * 2) Twee telefoons: ntfy via JSON long-poll stream (+ SSE bonus) op poort 443.
   * 3) Korte poll=1 ALLEEN tijdens handshake; daarna stoppen.
   * 4) Geen agressieve timers (turn-sync / hello / poll) — dat geeft HTTP 429
   *    op de gratis relay en “verbinden lukt niet” op gsm.
   * 5) Bij 429: BACKOFF op die ene server; blijf de andere gebruiken.
   *    NOOIT “kies één server en roteer per toestel” (dat splitste host/guest).
   * 6) Topic-prefix / PROTOCOL_V alleen bumpen als BEIDE clients mee moeten.
   *
   * REGRESSIES DIE WE AL HADDEN (niet herhalen):
   * - poll elke ~1.2s permanent → rate limit → stil falen
   * - turn-sync elke ~0.9s → zelfde
   * - topic wppz12 terwijl andere build op wppz11 zat → nooit connect
   * - alleen op SSE vertrouwen op mobiel zonder long-poll fallback
   * - per-toestel ntfy failover → host op code / joiner enkel alfabet
   * - alleen ntfy.sh zonder backup → join faalt als die relay vol zit
   */
  const CODE_CHARS = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  const CODE_LEN = 6;
  /** 2026.0014: host-autoritair protocol — topic bump zodat oude clients niet mengen */
  const TOPIC_PREFIX = "dmem2-";
  const PROTOCOL_V = 2;
  /** Alle relays — elke peer POST én LUISTERT op allemaal (geen split) */
  const NTFY_SERVERS = ["https://ntfy.sh/", "https://ntfy.adminforge.de/"];
  const HELLO_MS = 2800;
  const JOIN_TIMEOUT_MS = 45000;
  const PING_INTERVAL_MS = 20000;
  /** Short poll only during handshake (until connected) */
  const HANDSHAKE_POLL_MS = 2800;
  const LOCAL_BUS = "dream-memory-duo-v2";
  const LOCAL_PREFIX = "dream-memory-duo-room-v2-";

  function randomCode(len = CODE_LEN) {
    let s = "";
    const buf = new Uint8Array(len);
    crypto.getRandomValues(buf);
    for (let i = 0; i < len; i++) s += CODE_CHARS[buf[i] % CODE_CHARS.length];
    return s;
  }

  function randomClientId() {
    const buf = new Uint8Array(6);
    crypto.getRandomValues(buf);
    let s = "dm-";
    for (let i = 0; i < buf.length; i++) {
      s += CODE_CHARS[buf[i] % CODE_CHARS.length];
    }
    return s;
  }

  function normalizeCode(code) {
    return String(code || "")
      .toUpperCase()
      .replace(/[^A-Z0-9]/g, "")
      .slice(0, CODE_LEN);
  }

  function roomTopic(code) {
    return TOPIC_PREFIX + code;
  }

  /**
   * Duo session for PC tabs (local bus) + phones (ntfy long-poll / SSE).
   */
  class DuoSession {
    constructor() {
      this.clientId = null;
      this.role = null;
      this.roomCode = null;
      this.topic = null;
      this.onMessage = null;
      this.onStatus = null;
      this.onConnected = null;
      this.onDisconnected = null;
      this._esList = [];
      this._connectedPeer = false;
      this._helloTimer = null;
      this._pingTimer = null;
      this._handshakePollTimer = null;
      this._joinTimeout = null;
      this._destroyed = false;
      this._seenIds = new Set();
      /** Cross-relay dedupe: same logical mid arrives twice (ntfy.sh + adminforge) */
      this._seenMids = new Set();
      this._since = 0;
      this._pollInFlight = false;
      this._sseAlive = false;
      this._streamAlive = false;
      /** @type {Record<string, number>} */
      this._rateLimitedUntil = {};
      this._bc = null;
      this._onStorage = null;
      this._localSeq = 0;
      /** @type {AbortController[]} */
      this._streamAborts = [];
      this._streamEpoch = 0;
      /** Guest: keep handshake poll until first start */
      this._gotGameStart = false;
      this._lastRemoteAt = 0;
    }

    _newMid() {
      const buf = new Uint8Array(8);
      crypto.getRandomValues(buf);
      let s = "";
      for (let i = 0; i < buf.length; i++) s += CODE_CHARS[buf[i] % CODE_CHARS.length];
      return s;
    }

    _servers() {
      return NTFY_SERVERS;
    }

    _serverLimited(base) {
      return Date.now() < (this._rateLimitedUntil[base] || 0);
    }

    _noteRateLimit(base) {
      this._rateLimitedUntil[base] = Date.now() + 12000;
      const anyOpen = this._servers().some((b) => !this._serverLimited(b));
      this._emitStatus(
        anyOpen
          ? "Eén relay even vol — andere blijft actief…"
          : "Relay even vol — 12s wachten, scherm open laten…"
      );
    }

    _emitStatus(msg) {
      if (typeof this.onStatus === "function") this.onStatus(msg);
    }

    _clearTimers() {
      if (this._helloTimer != null) {
        window.clearInterval(this._helloTimer);
        this._helloTimer = null;
      }
      if (this._pingTimer != null) {
        window.clearInterval(this._pingTimer);
        this._pingTimer = null;
      }
      if (this._handshakePollTimer != null) {
        window.clearInterval(this._handshakePollTimer);
        this._handshakePollTimer = null;
      }
      if (this._joinTimeout != null) {
        window.clearTimeout(this._joinTimeout);
        this._joinTimeout = null;
      }
    }

    _closeEventSource() {
      for (const es of this._esList) {
        try {
          es.close();
        } catch {
          /* ignore */
        }
      }
      this._esList = [];
      this._sseAlive = false;
    }

    _stopStream() {
      this._streamEpoch += 1;
      for (const ac of this._streamAborts) {
        try {
          ac.abort();
        } catch {
          /* ignore */
        }
      }
      this._streamAborts = [];
      this._streamAlive = false;
    }

    _closeLocalBus() {
      if (this._bc) {
        try {
          this._bc.close();
        } catch {
          /* ignore */
        }
        this._bc = null;
      }
      if (this._onStorage) {
        window.removeEventListener("storage", this._onStorage);
        this._onStorage = null;
      }
    }

    _localKey() {
      return LOCAL_PREFIX + (this.roomCode || "");
    }

    _openLocalBus() {
      this._closeLocalBus();
      if (!this.roomCode) return;

      if (typeof BroadcastChannel !== "undefined") {
        try {
          this._bc = new BroadcastChannel(LOCAL_BUS);
          this._bc.onmessage = (ev) => {
            const msg = ev && ev.data;
            if (!msg || msg.code !== this.roomCode) return;
            this._handleIncoming(msg.payload, "bc-" + msg.seq, "local");
          };
        } catch {
          this._bc = null;
        }
      }

      this._onStorage = (ev) => {
        if (!ev || ev.key !== this._localKey()) return;
        if (!ev.newValue) return;
        try {
          const wrap = JSON.parse(ev.newValue);
          if (!wrap || wrap.code !== this.roomCode) return;
          this._handleIncoming(wrap.payload, "ls-" + wrap.seq, "local");
        } catch {
          /* ignore */
        }
      };
      window.addEventListener("storage", this._onStorage);
    }

    _publishLocal(payload) {
      if (!this.roomCode || this._destroyed) return;
      this._localSeq += 1;
      const wrap = {
        code: this.roomCode,
        seq: this._localSeq,
        payload,
        at: Date.now(),
      };
      if (this._bc) {
        try {
          this._bc.postMessage(wrap);
        } catch {
          /* ignore */
        }
      }
      try {
        localStorage.setItem(this._localKey(), JSON.stringify(wrap));
      } catch {
        /* ignore */
      }
    }

    _publishRemote(payload) {
      if (!this.topic || this._destroyed || !this.clientId) return;
      const body = JSON.stringify(payload);
      for (const base of this._servers()) {
        if (this._serverLimited(base)) continue;
        const url = base + this.topic;
        try {
          fetch(url, {
            method: "POST",
            body,
            headers: { "Content-Type": "text/plain" },
            cache: "no-store",
          })
            .then((res) => {
              if (res && res.status === 429) {
                this._noteRateLimit(base);
              }
            })
            .catch(() => {
              /* transient — hello/ping will retry */
            });
        } catch {
          /* ignore */
        }
      }
    }

    _publish(payload) {
      if (!payload || typeof payload !== "object") return;
      const mid = payload.mid || this._newMid();
      const body = Object.assign({}, payload, {
        from: this.clientId,
        v: PROTOCOL_V,
        mid,
      });
      // Own mid: ignore echoes from dual-relay / local loop
      this._seenMids.add(mid);
      this._publishLocal(body);
      this._publishRemote(body);
    }

    _startPing() {
      if (this._pingTimer != null) {
        window.clearInterval(this._pingTimer);
        this._pingTimer = null;
      }
      this._pingTimer = window.setInterval(() => {
        this._publish({ type: "ping" });
      }, PING_INTERVAL_MS);
    }

    _stopHandshakePoll() {
      if (this._handshakePollTimer != null) {
        window.clearInterval(this._handshakePollTimer);
        this._handshakePollTimer = null;
      }
    }

    _needsHandshakePoll() {
      if (this._destroyed) return false;
      // Guest must keep polling until the start word arrives — stopping at
      // welcome/hello dropped the start packet when the live stream blipped.
      if (this.role === "guest") return !this._gotGameStart;
      return !this._connectedPeer;
    }

    _startHandshakePoll() {
      this._stopHandshakePoll();
      this._pollOnce({ handshakeOnly: true });
      this._handshakePollTimer = window.setInterval(() => {
        if (!this._needsHandshakePoll()) {
          this._stopHandshakePoll();
          return;
        }
        this._pollOnce({ handshakeOnly: true });
      }, HANDSHAKE_POLL_MS);
    }

    _markGameStarted() {
      this._gotGameStart = true;
      if (this.role === "guest") this._stopHandshakePoll();
    }

    _markConnected(via) {
      if (this._connectedPeer || this._destroyed) return false;
      this._connectedPeer = true;
      if (this.role === "guest") {
        this._publish({ type: "hello", role: "guest" });
      }
      // Host: stop handshake poll. Guest: keep polling until start word.
      if (this.role === "host") {
        this._stopHandshakePoll();
      } else if (!this._gotGameStart) {
        this._startHandshakePoll();
      }
      if (this._helloTimer != null) {
        window.clearInterval(this._helloTimer);
        this._helloTimer = null;
      }
      if (this._joinTimeout != null) {
        window.clearTimeout(this._joinTimeout);
        this._joinTimeout = null;
      }
      const how =
        via === "local"
          ? "Verbonden (zelfde toestel/browser)"
          : "Verbonden (internet)";
      this._emitStatus(how);
      this._startPing();
      if (typeof this.onConnected === "function") {
        try {
          this.onConnected();
        } catch (err) {
          console.warn("[MemoryDuo] onConnected error", err);
        }
      }
      return true;
    }

    /**
     * @param {object} data
     * @param {string} [msgId]
     * @param {"local"|"remote"} [via]
     */
    _handleIncoming(data, msgId, via) {
      if (this._destroyed) return;
      if (!data || typeof data !== "object") return;
      if (data.from && data.from === this.clientId) return;

      if (msgId) {
        if (this._seenIds.has(msgId)) return;
        this._seenIds.add(msgId);
        if (this._seenIds.size > 200) {
          this._seenIds = new Set(Array.from(this._seenIds).slice(-100));
        }
      }

      // Same payload on both relays → different ntfy ids; dedupe on mid
      if (data.mid) {
        if (this._seenMids.has(data.mid)) return;
        this._seenMids.add(data.mid);
        if (this._seenMids.size > 300) {
          this._seenMids = new Set(Array.from(this._seenMids).slice(-150));
        }
      }

      if (via === "remote") this._lastRemoteAt = Date.now();
      const type = data.type;
      const path = via === "local" ? "local" : "remote";

      if (this.role === "host") {
        if (type === "hello" && data.role === "guest") {
          this._publish({ type: "welcome", role: "host" });
          this._markConnected(path);
          return;
        }
      } else if (this.role === "guest") {
        if (
          (type === "hello" && data.role === "host") ||
          type === "welcome"
        ) {
          this._markConnected(path);
          return;
        }
        if (type === "start" || type === "state") {
          this._markConnected(path);
          if (type === "start") this._markGameStarted();
          if (typeof this.onMessage === "function") this.onMessage(data);
          return;
        }
      }

      if (type === "start" || type === "state") {
        this._markGameStarted();
      }

      if (type === "hello" || type === "welcome" || type === "ping") return;
      // Guest asking for start/round/state also proves presence
      if (
        type === "start-request" ||
        type === "round-request" ||
        type === "state-request" ||
        type === "flip-request" ||
        type === "rematch-request"
      ) {
        if (this.role === "host" && !this._connectedPeer) {
          this._publish({ type: "welcome", role: "host" });
          this._markConnected(path);
        }
        if (typeof this.onMessage === "function") this.onMessage(data);
        return;
      }
      if (typeof this.onMessage === "function") this.onMessage(data);
    }

    _ingestEnvelope(envelope, via) {
      if (!envelope || typeof envelope !== "object") return;
      if (envelope.time && Number(envelope.time) > this._since) {
        this._since = Number(envelope.time);
      }
      if (envelope.event && envelope.event !== "message") return;
      const raw = envelope.message;
      if (raw == null) return;
      let data;
      try {
        data = typeof raw === "string" ? JSON.parse(raw) : raw;
      } catch {
        return;
      }
      this._handleIncoming(
        data,
        envelope.id ? String(envelope.id) : undefined,
        via || "remote"
      );
    }

    /**
     * One-shot poll — every non-limited relay.
     * @param {{ handshakeOnly?: boolean }} [opts]
     *   handshakeOnly: stop early once peer connected (default handshake path).
     *   false/omit during catch-up so in-game snapshots niet gemist worden.
     */
    async _pollOnce(opts = {}) {
      const handshakeOnly = opts.handshakeOnly !== false;
      if (this._destroyed || !this.topic || this._pollInFlight) return;
      this._pollInFlight = true;
      try {
        // since = laatste envelope.time; nooit “nu” zonder lookback bij koude start
        const since =
          this._since > 0
            ? this._since
            : Math.floor(Date.now() / 1000) - 180;
        await Promise.all(
          this._servers().map(async (base) => {
            if (this._destroyed) return;
            if (handshakeOnly && this._connectedPeer) return;
            if (this._serverLimited(base)) return;
            try {
              const url =
                base +
                this.topic +
                "/json?poll=1&since=" +
                encodeURIComponent(String(since));
              const res = await fetch(url, {
                method: "GET",
                cache: "no-store",
              });
              if (res.status === 429) {
                this._noteRateLimit(base);
                return;
              }
              if (!res.ok) return;
              const text = await res.text();
              if (!text || !String(text).trim()) return;
              for (const line of String(text).split(/\r?\n/)) {
                const trimmed = line.trim();
                if (!trimmed) continue;
                try {
                  this._ingestEnvelope(JSON.parse(trimmed), "remote");
                } catch {
                  /* ignore */
                }
              }
            } catch {
              /* ignore */
            }
          })
        );
      } finally {
        this._pollInFlight = false;
      }
    }

    /** In-game catch-up poll (beide relays, negeert connected-gate). */
    pollCatchUp() {
      return this._pollOnce({ handshakeOnly: false });
    }

    /**
     * Long-lived JSON stream per relay — primary remote receive for phones.
     */
    async _runJsonStreamOn(base, epoch) {
      if (this._destroyed || !this.topic) return;
      if (epoch !== this._streamEpoch) return;
      if (this._serverLimited(base)) {
        window.setTimeout(
          () => this._runJsonStreamOn(base, this._streamEpoch),
          2000
        );
        return;
      }

      const ac =
        typeof AbortController !== "undefined" ? new AbortController() : null;
      if (ac) this._streamAborts.push(ac);

      const since =
        this._since > 0 ? this._since : Math.floor(Date.now() / 1000) - 120;
      const url =
        base +
        this.topic +
        "/json?since=" +
        encodeURIComponent(String(since));

      try {
        const res = await fetch(url, {
          method: "GET",
          cache: "no-store",
          signal: ac ? ac.signal : undefined,
        });
        if (this._destroyed || epoch !== this._streamEpoch) return;
        if (res.status === 429) {
          this._noteRateLimit(base);
          window.setTimeout(
            () => this._runJsonStreamOn(base, this._streamEpoch),
            2000
          );
          return;
        }
        if (!res.ok || !res.body) {
          window.setTimeout(
            () => this._runJsonStreamOn(base, this._streamEpoch),
            2000
          );
          return;
        }

        this._streamAlive = true;
        const reader = res.body.getReader();
        const decoder = new TextDecoder();
        let buffer = "";

        while (!this._destroyed && epoch === this._streamEpoch) {
          const { done, value } = await reader.read();
          if (done) break;
          buffer += decoder.decode(value, { stream: true });
          let idx;
          while ((idx = buffer.indexOf("\n")) >= 0) {
            const line = buffer.slice(0, idx).trim();
            buffer = buffer.slice(idx + 1);
            if (!line) continue;
            try {
              this._ingestEnvelope(JSON.parse(line), "remote");
            } catch {
              /* ignore */
            }
          }
        }
      } catch (err) {
        if (this._destroyed || (ac && ac.signal.aborted)) return;
      }

      if (!this._destroyed && epoch === this._streamEpoch) {
        window.setTimeout(
          () => this._runJsonStreamOn(base, this._streamEpoch),
          1500
        );
      }
    }

    _restartStream() {
      this._stopStream();
      const epoch = this._streamEpoch;
      for (const base of this._servers()) {
        this._runJsonStreamOn(base, epoch);
      }
    }

    _openSse() {
      this._closeEventSource();
      if (!this.topic || typeof EventSource === "undefined") return;
      for (const base of this._servers()) {
        let es;
        try {
          es = new EventSource(base + this.topic + "/sse");
        } catch {
          continue;
        }
        this._esList.push(es);
        es.onopen = () => {
          this._sseAlive = true;
        };
        es.onmessage = (ev) => {
          if (this._destroyed) return;
          this._sseAlive = true;
          try {
            this._ingestEnvelope(JSON.parse(String(ev.data || "")), "remote");
          } catch {
            /* ignore */
          }
        };
        es.onerror = () => {
          /* keep others */
        };
      }
    }

    /**
     * @returns {Promise<void>}
     */
    _openReceive() {
      return new Promise((resolve) => {
        this._openLocalBus();
        this._restartStream();
        this._openSse();
        this._startHandshakePoll();
        // Don't block UI on network — local bus is instant
        window.setTimeout(resolve, 200);
      });
    }

    host() {
      return new Promise(async (resolve, reject) => {
        this.destroy();
        this._destroyed = false;
        this._seenIds = new Set();
        this._seenMids = new Set();
        // Look back enough to catch a guest hello that landed while we spun up
        this._since = Math.floor(Date.now() / 1000) - 120;
        this._rateLimitedUntil = {};
        this._gotGameStart = false;
        this.role = "host";
        this._connectedPeer = false;
        this.clientId = randomClientId();

        const code = randomCode(CODE_LEN);
        this.roomCode = code;
        this.topic = roomTopic(code);

        try {
          this._emitStatus("Kamer maken…");
          await this._openReceive();
          if (this._destroyed) {
            reject(new Error("Sessie gestopt"));
            return;
          }

          this._emitStatus(
            "Code klaar — open op de andere telefoon en join. Scherm open laten."
          );
          this._publish({ type: "hello", role: "host" });
          this._helloTimer = window.setInterval(() => {
            if (this._connectedPeer || this._destroyed) return;
            this._publish({ type: "hello", role: "host" });
          }, HELLO_MS);

          resolve(code);
        } catch (err) {
          this.destroy();
          reject(
            err instanceof Error
              ? err
              : new Error("Kamer maken mislukt. Check je internet.")
          );
        }
      });
    }

    join(code) {
      const clean = normalizeCode(code);
      if (clean.length !== CODE_LEN) {
        return Promise.reject(
          new Error("Voer de 6-lettercode exact in (6 tekens).")
        );
      }

      return new Promise(async (resolve, reject) => {
        this.destroy();
        this._destroyed = false;
        this._seenIds = new Set();
        this._seenMids = new Set();
        this._since = Math.floor(Date.now() / 1000) - 180;
        this._rateLimitedUntil = {};
        this._gotGameStart = false;
        this.role = "guest";
        this._connectedPeer = false;
        this.clientId = randomClientId();
        this.roomCode = clean;
        this.topic = roomTopic(clean);

        let settled = false;

        const finishFail = (err) => {
          if (settled || this._destroyed) return;
          if (this._connectedPeer) {
            settled = true;
            resolve(clean);
            return;
          }
          settled = true;
          this.destroy();
          reject(err instanceof Error ? err : new Error(String(err)));
        };

        const finishOk = () => {
          if (settled || this._destroyed) return;
          settled = true;
          if (this._joinTimeout != null) {
            window.clearTimeout(this._joinTimeout);
            this._joinTimeout = null;
          }
          resolve(clean);
        };

        const userOnConnected = this.onConnected;
        this.onConnected = () => {
          try {
            if (typeof userOnConnected === "function") userOnConnected();
          } catch (err) {
            console.warn("[MemoryDuo] onConnected error", err);
          }
          finishOk();
        };

        try {
          this._emitStatus("Verbinden via internet…");
          await this._openReceive();
          if (this._destroyed) {
            finishFail(new Error("Sessie gestopt"));
            return;
          }

          try {
            const raw = localStorage.getItem(this._localKey());
            if (raw) {
              const wrap = JSON.parse(raw);
              if (wrap && wrap.code === this.roomCode && wrap.payload) {
                this._handleIncoming(
                  wrap.payload,
                  "ls-boot-" + wrap.seq,
                  "local"
                );
              }
            }
          } catch {
            /* ignore */
          }

          if (!this._connectedPeer) {
            this._emitStatus(
              "Host zoeken op netwerk… beide op dezelfde versie? Scherm open laten."
            );
            this._publish({ type: "hello", role: "guest" });
            this._helloTimer = window.setInterval(() => {
              if (this._connectedPeer || this._destroyed) return;
              this._publish({ type: "hello", role: "guest" });
            }, HELLO_MS);
          }

          this._joinTimeout = window.setTimeout(() => {
            finishFail(
              new Error(
                "Host niet gevonden via internet. Check: Nu updaten op BEIDE toestellen (zelfde versie), host-scherm open, wifi/4G aan. Twee tabs op PC werken apart; telefoons hebben internet-relay nodig."
              )
            );
          }, JOIN_TIMEOUT_MS);
        } catch (err) {
          finishFail(
            err instanceof Error
              ? err
              : new Error("Verbinden mislukt. Check je internet.")
          );
        }
      });
    }

    send(data) {
      if (!data || typeof data !== "object") return;
      this._publish(data);
    }

    destroy() {
      this._destroyed = true;
      this._connectedPeer = false;
      this._clearTimers();
      this._stopStream();
      this._closeEventSource();
      this._closeLocalBus();
      if (this.roomCode) {
        try {
          localStorage.removeItem(LOCAL_PREFIX + this.roomCode);
        } catch {
          /* ignore */
        }
      }
      this.role = null;
      this.roomCode = null;
      this.topic = null;
      this.clientId = null;
      this._seenIds = new Set();
      this._seenMids = new Set();
      this._pollInFlight = false;
      this._rateLimitedUntil = {};
      this._lastRemoteAt = 0;
    }
  }

  window.MemoryDuo = {
    DuoSession,
    randomCode,
    TOPIC_PREFIX,
    PROTOCOL_V,
    NTFY_SERVERS,
  };
})();
