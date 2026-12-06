// Rubik's Cube solver for make.fun rubiks-cube-solver-01-run-20261206.
// Reads /input/<id>/cube.txt (54-letter Kociemba facelet string, faces U R F D L B),
// writes /output/<id>/solution.txt (space-separated HTM moves).
//
// Method: Kociemba's two-phase algorithm, written from scratch.
//  - Cubie moves are derived at startup from 3D facelet geometry (no shipped tables).
//  - Move tables and pruning (pattern-database) tables are generated at startup by BFS.
//  - Phase 1 enumerates entries into the subgroup <U,D,R2,F2,L2,B2> by increasing length;
//    phase 2 is solved optimally per leaf (IDA* with transposition caches).
//  - Six views of each cube are searched (three choices of the UD axis, each also inverted),
//    spending a deterministic node budget: the search counts nodes, never the clock,
//    so two runs write identical bytes.
//  - Every emitted solution is verified against the cube before it is written.

import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

// ---------------------------------------------------------------------------
// Facelet geometry. Coordinates: x -> R, y -> U, z -> F. Face order U R F D L B.
// Each face is read row by row as seen from outside, U up for side faces,
// F at the bottom of U's picture and at the top of D's picture.
// ---------------------------------------------------------------------------
const FACES = 'URFDLB';
const FACE_NORMAL = [[0, 1, 0], [1, 0, 0], [0, 0, 1], [0, -1, 0], [-1, 0, 0], [0, 0, -1]];
function faceletPos(face, r, c) {
  switch (face) {
    case 0: return [c - 1, 1, r - 1];       // U
    case 3: return [c - 1, -1, 1 - r];      // D
    case 1: return [1, 1 - r, 1 - c];       // R
    case 2: return [c - 1, 1 - r, 1];       // F
    case 4: return [-1, 1 - r, c - 1];      // L
    default: return [1 - c, 1 - r, -1];     // B
  }
}
const POS = [];
const NOR = [];
const INDEX_OF = new Map();
for (let f = 0; f < 6; f++) {
  for (let r = 0; r < 3; r++) {
    for (let c = 0; c < 3; c++) {
      const p = faceletPos(f, r, c);
      const n = FACE_NORMAL[f];
      INDEX_OF.set(p.join(',') + '|' + n.join(','), POS.length);
      POS.push(p);
      NOR.push(n);
    }
  }
}
function rotateVec(v, axis, dir) {
  // dir = +1: +90 degrees (right-hand rule) about +axis; dir = -1: -90 degrees.
  const [x, y, z] = v;
  if (axis === 0) return dir > 0 ? [x, -z, y] : [x, z, -y];
  if (axis === 1) return dir > 0 ? [z, y, -x] : [-z, y, x];
  return dir > 0 ? [-y, x, z] : [y, -x, z];
}
// Facelet permutation for a whole-cube rotation (axis, dir): out[dest] = in[src].
function rotationPerm(axis, dir) {
  const perm = new Array(54);
  for (let i = 0; i < 54; i++) {
    const dp = rotateVec(POS[i], axis, dir);
    const dn = rotateVec(NOR[i], axis, dir);
    perm[INDEX_OF.get(dp.join(',') + '|' + dn.join(','))] = i;
  }
  return perm;
}
// Facelet permutation for one clockwise quarter turn of `face` (seen from outside).
function faceTurnPerm(face) {
  const n = FACE_NORMAL[face];
  const axis = n[0] !== 0 ? 0 : n[1] !== 0 ? 1 : 2;
  const sign = n[axis];
  // Clockwise seen from outside = -90 deg about the outward normal axis.
  const dir = sign > 0 ? -1 : 1;
  const perm = new Array(54);
  for (let i = 0; i < 54; i++) {
    if (POS[i][axis] !== sign) { perm[i] = i; continue; }
    const dp = rotateVec(POS[i], axis, dir);
    const dn = rotateVec(NOR[i], axis, dir);
    perm[INDEX_OF.get(dp.join(',') + '|' + dn.join(','))] = i;
  }
  return perm;
}
function applyPermToString(s, perm) {
  const out = new Array(54);
  for (let i = 0; i < 54; i++) out[i] = s[perm[i]];
  return out.join('');
}
const SOLVED_FACELETS = 'UUUUUUUUURRRRRRRRRFFFFFFFFFDDDDDDDDDLLLLLLLLLBBBBBBBBB';

// ---------------------------------------------------------------------------
// Cubie model. Corners URF UFL ULB UBR DFR DLF DBL DRB (0..7),
// edges UR UF UL UB DR DF DL DB FR FL BL BR (0..11).
// ---------------------------------------------------------------------------
const CORNER_FACELET = [
  [8, 9, 20], [6, 18, 38], [0, 36, 47], [2, 45, 11],
  [29, 26, 15], [27, 44, 24], [33, 53, 42], [35, 17, 51],
];
const EDGE_FACELET = [
  [5, 10], [7, 19], [3, 37], [1, 46], [32, 16], [28, 25],
  [30, 43], [34, 52], [23, 12], [21, 41], [50, 39], [48, 14],
];
const CORNER_COLOR = ['URF', 'UFL', 'ULB', 'UBR', 'DFR', 'DLF', 'DBL', 'DRB'];
const EDGE_COLOR = ['UR', 'UF', 'UL', 'UB', 'DR', 'DF', 'DL', 'DB', 'FR', 'FL', 'BL', 'BR'];

