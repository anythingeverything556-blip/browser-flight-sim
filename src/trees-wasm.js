/*
 * trees-wasm.js — C11/WASM loader and bridge for the tree-worker hot kernels.
 *
 * Ships two bit-identical implementations of every kernel:
 *   1. the compiled wasm32-freestanding module in public/wasm/trees_raster.wasm
 *      (built from native/c-trees/trees_raster.c with WASM SIMD128), and
 *   2. the pure-JS reference below, used until the module is ready and as a
 *      permanent fallback when loading fails.
 *
 * Loader rules (Vite + browser worker + Node 24 safe):
 *   - Node never statically imports node:fs; it resolves the builtin at runtime
 *     via process.getBuiltinModule and reads the module synchronously.
 *   - Browsers/workers use fetch + WebAssembly.instantiateStreaming with an
 *     arrayBuffer fallback against `${baseUrl || BASE_URL}wasm/trees_raster.wasm`.
 */

const FLAG_TREE = 1;
const FLAG_PARK = 2;
const FLAG_SCRUB = 4;
const FLAG_WATER = 8;
const FLAG_BUILD = 16;
const FLAG_ROAD = 32;
const FLAG_AERO = 64;
const FLAG_OBS = FLAG_WATER | FLAG_BUILD | FLAG_ROAD | FLAG_AERO;
const FLAG_TREELESS = 128;

const IMG_W = 512;
const IMG_S = 513; // canopy integral-image stride (w + 1)

const BIOME_IDS = {
  tropical: 0,
  'temperate-broadleaf': 1,
  'temperate-conifer': 2,
  'boreal-conifer': 3,
  'desert-scrub': 4,
  savanna: 5,
  mangrove: 6,
};

const KT = [
  [0.2, 0.34, 0.12],
  [0.1, 0.2, 0.12],
  [0.18, 0.36, 0.1],
];

const REQUIRED_EXPORTS = ['tr_reset', 'tr_alloc', 'tr_fill_poly', 'tr_lines', 'tr_scatter', 'memory'];

const state = {
  ready: false,
  exports: null,
  wasmBytes: 0,
  error: null,
  backend: 'js',
};

const now = () => (typeof performance !== 'undefined' ? performance.now() : Date.now());

/*
 * The tile mask being rasterized stays resident in linear memory for the whole
 * Jt pass: polygon/line kernels write it in place (zero per-call copies) and
 * flushMask() materializes the result into the JS Uint8Array once at the end.
 */
let resident = null; // { mask, mw, mh, ptr, floor, dirty }

const align16 = (n) => (n + 15) & ~15;

function closeResident() {
  if (!resident) return;
  if (resident.dirty) {
    resident.mask.set(
      new Uint8Array(state.exports.memory.buffer).subarray(resident.ptr, resident.ptr + resident.mw * resident.mh),
    );
    resident.dirty = false;
  }
  resident = null;
}

function residentFor(mask, mw, mh) {
  if (!isTreesWasmReady()) return null;
  if (resident && (resident.mask !== mask || resident.mw !== mw || resident.mh !== mh)) closeResident();
  return resident;
}

function uploadResident(mask, mw, mh) {
  const ex = state.exports;
  ex.tr_reset(0);
  const ptr = ex.tr_alloc(mw * mh);
  if (!ptr) return null;
  new Uint8Array(ex.memory.buffer).set(mask, ptr);
  resident = { mask, mw, mh, ptr, floor: align16(ptr + mw * mh), dirty: false };
  return resident;
}

/** Copies the wasm-resident tile mask back into its JS Uint8Array (no-op otherwise). */
export function flushMask(mask) {
  if (resident && resident.mask === mask && resident.dirty) {
    mask.set(
      new Uint8Array(state.exports.memory.buffer).subarray(resident.ptr, resident.ptr + resident.mw * resident.mh),
    );
    resident.dirty = false;
  }
  return mask;
}

/* ------------------------------------------------------------- loader -- */

function bindExports(instance, wasmBytes) {
  const ex = instance && instance.exports;
  if (!ex || REQUIRED_EXPORTS.some((name) => typeof ex[name] !== 'function' && typeof ex[name] !== 'object'))
    throw new Error('trees wasm module is missing required exports');
  state.exports = ex;
  state.wasmBytes = wasmBytes || 0;
  state.ready = true;
  state.backend = 'wasm';
  state.error = null;
}

