// Lichess Coach: Lichess oyunlarını tarayıcıda Stockfish ile analiz eder, hatalardan alıştırma çıkarır.
// Sunucu yok: oyunlar Lichess API'sinden çekilir, motor tarayıcıda çalışır, ilerleme localStorage'da tutulur.
{
  // ================= helpers =================
  const $ = (id) => document.getElementById(id);
  const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'}[c]));
  const FIG = {K: '♔', Q: '♕', R: '♖', B: '♗', N: '♘'};
  const fig = (s) => String(s).replace(/\b([KQRBN])([a-h]?[1-8]?x?[a-h][1-8])/g, (m, p, r) => FIG[p] + r).replace(/=([QRBN])/g, (m, p) => '=' + FIG[p]);
  const escf = (s) => fig(esc(s));
  const fmt = (v) => v == null ? '—' : Math.abs(v) >= 99 ? (v > 0 ? 'mat' : 'mat oluyorsun') : (v > 0 ? '+' : v < 0 ? '−' : '') + Math.abs(v).toFixed(1).replace('.', ',');
  const pct = (x) => '%' + (Math.round(x * 10) / 10).toString().replace('.', ',');
  const winp = (cp) => 50 + 50 * (2 / (1 + Math.exp(-0.00368208 * Math.max(-1500, Math.min(1500, cp)))) - 1);
  const FILES = 'abcdefgh';
  const PIECE = {p: 'pawn', n: 'knight', b: 'bishop', r: 'rook', q: 'queen', k: 'king'};
  const NAME = {p: 'piyon', n: 'at', b: 'fil', r: 'kale', q: 'vezir', k: 'şah'};
  const ACC = {p: 'piyonu', n: 'atı', b: 'fili', r: 'kaleyi', q: 'veziri', k: 'şahı'};
  const DAT = {p: 'piyona', n: 'ata', b: 'file', r: 'kaleye', q: 'vezire', k: 'şaha'};
  const VAL = {p: 1, n: 3, b: 3, r: 5, q: 9, k: 0};
  const LOC = {1: "'deki", 2: "'deki", 3: "'teki", 4: "'teki", 5: "'teki", 6: "'daki", 7: "'deki", 8: "'deki"};
  const at = (sq) => sq + LOC[sq[1]];
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const reduce = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  const DELAY = reduce ? 150 : 600;
  const show = (id) => { ['start', 'work', 'report', 'train'].forEach((k) => { $(k).hidden = k !== id; }); window.scrollTo(0, 0); };

  // ================= storage: everything stays in this browser =================
  const LS = {get(k, d) { try { const v = localStorage.getItem(k); return v ? JSON.parse(v) : d; } catch (e) { return d; } },
    set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); return true; } catch (e) { return false; } }};
  const playerKey = (name) => name.toLowerCase().replace(/[^a-z0-9_-]/g, '');
  function saveResult(res) {
    LS.set('res-' + playerKey(res.player), res);
    const idx = LS.get('players', {}); idx[playerKey(res.player)] = {name: res.player, at: res.at, games: res.stats.games}; LS.set('players', idx);
  }
  const listPlayers = () => LS.get('players', {});
  const loadResult = (key) => LS.get('res-' + key, null);
  // spaced-repetition progress per exercise
  let prog = {}, progKey = '';
  function loadProgress(player) { progKey = 'prog-' + playerKey(player); prog = LS.get(progKey, {}); }
  const DAY = 864e5, BOX = [0, 1, 3, 7, 16, 35];
  function record(id, outcome) {
    const p = Object.assign({box: 0, wrong: 0, seen: 0}, prog[id]); const now = Date.now(); p.seen++; p.at = now;
    if (outcome === 'clean') { p.box = Math.min(5, p.box + 1); p.due = now + BOX[p.box] * DAY; }
    else if (outcome === 'helped') { p.box = Math.max(1, p.box); p.due = now + DAY; }
    else if (outcome === 'won') { p.won = true; p.box = Math.max(1, p.box); p.due = now + 7 * DAY; }
    else { p.wrong++; p.box = 0; p.due = now + DAY / 2; }
    prog[id] = p; LS.set(progKey, prog);
  }
  const solved = (id) => !!prog[id] && prog[id].box >= 1;
  const due = (id) => !!prog[id] && prog[id].due <= Date.now();
  const hard = (id) => !!prog[id] && prog[id].wrong > 0 && prog[id].box < 3;

  // ================= engines =================
  // Stockfish 10 (WASM) from the npm CDN. A worker cannot be started from another origin,
  // so a tiny same-origin blob worker imports the script; the hash tells it where the .wasm is.
  const SF = 'https://cdn.jsdelivr.net/npm/stockfish@10.0.2/src/';
  function makeWorker(kind) {
    const file = kind === 'asm' ? 'stockfish.asm.js' : 'stockfish.js';
    const blob = new Blob([`importScripts(${JSON.stringify(SF + file)});`], {type: 'application/javascript'});
    return new Worker(URL.createObjectURL(blob) + (kind === 'asm' ? '' : '#' + SF + 'stockfish.wasm'));
  }
  class Engine {
    constructor(kind) {
      this.ready = new Promise((res, rej) => {
        try { this.w = makeWorker(kind); } catch (e) { rej(e); return; }
        this.w.onerror = (e) => rej(e);
        this.w.onmessage = (e) => { const t = String(e.data); if (t === 'readyok') res(this); else this.msg(t); };
        this.w.postMessage('uci'); this.w.postMessage('setoption name Hash value 16'); this.w.postMessage('isready');
      });
      this.job = null;
    }
    msg(t) {
      const j = this.job; if (!j) return;
      if (t.startsWith('info') && t.includes(' pv ')) {
        const mp = +(t.match(/ multipv (\d+)/) || [0, 1])[1];
        const m = t.match(/ score (cp|mate) (-?\d+)/); if (!m) return;
        const cp = m[1] === 'cp' ? +m[2] : (+m[2] > 0 ? 10000 - 10 * +m[2] : -10000 - 10 * +m[2]);
        j.lines[mp - 1] = {cp, mate: m[1] === 'mate', pv: t.split(' pv ')[1].trim().split(' ')};
      } else if (t.startsWith('bestmove')) {
        this.job = null; j.resolve({best: t.split(' ')[1], lines: j.lines.filter(Boolean)});
      }
    }
    run(fen, o) {
      // one search at a time: a new request waits for the previous bestmove
      const p = (this.chain || Promise.resolve()).then(() => new Promise((resolve) => {
        this.job = {resolve, lines: []};
        this.w.postMessage('setoption name MultiPV value ' + (o.multipv || 1));
        this.w.postMessage('position fen ' + fen);
        this.w.postMessage('go movetime ' + (o.ms || 100) + (o.searchmoves ? ' searchmoves ' + o.searchmoves : ''));
      }));
      this.chain = p.catch(() => {});
      return p;
    }
    stop() { if (this.job) this.w.postMessage('stop'); }
  }
  const pool = {engines: [], queue: [], busy: new Set()};
  async function startEngines(n) {
    if (pool.engines.length) return pool.engines.length;
    for (let i = 0; i < n; i++) {
      let e = null;
      try { e = await Promise.race([new Engine('wasm').ready, sleep(20000).then(() => { throw new Error('t'); })]); }
      catch (err) { try { e = await Promise.race([new Engine('asm').ready, sleep(30000).then(() => { throw new Error('t'); })]); } catch (err2) { e = null; } }
      if (e) pool.engines.push(e);
    }
    return pool.engines.length;
  }
  function analyse(fen, o) {
    return new Promise((resolve) => { pool.queue.push({fen, o, resolve}); pump(); });
  }
  function pump() {
    for (const e of pool.engines) {
      if (pool.busy.has(e) || !pool.queue.length) continue;
      const j = pool.queue.shift(); pool.busy.add(e);
      e.run(j.fen, j.o).then((r) => { pool.busy.delete(e); j.resolve(r); pump(); });
    }
  }
  // the board's own engine for replies while training (separate from the pool)
  let coach = null; const coachReady = () => coach ? Promise.resolve(coach) : (coach = new Engine('wasm').ready.catch(() => new Engine('asm').ready)).then((e) => (coach = e));
  async function think(fen, ms, extra) { const e = await coachReady(); return e.run(fen, Object.assign({ms}, extra || {})); }

  // ================= PGN =================
  function splitPgn(text) { return text.replace(/\r/g, '').split(/\n\s*\n(?=\[Event )/).map((s) => s.trim()).filter((s) => s.startsWith('[')); }
  function parseGame(txt, user) {
    const h = {}; txt.replace(/^\[(\w+) "([^"]*)"\]$/gm, (m, k, v) => { h[k] = v; return m; });
    const body = txt.replace(/^\[.*\]$/gm, '').trim();
    const clocks = []; body.replace(/\[%clk (\d+):(\d+):(\d+(?:\.\d+)?)\]/g, (m, a, b, c) => { clocks.push(+a * 3600 + +b * 60 + +c); return m; });
    const clean = body.replace(/\{[^}]*\}/g, ' ').replace(/\$\d+/g, ' ').replace(/\([^()]*\)/g, ' ').replace(/[?!]+/g, '');
    const c = new Chess(h.FEN || undefined);
    const toks = clean.replace(/\d+\.(\.\.)?/g, ' ').split(/\s+/).filter((t) => t && !/^(1-0|0-1|1\/2-1\/2|\*)$/.test(t));
    const fens = [c.fen()], moves = [];
    for (const t of toks) { const mv = c.move(t, {sloppy: true}); if (!mv) break; moves.push(mv); fens.push(c.fen()); }
    const u = user.toLowerCase(); const color = (h.White || '').toLowerCase() === u ? 'w' : (h.Black || '').toLowerCase() === u ? 'b' : null;
    const r = h.Result; const result = r === '1/2-1/2' ? 'draw' : (r === '1-0') === (color === 'w') ? 'win' : 'loss';
    const id = (h.GameId || (h.Site || '').split('/').pop() || Math.random().toString(36).slice(2, 10));
    return {id, h, color, result, fens, moves, clocks, opening: h.Opening || '', date: (h.UTCDate || h.Date || '').replace(/\./g, '-'), opp: color === 'w' ? h.Black : h.White, oppElo: +(color === 'w' ? h.BlackElo : h.WhiteElo) || 0, myElo: +(color === 'w' ? h.WhiteElo : h.BlackElo) || 0};
  }
  function phaseOf(fen, ply) {
    const pcs = fen.split(' ')[0]; let np = 0; for (const ch of pcs) { const v = {n: 3, b: 3, r: 5, q: 9}[ch.toLowerCase()]; if (v) np += v; }
    if ((np <= 26 && ply > 30) || np <= 20) return 'endgame'; if (ply <= 24) return 'opening'; return 'middlegame';
  }

  // ================= attacks (for explanations) =================
  function boardMap(fen) { const p = {}; fen.split(' ')[0].split('/').forEach((row, i) => { let f = 0; for (const ch of row) { if (/\d/.test(ch)) f += +ch; else { p[FILES[f] + (8 - i)] = ch; f++; } } }); return p; }
  const colorOf = (pc) => pc === pc.toUpperCase() ? 'w' : 'b';
  function attacksFrom(map, sq) {
    const pc = map[sq]; if (!pc) return []; const t = pc.toLowerCase(), c = colorOf(pc), f = FILES.indexOf(sq[0]), r = +sq[1], out = [];
    const add = (ff, rr) => { if (ff >= 0 && ff < 8 && rr >= 1 && rr <= 8) out.push(FILES[ff] + rr); };
    const ray = (df, dr) => { let ff = f + df, rr = r + dr; while (ff >= 0 && ff < 8 && rr >= 1 && rr <= 8) { const s = FILES[ff] + rr; out.push(s); if (map[s]) break; ff += df; rr += dr; } };
    if (t === 'p') { const d = c === 'w' ? 1 : -1; add(f - 1, r + d); add(f + 1, r + d); }
    if (t === 'n') [[1, 2], [2, 1], [-1, 2], [-2, 1], [1, -2], [2, -1], [-1, -2], [-2, -1]].forEach(([a, b]) => add(f + a, r + b));
    if (t === 'k') for (let a = -1; a <= 1; a++) for (let b = -1; b <= 1; b++) if (a || b) add(f + a, r + b);
    if (t === 'b' || t === 'q') [[1, 1], [1, -1], [-1, 1], [-1, -1]].forEach(([a, b]) => ray(a, b));
    if (t === 'r' || t === 'q') [[1, 0], [-1, 0], [0, 1], [0, -1]].forEach(([a, b]) => ray(a, b));
    return out;
  }
  const attacked = (map, sq, by) => Object.keys(map).some((s) => colorOf(map[s]) === by && attacksFrom(map, s).includes(sq));
  const material = (map, c) => Object.values(map).reduce((a, pc) => a + (colorOf(pc) === c ? VAL[pc.toLowerCase()] : 0), 0);
  function sanLine(fen, ucis, n) { const c = new Chess(fen); const out = []; for (const u of ucis.slice(0, n)) { const m = c.move({from: u.slice(0, 2), to: u.slice(2, 4), promotion: u[4]}); if (!m) break; out.push(m.san); } return out; }
  function lineText(fen, ucis, n) {
    const c = new Chess(fen); let num = +fen.split(' ')[5], white = fen.split(' ')[1] === 'w', s = '';
    for (const u of ucis.slice(0, n)) { const m = c.move({from: u.slice(0, 2), to: u.slice(2, 4), promotion: u[4]}); if (!m) break; s += (white ? num + '. ' : (s ? '' : num + '... ')) + m.san + ' '; if (!white) num++; white = !white; }
    return s.trim();
  }

  // ================= building one exercise =================
  function explain(ex, me, top, played) {
    const fen = ex.fen, map = boardMap(fen), opp = me === 'w' ? 'b' : 'w';
    const best = top[0], bu = best.pv[0], from = bu.slice(0, 2), to = bu.slice(2, 4);
    const moved = map[from], cap = map[to];
    const c = new Chess(fen); const bm = c.move({from, to, promotion: bu[4]}); const san = bm.san; const check = c.in_check();
    const after = boardMap(c.fen());
    const pl = new Chess(fen); const pm = pl.move({from: played.uci.slice(0, 2), to: played.uci.slice(2, 4), promotion: played.uci[4]});
    const pmap = boardMap(pl.fen()); const rep = played.pv[1]; let game = `Oyunda ${pm.san} oynadın`;
    if (played.cp <= -9000) game += `; rakip ${lineText(fen, played.pv, 6).replace(/^\S+\s+\S+\s+/, '')} ile mat ediyor.`;
    else if (rep) {
      const rc = new Chess(pl.fen()); const rm = rc.move({from: rep.slice(0, 2), to: rep.slice(2, 4), promotion: rep[4]});
      const victim = pmap[rep.slice(2, 4)];
      if (!rm) game += '.';
      else if (victim && rep.slice(2, 4) === played.uci.slice(2, 4)) game += `; ${NAME[victim.toLowerCase()]} ${rep.slice(2, 4)} karesinde korumasız kaldı ve ${rm.san} ile alındı.`;
      else if (victim) game += `; rakip ${rm.san} ile ${at(rep.slice(2, 4))} ${ACC[victim.toLowerCase()]} aldı.`;
      else game += `; rakip ${rm.san} ile cevap verdi.`;
    } else game += '.';
    const gain = (pv, n) => { const cc = new Chess(fen); const m0 = boardMap(fen); const s0 = material(m0, me) - material(m0, opp); for (const u of pv.slice(0, n)) { if (!cc.move({from: u.slice(0, 2), to: u.slice(2, 4), promotion: u[4]})) break; } const m1 = boardMap(cc.fen()); return material(m1, me) - material(m1, opp) - s0; };
    let hint, txt;
    if (best.cp >= 9000 && lineText(fen, best.pv, 6).includes('#')) { hint = 'Şah çeken hamlelere bak: mat var.'; txt = `${san}! Mat ağı: ${lineText(fen, best.pv, 6)}.`; }
    else if (best.cp >= 9000) { hint = 'En güçlü hamleyi ara: önce rakibin karşı oyununu durdur.'; txt = `${san}! Motor bu hamleden sonra zorlayıcı bir mat görüyor. Devamı: ${lineText(fen, best.pv, 6)}.`; }
    else if (bu.length === 5) { hint = 'Piyonun vezir olabilir mi?'; txt = `${san}! Piyon vezir olur.`; }
    else if (cap && !attacked(map, to, opp)) { hint = 'Rakibin korumasız bir taşı var mı? Uzun çaprazlara ve açık hatlara bak.'; txt = `${san}! ${at(to)} ${NAME[cap.toLowerCase()]} korumasız; bedava alırsın.`; }
    else if (cap && VAL[cap.toLowerCase()] > VAL[moved.toLowerCase()]) { hint = 'Değeri daha yüksek bir rakip taşı alabilir misin?'; txt = `${san}! ${NAME[moved.toLowerCase()]} karşılığında ${NAME[cap.toLowerCase()]} alırsın.`; }
    else if (check && gain(best.pv, 4) >= 2) { hint = 'Önce şah çekerek kazanabileceğin bir şey var mı?'; txt = `${san}! Şahla başla: ${lineText(fen, best.pv, 5)} ile materyal kazanırsın.`; }
    else {
      const hits = attacksFrom(after, to).filter((s) => after[s] && colorOf(after[s]) === opp && (VAL[after[s].toLowerCase()] >= 3 || after[s].toLowerCase() === 'k'));
      if (hits.length >= 2) { hint = 'Aynı anda iki taşa saldıran bir hamle ara (çatal).'; txt = `${san}! ${NAME[moved.toLowerCase()]} aynı anda ${hits.slice(0, 2).map((s) => at(s) + ' ' + DAT[after[s].toLowerCase()]).join(' ve ')} saldırır (çatal).`; }
      else if (played.cp <= -9000) { hint = 'Rakibin tehdidi ne? Önce kendi şahının güvenliği.'; txt = `Rakibin mat tehdidi vardı. ${san} ile karşıla.`; }
      else if (rep && pmap[rep.slice(2, 4)] && VAL[pmap[rep.slice(2, 4)].toLowerCase()] >= 3) { hint = 'Hamleden önce kontrol et: rakip bu hamleden sonra neyi alabilir?'; txt = `${san} en sağlam hamle; taşların korumalı kalır.`; }
      else if (gain(best.pv, 6) >= 2) { hint = 'Zorlayıcı hamlelere bak: şahlar, alışlar, tehditler.'; txt = `${san}! Motorun varyantı ${lineText(fen, best.pv, 6)} ile materyal kazanırsın.`; }
      else return null;
    }
    return {hint, explain: txt + ' ' + game, san};
  }

  async function buildExercise(g, ply, set) {
    const fen = g.fens[ply], me = fen.split(' ')[1]; const mv = g.moves[ply];
    const played = {uci: mv.from + mv.to + (mv.promotion || '')};
    const [deep, pr] = await Promise.all([analyse(fen, {ms: 900, multipv: 3}), analyse(fen, {ms: 500, searchmoves: played.uci})]);
    // keep only the legal start of each engine line (guards against cut-off output lines)
    const clean = (pv) => { const cc = new Chess(fen), out = []; for (const u of pv) { if (!cc.move({from: u.slice(0, 2), to: u.slice(2, 4), promotion: u[4]})) break; out.push(u); } return out; };
    const top = deep.lines.map((l) => Object.assign({}, l, {pv: clean(l.pv)})).filter((l) => l.pv.length); if (!top.length) return null;
    const pl = pr.lines[0] || {cp: -10000, pv: [played.uci]}; played.cp = pl.cp; played.pv = clean(pl.pv);
    if (played.pv[0] !== played.uci) played.pv = [played.uci];
    const best = top[0];
    if (best.cp < -150) return null;
    if (best.cp - played.cp < 200 && best.cp < 9000) return null;
    if (best.pv[0] === played.uci) return null;
    const acc = top.filter((t) => (t.cp >= best.cp - 60 || (best.cp >= 9000 && t.cp >= 9000)) && t.cp - played.cp >= 150);
    if (acc.length > 3) return null;
    const ex = {id: g.id + '-' + ply, set, fen, prev_fen: ply > 0 ? g.fens[ply - 1] : null,
      last: ply > 0 ? [g.moves[ply - 1].from, g.moves[ply - 1].to] : null, last_san: ply > 0 ? g.moves[ply - 1].san : '',
      last_uci: ply > 0 ? g.moves[ply - 1].from + g.moves[ply - 1].to + (g.moves[ply - 1].promotion || '') : null,
      side: me === 'w' ? 'white' : 'black', move_no: Math.floor(ply / 2) + 1, opening: g.opening, date: g.date, game: g.id,
      accept: acc.map((t) => t.pv[0]), best_pv: best.pv.slice(0, 8), best_cp: best.cp, played_uci: played.uci, played_san: mv.san,
      played_pv: played.pv.slice(0, 7), played_cp: played.cp, theme: best.cp >= 150 ? 'A' : 'B'};
    const e = explain(ex, me, top, played); if (!e) return null;
    ex.hint = e.hint; ex.explain = e.explain; ex.accept_san = acc.map((t) => sanLine(fen, t.pv, 1)[0]);
    ex.best_line = lineText(fen, best.pv, 6); ex.refute_line = lineText(fen, played.pv, 6);
    ex.swing = Math.min(best.cp, 1500) - Math.max(played.cp, -1500);
    themesOf(ex);
    return ex;
  }

  // ================= the whole analysis =================
  let cancel = false;
  async function runAnalysis(player, games, label) {
    show('work'); cancel = false;
    const nW = Math.max(1, Math.min(4, (navigator.hardwareConcurrency || 2) - 1));
    $('wstat').textContent = 'Motor yükleniyor…';
    const got = await startEngines(nW);
    if (!got) { $('wstat').textContent = 'Stockfish bu tarayıcıda çalışmadı. Başka bir tarayıcı (Chrome, Safari, Firefox) dene.'; return; }
    const ms = games.length <= 60 ? 90 : games.length <= 120 ? 70 : games.length <= 250 ? 55 : 40;
    const total = games.reduce((a, g) => a + g.fens.length, 0); let done = 0; const t0 = Date.now();
    const tick = (label) => {
      const f = done / total; $('wbar').style.width = (100 * f) + '%';
      const left = f > 0.02 ? Math.round((Date.now() - t0) / f * (1 - f) / 1000) : null;
      $('wstat').textContent = `${label} · ${Math.round(100 * f)}%` + (left != null ? ` · yaklaşık ${left > 90 ? Math.round(left / 60) + ' dk' : left + ' sn'} kaldı` : '');
    };
    // 1) quick evaluation of every position
    let gi = 0;
    for (const g of games) {
      if (cancel) return;
      gi++;
      const evs = await Promise.all(g.fens.map((f) => analyse(f, {ms}).then((r) => { done++; return r.lines[0] ? r.lines[0].cp : 0; })));
      tick(`${gi} / ${games.length} oyun analiz edildi`);
      g.ev = evs; // score from the side to move
      g.user = [];
      for (let i = 0; i < g.moves.length; i++) {
        const mover = g.fens[i].split(' ')[1]; if (mover !== g.color) continue;
        const before = evs[i]; const nxt = g.moves.length === i + 1 ? null : -evs[i + 1];
        let after = nxt;
        if (after == null) { const c = new Chess(g.fens[i + 1]); after = c.in_checkmate() ? 10000 : c.in_draw() || c.in_stalemate() ? 0 : -evs[i + 1] || 0; }
        g.user.push({ply: i, before, after, drop: winp(before) - winp(after), phase: phaseOf(g.fens[i], i), clock: g.clocks[i] != null ? g.clocks[i] : null});
      }
    }
    // 2) candidates, then a deeper check of each
    const cand = {opening: [], middlegame: [], endgame: []}, conv = [];
    for (const g of games) {
      for (const u of g.user) {
        if (u.phase === 'opening' && u.ply < 24 && u.drop >= 15) cand.opening.push([g, u]);
        else if (u.ply >= 24 && u.drop >= 25) cand[u.phase === 'endgame' ? 'endgame' : 'middlegame'].push([g, u]);
      }
      if (g.result !== 'win') { const u = g.user.find((x) => x.before >= 300 && x.before < 3000 && x.ply > 16); if (u) conv.push([g, u]); }
    }
    const caps = {opening: 50, middlegame: 70, endgame: 50};
    const todo = []; for (const k of Object.keys(cand)) { cand[k].sort((a, b) => b[1].drop - a[1].drop); cand[k].slice(0, caps[k]).forEach((x) => todo.push([k, x])); }
    const exs = []; let vd = 0;
    await Promise.all(todo.map(([k, [g, u]]) => buildExercise(g, u.ply, k).catch((err) => { console.error('exercise', g.id, u.ply, err && err.stack || err); return null; }).then((ex) => { vd++; $('wstat').textContent = `Hatalar inceleniyor · ${vd} / ${todo.length}`; $('wbar').style.width = (100 * vd / todo.length) + '%'; if (ex) exs.push(ex); })));
    if (cancel) return;
    // winning positions that were not converted: check they are still clearly winning
    const convEx = [];
    await Promise.all(conv.slice(0, 60).map(([g, u]) => analyse(g.fens[u.ply], {ms: 600}).then((r) => {
      const cp = r.lines[0] ? r.lines[0].cp : 0; if (cp < 250 || cp >= 2000) return;
      convEx.push({id: 'c-' + g.id + '-' + u.ply, set: 'convert', fen: g.fens[u.ply], prev_fen: u.ply ? g.fens[u.ply - 1] : null, last: u.ply ? [g.moves[u.ply - 1].from, g.moves[u.ply - 1].to] : null, last_san: u.ply ? g.moves[u.ply - 1].san : '',
        side: g.color === 'w' ? 'white' : 'black', eval: cp / 100, result: g.result, opening: g.opening, date: g.date, game: g.id, move_no: Math.floor(u.ply / 2) + 1, phase: u.phase});
    })));
    const days = games.map((g) => g.date).filter(Boolean).sort();
    const res = {player, at: Date.now(), label: label || '', first: days[0] || '', last: days[days.length - 1] || '', stats: stats(games, exs, convEx), exercises: exs.sort((a, b) => b.swing - a.swing), convert: convEx};
    saveResult(res);
    openReport(res);
  }

  // ================= Lichess puzzle themes =================
  // missed: the tactic the player had and did not play; fell: the tactic the opponent got after the player's move
  const TH = [['hangingPiece', 'Askıda taş'], ['capturingDefender', 'Savunmayı baltala'], ['pin', 'Açmaz'], ['fork', 'Çatal'], ['skewer', 'Şiş'],
    ['discoveredAttack', 'Açarak saldırı'], ['trappedPiece', 'Tuzağa düşmüş taş'], ['sacrifice', 'Feda'], ['discoveredCheck', 'Açarak şah'],
    ['deflection', 'Saptırma'], ['attraction', 'Cezbetme'], ['collinearMove', 'Doğrusal hamle'], ['intermezzo', 'Ara hamle'], ['clearance', 'Kare boşaltma'],
    ['xRayAttack', 'X-ray saldırısı'], ['interference', 'Yol kesme'], ['zugzwang', 'Zugzwang'], ['exposedKing', 'Açıkta şah'], ['mateIn1', '1 hamlede mat'], ['mateIn2', '2 hamlede mat']];
  const THN = Object.fromEntries(TH);
  function themesOf(ex) {
    if (ex.th || typeof Themes === 'undefined' || ex.set === 'convert') return ex.th || null;
    const th = {missed: [], fell: []};
    try {
      if (ex.best_cp >= 200 && ex.prev_fen && ex.last) th.missed = Themes.tag(ex.prev_fen, [ex.last_uci || ex.last[0] + ex.last[1]].concat(Themes.cut(ex.fen, ex.best_pv)));
      if (ex.played_cp <= -200 && ex.played_pv.length > 1) {
        const c = new Chess(ex.fen), u = ex.played_uci; c.move({from: u.slice(0, 2), to: u.slice(2, 4), promotion: u[4] || 'q'});
        th.fell = Themes.tag(ex.fen, [u].concat(Themes.cut(c.fen(), ex.played_pv.slice(1))));
      }
    } catch (e) { /* this one gets no themes */ }
    ex.th = th; return th;
  }
  const hasTh = (ex, k, kind) => { const t = themesOf(ex); if (!t) return false; return kind ? t[kind].includes(k) : t.missed.includes(k) || t.fell.includes(k); };
  function renderThemes(res) {
    const ex = res.exercises;
    if (typeof Themes === 'undefined' || !ex.length) { $('themebox').hidden = true; return; }
    const fresh = ex.some((e) => !e.th); ex.forEach(themesOf); if (fresh) saveResult(res);
    const rows = TH.map(([k, n]) => [k, n, ex.filter((e) => hasTh(e, k, 'fell')).length, ex.filter((e) => hasTh(e, k, 'missed')).length]).filter((r) => r[2] + r[3] > 0).sort((a, b) => (b[2] + b[3]) - (a[2] + a[3]));
    $('themeRows').innerHTML = rows.length ? rows.map(([k, n, f, m]) => `<tr><td>${esc(n)}</td><td class="n">${f}</td><td class="n">${m}</td><td class="tb"><button class="btn" data-th="${k}">Kontrol et</button></td></tr>`).join('')
      : '<tr><td colspan="4">Bu analizdeki alıştırmalarda temalı bir taktik çıkmadı.</td></tr>';
    const cur = LS.get('week-theme', 'hangingPiece');
    $('wkTheme').innerHTML = TH.map(([k, n]) => `<option value="${k}"${k === cur ? ' selected' : ''}>${esc(n)}</option>`).join('');
    weekInfo(); $('themebox').hidden = false;
  }
  function weekInfo() {
    const k = $('wkTheme').value, ex = RES.exercises, f = ex.filter((e) => hasTh(e, k, 'fell')).length, m = ex.filter((e) => hasTh(e, k, 'missed')).length;
    $('wkLichess').href = 'https://lichess.org/training/' + k; $('wkCheck').disabled = !(f + m);
    $('wkInfo').textContent = k === 'zugzwang' ? 'Zugzwang kendi oyunlarından otomatik çıkarılamıyor. Hafta sonu kontrolü için Lichess\'te bu hafta yanlış yaptığın bulmacaları tekrar et.'
      : f + m ? `Hafta sonu kontrolü: kendi oyunlarından ${f + m} pozisyon (${[m ? m + ' tanesinde bu taktiği kaçırmışsın' : '', f ? f + ' tanesinde rakip sana uygulamış' : ''].filter(Boolean).join(', ')}).`
      : 'Bu analizdeki oyunlarında bu temadan pozisyon çıkmadı. Hafta sonu kontrolü için Lichess\'te bu hafta yanlış yaptığın bulmacaları tekrar et.';
  }
  $('wkTheme').addEventListener('change', () => { LS.set('week-theme', $('wkTheme').value); weekInfo(); });
  $('wkCheck').addEventListener('click', () => openTheme($('wkTheme').value));
  $('themeRows').addEventListener('click', (e) => { const b = e.target.closest('[data-th]'); if (b) openTheme(b.dataset.th); });

  // ================= report =================
  function stats(games, exs, conv) {
    const S = {games: games.length, win: 0, draw: 0, loss: 0, white: [0, 0], black: [0, 0], blunders: 0, mistakes: 0, moves: 0, phase: {}, clock: {}, openings: {}, repeat: [], unconverted: conv.length};
    const ph = {opening: [0, 0], middlegame: [0, 0], endgame: [0, 0]}, ck = {'<20 sn': [0, 0], '20–45 sn': [0, 0], '45–90 sn': [0, 0], '90+ sn': [0, 0]};
    let acc = 0;
    for (const g of games) {
      S[g.result]++; const sc = g.result === 'win' ? 1 : g.result === 'draw' ? 0.5 : 0;
      S[g.color === 'w' ? 'white' : 'black'][0] += sc; S[g.color === 'w' ? 'white' : 'black'][1]++;
      const fam = (g.opening || '?').split(':')[0]; const key = (g.color === 'w' ? 'Beyaz · ' : 'Siyah · ') + fam;
      const o = S.openings[key] || (S.openings[key] = {n: 0, score: 0}); o.n++; o.score += sc;
      for (const u of g.user) {
        S.moves++; acc += Math.max(0, Math.min(100, 103.1668 * Math.exp(-0.04354 * Math.max(0, u.drop)) - 3.1669));
        const b = u.drop >= 30; if (b) S.blunders++; else if (u.drop >= 20) S.mistakes++;
        ph[u.phase][0]++; if (b) ph[u.phase][1]++;
        if (u.clock != null) { const k = u.clock < 20 ? '<20 sn' : u.clock < 45 ? '20–45 sn' : u.clock < 90 ? '45–90 sn' : '90+ sn'; ck[k][0]++; if (b) ck[k][1]++; }
      }
    }
    S.accuracy = S.moves ? acc / S.moves : 0; S.phase = ph; S.clock = ck;
    // the same position, the same mistake, in more than one game
    const byFen = {}; for (const g of games) for (const u of g.user) { if (u.drop < 15) continue; const k = g.fens[u.ply].split(' ').slice(0, 4).join(' ') + '|' + g.moves[u.ply].san; (byFen[k] = byFen[k] || []).push(g.id + '-' + u.ply); }
    S.repeat = Object.entries(byFen).filter(([, v]) => v.length > 1).map(([k, v]) => ({san: k.split('|')[1], n: v.length, ids: v})).sort((a, b) => b.n - a.n).slice(0, 8);
    return S;
  }
  let RES = null;
  function openReport(res) {
    RES = res; const S = res.stats;
    $('rtitle').textContent = res.player + ': ' + S.games + ' oyunun özeti';
    $('rrange').textContent = res.first ? `Oyunlar: ${fmtDay(res.first)} – ${fmtDay(res.last)}` : '';
    const sc = (S.win + S.draw / 2) / Math.max(1, S.games) * 100;
    const per100 = (a) => a[0] ? (100 * a[1] / a[0]).toFixed(1).replace('.', ',') : '—';
    const worst = Object.entries(S.phase).sort((a, b) => (b[1][1] / Math.max(1, b[1][0])) - (a[1][1] / Math.max(1, a[1][0])))[0];
    const PH = {opening: 'açılışta', middlegame: 'oyun ortasında', endgame: 'oyun sonunda'};
    $('rlede').textContent = `Puan yüzdesi ${pct(sc)}, oyun başına ${(S.blunders / Math.max(1, S.games)).toFixed(2).replace('.', ',')} büyük hata. En çok ${PH[worst[0]]} hata yapıyorsun (100 hamlede ${per100(worst[1])}).`;
    const cards = [['Oyun', S.games], ['G / B / M', `${S.win} / ${S.draw} / ${S.loss}`], ['Beyazla puan', pct(100 * S.white[0] / Math.max(1, S.white[1]))], ['Siyahla puan', pct(100 * S.black[0] / Math.max(1, S.black[1]))], ['Yaklaşık isabet', pct(S.accuracy)], ['Kazanılmış ama bitmemiş', S.unconverted]];
    $('rcards').innerHTML = cards.map(([k, v]) => `<div class="card"><span class="cl">${esc(k)}</span><span class="cv">${esc(v)}</span></div>`).join('');
    const bars = (obj, label) => { const rows = Object.entries(obj); const mx = Math.max(0.1, ...rows.map(([, a]) => a[0] ? a[1] / a[0] : 0)); return `<h3>${label}</h3>` + rows.map(([k, a]) => `<div class="brow"><span>${esc(k === 'opening' ? 'Açılış' : k === 'middlegame' ? 'Oyun ortası' : k === 'endgame' ? 'Oyun sonu' : k)}</span><i style="width:${a[0] ? 100 * (a[1] / a[0]) / mx : 0}%"></i><b>${per100(a)}</b></div>`).join(''); };
    $('rphase').innerHTML = bars(S.phase, 'Evreye göre büyük hata (100 hamlede)');
    $('rclock').innerHTML = bars(S.clock, 'Kalan süreye göre büyük hata (100 hamlede)');
    const ops = Object.entries(S.openings).filter(([, o]) => o.n >= 3).sort((a, b) => b[1].n - a[1].n).slice(0, 10);
    $('ropen').innerHTML = '<table class="tbl"><thead><tr><th>Açılış</th><th class="n">Oyun</th><th class="n">Puan</th></tr></thead><tbody>' + ops.map(([k, o]) => `<tr><td>${esc(k)}</td><td class="n">${o.n}</td><td class="n">${pct(100 * o.score / o.n)}</td></tr>`).join('') + '</tbody></table>';
    $('rrepeat').innerHTML = '<h3>Aynı pozisyonda tekrar eden hatalar</h3>' + (S.repeat.length ? '<ul>' + S.repeat.map((r) => `<li>Aynı pozisyonda <b>${escf(r.san)}</b> hamlesini ${r.n} oyunda oynadın.</li>`).join('') + '</ul>' : '<p>Bu oyunlarda aynı pozisyonda tekrarlanan bir hata çıkmadı. Daha çok oyunla analiz edersen tekrar eden açılış hataları burada görünür.</p>');
    const n = (k) => res.exercises.filter((e) => e.set === k).length;
    const sets = [['opening', 'Açılış hataları', 'İlk 12 hamlede yaptığın hatalar'], ['middlegame', 'Oyun ortası', 'Oyunu çeviren taktik anlar'], ['endgame', 'Oyun sonu', 'Teknik ve hesap hataları'], ['convert', 'Kazanılmış oyunu bitir', 'Önde olup kazanamadığın pozisyonlar, motora karşı']];
    $('rsets').innerHTML = sets.map(([k, t, d]) => { const c = k === 'convert' ? res.convert.length : n(k); return `<button class="setcard" data-set="${k}" ${c ? '' : 'disabled'}><b>${t}</b><span>${d}</span><em>${c} alıştırma</em></button>`; }).join('');
    renderStudy(); msg('smsgStudy', ''); renderThemes(res);
    show('report');
  }

  // ================= Lichess Study =================
  // Every exercise becomes one chapter: the question as a comment, the engine line as the main line,
  // and the move played in the game as a side line. Convert positions are chapters with no moves.
  const LI = 'https://lichess.org', CLIENT = 'lichess-coach';
  const SET_TITLE = {opening: 'Açılış hataları', middlegame: 'Oyun ortası', endgame: 'Oyun sonu', convert: 'Kazanılmış oyunu bitir'};
  const setItems = (res, k) => k === 'convert' ? res.convert : res.exercises.filter((e) => e.set === k);
  const noBraces = (t) => String(t).replace(/[{}]/g, '');
  function seq(fen, ucis) {
    const c = new Chess(fen); let num = +fen.split(' ')[5], w = fen.split(' ')[1] === 'w'; const out = [];
    for (const u of ucis || []) { const m = c.move({from: u.slice(0, 2), to: u.slice(2, 4), promotion: u[4]}); if (!m) break; out.push({san: m.san, num, w}); if (!w) num++; w = !w; }
    return out;
  }
  const mv = (s, force) => (s.w ? s.num + '. ' : force ? s.num + '... ' : '') + s.san;
  function chapterPgn(ex, k, n, total, player) {
    const myW = ex.side === 'white', ply = +String(ex.id).split('-').pop();
    const tags = {Event: `${SET_TITLE[k]} ${n}/${total}`, Site: `${LI}/${ex.game}${myW ? '' : '/black'}#${ply}`, Date: (ex.date || '????.??.??').replace(/-/g, '.'),
      White: myW ? player : 'Rakip', Black: myW ? 'Rakip' : player, Result: '*', FEN: ex.fen, SetUp: '1', Orientation: ex.side, Opening: ex.opening || '?'};
    const head = Object.entries(tags).map(([t, v]) => `[${t} "${String(v).replace(/"/g, "'")}"]`).join('\n');
    const side = myW ? 'Beyaz' : 'Siyah'; const parts = [];
    if (k === 'convert') {
      parts.push(`{ ${noBraces(`${side} oynar. Bu pozisyonda yaklaşık ${fmt(ex.eval)} öndeydin ama oyunu ${ex.result === 'draw' ? 'berabere bitirdin' : 'kaybettin'}. Çalışma menüsünden bilgisayara karşı buradan oynayıp kazanmayı dene.`)} }`);
    } else {
      const main = seq(ex.fen, ex.best_pv), played = seq(ex.fen, ex.played_pv);
      parts.push(`{ ${noBraces(`${side} oynar (${ex.move_no}. hamle). En iyi hamle ne? İpucu: ${ex.hint}`)} }`);
      if (main.length) { parts.push(mv(main[0], true)); parts.push(`{ ${noBraces(ex.explain + (ex.accept_san.length > 1 ? ' Kabul edilen hamleler: ' + ex.accept_san.join(', ') + '.' : ''))} }`); }
      if (played.length && ex.played_uci !== ex.best_pv[0]) parts.push('( ' + [mv(played[0], true), '{ Oyunda oynadığın hamle. }'].concat(played.slice(1).map((x, i) => mv(x, i === 0))).join(' ') + ' )');
      main.slice(1).forEach((x, i) => parts.push(mv(x, i === 0)));
    }
    parts.push('*');
    return head + '\n\n' + parts.join(' ') + '\n';
  }
  const chapterName = (ex, k, n) => (k === 'convert' ? `${n}. Bitir · ${fmt(ex.eval)} · ${(ex.opening || '').split(':')[0]}` : `${n}. ${ex.move_no}. hamle · ${(ex.opening || '').split(':')[0]}`).slice(0, 80);
  function studyPgn(res, k) { const A = setItems(res, k); return A.map((e, i) => chapterPgn(e, k, i + 1, A.length, res.player)).join('\n'); }
  function downloadPgn(res, k) {
    const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([studyPgn(res, k)], {type: 'application/x-chess-pgn'}));
    a.download = `lichess-coach-${playerKey(res.player)}-${k}.pgn`; document.body.append(a); a.click(); a.remove();
  }
  // ---- Lichess login (OAuth with PKCE: no app secret, Lichess asks the user for the study:write permission) ----
  const redirectUri = () => location.origin + location.pathname;
  const b64url = (buf) => btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  const liToken = () => { const t = LS.get('li-token', null); return t && t.exp > Date.now() ? t.t : null; };
  async function liLogin(k) {
    const v = b64url(crypto.getRandomValues(new Uint8Array(32)));
    const ch = b64url(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(v)));
    const st = b64url(crypto.getRandomValues(new Uint8Array(12)));
    LS.set('li-pending', {v, st, player: RES.player, set: k});
    location.href = LI + '/oauth?' + new URLSearchParams({response_type: 'code', client_id: CLIENT, redirect_uri: redirectUri(), code_challenge_method: 'S256', code_challenge: ch, scope: 'study:write', state: st});
  }
  async function liCallback() {
    const q = new URLSearchParams(location.search); const code = q.get('code'), err = q.get('error');
    if (!code && !err) return false;
    const p = LS.get('li-pending', null); try { localStorage.removeItem('li-pending'); } catch (e) {}
    history.replaceState(null, '', location.pathname);
    let note = 'Lichess girişi tamamlanmadı.';
    if (p && code && q.get('state') === p.st) {
      try {
        const r = await fetch(LI + '/api/token', {method: 'POST', body: new URLSearchParams({grant_type: 'authorization_code', code, code_verifier: p.v, redirect_uri: redirectUri(), client_id: CLIENT})});
        if (r.ok) { const j = await r.json(); LS.set('li-token', {t: j.access_token, exp: Date.now() + (j.expires_in || 31536000) * 1000}); note = 'Lichess bağlantısı açıldı. Çalışma adresini yapıştırıp gönder.'; }
      } catch (e) {}
    }
    const res = p && loadResult(playerKey(p.player));
    if (!res) return false;
    openReport(res); studySet = p.set; renderStudy(); msg('smsgStudy', note, !liToken());
    $('studybox').scrollIntoView({block: 'start'});
    return true;
  }
  async function liLogout() {
    const t = liToken(); try { localStorage.removeItem('li-token'); } catch (e) {}
    if (t) fetch(LI + '/api/token', {method: 'DELETE', headers: {Authorization: 'Bearer ' + t}}).catch(() => {});
    renderStudy();
  }
  async function liSend(res, k, url) {
    const id = (String(url).match(/study\/([A-Za-z0-9]{8})/) || String(url).trim().match(/^([A-Za-z0-9]{8})$/) || [])[1];
    if (!id) { msg('smsgStudy', 'Çalışma adresi anlaşılamadı. Örnek: https://lichess.org/study/AbCd1234', true); return; }
    const A = setItems(res, k); const N = Math.min(64, A.length); $('stSend').disabled = true;
    for (let i = 0; i < N; i++) {
      const body = new URLSearchParams({pgn: chapterPgn(A[i], k, i + 1, A.length, res.player), name: chapterName(A[i], k, i + 1), orientation: A[i].side});
      let r = null;
      for (let attempt = 0; attempt < 3; attempt++) {
        try { r = await fetch(`${LI}/api/study/${id}/import-pgn`, {method: 'POST', headers: {Authorization: 'Bearer ' + liToken()}, body}); } catch (e) { r = null; }
        if (r && r.status === 429) { msg('smsgStudy', `Lichess biraz beklememizi istedi. ${i} / ${N} bölüm eklendi, bir dakika sonra devam ediliyor…`); await sleep(61000); continue; }
        break;
      }
      if (!r) { msg('smsgStudy', `Lichess'e bağlanılamadı. ${i} / ${N} bölüm eklendi.`, true); $('stSend').disabled = false; return; }
      if (r.status === 401) { try { localStorage.removeItem('li-token'); } catch (e) {} renderStudy(); msg('smsgStudy', 'Lichess oturumun geçersiz. Tekrar giriş yap.', true); return; }
      if (r.status === 403 || r.status === 404) { msg('smsgStudy', 'Bu çalışma bulunamadı ya da ona bölüm ekleme iznin yok. Kendi oluşturduğun bir çalışmanın adresini yapıştır.', true); $('stSend').disabled = false; return; }
      if (!r.ok) { msg('smsgStudy', `Lichess bir bölümü kabul etmedi (hata ${r.status}). ${i} / ${N} bölüm eklendi.`, true); $('stSend').disabled = false; return; }
      msg('smsgStudy', `Gönderiliyor… ${i + 1} / ${N} bölüm`);
    }
    $('stSend').disabled = false;
    $('smsgStudy').classList.remove('bad');
    $('smsgStudy').innerHTML = `${N} bölüm eklendi${A.length > N ? ` (bir çalışmaya en fazla 64 bölüm sığıyor, kalan ${A.length - N} alıştırma için ikinci bir çalışma aç)` : ''}. <a href="${LI}/study/${id}" target="_blank" rel="noopener">Çalışmayı Lichess'te aç</a>`;
  }
  let studySet = '';
  function renderStudy() {
    if (!RES) return;
    const keys = Object.keys(SET_TITLE).filter((k) => setItems(RES, k).length);
    if (!keys.length) { $('studybox').hidden = true; return; } $('studybox').hidden = false;
    if (!keys.includes(studySet)) studySet = keys[0];
    $('stSets').innerHTML = keys.map((k) => `<label class="radio"><input type="radio" name="stset" value="${k}" ${k === studySet ? 'checked' : ''}> ${SET_TITLE[k]} (${setItems(RES, k).length})</label>`).join('');
    const on = !!liToken();
    $('stOut').hidden = on; $('stIn').hidden = !on;
  }
  $('stSets').addEventListener('change', (e) => { if (e.target.name === 'stset') studySet = e.target.value; });
  $('stPgn').addEventListener('click', () => downloadPgn(RES, studySet));
  $('stPgn2').addEventListener('click', () => downloadPgn(RES, studySet));
  $('stLogin').addEventListener('click', () => liLogin(studySet).catch(() => msg('smsgStudy', 'Lichess girişi bu tarayıcıda başlatılamadı.', true)));
  $('stLogout').addEventListener('click', liLogout);
  $('stSend').addEventListener('click', () => liSend(RES, studySet, $('stUrl').value));

  // ================= start screen =================
  const TC = {'': 'bullet,blitz,rapid,classical', bullet: 'bullet', blitz: 'blitz', rapid: 'rapid', classical: 'classical'};
  const validUser = (u) => /^[A-Za-z0-9_-]{2,30}$/.test(u);
  const NMAX = 1000;
  const count = () => { const v = Math.round(+$('ngames').value); return v >= 10 && v <= NMAX ? v : null; };
  // optional date range, in the user's own time zone (whole days)
  function range() {
    const f = $('dfrom').value, t = $('dto').value;
    const since = f ? new Date(f + 'T00:00:00').getTime() : null, until = t ? new Date(t + 'T23:59:59.999').getTime() : null;
    return {since, until, f, t, bad: since != null && until != null && since > until};
  }
  const fmtDay = (d) => d.split('-').reverse().join('.');
  const rangeText = (r) => r.f && r.t ? `${fmtDay(r.f)}–${fmtDay(r.t)} arası` : r.f ? `${fmtDay(r.f)} sonrası` : r.t ? `${fmtDay(r.t)} öncesi` : '';
  function exportUrl() {
    const u = $('uname').value.trim(), n = count(), t = $('tc').value;
    if (!validUser(u) || !n) return null;
    const r = range(); if (r.bad) return null;
    return `https://lichess.org/api/games/user/${encodeURIComponent(u)}?max=${n}&rated=true&perfType=${TC[t]}&clocks=true&opening=true` + (r.since ? '&since=' + r.since : '') + (r.until ? '&until=' + r.until : '');
  }
  function refreshLink() {
    const url = exportUrl(); const a = $('dl');
    if (url) { a.href = url; a.removeAttribute('aria-disabled'); a.classList.remove('off'); } else { a.removeAttribute('href'); a.setAttribute('aria-disabled', 'true'); a.classList.add('off'); }
    const n = count();
    document.querySelectorAll('.chip').forEach((c) => c.setAttribute('aria-pressed', String(+c.dataset.n === n)));
    if (!n) { $('eta').textContent = `Oyun sayısı 10 ile ${NMAX.toLocaleString('tr-TR')} arasında olmalı.`; return; }
    const lo = Math.max(1, Math.round(n * 1.6 / 60)), hi = Math.max(2, Math.round(n * 3.2 / 60));
    $('eta').textContent = `Tahmini süre: ${lo}–${hi} dakika (bilgisayarın hızına göre). Analiz senin tarayıcında çalışır; sekmeyi açık tut.`;
  }
  $('chips').addEventListener('click', (e) => { const c = e.target.closest('.chip'); if (c) { $('ngames').value = c.dataset.n; refreshLink(); } });
  ['uname', 'ngames', 'tc', 'dfrom', 'dto'].forEach((id) => { $(id).addEventListener('input', refreshLink); $(id).addEventListener('change', refreshLink); });
  function toGames(text, u) {
    return splitPgn(text).filter((t) => { const v = (t.match(/^\[Variant "([^"]*)"\]$/m) || [0, 'Standard'])[1]; return v === 'Standard' || v === 'From Position'; })
      .map((t) => { try { return parseGame(t, u); } catch (e) { return null; } }).filter((g) => g && g.color && g.moves.length >= 10);
  }
  // download straight from Lichess, counting games as the stream arrives
  async function fetchGames(url, onCount) {
    const r = await fetch(url, {headers: {Accept: 'application/x-chess-pgn'}});
    if (r.status === 404) throw new Error('nouser');
    if (r.status === 429) throw new Error('rate');
    if (!r.ok) throw new Error('http');
    if (!r.body || !r.body.getReader) return r.text();
    const rd = r.body.getReader(), dec = new TextDecoder(); let txt = '', n = 0, from = 0;
    for (;;) {
      const {done, value} = await rd.read(); if (done) break;
      txt += dec.decode(value, {stream: true});
      let k; while ((k = txt.indexOf('[Event ', from)) !== -1) { n++; from = k + 7; }
      onCount(n);
    }
    return txt + dec.decode();
  }
  function msg(id, text, bad) { const el = $(id); el.textContent = text; el.classList.toggle('bad', !!bad); }
  $('startForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    if (typeof Chess === 'undefined') { msg('smsg', 'Gerekli dosyalar yüklenemedi (jsDelivr). İnternet bağlantını kontrol edip sayfayı yenile.', true); return; }
    const u = $('uname').value.trim();
    if (!validUser(u)) { msg('smsg', 'Geçerli bir Lichess kullanıcı adı yaz (harf, rakam, _ ve -).', true); $('uname').focus(); return; }
    if (!count()) { msg('smsg', `Oyun sayısı 10 ile ${NMAX.toLocaleString('tr-TR')} arasında bir sayı olmalı.`, true); $('ngames').focus(); return; }
    if (range().bad) { msg('smsg', 'Başlangıç tarihi bitiş tarihinden sonra olamaz.', true); $('dfrom').focus(); return; }
    const url = exportUrl(); $('go').disabled = true; msg('smsg', 'Oyunlar Lichess\'ten indiriliyor…');
    let text;
    try { text = await fetchGames(url, (n) => msg('smsg', `Oyunlar Lichess'ten indiriliyor… ${n} / ${count()}`)); }
    catch (err) {
      $('go').disabled = false;
      if (err.message === 'nouser') msg('smsg', `Lichess'te "${u}" adlı bir kullanıcı bulunamadı.`, true);
      else if (err.message === 'rate') msg('smsg', 'Lichess şu an çok fazla istek aldığını söylüyor. Bir dakika bekleyip tekrar dene.', true);
      else { msg('smsg', 'Lichess\'e bağlanılamadı. "Dosyayla yükle" bölümünden oyunlarını indirip yükleyebilirsin.', true); $('filebox').open = true; $('filebox').scrollIntoView({block: 'nearest', behavior: reduce ? 'auto' : 'smooth'}); }
      return;
    }
    $('go').disabled = false;
    const games = toGames(text, u);
    if (!games.length) { msg('smsg', `${u} için ${rangeText(range()) ? rangeText(range()) + ' ' : ''}bu tempoda puanlı, en az 10 hamlelik oyun bulunamadı. Tempoyu ya da tarihleri genişletmeyi dene.`, true); return; }
    msg('smsg', '');
    const rg = range();
    LS.set('last-user', u); history.replaceState(null, '', '?u=' + encodeURIComponent(u) + '&n=' + count() + ($('tc').value ? '&tc=' + $('tc').value : '') + (rg.f ? '&from=' + rg.f : '') + (rg.t ? '&to=' + rg.t : ''));
    runAnalysis(u, games, rangeText(rg));
  });
  let pgnText = '';
  function takeText(t, label) {
    pgnText = t; const n = splitPgn(t).length; msg('fileinfo', n ? `${label}: ${n} oyun bulundu.` : 'Bu dosyada oyun bulunamadı.', !n); $('goFile').disabled = !n;
  }
  $('toFile').addEventListener('click', () => { const d = $('filebox'); d.open = true; d.scrollIntoView({block: 'start', behavior: reduce ? 'auto' : 'smooth'}); d.querySelector('summary').focus({preventScroll: true}); });
  $('file').addEventListener('change', () => { const f = $('file').files[0]; if (f) f.text().then((t) => takeText(t, f.name)); });
  const dz = $('drop');
  dz.addEventListener('dragover', (e) => { e.preventDefault(); dz.classList.add('over'); });
  dz.addEventListener('dragleave', () => dz.classList.remove('over'));
  dz.addEventListener('drop', (e) => { e.preventDefault(); dz.classList.remove('over'); const f = e.dataTransfer.files[0]; if (f) f.text().then((t) => takeText(t, f.name)); });
  $('paste').addEventListener('input', () => takeText($('paste').value, 'Yapıştırılan metin'));
  $('goFile').addEventListener('click', () => {
    if (typeof Chess === 'undefined') { msg('fileinfo', 'Gerekli dosyalar yüklenemedi (jsDelivr). İnternet bağlantını kontrol edip sayfayı yenile.', true); return; }
    const u = $('uname').value.trim(); if (!validUser(u)) { msg('fileinfo', 'Önce yukarıya Lichess kullanıcı adını yaz.', true); $('uname').focus(); return; }
    const games = toGames(pgnText, u);
    if (!games.length) { msg('fileinfo', `Dosyada ${u} kullanıcısının oyunu bulunamadı. Kullanıcı adını kontrol et.`, true); return; }
    LS.set('last-user', u);
    runAnalysis(u, games.slice(0, count() || NMAX));
  });
  $('cancel').addEventListener('click', () => { cancel = true; pool.queue.length = 0; pool.engines.forEach((e) => e.stop()); show('start'); });
  function renderPlayers() {
    const P = listPlayers(); const keys = Object.keys(P).sort((a, b) => P[b].at - P[a].at);
    $('prev').innerHTML = keys.length ? '<h3>Önceki analizlerin</h3>' + keys.map((k) => `<button class="btn" data-k="${esc(k)}">${esc(P[k].name)} · ${P[k].games} oyun · ${new Date(P[k].at).toLocaleDateString('tr-TR')}</button>`).join(' ') : '';
  }
  $('prev').addEventListener('click', (e) => { const b = e.target.closest('[data-k]'); if (!b) return; const r = loadResult(b.dataset.k); if (r) openReport(r); });
  {
    const q = new URLSearchParams(location.search);
    $('uname').value = q.get('u') || LS.get('last-user', '');
    const qn = Math.round(+q.get('n')); if (qn >= 10 && qn <= NMAX) $('ngames').value = qn;
    if (q.get('tc') && TC[q.get('tc')]) $('tc').value = q.get('tc');
    if (/^\d{4}-\d\d-\d\d$/.test(q.get('from') || '')) $('dfrom').value = q.get('from');
    if (/^\d{4}-\d\d-\d\d$/.test(q.get('to') || '')) $('dto').value = q.get('to');
  }
  refreshLink(); renderPlayers();
  $('toStart').addEventListener('click', () => { show('start'); renderPlayers(); });
  $('rsets').addEventListener('click', (e) => { const b = e.target.closest('[data-set]'); if (b) openSet(b.dataset.set); });
  $('toReport').addEventListener('click', () => { stopAll(); openReport(RES); });

  // ================= training =================
  let SET = '', list = [], idx = 0, filter = 'all', game = null, me = 'w', sel = null, state = 'play', tries = 0, helped = false, recorded = false;
  let line = [], lineAt = 0, hist = [], hi = 0, moved = false, timer = null, tok = 0;
  // switch: arrows for the right moves and an evaluation bar; curEv is the evaluation from the player's side, in pawns
  let ENG = !!LS.get('eng', false), curEv = null;
  let wrongMsg = null;   // the verdict on a wrong move while its reply is still on the way (a touch then means: try again now)
  const setFb = (cls, html) => { const f = $('fb'); f.className = 'fb show ' + cls; f.innerHTML = html; };   // no scrolling: used while a finger is on the board
  const cpEv = (cp) => cp == null ? null : cp >= 9000 ? 99.9 : cp <= -9000 ? -99.9 : cp / 100;
  const viewing = () => hi < hist.length - 1;
  function stopAll() { if (timer) { clearTimeout(timer); timer = null; } if (coach && coach.job) coach.stop(); }
  function openSet(k) {
    SET = k; loadProgress(RES.player);
    const all = k === 'convert' ? RES.convert : RES.exercises.filter((e) => e.set === k);
    list = all; idx = 0; filter = 'all';
    $('englabel').textContent = k === 'convert' ? 'Değerlendirme çubuğu' : 'Doğru hamle okları ve değerlendirme';
    $('tsetname').textContent = {opening: 'Açılış hataları', middlegame: 'Oyun ortası', endgame: 'Oyun sonu', convert: 'Kazanılmış oyunu bitir'}[k];
    show('train'); renderTabs(); load();
  }
  let THEME = '';
  function openTheme(k) {
    SET = 'theme'; THEME = k; loadProgress(RES.player);
    list = setAll(); idx = 0; filter = 'all'; if (!list.length) return;
    $('englabel').textContent = 'Doğru hamle okları ve değerlendirme';
    $('tsetname').textContent = 'Tema kontrolü: ' + THN[k];
    show('train'); renderTabs(); load();
  }
  function setAll() { return SET === 'convert' ? RES.convert : SET === 'theme' ? RES.exercises.filter((e) => hasTh(e, THEME)) : RES.exercises.filter((e) => e.set === SET); }
  function tabList(k) { const A = setAll(); if (k === 'missed' || k === 'fell') return A.filter((e) => hasTh(e, THEME, k)); if (k === 'due') return A.filter((e) => due(e.id)); if (k === 'hard') return A.filter((e) => hard(e.id)); if (k === 'A' || k === 'B') return A.filter((e) => e.theme === k); return A; }
  function renderTabs() {
    const keys = ['all'].concat(SET === 'convert' ? [] : SET === 'theme' ? ['missed', 'fell'] : ['A', 'B'], ['due', 'hard']);
    const nm = {all: 'Tümü', A: 'Rakibin hatasını cezalandır', B: 'Hamleden önce kontrol', missed: 'Kaçırdığın', fell: 'Düştüğün', due: 'Tekrar zamanı', hard: 'Zorlandıklarım'};
    $('ttabs').innerHTML = keys.map((k) => { const n = tabList(k).length; return (!n && k !== 'all' && filter !== k) ? '' : `<button class="tab${k === 'due' || k === 'hard' ? ' rev' : ''}" data-k="${k}" aria-pressed="${k === filter}">${nm[k]} (${n})</button>`; }).join('');
    const A = setAll(); const s = A.filter((e) => SET === 'convert' ? prog[e.id] && prog[e.id].won : solved(e.id)).length;
    $('tscore').textContent = `${s} / ${A.length} ${SET === 'convert' ? 'bitirildi' : 'çözüldü'}`;
  }
  $('ttabs').addEventListener('click', (e) => { const t = e.target.closest('.tab'); if (!t) return; filter = t.dataset.k; list = tabList(filter); if (!list.length) { filter = 'all'; list = setAll(); } idx = 0; renderTabs(); load(); });
  function fb(cls, html) {
    const f = $('fb'); f.className = 'fb show ' + cls; f.innerHTML = html;
    // on a phone the panel sits under the board: bring new feedback into view, moving as little as possible
    if (window.matchMedia('(max-width: 760px)').matches) {
      const r = f.getBoundingClientRect(), over = r.top + Math.min(r.height, 120) + 16 - window.innerHeight;
      if (over > 0) window.scrollBy({top: over, behavior: reduce ? 'auto' : 'smooth'});
    }
  }
  function hideCard() { $('donecard').hidden = true; }
  function doneCard(title, kind) { const c = $('donecard'); $('donetitle').textContent = title; c.className = 'donecard ' + (kind || ''); c.hidden = false; $('doneNext').textContent = idx >= list.length - 1 ? 'Baştan başla ↺' : 'Sonraki →'; }
  function snap(lm) { hist = hist.slice(0, hi + 1); hist.push({fen: game.fen(), last: lm, ev: curEv}); hi = hist.length - 1; }
  function play(uci, ev) { if (ev !== undefined) curEv = ev; const m = game.move({from: uci.slice(0, 2), to: uci.slice(2, 4), promotion: uci[4] || 'q'}); if (m) snap([m.from, m.to]); return m; }
  // soft: the same exercise again after a wrong move (keeps the attempt count)
  function load(soft) {
    stopAll(); hideCard(); tok++; marks = {}; wrongMsg = null;
    const ex = list[idx]; game = new Chess(ex.fen); me = game.turn(); sel = null; state = 'play'; moved = false; line = []; lineAt = 0;
    if (soft !== true) { tries = 0; helped = false; recorded = false; }
    curEv = SET === 'convert' ? ex.eval : cpEv(ex.best_cp);
    hist = (ex.prev_fen ? [{fen: ex.prev_fen, last: null, ev: null}] : []).concat([{fen: ex.fen, last: ex.last, ev: curEv}]); hi = hist.length - 1;
    $('tnum').textContent = `${idx + 1} / ${list.length}`;
    $('tinfo').textContent = (ex.opening || '').split(':')[0] + ' · ' + ex.date;
    $('tq').textContent = SET === 'convert' ? `${me === 'w' ? 'Beyaz' : 'Siyah'} oynar. Oyunda burada önde olmana rağmen ${ex.result === 'draw' ? 'berabere kaldın' : 'kaybettin'}. Oyunu bitir.` : `${me === 'w' ? 'Beyaz' : 'Siyah'} oynar (${ex.move_no}. hamle). En iyi hamle ne?`;
    const tn = $('tthm');
    if (SET === 'theme') { tn.hidden = false; tn.textContent = hasTh(ex, THEME, 'missed') ? `Tema: ${THN[THEME]}. Bu pozisyonda bu temayla bir kazanç var: bul.` : `Tema: ${THN[THEME]}. Dikkat: yanlış bir hamle rakibe bu taktiği açar. Hamleden önce kontrol et.`; }
    else tn.hidden = true;
    $('tlast').innerHTML = ex.last_san ? 'Rakibin son hamlesi: <b>' + escf(ex.last_san) + '</b>' : '';
    $('tlinks').innerHTML = `<a href="https://lichess.org/${encodeURIComponent(ex.game)}" target="_blank" rel="noopener">Oyunun kendisi</a><a href="https://lichess.org/analysis/${ex.fen.replace(/ /g, '_')}?color=${ex.side}" target="_blank" rel="noopener">Lichess analiz tahtası</a>`;
    $('fb').className = 'fb'; $('tev').textContent = SET === 'convert' ? fmt(ex.eval) : '';
    $('hintBtn').hidden = false;
    renderBoard(); renderDots(); renderTabs();
  }
  function renderDots() {
    $('tdots').innerHTML = list.map((e, i) => { const p = prog[e.id]; const ok = SET === 'convert' ? p && p.won : solved(e.id); return `<button class="dot${i === idx ? ' cur' : ''}${ok ? ' done' : p && (p.wrong || p.last) ? ' miss' : ''}" data-i="${i}">${i + 1}</button>`; }).join('');
  }
  $('tdots').addEventListener('click', (e) => { const d = e.target.closest('.dot'); if (d) { idx = +d.dataset.i; load(); } });
  function renderBoard() {
    const V = viewing() ? hist[hi] : null; const G = V ? new Chess(V.fen) : game; const L = V ? V.last : hist[hist.length - 1].last;
    const white = me === 'w'; const b = $('board'); b.innerHTML = '';
    const targets = sel && !V ? game.moves({square: sel, verbose: true}).map((m) => m.to) : [];
    for (let i = 0; i < 64; i++) {
      const r = white ? 8 - Math.floor(i / 8) : 1 + Math.floor(i / 8); const f = white ? i % 8 : 7 - (i % 8); const sq = FILES[f] + r;
      const el = document.createElement('button'); el.className = 'sq ' + ((f + r) % 2 === 1 ? 'd' : 'l'); el.dataset.sq = sq; el.setAttribute('aria-label', sq);
      if (L && L.includes(sq)) el.classList.add('last'); if (sel === sq) el.classList.add('sel'); if (marks[sq] && !V) el.classList.add(marks[sq]);
      if (drag && drag.moved && drag.from === sq) el.classList.add('dragsrc');
      const pc = G.get(sq); if (targets.includes(sq)) el.classList.add(pc ? 'cap' : 'tgt');
      if (pc) { const s = document.createElement('piece'); s.className = PIECE[pc.type] + ' ' + (pc.color === 'w' ? 'white' : 'black'); el.append(s); }
      if (r === (white ? 1 : 8)) { const c = document.createElement('span'); c.className = 'co fn'; c.textContent = FILES[f]; el.append(c); }
      if (f === (white ? 0 : 7)) { const c = document.createElement('span'); c.className = 'co rn'; c.textContent = r; el.append(c); }
      b.append(el);
    }
    $('vnote').textContent = V ? (hi === 0 && list[idx].prev_fen ? 'Rakibin son hamlesinden önceki pozisyon. → ile ileri.' : 'Önceki bir hamleye bakıyorsun. → ile ileri, tahtaya dokununca son pozisyona dönersin.') : '';
    drawArrow(!moved && !sel && !V && state === 'play' ? list[idx].last : null);
    drawEval();
  }
  // the right move(s) for the position on the board: [uci, isBest]
  function hintMoves() {
    if (!ENG || viewing() || SET === 'convert') return [];
    const ex = list[idx];
    if (state === 'play' && !moved) { const b = ex.accept.includes(ex.best_pv[0]) ? ex.best_pv[0] : ex.accept[0]; return ex.accept.map((u) => [u, u === b]); }
    if ((state === 'cont' || state === 'done') && line.length && lineAt < line.length) return [[line[lineAt], true]];
    return [];
  }
  function drawEval() {
    $('bwrap').classList.toggle('on', ENG);
    if (!ENG) { $('evnum').textContent = ''; return; }
    const v = viewing() ? hist[hi].ev : curEv;
    $('evnum').textContent = v == null ? '—' : fmt(v);
    const wv = v == null ? 0 : (me === 'w' ? v : -v);
    const p = Math.max(3, Math.min(97, 50 + 50 * (2 / (1 + Math.exp(-0.368208 * Math.max(-15, Math.min(15, wv)))) - 1)));
    $('evbar').classList.toggle('flip', me !== 'w'); $('evfill').style.height = p + '%';
  }
  let marks = {};
  function drawArrow(lm) {
    const svg = $('arrow'); const hints = hintMoves();
    if (hints.length && state === 'play' && !recorded) helped = true;   // seeing the answer: not a first-try solve
    if (!lm && !hints.length) { svg.innerHTML = ''; return; }
    const white = me === 'w'; const xy = (sq) => { const f = FILES.indexOf(sq[0]), r = +sq[1]; return white ? [f + 0.5, 8 - r + 0.5] : [7 - f + 0.5, r - 1 + 0.5]; };
    let out = `<defs><marker id="ah" markerWidth="4" markerHeight="4" refX="2.05" refY="2" orient="auto"><path d="M0,0 L4,2 L0,4 z" fill="#15781B"/></marker>` +
      `<marker id="aw" markerWidth="4" markerHeight="4" refX="2.05" refY="2" orient="auto"><path d="M0,0 L4,2 L0,4 z" fill="#fff"/></marker></defs>`;
    hints.forEach(([u, best]) => {
      const [a1, b1] = xy(u.slice(0, 2)), [a2, b2] = xy(u.slice(2, 4));
      const L = Math.hypot(a2 - a1, b2 - b1) || 1, vx = (a2 - a1) / L, vy = (b2 - b1) / L, sw = best ? 0.2 : 0.13, e2 = a2 - vx * 0.5, f2 = b2 - vy * 0.5;
      out += `<line x1="${a1}" y1="${b1}" x2="${e2}" y2="${f2}" stroke="rgba(0,0,0,.3)" stroke-width="${sw + 0.07}" stroke-linecap="round"/>` +
        `<line x1="${a1}" y1="${b1}" x2="${e2}" y2="${f2}" stroke="#fff" stroke-width="${sw}" stroke-linecap="round" marker-end="url(#aw)" opacity="${best ? 0.95 : 0.75}"/>`;
    });
    if (!lm) { svg.innerHTML = out; return; }
    const [x1, y1] = xy(lm[0]), [x2, y2] = xy(lm[1]); const dx = x2 - x1, dy = y2 - y1, len = Math.hypot(dx, dy) || 1, ux = dx / len, uy = dy / len;
    svg.innerHTML = out +
      `<circle cx="${x1}" cy="${y1}" r="0.42" fill="rgba(21,120,27,0.18)" stroke="#15781B" stroke-width="0.06" stroke-dasharray="0.12 0.08" opacity="0.9"/>` +
      `<line x1="${x1}" y1="${y1}" x2="${x2 - ux * 0.5}" y2="${y2 - uy * 0.5}" stroke="#15781B" stroke-width="0.17" stroke-linecap="round" marker-end="url(#ah)" opacity="0.8"/>` +
      `<circle cx="${x2}" cy="${y2}" r="0.45" fill="none" stroke="#15781B" stroke-width="0.09" opacity="0.9"/>`;
  }
  function solutionHtml(ex, head) {
    return `<h3>${head}</h3><p>${escf(ex.explain)}</p>` + (ex.accept_san.length > 1 ? `<p>Kabul edilen hamleler: <b>${ex.accept_san.map(escf).join(', ')}</b></p>` : '') +
      `<p>Motor: <b>${escf(ex.best_line)}</b> (${ex.best_cp >= 9000 ? 'mat' : fmt(ex.best_cp / 100)})</p><p>Oyunda: <b>${escf(ex.refute_line)}</b> (${ex.played_cp <= -9000 ? 'mat' : fmt(ex.played_cp / 100)})</p>` + themeLine(ex);
  }
  function themeLine(ex) {
    const t = themesOf(ex); if (!t) return '';
    const nm = (a) => a.filter((k) => THN[k]).map((k) => THN[k]);
    const parts = [nm(t.missed).length ? 'senin kaçırdığın ' + nm(t.missed).join(', ') : '', nm(t.fell).length ? 'rakibin sana uyguladığı ' + nm(t.fell).join(', ') : ''].filter(Boolean);
    return parts.length ? `<p>Temalar: ${esc(parts.join(' · '))}</p>` : '';
  }
  async function userMove(from, to) {
    const ex = list[idx]; sel = null; marks = {}; const t = tok;
    if (SET === 'convert') return convertMove(from, to);
    if (state === 'cont') return contMove(from, to);
    const m = game.move({from, to, promotion: 'q'}); if (!m) { renderBoard(); return; }
    game.undo(); const uci = m.from + m.to + (m.promotion || ''); moved = true;
    const good = ex.accept.includes(uci) || ex.accept.includes(m.from + m.to);
    play(uci); marks = {[from]: good ? 'good' : 'wrong', [to]: good ? 'good' : 'wrong'}; state = 'busy'; renderBoard();
    if (good) {
      if (!recorded) { record(ex.id, tries === 0 && !helped ? 'clean' : 'helped'); recorded = true; }
      const head = (tries === 0 && !helped ? 'Doğru, ilk denemede! ' : 'Doğru! ') + escf(m.san);
      const onMain = ex.best_pv[0] === uci; let rep = onMain ? ex.best_pv[1] : null, gev = onMain ? cpEv(ex.best_cp) : null;
      if (!rep) { fb('ok', `<h3>${head}</h3><p>Rakip düşünüyor…</p>`); const r = await think(game.fen(), 400); if (t !== tok) return; rep = r.best && r.best !== '(none)' ? r.best : null; gev = r.lines[0] ? cpEv(-r.lines[0].cp) : null; }
      timer = setTimeout(() => {
        if (t !== tok) return;
        curEv = gev; let note = ''; if (rep) { const rm = play(rep); note = rm ? `<p class="reply">Rakibin cevabı: <b>${escf(rm.san)}</b></p>` : ''; }
        marks = {};
        if (onMain && ex.best_pv.length > 2) { line = ex.best_pv; lineAt = 2; state = 'cont'; fb('ok', `<h3>${head}</h3>${note}<p>Devam et: sıradaki en iyi hamleyi bul.</p><div class="btns"><button class="btn" data-act="rest">Devamını göster</button><button class="btn" data-act="explain">Açıklamayı göster</button></div>`); renderBoard(); }
        else { state = 'done'; fb('ok', note + solutionHtml(ex, head)); renderBoard(); doneCard('✓ Çözüldü', ''); renderDots(); renderTabs(); }
      }, DELAY);
    } else {
      tries++; if (!recorded) { record(ex.id, 'fail'); recorded = true; }
      const isGame = uci === ex.played_uci;
      let rep = isGame ? ex.played_pv[1] : null, ev = isGame ? ex.played_cp : null;
      const verdict = (rs) => `<h3>${isGame ? 'Oyunda tam olarak bunu oynadın.' : 'Bu değil.'} ${escf(m.san)}</h3><p>${rs ? `Rakip <b>${escf(rs)}</b> ile cevap veriyor; d` : 'D'}eğerlendirme ${ev == null ? '—' : ev <= -9000 ? 'mat oluyorsun' : fmt(ev / 100)}.</p>${tries >= 2 ? `<p>İpucu: ${escf(ex.hint)}</p>` : ''}<div class="btns"><button class="btn pri" data-act="reset">Tekrar dene</button><button class="btn" data-act="solve">Çözümü göster</button></div>`;
      const repSan = () => { if (!rep) return ''; const c = new Chess(game.fen()); const x = c.move({from: rep.slice(0, 2), to: rep.slice(2, 4), promotion: rep[4] || 'q'}); return x ? x.san : ''; };
      wrongMsg = verdict(repSan());
      if (!rep) { const r = await think(game.fen(), 400); if (t !== tok) return; rep = r.best && r.best !== '(none)' ? r.best : null; ev = r.lines[0] ? -r.lines[0].cp : null; wrongMsg = verdict(repSan()); }
      timer = setTimeout(() => {
        if (t !== tok) return;
        wrongMsg = null;
        curEv = cpEv(ev); let rs = ''; if (rep) { const rm = play(rep); rs = rm ? rm.san : ''; }
        state = 'wrong'; renderBoard(); renderDots(); renderTabs();
        fb('no', verdict(rs));
      }, DELAY);
    }
  }
  function contMove(from, to) {
    const ex = list[idx]; const exp = line[lineAt];
    if (!exp || !(exp.slice(0, 4) === from + to)) {
      marks = {[from]: 'wrong', [to]: 'wrong'}; renderBoard();
      fb('no', '<h3>Bu değil.</h3><p>Motorun devamı başka bir hamle. Tekrar dene ya da devamını gör.</p><div class="btns"><button class="btn" data-act="rest">Devamını göster</button><button class="btn" data-act="explain">Açıklamayı göster</button></div>');
      setTimeout(() => { if (state === 'cont') { marks = {}; document.querySelectorAll('#board .wrong').forEach((el) => el.classList.remove('wrong')); } }, 900); return;
    }
    const m = play(exp); lineAt++; marks = {[from]: 'good', [to]: 'good'}; state = 'busy'; renderBoard();
    timer = setTimeout(() => {
      let note = ''; if (lineAt < line.length) { const rm = play(line[lineAt]); lineAt++; if (rm) note = `<p class="reply">Rakibin cevabı: <b>${escf(rm.san)}</b></p>`; }
      marks = {};
      if (lineAt >= line.length) { state = 'done'; renderBoard(); fb('ok', solutionHtml(ex, 'Varyantı tamamladın! ' + escf(m.san))); doneCard('✓ Çözüldü: varyantı tamamladın', ''); renderDots(); renderTabs(); }
      else { state = 'cont'; renderBoard(); fb('ok', `<h3>Doğru! ${escf(m.san)}</h3>${note}<p>Devam et.</p><div class="btns"><button class="btn" data-act="rest">Devamını göster</button><button class="btn" data-act="explain">Açıklamayı göster</button></div>`); }
    }, DELAY);
  }
  function playRest(onDone) {
    state = 'busy';
    const step = () => { if (lineAt >= line.length) { state = 'done'; marks = {}; renderBoard(); if (onDone) onDone(); return; } play(line[lineAt]); lineAt++; marks = {}; renderBoard(); timer = setTimeout(step, DELAY + 250); };
    step();
  }
  function showSolution() {
    const ex = list[idx]; if (!recorded) { record(ex.id, 'fail'); recorded = true; }
    load(true); recorded = true; moved = true; fb('ok', solutionHtml(ex, 'Çözüm')); line = ex.best_pv; lineAt = 0;
    playRest(() => { doneCard('Çözüm gösterildi', 'neutral'); renderDots(); renderTabs(); });
  }
  // ---- convert mode: play the won position out against the engine ----
  async function convertMove(from, to) {
    const ex = list[idx]; const m = game.move({from, to, promotion: 'q'}); if (!m) { renderBoard(); return; }
    game.undo(); play(m.from + m.to + (m.promotion || '')); moved = true; state = 'busy'; renderBoard();
    if (endCheck()) return;
    $('tev').textContent = 'Motor düşünüyor…';
    const t = tok; const r = await think(game.fen(), 800); if (t !== tok) return;
    const ev = r.lines[0] ? cpEv(-r.lines[0].cp) : null; curEv = ev;
    if (r.best && r.best !== '(none)') play(r.best);
    $('tev').textContent = fmt(ev); state = 'play'; renderBoard();
    if (endCheck()) return;
    if (ev != null && ev >= 10) convertEnd('won');
    else if (ev != null && ev <= 0.5) convertEnd('lost');
  }
  function endCheck() {
    if (game.in_checkmate()) { convertEnd(game.turn() === me ? 'lost' : 'won'); return true; }
    if (game.in_draw() || game.in_stalemate() || game.in_threefold_repetition()) { convertEnd('draw'); return true; }
    return false;
  }
  function convertEnd(res) {
    state = 'done'; const ex = list[idx]; record(ex.id, res === 'won' ? 'won' : 'fail'); if (res !== 'won') { prog[ex.id].last = res; }
    fb(res === 'won' ? 'ok' : 'no', res === 'won' ? '<h3>Oyunu bitirdin.</h3><p>Mat ettin ya da avantajı +10\'un üstüne çıkardın.</p>' : '<h3>Avantaj kaçtı.</h3><p>Geri alıp başka bir hamle deneyebilir ya da baştan başlayabilirsin.</p><div class="btns"><button class="btn" data-act="undo">Geri al</button><button class="btn" data-act="reset">Baştan başla</button></div>');
    doneCard(res === 'won' ? '✓ Oyunu bitirdin' : res === 'draw' ? 'Berabere: avantaj kaçtı' : 'Avantaj kaçtı', res === 'won' ? '' : 'bad'); renderDots(); renderTabs();
  }
  // ---- input: drag and click ----
  let drag = null, skipClick = false;
  const canTouch = () => !viewing() && (state === 'play' || state === 'cont');
  $('board').addEventListener('pointerdown', (e) => {
    const el = e.target.closest('.sq'); if (!el || viewing()) return;
    // after a wrong move the first touch puts the position back AND picks up the piece under the finger;
    // the board is redrawn here, so the browser's click for this touch is lost or must be ignored
    let fresh = false;
    if (state === 'busy' && wrongMsg) { const m = wrongMsg; load(true); setFb('no', m); fresh = true; }                  // touched again before the reply came
    else if (state === 'wrong') { const keep = $('fb').innerHTML; load(true); setFb('no', keep); fresh = true; }      // the verdict stays on screen
    if (!canTouch()) return;
    const pc = game.get(el.dataset.sq); if (!pc || pc.color !== me) return;
    if (fresh) { sel = el.dataset.sq; renderBoard(); }
    const r = el.getBoundingClientRect(); const g = document.createElement('div'); g.className = 'ghost cg-wrap'; g.innerHTML = `<piece class="${PIECE[pc.type]} ${pc.color === 'w' ? 'white' : 'black'}"></piece>`; g.style.width = r.width + 'px'; g.style.height = r.width + 'px'; g.hidden = true;
    document.body.append(g); drag = {from: el.dataset.sq, g, w: r.width, moved: false, fresh, x0: e.clientX, y0: e.clientY};
  });
  document.addEventListener('pointermove', (e) => {
    if (!drag) return;
    if (!drag.moved && Math.hypot(e.clientX - drag.x0, e.clientY - drag.y0) > 5) { drag.moved = true; drag.g.hidden = false; sel = drag.from; renderBoard(); }
    if (drag.moved) { e.preventDefault(); drag.g.style.left = (e.clientX - drag.w / 2) + 'px'; drag.g.style.top = (e.clientY - drag.w / 2) + 'px'; }
  }, {passive: false});
  document.addEventListener('pointerup', (e) => {
    if (!drag) return; const d = drag; drag = null; d.g.remove();
    if (!d.moved) { if (d.fresh) { skipClick = true; setTimeout(() => { skipClick = false; }, 60); } return; }   // already selected on pointerdown
    skipClick = true; setTimeout(() => { skipClick = false; }, 60);
    const t = document.elementFromPoint(e.clientX, e.clientY); const el = t && t.closest && t.closest('.sq');
    if (el && el.dataset.sq !== d.from && canTouch()) userMove(d.from, el.dataset.sq); else { sel = null; renderBoard(); }
  });
  document.addEventListener('pointercancel', () => { if (drag) { drag.g.remove(); drag = null; renderBoard(); } });
  $('board').addEventListener('click', (e) => {
    if (skipClick) return; const el = e.target.closest('.sq'); if (!el) return;
    if (viewing()) { hi = hist.length - 1; renderBoard(); return; }
    if (state === 'busy' && wrongMsg) { const m = wrongMsg; load(true); setFb('no', m); }
    else if (state === 'wrong') { const keep = $('fb').innerHTML; load(true); setFb('no', keep); }
    if (!canTouch()) return;
    const sq = el.dataset.sq; const pc = game.get(sq);
    if (sel && sq !== sel && !(pc && pc.color === me)) { userMove(sel, sq); return; }
    sel = pc && pc.color === me ? (sel === sq ? null : sq) : null; renderBoard();
  });
  $('fb').addEventListener('click', (e) => {
    const b = e.target.closest('[data-act]'); if (!b) return; const a = b.dataset.act;
    if (a === 'reset') load(SET !== 'convert');
    if (a === 'solve') showSolution();
    if (a === 'explain') fb('ok', solutionHtml(list[idx], 'Açıklama') + (state === 'cont' ? '<p>İstersen devam edebilirsin.</p>' : ''));
    if (a === 'rest' && state === 'cont') playRest(() => { fb('ok', solutionHtml(list[idx], 'Varyantın devamı')); doneCard('✓ Çözüldü', ''); renderDots(); renderTabs(); });
    if (a === 'undo') {
      stopAll(); hideCard(); tok++; let n = 0;
      if (game.history().length) { game.undo(); n++; if (game.turn() !== me && game.history().length) { game.undo(); n++; } }
      hist = hist.slice(0, Math.max(1, hist.length - n)); hi = hist.length - 1; curEv = hist[hi].ev; $('tev').textContent = fmt(curEv);
      state = 'play'; $('fb').className = 'fb'; renderBoard();
    }
  });
  $('hintBtn').addEventListener('click', async () => {
    const ex = list[idx];
    if (SET === 'convert') { if (state !== 'play') return; helped = true; $('tev').textContent = 'Motor senin için düşünüyor…'; const t = tok, f0 = game.fen(); const r = await think(f0, 1200); if (t !== tok || game.fen() !== f0) return; $('tev').textContent = r.lines[0] ? fmt(r.lines[0].cp / 100) : ''; if (r.best) { marks = {[r.best.slice(0, 2)]: 'hint', [r.best.slice(2, 4)]: 'hint'}; renderBoard(); } return; }
    if (state === 'play' || state === 'wrong') { helped = true; fb('hint', `<h3>İpucu</h3><p>${escf(ex.hint)}</p>`); }
  });
  $('eng').checked = ENG;
  $('eng').addEventListener('change', () => { ENG = $('eng').checked; LS.set('eng', ENG); if (game) renderBoard(); });
  $('solBtn').addEventListener('click', () => { if (SET !== 'convert') showSolution(); });
  $('resetBtn').addEventListener('click', () => load(true));
  $('doneNext').addEventListener('click', () => { hideCard(); idx = idx < list.length - 1 ? idx + 1 : 0; load(); });
  $('doneStay').addEventListener('click', hideCard);
  $('prevBtn').addEventListener('click', () => { if (idx > 0) { idx--; load(); } });
  $('nextBtn').addEventListener('click', () => { if (idx < list.length - 1) { idx++; load(); } });
  const back = () => { if (hi > 0) { hi--; sel = null; renderBoard(); } };
  const fwd = () => { if (viewing()) { hi++; renderBoard(); } else if (state === 'done' && line.length && lineAt < line.length) { play(line[lineAt]); lineAt++; renderBoard(); } };
  $('backBtn').addEventListener('click', back); $('fwdBtn').addEventListener('click', fwd);
  document.addEventListener('keydown', (e) => {
    if ($('train').hidden || (e.target.closest && e.target.closest('input,textarea,select'))) return;
    if (e.key === 'ArrowLeft') { e.preventDefault(); back(); }
    if (e.key === 'ArrowRight') { e.preventDefault(); fwd(); }
  });
  // "more below" button: visible while there is content under the fold
  const more = $('moreBtn');
  const updMore = () => { const left = document.documentElement.scrollHeight - (window.scrollY + window.innerHeight); more.hidden = left < 120 || !$('work').hidden; };
  window.addEventListener('scroll', updMore, {passive: true}); window.addEventListener('resize', updMore);
  if (window.ResizeObserver) new ResizeObserver(updMore).observe(document.body);
  more.addEventListener('click', () => window.scrollBy({top: Math.round(window.innerHeight * 0.8), behavior: reduce ? 'auto' : 'smooth'}));
  show('start'); updMore();
  liCallback().catch(() => {});
}
