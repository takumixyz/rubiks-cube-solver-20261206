// Rubik's Cube solver for make.fun's rubiks-cube-solver-01-run-20261206.
// Own implementation of Kociemba's two-phase algorithm (public domain algorithm,
// Herbert Kociemba 1992), written from the cube's geometry: the move tables are
// derived at startup from 3D rotations of the facelets, the coordinates and
// pruning tables are built at runtime, and the search is budgeted by node count
// only (never by wall clock), so two runs write byte-identical answers.
//
// Input: /input/<id>/cube.txt (54-letter facelet string, Kociemba order).
// Output: /output/<id>/solution.txt (moves separated by spaces, half-turn metric).
// Env overrides MAKEFUN_INPUT_DIR / MAKEFUN_OUTPUT_DIR exist for local runs.

import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

export const FACES = 'URFDLB';

// ---------------------------------------------------------------- geometry
// Facelet index = face * 9 + row * 3 + col, faces U,R,F,D,L,B, rows read as the
// face is seen from outside with U up (F at the bottom of U's picture, F at the
// top of D's). Each facelet has a 3D position and an outward normal.

// 3D position of each facelet, per face, row-major.
const FACEPOS = {
  U: [[-1, 1, -1], [0, 1, -1], [1, 1, -1], [-1, 1, 0], [0, 1, 0], [1, 1, 0], [-1, 1, 1], [0, 1, 1], [1, 1, 1]],
  R: [[1, 1, 1], [1, 1, 0], [1, 1, -1], [1, 0, 1], [1, 0, 0], [1, 0, -1], [1, -1, 1], [1, -1, 0], [1, -1, -1]],
  F: [[-1, 1, 1], [0, 1, 1], [1, 1, 1], [-1, 0, 1], [0, 0, 1], [1, 0, 1], [-1, -1, 1], [0, -1, 1], [1, -1, 1]],
  D: [[-1, -1, 1], [0, -1, 1], [1, -1, 1], [-1, -1, 0], [0, -1, 0], [1, -1, 0], [-1, -1, -1], [0, -1, -1], [1, -1, -1]],
  L: [[-1, 1, -1], [-1, 1, 0], [-1, 1, 1], [-1, 0, -1], [-1, 0, 0], [-1, 0, 1], [-1, -1, -1], [-1, -1, 0], [-1, -1, 1]],
  B: [[1, 1, -1], [0, 1, -1], [-1, 1, -1], [1, 0, -1], [0, 0, -1], [-1, 0, -1], [1, -1, -1], [0, -1, -1], [-1, -1, -1]],
};
const NORMAL = { U: [0, 1, 0], R: [1, 0, 0], F: [0, 0, 1], D: [0, -1, 0], L: [-1, 0, 0], B: [0, 0, -1] };

// Per facelet index: {pos, n}. Corners URF, UFL, ULB, UBR, DFR, DLF, DBL, DRB;
// edges UR, UF, UL, UB, DR, DF, DL, DB, FR, FL, BL, BR. Each corner's facelets
// are listed [U/D facelet, then the other two]; each edge's [first, second].
const CORNER_FACELET = [
  [8, 9, 20], [6, 18, 38], [0, 36, 47], [2, 45, 11],
  [29, 26, 15], [27, 44, 24], [33, 53, 42], [35, 17, 51],
];
const EDGE_FACELET = [
  [5, 10], [7, 19], [3, 37], [1, 46],
  [32, 16], [28, 25], [30, 43], [34, 52],
  [23, 12], [21, 41], [50, 39], [48, 14],
];
const CORNER_COLOR = ['URF', 'UFL', 'ULB', 'UBR', 'DFR', 'DLF', 'DBL', 'DRB'];
const EDGE_COLOR = ['UR', 'UF', 'UL', 'UB', 'DR', 'DF', 'DL', 'DB', 'FR', 'FL', 'BL', 'BR'];

const FL = []; // {pos, n} per facelet index
for (let f = 0; f < 6; f++) {
  const face = FACES[f];
  for (let i = 0; i < 9; i++) FL.push({ pos: FACEPOS[face][i], n: NORMAL[face] });
}
const flKey = (p, n) => p.join(',') + '|' + n.join(',');
const FL_INDEX = new Map(FL.map((fl, i) => [flKey(fl.pos, fl.n), i]));

// A quarter turn of a face, as a 3D rotation of (pos, normal), applied to the
// facelets of that face's layer. Clockwise as seen looking at the face.
// (Each was checked against the standard move tables: U maps UBR->URF etc.)
const TURN_ROT = [
  { layer: (p) => p[1] === 1, rot: ([x, y, z]) => [-z, y, x] }, // U
  { layer: (p) => p[0] === 1, rot: ([x, y, z]) => [x, z, -y] }, // R
  { layer: (p) => p[2] === 1, rot: ([x, y, z]) => [y, -x, z] }, // F
  { layer: (p) => p[1] === -1, rot: ([x, y, z]) => [z, y, -x] }, // D
  { layer: (p) => p[0] === -1, rot: ([x, y, z]) => [x, -z, y] }, // L
  { layer: (p) => p[2] === -1, rot: ([x, y, z]) => [-y, x, z] }, // B
];