let initPromise = null;

export function initTreesWasm(baseUrl) {
  if (initPromise) return initPromise;
  initPromise = (async () => {
    // Node 24: resolve fs at runtime so bundlers never see a node: import.
    const nodeFs = globalThis.process?.getBuiltinModule?.('node:fs');
    if (nodeFs) {
      try {
        // Dynamic concatenation keeps Vite from rewriting this into an asset import.
        const rel = '../' + 'public/wasm/trees_raster.wasm';
        const bytes = nodeFs.readFileSync(new URL(rel, import.meta.url));
        bindExports(new WebAssembly.Instance(new WebAssembly.Module(bytes)), bytes.length);
        return true;
      } catch (error) {
        state.error = String((error && error.stack) || error);
        return false;
      }
    }
    const base = baseUrl || import.meta.env?.BASE_URL || '/';
    const url = (base.endsWith('/') ? base : base + '/') + 'wasm/trees_raster.wasm';
    try {
      const resp = await fetch(url);
      if (!resp.ok) throw new Error(`trees wasm fetch failed: HTTP ${resp.status}`);
      const contentType = (resp.headers?.get?.('content-type') || '').toLowerCase();
      let instance;
      if (typeof WebAssembly.instantiateStreaming === 'function' && contentType.includes('application/wasm')) {
        instance = (await WebAssembly.instantiateStreaming(resp)).instance;
      } else {
        const buf = await fetch(url).then((r) => {
          if (!r.ok) throw new Error(`trees wasm fetch failed: HTTP ${r.status}`);
          return r.arrayBuffer();
        });
        instance = (await WebAssembly.instantiate(buf)).instance;
      }
      bindExports(instance, 0);
      return true;
    } catch (error) {
      state.error = String((error && error.stack) || error);
      return false;
    }
  })();
  return initPromise;
}

export function isTreesWasmReady() {
  return state.ready && !!state.exports;
}

export function treesWasmInfo() {
  const ex = state.exports;
  return {
    ready: isTreesWasmReady(),
    backend: isTreesWasmReady() ? 'wasm' : 'js',
    version: isTreesWasmReady() ? ex.tr_version() : null,
    wasmBytes: state.wasmBytes || null,
    memoryPages: isTreesWasmReady() ? ex.tr_pages() : null,
    exports: ex ? Object.keys(ex) : [],
    error: state.error,
  };
}

/* -------------------------------------------------- shared exact math -- */

// Math.round(x) as floor(x + 0.5): identical double arithmetic on both sides.
const jr = (x) => Math.floor(x + 0.5);

function ftHash(e, t) {
  let n = (Math.imul(e | 0, 374761393) + Math.imul(t | 0, 668265263)) | 0;
  n = Math.imul(n ^ (n >>> 13), 1274126177);
  return ((n ^ (n >>> 16)) >>> 0) / 4294967296;
}

function vnoise(e, t) {
  const n = Math.floor(e), r = Math.floor(t);
  const s = e - n, i = t - r;
  const a = s * s * (3 - 2 * s), o = i * i * (3 - 2 * i);
  const y = ftHash(n, r), c = ftHash(n + 1, r), l = ftHash(n, r + 1), m = ftHash(n + 1, r + 1);
  return (y + (c - y) * a) * (1 - o) + (l + (m - l) * a) * o;
}

function makeRng(seed) {
  let t = (seed | 0) >>> 0;
  return () => {
    t = (t + 1831565813) >>> 0;
    let n = t;
    n = Math.imul(n ^ (n >>> 15), n | 1);
    n ^= n + Math.imul(n ^ (n >>> 7), n | 61);
    return ((n ^ (n >>> 14)) >>> 0) / 4294967296;
  };
}

// Bit-exact log2/exp2 shared with the C kernel so b^0.9 needs no libm.
const _f64 = new Float64Array(1);
const _u32 = new Uint32Array(_f64.buffer);

function tLog2(x) {
  _f64[0] = x;
  const hi = _u32[1];
  const e = ((hi >>> 20) & 0x7ff) - 1023;
  _u32[1] = (hi & 0xfffff) | 0x3ff00000;
  const m = _f64[0]; // [1, 2)
  const s = (m - 1) / (m + 1), s2 = s * s;
  let acc = 0, term = s;
  for (let k = 1; k <= 39; k += 2) {
    acc += term / k;
    term *= s2;
  }
  return e + 2 * acc * 1.4426950408889634;
}

