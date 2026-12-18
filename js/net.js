/* Сетевой модуль на PeerJS (P2P, без собственного сервера).
 * Обеспечивает соединение «хост <-> гость» и обмен командами игры.
 */

(function (global) {
  "use strict";

  const MSG = {
    HELLO: "hello",        // гость представляется хосту
    STATE: "state",        // полное состояние игры (сериализованный Game)
    MOVE: "move",          // ход (from, to, promotion)
    UNDO: "undo",
    RESTART: "restart",
    RESIGN: "resign",
    CHAT: "chat",
    SETUP: "setup",        // игрок сообщает свой скрытый выбор (роли + клетка мины)
    READY: "ready",        // игрок нажал «Готов»
    START: "start",        // хост сообщает, что партия началась
    COLOR: "color",        // распределение цветов
  };

  // Конфигурация собственного сигнального сервера по умолчанию.
  // Сервер запускается командой `node server.js` (порт по умолчанию 9000), путь /peerjs.
  const DEFAULT_CONFIG = {
    host: "localhost",
    port: 9000,
    path: "/peerjs",
    secure: false,
    sameHost: true,   // если true, берём window.location.hostname вместо host
  };

  function resolveConfig(override) {
    const base = (override && (override.host || override.port || override.path))
      ? Object.assign({}, DEFAULT_CONFIG, override)
      : Object.assign({}, DEFAULT_CONFIG);
    if (base.sameHost && typeof window !== "undefined" && window.location && window.location.hostname) {
      base.host = window.location.hostname;
    }
    return base;
  }

  // peer id хоста (для гостя, чтобы подключиться). Если задан - это гость.
  // config: { host, port, path, secure } - адрес собственного сигнального сервера.
  function Net(config) {
    this.peer = null;
    this.conn = null;
    this.isHost = false;
    this.peerId = generateRoomId();
    this._handlers = {};    // { event: [callbacks] }
    this.connected = false;
    this.remoteName = null;
    this.config = resolveConfig(config);
  }

  // Вернуть ключ конфигурации PeerJS для клиента (или null для облака PeerJS).
  Net.prototype.peerOptions = function () {
    const c = this.config;
    if (!c) return null;
    return {
      host: c.host,
      port: Number(c.port) || 9000,
      path: c.path || "/peerjs",
      secure: !!c.secure,
      debug: 1,
    };
  };

  function generateRoomId() {
    // короткий читаемый код комнаты
    const chars = "abcdefghijklmnopqrstuvwxyz234567";
    let s = "";
    for (let i = 0; i < 6; i++) s += chars[Math.floor(Math.random() * chars.length)];
    return "chess-" + s;
  }

  Net.prototype.on = function (evt, cb) {
    (this._handlers[evt] = this._handlers[evt] || []).push(cb);
    return this;
  };

  Net.prototype.emit = function (evt, payload) {
    (this._handlers[evt] || []).forEach((cb) => cb(payload));
  };

  Net.prototype.startHost = function () {
    this.isHost = true;
    const self = this;
    const opts = this.peerOptions();
    this.peer = new Peer(this.peerId, opts || { debug: 1 });
    this.peer.on("open", (id) => { self.emit("ready", { id: id, isHost: true }); });
    this.peer.on("connection", (conn) => {
      if (self.conn) { try { conn.close(); } catch (e) {} return; } // уже есть гость
      self.conn = conn;
      conn.on("data", (d) => self.handleMessage(d));
      conn.on("open", () => { self.connected = true; self.emit("peer-connected", {}); });
      conn.on("close", () => { self.connected = false; self.emit("peer-left", {}); if (self.conn === conn) self.conn = null; });
      conn.on("error", (e) => { self.connected = false; self.emit("peer-error", { code: e.type }); });
    });
    this.peer.on("error", (err) => {
      self.emit("error", { code: err.type, message: err.message });
    });
  };

  Net.prototype.startGuest = function (roomId) {
    this.isHost = false;
    this.peerId = roomId;
    const self = this;
    const opts = this.peerOptions();
    this.peer = new Peer(opts || { debug: 1 });
    this.peer.on("open", () => {
      // подключаемся к хосту (ID хоста = roomId)
      self.peer.on("error", (err) => { self.emit("error", { code: err.type, message: err.message }); });
      const conn = self.peer.connect(roomId, { reliable: true });
      self.conn = conn;
      conn.on("open", () => {
        self.connected = true;
        self.emit("connected", {});
        self.send({ t: MSG.HELLO, name: self.localName });
      });
      conn.on("data", (d) => self.handleMessage(d));
      conn.on("close", () => { self.connected = false; self.emit("peer-left", {}); });
      conn.on("error", (e) => { self.connected = false; self.emit("peer-error", { code: e.type }); });
    });
    this.peer.on("error", (err) => { self.emit("error", { code: err.type, message: err.message }); });
  };

  Net.prototype.handleMessage = function (data) {
    if (typeof data === "string") { try { data = JSON.parse(data); } catch (e) { return; } }
    if (!data || !data.t) return;
    const evMap = {
      [MSG.HELLO]: "hello",
      [MSG.STATE]: "state",
      [MSG.MOVE]: "move",
      [MSG.UNDO]: "undo",
      [MSG.RESTART]: "restart",
      [MSG.RESIGN]: "resign",
      [MSG.CHAT]: "chat",
      [MSG.SETUP]: "setup",
      [MSG.READY]: "peer-ready",
      [MSG.START]: "start",
      [MSG.COLOR]: "color",
    };
    const evt = evMap[data.t];
    if (evt) this.emit(evt, data);
  };

  Net.prototype.send = function (msg) {
    if (!this.conn || !this.connected) return;
    this.conn.send(JSON.stringify(msg));
  };

  Net.prototype.close = function () {
    if (this.conn) { try { this.conn.close(); } catch (e) {} }
    if (this.peer) { try { this.peer.destroy(); } catch (e) {} }
    this.conn = null;
    this.peer = null;
    this.connected = false;
  };

  global.ChessNet = { Net: Net, MSG: MSG, DEFAULT_CONFIG: DEFAULT_CONFIG, resolveConfig: resolveConfig };
})(typeof window !== "undefined" ? window : globalThis);