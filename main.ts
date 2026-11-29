// Rubik's Cube solver — two-phase (Kociemba) written from scratch.
//
// One run answers 10 scrambled cubes (cube.txt facelet strings under
// MAKEFUN_INPUT_DIR/<id>/) and writes solution.txt under
// MAKEFUN_OUTPUT_DIR/<id>/. Deterministic: every search is cut off by a
// fixed node budget, never by the wall clock. No network, no clock reads.
//
// Method: cubie representation (corner/edge permutation + orientation),
// phase 1 reaches the subgroup <U,D,R2,L2,F2,B2> (edges + corners
// oriented, middle-slice edges in the slice), phase 2 solves inside it.
// IDA* with pruning tables built at startup by breadth-first search.
// Searched over 3 axes x {cube, inverse cube} (6 views), shortest wins.
//
// Half-turn metric: U, U2, U' each count one move. Move number m is
// face*3 + power (power 0 = quarter, 1 = half, 2 = counter-quarter),
// faces in order U R F D L B.
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const FACES = 'URFDLB';
const FACE_IDX = (c: string): number => FACES.indexOf(c);

// ---- Basic face turns (clockwise quarter turn, seen from outside) ----
// cp/co/ep/eo tables for U R F D L B. Corner slots URF UFL ULB UBR DFR
// DLF DBL DRB; edge slots UR UF UL UB DR DF DL DB FR FL BL BR.
const BASIC_CP: number[][] = [
  [3, 0, 1, 2, 4, 5, 6, 7],
  [4, 1, 2, 0, 7, 5, 6, 3],
  [1, 5, 2, 3, 0, 4, 6, 7],
  [0, 1, 2, 3, 5, 6, 7, 4],
  [0, 2, 6, 3, 4, 1, 5, 7],
  [0, 1, 3, 7, 4, 5, 2, 6],
];
const BASIC_CO: number[][] = [
  [0, 0, 0, 0, 0, 0, 0, 0],
  [2, 0, 0, 1, 1, 0, 0, 2],
  [1, 2, 0, 0, 2, 1, 0, 0],
  [0, 0, 0, 0, 0, 0, 0, 0],
  [0, 1, 2, 0, 0, 2, 1, 0],
  [0, 0, 1, 2, 0, 0, 2, 1],
];
const BASIC_EP: number[][] = [
  [3, 0, 1, 2, 4, 5, 6, 7, 8, 9, 10, 11],
  [8, 1, 2, 3, 11, 5, 6, 7, 4, 9, 10, 0],
  [0, 9, 2, 3, 4, 8, 6, 7, 1, 5, 10, 11],
  [0, 1, 2, 3, 5, 6, 7, 4, 8, 9, 10, 11],
  [0, 1, 10, 3, 4, 5, 9, 7, 8, 2, 6, 11],
  [0, 1, 2, 11, 4, 5, 6, 10, 8, 9, 3, 7],
];
const BASIC_EO: number[][] = [
  [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  [0, 1, 0, 0, 0, 1, 0, 0, 1, 1, 0, 0],
  [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 1, 1],
];

// A cubie cube: cp/co (8 corners), ep/eo (12 edges). Plain arrays.
type Cubie = { cp: number[]; co: number[]; ep: number[]; eo: number[] };

function solvedCubie(): Cubie {
  return {
    cp: [0, 1, 2, 3, 4, 5, 6, 7],
    co: [0, 0, 0, 0, 0, 0, 0, 0],
    ep: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11],
    eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  };
}

function cloneCubie(c: Cubie): Cubie {
  return { cp: c.cp.slice(), co: c.co.slice(), ep: c.ep.slice(), eo: c.eo.slice() };
}

// Apply one basic quarter turn of `face` to cubie c, in place.
function applyQuarter(c: Cubie, face: number): void {
  const cp = BASIC_CP[face];
  const co = BASIC_CO[face];
  const ep = BASIC_EP[face];
  const eo = BASIC_EO[face];
  const ncp = new Array<number>(8);
  const nco = new Array<number>(8);
  for (let i = 0; i < 8; i++) {
    ncp[i] = c.cp[cp[i]];
    nco[i] = (c.co[cp[i]] + co[i]) % 3;
  }
  const nep = new Array<number>(12);
  const neo = new Array<number>(12);
  for (let i = 0; i < 12; i++) {
    nep[i] = c.ep[ep[i]];
    neo[i] = (c.eo[ep[i]] + eo[i]) % 2;
  }
  c.cp = ncp;
  c.co = nco;
  c.ep = nep;
  c.eo = neo;
}

