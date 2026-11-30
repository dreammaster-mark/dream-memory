(() => {
  "use strict";

  const PREFIX = "woordpuzzels-";
  const CODE_CHARS = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";

  function randomCode(len = 4) {
    let s = "";
    const buf = new Uint8Array(len);
    crypto.getRandomValues(buf);
    for (let i = 0; i < len; i++) s += CODE_CHARS[buf[i] % CODE_CHARS.length];
    return s;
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
    }

    _emitStatus(msg) {
      if (typeof this.onStatus === "function") this.onStatus(msg);
    }

    _wireConn(conn) {
      this.conn = conn;
      conn.on("open", () => {
        this._emitStatus("Verbonden");
        if (typeof this.onConnected === "function") this.onConnected();
      });
      conn.on("data", (data) => {
        if (typeof this.onMessage === "function") this.onMessage(data);
      });
      conn.on("close", () => {
        this._emitStatus("Verbinding verbroken");
        if (typeof this.onDisconnected === "function") this.onDisconnected();
      });
      conn.on("error", () => {
        this._emitStatus("Verbindingsfout");
      });
    }

    /**
     * Host: create Peer with id PREFIX+code, wait for incoming connection.
     * @returns {Promise<string>} room code
     */
    host() {
      return new Promise((resolve, reject) => {
        this.destroy();
        this.role = "host";
        const code = randomCode(4);
        this.roomCode = code;
        const id = PREFIX + code;

        if (typeof Peer === "undefined") {
          reject(new Error("PeerJS niet geladen"));
          return;
        }

        this.peer = new Peer(id, { debug: 0 });
        this.peer.on("open", () => {
          this._emitStatus("Kamer klaar — wachten op speler…");
          resolve(code);
        });
        this.peer.on("connection", (conn) => {
          if (this.conn && this.conn.open) {
            conn.close();
            return;
          }
          this._wireConn(conn);
        });
        this.peer.on("error", (err) => {
          const msg = (err && err.type) || "peer-error";
          if (msg === "unavailable-id") {
            // retry with new code
            this.host().then(resolve).catch(reject);
            return;
          }
          this._emitStatus("Fout: " + msg);
          reject(err);
        });
      });
    }

    /**
     * Guest: connect to host peer id PREFIX+code.
     * @param {string} code
     */
    join(code) {
      return new Promise((resolve, reject) => {
        this.destroy();
        this.role = "guest";
        const clean = String(code || "")
          .toUpperCase()
          .replace(/[^A-Z0-9]/g, "")
          .slice(0, 6);
        if (clean.length < 4) {
          reject(new Error("Ongeldige code"));
          return;
        }
        this.roomCode = clean;

        if (typeof Peer === "undefined") {
          reject(new Error("PeerJS niet geladen"));
          return;
        }

        this.peer = new Peer(undefined, { debug: 0 });
        this.peer.on("open", () => {
          this._emitStatus("Verbinden…");
          const conn = this.peer.connect(PREFIX + clean, { reliable: true });
          this._wireConn(conn);
          const t = window.setTimeout(() => {
            if (!this.conn || !this.conn.open) {
              reject(new Error("Timeout — controleer de code"));
            }
          }, 12000);
          conn.on("open", () => {
            window.clearTimeout(t);
            resolve(clean);
          });
          conn.on("error", (err) => {
            window.clearTimeout(t);
            reject(err || new Error("Verbinden mislukt"));
          });
        });
        this.peer.on("error", (err) => {
          this._emitStatus("Fout bij joinen");
          reject(err);
        });
      });
    }

    send(data) {
      if (this.conn && this.conn.open) {
        this.conn.send(data);
      }
    }

    destroy() {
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

  window.WoordDuo = { DuoSession, randomCode };
})();
