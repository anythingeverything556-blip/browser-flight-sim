// AssemblyScript port of the JS volumetric cloud noise generator
// (src/cloud-noise.js): a 64^3 RGBA Perlin-Worley shape volume (R = 3-octave
// Perlin FBM, G/B/A = a 3-octave tiling Worley FBM; the shaders remap the base
// against the FBM) and a 32^3 detail volume, written into flat linear memory so the JS loader
// can copy the volumes out without pinning WASM memory. All math is f64 with
// f32 intermediate stores, in the same order as the JS reference; wasm has no
// fp contraction, so outputs are bit-exact.

const SHAPE_S: i32 = 64;
const DETAIL_S: i32 = 32;
const SHAPE_VOX: i32 = SHAPE_S * SHAPE_S * SHAPE_S;      // 262144 texels
const SHAPE_BYTES: usize = <usize>SHAPE_VOX * 4;         // f32 volume bytes == RGBA u8 volume bytes
const DETAIL_LEN: i32 = DETAIL_S * DETAIL_S * DETAIL_S;  // 32768

let rngState: u32 = 0;

function rnd(): f64 {
  // u32 arithmetic wraps, matching the JS `(s * 1664525 + 1013904223) >>> 0`.
  rngState = rngState * 1664525 + 1013904223;
  return <f64>rngState / 4294967296.0;
}

// JS Math.round rounds .5 up; AS's nearest is ties-to-even, so keep the JS
// semantics locally (values are in [0, 255] where floor(x + 0.5) is exact).
function jsRound(x: f64): f64 {
  return Math.floor(x + 0.5);
}

function sm(x: f64): f64 {
  return x * x * (3.0 - 2.0 * x);
}

// Persistent flat-memory buffers (allocated once; the stub runtime never frees).
let latBuf: usize = 0;   // 16^3 * 3 f32 lattice, largest used by any generator
let scratch: usize = 0;  // 4 * 64^3 f32 source volumes + 3 * 32^3 detail volumes
let shapePtr: usize = 0;
let detailPtr: usize = 0;

const DETAIL_F32: usize = <usize>DETAIL_LEN * 4;

const S0: usize = 0;
const S1: usize = SHAPE_BYTES;
const S2: usize = SHAPE_BYTES * 2;
const S3: usize = SHAPE_BYTES * 3;
const D0: usize = SHAPE_BYTES * 4;
const D1: usize = D0 + DETAIL_F32;
const D2: usize = D0 + DETAIL_F32 * 2;

function ensureBuffers(): void {
  if (shapePtr) return;
  latBuf = heap.alloc(<usize>16 * 16 * 16 * 3 * 4);
  scratch = heap.alloc(SHAPE_BYTES * 4 + DETAIL_F32 * 3);
  shapePtr = heap.alloc(<usize>SHAPE_VOX * 4);
  detailPtr = heap.alloc(<usize>DETAIL_LEN);
}

// Tiling 3D Worley: seeded f32 lattice of t^3*3 offsets, 27-neighbour search.
function genRa(s: i32, t: i32, seed: u32, out: usize): void {
  rngState = seed;
  const t2: i32 = t * t;
  const lat: usize = latBuf;
  const latLen: i32 = t2 * t * 3;
  for (let i = 0; i < latLen; i++) store<f32>(lat + (<usize>i << 2), <f32>rnd());
  let h: i32 = 0;
  for (let l = 0; l < s; l++) {
    for (let u = 0; u < s; u++) {
      for (let f = 0; f < s; f++, h++) {
        const d: f64 = ((<f64>f + 0.5) / <f64>s) * <f64>t;
        const p: f64 = ((<f64>u + 0.5) / <f64>s) * <f64>t;
        const v: f64 = ((<f64>l + 0.5) / <f64>s) * <f64>t;
        const y: i32 = <i32>Math.floor(d);
        const x: i32 = <i32>Math.floor(p);
        const g: i32 = <i32>Math.floor(v);
        // neighbour coords are g+-1/x+-1/y+-1, so each wrap is one +-t step;
        // precompute the 9 wrapped values instead of 27*3 rem operations.
        const gY: i32 = g == 0 ? t - 1 : g - 1;
        const gZ: i32 = g + 1 >= t ? 0 : g + 1;
        const xY: i32 = x == 0 ? t - 1 : x - 1;
        const xZ: i32 = x + 1 >= t ? 0 : x + 1;
        const yY: i32 = y == 0 ? t - 1 : y - 1;
        const yZ: i32 = y + 1 >= t ? 0 : y + 1;
        let best: f64 = 9.0;
        for (let w = -1; w <= 1; w++) {
          const gy: i32 = w < 0 ? gY : (w > 0 ? gZ : g);
          for (let b = -1; b <= 1; b++) {
            const gx: i32 = b < 0 ? xY : (b > 0 ? xZ : x);
            for (let S = -1; S <= 1; S++) {
              const gz: i32 = S < 0 ? yY : (S > 0 ? yZ : y);
              const E: i32 = (gy * t2 + gx * t + gz) * 3;
              const A: f64 = <f64>(y + S) + <f64>load<f32>(lat + (<usize>E << 2)) - d;
              const D: f64 = <f64>(x + b) + <f64>load<f32>(lat + (<usize>(E + 1) << 2)) - p;
              const N: f64 = <f64>(g + w) + <f64>load<f32>(lat + (<usize>(E + 2) << 2)) - v;
              const R: f64 = A * A + D * D + N * N;
              if (R < best) best = R;
            }
          }
        }
        const q: f64 = Math.sqrt(best);
        store<f32>(out + (<usize>h << 2), <f32>(1.0 - (q < 1.0 ? q : 1.0)));
      }
    }
  }
}

