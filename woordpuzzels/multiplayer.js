(() => {
  "use strict";

  const CODE_CHARS = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  const CODE_LEN = 6;
  const TOPIC_PREFIX = "wppz11-";
  const PROTOCOL_V = 11;
  const NTFY_BASE = "https://ntfy.sh/";
  const HELLO_MS = 2500;
  const JOIN_TIMEOUT_MS = 30000;
  const PING_INTERVAL_MS = 25000;
  /** Slow backup only when SSE looks dead — keep well under ntfy rate limits */
  const POLL_FALLBACK_MS = 6000;
  const LOCAL_BUS = "woordpuzzels-duo-v11";
  const LOCAL_PREFIX = "woordpuzzels-duo-room-";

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
    let s = "wp-";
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
   * Duo session:
   * 1) BroadcastChannel + localStorage — same browser / two tabs (no ntfy)
   * 2) ntfy SSE — primary path for two phones
   * 3) rare JSON poll — only if SSE is quiet/broken (avoids 429 rate limits)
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
      this._es = null;
      this._connectedPeer = false;
      this._helloTimer = null;
      this._pingTimer = null;
      this._pollTimer = null;
      this._joinTimeout = null;
      this._destroyed = false;
      this._seenIds = new Set();
      this._since = 0;
      this._pollInFlight = false;
      this._sseAlive = false;
      this._lastRemoteAt = 0;
      this._rateLimitedUntil = 0;
      this._bc = null;
      this._onStorage = null;
      this._localSeq = 0;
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
      if (this._pollTimer != null) {
        window.clearInterval(this._pollTimer);
        this._pollTimer = null;
      }
      if (this._joinTimeout != null) {
        window.clearTimeout(this._joinTimeout);
        this._joinTimeout = null;
      }
    }

    _closeEventSource() {
      if (this._es) {
        try {
          this._es.close();
        } catch {
          /* ignore */
        }
        this._es = null;
      }
      this._sseAlive = false;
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

    /**
     * Same-origin tabs: BroadcastChannel + localStorage (works without ntfy).
     */
    _openLocalBus() {
      this._closeLocalBus();
      if (!this.roomCode) return;

      if (typeof BroadcastChannel !== "undefined") {
        try {
          this._bc = new BroadcastChannel(LOCAL_BUS);
          this._bc.onmessage = (ev) => {
            const msg = ev && ev.data;
            if (!msg || msg.code !== this.roomCode) return;
            this._handleIncoming(msg.payload, "bc-" + msg.seq);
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
          this._handleIncoming(wrap.payload, "ls-" + wrap.seq);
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
        /* ignore quota */
      }
    }

    _rateLimited() {
      return Date.now() < this._rateLimitedUntil;
    }

    /**
     * @param {object} payload
     */
    _publishRemote(payload) {
      if (!this.topic || this._destroyed || !this.clientId) return;
      if (this._rateLimited()) return;
      const url = NTFY_BASE + this.topic;
      try {
        fetch(url, {
          method: "POST",
          body: JSON.stringify(payload),
          headers: { "Content-Type": "text/plain" },
          cache: "no-store",
        })
          .then((res) => {
            if (res && res.status === 429) {
              this._rateLimitedUntil = Date.now() + 20000;
              this._emitStatus(
                "Verbindingsdienst even vol — lokaal blijft werken, wacht 20s"
              );
            }
          })
          .catch(() => {});
      } catch {
        /* ignore */
      }
    }

    _publish(payload) {
      if (!payload || typeof payload !== "object") return;
      const body = Object.assign({}, payload, {
        from: this.clientId,
        v: PROTOCOL_V,
      });
      // Always fan out locally (two tabs same PC) + remotely (two phones)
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

    _markConnected() {
      if (this._connectedPeer || this._destroyed) return false;
      this._connectedPeer = true;
      if (this.role === "guest") {
        this._publish({ type: "hello", role: "guest" });
      }
      if (this._helloTimer != null) {
        window.clearInterval(this._helloTimer);
        this._helloTimer = null;
      }
      if (this._joinTimeout != null) {
        window.clearTimeout(this._joinTimeout);
        this._joinTimeout = null;
      }
      this._emitStatus("Verbonden");
      this._startPing();
      if (typeof this.onConnected === "function") {
        try {
          this.onConnected();
        } catch (err) {
          console.warn("[WoordDuo] onConnected error", err);
        }
      }
      return true;
    }

    /**
     * @param {object} data
     * @param {string} [msgId]
     */
    _handleIncoming(data, msgId) {
      if (this._destroyed) return;
      if (!data || typeof data !== "object") return;
      if (data.from && data.from === this.clientId) return;

      if (msgId) {
        if (this._seenIds.has(msgId)) return;
        this._seenIds.add(msgId);
        if (this._seenIds.size > 100) {
          this._seenIds = new Set(Array.from(this._seenIds).slice(-50));
        }
      }

      this._lastRemoteAt = Date.now();
      const type = data.type;

      if (this.role === "host") {
        if (type === "hello" && data.role === "guest") {
          this._publish({ type: "welcome", role: "host" });
          this._markConnected();
          return;
        }
      } else if (this.role === "guest") {
        if (
          (type === "hello" && data.role === "host") ||
          type === "welcome"
        ) {
          this._markConnected();
          return;
        }
        if (type === "start" || type === "new-round") {
          this._markConnected();
          if (typeof this.onMessage === "function") this.onMessage(data);
          return;
        }
      }

      if (type === "hello" || type === "welcome" || type === "ping") return;
      if (typeof this.onMessage === "function") this.onMessage(data);
    }

    _ingestEnvelope(envelope) {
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
      this._handleIncoming(data, envelope.id ? String(envelope.id) : undefined);
    }

    async _pollOnce() {
      if (this._destroyed || !this.topic || this._pollInFlight) return;
      if (this._rateLimited()) return;
      // Skip poll while SSE is healthy and recently received traffic
      if (
        this._sseAlive &&
        this._lastRemoteAt &&
        Date.now() - this._lastRemoteAt < POLL_FALLBACK_MS * 2
      ) {
        return;
      }
      this._pollInFlight = true;
      try {
        // ntfy accepts unix time for since= ; duration forms often return empty on poll=1
        const since =
          this._since > 0
            ? this._since
            : Math.floor(Date.now() / 1000) - 120;
        const url =
          NTFY_BASE +
          this.topic +
          "/json?poll=1&since=" +
          encodeURIComponent(String(since));
        const res = await fetch(url, {
          method: "GET",
          cache: "no-store",
        });
        if (res.status === 429) {
          this._rateLimitedUntil = Date.now() + 20000;
          this._emitStatus(
            "Te veel verkeer naar de relay — even wachten (20s)"
          );
          return;
        }
        if (!res.ok) return;
        const text = await res.text();
        if (!text || !String(text).trim()) return;
        for (const line of String(text).split(/\r?\n/)) {
          const trimmed = line.trim();
          if (!trimmed) continue;
          try {
            this._ingestEnvelope(JSON.parse(trimmed));
          } catch {
            /* ignore */
          }
        }
      } catch {
        /* ignore */
      } finally {
        this._pollInFlight = false;
      }
    }

    _startFallbackPoll() {
      if (this._pollTimer != null) return;
      this._pollTimer = window.setInterval(() => {
        this._pollOnce();
      }, POLL_FALLBACK_MS);
    }

    /**
     * Open SSE (primary). Never block forever — resolve quickly and keep SSE in background.
     * @returns {Promise<void>}
     */
    _openReceive() {
      return new Promise((resolve) => {
        this._openLocalBus();
        this._startFallbackPoll();

        let settled = false;
        const done = () => {
          if (settled) return;
          settled = true;
          resolve();
        };

        // Don't wait long — local bus already works; SSE is bonus for phones
        const fallbackTimer = window.setTimeout(done, 800);

        if (!this.topic || typeof EventSource === "undefined") {
          window.clearTimeout(fallbackTimer);
          done();
          return;
        }

        let es;
        try {
          es = new EventSource(NTFY_BASE + this.topic + "/sse");
        } catch {
          window.clearTimeout(fallbackTimer);
          done();
          return;
        }
        this._es = es;

        es.onopen = () => {
          this._sseAlive = true;
          window.clearTimeout(fallbackTimer);
          done();
        };

        es.onmessage = (ev) => {
          if (this._destroyed) return;
          this._sseAlive = true;
          try {
            this._ingestEnvelope(JSON.parse(String(ev.data || "")));
          } catch {
            /* ignore */
          }
        };

        es.onerror = () => {
          if (this._destroyed) return;
          this._sseAlive = false;
          if (this._connectedPeer) {
            this._emitStatus("Netwerk haperde — opnieuw proberen…");
          }
          // Trigger one backup poll
          this._pollOnce();
        };
      });
    }

    host() {
      return new Promise(async (resolve, reject) => {
        this.destroy();
        this._destroyed = false;
        this._seenIds = new Set();
        this._since = Math.floor(Date.now() / 1000) - 5;
        this._rateLimitedUntil = 0;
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

          this._emitStatus("Kamer klaar — wachten op tegenstander…");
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
        this._since = Math.floor(Date.now() / 1000) - 120;
        this._rateLimitedUntil = 0;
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
            console.warn("[WoordDuo] onConnected error", err);
          }
          finishOk();
        };

        try {
          this._emitStatus("Verbinden…");
          await this._openReceive();
          if (this._destroyed) {
            finishFail(new Error("Sessie gestopt"));
            return;
          }

          // Catch host hello already sitting in localStorage from other tab
          try {
            const raw = localStorage.getItem(this._localKey());
            if (raw) {
              const wrap = JSON.parse(raw);
              if (wrap && wrap.code === this.roomCode && wrap.payload) {
                this._handleIncoming(wrap.payload, "ls-boot-" + wrap.seq);
              }
            }
          } catch {
            /* ignore */
          }

          if (!this._connectedPeer) {
            this._emitStatus("Host zoeken… laat dit scherm open");
            this._publish({ type: "hello", role: "guest" });
            this._pollOnce();
            this._helloTimer = window.setInterval(() => {
              if (this._connectedPeer || this._destroyed) return;
              this._publish({ type: "hello", role: "guest" });
            }, HELLO_MS);
          }

          this._joinTimeout = window.setTimeout(() => {
            finishFail(
              new Error(
                "Host niet gevonden. Zorg dat de host open blijft, jullie dezelfde versie hebben, en probeer opnieuw over 20 seconden (relay-limiet)."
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
      this._pollInFlight = false;
    }
  }

  window.WoordDuo = { DuoSession, randomCode, TOPIC_PREFIX, PROTOCOL_V };
})();
