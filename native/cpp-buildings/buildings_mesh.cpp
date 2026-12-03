// Earthwing buildings kernel: C++17 compiled to wasm32-freestanding.
//
// Three hot kernels ported 1:1 from the JavaScript so results are bit-for-bit:
//   bm_index        - per-building open-addressed vertex dedup (indexBuildingMesh)
//   bm_boxes        - per-building AABBs + tile max roof height (buildingBoxes)
//   bm_collide_tile - broad-phase candidate filter + segBox/segTri narrow phase
//
// Memory is a two-region bump arena over growable linear memory: a persistent
// region for per-tile caches (positions, index, building ranges) and a scratch
// region the JS host resets between calls. fp contraction is disabled at build
// time (-ffp-contract=off) so no FMA fusion changes JS float semantics.
#include <stdint.h>

typedef uint8_t u8;
typedef uint16_t u16;
typedef uint32_t u32;
typedef int8_t i8;
typedef int32_t i32;

static const u32 kPage = 65536;

static u32 mem_bytes() { return (u32)__builtin_wasm_memory_size(0) * kPage; }

static int grow_to(u32 bytes) {
  u32 cur = mem_bytes();
  if (bytes <= cur) return 1;
  u32 pages = (bytes - cur + kPage - 1) / kPage;
  return __builtin_wasm_memory_grow(0, pages) != (u32)(uintptr_t)-1;
}

// Persistent region: bump never rewinds except through bm_preset (cache epoch).
// Scratch region: rewound by bm_reset between host calls.
static u32 g_init = 0, g_pBase = 0, g_pPtr = 0, g_sBase = 0, g_sPtr = 0;

static void heap_init() {
  if (g_init) return;
  u32 base = (mem_bytes() + 15u) & ~15u;
  g_pBase = g_pPtr = g_sBase = g_sPtr = base;
  g_init = 1;
}

static u32 s_alloc(u32 bytes) {
  heap_init();
  u32 p = (g_sPtr + 15u) & ~15u, end = p + bytes;
  if (!grow_to(end)) return 0;
  g_sPtr = end;
  return p;
}

static u32 p_alloc(u32 bytes) {
  heap_init();
  u32 p = (g_pPtr + 15u) & ~15u, end = p + bytes;
  if (!grow_to(end)) return 0;
  g_pPtr = end;
  if (g_sBase < end) g_sBase = g_sPtr = end; // scratch data is dead between host calls
  return p;
}

extern "C" __attribute__((export_name("bm_alloc"))) u32 bm_alloc(u32 bytes) { return s_alloc(bytes); }
extern "C" __attribute__((export_name("bm_reset"))) void bm_reset() { heap_init(); g_sPtr = g_sBase; }
extern "C" __attribute__((export_name("bm_palloc"))) u32 bm_palloc(u32 bytes) { return p_alloc(bytes); }
extern "C" __attribute__((export_name("bm_preset"))) void bm_preset() {
  heap_init();
  g_pPtr = g_pBase;
  g_sBase = g_sPtr = g_pBase;
}
extern "C" __attribute__((export_name("bm_perm_bytes"))) u32 bm_perm_bytes() {
  heap_init();
  return g_pPtr - g_pBase;
}
extern "C" __attribute__((export_name("bm_version"))) u32 bm_version() { return 1; }

// ---------------------------------------------------------------- bm_index

static const u32 *g_posU;
static u8 *g_nor, *g_col;
static const u32 *g_uvU, *g_facU;
static u16 *g_cen;

static inline int bytes_eq(const u8 *a, const u8 *b, u32 n) {
  for (u32 k = 0; k < n; k++)
    if (a[k] != b[k]) return 0;
  return 1;
}

// Whole-vertex-record equality: pos/u32 bits, nor i8, col u8, uv/fac u32 bits, cen u16.
static int verts_eq(u32 a, u32 v) {
  return bytes_eq((const u8 *)(g_posU + a * 3), (const u8 *)(g_posU + v * 3), 12) &&
         bytes_eq(g_nor + a * 3, g_nor + v * 3, 3) && bytes_eq(g_col + a * 3, g_col + v * 3, 3) &&
         bytes_eq((const u8 *)(g_uvU + a * 2), (const u8 *)(g_uvU + v * 2), 8) &&
         bytes_eq((const u8 *)(g_facU + a * 4), (const u8 *)(g_facU + v * 4), 16) &&
         bytes_eq((const u8 *)(g_cen + a * 2), (const u8 *)(g_cen + v * 2), 4);
}

