import * as THREE from 'three';
import { D2R, R_EARTH, lat2ty, lon2tx, tx2lon, ty2lat } from './geo.js';
import { esriUrl } from './imagery-sources.js';
import { SHADOW_LAYER, SHADOW_UNIFORMS, sd } from './shadows.js';
import { OCC_UNIFORMS, OCC_DECL, OCC_TEST } from './occlusion.js';
import { ATMOS_UNIFORMS, ATM_FRAG } from './atmos.js';

const jS = 'https://tiles.openfreemap.org/planet',
  ZS = (s, t) => esriUrl(16, s, t),
  Un = 15,
  KS = 14,
  YS = 5, // four satellite photos per chunk; vector data provides a fallback
  JS = 2,
  Kh = [1450, 2400],
  QS = 5e3,
  sm = 24,
  Mn = 25,
  $S = 3,
  rm = (0.5 / R_EARTH).toExponential(8);
const COLLISION_CELL = 24;
const NEAR_BATCH_M = 220;
// Render batches beyond the near-mesh/impostor crossover (~400 m) use coarser
// cells: their trees draw through the per-chunk impostor, so fewer, larger
// batches cut draw calls without touching the 24 m collision grid.
const NEAR_RING_M = 400;
const FAR_BATCH_M = NEAR_BATCH_M * 3;

// Sort each species into small contiguous render batches. A forest tile may
// be almost a kilometre across: submitting every high-poly crown just because
// one corner is near spends the vertex budget on trees the shader then clips.
export function partitionTrees({ pos, A, C, count, counts }) {
  const xyz = new Float32Array(count * 3), traits = new Float32Array(count * 4), colors = new Uint8Array(count * 4);
  const batches = [];
  let first = 0, out = 0;
  for (let species = 0; species < counts.length; species++) {
    const cells = new Map(), end = first + counts[species];
    for (let i = first; i < end; i++) {
      const x = pos[2 * i], z = -pos[2 * i + 1];
      // iPos is chunk-centred, so distance from the centre approximates camera distance
      const far = Math.max(Math.abs(x), Math.abs(z)) > NEAR_RING_M;
      const cellM = far ? FAR_BATCH_M : NEAR_BATCH_M;
      const key = (far ? 1e9 : 0) + Math.floor(x / cellM) * 65536 + Math.floor(z / cellM);
      let ids = cells.get(key); if (!ids) cells.set(key, ids = []);
      ids.push(i);
    }
    for (const ids of cells.values()) {
      const start = out;
      let minX = Infinity, minZ = Infinity, maxX = -Infinity, maxZ = -Infinity;
      for (const i of ids) {
        const x = pos[2 * i], z = -pos[2 * i + 1];
        xyz[3 * out] = x; xyz[3 * out + 2] = z;
        traits.set(A.subarray(i * 4, i * 4 + 4), out * 4);
        colors.set(C.subarray(i * 4, i * 4 + 4), out * 4);
        minX = Math.min(minX, x); minZ = Math.min(minZ, z); maxX = Math.max(maxX, x); maxZ = Math.max(maxZ, z);
        out++;
      }
      batches.push({ species, start, end: out, x: (minX + maxX) * 0.5, z: (minZ + maxZ) * 0.5,
        hx: (maxX - minX) * 0.5 + 24, hz: (maxZ - minZ) * 0.5 + 24 });
    }
    first = end;
  }
  return { xyz, traits, colors, batches };
}

// Intersect a swept airframe hard point with the vertical span and horizontal circle.
export function sweepTree(a, b, x, y, z, height, radius) {
  const dx = b.x - a.x, dy = b.y - a.y, dz = b.z - a.z;
  let lo = 0, hi = 1;
  if (Math.abs(dy) > 1e-9) {
    const f = (y - a.y) / dy, g = (y + height - a.y) / dy;
    lo = Math.max(0, Math.min(f, g)); hi = Math.min(1, Math.max(f, g));
  } else if (a.y < y || a.y > y + height) return null;
  if (lo > hi) return null;
  const px = a.x - x, pz = a.z - z, rr = radius * radius;
  if ((px + lo * dx) ** 2 + (pz + lo * dz) ** 2 <= rr) return lo;
  const aa = dx * dx + dz * dz, bb = px * dx + pz * dz;
  const d = bb * bb - aa * (px * px + pz * pz - rr);
  if (!aa || d < 0) return null;
  const t = (-bb - Math.sqrt(d)) / aa;
  return t >= lo && t <= hi ? t : null;
}

class dd {
  constructor() {
    ((this.p = []), (this.n = []), (this.c = []));
  }
  tri(t, e, n) {
    const i = e.p[0] - t.p[0],
      r = e.p[1] - t.p[1],
      a = e.p[2] - t.p[2],
      l = n.p[0] - t.p[0],
      h = n.p[1] - t.p[1],
      u = n.p[2] - t.p[2],
      f = r * u - a * h,
      d = a * l - i * u,
      p = i * h - r * l;
    if (f * f + d * d + p * p < 1e-14) return;
    const v = t.n[0] + e.n[0] + n.n[0],
      y = t.n[1] + e.n[1] + n.n[1],
      x = t.n[2] + e.n[2] + n.n[2];
    f * v + d * y + p * x < 0 && !this.double && ([e, n] = [n, e]);
    for (const g of [t, e, n]) (this.p.push(...g.p), this.n.push(...g.n), this.c.push(...g.c));
  }
  geometry() {
    // Weld only bit-identical corners in the GPU's Float32 representation.
    // Keep every face in its original order, including hard edges and tint seams.
    const input = [this.p, this.n, this.c].map(a => new Float32Array(a));
    const bits = input.map(a => new Uint32Array(a.buffer));
    const unique = new Map(), index = [], output = [[], [], []];
    const stride = [3, 3, 4];
    for (let v = 0; v < this.p.length / 3; v++) {
      let key = '';
      for (let a = 0; a < stride.length; a++) {
        const n = stride[a], start = v * n;
        for (let k = 0; k < n; k++) key += bits[a][start + k] + '/';
      }
      let i = unique.get(key);
      if (i === undefined) {
        i = unique.size;
        unique.set(key, i);
        for (let a = 0; a < stride.length; a++) {
          const n = stride[a], start = v * n;
          for (let k = 0; k < n; k++) output[a].push(input[a][start + k]);
        }
      }
      index.push(i);
    }
    const geometry = new THREE.BufferGeometry();
    geometry.setIndex(index);
    for (const [i, name] of ['position', 'normal', 'aVC'].entries()) {
      geometry.setAttribute(name, new THREE.Float32BufferAttribute(output[i], stride[i]));
    }
    return geometry;
  }
}
const ya = (s) => {
    const t = Math.hypot(s[0], s[1], s[2]) || 1;
    return [s[0] / t, s[1] / t, s[2] / t];
  },
  po = (s, t, e) => {
    let n =
      (Math.imul(Math.round(s * 997), 374761393) +
        Math.imul(Math.round(t * 997), 668265263) +
        Math.imul(Math.round(e * 997), 2147483647)) |
      0;
    return ((n = Math.imul(n ^ (n >>> 13), 1274126177)), ((n ^ (n >>> 16)) >>> 0) / 4294967296);
  },
  O0 = (s, t, e) => {
    const n = Math.min(1, Math.max(0, (e - s) / (t - s)));
    return n * n * (3 - 2 * n);
  };
