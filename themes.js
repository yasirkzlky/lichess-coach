// Lichess bulmaca temaları: bir taktik satırını Lichess'in tema adlarıyla etiketler.
// Tanımlar Lichess'in açık kaynak bulmaca etiketleyicisini (ornicar/lichess-puzzler, tagger/cook.py) izler;
// burada chess.js ile tarayıcıda çalışacak şekilde yeniden yazıldı.
// Lisans: AGPL-3.0 (lichess-puzzler'dan türetilmiştir).
// Satır, Lichess bulmacalarındaki gibi taktiğe izin veren hamleyle başlar; sonra çözen tarafın hamleleri gelir.
(function (root) {
  const FILES = 'abcdefgh';
  const VAL = {p: 1, n: 3, b: 3, r: 5, q: 9, k: 99}, KV = {p: 1, n: 3, b: 3, r: 5, q: 9, k: 99}, IDX = {p: 1, n: 2, b: 3, r: 4, q: 5, k: 6};
  const RAY = ['q', 'r', 'b'];
  const col = (pc) => pc === pc.toUpperCase() ? 'w' : 'b', typ = (pc) => pc.toLowerCase(), opp = (c) => c === 'w' ? 'b' : 'w';
  const fi = (s) => FILES.indexOf(s[0]), ra = (s) => +s[1], sq = (f, r) => f >= 0 && f < 8 && r >= 1 && r <= 8 ? FILES[f] + r : null;

  function boardMap(fen) { const p = {}; fen.split(' ')[0].split('/').forEach((row, i) => { let f = 0; for (const ch of row) { if (/\d/.test(ch)) f += +ch; else { p[FILES[f] + (8 - i)] = ch; f++; } } }); return p; }
  function attacks(map, s) {
    const pc = map[s]; if (!pc) return []; const t = typ(pc), c = col(pc), f = fi(s), r = ra(s), out = [];
    const add = (ff, rr) => { const x = sq(ff, rr); if (x) out.push(x); };
    const ray = (df, dr) => { let ff = f + df, rr = r + dr; for (;;) { const x = sq(ff, rr); if (!x) break; out.push(x); if (map[x]) break; ff += df; rr += dr; } };
    if (t === 'p') { const d = c === 'w' ? 1 : -1; add(f - 1, r + d); add(f + 1, r + d); }
    if (t === 'n') [[1, 2], [2, 1], [-1, 2], [-2, 1], [1, -2], [2, -1], [-1, -2], [-2, -1]].forEach(([a, b]) => add(f + a, r + b));
    if (t === 'k') for (let a = -1; a <= 1; a++) for (let b = -1; b <= 1; b++) if (a || b) add(f + a, r + b);
    if (t === 'b' || t === 'q') [[1, 1], [1, -1], [-1, 1], [-1, -1]].forEach(([a, b]) => ray(a, b));
    if (t === 'r' || t === 'q') [[1, 0], [-1, 0], [0, 1], [0, -1]].forEach(([a, b]) => ray(a, b));
    return out;
  }
  const idx = (s) => (ra(s) - 1) * 8 + fi(s);
  const attackers = (map, c, s) => Object.keys(map).filter((x) => col(map[x]) === c && attacks(map, x).includes(s)).sort((a, b) => idx(a) - idx(b));
  const kingOf = (map, c) => Object.keys(map).find((x) => map[x] === (c === 'w' ? 'K' : 'k'));
  function between(a, b) {
    const df = fi(b) - fi(a), dr = ra(b) - ra(a);
    if (!(df === 0 || dr === 0 || Math.abs(df) === Math.abs(dr)) || (df === 0 && dr === 0)) return [];
    const sf = Math.sign(df), sr = Math.sign(dr), out = []; let f = fi(a) + sf, r = ra(a) + sr;
    while (f !== fi(b) || r !== ra(b)) { out.push(FILES[f] + r); f += sf; r += sr; }
    return out;
  }
  // squares of the pin line (king exclusive, pinner inclusive) if the piece on s is pinned to its king, else null
  function pinLine(map, s) {
    const pc = map[s]; if (!pc) return null; const c = col(pc), k = kingOf(map, c); if (!k || k === s) return null;
    const df = Math.sign(fi(s) - fi(k)), dr = Math.sign(ra(s) - ra(k));
    if (!(fi(s) === fi(k) || ra(s) === ra(k) || Math.abs(fi(s) - fi(k)) === Math.abs(ra(s) - ra(k)))) return null;
    if (between(k, s).some((x) => map[x])) return null;
    const line = between(k, s).concat([s]); let f = fi(s) + df, r = ra(s) + dr;
    for (;;) {
      const x = sq(f, r); if (!x) return null; line.push(x);
      if (map[x]) { const p = map[x]; if (col(p) === c) return null; const t = typ(p), diag = df !== 0 && dr !== 0; return (t === 'q' || (diag ? t === 'b' : t === 'r')) ? line : null; }
      f += df; r += dr;
    }
  }
  function defended(map, pc, s) {
    if (attackers(map, col(pc), s).length) return true;
    for (const a of attackers(map, opp(col(pc)), s)) if (RAY.includes(typ(map[a]))) { const m = Object.assign({}, map); delete m[a]; if (attackers(m, col(pc), s).length) return true; }
    return false;
  }
  const hanging = (map, pc, s) => !defended(map, pc, s);
  const lowerTaker = (map, pc, s) => attackers(map, opp(col(pc)), s).some((a) => typ(map[a]) !== 'k' && VAL[typ(map[a])] < VAL[typ(pc)]);
  function badSpot(map, s) { const pc = map[s]; return attackers(map, opp(col(pc)), s).length > 0 && (hanging(map, pc, s) || lowerTaker(map, pc, s)); }
  const mat = (map, c) => Object.values(map).reduce((a, p) => a + (col(p) === c && typ(p) !== 'k' ? VAL[typ(p)] : 0), 0);
  const mdiff = (map, c) => mat(map, c) - mat(map, opp(c));
  function trapped(fen, s) {
    const g = new Chess(fen), map = boardMap(fen), pc = map[s];
    if (!pc || g.in_check() || pinLine(map, s) || ['p', 'k'].includes(typ(pc)) || !badSpot(map, s)) return false;
    for (const m of g.moves({square: s, verbose: true})) {
      if (m.captured && VAL[m.captured] >= VAL[typ(pc)]) return false;
      g.move(m); const ok = badSpot(boardMap(g.fen()), m.to); g.undo();
      if (!ok) return false;
    }
    return true;
  }
  const collinear3 = (a, b, c) => { const [r1, f1, r2, f2, r3, f3] = [ra(a), fi(a), ra(b), fi(b), ra(c), fi(c)]; return (r1 === r2 && r2 === r3) || (f1 === f2 && f2 === f3) || (r1 - f1 === r2 - f2 && r2 - f2 === r3 - f3) || (r1 + f1 === r2 + f2 && r2 + f2 === r3 + f3); };

  // the line: ml[i] = one move with the boards before (pb) and after (b)
  function build(fen0, ucis) {
    const g = new Chess(fen0), ml = [];
    for (const u of ucis) {
      const before = g.fen(), pb = boardMap(before), legalBefore = g.moves().length;
      const m = g.move({from: u.slice(0, 2), to: u.slice(2, 4), promotion: u[4] || undefined}); if (!m) break;
      const after = g.fen(), b = boardMap(after), side = g.turn(), k = kingOf(b, side);
      ml.push({from: m.from, to: m.to, promo: m.promotion || null, type: m.promotion || m.piece, mover: m.color, capture: !!m.captured,
        castle: /[kq]/.test(m.flags), pb, b, before, after, legalBefore, check: g.in_check(), mate: g.in_checkmate(), checkers: k ? attackers(b, opp(side), k) : []});
    }
    return ml;
  }

  // ---------- the themes ----------
  const pl = (z) => z.ml.filter((_, i) => i % 2 === 1);
  const T = {
    hangingPiece(z) {
      const [n0, n1] = z.ml; const cap = n0.b[n1.to];
      if (n0.check && (!cap || typ(cap) === 'p')) return false;
      if (cap && typ(cap) !== 'p' && hanging(n0.b, cap, n1.to)) {
        const oc = n0.pb[n0.to];
        if (oc && VAL[typ(oc)] >= VAL[typ(cap)] && n0.to === n1.to) return false;
        if (z.ml.length < 4) return true;
        if (mdiff(z.ml[3].b, z.pov) >= mdiff(z.ml[1].b, z.pov)) return true;
      }
      return false;
    },
    fork(z) {
      for (const n of pl(z).slice(0, -1)) {
        if (badSpot(n.b, n.to)) continue; let k = 0;
        for (const s of attacks(n.b, n.to)) {
          const p = n.b[s]; if (!p || col(p) === z.pov || typ(p) === 'p') continue;
          if (KV[typ(p)] > KV[n.type] || (hanging(n.b, p, s) && !attackers(n.b, opp(z.pov), n.to).includes(s))) k++;
        }
        if (k > 1) return true;
      }
      return false;
    },
    pin(z) {
      for (const n of pl(z)) {
        const b = n.b;
        for (const s of Object.keys(b)) {
          const p = b[s]; if (col(p) === z.pov) continue; const line = pinLine(b, s); if (!line) continue;
          for (const a of attacks(b, s)) { const t = b[a]; if (t && col(t) === z.pov && !line.includes(a) && (VAL[typ(t)] > VAL[typ(p)] || hanging(b, t, a))) return true; }
          for (const a of attackers(b, z.pov, s)) {
            if (!line.includes(a)) continue;
            if (VAL[typ(p)] > VAL[typ(b[a])]) return true;
            if (hanging(b, p, s) && !attackers(b, opp(z.pov), a).includes(s) && attacks(b, s).some((x) => !line.includes(x) && !(b[x] && col(b[x]) === col(p)))) return true;
          }
        }
      }
      return false;
    },
    skewer(z) {
      for (const n of pl(z).slice(1)) {
        const prev = z.ml[z.ml.indexOf(n) - 1], cap = n.pb[n.to];
        if (cap && RAY.includes(n.type) && !n.mate) {
          if (prev.to === n.to || !between(n.from, n.to).includes(prev.from)) continue;
          if (KV[prev.type] > KV[typ(cap)] && badSpot(prev.b, n.to)) return true;
        }
      }
      return false;
    },
    discoveredCheck(z) { return pl(z).some((n) => n.checkers.length && !n.checkers.includes(n.to)); },
    discoveredAttack(z) {
      if (T.discoveredCheck(z)) return true;
      for (const n of pl(z).slice(1)) {
        const i = z.ml.indexOf(n), op = z.ml[i - 1], prev = z.ml[i - 2];
        if (n.capture) {
          if (op.to === n.to) return false;
          if (between(n.from, n.to).includes(prev.from) && n.to !== prev.to && n.from !== prev.to && !prev.castle) return true;
        }
      }
      return false;
    },
    doubleCheck(z) { return pl(z).some((n) => n.checkers.length > 1); },
    sacrifice(z) {
      const d = z.ml.map((n) => mdiff(n.b, z.pov)), d0 = d[0];
      for (const x of d.filter((_, i) => i % 2 === 1).slice(1)) if (x - d0 <= -2) return !z.ml.filter((_, i) => i % 2 === 0).slice(1).some((n) => n.promo);
      return false;
    },
    trappedPiece(z) {
      for (const n of pl(z).slice(1)) {
        let s = n.to; const cap = n.pb[s];
        if (cap && typ(cap) !== 'p') { const i = z.ml.indexOf(n), prev = z.ml[i - 1]; if (prev.to === s) s = prev.from; if (trapped(prev.before, s)) return true; }
      }
      return false;
    },
    deflection(z) {
      for (const n of pl(z).slice(1)) {
        const cp = n.pb[n.to];
        if (cp || n.promo) {
          if (cp && KV[typ(cp)] > KV[n.type]) continue;
          const i = z.ml.indexOf(n), op = z.ml[i - 1], gp = z.ml[i - 2], s = n.to, pc = gp.pb[gp.to];
          if ((!pc || VAL[typ(pc)] < IDX[gp.type]) && s !== op.to && s !== gp.to && (op.to === gp.to || gp.check)
              && (attacks(gp.b, op.from).includes(s) || (n.promo && fi(n.to) === fi(op.from) && attacks(gp.b, op.from).includes(n.from)))
              && !attacks(op.b, op.to).includes(s)) return true;
        }
      }
      return false;
    },
    attraction(z) {
      for (let i = 1; i < z.ml.length; i++) {
        const n = z.ml[i]; if (n.mover !== z.pov) continue;
        const r = z.ml[i + 1];
        if (r && r.to === n.to && ['k', 'q', 'r'].includes(r.type)) {
          const t = r.to, nn = z.ml[i + 2];
          if (nn && attackers(nn.b, z.pov, t).includes(nn.to)) {
            if (r.type === 'k') return true;
            const n3 = z.ml[i + 4]; if (n3 && n3.to === t) return true;
          }
        }
      }
      return false;
    },
    intermezzo(z) {
      for (const n of pl(z).slice(1)) {
        if (!n.capture) continue;
        const i = z.ml.indexOf(n), op = z.ml[i - 1], pp = z.ml[i - 2], s = n.to;
        if (!attackers(pp.b, opp(z.pov), s).includes(op.from) && pp.to !== s) {
          const po = z.ml[i - 3]; if (!po) return false;
          return po.to === s && po.capture && new Chess(po.after).moves({verbose: true}).some((m) => m.from === n.from && m.to === n.to);
        }
      }
      return false;
    },
    xRayAttack(z) {
      for (const n of pl(z).slice(1)) {
        if (!n.capture) continue;
        const i = z.ml.indexOf(n), op = z.ml[i - 1], pp = z.ml[i - 2];
        if (op.to !== n.to || op.type === 'k' || pp.to !== op.to) continue;
        if (between(n.from, n.to).includes(op.from)) return true;
      }
      return false;
    },
    clearance(z) {
      for (const n of pl(z).slice(1)) {
        if (n.pb[n.to]) continue;
        const p = n.b[n.to]; if (!p || !RAY.includes(typ(p))) continue;
        const i = z.ml.indexOf(n), op = z.ml[i - 1], prev = z.ml[i - 2];
        if (prev.promo || prev.to === n.from || prev.to === n.to || op.check || (n.check && op.type === 'k')) continue;
        if (prev.from === n.to || between(n.from, n.to).includes(prev.from)) {
          if (!prev.pb[prev.to] || badSpot(prev.b, prev.to)) return true;
        }
      }
      return false;
    },
    interference(z) {
      for (const n of pl(z).slice(1)) {             // the opponent's own piece blocks its defender
        const i = z.ml.indexOf(n), op = z.ml[i - 1], cap = n.pb[n.to];
        if (cap && hanging(n.pb, cap, n.to)) {
          const ib = z.ml[i - 2].b, d = attackers(ib, col(cap), n.to)[0];
          if (d && RAY.includes(typ(ib[d])) && between(n.to, d).includes(op.to)) return true;
        }
      }
      for (const n of pl(z).slice(1)) {             // the solver's piece blocks the defender
        const i = z.ml.indexOf(n), op = z.ml[i - 1], cap = n.pb[n.to];
        if (cap && n.to !== op.to && hanging(n.pb, cap, n.to) && i >= 3) {
          const ib = z.ml[i - 3].b, d = attackers(ib, col(cap), n.to)[0];
          if (d && RAY.includes(typ(ib[d])) && between(n.to, d).includes(z.ml[i - 2].to)) return true;
        }
      }
      return false;
    },
    capturingDefender(z) {
      for (const n of pl(z).slice(1)) {
        const i = z.ml.indexOf(n), op = z.ml[i - 1], cap = n.pb[n.to];
        if (n.mate || (cap && n.type !== 'k' && VAL[typ(cap)] <= VAL[n.type] && hanging(n.pb, cap, n.to) && op.to !== n.to)) {
          const prev = z.ml[i - 2];
          if (!prev.check && prev.to !== n.from) {
            const ib = prev.pb, ds = prev.to, d = ib[ds];
            if (d && attackers(ib, col(d), n.to).includes(ds) && !new Chess(prev.before).in_check()) return true;
          }
        }
      }
      return false;
    },
    collinearMove(z) {
      for (const n of pl(z)) {
        if (!RAY.includes(n.type) || n.capture) continue;
        const pb = n.pb, f = n.from, t = n.to;
        for (const s of attacks(pb, f)) {
          const p = pb[s]; if (!p || col(p) === z.pov || !RAY.includes(typ(p)) || !collinear3(f, s, t)) continue;
          const ortho = ra(f) === ra(s) || fi(f) === fi(s);
          if ((ortho && typ(p) === 'b') || (!ortho && typ(p) === 'r')) continue;
          if (new Chess(n.before).moves({verbose: true}).some((m) => m.from === f && m.to === s)) return true;
        }
      }
      return false;
    },
    exposedKing(z) {
      const b = z.ml[0].b, k = kingOf(b, opp(z.pov)); if (!k) return false;
      const dir = z.pov === 'w' ? -1 : 1, r = ra(k), f = fi(k);
      if (z.pov === 'w' ? r < 6 : r > 3) return false;
      const near = [sq(f, r + dir), sq(f - 1, r), sq(f - 1, r + dir), sq(f + 1, r), sq(f + 1, r + dir)].filter(Boolean);
      if (near.some((s) => b[s] === (z.pov === 'w' ? 'p' : 'P'))) return false;
      return pl(z).slice(1, -1).some((n) => n.check);
    },
  };

  // where the solver's gain is in hand (as Lichess puzzles end); at most five solver moves
  function cut(fen, pv) {
    const g = new Chess(fen), pov = g.turn(), d0 = mdiff(boardMap(fen), pov); let i = 0;
    for (; i < Math.min(pv.length, 10); i++) {
      const u = pv[i]; if (!g.move({from: u.slice(0, 2), to: u.slice(2, 4), promotion: u[4] || undefined})) break;
      if (g.in_checkmate()) return pv.slice(0, i + 1);
      if (i % 2 === 0 && mdiff(boardMap(g.fen()), pov) - d0 >= 2) {
        if (i + 1 >= pv.length) return pv.slice(0, i + 1);
        const h = new Chess(g.fen()); const v = pv[i + 1];
        if (h.move({from: v.slice(0, 2), to: v.slice(2, 4), promotion: v[4] || undefined}) && mdiff(boardMap(h.fen()), pov) - d0 >= 2) return pv.slice(0, i + 1);
      }
    }
    const n = Math.min(i, 5); return pv.slice(0, n % 2 ? n : Math.max(1, n - 1));
  }

  // fen0: the position before the move that allowed the tactic; ucis: that move, then the solver's line
  function tag(fen0, ucis) {
    const ml = build(fen0, ucis); if (ml.length < 2) return [];
    const z = {ml, pov: ml[1].mover}, out = [];
    if (ml[ml.length - 1].mate) out.push('mate', 'mateIn' + Math.min(5, Math.floor(ml.length / 2)));
    for (const k of Object.keys(T)) { try { if (T[k](z)) out.push(k); } catch (e) { /* a test that cannot run on this line says no */ } }
    return out;
  }
  const api = {tag, cut};
  if (typeof module !== 'undefined' && module.exports) module.exports = api; else root.Themes = api;
})(typeof window !== 'undefined' ? window : this);