static void verts_copy(u32 d, u32 s) {
  u8 *pd = (u8 *)(g_posU + d * 3);
  const u8 *ps = (const u8 *)(g_posU + s * 3);
  for (u32 k = 0; k < 12; k++) pd[k] = ps[k];
  for (u32 k = 0; k < 3; k++) g_nor[d * 3 + k] = g_nor[s * 3 + k];
  for (u32 k = 0; k < 3; k++) g_col[d * 3 + k] = g_col[s * 3 + k];
  u8 *ud = (u8 *)(g_uvU + d * 2);
  const u8 *us = (const u8 *)(g_uvU + s * 2);
  for (u32 k = 0; k < 8; k++) ud[k] = us[k];
  u8 *fd = (u8 *)(g_facU + d * 4);
  const u8 *fs = (const u8 *)(g_facU + s * 4);
  for (u32 k = 0; k < 16; k++) fd[k] = fs[k];
  u8 *cd = (u8 *)(g_cen + d * 2);
  const u8 *cs = (const u8 *)(g_cen + s * 2);
  for (u32 k = 0; k < 4; k++) cd[k] = cs[k];
}

extern "C" __attribute__((export_name("bm_index"))) u32 bm_index(u32 nVerts, u32 nBuild, u32 fsOff, u32 fcOff,
    u32 posOff, u32 norOff, u32 colOff, u32 uvOff, u32 facOff, u32 cenOff, u32 idxOff, u32 bsOff, u32 bcOff) {
  (void)nVerts;
  g_posU = (const u32 *)posOff;
  g_nor = (u8 *)norOff;
  g_col = (u8 *)colOff;
  g_uvU = (const u32 *)uvOff;
  g_facU = (const u32 *)facOff;
  g_cen = (u16 *)cenOff;
  const u32 *fs = (const u32 *)fsOff, *fc = (const u32 *)fcOff;
  u32 *index = (u32 *)idxOff, *bStart = (u32 *)bsOff, *bCount = (u32 *)bcOff;
  u32 maxCap = 32;
  for (u32 b = 0; b < nBuild; b++) {
    u32 cap = 32;
    while (cap < fc[b] * 2) cap <<= 1;
    if (cap > maxCap) maxCap = cap;
  }
  i32 *slots = (i32 *)s_alloc(maxCap * 4);
  if (!slots) return 0xffffffffu;
  u32 used = 0;
  for (u32 b = 0; b < nBuild; b++) {
    u32 lo = fs[b], end = lo + fc[b];
    bStart[b] = used;
    u32 cap = 32;
    while (cap < fc[b] * 2) cap <<= 1;
    for (u32 k = 0; k < cap; k++) slots[k] = -1;
    for (u32 v = lo; v < end; v++) {
      u32 p = v * 3, u = v * 2;
      u32 hash = g_posU[p] * 0x9e3779b1u ^ g_posU[p + 1] * 0x85ebca6bu ^ g_posU[p + 2] * 0xc2b2ae35u ^
                 g_uvU[u] * 0x27d4eb2fu ^ g_uvU[u + 1] * 0x165667b1u;
      hash ^= hash >> 16;
      u32 slot = hash & (cap - 1);
      i32 hit;
      for (;;) {
        hit = slots[slot];
        if (hit < 0) break;
        if (!verts_eq((u32)hit, v)) {
          slot = (slot + 1) & (cap - 1);
          continue;
        }
        break;
      }
      if (hit < 0) {
        hit = (i32)used;
        index[v] = used;
        slots[slot] = (i32)used;
        used++;
        if ((u32)hit != v) verts_copy((u32)hit, v);
      } else {
        index[v] = (u32)hit;
      }
    }
    bCount[b] = used - bStart[b];
  }
  return used;
}

// ---------------------------------------------------------------- bm_boxes