function parseFacelets(s) {
  if (typeof s !== 'string' || !/^[URFDLB]{54}$/.test(s)) return null;
  for (let f = 0; f < 6; f++) if (s[9 * f + 4] !== FACES[f]) return null;
  const cp = new Array(8), co = new Array(8), ep = new Array(12), eo = new Array(12);
  const seenC = new Set(), seenE = new Set();
  for (let i = 0; i < 8; i++) {
    const t = CORNER_FACELET[i];
    let ori = 0;
    while (ori < 3 && s[t[ori]] !== 'U' && s[t[ori]] !== 'D') ori++;
    if (ori === 3) return null;
    const a = s[t[ori]], b = s[t[(ori + 1) % 3]], c = s[t[(ori + 2) % 3]];
    let j = -1;
    for (let k = 0; k < 8; k++) {
      if (CORNER_COLOR[k][0] === a && CORNER_COLOR[k][1] === b && CORNER_COLOR[k][2] === c) { j = k; break; }
    }
    if (j < 0 || seenC.has(j)) return null;
    seenC.add(j);
    cp[i] = j; co[i] = ori;
  }
  for (let i = 0; i < 12; i++) {
    const a = s[EDGE_FACELET[i][0]], b = s[EDGE_FACELET[i][1]];
    let j = -1, o = 0;
    for (let k = 0; k < 12; k++) if (EDGE_COLOR[k][0] === a && EDGE_COLOR[k][1] === b) { j = k; o = 0; break; }
    if (j < 0) for (let k = 0; k < 12; k++) if (EDGE_COLOR[k][0] === b && EDGE_COLOR[k][1] === a) { j = k; o = 1; break; }
    if (j < 0 || seenE.has(j)) return null;
    seenE.add(j);
    ep[i] = j; eo[i] = o;
  }
  const cube = { cp, co, ep, eo };
  if (toFacelets(cube) !== s) return null;
  return cube;
}
function toFacelets(cube) {
  const out = new Array(54);
  for (let f = 0; f < 6; f++) out[9 * f + 4] = FACES[f];
  for (let i = 0; i < 8; i++) {
    for (let n = 0; n < 3; n++) out[CORNER_FACELET[i][(n + cube.co[i]) % 3]] = CORNER_COLOR[cube.cp[i]][n];
  }
  for (let i = 0; i < 12; i++) {
    for (let n = 0; n < 2; n++) out[EDGE_FACELET[i][(n + cube.eo[i]) % 2]] = EDGE_COLOR[cube.ep[i]][n];
  }
  return out.join('');
}
function solvedCube() {
  return { cp: [0, 1, 2, 3, 4, 5, 6, 7], co: [0, 0, 0, 0, 0, 0, 0, 0], ep: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] };
}
function isSolvedCube(c) {
  for (let i = 0; i < 8; i++) if (c.cp[i] !== i || c.co[i] !== 0) return false;
  for (let i = 0; i < 12; i++) if (c.ep[i] !== i || c.eo[i] !== 0) return false;
  return true;
}
// cube ∘ move (move applied to cube), in place on a copy.
function multiply(cube, move) {
  const cp = new Array(8), co = new Array(8), ep = new Array(12), eo = new Array(12);
  for (let i = 0; i < 8; i++) {
    const from = move.cp[i];
    cp[i] = cube.cp[from];
    co[i] = (cube.co[from] + move.co[i]) % 3;
  }
  for (let i = 0; i < 12; i++) {
    const from = move.ep[i];
    ep[i] = cube.ep[from];
    eo[i] = (cube.eo[from] + move.eo[i]) % 2;
  }
  return { cp, co, ep, eo };
}
function applyMoves(cube, moves) {
  let c = cube;
  for (const m of moves) c = multiply(c, MOVES[m]);
  return c;
}
// Allocation-light variant used in the search hot path.
function applyMovesCopy(cube, moves) {
  let cp = cube.cp.slice(), co = cube.co.slice(), ep = cube.ep.slice(), eo = cube.eo.slice();
  let tcp = new Array(8), tco = new Array(8), tep = new Array(12), teo = new Array(12);
  for (const m of moves) {
    const mv = MOVES[m];
    for (let i = 0; i < 8; i++) { const from = mv.cp[i]; tcp[i] = cp[from]; tco[i] = (co[from] + mv.co[i]) % 3; }
    for (let i = 0; i < 12; i++) { const from = mv.ep[i]; tep[i] = ep[from]; teo[i] = (eo[from] + mv.eo[i]) % 2; }
    [cp, tcp] = [tcp, cp]; [co, tco] = [tco, co]; [ep, tep] = [tep, ep]; [eo, teo] = [teo, eo];
  }
  return { cp, co, ep, eo };
}
function permRankRange(p, start, n, sub) {
  let rank = 0;
  for (let i = 0; i < n; i++) {
    let cnt = 0;
    const v = p[start + i] - sub;
    for (let j = i + 1; j < n; j++) if (p[start + j] - sub < v) cnt++;
    rank += cnt * FACT[n - 1 - i];
  }
  return rank;
}
function mapSetCapped(map, k, v, cap) {
  if (map.size >= cap) map.clear();
  map.set(k, v);
}
// Open-addressing hash on typed arrays (far faster than Map in the search hot path).
// Keys are non-negative integers < 2^53, stored as key+1 (0 = empty slot).
function makeHash(sizePow) {
  const size = 1 << sizePow;
  return { size, mask: size - 1, keys: new Float64Array(size), vals: new Int32Array(size) };
}
function hashSlot(h, key) {
  const lo = key % 4294967296;
  const hi = Math.floor(key / 4294967296);
  return (Math.imul(lo, 2654435761) ^ Math.imul(hi, 40503)) & h.mask;
}
function hashGet(h, key) {
  const want = key + 1;
  let idx = hashSlot(h, key);
  for (let p = 0; p < 32; p++) {
    const k = h.keys[idx];
    if (k === want) return h.vals[idx];
    if (k === 0) return -1;
    idx = (idx + 1) & h.mask;
  }
  return -1;
}
function hashSet(h, key, val) {
  const want = key + 1;
  let idx = hashSlot(h, key);
  for (let p = 0; p < 32; p++) {
    const k = h.keys[idx];
    if (k === want || k === 0) { h.keys[idx] = want; h.vals[idx] = val; return; }
    idx = (idx + 1) & h.mask;
  }
  h.keys[idx] = want; h.vals[idx] = val; // probe exhausted: overwrite (deterministic)
}
function hashSetMax(h, key, val) {
  const cur = hashGet(h, key);
  if (cur < val) hashSet(h, key, val);
}
function invertCube(c) {
  const cp = new Array(8), co = new Array(8), ep = new Array(12), eo = new Array(12);
  for (let i = 0; i < 8; i++) { cp[c.cp[i]] = i; co[c.cp[i]] = (3 - c.co[i]) % 3; }
  for (let i = 0; i < 12; i++) { ep[c.ep[i]] = i; eo[c.ep[i]] = c.eo[i]; }
  return { cp, co, ep, eo };
}
// The 18 moves (face*3 + power; power 0 = quarter, 1 = half, 2 = counter-quarter),
// derived from the facelet geometry above.
const MOVES = [];
for (let f = 0; f < 6; f++) {
  const quarter = parseFacelets(applyPermToString(SOLVED_FACELETS, faceTurnPerm(f)));
  let cur = solvedCube();
  for (let p = 0; p < 3; p++) {
    cur = multiply(cur, quarter);
    MOVES.push(cur);
  }
}
const moveFace = (m) => (m / 3) | 0;
const movePower = (m) => m % 3;
const moveName = (m) => FACES[moveFace(m)] + ['', '2', "'"][movePower(m)];
function invertMove(m) { return moveFace(m) * 3 + (2 - movePower(m)); }
function invertSequence(moves) {
  const out = [];
  for (let i = moves.length - 1; i >= 0; i--) out.push(invertMove(moves[i]));
  return out;
}
// Merge adjacent same-face moves (commuting opposite faces past each other when it enables a merge).
function simplifyMoves(moves) {
  const ms = moves.slice();
  let changed = true;
  while (changed) {
    changed = false;
    for (let i = 0; i + 1 < ms.length; i++) {
      if (moveFace(ms[i]) === moveFace(ms[i + 1])) {
        const q = (movePower(ms[i]) + 1 + movePower(ms[i + 1]) + 1) % 4;
        if (q === 0) ms.splice(i, 2);
        else ms.splice(i, 2, moveFace(ms[i]) * 3 + q - 1);
        changed = true;
        break;
      }
      if (i + 2 < ms.length && moveFace(ms[i + 2]) === moveFace(ms[i]) &&
          moveFace(ms[i + 1]) % 3 === moveFace(ms[i]) % 3 && moveFace(ms[i + 1]) !== moveFace(ms[i])) {
        const t = ms[i + 1]; ms[i + 1] = ms[i + 2]; ms[i + 2] = t;
        changed = true;
        break;
      }
    }
  }
  return ms;
}

