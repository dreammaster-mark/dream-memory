(() => {
  "use strict";

  /**
   * === YAHTZEE DUO CONNECT 2026.0002 ===
   * Primair: WebRTC data channel via PeerJS (publieke cloud + STUN).
   * Zelfde browser/tabs: BroadcastChannel (geen netwerk).
   * ntfy: ALLEEN nood-signaling (zeer laag volume) als PeerJS niet opent —
   *        GEEN spelverkeer, GEEN burst, GEEN poll-spam. Bij 429: lange backoff.
   *
   * Spelberichten gaan na connect direct peer↔peer (geen rate-limit).
   */
  const CODE_CHARS = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  const CODE_LEN = 6;
  const TOPIC_PREFIX = "dyhtz1-";
  const PROTOCOL_V = 3;
  const PEER_PREFIX = "dyhtz1";
  const LOCAL_BUS = "yahtzee-duo-v1";
  const LOCAL_PREFIX = "yahtzee-duo-room-v1-";
  /** Alleen nood-signaling — niet voor snapshots */
  const NTFY_SERVERS = ["https://ntfy.sh/", "https://ntfy.adminforge.de/"];
  const JOIN_TIMEOUT_MS = 45000;
  const PEER_ICE = {
    iceServers: [
      { urls: "stun:stun.l.google.com:19302" },
      { urls: "stun:stun1.l.google.com:19302" },
    ],
  };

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
    let s = "yh-";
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

  function peerIdForRoom(code) {
    return PEER_PREFIX + String(code || "").toLowerCase();
  }

  function roomTopic(code) {
    return TOPIC_PREFIX + code;
  }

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
      this._destroyed = false;
      this._connectedPeer = false;
      this._gotGameStart = false;
      this._transport = null; // "webrtc" | "local" | "ntfy-signal"
      this._reliable = false;
      this._msgSent = 0;
      this._msgRecv = 0;
      this._bc = null;
      this._onStorage = null;
      this._localSeq = 0;
      this._peer = null;
      this._conn = null;
      this._seenMids = new Set();
      this._joinTimeout = null;
      this._helloTimer = null;
      this._reconnectTimer = null;
      this._ntfyRateUntil = 0;
      this._ntfySignalUsed = 0;
    }

    getStats() {
      return {
        transport: this._transport,
        reliable: this._reliable,
        sent: this._msgSent,
        recv: this._msgRecv,
        connected: this._connectedPeer,
      };
    }

    isReliable() {
      return this._reliable;
    }

    _newMid() {
      const buf = new Uint8Array(6);
      crypto.getRandomValues(buf);
      let s = "";
      for (let i = 0; i < buf.length; i++) s += CODE_CHARS[buf[i] % CODE_CHARS.length];
      return s;
    }

    _emitStatus(msg) {
      if (typeof this.onStatus === "function") this.onStatus(msg);
    }

    _clearTimers() {
      if (this._joinTimeout != null) {
        window.clearTimeout(this._joinTimeout);
        this._joinTimeout = null;
      }
      if (this._helloTimer != null) {
        window.clearInterval(this._helloTimer);
        this._helloTimer = null;
      }
      if (this._reconnectTimer != null) {
        window.clearTimeout(this._reconnectTimer);
        this._reconnectTimer = null;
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

    /**
     * ntfy NOOD-signaling alleen — max ~1 bericht / 8s, stopt bij WebRTC-connect.
     * Geen snapshots/flips hier.
     */
    _publishNtfySignal(payload) {
      if (this._destroyed || !this.topic) return;
      if (this._reliable) return;
      if (Date.now() < this._ntfyRateUntil) return;
      if (this._ntfySignalUsed >= 6) return;
      this._ntfySignalUsed += 1;
      const body = JSON.stringify(payload);
      for (const base of NTFY_SERVERS) {
        try {
          fetch(base + this.topic, {
            method: "POST",
            body,
            headers: { "Content-Type": "text/plain" },
            cache: "no-store",
          })
            .then((res) => {
              if (res && res.status === 429) {
                this._ntfyRateUntil = Date.now() + 30000;
                this._emitStatus("Signaal-relay even vol — PeerJS blijft proberen…");
              }
            })
            .catch(() => {});
        } catch {
          /* ignore */
        }
      }
    }

    _wireDataConnection(conn, via) {
      if (!conn || this._destroyed) return;
      this._conn = conn;
      conn.on("open", () => {
        if (this._destroyed) return;
        this._transport = "webrtc";
        this._reliable = true;
        this._markConnected(via || "remote");
        this._emitStatus("Verbonden (WebRTC peer-to-peer)");
      });
      conn.on("data", (raw) => {
        if (this._destroyed) return;
        let data = raw;
        try {
          if (typeof raw === "string") data = JSON.parse(raw);
        } catch {
          return;
        }
        this._msgRecv += 1;
        this._handleIncoming(data, data && data.mid ? String(data.mid) : undefined, "webrtc");
      });
      conn.on("close", () => {
        if (this._destroyed) return;
        this._reliable = false;
        this._connectedPeer = false;
        this._conn = null;
        this._emitStatus("Peer verbroken — opnieuw verbinden…");
        if (typeof this.onDisconnected === "function") {
          try {
            this.onDisconnected();
          } catch {
            /* ignore */
          }
        }
        this._scheduleReconnect();
      });
      conn.on("error", () => {
        this._emitStatus("Peer-fout — reconnect…");
      });
    }

    _scheduleReconnect() {
      if (this._destroyed || this._reconnectTimer != null) return;
      this._reconnectTimer = window.setTimeout(() => {
        this._reconnectTimer = null;
        if (this._destroyed || this._reliable) return;
        if (this.role === "guest" && this.roomCode) {
          this._emitStatus("Opnieuw verbinden via PeerJS…");
          this._guestConnectPeer();
        }
      }, 2000);
    }

    _destroyPeer() {
      if (this._conn) {
        try {
          this._conn.close();
        } catch {
          /* ignore */
        }
        this._conn = null;
      }
      if (this._peer) {
        try {
          this._peer.destroy();
        } catch {
          /* ignore */
        }
        this._peer = null;
      }
    }

    _ensurePeerJs() {
      return typeof window !== "undefined" && typeof window.Peer === "function";
    }

    _createPeer(id) {
      if (!this._ensurePeerJs()) {
        throw new Error("PeerJS ontbreekt — Nu updaten?");
      }
      const opts = {
        debug: 0,
        config: PEER_ICE,
        // Default cloud: 0.peerjs.com
      };
      return id ? new window.Peer(id, opts) : new window.Peer(opts);
    }

    _hostListenPeer(code) {
      return new Promise((resolve, reject) => {
        let settled = false;
        const id = peerIdForRoom(code);
        let peer;
        try {
          peer = this._createPeer(id);
        } catch (err) {
          reject(err);
          return;
        }
        this._peer = peer;
        peer.on("open", () => {
          this._emitStatus("Peer klaar — wacht op gast (WebRTC)…");
          // Één licht ntfy-signaal: "host is online" (geen herhaal-burst)
          this._publishNtfySignal({
            type: "peer-ready",
            role: "host",
            peerId: id,
            from: this.clientId,
            v: PROTOCOL_V,
            mid: this._newMid(),
          });
        });
        peer.on("connection", (conn) => {
          this._wireDataConnection(conn, "remote");
          if (!settled) {
            settled = true;
            resolve(code);
          }
        });
        peer.on("error", (err) => {
          const msg = err && err.type ? String(err.type) : "peer-error";
          if (msg === "unavailable-id" || msg === "peer-unavailable") {
            // ID bezet — probeer destroy/recreate elders
          }
          this._emitStatus("PeerJS: " + msg);
          if (!settled && (msg === "network" || msg === "server-error")) {
            // blijf wachten op local bus; resolve gebeurt bij connect
          }
        });
        // Host promise resolves when guest connects OR local peer connects
        // Also resolve code immediately so UI can show room code
        window.setTimeout(() => {
          if (!settled) {
            settled = true;
            resolve(code);
          }
        }, 300);
      });
    }

    _guestConnectPeer() {
      if (this._destroyed || !this.roomCode) return;
      this._destroyPeer();
      let peer;
      try {
        peer = this._createPeer();
      } catch (err) {
        this._emitStatus("PeerJS niet beschikbaar");
        return;
      }
      this._peer = peer;
      const target = peerIdForRoom(this.roomCode);
      peer.on("open", () => {
        this._emitStatus("Verbinden met host (WebRTC)…");
        const conn = peer.connect(target, { reliable: true });
        this._wireDataConnection(conn, "remote");
      });
      peer.on("error", (err) => {
        const msg = err && err.type ? String(err.type) : "peer-error";
        this._emitStatus("PeerJS: " + msg + " — opnieuw…");
        if (msg === "peer-unavailable") {
          this._scheduleReconnect();
        }
      });
    }

    _markConnected(via) {
      if (this._connectedPeer || this._destroyed) return false;
      this._connectedPeer = true;
      if (via === "local") {
        this._transport = "local";
        this._reliable = true;
      }
      this._clearTimers();
      const how =
        this._transport === "webrtc"
          ? "Verbonden (WebRTC peer-to-peer)"
          : this._transport === "local"
            ? "Verbonden (zelfde toestel/browser)"
            : "Verbonden";
      this._emitStatus(how);
      if (typeof this.onConnected === "function") {
        try {
          this.onConnected();
        } catch (err) {
          console.warn("[YahtzeeDuo] onConnected error", err);
        }
      }
      return true;
    }

    _markGameStarted() {
      this._gotGameStart = true;
    }

    _handleIncoming(data, msgId, via) {
      if (this._destroyed) return;
      if (!data || typeof data !== "object") return;
      if (data.from && data.from === this.clientId) return;

      if (data.mid) {
        if (this._seenMids.has(data.mid)) return;
        this._seenMids.add(data.mid);
        if (this._seenMids.size > 300) {
          this._seenMids = new Set(Array.from(this._seenMids).slice(-150));
        }
      }

      const type = data.type;
      const path = via === "local" ? "local" : via === "webrtc" ? "remote" : "remote";

      if (type === "peer-ready" || type === "hello" || type === "welcome" || type === "ping") {
        if (this.role === "host" && type === "hello" && data.role === "guest") {
          this._publishLocal({
            type: "welcome",
            role: "host",
            from: this.clientId,
            v: PROTOCOL_V,
            mid: this._newMid(),
          });
          if (via === "local") this._markConnected("local");
          return;
        }
        if (this.role === "guest" && (type === "welcome" || (type === "hello" && data.role === "host"))) {
          if (via === "local") this._markConnected("local");
          return;
        }
        if (this.role === "guest" && type === "peer-ready" && !this._reliable) {
          this._guestConnectPeer();
        }
        return;
      }

      if (type === "start" || type === "state" || type === "snapshot") {
        this._markGameStarted();
        if (this.role === "guest" && !this._connectedPeer) {
          this._markConnected(path);
        }
      }

      if (
        type === "start-request" ||
        type === "state-request" ||
        type === "flip-request" ||
        type === "rematch-request" ||
        type === "player-info" ||
        type === "hold" ||
        type === "roll" ||
        type === "score"
      ) {
        if (this.role === "host" && !this._connectedPeer && via === "local") {
          this._markConnected("local");
        }
      }

      if (typeof this.onMessage === "function") this.onMessage(data);
    }

    send(data) {
      if (!data || typeof data !== "object" || this._destroyed) return;
      const mid = data.mid || this._newMid();
      const body = Object.assign({}, data, {
        from: this.clientId,
        v: PROTOCOL_V,
        mid,
      });
      this._seenMids.add(mid);
      this._msgSent += 1;

      // 1) Altijd lokaal (tabs)
      this._publishLocal(body);

      // 2) WebRTC data channel als beschikbaar
      if (this._conn && this._conn.open) {
        try {
          this._conn.send(body);
        } catch {
          /* ignore */
        }
        return;
      }

      // 3) Geen ntfy voor spelverkeer — voorkomt "relay vol"
      //    Alleen reconnect-poging
      if (!this._reliable && this.role === "guest") {
        this._scheduleReconnect();
      }
    }

    /** Compat: oude pollCatchUp — no-op op WebRTC */
    pollCatchUp() {
      return Promise.resolve();
    }

    host() {
      return new Promise(async (resolve, reject) => {
        this.destroy();
        this._destroyed = false;
        this._seenMids = new Set();
        this._msgSent = 0;
        this._msgRecv = 0;
        this._ntfySignalUsed = 0;
        this._gotGameStart = false;
        this._reliable = false;
        this._connectedPeer = false;
        this.role = "host";
        this.clientId = randomClientId();
        const code = randomCode(CODE_LEN);
        this.roomCode = code;
        this.topic = roomTopic(code);

        try {
          this._emitStatus("Kamer maken (WebRTC)…");
          this._openLocalBus();
          // Local hello for same-browser guest
          this._publishLocal({
            type: "hello",
            role: "host",
            from: this.clientId,
            v: PROTOCOL_V,
            mid: this._newMid(),
          });
          await this._hostListenPeer(code);
          if (this._destroyed) {
            reject(new Error("Sessie gestopt"));
            return;
          }
          this._emitStatus(
            "Code klaar — open op de andere telefoon en join. Scherm open laten."
          );
          this._joinTimeout = window.setTimeout(() => {
            /* host stays open; UI keeps waiting */
          }, JOIN_TIMEOUT_MS);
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
        this._seenMids = new Set();
        this._msgSent = 0;
        this._msgRecv = 0;
        this._ntfySignalUsed = 0;
        this._gotGameStart = false;
        this._reliable = false;
        this._connectedPeer = false;
        this.role = "guest";
        this.clientId = randomClientId();
        this.roomCode = clean;
        this.topic = roomTopic(clean);

        let settled = false;
        const finishOk = () => {
          if (settled || this._destroyed) return;
          settled = true;
          this._clearTimers();
          resolve(clean);
        };
        const finishFail = (err) => {
          if (settled || this._destroyed) return;
          settled = true;
          this.destroy();
          reject(err instanceof Error ? err : new Error(String(err)));
        };

        const userOnConnected = this.onConnected;
        this.onConnected = () => {
          try {
            if (typeof userOnConnected === "function") userOnConnected();
          } catch (err) {
            console.warn("[YahtzeeDuo] onConnected error", err);
          }
          finishOk();
        };

        try {
          this._emitStatus("Verbinden via WebRTC…");
          this._openLocalBus();
          // Local hello
          this._publishLocal({
            type: "hello",
            role: "guest",
            from: this.clientId,
            v: PROTOCOL_V,
            mid: this._newMid(),
          });
          try {
            const raw = localStorage.getItem(this._localKey());
            if (raw) {
              const wrap = JSON.parse(raw);
              if (wrap && wrap.code === this.roomCode && wrap.payload) {
                this._handleIncoming(wrap.payload, "ls-boot-" + wrap.seq, "local");
              }
            }
          } catch {
            /* ignore */
          }

          this._guestConnectPeer();

          this._joinTimeout = window.setTimeout(() => {
            if (this._connectedPeer) {
              finishOk();
              return;
            }
            finishFail(
              new Error(
                "Host niet bereikt via WebRTC. Check: Nu updaten op BEIDE toestellen, host-scherm open, zelfde wifi helpt. Sommige 4G/CGNAT-netwerken blokkeren peer-verbindingen zonder TURN."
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

    destroy() {
      this._destroyed = true;
      this._connectedPeer = false;
      this._reliable = false;
      this._clearTimers();
      this._destroyPeer();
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
      this._seenMids = new Set();
      this._transport = null;
    }
  }

  window.YahtzeeDuo = {
    DuoSession,
    randomCode,
    normalizeCode,
    TOPIC_PREFIX,
    PROTOCOL_V,
    PEER_PREFIX,
    NTFY_SERVERS,
  };
})();