// Apply move number m (face*3 + power) to cubie c, in place.
function applyMove(c: Cubie, m: number): void {
  const face = (m / 3) | 0;
  const times = (m % 3) + 1;
  for (let k = 0; k < times; k++) applyQuarter(c, face);
}

function applyMoves(c: Cubie, moves: number[]): void {
  for (const m of moves) applyMove(c, m);
}

function isSolvedCubie(c: Cubie): boolean {
  for (let i = 0; i < 8; i++) if (c.cp[i] !== i || c.co[i] !== 0) return false;
  for (let i = 0; i < 12; i++) if (c.ep[i] !== i || c.eo[i] !== 0) return false;
  return true;
}

function invertCubie(c: Cubie): Cubie {
  const out = solvedCubie();
  for (let i = 0; i < 8; i++) {
    out.cp[c.cp[i]] = i;
    out.co[c.cp[i]] = (3 - c.co[i]) % 3;
  }
  for (let i = 0; i < 12; i++) {
    out.ep[c.ep[i]] = i;
    out.eo[c.ep[i]] = c.eo[i];
  }
  return out;
}

// ---- Facelet string <-> cubie ----
// Kociemba order: faces U R F D L B, 9 facelets each, row by row.
// Corner facelet triples (0-based indices into the 54-string) and the
// colour names of the corner cubies in the same slot order.
const CORNER_FACELET: number[][] = [
  [8, 9, 20], [6, 18, 38], [0, 36, 47], [2, 45, 11],
  [29, 26, 15], [27, 44, 24], [33, 53, 42], [35, 17, 51],
];
const EDGE_FACELET: number[][] = [
  [5, 10], [7, 19], [3, 37], [1, 46], [32, 16], [28, 25],
  [30, 43], [34, 52], [23, 12], [21, 41], [50, 39], [48, 14],
];
const CORNER_COLOR = ['URF', 'UFL', 'ULB', 'UBR', 'DFR', 'DLF', 'DBL', 'DRB'];
const EDGE_COLOR = ['UR', 'UF', 'UL', 'UB', 'DR', 'DF', 'DL', 'DB', 'FR', 'FL', 'BL', 'BR'];

function fromFacelets(s: string): Cubie | null {
  if (!/^[URFDLB]{54}$/.test(s)) return null;
  for (let i = 0; i < 6; i++) if (s[9 * i + 4] !== FACES[i]) return null;
  const c = solvedCubie();
  const seenC = new Set<number>();
  for (let i = 0; i < 8; i++) {
    const fl = CORNER_FACELET[i];
    let ori = 0;
    while (ori < 3 && s[fl[ori]] !== 'U' && s[fl[ori]] !== 'D') ori++;
    if (ori === 3) return null;
    const a = s[fl[(ori + 1) % 3]];
    const b = s[fl[(ori + 2) % 3]];
    let j = -1;
    for (let k = 0; k < 8; k++) {
      if (CORNER_COLOR[k][0] === s[fl[ori]] && CORNER_COLOR[k][1] === a && CORNER_COLOR[k][2] === b) { j = k; break; }
    }
    if (j < 0 || seenC.has(j)) return null;
    seenC.add(j);
    c.cp[i] = j;
    c.co[i] = ori;
  }
  const seenE = new Set<number>();
  for (let i = 0; i < 12; i++) {
    const fl = EDGE_FACELET[i];
    const a = s[fl[0]];
    const b = s[fl[1]];
    let j = -1;
    let o = 0;
    for (let k = 0; k < 12; k++) {
      if (EDGE_COLOR[k][0] === a && EDGE_COLOR[k][1] === b) { j = k; o = 0; break; }
      if (EDGE_COLOR[k][0] === b && EDGE_COLOR[k][1] === a) { j = k; o = 1; break; }
    }
    if (j < 0 || seenE.has(j)) return null;
    seenE.add(j);
    c.ep[i] = j;
    c.eo[i] = o;
  }
  return c;
}

function toFacelets(c: Cubie): string {
  const out = new Array<string>(54);
  for (let i = 0; i < 6; i++) out[9 * i + 4] = FACES[i];
  for (let i = 0; i < 8; i++) {
    for (let n = 0; n < 3; n++) {
      out[CORNER_FACELET[i][(n + c.co[i]) % 3]] = CORNER_COLOR[c.cp[i]][n];
    }
  }
  for (let i = 0; i < 12; i++) {
    for (let n = 0; n < 2; n++) {
      out[EDGE_FACELET[i][(n + c.eo[i]) % 2]] = EDGE_COLOR[c.ep[i]][n];
    }
  }
  return out.join('');
}