// rng holds interleaved [bStart, bCount] pairs, matching bm_collide_tile.
extern "C" __attribute__((export_name("bm_boxes"))) double bm_boxes(u32 nBuild, u32 arrOff, u32 rngOff, u32 outOff) {
  const float *arr = (const float *)arrOff;
  const u32 *rng = (const u32 *)rngOff;
  float *out = (float *)outOff;
  double maxY = -1e9;
  for (u32 d = 0; d < nBuild; d++) {
    double x0 = 1e9, y0 = 1e9, z0 = 1e9, x1 = -1e9, y1 = -1e9, z1 = -1e9;
    for (u32 v = rng[d * 2], e = v + rng[d * 2 + 1]; v < e; v++) {
      double x = arr[v * 3], y = arr[v * 3 + 1], z = arr[v * 3 + 2];
      if (x < x0) x0 = x;
      if (x > x1) x1 = x;
      if (y < y0) y0 = y;
      if (y > y1) y1 = y;
      if (z < z0) z0 = z;
      if (z > z1) z1 = z;
    }
    out[d * 6] = (float)x0;
    out[d * 6 + 1] = (float)y0;
    out[d * 6 + 2] = (float)z0;
    out[d * 6 + 3] = (float)x1;
    out[d * 6 + 4] = (float)y1;
    out[d * 6 + 5] = (float)z1;
    if (y1 > maxY) maxY = y1;
  }
  return maxY;
}

// ---------------------------------------------------------- bm_collide_tile

static inline double inf() { return __builtin_inf(); }

// Moller-Trumbore, segment form; identical operation order to the JS original.
static double tri_time(double px, double py, double pz, double dx, double dy, double dz, const float *arr, u32 i,
                       u32 j, u32 k) {
  double ax = arr[i * 3], ay = arr[i * 3 + 1], az = arr[i * 3 + 2];
  double e1x = arr[j * 3] - ax, e1y = arr[j * 3 + 1] - ay, e1z = arr[j * 3 + 2] - az;
  double e2x = arr[k * 3] - ax, e2y = arr[k * 3 + 1] - ay, e2z = arr[k * 3 + 2] - az;
  double hx = dy * e2z - dz * e2y, hy = dz * e2x - dx * e2z, hz = dx * e2y - dy * e2x;
  double det = e1x * hx + e1y * hy + e1z * hz;
  if (__builtin_fabs(det) < 1e-12) return inf();
  double inv = 1.0 / det, sx = px - ax, sy = py - ay, sz = pz - az;
  double u = (sx * hx + sy * hy + sz * hz) * inv;
  if (u < 0 || u > 1) return inf();
  double qx = sy * e1z - sz * e1y, qy = sz * e1x - sx * e1z, qz = sx * e1y - sy * e1x;
  double v = (dx * qx + dy * qy + dz * qz) * inv;
  if (v < 0 || u + v > 1) return inf();
  double t = (e2x * qx + e2y * qy + e2z * qz) * inv;
  return (t >= 0 && t <= 1) ? t : inf();
}

static int seg_box(double px, double py, double pz, double dx, double dy, double dz, const float *b, u32 o,
                   double pad) {
  double t0 = 0, t1 = 1;
  for (int k = 0; k < 3; k++) {
    double p = k == 0 ? px : k == 1 ? py : pz, d = k == 0 ? dx : k == 1 ? dy : dz;
    double lo = (double)b[o + k] - pad, hi = (double)b[o + 3 + k] + pad;
    if (__builtin_fabs(d) < 1e-9) {
      if (p < lo || p > hi) return 0;
      continue;
    }
    double a = (lo - p) / d, c = (hi - p) / d;
    if (a > c) {
      double s = a;
      a = c;
      c = s;
    }
    if (a > t0) t0 = a;
    if (c < t1) t1 = c;
    if (t0 > t1) return 0;
  }
  return 1;
}

// ray up from the point: an odd number of roof/floor crossings means inside
static int inside_check(const float *arr, u32 s, u32 e, double x, double y, double z, const u32 *index) {
  u32 c = 0;
  for (u32 v = s; v + 2 < e; v += 3)
    if (tri_time(x, y, z, 0, 400, 0, arr, index ? index[v] : v, index ? index[v + 1] : v + 1,
                 index ? index[v + 2] : v + 2) != inf())
      c++;
  return (c % 2) == 1;
}