// One octave of tiling 3D gradient (Perlin) noise accumulated into `out` with
// weight `w`: seeded f32 lattice of t^3*3 gradients in [-1, 1], smoothstep
// fade, 8-corner trilinear blend. Same op order as src/cloud-noise.js po().
function wrapI(v: i32, t: i32): i32 {
  return ((v % t) + t) % t;
}

function gDot(lat: usize, t: i32, ix: i32, iy: i32, iz: i32, cx: i32, cy: i32, cz: i32, ox: f64, oy: f64, oz: f64): f64 {
  const i: i32 = (wrapI(iz + cz, t) * (t * t) + wrapI(iy + cy, t) * t + wrapI(ix + cx, t)) * 3;
  return <f64>load<f32>(lat + (<usize>i << 2)) * ox + <f64>load<f32>(lat + (<usize>(i + 1) << 2)) * oy + <f64>load<f32>(lat + (<usize>(i + 2) << 2)) * oz;
}

function po(s: i32, t: i32, seed: u32, out: usize, w: f64): void {
  rngState = seed;
  const lat: usize = latBuf;
  const latLen: i32 = t * t * t * 3;
  for (let i = 0; i < latLen; i++) store<f32>(lat + (<usize>i << 2), <f32>(rnd() * 2.0 - 1.0));
  let h: i32 = 0;
  for (let l = 0; l < s; l++) {
    for (let u = 0; u < s; u++) {
      for (let f = 0; f < s; f++, h++) {
        const px: f64 = <f64>f / <f64>s * <f64>t;
        const py: f64 = <f64>u / <f64>s * <f64>t;
        const pz: f64 = <f64>l / <f64>s * <f64>t;
        const ix: i32 = <i32>Math.floor(px);
        const iy: i32 = <i32>Math.floor(py);
        const iz: i32 = <i32>Math.floor(pz);
        const fx: f64 = px - <f64>ix;
        const fy: f64 = py - <f64>iy;
        const fz: f64 = pz - <f64>iz;
        const ux: f64 = fx * fx * (3.0 - 2.0 * fx);
        const uy: f64 = fy * fy * (3.0 - 2.0 * fy);
        const uz: f64 = fz * fz * (3.0 - 2.0 * fz);
        const d000: f64 = gDot(lat, t, ix, iy, iz, 0, 0, 0, fx, fy, fz);
        const d100: f64 = gDot(lat, t, ix, iy, iz, 1, 0, 0, fx - 1.0, fy, fz);
        const d010: f64 = gDot(lat, t, ix, iy, iz, 0, 1, 0, fx, fy - 1.0, fz);
        const d110: f64 = gDot(lat, t, ix, iy, iz, 1, 1, 0, fx - 1.0, fy - 1.0, fz);
        const d001: f64 = gDot(lat, t, ix, iy, iz, 0, 0, 1, fx, fy, fz - 1.0);
        const d101: f64 = gDot(lat, t, ix, iy, iz, 1, 0, 1, fx - 1.0, fy, fz - 1.0);
        const d011: f64 = gDot(lat, t, ix, iy, iz, 0, 1, 1, fx, fy - 1.0, fz - 1.0);
        const d111: f64 = gDot(lat, t, ix, iy, iz, 1, 1, 1, fx - 1.0, fy - 1.0, fz - 1.0);
        const x00: f64 = d000 + (d100 - d000) * ux;
        const x10: f64 = d010 + (d110 - d010) * ux;
        const x01: f64 = d001 + (d101 - d001) * ux;
        const x11: f64 = d011 + (d111 - d011) * ux;
        const y0: f64 = x00 + (x10 - x00) * uy;
        const y1: f64 = x01 + (x11 - x01) * uy;
        const o: usize = (<usize>h) << 2;
        store<f32>(out + o, <f32>(<f64>load<f32>(out + o) + (y0 + (y1 - y0) * uz) * w));
      }
    }
  }
}

