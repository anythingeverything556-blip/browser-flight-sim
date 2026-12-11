// Building forms ported (MIT, (c) 2026 Rolandjg): building kind from
// footprint/height/neighbourhood, real roof forms over any footprint (gable, hip, mansard, shed, multi-bay),
// eaves, parapets, cornices, rooftop plant, chimneys, dormers, solar, awnings, balconies, tower setbacks.
// Pure geometry: emits triangles through the worker's mesh builder (`c.tri`); positions are (east, north, up).

export const R_FLAT = 0, R_GABLE = 1, R_HIP = 2, R_SHED = 3, R_MANSARD = 4, R_MULTI = 5;
export const K_SHED = 0, K_HOUSE = 1, K_ROW = 2, K_MID = 3, K_TOWER = 4, K_IND = 5, K_RETAIL = 6, K_PART = 7;
export const MAT_PLAIN = 9; // shader: vertex colour as is (no satellite tint, no roof pattern)

// Region -> pitched-roof chance and pitch rule, keyed by Earthwing's building-region names.
const FFREG = { alpine: 'neur', nordic: 'neur', nweu: 'neur', med: 'med', na: 'nam', desert: 'mena', eastasia: 'easia', tropic: 'sea', latam: 'lat', south: 'sasia' };
const PITCHED = { nam: 0.92, lat: 0.4, neur: 0.97, med: 0.8, mena: 0.08, sasia: 0.22, easia: 0.7, sea: 0.7, africa: 0.55 };
export const ffRegion = (r) => FFREG[r] || 'nam';

const clamp = (x, a, b) => (x < a ? a : x > b ? b : x);
const mixc = (a, b, t) => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
const pick = (arr, h) => arr[Math.min(arr.length - 1, Math.floor(h * arr.length))];
// sRGB 0-255 (palettes) to the worker's 0-1 authored colours
const c255 = (c) => [c[0] / 255, c[1] / 255, c[2] / 255];

// ---------------------------------------------------------------- roof forms
export function roofHraw(r, u, v, hl, hw) {
  switch (r.t) {
    case R_GABLE: return v >= r.b ? (r.a * (hw - v)) / (hw - r.b) : (r.a * (hw + v)) / (hw + r.b);
    case R_HIP: return r.a * Math.min(hw - Math.abs(v), hl - Math.abs(u));
    case R_SHED: return r.a * (v + hw);
    case R_MANSARD: return Math.min(r.a * Math.min(hw - Math.abs(v), hl - Math.abs(u)), r.b);
    case R_MULTI: { const t = ((((v + hw) / (2 * hw)) * r.a) % 1 + 1) % 1; return r.b * (1 - Math.abs(2 * t - 1)); }
    default: return 0;
  }
}
export const roofH = (r, u, v, hl, hw) => Math.max(0, roofHraw(r, u, v, hl, hw));
export function roofMax(r, hl, hw) {
  switch (r.t) {
    case R_GABLE: case R_MULTI: return r.t === R_GABLE ? r.a : r.b;
    case R_HIP: return r.a * Math.min(hw, hl);
    case R_SHED: return r.a * 2 * hw;
    case R_MANSARD: return r.b;
    default: return 0;
  }
}
// Fold lines a*u + b*v = c
export function roofCreases(r, hl, hw) {
  const d = hl - hw;
  switch (r.t) {
    case R_GABLE: return [[0, 1, r.b]];
    case R_HIP: return [[0, 1, 0], [1, -1, d], [1, -1, -d], [1, 1, d], [1, 1, -d]];
    case R_MANSARD: { const k = r.b / r.a; return [[1, -1, d], [1, -1, -d], [1, 1, d], [1, 1, -d], [0, 1, hw - k], [0, 1, k - hw], [1, 0, hl - k], [1, 0, k - hl]]; }
    case R_MULTI: { const o = []; for (let i = 1; i < 2 * r.a; i++) o.push([0, 1, -hw + (i * hw) / r.a]); return o; }
    default: return [];
  }
}

// ---------------------------------------------------------------- 2D helpers (flat [x,y,...] rings)
export function obb(p) {
  const n = p.length >> 1;
  let best = null;
  for (let i = 0; i < n; i++) {
    const j = (i + 1) % n, ex = p[j * 2] - p[i * 2], ey = p[j * 2 + 1] - p[i * 2 + 1], l = Math.hypot(ex, ey);
    if (l < 0.5) continue;
    const dx = ex / l, dy = ey / l;
    let a0 = 1e9, a1 = -1e9, b0 = 1e9, b1 = -1e9;
    for (let k = 0; k < n; k++) {
      const a = p[k * 2] * dx + p[k * 2 + 1] * dy, b = -p[k * 2] * dy + p[k * 2 + 1] * dx;
      if (a < a0) a0 = a; if (a > a1) a1 = a; if (b < b0) b0 = b; if (b > b1) b1 = b;
    }
    const area = (a1 - a0) * (b1 - b0);
    if (!best || area < best.area) best = { area, dx, dy, a0, a1, b0, b1 };
  }
  if (!best) return { cx: p[0], cy: p[1], ux: 1, uy: 0, hl: 0.5, hw: 0.5 };
  const { dx, dy, a0, a1, b0, b1 } = best, ca = (a0 + a1) / 2, cb = (b0 + b1) / 2;
  const cx = dx * ca - dy * cb, cy = dy * ca + dx * cb;
  return a1 - a0 >= b1 - b0
    ? { cx, cy, ux: dx, uy: dy, hl: Math.max(0.5, (a1 - a0) / 2), hw: Math.max(0.5, (b1 - b0) / 2) }
    : { cx, cy, ux: -dy, uy: dx, hl: Math.max(0.5, (b1 - b0) / 2), hw: Math.max(0.5, (a1 - a0) / 2) };
}
const toU = (o, e, n) => [(e - o.cx) * o.ux + (n - o.cy) * o.uy, -(e - o.cx) * o.uy + (n - o.cy) * o.ux];
const fromU = (o, u, v) => [o.cx + o.ux * u - o.uy * v, o.cy + o.uy * u + o.ux * v];
const signedArea = (r) => { let s = 0; for (let i = 0, n = r.length >> 1; i < n; i++) { const j = (i + 1) % n; s += r[i * 2] * r[j * 2 + 1] - r[j * 2] * r[i * 2 + 1]; } return s / 2; };