// Sweeps every hard point (prev -> cur, tile-local) against every candidate
// building. Returns the new global best hit time; writes hit info to outOff:
// f64 at | u32 building | u32 point | i32 faceV | u32 cn | u32 checks.
extern "C" __attribute__((export_name("bm_collide_tile"))) double bm_collide_tile(u32 nPts, u32 prevOff, u32 curOff,
    u32 boxesOff, u32 nBuild, u32 rngOff, u32 arrOff, u32 indexOff, double wx, double wz, double sx, double pad,
    u32 broad, double bestIn, u32 outOff) {
  const double *prev = (const double *)prevOff, *cur = (const double *)curOff;
  const float *boxes = (const float *)boxesOff, *arr = (const float *)arrOff;
  const u32 *rng = (const u32 *)rngOff;
  const u32 *index = indexOff ? (const u32 *)indexOff : 0;
  u8 *out = (u8 *)outOff;
  double best = bestIn;
  u32 bOut = 0, pOut = 0, checks = 0;
  i32 faceOut = -1;
  double atOut = bestIn;
  u32 cn = nBuild;
  const i32 *cand = 0;
  if (broad) {
    double ax0 = 1e9, ay0 = 1e9, az0 = 1e9, ax1 = -1e9, ay1 = -1e9, az1 = -1e9;
    for (u32 i = 0; i < nPts; i++) {
      double px = (prev[i * 3] - wx) / sx, pz = prev[i * 3 + 2] - wz;
      double qx = (cur[i * 3] - wx) / sx, qz = cur[i * 3 + 2] - wz;
      double py = prev[i * 3 + 1], qy = cur[i * 3 + 1];
      if (px < ax0) ax0 = px;
      if (px > ax1) ax1 = px;
      if (qx < ax0) ax0 = qx;
      if (qx > ax1) ax1 = qx;
      if (py < ay0) ay0 = py;
      if (py > ay1) ay1 = py;
      if (qy < ay0) ay0 = qy;
      if (qy > ay1) ay1 = qy;
      if (pz < az0) az0 = pz;
      if (pz > az1) az1 = pz;
      if (qz < az0) az0 = qz;
      if (qz > az1) az1 = qz;
    }
    double m = pad + 1e-6;
    ax0 -= m;
    ay0 -= m;
    az0 -= m;
    ax1 += m;
    ay1 += m;
    az1 += m;
    i32 *cbuf = (i32 *)s_alloc(nBuild * 4);
    if (!cbuf) return bestIn;
    cn = 0;
    for (u32 d = 0, o = 0; d < nBuild; d++, o += 6)
      if (boxes[o] <= ax1 && boxes[o + 3] >= ax0 && boxes[o + 1] <= ay1 && boxes[o + 4] >= ay0 && boxes[o + 2] <= az1 &&
          boxes[o + 5] >= az0)
        cbuf[cn++] = (i32)d;
    cand = cbuf;
    if (!cn) {
      *(double *)(out + 0) = bestIn;
      *(u32 *)(out + 8) = 0;
      *(u32 *)(out + 12) = 0;
      *(i32 *)(out + 16) = -1;
      *(u32 *)(out + 20) = 0;
      *(u32 *)(out + 24) = 0;
      return best;
    }
  }
  for (u32 i = 0; i < nPts; i++) {
    double x0 = (prev[i * 3] - wx) / sx, y0 = prev[i * 3 + 1], z0 = prev[i * 3 + 2] - wz;
    double dx = (cur[i * 3] - wx) / sx - x0, dy = cur[i * 3 + 1] - y0, dz = cur[i * 3 + 2] - wz - z0;
    for (u32 c = 0; c < cn; c++) {
      u32 d = cand ? (u32)cand[c] : c;
      checks++;
      if (!seg_box(x0, y0, z0, dx, dy, dz, boxes, d * 6, pad)) continue;
      u32 s = rng[d * 2], e = s + rng[d * 2 + 1];
      double at = inf();
      i32 face = -1;
      for (u32 v = s; v + 2 < e; v += 3) {
        double time = tri_time(x0, y0, z0, dx, dy, dz, arr, index ? index[v] : v, index ? index[v + 1] : v + 1,
                               index ? index[v + 2] : v + 2);
        if (time < at) {
          at = time;
          face = (i32)v;
        }
      }
      // A refit can put a hard point already inside a mesh.
      if (face < 0 && x0 > (double)boxes[d * 6] && x0 < (double)boxes[d * 6 + 3] && z0 > (double)boxes[d * 6 + 2] &&
          z0 < (double)boxes[d * 6 + 5] && y0 > (double)boxes[d * 6 + 1] + 2 && y0 < (double)boxes[d * 6 + 4] - 2 &&
          inside_check(arr, s, e, x0, y0, z0, index))
        at = 0;
      if (at >= best) continue;
      best = at;
      faceOut = face;
      bOut = d;
      pOut = i;
      atOut = at;
    }
  }
  *(double *)(out + 0) = atOut;
  *(u32 *)(out + 8) = bOut;
  *(u32 *)(out + 12) = pOut;
  *(i32 *)(out + 16) = faceOut;
  *(u32 *)(out + 20) = cn;
  *(u32 *)(out + 24) = checks;
  return best;
}