function om(s, t, e, n, i, r, a, l = 0.5) {
  const h = new THREE.IcosahedronGeometry(1, n).attributes.position,
    u = (f) => {
      const d = [h.getX(f), h.getY(f), h.getZ(f)],
        p = 1 + 0.32 * (po(d[0], d[1], d[2]) - 0.5),
        v = [t[0] + d[0] * e[0] * p, t[1] + d[1] * e[1] * p, t[2] + d[2] * e[2] * p],
        y = ya([(v[0] - i[0]) / 1, (v[1] - i[1]) * 1.6, (v[2] - i[2]) / 1]),
        x = ya([d[0] * 0.45 + y[0] * 0.55, d[1] * 0.45 + y[1] * 0.55 + 0.1, d[2] * 0.45 + y[2] * 0.55]),
        g = (l + (1 - l) * O0(r, a, v[1])) * (0.88 + 0.24 * po(d[2], d[0], d[1]));
      return { p: v, n: x, c: [g, g, g, 0] };
    };
  for (let f = 0; f < h.count; f += 3) s.tri(u(f), u(f + 1), u(f + 2));
}
function fd(s, t, e, n, i = 0) {
  const r = (l) => {
    const { p: h, r: u } = t[l],
      f = [];
    for (let d = 0; d < e; d++) {
      const p = (d / e) * Math.PI * 2,
        v = u * (1 + (l === 0 ? i : 0));
      f.push({
        p: [h[0] + Math.cos(p) * v, h[1], h[2] + Math.sin(p) * v],
        n: [Math.cos(p), 0.15, Math.sin(p)],
        c: [n[0], n[1], n[2], 1],
      });
    }
    return f;
  };
  let a = r(0);
  for (let l = 1; l < t.length; l++) {
    const h = r(l);
    for (let u = 0; u < e; u++) {
      const f = (u + 1) % e;
      (s.tri(a[u], a[f], h[u]), s.tri(a[f], h[f], h[u]));
    }
    a = h;
  }
}
function tT() {
  const s = new dd(),
    t = [0, 0.62, 0];
  (fd(
    s,
    [
      { p: [0, -0.02, 0], r: 0.085 },
      { p: [0, 0.3, 0], r: 0.05 },
      { p: [0.01, 0.58, 0], r: 0.035 },
    ],
    6,
    [0.2, 0.15, 0.1],
    0.35,
  ),
    om(s, [0, 0.64, 0], [0.92, 0.36, 0.92], 1, t, 0.28, 1, 0.42));
  for (let e = 0; e < 4; e++) {
    const n = e * 1.61 + 0.6, reach = 0.49 + 0.13 * po(e, 5, 2);
    const crown = [Math.cos(n) * reach, 0.44 + 0.19 * po(e, 3, 1), Math.sin(n) * reach];
    om(s, crown, [0.47 + 0.17 * po(e, 2, 2), 0.22 + 0.11 * po(e, 2, 1), 0.51], 0, t, 0.22, 0.9, 0.38);
  }
  return s.geometry();
}
function eT() {
  const s = new dd();
  fd(
    s,
    [
      { p: [0, -0.02, 0], r: 0.06 },
      { p: [0, 0.3, 0], r: 0.03 },
    ],
    5,
    [0.18, 0.13, 0.1],
    0.3,
  );
  // Alternating branch tips and recesses break the perfectly straight cone
  // silhouette, with staggered whorls and shaded inner needles.
  const levels = 5, points = 12;
  for (let tier = 0; tier < levels; tier++) {
    const y = 0.17 + tier * 0.157, tip = tier === levels - 1 ? 1 : y + 0.39 - tier * 0.035;
    const radius = 1 - tier * 0.18, ring = [], rotation = tier * 0.39;
    for (let k = 0; k < points; k++) {
      const angle = k / points * Math.PI * 2 + rotation, x = Math.cos(angle), z = Math.sin(angle);
      const branch = k % 2 === 0, reach = radius * (branch ? 0.85 + 0.18 * po(tier, k, 3) : 0.58 + 0.12 * po(tier, k, 3));
      const shade = (branch ? 0.57 : 0.40) + 0.12 * po(k, tier, 1);
      ring.push({ p: [x * reach, y + (branch ? -0.032 : 0.024) * radius, z * reach], n: ya([x, 0.58, z]), c: [shade, shade, shade, 0] });
    }
    for (let k = 0; k < points; k++) {
      const angle = (k + 0.5) / points * Math.PI * 2 + rotation;
      s.tri(ring[k], ring[(k + 1) % points], { p: [0, tip, 0], n: ya([Math.cos(angle) * 0.4, 1, Math.sin(angle) * 0.4]), c: [0.91, 0.97, 0.89, 0] });
    }
  }
  return s.geometry();
}
function nT() {
  const s = new dd();
  s.double = !0;
  const t = [];
  for (let i = 0; i <= 4; i++) {
    const r = i / 4;
    t.push({ p: [0.16 * r * r, r * 0.78 - 0.02, 0], r: 0.075 - 0.025 * r });
  }
  fd(s, t, 5, [0.36, 0.3, 0.24], 0.5);
  const e = [0.16, 0.78, 0],
    n = 10;
  for (let i = 0; i < n; i++) {
    const r = (i / n) * Math.PI * 2 + 0.3,
      a = [Math.cos(r), Math.sin(r)],
      l = 0.05 + 0.07 * po(i, 1, 1),
      h = 0.85 + 0.25 * po(i, 2, 2),
      f = [
        [0, 0, 0.1],
        [0.35, l + 0.04, 0.26],
        [0.7, l - 0.01, 0.22],
        [1, l - 0.13, 0.05],
      ].map((d, p) => {
        const v = e[0] + a[0] * d[0] * h,
          y = e[2] + a[1] * d[0] * h,
          x = e[1] + d[1],
          g = d[2] * 0.9,
          _ = [0.55 + (0.4 * p) / 3, 0, 0, 0].fill(0.55 + (0.4 * p) / 3, 0, 3);
        _[3] = 0;
        const w = (b) => ({
          p: [v - a[1] * g * b, x - 0.012 * Math.abs(b), y + a[0] * g * b],
          n: ya([a[0] * 0.3, 1, a[1] * 0.3]),
          c: _,
        });
        return [w(-1), w(1)];
      });
    for (let d = 0; d < 3; d++) (s.tri(f[d][0], f[d][1], f[d + 1][0]), s.tri(f[d][1], f[d + 1][1], f[d + 1][0]));
  }
  return s.geometry();
}
const Gn = 128,
  Yn = 160;
