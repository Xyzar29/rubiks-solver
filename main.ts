// Rubik's cube solver for make.fun's "Build the best Rubik's Cube solver, 6 December 2026" bounty.
// My own implementation of Kociemba's two-phase algorithm, written from scratch:
// a cubie model with coordinates (twist/flip/FRtoBR/URFtoDLF/URtoDF), runtime-built
// move and pruning tables, a unified phase-1 depth-first search that records every
// subgroup state it meets (each prefix visited once), and phase 2 on the most
// promising leaves. The same cube is solved in three orientations (UD, RL, FB as
// the phase-1 axis) and the shortest solution is kept. A classic first-solution
// search is the safety net, so every cube is always answered. Deterministic: the
// only budgets are node counts, never the clock.
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const FACES = 'URFDLB';

// ---- cubie model -----------------------------------------------------------
// Corners URF UFL ULB UBR DFR DLF DBL DRB (0..7); edges UR UF UL UB DR DF DL DB FR FL BL BR (0..11).
// The six quarter turns as cubie permutations + orientation deltas (Kociemba's move cubes).
const BASIC = [
  { cp: [3, 0, 1, 2, 4, 5, 6, 7], co: [0, 0, 0, 0, 0, 0, 0, 0], ep: [3, 0, 1, 2, 4, 5, 6, 7, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  { cp: [4, 1, 2, 0, 7, 5, 6, 3], co: [2, 0, 0, 1, 1, 0, 0, 2], ep: [8, 1, 2, 3, 11, 5, 6, 7, 4, 9, 10, 0], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  { cp: [1, 5, 2, 3, 0, 4, 6, 7], co: [1, 2, 0, 0, 2, 1, 0, 0], ep: [0, 9, 2, 3, 4, 8, 6, 7, 1, 5, 10, 11], eo: [0, 1, 0, 0, 0, 1, 0, 0, 1, 1, 0, 0] },
  { cp: [0, 1, 2, 3, 5, 6, 7, 4], co: [0, 0, 0, 0, 0, 0, 0, 0], ep: [0, 1, 2, 3, 5, 6, 7, 4, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  { cp: [0, 2, 6, 3, 4, 1, 5, 7], co: [0, 1, 2, 0, 0, 2, 1, 0], ep: [0, 1, 10, 3, 4, 5, 9, 7, 8, 2, 6, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  { cp: [0, 1, 3, 7, 4, 5, 2, 6], co: [0, 0, 1, 2, 0, 0, 2, 1], ep: [0, 1, 2, 11, 4, 5, 6, 10, 8, 9, 3, 7], eo: [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 1, 1] },
];

const f = (face, n) => 9 * FACES.indexOf(face) + n - 1;
const CORNER_FACELET = [
  [f('U', 9), f('R', 1), f('F', 3)], [f('U', 7), f('F', 1), f('L', 3)],
  [f('U', 1), f('L', 1), f('B', 3)], [f('U', 3), f('B', 1), f('R', 3)],
  [f('D', 3), f('F', 9), f('R', 7)], [f('D', 1), f('L', 9), f('F', 7)],
  [f('D', 7), f('B', 9), f('L', 7)], [f('D', 9), f('R', 9), f('B', 7)],
];
const EDGE_FACELET = [
  [f('U', 6), f('R', 2)], [f('U', 8), f('F', 2)], [f('U', 4), f('L', 2)], [f('U', 2), f('B', 2)],
  [f('D', 6), f('R', 8)], [f('D', 2), f('F', 8)], [f('D', 4), f('L', 8)], [f('D', 8), f('B', 8)],
  [f('F', 6), f('R', 4)], [f('F', 4), f('L', 6)], [f('B', 6), f('L', 4)], [f('B', 4), f('R', 6)],
];
const CORNER_COLOR = ['URF', 'UFL', 'ULB', 'UBR', 'DFR', 'DLF', 'DBL', 'DRB'];
const EDGE_COLOR = ['UR', 'UF', 'UL', 'UB', 'DR', 'DF', 'DL', 'DB', 'FR', 'FL', 'BL', 'BR'];

class Cube {
  constructor() {
    this.cp = [0, 1, 2, 3, 4, 5, 6, 7];
    this.co = [0, 0, 0, 0, 0, 0, 0, 0];
    this.ep = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11];
    this.eo = [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0];
  }
  cornerMultiply(m) {
    const cp = new Array(8), co = new Array(8);
    for (let to = 0; to < 8; to++) { const from = m.cp[to]; cp[to] = this.cp[from]; co[to] = (this.co[from] + m.co[to]) % 3; }
    this.cp = cp; this.co = co; return this;
  }
  edgeMultiply(m) {
    const ep = new Array(12), eo = new Array(12);
    for (let to = 0; to < 12; to++) { const from = m.ep[to]; ep[to] = this.ep[from]; eo[to] = (this.eo[from] + m.eo[to]) % 2; }
    this.ep = ep; this.eo = eo; return this;
  }
  turn(m) {
    const face = BASIC[(m / 3) | 0];
    for (let k = 0; k <= m % 3; k++) this.cornerMultiply(face).edgeMultiply(face);
    return this;
  }
  apply(moves) { for (const m of moves) this.turn(m); return this; }
  isSolved() {
    for (let i = 0; i < 8; i++) if (this.cp[i] !== i || this.co[i] !== 0) return false;
    for (let i = 0; i < 12; i++) if (this.ep[i] !== i || this.eo[i] !== 0) return false;
    return true;
  }
  toFacelets() {
    const out = new Array(54);
    for (let i = 0; i < 6; i++) out[9 * i + 4] = FACES[i];
    for (let i = 0; i < 8; i++) for (let n = 0; n < 3; n++) out[CORNER_FACELET[i][(n + this.co[i]) % 3]] = CORNER_COLOR[this.cp[i]][n];
    for (let i = 0; i < 12; i++) for (let n = 0; n < 2; n++) out[EDGE_FACELET[i][(n + this.eo[i]) % 2]] = EDGE_COLOR[this.ep[i]][n];
    return out.join('');
  }
  static fromFacelets(s) {
    if (typeof s !== 'string' || !/^[URFDLB]{54}$/.test(s)) return null;
    for (let i = 0; i < 6; i++) if (s[9 * i + 4] !== FACES[i]) return null;
    const c = new Cube();
    const seenC = new Set();
    for (let i = 0; i < 8; i++) {
      let ori = 0;
      while (ori < 3 && s[CORNER_FACELET[i][ori]] !== 'U' && s[CORNER_FACELET[i][ori]] !== 'D') ori++;
      if (ori === 3) return null;
      const col1 = s[CORNER_FACELET[i][(ori + 1) % 3]];
      const col2 = s[CORNER_FACELET[i][(ori + 2) % 3]];
      const j = CORNER_COLOR.findIndex((cc) => cc[0] === s[CORNER_FACELET[i][ori]] && cc[1] === col1 && cc[2] === col2);
      if (j < 0 || seenC.has(j)) return null;
      seenC.add(j); c.cp[i] = j; c.co[i] = ori;
    }
    const seenE = new Set();
    for (let i = 0; i < 12; i++) {
      const a = s[EDGE_FACELET[i][0]], b = s[EDGE_FACELET[i][1]];
      let j = EDGE_COLOR.findIndex((ec) => ec[0] === a && ec[1] === b);
      let o = 0;
      if (j < 0) { j = EDGE_COLOR.findIndex((ec) => ec[0] === b && ec[1] === a); o = 1; }
      if (j < 0 || seenE.has(j)) return null;
      seenE.add(j); c.ep[i] = j; c.eo[i] = o;
    }
    if (c.toFacelets() !== s) return null;
    return c;
  }
}

const moveName = (m) => FACES[(m / 3) | 0] + ['', '2', "'"][m % 3];

// ---- coordinates -----------------------------------------------------------
const factorial = (n) => { let r = 1; for (let i = 2; i <= n; i++) r *= i; return r; };
const Cnk = (n, k) => {
  if (n < k) return 0;
  if (k > n / 2) k = n - k;
  let s = 1;
  for (let i = n, j = 1; i !== n - k; i--, j++) { s *= i; s /= j; }
  return s;
};
const rotL = (a, l, r) => { const t = a[l]; for (let i = l; i < r; i++) a[i] = a[i + 1]; a[r] = t; };
const rotR = (a, l, r) => { const t = a[r]; for (let i = r; i > l; i--) a[i] = a[i - 1]; a[l] = t; };

// Permutation index for a subset of the corners (0..5) or edges (0..5 / 8..11 / 0..2 / 3..5).
function permIndex(corners, start, end, fromEnd = false) {
  const nOur = end - start, maxB = factorial(nOur + 1), maxAll = corners ? 7 : 11;
  const name = corners ? 'cp' : 'ep';
  const our = new Array(nOur + 1).fill(0);
  return {
    set(cube, index) {
      for (let i = 0; i <= nOur; i++) our[i] = i + start;
      let b = index % maxB, a = (index / maxB) | 0;
      const perm = cube[name];
      for (let i = 0; i <= maxAll; i++) perm[i] = -1;
      for (let j = 1; j <= nOur; j++) {
        let k = b % (j + 1); b = (b / (j + 1)) | 0;
        while (k > 0) { rotR(our, 0, j); k--; }
      }
      let x = nOur;
      if (fromEnd) {
        for (let j = 0; j <= maxAll; j++) {
          const c = Cnk(maxAll - j, x + 1);
          if (a - c >= 0) { perm[j] = our[nOur - x]; a -= c; x--; }
        }
      } else {
        for (let j = maxAll; j >= 0; j--) {
          const c = Cnk(j, x + 1);
          if (a - c >= 0) { perm[j] = our[x]; a -= c; x--; }
        }
      }
      return cube;
    },
    get(cube) {
      const perm = cube[name];
      for (let i = 0; i <= nOur; i++) our[i] = -1;
      let a = 0, b = 0, x = 0;
      if (fromEnd) {
        for (let j = maxAll; j >= 0; j--) {
          if (start <= perm[j] && perm[j] <= end) { a += Cnk(maxAll - j, x + 1); our[nOur - x] = perm[j]; x++; }
        }
      } else {
        for (let j = 0; j <= maxAll; j++) {
          if (start <= perm[j] && perm[j] <= end) { a += Cnk(j, x + 1); our[x] = perm[j]; x++; }
        }
      }
      for (let j = nOur; j >= 0; j--) {
        let k = 0;
        while (our[j] !== start + j) { rotL(our, 0, j); k++; }
        b = (j + 1) * b + k;
      }
      return a * maxB + b;
    },
  };
}

const COORD = {
  twist: {
    set(cube, v) {
      let parity = 0;
      for (let i = 6; i >= 0; i--) { const o = v % 3; v = (v / 3) | 0; cube.co[i] = o; parity += o; }
      cube.co[7] = (3 - (parity % 3)) % 3;
      return cube;
    },
    get(cube) { let v = 0; for (let i = 0; i <= 6; i++) v = 3 * v + cube.co[i]; return v; },
  },
  flip: {
    set(cube, v) {
      let parity = 0;
      for (let i = 10; i >= 0; i--) { const o = v % 2; v = (v / 2) | 0; cube.eo[i] = o; parity += o; }
      cube.eo[11] = (2 - (parity % 2)) % 2;
      return cube;
    },
    get(cube) { let v = 0; for (let i = 0; i <= 10; i++) v = 2 * v + cube.eo[i]; return v; },
  },
  URFtoDLF: permIndex(true, 0, 5),
  URtoUL: permIndex(false, 0, 2),
  UBtoDF: permIndex(false, 3, 5),
  URtoDF: permIndex(false, 0, 5),
  FRtoBR: permIndex(false, 8, 11, true),
};

const cornerParity = (cube) => {
  let s = 0;
  for (let i = 7; i >= 1; i--) for (let j = i - 1; j >= 0; j--) if (cube.cp[j] > cube.cp[i]) s++;
  return s % 2;
};

// ---- tables ----------------------------------------------------------------
const N_TWIST = 2187, N_FLIP = 2048, N_FRtoBR = 11880, N_SLICE1 = 495, N_SLICE2 = 24;
const N_URFtoDLF = 20160, N_URtoDF = 20160, N_URtoUL = 1320, N_UBtoDF = 1320;
const PARITY_MOVE = [
  [1, 0, 1, 1, 0, 1, 1, 0, 1, 1, 0, 1, 1, 0, 1, 1, 0, 1],
  [0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0],
];
// Phase 2 moves: U U2 U' R2 F2 D D2 D' L2 B2.
const MOVES2 = [0, 1, 2, 4, 7, 9, 10, 11, 13, 16];
// Moves allowed after a move of face f (no face twice running, opposite faces only in U D, R L, F B order).
const NEXT1 = Array.from({ length: 7 }, (_, last) => {
  const out = [];
  for (let face = 0; face < 6; face++)
    if (last === 6 || (face !== last && face !== last - 3))
      for (let p = 0; p < 3; p++) out.push(face * 3 + p);
  return Int8Array.from(out);
});
const NEXT2 = Array.from({ length: 7 }, (_, last) =>
  Int8Array.from(MOVES2.filter((m) => last === 6 || (((m / 3) | 0) !== last && ((m / 3) | 0) !== last - 3))));
const NEXT1R = NEXT1.map((a) => Int8Array.from([...a].reverse()));
const NEXT2R = NEXT2.map((a) => Int8Array.from([...a].reverse()));

const T = {};
function moveTable(corners, coord, size) {
  const table = new Int32Array(size * 18);
  const cube = new Cube();
  const apply = corners ? 'cornerMultiply' : 'edgeMultiply';
  for (let i = 0; i < size; i++) {
    COORD[coord].set(cube, i);
    for (let j = 0; j < 6; j++) {
      for (let k = 0; k < 3; k++) {
        cube[apply](BASIC[j]);
        table[i * 18 + j * 3 + k] = COORD[coord].get(cube);
      }
      cube[apply](BASIC[j]);
    }
  }
  return table;
}
function pruningTable(size, moves, next) {
  const table = new Uint8Array(size).fill(255);
  table[0] = 0;
  let done = 1;
  for (let depth = 0; done < size; depth++) {
    for (let i = 0; i < size; i++) {
      if (table[i] !== depth) continue;
      for (const m of moves) {
        const j = next(i, m);
        if (table[j] === 255) { table[j] = depth + 1; done++; }
      }
    }
  }
  return table;
}
function initTables() {
  if (T.ready) return;
  T.twist = moveTable(true, 'twist', N_TWIST);
  T.flip = moveTable(false, 'flip', N_FLIP);
  T.FRtoBR = moveTable(false, 'FRtoBR', N_FRtoBR);
  T.URFtoDLF = moveTable(true, 'URFtoDLF', N_URFtoDLF);
  T.URtoDF = moveTable(false, 'URtoDF', N_URtoDF);
  T.URtoUL = moveTable(false, 'URtoUL', N_URtoUL);
  T.UBtoDF = moveTable(false, 'UBtoDF', N_UBtoDF);
  T.merge = new Int32Array(336 * 336);
  const a = new Cube(), b = new Cube();
  for (let x = 0; x < 336; x++) {
    for (let y = 0; y < 336; y++) {
      COORD.URtoUL.set(a, x);
      COORD.UBtoDF.set(b, y);
      let v = 0;
      for (let i = 0; i < 8; i++) {
        if (a.ep[i] !== -1) {
          if (b.ep[i] !== -1) { v = -1; break; }
          b.ep[i] = a.ep[i];
        }
      }
      T.merge[x * 336 + y] = v === -1 ? -1 : COORD.URtoDF.get(b);
    }
  }
  const all = Array.from({ length: 18 }, (_, m) => m);
  T.sliceTwist = pruningTable(N_SLICE1 * N_TWIST, all, (i, m) => {
    const slice = i % N_SLICE1, twist = (i / N_SLICE1) | 0;
    return T.twist[twist * 18 + m] * N_SLICE1 + ((T.FRtoBR[slice * 24 * 18 + m] / 24) | 0);
  });
  T.sliceFlip = pruningTable(N_SLICE1 * N_FLIP, all, (i, m) => {
    const slice = i % N_SLICE1, flip = (i / N_SLICE1) | 0;
    return T.flip[flip * 18 + m] * N_SLICE1 + ((T.FRtoBR[slice * 24 * 18 + m] / 24) | 0);
  });
  T.sliceURFtoDLFParity = pruningTable(N_SLICE2 * N_URFtoDLF * 2, MOVES2, (i, m) => {
    const parity = i % 2, slice = ((i / 2) | 0) % N_SLICE2, c = ((i / 2 / N_SLICE2) | 0);
    return (T.URFtoDLF[c * 18 + m] * N_SLICE2 + T.FRtoBR[slice * 18 + m]) * 2 + PARITY_MOVE[parity][m];
  });
  T.sliceURtoDFParity = pruningTable(N_SLICE2 * N_URtoDF * 2, MOVES2, (i, m) => {
    const parity = i % 2, slice = ((i / 2) | 0) % N_SLICE2, c = ((i / 2 / N_SLICE2) | 0);
    return (T.URtoDF[c * 18 + m] * N_SLICE2 + T.FRtoBR[slice * 18 + m]) * 2 + PARITY_MOVE[parity][m];
  });
  // The slice coordinate's own move table (the slice after a move depends only on the slice).
  T.sliceMove = new Int16Array(N_SLICE1 * 18);
  for (let s = 0; s < N_SLICE1; s++)
    for (let m = 0; m < 18; m++) T.sliceMove[s * 18 + m] = (T.FRtoBR[s * 24 * 18 + m] / 24) | 0;
  T.ready = true;
}

// ---- search ----------------------------------------------------------------
/**
 * Solve one cube. Unified phase-1 DFS to `maxDepth` (every prefix visited once),
 * collecting every subgroup state met; then phase 2 on the most promising ones.
 * Deterministic: the only budget is the node count. Returns {moves, nodes}.
 * Options: maxDepth (12), dfsBudget (nodes for phase 1), nodeBudget (total),
 * order ('fwd' | 'rev' move order).
 */
function solve(cube, { maxDepth = 12, dfsBudget = Infinity, nodes: nodeBudget = Infinity, order = 'fwd', leafNodeCap = 300000 } = {}) {
  initTables();
  const N1 = order === 'rev' ? NEXT1R : NEXT1;
  const N2 = order === 'rev' ? NEXT2R : NEXT2;
  // Local aliases: the search reads these tables millions of times.
  const FLIP = T.flip, TWIST = T.twist, SLICE_MV = T.sliceMove, FRTOBR = T.FRtoBR;
  const URF = T.URFtoDLF, URTODF = T.URtoDF, URTOUL = T.URtoUL, UBTODF = T.UBtoDF, MERGE = T.merge;
  const SLICE_FLIP = T.sliceFlip, SLICE_TWIST = T.sliceTwist;
  const P2A = T.sliceURtoDFParity, P2B = T.sliceURFtoDLFParity;
  const d1 = (flip, twist, slice) => {
    const a = SLICE_FLIP[N_SLICE1 * flip + slice];
    const b = SLICE_TWIST[N_SLICE1 * twist + slice];
    return a > b ? a : b;
  };
  const d2 = (urtodf, urftodlf, frtobr, parity) => {
    const a = P2A[(N_SLICE2 * urtodf + frtobr) * 2 + parity];
    const b = P2B[(N_SLICE2 * urftodlf + frtobr) * 2 + parity];
    return a > b ? a : b;
  };
  const flip0 = COORD.flip.get(cube), twist0 = COORD.twist.get(cube), frtobr0 = COORD.FRtoBR.get(cube);
  const slice0 = (frtobr0 / 24) | 0, parity0 = cornerParity(cube);
  const urftodlf0 = COORD.URFtoDLF.get(cube), urtoul0 = COORD.URtoUL.get(cube), ubtodf0 = COORD.UBtoDF.get(cube);
  let spent = 0, stop = false;
  let best = null, bestLen = 23;
  // Leaves in flat typed arrays (no per-leaf objects): depth, lower bound, path.
  const stride = maxDepth + 1;
  let leafCap = 1 << 17, leafCount = 0;
  let leafDepth = new Uint8Array(leafCap);
  let leafLB = new Uint8Array(leafCap);
  let leafPath = new Uint8Array(leafCap * stride);
  const path = new Int8Array(16);

  // Replay a recorded phase-1 path to its subgroup coordinates.
  const replay = (p, d) => {
    let flip = flip0, twist = twist0, frtobr = frtobr0, parity = parity0;
    let urftodlf = urftodlf0, urtoul = urtoul0, ubtodf = ubtodf0;
    for (let i = 0; i < d; i++) {
      const m = p[i];
      flip = FLIP[flip * 18 + m]; twist = TWIST[twist * 18 + m];
      frtobr = FRTOBR[frtobr * 18 + m]; parity = PARITY_MOVE[parity][m];
      urftodlf = URF[urftodlf * 18 + m];
      urtoul = URTOUL[urtoul * 18 + m]; ubtodf = UBTODF[ubtodf * 18 + m];
    }
    return { flip, twist, frtobr, parity, urftodlf, urtoul, ubtodf, urtodf: MERGE[urtoul * 336 + ubtodf] };
  };

  function dfs(depth, flip, twist, slice, last) {
    if (++spent > dfsBudget) { stop = true; return; }
    if (flip === 0 && twist === 0 && slice === 0) {
      const c = replay(path, depth);
      const dd = d2(c.urtodf, c.urftodlf, c.frtobr, c.parity);
      if (leafCount === leafCap) {
        const nc = leafCap * 2;
        const nd = new Uint8Array(nc), nl = new Uint8Array(nc), np = new Uint8Array(nc * stride);
        nd.set(leafDepth); nl.set(leafLB); np.set(leafPath);
        leafDepth = nd; leafLB = nl; leafPath = np; leafCap = nc;
      }
      leafDepth[leafCount] = depth; leafLB[leafCount] = depth + dd;
      leafPath.set(path.subarray(0, depth), leafCount * stride);
      leafCount++;
    }
    if (depth === maxDepth || stop) return;
    const rem = maxDepth - depth;
    const next = N1[last];
    for (let k = 0; k < next.length; k++) {
      const m = next[k];
      const nf = FLIP[flip * 18 + m], nt = TWIST[twist * 18 + m];
      const ns = SLICE_MV[slice * 18 + m];
      if (d1(nf, nt, ns) > rem - 1) continue;
      path[depth] = m;
      dfs(depth + 1, nf, nt, ns, (m / 3) | 0);
      if (stop) return;
    }
  }
  dfs(0, flip0, twist0, slice0, 6);

  // Phase 2 on the leaves, best lower bound first (counting sort by total),
  // until the budget is spent or the best equals the best lower bound.
  const MAXTOT = 48;
  const bucket = new Uint32Array(MAXTOT + 1);
  for (let i = 0; i < leafCount; i++) bucket[leafLB[i]]++;
  const start = new Uint32Array(MAXTOT + 2);
  for (let t = 0; t <= MAXTOT; t++) start[t + 1] = start[t] + bucket[t];
  const leafOrder = new Uint32Array(leafCount);
  const cursor = start.slice();
  for (let i = 0; i < leafCount; i++) leafOrder[cursor[leafLB[i]]++] = i;
  const path2 = new Int8Array(32);
  const p2 = (urtodf, urftodlf, frtobr, parity, lastFace, maxD) => {
    let found = -1;
    const startSpent = spent;
    const rec = (depth, togo, a, b, c, p, lastF) => {
      if (++spent > nodeBudget || spent - startSpent > leafNodeCap) { stop = spent > nodeBudget; return false; }
      if (togo === 0) return d2(a, b, c, p) === 0;
      if (d2(a, b, c, p) > togo) return false;
      const next = N2[lastF];
      for (let k = 0; k < next.length; k++) {
        const m = next[k];
        path2[depth] = m;
        if (rec(depth + 1, togo - 1, URTODF[a * 18 + m], URF[b * 18 + m], FRTOBR[c * 18 + m], PARITY_MOVE[p][m], (m / 3) | 0)) return true;
        if (stop || spent - startSpent > leafNodeCap) return false;
      }
      return false;
    };
    for (let d = d2(urtodf, urftodlf, frtobr, parity); d <= maxD; d++) {
      if (rec(0, d, urtodf, urftodlf, frtobr, parity, lastFace)) { found = d; break; }
      if (stop || spent - startSpent > leafNodeCap) break;
    }
    return found;
  };
  let bestLB = leafCount ? leafLB[leafOrder[0]] : 99;
  for (let oi = 0; oi < leafCount; oi++) {
    const i = leafOrder[oi];
    if (stop) break;
    const d = leafDepth[i], lb = leafLB[i];
    if (lb >= bestLen) break;
    if (bestLen <= bestLB) break;
    const p = leafPath.subarray(i * stride, i * stride + d);
    const c = replay(p, d);
    const lastFace = d === 0 ? 6 : (p[d - 1] / 3) | 0;
    const r = p2(c.urtodf, c.urftodlf, c.frtobr, c.parity, lastFace, bestLen - 1 - d);
    if (r >= 0 && d + r < bestLen) {
      bestLen = d + r;
      best = [...p, ...Array.from(path2.subarray(0, r))];
    }
  }
  return { moves: best, nodes: spent, leaves: leafCount };
}

// ---- whole-cube rotations (for the multi-axis search) -----------------------
// A rotation is a permutation of the 54 facelet positions, built from 3D geometry:
// each facelet has a position (x,y,z) and an outward normal; a rotation moves both.
function faceletGeom(face, idx) {
  const r = (idx / 3) | 0, c = idx % 3;
  switch (face) {
    case 'U': return { p: [c - 1, 1, r - 1], n: [0, 1, 0] };
    case 'D': return { p: [c - 1, -1, 1 - r], n: [0, -1, 0] };
    case 'F': return { p: [c - 1, 1 - r, 1], n: [0, 0, 1] };
    case 'B': return { p: [1 - c, 1 - r, -1], n: [0, 0, -1] };
    case 'R': return { p: [1, 1 - r, 1 - c], n: [1, 0, 0] };
    case 'L': return { p: [-1, 1 - r, c - 1], n: [-1, 0, 0] };
  }
}
const geomKey = (p, n) => p.join(',') + '|' + n.join(',');
function rotPerm(fn) {
  const lookup = new Map();
  for (let f = 0; f < 6; f++) for (let i = 0; i < 9; i++) {
    const g = faceletGeom(FACES[f], i);
    lookup.set(geomKey(g.p, g.n), f * 9 + i);
  }
  const perm = new Array(54);
  for (let f = 0; f < 6; f++) for (let i = 0; i < 9; i++) {
    const g = faceletGeom(FACES[f], i);
    perm[lookup.get(geomKey(fn(g.p), fn(g.n)))] = f * 9 + i;
  }
  return perm;
}
// rotF turns the cube about the F axis (new U = old L); rotR about the R axis (new U = old F).
const ROTF = rotPerm(([x, y, z]) => [y, -x, z]);
const ROTR = rotPerm(([x, y, z]) => [x, z, -y]);
const applyPerm = (s, perm) => { const a = new Array(54); for (let i = 0; i < 54; i++) a[i] = s[perm[i]]; return a.join(''); };
const relabel = (s, map) => [...s].map((c) => map[c]).join('');
// After a rotation the centres no longer name their faces, so the letters are relabelled
// (old face -> the face whose place it took); a move on a new face is a move on the old face
// that moved there, turn direction unchanged.
const AXES = [
  { perm: null, relabel: null, map: null },
  { perm: ROTF, relabel: { U: 'R', R: 'D', D: 'L', L: 'U', F: 'F', B: 'B' }, map: { U: 'L', R: 'U', F: 'F', D: 'R', L: 'D', B: 'B' } },
  { perm: ROTR, relabel: { U: 'B', R: 'R', F: 'U', D: 'F', L: 'L', B: 'D' }, map: { U: 'F', R: 'R', F: 'D', D: 'B', L: 'L', B: 'U' } },
];
const mapMovesBack = (moves, map) => moves.map((m) => {
  const n = moveName(m);
  const face = map[n[0]];
  return FACES.indexOf(face) * 3 + (n[1] === '2' ? 1 : n[1] === "'" ? 2 : 0);
});

/**
 * Solve one cube in all three axes (UD, RL, FB as the phase-1 axis) and keep the
 * shortest solution. `cubeBudget` caps the nodes spent on this cube across axes;
 * each axis also caps its own phase-1 walk. Deterministic: budgets are node counts.
 */
function solveCube(facelets, { cubeBudget = 5500000, axisDfs = 2500000, leafNodeCap = 300000 } = {}) {
  initTables();
  const cube0 = Cube.fromFacelets(facelets);
  if (cube0 === null) return { moves: null, nodes: 0 };
  let best = null, spent = 0;
  for (let ai = 0; ai < AXES.length; ai++) {
    const ax = AXES[ai];
    const remaining = cubeBudget - spent;
    if (remaining <= 0) break;
    const str = ax.perm ? relabel(applyPerm(facelets, ax.perm), ax.relabel) : facelets;
    const cube = Cube.fromFacelets(str);
    if (cube === null) continue;
    const perAxis = Math.min(axisDfs + 500000, remaining);
    const r = solve(cube, { maxDepth: 12, dfsBudget: Math.max(0, Math.min(axisDfs, perAxis - 200000)), nodes: perAxis, leafNodeCap });
    spent += r.nodes;
    if (r.moves) {
      const moves = ax.map ? mapMovesBack(r.moves, ax.map) : r.moves;
      if (!best || moves.length < best.length) best = moves;
    }
  }
  // Safety net: the deep search can starve on a pathological cube (a phase-1
  // tree bigger than the cap, with phase 2 priced out of the budget). Only then
  // fall back to the classic first-solution search, which always answers.
  if (!best) {
    const fb = solveFirst(cube0, { nodes: 4000000 });
    if (fb.moves) best = fb.moves;
    spent += fb.nodes;
  }
  return { moves: best, nodes: spent };
}

// ---- first-solution fallback -------------------------------------------------
// Kociemba's search in its classic order (phase-1 depth ascending, first solution
// found wins). Fast and always answers: a scrambled cube has a solution of at most
// 22 moves, and this finds one within a small node budget. Used only as a safety
// net so the entry never leaves a cube unanswered.
/**
 * First solution of `cube` (at most `maxLength` moves), or null when the node
 * budget runs out first. Deterministic: the only budget is the node count.
 */
function solveFirst(cube, { maxLength = 22, nodes: nodeBudget = 2000000 } = {}) {
  initTables();
  const FLIP = T.flip, TWIST = T.twist, SLICE_MV = T.sliceMove, FRTOBR = T.FRtoBR;
  const URF = T.URFtoDLF, URTODF = T.URtoDF, URTOUL = T.URtoUL, UBTODF = T.UBtoDF, MERGE = T.merge;
  const SLICE_FLIP = T.sliceFlip, SLICE_TWIST = T.sliceTwist;
  const P2A = T.sliceURtoDFParity, P2B = T.sliceURFtoDLFParity;
  const d1 = (flip, twist, slice) => {
    const a = SLICE_FLIP[N_SLICE1 * flip + slice];
    const b = SLICE_TWIST[N_SLICE1 * twist + slice];
    return a > b ? a : b;
  };
  const d2 = (urtodf, urftodlf, frtobr, parity) => {
    const a = P2A[(N_SLICE2 * urtodf + frtobr) * 2 + parity];
    const b = P2B[(N_SLICE2 * urftodlf + frtobr) * 2 + parity];
    return a > b ? a : b;
  };
  const flip0 = COORD.flip.get(cube), twist0 = COORD.twist.get(cube), frtobr0 = COORD.FRtoBR.get(cube);
  const slice0 = (frtobr0 / 24) | 0, parity0 = cornerParity(cube);
  const urftodlf0 = COORD.URFtoDLF.get(cube), urtoul0 = COORD.URtoUL.get(cube), ubtodf0 = COORD.UBtoDF.get(cube);
  const path = new Int8Array(32);
  const path2 = new Int8Array(32);
  let spent = 0, stop = false, found = null;

  const phase2 = (depth, togo, a, b, c, p, lastF) => {
    if (++spent > nodeBudget) { stop = true; return false; }
    if (togo === 0) return d2(a, b, c, p) === 0;
    if (d2(a, b, c, p) > togo) return false;
    const next = NEXT2[lastF];
    for (let k = 0; k < next.length; k++) {
      const m = next[k];
      path2[depth] = m;
      if (phase2(depth + 1, togo - 1, URTODF[a * 18 + m], URF[b * 18 + m], FRTOBR[c * 18 + m], PARITY_MOVE[p][m], (m / 3) | 0)) return true;
      if (stop) return false;
    }
    return false;
  };
  const startPhase2 = (d1len) => {
    let urftodlf = urftodlf0, frtobr = frtobr0, parity = parity0, urtoul = urtoul0, ubtodf = ubtodf0;
    for (let i = 0; i < d1len; i++) {
      const m = path[i];
      urftodlf = URF[urftodlf * 18 + m]; frtobr = FRTOBR[frtobr * 18 + m];
      parity = PARITY_MOVE[parity][m]; urtoul = URTOUL[urtoul * 18 + m]; ubtodf = UBTODF[ubtodf * 18 + m];
    }
    const urtodf = MERGE[urtoul * 336 + ubtodf];
    const last = d1len === 0 ? 6 : (path[d1len - 1] / 3) | 0;
    for (let d2len = d2(urtodf, urftodlf, frtobr, parity); d1len + d2len <= maxLength; d2len++) {
      if (phase2(d1len, d2len, urtodf, urftodlf, frtobr, parity, last)) {
        found = [...path.subarray(0, d1len), ...path2.subarray(d1len, d1len + d2len)];
        return true;
      }
      if (stop) return true;
    }
    return false;
  };
  const phase1 = (depth, togo, flip, twist, slice, last) => {
    if (++spent > nodeBudget) { stop = true; return; }
    if (togo === 0) {
      if (d1(flip, twist, slice) === 0) startPhase2(depth);
      return;
    }
    if (d1(flip, twist, slice) > togo) return;
    const next = NEXT1[last];
    for (let k = 0; k < next.length; k++) {
      const m = next[k];
      path[depth] = m;
      phase1(depth + 1, togo - 1, FLIP[flip * 18 + m], TWIST[twist * 18 + m], SLICE_MV[slice * 18 + m], (m / 3) | 0);
      if (stop || found) return;
    }
  };
  for (let d = 0; d <= maxLength && !stop && !found; d++) phase1(0, d, flip0, twist0, slice0, 6);
  return { moves: found, nodes: spent };
}

// ---- driver ----------------------------------------------------------------
// Reads every instance under the input directory (MAKEFUN_INPUT_DIR, default
// /input), solves it, and writes the move string to the output directory
// (MAKEFUN_OUTPUT_DIR, default /output) as <id>/solution.txt, creating the
// directory itself. A cube that cannot be solved still gets a (blank) answer
// file, so no instance is left unanswered. No clock reads, no randomness:
// the same input always produces the same bytes.
const I = process.env.MAKEFUN_INPUT_DIR ?? '/input';
const O = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';
const ids = readdirSync(I, { withFileTypes: true })
  .filter((d) => d.isDirectory())
  .map((d) => d.name)
  .sort();
for (const id of ids) {
  let facelets = '';
  try { facelets = readFileSync(join(I, id, 'cube.txt'), 'utf8').trim(); } catch { facelets = ''; }
  const r = facelets ? solveCube(facelets) : { moves: null };
  const text = r.moves ? r.moves.map(moveName).join(' ') : '';
  mkdirSync(join(O, id), { recursive: true });
  writeFileSync(join(O, id, 'solution.txt'), text + '\n');
}