function tExp2(x) {
  const fi = Math.floor(x);
  const i = fi;
  const f = x - fi;
  const u = f * 0.6931471805599453;
  let term = 1, acc = 1;
  for (let k = 1; k <= 24; k++) {
    term *= u / k;
    acc += term;
  }
  if (i > -1022 && i < 1024) {
    _u32[0] = 0;
    _u32[1] = (i + 1023) << 20;
    return acc * _f64[0];
  }
  let sc = 1;
  if (i < 0) for (let k = 0; k > i; k--) sc *= 0.5;
  else for (let k = 0; k < i; k++) sc *= 2;
  return acc * sc;
}

function pow09(b) {
  return b > 0 ? tExp2(0.9 * tLog2(b)) : 0;
}

/* -------------------------------------------------- polygon / line JS -- */

export function fillPolygonJS(mask, mw, mh, rings, flag) {
  let npts = 0;
  for (const ring of rings) npts += ring.length;
  if (!npts || mw <= 0 || mh <= 0) return 0;
  let miny = Infinity, maxy = -Infinity;
  for (const ring of rings)
    for (const pt of ring) {
      if (pt.y < miny) miny = pt.y;
      if (pt.y > maxy) maxy = pt.y;
    }
  const y0 = Math.max(0, Math.floor(miny));
  const y1 = Math.min(mh - 1, Math.ceil(maxy));
  const xs = [];
  for (let y = y0; y <= y1; y++) {
    const cy = y + 0.5;
    xs.length = 0;
    for (const ring of rings)
      for (let m = 0, h = ring.length - 1; m < ring.length; h = m++) {
        const u = ring[h], g = ring[m];
        if ((u.y <= cy) !== (g.y <= cy)) xs.push(u.x + ((cy - u.y) / (g.y - u.y)) * (g.x - u.x));
      }
    if (xs.length > 1) xs.sort((a, b) => a - b);
    for (let l = 0; l + 1 < xs.length; l += 2) {
      const st = Math.max(0, jr(xs[l]));
      const en = Math.min(mw, jr(xs[l + 1]));
      for (let x = st; x < en; x++) mask[y * mw + x] |= flag;
    }
  }
  return 1;
}

export function rasterizeLinesJS(mask, mw, mh, polylines, radii, flags) {
  for (let L = 0; L < polylines.length; L++) {
    const pts = polylines[L], s = radii[L] ?? radii[0], flag = flags[L] ?? flags[0];
    for (let a = 0; a + 1 < pts.length; a++) {
      const o = pts[a], y = pts[a + 1];
      const c = y.x - o.x, l = y.y - o.y;
      let m = c * c + l * l;
      if (m === 0) m = 1e-9;
      const h = Math.max(0, Math.floor(Math.min(o.x, y.x) - s));
      const u = Math.min(mw - 1, Math.ceil(Math.max(o.x, y.x) + s));
      const g = Math.max(0, Math.floor(Math.min(o.y, y.y) - s));
      const f = Math.min(mh - 1, Math.ceil(Math.max(o.y, y.y) + s));
      for (let V = g; V <= f; V++)
        for (let v = h; v <= u; v++) {
          const E = Math.min(1, Math.max(0, ((v + 0.5 - o.x) * c + (V + 0.5 - o.y) * l) / m));
          const Lx = o.x + E * c - v - 0.5, Ly = o.y + E * l - V - 0.5;
          if (Lx * Lx + Ly * Ly <= s * s) mask[V * mw + v] |= flag;
        }
    }
  }
  return 1;
}

/* ---------------------------------------------------- scatter JS path -- */