// Move every edge inward by d (outward for d < 0). null if the shape does not survive.
export function inset(r, d) {
  const n = r.length >> 1;
  if (n < 3) return null;
  const area = signedArea(r), sign = Math.sign(area) || 1, out = new Array(n * 2);
  for (let i = 0; i < n; i++) {
    const p = (i + n - 1) % n, q = (i + 1) % n;
    let e0x = r[i * 2] - r[p * 2], e0y = r[i * 2 + 1] - r[p * 2 + 1], e1x = r[q * 2] - r[i * 2], e1y = r[q * 2 + 1] - r[i * 2 + 1];
    const l0 = Math.hypot(e0x, e0y), l1 = Math.hypot(e1x, e1y);
    if (l0 < 1e-6 || l1 < 1e-6) return null;
    e0x /= l0; e0y /= l0; e1x /= l1; e1y /= l1;
    const mx = -e0y * sign - e1y * sign, my = e0x * sign + e1x * sign, k = mx * mx + my * my;
    if (k < 0.15) return null;
    out[i * 2] = r[i * 2] + mx * ((2 * d) / k);
    out[i * 2 + 1] = r[i * 2 + 1] + my * ((2 * d) / k);
  }
  const a2 = signedArea(out);
  if (d > 0 && a2 * sign <= Math.abs(area) * 0.08) return null;
  for (let i = 0; i < n; i++) {
    const j = (i + 1) % n;
    if ((out[j * 2] - out[i * 2]) * (r[j * 2] - r[i * 2]) + (out[j * 2 + 1] - out[i * 2 + 1]) * (r[j * 2 + 1] - r[i * 2 + 1]) <= 0) return null;
  }
  return out;
}
export function inRing(x, y, r) {
  let ins = false;
  for (let i = 0, j = (r.length >> 1) - 1, n = r.length >> 1; i < n; j = i++) {
    const ax = r[i * 2], ay = r[i * 2 + 1], bx = r[j * 2], by = r[j * 2 + 1];
    if (ay > y !== by > y && x < ((bx - ax) * (y - ay)) / (by - ay) + ax) ins = !ins;
  }
  return ins;
}
function splitTris(tris, [la, lb, lc]) {
  const out = [], eps = 1e-3;
  for (const t of tris) {
    const s = [la * t[0][0] + lb * t[0][1] - lc, la * t[1][0] + lb * t[1][1] - lc, la * t[2][0] + lb * t[2][1] - lc];
    if (s.every((v) => v >= -eps) || s.every((v) => v <= eps)) { out.push(t); continue; }
    let i0 = 0;
    for (let i = 0; i < 3; i++) if (Math.abs(s[i]) > eps && s[(i + 1) % 3] * s[i] <= 0 && s[(i + 2) % 3] * s[i] <= 0) { i0 = i; break; }
    const i1 = (i0 + 1) % 3, i2 = (i0 + 2) % 3;
    const cut = (a, b) => { const f = clamp(s[a] / (s[a] - s[b]), 0, 1); return [t[a][0] + (t[b][0] - t[a][0]) * f, t[a][1] + (t[b][1] - t[a][1]) * f]; };
    const p01 = cut(i0, i1), p02 = cut(i0, i2);
    for (const n of [[t[i0], p01, p02], [p01, t[i1], t[i2]], [p01, t[i2], p02]]) {
      if (Math.abs((n[1][0] - n[0][0]) * (n[2][1] - n[0][1]) - (n[1][1] - n[0][1]) * (n[2][0] - n[0][0])) > 1e-4) out.push(n);
    }
  }
  return out;
}

function convex(r) {
  const n = r.length >> 1;
  let sg = 0;
  for (let i = 0; i < n; i++) {
    const j = (i + 1) % n, k = (i + 2) % n;
    const cr = (r[j * 2] - r[i * 2]) * (r[k * 2 + 1] - r[j * 2 + 1]) - (r[j * 2 + 1] - r[i * 2 + 1]) * (r[k * 2] - r[j * 2]);
    if (Math.abs(cr) < 1e-6) continue;
    if (sg && Math.sign(cr) !== sg) return false;
    sg = Math.sign(cr);
  }
  return true;
}
// Cut a convex polygon (array of [x,y]) by a*x + b*y = c into its two convex halves.
function cutPoly(poly, [la, lb, lc]) {
  const eps = 1e-3, s = poly.map((p) => la * p[0] + lb * p[1] - lc);
  if (s.every((v) => v >= -eps)) return [poly];
  if (s.every((v) => v <= eps)) return [poly];
  const A = [], B = [], n = poly.length;
  for (let i = 0; i < n; i++) {
    const j = (i + 1) % n, p = poly[i], q = poly[j];
    if (s[i] >= -eps) A.push(p);
    if (s[i] <= eps) B.push(p);
    if ((s[i] > eps && s[j] < -eps) || (s[i] < -eps && s[j] > eps)) {
      const f = s[i] / (s[i] - s[j]), m = [p[0] + (q[0] - p[0]) * f, p[1] + (q[1] - p[1]) * f];
      A.push(m); B.push(m);
    }
  }
  return [A, B].filter((x) => x.length >= 3);
}

// ---------------------------------------------------------------- style rules
const ROOF_TIN = [[150, 150, 148], [120, 124, 128], [140, 96, 70], [110, 60, 44], [170, 176, 180]];
const ROOF_SHINGLE = [[84, 80, 78], [104, 96, 88], [70, 70, 74], [120, 100, 84], [92, 72, 60], [130, 126, 120]];
const ROOF_CLAY = [[176, 96, 62], [160, 84, 56], [190, 112, 74], [148, 80, 60]];
const ROOF_DARK = [[110, 62, 50], [84, 70, 66], [128, 74, 54], [70, 66, 68]];
const ROOF_SLATE = [[70, 74, 82], [86, 88, 92], [60, 62, 68]];
// Earthwing shader roof material ids: 1 clay barrel, 2 standing seam, 3 slate, 4 corrugated, 5 shingle, 6 interlocking tile
function roofStuff(reg, wealth, h) {
  const tin = [4, pick(ROOF_TIN, h)], shingle = [5, pick(ROOF_SHINGLE, h)], clay = [1, pick(ROOF_CLAY, h)], dark = [6, pick(ROOF_DARK, h)], slate = [3, pick(ROOF_SLATE, h)];
  switch (reg) {
    case 'nam': return wealth < 0.18 && h < 0.4 ? tin : wealth > 0.75 && h < 0.25 ? clay : shingle;
    case 'med': case 'lat': return wealth < 0.3 ? tin : clay;
    case 'neur': return h < 0.3 ? slate : dark;
    case 'easia': return wealth < 0.25 ? tin : h < 0.5 ? dark : slate;
    default: return wealth > 0.6 ? clay : tin;
  }
}
const FLAT_COL = [[96, 98, 100], [70, 70, 72], [150, 146, 138], [140, 138, 132]];

