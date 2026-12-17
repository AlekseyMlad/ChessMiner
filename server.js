/* Собственный сигнальный сервер PeerJS.
 * Запуск: node server.js [PORT]
 * По умолчанию порт 9000.
 */
"use strict";

const { PeerServer } = require("peer");

const PORT = Number(process.argv[2]) || 9000;
const HOST = process.env.HOST || "0.0.0.0";

const peerServer = PeerServer({
  port: PORT,
  host: HOST,
  path: "/peerjs",
  allow_discovery: true,
});

peerServer.on("connection", (client) => {
  console.log("[ChessMiner] client connected:", client.getId());
});
peerServer.on("disconnect", (client) => {
  console.log("[ChessMiner] client disconnected:", client.getId());
});

console.log("[ChessMiner] PeerJS signaling server listening on http://" + HOST + ":" + PORT + "/peerjs");
console.log("[ChessMiner] Configure client: host=<this-host>, port=" + PORT + ", path=/peerjs");
