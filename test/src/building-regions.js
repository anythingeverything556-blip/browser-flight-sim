// Regional building colours. Wall and roof palettes (sRGB 0-1) for buildings whose
// source data has no colour, so a Greek village, a Swiss town, a Dutch street and a
// Texas suburb no longer share one grey-beige set. Chosen in the worker: no GPU cost.
const R = {
  med: {
    walls: [[0.93, 0.91, 0.86], [0.90, 0.84, 0.70], [0.86, 0.72, 0.52], [0.91, 0.80, 0.66], [0.88, 0.78, 0.72], [0.80, 0.62, 0.46], [0.95, 0.93, 0.90], [0.84, 0.80, 0.70]],
    roofs: [[0.66, 0.36, 0.25], [0.72, 0.42, 0.29], [0.58, 0.31, 0.22], [0.62, 0.40, 0.30], [0.80, 0.78, 0.74]],
  },
  alpine: {
    walls: [[0.94, 0.92, 0.87], [0.90, 0.87, 0.80], [0.86, 0.82, 0.74], [0.80, 0.77, 0.72], [0.55, 0.40, 0.28], [0.91, 0.86, 0.76], [0.84, 0.84, 0.82]],
    roofs: [[0.34, 0.26, 0.21], [0.30, 0.31, 0.33], [0.52, 0.30, 0.23], [0.42, 0.30, 0.24], [0.45, 0.46, 0.47]],
  },
  nordic: {
    walls: [[0.55, 0.20, 0.16], [0.86, 0.72, 0.42], [0.92, 0.92, 0.90], [0.70, 0.74, 0.76], [0.48, 0.56, 0.52], [0.80, 0.66, 0.52], [0.60, 0.33, 0.25]],
    roofs: [[0.22, 0.23, 0.25], [0.50, 0.27, 0.21], [0.30, 0.31, 0.33], [0.36, 0.40, 0.38]],
  },
  nweu: {
    walls: [[0.56, 0.32, 0.25], [0.62, 0.38, 0.28], [0.74, 0.60, 0.44], [0.48, 0.30, 0.24], [0.90, 0.88, 0.84], [0.80, 0.76, 0.68], [0.66, 0.50, 0.38]],
    roofs: [[0.30, 0.31, 0.34], [0.50, 0.28, 0.22], [0.40, 0.26, 0.21], [0.26, 0.27, 0.29]],
  },
  na: {
    walls: [[0.88, 0.85, 0.78], [0.93, 0.93, 0.91], [0.76, 0.78, 0.78], [0.66, 0.70, 0.64], [0.62, 0.68, 0.74], [0.82, 0.74, 0.62], [0.58, 0.34, 0.27], [0.78, 0.68, 0.56]],
    roofs: [[0.34, 0.34, 0.35], [0.40, 0.36, 0.32], [0.27, 0.28, 0.30], [0.46, 0.44, 0.42], [0.36, 0.30, 0.27]],
  },
  desert: {
    walls: [[0.86, 0.78, 0.64], [0.80, 0.70, 0.54], [0.92, 0.89, 0.82], [0.76, 0.62, 0.46], [0.88, 0.83, 0.74], [0.72, 0.64, 0.54]],
    roofs: [[0.80, 0.74, 0.64], [0.74, 0.70, 0.64], [0.86, 0.84, 0.80], [0.66, 0.58, 0.48]],
  },
  eastasia: {
    walls: [[0.90, 0.90, 0.88], [0.80, 0.80, 0.79], [0.86, 0.82, 0.74], [0.70, 0.71, 0.72], [0.78, 0.72, 0.64], [0.92, 0.90, 0.84]],
    roofs: [[0.33, 0.43, 0.55], [0.36, 0.50, 0.46], [0.30, 0.31, 0.33], [0.55, 0.30, 0.25], [0.58, 0.60, 0.60]],
  },
  tropic: {
    walls: [[0.95, 0.94, 0.90], [0.52, 0.78, 0.76], [0.94, 0.74, 0.70], [0.95, 0.86, 0.55], [0.70, 0.84, 0.66], [0.74, 0.80, 0.90], [0.88, 0.70, 0.50]],
    roofs: [[0.60, 0.26, 0.20], [0.30, 0.42, 0.58], [0.55, 0.57, 0.58], [0.38, 0.52, 0.42]],
  },
  latam: {
    walls: [[0.86, 0.66, 0.44], [0.92, 0.88, 0.80], [0.82, 0.54, 0.40], [0.90, 0.80, 0.56], [0.74, 0.80, 0.78], [0.62, 0.40, 0.30], [0.88, 0.76, 0.70]],
    roofs: [[0.62, 0.32, 0.22], [0.56, 0.30, 0.22], [0.52, 0.54, 0.55], [0.70, 0.40, 0.28]],
  },
  south: {
    walls: [[0.62, 0.40, 0.30], [0.86, 0.82, 0.74], [0.74, 0.62, 0.48], [0.92, 0.91, 0.88], [0.66, 0.68, 0.66], [0.80, 0.70, 0.58]],
    roofs: [[0.60, 0.34, 0.25], [0.30, 0.32, 0.34], [0.52, 0.54, 0.54], [0.44, 0.33, 0.28]],
  },
};