// ---------------------------------------------------------------- bm_extrude
//
// Wall extrusion + UV/normal generation for closed rings, mirrored 1:1 by
// extrudeWallsJS in src/buildings-worker.js. Vertices are emitted per edge
// (a->b) as (a,h0,-az) (b,h0,-bz) (b,h1,-bz) (a,h1,-az) — the same x,y,-z
// convention as the JS tile builder. Edge normal = normalize(dz, 0, dx);
// UVs run u = perimeter/uvScale, v = height/uvScale.
// Inputs: nRings closed rings, cntOff u32 per-ring vertex counts, ptsOff f32
// x,z pairs concatenated, h0/h1 base/top heights, uvScale metre->UV scale.
// posOff/norOff/uvOff/idxOff receive quadVerts*3 / *3 / *2 f32 and quads*6 u32.
// Returns the quad count written, or -1 when the capacity was too small.
extern "C" __attribute__((export_name("bm_extrude"))) i32 bm_extrude(u32 nRings, u32 cntOff, u32 ptsOff, double h0,
    double h1, double uvScale, u32 posOff, u32 norOff, u32 uvOff, u32 idxOff, u32 capVerts, u32 capIdx) {
  const u32 *cnt = (const u32 *)cntOff;
  const float *pts = (const float *)ptsOff;
  float *pos = (float *)posOff, *nor = (float *)norOff, *uv = (float *)uvOff;
  u32 *idx = (u32 *)idxOff;
  u32 quads = 0;
  for (u32 r = 0; r < nRings; r++) quads += cnt[r];
  if (quads * 4 > capVerts || quads * 6 > capIdx) return -1;
  u32 base = 0, ptBase = 0;
  for (u32 r = 0; r < nRings; r++) {
    const u32 n = cnt[r];
    double perim = 0.0;
    for (u32 e = 0; e < n; e++) {
      const double ax = pts[(ptBase + e) * 2], az = pts[(ptBase + e) * 2 + 1];
      const u32 nb = (e + 1) % n;
      const double bx = pts[(ptBase + nb) * 2], bz = pts[(ptBase + nb) * 2 + 1];
      const double dx = bx - ax, dz = bz - az;
      const double raw = __builtin_sqrt(dx * dx + dz * dz);
      const double m = raw > 0 ? raw : 1.0;
      const double len = raw;
      const double u0 = perim / uvScale, u1 = (perim + len) / uvScale;
      perim += len;
      float *P = pos + (base + e) * 12;
      P[0] = (float)ax; P[1] = (float)h0; P[2] = (float)-az;
      P[3] = (float)bx; P[4] = (float)h0; P[5] = (float)-bz;
      P[6] = (float)bx; P[7] = (float)h1; P[8] = (float)-bz;
      P[9] = (float)ax; P[10] = (float)h1; P[11] = (float)-az;
      float *N = nor + (base + e) * 12;
      const double nx = dz / m, nz = dx / m;
      for (u32 k = 0; k < 4; k++) {
        N[k * 3] = (float)nx;
        N[k * 3 + 1] = 0.0f;
        N[k * 3 + 2] = (float)nz;
      }
      float *U = uv + (base + e) * 8;
      const double v0 = h0 / uvScale, v1 = h1 / uvScale;
      U[0] = (float)u0; U[1] = (float)v0;
      U[2] = (float)u1; U[3] = (float)v0;
      U[4] = (float)u1; U[5] = (float)v1;
      U[6] = (float)u0; U[7] = (float)v1;
      u32 *I = idx + (base + e) * 6;
      const u32 v = (base + e) * 4;
      I[0] = v; I[1] = v + 1; I[2] = v + 2;
      I[3] = v; I[4] = v + 2; I[5] = v + 3;
    }
    base += n;
    ptBase += n * 2;
  }
  return (i32)quads;
}