// ---------------------------------------------------------------------------
// Coordinates and tables.
// Phase 1: twist (3^7), flip (2^11), slice (C(12,4)).
// Phase 2: corner perm (8!), UD edge perm (8!), slice edge perm (4!).
// ---------------------------------------------------------------------------
const FACT = [1, 1, 2, 6, 24, 120, 720, 5040, 40320];
const BINOM = [];
for (let n = 0; n <= 12; n++) {
  BINOM.push(new Array(13).fill(0));
  BINOM[n][0] = 1;
  for (let k = 1; k <= n; k++) BINOM[n][k] = BINOM[n - 1][k - 1] + BINOM[n - 1][k];
}
function permRank(p) {
  let rank = 0;
  const n = p.length;
  for (let i = 0; i < n; i++) {
    let cnt = 0;
    for (let j = i + 1; j < n; j++) if (p[j] < p[i]) cnt++;
    rank += cnt * FACT[n - 1 - i];
  }
  return rank;
}
function permUnrank(rank, n) {
  const elems = [];
  for (let i = 0; i < n; i++) elems.push(i);
  const p = new Array(n);
  for (let i = 0; i < n; i++) {
    const f = FACT[n - 1 - i];
    const idx = (rank / f) | 0;
    rank -= idx * f;
    p[i] = elems.splice(idx, 1)[0];
  }
  return p;
}
function twistOf(co) {
  let t = 0;
  for (let i = 0; i < 7; i++) t = t * 3 + co[i];
  return t;
}
function twistDecode(t) {
  const co = new Array(8);
  let sum = 0;
  for (let i = 6; i >= 0; i--) { co[i] = t % 3; sum += co[i]; t = (t / 3) | 0; }
  co[7] = (3 - (sum % 3)) % 3;
  return co;
}
function flipOf(eo) {
  let f = 0;
  for (let i = 0; i < 11; i++) f = f * 2 + eo[i];
  return f;
}
function flipDecode(f) {
  const eo = new Array(12);
  let sum = 0;
  for (let i = 10; i >= 0; i--) { eo[i] = f % 2; sum += eo[i]; f = (f / 2) | 0; }
  eo[11] = sum % 2;
  return eo;
}
function sliceOf(ep) {
  const p = [];
  for (let i = 0; i < 12; i++) if (ep[i] >= 8) p.push(i);
  return BINOM[p[0]][1] + BINOM[p[1]][2] + BINOM[p[2]][3] + BINOM[p[3]][4];
}
const SLICE_GOAL = BINOM[8][1] + BINOM[9][2] + BINOM[10][3] + BINOM[11][4]; // slice edges home
function sliceDecode(s) {
  const p = [0, 0, 0, 0];
  for (let k = 4; k >= 1; k--) {
    let v = k - 1;
    while (BINOM[v + 1][k] <= s) v++;
    p[k - 1] = v;
    s -= BINOM[v][k];
  }
  const ep = new Array(12).fill(-1);
  for (let k = 0; k < 4; k++) ep[p[k]] = 8 + k;
  let next = 0;
  for (let i = 0; i < 12; i++) if (ep[i] < 0) ep[i] = next++;
  return ep;
}
const P2_MOVES = [0, 1, 2, 9, 10, 11, 4, 7, 13, 16]; // U U2 U' D D2 D' R2 F2 L2 B2

function buildMoveTables() {
  const twistMove = new Uint16Array(2187 * 18);
  for (let t = 0; t < 2187; t++) {
    const base = { cp: [0, 1, 2, 3, 4, 5, 6, 7], co: twistDecode(t), ep: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11], eo: new Array(12).fill(0) };
    for (let m = 0; m < 18; m++) twistMove[t * 18 + m] = twistOf(multiply(base, MOVES[m]).co);
  }
  const flipMove = new Uint16Array(2048 * 18);
  for (let f = 0; f < 2048; f++) {
    const base = { cp: [0, 1, 2, 3, 4, 5, 6, 7], co: new Array(8).fill(0), ep: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11], eo: flipDecode(f) };
    for (let m = 0; m < 18; m++) flipMove[f * 18 + m] = flipOf(multiply(base, MOVES[m]).eo);
  }
  const sliceMove = new Uint16Array(495 * 18);
  for (let s = 0; s < 495; s++) {
    const base = { cp: [0, 1, 2, 3, 4, 5, 6, 7], co: new Array(8).fill(0), ep: sliceDecode(s), eo: new Array(12).fill(0) };
    for (let m = 0; m < 18; m++) sliceMove[s * 18 + m] = sliceOf(multiply(base, MOVES[m]).ep);
  }
  const cornerMove = new Uint16Array(40320 * 18);
  for (let c = 0; c < 40320; c++) {
    const cp = permUnrank(c, 8);
    for (let m = 0; m < 18; m++) {
      const mv = MOVES[m];
      const ncp = new Array(8);
      for (let i = 0; i < 8; i++) ncp[i] = cp[mv.cp[i]];
      cornerMove[c * 18 + m] = permRank(ncp);
    }
  }
  const udMove = new Uint16Array(40320 * 10);
  for (let c = 0; c < 40320; c++) {
    const perm = permUnrank(c, 8);
    const ep = perm.concat([8, 9, 10, 11]);
    for (let k = 0; k < 10; k++) {
      const mv = MOVES[P2_MOVES[k]];
      const nep = new Array(12);
      for (let i = 0; i < 12; i++) nep[i] = ep[mv.ep[i]];
      udMove[c * 10 + k] = permRank(nep.slice(0, 8));
    }
  }
  const sliceEdgeMove = new Uint16Array(24 * 10);
  for (let c = 0; c < 24; c++) {
    const perm = permUnrank(c, 4);
    const ep = [0, 1, 2, 3, 4, 5, 6, 7].concat(perm.map((v) => v + 8));
    for (let k = 0; k < 10; k++) {
      const mv = MOVES[P2_MOVES[k]];
      const nep = new Array(12);
      for (let i = 0; i < 12; i++) nep[i] = ep[mv.ep[i]];
      sliceEdgeMove[c * 10 + k] = permRank(nep.slice(8).map((v) => v - 8));
    }
  }
  return { twistMove, flipMove, sliceMove, cornerMove, udMove, sliceEdgeMove };
}
function bfsPruning(sizeA, sizeB, moveA, moveB, moves, goalA, goalB) {
  // Both move tables are 18-wide (phase-2 tables are widened before the call).
  const table = new Uint8Array(sizeA * sizeB).fill(255);
  const queue = new Int32Array(sizeA * sizeB);
  let head = 0, tail = 0;
  const start = goalA * sizeB + goalB;
  table[start] = 0;
  queue[tail++] = start;
  const nm = moves.length;
  while (head < tail) {
    const cur = queue[head++];
    const a = (cur / sizeB) | 0, b = cur % sizeB;
    const d = table[cur] + 1;
    const aBase = a * 18, bBase = b * 18;
    for (let i = 0; i < nm; i++) {
      const m = moves[i];
      const idx = moveA[aBase + m] * sizeB + moveB[bBase + m];
      if (table[idx] === 255) { table[idx] = d; queue[tail++] = idx; }
    }
  }
  return table;
}
let T = null;
function initTables() {
  const mt = buildMoveTables();
  const all18 = Array.from({ length: 18 }, (_, i) => i);
  // Phase-2 move tables are indexed by P2 position, so adapt them to 18-move indexing for BFS reuse:
  // build 18-wide views where only P2 moves are ever queried.
  const udMove18 = new Uint16Array(40320 * 18);
  const seMove18 = new Uint16Array(24 * 18);
  for (let c = 0; c < 40320; c++) for (let k = 0; k < 10; k++) udMove18[c * 18 + P2_MOVES[k]] = mt.udMove[c * 10 + k];
  for (let c = 0; c < 24; c++) for (let k = 0; k < 10; k++) seMove18[c * 18 + P2_MOVES[k]] = mt.sliceEdgeMove[c * 10 + k];
  const twistSlicePrun = bfsPruning(2187, 495, mt.twistMove, mt.sliceMove, all18, 0, SLICE_GOAL);
  const flipSlicePrun = bfsPruning(2048, 495, mt.flipMove, mt.sliceMove, all18, 0, SLICE_GOAL);
  const twistFlipPrun = null; // dropped: the meet table's exact distances cover this projection
  const cornerSlicePrun = bfsPruning(40320, 24, mt.cornerMove, seMove18, P2_MOVES, 0, 0);
  const udSlicePrun = bfsPruning(40320, 24, udMove18, seMove18, P2_MOVES, 0, 0);
  // The (corner x slice) total-length bound was dropped in round 2: its
  // 20M-state BFS cost ~9s of startup and a cache-missing read on every
  // phase-1 node, while the (twist x U/D-corner-arrangement) bounds below
  // prune the same branches in practice. The freed startup and node time
  // goes to search instead. cornerSlice1Prun stays as an empty placeholder
  // so the table bundle keeps its shape.
  const cornerSlice1Prun = new Uint8Array(0);
  const cornerP2Min = new Uint8Array(40320);
  for (let c = 0; c < 40320; c++) {
    let mn = 255;
    for (let s = 0; s < 24; s++) mn = Math.min(mn, cornerSlicePrun[c * 24 + s]);
    cornerP2Min[c] = mn;
  }
  // (A full corner pattern database was tried and dropped: its 88M-state BFS
  // is cache-miss bound and costs over a minute of startup in this runtime.)
  const cornerPDB0 = new Uint8Array(40320); // zero bound; h2 keeps its table terms
  // Small orientation-aware bounds: (twist x U-corner arrangement) and
  // (twist x D-corner arrangement) exact distances, 1680 x 2187 states each.
  function corner4Coord(cp, base) {
    const pos = [];
    for (let i = 0; i < 8; i++) if (cp[i] >= base && cp[i] < base + 4) pos.push(i);
    const comb = BINOM[pos[0]][1] + BINOM[pos[1]][2] + BINOM[pos[2]][3] + BINOM[pos[3]][4];
    const order = pos.map((p) => cp[p] - base);
    return comb * 24 + permRank(order);
  }
  function corner4MoveTable(base) {
    const table = new Uint16Array(1680 * 18);
    for (let c = 0; c < 1680; c++) {
      const comb = (c / 24) | 0, perm = permUnrank(c % 24, 4);
      // Unrank combination of 4 positions out of 8.
      const pos = [0, 0, 0, 0];
      let s = comb;
      for (let k = 4; k >= 1; k--) {
        let v = k - 1;
        while (BINOM[v + 1][k] <= s) v++;
        pos[k - 1] = v;
        s -= BINOM[v][k];
      }
      const cp = new Array(8).fill(-1);
      for (let k = 0; k < 4; k++) cp[pos[k]] = base + perm[k];
      let next = base === 0 ? 4 : 0;
      for (let i = 0; i < 8; i++) if (cp[i] < 0) cp[i] = next++;
      for (let m = 0; m < 18; m++) {
        const mv = MOVES[m];
        const ncp = new Array(8);
        for (let i = 0; i < 8; i++) ncp[i] = cp[mv.cp[i]];
        table[c * 18 + m] = corner4Coord(ncp, base);
      }
    }
    return table;
  }
  const u4Move = corner4MoveTable(0);
  const d4Move = corner4MoveTable(4);
  const u4TwistPrun = bfsPruning(1680, 2187, u4Move, mt.twistMove, all18, 0, 0);
  const d4TwistPrun = bfsPruning(1680, 2187, d4Move, mt.twistMove, all18, 1656, 0);
  T = { ...mt, udMove18, seMove18, twistSlicePrun, flipSlicePrun, twistFlipPrun, cornerSlicePrun, udSlicePrun, cornerSlice1Prun, cornerP2Min, cornerPDB0, u4Move, d4Move, u4TwistPrun, d4TwistPrun, corner4Coord };
}
// Phase-1 projection heuristic: exact distances in the (twist, slice) and
// (flip, slice) projections; the meet table refines this near the goal.
const h1 = (twist, flip, slice) => Math.max(
  T.twistSlicePrun[twist * 495 + slice],
  T.flipSlicePrun[flip * 495 + slice],
);
const h2 = (corner, ud, se) => Math.max(T.cornerSlicePrun[corner * 24 + se], T.udSlicePrun[ud * 24 + se], T.cornerPDB0[corner]);

