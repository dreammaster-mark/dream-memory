(() => {
  "use strict";

  const PREFIX = "wp9-";
  const CODE_CHARS = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  const CODE_LEN = 6;
  const JOIN_TIMEOUT_MS = 25000;
  const PING_INTERVAL_MS = 15000;
  const MAX_HOST_ID_TRIES = 5;
  const MAX_JOIN_RETRIES = 2;

  const PEER_OPTIONS = {
    host: "0.peerjs.com",
    port: 443,
    path: "/",
    secure: true,
    debug: 0,
    config: {
      iceServers: [
        { urls: "stun:stun.l.google.com:19302" },
        { urls: "stun:stun1.l.google.com:19302" },
        { urls: "stun:stun.cloudflare.com:3478" },
        // Free openrelay TURN (helps mobile/CGNAT)
        {
          urls: "turn:openrelay.metered.ca:80",
          username: "openrelayproject",
          credential: "openrelayproject",
        },
        {
          urls: "turn:openrelay.metered.ca:443",
          username: "openrelayproject",
          credential: "openrelayproject",
        },
        {
          urls: "turn:openrelay.metered.ca:443?transport=tcp",
          username: "openrelayproject",
          credential: "openrelayproject",
        },
      ],
    },
  };

  function randomCode(len = CODE_LEN) {
    let s = "";
    const buf = new Uint8Array(len);
    crypto.getRandomValues(buf);
    for (let i = 0; i < len; i++) s += CODE_CHARS[buf[i] % CODE_CHARS.length];
    return s;
  }

  function normalizeCode(code) {
    return String(code || "")
      .toUpperCase()
      .replace(/[^A-Z0-9]/g, "")
      .slice(0, CODE_LEN);
  }

  /**
   * Lightweight PeerJS wrapper for host/join short room codes.
   */
  class DuoSession {
    constructor() {
      this.peer = null;
      this.conn = null;
      this.role = null; // "host" | "guest"
      this.roomCode = null;
      this.onMessage = null;
      this.onStatus = null;
      this.onConnected = null;
      this.onDisconnected = null;
      this._pingTimer = null;
      this._joinTimeout = null;
      this._destroyed = false;
    }

    _emitStatus(msg) {
      if (typeof this.onStatus === "function") this.onStatus(msg);
    }

    _clearTimers() {
      if (this._pingTimer != null) {
        window.clearInterval(this._pingTimer);
        this._pingTimer = null;
      }
      if (this._joinTimeout != null) {
        window.clearTimeout(this._joinTimeout);
        this._joinTimeout = null;
      }
    }

    _startKeepalive() {
      this._clearTimers();
      this._pingTimer = window.setInterval(() => {
        if (this.conn && this.conn.open) {
          try {
            this.conn.send({ type: "ping" });
          } catch {
            /* ignore */
          }
        }
      }, PING_INTERVAL_MS);
    }

    _wireConn(conn) {
      this.conn = conn;
      conn.on("open", () => {
        this._emitStatus("Verbonden");
        this._startKeepalive();
        if (typeof this.onConnected === "function") this.onConnected();
      });
      conn.on("data", (data) => {
        if (data && typeof data === "object" && data.type === "ping") return;
        if (typeof this.onMessage === "function") this.onMessage(data);
      });
      conn.on("close", () => {
        this._clearTimers();
        this._emitStatus("Verbinding verbroken");
        if (typeof this.onDisconnected === "function") this.onDisconnected();
      });
      conn.on("error", () => {
        this._emitStatus("Verbindingsfout");
      });
    }

    _destroyPeerOnly() {
      this._clearTimers();
      try {
        if (this.conn) this.conn.close();
      } catch {
        /* ignore */
      }
      try {
        if (this.peer) this.peer.destroy();
      } catch {
        /* ignore */
      }
      this.conn = null;
      this.peer = null;
    }

    /**
     * Host: create Peer with id PREFIX+code, wait for incoming connection.
     * Resolves only after peer.on('open'). Regenerates code on unavailable-id (max 5).
     * @returns {Promise<string>} room code
     */
    host() {
      return new Promise((resolve, reject) => {
        this.destroy();
        this._destroyed = false;
        this.role = "host";

        if (typeof Peer === "undefined") {
          reject(new Error("PeerJS niet geladen"));
          return;
        }

        let tries = 0;
        let settled = false;

        const fail = (err) => {
          if (settled || this._destroyed) return;
          settled = true;
          this._destroyPeerOnly();
          reject(err instanceof Error ? err : new Error(String(err)));
        };

        const succeed = (code) => {
          if (settled || this._destroyed) return;
          settled = true;
          resolve(code);
        };

        const tryHost = () => {
          if (this._destroyed) return;
          tries += 1;
          const code = randomCode(CODE_LEN);
          this.roomCode = code;
          const id = PREFIX + code;

          this._destroyPeerOnly();
          this.peer = new Peer(id, PEER_OPTIONS);

          this.peer.on("open", () => {
            this._emitStatus("Kamer klaar — wachten op speler…");
            succeed(code);
          });

          this.peer.on("connection", (conn) => {
            if (this.conn && this.conn.open) {
              conn.close();
              return;
            }
            this._wireConn(conn);
          });

          this.peer.on("error", (err) => {
            const type = (err && err.type) || "peer-error";
            if (type === "unavailable-id") {
              if (tries < MAX_HOST_ID_TRIES) {
                this._emitStatus("Code bezet — nieuwe code…");
                window.setTimeout(tryHost, 0);
                return;
              }
              fail(new Error("Geen vrije kamercode — probeer opnieuw"));
              return;
            }
            this._emitStatus("Fout: " + type);
            fail(err instanceof Error ? err : new Error(type));
          });
        };

        tryHost();
      });
    }

    /**
     * Guest: connect to host peer id PREFIX+code.
     * Retries up to MAX_JOIN_RETRIES times with a fresh Peer each attempt.
     * @param {string} code
     */
    join(code) {
      const clean = normalizeCode(code);
      if (clean.length !== CODE_LEN) {
        return Promise.reject(
          new Error("Voer de 6-lettercode exact in (zonder wp9-).")
        );
      }

      this.destroy();
      this._destroyed = false;
      this.role = "guest";
      this.roomCode = clean;

      if (typeof Peer === "undefined") {
        return Promise.reject(new Error("PeerJS niet geladen"));
      }

      const attemptJoin = (attempt) =>
        new Promise((resolve, reject) => {
          if (this._destroyed) {
            reject(new Error("Sessie gestopt"));
            return;
          }

          let settled = false;
          const hostId = PREFIX + clean;

          const finishFail = (err) => {
            if (settled || this._destroyed) return;
            settled = true;
            this._clearTimers();
            this._destroyPeerOnly();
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

          this.peer = new Peer(undefined, PEER_OPTIONS);

          this._joinTimeout = window.setTimeout(() => {
            finishFail(
              new Error(
                "Geen verbinding. Check de code en laat het host-scherm open."
              )
            );
          }, JOIN_TIMEOUT_MS);

          this.peer.on("open", () => {
            if (settled || this._destroyed) return;
            this._emitStatus(
              attempt > 0
                ? `Opnieuw verbinden… (${attempt + 1})`
                : "Verbinden…"
            );
            const conn = this.peer.connect(hostId, {
              reliable: true,
              serialization: "json",
            });
            this._wireConn(conn);
            conn.on("open", () => finishOk());
            conn.on("error", () => {
              finishFail(
                new Error(
                  "Geen verbinding. Check de code en laat het host-scherm open."
                )
              );
            });
          });

          this.peer.on("error", (err) => {
            const type = (err && err.type) || "";
            if (type === "peer-unavailable") {
              finishFail(new Error("Onbekende code of host is offline."));
              return;
            }
            this._emitStatus("Fout bij joinen");
            finishFail(
              err instanceof Error
                ? err
                : new Error(
                    "Geen verbinding. Check de code en laat het host-scherm open."
                  )
            );
          });
        });

      const runWithRetries = async () => {
        let lastErr = null;
        for (let attempt = 0; attempt <= MAX_JOIN_RETRIES; attempt++) {
          if (this._destroyed) throw new Error("Sessie gestopt");
          try {
            return await attemptJoin(attempt);
          } catch (err) {
            lastErr = err;
            // Don't retry unknown/offline codes — retrying won't help
            if (
              err &&
              typeof err.message === "string" &&
              err.message.indexOf("Onbekende code") !== -1
            ) {
              throw err;
            }
            if (attempt >= MAX_JOIN_RETRIES) break;
            this._emitStatus("Opnieuw proberen…");
          }
        }
        throw (
          lastErr ||
          new Error(
            "Geen verbinding. Check de code en laat het host-scherm open."
          )
        );
      };

      return runWithRetries();
    }

    send(data) {
      if (this.conn && this.conn.open) {
        this.conn.send(data);
      }
    }

    destroy() {
      this._destroyed = true;
      this._clearTimers();
      try {
        if (this.conn) this.conn.close();
      } catch {
        /* ignore */
      }
      try {
        if (this.peer) this.peer.destroy();
      } catch {
        /* ignore */
      }
      this.conn = null;
      this.peer = null;
      this.role = null;
      this.roomCode = null;
    }
  }

  window.WoordDuo = { DuoSession, randomCode, PEER_OPTIONS, PREFIX };
})();