export function scatterJS(params) {
  const tA = now();
  const mask = params.mask, mw = params.mw, mh = params.mh;
  const W = params.W, H = params.H, cap = params.cap;
  const lat = params.lat, elev = params.elev || 0;
  const img = params.img || null;
  const runways = params.runways || [];
  const variant = params.variant || {};
  const color = variant.color || [1, 1, 1];
  const heightScale = variant.heightScale ?? 1;
  const crownScale = variant.crownScale ?? 1;
  const crownBoost = Math.sqrt((variant.densityFactor ?? 1) * (variant.seasonalFactor ?? 1));
  const powTints = params.powTints || color.map((c) => Math.pow(c, 1 / 2.2));
  const biomeId = BIOME_IDS[variant.biome] ?? 1;
  const shapeIdx = variant.shapeIndex ?? 0;
  const rng = makeRng(params.seed);

  const sampleV = (x, M) => {
    const vx = Math.floor(((x + W / 2) / W) * mw);
    const vy = Math.floor(((H / 2 - M) / H) * mh);
    return vx < 0 || vy < 0 || vx >= mw || vy >= mh ? FLAG_OBS : mask[vy * mw + vx];
  };
  const runwayHit = (x, M) => {
    for (const r of runways) {
      const dx = x - r[0], dy = M - r[1];
      const f = dx * r[2] + dy * r[3], k = dx * r[3] - dy * r[2];
      if (Math.abs(f) < r[4] && Math.abs(k) < r[5]) return true;
    }
    return false;
  };
  const canopyDensity = (k, S) => {
    const l = Math.max(0, k - 2), F = Math.min(IMG_W, k + 3);
    const t = Math.max(0, S - 2), B = Math.min(IMG_W, S + 3);
    const iC = img.iC;
    return (iC[B * IMG_S + F] - iC[t * IMG_S + F] - iC[B * IMG_S + l] + iC[t * IMG_S + l]) / ((F - l) * (B - t));
  };
  const canopyReach = (d, p, x) => {
    const L = [[1, 0], [0.7, 0.7], [0, 1], [-0.7, 0.7], [-1, 0], [-0.7, -0.7], [0, -1], [0.7, -0.7]];
    let M = 0;
    for (const dir of L) {
      let F = 0;
      for (; F < x; ) {
        const k = jr(d + dir[0] * (F + 1)), S = jr(p + dir[1] * (F + 1));
        if (k < 0 || S < 0 || k >= IMG_W || S >= IMG_W || !img.canopy[S * IMG_W + k]) break;
        F++;
      }
      M += F;
    }
    return (M / 8) * (W / 512);
  };
  const canopyAvg = (d, p, x) => {
    const TT = [[0, 0], [0.5, 0], [-0.5, 0], [0, 0.5], [0, -0.5], [0.35, 0.35], [-0.35, 0.35], [0.35, -0.35], [-0.35, -0.35], [0.9, 0], [-0.9, 0], [0, 0.9], [0, -0.9]];
    let M = 0, _ = 0, F = 0, k = 0, S = 0, C = 0, I = 0, b = 0;
    for (const O of TT) {
      const B = jr(d + O[0] * x), P = jr(p + O[1] * x);
      if (B < 0 || P < 0 || B >= IMG_W || P >= IMG_W) continue;
      const U = (P * IMG_W + B) * 4;
      if (img.canopy[P * IMG_W + B]) ((M += img.px[U]), (_ += img.px[U + 1]), (F += img.px[U + 2]), k++);
      else ((S += img.px[U]), (C += img.px[U + 1]), (I += img.px[U + 2]), b++);
    }
    return k ? [M / k, _ / k, F / k] : b ? [S / b, C / b, I / b] : null;
  };

  const Astep = cap < 1000 ? 7 : 3.2;
  const D = [];
  let X = 0, OT = 0;
  for (let d = -H / 2 + Astep / 2; d < H / 2; d += Astep)
    for (let p = -W / 2 + Astep / 2; p < W / 2; p += Astep) {
      const x = p + (rng() - 0.5) * Astep;
      const M = d + (rng() - 0.5) * Astep;
      const v = sampleV(x, M);
      if ((v & FLAG_OBS) || (runways.length && runwayHit(x, M))) continue;
      if (v & FLAG_TREELESS && !(v & (FLAG_TREE | FLAG_PARK | FLAG_SCRUB))) continue;
      const F = !!(v & FLAG_TREE);
      const k = Math.floor(((x + W / 2) / W) * IMG_W);
      const S = Math.floor(((H / 2 - M) / H) * IMG_W);
      let I;
      if (img && img.known[(S >> 8) * 2 + (k >> 8)]) {
        const C = canopyDensity(k, S);
        I = C >= (F ? 0.4 : v & FLAG_SCRUB ? 0.5 : v & FLAG_PARK ? 0.5 : 0.72);
      } else {
        const b = F ? 0.9 : v & FLAG_SCRUB ? 0.25 : v & FLAG_PARK ? 0.14 : 0;
        I = b > 0 && rng() < b * (0.6 + 0.8 * vnoise(x / 60, M / 60));
      }
      if (I) {
        D.push(x, M, F ? 1 : v & FLAG_SCRUB ? 2 : 0, k, S);
        F ? (X += Astep * Astep) : (OT += Astep * Astep);
      }
    }
  const tB = now();

  let z = 9, q = 5.5;
  const xt = X / (1.4 * z * z) + OT / (1.4 * q * q);
  if (xt > cap) {
    const d = Math.sqrt(xt / cap);
    z *= d;
    q *= d;
  }
  const et = D.length / 5;
  const ord = new Uint32Array(et);
  for (let d = 0; d < et; d++) ord[d] = d;
  for (let d = et - 1; d > 0; d--) {
    const p = Math.floor(rng() * (d + 1));
    const x = ord[d];
    ord[d] = ord[p];
    ord[p] = x;
  }
  const Dt = Math.ceil(W / 4);
  const Zt = Math.max(z, q);
  const cells = new Map();
  const T = [];
  const pt = Math.ceil(Zt / 4);
  for (let d = 0; d < et; d++) {
    const p = ord[d] * 5;
    const x = D[p], M = D[p + 1], cls = D[p + 2], Fk = D[p + 3], Sk = D[p + 4];
    const S = cls === 1 ? z : cls === 2 ? q * 0.8 : q;
    const C = Math.floor((x + W / 2) / 4);
    const Iy = Math.floor((M + H / 2) / 4);
    let clash = false;
    for (let P = -pt; P <= pt && !clash; P++)
      for (let U = -pt; U <= pt; U++) {
        const cell = cells.get((Iy + P) * Dt + C + U);
        if (cell) {
          for (const N of cell)
            if (Math.sqrt((T[N] - x) * (T[N] - x) + (T[N + 1] - M) * (T[N + 1] - M)) < (S + T[N + 2]) * 0.5) {
              clash = true;
              break;
            }
          if (clash) break;
        }
      }
    if (clash) continue;
    const key = Iy * Dt + C;
    let cell = cells.get(key);
    if (!cell) cells.set(key, (cell = []));
    cell.push(T.length);
    T.push(x, M, S, cls, Fk, Sk);
    if (T.length / 6 >= cap) break;
  }

  const ee = T.length / 6;
  const st = [[], [], []];
  const hh = Math.abs(lat);
  for (let d = 0; d < ee; d++) {
    const p = T[d * 6], x = T[d * 6 + 1], M = T[d * 6 + 2], cls = T[d * 6 + 3], Fk = T[d * 6 + 4], Sk = T[d * 6 + 5];
    const Sf = cls === 1, Cf = cls === 2;
    const I = rng(), b = rng(), O = rng();
    const knownBit = img && img.known[(Sk >> 8) * 2 + (Fk >> 8)];
    const B = knownBit ? canopyReach(Fk, Sk, jr(9 / (W / 512))) : 0;
    const P = knownBit ? canopyAvg(Fk, Sk, Math.max(1.5, (B / (W / 512)) * 0.7)) : null;
    const U = P ? 0.299 * P[0] + 0.587 * P[1] + 0.114 * P[2] : 90;
    const gt = vnoise(p / 110 + 7.3, x / 110 - 3.1) * 0.75 + vnoise(p / 35, x / 35) * 0.25;
    let N = hh > 52 ? 0.9 : hh > 45 ? 0.55 : hh > 35 ? 0.25 : hh < 24 ? 0.02 : 0.1;
    if (!Sf) N *= 0.3;
    if (elev > 1e3) N += 0.25;
    if (elev > 1800) N += 0.25;
    if (U < 52) N += 0.2;
    let Hh = 0;
    if ((hh < 24 && !Cf && I < (Sf ? 0.08 : 0.38) && B < 6.5) || (hh < 31 && hh > 24 && I < 0.12 && !Sf)) Hh = 2;
    else if (gt < N * 0.78 + (N > 0.5 ? 0.1 : 0)) Hh = 1;
    if (biomeId === 2 || biomeId === 3 || biomeId === 4) Hh = shapeIdx;
    else if (biomeId === 0 && Hh === 1) Hh = 0;
    else if (biomeId === 5 && Hh === 1 && b < 0.72) Hh = 0;
    let K, J;
    if (Hh === 2) {
      K = 7 + b * 9;
      J = 3.2 + O * 1.6;
    } else if (Cf) {
      K = 3 + b * 4;
      J = Math.max(1.6, Math.min(3.5, B || 2.5));
    } else if (Sf) {
      K = 12 + 13 * pow09(b) * (0.75 + 0.5 * vnoise(p / 90, x / 90));
      K = Math.min(25, K);
      J = M * (0.58 + 0.2 * O);
    } else {
      J = Math.max(2, Math.min(8, B * 1.05 || 3.2 + O * 2));
      K = Math.min(14, Math.max(5.5, 4.6 + J * 1.15 + b * 3));
    }
    if (Hh === 1) {
      J *= 0.72;
      if (Sf) K *= 1.05;
    }
    K *= heightScale;
    J *= crownScale * crownBoost;
    let kt, Vt, St;
    const rt = KT[Hh];
    if (P) {
      const Y = 1.22 * (0.92 + 0.16 * O);
      kt = Math.min(1, (P[0] / 255) * Y) * 0.85 + rt[0] * 0.15;
      Vt = Math.min(1, (P[1] / 255) * Y) * 0.85 + rt[1] * 0.15;
      St = Math.min(1, (P[2] / 255) * Y) * 0.85 + rt[2] * 0.15;
    } else {
      const Y = 0.8 + 0.4 * O, ne = (b - 0.5) * 0.12;
      kt = (rt[0] + ne) * Y;
      Vt = rt[1] * Y;
      St = rt[2] * Y;
    }
    kt = Math.min(1, kt * 1.1 * powTints[0]);
    Vt = Math.min(1, Vt * 1.1 * powTints[1]);
    St = Math.min(1, St * 1.1 * powTints[2]);
    st[Hh].push([p, x, K, J, I * 6.2832, kt, Vt, St, Hh + 3 * (b < 0.5 ? 0 : 1)]);
  }
  const wt = st[0].length + st[1].length + st[2].length;
  const pos = new Float32Array(wt * 2);
  const A = new Float32Array(wt * 4);
  const C = new Uint8Array(wt * 4);
  let G = 0;
  for (let d = 0; d < 3; d++)
    for (const tr of st[d]) {
      pos[G * 2] = tr[0];
      pos[G * 2 + 1] = tr[1];
      A[G * 4] = tr[2];
      A[G * 4 + 1] = tr[3];
      A[G * 4 + 2] = tr[4];
      A[G * 4 + 3] = d;
      C[G * 4] = Math.round(tr[5] * 255);
      C[G * 4 + 1] = Math.round(tr[6] * 255);
      C[G * 4 + 2] = Math.round(tr[7] * 255);
      C[G * 4 + 3] = tr[8];
      G++;
    }
  return {
    count: wt,
    counts: st.map((s) => s.length),
    pos,
    A,
    C,
    sampleMs: tB - tA,
    placeMs: now() - tB,
  };
}

