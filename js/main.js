/* Главный модуль интерфейса: настройка ролей и мины, отрисовка доски,
 * ввод ходов, журнал, отмена, ИИ.
 */

(function () {
  "use strict";

  const CM = window.ChessMiner;
  const { Game, COL, ROW, WHITE, BLACK, ROLES, EV } = CM;

  // ---- Состояние интерфейса ----
  let game = new Game();
  let phase = "setup"; // setup | playing | over
  let setup = { side: WHITE, stage: "miner" }; // stage: miner | sapper | mineSquare
  let selected = null;         // {file, rank}
  let legalTargets = [];       // [{to, move, capture}]
  let aiColor = BLACK;         // кто играет за ИИ (BLACK), null - вдвоём
  let snapshotStack = [];      // для Undo
  let pendingPromotion = null; // {from, to, move}

  // ---- Сетевая игра ----
  let net = null;              // экземпляр ChessNet.Net
  let netRole = null;          // host | guest | null
  let myColor = null;          // цвет текущего локального игрока w|b
  let netPeerId = null;        // id комнаты
  let guestSetup = null;       // выбор гостя {side, mineSquare, roles} в setup
  let guestPlayerColor = BLACK; // гость играет чёрными
  let movedByRemote = false;

  // ---- Глифы фигур (Unicode) ----
  const GLYPH = {
    w: { k: "\u2654", q: "\u2655", r: "\u2656", b: "\u2657", n: "\u2658", p: "\u2659" },
    b: { k: "\u265A", q: "\u265B", r: "\u265C", b: "\u265D", n: "\u265E", p: "\u265F" },
  };
  const NAME = { k: "Король", q: "Ферзь", r: "Ладья", b: "Слон", n: "Конь", p: "Пешка" };
  const SIDE_NAME = { w: "Белые", b: "Чёрные" };

  const boardEl = document.getElementById("board");
  const statusText = document.getElementById("statusText");
  const statusSide = document.getElementById("statusSide");
  const moveLog = document.getElementById("moveLog");
  const actionBar = document.getElementById("actionBar");
  const choiceOverlay = document.getElementById("choiceOverlay");
  const choiceCard = document.getElementById("choiceCard");
  const btnNewGame = document.getElementById("btnNewGame");
  const btnUndo = document.getElementById("btnUndo");

  // ================= Настройка (локальная партия) =================
  function startSetup() {
    disconnect();
    game = new Game();
    phase = "setup";
    setup = { side: WHITE, stage: "miner" };
    selected = null;
    legalTargets = [];
    snapshotStack = [];
    setStatus("Подготовка", "Белые выбирают минёра");
    renderBoard();
    setupNextPick();
  }

  function setupNextPick() {
    const side = setup.side;
    const stage = setup.stage;

    if (stage === "miner") {
      showPicker({
        title: `${SIDE_NAME[side]} — выберите фигуру`,
        sub: "Кто будет минёром? Минёр активирует свою мину, дойдя до неё.",
        side: side,
        onPick: (id) => {
          game.assignRole(side, ROLES.MINER, id);
          setup.stage = "sapper";
          setupNextPick();
        },
      });
    } else if (stage === "sapper") {
      showPicker({
        title: `${SIDE_NAME[side]} — выберите фигуру`,
        sub: "Кто будет сапёром? Сапёр обезвреживает чужую активированную мину, встав на неё.",
        side: side,
        onPick: (id) => {
          game.assignRole(side, ROLES.SAPPER, id);
          setup.stage = "mineSquare";
          setupNextPick();
        },
      });
    } else if (stage === "mineSquare") {
      showMineSquarePicker(side, (f, r) => {
        const res = game.placeMineSetup(side, f, r);
        if (!res.ok) { setStatus("Нельзя поставить мину", res.reason); return; }
        if (side === WHITE) {
          setup = { side: BLACK, stage: "miner" };
          renderBoard();
          setupNextPick();
        } else {
          beginPlay();
        }
      });
    }
  }

  function getSidePieces(color) {
    const arr = [];
    for (let r = 0; r < 8; r++) {
      for (let f = 0; f < 8; f++) {
        const p = game.board[r][f].piece;
        if (p && p.color === color) arr.push({ piece: p, file: f, rank: r });
      }
    }
    return arr;
  }

  function showPicker(opts) {
    const pieces = getSidePieces(opts.side);
    let html = `<h3>${opts.title}</h3><div class="sub">${opts.sub}</div>`;
    html += `<div class="choiceGrid">`;
    for (const it of pieces) {
      const glyph = GLYPH[opts.side][it.piece.type];
      const label = COL[it.file] + ROW[it.rank];
      const roleTag = it.piece.role ? (it.piece.role === ROLES.MINER ? "· минёр" : "· сапёр") : "";
      html += `<div class="pcell" data-id="${it.piece.id}">` +
        `<div class="pname">${NAME[it.piece.type]} ${label}${roleTag}</div>` +
        `<div class="glyph ${opts.side}">${glyph}</div></div>`;
    }
    html += `</div>`;
    choiceCard.innerHTML = html;
    choiceOverlay.classList.add("open");
    choiceCard.querySelectorAll(".pcell").forEach((el) => {
      el.addEventListener("click", () => {
        const id = Number(el.getAttribute("data-id"));
        choiceOverlay.classList.remove("open");
        opts.onPick(id);
      });
    });
  }

  // Выбор клетки для мины: сетка 8x8, кликабельны пустые клетки (без фигур и без мины).
  function showMineSquarePicker(side, onPick) {
    let html = `<h3>${SIDE_NAME[side]} — выберите клетку для мины</h3>`;
    html += `<div class="sub">Мина ставится на пустую клетку (без фигуры). Активирует её минёр, дойдя до неё.</div>`;
    html += `<div class="mineGrid">`;
    for (let r = 7; r >= 0; r--) {
      for (let f = 0; f < 8; f++) {
        const mineHere = game.mineAt(f, r);
        const occupied = !!game.board[r][f].piece;
        const dark = (f + r) % 2 === 0 ? "dark" : "light";
        const cls = mineHere ? "msq mineOwned" : occupied ? "msq blocked" : "msq empty";
        const label = COL[f] + ROW[r];
        let inner = mineHere ? "\uD83D\uDCA3" : "";
        html += `<div class="${cls} ${dark}" data-f="${f}" data-r="${r}">${inner}<span class="c">${label}</span></div>`;
      }
    }
    html += `</div>`;
    choiceCard.innerHTML = html;
    choiceOverlay.classList.add("open");
    choiceCard.querySelectorAll(".msq:not(.blocked)").forEach((el) => {
      el.addEventListener("click", () => {
        const f = Number(el.getAttribute("data-f"));
        const r = Number(el.getAttribute("data-r"));
        choiceOverlay.classList.remove("open");
        onPick(f, r);
      });
    });
  }

  function beginPlay() {
    phase = "playing";
    refreshStatus();
    renderBoard();
    maybeAIMove();
  }

  // ================= Статус / журнал =================
  function setStatus(main, side) {
    statusText.textContent = main;
    statusSide.textContent = side || "";
  }

  function currentTurnName() {
    return SIDE_NAME[game.turn];
  }

  function refreshStatus() {
    if (phase === "setup") {
      setStatus("Подготовка", `${SIDE_NAME[setup.side]} настраивают`);
      return;
    }
    if (phase === "over") {
      let msg = game.resultMsg || "Партия завершена";
      let side = "";
      if (game.winner) side = `Победили: ${SIDE_NAME[game.winner]}`;
      else side = "Ничья (пат)";
      setStatus(msg, side);
      return;
    }
    const chk = game.check ? " — шах!" : "";
    setStatus(`${currentTurnName()} ходят${chk}`, "");
  }

  function appendLog(rec) {
    const line = document.createElement("div");
    let cls = "";
    if (rec.event === EV.ACTIVATE) cls = "mine";
    else if (rec.event === EV.EXPLOSION || rec.event === EV.DEFUSED || rec.event === EV.GAME_OVER) cls = "event";
    line.className = "logLine " + cls;
    const sideTag = rec.color ? `${SIDE_NAME[rec.color]} ` : "";
    let extra = "";
    if (rec.retainMove) extra = " <em>— соперник сохраняет ход</em>";
    line.innerHTML = `<span class="lnum">${rec.fullmove}.</span> ${sideTag}${rec.san}${extra}`;
    moveLog.appendChild(line);
    moveLog.scrollTop = moveLog.scrollHeight;
  }

  function refreshLog() {
    moveLog.innerHTML = "";
    for (const rec of game.history) appendLog(rec);
  }

  // ================= Отрисовка доски =================
  function renderBoard() {
    boardEl.innerHTML = "";
    for (let r = 7; r >= 0; r--) {
      for (let f = 0; f < 8; f++) {
        const sq = document.createElement("div");
        const dark = (f + r) % 2 === 0;
        sq.className = "square";
        sq.dataset.color = dark ? "dark" : "light";
        sq.dataset.file = f;
        sq.dataset.rank = r;

        if (selected && selected.file === f && selected.rank === r) sq.classList.add("selected");
        for (const t of legalTargets) {
          if (t.to.file === f && t.to.rank === r) sq.classList.add(t.capture ? "captureTarget" : "moveTarget");
        }

        const p = game.board[r][f].piece;
        if (p) {
          const piece = document.createElement("div");
          piece.className = "piece " + p.color;
          const glyph = document.createElement("span");
          glyph.className = "glyph";
          glyph.textContent = GLYPH[p.color][p.type];
          piece.appendChild(glyph);
          if (p.role) {
            const badge = document.createElement("span");
            badge.className = "badge " + p.role;
            badge.textContent = p.role === ROLES.MINER ? "М" : "С";
            piece.appendChild(badge);
          }
          sq.appendChild(piece);
        }

        // мина: видна обеим сторонам (граница известна всем). armed vs disarmed.
        const mine = game.mineAt(f, r);
        if (mine) {
          const mEl = document.createElement("div");
          mEl.className = "mine " + (mine.armed ? "armed" : "disarmed");
          mEl.innerHTML = `<span class="glyph mine">\uD83D\uDCA3</span>`;
          sq.appendChild(mEl);
        }

        sq.addEventListener("click", () => onSquareClick(f, r));
        boardEl.appendChild(sq);
      }
    }
  }

  // ================= Ввод ходов =================
  function onSquareClick(file, rank) {
    if (phase !== "playing") return;
    if (aiColor === game.turn) return; // ход ИИ

    // Онлайн: можно ходить только своей стороной и только в свой ход.
    if (online) {
      if (!myColor || game.turn !== myColor) { setStatus("Сейчас ход соперника", ""); return; }
      if (game.turn !== myColor) return;
    }

    const p = game.board[rank][file].piece;
    if (p && p.color === game.turn) {
      selectPiece(file, rank);
      return;
    }

    const target = legalTargets.find((t) => t.to.file === file && t.to.rank === rank);
    if (target && selected) {
      const mv = target.move;
      if (mv.flags === CM.F.PROMO) {
        pendingPromotion = { from: { file: selected.file, rank: selected.rank }, to: { file, rank }, move: mv };
        showPromotionPicker();
      } else {
        doMove(selected, { file, rank }, mv);
      }
      return;
    }

    clearSelection();
    renderBoard();
  }

  function selectPiece(file, rank) {
    const p = game.board[rank][file].piece;
    if (!p) return;
    selected = { file, rank };
    legalTargets = game.legalMovesFor(file, rank).map((m) => ({
      to: m.to,
      move: m,
      capture: m.flags === CM.F.CAPTURE || m.flags === CM.F.EP || !!game.pieceAt(m.to.file, m.to.rank),
    }));
    renderBoard();
    renderHint(p);
  }

  function clearSelection() {
    selected = null;
    legalTargets = [];
    actionBar.innerHTML = "";
  }

  // Подсказка для минёра/сапёра.
  function renderHint(piece) {
    actionBar.innerHTML = "";
    if (!piece) return;
    const hint = document.createElement("div");
    hint.className = "roleHint";
    if (piece.role === ROLES.MINER) {
      hint.textContent = "Минёр: сходите на свою мину, чтобы активировать её.";
    } else if (piece.role === ROLES.SAPPER) {
      hint.textContent = "Сапёр: наступив на чужую активированную мину, вы обезвредите её.";
    }
    if (hint.textContent) actionBar.appendChild(hint);
  }

  function showPromotionPicker() {
    const choices = [
      { t: CM.QUEEN, n: "Ферзь" },
      { t: CM.ROOK, n: "Ладья" },
      { t: CM.BISHOP, n: "Слон" },
      { t: CM.KNIGHT, n: "Конь" },
    ];
    let html = `<h3>Превращение пешки</h3><div class="sub">Выберите фигуру</div><div class="choiceGrid">`;
    for (const c of choices) {
      const glyph = GLYPH[game.turn][c.t];
      html += `<div class="pcell" data-t="${c.t}"><div class="glyph ${game.turn}">${glyph}</div><div class="pname">${c.n}</div></div>`;
    }
    html += `</div>`;
    choiceCard.innerHTML = html;
    choiceOverlay.classList.add("open");
    choiceCard.querySelectorAll(".pcell").forEach((el) => {
      el.addEventListener("click", () => {
        const t = el.getAttribute("data-t");
        choiceOverlay.classList.remove("open");
        const pp = pendingPromotion;
        pp.move.promotion = t;
        doMove(pp.from, pp.to, pp.move);
      });
    });
  }

  function doMove(from, to, mv) {
    pushSnapshot();
    const res = game.applyMove(from, to, mv.promotion || null);
    if (!res.ok) { setStatus("Некорректный ход", res.reason); renderBoard(); return; }
    clearSelection();
    afterMove();
    // Онлайн: гость отправляет ход хосту, хост рассылает состояние всем.
    if (netReady() && netRole === "guest") {
      sendMove(from, to, mv.promotion || null);
    } else if (netReady() && netRole === "host") {
      net.send({ t: MSG.STATE, state: game.toJSON() });
    }
  }

  function pushSnapshot() {
    snapshotStack.push(game.clone());
  }

  function afterMove() {
    refreshStatus();
    renderBoard();
    if (game.history.length) appendLog(game.history[game.history.length - 1]);
    if (game.status === "over") {
      phase = "over";
      refreshStatus();
      return;
    }
    maybeAIMove();
  }

  function maybeAIMove() {
    if (aiColor == null) return;
    if (phase !== "playing") return;
    if (game.turn !== aiColor) return;
    setTimeout(() => {
      const mv = window.ChessAI.chooseMove(game, aiColor);
      if (!mv) { afterMove(); return; }
      pushSnapshot();
      const res = game.applyMove(mv.from, mv.to, mv.move.promotion || null);
      if (res.ok) afterMove();
      else renderBoard();
    }, 300);
  }

  // ================= Undo =================
  function undo() {
    if (!snapshotStack.length) return;
    game = snapshotStack.pop();
    phase = game.status === "over" ? "over" : "playing";
    clearSelection();
    refreshLog();
    refreshStatus();
    renderBoard();
    maybeAIMove();
  }

  // ================= Онлайн-режим (P2P через PeerJS) =================
  const NetClass = window.ChessNet ? window.ChessNet.Net : null;
  const MSG = window.ChessNet ? window.ChessNet.MSG : null;
  let online = false;            // активен ли сетевой матч
  let mySetup = null;            // {color, minerId, sapperId, mineSquare:{file,rank}}

  function netReady() { return online && net && net.connected; }

  function renderNetPanel() {
    const box = document.getElementById("netControls");
    const st = document.getElementById("netStatus");
    if (!online) {
      const cfg = window.ChessNet && window.ChessNet.DEFAULT_CONFIG ? window.ChessNet.DEFAULT_CONFIG : { host: "localhost", port: 9000 };
      box.innerHTML = `
        <div class="row"><button class="primary" id="btnHost">Создать комнату</button></div>
        <div class="row">или введите код комнаты:
          <input type="text" id="joinRoom" placeholder="код" maxlength="40" />
          <button id="btnJoin">Подключиться</button>
        </div>
        <div class="hint small">Сигнальный сервер: <b>${cfg.host}:${cfg.port}${cfg.path || "/peerjs"}</b></div>`;
      document.getElementById("btnHost").addEventListener("click", () => startOnlineHost());
      document.getElementById("btnJoin").addEventListener("click", () => {
        const code = document.getElementById("joinRoom").value.trim();
        if (code) startOnlineGuest(code); else st.textContent = "Введите код комнаты";
      });
      return;
    }
    box.innerHTML = `
      <div class="row">Режим: <b>${netRole === "host" ? "хост (белые)" : "гость (чёрные)"}</b></div>
      ${netRole === "host" ? `<div class="row">Код комнаты:<br><span class="roomCode">${netPeerId}</span></div>` : ""}
      <div class="row"><button id="btnDisconnect">Отключиться</button></div>`;
    const bd = document.getElementById("btnDisconnect");
    if (bd) bd.addEventListener("click", () => { disconnect(); startSetup(); });
  }

  function setNetStatus(msg, cls) {
    const st = document.getElementById("netStatus");
    if (st) { st.textContent = msg; st.className = "hint " + (cls || ""); }
  }

  function startOnlineHost() {
    if (!NetClass) { setNetStatus("PeerJS не загружен", "netStatusErr"); return; }
    net = new NetClass();
    netRole = "host";
    online = true;
    myColor = WHITE;
    netPeerId = net.peerId;
    net.on("ready", (e) => { netPeerId = e.id; setNetStatus("Комната создана: " + e.id, "netStatusOk"); renderNetPanel(); });
    net.on("peer-connected", () => { setNetStatus("Соперник подключился", "netStatusOk"); startOnlineSetup(); });
    net.on("peer-left", () => { setNetStatus("Соперник отключился", "netStatusErr"); });
    net.on("error", (e) => { setNetStatus("Ошибка: " + (e.message || e.code), "netStatusErr"); });
    net.on("setup", (d) => handleGuestSetup(d));
    net.on("move", (d) => handleRemoteMove(d));
    net.on("undo", (d) => { /* хост применяет undo только по своей воле; в онлайн-режиме отмена отключена */ });
    net.on("hello", () => {});
    net.startHost();
    renderNetPanel();
  }

  function startOnlineGuest(code) {
    if (!NetClass) { setNetStatus("PeerJS не загружен", "netStatusErr"); return; }
    net = new NetClass();
    netRole = "guest";
    online = true;
    myColor = BLACK;
    netPeerId = code;
    net.on("connected", () => { setNetStatus("Подключено. Настраивайте чёрных.", "netStatusOk"); startOnlineSetup(); });
    net.on("error", (e) => { setNetStatus("Ошибка: " + (e.message || e.code), "netStatusErr"); });
    net.on("peer-left", () => { setNetStatus("Хост отключился", "netStatusErr"); });
    net.on("state", (d) => { applyRemoteState(d); });
    net.on("start", (d) => { applyRemoteState(d); });
    net.startGuest(code);
    renderNetPanel();
  }

  // Настройка только своей стороны в онлайн-режиме.
  function startOnlineSetup() {
    mySetup = { color: myColor, minerId: null, sapperId: null, mineSquare: null };
    phase = "setup";
    setStatus("Онлайн-подготовка", `${SIDE_NAME[myColor]} выбирают минёра`);
    // очистить доску для выбора без чужой стороны? Обе стороны видят стандартную доску.
    renderBoard();
    onlineSetupStage = "miner";
    onlineSetupPickMiner();
  }

  let onlineSetupStage = "miner";

  function onlineSetupPickMiner() {
    const side = myColor;
    showPicker({
      title: `${SIDE_NAME[side]} — выберите фигуру`,
      sub: "Кто будет минёром? Минёр активирует свою мину, дойдя до неё.",
      side: side,
      onPick: (id) => {
        mySetup.minerId = id;
        onlineSetupStage = "sapper";
        onlineSetupPickSapper();
      },
    });
  }

  function onlineSetupPickSapper() {
    const side = myColor;
    showPicker({
      title: `${SIDE_NAME[side]} — выберите фигуру`,
      sub: "Кто будет сапёром? Сапёр обезвреживает чужую активированную мину, встав на неё.",
      side: side,
      onPick: (id) => {
        mySetup.sapperId = id;
        onlineSetupStage = "mineSquare";
        onlineSetupPickMine();
      },
    });
  }

  function onlineSetupPickMine() {
    const side = myColor;
    showMineSquarePicker(side, (f, r) => {
      mySetup.mineSquare = { file: f, rank: r };
      choiceOverlay.classList.remove("open");
      if (netRole === "host") {
        // Уже готовы белые. Отправляем гостю сообщение, что пора настраивать чёрных.
        net.send({ t: MSG.SETUP, role: "request" });
        setStatus("Онлайн-подготовка", "Ожидаем настройку чёрных…");
      } else {
        net.send({ t: MSG.SETUP, color: myColor, minerId: mySetup.minerId, sapperId: mySetup.sapperId, mine: mySetup.mineSquare });
        setStatus("Онлайн-подготовка", "Настройка отправлена. Ждём хост…");
      }
    });
  }

  // Хост принимает настройку гостя (чёрные) и собирает партию.
  function handleGuestSetup(d) {
    if (netRole !== "host") return;
    guestSetup = d;
    // Собрать игру вручную на доске хоста.
    buildGameFromSetup();
    // Отправить итоговое состояние гостю.
    net.send({ t: MSG.START, state: game.toJSON(), colors: { white: WHITE, black: BLACK }, myColor: BLACK });
    beginPlay();
  }

  // Хост: построить партию на основе своей (белые) и гостевой (чёрные) настройки.
  function buildGameFromSetup() {
    game = new Game();
    // белые (хост)
    game.assignRole(WHITE, ROLES.MINER, mySetup.minerId);
    game.assignRole(WHITE, ROLES.SAPPER, mySetup.sapperId);
    game.placeMineSetup(WHITE, mySetup.mineSquare.file, mySetup.mineSquare.rank);
    // чёрные (гость)
    if (guestSetup) {
      game.assignRole(BLACK, ROLES.MINER, guestSetup.minerId);
      game.assignRole(BLACK, ROLES.SAPPER, guestSetup.sapperId);
      game.placeMineSetup(BLACK, guestSetup.mine.file, guestSetup.mine.rank);
    }
    phase = "setup";
  }

  // Гость применяет стартовое состояние от хоста.
  function applyRemoteState(d) {
    if (!d || !d.state) return;
    game = Game.fromJSON(d.state);
    if (game.status === "over") {
      phase = "over";
    } else {
      phase = "playing";
    }
    clearSelection();
    refreshLog();
    refreshStatus();
    renderBoard();
    if (myColor === game.turn) setStatus("Ваш ход", "");
  }

  // Гость шлёт ход хосту.
  function sendMove(from, to, promotion) {
    net.send({ t: MSG.MOVE, from: { file: from.file, rank: from.rank }, to: { file: to.file, rank: to.rank }, promotion: promotion || null });
  }

  // Хост получает ход гостя, применяет и рассылает состояние.
  function handleRemoteMove(d) {
    if (netRole !== "host") return;
    const from = { file: d.from.file, rank: d.from.rank };
    const to = { file: d.to.file, rank: d.to.rank };
    const res = game.applyMove(from, to, d.promotion || null);
    if (!res.ok) { setStatus("Ход отклонён", res.reason); return; }
    afterMove();
    net.send({ t: MSG.STATE, state: game.toJSON() });
  }

  // После локального хода (хост или гость) — синхронизируем.
  function syncAfterLocalMove() {
    if (!netReady()) return;
    if (netRole === "host") {
      net.send({ t: MSG.STATE, state: game.toJSON() });
    } else {
      // гость уже отправил ход через sendMove; состояние придёт от хоста
    }
  }

  function disconnect() {
    if (net) net.close();
    net = null;
    online = false;
    netRole = null;
    myColor = null;
    mySetup = null;
    guestSetup = null;
    renderNetPanel();
  }

  const btnMultiplayer = document.getElementById("btnMultiplayer");
  if (btnMultiplayer) btnMultiplayer.addEventListener("click", () => renderNetPanel());

  // ================= Инициализация =================
  btnNewGame.addEventListener("click", () => startSetup());
  btnUndo.addEventListener("click", undo);

  setupSideToggle();
  function setupSideToggle() {
    const box = document.getElementById("controls");
    const btnAI = document.createElement("button");
    btnAI.id = "btnAI";
    btnAI.textContent = "ИИ: выкл";
    btnAI.addEventListener("click", () => {
      aiColor = aiColor == null ? BLACK : null;
      btnAI.textContent = aiColor == null ? "ИИ: выкл" : "ИИ: чёрные";
      if (phase === "playing") maybeAIMove();
    });
    box.appendChild(btnAI);
  }

  startSetup();
})();