/* ==========================================================================
   ♟️ محرك الشطرنج (قواعد كاملة + ذكاء اصطناعي) — يشتغل بالسيرفر والمتصفح
   اللوح: مصفوفة 64 خانة، الخانة 0 = a8 والخانة 63 = h1 (نفس ترتيب العرض).
   القطع: 1 جندي، 2 حصان، 3 فيل، 4 قلعة، 5 وزير، 6 ملك (موجب = أبيض، سالب = أسود)
   ========================================================================== */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(); else root.Chess = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  const P = 1, N = 2, B = 3, R = 4, Q = 5, K = 6;
  const LETTERS = ['', 'P', 'N', 'B', 'R', 'Q', 'K'];
  const sqName = (i) => 'abcdefgh'[i & 7] + (8 - (i >> 3));
  const nameSq = (s) => ('abcdefgh'.indexOf(s[0])) + (8 - Number(s[1])) * 8;
  const KN = [[-2, -1], [-2, 1], [-1, -2], [-1, 2], [1, -2], [1, 2], [2, -1], [2, 1]];
  const KG = [[-1, -1], [-1, 0], [-1, 1], [0, -1], [0, 1], [1, -1], [1, 0], [1, 1]];
  const DG = [[-1, -1], [-1, 1], [1, -1], [1, 1]], ST = [[-1, 0], [1, 0], [0, -1], [0, 1]];

  function init() {
    const b = new Int8Array(64);
    const back = [R, N, B, Q, K, B, N, R];
    for (let i = 0; i < 8; i++) { b[i] = -back[i]; b[8 + i] = -P; b[48 + i] = P; b[56 + i] = back[i]; }
    return { b, turn: 1, cas: 15, ep: -1, half: 0, full: 1 };   // cas: 1=K 2=Q 4=k 8=q
  }
  function clone(s) { return { b: Int8Array.from(s.b), turn: s.turn, cas: s.cas, ep: s.ep, half: s.half, full: s.full }; }
  function fromFEN(fen) {
    const [pl, tn, ca, ep, hm, fm] = fen.trim().split(/\s+/); const b = new Int8Array(64); let i = 0;
    for (const ch of pl) { if (ch === '/') continue; if (/\d/.test(ch)) { i += Number(ch); continue; } const l = ch.toUpperCase(); const v = LETTERS.indexOf(l); b[i++] = ch === l ? v : -v; }
    let cas = 0; if (ca.includes('K')) cas |= 1; if (ca.includes('Q')) cas |= 2; if (ca.includes('k')) cas |= 4; if (ca.includes('q')) cas |= 8;
    return { b, turn: tn === 'w' ? 1 : -1, cas, ep: ep && ep !== '-' ? nameSq(ep) : -1, half: Number(hm) || 0, full: Number(fm) || 1 };
  }
  function toFEN(s) {
    let o = '';
    for (let r = 0; r < 8; r++) { let e = 0; for (let f = 0; f < 8; f++) { const v = s.b[r * 8 + f]; if (!v) { e++; continue; } if (e) { o += e; e = 0; } const l = LETTERS[Math.abs(v)]; o += v > 0 ? l : l.toLowerCase(); } if (e) o += e; if (r < 7) o += '/'; }
    return o + ' ' + (s.turn === 1 ? 'w' : 'b') + ' ' + (((s.cas & 1 ? 'K' : '') + (s.cas & 2 ? 'Q' : '') + (s.cas & 4 ? 'k' : '') + (s.cas & 8 ? 'q' : '')) || '-') + ' ' + (s.ep >= 0 ? sqName(s.ep) : '-') + ' ' + s.half + ' ' + s.full;
  }
  const key = (s) => toFEN(s).split(' ').slice(0, 4).join(' ');

  // هل الخانة sq مهاجمة من اللون by؟
  function attacked(b, sq, by) {
    const r = sq >> 3, f = sq & 7;
    // جنود
    const pr = r + (by === 1 ? 1 : -1);
    if (pr >= 0 && pr < 8) { for (const df of [-1, 1]) { const ff = f + df; if (ff >= 0 && ff < 8 && b[pr * 8 + ff] === by * P) return true; } }
    for (const [dr, df] of KN) { const rr = r + dr, ff = f + df; if (rr >= 0 && rr < 8 && ff >= 0 && ff < 8 && b[rr * 8 + ff] === by * N) return true; }
    for (const [dr, df] of KG) { const rr = r + dr, ff = f + df; if (rr >= 0 && rr < 8 && ff >= 0 && ff < 8 && b[rr * 8 + ff] === by * K) return true; }
    for (const [dr, df] of DG) { let rr = r + dr, ff = f + df; while (rr >= 0 && rr < 8 && ff >= 0 && ff < 8) { const v = b[rr * 8 + ff]; if (v) { if (v === by * B || v === by * Q) return true; break; } rr += dr; ff += df; } }
    for (const [dr, df] of ST) { let rr = r + dr, ff = f + df; while (rr >= 0 && rr < 8 && ff >= 0 && ff < 8) { const v = b[rr * 8 + ff]; if (v) { if (v === by * R || v === by * Q) return true; break; } rr += dr; ff += df; } }
    return false;
  }
  const kingSq = (b, c) => { for (let i = 0; i < 64; i++) if (b[i] === c * K) return i; return -1; };
  const inCheck = (s, c) => { c = c || s.turn; const k = kingSq(s.b, c); return k >= 0 && attacked(s.b, k, -c); };

  // حركات تقريبية (pseudo) بصيغة {f,t,p,x(ep),c(castle)}
  function pseudo(s, capsOnly) {
    const b = s.b, me = s.turn, out = [];
    for (let i = 0; i < 64; i++) {
      const v = b[i]; if (!v || (v > 0) !== (me > 0)) continue;
      const t = Math.abs(v), r = i >> 3, f = i & 7;
      if (t === P) {
        const dir = me === 1 ? -1 : 1, start = me === 1 ? 6 : 1, last = me === 1 ? 0 : 7;
        const r1 = r + dir;
        if (r1 >= 0 && r1 < 8) {
          const add = (to, extra) => { if ((to >> 3) === last) { for (const p of [Q, R, B, N]) out.push({ f: i, t: to, p }); } else out.push(Object.assign({ f: i, t: to, p: 0 }, extra)); };
          if (!b[r1 * 8 + f] && !capsOnly) { add(r1 * 8 + f); if (r === start && !b[(r + 2 * dir) * 8 + f]) out.push({ f: i, t: (r + 2 * dir) * 8 + f, p: 0 }); }
          else if (!b[r1 * 8 + f] && capsOnly && (r1 === last)) add(r1 * 8 + f);
          for (const df of [-1, 1]) { const ff = f + df; if (ff < 0 || ff > 7) continue; const to = r1 * 8 + ff; const tv = b[to];
            if (tv && (tv > 0) !== (me > 0)) add(to); else if (to === s.ep && !tv) out.push({ f: i, t: to, p: 0, x: 1 }); }
        }
      } else if (t === N || t === K) {
        for (const [dr, df] of (t === N ? KN : KG)) { const rr = r + dr, ff = f + df; if (rr < 0 || rr > 7 || ff < 0 || ff > 7) continue; const to = rr * 8 + ff, tv = b[to]; if (tv && (tv > 0) === (me > 0)) continue; if (capsOnly && !tv) continue; out.push({ f: i, t: to, p: 0 }); }
        if (t === K && !capsOnly) {
          const home = me === 1 ? 60 : 4;
          if (i === home && !attacked(b, home, -me)) {
            const ks = me === 1 ? 1 : 4, qs = me === 1 ? 2 : 8;
            if ((s.cas & ks) && !b[home + 1] && !b[home + 2] && b[home + 3] === me * R && !attacked(b, home + 1, -me) && !attacked(b, home + 2, -me)) out.push({ f: i, t: home + 2, p: 0, c: 1 });
            if ((s.cas & qs) && !b[home - 1] && !b[home - 2] && !b[home - 3] && b[home - 4] === me * R && !attacked(b, home - 1, -me) && !attacked(b, home - 2, -me)) out.push({ f: i, t: home - 2, p: 0, c: 2 });
          }
        }
      } else {
        const dirs = t === B ? DG : t === R ? ST : DG.concat(ST);
        for (const [dr, df] of dirs) { let rr = r + dr, ff = f + df; while (rr >= 0 && rr < 8 && ff >= 0 && ff < 8) { const to = rr * 8 + ff, tv = b[to]; if (tv) { if ((tv > 0) !== (me > 0)) out.push({ f: i, t: to, p: 0 }); break; } if (!capsOnly) out.push({ f: i, t: to, p: 0 }); rr += dr; ff += df; } }
      }
    }
    return out;
  }
  function make(s, m) {
    const n = clone(s), b = n.b, me = s.turn, v = b[m.f];
    const captured = b[m.t];
    b[m.t] = m.p ? me * m.p : v; b[m.f] = 0;
    if (m.x) b[m.t + (me === 1 ? 8 : -8)] = 0;
    if (m.c === 1) { b[m.t - 1] = b[m.t + 1]; b[m.t + 1] = 0; } else if (m.c === 2) { b[m.t + 1] = b[m.t - 2]; b[m.t - 2] = 0; }
    n.ep = (Math.abs(v) === P && Math.abs(m.t - m.f) === 16) ? (m.f + m.t) >> 1 : -1;
    if (Math.abs(v) === K) n.cas &= me === 1 ? ~3 : ~12;
    const rm = (sq) => { if (sq === 63) n.cas &= ~1; else if (sq === 56) n.cas &= ~2; else if (sq === 7) n.cas &= ~4; else if (sq === 0) n.cas &= ~8; };
    rm(m.f); rm(m.t);
    n.half = (Math.abs(v) === P || captured || m.x) ? 0 : s.half + 1;
    if (me === -1) n.full++;
    n.turn = -me; return n;
  }
  function legalMoves(s) {
    const out = [];
    for (const m of pseudo(s)) { const n = make(s, m); if (!inCheck(n, s.turn)) out.push(m); }
    return out;
  }
  function insufficient(b) {
    const minors = []; for (let i = 0; i < 64; i++) { const t = Math.abs(b[i]); if (!t || t === K) continue; if (t === P || t === R || t === Q) return false; minors.push([t, (i + (i >> 3)) & 1, b[i] > 0]); }
    if (minors.length <= 1) return true;
    if (minors.every(m => m[0] === B) && minors.every(m => m[1] === minors[0][1])) return true;
    return false;
  }
  // حالة الموقف: hist = قائمة مفاتيح المواقف السابقة (للتكرار)
  function status(s, hist, moves) {
    moves = moves || legalMoves(s); const chk = inCheck(s);
    if (!moves.length) return chk ? { over: true, result: 'checkmate', winner: -s.turn, check: true } : { over: true, result: 'stalemate', winner: 0 };
    if (insufficient(s.b)) return { over: true, result: 'insufficient', winner: 0 };
    if (s.half >= 100) return { over: true, result: 'fifty', winner: 0 };
    if (hist) { const k = key(s); let c = 0; for (const h of hist) if (h === k) c++; if (c >= 3) return { over: true, result: 'repetition', winner: 0 }; }
    return { over: false, check: chk };
  }
  function findMove(s, f, t, p) { return legalMoves(s).find(m => m.f === f && m.t === t && (m.p || 0) === (p || 0)) || null; }

  // كتابة الحركة (SAN مبسطة بالأرقام اللاتينية)
  function san(s, m, moves) {
    moves = moves || legalMoves(s);
    if (m.c === 1) return suffix('O-O'); if (m.c === 2) return suffix('O-O-O');
    const v = Math.abs(s.b[m.f]), cap = s.b[m.t] || m.x; let o = '';
    if (v === P) { if (cap) o += 'abcdefgh'[m.f & 7]; }
    else { o += LETTERS[v]; const amb = moves.filter(x => x.f !== m.f && x.t === m.t && Math.abs(s.b[x.f]) === v);
      if (amb.length) { const sameFile = amb.some(x => (x.f & 7) === (m.f & 7)), sameRank = amb.some(x => (x.f >> 3) === (m.f >> 3)); if (!sameFile) o += 'abcdefgh'[m.f & 7]; else if (!sameRank) o += 8 - (m.f >> 3); else o += sqName(m.f); } }
    if (cap) o += 'x'; o += sqName(m.t); if (m.p) o += '=' + LETTERS[m.p];
    return suffix(o);
    function suffix(x) { const n = make(s, m); if (inCheck(n)) x += legalMoves(n).length ? '+' : '#'; return x; }
  }

  // ===== الذكاء الاصطناعي =====
  const VAL = [0, 100, 320, 330, 500, 900, 0];
  const PST = {
    1: [0,0,0,0,0,0,0,0, 50,50,50,50,50,50,50,50, 10,10,20,30,30,20,10,10, 5,5,10,25,25,10,5,5, 0,0,0,20,20,0,0,0, 5,-5,-10,0,0,-10,-5,5, 5,10,10,-20,-20,10,10,5, 0,0,0,0,0,0,0,0],
    2: [-50,-40,-30,-30,-30,-30,-40,-50, -40,-20,0,0,0,0,-20,-40, -30,0,10,15,15,10,0,-30, -30,5,15,20,20,15,5,-30, -30,0,15,20,20,15,0,-30, -30,5,10,15,15,10,5,-30, -40,-20,0,5,5,0,-20,-40, -50,-40,-30,-30,-30,-30,-40,-50],
    3: [-20,-10,-10,-10,-10,-10,-10,-20, -10,0,0,0,0,0,0,-10, -10,0,5,10,10,5,0,-10, -10,5,5,10,10,5,5,-10, -10,0,10,10,10,10,0,-10, -10,10,10,10,10,10,10,-10, -10,5,0,0,0,0,5,-10, -20,-10,-10,-10,-10,-10,-10,-20],
    4: [0,0,0,0,0,0,0,0, 5,10,10,10,10,10,10,5, -5,0,0,0,0,0,0,-5, -5,0,0,0,0,0,0,-5, -5,0,0,0,0,0,0,-5, -5,0,0,0,0,0,0,-5, -5,0,0,0,0,0,0,-5, 0,0,0,5,5,0,0,0],
    5: [-20,-10,-10,-5,-5,-10,-10,-20, -10,0,0,0,0,0,0,-10, -10,0,5,5,5,5,0,-10, -5,0,5,5,5,5,0,-5, 0,0,5,5,5,5,0,-5, -10,5,5,5,5,5,0,-10, -10,0,5,0,0,0,0,-10, -20,-10,-10,-5,-5,-10,-10,-20],
    6: [-30,-40,-40,-50,-50,-40,-40,-30, -30,-40,-40,-50,-50,-40,-40,-30, -30,-40,-40,-50,-50,-40,-40,-30, -30,-40,-40,-50,-50,-40,-40,-30, -20,-30,-30,-40,-40,-30,-30,-20, -10,-20,-20,-20,-20,-20,-20,-10, 20,20,0,0,0,0,20,20, 20,30,10,0,0,10,30,20]
  };
  const KING_END = [-50,-40,-30,-20,-20,-30,-40,-50, -30,-20,-10,0,0,-10,-20,-30, -30,-10,20,30,30,20,-10,-30, -30,-10,30,40,40,30,-10,-30, -30,-10,30,40,40,30,-10,-30, -30,-10,20,30,30,20,-10,-30, -30,-30,0,0,0,0,-30,-30, -50,-30,-30,-30,-30,-30,-30,-50];
  function evaluate(s) {   // من وجهة نظر الأبيض
    const b = s.b; let sc = 0, mat = 0;
    for (let i = 0; i < 64; i++) { const v = b[i]; if (v) { const t = Math.abs(v); if (t !== K && t !== P) mat += VAL[t]; } }
    const endg = mat < 2600;
    for (let i = 0; i < 64; i++) {
      const v = b[i]; if (!v) continue; const t = Math.abs(v);
      const idx = v > 0 ? i : (7 - (i >> 3)) * 8 + (i & 7);
      const pst = (t === K && endg) ? KING_END[idx] : PST[t][idx];
      sc += (v > 0 ? 1 : -1) * (VAL[t] + pst);
    }
    return sc;
  }
  const ORDER = (s, m) => { const v = Math.abs(s.b[m.f]), c = Math.abs(s.b[m.t]) || (m.x ? 1 : 0); let o = 0; if (c) o += 10 * VAL[c] - v + 10000; if (m.p) o += VAL[m.p] + 9000; return o; };
  function search(s, opts) {
    opts = opts || {}; const maxDepth = opts.depth || 3, tl = opts.time || 1500, noise = opts.noise || 0, t0 = Date.now(); let nodes = 0, stop = false;
    const MATE = 100000;
    function quiesce(st, a, b, ply) {
      if ((++nodes & 1023) === 0 && Date.now() - t0 > tl) stop = true; if (stop) return 0;
      let stand = evaluate(st) * st.turn; if (stand >= b) return b; if (stand > a) a = stand;
      if (ply > 6) return stand;
      const ms = pseudo(st, true); ms.sort((x, y) => ORDER(st, y) - ORDER(st, x));
      for (const m of ms) { const n = make(st, m); if (inCheck(n, st.turn)) continue; const sc = -quiesce(n, -b, -a, ply + 1); if (stop) return 0; if (sc >= b) return b; if (sc > a) a = sc; }
      return a;
    }
    function ab(st, d, a, b, ply) {
      if ((++nodes & 1023) === 0 && Date.now() - t0 > tl) stop = true; if (stop) return 0;
      const chk = inCheck(st); if (chk) d++;
      if (d <= 0) return quiesce(st, a, b, 0);
      if (st.half >= 100) return 0;
      const ms = pseudo(st); ms.sort((x, y) => ORDER(st, y) - ORDER(st, x)); let any = false;
      for (const m of ms) { const n = make(st, m); if (inCheck(n, st.turn)) continue; any = true; const sc = -ab(n, d - 1, -b, -a, ply + 1); if (stop) return 0; if (sc >= b) return b; if (sc > a) a = sc; }
      if (!any) return chk ? -MATE + ply : 0;
      return a;
    }
    const root = legalMoves(s); if (!root.length) return null; if (root.length === 1) return root[0];
    let best = root[Math.floor(Math.random() * root.length)];
    root.sort((x, y) => ORDER(s, y) - ORDER(s, x));
    let scored = root.map(m => ({ m, sc: 0 }));
    for (let d = 1; d <= maxDepth; d++) {
      let a = -Infinity; const cur = [];
      for (const it of scored) {
        const n = make(s, it.m); const sc = -ab(n, d - 1, -Infinity, noise ? Infinity : -a, 1);
        if (stop) break; cur.push({ m: it.m, sc: sc + (noise ? (Math.random() - 0.5) * 2 * noise : 0) }); if (sc > a) a = sc;
      }
      if (stop) { if (cur.length === scored.length) { /* اكتمل */ } else break; }
      if (cur.length === scored.length) { cur.sort((x, y) => y.sc - x.sc); scored = cur; best = cur[0].m; if (Math.abs(cur[0].sc) > MATE / 2) break; }
      if (stop) break;
    }
    return best;
  }
  // مستويات الصعوبة
  const LEVELS = {
    1: { name: 'سهل', depth: 1, time: 300, noise: 220, blunder: 0.35 },
    2: { name: 'متوسط', depth: 2, time: 600, noise: 60, blunder: 0.08 },
    3: { name: 'صعب', depth: 3, time: 1500, noise: 12, blunder: 0 },
    4: { name: 'خبير', depth: 5, time: 2600, noise: 0, blunder: 0 }
  };
  function aiMove(s, level) {
    const L = LEVELS[level] || LEVELS[2], moves = legalMoves(s); if (!moves.length) return null;
    if (L.blunder && Math.random() < L.blunder) { const caps = moves.filter(m => s.b[m.t] || m.x); const pool = caps.length && Math.random() < 0.5 ? caps : moves; return pool[Math.floor(Math.random() * pool.length)]; }
    return search(s, { depth: L.depth, time: L.time, noise: L.noise });
  }

  // شرح القطع بالعربي
  const INFO = {
    1: { n: 'جندي', e: '♟', t: 'يمشي خطوة وحدة للأمام (وأول مرة بيقدر يمشي خطوتين). ياكل بالقطري للأمام خطوة، وأول ما يوصل آخر الرقعة بيتحوّل لقطعة ثانية (غالباً وزير).' },
    2: { n: 'حصان', e: '♞', t: 'بيمشي على شكل حرف L: خطوتين باتجاه وخطوة على الجنب. هو القطعة الوحيدة اللي بتقفز فوق القطع الثانية.' },
    3: { n: 'فيل', e: '♝', t: 'بيمشي بالقطري كام خانة ما بدك، بس ما بيقفز فوق القطع. بيضل دايماً على نفس لون المربعات.' },
    4: { n: 'قلعة', e: '♜', t: 'بتمشي مستقيم (أمام، ورا، يمين، شمال) كام خانة ما بدك، ما بتقفز فوق القطع. بتشارك الملك بالتبييت.' },
    5: { n: 'وزير', e: '♛', t: 'أقوى قطعة: بيمشي مستقيم وبالقطري كام خانة ما بدك، ما بيقفز فوق القطع.' },
    6: { n: 'ملك', e: '♚', t: 'بيمشي خطوة وحدة بأي اتجاه. لازم تحميه دايماً: إذا انحاصر ولا في مهرب بتخسر (كش مات). وممكن يعمل «تبييت» مع القلعة.' }
  };
  const SPECIAL = {
    ep: 'أخذ بالمرور: الجندي بياكل جندي الخصم اللي لسا نط خطوتين وصار جنبه.',
    castleK: 'تبييت قصير: الملك بيقفز خانتين نحو القلعة والقلعة بتصير جنبه (لازم ما يكونوا تحركوا، ولا الملك بكش، ولا الطريق مهاجم).',
    castleQ: 'تبييت طويل: الملك بيقفز خانتين نحو قلعة الوزير والقلعة بتصير جنبه (نفس شروط التبييت).',
    promo: 'ترقية: الجندي وصل آخر الرقعة، اختار القطعة اللي بدك إياها.'
  };

  return { init, clone, fromFEN, toFEN, key, attacked, inCheck, legalMoves, make, status, findMove, san, evaluate, search, aiMove, LEVELS, INFO, SPECIAL, sqName, nameSq, P, N, B, R, Q, K };
});
