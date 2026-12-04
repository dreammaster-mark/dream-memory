(() => {
  "use strict";

  const CODE_CHARS = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  const CODE_LEN = 6;
  const TOPIC_PREFIX = "woordpuzzels/v10/room/";
  const CONNECT_TIMEOUT_MS = 10000;
  const JOIN_TIMEOUT_MS = 20000;
  const HOST_HELLO_MS = 3000;
  const GUEST_HELLO_MS = 2000;
  const PING_INTERVAL_MS = 20000;
  const BROKERS = [
    "wss://broker.emqx.io:8084/mqtt",
    "wss://broker.hivemq.com:8884/mqtt",
  ];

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
   * MQTT pub/sub duo session over a public WebSocket broker.
   */
  class DuoSession {
    constructor() {
      this.client = null;
      this.clientId = null;
      this.role = null; // "host" | "guest"
      this.roomCode = null;
      this.topic = null;
      this.onMessage = null;
      this.onStatus = null;
      this.onConnected = null;
      this.onDisconnected = null;
      this._connectedPeer = false;
      this._helloTimer = null;
      this._pingTimer = null;
      this._joinTimeout = null;
      this._destroyed = false;
      this._brokerUrl = null;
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

    _publish(payload) {
      if (!this.client || !this.topic || !this.client.connected) return;
      const body = Object.assign({}, payload, { from: this.clientId });
      try {
        this.client.publish(this.topic, JSON.stringify(body), {
          qos: 1,
          retain: false,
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
      // Guest: one last hello so the host can complete the handshake
      if (this.role === "guest") {
        this._publish({ type: "hello", role: "guest" });
      }
      if (this._helloTimer != null) {
        window.clearInterval(this._helloTimer);
        this._helloTimer = null;
      }
      this._emitStatus("Verbonden");
      this._startPing();
      if (typeof this.onConnected === "function") this.onConnected();
      return true;
    }

    _handleIncoming(raw) {
      if (this._destroyed) return;
      let data;
      try {
        data = JSON.parse(String(raw));
      } catch {
        return;
      }
      if (!data || typeof data !== "object") return;
      if (data.from && data.from === this.clientId) return;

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
      }

      if (type === "hello" || type === "welcome" || type === "ping") return;

      if (typeof this.onMessage === "function") this.onMessage(data);
    }

    _wireClient(client) {
      this.client = client;
      client.on("message", (_topic, payload) => {
        this._handleIncoming(payload);
      });
      client.on("close", () => {
        if (this._destroyed) return;
        this._clearTimers();
        if (this._connectedPeer) {
          this._emitStatus("Verbinding verbroken");
          if (typeof this.onDisconnected === "function") this.onDisconnected();
        }
      });
      client.on("error", () => {
        if (!this._destroyed) this._emitStatus("Verbindingsfout");
      });
    }

    /**
     * Connect to the first reachable public MQTT broker.
     * @returns {Promise<import("mqtt").MqttClient>}
     */
    _connectMqtt() {
      if (typeof mqtt === "undefined" || typeof mqtt.connect !== "function") {
        return Promise.reject(new Error("MQTT-bibliotheek niet geladen"));
      }

      const tryBroker = (index) =>
        new Promise((resolve, reject) => {
          if (this._destroyed) {
            reject(new Error("Sessie gestopt"));
            return;
          }
          if (index >= BROKERS.length) {
            reject(
              new Error(
                "Geen MQTT-broker bereikbaar. Check je internet en probeer opnieuw."
              )
            );
            return;
          }

          const url = BROKERS[index];
          this._emitStatus(
            index === 0
              ? "Verbinden met broker…"
              : "Andere broker proberen…"
          );

          let settled = false;
          const clientId = this.clientId || randomClientId();
          this.clientId = clientId;

          let client;
          try {
            client = mqtt.connect(url, {
              clientId,
              clean: true,
              connectTimeout: CONNECT_TIMEOUT_MS,
              reconnectPeriod: 0,
              protocolVersion: 4,
            });
          } catch (err) {
            window.setTimeout(() => {
              tryBroker(index + 1).then(resolve, reject);
            }, 0);
            return;
          }

          const timer = window.setTimeout(() => {
            if (settled) return;
            settled = true;
            try {
              client.end(true);
            } catch {
              /* ignore */
            }
            tryBroker(index + 1).then(resolve, reject);
          }, CONNECT_TIMEOUT_MS);

          client.on("connect", () => {
            if (settled || this._destroyed) return;
            settled = true;
            window.clearTimeout(timer);
            this._brokerUrl = url;
            resolve(client);
          });

          client.on("error", () => {
            if (settled) return;
            settled = true;
            window.clearTimeout(timer);
            try {
              client.end(true);
            } catch {
              /* ignore */
            }
            tryBroker(index + 1).then(resolve, reject);
          });
        });

      return tryBroker(0);
    }

    _subscribeRoom() {
      return new Promise((resolve, reject) => {
        if (!this.client || !this.topic) {
          reject(new Error("Geen MQTT-verbinding"));
          return;
        }
        this.client.subscribe(this.topic, { qos: 1 }, (err) => {
          if (err) {
            reject(
              new Error(
                "Kamer abonneren mislukt. Probeer opnieuw."
              )
            );
            return;
          }
          resolve();
        });
      });
    }

    /**
     * Host: create room, subscribe, wait for guest hello.
     * @returns {Promise<string>} room code
     */
    host() {
      return new Promise(async (resolve, reject) => {
        this.destroy();
        this._destroyed = false;
        this.role = "host";
        this._connectedPeer = false;
        this.clientId = randomClientId();

        const code = randomCode(CODE_LEN);
        this.roomCode = code;
        this.topic = roomTopic(code);

        try {
          const client = await this._connectMqtt();
          if (this._destroyed) {
            try {
              client.end(true);
            } catch {
              /* ignore */
            }
            reject(new Error("Sessie gestopt"));
            return;
          }
          this._wireClient(client);
          await this._subscribeRoom();
          if (this._destroyed) {
            reject(new Error("Sessie gestopt"));
            return;
          }

          this._emitStatus("Kamer klaar — wachten…");
          this._publish({ type: "hello", role: "host" });
          this._helloTimer = window.setInterval(() => {
            if (this._connectedPeer || this._destroyed) return;
            this._publish({ type: "hello", role: "host" });
          }, HOST_HELLO_MS);

          resolve(code);
        } catch (err) {
          this._destroyClientOnly();
          reject(
            err instanceof Error
              ? err
              : new Error(
                  "Geen MQTT-broker bereikbaar. Check je internet en probeer opnieuw."
                )
          );
        }
      });
    }

    /**
     * Guest: join room by code, hello until welcome/host hello.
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
        this.role = "guest";
        this._connectedPeer = false;
        this.clientId = randomClientId();
        this.roomCode = clean;
        this.topic = roomTopic(clean);

        let settled = false;

        const finishFail = (err) => {
          if (settled || this._destroyed) return;
          settled = true;
          this._clearTimers();
          this._destroyClientOnly();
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

        // Wrap onConnected so join() resolves when peer handshake completes
        const userOnConnected = this.onConnected;
        this.onConnected = () => {
          if (typeof userOnConnected === "function") userOnConnected();
          finishOk();
        };

        try {
          const client = await this._connectMqtt();
          if (this._destroyed) {
            try {
              client.end(true);
            } catch {
              /* ignore */
            }
            finishFail(new Error("Sessie gestopt"));
            return;
          }
          this._wireClient(client);
          await this._subscribeRoom();
          if (this._destroyed) {
            finishFail(new Error("Sessie gestopt"));
            return;
          }

          this._emitStatus("Verbinden…");
          this._publish({ type: "hello", role: "guest" });
          this._helloTimer = window.setInterval(() => {
            if (this._connectedPeer || this._destroyed) return;
            this._publish({ type: "hello", role: "guest" });
          }, GUEST_HELLO_MS);

          this._joinTimeout = window.setTimeout(() => {
            finishFail(
              new Error(
                "Host niet gevonden. Check de code en of de host nog wacht."
              )
            );
          }, JOIN_TIMEOUT_MS);
        } catch (err) {
          finishFail(
            err instanceof Error
              ? err
              : new Error(
                  "Geen MQTT-broker bereikbaar. Check je internet en probeer opnieuw."
                )
          );
        }
      });
    }

    send(data) {
      if (!data || typeof data !== "object") return;
      this._publish(data);
    }

    _destroyClientOnly() {
      this._clearTimers();
      const client = this.client;
      this.client = null;
      if (client) {
        try {
          client.end(true);
        } catch {
          /* ignore */
        }
      }
    }

    destroy() {
      this._destroyed = true;
      this._connectedPeer = false;
      this._destroyClientOnly();
      this.role = null;
      this.roomCode = null;
      this.topic = null;
      this.clientId = null;
      this._brokerUrl = null;
    }
  }

  window.WoordDuo = { DuoSession, randomCode, BROKERS, TOPIC_PREFIX };
})();