export const BUILDING_REGIONS = Object.keys(R);

export function buildingRegion(lat, lon) {
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) return null;
  const eu = lon > -11 && lon < 40;
  if (eu && lat > 45.6 && lat < 48 && lon > 5.8 && lon < 16.5) return 'alpine';
  if (eu && lat >= 55 && lat < 72) return 'nordic';
  if (eu && lat >= 48 && lat < 55) return 'nweu';
  if (eu && lat >= 35 && lat < 46.5 && (lon < 3.5 || lat < 44)) return 'med';
  if (eu && lat >= 44 && lat < 48) return 'nweu';
  if (lat > 24 && lat < 62 && lon > -170 && lon < -52) return 'na';
  if (lat > 12 && lat < 38 && lon > -18 && lon < 63) return 'desert';
  if (lat > 20 && lat < 47 && lon > 98 && lon < 147) return 'eastasia';
  if (lat > -56 && lat <= 24 && lon > -118 && lon < -30) return Math.abs(lat) < 23.5 ? 'tropic' : 'latam';
  if (Math.abs(lat) < 23.5) return 'tropic';
  if (lat < -23.5) return 'south';
  return null;
}

// h1, h2 in [0,1): per-building hashes. Returns null where the old global palette applies.
export function regionalWall(region, h1, h2) {
  const p = R[region];
  if (!p) return null;
  const c = p.walls[Math.floor(h1 * p.walls.length) % p.walls.length];
  // small per-building hue/value drift so neighbours with the same base colour differ
  const v = 0.94 + 0.1 * h2, d = (h2 - 0.5) * 0.06;
  return [c[0] * v * (1 + d), c[1] * v, c[2] * v * (1 - d)];
}

export function regionalRoof(region, h) {
  const p = R[region];
  return p ? p.roofs[Math.floor(h * p.roofs.length) % p.roofs.length] : null;
}

// Where pitched roofs are the norm, a building with no roof data is far more likely
// pitched than flat. Map heights there usually run to the ridge, so a flat box at that
// height grows one or two fake storeys. Hipped share and pitch (rise / half-span) per region.
const PITCH = {
  alpine: { maxH: 28, hipped: 0.35, rise: 0.85, cap: 7 },
  nordic: { maxH: 24, hipped: 0.3, rise: 0.8, cap: 6 },
  nweu: { maxH: 26, hipped: 0.4, rise: 0.8, cap: 6.5 },
  med: { maxH: 24, hipped: 0.7, rise: 0.45, cap: 3.5 },
  eastasia: { maxH: 14, hipped: 0.75, rise: 0.6, cap: 4 },
  south: { maxH: 14, hipped: 0.6, rise: 0.55, cap: 4 },
  latam: { maxH: 14, hipped: 0.5, rise: 0.45, cap: 3.5 },
  na: { maxH: 14, hipped: 0.5, rise: 0.6, cap: 4.5 },
};
const NOT_PITCHED = /^(industrial|warehouse|commercial|retail|office|supermarket|parking|hangar|factory|manufacture|transportation|service)/;

// Roof for a rectangular footprint without roof data: { shape, h } or null to keep the default.
// height: building height (m), area: m2, span: short side (m), cls: building class, r: per-building hash in [0,1).
export function regionalPitchedRoof(region, height, area, span, cls, r) {
  const p = PITCH[region];
  if (!p || !(height >= 4) || height > p.maxH || area < 30 || area > 2500 || NOT_PITCHED.test(cls || '')) return null;
  const h = Math.min(p.cap, (span / 2) * p.rise, height * 0.4);
  return h >= 1 ? { shape: r < p.hipped ? 'hipped' : 'gabled', h } : null;
}

const segX = (ax, ay, bx, by, cx, cy, dx, dy) => {
  const d1 = (bx - ax) * (cy - ay) - (by - ay) * (cx - ax), d2 = (bx - ax) * (dy - ay) - (by - ay) * (dx - ax);
  const d3 = (dx - cx) * (ay - cy) - (dy - cy) * (ax - cx), d4 = (dx - cx) * (by - cy) - (dy - cy) * (bx - cx);
  return d1 * d2 < 0 && d3 * d4 < 0;
};
const ringArea = (r) => { let s = 0; for (let i = 0, n = r.length / 2; i < n; i++) { const j = (i + 1) % n; s += r[i * 2] * r[j * 2 + 1] - r[j * 2] * r[i * 2 + 1]; } return s / 2; };