/* ------------------------------------------------------- wasm bridges -- */

const align8 = (n) => (n + 7) & ~7;

function fillPolygonWasm(mask, mw, mh, rings, flag) {
  const ex = state.exports;
  let res = residentFor(mask, mw, mh);
  if (!res) {
    closeResident();
    res = uploadResident(mask, mw, mh);
    if (!res) return null;
  }
  const lens = rings.map((r) => r.length);
  const npts = lens.reduce((a, b) => a + b, 0);
  if (!npts) return 0;
  const pts = new Float64Array(npts * 2);
  let o = 0;
  for (const ring of rings) for (const q of ring) {
    pts[o++] = q.x;
    pts[o++] = q.y;
  }
  const ptsBytes = pts.length * 8;
  const lensBytes = align8(lens.length * 4);
  ex.tr_reset(res.floor);
  const base = ex.tr_alloc(ptsBytes + lensBytes);
  if (!base) return null;
  let memF64, memI32;
  const view = () => {
    memF64 = new Float64Array(ex.memory.buffer);
    memI32 = new Int32Array(ex.memory.buffer);
  };
  view();
  const ptsOff = base, lensOff = base + ptsBytes;
  memF64.set(pts, ptsOff >> 3);
  memI32.set(lens, lensOff >> 2);
  const rc = ex.tr_fill_poly(res.ptr, mw, mh, ptsOff, lensOff, rings.length, flag);
  view(); // growing memory detaches the old buffer
  if (rc < 0) return null;
  res.dirty = true;
  return rc;
}