// ---------------------------------------------------------------------------
// Phase 2: bounded DFS (children ordered by heuristic) with persistent
// transposition caches shared across leaves and cubes:
//  - p2BestCache: key -> shortest solution found so far for that state
//  - p2FailCache: key -> largest remaining depth proven to hold no solution
// A search first finds any solution within the cap, then tries to shorten it
// one move at a time while budget remains (each failure proves optimality).
// ---------------------------------------------------------------------------
const P2_FAIL_HASH = makeHash(22);
const P2_BEST_HASH = makeHash(21);
const P2_SOLS = [];
function p2BestGet(key) {
  const idx = hashGet(P2_BEST_HASH, key);
  return idx < 0 ? undefined : P2_SOLS[idx];
}
function p2BestSet(key, moves) {
  const cur = p2BestGet(key);
  if (cur !== undefined && cur.length <= moves.length) return;
  if (P2_SOLS.length >= 400000) { P2_BEST_HASH.keys.fill(0); P2_SOLS.length = 0; }
  hashSet(P2_BEST_HASH, key, P2_SOLS.length);
  P2_SOLS.push(moves);
}
function p2Key(corner, ud, se) { return (corner * 40320 + ud) * 24 + se; }
const P2_SCRATCH = Array.from({ length: 40 }, () => ({
  m: new Int32Array(10), c: new Int32Array(10), u: new Int32Array(10),
  s: new Int32Array(10), h: new Int32Array(10), o: new Int32Array(10),
}));
const P1_SCRATCH = Array.from({ length: 32 }, () => ({
  m: new Int32Array(18), t: new Int32Array(18), f: new Int32Array(18),
  s: new Int32Array(18), h: new Int32Array(18), o: new Int32Array(18), c: new Int32Array(18),
  u: new Int32Array(18), d: new Int32Array(18),
}));

