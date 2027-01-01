/* ==========================================================================
   🎮 الألعاب المتنوعة: شطرنج + إكس أو (سيرفر)
   - ضد الكمبيوتر (بمستويات) أو ضد لاعب من الروم (بالدعوة)
   - باقي اللاعبين بيقدروا يشاهدوا أي لعبة شغالة
   - شات خاص بين اللاعبين الاثنين فقط: ما بيوصل لأي مشاهد (حتى بالمراسلة ما بيتبعت لغيرهم)
   - الذكاء الاصطناعي للشطرنج بيشتغل بخيط منفصل (worker) عشان ما يعلّق اللعبة الأساسية
   الاستعمال بـ server.js: const createGamesHub = require('./games-server');
   ========================================================================== */
const path = require('path');
const crypto = require('crypto');
const Chess = require('./chess-engine.js');

const ENGINE_PATH = path.join(__dirname, 'chess-engine.js');
const MAX_GAMES = 60, INVITE_TTL = 90 * 1000, OVER_KEEP = 10 * 60 * 1000, IDLE_KEEP = 30 * 60 * 1000, CLAIM_AFTER = 120 * 1000, CHAT_KEEP = 60;
const LINES = [[0, 1, 2], [3, 4, 5], [6, 7, 8], [0, 3, 6], [1, 4, 7], [2, 5, 8], [0, 4, 8], [2, 4, 6]];