function iT() {
  const s = document.createElement('canvas');
  ((s.width = Gn * 3), (s.height = Yn * 2));
  const t = s.getContext('2d');
  let e = 12345;
  const n = () => ((e = (e * 1664525 + 1013904223) >>> 0), e / 4294967296),
    i = (l, h = 1) => {
      const u = Math.round(Math.min(1, Math.max(0, l)) * 255);
      return `rgba(${u},${u},${u},${h})`;
    },
    r = (l, h, u, f) => {
      ((t.fillStyle = f), t.beginPath(), t.arc(l, h, u, 0, 6.2832), t.fill());
    };
  for (let l = 0; l < 2; l++)
    for (let h = 0; h < 3; h++) {
      if ((t.save(), t.translate(h * Gn, l * Yn), t.beginPath(), t.rect(0, 0, Gn, Yn), t.clip(), h === 0)) {
        ((t.fillStyle = i(0.25)), t.fillRect(Gn / 2 - 3, Yn * 0.5, 6, Yn * 0.5));
        const u = Gn / 2,
          f = Yn * (0.36 + 0.02 * l),
          d = Gn * 0.47,
          p = Yn * 0.36,
          v = [];
        for (let y = 0; y < 150; y++) {
          const x = n() * 6.2832,
            g = Math.sqrt(n());
          let _ = u + Math.cos(x) * d * g * 0.92,
            w = f + Math.sin(x) * p * g * 0.95 - (l ? 0 : 3);
          (l && Math.abs(_ - u) < d * 0.25 && w > f + p * 0.2 && (w -= p * 0.4), v.push([_, w, 6 + n() * 9]));
        }
        (r(u, f, d * 0.7, i(0.34)), v.sort((y, x) => x[1] - y[1]));
        for (const [y, x, g] of v) {
          const w = 0.95 - 0.55 * Math.min(1, Math.max(0, (x - (f - p)) / (2 * p))) + (n() - 0.5) * 0.18;
          (r(y, x, g, i(w - 0.1)),
            r(y - g * 0.18, x - g * 0.24, g * 0.7, i(w)),
            r(y - g * 0.3, x - g * 0.4, g * 0.3, i(w + 0.12)));
        }
      } else if (h === 1) {
        ((t.fillStyle = i(0.22)), t.fillRect(Gn / 2 - 2, Yn * 0.88, 4, Yn * 0.12));
        const u = 6;
        for (let f = u - 1; f >= 0; f--) {
          const d = Yn * (0.02 + f * 0.13),
            p = Yn * (0.2 + f * 0.145),
            v = Gn * (0.1 + f * 0.075) * (1 + 0.05 * l);
          for (let y = 0; y < 2; y++) {
            ((t.fillStyle = i(y ? 0.8 - f * 0.04 : 0.4)), t.beginPath(), t.moveTo(Gn / 2, d));
            const x = y ? 0.55 : 1;
            for (let g = 1; g <= 8; g++) {
              const _ = g / 8;
              t.lineTo(Gn / 2 + v * x * _ + (n() - 0.5) * 5, d + (p - d) * _ + (g % 2 ? 4 : -2));
            }
            for (let g = 8; g >= 0; g--) {
              const _ = g / 8;
              t.lineTo(Gn / 2 - v * x * _ + (n() - 0.5) * 5, d + (p - d) * _ + (g % 2 ? 4 : -2));
            }
            (t.closePath(), t.fill());
          }
        }
      } else {
        ((t.strokeStyle = i(0.32)),
          (t.lineWidth = 5),
          (t.lineCap = 'round'),
          t.beginPath(),
          t.moveTo(Gn * 0.46, Yn),
          t.quadraticCurveTo(Gn * 0.46, Yn * 0.6, Gn * (0.56 + 0.03 * l), Yn * 0.33),
          t.stroke());
        const u = Gn * (0.56 + 0.03 * l),
          f = Yn * 0.33;
        for (let d = 0; d < 11; d++) {
          const p = (d / 11) * 6.2832 + l * 0.4,
            v = Gn * (0.38 + 0.1 * n()),
            y = u + Math.cos(p) * v,
            x = f + Math.sin(p) * v * 0.4 + v * 0.28 * Math.abs(Math.cos(p)),
            g = u + Math.cos(p) * v * 0.55,
            _ = f - v * 0.2 + Math.sin(p) * v * 0.15,
            w = 0.5 + 0.45 * n();
          for (let b = 0; b <= 14; b++) {
            const S = b / 14,
              E = 1 - S,
              A = E * E * u + 2 * E * S * g + S * S * y,
              D = E * E * f + 2 * E * S * _ + S * S * x,
              N = 2 * E * (g - u) + 2 * S * (y - g),
              R = 2 * E * (_ - f) + 2 * S * (x - _),
              C = Math.hypot(N, R) || 1;
            ((t.strokeStyle = i(w * (0.7 + 0.3 * S))), (t.lineWidth = 2.4 * (1 - S * 0.6) + 0.6));
            const F = 9 * Math.sin(Math.PI * Math.min(1, S * 1.15)) + 1;
            (t.beginPath(),
              t.moveTo(A, D),
              t.lineTo(A - (R / C) * F * 0.5 + (N / C) * 3, D + (N / C) * F * 0.5 + (R / C) * 3 + F * 0.3),
              t.stroke(),
              t.beginPath(),
              t.moveTo(A, D),
              t.lineTo(A + (R / C) * F * 0.5 + (N / C) * 3, D - (N / C) * F * 0.5 + (R / C) * 3 + F * 0.3),
              t.stroke());
          }
        }
      }
      t.restore();
    }
  const a = new THREE.CanvasTexture(s);
  return ((a.colorSpace = ''), (a.anisotropy = 4), (a.generateMipmaps = !0), (a.minFilter = 1008), a);
}
const sT = `
float h31(vec3 p){ p = fract(p * 0.3183099 + 0.1); p *= 17.0; return fract(p.x * p.y * p.z * (p.x + p.y + p.z)); }
float vn(vec3 x){ vec3 i = floor(x), f = fract(x); f = f * f * (3.0 - 2.0 * f);
  return mix(mix(mix(h31(i), h31(i + vec3(1,0,0)), f.x), mix(h31(i + vec3(0,1,0)), h31(i + vec3(1,1,0)), f.x), f.y),
             mix(mix(h31(i + vec3(0,0,1)), h31(i + vec3(1,0,1)), f.x), mix(h31(i + vec3(0,1,1)), h31(i + vec3(1,1,1)), f.x), f.y), f.z); }`,
  am = `
#include <common>
#include <logdepthbuf_pars_vertex>
#include <fog_pars_vertex>
attribute vec3 iPos; attribute vec4 iA; attribute vec4 iCol;
uniform float uTime; uniform vec2 uWind; uniform vec4 uLod; uniform vec3 uBiome;
uniform float uFade, uBorn;
varying vec3 vNW, vTint, vMV, vVC, vPL, vR, vUp, vTC; varying vec2 vQ, vUv; varying float vFade, vTrunk, vNearCover;
#ifndef IMPOSTOR
attribute vec4 aVC;
#endif
void main() {
  float h = iA.x, rad = iA.y, yaw = iA.z, ph = iPos.x * 0.21 + iPos.z * 0.17;
  float topple = iA.w < 0.0 ? 1.48 * smoothstep(0.0, 0.8, uTime + iA.w + 1.0) : 0.0;
  vec3 tip = vec3(sin(topple) * cos(yaw), cos(topple), sin(topple) * sin(yaw));
  vec4 center = modelMatrix * vec4(iPos + tip * (h * 0.5), 1.0);
  center.y -= dot(center.xz, center.xz) * ${rm};
  float d = length(center.xyz); // same coverage in both LODs and in shadow passes
  vNearCover = 1.0 - smoothstep(uLod.x, uLod.y, d);
#ifdef IMPOSTOR
  float fade = (1.0 - vNearCover) * (1.0 - smoothstep(uLod.z, uLod.w, d));
#else
  float fade = vNearCover;
#endif
  // Crossfade by shrinking the crown toward the tree base (degenerate at zero)
  // instead of dithering fragments away: the main colour pass keeps zero
  // discards, so early-Z stays valid on TBDR tilers.
  float grow = clamp(fade * uFade * uBorn, 0.0, 1.0);
  if (fade <= 0.01 || grow <= 0.01) { gl_Position = vec4(2.0, 2.0, 2.0, 1.0); return; }
#ifdef IMPOSTOR
  if (grow < 1.0) { // keep the shrinking billboard planted at the tree base
    vec4 base = modelMatrix * vec4(iPos, 1.0);
    base.y -= dot(base.xz, base.xz) * ${rm};
    center = mix(base, center, grow);
  }
#endif
  vec3 tint = iCol.rgb;
  float luminance = dot(tint, vec3(0.2126, 0.7152, 0.0722));
  vTint = pow(mix(vec3(luminance), tint, 0.69), vec3(2.2)) * uBiome;
  // Satellite photos put forest canopy at ~3 % reflectance (shadowed gaps baked in), which the
  // filmic tone curve crushes to black; mixed canopy is ~9 %. Lift only darker canopies, keeping hue.
  float tintLum = dot(vTint, vec3(0.2126, 0.7152, 0.0722));
  vTint *= clamp(0.09 / max(tintLum, 1e-4), 1.0, 2.5);
  // Branches lean with the weather and receive a slower shared gust. The
  // similar displacement on both LODs avoids a sideways pop at the switch.
  float gust = 0.62 + 0.38 * sin(uTime * 0.83 + ph * 0.12);
  vec2 sway = uWind * gust * 0.034 + vec2(sin(uTime * 1.7 + ph), cos(uTime * 1.3 + ph * 1.4)) * (0.004 + 0.008 * length(uWind));
  vec4 wpos, mvPosition;
#ifdef IMPOSTOR
  wpos = center;
  mvPosition = viewMatrix * wpos;
  vec3 tc = normalize(-mvPosition.xyz);
  vec3 U = mat3(viewMatrix) * tip;
  vec3 R = cross(U, tc); float rl = length(R);
  R = rl > 0.08 ? R / rl : vec3(1.0, 0.0, 0.0);
  vec3 Up = cross(tc, R);
  // At steep viewing angles use a rounded canopy footprint instead of a
  // full-height side silhouette stretched across the ground.
  float above = smoothstep(0.54, 0.92, abs(dot(U, tc)));
  float bend = pow(position.y * 0.5 + 0.5, 2.0);
  mvPosition.xyz += mat3(viewMatrix) * vec3(sway.x, 0.0, sway.y) * h * bend * grow;
  mvPosition.xyz += (R * (position.x * rad * 1.32) + Up * (position.y * mix(h * 0.54, rad * 1.12, above))) * grow;
  // Slice the 3x2 species/variant atlas packed into iCol.a (0..5/255).
  float tileIdx = floor(iCol.a * 255.0 + 0.5);
  float tileCol = mod(tileIdx, 3.0);
  float tileRow = 1.0 - floor(tileIdx / 3.0);
  vec2 cellUv = clamp(uv, 0.015, 0.985);
  vR = R; vUp = Up; vTC = tc; vQ = position.xy;
  vUv = vec2((tileCol + cellUv.x) / 3.0, (tileRow + cellUv.y) / 2.0);
#else
  vec3 p = position; p.xz *= rad; p.y *= h; p *= grow;
  float c = cos(yaw), s = sin(yaw), ct = cos(topple), st = sin(topple);
  p.xy = vec2(ct * p.x + st * p.y, ct * p.y - st * p.x);
  p.xz = vec2(c * p.x - s * p.z, s * p.x + c * p.z);
  vec3 n = normal; n.xy = vec2(ct * n.x + st * n.y, ct * n.y - st * n.x);
  n.xz = vec2(c * n.x - s * n.z, s * n.x + c * n.z);
  float sw = position.y * position.y;
  vVC = aVC.rgb; vTrunk = aVC.a; vPL = p * 0.9 + vec3(iPos.x * 0.13, 0.0, iPos.z * 0.13);
  p.xz += sway * sw * h;
  vNW = normalize(vec3(n.x, n.y - dot(n.xz, sway) * 2.0 * position.y, n.z));
  wpos = modelMatrix * vec4(iPos + p, 1.0);
  wpos.y -= dot(wpos.xz, wpos.xz) * ${rm};
  mvPosition = viewMatrix * wpos;
#endif
  vFade = fade; vMV = mvPosition.xyz;
  gl_Position = projectionMatrix * mvPosition;
  #include <logdepthbuf_vertex>
  #include <fog_vertex>
}`,
  lm = `
uniform vec3 uSun; uniform float uDay, uFade, uBorn; uniform sampler2D uAtlas;
varying vec3 vNW, vTint, vMV, vVC, vPL, vR, vUp, vTC; varying vec2 vQ, vUv; varying float vFade, vTrunk, vNearCover;
#include <common>
#include <logdepthbuf_pars_fragment>
#include <fog_pars_fragment>
${sT}
${sd}
${OCC_DECL}
#ifndef SHADOW_CASTER
${ATM_FRAG}
#endif
vec3 shade(vec3 Nv, vec3 V, vec3 tint, float ao) {
  mat3 iv = transpose(mat3(viewMatrix));
  float sh = worldShadow(iv * vMV, normalize(iv * Nv));
  vec3 S = normalize((viewMatrix * vec4(uSun, 0.0)).xyz), U = viewMatrix[1].xyz;
  float sunVis = smoothstep(0.0, 0.14, uSun.y), ndl = dot(Nv, S), up = dot(Nv, U);
  // Foliage light (trees.wgsl foliage_d, MIT): a soft wrap on the lit side; light through the leaf
  // on the far side, strongest looking toward the sun; sky from above and, under the canopy, light that came through
  // the leaves overhead (green, never black); light bounced up off the ground; a sky sheen at glancing angles.
  // Shadowed leaves still get some green light through the crown. Same sun/ambient scale as before (sk, 0.52).
  float sk = 0.62 * sunVis;
  float ref = 0.5 + sk * clamp((uSun.y + 0.5) / 1.5, 0.12, 1.0);
  float wrap = max(ndl * 0.6 + 0.4, 0.0);
  float vs = max(-dot(V, S), 0.0);
  float back = (0.22 + 0.78 * max(-ndl, 0.0)) * (0.18 + 1.5 * vs * vs * vs);
  vec3 arrive = mix(vec3(0.1, 0.16, 0.03) * ao, vec3(1.0), sh);
  vec3 sky = vec3(0.5 + 0.5 * up) + (0.5 - 0.5 * up) * 0.4 * vec3(0.8, 1.1, 0.45);
  vec3 bounce = vec3(0.09, 0.11, 0.05) * (sk * max(uSun.y, 0.0) * 0.8 + 0.52) * (0.5 - 0.5 * up);
  float f = 1.0 - abs(dot(Nv, V)), fres = f * f * f * f * f;
  float sheen = 0.52 * (0.012 + 0.25 * fres) * ao * max(0.3 + 0.7 * up, 0.0);
  vec3 lit = (sk * arrive * (wrap + back * vec3(1.15, 1.25, 0.4)) + (0.52 * sky + bounce) * ao) * (1.1 / ref);
  vec3 col = tint * clamp(lit, vec3(0.3), vec3(1.8)) + sheen / ref;
  return col * uDay * 1.22;
}
void main() {
#ifndef SHADOW_CASTER
  ${OCC_TEST}
#endif
#ifdef SHADOW_CASTER
  // shadow maps get a hard cut-off, not the dither the picture uses: a dither pattern that changes with every metre the camera moves is
  // exactly what shadow shimmer looks like
  if (vFade * uFade * uBorn < 0.5) discard;
#endif
  #include <logdepthbuf_fragment>
#ifdef SHADOW_CASTER
  #ifdef IMPOSTOR
    if (texture2D(uAtlas, vUv).a < 0.5) discard;
  #endif
  // The map stores depth only: keep the cutout, skip all foliage shading.
  gl_FragColor = vec4(0.0);
#else
  vec3 V = normalize(-vMV), col, flashBase;
#ifdef IMPOSTOR
  vec4 t = texture2D(uAtlas, vUv);
  // Mipmaps average gaps around the branches; a fixed 0.5 alpha
  // test discarded distant crowns long before their distance fade ended.
  float footprint = max(length(dFdx(vUv)), length(dFdy(vUv)));
  if (t.a < mix(0.40, 0.16, smoothstep(0.006, 0.045, footprint))) discard;
  vec2 q = vec2(vQ.x * 0.95, (vQ.y - 0.3) * 1.15);
  vec3 nl = normalize(vec3(q, 0.55 + 0.45 * sqrt(max(0.0, 1.0 - dot(q, q)))));
  vec3 Nv = nl.x * vR + nl.y * vUp + nl.z * vTC;
  flashBase = vTint * t.rgb * 1.12;
  col = shade(Nv, V, flashBase, 0.92 + 0.12 * vQ.y);
#else
  vec3 N = normalize(mat3(viewMatrix) * vNW);
  if (!gl_FrontFacing) N = -N;
  float fp = max(length(dFdx(vPL)), length(dFdy(vPL)));
  float clump = (vn(vPL * 1.7) - 0.5) * (1.0 - smoothstep(0.23, 0.63, fp));
  float leaf = fp < 0.25 ? (vn(vPL * 5.7) - 0.5) * (1.0 - smoothstep(0.07, 0.25, fp)) : 0.0;
  vec3 base = vTrunk > 0.5 ? vVC : vTint * vVC * (1.0 + 0.45 * clump + 0.32 * leaf);
  flashBase = base;
  col = shade(N, V, base, 1.0);
#endif
  // Use unlit foliage colour so nearby lightning remains visible at night.
  col += flashBase * flashIllumination(transpose(mat3(viewMatrix)) * vMV);
  gl_FragColor = vec4(col, 1.0);
  #include <tonemapping_fragment>
  gl_FragColor.rgb = atmWeatherHaze(gl_FragColor.rgb, transpose(mat3(viewMatrix)) * vMV);
  #include <colorspace_fragment>
  #include <fog_fragment>
#endif
}`;
class Trees {
  constructor(t, e, n, i) {
    ((this.scene = t),
      (this.biome = new THREE.Vector3(1, 1, 1)),
      (this.geo = e),
      (this.terrain = n),
      (this.db = i),
      (this.enabled = !0),
      (this.maxImg = YS),
      (this.radiusScale = 1),
      (this.altGrowth = 1),
      (this.shadowRadius = 2800),
      (this.impostorShadows = !0),
      (this.sitMs = $S),
      (this.wind = new THREE.Vector2()),
      (this.group = new THREE.Group()),
      t.add(this.group),
      (this.chunks = new Map()),
      (this.imgActive = 0),
      (this.vtActive = 0),
      (this.vtCache = new Map()),
      (this.template = null),
      (this.schedT = 0),
      (this.frame = 0), (this._frameNow = 0), (this._sitList = []),
      (this.radius = 2500),
      (this.jobId = 0),
      (this.jobs = []),
      (this.stats = {
        chunks: 0,
        ready: 0,
        instances: 0,
        drawCalls: 0,
        imgActive: 0,
        imgQueued: 0,
        decoding: 0,
        lastWorkerMs: 0,
        near: 0,
        far: 0,
      }),
      (this.uniforms = THREE.UniformsUtils.merge([
        THREE.UniformsLib.fog,
        {
          uTime: { value: 0 },
          uWind: { value: this.wind },
          uLod: { value: new THREE.Vector4(800, 1e3, 2e3, 2500) },
          uSun: { value: new THREE.Vector3(0, 1, 0) },
          uDay: { value: 1 },
          uBiome: { value: new THREE.Vector3(1, 1, 1) },
          uFade: { value: 1 },
          uBorn: { value: 1 },
          uAtlas: { value: null },
        },
      ])),
      (this.uniforms.uWind.value = this.wind), // UniformsUtils.merge clones vectors
      (this.uniforms.uAtlas.value = iT()),
      Object.assign(this.uniforms, SHADOW_UNIFORMS, OCC_UNIFORMS, ATMOS_UNIFORMS));
    const r = (u, f) => {
        const d = new THREE.ShaderMaterial({
          uniforms: this.uniforms,
          vertexShader: am,
          fragmentShader: lm,
          fog: !0,
          side: f,
          defines: { ...u, WORLD_SHADOWS: '' },
        });
        return ((d.name = 'trees'), d);
      },
      a = (u) =>
        new THREE.ShaderMaterial({
          uniforms: this.uniforms,
          vertexShader: am,
          fragmentShader: lm,
          side: u.side,
          defines: { ...u.defines, WORLD_SHADOWS: !1, SHADOW_CASTER: '' },
          colorWrite: !1,
        });
    ((this.nearMat = [r({}, 0), r({}, 0), r({}, 2)]),
      (this.impMat = r({ IMPOSTOR: 1 }, 2)),
      (this.casterOf = new Map([...this.nearMat, this.impMat].map((u) => [u, a(u)]))),
      (this.nearGeo = [tT(), eT(), nT()]),
      (this.tris = this.nearGeo.map((u) => u.index.count / 3)));
    const l = new THREE.BufferGeometry();
    (l.setAttribute('position', new THREE.Float32BufferAttribute([-1, -1, 0, 1, -1, 0, 1, 1, 0, -1, 1, 0], 3)),
      l.setAttribute('uv', new THREE.Float32BufferAttribute([0, 0, 1, 0, 1, 1, 0, 1], 2)),
      l.setIndex([0, 1, 2, 0, 2, 3]),
      (this.quad = l));
    // Optional scenery must not create workers during core flight startup.
    const count = Math.max(1, Math.min(3, (globalThis.navigator?.hardwareConcurrency || 2) - 1));
    this.workers = Array.from({ length: count }, () => ({ w: null, busy: null, failures: 0, retryAt: 0, deadline: 0 }));
  }
  _failDecode(job, delay = 20000) {
    if (!job || job.state === 'disposed') return;
    job.decodeFailures = (job.decodeFailures || 0) + 1;
    if (this._wanted && !this._wanted.has(job.key)) this._scheduleDirty = true;
    job.state = 'failed';
    job.retryAt = job.decodeFailures >= 3 ? Infinity : performance.now() + delay;
  }
  _failWorker(slot, error) {
    console.warn('trees worker unavailable', error?.message || error);
    const worker = slot.w;
    slot.w = null; // Invalidate callbacks before termination; never reuse a failed worker.
    if (worker) {
      worker.onmessage = worker.onerror = worker.onmessageerror = null;
      worker.terminate();
    }
    this._failDecode(slot.busy);
    slot.busy = null;
    slot.deadline = 0;
    slot.retryAt = ++slot.failures >= 3 ? Infinity : performance.now() + 20000;
  }
  shiftDeadlines(ms) {
    if (!ms || ms <= 0) return;
    for (const slot of this.workers) if (slot.busy && slot.deadline) slot.deadline += ms;
  }
  _checkWorkers() {
    const now = performance.now();
    for (const slot of this.workers)
      if (slot.busy && now >= slot.deadline) this._failWorker(slot, 'decode timeout');
  }
  _ensureWorkers() {
    if (!this.enabled) return false;
    this._checkWorkers();
    for (const slot of this.workers) {
      if (slot.w || performance.now() < slot.retryAt) continue;
      try {
        const worker = new Worker(new URL('./trees-worker.js', import.meta.url), { type: 'module' });
        slot.w = worker;
        worker.onmessage = (event) => {
          if (slot.w === worker) this._decoded(slot, event.data);
        };
        worker.onerror = worker.onmessageerror = (event) => {
          event.preventDefault?.();
          if (slot.w === worker) this._failWorker(slot, event);
        };
      } catch (error) { this._failWorker(slot, error); }
    }
    return this.workers.some((slot) => slot.w);
  }
  async _template() {
    return this.template
      ? this.template
      : (this.tplPromise ||
          (this.tplPromise = fetch(jS)
            .then((t) => t.json())
            .then((t) => (this.template = t.tiles[0]))
            .catch(() => ((this.tplPromise = null), null))),
        this.tplPromise);
  }
  _chunk(t, e, n, i) {
    const r = `${t}/${e}`;
    let a = this.chunks.get(r);
    if (!a) {
      const l = ty2lat(e, Un),
        h = ty2lat(e + 1, Un),
        u = tx2lon(t, Un),
        f = tx2lon(t + 1, Un);
      ((a = {
        key: r,
        x: t,
        y: e,
        lat0: h,
        lat1: l,
        lon0: u,
        lon1: f,
        clat: ty2lat(e + 0.5, Un),
        clon: tx2lon(t + 0.5, Un),
        state: 'new',
        meshes: [],
        dist: 0,
        retryAt: 0,
        wver: -1,
        wx: 0,
        wz: 0,
        count: 0,
      }),
        (a.cosT = Math.cos(a.clat * D2R)),
        (a.W = (f - u) * D2R * R_EARTH * a.cosT),
        (a.H = (l - h) * D2R * R_EARTH),
        (a.dist = this._dist(a, n, i)),
        this.chunks.set(r, a));
    }
    return a;
  }
  _dist(t, lat, lon) {
    const clampedLat = Math.min(t.lat1, Math.max(t.lat0, lat));
    const center = (t.lon0 + t.lon1) * 0.5;
    const dLon = ((center - lon + 540) % 360) - 180;
    const edgeLon = Math.max(0, Math.abs(dLon) - (t.lon1 - t.lon0) * 0.5);
    return Math.hypot(clampedLat - lat, edgeLon * Math.cos(lat * D2R)) * D2R * R_EARTH;
  }
  _scheduleChunks(lat, lon, radius) {
    const latSpan = radius / (R_EARTH * D2R), lonSpan = latSpan / Math.max(0.05, Math.cos(lat * D2R));
    const n = 1 << Un, minX = Math.floor(lon2tx(lon - lonSpan, Un)), maxX = Math.floor(lon2tx(lon + lonSpan, Un));
    const minY = Math.max(0, Math.floor(lat2ty(Math.min(85, lat + latSpan), Un)));
    const maxY = Math.min(n - 1, Math.floor(lat2ty(Math.max(-85, lat - latSpan), Un)));
    const scale = Math.cos(lat * D2R), candidates = [];
    const xs = Array.from({ length: maxX - minX + 1 }, (_, i) => {
      const x = minX + i;
      const dx = Math.max(0, tx2lon(x, Un) - lon, lon - tx2lon(x + 1, Un)) * scale;
      const cx = (tx2lon(x + 0.5, Un) - lon) * scale;
      return [((x % n) + n) % n, dx, cx];
    });
    for (let y = minY; y <= maxY; y++) {
      const dy = Math.max(0, ty2lat(y + 1, Un) - lat, lat - ty2lat(y, Un));
      const cy = ty2lat(y + 0.5, Un) - lat;
      for (const [x, dx, cx] of xs) {
        const dist = Math.hypot(dx, dy) * D2R * R_EARTH;
        if (dist < radius) {
          const sector = Math.floor((Math.atan2(cy, cx) + Math.PI) * 4 / Math.PI) % 8;
          candidates.push({ x, y, dist, sector });
        }
      }
    }
    candidates.sort((a, b) => a.dist - b.dist);
    // Pick the closest area before applying the cap. Row order used to load
    // most of the budget north of the plane, often missing the chunk below it.
    const near = candidates.slice(0, sm + 4);
    // Spend the remaining bounded cache on lightweight distant billboard
    // chunks distributed in two rings and eight directions. Picking only the
    // closest distant tiles made the advertised range unreachable.
    const chosen = [...near], used = new Set(near);
    for (const fraction of [0.62, 0.9]) for (let sector = 0; sector < 8; sector++) {
      let best = null, score = Infinity;
      for (const c of candidates) {
        if (used.has(c) || c.dist <= 2500 || c.sector !== sector) continue;
        const delta = Math.abs(c.dist - radius * fraction);
        if (delta < score) { best = c; score = delta; }
      }
      if (best) { chosen.push(best); used.add(best); }
    }
    const wanted = new Set(chosen.map(({ x, y }) => `${x}/${y}`));
    this._wanted = wanted;
    for (const t of this.chunks.values()) {
      t.dist = this._dist(t, lat, lon);
      if (!wanted.has(t.key) && t.state !== 'decoding') this._drop(t);
    }
    for (let i = 0; i < chosen.length && this.chunks.size < sm + 20; i++) {
      const { x, y } = chosen[i];
      if (!this.chunks.has(`${x}/${y}`)) this._chunk(x, y, lat, lon);
    }
  }
  _needsSchedule(lat, lon, radius) {
    const p = this._lastSchedule;
    if (!p || this._scheduleDirty || Math.abs(radius - p.radius) >= 100) return true;
    const dlon = ((lon - p.lon + 540) % 360) - 180;
    return Math.hypot(lat - p.lat, dlon * Math.cos(lat * D2R)) * D2R * R_EARTH >= 120;
  }
  _drop(t) {
    if (
      (t.abort && (t.abort.abort(), (t.abort = null)),
      t.imgBusy && (this.imgActive -= t.imgBusy),
      (t.imgBusy = 0),
      t.imgs)
    )
      for (const e of t.imgs) e && e.close && e.close();
    (this._free(t), (t.state = 'disposed'), (t.imgs = null), (t.vt = null), this.chunks.delete(t.key));
  }
  _free(t) {
    for (const mesh of t.meshes) {
      this.group.remove(mesh);
      const geometry = mesh.geometry;
      // The species templates own these static buffers. Don't delete a buffer
      // still bound by other forest batches when one chunk goes out of range.
      geometry.setIndex(null);
      for (const name in geometry.attributes) {
        if (!geometry.attributes[name].isInstancedBufferAttribute) geometry.deleteAttribute(name);
      }
      geometry.dispose();
    }
    ((t.meshes = []), (t.count = 0), (t.treeData = null));
    t.pendingBatches = null;
    t.buildNear = null;
  }
  clear() {
    for (const slot of this.workers) {
      if (!slot.busy) continue;
      const worker = slot.w;
      slot.w = null;
      slot.busy = null;
      slot.deadline = 0;
      worker.onmessage = worker.onerror = worker.onmessageerror = null;
      worker.terminate();
    }
    for (const t of [...this.chunks.values()]) this._drop(t);
    this.jobs.length = 0;
    this._lastSchedule = null; this._wanted = null; this._scheduleDirty = false;
  }
  _vector(t, e) {
    const n = `${t}/${e}`;
    let i = this.vtCache.get(n);
    if (
      !i &&
      ((i = { key: n, buf: void 0, p: null, used: performance.now() }),
      this.vtCache.set(n, i),
      this.vtActive++,
      (i.p = this._template()
        .then(async (r) => {
          if (!r) throw new Error('no tilejson');
          const a = await fetch(r.replace('{z}', KS).replace('{x}', t).replace('{y}', e), { signal: AbortSignal.timeout(12000) });
          if (a.status === 404 || a.status === 204) return null;
          if (!a.ok) throw new Error(`HTTP ${a.status}`);
          return a.arrayBuffer();
        })
        .then(
          (r) => {
            ((i.buf = r), this.vtActive--);
          },
          () => {
            (this.vtActive--, this.vtCache.delete(n), (i.failed = !0));
          },
        )),
      this.vtCache.size > 12)
    ) {
      for (const [r, a] of this.vtCache)
        if (a.buf !== void 0 && performance.now() - a.used > 2e4 && (this.vtCache.delete(r), this.vtCache.size <= 8))
          break;
    }
    return ((i.used = performance.now()), i);
  }
  _pumpImages() {
    const t = [...this.chunks.values()]
        .filter((n) => n.state === 'loading' && n.todo.length)
        .sort((n, i) => n.dist - i.dist),
      e = this.terrain.stats.imgWait > 30 ? 3 : this.maxImg; // terrain imagery has priority, but trees must not starve behind it
    for (const n of t) {
      for (; this.imgActive < e && n.todo.length;) {
        const i = n.todo.shift(),
          r = n.x * 2 + (i & 1),
          a = n.y * 2 + (i >> 1),
          sig = n.abort.signal;
        (this.imgActive++,
          (n.imgBusy = (n.imgBusy || 0) + 1),
          fetch(ZS(r, a), { signal: sig })
            .then((l) => (l.ok ? l.blob() : null))
            .then((l) => (l && l.size !== 2521 ? createImageBitmap(l) : null))
            .catch(() => null)
            .then((l) => {
              if (n.state !== 'loading' || !n.abort || n.abort.signal !== sig) {
                l && l.close();
                return;
              }
              (this.imgActive--, n.imgBusy--, (n.imgs[i] = l), n.pending--);
            }));
      }
      if (this.imgActive >= e) break;
    }
    for (const n of this.chunks.values()) {
      if (n.state !== 'loading') continue;
      const i = n.vtEntry, now = performance.now();
      if (i.failed || now - n.fetchAt > 20000 && i.buf === undefined) {
        n.abort.abort(); this.imgActive -= n.imgBusy || 0; n.imgBusy = 0;
        for (const bmp of n.imgs) bmp?.close();
        n.state = 'failed'; n.retryAt = now + 15000; n.imgs = null;
        continue;
      }
      if (i.buf === undefined) continue;
      n.vectorAt ||= now;
      if (n.pending > 0 && now - n.vectorAt < (i.buf ? 1200 : 6000)) continue;
      n.abort.abort(); this.imgActive -= n.imgBusy || 0; n.imgBusy = 0;
      n.state = 'queued'; n.abort = null; this.jobs.push(n);
    }
  }
  _pump() {
    if (!this._ensureWorkers()) return;
    for (const t of [...this.chunks.values()].sort((e, n) => e.dist - n.dist))
      (t.state === 'failed' && performance.now() > t.retryAt && (t.state = 'new'),
        !(t.state !== 'new' || t.dist > this.radius) &&
          ((this.vtActive >= JS && !this.vtCache.has(`${t.x >> 1}/${t.y >> 1}`)) ||
            ((t.state = 'loading'),
            (t.abort = new AbortController()),
            (t.fetchAt = performance.now()), (t.vectorAt = 0),
            (t.imgs = new Array(4).fill(null)),
            (t.pending = t.dist > 3000 ? 0 : 4),
            (t.todo = t.pending ? [0, 1, 2, 3] : []),
            (t.vtEntry = this._vector(t.x >> 1, t.y >> 1)))));
    if ((this._pumpImages(), !(!this.jobs.length || !this.db.ready)))
      for (const t of this.workers) {
        if (!t.w || t.busy) continue;
        if (((this.jobs = this.jobs.filter((l) => l.state === 'queued')), !this.jobs.length)) break;
        this.jobs.sort((l, h) => l.dist - h.dist);
        const e = this.jobs.shift();
        ((e.state = 'decoding'), (t.busy = e));
        const n = e.imgs;
        e.imgs = null;
        const i = e.vtEntry.buf ? e.vtEntry.buf.slice(0) : null,
          r = [];
        for (const { a: l } of this.db.near(e.clat, e.clon, 6))
          for (const h of l.runways)
            r.push([
              (h.lon - e.clon) * D2R * R_EARTH * e.cosT,
              (h.lat - e.clat) * D2R * R_EARTH,
              h.sinH,
              h.cosH,
              h.len / 2 + 60,
              h.width / 2 + 40,
            ]);
        const a = n.filter(Boolean);
        i && a.push(i);
        t.id = ++this.jobId;
        t.deadline = performance.now() + 30e3;
        try {
          t.w.postMessage(
            {
              id: t.id,
              x15: e.x,
              y15: e.y,
              sx: e.x & 1,
              sy: e.y & 1,
              W: e.W,
              H: e.H,
              lat: e.clat,
              lon: e.clon,
              date: new Date(),
              elev: this.terrain.heightAt(e.clat, e.clon) ?? 0,
              vt: i,
              imgs: a.length - (i ? 1 : 0) ? n : null,
              runways: r,
              cap: e.dist > 2600 ? 460 : QS,
            },
            a,
          );
        } catch (error) {
          // A failed structured clone may leave the image bitmaps with us.
          for (const bitmap of n) bitmap?.close?.();
          this._failWorker(t, error);
        }
      }
  }
  _decoded(t, e) {
    if (!e || e.id !== t.id || !t.busy) return;
    const n = t.busy;
    t.busy = null;
    t.deadline = 0;
    t.failures = 0;
    this.stats.lastWorkerMs = e.ms || 0;
    if (n.state !== 'decoding') return;
    // A worker can finish after its tile left the bounded selection. Release it
    // now, then reschedule so it cannot occupy a slot indefinitely while idle.
    if (this._wanted && !this._wanted.has(n.key)) {
      this._drop(n); this._scheduleDirty = true; return;
    }
    if (e.error) {
      console.warn('trees decode', e.error);
      this._failDecode(n, 30e3);
      return;
    }
    if (
      ((n.state = 'ready'),
      (n.sited = !1),
      (n.fine = !1),
      (n.gridI = -1),
      (n.photo = e.photo),
      (n.ms = e.ms),
      (n.prof = e.prof),
      !e.count)
    )
      return;
    const i = e.count;
    n.broken = null; n.collisionGrid = null;
    const packed = partitionTrees(e);
    n.count = i; n.iPos = packed.xyz; n.iA = packed.traits; n.iC = packed.colors;
    const r = (l, h, u, f, d) => {
      const p = new THREE.InstancedBufferGeometry();
      const template = d ? this.quad : l;
      p.setIndex(template.index);
      for (const name in template.attributes) p.setAttribute(name, template.attributes[name]);
      (p.setAttribute('iPos', new THREE.InstancedBufferAttribute(n.iPos.subarray(u * 3, f * 3), 3)),
        p.setAttribute('iA', new THREE.InstancedBufferAttribute(n.iA.subarray(u * 4, f * 4), 4)),
        p.setAttribute('iCol', new THREE.InstancedBufferAttribute(n.iC.subarray(u * 4, f * 4), 4, !0)),
        (p.instanceCount = f - u));
      const v = new THREE.Mesh(p, h);
      return (
        (v.visible = !1),
        (v.frustumCulled = !0),
        (v.castShadow = !1),
        (v.receiveShadow = !1),
        (v.userData.imp = !!d),
        (v.userData.born = performance.now()),
        // a tile's trees grow in over ~470 ms (vertex shrink toward the base); uses frame-cached clock (zero per-draw syscalls)
        (v.onBeforeRender = (r, sc, cam, g, mat) => {
          const u = mat.uniforms && mat.uniforms.uBorn;
          if (!u) return;
          if (v.userData.bornDone) { if (u.value !== 1) { u.value = 1; mat.uniformsNeedUpdate = true; } return; }
          const t = Math.min(1, ((this._frameNow || performance.now()) - v.userData.born) / 470);
          if (t >= 1) { v.userData.bornDone = true; if (u.value !== 1) { u.value = 1; mat.uniformsNeedUpdate = true; } return; }
          const f = t * t * (3 - 2 * t); if (u.value !== f) { u.value = f; mat.uniformsNeedUpdate = true; }
        }),
        (v.userData.casterMat = this.casterOf.get(h)),
        v.layers.enable(SHADOW_LAYER),
        d && this.group.add(v), // near batches attach only while close enough to draw
        n.meshes.push(v),
        v
      );
    };
    r(null, this.impMat, 0, i, !0);
    // Distant chunks need only their billboard; defer near geometry and GPU
    // buffers until a batch actually approaches the near-LOD range.
    n.pendingBatches = packed.batches;
    n.buildNear = (batch) => {
      const { species, start, end } = batch;
      const mesh = r(this.nearGeo[species], this.nearMat[species], start, end, false);
      mesh.userData.batch = batch;
      mesh.userData.tris = (end - start) * this.tris[species];
      this._boundTreeMesh(n, mesh);
      return mesh;
    };
  }
  hitBetween(from, to, points, quat, pad, fromQuat = quat) {
    if (!this.enabled || from.distanceToSquared(to) > 250 ** 2) return null;
    const minX = Math.min(from.x, to.x), maxX = Math.max(from.x, to.x);
    const minZ = Math.min(from.z, to.z), maxZ = Math.max(from.z, to.z);
    const geo = this.geo, a = this.hitA ??= new THREE.Vector3(), b = this.hitB ??= new THREE.Vector3();
    let hit = null;
    for (const t of this.chunks.values()) {
      if (!t.sited || !t.iPos || !t.count) continue;
      if (t.wver !== geo.version) {
        const p = geo.toXZ(t.clat, t.clon); t.wx = p.x; t.wz = p.z; t.wver = geo.version;
      }
      const sx = geo.cos0 / t.cosT, hw = t.W * sx * 0.5 + 55, hz = t.H * 0.5 + 55;
      if (t.wx + hw < minX || t.wx - hw > maxX || t.wz + hz < minZ || t.wz - hz > maxZ) continue;
      if (!t.collisionGrid) {
        t.collisionGrid = new Map();
        for (let i = 0; i < t.count; i++) {
          const gx = Math.floor(t.iPos[i * 3] / COLLISION_CELL), gz = Math.floor(t.iPos[i * 3 + 2] / COLLISION_CELL);
          const key = gx * 65536 + gz;
          if (!t.collisionGrid.has(key)) t.collisionGrid.set(key, []);
          t.collisionGrid.get(key).push(i);
        }
      }
      for (const point of points) {
        a.copy(point).applyQuaternion(fromQuat).add(from);
        b.copy(point).applyQuaternion(quat).add(to);
        if (Math.min(a.y, b.y) > t.maxTreeY) continue;
        const k = 9 + pad, x0 = Math.floor(((Math.min(a.x, b.x) - t.wx) / sx - k) / COLLISION_CELL);
        const x1 = Math.floor(((Math.max(a.x, b.x) - t.wx) / sx + k) / COLLISION_CELL);
        const z0 = Math.floor((Math.min(a.z, b.z) - t.wz - k) / COLLISION_CELL);
        const z1 = Math.floor((Math.max(a.z, b.z) - t.wz + k) / COLLISION_CELL);
        for (let gx = x0; gx <= x1; gx++) for (let gz = z0; gz <= z1; gz++) {
          const indices = t.collisionGrid.get(gx * 65536 + gz);
          if (!indices) continue;
          for (const i of indices) {
            if (t.broken?.has(i)) continue;
            const x = t.wx + t.iPos[3 * i] * sx, y = t.iPos[3 * i + 1], z = t.wz + t.iPos[3 * i + 2];
            const h = t.iA[4 * i], w = t.iA[4 * i + 1];
            const trunk = sweepTree(a, b, x, y, z, h * 0.90, pad + Math.max(0.15, w * 0.085));
            const crown = sweepTree(a, b, x, y + h * 0.36, z, h * 0.58, pad + w * 0.46);
            const at = trunk ?? crown;
            if (at !== null && (!hit || at < hit.at)) {
              const nx = a.x + (b.x - a.x) * at - x, nz = a.z + (b.z - a.z) * at - z;
              const horizontal = Math.hypot(nx, nz);
              hit = { chunk: t, i, at, trunk: trunk !== null, side: Math.sign(point.z),
                pos: { x, y: y + h * (trunk !== null ? 0.45 : 0.68), z }, height: h, radius: w,
                normal: horizontal > 0.001 ? { x: nx / horizontal, y: 0, z: nz / horizontal } : { x: 0, y: 1, z: 0 },
                normalTravel: horizontal > 0.001 ? Math.abs((b.x - a.x) * nx + (b.z - a.z) * nz) / horizontal : null };
            }
          }
        }
      }
    }
    return hit;
  }
  hitAllBetween(from, to, points, quat, pad, fromQuat = quat) {
    if (!this.enabled || from.distanceToSquared(to) > 250 ** 2) return [];
    const minX = Math.min(from.x, to.x), maxX = Math.max(from.x, to.x);
    const minZ = Math.min(from.z, to.z), maxZ = Math.max(from.z, to.z);
    const geo = this.geo, a = this.hitA ??= new THREE.Vector3(), b = this.hitB ??= new THREE.Vector3();
    const hits = [], seen = new Set();
    for (const t of this.chunks.values()) {
      if (!t.sited || !t.iPos || !t.count) continue;
      if (t.wver !== geo.version) {
        const p = geo.toXZ(t.clat, t.clon); t.wx = p.x; t.wz = p.z; t.wver = geo.version;
      }
      const sx = geo.cos0 / t.cosT, hw = t.W * sx * 0.5 + 65, hz = t.H * 0.5 + 65;
      if (t.wx + hw < minX || t.wx - hw > maxX || t.wz + hz < minZ || t.wz - hz > maxZ) continue;
      if (!t.collisionGrid) {
        t.collisionGrid = new Map();
        for (let i = 0; i < t.count; i++) {
          const gx = Math.floor(t.iPos[i * 3] / COLLISION_CELL), gz = Math.floor(t.iPos[i * 3 + 2] / COLLISION_CELL);
          const key = gx * 65536 + gz;
          if (!t.collisionGrid.has(key)) t.collisionGrid.set(key, []);
          t.collisionGrid.get(key).push(i);
        }
      }
      for (const point of points) {
        a.copy(point).applyQuaternion(fromQuat).add(from);
        b.copy(point).applyQuaternion(quat).add(to);
        if (Math.min(a.y, b.y) > t.maxTreeY) continue;
        const k = 10 + pad, x0 = Math.floor(((Math.min(a.x, b.x) - t.wx) / sx - k) / COLLISION_CELL);
        const x1 = Math.floor(((Math.max(a.x, b.x) - t.wx) / sx + k) / COLLISION_CELL);
        const z0 = Math.floor((Math.min(a.z, b.z) - t.wz - k) / COLLISION_CELL);
        const z1 = Math.floor((Math.max(a.z, b.z) - t.wz + k) / COLLISION_CELL);
        for (let gx = x0; gx <= x1; gx++) for (let gz = z0; gz <= z1; gz++) {
          const indices = t.collisionGrid.get(gx * 65536 + gz);
          if (!indices) continue;
          for (const i of indices) {
            if (t.broken?.has(i)) continue;
            const uid = `${t.key}:${i}`;
            if (seen.has(uid)) continue;
            const x = t.wx + t.iPos[3 * i] * sx, y = t.iPos[3 * i + 1], z = t.wz + t.iPos[3 * i + 2];
            const h = t.iA[4 * i], w = t.iA[4 * i + 1];
            const trunk = sweepTree(a, b, x, y, z, h * 0.92, pad + Math.max(0.28, w * 0.14));
            const crown = sweepTree(a, b, x, y + h * 0.30, z, h * 0.68, pad + w * 0.56);
            const at = trunk ?? crown;
            if (at !== null) {
              seen.add(uid);
              const nx = a.x + (b.x - a.x) * at - x, nz = a.z + (b.z - a.z) * at - z;
              const horizontal = Math.hypot(nx, nz);
              hits.push({ chunk: t, i, at, trunk: trunk !== null, side: Math.sign(point.z),
                point: { x: point.x, y: point.y, z: point.z },
                part: Math.abs(point.z) > 2.2 ? (point.z < 0 ? 'left-wing' : 'right-wing') : point.x > 1.5 ? 'nose' : point.x < -1.5 ? 'tail' : 'fuselage',
                pos: { x, y: y + h * (trunk !== null ? 0.45 : 0.68), z }, height: h, radius: w,
                normal: horizontal > 0.001 ? { x: nx / horizontal, y: 0, z: nz / horizontal } : { x: 0, y: 1, z: 0 },
                normalTravel: horizontal > 0.001 ? Math.abs((b.x - a.x) * nx + (b.z - a.z) * nz) / horizontal : null });
            }
          }
        }
      }
    }
    hits.sort((u, v) => u.at - v.at);
    return hits;
  }
  breakTree({ chunk: t, i }, heading) {
    (t.broken ??= new Set()).add(i);
    t.iA[i * 4 + 2] = heading;
    t.iA[i * 4 + 3] = -(performance.now() / 1000 + 1);
    for (const m of t.meshes) m.geometry.attributes.iA.needsUpdate = true;
  }
  _sample(t, e) {
    const n = this.terrain;
    if (t.gridI < 0) {
      if (n.heightAt(t.clat, t.clon) === null) return !1;
      ((t.grid = new Float32Array(Mn * Mn).fill(NaN)),
        (t.gridI = 0),
        (t.fineAtStart = n.heightReady(t.clat, t.clon)),
        (t.gLat = Array.from({ length: Mn }, (i, r) => ty2lat(t.y + r / (Mn - 1), Un))),
        (t.gLon = Array.from({ length: Mn }, (i, r) => tx2lon(t.x + r / (Mn - 1), Un))));
    }
    for (; t.gridI < Mn * Mn;) {
      const i = (t.gridI / Mn) | 0,
        r = t.gridI % Mn,
        a = n.heightAt(t.gLat[i], t.gLon[r]);
      if (((t.grid[t.gridI++] = a === null ? NaN : a), (t.gridI & 7) === 0 && performance.now() > e))
        return t.gridI >= Mn * Mn;
    }
    return !0;
  }
  _boundTreeMesh(t, mesh) {
    const b = mesh.userData.batch, i = t.minTreeBase, r = t.maxTreeBase;
    mesh.geometry.boundingSphere = new THREE.Sphere(new THREE.Vector3(b?.x ?? 0, (i + r) / 2 + 12, b?.z ?? 0),
      (b ? Math.hypot(b.hx, b.hz) : Math.hypot(t.W, t.H) / 2) + (r - i) / 2 + 40);
  }
  _applyHeights(t) {
    const e = t.grid,
      n = e.find((f) => !Number.isNaN(f)) ?? 0;
    for (let f = 0; f < e.length; f++) Number.isNaN(e[f]) && (e[f] = n);
    let i = 1e9,
      r = -1e9;
    for (const f of e) (f < i && (i = f), f > r && (r = f));
    const a = t.iPos,
      l = t.W,
      h = t.H;
    for (let f = 0; f < t.count; f++) {
      const d = Math.min(1, Math.max(0, a[f * 3] / l + 0.5)) * (Mn - 1),
        p = Math.min(1, Math.max(0, 0.5 + a[f * 3 + 2] / h)) * (Mn - 1),
        v = Math.min(Mn - 2, d | 0),
        y = Math.min(Mn - 2, p | 0),
        x = d - v,
        g = p - y,
        _ = y * Mn + v;
      a[f * 3 + 1] = (e[_] * (1 - x) + e[_ + 1] * x) * (1 - g) + (e[_ + Mn] * (1 - x) + e[_ + Mn + 1] * x) * g - 0.3;
    }
    t.maxTreeY = r + 44;
    t.minTreeBase = i; t.maxTreeBase = r;
    for (const f of t.meshes) {
      if (!t.sited) f.userData.born = performance.now();
      f.geometry.attributes.iPos.needsUpdate = true;
      this._boundTreeMesh(t, f);
    }
    ((t.sited = !0), (t.fine = t.fineAtStart), (t.gridI = -1));
  }
  update(t, e, n, i, r) {
    this._checkWorkers(); // Also release timed-out ownership while disabled or above the scenery ceiling.
    if (!this.enabled) {
      (this.chunks.size && this.clear(), (this.group.visible = !1));
      return;
    }
    this.frame++;
    const a = performance.now(),
      l = this.geo,
      h = this.uniforms,
      u = i > Kh[1];
    this.group.visible = !u;
    const f = (this.radius = Math.min(9200, 5600 + Math.max(0, i) * 2.0 * this.altGrowth) * this.radiusScale),
      d = 420 + Math.min(300, Math.max(0, i) * 0.32), nearEnd = d * 1.45;
    if (
      ((h.uTime.value = a / 1e3),
      h.uBiome.value.copy(this.biome || h.uBiome.value),
      h.uLod.value.set(d, nearEnd, f * 0.72, f),
      (h.uFade.value = 1 - O0(Kh[0], Kh[1], i)),
      r && (h.uSun.value.copy(r.sunDir), (h.uDay.value = r.daylight)),
      !u && a - this.schedT > 120)
    ) {
      this.schedT = a;
      if (this._needsSchedule(e, n, f)) {
        this._scheduleChunks(e, n, f);
        this._lastSchedule = { lat: e, lon: n, radius: f };
        this._scheduleDirty = false;
      }
      this._pump();
    }
    if (u) return;
    this._frameNow = a;
    const p = performance.now() + this.sitMs, v = this._sitList;
    v.length = 0;
    for (const A of this.chunks.values()) {
      if (A.meshes.length && (!A.sited || (!A.fine && a - (A.refitT || 0) > 1500 && this.terrain.heightReady(A.clat, A.clon)) || A.gridI >= 0)) v.push(A);
    }
    if (v.length > 1) v.sort((A, D) => A.sited - D.sited || A.dist - D.dist);
    for (let k = 0; k < v.length; k++) {
      if (performance.now() > p) break;
      const A = v[k];
      (A.sited && A.gridI < 0 && (A.refitT = a), this._sample(A, p) && this._applyHeights(A));
    }
    v.length = 0;
    const y = this.stats,
      x = d,
      g = Math.max(0, i - 30);
    let _ = 0,
      w = 0,
      b = 0,
      S = 0,
      E = 0,
      newNear = 0;
    for (const A of this.chunks.values()) {
      if (!A.meshes.length) continue;
      if (A.wver !== l.version) {
        const K = l.toXZ(A.clat, A.clon);
        ((A.wx = K.x), (A.wz = K.z), (A.wver = l.version));
      }
      const D = l.cos0 / A.cosT,
        N = A.wx - t.x,
        R = A.wz - t.z,
        C = (A.W / 2) * D,
        F = A.H / 2,
        k = Math.max(0, Math.abs(N) - C),
        J = Math.max(0, Math.abs(R) - F),
        q = Math.hypot(k, J, g),
        tt = Math.hypot(Math.abs(N) + C, Math.abs(R) + F, g);
      ((_ += A.count), w++);
      if (A.sited && q < nearEnd && newNear < 4 && A.pendingBatches?.length) {
        for (let j = 0; j < A.pendingBatches.length && newNear < 4;) {
          const cell = A.pendingBatches[j];
          const dist = Math.hypot(Math.max(0, Math.abs(N + cell.x * D) - cell.hx * D),
            Math.max(0, Math.abs(R + cell.z) - cell.hz), g);
          if (dist >= nearEnd) { j++; continue; }
          A.pendingBatches.splice(j, 1);
          const mesh = A.buildNear(cell);
          mesh.userData.activated = true; mesh.userData.born = a;
          newNear++;
        }
      }
      for (const K of A.meshes) {
        const cell = K.userData.batch;
        const near = !K.userData.imp && q < nearEnd && (!cell ||
          Math.hypot(Math.max(0, Math.abs(N + cell.x * D) - cell.hx * D), Math.max(0, Math.abs(R + cell.z) - cell.hz), g) < nearEnd);
        let ct = A.sited && q < f && (K.userData.imp ? tt > x : near);
        // Share the four-batch upload budget across all chunks this frame.
        if (ct && cell && !K.userData.activated) {
          if (newNear >= 4) ct = false;
          else { newNear++; K.userData.activated = true; K.userData.born = a; K.userData.bornDone = false; }
        }
        K.visible = ct;
        if (cell && ct !== !!K.parent) { if (ct) this.group.add(K); else K.removeFromParent(); }
        if (ct) {
          K.position.set(N, -t.y, R); K.scale.set(D, 1, 1);
          if (q < this.shadowRadius && (this.impostorShadows || !K.userData.imp)) K.layers.enable(SHADOW_LAYER); else K.layers.disable(SHADOW_LAYER);
          b++; if (K.userData.imp) E += A.count; else S += K.userData.tris || 0;
        }
      }
    }
    ((y.chunks = this.chunks.size),
      (y.ready = w),
      (y.instances = _),
      (y.drawCalls = b),
      (y.near = S),
      (y.far = E),
      (y.imgActive = this.imgActive),
      (y.imgQueued = (() => { let qn = 0; for (const D of this.chunks.values()) if (D.state === 'loading') qn += D.todo.length; return qn; })()),
      (y.decoding = (() => { let dn = 0; for (let wi = 0; wi < this.workers.length; wi++) if (this.workers[wi].busy) dn++; return dn; })()));
  }
}

export { Trees };