const MOVE_NAME = (m: number): string => FACES[(m / 3) | 0] + ['', '2', "'"][m % 3];

// ---- Coordinates ----
// twist: corner orientation, 3^7 = 2187. flip: edge orientation,
// 2^11 = 2048. slice: positions of the 4 middle-slice edges (FR FL BL
// BR) among the 12 slots, C(12,4) = 495; solved slice index is 494.
// corner perm: 8! = 40320. UD-edge perm: 8! = 40320. middle perm: 4! = 24.
const N_TWIST = 2187;
const N_FLIP = 2048;
const N_SLICE = 495;
const SOLVED_SLICE = 494;
const N_CORN = 40320;
const N_EDGE = 40320;
const N_MID = 24;

const FACT = [1, 1, 2, 6, 24, 120, 720, 5040, 40320];
const COMB: number[][] = [];
for (let n = 0; n <= 12; n++) {
  COMB.push(new Array<number>(13).fill(0));
  COMB[n][0] = 1;
  for (let k = 1; k <= n; k++) COMB[n][k] = COMB[n - 1][k - 1] + COMB[n - 1][k];
}
const Cnk = (n: number, k: number): number => (n < 0 || k < 0 || k > n ? 0 : COMB[n][k]);

function twistIdx(co: number[]): number {
  let v = 0;
  for (let i = 0; i < 7; i++) v = v * 3 + co[i];
  return v;
}
function idxToTwist(v: number, co: number[]): void {
  let s = 0;
  for (let i = 6; i >= 0; i--) {
    co[i] = v % 3;
    s += co[i];
    v = (v / 3) | 0;
  }
  co[7] = (3 - (s % 3)) % 3;
}
function flipIdx(eo: number[]): number {
  let v = 0;
  for (let i = 0; i < 11; i++) v = v * 2 + eo[i];
  return v;
}
function idxToFlip(v: number, eo: number[]): void {
  let s = 0;
  for (let i = 10; i >= 0; i--) {
    eo[i] = v % 2;
    s += eo[i];
    v = (v / 2) | 0;
  }
  eo[11] = s % 2;
}
// Positions holding middle edges (ep >= 8), sorted a<b<c<d; index is
// C(a,1)+C(b,2)+C(c,3)+C(d,4); solved positions 8,9,10,11 give 494.
function sliceIdx(ep: number[]): number {
  const pos: number[] = [];
  for (let i = 0; i < 12; i++) if (ep[i] >= 8) pos.push(i);
  return Cnk(pos[0], 1) + Cnk(pos[1], 2) + Cnk(pos[2], 3) + Cnk(pos[3], 4);
}
function idxToSlicePositions(v: number): number[] {
  let d = 11;
  while (Cnk(d, 4) > v) d--;
  v -= Cnk(d, 4);
  let c = 10;
  while (Cnk(c, 3) > v) c--;
  v -= Cnk(c, 3);
  let b = 9;
  while (Cnk(b, 2) > v) b--;
  v -= Cnk(b, 2);
  let a = 8;
  while (Cnk(a, 1) > v) a--;
  return [a, b, c, d];
}
// Lehmer code of a permutation of 0..n-1.
function permIdx(p: number[]): number {
  let v = 0;
  const n = p.length;
  for (let i = 0; i < n; i++) {
    let smaller = 0;
    for (let j = i + 1; j < n; j++) if (p[j] < p[i]) smaller++;
    v += smaller * FACT[n - 1 - i];
  }
  return v;
}
function idxToPerm(v: number, n: number, out: number[]): void {
  const avail: number[] = [];
  for (let i = 0; i < n; i++) avail.push(i);
  for (let i = 0; i < n; i++) {
    const f = FACT[n - 1 - i];
    const k = (v / f) | 0;
    v -= k * f;
    out[i] = avail.splice(k, 1)[0];
  }
}
function cornPermIdx(cp: number[]): number { return permIdx(cp); }
function edgePermIdx(ep: number[]): number {
  // UD edges (values 0..7) at slots 0..7.
  const p: number[] = [];
  for (let i = 0; i < 8; i++) p.push(ep[i]);
  return permIdx(p);
}
function midPermIdx(ep: number[]): number {
  const p: number[] = [];
  for (let i = 8; i < 12; i++) p.push(ep[i] - 8);
  return permIdx(p);
}