// Facelet permutation of a quarter turn: P[old] = new index.
function faceletPerm(face) {
  const { layer, rot } = TURN_ROT[face];
  const P = new Array(54);
  for (let i = 0; i < 54; i++) {
    if (!layer(FL[i].pos)) { P[i] = i; continue; }
    P[i] = FL_INDEX.get(flKey(rot(FL[i].pos), rot(FL[i].n)));
  }
  return P;
}

function setOf(arr) { return new Set(arr); }
function sameSet(a, b) {
  if (a.length !== b.length) return false;
  const s = setOf(b);
  return a.every((x) => s.has(x));
}

// Derive a quarter turn's cubie tables from its facelet permutation.
// cp[to] = from (the cubie now at `to` came from `from`); co[to] = the twist of
// that cubie at `to`: the slot of `to` holding the cubie's U/D-coloured facelet.
// ep/eo likewise for edges.
function cubieMove(P) {
  const cp = new Array(8), co = new Array(8), ep = new Array(12), eo = new Array(12);
  for (let c = 0; c < 8; c++) {
    const img = CORNER_FACELET[c].map((f) => P[f]);
    const to = CORNER_FACELET.findIndex((cf) => sameSet(cf, img));
    cp[to] = c;
    co[to] = CORNER_FACELET[to].indexOf(P[CORNER_FACELET[c][0]]);
  }
  for (let e = 0; e < 12; e++) {
    const img = EDGE_FACELET[e].map((f) => P[f]);
    const to = EDGE_FACELET.findIndex((ef) => sameSet(ef, img));
    ep[to] = e;
    eo[to] = P[EDGE_FACELET[e][0]] === EDGE_FACELET[to][0] ? 0 : 1;
  }
  return { cp, co, ep, eo };
}

function composeMove(a, b) {
  // apply a, then b: (a then b)[to] = a[b[to]]-style composition on cp/ep.
  const cp = new Array(8), co = new Array(8), ep = new Array(12), eo = new Array(12);
  for (let i = 0; i < 8; i++) { cp[i] = a.cp[b.cp[i]]; co[i] = (a.co[b.cp[i]] + b.co[i]) % 3; }
  for (let i = 0; i < 12; i++) { ep[i] = a.ep[b.ep[i]]; eo[i] = (a.eo[b.ep[i]] + b.eo[i]) % 2; }
  return { cp, co, ep, eo };
}

// The 18 moves: move m = face * 3 + power (0 quarter, 1 half, 2 counter-quarter).
export const MOVES = [];
{
  const quarters = TURN_ROT.map((_, f) => cubieMove(faceletPerm(f)));
  for (let f = 0; f < 6; f++) {
    MOVES.push(quarters[f]);
    MOVES.push(composeMove(quarters[f], quarters[f]));
    MOVES.push(composeMove(composeMove(quarters[f], quarters[f]), quarters[f]));
  }
}

