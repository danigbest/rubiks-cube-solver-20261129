// Rubik's Cube solver — Kociemba two-phase search, written from scratch.
// One run answers a whole set: it reads /input/<id>/cube.txt (54 facelets,
// Kociemba order U R F D L B) and writes /output/<id>/solution.txt with a
// move string in the half-turn metric. The search budgets work by counting
// nodes, never by the clock, so two runs write the same bytes.
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

// ---------- cube model ----------
// Faces U R F D L B; corners URF UFL ULB UBR DFR DLF DBL DRB; edges
// UR UF UL UB DR DF DL DB FR FL BL BR. A cubie state is cp/co (8 corners)
// and ep/eo (12 edges). A move is face*3+power (power 0 quarter, 1 half,
// 2 counter-quarter); applying m to a state sends position `to` the cubie
// that was at m.cp[to] / m.ep[to], twisting it by m.co[to] / m.eo[to].
const FACES = 'URFDLB';
const CN = ['URF', 'UFL', 'ULB', 'UBR', 'DFR', 'DLF', 'DBL', 'DRB'];
const EN = ['UR', 'UF', 'UL', 'UB', 'DR', 'DF', 'DL', 'DB', 'FR', 'FL', 'BL', 'BR'];
const f = (face, n) => 9 * FACES.indexOf(face) + n - 1;
const CF = [
  [f('U', 9), f('R', 1), f('F', 3)], [f('U', 7), f('F', 1), f('L', 3)],
  [f('U', 1), f('L', 1), f('B', 3)], [f('U', 3), f('B', 1), f('R', 3)],
  [f('D', 3), f('F', 9), f('R', 7)], [f('D', 1), f('L', 9), f('F', 7)],
  [f('D', 7), f('B', 9), f('L', 7)], [f('D', 9), f('R', 9), f('B', 7)],
];
const EF = [
  [f('U', 6), f('R', 2)], [f('U', 8), f('F', 2)], [f('U', 4), f('L', 2)], [f('U', 2), f('B', 2)],
  [f('D', 6), f('R', 8)], [f('D', 2), f('F', 8)], [f('D', 4), f('L', 8)], [f('D', 8), f('B', 8)],
  [f('F', 6), f('R', 4)], [f('F', 4), f('L', 6)], [f('B', 6), f('L', 4)], [f('B', 4), f('R', 6)],
];
// The six quarter turns, as the cube's geometry fixes them: for each, the
// corner/edge that moves into each position and the twist it gains.
const BASIC = [
  { cp: [3, 0, 1, 2, 4, 5, 6, 7], co: [0, 0, 0, 0, 0, 0, 0, 0], ep: [3, 0, 1, 2, 4, 5, 6, 7, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  { cp: [4, 1, 2, 0, 7, 5, 6, 3], co: [2, 0, 0, 1, 1, 0, 0, 2], ep: [8, 1, 2, 3, 11, 5, 6, 7, 4, 9, 10, 0], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  { cp: [1, 5, 2, 3, 0, 4, 6, 7], co: [1, 2, 0, 0, 2, 1, 0, 0], ep: [0, 9, 2, 3, 4, 8, 6, 7, 1, 5, 10, 11], eo: [0, 1, 0, 0, 0, 1, 0, 0, 1, 1, 0, 0] },
  { cp: [0, 1, 2, 3, 5, 6, 7, 4], co: [0, 0, 0, 0, 0, 0, 0, 0], ep: [0, 1, 2, 3, 5, 6, 7, 4, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  { cp: [0, 2, 6, 3, 4, 1, 5, 7], co: [0, 1, 2, 0, 0, 2, 1, 0], ep: [0, 1, 10, 3, 4, 5, 9, 7, 8, 2, 6, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  { cp: [0, 1, 3, 7, 4, 5, 2, 6], co: [0, 0, 1, 2, 0, 0, 2, 1], ep: [0, 1, 2, 11, 4, 5, 6, 10, 8, 9, 3, 7], eo: [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 1, 1] },
];
// All 18 moves: quarter turn composed with itself for half and counter.
function compose(a, b) {
  const cp = new Array(8), co = new Array(8), ep = new Array(12), eo = new Array(12);
  for (let t = 0; t < 8; t++) { cp[t] = a.cp[b.cp[t]]; co[t] = (a.co[b.cp[t]] + b.co[t]) % 3; }
  for (let t = 0; t < 12; t++) { ep[t] = a.ep[b.ep[t]]; eo[t] = (a.eo[b.ep[t]] + b.eo[t]) % 2; }
  return { cp, co, ep, eo };
}
const MOVES = [];
for (let face = 0; face < 6; face++) {
  const q = BASIC[face];
  MOVES.push(q, compose(q, q), compose(compose(q, q), q));
}
const moveName = (m) => FACES[(m / 3) | 0] + ['', '2', "'"][m % 3];
const invMove = (m) => (m - (m % 3)) + (2 - (m % 3));

function faceletsToCube(s) {
  const cp = new Array(8), co = new Array(8), ep = new Array(12), eo = new Array(12);
  for (let i = 0; i < 8; i++) {
    let ori = 0;
    while (ori < 3 && s[CF[i][ori]] !== 'U' && s[CF[i][ori]] !== 'D') ori++;
    const c0 = s[CF[i][ori]], c1 = s[CF[i][(ori + 1) % 3]], c2 = s[CF[i][(ori + 2) % 3]];
    let j = -1;
    for (let k = 0; k < 8; k++) if (CN[k][0] === c0 && CN[k][1] === c1 && CN[k][2] === c2) { j = k; break; }
    cp[i] = j; co[i] = ori;
  }
  for (let i = 0; i < 12; i++) {
    const a = s[EF[i][0]], b = s[EF[i][1]];
    let j = -1, o = 0;
    for (let k = 0; k < 12; k++) if (EN[k][0] === a && EN[k][1] === b) { j = k; break; }
    if (j < 0) { for (let k = 0; k < 12; k++) if (EN[k][0] === b && EN[k][1] === a) { j = k; break; } o = 1; }
    ep[i] = j; eo[i] = o;
  }
  return { cp, co, ep, eo };
}
function cubeToFacelets(c) {
  const out = new Array(54);
  for (let i = 0; i < 6; i++) out[9 * i + 4] = FACES[i];
  for (let i = 0; i < 8; i++) for (let n = 0; n < 3; n++) out[CF[i][(n + c.co[i]) % 3]] = CN[c.cp[i]][n];
  for (let i = 0; i < 12; i++) for (let n = 0; n < 2; n++) out[EF[i][(n + c.eo[i]) % 2]] = EN[c.ep[i]][n];
  return out.join('');
}
function applyMove(c, m) {
  const mv = MOVES[m];
  const cp = new Array(8), co = new Array(8), ep = new Array(12), eo = new Array(12);
  for (let t = 0; t < 8; t++) { cp[t] = c.cp[mv.cp[t]]; co[t] = (c.co[mv.cp[t]] + mv.co[t]) % 3; }
  for (let t = 0; t < 12; t++) { ep[t] = c.ep[mv.ep[t]]; eo[t] = (c.eo[mv.ep[t]] + mv.eo[t]) % 2; }
  return { cp, co, ep, eo };
}
function applyMoves(c, seq) {
  let cur = c;
  for (const m of seq) cur = applyMove(cur, m);
  return cur;
}
function isSolved(c) {
  for (let i = 0; i < 8; i++) if (c.cp[i] !== i || c.co[i] !== 0) return false;
  for (let i = 0; i < 12; i++) if (c.ep[i] !== i || c.eo[i] !== 0) return false;
  return true;
}
function inverseCube(c) {
  const cp = new Array(8), co = new Array(8), ep = new Array(12), eo = new Array(12);
  for (let i = 0; i < 8; i++) { cp[c.cp[i]] = i; co[c.cp[i]] = (3 - c.co[i]) % 3; }
  for (let i = 0; i < 12; i++) { ep[c.ep[i]] = i; eo[c.ep[i]] = c.eo[i]; }
  return { cp, co, ep, eo };
}

// ---------- coordinates ----------
// twist: corner orientations as a base-3 number over the first 7 corners.
// flip: edge orientations as bits over the first 11 edges.
// slice: which 4 of the 12 edge slots hold a slice edge (FR FL BL BR),
//   ranked as a combination. cpPerm: corner permutation, factorial rank.
// epUD: permutation of the 8 U/D edges among their slots, factorial rank
//   (only meaningful inside the phase-1 subgroup). slicePerm: permutation
//   of the 4 slice edges among the slice slots, factorial rank.
const FACT = [1, 1, 2, 6, 24, 120, 720, 5040, 40320];
const Cnk = (n, k) => {
  if (k < 0 || k > n) return 0;
  let r = 1;
  for (let i = 0; i < k; i++) r = (r * (n - i)) / (i + 1);
  return r;
};
function twistOf(c) {
  let v = 0;
  for (let i = 6; i >= 0; i--) v = v * 3 + c.co[i];
  return v;
}
function flipOf(c) {
  let v = 0;
  for (let i = 10; i >= 0; i--) v = v * 2 + c.eo[i];
  return v;
}
function sliceOf(c) {
  let v = 0, k = 0;
  for (let i = 0; i < 12; i++) if (c.ep[i] >= 8) { v += Cnk(i, k + 1); k++; }
  return v;
}
function permRank(p, n) {
  let v = 0;
  for (let i = 0; i < n; i++) {
    let s = 0;
    for (let j = i + 1; j < n; j++) if (p[j] < p[i]) s++;
    v += s * FACT[n - 1 - i];
  }
  return v;
}
function cpPermOf(c) { return permRank(c.cp, 8); }
function epUDOf(c) { return permRank(c.ep.slice(0, 8), 8); }
function slicePermOf(c) { return permRank(c.ep.slice(8, 12).map((e) => e - 8), 4); }
function permUnrank(v, n) {
  const p = new Array(n), used = new Array(n).fill(false);
  for (let i = 0; i < n; i++) {
    const f = FACT[n - 1 - i];
    let d = (v / f) | 0;
    v -= d * f;
    let k = -1;
    while (d >= 0) { k++; if (!used[k]) d--; }
    p[i] = k; used[k] = true;
  }
  return p;
}

// ---------- move tables ----------
// Each table maps (coordinate, move) to the coordinate after the move, built
// by applying the move to a representative cube of that coordinate.
const P2MOVES = [0, 1, 2, 9, 10, 11, 4, 13, 7, 16]; // U U2 U' D D2 D' R2 L2 F2 B2
function twistRep(v) {
  const co = new Array(8).fill(0);
  let s = 0;
  for (let i = 0; i < 7; i++) { co[i] = v % 3; s += co[i]; v = (v / 3) | 0; }
  co[7] = (3 - (s % 3)) % 3;
  return { cp: [0, 1, 2, 3, 4, 5, 6, 7], co, ep: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11], eo: new Array(12).fill(0) };
}
function flipRep(v) {
  const eo = new Array(12).fill(0);
  let s = 0;
  for (let i = 0; i < 11; i++) { eo[i] = v % 2; s += eo[i]; v = (v / 2) | 0; }
  eo[11] = s % 2;
  return { cp: [0, 1, 2, 3, 4, 5, 6, 7], co: new Array(8).fill(0), ep: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11], eo };
}
function sliceRep(v) {
  const q = [];
  let rem = v;
  for (let k = 3; k >= 0; k--) {
    let qq = k;
    while (Cnk(qq + 1, k + 1) <= rem) qq++;
    q.push(qq); rem -= Cnk(qq, k + 1);
  }
  q.reverse();
  const ep = new Array(12);
  let ui = 0, si = 0, inv = 0;
  const tmp = [];
  for (let i = 0; i < 12; i++) tmp.push(q.includes(i) ? 8 + si++ : ui++);
  for (let i = 0; i < 12; i++) for (let j = i + 1; j < 12; j++) if (tmp[i] > tmp[j]) inv++;
  if (inv % 2 === 1) { const a = tmp.indexOf(0), b = tmp.indexOf(1); tmp[a] = 1; tmp[b] = 0; }
  for (let i = 0; i < 12; i++) ep[i] = tmp[i];
  return { cp: [0, 1, 2, 3, 4, 5, 6, 7], co: new Array(8).fill(0), ep, eo: new Array(12).fill(0) };
}
function cpRep(v) {
  return { cp: permUnrank(v, 8), co: new Array(8).fill(0), ep: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11], eo: new Array(12).fill(0) };
}
function epRep(v) {
  const p = permUnrank(v, 8);
  let inv = 0;
  for (let i = 0; i < 8; i++) for (let j = i + 1; j < 8; j++) if (p[i] > p[j]) inv++;
  const ep = p.concat(inv % 2 === 1 ? [9, 8, 10, 11] : [8, 9, 10, 11]);
  return { cp: [0, 1, 2, 3, 4, 5, 6, 7], co: new Array(8).fill(0), ep, eo: new Array(12).fill(0) };
}
function spRep(v) {
  const p = permUnrank(v, 4).map((e) => e + 8);
  let inv = 0;
  for (let i = 0; i < 4; i++) for (let j = i + 1; j < 4; j++) if (p[i] > p[j]) inv++;
  const ep = (inv % 2 === 1 ? [1, 0, 2, 3, 4, 5, 6, 7] : [0, 1, 2, 3, 4, 5, 6, 7]).concat(p);
  return { cp: [0, 1, 2, 3, 4, 5, 6, 7], co: new Array(8).fill(0), ep, eo: new Array(12).fill(0) };
}
function buildMoveTable(size, moves, rep, coordOf) {
  const t = new Int32Array(size * moves.length);
  for (let v = 0; v < size; v++) {
    const c = rep(v);
    for (let mi = 0; mi < moves.length; mi++) t[v * moves.length + mi] = coordOf(applyMove(c, moves[mi]));
  }
  return t;
}
const ALL18 = [...Array(18).keys()];
let twistM, flipM, sliceM, cpM, epM, spM;
function buildMoveTables() {
  twistM = buildMoveTable(2187, ALL18, twistRep, twistOf);
  flipM = buildMoveTable(2048, ALL18, flipRep, flipOf);
  sliceM = buildMoveTable(495, ALL18, sliceRep, sliceOf);
  cpM = buildMoveTable(40320, P2MOVES, cpRep, cpPermOf);
  epM = buildMoveTable(40320, P2MOVES, epRep, epUDOf);
  spM = buildMoveTable(24, P2MOVES, spRep, slicePermOf);
}

// ---------- pruning tables ----------
// Breadth-first distances from solved, over (coordinate, move) tables.
// Phase 1: flip+slice and twist+slice pairs. Phase 2: corner/slice and
// edge/slice pairs, plus the single-coordinate tables. The solved state is
// index 0 for every coordinate except the slice combination, whose solved
// value is 494: the slice edges sit in the slice positions, the last
// combination, C(8,1)+C(9,2)+C(10,3)+C(11,4). So the phase-1 pair tables
// start their search there, not at 0.
const SLICE_SOLVED = 494;
function bfsPair(sizeA, sizeB, tableA, tableB, moves, start = 0) {
  const n = sizeA * sizeB;
  const dist = new Uint8Array(n).fill(255);
  const q = new Int32Array(n);
  let head = 0, tail = 0;
  dist[start] = 0; q[tail++] = start;
  while (head < tail) {
    const s = q[head++];
    const a = (s / sizeB) | 0, b = s % sizeB, d = dist[s];
    for (let mi = 0; mi < moves.length; mi++) {
      const ns = tableA[a * moves.length + mi] * sizeB + tableB[b * moves.length + mi];
      if (dist[ns] === 255) { dist[ns] = d + 1; q[tail++] = ns; }
    }
  }
  return dist;
}
function bfsSingle(size, table, moves) {
  const dist = new Uint8Array(size).fill(255);
  const q = new Int32Array(size);
  let head = 0, tail = 0;
  dist[0] = 0; q[tail++] = 0;
  while (head < tail) {
    const s = q[head++];
    const d = dist[s];
    for (let mi = 0; mi < moves.length; mi++) {
      const ns = table[s * moves.length + mi];
      if (dist[ns] === 255) { dist[ns] = d + 1; q[tail++] = ns; }
    }
  }
  return dist;
}
let flipSliceP, twistSliceP, cornSliceP, edgeSliceP, cornP, edgeP, sliceP;
function buildPruningTables() {
  flipSliceP = bfsPair(2048, 495, flipM, sliceM, ALL18, SLICE_SOLVED);
  twistSliceP = bfsPair(2187, 495, twistM, sliceM, ALL18, SLICE_SOLVED);
  cornSliceP = bfsPair(40320, 24, cpM, spM, P2MOVES);
  edgeSliceP = bfsPair(40320, 24, epM, spM, P2MOVES);
  cornP = bfsSingle(40320, cpM, P2MOVES);
  edgeP = bfsSingle(40320, epM, P2MOVES);
  sliceP = bfsSingle(24, spM, P2MOVES);
}

// ---------- search ----------
// Kociemba two-phase search. Phase 1 drives the cube into the subgroup
// (corners and edges oriented, slice edges in the slice) with an IDA*
// guided by the flip/slice and twist/slice tables; phase 2 finishes inside
// the subgroup with an IDA* guided by the corner/slice and edge/slice
// tables. The search counts nodes and stops at a fixed node budget, never
// by the clock, so it is deterministic. Consecutive moves never repeat a
// face, and moves on opposite faces run in one fixed order, since those
// commute and the other order would only repeat work.
const MVCP = MOVES.map((m) => m.cp);
const MVEP = MOVES.map((m) => m.ep);
const P2FACES = P2MOVES.map((m) => (m / 3) | 0);
let nodes = 0;
let nodeLimit = 0;
let exhausted = false;
const TMP = new Array(12);
const S = { cp: [0, 1, 2, 3, 4, 5, 6, 7], ep: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11] };
function tick() {
  nodes++;
  if ((nodes & 1023) === 0 && nodes > nodeLimit) exhausted = true;
}
function applyInPlace(m) {
  const cp = MVCP[m], ep = MVEP[m];
  for (let i = 0; i < 8; i++) TMP[i] = S.cp[cp[i]];
  for (let i = 0; i < 8; i++) S.cp[i] = TMP[i];
  for (let i = 0; i < 12; i++) TMP[i] = S.ep[ep[i]];
  for (let i = 0; i < 12; i++) S.ep[i] = TMP[i];
}
function h1(tw, fl, sl) {
  const a = flipSliceP[fl * 495 + sl], b = twistSliceP[tw * 495 + sl];
  return a > b ? a : b;
}
function h2(cp, ep, sp) {
  const a = cornSliceP[cp * 24 + sp], b = edgeSliceP[ep * 24 + sp];
  return a > b ? a : b;
}
let bestLen = Infinity;
let bestSeq = null;
// Phase 2: shortest sequence (as P2MOVES indices) solving the subgroup
// state, of length at most maxLen, or null. Iterative deepening, so the
// first length that answers is the shortest one there is.
function solvePhase2(cp0, ep0, sp0, maxLen) {
  const h0 = h2(cp0, ep0, sp0);
  if (h0 > maxLen) return null;
  for (let lim = h0; lim <= maxLen; lim++) {
    const path = [];
    if (dfs2(cp0, ep0, sp0, 0, lim, -1, path)) return path;
    if (exhausted) return null;
  }
  return null;
}
function dfs2(cp, ep, sp, depth, lim, prevFace, path) {
  tick();
  if (exhausted) return false;
  const h = h2(cp, ep, sp);
  if (depth + h > lim) return false;
  if (h === 0) return true;
  for (let mi = 0; mi < 10; mi++) {
    const face = P2FACES[mi];
    if (face === prevFace) continue;
    if ((face === 3 && prevFace === 0) || (face === 4 && prevFace === 1) || (face === 5 && prevFace === 2)) continue;
    const ncp = cpM[cp * 10 + mi], nep = epM[ep * 10 + mi], nsp = spM[sp * 10 + mi];
    path.push(mi);
    if (dfs2(ncp, nep, nsp, depth + 1, lim, face, path)) return true;
    path.pop();
    if (exhausted) return false;
  }
  return false;
}
// Phase 1: IDA* over the 18 moves. At every subgroup state reached, phase 2
// runs with whatever room the best solution so far leaves, and the best
// total only ever shrinks.
function dfs1(tw, fl, sl, depth, lim, prevFace, path) {
  tick();
  if (exhausted) return;
  const h = h1(tw, fl, sl);
  if (depth + h > lim) return;
  if (h === 0) {
    const cp = permRank(S.cp, 8);
    const ep = permRank(S.ep.slice(0, 8), 8);
    const sp = permRank(S.ep.slice(8, 12).map((e) => e - 8), 4);
    const room = bestLen === Infinity ? 18 : bestLen - depth - 1;
    if (room >= h2(cp, ep, sp)) {
      const p2 = solvePhase2(cp, ep, sp, room);
      if (p2 !== null) {
        const total = depth + p2.length;
        if (total < bestLen) {
          bestLen = total;
          bestSeq = path.concat(p2.map((mi) => P2MOVES[mi]));
        }
      }
    }
    if (exhausted) return;
  }
  if (depth === lim) return;
  for (let m = 0; m < 18; m++) {
    const face = (m / 3) | 0;
    if (face === prevFace) continue;
    if ((face === 3 && prevFace === 0) || (face === 4 && prevFace === 1) || (face === 5 && prevFace === 2)) continue;
    if (bestLen !== Infinity && depth + 1 >= bestLen) continue;
    applyInPlace(m);
    path.push(m);
    dfs1(twistM[tw * 18 + m], flipM[fl * 18 + m], sliceM[sl * 18 + m], depth + 1, lim, face, path);
    path.pop();
    applyInPlace(invMove(m));
    if (exhausted) return;
  }
}
// One variant: the cube as given, searched to a node budget. Returns the
// shortest move sequence found (move numbers), or null.
function solveVariant(cube, budget) {
  const tw0 = twistOf(cube), fl0 = flipOf(cube), sl0 = sliceOf(cube);
  bestLen = Infinity; bestSeq = null;
  nodeLimit = nodes + budget;
  exhausted = false;
  for (let i = 0; i < 8; i++) S.cp[i] = cube.cp[i];
  for (let i = 0; i < 12; i++) S.ep[i] = cube.ep[i];
  const h0 = h1(tw0, fl0, sl0);
  for (let lim = h0; lim <= 13 && !exhausted; lim++) {
    dfs1(tw0, fl0, sl0, 0, lim, -1, []);
    if (bestLen <= 15) break;
  }
  exhausted = false;
  return bestSeq;
}
// ---------- whole-cube rotations ----------
// A rotation moves every facelet; P lists, for each of the 54 facelet
// positions, which old facelet sits there after the turn. rhoInv maps a
// face of the rotated cube back to the face it came from, so a solution of
// the rotated cube turns into one of the cube as given by relabelling its
// faces; the power of each move is unchanged. rotX tips the top toward the
// viewer (U->F), rotY turns it left (F->R), rotZ rolls it right (R->U).
const ROTS = [
  { p: [53, 52, 51, 50, 49, 48, 47, 46, 45, 11, 14, 17, 10, 13, 16, 9, 12, 15, 0, 1, 2, 3, 4, 5, 6, 7, 8, 18, 19, 20, 21, 22, 23, 24, 25, 26, 42, 39, 36, 43, 40, 37, 44, 41, 38, 35, 34, 33, 32, 31, 30, 29, 28, 27], inv: [5, 1, 0, 2, 4, 3] },
  { p: [2, 5, 8, 1, 4, 7, 0, 3, 6, 18, 19, 20, 21, 22, 23, 24, 25, 26, 36, 37, 38, 39, 40, 41, 42, 43, 44, 33, 30, 27, 34, 31, 28, 35, 32, 29, 45, 46, 47, 48, 49, 50, 51, 52, 53, 9, 10, 11, 12, 13, 14, 15, 16, 17], inv: [0, 2, 4, 3, 5, 1] },
  { p: [11, 14, 17, 10, 13, 16, 9, 12, 15, 29, 32, 35, 28, 31, 34, 27, 30, 33, 20, 23, 26, 19, 22, 25, 18, 21, 24, 38, 41, 44, 37, 40, 43, 36, 39, 42, 2, 5, 8, 1, 4, 7, 0, 3, 6, 51, 48, 45, 52, 49, 46, 53, 50, 47], inv: [1, 3, 2, 4, 0, 5] },
];
function rotateCube(cube, p) {
  const fl = cubeToFacelets(cube).split('');
  const nf = new Array(54);
  for (let j = 0; j < 54; j++) nf[j] = fl[p[j]];
  return faceletsToCube(nf.join(''));
}
function mapMovesBack(seq, inv) {
  return seq.map((m) => inv[(m / 3) | 0] * 3 + (m % 3));
}
// A cube, solved from eight views: the cube as given and tipped three ways,
// each also inverted (a solution of the inverse, inverted, solves the cube).
// The shortest of the eight wins.
function solveCube(cube, budget) {
  const share = (budget / 8) | 0;
  let best = null;
  const views = [cube, rotateCube(cube, ROTS[0].p), rotateCube(cube, ROTS[1].p), rotateCube(cube, ROTS[2].p)];
  const invs = [null, ROTS[0].inv, ROTS[1].inv, ROTS[2].inv];
  for (let v = 0; v < 4; v++) {
    for (let iv = 0; iv < 2; iv++) {
      const target = iv === 0 ? views[v] : inverseCube(views[v]);
      const seq = solveVariant(target, share);
      if (seq === null) continue;
      let back = iv === 0 ? seq : seq.slice().reverse().map(invMove);
      if (v > 0) back = mapMovesBack(back, invs[v]);
      if (best === null || back.length < best.length) best = back;
    }
  }
  return best;
}

// ---------- driver ----------
// One wall budget of 60 s covers the whole set, so the work is budgeted by
// nodes: a fixed count per cube, the same on every run. The tables are
// built once, then each cube gets the same share.
const NODES_PER_CUBE = 16000000;
function main() {
  const I = process.env.MAKEFUN_INPUT_DIR ?? '/input';
  const O = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';
  buildMoveTables();
  buildPruningTables();
  for (const id of readdirSync(I).sort()) {
    const cube = faceletsToCube(readFileSync(join(I, id, 'cube.txt'), 'utf8').trim());
    const seq = solveCube(cube, NODES_PER_CUBE) ?? [];
    mkdirSync(join(O, id), { recursive: true });
    writeFileSync(join(O, id, 'solution.txt'), seq.map(moveName).join(' ') + '\n');
  }
}
if (process.argv[1] && process.argv[1].endsWith('main.ts')) main();

export { faceletsToCube, cubeToFacelets, applyMove, applyMoves, isSolved, inverseCube, twistOf, flipOf, sliceOf, cpPermOf, epUDOf, slicePermOf, buildMoveTables, buildPruningTables, solveCube, solveVariant, solvePhase2, applyInPlace, S, rotateCube, mapMovesBack, ROTS, MOVES, moveName, invMove, twistM, flipM, sliceM, cpM, epM, spM, flipSliceP, twistSliceP, cornSliceP, edgeSliceP };
