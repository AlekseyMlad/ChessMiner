/* Шахматы с ролями «минёр» и «сапёр» и статичной миной.
 *
 * До партии каждый игрок выбирает: фигуру-минёра, фигуру-сапёра
 * и клетку, где стоит его мина (мина в начале не активирована).
 *
 * Минёр НЕ носит мину. Если минёр своим обычным ходом приходит на клетку
 * своей мины, он её АКТИВИРУЕТ (это не расходует дополнительный ход).
 *
 * Вражеская фигура, встающая на АКТИВИРОВАННУЮ мину:
 *   - если это сапёр -> обезвреживание (обычный ход, мина снимается);
 *   - если это король -> игра сразу окончена: владелец мины побеждает;
 *   - иначе -> взрыв: наступившая фигура погибает, ход переходит сопернику.
 * Подрыв собственной мины запрещён.
 */

(function (global) {
  "use strict";

  // ---- Константы ----
  const COL = ["a", "b", "c", "d", "e", "f", "g", "h"];
  const ROW = ["1", "2", "3", "4", "5", "6", "7", "8"];
  const KING = "k", QUEEN = "q", ROOK = "r", BISHOP = "b", KNIGHT = "n", PAWN = "p";
  const WHITE = "w", BLACK = "b";
  const ROLES = { MINER: "miner", SAPPER: "sapper" };
  const OWN = 1, ENEMY = -1;

  const EV = {
    MOVE: "move", CAPTURE: "capture", CHECK: "check", MATE: "mate",
    STALEMATE: "stalemate", MINE: "mine", ACTIVATE: "activate", DEFUSED: "defused",
    EXPLOSION: "explosion", PROMOTION: "promotion", CASTLE: "castle",
    GAME_OVER: "gameover",
  };

  const F = { NORMAL: "n", CAPTURE: "c", PROMO: "p", EP: "e", CASTLE_K: "k", CASTLE_Q: "q" };

  const BACK_RANK = [ROOK, KNIGHT, BISHOP, QUEEN, KING, BISHOP, KNIGHT, ROOK];
  const KNIGHT_D = [[1,2],[2,1],[-1,2],[-2,1],[1,-2],[2,-1],[-1,-2],[-2,-1]];
  const KING_D = [[1,0],[-1,0],[0,1],[0,-1],[1,1],[1,-1],[-1,1],[-1,-1]];
  const ROOK_D = [[1,0],[-1,0],[0,1],[0,-1]];
  const BISHOP_D = [[1,1],[1,-1],[-1,1],[-1,-1]];

  function inside(f, r) { return f >= 0 && f < 8 && r >= 0 && r < 8; }
  function opposite(c) { return c === WHITE ? BLACK : WHITE; }
  function cp(p) { return p ? { type: p.type, color: p.color, id: p.id, role: p.role } : null; }
  function key(f, r) { return f * 8 + r; }

  // ---- Игра ----
  function Game() { this.init(); }

  Game.prototype.init = function () {
    this.board = this.emptyBoard();
    this.turn = WHITE;
    this.castling = { w: { king: true, queen: true }, b: { king: true, queen: true } };
    this.epTarget = null;
    this.halfmove = 0;
    this.fullmove = 1;
    this.history = [];
    this.status = "setup"; // setup | playing | over
    this.resultMsg = null;
    this.winner = null;
    this.check = false;
    // Мина: {file, rank, owner, armed}. armed=false до активации минёром.
    this.mines = [];
    this.setupInitial();
  };

  Game.prototype.emptyBoard = function () {
    const b = [];
    for (let r = 0; r < 8; r++) {
      const row = [];
      for (let f = 0; f < 8; f++) row.push({ file: f, rank: r, piece: null });
      b.push(row);
    }
    return b;
  };

  Game.prototype.setupInitial = function () {
    this.board = this.emptyBoard();
    let id = 1;
    for (let f = 0; f < 8; f++) {
      this.board[0][f].piece = { type: BACK_RANK[f], color: WHITE, id: id++, role: null };
      this.board[1][f].piece = { type: PAWN, color: WHITE, id: id++, role: null };
    }
    for (let f = 0; f < 8; f++) {
      this.board[7][f].piece = { type: BACK_RANK[f], color: BLACK, id: id++, role: null };
      this.board[6][f].piece = { type: PAWN, color: BLACK, id: id++, role: null };
    }
  };

  Game.prototype.pieceAt = function (f, r) {
    return inside(f, r) ? this.board[r][f].piece : null;
  };

  Game.prototype.getSquare = function (f, r) {
    return inside(f, r) ? this.board[r][f] : null;
  };

  Game.prototype.findKing = function (color) {
    for (let r = 0; r < 8; r++) {
      for (let f = 0; f < 8; f++) {
        const p = this.board[r][f].piece;
        if (p && p.type === KING && p.color === color) return { file: f, rank: r };
      }
    }
    return null;
  };

  Game.prototype.assignRole = function (color, role, id) {
    for (let r = 0; r < 8; r++) {
      for (let f = 0; f < 8; f++) {
        const p = this.board[r][f].piece;
        if (p && p.id === id) { p.role = role; return { ok: true, id: id, role: role }; }
      }
    }
    return { ok: false };
  };

  Game.prototype.isRole = function (piece, role) {
    return !!piece && piece.role === role;
  };

  Game.prototype.getPieceById = function (id) {
    for (let r = 0; r < 8; r++) {
      for (let f = 0; f < 8; f++) {
        const p = this.board[r][f].piece;
        if (p && p.id === id) return { piece: p, file: f, rank: r };
      }
    }
    return null;
  };

  // ---- Мины ----
  Game.prototype.mineAt = function (f, r) {
    return this.mines.find(m => m.file === f && m.rank === r) || null;
  };
  Game.prototype.removeMineAt = function (f, r) {
    this.mines = this.mines.filter(m => !(m.file === f && m.rank === r));
  };

  // ---- Псевдолегальные ходы ----
  Game.prototype.pseudoLegal = function (f, r) {
    const p = this.pieceAt(f, r);
    if (!p) return [];
    const out = [];
    const color = p.color;
    const push = (to, flags, promo) => {
      if (flags === F.PROMO) {
        for (const q of [QUEEN, ROOK, BISHOP, KNIGHT]) {
          out.push({ from: { file: f, rank: r }, to: to, flags: F.PROMO, promotion: q });
        }
      } else {
        out.push({ from: { file: f, rank: r }, to: to, flags: flags });
      }
    };

    if (p.type === PAWN) {
      const dir = color === WHITE ? 1 : -1;
      const startRow = color === WHITE ? 1 : 6;
      const promoRow = color === WHITE ? 7 : 0;
      const oneF = f, oneR = r + dir;
      if (inside(oneF, oneR) && !this.pieceAt(oneF, oneR)) {
        push({ file: oneF, rank: oneR }, oneR === promoRow ? F.PROMO : F.NORMAL);
        const twoR = r + 2 * dir;
        if (r === startRow && !this.pieceAt(f, twoR)) {
          push({ file: f, rank: twoR }, F.NORMAL);
        }
      }
      for (const df of [-1, 1]) {
        const cf = f + df, cr = r + dir;
        if (!inside(cf, cr)) continue;
        const t = this.pieceAt(cf, cr);
        if (t && t.color !== color) {
          push({ file: cf, rank: cr }, cr === promoRow ? F.PROMO : F.CAPTURE);
        } else if (!t && this.epTarget && this.epTarget.file === cf && this.epTarget.rank === cr) {
          push({ file: cf, rank: cr }, F.EP);
        }
      }
    } else if (p.type === KNIGHT) {
      for (const d of KNIGHT_D) {
        const cf = f + d[0], cr = r + d[1];
        if (!inside(cf, cr)) continue;
        const t = this.pieceAt(cf, cr);
        if (!t || t.color !== color) push({ file: cf, rank: cr }, t ? F.CAPTURE : F.NORMAL);
      }
    } else if (p.type === BISHOP || p.type === ROOK || p.type === QUEEN) {
      const dirs = p.type === BISHOP ? BISHOP_D : p.type === ROOK ? ROOK_D : ROOK_D.concat(BISHOP_D);
      for (const d of dirs) {
        let cf = f + d[0], cr = r + d[1];
        while (inside(cf, cr)) {
          const t = this.pieceAt(cf, cr);
          if (!t) {
            push({ file: cf, rank: cr }, F.NORMAL);
          } else {
            if (t.color !== color) push({ file: cf, rank: cr }, F.CAPTURE);
            break;
          }
          cf += d[0]; cr += d[1];
        }
      }
    } else if (p.type === KING) {
      const kmoves = this.kingLegalMoves(f, r);
      for (const m of kmoves) out.push(m);
    }
    return out;
  };

  Game.prototype.addCastles = function (color) {
    const rank = color === WHITE ? 0 : 7;
    const c = this.castling[color];
    const kingOk = this.pieceAt(4, rank) && this.pieceAt(4, rank).type === KING && this.pieceAt(4, rank).color === color;
    const empty = (f) => !this.pieceAt(f, rank);

    if (c.king && kingOk && empty(5) && empty(6) &&
        this.pieceAt(7, rank) && this.pieceAt(7, rank).type === ROOK && this.pieceAt(7, rank).color === color &&
        !this.mineAt(5, rank) && !this.mineAt(6, rank) &&
        this.isSquareSafe(4, rank, color) && this.isSquareSafe(5, rank, color) && this.isSquareSafe(6, rank, color)) {
      this.castleMoves = this.castleMoves || [];
      this.castleMoves.push({ from: { file: 4, rank: rank }, to: { file: 6, rank: rank }, flags: F.CASTLE_K });
    }

    if (c.queen && kingOk && empty(3) && empty(2) && empty(1) &&
        this.pieceAt(0, rank) && this.pieceAt(0, rank).type === ROOK && this.pieceAt(0, rank).color === color &&
        !this.mineAt(3, rank) && !this.mineAt(2, rank) &&
        this.isSquareSafe(4, rank, color) && this.isSquareSafe(3, rank, color) && this.isSquareSafe(2, rank, color)) {
      this.castleMoves = this.castleMoves || [];
      this.castleMoves.push({ from: { file: 4, rank: rank }, to: { file: 2, rank: rank }, flags: F.CASTLE_Q });
    }
  };

  Game.prototype.kingLegalMoves = function (f, r) {
    const p = this.pieceAt(f, r);
    if (!p || p.type !== KING) return [];
    const out = [];
    const color = p.color;
    for (const d of KING_D) {
      const cf = f + d[0], cr = r + d[1];
      if (!inside(cf, cr)) continue;
      const t = this.pieceAt(cf, cr);
      if (!t || t.color !== color) out.push({ from: { file: f, rank: r }, to: { file: cf, rank: cr }, flags: t ? F.CAPTURE : F.NORMAL });
    }
    this.castleMoves = [];
    this.addCastles(color);
    for (const cm of this.castleMoves) out.push(cm);
    return out;
  };

  // ---- Легальность ----
  Game.prototype.legalMovesFor = function (f, r) {
    const p = this.pieceAt(f, r);
    if (!p) return [];
    const mv = this.pseudoLegal(f, r);
    const ok = [];
    for (const m of mv) {
      if (this.isLegalAfterMove(f, r, m)) ok.push(m);
    }
    return ok;
  };

  // Проверка, что после хода у своей стороны остался король и он не под шахом.
  // Взрыв на мине — легальный ход (мина не «атакует», поэтому не влияет на шах).
  Game.prototype.isLegalAfterMove = function (f, r, mv) {
    const p = this.pieceAt(f, r);
    if (!p) return false;
    const g = this.clone();
    if (!g.applyMoveNoAssert(f, r, mv)) return false;
    const king = g.findKing(p.color);
    if (!king) return false;
    return !g.isAttacked(king.file, king.rank, opposite(p.color));
  };

  Game.prototype.inCheckHere = function (color) {
    const king = this.findKing(color);
    return king ? this.isAttacked(king.file, king.rank, opposite(color)) : true;
  };

  // Перемещение на клоне без смены хода/статуса. Возвращает false для недопустимого
  // (например, гибель короля). Не меняет this.
  Game.prototype.applyMoveNoAssert = function (f, r, mv) {
    const p = this.pieceAt(f, r);
    if (!p) return false;
    const to = mv.to;
    return this.executeMoveNoMine(f, r, mv);
  };

  // Перемещение без обработки мин. Для клонирования.
  Game.prototype.executeMoveNoMine = function (f, r, mv) {
    const p = this.pieceAt(f, r);
    if (!p) return false;
    const to = mv.to;

    if (mv.flags === F.CASTLE_K || mv.flags === F.CASTLE_Q) {
      const rank = r;
      const kingGo = mv.flags === F.CASTLE_K ? 6 : 2;
      const rookFrom = mv.flags === F.CASTLE_K ? 7 : 0;
      const rookGo = mv.flags === F.CASTLE_K ? 5 : 3;
      this.board[rank][kingGo].piece = this.pieceAt(4, rank);
      this.board[rank][4].piece = null;
      this.board[rank][rookGo].piece = this.pieceAt(rookFrom, rank);
      this.board[rank][rookFrom].piece = null;
      this.disableCastle(p.color);
      return true;
    }

    if (mv.flags === F.EP) {
      const captRank = to.rank + (p.color === WHITE ? -1 : 1);
      this.board[captRank][to.file].piece = null;
    }

    let landed = p;
    if (mv.promotion) landed = { type: mv.promotion, color: p.color, id: p.id, role: p.role };
    this.board[to.rank][to.file].piece = landed;
    this.board[r][f].piece = null;

    if (p.type === KING) this.disableCastle(p.color);
    if (p.type === ROOK && r === (p.color === WHITE ? 0 : 7)) {
      if (f === 7) this.castling[p.color].king = false;
      if (f === 0) this.castling[p.color].queen = false;
    }
    this.epTarget = null;
    if (p.type === PAWN && Math.abs(to.rank - r) === 2) {
      this.epTarget = { file: f, rank: (r + to.rank) / 2 };
    }
    return true;
  };

  Game.prototype.disableCastle = function (color) {
    this.castling[color].king = false;
    this.castling[color].queen = false;
  };

  // ---- Атака ----
  Game.prototype.isAttacked = function (f, r, byColor) {
    const dir = byColor === WHITE ? 1 : -1;
    for (const df of [-1, 1]) {
      const cf = f + df, cr = r - dir;
      if (inside(cf, cr)) {
        const p = this.pieceAt(cf, cr);
        if (p && p.type === PAWN && p.color === byColor) return true;
      }
    }
    for (const d of KNIGHT_D) {
      const cf = f + d[0], cr = r + d[1];
      if (inside(cf, cr)) {
        const p = this.pieceAt(cf, cr);
        if (p && p.type === KNIGHT && p.color === byColor) return true;
      }
    }
    for (const d of KING_D) {
      const cf = f + d[0], cr = r + d[1];
      if (inside(cf, cr)) {
        const p = this.pieceAt(cf, cr);
        if (p && p.type === KING && p.color === byColor) return true;
      }
    }
    for (const d of BISHOP_D) {
      let cf = f + d[0], cr = r + d[1];
      while (inside(cf, cr)) {
        const p = this.pieceAt(cf, cr);
        if (p) { if (p.color === byColor && (p.type === BISHOP || p.type === QUEEN)) return true; break; }
        cf += d[0]; cr += d[1];
      }
    }
    for (const d of ROOK_D) {
      let cf = f + d[0], cr = r + d[1];
      while (inside(cf, cr)) {
        const p = this.pieceAt(cf, cr);
        if (p) { if (p.color === byColor && (p.type === ROOK || p.type === QUEEN)) return true; break; }
        cf += d[0]; cr += d[1];
      }
    }
    return false;
  };

  Game.prototype.isSquareSafe = function (f, r, color) {
    return !this.isAttacked(f, r, opposite(color));
  };

  Game.prototype.hasAnyLegalMove = function (color) {
    for (let r = 0; r < 8; r++) {
      for (let f = 0; f < 8; f++) {
        const p = this.board[r][f].piece;
        if (p && p.color === color && this.legalMovesFor(f, r).length) return true;
      }
    }
    return false;
  };

  // ---- Применение хода с изменением состояния ----
  // from, to: {file, rank}. Возвращает {ok, reason, event, move, mineAction, retainMove}.
  Game.prototype.applyMove = function (from, to, promotion) {
    const piece = this.pieceAt(from.file, from.rank);
    if (!piece) return { ok: false, reason: "empty" };
    if (piece.color !== this.turn) return { ok: false, reason: "not_turn" };
    if (this.status === "over") return { ok: false, reason: "over" };

    const legal = this.legalMovesFor(from.file, from.rank);
    let found = null;
    for (const m of legal) {
      if (m.to.file === to.file && m.to.rank === to.rank) {
        if (m.flags === F.PROMO) {
          if (promotion && m.promotion === promotion) { found = m; break; }
        } else { found = m; break; }
      }
    }
    if (!found) return { ok: false, reason: "illegal" };

    const target = this.pieceAt(to.file, to.rank);
    const mine = this.mineAt(to.file, to.rank);
    const wasInCheck = this.inCheckHere(piece.color);

    // Активация мины минёром (своя мина): обычный ход, мина становится armed.
    let activated = false;
    if (mine && mine.owner === piece.color && !mine.armed && this.isRole(piece, ROLES.MINER)) {
      this.executeMoveNoMine(from.file, from.rank, found);
      mine.armed = true;
      activated = true;
      this.afterMove(from, to, piece, { captured: target, move: found, promotion: promotion, activated: true });
      return { ok: true, event: found.flags === F.CAPTURE ? EV.CAPTURE : EV.MOVE, move: found, mineAction: EV.ACTIVATE, activated: true };
    }

    // Ход на чужую АКТИВИРОВАННУЮ мину.
    if (mine && mine.owner !== piece.color && mine.armed) {
      if (this.isRole(piece, ROLES.SAPPER)) {
        // Сапёр обезвреживает: обычный ход, мина снимается.
        this.removeMineAt(to.file, to.rank);
        this.executeMoveNoMine(from.file, from.rank, found);
        this.afterMove(from, to, piece, { captured: target, move: found, promotion: promotion, defused: true });
        return { ok: true, event: found.flags === F.CAPTURE ? EV.CAPTURE : EV.MOVE, move: found, mineAction: EV.DEFUSED, defused: true };
      }

      if (piece.type === KING) {
        // Король на активированную чужую мину -> конец игры, победа владельца мины.
        this.executeMoveNoMine(from.file, from.rank, found);
        this.status = "over";
        this.winner = mine.owner;
        this.resultMsg = "Король наступил на мину";
        this.check = false;
        const rec = {
          color: piece.color, pieceType: KING,
          from: { file: from.file, rank: from.rank }, to: { file: to.file, rank: to.rank },
          capture: null, promotion: null, castle: false,
          san: "Король взорван", event: EV.GAME_OVER, fullmove: this.fullmove,
        };
        this.history.push(rec);
        return { ok: true, event: EV.GAME_OVER, move: found, mineAction: EV.EXPLOSION, kingBlown: true, winner: mine.owner, retainMove: false };
      }

      // Взрыв не-сапёра.
      // Наступившая фигура гибнет, мина снимается, ход переходит сопернику.
      // retainMove: если фигура шла, защищая короля от шаха, соперник сохраняет ход.
      this.removeMineAt(to.file, to.rank);
      this.board[from.rank][from.file].piece = null; // наступившая фигура гибнет
      const retainMove = wasInCheck;
      this.bumpTurn();// ход уже у соперника (при защите короля соперник не теряет ход)
      const rec = {
        color: piece.color, pieceType: piece.type,
        from: { file: from.file, rank: from.rank }, to: { file: to.file, rank: to.rank },
        capture: null, promotion: null, castle: false,
        san: "Взрыв мины", event: EV.EXPLOSION, fullmove: this.fullmove, retainMove: retainMove,
      };
      this.history.push(rec);
      this.computeStatus();
      return { ok: true, event: EV.EXPLOSION, move: found, mineAction: EV.EXPLOSION, retainMove: retainMove };
    }

    // Обычный ход на чужую мину, мина не активирована — просто ход (мина на паузе).
    this.executeMoveNoMine(from.file, from.rank, found);
    this.afterMove(from, to, piece, { captured: target, move: found, promotion: promotion });
    return { ok: true, event: found.flags === F.CAPTURE ? EV.CAPTURE : EV.MOVE, move: found };
  };

  // Сменить ход, обновить счётчики (взрыв без перемещения).
  Game.prototype.bumpTurn = function () {
    this.turn = opposite(this.turn);
    if (this.turn === WHITE) this.fullmove++;
    this.halfmove++;
    this.epTarget = null;
  };

  Game.prototype.afterMove = function (from, to, piece, info) {
    const m = info.move;
    this.turn = opposite(this.turn);
    if (this.turn === WHITE) this.fullmove++;
    this.halfmove++;

    this.computeStatus();

    const captured = info.captured;
    const ev = captured ? EV.CAPTURE : (info.defused ? EV.DEFUSED : (info.activated ? EV.ACTIVATE : EV.MOVE));

    const rec = this.recordMove(from, to, piece, m, { captured: captured, defused: info.defused, activated: info.activated, promotion: info.promotion });
    rec.event = ev;
    if (info.defused) rec.san = rec.san.replace(/[+=]$/, "") + " (обезвреж.)";
    if (info.activated) rec.san = rec.san.replace(/[+=]$/, "") + " (активир. мина)";
    this.history.push(rec);
  };

  Game.prototype.recordMove = function (from, to, piece, m, info) {
    const isPawn = piece.type === PAWN;
    let san = "";
    if (m.flags === F.CASTLE_K) san = "O-O";
    else if (m.flags === F.CASTLE_Q) san = "O-O-O";
    else {
      san = isPawn ? "" : piece.type.toUpperCase();
      if (info.captured || m.flags === F.CAPTURE || m.flags === F.EP) {
        san = (isPawn ? COL[from.file] : san) + "x";
      }
      san += COL[to.file] + ROW[to.rank];
      if (m.promotion) san += "=" + m.promotion.toUpperCase();
    }
    let suffix = "";
    if (!info.defused && !info.activated && this.check) suffix = this.status === "over" ? "#" : "+";
    return {
      color: piece.color, pieceType: piece.type,
      from: { file: from.file, rank: from.rank }, to: { file: to.file, rank: to.rank },
      capture: info.captured ? info.captured.type : null, promotion: m.promotion || null,
      castle: m.flags === F.CASTLE_K || m.flags === F.CASTLE_Q,
      san: san + suffix, event: EV.MOVE, fullmove: this.fullmove,
    };
  };

  Game.prototype.computeStatus = function () {
    const color = this.turn;
    const king = this.findKing(color);
    const inCheck = king ? this.isAttacked(king.file, king.rank, opposite(color)) : true;
    const any = this.hasAnyLegalMove(color);
    this.check = inCheck;
    if (inCheck && !any) {
      this.status = "over"; this.resultMsg = "Мат"; this.winner = opposite(color);
    } else if (!inCheck && !any) {
      this.status = "over"; this.resultMsg = "Пат"; this.winner = null;
    } else {
      this.status = "playing";
    }
  };

  // ---- Настройка мины до игры ----
  Game.prototype.placeMineSetup = function (color, f, r) {
    if (this.mineAt(f, r)) return { ok: false, reason: "already_mined" };
    if (this.pieceAt(f, r)) return { ok: false, reason: "occupied" };
    this.mines.push({ file: f, rank: r, owner: color, armed: false });
    return { ok: true };
  };

  // ---- Клон ----
  Game.prototype.clone = function () {
    const g = new Game();
    g.board = this.board.map(row => row.map(s => ({ file: s.file, rank: s.rank, piece: cp(s.piece) })));
    g.turn = this.turn;
    g.castling = { w: { ...this.castling.w }, b: { ...this.castling.b } };
    g.epTarget = this.epTarget ? { ...this.epTarget } : null;
    g.halfmove = this.halfmove;
    g.fullmove = this.fullmove;
    g.history = this.history.slice();
    g.status = this.status;
    g.resultMsg = this.resultMsg;
    g.winner = this.winner;
    g.check = this.check;
    g.mines = this.mines.map(m => ({ ...m }));
    return g;
  };

  // ---- Сериализация для сетевой синхронизации ----
  Game.prototype.toJSON = function () {
    return {
      turn: this.turn,
      castling: { w: { ...this.castling.w }, b: { ...this.castling.b } },
      epTarget: this.epTarget ? { ...this.epTarget } : null,
      halfmove: this.halfmove,
      fullmove: this.fullmove,
      status: this.status,
      resultMsg: this.resultMsg,
      winner: this.winner,
      check: this.check,
      mines: this.mines.map(m => ({ ...m })),
      board: this.board.map(row => row.map(s => {
        const p = s.piece;
        return { file: s.file, rank: s.rank, piece: p ? { type: p.type, color: p.color, id: p.id, role: p.role } : null };
      })),
    };
  };

  Game.fromJSON = function (data) {
    const g = new Game();
    g.board = data.board.map(row => row.map(s => ({ file: s.file, rank: s.rank, piece: s.piece ? { type: s.piece.type, color: s.piece.color, id: s.piece.id, role: s.piece.role || null } : null })));
    g.turn = data.turn;
    g.castling = { w: { ...data.castling.w }, b: { ...data.castling.b } };
    g.epTarget = data.epTarget ? { ...data.epTarget } : null;
    g.halfmove = data.halfmove;
    g.fullmove = data.fullmove;
    g.history = data.history ? data.history.map(h => ({ ...h })) : [];
    g.status = data.status;
    g.resultMsg = data.resultMsg;
    g.winner = data.winner;
    g.check = data.check;
    g.mines = data.mines.map(m => ({ ...m }));
    return g;
  };

  global.ChessMiner = {
    Game, COL, ROW, WHITE, BLACK, ROLES, EV, F,
    KING, QUEEN, ROOK, BISHOP, KNIGHT, PAWN, OWN, ENEMY,
  };
})(typeof window !== "undefined" ? window : globalThis);