// ---- Coordinate move tables (built once, by applying moves) ----
function buildCoordTables(): {
  twistMove: Int32Array; flipMove: Int32Array; sliceMove: Int32Array;
  cornMove: Int32Array; edgeMove: Int32Array; midMove: Int32Array;
} {
  // Int32Array throughout: corner/edge perm indices reach 40319, past
  // Int16's 32767 ceiling (an Int16 cornMove silently corrupted the
  // phase-2 tables and made phase 2 unsolvable).
  const twistMove = new Int32Array(N_TWIST * 18);
  const flipMove = new Int32Array(N_FLIP * 18);
  const sliceMove = new Int32Array(N_SLICE * 18);
  const c = solvedCubie();
  for (let t = 0; t < N_TWIST; t++) {
    idxToTwist(t, c.co);
    for (let m = 0; m < 18; m++) {
      const d = cloneCubie(c);
      applyMove(d, m);
      twistMove[t * 18 + m] = twistIdx(d.co);
    }
  }
  for (let f = 0; f < N_FLIP; f++) {
    idxToFlip(f, c.eo);
    for (let m = 0; m < 18; m++) {
      const d = cloneCubie(c);
      applyMove(d, m);
      flipMove[f * 18 + m] = flipIdx(d.eo);
    }
  }
  for (let s = 0; s < N_SLICE; s++) {
    const pos = idxToSlicePositions(s);
    const midAt = new Set(pos);
    let mid = 8;
    let ud = 0;
    for (let i = 0; i < 12; i++) c.ep[i] = midAt.has(i) ? mid++ : ud++;
    for (let m = 0; m < 18; m++) {
      const d = cloneCubie(c);
      applyMove(d, m);
      sliceMove[s * 18 + m] = sliceIdx(d.ep);
    }
  }
  // Phase-2 moves only: U U2 U' D D2 D' R2 L2 F2 B2.
  const P2 = [0, 1, 2, 9, 10, 11, 4, 13, 7, 16];
  const cornMove = new Int32Array(N_CORN * 10);
  const edgeMove = new Int32Array(N_EDGE * 10);
  const midMove = new Int32Array(N_MID * 10);
  const cp = new Array<number>(8);
  const ep8 = new Array<number>(8);
  const mp = new Array<number>(4);
  for (let p = 0; p < N_CORN; p++) {
    idxToPerm(p, 8, cp);
    const d = solvedCubie();
    d.cp = cp.slice();
    for (let k = 0; k < 10; k++) {
      const e = cloneCubie(d);
      applyMove(e, P2[k]);
      cornMove[p * 10 + k] = cornPermIdx(e.cp);
    }
  }
  for (let p = 0; p < N_EDGE; p++) {
    idxToPerm(p, 8, ep8);
    const d = solvedCubie();
    for (let i = 0; i < 8; i++) d.ep[i] = ep8[i];
    for (let k = 0; k < 10; k++) {
      const e = cloneCubie(d);
      applyMove(e, P2[k]);
      edgeMove[p * 10 + k] = edgePermIdx(e.ep);
    }
  }
  for (let p = 0; p < N_MID; p++) {
    idxToPerm(p, 4, mp);
    const d = solvedCubie();
    for (let i = 0; i < 4; i++) d.ep[8 + i] = mp[i] + 8;
    for (let k = 0; k < 10; k++) {
      const e = cloneCubie(d);
      applyMove(e, P2[k]);
      midMove[p * 10 + k] = midPermIdx(e.ep);
    }
  }
  return { twistMove, flipMove, sliceMove, cornMove, edgeMove, midMove };
}

// Breadth-first distances from `start` over a move table with nMoves
// columns. Unvisited stays -1.
function bfsDist(nStates: number, moveTable: Int32Array, nMoves: number, start: number): Int8Array {
  const dist = new Int8Array(nStates).fill(-1);
  const queue = new Int32Array(nStates);
  let head = 0;
  let tail = 0;
  dist[start] = 0;
  queue[tail++] = start;
  while (head < tail) {
    const s = queue[head++];
    const d = dist[s] + 1;
    const base = s * nMoves;
    for (let m = 0; m < nMoves; m++) {
      const ns = moveTable[base + m];
      if (dist[ns] < 0) {
        dist[ns] = d;
        queue[tail++] = ns;
      }
    }
  }
  return dist;
}