// Kind, roof and covering for one footprint. g = {B height, minH, area, hl, hw, rect, nverts, cover, cls, reg, wealth0, r(k)}
export function ffStyle(g) {
  const { B: h, area, hl, hw, rect, nverts, cover, reg, r, far } = g; // far: no hip/mansard facets (cheaper)
  const cls = g.cls || '';
  const wealth = clamp(g.wealth0 + (r(1) - 0.5) * 0.5 + (r(2) < 0.08 ? -0.35 : 0), 0, 1);
  const urban = cover > 0.3;
  const industrial = /^(industrial|warehouse|factory|manufacture)/.test(cls), commercial = /^(commercial|retail|supermarket|office)/.test(cls);
  let kind;
  if (g.minH > 0.5) kind = K_PART;
  else if (area < 32 && h < 5.5) kind = K_SHED;
  else if (h >= 45 || (h >= 28 && area > 500)) kind = K_TOWER;
  else if ((industrial && h < 22) || (area > 1500 && h < 13 && hl / hw < 6 && rect > 0.6 && !/^(house|residential|apartments)/.test(cls))) kind = commercial ? K_RETAIL : K_IND;
  else if (h >= 14) kind = K_MID;
  else if (area < 620) kind = urban && (hw < 5.5 || cover > 0.42) ? K_ROW : K_HOUSE;
  else kind = commercial || urban ? K_RETAIL : K_HOUSE;
  let [roofMat, roofCol] = roofStuff(reg, wealth, r(4));
  const complex = nverts > 8 || rect < 0.72;
  const pitch = reg === 'neur' ? 0.75 + r(5) * 0.5 : reg === 'med' || reg === 'lat' || reg === 'mena' ? 0.32 + r(5) * 0.16 : 0.42 + r(5) * 0.35;
  let parapet = 0, roof = { t: R_FLAT, a: 0, b: 0 };
  switch (kind) {
    case K_SHED: roofMat = 4; roof = r(6) < 0.5 ? { t: R_SHED, a: 0.18, b: 0 } : { t: R_GABLE, a: hw * 0.35, b: 0 }; break;
    case K_HOUSE: {
      const p = (PITCHED[reg] ?? 0.6) * (complex && area > 300 ? 0.6 : 1);
      if (r(6) > p) parapet = 0.35 + r(7) * 0.4;
      else if (complex) roof = far ? { t: R_GABLE, a: hw * pitch * 0.8, b: 0 } : nverts > 8 ? { t: R_FLAT, a: 0, b: 0 } : { t: R_MANSARD, a: Math.min(pitch, 0.7), b: Math.min(hw * 0.45 * pitch, 2.6) };
      else {
        const t = r(8);
        if (wealth < 0.22 && t < 0.45) roof = { t: R_SHED, a: 0.14 + r(9) * 0.1, b: 0 };
        else if (t < 0.3 + wealth * 0.35 && hl / hw < 2.6 && nverts <= 6 && !far) roof = { t: R_HIP, a: pitch, b: 0 };
        else if (t > 0.9) roof = { t: R_GABLE, a: hw * pitch * 0.9, b: hw * (r(9) - 0.5) * 0.7 };
        else roof = { t: R_GABLE, a: hw * pitch, b: 0 };
      }
      break;
    }
    case K_ROW: {
      const p = reg === 'neur' ? 0.9 : reg === 'nam' ? 0.3 : reg === 'easia' ? 0.5 : 0.25;
      if (r(6) < p && !complex) roof = { t: R_GABLE, a: hw * pitch * 0.8, b: 0 };
      else parapet = 0.5 + r(7) * 0.7;
      break;
    }
    case K_MID:
      parapet = 0.6 + r(7) * 0.6;
      if (reg === 'neur' && r(8) < 0.35 && !complex && nverts <= 6 && !far) roof = { t: R_MANSARD, a: 1.6, b: 2.6 };
      break;
    case K_TOWER: parapet = 0.9; break;
    case K_IND:
      roofMat = 2; roofCol = pick([[170, 172, 174], [150, 156, 160], [196, 196, 190], [130, 140, 150], [150, 120, 100]], r(4));
      if (complex) parapet = 0.4;
      else if (hw > 14 && r(6) < 0.55) roof = { t: R_MULTI, a: clamp(Math.floor(hw / 9), 2, 6), b: 1.2 + r(7) * 1.2 };
      else if (r(6) < 0.85) roof = { t: R_GABLE, a: Math.min(hw * 0.16, 4), b: 0 };
      else parapet = 0.4;
      break;
    case K_RETAIL:
      parapet = 0.7 + r(7) * 0.7;
      if (!complex && area < 1200 && r(8) < 0.12) roof = { t: R_GABLE, a: hw * 0.3, b: 0 };
      break;
    default: parapet = 0.4;
  }
  if (roof.t === R_FLAT && parapet === 0) parapet = 0.4;
  const flatCol = pick(FLAT_COL, r(10));
  return { kind, roof, roofMat: roof.t === R_FLAT ? 0 : roofMat, roofCol: roof.t === R_FLAT ? flatCol : roofCol, parapet, wealth, complex };
}