function solvePhase2(corner, ud, se, cap, budget, prove = true) {
  CNT.p2calls++;
  if (corner === 0 && ud === 0 && se === 0) return [];
  const key = p2Key(corner, ud, se);
  const cached = p2BestGet(key);
  if (cached !== undefined && cached.length <= cap) return cached;
  const startH = h2(corner, ud, se);
  if (startH > cap) return null;
  const fail0 = hashGet(P2_FAIL_HASH, key * 7 + 0); // root: prevFace = -1
  if (fail0 >= 0 && cap <= fail0) return null;

  const path = [];
  let found = null;
  let cut = false;
  const cornerMove = T.cornerMove, udMove18 = T.udMove18, seMove18 = T.seMove18;
  const csPrun = T.cornerSlicePrun, usPrun = T.udSlicePrun, cpdb0 = T.cornerPDB0;
  // One bounded DFS: find any solution of length <= bound. Returns true iff the
  // search completed (found set, or bound proven impossible).
  function dfsBound(bound) {
    found = null;
    function dfs(c, u, s, g, prevFace) {
      if (found !== null || cut) return;
      CNT.p2++;
      if (--budget.left < 0) { cut = true; return; }
      if (c === 0 && u === 0 && s === 0) { found = path.slice(); return; }
      const remaining = bound - g;
      if (Math.max(csPrun[c * 24 + s], usPrun[u * 24 + s], cpdb0[c]) > remaining) return;
      const k = p2Key(c, u, s);
      const fk = k * 7 + (prevFace + 1); // deadness depends on the previous face (move restrictions)
      if (remaining >= 3) {
        const fr = hashGet(P2_FAIL_HASH, fk);
        if (fr >= 0 && remaining <= fr) return;
      }
      const bestKnown = p2BestGet(k);
      if (bestKnown !== undefined && g + bestKnown.length <= bound) {
        found = path.concat(bestKnown);
        return;
      }
      // Children ordered by heuristic, most promising first (scratch, no allocation).
      const sc = P2_SCRATCH[g];
      let cnt = 0;
      const cBase = c * 18, uBase = u * 18, sBase = s * 18;
      for (let k2 = 0; k2 < 10; k2++) {
        const m = P2_MOVES[k2];
        const face = moveFace(m);
        if (face === prevFace) continue;
        if (prevFace >= 0 && face % 3 === prevFace % 3 && face < prevFace) continue;
        const nc = cornerMove[cBase + m];
        const nu = udMove18[uBase + m];
        const ns = seMove18[sBase + m];
        const ch = Math.max(csPrun[nc * 24 + ns], usPrun[nu * 24 + ns], cpdb0[nc]);
        if (ch > remaining - 1) continue;
        sc.m[cnt] = m; sc.c[cnt] = nc; sc.u[cnt] = nu; sc.s[cnt] = ns; sc.h[cnt] = ch; sc.o[cnt] = cnt;
        cnt++;
      }
      for (let i = 1; i < cnt; i++) {
        const o = sc.o[i];
        let j = i - 1;
        while (j >= 0 && (sc.h[sc.o[j]] > sc.h[o] || (sc.h[sc.o[j]] === sc.h[o] && sc.m[sc.o[j]] > sc.m[o]))) {
          sc.o[j + 1] = sc.o[j];
          j--;
        }
        sc.o[j + 1] = o;
      }
      for (let i = 0; i < cnt; i++) {
        const idx = sc.o[i];
        path.push(sc.m[idx]);
        dfs(sc.c[idx], sc.u[idx], sc.s[idx], g + 1, moveFace(sc.m[idx]));
        path.pop();
        if (found !== null || cut) return;
      }
      if (!cut && remaining >= 3) hashSetMax(P2_FAIL_HASH, fk, remaining);
    }
    dfs(corner, ud, se, 0, -1);
    return !cut;
  }

  let bound = cap;
  let bestSol = cached !== undefined ? cached : null;
  let shortenAttempts = 0;
  while (bound >= startH) {
    const nodesBefore = budget.left;
    const completed = dfsBound(bound);
    if (found !== null) {
      if (bestSol === null || found.length < bestSol.length) bestSol = found;
      p2BestSet(key, bestSol);
      if (!prove) break;
      // Proving a shorter bound impossible is the expensive part: only spend
      // on it when the find was cheap, and at most six times per leaf.
      const spent = nodesBefore - budget.left;
      if (spent > 400000 || shortenAttempts >= 6) break;
      shortenAttempts++;
      bound = bestSol.length - 1;
      continue;
    }
    if (!completed) break; // budget cut: keep whatever we have
    break; // bound proven impossible: bestSol (if any) is optimal
  }
  if (bestSol !== null && bestSol.length <= cap) {
    p2BestSet(key, bestSol);
    return bestSol;
  }
  return null;
}

// ---------------------------------------------------------------------------
// Phase 1 enumeration + full view search.
// ---------------------------------------------------------------------------
function phase1Coords(cube) {
  return { twist: twistOf(cube.co), flip: flipOf(cube.eo), slice: sliceOf(cube.ep) };
}
function phase2Coords(cube) {
  return {
    corner: permRankRange(cube.cp, 0, 8, 0),
    ud: permRankRange(cube.ep, 0, 8, 0),
    se: permRankRange(cube.ep, 8, 4, 8),
  };
}
// Phase-1 transposition: (twist, flip, slice, prevFace) -> largest remaining depth
// proven to hold no goal-at-exact-depth descendant. Coordinate-only property, so it
// persists across depths, views and cubes.
const P1_FAIL_HASH = makeHash(22);
// Meet table: packed (twist, flip, slice) keys fit in Uint32; 2^25 slots keep
// the load factor near 0.4 so probes stay short.
const MEET_SIZE = 1 << 25;
const MEET_MASK = MEET_SIZE - 1;
const MEET_KEYS = new Uint32Array(MEET_SIZE);
const MEET_VALS = new Uint8Array(MEET_SIZE);
let MEET_STATES = 0;
function meetGet(key) {
  const want = key + 1;
  let idx = Math.imul(key, 2654435761) >>> 7 & MEET_MASK;
  for (let p = 0; p < 64; p++) {
    const k = MEET_KEYS[idx];
    if (k === want) return MEET_VALS[idx];
    if (k === 0) return -1;
    idx = (idx + 1) & MEET_MASK;
  }
  return -1;
}
function meetSet(key, dist) {
  const want = key + 1;
  let idx = Math.imul(key, 2654435761) >>> 7 & MEET_MASK;
  for (let p = 0; p < 64; p++) {
    const k = MEET_KEYS[idx];
    if (k === want || k === 0) { MEET_KEYS[idx] = want; MEET_VALS[idx] = dist; return; }
    idx = (idx + 1) & MEET_MASK;
  }
  MEET_KEYS[idx] = want; MEET_VALS[idx] = dist;
}
// BFS from the phase-1 goal coordinates to depth 7 over (twist, flip, slice):
// exact distances for the meet-in-the-middle frontier.
function buildMeetTable() {
  const twistMove = T.twistMove, flipMove = T.flipMove, sliceMove = T.sliceMove;
  let frontier = new Uint32Array(1024);
  let fLen = 0;
  const goalKey = SLICE_GOAL; // twist 0, flip 0
  meetSet(goalKey, 0);
  frontier[fLen++] = goalKey;
  MEET_STATES = 1;
  for (let dist = 1; dist <= 7; dist++) {
    let next = new Uint32Array(Math.max(1024, fLen * 4));
    let nLen = 0;
    for (let i = 0; i < fLen; i++) {
      const key = frontier[i];
      const slice = key % 495;
      const tmp = (key / 495) | 0;
      const flip = tmp % 2048;
      const twist = (tmp / 2048) | 0;
      const tBase = twist * 18, fBase = flip * 18, sBase = slice * 18;
      for (let m = 0; m < 18; m++) {
        const nkey = (twistMove[tBase + m] * 2048 + flipMove[fBase + m]) * 495 + sliceMove[sBase + m];
        if (meetGet(nkey) < 0) {
          meetSet(nkey, dist);
          MEET_STATES++;
          if (nLen === next.length) {
            const grown = new Uint32Array(next.length * 2);
            grown.set(next);
            next = grown;
          }
          next[nLen++] = nkey;
        }
      }
    }
    frontier = next;
    fLen = nLen;
  }
}
function p1Key(twist, flip, slice, prevFace) {
  return ((twist * 2048 + flip) * 495 + slice) * 7 + (prevFace + 1);
}