type Tables = ReturnType<typeof buildCoordTables> & {
  twistDist: Int8Array; flipDist: Int8Array; sliceDist: Int8Array;
  twistFlipDist: Int8Array; sliceTwistDist: Int8Array; sliceFlipDist: Int8Array;
  cornDist: Int8Array; edgeDist: Int8Array;
  cornMidDist: Int8Array; edgeMidDist: Int8Array;
};

function buildTables(): Tables {
  const t = buildCoordTables();
  const twistDist = bfsDist(N_TWIST, t.twistMove, 18, 0);
  const flipDist = bfsDist(N_FLIP, t.flipMove, 18, 0);
  const sliceDist = bfsDist(N_SLICE, t.sliceMove, 18, SOLVED_SLICE);
  // Combined pair tables: BFS over (twist,flip), (slice,twist),
  // (slice,flip). Index = a*N2 + b; start is the solved pair.
  const pairBfs = (
    n1: number, n2: number, m1: Int32Array, m2: Int32Array, start: number,
  ): Int8Array => {
    const n = n1 * n2;
    const dist = new Int8Array(n).fill(-1);
    const queue = new Int32Array(n);
    let head = 0;
    let tail = 0;
    dist[start] = 0;
    queue[tail++] = start;
    while (head < tail) {
      const s = queue[head++];
      const d = dist[s] + 1;
      const a = (s / n2) | 0;
      const b = s % n2;
      const b1 = a * 18;
      const b2 = b * 18;
      for (let m = 0; m < 18; m++) {
        const ns = m1[b1 + m] * n2 + m2[b2 + m];
        if (dist[ns] < 0) {
          dist[ns] = d;
          queue[tail++] = ns;
        }
      }
    }
    return dist;
  };
  const twistFlipDist = pairBfs(N_TWIST, N_FLIP, t.twistMove, t.flipMove, 0);
  const sliceTwistDist = pairBfs(N_SLICE, N_TWIST, t.sliceMove, t.twistMove, SOLVED_SLICE * N_TWIST);
  const sliceFlipDist = pairBfs(N_SLICE, N_FLIP, t.sliceMove, t.flipMove, SOLVED_SLICE * N_FLIP);
  const cornDist = bfsDist(N_CORN, t.cornMove, 10, 0);
  const edgeDist = bfsDist(N_EDGE, t.edgeMove, 10, 0);
  const pairBfs10 = (
    n1: number, n2: number, m1: Int32Array, m2: Int32Array, start: number,
  ): Int8Array => {
    const n = n1 * n2;
    const dist = new Int8Array(n).fill(-1);
    const queue = new Int32Array(n);
    let head = 0;
    let tail = 0;
    dist[start] = 0;
    queue[tail++] = start;
    while (head < tail) {
      const s = queue[head++];
      const d = dist[s] + 1;
      const a = (s / n2) | 0;
      const b = s % n2;
      const b1 = a * 10;
      const b2 = b * 10;
      for (let m = 0; m < 10; m++) {
        const ns = m1[b1 + m] * n2 + m2[b2 + m];
        if (dist[ns] < 0) {
          dist[ns] = d;
          queue[tail++] = ns;
        }
      }
    }
    return dist;
  };
  const cornMidDist = pairBfs10(N_CORN, N_MID, t.cornMove, t.midMove, 0);
  const edgeMidDist = pairBfs10(N_EDGE, N_MID, t.edgeMove, t.midMove, 0);
  return {
    ...t, twistDist, flipDist, sliceDist, twistFlipDist, sliceTwistDist,
    sliceFlipDist, cornDist, edgeDist, cornMidDist, edgeMidDist,
  };
}

// ---- Search ----
const P2 = [0, 1, 2, 9, 10, 11, 4, 13, 7, 16]; // U U2 U' D D2 D' R2 L2 F2 B2
const P2_FACE = P2.map((m) => (m / 3) | 0);
const OPP = [3, 4, 5, 0, 1, 2]; // opposite face of U R F D L B

// Node budget per cube (deterministic cutoff, never the clock).
const NODE_BUDGET_PER_CUBE = 3000000;
// Stop searching more views once a solution this short is found.
const GOOD_ENOUGH_LEN = 16;

let TABLES: Tables;

class Searcher {
  nodes = 0;
  nodeLimit = 0;
  aborted = false;
  best: number[] | null = null;
  bestLen = 99;
  curD = 21; // total-depth target of the current iterative-deepening round
  found = false; // a solution was found in the current round
  base: Cubie = solvedCubie();
  seq1: number[] = [];
  seq2: number[] = [];