function rasterizeLinesWasm(mask, mw, mh, polylines, radius, flag) {
  const ex = state.exports;
  let res = residentFor(mask, mw, mh);
  if (!res) {
    closeResident();
    res = uploadResident(mask, mw, mh);
    if (!res) return null;
  }
  const lens = polylines.map((p) => p.length);
  const npts = lens.reduce((a, b) => a + b, 0);
  if (!npts) return 1;
  const pts = new Float64Array(npts * 2);
  let o = 0;
  for (const line of polylines) for (const q of line) {
    pts[o++] = q.x;
    pts[o++] = q.y;
  }
  const radii = new Float64Array(polylines.length).fill(radius);
  const flags = new Uint8Array(polylines.length).fill(flag);
  const ptsBytes = pts.length * 8;
  const lensBytes = align8(lens.length * 4);
  const radiiBytes = align8(radii.length * 8);
  const flagsBytes = align8(flags.length);
  ex.tr_reset(res.floor);
  const base = ex.tr_alloc(ptsBytes + lensBytes + radiiBytes + flagsBytes);
  if (!base) return null;
  let memU8, memF64, memI32;
  const view = () => {
    memU8 = new Uint8Array(ex.memory.buffer);
    memF64 = new Float64Array(ex.memory.buffer);
    memI32 = new Int32Array(ex.memory.buffer);
  };
  view();
  let off = base;
  const ptsOff = off; off += ptsBytes;
  const lensOff = off; off += lensBytes;
  const radiiOff = off; off += radiiBytes;
  const flagsOff = off;
  memF64.set(pts, ptsOff >> 3);
  memI32.set(lens, lensOff >> 2);
  memF64.set(radii, radiiOff >> 3);
  memU8.set(flags, flagsOff);
  const rc = ex.tr_lines(res.ptr, mw, mh, ptsOff, lensOff, polylines.length, radiiOff, flagsOff);
  view();
  if (rc < 0) return null;
  res.dirty = true;
  return rc;
}

