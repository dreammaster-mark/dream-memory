(() => {
  "use strict";

  const CODE_CHARS = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  const CODE_LEN = 6;
  const TOPIC_PREFIX = "wppz12-";
  const PROTOCOL_V = 12;
  const NTFY_BASE = "https://ntfy.sh/";
  const HELLO_MS = 1500;
  const JOIN_TIMEOUT_MS = 30000;
  const PING_INTERVAL_MS = 20000;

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
   * Duo session over ntfy.sh HTTPS (POST + EventSource SSE).
   * Works on WiFi and mobile data (port 443).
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
      this._joinTimeout = null;
      this._destroyed = false;
      /** Serialize game sends so new-round cannot be overtaken by the next guess */
      this._sendChain = Promise.resolve();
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
     * Fire-and-forget publish (hello / welcome / ping). Never blocks the handshake.
     * @param {object} payload
     */
    _publishFire(payload) {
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
        }).catch(() => {
          /* network blip — next hello/ping will retry */
        });
      } catch {
        /* ignore */
      }
    }

    /**
     * Awaited publish for ordered game messages (new-round before guess).
     * @param {object} payload
     * @returns {Promise<boolean>}
     */
    _publishAwait(payload) {
      if (!this.topic || this._destroyed || !this.clientId) {
        return Promise.resolve(false);
      }
      const body = Object.assign({}, payload, {
        from: this.clientId,
        v: PROTOCOL_V,
      });
      const url = NTFY_BASE + this.topic;
      try {
        return fetch(url, {
          method: "POST",
          body: JSON.stringify(body),
          headers: { "Content-Type": "text/plain" },
        })
          .then((res) => Boolean(res && res.ok))
          .catch(() => false);
      } catch {
        return Promise.resolve(false);
      }
    }

    _startPing() {
      if (this._pingTimer != null) {
        window.clearInterval(this._pingTimer);
        this._pingTimer = null;
      }
      this._pingTimer = window.setInterval(() => {
        this._publishFire({ type: "ping" });
      }, PING_INTERVAL_MS);
    }

    _markConnected() {
      if (this._connectedPeer || this._destroyed) return false;
      this._connectedPeer = true;
      if (this.role === "guest") {
        this._publishFire({ type: "hello", role: "guest" });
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
      if (typeof this.onConnected === "function") this.onConnected();
      return true;
    }

    _handleIncoming(data) {
      if (this._destroyed) return;
      if (!data || typeof data !== "object") return;
      if (data.from && data.from === this.clientId) return;

      const type = data.type;

      if (this.role === "host") {
        if (type === "hello" && data.role === "guest") {
          this._publishFire({ type: "welcome", role: "host" });
          this._markConnected();
          return;
        }
        if (type === "start-request") {
          // Guest connected but missed start — game layer may resent via onMessage
          if (typeof this.onMessage === "function") this.onMessage(data);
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
        // start / new-round also prove the host is there — connect even if welcome was lost
        if (type === "start" || type === "new-round") {
          this._markConnected();
          if (typeof this.onMessage === "function") this.onMessage(data);
          return;
        }
      }

      if (type === "hello" || type === "welcome" || type === "ping") return;

      if (typeof this.onMessage === "function") this.onMessage(data);
    }

    /**
     * Open ntfy SSE subscription. Resolves when EventSource is open.
     * @returns {Promise<void>}
     */
    _openSse() {
      return new Promise((resolve, reject) => {
        if (!this.topic) {
          reject(new Error("Geen topic"));
          return;
        }
        if (typeof EventSource === "undefined") {
          reject(new Error("EventSource niet beschikbaar in deze browser"));
          return;
        }

        const url = NTFY_BASE + this.topic + "/sse";
        let opened = false;
        let es;

        try {
          es = new EventSource(url);
        } catch (err) {
          reject(
            err instanceof Error
              ? err
              : new Error("SSE openen mislukt")
          );
          return;
        }

        this._es = es;

        es.onopen = () => {
          if (this._destroyed) return;
          if (!opened) {
            opened = true;
            resolve();
          }
        };

        es.onmessage = (ev) => {
          if (this._destroyed) return;
          let envelope;
          try {
            envelope = JSON.parse(String(ev.data || ""));
          } catch {
            return;
          }
          if (!envelope || typeof envelope !== "object") return;
          // ntfy SSE: only handle event === "message"
          if (envelope.event !== "message") return;
          const raw = envelope.message;
          if (raw == null) return;
          let data;
          try {
            data =
              typeof raw === "string" ? JSON.parse(raw) : raw;
          } catch {
            return;
          }
          try {
            this._handleIncoming(data);
          } catch (err) {
            console.warn("[WoordDuo] message handler error", err);
          }
        };

        es.onerror = () => {
          if (this._destroyed) return;
          // EventSource auto-reconnects; surface a soft warning only
          if (this._connectedPeer) {
            this._emitStatus("Verbinding herstellen…");
          }
          if (!opened) {
            // Still waiting for first open — keep waiting; do not reject yet
          }
        };
      });
    }

    /**
     * Host: create room, open SSE, hello until guest joins.
     * @returns {Promise<string>} room code
     */
    host() {
      return new Promise(async (resolve, reject) => {
        this.destroy();
        this._destroyed = false;
        this._sendChain = Promise.resolve();
        this.role = "host";
        this._connectedPeer = false;
        this.clientId = randomClientId();

        const code = randomCode(CODE_LEN);
        this.roomCode = code;
        this.topic = roomTopic(code);

        try {
          this._emitStatus("Kamer maken…");
          await this._openSse();
          if (this._destroyed) {
            reject(new Error("Sessie gestopt"));
            return;
          }

          this._emitStatus("Kamer klaar — wachten…");
          this._publishFire({ type: "hello", role: "host" });
          this._helloTimer = window.setInterval(() => {
            if (this._connectedPeer || this._destroyed) return;
            this._publishFire({ type: "hello", role: "host" });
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
     * Guest: join room by code, hello until welcome/host hello/start.
     * @param {string} code
     * @returns {Promise<string>}
     */
    join(code) {
      const clean = normalizeCode(code);
      if (clean.length !== CODE_LEN) {
        return Promise.reject(
          new Error("Voer de 6-lettercode exact in.")
        );
      }

      return new Promise(async (resolve, reject) => {
        this.destroy();
        this._destroyed = false;
        this._sendChain = Promise.resolve();
        this.role = "guest";
        this._connectedPeer = false;
        this.clientId = randomClientId();
        this.roomCode = clean;
        this.topic = roomTopic(clean);

        let settled = false;

        const finishFail = (err) => {
          if (settled || this._destroyed) return;
          // If we already marked connected (e.g. via start message), do not tear down
          if (this._connectedPeer) {
            settled = true;
            if (this._joinTimeout != null) {
              window.clearTimeout(this._joinTimeout);
              this._joinTimeout = null;
            }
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
          await this._openSse();
          if (this._destroyed) {
            finishFail(new Error("Sessie gestopt"));
            return;
          }

          this._publishFire({ type: "hello", role: "guest" });
          this._helloTimer = window.setInterval(() => {
            if (this._connectedPeer || this._destroyed) return;
            this._publishFire({ type: "hello", role: "guest" });
          }, HELLO_MS);

          this._joinTimeout = window.setTimeout(() => {
            finishFail(
              new Error(
                "Host niet gevonden. Zorg dat de host online blijft en jullie beide internet hebben (wifi of mobiel). Beide apps op de nieuwste versie?"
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

    /**
     * Send a game payload. Ordered: each send waits for the previous POST
     * so new-round is not overtaken by a fast first guess.
     * @param {object} data
     * @returns {Promise<boolean>}
     */
    send(data) {
      if (!data || typeof data !== "object") return Promise.resolve(false);
      const type = data.type;
      // Handshake / keepalive must never queue behind game traffic
      if (
        type === "hello" ||
        type === "welcome" ||
        type === "ping" ||
        type === "start-request"
      ) {
        this._publishFire(data);
        return Promise.resolve(true);
      }
      const run = () => this._publishAwait(data);
      this._sendChain = this._sendChain.then(run, run);
      return this._sendChain;
    }

    destroy() {
      this._destroyed = true;
      this._connectedPeer = false;
      this._clearTimers();
      this._closeEventSource();
      this.role = null;
      this.roomCode = null;
      this.topic = null;
      this.clientId = null;
      this._sendChain = Promise.resolve();
    }
  }

  window.WoordDuo = { DuoSession, randomCode, TOPIC_PREFIX, PROTOCOL_V };
})();