// ------------------------------------------------------------- bm_roof_tri
//
// Ear-clipping triangulation of a simple polygon (footprint in x,z), mirrored
// 1:1 by triangulateRoofJS in src/buildings-worker.js. Hole-free footprints
// take this path; holed polygons keep earcut. Returns the number of u32
// indices written (tris * 3), or -1 for a degenerate/failed polygon.
extern "C" __attribute__((export_name("bm_roof_tri"))) i32 bm_roof_tri(u32 nPts, u32 ptsOff, u32 outOff, u32 capIdx) {
  if (nPts < 3 || capIdx < (nPts - 2) * 3) return -1;
  float *ptsW = (float *)ptsOff;
  const float *pts = ptsW;
  u32 *out = (u32 *)outOff;
  double area2 = 0.0;
  for (u32 i = 0, j = nPts - 1; i < nPts; j = i, i++) {
    const double xj = pts[j * 2], zj = pts[j * 2 + 1], xi = pts[i * 2], zi = pts[i * 2 + 1];
    area2 += xj * zi - xi * zj;
  }
  if (__builtin_fabs(area2) < 1e-9) return -1;
  if (area2 < 0) {
    // reverse in place so the clip walks CCW like the JS mirror
    for (u32 i = 0, j = nPts - 1; i < j; i++, j--) {
      const float tx = pts[i * 2], tz = pts[i * 2 + 1];
      ptsW[i * 2] = pts[j * 2];
      ptsW[i * 2 + 1] = pts[j * 2 + 1];
      ptsW[j * 2] = tx;
      ptsW[j * 2 + 1] = tz;
    }
  }
  i32 prev[8192], next[8192];
  if (nPts > 8192) return -1;
  for (u32 i = 0; i < nPts; i++) {
    prev[i] = (i32)((i + nPts - 1) % nPts);
    next[i] = (i32)((i + 1) % nPts);
  }
  u32 n = nPts, written = 0, cursor = 0;
  while (n > 3) {
    u32 ear = nPts; // sentinel: none found this sweep
    for (u32 t = 0; t < n; t++) {
      // walk the live ring t steps from the cursor (same order as the JS mirror)
      u32 b = cursor;
      for (u32 w = 0; w < t; w++) b = (u32)next[b];
      const u32 a = (u32)prev[b], c = (u32)next[b];
      const double ax = pts[a * 2], az = pts[a * 2 + 1], bx = pts[b * 2], bz = pts[b * 2 + 1],
                   cx = pts[c * 2], cz = pts[c * 2 + 1];
      const double cross = (bx - ax) * (cz - az) - (bz - az) * (cx - ax);
      if (cross <= 1e-12) continue;
      int blocked = 0;
      for (u32 v = (u32)next[c]; v != a; v = (u32)next[v]) {
        const double px = pts[v * 2], pz = pts[v * 2 + 1];
        if ((px == ax && pz == az) || (px == bx && pz == bz) || (px == cx && pz == cz)) continue;
        const double d1 = (bx - ax) * (pz - az) - (bz - az) * (px - ax);
        const double d2 = (cx - bx) * (pz - bz) - (cz - bz) * (px - bx);
        const double d3 = (ax - cx) * (pz - cz) - (az - cz) * (px - cx);
        if (d1 >= -1e-9 && d2 >= -1e-9 && d3 >= -1e-9) {
          blocked = 1;
          break;
        }
      }
      if (!blocked) {
        ear = b;
        cursor = a;
        break;
      }
    }
    if (ear == nPts) return -1;
    const u32 a = (u32)prev[ear], c = (u32)next[ear];
    out[written++] = a;
    out[written++] = ear;
    out[written++] = c;
    next[a] = next[ear];
    prev[c] = prev[ear];
    n--;
  }
  // the ring is down to three live vertices: find one and emit the closing ear
  u32 start = 0;
  for (u32 s = 0; s < nPts; s++) {
    // a live vertex has next[prev[v]] == v
    u32 v = s;
    if ((u32)next[(u32)prev[v]] == v) {
      start = v;
      break;
    }
  }
  out[written++] = start;
  out[written++] = (u32)next[start];
  out[written++] = (u32)next[(u32)next[start]];
  return (i32)written;
}