// Search one view of a cube at a single phase-1 depth. Improves
// `state.best`/`state.bestMoves` (in this view's move frame).
// Returns true when that depth's enumeration completed.
function searchDepth(cube, budget, state, depth1) {
  const c0 = phase1Coords(cube);
  const lb1 = h1(c0.twist, c0.flip, c0.slice);
  const corner0 = permRankRange(cube.cp, 0, 8, 0);
  const u40 = T.corner4Coord(cube.cp, 0);
  const d40 = T.corner4Coord(cube.cp, 4);
  const twistMove = T.twistMove, flipMove = T.flipMove, sliceMove = T.sliceMove, cornerMove = T.cornerMove;
  const tsPrun = T.twistSlicePrun, fsPrun = T.flipSlicePrun;
  const u4Move = T.u4Move, d4Move = T.d4Move, u4Prun = T.u4TwistPrun, d4Prun = T.d4TwistPrun;
  const h1Of = (tw, fl, sl) => Math.max(tsPrun[tw * 495 + sl], fsPrun[fl * 495 + sl]);
  let cut = false;
  const path = [];
  const epA = new Int32Array(12), epB = new Int32Array(12);
  function leafEval(depth1, corner) {
    CNT.leaf++;
    if (depth1 + T.cornerP2Min[corner] >= state.best) return;
    // Edge permutation at the leaf, by folding the path's edge perms (no allocation).
    let src = epA, dst = epB;
    for (let i = 0; i < 12; i++) src[i] = cube.ep[i];
    for (const m of path) {
      const mv = MOVES[m];
      for (let i = 0; i < 12; i++) dst[i] = src[mv.ep[i]];
      const t = src; src = dst; dst = t;
    }
    const ud = permRankRange(src, 0, 8, 0);
    const se = permRankRange(src, 8, 4, 8);
    // Only a phase-2 solution that strictly beats the incumbent total can
    // improve this leaf, so cap phase 2 one under the tie length: proving
    // the tie bound impossible was the single largest node sink.
    const cap2 = state.best - depth1 - 1;
    if (h2(corner, ud, se) > cap2) return;
    CNT.leafPass++;
    const sol2 = solvePhase2(corner, ud, se, cap2, budget, state.prove !== false);
    if (budget.left < 0) { cut = true; return; }
    if (sol2 === null) return;
    const combined = simplifyMoves(path.concat(sol2));
    if (combined.length < state.best) {
      state.best = combined.length;
      state.bestMoves = combined;
    }
  }
  // Enumerate every completion of length exactly `rem` (rem <= 6) ending at
  // goal coordinates, guided by the meet table's exact distances.
  function meetWalk(twist, flip, slice, corner, u4, d4, g, depth1, prevFace, rem) {
    if (cut) return false;
    if (--budget.left < 0) { cut = true; return false; }
    CNT.p1++;
    if (rem === 0) {
      if (twist === 0 && flip === 0 && slice === SLICE_GOAL) { leafEval(depth1, corner); return true; }
      return false;
    }
    let reached = twist === 0 && flip === 0 && slice === SLICE_GOAL;
    const tBase = twist * 18, fBase = flip * 18, sBase = slice * 18, cBase = corner * 18;
    for (let m = 0; m < 18; m++) {
      const face = moveFace(m);
      if (face === prevFace) continue;
      if (prevFace >= 0 && face % 3 === prevFace % 3 && face < prevFace) continue;
      const nt = twistMove[tBase + m];
      const nf = flipMove[fBase + m];
      const ns = sliceMove[sBase + m];
      const cd = meetGet((nt * 2048 + nf) * 495 + ns);
      if (cd >= 0) {
        if (cd > rem - 1) continue;
      } else {
        // Unknown distance (beyond the table or evicted): keep the move only
        // when the projection heuristic still allows reaching the goal.
        const ch = h1Of(nt, nf, ns);
        if (ch > rem - 1) continue;
      }
      const nc = cornerMove[cBase + m];
      const nu4 = u4Move[u4 * 18 + m];
      const nd4 = d4Move[d4 * 18 + m];
      if (g + 1 + Math.max(u4Prun[nu4 * 2187 + nt], d4Prun[nd4 * 2187 + nt]) >= state.best) { reached = true; continue; }
      path.push(m);
      if (meetWalk(nt, nf, ns, nc, nu4, nd4, g + 1, depth1, face, rem - 1)) reached = true;
      path.pop();
      if (cut) return reached;
    }
    return reached;
  }
  // Returns true iff goal coordinates occur anywhere in the subtree within the
  // remaining depth (the <= semantics the fail cache stores). Exact-depth
  // leaves are still evaluated for the enumeration.
  function dfs(twist, flip, slice, corner, u4, d4, g, depth1, prevFace) {
    if (cut) return false;
    CNT.p1++;
    if (--budget.left < 0) { cut = true; return false; }
    const atGoal = twist === 0 && flip === 0 && slice === SLICE_GOAL;
    if (g === depth1) {
      if (atGoal) leafEval(depth1, corner);
      return atGoal;
    }
    const remaining = depth1 - g;
    const hHere = h1Of(twist, flip, slice);
    if (hHere > remaining) return false;
    // Exact phase-1 distance when within the meet table (else at least 8).
    // Only consulted when it can prune (remaining <= 9).
    let meetDist = -1;
    if (remaining <= 9) {
      meetDist = meetGet((twist * 2048 + flip) * 495 + slice);
      if ((meetDist >= 0 ? meetDist : 8) > remaining) return false;
    }
    // Total-length bound: remaining moves from here are at least the
    // (corner, slice) distance and the corner PDB distance; prune when that
    // cannot beat the best total. Return true (conservative): this prune says
    // nothing about goal reachability, so ancestors must not write
    // fail-cache entries from it.
    if (g + Math.max(u4Prun[u4 * 2187 + twist], d4Prun[d4 * 2187 + twist]) >= state.best) return true;
    const fk = p1Key(twist, flip, slice, prevFace);
    if (remaining >= 3) {
      const fr = hashGet(P1_FAIL_HASH, fk);
      if (fr >= 0 && remaining <= fr) return false;
    }
    // Meet-in-the-middle frontier: with 7 moves remaining, completions are
    // enumerated by walking the precomputed distance table (exact, narrow).
    if (remaining === 7) {
      if (meetDist >= 0) return meetWalk(twist, flip, slice, corner, u4, d4, g, depth1, prevFace, 7);
      return false; // true distance at least 8 > remaining (evictions are negligible at this load)
    }
    const sc = P1_SCRATCH[g];
    let cnt = 0;
    let cornerPruned = false;
    const tBase = twist * 18, fBase = flip * 18, sBase = slice * 18, cBase = corner * 18;
    for (let m = 0; m < 18; m++) {
      const face = moveFace(m);
      if (face === prevFace) continue;
      if (prevFace >= 0 && face % 3 === prevFace % 3 && face < prevFace) continue;
      const nt = twistMove[tBase + m];
      const nf = flipMove[fBase + m];
      const ns = sliceMove[sBase + m];
      const ch = h1Of(nt, nf, ns);
      if (ch > remaining - 1) continue;
      let cMeet = 0;
      if (remaining <= 9) {
        const cd = meetGet((nt * 2048 + nf) * 495 + ns);
        cMeet = cd >= 0 ? cd : 8;
        if (cMeet > remaining - 1) continue;
      }
      const nc = cornerMove[cBase + m];
      const nu4 = u4Move[u4 * 18 + m];
      const nd4 = d4Move[d4 * 18 + m];
      const cs1 = Math.max(u4Prun[nu4 * 2187 + nt], d4Prun[nd4 * 2187 + nt]);
      if (g + 1 + cs1 >= state.best) { cornerPruned = true; continue; }
      // Order children by combined promise (phase-1 h and total-length bound).
      sc.m[cnt] = m; sc.t[cnt] = nt; sc.f[cnt] = nf; sc.s[cnt] = ns; sc.h[cnt] = Math.max(ch, cs1, cMeet); sc.o[cnt] = cnt; sc.c[cnt] = nc; sc.u[cnt] = nu4; sc.d[cnt] = nd4;
      cnt++;
    }
    for (let i = 1; i < cnt; i++) {
      const o = sc.o[i];
      let j = i - 1;
      while (j >= 0 && (sc.h[sc.o[j]] > sc.h[o] || (sc.h[sc.o[j]] === sc.h[o] && sc.m[sc.o[j]] > sc.m[o]))) {
        sc.o[j + 1] = sc.o[j];
        j--;
      }
      sc.o[j + 1] = o;
    }
    let reached = atGoal || cornerPruned;
    for (let i = 0; i < cnt; i++) {
      const idx = sc.o[i];
      path.push(sc.m[idx]);
      if (dfs(sc.t[idx], sc.f[idx], sc.s[idx], sc.c[idx], sc.u[idx], sc.d[idx], g + 1, depth1, moveFace(sc.m[idx]))) reached = true;
      path.pop();
      if (cut) return reached;
    }
    if (!reached && remaining >= 3) hashSetMax(P1_FAIL_HASH, fk, remaining);
    return reached;
  }
  if (depth1 < lb1 || depth1 >= state.best) return true;
  dfs(c0.twist, c0.flip, c0.slice, corner0, u40, d40, 0, depth1, -1);
  return !cut;
}
// Enumerate phase-1 depths in increasing order (used by the bounded first solve).
function searchView(cube, budget, state, startDepth1) {
  const c0 = phase1Coords(cube);
  const lb1 = h1(c0.twist, c0.flip, c0.slice);
  for (let d = Math.max(startDepth1, lb1); d < state.best; d++) {
    if (!searchDepth(cube, budget, state, d)) return { completed: false, nextDepth1: d };
  }
  return { completed: true, nextDepth1: state.best };
}
// Bounded two-phase solve for an initial upper bound: enumerate phase 1 with
// the total capped at 24 (pruning hard), falling back to a plain first-leaf
// search with a generous cap so a solution is guaranteed.
function solveFirst(cube, budget) {
  if (isSolvedCube(cube)) return [];
  const state = { best: 24, bestMoves: null, prove: false };
  searchView(cube, budget, state, 0);
  if (state.bestMoves !== null) return state.bestMoves;
  // Guaranteed fallback with its own small budget: a plain first-leaf phase 1
  // plus a find-only phase 2 solves any valid cube quickly.
  budget = { left: 80000 };
  const c0 = phase1Coords(cube);
  const lb1 = h1(c0.twist, c0.flip, c0.slice);
  const path = [];
  let phase1 = null;
  function dfs1(twist, flip, slice, g, bound, prevFace) {
    if (phase1 !== null) return;
    if (--budget.left < 0) return;
    if (twist === 0 && flip === 0 && slice === SLICE_GOAL) { phase1 = path.slice(); return; }
    if (g + h1(twist, flip, slice) > bound) return;
    for (let m = 0; m < 18; m++) {
      const face = moveFace(m);
      if (face === prevFace) continue;
      if (prevFace >= 0 && face % 3 === prevFace % 3 && face < prevFace) continue;
      path.push(m);
      dfs1(T.twistMove[twist * 18 + m], T.flipMove[flip * 18 + m], T.sliceMove[slice * 18 + m], g + 1, bound, face);
      path.pop();
      if (phase1 !== null) return;
    }
  }
  for (let bound = lb1; bound <= 24 && phase1 === null; bound++) {
    dfs1(c0.twist, c0.flip, c0.slice, 0, bound, -1);
  }
  if (phase1 === null) return null;
  const p2 = phase2Coords(applyMovesCopy(cube, phase1));
  const sol2 = solvePhase2(p2.corner, p2.ud, p2.se, 30, budget, false);
  if (sol2 === null) return null;
  return simplifyMoves(phase1.concat(sol2));
}