function createGamesHub({ io, players, effMuted, effFrozen, cleanText }) {
  const games = new Map();               // id -> game
  const sidTk = new Map();               // socket -> tokenHash (لأن اللاعب بينحذف من players قبل onLeave)
  const lobby = new Set();               // sockets اللي فاتحين لوحة الألعاب
  const clean = cleanText || ((s, n) => String(s == null ? '' : s).replace(/[<>]/g, '').trim().substring(0, n));
  const uid = () => crypto.randomBytes(5).toString('hex');
  const now = () => Date.now();

  // ---------- خيط الذكاء الاصطناعي ----------
  let worker = null, wSeq = 0; const wWait = new Map();
  function startWorker() {
    try {
      const { Worker } = require('worker_threads');
      worker = new Worker(`const {parentPort}=require('worker_threads');const C=require(${JSON.stringify(ENGINE_PATH)});parentPort.on('message',(q)=>{let m=null;try{const s=C.fromFEN(q.fen);m=C.aiMove(s,q.level);}catch(e){}parentPort.postMessage({id:q.id,m:m?{f:m.f,t:m.t,p:m.p||0}:null});});`, { eval: true });
      worker.on('message', (r) => { const cb = wWait.get(r.id); if (cb) { wWait.delete(r.id); cb(r.m); } });
      worker.on('error', () => { worker = null; wWait.forEach(cb => cb(undefined)); wWait.clear(); });
      worker.on('exit', () => { worker = null; });
      worker.unref && worker.unref();
    } catch (e) { worker = null; }
  }
  function aiThink(fen, level, cb) {
    if (!worker) startWorker();
    if (worker) {
      const id = ++wSeq; wWait.set(id, (m) => { if (m === undefined) syncThink(); else cb(m); });
      const t = setTimeout(() => { if (wWait.has(id)) { wWait.delete(id); syncThink(); } }, 15000);
      worker.postMessage({ id, fen, level }); return;
    }
    syncThink();
    function syncThink() { try { const m = Chess.aiMove(Chess.fromFEN(fen), Math.min(level, 3)); cb(m ? { f: m.f, t: m.t, p: m.p || 0 } : null); } catch (e) { cb(null); } }
  }

  // ---------- أدوات ----------
  const socketsOf = (tk) => { const r = []; players.forEach(p => { if (p.tokenHash === tk) r.push(p.id); }); return r; };
  const online = (tk) => !!tk && socketsOf(tk).length > 0;
  const pl = (sid) => players.get(sid);
  const emitTk = (tk, ev, data) => socketsOf(tk).forEach(sid => io.to(sid).emit(ev, data));
  const isPlayerTk = (g, tk) => g.seats.some(s => s && !s.ai && s.tk === tk);
  const seatOf = (g, tk) => g.seats.findIndex(s => s && !s.ai && s.tk === tk);   // 0 أو 1 أو -1
  const humans = (g) => g.seats.filter(s => s && !s.ai);

  function newChess(g) {
    g.cs = Chess.init(); g.hist = [Chess.key(g.cs)]; g.moves = []; g.last = null; g.over = null; g.drawOffer = null;
  }
  function newXO(g) { g.board = Array(9).fill(''); g.turnX = true; g.last = -1; g.over = null; g.line = null; g.moves = []; g.drawOffer = null; }

  // مقعد 0 = الأبيض / X ، مقعد 1 = الأسود / O
  function mkGame(type, mode, a, b, extra) {
    const g = Object.assign({ id: uid(), type, mode, seats: [a, b], status: 'live', created: now(), updated: now(), views: new Set(), chat: [], rematch: [false, false], absent: [0, 0] }, extra || {});
    if (type === 'chess') newChess(g); else newXO(g);
    games.set(g.id, g); return g;
  }
  const seat = (p) => ({ tk: p.tokenHash, name: p.name });
  const AI_SEAT = (type, level) => ({ ai: true, name: type === 'chess' ? 'الكمبيوتر ♟' : 'الكمبيوتر', level });

  function pub(g) {
    const s = (x, i) => x ? { n: x.name, ai: !!x.ai, on: x.ai ? true : online(x.tk) } : null;
    const o = { id: g.id, type: g.type, mode: g.mode, level: g.level || 0, status: g.status, over: g.over, a: s(g.seats[0]), b: s(g.seats[1]), viewers: g.views.size, drawOffer: g.drawOffer, rematch: g.rematch, thinking: !!g.thinking, moves: g.moves, last: g.last, created: g.created };
    if (g.type === 'chess') { o.fen = Chess.toFEN(g.cs); o.turn = g.cs.turn === 1 ? 0 : 1; o.check = !g.over && Chess.inCheck(g.cs); }
    else { o.board = g.board; o.turn = g.turnX ? 0 : 1; o.line = g.line; }
    return o;
  }
  function sendState(g, only) {
    const base = pub(g);
    (only ? [only] : [...g.views]).forEach(sid => {
      const p = pl(sid); if (!p) { g.views.delete(sid); return; }
      const me = seatOf(g, p.tokenHash);
      const d = Object.assign({}, base, { me });
      if (me >= 0 && g.mode === 'pvp') d.chat = g.chat;        // الشات بيوصل للاعبين بس
      io.to(sid).emit('games:state', d);
    });
  }
  const titleOf = (g) => {
    const nm = (x) => x ? x.name : '...';
    const t = g.type === 'chess' ? '♟️ شطرنج' : '❌⭕ إكس أو';
    if (g.mode === 'ai') return `${t}: ${nm(g.seats[0].ai ? g.seats[1] : g.seats[0])} ضد الكمبيوتر` + (g.type === 'chess' ? ` (${Chess.LEVELS[g.level].name})` : '');
    return `${t}: ${nm(g.seats[0])} ضد ${nm(g.seats[1])}`;
  };
  function liveList() {
    const out = [];
    games.forEach(g => { if (g.status === 'wait') return; out.push({ id: g.id, type: g.type, mode: g.mode, title: titleOf(g), over: !!g.over, viewers: g.views.size, level: g.level || 0, moves: g.moves.length }); });
    return out.sort((a, b) => (a.over - b.over) || (b.viewers - a.viewers)).slice(0, 40);
  }
  function pushLobby() { const l = liveList(); lobby.forEach(sid => io.to(sid).emit('games:live', l)); }
  function minesFor(tk) {
    const mine = []; games.forEach(g => { if (g.status === 'wait' && g.seats[1] && g.seats[1].tk === tk) return; if (isPlayerTk(g, tk) && g.status !== 'wait') mine.push({ id: g.id, type: g.type, mode: g.mode, over: !!g.over, title: titleOf(g) }); });
    const inv = []; games.forEach(g => { if (g.status === 'wait' && g.seats[1] && g.seats[1].tk === tk) inv.push({ id: g.id, type: g.type, from: g.seats[0].name, exp: g.exp }); });
    return { mine, inv };
  }
  function pushMine(tk) { emitTk(tk, 'games:mine', minesFor(tk)); }
  const err = (sid, id, message) => io.to(sid).emit('games:error', { id: id || null, message });
  function activeOf(tk) { for (const g of games.values()) if (isPlayerTk(g, tk) && !g.over && g.status !== 'wait') return g; return null; }
  function drop(g) { g.views.forEach(sid => io.to(sid).emit('games:gone', { id: g.id })); games.delete(g.id); humans(g).forEach(s => pushMine(s.tk)); pushLobby(); }

  // ---------- نهاية اللعبة ----------
  function finish(g, over) { g.over = over; g.thinking = false; g.drawOffer = null; g.finished = now(); sendState(g); pushLobby(); humans(g).forEach(s => pushMine(s.tk)); }
  function checkChessEnd(g) {
    const st = Chess.status(g.cs, g.hist);
    if (st.over) finish(g, { result: st.result, winner: st.winner === 1 ? 0 : st.winner === -1 ? 1 : -1 });
    return st.over;
  }

  // ---------- دور الكمبيوتر ----------
  function maybeAI(g) {
    if (g.over || g.status !== 'live') return;
    const turnSeat = g.type === 'chess' ? (g.cs.turn === 1 ? 0 : 1) : (g.turnX ? 0 : 1);
    const s = g.seats[turnSeat]; if (!s || !s.ai) return;
    g.thinking = true; sendState(g);
    const delay = 450 + Math.random() * 500, ver = g.moves.length;
    setTimeout(() => {
      if (!games.has(g.id) || g.over || g.moves.length !== ver) { g.thinking = false; return; }
      if (g.type === 'chess') {
        aiThink(Chess.toFEN(g.cs), g.level, (m) => {
          if (!games.has(g.id) || g.over || g.moves.length !== ver) { g.thinking = false; return; }
          const mv = m && Chess.findMove(g.cs, m.f, m.t, m.p); g.thinking = false;
          if (!mv) { const all = Chess.legalMoves(g.cs); if (!all.length) { checkChessEnd(g); return; } applyChess(g, all[0]); } else applyChess(g, mv);
        });
      } else { const i = xoAI(g); g.thinking = false; applyXO(g, i); }
    }, delay);
  }
  function applyChess(g, mv) {
    const sanTxt = Chess.san(g.cs, mv);
    g.cs = Chess.make(g.cs, mv); g.hist.push(Chess.key(g.cs)); g.moves.push(sanTxt); g.last = { f: mv.f, t: mv.t }; g.updated = now(); g.drawOffer = null;
    if (checkChessEnd(g)) return;
    sendState(g); maybeAI(g);
  }
  function xoWinner(b) { for (const l of LINES) { if (b[l[0]] && b[l[0]] === b[l[1]] && b[l[0]] === b[l[2]]) return { w: b[l[0]], line: l }; } return null; }
  function applyXO(g, i) {
    const mark = g.turnX ? 'X' : 'O'; g.board[i] = mark; g.moves.push(mark + (i + 1)); g.last = i; g.updated = now(); g.drawOffer = null;
    const w = xoWinner(g.board);
    if (w) { g.line = w.line; finish(g, { result: 'line', winner: w.w === 'X' ? 0 : 1 }); return; }
    if (g.board.every(x => x)) { finish(g, { result: 'full', winner: -1 }); return; }
    g.turnX = !g.turnX; sendState(g); maybeAI(g);
  }
  function xoAI(g) {
    const b = g.board, me = g.turnX ? 'X' : 'O', op = me === 'X' ? 'O' : 'X', empty = []; b.forEach((v, i) => { if (!v) empty.push(i); });
    const lvl = g.level || 2, rnd = () => empty[Math.floor(Math.random() * empty.length)];
    const win = (mk) => { for (const i of empty) { b[i] = mk; const w = xoWinner(b); b[i] = ''; if (w) return i; } return -1; };
    if (lvl === 1) return rnd();
    if (lvl === 2) { let i = win(me); if (i >= 0) return i; i = win(op); if (i >= 0 && Math.random() < 0.8) return i; return rnd(); }
    // مستوى صعب: minimax كامل (ما بينهزم)
    const mm = (board, turn, depth) => { const w = xoWinner(board); if (w) return w.w === me ? 10 - depth : depth - 10; if (board.every(x => x)) return 0;
      let best = turn === me ? -99 : 99; for (let i = 0; i < 9; i++) { if (board[i]) continue; board[i] = turn; const sc = mm(board, turn === 'X' ? 'O' : 'X', depth + 1); board[i] = ''; best = turn === me ? Math.max(best, sc) : Math.min(best, sc); } return best; };
    let bestSc = -99, picks = [];
    for (const i of empty) { b[i] = me; const sc = mm(b, op, 1); b[i] = ''; if (sc > bestSc) { bestSc = sc; picks = [i]; } else if (sc === bestSc) picks.push(i); }
    return picks[Math.floor(Math.random() * picks.length)];
  }

  // ---------- المقابس ----------
  function attachSocket(socket) {
    const me = () => pl(socket.id);
    const gameOf = (id) => { const g = games.get(String(id || '')); return g || null; };
    const cb = (f, r) => { if (typeof f === 'function') f(r); };

    // لوحة الألعاب: قائمة الألعاب الشغالة
    socket.on('games:live_request', (_d, f) => { lobby.add(socket.id); const p = me(); cb(f, { live: liveList(), ...(p ? minesFor(p.tokenHash) : { mine: [], inv: [] }) }); });
    socket.on('games:lobby_leave', () => { lobby.delete(socket.id); });

    function createCommon(d, f) {
      const p = me(); if (!p) { cb(f, { ok: false }); return null; }
      if (effFrozen && effFrozen(p)) { err(socket.id, null, 'أنت مجمّد حالياً.'); cb(f, { ok: false }); return null; }
      const type = d && d.type === 'xo' ? 'xo' : 'chess';
      if (games.size >= MAX_GAMES) { err(socket.id, null, 'عدد الألعاب المفتوحة وصل للحد، جرّب بعد شوي.'); cb(f, { ok: false }); return null; }
      const act = activeOf(p.tokenHash);
      if (act) { if (act.mode === 'ai') drop(act); else { err(socket.id, act.id, 'عندك لعبة شغالة مع لاعب، خلّصها أو استسلم أول.'); cb(f, { ok: false, id: act.id }); return null; } }
      return { p, type };
    }
    socket.on('games:create_ai', (d, f) => {
      const c = createCommon(d, f); if (!c) return;
      const level = Math.max(1, Math.min(c.type === 'chess' ? 4 : 3, Math.floor(Number(d && d.level)) || 2));
      let col = d && d.color; if (col !== 'w' && col !== 'b') col = Math.random() < 0.5 ? 'w' : 'b';
      const ai = AI_SEAT(c.type, level), mine = seat(c.p);
      const g = mkGame(c.type, 'ai', col === 'w' ? mine : ai, col === 'w' ? ai : mine, { level });
      g.views.add(socket.id); socket.join && socket.join('g:' + g.id);
      sendState(g); pushLobby(); pushMine(c.p.tokenHash); cb(f, { ok: true, id: g.id });
      maybeAI(g);
    });
    socket.on('games:invite', (d, f) => {
      const c = createCommon(d, f); if (!c) return;
      const target = d && pl(String(d.to || '')); if (!target || target.id === socket.id || target.tokenHash === c.p.tokenHash) { err(socket.id, null, 'اللاعب مش موجود.'); return cb(f, { ok: false }); }
      if (activeOf(target.tokenHash)) { err(socket.id, null, `${target.name} بلعب لعبة هلق، جرّب بعد شوي.`); return cb(f, { ok: false }); }
      for (const o of games.values()) if (o.status === 'wait' && o.seats[0].tk === c.p.tokenHash) drop(o);
      let col = d && d.color; if (col !== 'w' && col !== 'b') col = Math.random() < 0.5 ? 'w' : 'b';
      const a = seat(c.p), b = seat(target);
      const g = mkGame(c.type, 'pvp', col === 'w' ? a : b, col === 'w' ? b : a, { status: 'wait', exp: now() + INVITE_TTL });
      g.seats = [a, b];            // المقعد 0 = صاحب الدعوة (بنبدّل الألوان عند القبول)
      g.hostWhite = col === 'w';
      g.views.add(socket.id);
      emitTk(target.tokenHash, 'games:invited', { id: g.id, type: c.type, from: c.p.name, exp: g.exp });
      pushMine(target.tokenHash); sendState(g);
      setTimeout(() => { const x = games.get(g.id); if (x && x.status === 'wait') { emitTk(x.seats[0].tk, 'games:error', { id: x.id, message: `${x.seats[1].name} ما رد على الدعوة.` }); drop(x); } }, INVITE_TTL + 500);
      cb(f, { ok: true, id: g.id });
    });
    socket.on('games:accept', (d, f) => {
      const p = me(), g = p && gameOf(d && d.id); if (!g || g.status !== 'wait' || !g.seats[1] || g.seats[1].tk !== p.tokenHash) return cb(f, { ok: false });
      if (activeOf(p.tokenHash)) { err(socket.id, null, 'عندك لعبة شغالة، خلّصها أول.'); return cb(f, { ok: false }); }
      const [host, guest] = g.seats; g.seats = g.hostWhite ? [host, guest] : [guest, host];
      g.status = 'live'; g.updated = now(); delete g.exp; g.views.add(socket.id);
      sendState(g); pushLobby(); pushMine(host.tk); pushMine(guest.tk); cb(f, { ok: true, id: g.id });
    });
    socket.on('games:decline', (d) => {
      const p = me(), g = p && gameOf(d && d.id); if (!g || g.status !== 'wait' || !g.seats[1] || g.seats[1].tk !== p.tokenHash) return;
      emitTk(g.seats[0].tk, 'games:error', { id: g.id, message: `${p.name} رفض الدعوة.` }); drop(g);
    });
    socket.on('games:cancel', (d) => {      // صاحب الدعوة بيلغيها
      const p = me(), g = p && gameOf(d && d.id); if (!g || g.status !== 'wait' || g.seats[0].tk !== p.tokenHash) return;
      drop(g);
    });

    socket.on('games:open', (d, f) => {
      const p = me(), g = p && gameOf(d && d.id); if (!g) { cb(f, { ok: false }); return err(socket.id, d && d.id, 'اللعبة انتهت أو انحذفت.'); }
      if (g.status === 'wait' && seatOf(g, p.tokenHash) < 0) return cb(f, { ok: false });
      g.views.add(socket.id); sendState(g); pushLobby(); cb(f, { ok: true });
    });
    socket.on('games:close', (d) => {
      const g = gameOf(d && d.id); if (!g) return; g.views.delete(socket.id);
      sendState(g); pushLobby();
    });

    socket.on('games:move', (d) => {
      const p = me(), g = p && gameOf(d && d.id); if (!g || g.status !== 'live' || g.over || g.type !== 'chess') return;
      const sIdx = seatOf(g, p.tokenHash); if (sIdx < 0) return;
      if ((g.cs.turn === 1 ? 0 : 1) !== sIdx) return;
      const f = Number(d.f), t = Number(d.t), pr = Number(d.p) || 0;
      if (!(f >= 0 && f < 64 && t >= 0 && t < 64)) return;
      const mv = Chess.findMove(g.cs, f, t, pr); if (!mv) { err(socket.id, g.id, 'حركة غير قانونية.'); sendState(g, socket.id); return; }
      applyChess(g, mv);
    });
    socket.on('games:xo_move', (d) => {
      const p = me(), g = p && gameOf(d && d.id); if (!g || g.status !== 'live' || g.over || g.type !== 'xo') return;
      const sIdx = seatOf(g, p.tokenHash); if (sIdx < 0 || (g.turnX ? 0 : 1) !== sIdx) return;
      const i = Math.floor(Number(d.i)); if (!(i >= 0 && i < 9) || g.board[i]) return;
      applyXO(g, i);
    });
    socket.on('games:resign', (d) => {
      const p = me(), g = p && gameOf(d && d.id); if (!g || g.status !== 'live' || g.over) return;
      const sIdx = seatOf(g, p.tokenHash); if (sIdx < 0) return;
      finish(g, { result: 'resign', winner: 1 - sIdx });
    });
    socket.on('games:draw', (d) => {
      const p = me(), g = p && gameOf(d && d.id); if (!g || g.status !== 'live' || g.over || g.mode !== 'pvp') return;
      const sIdx = seatOf(g, p.tokenHash); if (sIdx < 0) return;
      const act = d.act;
      if (act === 'offer' && g.drawOffer == null) { g.drawOffer = sIdx; sendState(g); }
      else if (act === 'accept' && g.drawOffer === 1 - sIdx) finish(g, { result: 'agreed', winner: -1 });
      else if (act === 'decline' && g.drawOffer === 1 - sIdx) { g.drawOffer = null; sendState(g); }
      else if (act === 'cancel' && g.drawOffer === sIdx) { g.drawOffer = null; sendState(g); }
    });
    socket.on('games:claim', (d) => {      // الخصم طلع وما رجع
      const p = me(), g = p && gameOf(d && d.id); if (!g || g.status !== 'live' || g.over || g.mode !== 'pvp') return;
      const sIdx = seatOf(g, p.tokenHash); if (sIdx < 0) return;
      const o = g.seats[1 - sIdx]; if (!o || online(o.tk)) return err(socket.id, g.id, 'الخصم متصل.');
      if (now() - (g.absent[1 - sIdx] || 0) < CLAIM_AFTER) return err(socket.id, g.id, 'استنى شوي، الخصم لسا ممكن يرجع.');
      finish(g, { result: 'left', winner: sIdx });
    });
    socket.on('games:rematch', (d) => {
      const p = me(), g = p && gameOf(d && d.id); if (!g || !g.over) return;
      const sIdx = seatOf(g, p.tokenHash); if (sIdx < 0) return;
      g.rematch[sIdx] = true;
      const other = g.seats[1 - sIdx];
      if (g.mode === 'ai' || (other && other.ai) || g.rematch[0] && g.rematch[1]) {
        g.seats = [g.seats[1], g.seats[0]]; g.rematch = [false, false]; g.status = 'live'; g.moves = []; g.updated = now(); g.chat = g.chat;
        if (g.type === 'chess') newChess(g); else newXO(g);
        sendState(g); pushLobby(); maybeAI(g);
      } else sendState(g);
    });
    socket.on('games:end', (d) => {        // إنهاء/حذف لعبة (ضد الكمبيوتر أو منتهية) من صاحبها
      const p = me(), g = p && gameOf(d && d.id); if (!g || seatOf(g, p.tokenHash) < 0) return;
      if (g.mode === 'pvp' && !g.over) return;
      if (g.mode === 'pvp') { g.views.delete(socket.id); sendState(g); pushLobby(); return; }
      drop(g);
    });
    socket.on('games:chat', (d, f) => {
      const p = me(), g = p && gameOf(d && d.id); if (!g || g.mode !== 'pvp' || g.status === 'wait') return cb(f, { ok: false });
      const sIdx = seatOf(g, p.tokenHash); if (sIdx < 0) return cb(f, { ok: false });          // المشاهد ما بيكتب ولا بيستلم
      if ((effMuted && effMuted(p)) || (effFrozen && effFrozen(p))) { err(socket.id, g.id, 'ما بتقدر تكتب هلق.'); return cb(f, { ok: false }); }
      const text = clean(d && d.text, 200); if (!text) return cb(f, { ok: false });
      const k = '_cl' + sIdx; if (now() - (g[k] || 0) < 600) return cb(f, { ok: false }); g[k] = now();
      const m = { s: sIdx, n: p.name, t: text, ts: now() }; g.chat.push(m); if (g.chat.length > CHAT_KEEP) g.chat.shift();
      humans(g).forEach(s => emitTk(s.tk, 'games:chat', { id: g.id, m }));          // للاعبين الاثنين بس
      cb(f, { ok: true });
    });
  }

  function onJoin(socket, player) { sidTk.set(socket.id, player.tokenHash); pushMine(player.tokenHash); humans2(player.tokenHash).forEach(g => { g.absent[seatOf(g, player.tokenHash)] = 0; sendState(g); }); }
  const humans2 = (tk) => { const r = []; games.forEach(g => { if (isPlayerTk(g, tk) && g.status !== 'wait') r.push(g); }); return r; };
  function onLeave(sid, silent) {
    lobby.delete(sid);
    const tk = sidTk.get(sid); sidTk.delete(sid);
    games.forEach(g => {
      if (g.views.delete(sid)) { /* شاهد */ }
      if (tk && isPlayerTk(g, tk) && !online(tk)) { g.absent[seatOf(g, tk)] = now(); }
      if (tk && g.status === 'wait' && isPlayerTk(g, tk) && !online(tk)) { drop(g); return; }
      sendState(g);
    });
    pushLobby();
  }
  // تنظيف دوري
  const sweep = setInterval(() => {
    const t = now();
    games.forEach(g => {
      if (g.over && t - (g.finished || g.updated) > OVER_KEEP && g.views.size === 0) drop(g);
      else if (!g.over && t - g.updated > IDLE_KEEP && !humans(g).some(s => online(s.tk))) drop(g);
      else if (g.mode === 'ai' && !g.over && !g.seats.some(s => s && !s.ai && online(s.tk)) && t - g.updated > 10 * 60 * 1000) drop(g);
    });
  }, 60 * 1000); sweep.unref && sweep.unref();

  return { attachSocket, onJoin, onLeave };
}
createGamesHub.enginePath = ENGINE_PATH;
module.exports = createGamesHub;