function scatterWasm(p) {
  const ex = state.exports;
  const mw = p.mw, mh = p.mh;
  const cap = Math.max(0, Math.floor(p.cap || 0));
  const img = p.img;
  const px = img?.px, canopy = img?.canopy, iC = img?.iC, known = img?.known;
  // The C kernel assumes the fixed 512x512 imagery layout produced by the worker.
  if (img && (px.length !== IMG_W * IMG_W * 4 || canopy.length !== IMG_W * IMG_W || iC.length !== IMG_S * IMG_S || known.length !== 4)) return null;
  const runways = p.runways || [];
  const nRw = runways.length;
  const rwFlat = new Float64Array(nRw * 6);
  for (let i = 0; i < nRw; i++) {
    const r = runways[i];
    for (let j = 0; j < 6; j++) rwFlat[i * 6 + j] = r[j];
  }
  const variant = p.variant || {};
  const color = variant.color || [1, 1, 1];
  const powTints = p.powTints || color.map((c) => Math.pow(c, 1 / 2.2));
  const cfg = new Float64Array(24);
  cfg[0] = p.seed | 0;
  cfg[1] = p.W;
  cfg[2] = p.H;
  cfg[3] = cap;
  cfg[4] = p.lat;
  cfg[5] = p.elev || 0;
  cfg[6] = img ? 1 : 0;
  cfg[7] = BIOME_IDS[variant.biome] ?? 1;
  cfg[8] = variant.shapeIndex ?? 0;
  cfg[9] = variant.heightScale ?? 1;
  cfg[10] = variant.crownScale ?? 1;
  cfg[11] = variant.densityFactor ?? 1;
  cfg[12] = variant.seasonalFactor ?? 1;
  cfg[13] = color[0];
  cfg[14] = color[1];
  cfg[15] = color[2];
  cfg[16] = powTints[0];
  cfg[17] = powTints[1];
  cfg[18] = powTints[2];

  const res = residentFor(p.mask, mw, mh);
  const maskBytes = res ? 0 : mw * mh;
  const rwBytes = align8(rwFlat.length * 8);
  const pxBytes = px ? px.length : 0;
  const canopyBytes = canopy ? canopy.length : 0;
  const iCBytes = iC ? iC.length * 4 : 0;
  const knownBytes = known ? known.length : 0;
  const posBytes = cap * 8, aBytes = cap * 16, cBytes = cap * 4, countsBytes = 12;
  const total =
    align8(192) + align8(maskBytes) + rwBytes + pxBytes + canopyBytes + iCBytes + knownBytes +
    posBytes + aBytes + cBytes + align8(countsBytes);
  ex.tr_reset(res ? res.floor : 0);
  const base = ex.tr_alloc(total);
  if (!base) return null;
  let memU8, memF64, memI32, memF32;
  const view = () => {
    memU8 = new Uint8Array(ex.memory.buffer);
    memF64 = new Float64Array(ex.memory.buffer);
    memI32 = new Int32Array(ex.memory.buffer);
    memF32 = new Float32Array(ex.memory.buffer);
  };
  view();
  let off = base;
  const cfgOff = off; off += align8(192);
  const maskOff = off; off += align8(maskBytes);
  const rwOff = off; off += rwBytes;
  const pxOff = off; off += pxBytes;
  const canopyOff = off; off += canopyBytes;
  const iCOff = off; off += iCBytes;
  const knownOff = off; off += knownBytes;
  const posOff = off; off += posBytes;
  const aOff = off; off += aBytes;
  const cOff = off; off += cBytes;
  const countsOff = off;
  memF64.set(cfg, cfgOff >> 3);
  if (!res) memU8.set(p.mask, maskOff);
  if (nRw) memF64.set(rwFlat, rwOff >> 3);
  if (px) memU8.set(px, pxOff);
  if (canopy) memU8.set(canopy, canopyOff);
  if (iC) memI32.set(iC, iCOff >> 2);
  if (known) memU8.set(known, knownOff);
  const count = ex.tr_scatter(
    cfgOff, res ? res.ptr : maskOff, mw, mh, rwOff, nRw,
    px ? pxOff : 0, canopy ? canopyOff : 0, iC ? iCOff : 0, known ? knownOff : 0,
    posOff, aOff, cOff, countsOff,
  );
  view();
  if (count < 0) return null;
  const counts = [memI32[countsOff >> 2], memI32[(countsOff >> 2) + 1], memI32[(countsOff >> 2) + 2]];
  const pos = new Float32Array(count * 2);
  pos.set(memF32.subarray(posOff >> 2, (posOff >> 2) + count * 2));
  const A = new Float32Array(count * 4);
  A.set(memF32.subarray(aOff >> 2, (aOff >> 2) + count * 4));
  const C = new Uint8Array(count * 4);
  C.set(memU8.subarray(cOff, cOff + count * 4));
  return { count, counts, pos, A, C };
}