export const moveName = (m) => FACES[(m / 3) | 0] + ['', '2', "'"][m % 3];
export function parseMoves(text) {
  const out = [];
  for (const tok of text.split(/\s+/)) {
    if (tok === '') continue;
    const m = /^([URFDLB])([2']?)$/.exec(tok);
    if (m === null) return null;
    out.push(FACES.indexOf(m[1]) * 3 + (m[2] === '' ? 0 : m[2] === '2' ? 1 : 2));
  }
  return out;
}

// ---------------------------------------------------------------- cubie state
export function solvedState() {
  return {
    cp: [0, 1, 2, 3, 4, 5, 6, 7], co: [0, 0, 0, 0, 0, 0, 0, 0],
    ep: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  };
}

export function applyMoveInPlace(s, m) {
  const mv = MOVES[m];
  const cp = new Array(8), co = new Array(8), ep = new Array(12), eo = new Array(12);
  for (let i = 0; i < 8; i++) { cp[i] = s.cp[mv.cp[i]]; co[i] = (s.co[mv.cp[i]] + mv.co[i]) % 3; }
  for (let i = 0; i < 12; i++) { ep[i] = s.ep[mv.ep[i]]; eo[i] = (s.eo[mv.ep[i]] + mv.eo[i]) % 2; }
  s.cp = cp; s.co = co; s.ep = ep; s.eo = eo;
  return s;
}

export function isSolved(s) {
  for (let i = 0; i < 8; i++) if (s.cp[i] !== i || s.co[i] !== 0) return false;
  for (let i = 0; i < 12; i++) if (s.ep[i] !== i || s.eo[i] !== 0) return false;
  return true;
}

export function toFacelets(s) {
  const out = new Array(54);
  for (let i = 0; i < 6; i++) out[9 * i + 4] = FACES[i];
  for (let i = 0; i < 8; i++) for (let n = 0; n < 3; n++) out[CORNER_FACELET[i][(n + s.co[i]) % 3]] = CORNER_COLOR[s.cp[i]][n];
  for (let i = 0; i < 12; i++) for (let n = 0; n < 2; n++) out[EDGE_FACELET[i][(n + s.eo[i]) % 2]] = EDGE_COLOR[s.ep[i]][n];
  return out.join('');
}

export function fromFacelets(str) {
  if (typeof str !== 'string' || !/^[URFDLB]{54}$/.test(str)) return null;
  for (let i = 0; i < 6; i++) if (str[9 * i + 4] !== FACES[i]) return null;
  const s = solvedState();
  const seenC = new Set();
  for (let i = 0; i < 8; i++) {
    let ori = 0;
    while (ori < 3 && str[CORNER_FACELET[i][ori]] !== 'U' && str[CORNER_FACELET[i][ori]] !== 'D') ori++;
    if (ori === 3) return null;
    const col1 = str[CORNER_FACELET[i][(ori + 1) % 3]];
    const col2 = str[CORNER_FACELET[i][(ori + 2) % 3]];
    const j = CORNER_COLOR.findIndex((cc) => cc[0] === str[CORNER_FACELET[i][ori]] && cc[1] === col1 && cc[2] === col2);
    if (j < 0 || seenC.has(j)) return null;
    seenC.add(j);
    s.cp[i] = j;
    s.co[i] = ori;
  }
  const seenE = new Set();
  for (let i = 0; i < 12; i++) {
    const a = str[EDGE_FACELET[i][0]];
    const b = str[EDGE_FACELET[i][1]];
    let j = EDGE_COLOR.findIndex((ec) => ec[0] === a && ec[1] === b);
    let o = 0;
    if (j < 0) {
      j = EDGE_COLOR.findIndex((ec) => ec[0] === b && ec[1] === a);
      o = 1;
    }
    if (j < 0 || seenE.has(j)) return null;
    seenE.add(j);
    s.ep[i] = j;
    s.eo[i] = o;
  }
  if (toFacelets(s) !== str) return null;
  return s;
}

// Whole-cube rotations, for trying the two-phase search under different axes:
// rotate the facelet string by a 3D rotation, then relabel the colours so the
// centres match their faces again. (Verified: rotating a single-move cube maps
// U->F, F->D, D->B, B->U for rotX and U->R, R->D, D->L, L->U for rotZ.)
function rotateFacelets(str, R, relabel) {
  const out = new Array(54);
  for (let i = 0; i < 54; i++) {
    const t = FL_INDEX.get(flKey(R(FL[i].pos), R(FL[i].n)));
    out[t] = relabel[str[i]];
  }
  return out.join('');
}
export function rotXFacelets(str) {
  return rotateFacelets(str, ([x, y, z]) => [x, -z, y], { U: 'F', F: 'D', D: 'B', B: 'U', R: 'R', L: 'L' });
}
export function rotZFacelets(str) {
  return rotateFacelets(str, ([x, y, z]) => [y, -x, z], { U: 'R', R: 'D', D: 'L', L: 'U', F: 'F', B: 'B' });
}
// Map a move of the rotated cube back to a move of the original cube.
export const XINV = { U: 'B', F: 'U', D: 'F', B: 'D', R: 'R', L: 'L' };
export const ZINV = { U: 'L', R: 'U', D: 'R', L: 'D', F: 'F', B: 'B' };
export function mapMovesBack(moves, inv) {
  return moves.map((m) => {
    const name = moveName(m);
    return inv[name[0]] + name.slice(1);
  });
}

export function invertState(s) {
  const cp = new Array(8), co = new Array(8), ep = new Array(12), eo = new Array(12);
  for (let i = 0; i < 8; i++) { cp[s.cp[i]] = i; co[s.cp[i]] = (3 - s.co[i]) % 3; }
  for (let i = 0; i < 12; i++) { ep[s.ep[i]] = i; eo[s.ep[i]] = s.eo[i]; }
  return { cp, co, ep, eo };
}
export function invertMoves(moves) {
  // reverse order, invert each move (quarter <-> counter-quarter, half stays)
  return moves.slice().reverse().map((m) => {
    const face = (m / 3) | 0, p = m % 3;
    return face * 3 + (p === 1 ? 1 : 2 - p);
  });
}

// ---------------------------------------------------------------- coordinates
const Cnk = (n, k) => {
  if (k < 0 || k > n) return 0;
  if (k > n / 2) k = n - k;
  let s = 1;
  for (let i = n, j = 1; i !== n - k; i--, j++) { s *= i; s /= j; }
  return Math.round(s);
};
const factorial = (n) => { let r = 1; for (let i = 2; i <= n; i++) r *= i; return r; };
// colex rank of k ascending positions among n: sum C(c_i, i), i = 1..k.
function colexRank(pos, k) {
  let r = 0;
  for (let i = 0; i < k; i++) r += Cnk(pos[i], i + 1);
  return r;
}
// Inverse: the k ascending positions of the given colex rank.
function colexUnrank(rank, n, k) {
  const pos = [];
  let x = k;
  for (let j = n - 1; j >= 0 && x > 0; j--) {
    const c = Cnk(j, x);
    if (rank >= c) { pos.push(j); rank -= c; x--; }
  }
  return pos.reverse();
}
// Lehmer code of `seq` (a permutation of `sorted`).
function lehmerCode(seq, sorted) {
  const rest = sorted.slice();
  let code = 0;
  for (let i = 0; i < seq.length; i++) {
    const j = rest.indexOf(seq[i]);
    code = code * (seq.length - i) + j;
    rest.splice(j, 1);
  }
  return code;
}
function unlehmer(code, sorted) {
  // Inverse of lehmerCode: code = sum_p d[p] * (n-1-p)!, so the least
  // significant digit is d[n-2] (mod 2), then d[n-3] (mod 3), ..., d[0] (mod n).
  const n = sorted.length;
  const digits = new Array(n).fill(0);
  let c = code;
  for (let p = n - 2; p >= 0; p--) {
    digits[p] = c % (n - p);
    c = (c / (n - p)) | 0;
  }
  const rest = sorted.slice();
  const out = [];
  for (let p = 0; p < n; p++) out.push(rest.splice(digits[p], 1)[0]);
  return out;
}

export function twistOf(co) { let v = 0; for (let i = 0; i < 7; i++) v = 3 * v + co[i]; return v; }
export function flipOf(eo) { let v = 0; for (let i = 0; i < 11; i++) v = 2 * v + eo[i]; return v; }
export function sliceOf(ep) {
  // Rank of the slice-edge slots so that the subgroup's slots {8,9,10,11}
  // rank 0: rank the reversed positions (11 - j) in colex order.
  const pos = [];
  for (let j = 0; j < 12; j++) if (ep[j] >= 8) pos.push(11 - j);
  pos.sort((a, b) => a - b);
  return colexRank(pos, 4);
}
export function frtobrOf(ep) {
  const slots = [], edges = [];
  for (let j = 0; j < 12; j++) if (ep[j] >= 8) { slots.push(j); edges.push(ep[j]); }
  return sliceOf(ep) * 24 + lehmerCode(edges, [8, 9, 10, 11]);
}
function subsetCoord(cpOrEp, tracked) {
  // positions (ascending) holding a tracked cubie + their order (Lehmer).
  const pos = [], seq = [];
  for (let j = 0; j < cpOrEp.length; j++) {
    if (tracked.includes(cpOrEp[j])) { pos.push(j); seq.push(cpOrEp[j]); }
  }
  return { pos, seq };
}
export function urftodlfOf(cp) {
  const { pos, seq } = subsetCoord(cp, [0, 1, 2, 3, 4, 5]);
  return colexRank(pos, 6) * 720 + lehmerCode(seq, [0, 1, 2, 3, 4, 5]);
}
export function urtodfOf(ep) {
  const { pos, seq } = subsetCoord(ep, [0, 1, 2, 3, 4, 5]);
  return colexRank(pos, 6) * 720 + lehmerCode(seq, [0, 1, 2, 3, 4, 5]);
}
export function urtoulOf(ep) {
  const { pos, seq } = subsetCoord(ep, [0, 1, 2]);
  return colexRank(pos, 3) * 6 + lehmerCode(seq, [0, 1, 2]);
}
export function ubtodfOf(ep) {
  const { pos, seq } = subsetCoord(ep, [3, 4, 5]);
  return colexRank(pos, 3) * 6 + lehmerCode(seq, [3, 4, 5]);
}
export function cornerParity(cp) {
  let s = 0;
  for (let i = 7; i >= 1; i--) for (let j = i - 1; j >= 0; j--) if (cp[j] > cp[i]) s++;
  return s % 2;
}
// CComb: which slots hold the four U corner pieces 0..3, as a colex rank
// (0..69). Solved = 0. This is the inverse of "which pieces sit in the U
// slots": the slot set has a well-defined move table (a move permutes slots
// by a fixed permutation, so the new slot set is the image of the old one),
// while the piece set does not (which pieces an R2/F2 move swaps out of U
// depends on the exact arrangement, not just the set). A phase-2 U/D quarter
// turn keeps the set; R2/F2/L2/B2 change it, so it tracks the corner/edge
// interaction the other phase-2 coordinates split apart.
export function ccombOf(cp) {
  const slots = [];
  for (let j = 0; j < 8; j++) if (cp[j] < 4) slots.push(j);
  return colexRank(slots, 4);
}
export function setCComb(cp, idx) {
  const slots = colexUnrank(idx, 8, 4);
  const rest = [];
  for (let j = 0; j < 8; j++) if (!slots.includes(j)) rest.push(j);
  for (let i = 0; i < 4; i++) cp[slots[i]] = i;
  for (let i = 0; i < 4; i++) cp[rest[i]] = 4 + i;
}

// Set a state's tracked subset from a coordinate; the untracked cubies fill the
// remaining slots in ascending order. (Any right-inverse of the get works: the
// coordinate only reads the tracked subset.)
export function setSubset(arr, size, tracked, index) {
  const k = tracked.length;
  const fact = factorial(k);
  const a = (index / fact) | 0, b = index % fact;
  // colexUnrank returns positions in descending order; the getter pairs the
  // sequence with positions in ascending slot order, so sort first.
  const pos = colexUnrank(a, size, k).sort((x, y) => x - y);
  const seq = unlehmer(b, tracked);
  const rest = [];
  for (let i = 0; i < size; i++) if (!tracked.includes(i)) rest.push(i);
  const out = new Array(size);
  let ri = 0;
  for (let j = 0; j < size; j++) out[j] = -1;
  for (let i = 0; i < k; i++) out[pos[i]] = seq[i];
  for (let j = 0; j < size; j++) if (out[j] === -1) out[j] = rest[ri++];
  for (let j = 0; j < size; j++) arr[j] = out[j];
}
export function setTwist(co, t) {
  let parity = 0;
  for (let i = 6; i >= 0; i--) { co[i] = t % 3; t = (t / 3) | 0; parity += co[i]; }
  co[7] = (3 - (parity % 3)) % 3;
}
export function setFlip(eo, f) {
  let parity = 0;
  for (let i = 10; i >= 0; i--) { eo[i] = f % 2; f = (f / 2) | 0; parity += eo[i]; }
  eo[11] = (2 - (parity % 2)) % 2;
}
export function setSlice(ep, s) {
  const rev = colexUnrank(s, 12, 4);
  const pos = rev.map((q) => 11 - q).sort((a, b) => a - b);
  const out = new Array(12);
  const rest = [0, 1, 2, 3, 4, 5, 6, 7];
  let ri = 0, si = 0;
  for (let j = 0; j < 12; j++) {
    if (pos.includes(j)) out[j] = [8, 9, 10, 11][si++];
    else out[j] = rest[ri++];
  }
  for (let j = 0; j < 12; j++) ep[j] = out[j];
}
export function setFrtobr(ep, v) {
  const slice = (v / 24) | 0, perm = v % 24;
  const rev = colexUnrank(slice, 12, 4);
  const pos = rev.map((q) => 11 - q).sort((a, b) => a - b);
  const seq = unlehmer(perm, [8, 9, 10, 11]);
  const out = new Array(12);
  const rest = [0, 1, 2, 3, 4, 5, 6, 7];
  let ri = 0, si = 0;
  for (let j = 0; j < 12; j++) {
    if (pos.includes(j)) out[j] = seq[si++];
    else out[j] = rest[ri++];
  }
  for (let j = 0; j < 12; j++) ep[j] = out[j];
}

// ---------------------------------------------------------------- tables
const N_TWIST = 2187, N_FLIP = 2048, N_FRTOBR = 11880, N_SLICE = 495;
const N_URFTODLF = 20160, N_URTODF = 20160, N_URTOUL = 1320, N_UBTODF = 1320;

const T = {};
let TABLES_READY = false;

// Build a coordinate's move table by applying each move to a state set to that
// coordinate (everything else solved) and reading the new coordinate.
function coordMoveTable(size, setFn, getFn) {
  const tab = new Int32Array(size * 18);
  const s = solvedState();
  for (let i = 0; i < size; i++) {
    setFn(s, i);
    const baseCp = s.cp.slice(), baseCo = s.co.slice(), baseEp = s.ep.slice(), baseEo = s.eo.slice();
    for (let m = 0; m < 18; m++) {
      s.cp = baseCp.slice(); s.co = baseCo.slice(); s.ep = baseEp.slice(); s.eo = baseEo.slice();
      applyMoveInPlace(s, m);
      tab[i * 18 + m] = getFn(s);
    }
  }
  return tab;
}

function pruningTable(size, moves, next) {
  const tab = new Uint8Array(size).fill(255);
  tab[0] = 0;
  let done = 1;
  for (let depth = 0; done < size; depth++) {
    for (let i = 0; i < size; i++) {
      if (tab[i] !== depth) continue;
      for (let k = 0; k < moves.length; k++) {
        const j = next(i, moves[k]);
        if (tab[j] === 255) { tab[j] = depth + 1; done++; }
      }
    }
  }
  return tab;
}

export function initTables() {
  if (TABLES_READY) return;
  T.twist = coordMoveTable(N_TWIST, (s, i) => setTwist(s.co, i), (s) => twistOf(s.co));
  T.flip = coordMoveTable(N_FLIP, (s, i) => setFlip(s.eo, i), (s) => flipOf(s.eo));
  T.frtobr = coordMoveTable(N_FRTOBR, (s, i) => setFrtobr(s.ep, i), (s) => frtobrOf(s.ep));
  T.urftodlf = coordMoveTable(N_URFTODLF, (s, i) => setSubset(s.cp, 8, [0, 1, 2, 3, 4, 5], i), (s) => urftodlfOf(s.cp));
  T.urtodf = coordMoveTable(N_URTODF, (s, i) => setSubset(s.ep, 12, [0, 1, 2, 3, 4, 5], i), (s) => urtodfOf(s.ep));
  T.urtoul = coordMoveTable(N_URTOUL, (s, i) => setSubset(s.ep, 12, [0, 1, 2], i), (s) => urtoulOf(s.ep));
  T.ubtodf = coordMoveTable(N_UBTODF, (s, i) => setSubset(s.ep, 12, [3, 4, 5], i), (s) => ubtodfOf(s.ep));
  T.ccomb = coordMoveTable(70, (s, i) => setCComb(s.cp, i), (s) => ccombOf(s.cp));
  // Phase 1 pruning: (twist, slice) and (flip, slice); index = coord * 495 + slice.
  const allMoves = Array.from({ length: 18 }, (_, m) => m);
  T.sliceTwist = pruningTable(N_SLICE * N_TWIST, allMoves, (i, m) => {
    const slice = i % N_SLICE, twist = (i / N_SLICE) | 0;
    return T.twist[twist * 18 + m] * N_SLICE + ((T.frtobr[(slice * 24) * 18 + m] / 24) | 0);
  });
  T.sliceFlip = pruningTable(N_SLICE * N_FLIP, allMoves, (i, m) => {
    const slice = i % N_SLICE, flip = (i / N_SLICE) | 0;
    return T.flip[flip * 18 + m] * N_SLICE + ((T.frtobr[(slice * 24) * 18 + m] / 24) | 0);
  });
  // Phase-1 pruning, third table: (twist, flip) jointly — the distance to
  // twist = 0 and flip = 0 at once, ignoring slice. Neither it nor the slice
  // tables dominate the other, so the max of the three is a tighter bound.
  T.twistFlip = pruningTable(N_FLIP * N_TWIST, allMoves, (i, m) => {
    const flip = (i / N_TWIST) | 0, twist = i % N_TWIST;
    return T.flip[flip * 18 + m] * N_TWIST + T.twist[twist * 18 + m];
  });
  // Phase 2 pruning: (corner/edge perm, slice-edge perm, corner parity).
  // Phase-2 moves keep the slice-edge slots fixed, so only the 24 permutations
  // of the slice edges inside the slice matter. In this ranking the subgroup
  // state has slice rank 0, so the perm move table is read off states with
  // slice 0 (perm = frtobr % 24 there).
  const slicePermMove = (perm, m) => T.frtobr[perm * 18 + m] % 24;
  T.sliceURFtoDLFParity = pruningTable(24 * N_URFTODLF * 2, MOVES2, (i, m) => {
    const parity = i % 2;
    const slice = ((i / 2) | 0) % 24;
    const c = (i / 2 / 24) | 0;
    const flipParity = (m % 3) === 1 ? 0 : 1;
    return (T.urftodlf[c * 18 + m] * 24 + slicePermMove(slice, m)) * 2 + (parity ^ flipParity);
  });
  T.sliceURtoDFParity = pruningTable(24 * N_URTODF * 2, MOVES2, (i, m) => {
    const parity = i % 2;
    const slice = ((i / 2) | 0) % 24;
    const c = (i / 2 / 24) | 0;
    const flipParity = (m % 3) === 1 ? 0 : 1;
    return (T.urtodf[c * 18 + m] * 24 + slicePermMove(slice, m)) * 2 + (parity ^ flipParity);
  });
  // Third phase-2 table: (URtoDF, CComb, parity) jointly. The two tables above
  // split edge and corner information; this one pairs the edge subset with
  // which corners sit in the U layer, catching the joint constraint they miss
  // (a state whose edges need 5 and corners need 5 can jointly need 7).
  // Index = urtodf * 140 + ccomb * 2 + parity (2,822,400 entries).
  T.urtodfCCombP = pruningTable(N_URTODF * 140, MOVES2, (i, m) => {
    const parity = i % 2;
    const ccomb = ((i / 2) | 0) % 70;
    const urtodf = (i / 140) | 0;
    const flipParity = (m % 3) === 1 ? 0 : 1;
    return T.urtodf[urtodf * 18 + m] * 140 + T.ccomb[ccomb * 18 + m] * 2 + (parity ^ flipParity);
  });
  // Merge URtoUL + UBtoDF into URtoDF (or -1 on a clash). At a phase-2 start
  // the cube is in the subgroup, so edges 0..2 and 3..5 sit inside slots 0..7:
  // both coordinates are then at most 55 * 6 + 5 = 335, and a 336 x 336 table
  // covers every phase-2 start.
  const N_MERGE = 336;
  T.merge = new Int32Array(N_MERGE * N_MERGE);
  const ulPos = [], ulSeq = [], ubPos = [], ubSeq = [];
  for (let x = 0; x < N_MERGE; x++) {
    const s = solvedState();
    setSubset(s.ep, 12, [0, 1, 2], x);
    const p = [], q = [];
    for (let j = 0; j < 12; j++) if (s.ep[j] <= 2) { p.push(j); q.push(s.ep[j]); }
    ulPos.push(p); ulSeq.push(q);
  }
  for (let y = 0; y < N_MERGE; y++) {
    const s = solvedState();
    setSubset(s.ep, 12, [3, 4, 5], y);
    const p = [], q = [];
    for (let j = 0; j < 12; j++) if (s.ep[j] >= 3 && s.ep[j] <= 5) { p.push(j); q.push(s.ep[j]); }
    ubPos.push(p); ubSeq.push(q);
  }
  for (let x = 0; x < N_MERGE; x++) {
    for (let y = 0; y < N_MERGE; y++) {
      const pos = ulPos[x].concat(ubPos[y]);
      const seq = ulSeq[x].concat(ubSeq[y]);
      // clash when both claim one slot: positions must be six distinct ones
      const seen = new Set(pos);
      if (seen.size !== 6) { T.merge[x * N_MERGE + y] = -1; continue; }
      // order the six edges by their slot, then rank (colex, Lehmer)
      const order = pos.map((_, i) => i).sort((a, b) => pos[a] - pos[b]);
      const sortedPos = order.map((i) => pos[i]);
      const sortedSeq = order.map((i) => seq[i]);
      T.merge[x * N_MERGE + y] = colexRank(sortedPos, 6) * 720 + lehmerCode(sortedSeq, [0, 1, 2, 3, 4, 5]);
    }
  }
  TABLES_READY = true;
}

// ---------------------------------------------------------------- search
// Phase-2 moves: U, U2, U', R2, F2, D, D2, D', L2, B2.
export const MOVES2 = [0, 1, 2, 4, 7, 9, 10, 11, 13, 16];
const IN_MOVES2 = new Uint8Array(18);
for (const m of MOVES2) IN_MOVES2[m] = 1;

// Moves allowed after a move of face `last` (6 = none): never the same face
// twice running, and opposite faces only in the order U D, R L, F B (opposite
// moves commute, so every solution has an equal-length one in this order).
const NEXT1 = Array.from({ length: 7 }, (_, last) => {
  const out = [];
  for (let face = 0; face < 6; face++)
    if (last === 6 || (face !== last && face !== last - 3))
      for (let p = 0; p < 3; p++) out.push(face * 3 + p);
  return out;
});
const NEXT2 = Array.from({ length: 7 }, (_, last) =>
  MOVES2.filter((m) => last === 6 || (((m / 3) | 0) !== last && ((m / 3) | 0) !== last - 3)));

/**
 * Two-phase search on one cube state, budgeted by node count only.
 * Phase A finds a first solution of at most 22 moves; phase B keeps searching
 * for shorter ones until `nodeBudget` nodes are spent. {moves, nodes}.
 */
export function solveAxis(s0, nodeBudget) {
  initTables();
  const flip0 = flipOf(s0.eo);
  const twist0 = twistOf(s0.co);
  const slice0 = sliceOf(s0.ep);
  const frtobr0 = frtobrOf(s0.ep);
  const parity0 = cornerParity(s0.cp);
  const urftodlf0 = urftodlfOf(s0.cp);
  const urtoul0 = urtoulOf(s0.ep);
  const ubtodf0 = ubtodfOf(s0.ep);
  const ccomb0 = ccombOf(s0.cp);

  const path = new Int8Array(64);
  let best = null;
  let bestLen = 23;
  let spent = 0;
  let stop = false;

  // Lazy third bound: the twist/flip table is only consulted when the two
  // slice tables do not already prune (at a leaf all three are 0 together,
  // so the leaf check is unchanged).
  const dist1 = (flip, twist, slice) => {
    const d = Math.max(T.sliceFlip[flip * N_SLICE + slice], T.sliceTwist[twist * N_SLICE + slice]);
    if (d === 0) return 0;
    const d3 = T.twistFlip[flip * N_TWIST + twist];
    return d3 > d ? d3 : d;
  };
  const dist2 = (urtodf, urftodlf, frtobr, parity, ccomb) => {
    const perm = frtobr % 24;
    return Math.max(
      T.sliceURtoDFParity[(urtodf * 24 + perm) * 2 + parity],
      T.sliceURFtoDLFParity[(urftodlf * 24 + perm) * 2 + parity],
      T.urtodfCCombP[urtodf * 140 + ccomb * 2 + parity]
    );
  };

  function phase2(depth, togo, urtodf, urftodlf, frtobr, parity, ccomb, last) {
    if (++spent > nodeBudget) { stop = true; return false; }
    if (togo === 0) return dist2(urtodf, urftodlf, frtobr, parity, ccomb) === 0;
    if (dist2(urtodf, urftodlf, frtobr, parity, ccomb) > togo) return false;
    const next = NEXT2[last];
    for (let k = 0; k < next.length; k++) {
      const m = next[k];
      path[depth] = m;
      if (phase2(depth + 1, togo - 1,
        T.urtodf[urtodf * 18 + m], T.urftodlf[urftodlf * 18 + m], T.frtobr[frtobr * 18 + m],
        (m % 3) === 1 ? parity : parity ^ 1, T.ccomb[ccomb * 18 + m], (m / 3) | 0)) return true;
      if (stop) return false;
    }
    return false;
  }

  function startPhase2(d1, first) {
    let urftodlf = urftodlf0, frtobr = frtobr0, parity = parity0;
    let urtoul = urtoul0, ubtodf = ubtodf0;
    let ccomb = ccomb0;
    for (let i = 0; i < d1; i++) {
      const m = path[i];
      urftodlf = T.urftodlf[urftodlf * 18 + m];
      frtobr = T.frtobr[frtobr * 18 + m];
      parity = (m % 3) === 1 ? parity : parity ^ 1;
      urtoul = T.urtoul[urtoul * 18 + m];
      ubtodf = T.ubtodf[ubtodf * 18 + m];
      ccomb = T.ccomb[ccomb * 18 + m];
    }
    const urtodf = T.merge[urtoul * 336 + ubtodf];
    if (urtodf < 0) return;
    const last = d1 === 0 ? 6 : (path[d1 - 1] / 3) | 0;
    const d2min = dist2(urtodf, urftodlf, frtobr, parity, ccomb);
    for (let d2 = d2min; d1 + d2 < bestLen; d2++) {
      if (phase2(d1, d2, urtodf, urftodlf, frtobr, parity, ccomb, last)) {
        best = Array.from(path.subarray(0, d1 + d2));
        bestLen = d1 + d2;
        if (first) stop = true;
        return;
      }
      if (stop) return;
    }
  }

  function phase1(depth, togo, flip, twist, slice, last, first) {
    if (++spent > nodeBudget) { stop = true; return; }
    if (togo === 0) {
      if (dist1(flip, twist, slice) === 0 && (depth === 0 || !IN_MOVES2[path[depth - 1]])) startPhase2(depth, first);
      return;
    }
    if (dist1(flip, twist, slice) > togo) return;
    const next = NEXT1[last];
    for (let k = 0; k < next.length; k++) {
      const m = next[k];
      path[depth] = m;
      phase1(depth + 1, togo - 1, T.flip[flip * 18 + m], T.twist[twist * 18 + m],
        (T.frtobr[(slice * 24) * 18 + m] / 24) | 0, (m / 3) | 0, first);
      if (stop) return;
    }
  }

  // Phase A: a first solution of at most 22 moves.
  for (let d1 = 0; d1 < 23 && !stop; d1++) {
    phase1(0, d1, flip0, twist0, slice0, 6, true);
    if (best !== null) break;
  }
  if (best === null) return { moves: null, nodes: spent };
  // Phase B: shorter ones, until the node budget is spent.
  stop = false;
  for (let d1 = 0; d1 < bestLen && !stop; d1++) {
    phase1(0, d1, flip0, twist0, slice0, 6, false);
  }
  return { moves: best, nodes: spent };
}

export function mapMoveNumbers(moves, inv) {
  return moves.map((m) => FACES.indexOf(inv[FACES[(m / 3) | 0]]) * 3 + (m % 3));
}

/**
 * Solve one cube under six views and keep the shortest solution: the three
 * two-phase axes (U/D as-is, F/B via rotX, R/L via rotZ), each in the forward
 * and in the inverse direction. The inverse views solve the inverted cube and
 * invert the moves back: solution(s0) = mapMoves(invert(solution(invert(rot
 * (s0)))), axisMap). Each view gets `nodesPerView` nodes.
 */
export function solveCube(s0, nodesPerView, newViewBudget = nodesPerView) {
  initTables();
  let best = null;
  let totalNodes = 0;
  const consider = (moves) => {
    if (moves && (!best || moves.length < best.length)) best = moves;
  };
  // The two inverse-rotated views are diversity views: they reach G1 states
  // the four main views miss (e.g. i004's 19), and they find them quickly, so
  // they may run on a smaller budget than the main views.
  const views = [
    [s0, null, nodesPerView],
    [fromFacelets(rotXFacelets(toFacelets(s0))), (m) => mapMoveNumbers(m, XINV), nodesPerView],
    [fromFacelets(rotZFacelets(toFacelets(s0))), (m) => mapMoveNumbers(m, ZINV), nodesPerView],
    [invertState(s0), (m) => invertMoves(m), nodesPerView],
    [invertState(fromFacelets(rotXFacelets(toFacelets(s0)))), (m) => mapMoveNumbers(invertMoves(m), XINV), newViewBudget],
    [invertState(fromFacelets(rotZFacelets(toFacelets(s0)))), (m) => mapMoveNumbers(invertMoves(m), ZINV), newViewBudget],
  ];
  for (const [sv, back, budget] of views) {
    const r = solveAxis(sv, budget);
    totalNodes += r.nodes;
    if (r.moves) consider(back ? back(r.moves) : r.moves);
  }
  return { moves: best, nodes: totalNodes };
}

// ---------------------------------------------------------------- entry point
const NODES_PER_VIEW = 6_000_000;
const NEWVIEW_NODES = 2_000_000;

function main() {
  const I = process.env.MAKEFUN_INPUT_DIR ?? '/input';
  const O = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';
  initTables();
  for (const id of readdirSync(I).sort()) {
    const facelets = readFileSync(join(I, id, 'cube.txt'), 'utf8').trim();
    const state = fromFacelets(facelets);
    if (state === null) throw new Error(`${id}/cube.txt names no cube`);
    const { moves } = solveCube(state, NODES_PER_VIEW, NEWVIEW_NODES);
    // Safety: never leave an instance unanswered; an empty file is valid
    // format (0 points) where a solution could not be found.
    const text = moves ? moves.map(moveName).join(' ') : '';
    // Self-check: a found solution must solve the cube.
    if (moves) {
      const check = fromFacelets(facelets);
      for (const m of moves) applyMoveInPlace(check, m);
      if (!isSolved(check)) throw new Error(`${id}: solution does not solve the cube`);
    }
    mkdirSync(join(O, id), { recursive: true });
    writeFileSync(join(O, id, 'solution.txt'), text + '\n');
  }
}

const isMain = process.argv[1] !== undefined && process.argv[1].endsWith('main.ts');
if (isMain) main();
