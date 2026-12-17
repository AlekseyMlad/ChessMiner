global.window = global;
global.Peer = function () {}; // заглушка, чтобы net.js не падал при require (он не требует Peer в require)
require('../js/net.js');
const { Net, MSG } = global.ChessNet;

function assert(c, m) { if (c) console.log('ok: ' + m); else { console.error('FAIL: ' + m); process.exitCode = 1; } }

// Проверим on/emit/handleMessage через прямую инъекцию сообщения (без сети).
let g = new Net();
let got = null;
g.on('state', (d) => { got = d; });
// handleMessage ожидает строку JSON или объект с полем t
let sent = JSON.stringify({ t: MSG.STATE, state: { turn: 'w' } });
g.handleMessage(sent);
assert(got && got.state.turn === 'w', 'handleMessage parses state message');

// Проверим send -> guard при отсутствии соединения не падает
let sent2 = null;
g.conn = { send: (s) => { sent2 = JSON.parse(s); } };
g.connected = true;
g.send({ t: MSG.MOVE, from: { file: 4, rank: 1 }, to: { file: 4, rank: 3 } });
assert(sent2 && sent2.t === MSG.MOVE, 'send serializes move message');

// Проверим, что сообщение UNKNOWN не вызывает emit
let boom = false;
g.on('nonexistent', () => { boom = true; });
g.handleMessage(JSON.stringify({ t: 'nonexistent' }));
assert(!boom, 'unknown message ignored');

console.log('DONE');