// ---------------------------------------------------------------- emission
// Emitter: c = worker mesh builder, uvf(e,n) -> [u,v] tile coordinates, pk(rgb 0-1) -> packed colour.
function mk(c, uvf) {
  const tri = (a, b, d, hint, col) => {
    const ua = uvf(a[0], a[1]), ub = uvf(b[0], b[1]), ud = uvf(d[0], d[1]);
    c.tri(a[0], a[2], -a[1], b[0], b[2], -b[1], d[0], d[2], -d[1], hint[0], hint[1], hint[2], col, col, col, ua[0], ua[1], ub[0], ub[1], ud[0], ud[1]);
  };
  const quad = (p0, p1, p2, p3, hint, col) => { tri(p0, p1, p2, hint, col); tri(p0, p2, p3, hint, col); };
  // Upright box from half-vectors (ax,ay) and (bx,by); sides and a top.
  const box = (cx, cy, ax, ay, bx, by, y0, y1, side, top, noTop) => {
    const P = (s, t, y) => [cx + s * ax + t * bx, cy + s * ay + t * by, y];
    const k = [[-1, -1], [1, -1], [1, 1], [-1, 1]];
    for (let i = 0; i < 4; i++) {
      const [s0, t0] = k[i], [s1, t1] = k[(i + 1) % 4];
      const ox = ((s0 + s1) / 2) * ax + ((t0 + t1) / 2) * bx, oy = ((s0 + s1) / 2) * ay + ((t0 + t1) / 2) * by;
      quad(P(s0, t0, y0), P(s1, t1, y0), P(s1, t1, y1), P(s0, t0, y1), [ox, 0, -oy], side);
    }
    if (!noTop) quad(P(-1, -1, y1), P(1, -1, y1), P(1, 1, y1), P(-1, 1, y1), [0, 1, 0], top ?? side);
  };
  const prism = (cx, cy, rad, n, y0, y1, side, top) => {
    for (let i = 0; i < n; i++) {
      const a0 = (i / n) * 6.2832, a1 = ((i + 1) / n) * 6.2832, am = (a0 + a1) / 2;
      const p0 = [cx + Math.cos(a0) * rad, cy + Math.sin(a0) * rad], p1 = [cx + Math.cos(a1) * rad, cy + Math.sin(a1) * rad];
      quad([p0[0], p0[1], y0], [p1[0], p1[1], y0], [p1[0], p1[1], y1], [p0[0], p0[1], y1], [Math.cos(am), 0, -Math.sin(am)], side);
      tri([cx, cy, y1], [p0[0], p0[1], y1], [p1[0], p1[1], y1], [0, 1, 0], top ?? side);
    }
  };
  return { tri, quad, box, prism };
}

