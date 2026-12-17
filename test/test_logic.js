global.window = global;
require('../js/chess.js');
const { Game, WHITE, BLACK, ROLES, COL, ROW } = global.ChessMiner;

function assert(cond, msg) {
  if (cond) console.log('ok: ' + msg);
  else { console.error('FAIL: ' + msg); process.exitCode = 1; }
}

// ---- Утилита: поставить фигуру на пустую клетку ----
function put(game, f, r, piece) { game.board[r][f].piece = piece; }

// ===== 1. Назначение ролей и мины (setup) =====
let g = new Game();
g.assignRole(WHITE, ROLES.MINER, g.board[1][4].piece.id); // e2 пешка
g.assignRole(WHITE, ROLES.SAPPER, g.board[0][1].piece.id); // b1 конь
assert(g.board[1][4].piece.role === 'miner', 'e2 is miner');
assert(g.board[0][1].piece.role === 'sapper', 'b1 is sapper');
assert(g.placeMineSetup(WHITE, 3, 3).ok, 'white places mine on empty d4');
let m = g.mineAt(3, 3);
assert(m && m.owner === WHITE && m.armed === false, 'mine disarmed at start');
assert(!g.placeMineSetup(WHITE, 4, 1).ok, 'cannot place mine on occupied square');
assert(!g.placeMineSetup(BLACK, 3, 3).ok, 'cannot place mine on existing mine');

// ===== 2. Активация мины минёром (без потери хода) =====
let g2 = new Game();
const minerRook = g2.board[0][0].piece.id; // a1 ладья
g2.assignRole(WHITE, ROLES.MINER, minerRook);
g2.board[1][0].piece = null; // убрать пешку a2, чтобы ладья прошла a1->a3
g2.placeMineSetup(WHITE, 0, 2); // мина на a3
g2.turn = WHITE;
let mv = g2.legalMovesFor(0, 0).find(m => m.to.file === 0 && m.to.rank === 2);
assert(!!mv, 'rook a1->a3 legal (own mine, path clear)');
let r2 = g2.applyMove({ file: 0, rank: 0 }, { file: 0, rank: 2 }, null);
assert(r2.ok && r2.activated === true, 'move onto own mine activates it');
assert(g2.mineAt(0, 2).armed === true, 'mine a3 armed after activation');
assert(g2.turn === BLACK, 'turn switched after activation');

// ===== 3. Взрыв: вражеская не-сапёр на активированную мину =====
let g3 = new Game();
// Чёрная ладья на a4 (0,3), белая активированная мина на e4 (4,3). Взрыв при слайде.
g3.placeMineSetup(WHITE, 4, 3); // e4
g3.mines[0].armed = true; // активируем вручную
put(g3, 0, 3, { type: 'r', color: BLACK, id: 901, role: null }); // чёрная ладья a4
g3.turn = BLACK;
let mv3 = g3.legalMovesFor(0, 3).find(m => m.to.file === 4 && m.to.rank === 3);
assert(!!mv3, 'black rook a4->e4 (onto armed mine) legal');
let r3 = g3.applyMove({ file: 0, rank: 3 }, { file: 4, rank: 3 }, null);
assert(r3.ok && r3.mineAction === 'explosion', 'non-sapper on armed mine explodes');
assert(!g3.pieceAt(0, 3) && !g3.pieceAt(4, 3), 'moving black rook destroyed');
assert(g3.mines.length === 0, 'mine removed after explosion');
assert(g3.turn === WHITE, 'turn passes to opponent after explosion');

// ===== 4. Сапёр обезвреживает чужую активированную мину =====
let g4 = new Game();
// Белая мина на e4 (4,3) активирована; чёрная ладья-сапёр на a4 (0,3).
g4.placeMineSetup(WHITE, 4, 3);
g4.mines[0].armed = true;
put(g4, 0, 3, { type: 'r', color: BLACK, id: 902, role: 'sapper' });
g4.turn = BLACK;
let mv4 = g4.legalMovesFor(0, 3).find(m => m.to.file === 4 && m.to.rank === 3);
assert(!!mv4, 'sapper rook a4->e4 legal');
let r4 = g4.applyMove({ file: 0, rank: 3 }, { file: 4, rank: 3 }, null);
assert(r4.ok && r4.defused === true, 'sapper defuses armed foreign mine');
assert(g4.mines.length === 0, 'mine removed by sapper');
assert(g4.pieceAt(4, 3) && g4.pieceAt(4, 3).color === BLACK, 'sapper stands on e4');

// ===== 5. Король на активированную чужую мину -> конец игры =====
let g5 = new Game();
// Белая мина на d8 (3,7) активирована; чёрный король e8 -> d8.
g5.board[7][3].piece = null; // убрать ферзя чёрных с d8
let pm5 = g5.placeMineSetup(WHITE, 3, 7);
console.log('placeMineSetup d8 result:', JSON.stringify(pm5));
g5.mines[0].armed = true;
g5.turn = BLACK;
let mv5 = g5.legalMovesFor(4, 7).find(m => m.to.file === 3 && m.to.rank === 7);
assert(!!mv5, 'king e8->d8 (onto armed mine) legal');
let r5 = g5.applyMove({ file: 4, rank: 7 }, { file: 3, rank: 7 }, null);
assert(r5.ok && r5.kingBlown === true, 'king on armed foreign mine ends game');
assert(g5.status === 'over' && g5.winner === WHITE, 'mine owner wins');

console.log('DONE');
