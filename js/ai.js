/* Простой ИИ-соперник. Оценивает позицию и выбирает «лучший» ход.
 * Учитывает материал, мины, шах/мат и небольшие случайные возмущения.
 */

(function (global) {
  "use strict";

  const VALUE = { p: 100, n: 320, b: 330, r: 500, q: 900, k: 20000 };

  // Оценка доски с точки зрения color.
  function evaluate(game, color) {
    let score = 0;
    for (let r = 0; r < 8; r++) {
      for (let f = 0; f < 8; f++) {
        const p = game.board[r][f].piece;
        if (!p) continue;
        const val = VALUE[p.type] || 0;
        const centerBonus = 3 * (4 - Math.abs(f - 3.5)) / 4 + 3 * (4 - Math.abs(r - 3.5)) / 4;
        const sign = p.color === color ? 1 : -1;
        score += sign * (val + centerBonus);
      }
    }
    // Активированные мины: своя — угроза (бонус), чужая — опасность (штраф).
    for (const m of game.mines) {
      const sign = m.owner === color ? 1 : -1;
      const weight = m.armed ? 120 : 40;
      score += sign * weight;
    }
    return score;
  }

  function allMoves(game, color) {
    const res = [];
    for (let r = 0; r < 8; r++) {
      for (let f = 0; f < 8; f++) {
        const p = game.board[r][f].piece;
        if (!p || p.color !== color) continue;
        const moves = game.legalMovesFor(f, r);
        for (const m of moves) {
          res.push({ kind: "move", from: { file: f, rank: r }, to: m.to, move: m });
        }
      }
    }
    return res;
  }

  function chooseMove(game, color) {
    const moves = allMoves(game, color);
    if (!moves.length) return null;
    let best = null;
    let bestScore = -Infinity;
    for (const mv of moves) {
      const g = game.clone();
      const res = g.applyMove(mv.from, mv.to, mv.move.promotion || null);
      let s = evaluate(g, color);
      if (g.status === "over") {
        if (g.winner === color) s += 100000;      // победа
        else if (g.winner === null) s -= 2000;     // пат
        else s -= 100000;                          // поражение (например, король на мине)
      }
      // Ходы, ведущие к подрыву собственной фигуры — минусуем за потерю материала.
      if (res && res.mineAction === "explosion" && res.kingBlown) s -= 100000;
      s += (Math.random() - 0.5) * 10;
      if (s > bestScore) { bestScore = s; best = mv; }
    }
    return best;
  }

  global.ChessAI = { chooseMove: chooseMove, evaluate: evaluate };
})(typeof window !== "undefined" ? window : globalThis);