// x: the worker's building record; k: { c, uvf, pk, tri(triangulateRoof), ae, W, Y, w, lt, wallCol, ... } (see worker)
export function ffEmit(k) {
  const { c, uvf, pk, st, o, rings, w, W, Y, lt, ae, bcol, rcol, hood } = k;
  const { tri, quad, box, prism } = mk(c, uvf);
  const roof = st.roof, hl = o.hl, hw = o.hw, flat = roof.t === R_FLAT;
  const creases = roofCreases(roof, hl, hw), rmax = roofMax(roof, hl, hw);
  const outer = rings[0], det = k.det, r = k.r, wallRGB = k.wallRGB, tiers0 = st.kind === K_TOWER && rings.length === 1 && k.rect > 0.6 && r(20) < 0.6 && !k.est;
  const hAt = (e, n) => { const [u, v] = toU(o, e, n); return roofH(roof, u, v, hl, hw); };
  const hasParapet = flat && det && !tiers0 && rings[0].length <= 64;
  const extra = hasParapet ? st.parapet : 0;

  // Walls of one ring up to `top` (+ roof folds), uv in bays across and floors up.
  const wallRing = (ring, y0, top, rf, cr, ext) => {
    let along = 0;
    const n = ring.length >> 1;
    for (let i = 0; i < n; i++) {
      const j = (i + 1) % n, ax = ring[i * 2], ay = ring[i * 2 + 1], bx = ring[j * 2], by = ring[j * 2 + 1];
      const dx = bx - ax, dy = by - ay, l = Math.hypot(dx, dy);
      if (l < 0.05) continue;
      const ua = toU(o, ax, ay), ub = toU(o, bx, by), ts = [0, 1];
      for (const cc of cr) {
        const sa = cc[0] * ua[0] + cc[1] * ua[1] - cc[2], sb = cc[0] * ub[0] + cc[1] * ub[1] - cc[2];
        if (sa * sb < 0) ts.push(sa / (sa - sb));
      }
      ts.sort((p, q) => p - q);
      const bays = ae(l), hint = [dy / l, 0, dx / l];
      for (let t = 0; t + 1 < ts.length; t++) {
        if (ts[t + 1] - ts[t] < 1e-4) continue;
        const e0 = ax + dx * ts[t], n0 = ay + dy * ts[t], e1 = ax + dx * ts[t + 1], n1 = ay + dy * ts[t + 1];
        const [u0, v0] = toU(o, e0, n0), [u1, v1] = toU(o, e1, n1);
        const h0 = top + roofH(rf, u0, v0, hl, hw) + ext, h1 = top + roofH(rf, u1, v1, hl, hw) + ext;
        const s0 = along + bays * ts[t], s1 = along + bays * ts[t + 1], vb = (y0 - W) / lt;
        c.tri(e0, y0, -n0, e1, y0, -n1, e1, h1, -n1, hint[0], 0, hint[2], bcol, bcol, bcol, s0, vb, s1, vb, s1, (h1 - W) / lt);
        c.tri(e0, y0, -n0, e1, h1, -n1, e0, h0, -n0, hint[0], 0, hint[2], bcol, bcol, bcol, s0, vb, s1, (h1 - W) / lt, s0, (h0 - W) / lt);
      }
      along += bays;
    }
    return along;
  };
  c.roof = false;
  c.rmat = 0;

  // Tower setbacks: stacked inset rings with terraces between.
  let tiers = null;
  if (st.kind === K_TOWER && rings.length === 1 && k.rect > 0.6 && r(20) < 0.6 && !k.est) {
    tiers = [];
    let ring = outer;
    const steps = 1 + Math.floor(r(21) * 2.2);
    for (let s = 0; s < steps; s++) {
      const frac = 0.62 + (0.3 * (s + r(22 + s))) / steps, zt = W + (w - W) * Math.min(frac, 0.94), d = hw * (0.1 + 0.14 * r(26 + s));
      const next = inset(ring, d);
      if (!next) break;
      tiers.push([ring, zt]);
      ring = next;
    }
    tiers.push([ring, w]);
    if (tiers.length < 2) tiers = null;
  }

  const roofTris = (rs, top, rf, cr0, col, mat) => {
    let cr = cr0;
    const flatPts = [], holes = [];
    rs.forEach((ring, ri) => {
      if (ri) holes.push(flatPts.length >> 1);
      for (let i = 0; i < ring.length; i += 2) flatPts.push(...toU(o, ring[i], ring[i + 1]));
    });
    let tris = [];
    if (rs.length === 1 && convex(rs[0])) {
      // convex footprint: cut into facets and fan each (far fewer slivers than splitting an ear-clipped mesh)
      let cells = [rs[0].length ? Array.from({ length: rs[0].length >> 1 }, (_, i) => [flatPts[i * 2], flatPts[i * 2 + 1]]) : []];
      for (const cc of cr) cells = cells.flatMap((pc) => cutPoly(pc, cc));
      for (const pc of cells) for (let i = 1; i + 1 < pc.length; i++) tris.push([pc[0], pc[i], pc[i + 1]]);
      cr = [];
    }
    const ix = tris.length ? [] : k.triangulate(flatPts, holes);
    for (let i = 0; i < ix.length; i += 3) tris.push([[flatPts[ix[i] * 2], flatPts[ix[i] * 2 + 1]], [flatPts[ix[i + 1] * 2], flatPts[ix[i + 1] * 2 + 1]], [flatPts[ix[i + 2] * 2], flatPts[ix[i + 2] * 2 + 1]]]);
    for (const cc of cr) tris = splitTris(tris, cc);
    c.roof = true; c.rmat = mat;
    for (const t of tris) {
      const p = t.map((q) => { const [e, n] = fromU(o, q[0], q[1]); return [e, n, top + roofH(rf, q[0], q[1], hl, hw)]; });
      tri(p[0], p[1], p[2], [0, 1, 0], col);
    }
    c.roof = false; c.rmat = 0;
  };

  const plain = () => { c.roof = true; c.rmat = MAT_PLAIN; };
  const parapetCol = pk(mixc(wallRGB, [0.55, 0.55, 0.54], 0.3), 0.9);

  if (tiers) {
    let y0 = Y;
    tiers.forEach(([ring, zt], i) => {
      wallRing(ring, y0, zt, { t: R_FLAT }, [], 0);
      const last = i + 1 === tiers.length;
      roofTris(last ? [ring] : [ring, tiers[i + 1][0]], zt, { t: R_FLAT }, [], rcol, 0);
      y0 = zt - 0.2;
    });
  } else {
    for (const ring of rings) wallRing(ring, Y, w, roof, creases, extra);
    roofTris(rings, w, roof, creases, rcol, st.roofMat);
  }
  const tierTop = tiers ? tiers[tiers.length - 1][0] : outer;

  // Parapet / cornice on flat roofs.
  if (hasParapet && !tiers) {
    const inn = inset(outer, 0.28);
    if (inn) {
      plain();
      const n = outer.length >> 1, zt = w + st.parapet;
      for (let i = 0; i < n; i++) {
        const j = (i + 1) % n;
        const a = [outer[i * 2], outer[i * 2 + 1], zt], b = [outer[j * 2], outer[j * 2 + 1], zt], ia = [inn[i * 2], inn[i * 2 + 1], zt], ib = [inn[j * 2], inn[j * 2 + 1], zt];
        quad(a, b, ib, ia, [0, 1, 0], parapetCol);
        quad(ia, ib, [ib[0], ib[1], w], [ia[0], ia[1], w], [outer[i * 2 + 1] - outer[j * 2 + 1], 0, outer[i * 2] - outer[j * 2]], parapetCol);
      }
      c.roof = false; c.rmat = 0;
    }
  }
  // Cornice: a projecting band under the roofline of masonry blocks.
  if (det && (st.kind === K_MID || st.kind === K_RETAIL || st.kind === K_ROW) && rings.length === 1 && outer.length <= 48 && w - W > 6) {
    const out = inset(outer, -0.28);
    if (out) {
      plain();
      const n = outer.length >> 1, cc = pk(mixc(wallRGB, [0.9, 0.88, 0.84], 0.45), 0.95), zt = w - 0.1, zb = w - 0.55;
      for (let i = 0; i < n; i++) {
        const j = (i + 1) % n, dx = outer[j * 2] - outer[i * 2], dy = outer[j * 2 + 1] - outer[i * 2 + 1], h = [dy, 0, dx];
        const a = [out[i * 2], out[i * 2 + 1]], b = [out[j * 2], out[j * 2 + 1]];
        quad([a[0], a[1], zb], [b[0], b[1], zb], [b[0], b[1], zt], [a[0], a[1], zt], h, cc);
        quad([a[0], a[1], zt], [b[0], b[1], zt], [outer[j * 2], outer[j * 2 + 1], zt], [outer[i * 2], outer[i * 2 + 1], zt], [0, 1, 0], cc);
      }
      c.roof = false; c.rmat = 0;
    }
  }
  // Eaves with fascia round pitched houses.
  if (!flat && det && (st.kind === K_HOUSE || st.kind === K_ROW || st.kind === K_SHED) && rings.length === 1 && outer.length <= 32) {
    const over = st.kind === K_SHED ? 0.25 : 0.35 + 0.3 * r(24), out = inset(outer, -over);
    if (out) {
      const n = outer.length >> 1, fascia = pk(mixc(wallRGB, [0.93, 0.92, 0.89], 0.55));
      const hr = (e, nn) => { const [u, v] = toU(o, e, nn); return w + roofHraw(roof, u, v, hl, hw); };
      for (let i = 0; i < n; i++) {
        const j = (i + 1) % n, ax = outer[i * 2], ay = outer[i * 2 + 1], bx = outer[j * 2], by = outer[j * 2 + 1];
        if (Math.hypot(bx - ax, by - ay) < 0.05) continue;
        const ua = toU(o, ax, ay), ub = toU(o, bx, by), ts = [0, 1];
        for (const cc of creases) {
          const sa = cc[0] * ua[0] + cc[1] * ua[1] - cc[2], sb = cc[0] * ub[0] + cc[1] * ub[1] - cc[2];
          if (sa * sb < 0) ts.push(sa / (sa - sb));
        }
        ts.sort((p, q) => p - q);
        const oax = out[i * 2], oay = out[i * 2 + 1], obx = out[j * 2], oby = out[j * 2 + 1];
        for (let t = 0; t + 1 < ts.length; t++) {
          if (ts[t + 1] - ts[t] < 1e-4) continue;
          const p0 = [ax + (bx - ax) * ts[t], ay + (by - ay) * ts[t]], p1 = [ax + (bx - ax) * ts[t + 1], ay + (by - ay) * ts[t + 1]];
          const q0 = [oax + (obx - oax) * ts[t], oay + (oby - oay) * ts[t]], q1 = [obx + (oax - obx) * (1 - ts[t + 1]), oby + (oay - oby) * (1 - ts[t + 1])];
          const h0 = w + hAt(p0[0], p0[1]), h1 = w + hAt(p1[0], p1[1]);
          const g0 = Math.min(hr(q0[0], q0[1]), h0), g1 = Math.min(hr(q1[0], q1[1]), h1);
          c.roof = true; c.rmat = st.roofMat;
          quad([p0[0], p0[1], h0], [p1[0], p1[1], h1], [q1[0], q1[1], g1], [q0[0], q0[1], g0], [0, 1, 0], rcol);
          plain();
          quad([q0[0], q0[1], g0 - 0.22], [q1[0], q1[1], g1 - 0.22], [q1[0], q1[1], g1], [q0[0], q0[1], g0], [oby - oay, 0, obx - oax], fascia);
        }
      }
      c.roof = false; c.rmat = 0;
    }
  }
  // Rooftop plant on flat roofs.
  const placed = [];
  const fits = (cx, cy, hx, hy) => {
    const ux = o.ux, uy = o.uy, vx = -o.uy, vy = o.ux;
    const cs = [[1, 1], [-1, 1], [1, -1], [-1, -1]].map(([s, t]) => [cx + ux * hx * s + vx * hy * t, cy + uy * hx * s + vy * hy * t]);
    if (!cs.every((p) => inRing(p[0], p[1], tierTop))) return false;
    for (let i = 1; i < rings.length; i++) if ([[cx, cy], ...cs].some((p) => inRing(p[0], p[1], rings[i]))) return false;
    return !placed.some(([px, py, pr]) => Math.hypot(px - cx, py - cy) < Math.hypot(hx, hy) + pr + 0.6);
  };
  if ((flat || tiers) && det) {
    const top = tiers ? w : w + (flat ? 0 : 0), area = hl * hw * 4;
    const want = Math.min(14, st.kind === K_TOWER ? 3 + Math.floor(area / 500) : st.kind === K_MID || st.kind === K_RETAIL ? 1 + Math.floor(area / 260) : st.kind === K_IND ? Math.floor(area / 700) : st.kind === K_ROW ? (r(60) < 0.5 ? 1 : 0) : 0);
    plain();
    let nb = 0;
    const ux = o.ux, uy = o.uy, vx = -o.uy, vy = o.ux;
    for (let kk = 0; kk < want * 4 && nb < want; kk++) {
      const rr = (j) => k.hash(100 + kk * 8 + j);
      const u = (rr(0) * 2 - 1) * (hl - 1.5), v = (rr(1) * 2 - 1) * (hw - 1.5), cx = o.cx + ux * u + vx * v, cy = o.cy + uy * u + vy * v;
      const big = nb === 0 && (st.kind === K_TOWER || st.kind === K_MID);
      let hx = big ? 2 + rr(2) * 2.5 : 0.6 + rr(2) * 1.3, hy = big ? 1.6 + rr(3) * 1.6 : 0.5 + rr(3) * 0.9;
      const hz = big ? 2.6 + rr(4) * 1.5 : 0.7 + rr(4) * 1.1;
      hx = Math.min(hx, hl * 0.4); hy = Math.min(hy, hw * 0.4);
      if (!fits(cx, cy, hx, hy)) continue;
      placed.push([cx, cy, Math.hypot(hx, hy)]);
      nb++;
      if (big) {
        const sc = pk(mixc(wallRGB, [0.6, 0.6, 0.6], 0.5));
        box(cx, cy, ux * hx, uy * hx, vx * hy, vy * hy, top - 0.1, top + hz, sc, pk([0.55, 0.55, 0.55]));
        if (st.kind === K_TOWER && k.height > 110 && rr(6) < 0.4) {
          const mh = k.height * (0.12 + rr(7) * 0.15);
          box(cx, cy, ux * 0.35, uy * 0.35, vx * 0.35, vy * 0.35, top + hz, top + hz + mh, pk([0.47, 0.48, 0.5]));
          box(cx, cy, ux * 0.3, uy * 0.3, vx * 0.3, vy * 0.3, top + hz + mh, top + hz + mh + 0.4, pk([1, 0.16, 0.12]));
        }
      } else {
        const col = pk(pick([[0.66, 0.67, 0.68], [0.55, 0.56, 0.57], [0.77, 0.77, 0.75], [0.47, 0.49, 0.48]], rr(5)));
        box(cx, cy, ux * hx, uy * hx, vx * hy, vy * hy, top - 0.1, top + hz, col, pk([0.7, 0.71, 0.72]));
      }
    }
    if (k.height > 70) {
      const inn = inset(tierTop, 0.5);
      if (inn) {
        const n = inn.length >> 1, step = Math.max(1, Math.floor(n / 4));
        for (let i = 0, cnt = 0; i < n && cnt < 4; i += step, cnt++) box(inn[i * 2], inn[i * 2 + 1], 0.2, 0, 0, 0.2, top + 0.8, top + 1.3, pk([1, 0.16, 0.12]));
      }
    }
    // Timber water tanks on legs: old American mid-rises.
    if (k.reg === 'nam' && (st.kind === K_MID || st.kind === K_TOWER) && k.height < 130 && k.hash(70) < 0.45 + (0.5 - st.wealth) * 0.4) {
      const rad = 1.5 + k.hash(72) * 1, cx = o.cx + ux * (k.hash(73) * 2 - 1) * Math.max(0, hl - rad - 1), cy = o.cy + uy * (k.hash(73) * 2 - 1) * Math.max(0, hl - rad - 1);
      if (fits(cx, cy, rad, rad)) {
        placed.push([cx, cy, rad * 1.4]);
        const legs = 2.4 + k.hash(75) * 1.5, th = rad * 1.6 + k.hash(76) * 1.5;
        for (const [a, b] of [[1, 1], [-1, 1], [1, -1], [-1, -1]]) box(cx + (ux * a + vx * b) * rad * 0.62, cy + (uy * a + vy * b) * rad * 0.62, 0.12, 0, 0, 0.12, top - 0.1, top + legs, pk([0.24, 0.23, 0.22]));
        prism(cx, cy, rad, 10, top + legs, top + legs + th, pk([0.43, 0.31, 0.23]));
        prism(cx, cy, rad * 0.55, 10, top + legs + th, top + legs + th + rad * 0.45, pk([0.27, 0.24, 0.22]));
      }
    }
    // Solar rows (tilted, facing the equator) and skylights.
    const solarP = (st.kind === K_RETAIL || st.kind === K_IND ? 0.25 + 0.35 * st.wealth : st.kind === K_MID ? 0.1 + 0.3 * st.wealth : 0) + (k.reg === 'neur' || k.reg === 'med' ? 0.15 : 0);
    if (k.hash(80) < solarP && hl > 5 && hw > 4) {
      const eqy = k.lat >= 0 ? 1 : -1;
      const alongU = Math.abs(vy) > Math.abs(uy);
      const [ax, ay] = alongU ? [ux, uy] : [vx, vy], sgn = alongU ? Math.sign(vy * eqy) || 1 : Math.sign(ux * eqy) || 1;
      const [bx, by] = alongU ? [vx * sgn, vy * sgn] : [ux * sgn, uy * sgn];
      const la = alongU ? hl : hw, lc = alongU ? hw : hl, half = Math.min(la - 1.8, 14), rows = Math.min(16, Math.floor(((lc - 2) * 2) / 2.6));
      plain();
      const col = pk([0.08, 0.1, 0.2]);
      for (let i = 0; i < rows; i++) {
        const off = -lc + 1.6 + i * 2.6, cx = o.cx + bx * (off + 0.6), cy = o.cy + by * (off + 0.6);
        if (!fits(cx, cy, Math.min(half, la - 1), 0.8)) continue;
        const z0 = top + 0.35, rise = 0.4;
        quad([cx - bx * 0.45 - ax * half, cy - by * 0.45 - ay * half, z0 + rise], [cx - bx * 0.45 + ax * half, cy - by * 0.45 + ay * half, z0 + rise], [cx + bx * 0.45 + ax * half, cy + by * 0.45 + ay * half, z0], [cx + bx * 0.45 - ax * half, cy + by * 0.45 - ay * half, z0], [-bx * 0.4, 0.9, by * 0.4], col);
        placed.push([cx, cy, 1]);
      }
    }
    if ((st.kind === K_IND || st.kind === K_RETAIL) && k.hash(85) < 0.5) {
      const nx = Math.floor((hl - 3) / 6), ny = Math.floor((hw - 3) / 6);
      let cnt = 0;
      for (let i = -nx; i <= nx; i++) for (let j = -ny; j <= ny; j++) {
        if ((i + j) % 2 !== 0 || cnt > 24) continue;
        const cx = o.cx + ux * i * 6 + vx * j * 6, cy = o.cy + uy * i * 6 + vy * j * 6;
        if (fits(cx, cy, 1.2, 0.9)) { box(cx, cy, ux * 1.2, uy * 1.2, vx * 0.9, vy * 0.9, top - 0.05, top + 0.35, pk([0.58, 0.6, 0.59]), pk([0.2, 0.24, 0.27])); cnt++; }
      }
    }
    c.roof = false; c.rmat = 0;
  }
  // Pitched-roof dressing: chimneys, dormers, solar, roof windows, ridge vents.
  if (!flat && det && rings.length === 1) {
    plain();
    const ux = o.ux, uy = o.uy, vx = -o.uy, vy = o.ux;
    const pt = (u, v) => fromU(o, u, v);
    if (st.kind === K_HOUSE || st.kind === K_ROW) {
      const noChim = k.reg === 'mena' || k.reg === 'sea' || k.reg === 'sasia';
      const nch = noChim ? 0 : (k.hash(40) < 0.35 + 0.45 * st.wealth ? 1 : 0) + (st.wealth > 0.7 && k.hash(41) < 0.4 ? 1 : 0);
      for (let i = 0; i < nch; i++) {
        const cu = (k.hash(42 + i) - 0.5) * hl * 1.3, cv = (k.hash(44 + i) - 0.5) * hw * 0.7, [e, n] = pt(cu, cv);
        if (inRing(e, n, outer)) {
          const z = w + roofH(roof, cu, cv, hl, hw);
          box(e, n, ux * 0.32, uy * 0.32, vx * 0.42, vy * 0.42, z - 0.6, w + rmax + 0.7, pk(mixc([0.55, 0.32, 0.25], wallRGB, 0.4)), pk([0.16, 0.14, 0.13]));
        }
      }
      if (hl >= 3 && hw >= 2.5 && (roof.t === R_GABLE || (roof.t === R_HIP && hl > hw * 1.3))) {
        const off = roof.t === R_GABLE ? roof.b : 0, ridge = roof.t === R_GABLE ? roof.a : roof.a * hw;
        const sunny = vy * (k.lat >= 0 ? 1 : -1) >= 0 ? 1 : -1, span = (s) => (s > 0 ? [off, hw] : [-hw, off]);
        const hu = roof.t === R_HIP ? hl - hw * 0.9 : hl - 0.8;
        const solarP = k.reg === 'nam' ? 0.08 + 0.35 * st.wealth : k.reg === 'neur' || k.reg === 'med' ? 0.12 + 0.3 * st.wealth : 0.06;
        const [v0, v1] = span(sunny);
        const lift = (u, v, l) => { const [e, n] = pt(u, v); return [e, n, w + roofH(roof, u, v, hl, hw) + l]; };
        if (k.hash(90) < solarP && hu > 1.5) {
          const a = v0 + (v1 - v0) * 0.15, b = v0 + (v1 - v0) * 0.8, wd = Math.min(hu, 5 + k.hash(91) * 4), u0 = (k.hash(92) - 0.5) * (hu - wd);
          quad(lift(u0 - wd, a, 0.09), lift(u0 + wd, a, 0.09), lift(u0 + wd, b, 0.09), lift(u0 - wd, b, 0.09), [0, 1, 0], pk([0.08, 0.1, 0.2]));
        } else if (k.hash(93) < 0.3 + 0.3 * st.wealth) {
          for (let i = 0; i < 1 + Math.floor(k.hash(94) * 2.5); i++) {
            const side = k.hash(95 + i) < 0.5 ? 1 : -1, [s0, s1] = span(side), u = (k.hash(98 + i) - 0.5) * hu * 1.6, v = s0 + (s1 - s0) * 0.45, du = 0.4, dv = Math.abs(s1 - s0) * 0.12;
            quad(lift(u - du, v - dv, 0.07), lift(u + du, v - dv, 0.07), lift(u + du, v + dv, 0.07), lift(u - du, v + dv, 0.07), [0, 1, 0], pk([0.12, 0.16, 0.2]));
          }
        }
        if ((k.reg === 'neur' || k.reg === 'nam') && ridge > 2.2 && k.hash(110) < 0.4 + 0.3 * st.wealth) {
          const side = -sunny, [s0, s1] = span(side), nd = clamp(Math.floor((hu * 2) / 3.4), 1, 3);
          for (let i = 0; i < nd; i++) {
            const u = ((i + 0.5) / nd) * hu * 1.6 - hu * 0.8, vf = s0 + (s1 - s0) * (side > 0 ? 0.35 : 0.65), ve = s0 + (s1 - s0) * (side > 0 ? 0.85 : 0.15);
            const zb = w + roofH(roof, u, ve, hl, hw) - 0.1, zt = w + roofH(roof, u, vf, hl, hw);
            if (zt - zb < 0.9) continue;
            const [ce, cn] = pt(u, (vf + ve) / 2);
            box(ce, cn, ux * 0.75, uy * 0.75, vx * Math.abs(ve - vf) * 0.5, vy * Math.abs(ve - vf) * 0.5, zb, zt, pk(wallRGB), pk(mixc(c255(st.roofCol), [0.24, 0.24, 0.24], 0.3)));
            const [fe, fn] = pt(u, ve), ox = vx * side * 0.03, oy = vy * side * 0.03;
            quad([fe + ox - ux * 0.45, fn + oy - uy * 0.45, zb + 0.35], [fe + ox + ux * 0.45, fn + oy + uy * 0.45, zb + 0.35], [fe + ox + ux * 0.45, fn + oy + uy * 0.45, zt - 0.2], [fe + ox - ux * 0.45, fn + oy - uy * 0.45, zt - 0.2], [vx * side, 0, -vy * side], pk([0.16, 0.18, 0.2]));
          }
        }
      }
    } else if (st.kind === K_IND && roof.t !== R_MULTI) {
      for (let i = 0; i < Math.floor(hl / 9); i++) {
        const cu = (k.hash(50 + i) - 0.5) * hl * 1.6, [e, n] = pt(cu, 0);
        if (inRing(e, n, outer)) { const z = w + roofH(roof, cu, 0, hl, hw); box(e, n, 0.5, 0, 0, 0.5, z - 0.3, z + 0.9, pk([0.58, 0.6, 0.6])); }
      }
    }
    c.roof = false; c.rmat = 0;
  }
  // Awnings over shop fronts and balconies on blocks, aligned with the wall's bay grid.
  if (det && rings.length === 1 && outer.length <= 40 && (st.kind === K_RETAIL || st.kind === K_ROW || st.kind === K_MID) && !(k.minH > 0)) {
    plain();
    const n = outer.length >> 1, ccw = signedArea(outer) > 0;
    const awnCols = [[0.59, 0.12, 0.12], [0.12, 0.27, 0.16], [0.12, 0.2, 0.43], [0.75, 0.59, 0.16], [0.31, 0.16, 0.12], [0.16, 0.16, 0.17]];
    let awn = 0, bal = 0;
    for (let i = 0; i < n; i++) {
      const j = (i + 1) % n, ax = outer[i * 2], ay = outer[i * 2 + 1], dx0 = outer[j * 2] - ax, dy0 = outer[j * 2 + 1] - ay, l = Math.hypot(dx0, dy0);
      if (l < 3) continue;
      const dx = dx0 / l, dy = dy0 / l, ox = ccw ? dy : -dy, oy = ccw ? -dx : dx, nb = Math.max(1, Math.round(ae(l))), bw = l / nb;
      for (let b = 0; b < nb; b++) {
        const e = ax + dx * (b + 0.5) * bw, nn = ay + dy * (b + 0.5) * bw, hh = k.hash(300 + i * 31 + b);
        if (st.kind !== K_MID && awn < 10 && hh < 0.5 && st.kind !== K_ROW) {
          const col = pk(pick(awnCols, k.hash(400 + i * 31 + b))), hw2 = bw * 0.42, z0 = W + 3.15, z1 = W + 2.55;
          quad([e - dx * hw2 + ox * 0.05, nn - dy * hw2 + oy * 0.05, z0], [e + dx * hw2 + ox * 0.05, nn + dy * hw2 + oy * 0.05, z0], [e + dx * hw2 + ox * 1.3, nn + dy * hw2 + oy * 1.3, z1], [e - dx * hw2 + ox * 1.3, nn - dy * hw2 + oy * 1.3, z1], [ox * 0.5, 1, -oy * 0.5], col);
          quad([e - dx * hw2 + ox * 1.3, nn - dy * hw2 + oy * 1.3, z1], [e + dx * hw2 + ox * 1.3, nn + dy * hw2 + oy * 1.3, z1], [e + dx * hw2 + ox * 1.3, nn + dy * hw2 + oy * 1.3, z1 - 0.3], [e - dx * hw2 + ox * 1.3, nn - dy * hw2 + oy * 1.3, z1 - 0.3], [ox, 0, -oy], col);
          awn++;
        }
        if ((st.kind === K_MID || st.kind === K_ROW) && bal < 14 && w - Y > 9) {
          const floors = Math.floor((w - W) / lt);
          for (let f = 2; f < floors && bal < 14; f++) {
            if (k.hash(500 + i * 131 + b * 13 + f) > 0.035 + 0.03 * st.wealth) continue;
            const z = W + f * lt + 0.12 * lt, hwb = bw * 0.36;
            box(e + ox * 0.55, nn + oy * 0.55, dx * hwb, dy * hwb, ox * 0.55, oy * 0.55, z - 0.14, z, pk([0.72, 0.71, 0.68]), pk([0.66, 0.65, 0.62]));
            box(e + ox * 1.05, nn + oy * 1.05, dx * hwb, dy * hwb, ox * 0.03, oy * 0.03, z, z + 0.95, pk([0.28, 0.3, 0.32]), pk([0.28, 0.3, 0.32]));
            bal++;
          }
        }
      }
    }
    c.roof = false; c.rmat = 0;
  }
}
