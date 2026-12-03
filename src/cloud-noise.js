// Procedural 3D noise for the volumetric clouds: a 64^3 RGBA shape volume and a 32^3 detail volume. Pure arithmetic, so it runs in a Web
// Worker (cloud-noise-worker.js) and never blocks the first frame that shows clouds. The heavy path is the AssemblyScript/WASM kernel
// (cloud-noise-wasm.js); this file keeps the pure-JS reference as fallback and the two are held bit-exact by test/cloud-noise-wasm-test.mjs.
//
// The RGBA layout packs the whole cauliflower FBM into ONE 3D texture fetch per raymarch step (1 MiB total):
//   R = Perlin-Worley base: the normalized 3-octave Perlin FBM; the shaders remap it against the Worley FBM below, so broad billows keep hard worley lobes.
//   G/B/A = tiling Worley at cell sizes 1/16, 1/8, 1/4 of the tile: the 3-octave inverted-Worley FBM the shaders erode the base with.
// The shaders rebuild the field as base = remap(R, 0.625*G + 0.25*B + 0.125*A - 1, 1, 0, 1) with the clamp at 0.
import { isCloudNoiseWasmReady, makeCloudNoiseWasm } from './cloud-noise-wasm.js';
function W0(s) {
  return () => ((s = (s * 1664525 + 1013904223) >>> 0), s / 4294967296);
}
function ra(s, t, e) {
  const n = W0(e),
    i = new Float32Array(t ** 3 * 3).map(() => n()),
    r = new Float32Array(s ** 3),
    a = (l) => ((l % t) + t) % t;
  for (let l = 0, h = 0; l < s; l++)
    for (let u = 0; u < s; u++)
      for (let f = 0; f < s; f++, h++) {
        const d = ((f + 0.5) / s) * t,
          p = ((u + 0.5) / s) * t,
          v = ((l + 0.5) / s) * t,
          y = Math.floor(d),
          x = Math.floor(p),
          g = Math.floor(v);
        let _ = 9;
        for (let w = -1; w <= 1; w++)
          for (let b = -1; b <= 1; b++)
            for (let S = -1; S <= 1; S++) {
              const E = (a(g + w) * t * t + a(x + b) * t + a(y + S)) * 3,
                A = y + S + i[E] - d,
                D = x + b + i[E + 1] - p,
                N = g + w + i[E + 2] - v,
                R = A * A + D * D + N * N;
              R < _ && (_ = R);
            }
        r[h] = 1 - Math.min(1, Math.sqrt(_));
      }
  return r;
}
// One octave of tiling 3D gradient (Perlin) noise, accumulated into `out` with weight `w`. The lattice is t^3 seeded f32 gradients in
// [-1, 1]. Float math runs in f64 and rounds to f32 on store, so the AssemblyScript port (native/as-clouds/cloud_noise.ts) matches bit
// for bit when written in the same order.
function po(s, t, e, out, w) {
  const n = W0(e),
    lat = new Float32Array(t ** 3 * 3).map(() => n() * 2 - 1),
    a = (h) => ((h % t) + t) % t;
  for (let l = 0, h = 0; l < s; l++)
    for (let u = 0; u < s; u++)
      for (let f = 0; f < s; f++, h++) {
        const px = (f / s) * t,
          py = (u / s) * t,
          pz = (l / s) * t,
          ix = Math.floor(px),
          iy = Math.floor(py),
          iz = Math.floor(pz),
          fx = px - ix,
          fy = py - iy,
          fz = pz - iz,
          ux = fx * fx * (3 - 2 * fx),
          uy = fy * fy * (3 - 2 * fy),
          uz = fz * fz * (3 - 2 * fz),
          g = (cx, cy, cz, ox, oy, oz) => {
            const i = (a(iz + cz) * t * t + a(iy + cy) * t + a(ix + cx)) * 3;
            return lat[i] * ox + lat[i + 1] * oy + lat[i + 2] * oz;
          },
          d000 = g(0, 0, 0, fx, fy, fz),
          d100 = g(1, 0, 0, fx - 1, fy, fz),
          d010 = g(0, 1, 0, fx, fy - 1, fz),
          d110 = g(1, 1, 0, fx - 1, fy - 1, fz),
          d001 = g(0, 0, 1, fx, fy, fz - 1),
          d101 = g(1, 0, 1, fx - 1, fy, fz - 1),
          d011 = g(0, 1, 1, fx, fy - 1, fz - 1),
          d111 = g(1, 1, 1, fx - 1, fy - 1, fz - 1),
          x00 = d000 + (d100 - d000) * ux,
          x10 = d010 + (d110 - d010) * ux,
          x01 = d001 + (d101 - d001) * ux,
          x11 = d011 + (d111 - d011) * ux,
          y0 = x00 + (x10 - x00) * uy,
          y1 = x01 + (x11 - x01) * uy;
        out[h] += (y0 + (y1 - y0) * uz) * w;
      }
}
function bmData(s, t) {
  const e = new Float32Array(s ** 3);
  for (const [l, h] of t) for (let u = 0; u < e.length; u++) e[u] += l[u] * h;
  let n = 1e9,
    i = -1e9;
  for (const l of e) (l < n && (n = l), l > i && (i = l));
  const r = new Uint8Array(e.length);
  for (let l = 0; l < e.length; l++) r[l] = Math.round(((e[l] - n) / (i - n)) * 255);
  return r;
}

// Min/max normalize a f32 volume to [0, 1] in place (the way bmData normalizes the blended detail volume).
function nrm(v) {
  let mn = 1e9, mx = -1e9;
  for (const e of v) (e < mn && (mn = e), e > mx && (mx = e));
  for (let i = 0; i < v.length; i++) v[i] = (v[i] - mn) / (mx - mn);
  return v;
}

// The RGBA Perlin-Worley cauliflower shape volume. R = the normalized 3-octave Perlin FBM (raw, like Schneider's base texture);
// the base-vs-FBM remap happens once, in the shaders. G/B/A are the Worley octaves, normalized per volume.
function pw(s) {
  const N = s ** 3,
    w4 = nrm(ra(s, 4, 11)),
    w8 = nrm(ra(s, 8, 23)),
    w16 = nrm(ra(s, 16, 53)),
    P = new Float32Array(N);
  po(s, 4, 71, P, 1.0);
  po(s, 8, 87, P, 0.5);
  po(s, 16, 101, P, 0.25);
  nrm(P);
  const out = new Uint8Array(N * 4);
  for (let i = 0; i < N; i++) {
    out[i * 4] = Math.round(P[i] * 255);
    out[i * 4 + 1] = Math.round(w4[i] * 255);
    out[i * 4 + 2] = Math.round(w8[i] * 255);
    out[i * 4 + 3] = Math.round(w16[i] * 255);
  }
  return out;
}

// Pure-JS reference/fallback; exported so tests can diff and benchmark it
// against the WASM path independently.
export function makeCloudNoiseJs() {
  return {
    shape: pw(64),
    detail: bmData(32, [[ra(32, 4, 31), 0.55], [ra(32, 8, 41), 0.3], [ra(32, 16, 53), 0.15]]),
  };
}

export function makeCloudNoise() {
  if (isCloudNoiseWasmReady()) {
    const n = makeCloudNoiseWasm();
    if (n) return n;
  }
  return makeCloudNoiseJs();
}