  phase1Prune(twist: number, flip: number, slice: number): number {
    const t = TABLES;
    let p = t.twistFlipDist[twist * N_FLIP + flip];
    const s2 = t.sliceTwistDist[slice * N_TWIST + twist];
    if (s2 > p) p = s2;
    const s3 = t.sliceFlipDist[slice * N_FLIP + flip];
    if (s3 > p) p = s3;
    return p;
  }

  phase2(corn: number, edge: number, mid: number, left: number, prevFace: number, prevPrevFace: number): void {
    if (this.aborted || this.found) return;
    if (++this.nodes > this.nodeLimit) { this.aborted = true; return; }
    const t = TABLES;
    if (corn === 0 && edge === 0 && mid === 0) {
      const sol = this.seq1.concat(this.seq2);
      if (sol.length < this.bestLen) {
        this.best = sol;
        this.bestLen = sol.length;
        this.found = true;
      }
      return;
    }
    if (left === 0) return;
    let p = t.cornMidDist[corn * N_MID + mid];
    const e = t.edgeMidDist[edge * N_MID + mid];
    if (e > p) p = e;
    if (p > left) return;
    for (let k = 0; k < 10; k++) {
      const face = P2_FACE[k];
      if (face === prevFace) continue;
      if (face === OPP[prevFace] && face === prevPrevFace) continue;
      this.seq2.push(P2[k]);
      this.phase2(
        t.cornMove[corn * 10 + k], t.edgeMove[edge * 10 + k], t.midMove[mid * 10 + k],
        left - 1, face, prevFace,
      );
      this.seq2.pop();
      if (this.aborted || this.found) return;
    }
  }

  // Phase 2 from a G1 state: one depth-first search with the tight
  // limit curD - |phase1| (the outer loop over total depth D is what
  // tightens the bound; deepening per state instead burns the budget
  // on failed levels — a single G1 state cost 430k nodes that way).
  runPhase2(): void {
    const g1 = cloneCubie(this.base);
    applyMoves(g1, this.seq1);
    const left = this.curD - this.seq1.length;
    if (left < 0) return;
    const corn = cornPermIdx(g1.cp);
    const edge = edgePermIdx(g1.ep);
    const mid = midPermIdx(g1.ep);
    const t = TABLES;
    let p = t.cornMidDist[corn * N_MID + mid];
    const e = t.edgeMidDist[edge * N_MID + mid];
    if (e > p) p = e;
    if (p > left) return;
    this.seq2 = [];
    this.phase2(corn, edge, mid, left, -1, -1);
  }

  phase1(twist: number, flip: number, slice: number, left: number, prevFace: number, prevPrevFace: number): void {
    if (this.aborted || this.found) return;
    if (++this.nodes > this.nodeLimit) { this.aborted = true; return; }
    if (left === 0) {
      if (twist === 0 && flip === 0 && slice === SOLVED_SLICE) this.runPhase2();
      return;
    }
    if (this.phase1Prune(twist, flip, slice) > left) return;
    const t = TABLES;
    for (let m = 0; m < 18; m++) {
      const face = (m / 3) | 0;
      if (face === prevFace) continue;
      if (face === OPP[prevFace] && face === prevPrevFace) continue;
      this.seq1.push(m);
      this.phase1(
        t.twistMove[twist * 18 + m], t.flipMove[flip * 18 + m], t.sliceMove[slice * 18 + m],
        left - 1, face, prevFace,
      );
      this.seq1.pop();
      if (this.aborted || this.found) return;
    }
  }