/* ------------------------------------------------------- dispatchers -- */

export function fillPolygonMask(mask, mw, mh, rings, flag) {
  if (isTreesWasmReady()) {
    try {
      const rc = fillPolygonWasm(mask, mw, mh, rings, flag);
      if (rc !== null) return rc;
    } catch (error) {
      state.error = String((error && error.stack) || error);
      closeResident();
    }
  }
  return fillPolygonJS(mask, mw, mh, rings, flag);
}

export function rasterizeLineMask(mask, mw, mh, polylines, radius, flag) {
  if (isTreesWasmReady()) {
    try {
      const rc = rasterizeLinesWasm(mask, mw, mh, polylines, radius, flag);
      if (rc !== null) return rc;
    } catch (error) {
      state.error = String((error && error.stack) || error);
      closeResident();
    }
  }
  return rasterizeLinesJS(mask, mw, mh, polylines, [radius], [flag]);
}

export function scatterTrees(params) {
  const variant = params.variant || {};
  const color = variant.color || [1, 1, 1];
  const full = { ...params, powTints: color.map((c) => Math.pow(c, 1 / 2.2)) };
  if (isTreesWasmReady()) {
    try {
      const t = now();
      const r = scatterWasm(full);
      const ms = now() - t;
      if (r) return { ...r, sampleMs: ms, placeMs: 0 };
    } catch (error) {
      state.error = String((error && error.stack) || error);
      closeResident();
    }
  }
  return scatterJS(full);
}
