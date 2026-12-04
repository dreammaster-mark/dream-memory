(() => {
  "use strict";

  const CODE_CHARS = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  const CODE_LEN = 6;
  const TOPIC_PREFIX = "wppz11-";
  const PROTOCOL_V = 11;
  const NTFY_BASE = "https://ntfy.sh/";
  const HELLO_MS = 1500;
  const JOIN_TIMEOUT_MS = 35000;
  const PING_INTERVAL_MS = 20000;
  const POLL_MS = 1200;
  const SSE_OPEN_FALLBACK_MS = 2500;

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
   * Duo session over ntfy.sh HTTPS.
   * Receive path: JSON polling (werkt op gsm) + SSE als bonus.
   * Publish: POST. Werkt op wifi en mobiel data (poort 443).
   */
  class DuoSession {
    constructor() {
      this.clientId = null;
      this.role = null; // "host" | "guest"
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
      /** @type {Set<string>} */
      this._seenIds = new Set();
      this._since = 0;
      this._pollInFlight = false;
      this._receiveReady = false;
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
    }

    /**
     * @param {object} payload
     */
    _publish(payload) {
      if (!this.topic || this._destroyed || !this.clientId) return;
      const body = Object.assign({}, payload, {
        from: this.clientId,
        v: PROTOCOL_V,
      });
      const url = NTFY_BASE + this.topic;
      try {
        fetch(url, {
          method: "POST",
          body: JSON.stringify(body),
          headers: { "Content-Type": "text/plain" },
          cache: "no-store",
        }).catch(() => {
          /* network blip — next hello/ping will retry */
        });
      } catch {
        /* ignore */
      }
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
     * @param {string} [ntfyId]
     */
    _handleIncoming(data, ntfyId) {
      if (this._destroyed) return;
      if (!data || typeof data !== "object") return;
      if (data.from && data.from === this.clientId) return;

      if (ntfyId) {
        if (this._seenIds.has(ntfyId)) return;
        this._seenIds.add(ntfyId);
        if (this._seenIds.size > 80) {
          const keep = Array.from(this._seenIds).slice(-40);
          this._seenIds = new Set(keep);
        }
      }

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
        // start bewijst dat de host er is, ook als welcome kwijt is
        if (type === "start" || type === "new-round") {
          this._markConnected();
          if (typeof this.onMessage === "function") this.onMessage(data);
          return;
        }
      }

      if (type === "hello" || type === "welcome" || type === "ping") return;
      if (type === "start-request") {
        if (typeof this.onMessage === "function") this.onMessage(data);
        return;
      }

      if (typeof this.onMessage === "function") this.onMessage(data);
    }

    /**
     * Parse one ntfy envelope (SSE or JSON poll line).
     * @param {object} envelope
     */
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

    /**
     * JSON poll — betrouwbaarder op veel telefoons dan EventSource.
     */
    async _pollOnce() {
      if (this._destroyed || !this.topic || this._pollInFlight) return;
      this._pollInFlight = true;
      try {
        const since = this._since > 0 ? this._since : Math.floor(Date.now() / 1000) - 30;
        const url =
          NTFY_BASE +
          this.topic +
          "/json?poll=1&since=" +
          encodeURIComponent(String(since));
        const res = await fetch(url, {
          method: "GET",
          cache: "no-store",
          headers: { Accept: "application/x-ndjson, application/json, text/plain" },
        });
        if (!res.ok) return;
        const text = await res.text();
        if (!text || !String(text).trim()) return;
        const lines = String(text).split(/\r?\n/);
        for (const line of lines) {
          const trimmed = line.trim();
          if (!trimmed) continue;
          let envelope;
          try {
            envelope = JSON.parse(trimmed);
          } catch {
            continue;
          }
          this._ingestEnvelope(envelope);
        }
      } catch {
        /* ignore blips */
      } finally {
        this._pollInFlight = false;
      }
    }

    _startPolling() {
      if (this._pollTimer != null) return;
      this._pollOnce();
      this._pollTimer = window.setInterval(() => {
        this._pollOnce();
      }, POLL_MS);
    }

    /**
     * SSE is optioneel. Hangt nooit: na timeout gaan we door met polling.
     * @returns {Promise<void>}
     */
    _openReceive() {
      return new Promise((resolve) => {
        if (!this.topic) {
          resolve();
          return;
        }

        let settled = false;
        const done = () => {
          if (settled) return;
          settled = true;
          this._receiveReady = true;
          this._startPolling();
          resolve();
        };

        // Altijd polling — ook als SSE werkt
        const fallbackTimer = window.setTimeout(done, SSE_OPEN_FALLBACK_MS);

        if (typeof EventSource === "undefined") {
          window.clearTimeout(fallbackTimer);
          done();
          return;
        }

        const url = NTFY_BASE + this.topic + "/sse";
        let es;
        try {
          es = new EventSource(url);
        } catch {
          window.clearTimeout(fallbackTimer);
          done();
          return;
        }

        this._es = es;

        es.onopen = () => {
          window.clearTimeout(fallbackTimer);
          done();
        };

        es.onmessage = (ev) => {
          if (this._destroyed) return;
          let envelope;
          try {
            envelope = JSON.parse(String(ev.data || ""));
          } catch {
            return;
          }
          this._ingestEnvelope(envelope);
        };

        es.onerror = () => {
          if (this._destroyed) return;
          // Laat EventSource reconnecten; polling blijft de backup
          if (this._connectedPeer) {
            this._emitStatus("Verbinding herstellen…");
          }
          // Als open nooit kwam, fallback-timer lost resolve al op
        };
      });
    }

    /**
     * Host: create room, open receive, hello until guest joins.
     * @returns {Promise<string>} room code
     */
    host() {
      return new Promise(async (resolve, reject) => {
        this.destroy();
        this._destroyed = false;
        this._seenIds = new Set();
        this._since = Math.floor(Date.now() / 1000) - 5;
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
            this._pollOnce();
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

    /**
     * Guest: join room by code.
     * @param {string} code
     * @returns {Promise<string>}
     */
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
        this._since = Math.floor(Date.now() / 1000) - 60;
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

          this._emitStatus("Host zoeken… laat dit scherm open");
          this._publish({ type: "hello", role: "guest" });
          this._pollOnce();
          this._helloTimer = window.setInterval(() => {
            if (this._connectedPeer || this._destroyed) return;
            this._publish({ type: "hello", role: "guest" });
            this._pollOnce();
          }, HELLO_MS);

          this._joinTimeout = window.setTimeout(() => {
            finishFail(
              new Error(
                "Host niet gevonden. Check: 1) host-scherm blijft open 2) dezelfde versie 3) allebei internet (wifi of 4G)."
              )
            );
          }, JOIN_TIMEOUT_MS);
        } catch (err) {
          finishFail(
            err instanceof Error
              ? err
              : new Error(
                  "Verbinden mislukt. Check je internet en probeer opnieuw."
                )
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
      this._receiveReady = false;
      this._clearTimers();
      this._closeEventSource();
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