  // Solve one (possibly transformed) cube with a node budget.
  // Iterative deepening on total depth D: the first D that yields a
  // solution is (near-)shortest for this view. Only depths < maxD are
  // tried, so later views only hunt for improvements over the best.
  // Each D round gets an equal share of the view budget that is left:
  // without this, one expensive round (e.g. D=21) eats the whole view
  // budget and the round that holds the solution (D=22) never runs.
  solveView(cube: Cubie, budget: number, maxD1: number, maxD: number, minD = 16, d1Low = maxD1): number[] | null {
    this.nodes = 0;
    this.aborted = false;
    this.best = null;
    this.bestLen = 99;
    this.base = cube;
    this.seq1 = [];
    this.seq2 = [];
    const twist = twistIdx(cube.co);
    const flip = flipIdx(cube.eo);
    const slice = sliceIdx(cube.ep);
    const p1min = this.phase1Prune(twist, flip, slice);
    const rounds: number[] = [];
    for (let D = minD; D <= maxD; D++) rounds.push(D);
    const R = rounds.length;
    for (let ri = 0; ri < R; ri++) {
      if (this.nodes >= budget) break;
      const D = rounds[ri];
      // Half of what is left: early rounds are cheap and underuse their
      // share, so the productive late rounds keep a large budget; one
      // expensive round still cannot starve the rounds after it.
      this.nodeLimit = this.nodes + Math.ceil((budget - this.nodes) / 2);
      this.aborted = false;
      this.curD = D;
      this.found = false;
      // The deepest phase-1 level only pays off at high total depth;
      // at low D it would eat the round proving nothing.
      const d1max = Math.min(D >= 23 ? maxD1 : d1Low, D);
      for (let d1 = p1min; d1 <= d1max; d1++) {
        if (this.aborted || this.found) break;
        this.seq1 = [];
        this.phase1(twist, flip, slice, d1, -1, -1);
      }
      if (this.found) break;
    }
    return this.best;
  }
}

// ---- Whole-cube rotations (axis views) ----
// 3D coords of a facelet's centre (face f, row r, col c), x toward R,
// y toward U, z toward F, in units of 1/3 of a cubie: the face plane
// sits at +/-3, the in-plane coords at -2, 0 or +2. Facelet pictures
// are seen from outside, U up for the side faces, F at the bottom of
// U's picture and at the top of D's.
function faceletCoords(f: number, r: number, c: number): [number, number, number] {
  if (f === 0) return [2 * (c - 1), 3, 2 * (r - 1)];
  if (f === 1) return [3, 2 * (1 - r), 2 * (1 - c)];
  if (f === 2) return [2 * (c - 1), 2 * (1 - r), 3];
  if (f === 3) return [2 * (c - 1), -3, 2 * (1 - r)];
  if (f === 4) return [-3, 2 * (1 - r), 2 * (c - 1)];
  return [2 * (1 - c), 2 * (1 - r), -3];
}
const COORD_TO_INDEX = new Map<string, number>();
for (let f = 0; f < 6; f++) {
  for (let r = 0; r < 3; r++) {
    for (let c = 0; c < 3; c++) {
      COORD_TO_INDEX.set(faceletCoords(f, r, c).join(','), f * 9 + r * 3 + c);
    }
  }
}

// A rotation is a map of 3D coords. Returns the facelet permutation
// perm (new string index j holds old string index perm[j]) and the face
// map sigma (facelets from face f end up on face sigma[f]).
function makeRotation(rot: (x: number, y: number, z: number) => [number, number, number]): {
  perm: number[]; faceMap: number[];
} {
  const perm = new Array<number>(54);
  const faceMap = new Array<number>(6);
  for (let f = 0; f < 6; f++) {
    for (let r = 0; r < 3; r++) {
      for (let c = 0; c < 3; c++) {
        const [x, y, z] = faceletCoords(f, r, c);
        const [nx, ny, nz] = rot(x, y, z);
        const j = COORD_TO_INDEX.get([nx, ny, nz].join(',')) as number;
        perm[j] = f * 9 + r * 3 + c;
        if (r === 1 && c === 1) faceMap[f] = (j / 9) | 0;
      }
    }
  }
  return { perm, faceMap };
}
// Rotation A: R becomes U (about the F axis). Rotation B: B becomes U
// (about the R axis). Identity is the third axis.
const ROT_A = makeRotation((x, y, z) => [-y, x, z]);
const ROT_B = makeRotation((x, y, z) => [x, -z, y]);

// Rotate the cube's facelets by a whole-cube rotation and relabel the
// colours so the result is again a valid facelet string in standard
// orientation: the face that was R becomes the new U, and so on. The
// relabelling is what makes the rotated cube solvable with R/L (or F/B)
// as its U/D axis.
function rotateCubeFacelets(s: string, rot: { perm: number[]; faceMap: number[] }): string {
  const out = new Array<string>(54);
  for (let j = 0; j < 54; j++) {
    out[j] = FACES[rot.faceMap[FACE_IDX(s[rot.perm[j]])]];
  }
  return out.join('');
}


// A move on face f' of the rotated cube is a move on face sigma^-1(f')
// of the original cube, same power.
function unmapMoves(moves: number[], faceMap: number[]): number[] {
  const inv = new Array<number>(6);
  for (let f = 0; f < 6; f++) inv[faceMap[f]] = f;
  return moves.map((m) => inv[(m / 3) | 0] * 3 + (m % 3));
}