// ---------------------------------------------------------------------------
// Views: 3 axis choices x {normal, inverse}.
// ---------------------------------------------------------------------------
const ROT_X = rotationPerm(0, 1);
const ROT_Z = rotationPerm(2, 1);
function faceMapOf(perm) {
  // faceMap[f'] = original face f whose center lands on face f' after rotation.
  const map = new Array(6);
  for (let f = 0; f < 6; f++) {
    const centerIdx = 9 * f + 4;
    // find dest index of this center facelet: perm[dest] = src
    for (let d = 0; d < 54; d++) if (perm[d] === centerIdx) { map[(d / 9) | 0] = f; break; }
  }
  return map;
}
const VIEWS = [
  { rot: null, inv: false },
  { rot: null, inv: true },
  { rot: ROT_X, inv: false },
  { rot: ROT_X, inv: true },
  { rot: ROT_Z, inv: false },
  { rot: ROT_Z, inv: true },
];
for (const v of VIEWS) v.faceMap = v.rot ? faceMapOf(v.rot) : null;
function viewCube(cube, view) {
  let c = view.inv ? invertCube(cube) : cube;
  if (view.rot) {
    // Rotate the whole cube, then relabel colours so the centres are standard again:
    // conjugation by the rotation, expressed in the fixed-centre cubie model.
    const rotated = applyPermToString(toFacelets(c), view.rot);
    const rename = {};
    for (let f = 0; f < 6; f++) rename[rotated[9 * f + 4]] = FACES[f];
    const relabelled = rotated.split('').map((ch) => rename[ch]).join('');
    c = parseFacelets(relabelled);
  }
  return c;
}
function unviewMoves(moves, view) {
  let ms = moves;
  if (view.rot) ms = ms.map((m) => view.faceMap[moveFace(m)] * 3 + movePower(m));
  if (view.inv) ms = invertSequence(ms);
  return ms;
}

// ---------------------------------------------------------------------------
// Per-cube solving with a shared deterministic node budget.
// ---------------------------------------------------------------------------
const TOTAL_NODE_BUDGET = 20000000;
const PROBE_BUDGET = 60000;
const CHUNKS = [150000, 400000, 900000, 2000000, 4000000, 8000000, 16000000, 32000000, 48000000];