// Min/max normalize an f32 volume to [0, 1] in place (as src/cloud-noise.js nrm).
function nrmBuf(buf: usize, len: i32): void {
  let mn: f64 = 1e9;
  let mx: f64 = -1e9;
  for (let i = 0; i < len; i++) {
    const v: f64 = <f64>load<f32>(buf + (<usize>i << 2));
    if (v < mn) mn = v;
    if (v > mx) mx = v;
  }
  for (let i = 0; i < len; i++) {
    const o: usize = <usize>i << 2;
    store<f32>(buf + o, <f32>((<f64>load<f32>(buf + o) - mn) / (mx - mn)));
  }
}

function zeroBuf(buf: usize, len: i32): void {
  memory.fill(buf, 0, <usize>len << 2);
}

// Pack the RGBA shape volume: R = the normalized Perlin FBM (raw; the
// base-vs-FBM remap happens once in the shaders), G/B/A = the three normalized
// Worley octaves. Same op order as src/cloud-noise.js pw().
function packRGBA(len: i32, p: usize, w4: usize, w8: usize, w16: usize, out: usize): void {
  for (let i = 0; i < len; i++) {
    const o: usize = <usize>i << 2;
    const g4: f64 = <f64>load<f32>(w4 + o);
    const g8: f64 = <f64>load<f32>(w8 + o);
    const g16: f64 = <f64>load<f32>(w16 + o);
    store<u8>(out + o, <u8>jsRound(<f64>load<f32>(p + o) * 255.0));
    store<u8>(out + o + 1, <u8>jsRound(g4 * 255.0));
    store<u8>(out + o + 2, <u8>jsRound(g8 * 255.0));
    store<u8>(out + o + 3, <u8>jsRound(g16 * 255.0));
  }
}

// Weighted f32 blend (JS bmData accumulation order), min/max normalize, u8 out.
// A zero weight skips the fourth source so the 3-source detail blend matches.
function blend(
  len: i32,
  a: usize, wa: f64,
  b: usize, wb: f64,
  c: usize, wc: f64,
  d: usize, wd: f64,
  out: usize,
): void {
  let mn: f64 = 1e9;
  let mx: f64 = -1e9;
  for (let i = 0; i < len; i++) {
    const o: usize = <usize>i << 2;
    let acc: f32 = <f32>(<f64>load<f32>(a + o) * wa);
    acc = <f32>(<f64>acc + <f64>load<f32>(b + o) * wb);
    acc = <f32>(<f64>acc + <f64>load<f32>(c + o) * wc);
    if (wd != 0.0) acc = <f32>(<f64>acc + <f64>load<f32>(d + o) * wd);
    store<f32>(a + o, acc);
    const v: f64 = <f64>acc;
    if (v < mn) mn = v;
    if (v > mx) mx = v;
  }
  const range: f64 = mx - mn;
  for (let i = 0; i < len; i++) {
    const e: f64 = <f64>load<f32>(a + (<usize>i << 2));
    store<u8>(out + <usize>i, <u8>jsRound(((e - mn) / range) * 255.0));
  }
}

export function generateCloudNoise(): void {
  ensureBuffers();
  genRa(SHAPE_S, 4, 11, scratch + S0);
  genRa(SHAPE_S, 8, 23, scratch + S1);
  genRa(SHAPE_S, 16, 53, scratch + S2);
  nrmBuf(scratch + S0, SHAPE_VOX);
  nrmBuf(scratch + S1, SHAPE_VOX);
  nrmBuf(scratch + S2, SHAPE_VOX);
  // Float32Array starts zeroed in the JS reference; heap memory does not.
  zeroBuf(scratch + S3, SHAPE_VOX);
  po(SHAPE_S, 4, 71, scratch + S3, 1.0);
  po(SHAPE_S, 8, 87, scratch + S3, 0.5);
  po(SHAPE_S, 16, 101, scratch + S3, 0.25);
  nrmBuf(scratch + S3, SHAPE_VOX);
  packRGBA(SHAPE_VOX, scratch + S3, scratch + S0, scratch + S1, scratch + S2, shapePtr);
  genRa(DETAIL_S, 4, 31, scratch + D0);
  genRa(DETAIL_S, 8, 41, scratch + D1);
  genRa(DETAIL_S, 16, 53, scratch + D2);
  blend(DETAIL_LEN, scratch + D0, 0.55, scratch + D1, 0.3, scratch + D2, 0.15, scratch + D0, 0.0, detailPtr);
}

export function getShapePtr(): usize {
  ensureBuffers();
  return shapePtr;
}

export function getDetailPtr(): usize {
  ensureBuffers();
  return detailPtr;
}

export function getShapeSize(): i32 {
  return SHAPE_VOX * 4;
}

export function getDetailSize(): i32 {
  return DETAIL_LEN;
}