function invertMoves(moves: number[]): number[] {
  const out: number[] = [];
  for (let i = moves.length - 1; i >= 0; i--) {
    const m = moves[i];
    out.push(((m / 3) | 0) * 3 + (m % 3 === 0 ? 2 : m % 3 === 2 ? 0 : 1));
  }
  return out;
}

// Solve one cube over 6 views (3 axes x {cube, inverse}), shortest wins.
// Every candidate is verified by replaying it on the original cube.
function solveCube(cube: Cubie): number[] {
  const searcher = new Searcher();
  let best: number[] | null = null;
  let used = 0;
  const views: { cube: Cubie; unmap: (ms: number[]) => number[] }[] = [];
  const facelets = toFacelets(cube);
  const inv = invertCubie(cube);
  const invFacelets = toFacelets(inv);
  const rotA = rotateCubeFacelets(facelets, ROT_A);
  const rotB = rotateCubeFacelets(facelets, ROT_B);
  const rotAInv = rotateCubeFacelets(invFacelets, ROT_A);
  const rotBInv = rotateCubeFacelets(invFacelets, ROT_B);
  const idMap = (ms: number[]): number[] => ms;
  // Rotated views are parsed from facelet strings; a null parse (should
  // never happen for a legal cube) must not poison the view list — skip
  // that view instead of crashing the whole run.
  const addView = (parsed: Cubie | null, unmap: (ms: number[]) => number[]): void => {
    if (parsed !== null) views.push({ cube: parsed, unmap });
  };
  views.push({ cube, unmap: idMap }, { cube: inv, unmap: invertMoves });
  addView(fromFacelets(rotA), (ms) => unmapMoves(ms, ROT_A.faceMap));
  addView(fromFacelets(rotAInv), (ms) => invertMoves(unmapMoves(ms, ROT_A.faceMap)));
  addView(fromFacelets(rotB), (ms) => unmapMoves(ms, ROT_B.faceMap));
  addView(fromFacelets(rotBInv), (ms) => invertMoves(unmapMoves(ms, ROT_B.faceMap)));
  for (let vi = 0; vi < views.length; vi++) {
    if (used >= NODE_BUDGET_PER_CUBE) break;
    if (best !== null && best.length <= GOOD_ENOUGH_LEN) break;
    const remaining = NODE_BUDGET_PER_CUBE - used;
    const viewsLeft = views.length - vi;
    const budget = Math.ceil(remaining / viewsLeft);
    // Later views only hunt for something shorter than the best so far.
    const maxD = best === null ? 23 : best.length - 1;
    const sol = searcher.solveView(views[vi].cube, budget, 10, maxD);
    used += searcher.nodes;
    if (sol !== null) {
      const mapped = views[vi].unmap(sol);
      const check = cloneCubie(cube);
      applyMoves(check, mapped);
      if (isSolvedCubie(check) && (best === null || mapped.length < best.length)) {
        best = mapped;
      }
    }
  }
  if (best === null) {
    // Deep fallback, only for cubes no view could solve: phase-1 depth
    // up to 11 at high total depth, all six views sharing 1M nodes.
    let fbUsed = 0;
    for (let vi = 0; vi < views.length; vi++) {
      if (fbUsed >= 1000000) break;
      const fbBudget = Math.ceil((1000000 - fbUsed) / (views.length - vi));
      const sol = searcher.solveView(views[vi].cube, fbBudget, 11, 25, 21, 10);
      fbUsed += searcher.nodes;
      if (sol !== null) {
        const mapped = views[vi].unmap(sol);
        const check = cloneCubie(cube);
        applyMoves(check, mapped);
        if (isSolvedCubie(check)) { best = mapped; break; }
      }
    }
  }
  return best ?? [];
}

// ---- Driver ----
const INPUT_DIR = process.env.MAKEFUN_INPUT_DIR ?? '/input';
const OUTPUT_DIR = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';

TABLES = buildTables();
for (const id of readdirSync(INPUT_DIR).sort()) {
  let moves: number[] = [];
  try {
    const facelets = readFileSync(join(INPUT_DIR, id, 'cube.txt'), 'utf8').trim();
    const cube = fromFacelets(facelets);
    if (cube !== null) moves = solveCube(cube);
  } catch {
    moves = [];
  }
  mkdirSync(join(OUTPUT_DIR, id), { recursive: true });
  writeFileSync(join(OUTPUT_DIR, id, 'solution.txt'), moves.map(MOVE_NAME).join(' ') + '\n');
}