// Moves every edge of a counter-clockwise ring [x0,y0,x1,y1,...] inward by d (mitred corners).
// Returns the inner ring, or null when it would fold over itself (narrow wings, spikes).
export function insetRing(ring, d) {
  const n = ring.length / 2;
  if (n < 3 || !(d > 0)) return null;
  const A0 = ringArea(ring);
  if (!(A0 > 0)) return null;
  const out = new Array(n * 2);
  for (let i = 0; i < n; i++) {
    const h = (i + n - 1) % n, j = (i + 1) % n;
    let ex = ring[i * 2] - ring[h * 2], ey = ring[i * 2 + 1] - ring[h * 2 + 1], fx = ring[j * 2] - ring[i * 2], fy = ring[j * 2 + 1] - ring[i * 2 + 1];
    const le = Math.hypot(ex, ey), lf = Math.hypot(fx, fy);
    if (le < 1e-6 || lf < 1e-6) return null;
    ex /= le; ey /= le; fx /= lf; fy /= lf;
    // inward normals of a CCW ring
    const nx = -ey + -fy, ny = ex + fx, cos = (1 + ex * fx + ey * fy) / 2;
    if (cos < 0.15) return null; // corner sharper than ~45 degrees: a mitre would spike
    const s = d / (2 * cos);
    out[i * 2] = ring[i * 2] + nx * s; out[i * 2 + 1] = ring[i * 2 + 1] + ny * s;
  }
  for (let i = 0; i < n; i++) {
    const j = (i + 1) % n;
    // each inner edge keeps the direction of its outer edge
    if ((out[j * 2] - out[i * 2]) * (ring[j * 2] - ring[i * 2]) + (out[j * 2 + 1] - out[i * 2 + 1]) * (ring[j * 2 + 1] - ring[i * 2 + 1]) <= 0) return null;
  }
  for (let i = 0; i < n; i++) for (let k = i + 2; k < n; k++) {
    if (i === 0 && k === n - 1) continue;
    const a = i, b = (i + 1) % n, c = k, e = (k + 1) % n;
    if (segX(out[a * 2], out[a * 2 + 1], out[b * 2], out[b * 2 + 1], out[c * 2], out[c * 2 + 1], out[e * 2], out[e * 2 + 1])) return null;
  }
  const A1 = ringArea(out);
  return A1 > 0.2 * A0 ? out : null;
}

// Inset (mansard-style) roof for an irregular footprint in a pitched-roof region:
// { inner ring, h } or null. ring: CCW outline, area m2, perim m.
export function regionalInsetRoof(region, height, ring, area, perim, cls, r) {
  if (ring.length < 8 || ring.length > 24) return null;
  const half = (2 * area) / Math.max(1, perim); // about half the width of a long footprint
  const rp = regionalPitchedRoof(region, height, area, half * 2, cls, r);
  if (!rp) return null;
  let d = Math.min(rp.h / 0.85, 0.32 * half * 2, 5);
  for (let k = 0; k < 2; k++, d *= 0.5) {
    const inner = insetRing(ring, d);
    if (inner) return { inner, h: Math.min(rp.h, d * 1.3) };
  }
  return null;
}

// Roof covering for the shader's laid patterns (ported idea, MIT, (c) 2026
// Rolandjg): 1 clay barrel tile, 2 standing-seam metal, 3 slate, 4 corrugated sheet,
// 5 asphalt shingle, 6 flat interlocking tile. `tag` is the OSM/Overture roof material.
const TAG = { tile: 1, roof_tiles: 1, clay: 1, ceramic: 1, concrete: 6, slate: 3, metal: 2, copper: 2, zinc: 2, steel: 2, tin: 2, aluminium: 2, corrugated: 4, iron: 4, asphalt: 5, shingle: 5, roof_shingles: 5, tar_paper: 5 };
const MIX = {
  med: [[1, 0.85], [6, 1]], latam: [[1, 0.55], [4, 0.85], [6, 1]], south: [[6, 0.4], [1, 0.7], [2, 1]],
  alpine: [[1, 0.4], [6, 0.7], [3, 0.9], [2, 1]], nweu: [[6, 0.45], [1, 0.7], [3, 1]], nordic: [[2, 0.4], [6, 0.65], [5, 0.85], [3, 1]],
  na: [[5, 0.8], [2, 0.92], [6, 1]], desert: [[6, 0.5], [1, 0.8], [4, 1]], eastasia: [[6, 0.5], [2, 0.8], [1, 1]], tropic: [[4, 0.6], [1, 0.9], [2, 1]],
};
export function roofMaterial(region, tag, colour, h) {
  const t = TAG[String(tag || '').toLowerCase()];
  let m = t;
  if (!m) { const mix = MIX[region]; m = mix ? mix.find(([, c]) => h < c)[0] : 5; }
  // Barrel tile only reads right in a warm clay colour.
  if (m === 1 && colour && Math.max(...colour) - Math.min(...colour) < 0.07) m = 6;
  return m;
}