function solveCube(cube, pool, incumbent = null) {
  if (isSolvedCube(cube)) return [];
  const budget = { left: 0 };
  const take = (n) => {
    const use = Math.min(n, pool.left);
    pool.left -= use;
    budget.left = use;
    return use;
  };
  // Round 2: when an incumbent solution is known (improvement sweeps),
  // seed the search with it instead of re-deriving an upper bound from
  // scratch. The incumbent length prunes every phase-1 depth and
  // phase-2 cap from the first node, and the 400k first-solve budget
  // goes to improvement instead. View states (including the sweptAt
  // memo of depths already proven at a given best) persist on the cube
  // across sweeps, so no depth is ever re-proven at the same bound.
  let bestMoves = incumbent;
  if (bestMoves === null) {
    // Initial upper bound from a plain first-solution solve.
    take(400000);
    bestMoves = solveFirst(cube, budget);
    pool.left += Math.max(0, budget.left);
    if (bestMoves === null) {
      // Extremely defensive: retry with the whole remaining pool.
      take(pool.left);
      bestMoves = solveFirst(cube, budget);
      pool.left += Math.max(0, budget.left);
      if (bestMoves === null) return null;
    }
  }
  let best = bestMoves.length;
  // Prepare views (persisted across sweeps on the cube object).
  if (!cube._viewStates) {
    cube._viewStates = VIEWS.map((view) => {
      const vc = viewCube(cube, view);
      if (vc === null) return null;
      const c0 = phase1Coords(vc);
      return { view, cube: vc, lb1: h1(c0.twist, c0.flip, c0.slice), done: false, sweptAt: new Map() };
    }).filter((v) => v !== null);
  }
  const viewStates = cube._viewStates;
  const lb = Math.max(...viewStates.map((v) => v.lb1));
  const runView = (vs, nodes, maxExtra) => {
    if (vs.done || best <= lb) return;
    take(nodes);
    const state = { best, bestMoves: null };
    // Depths ordered by promise: improvements concentrate where depth1 plus a
    // typical phase-2 length lands just under the current best. Early rounds
    // cap the depth so budget is not burned proving the hardest depths first.
    const depths = [];
    for (let d = vs.lb1; d < state.best && d <= vs.lb1 + maxExtra; d++) {
      const sweptBest = vs.sweptAt.get(d);
      if (sweptBest !== undefined && sweptBest <= state.best) continue;
      depths.push(d);
    }
    depths.sort((a, b) => Math.abs(a - (state.best - 12)) - Math.abs(b - (state.best - 12)) || a - b);
    let allDone = depths.length === 0;
    for (const d of depths) {
      if (d >= state.best) continue;
      const completed = searchDepth(vs.cube, budget, state, d);
      if (!completed) { allDone = false; break; }
      vs.sweptAt.set(d, state.best);
      allDone = true;
    }
    pool.left += Math.max(0, budget.left);
    if (allDone && vs.lb1 + maxExtra >= state.best - 1 &&
        depths.every((d) => d >= state.best || vs.sweptAt.get(d) <= state.best)) vs.done = true;
    if (state.bestMoves !== null && state.best < best) {
      const mapped = simplifyMoves(unviewMoves(state.bestMoves, vs.view));
      if (mapped.length < best && isSolvedCube(applyMoves(cube, mapped))) {
        best = mapped.length;
        bestMoves = mapped;
      }
    }
  };
  // Probe every view briefly, then spend growing chunks: identity and inverse
  // views first (usually strongest), rotation views from round 2 on.
  // Probes run once per cube: view states persist across sweeps, and a
  // repeated probe would only re-prove depths the sweptAt memo holds.
  for (const vs of viewStates) {
    if (vs.probed) continue;
    vs.probed = true;
    runView(vs, PROBE_BUDGET, 3);
  }
  const ordered = viewStates.slice().sort((a, b) => a.lb1 - b.lb1);
  for (let round = 0; round < CHUNKS.length; round++) {
    if (best <= lb || pool.left <= 0) break;
    let progressed = false;
    for (let vi = 0; vi < ordered.length; vi++) {
      const vs = ordered[vi];
      if (vs.done || best <= lb || pool.left <= 0) continue;
      if (round < 2 && vs.view.rot !== null) continue;
      runView(vs, CHUNKS[round], 4 + round);
      progressed = true;
    }
    if (!progressed) break;
  }
  return bestMoves;
}

const DEBUG = process.env.RUBIK_DEBUG === '1';
const CNT = { p1: 0, p2: 0, leaf: 0, leafPass: 0, p2calls: 0 };
function main() {
  const I = process.env.MAKEFUN_INPUT_DIR ?? '/input';
  const O = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';
  const t0 = Date.now();
  initTables();
  buildMeetTable();
  if (DEBUG) console.error(`tables ${Date.now() - t0}ms meetStates=${MEET_STATES}`);
  const ids = readdirSync(I).sort().filter((id) => existsSync(join(I, id, 'cube.txt')));
  const shared = { left: TOTAL_NODE_BUDGET };
  // First pass: guaranteed solutions for every cube (small slice of the budget each),
  // then improvement passes share what remains. solveCube handles both phases per cube;
  // to keep every cube safe under a tight budget we solve in two sweeps.
  const cubes = new Map();
  const answers = new Map();
  for (const id of ids) {
    const text = readFileSync(join(I, id, 'cube.txt'), 'utf8').trim();
    const cube = parseFacelets(text);
    cubes.set(id, cube);
    if (cube === null) { answers.set(id, []); continue; }
    if (isSolvedCube(cube)) { answers.set(id, []); continue; }
    const firstBudget = Math.min(250000, Math.max(50000, Math.floor(TOTAL_NODE_BUDGET / ids.length / 4)));
    const budget = { left: Math.min(firstBudget, shared.left) };
    shared.left -= budget.left;
    const first = solveFirst(cube, budget);
    shared.left += Math.max(0, budget.left);
    answers.set(id, first);
  }
  // Improvement sweeps: longest current solutions first, fair node caps per cube,
  // leftovers roll into the next sweep.
  if (DEBUG) console.error(`first pass ${Date.now() - t0}ms budgetLeft=${shared.left} lens=${ids.map((id) => answers.get(id)?.length).join(',')} cnt=${JSON.stringify(CNT)}`);
  for (let sweep = 0; sweep < 6 && shared.left > 0; sweep++) {
    const order = ids.slice()
      .filter((id) => cubes.get(id) !== null && !isSolvedCube(cubes.get(id)))
      .sort((a, b) => (answers.get(b)?.length ?? 99) - (answers.get(a)?.length ?? 99));
    // Weighted caps: cubes with longer current solutions get proportionally
    // more of the remaining budget.
    const weightOf = (id) => Math.max(1, (answers.get(id)?.length ?? 20) - 14);
    let weightLeft = order.reduce((s, id) => s + weightOf(id), 0);
    for (const id of order) {
      if (shared.left <= 0) break;
      const w = weightOf(id);
      const cap = Math.max(400000, Math.floor(shared.left * w / Math.max(1, weightLeft)));
      weightLeft -= w;
      const pool = { left: Math.min(cap, shared.left) };
      const spent0 = pool.left;
      const improved = solveCube(cubes.get(id), pool, answers.get(id));
      shared.left -= (spent0 - pool.left);
      if (improved !== null) {
        const cur = answers.get(id);
        if (cur === null || improved.length < cur.length) answers.set(id, improved);
      }
    }
  }
  if (DEBUG) console.error(`search done ${Date.now() - t0}ms budgetLeft=${shared.left} lens=${ids.map((id) => answers.get(id)?.length).join(',')} cnt=${JSON.stringify(CNT)}`);
  const retryPool = { left: 3000000 };
  for (const id of ids) {
    const cube = cubes.get(id);
    let moves = answers.get(id) ?? [];
    // Final verification: never emit a solution that does not solve its cube.
    if (cube !== null && !isSolvedCube(applyMoves(cube, moves))) {
      const budget = { left: Math.min(800000, retryPool.left) };
      retryPool.left -= budget.left;
      const retry = solveFirst(cube, budget);
      retryPool.left += Math.max(0, budget.left);
      moves = retry !== null && isSolvedCube(applyMoves(cube, retry)) ? retry : [];
    }
    mkdirSync(join(O, id), { recursive: true });
    writeFileSync(join(O, id, 'solution.txt'), moves.map(moveName).join(' ') + '\n');
  }
}

main();
