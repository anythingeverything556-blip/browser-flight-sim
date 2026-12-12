// Solid buildings: the jet's hard points are swept against the building meshes every frame.
//
// Each building is a range of vertices (bStart / bCount) and a range of triangle indices (faceStart / faceCount) in the tile mesh.
// Coordinates are tile-local x east (scaled by mesh.scale.x), z south and absolute y height.
// A per-building bounding box is built once per tile (and again when the terrain heights refit the mesh) and is the broad phase; a hit on it is confirmed
// against the building's own triangles, so flying through a courtyard or between two towers is not a crash, but a wall, a roof or a corner is.
import * as THREE from 'three';
import { HARD, CG_MODEL } from './flight.js';
import { C172_HARD, C172_CG, C172_GEAR } from './c172.js';
import { SF50_HARD, SF50_CG, SF50_GEAR } from './sf50.js';
import { IL76_HARD, IL76_CG, IL76_GEAR } from './il76.js';
import { initBuildingsWasm, buildingsWasm } from './buildings-wasm.js';
// The C++17/WASM buildings kernel: collision boxes, broad phase and the
// segBox/segTri narrow phase run there once loaded; JS below is the fallback.
export const buildingsWasmBoot = initBuildingsWasm();
let permEpoch = 1;

// airframe points that must never touch a building: the 13 ground-contact hard points plus mid-wing and wing-root points the wings sweep through
const EXTRA = [[-6, 2.0, -4.5], [-6, 2.0, 4.5], [-2, 2.0, -2.5], [-2, 2.0, 2.5]].map(([x, y, z]) => new THREE.Vector3(x - CG_MODEL.x, y - CG_MODEL.y, z - CG_MODEL.z));
export const COLLIDE_POINTS = [...HARD.map((h) => h[1]), ...EXTRA];
const PAD = 0.6; // metres of skin around a point
// Skyhawk: its 8 hard points, the three wheels, and the high wing at mid-span, the wing roots over the cabin and the stabiliser tips
const C172_EXTRA = [[-1.4, 1.95, -2.8], [-1.4, 1.95, 2.8], [-1.2, 2.0, -0.6], [-1.2, 2.0, 0.6], [-6.2, 1.15, -1.7], [-6.2, 1.15, 1.7]]
  .map(([x, y, z]) => new THREE.Vector3(x - C172_CG.x, y - C172_CG.y, z - C172_CG.z));
export const C172_COLLIDE_POINTS = [...C172_HARD.map((h) => h[1]), ...C172_GEAR.map((g) => g.p), ...C172_EXTRA];
export const C172_PAD = 0.35;
// Vision Jet: its 9 hard points, the three wheels, mid-wing, the wing roots and the cabin roof
const SF50_EXTRA = [[0.6, 1.3, -3.0], [0.6, 1.3, 3.0], [1.2, 1.4, -1.2], [1.2, 1.4, 1.2], [1.7, 2.3, 0]]
  .map(([x, y, z]) => new THREE.Vector3(x - SF50_CG.x, y - SF50_CG.y, z - SF50_CG.z));
export const SF50_COLLIDE_POINTS = [...SF50_HARD.map((h) => h[1]), ...SF50_GEAR.map((g) => g.p), ...SF50_EXTRA];
export const SF50_PAD = 0.4;
// Il-76: its 13 hard points, the five gear units, the high wing's mid-span and root points and the tail
const IL76_EXTRA = [[-6, 4.9, -12], [-6, 4.9, 12], [-4, 5.2, -4], [-4, 5.2, 4], [10, 6.0, 0], [-10, 6.5, 0]]
  .map(([x, y, z]) => new THREE.Vector3(x - IL76_CG.x, y - IL76_CG.y, z - IL76_CG.z));
export const IL76_COLLIDE_POINTS = [...IL76_HARD.map((h) => h[1]), ...IL76_GEAR.map((g) => g.p), ...IL76_EXTRA];
export const IL76_PAD = 1.2;

// ---- C++ WASM helpers ----------------------------------------------------------------
// Persistent-region caches are keyed by source identity + epoch + attribute
// version (terrain refits reshape the position buffer in place); the kernel's
// persistent arena is reset wholesale when it grows past the budget.
function uploadF32(tile, key, arr, W, ver = 0) {
  let c = tile[key];
  if (!c || c.src !== arr || c.epoch !== permEpoch) {
    const off = W.bm_palloc(arr.byteLength);
    if (!off) throw new Error('wasm arena exhausted');
    new Float32Array(W.memory.buffer, off, arr.length).set(arr);
    c = tile[key] = { src: arr, epoch: permEpoch, ver, off };
  } else if (c.ver !== ver) {
    // Terrain refits and damage often edit the same buffer in place. Reuse its
    // persistent arena allocation instead of leaking a whole tile per version.
    new Float32Array(W.memory.buffer, c.off, arr.length).set(arr);
    c.ver = ver;
  }
  return c.off;
}
function uploadIndexU32(tile, index, W, ver = 0) {
  let c = tile.wasmIdxCache;
  if (!c || c.src !== index || c.epoch !== permEpoch || c.ver !== ver) {
    const u32 = index instanceof Uint32Array ? index : Uint32Array.from(index);
    const off = W.bm_palloc(u32.byteLength);
    if (!off) throw new Error('wasm arena exhausted');
    new Uint32Array(W.memory.buffer, off, u32.length).set(u32);
    c = tile.wasmIdxCache = { src: index, epoch: permEpoch, ver, off };
  }
  return c.off;
}
function uploadRanges(tile, index, W) {
  const srcStart = index ? tile.faceStart : tile.bStart, srcCount = index ? tile.faceCount : tile.bCount;
  let c = tile.wasmRngCache;
  if (!c || c.srcStart !== srcStart || c.srcCount !== srcCount || c.epoch !== permEpoch) {
    const n = tile.count, u32 = new Uint32Array(n * 2);
    for (let d = 0; d < n; d++) ((u32[d * 2] = srcStart[d]), (u32[d * 2 + 1] = srcCount[d]));
    const off = W.bm_palloc(u32.byteLength);
    if (!off) throw new Error('wasm arena exhausted');
    new Uint32Array(W.memory.buffer, off, n * 2).set(u32);
    c = tile.wasmRngCache = { srcStart, srcCount, epoch: permEpoch, off };
  }
  return c.off;
}
function maybeTrimPersistent(W) {
  if (W.bm_perm_bytes() > 256 * 1024 * 1024) ((W.bm_preset(), permEpoch++));
}
// One bm_collide_tile call per tile: broad-phase candidates, segBox pruning and
// the Moller-Trumbore narrow phase all run in the kernel; returns the tile's
// contribution to the global best.
function collideTileWasm(self, tile, boxes, prev, cur, n, bestIn) {
  const W = buildingsWasm();
  if (!W) throw new Error('wasm not ready');
  const sx = tile.mesh.scale.x || 1;
  const geom = tile.mesh.geometry, pos = geom.attributes.position, arr = pos.array;
  const index = tile.faceStart ? geom.index?.array : null;
  maybeTrimPersistent(W);
  const arrOff = uploadF32(tile, 'wasmArrCache', arr, W, pos.version ?? 0);
  const rngOff = uploadRanges(tile, index, W);
  const idxOff = index ? uploadIndexU32(tile, index, W, geom.index?.version ?? 0) : 0;
  const boxesLen = tile.count * 6;
  W.bm_reset();
  const prevOff = W.bm_alloc(n * 24), curOff = W.bm_alloc(n * 24), boxesOff = W.bm_alloc(boxesLen * 4), outOff = W.bm_alloc(32);
  if (!prevOff || !curOff || !boxesOff || !outOff) throw new Error('wasm arena exhausted');
  const buf = W.memory.buffer;
  new Float64Array(buf, prevOff, n * 3).set(prev);
  const curView = new Float64Array(buf, curOff, n * 3);
  for (let i = 0; i < n; i++) ((curView[i * 3] = cur[i].x), (curView[i * 3 + 1] = cur[i].y), (curView[i * 3 + 2] = cur[i].z));
  new Float32Array(buf, boxesOff, boxesLen).set(boxes);
  const best = W.bm_collide_tile(n, prevOff, curOff, boxesOff, tile.count, rngOff, arrOff, idxOff, tile.wx, tile.wz,
    sx, self.pad, self.broad ? 1 : 0, bestIn, outOff);
  const out = new DataView(W.memory.buffer, outOff, 32);
  return { best, building: out.getUint32(8, true), point: out.getUint32(12, true), face: out.getInt32(16, true),
    cn: out.getUint32(20, true), checks: out.getUint32(24, true) };
}

export function buildingBoxes(tile) {
  const pos = tile.mesh.geometry.attributes.position, arr = pos.array, ver = pos.version ?? 0;
  if (tile.cb && tile.cbVer === ver) return tile.cb;
  const W = buildingsWasm();
  if (W) {
    try {
      maybeTrimPersistent(W);
      const n = tile.count, arrOff = uploadF32(tile, 'wasmArrCache', arr, W, ver), rngOff = uploadRanges(tile, null, W);
      W.bm_reset();
      const boxesOff = W.bm_alloc(n * 24);
      if (!boxesOff) throw new Error('wasm arena exhausted');
      const maxY = W.bm_boxes(n, arrOff, rngOff, boxesOff);
      const b = new Float32Array(new Float32Array(W.memory.buffer, boxesOff, n * 6));
      tile.cb = b; tile.cbVer = ver; tile.cbMaxY = maxY; return b;
    } catch {
      // arena exhausted: fall through to the JS loop below
    }
  }
  const n = tile.count, b = new Float32Array(n * 6); let maxY = -1e9;
  for (let d = 0; d < n; d++) {
    let x0 = 1e9, y0 = 1e9, z0 = 1e9, x1 = -1e9, y1 = -1e9, z1 = -1e9;
    for (let v = tile.bStart[d], e = v + tile.bCount[d]; v < e; v++) {
      const x = arr[v * 3], y = arr[v * 3 + 1], z = arr[v * 3 + 2];
      if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; if (z < z0) z0 = z; if (z > z1) z1 = z;
    }
    b.set([x0, y0, z0, x1, y1, z1], d * 6); if (y1 > maxY) maxY = y1;
  }
  tile.cb = b; tile.cbVer = ver; tile.cbMaxY = maxY; return b;
}

// segment p0 -> p0 + d against the box (slab test), padded
export function segBox(px, py, pz, dx, dy, dz, b, o, pad) {
  let t0 = 0, t1 = 1;
  for (let k = 0; k < 3; k++) {
    const p = k === 0 ? px : k === 1 ? py : pz, d = k === 0 ? dx : k === 1 ? dy : dz, lo = b[o + k] - pad, hi = b[o + 3 + k] + pad;
    if (Math.abs(d) < 1e-9) { if (p < lo || p > hi) return false; continue; }
    let a = (lo - p) / d, c = (hi - p) / d; if (a > c) { const s = a; a = c; c = s; }
    if (a > t0) t0 = a; if (c < t1) t1 = c; if (t0 > t1) return false;
  }
  return true;
}

// Moller-Trumbore, segment form: does p + t d (0 <= t <= 1) cross the triangle at vertices i, j, k of arr?
export function segTri(px, py, pz, dx, dy, dz, arr, i, j, k) {
  return triTime(px, py, pz, dx, dy, dz, arr, i, j, k) !== Infinity;
}
function triTime(px, py, pz, dx, dy, dz, arr, i, j, k) {
  const ax = arr[i * 3], ay = arr[i * 3 + 1], az = arr[i * 3 + 2];
  const e1x = arr[j * 3] - ax, e1y = arr[j * 3 + 1] - ay, e1z = arr[j * 3 + 2] - az, e2x = arr[k * 3] - ax, e2y = arr[k * 3 + 1] - ay, e2z = arr[k * 3 + 2] - az;
  const hx = dy * e2z - dz * e2y, hy = dz * e2x - dx * e2z, hz = dx * e2y - dy * e2x, det = e1x * hx + e1y * hy + e1z * hz;
  if (Math.abs(det) < 1e-12) return Infinity;
  const inv = 1 / det, sx = px - ax, sy = py - ay, sz = pz - az, u = (sx * hx + sy * hy + sz * hz) * inv;
  if (u < 0 || u > 1) return Infinity;
  const qx = sy * e1z - sz * e1y, qy = sz * e1x - sx * e1z, qz = sx * e1y - sy * e1x, v = (dx * qx + dy * qy + dz * qz) * inv;
  if (v < 0 || u + v > 1) return Infinity;
  const t = (e2x * qx + e2y * qy + e2z * qz) * inv; return t >= 0 && t <= 1 ? t : Infinity;
}

// Dense wing & fuselage stations so trees cannot slip between sparse wingtip/nose points.
export function expandSpanPoints(points) {
  const out = points.map((p) => p.clone());
  let left = null, right = null, nose = null, tail = null;
  for (const p of points) {
    if (!left || p.z < left.z) left = p;
    if (!right || p.z > right.z) right = p;
    if (!nose || p.x > nose.x) nose = p;
    if (!tail || p.x < tail.x) tail = p;
  }
  const addLine = (a, b, steps) => {
    if (!a || !b || a.distanceToSquared(b) < 4) return;
    for (let i = 1; i < steps; i++) out.push(a.clone().lerp(b, i / steps));
  };
  if (left && right) {
    const mid = new THREE.Vector3((left.x + right.x) * 0.5, (left.y + right.y) * 0.5, 0);
    const wingSteps = Math.max(3, Math.min(8, Math.ceil(Math.abs(right.z - left.z) / 3.5)));
    addLine(left, mid, wingSteps);
    addLine(mid, right, wingSteps);
  }
  if (nose && tail) {
    const fuseSteps = Math.max(3, Math.min(8, Math.ceil(Math.abs(nose.x - tail.x) / 4.5)));
    addLine(tail, nose, fuseSteps);
  }
  return out;
}

export class BuildingCollider {
  // points: airframe points relative to the CG (flight-model frame); pad: metres of skin around each
  constructor(points = COLLIDE_POINTS, pad = PAD) { this.points = points; this.pad = pad; this.prev = null; this.pts = points.map(() => new THREE.Vector3()); this.hit = null; this.checks = 0; this.broad = true; this.cand = new Int32Array(256); }
  reset() { this.prev = null; this.hasPrev = false; }
  // tiles: Buildings.tiles (Map); fdm: pos, quat. Returns the earliest hard-point intersection and its surface normal, else null.
  test(tiles, fdm) {
    const P = this.points, n = P.length;
    if (!this.prev) this.prev = new Float64Array(n * 3);
    const cur = this.pts, prev = this.prev, fresh = !this.hasPrev; let teleport = false;
    for (let i = 0; i < n; i++) cur[i].copy(P[i]).applyQuaternion(fdm.quat).add(fdm.pos);
    if (fresh) teleport = true; else if (Math.hypot(cur[0].x - prev[0], cur[0].y - prev[1], cur[0].z - prev[2]) > 250) teleport = true;
    let result = null, best = Infinity, nx = 0, ny = 0, nz = 0;
    if (!teleport) {
      for (const tile of tiles.values()) {
        if (!tile.mesh || !tile.sited || tile.uploaded === false || !tile.bStart || !tile.count) continue;
        const sx = tile.mesh.scale.x || 1;
        if (Math.abs(fdm.pos.x - tile.wx) > (tile.W || 1500) * 0.5 * sx + 400 || Math.abs(fdm.pos.z - tile.wz) > (tile.H || 1500) * 0.5 + 400) continue;
        const geom = tile.mesh.geometry, boxes = buildingBoxes(tile), arr = geom.attributes.position.array;
        const index = tile.faceStart ? geom.index?.array : null;
        if (fdm.pos.y - 20 > tile.cbMaxY) continue; // above every roof in the tile
        const W = buildingsWasm();
        if (W) {
          try {
            const r = collideTileWasm(this, tile, boxes, prev, cur, n, best);
            this.checks += r.checks;
            if (this.broad && !r.cn) continue; // broad phase pruned every building in this tile
            if (r.best < best) {
              best = r.best;
              const o = r.point * 3, x0 = (prev[o] - tile.wx) / sx, y0 = prev[o + 1], z0 = prev[o + 2] - tile.wz,
                dx = (cur[r.point].x - tile.wx) / sx - x0, dy = cur[r.point].y - y0, dz = cur[r.point].z - tile.wz - z0;
              result = { tile, building: r.building, point: r.point, at: r.best };
              nx = ny = nz = 0;
              if (r.face >= 0) {
                const a = (index ? index[r.face] : r.face) * 3, b2 = (index ? index[r.face + 1] : r.face + 1) * 3,
                  c2 = (index ? index[r.face + 2] : r.face + 2) * 3;
                const ux = (arr[b2] - arr[a]) * sx, uy = arr[b2 + 1] - arr[a + 1], uz = arr[b2 + 2] - arr[a + 2];
                const vx = (arr[c2] - arr[a]) * sx, vy = arr[c2 + 1] - arr[a + 1], vz = arr[c2 + 2] - arr[a + 2];
                nx = uy * vz - uz * vy; ny = uz * vx - ux * vz; nz = ux * vy - uy * vx;
                if (nx * dx * sx + ny * dy + nz * dz > 0) { nx = -nx; ny = -ny; nz = -nz; }
              }
            }
            if (best === 0) break;
            continue;
          } catch {
            // arena exhausted or loader race: run the JS sweep below for this tile
          }
        }
        let cn = tile.count, cand = null;
        if (this.broad) {
          let ax0 = 1e9, ay0 = 1e9, az0 = 1e9, ax1 = -1e9, ay1 = -1e9, az1 = -1e9;
          for (let i = 0; i < n; i++) {
            const o = i * 3, px = (prev[o] - tile.wx) / sx, pz = prev[o + 2] - tile.wz, qx = (cur[i].x - tile.wx) / sx, qz = cur[i].z - tile.wz, py = prev[o + 1], qy = cur[i].y;
            if (px < ax0) ax0 = px; if (px > ax1) ax1 = px; if (qx < ax0) ax0 = qx; if (qx > ax1) ax1 = qx;
            if (py < ay0) ay0 = py; if (py > ay1) ay1 = py; if (qy < ay0) ay0 = qy; if (qy > ay1) ay1 = qy;
            if (pz < az0) az0 = pz; if (pz > az1) az1 = pz; if (qz < az0) az0 = qz; if (qz > az1) az1 = qz;
          }
          const m = this.pad + 1e-6; ax0 -= m; ay0 -= m; az0 -= m; ax1 += m; ay1 += m; az1 += m;
          if (this.cand.length < tile.count) this.cand = new Int32Array(tile.count * 2);
          cand = this.cand; cn = 0;
          for (let d = 0, o = 0; d < tile.count; d++, o += 6) if (boxes[o] <= ax1 && boxes[o + 3] >= ax0 && boxes[o + 1] <= ay1 && boxes[o + 4] >= ay0 && boxes[o + 2] <= az1 && boxes[o + 5] >= az0) cand[cn++] = d;
          if (!cn) continue;
        }
        for (let i = 0; i < n; i++) {
          const p = cur[i], o = i * 3;
          const x0 = (prev[o] - tile.wx) / sx, y0 = prev[o + 1], z0 = prev[o + 2] - tile.wz, dx = (p.x - tile.wx) / sx - x0, dy = p.y - y0, dz = p.z - tile.wz - z0;
          const pad = this.pad;
          for (let c = 0; c < cn; c++) {
            const d = cand ? cand[c] : c;
            this.checks++;
            if (!segBox(x0, y0, z0, dx, dy, dz, boxes, d * 6, pad)) continue;
            const s = index ? tile.faceStart[d] : tile.bStart[d], e = s + (index ? tile.faceCount[d] : tile.bCount[d]);
            let at = Infinity, face = -1;
            for (let v = s; v + 2 < e; v += 3) {
              const time = triTime(x0, y0, z0, dx, dy, dz, arr, index ? index[v] : v, index ? index[v + 1] : v + 1, index ? index[v + 2] : v + 2);
              if (time < at) { at = time; face = v; }
            }
            // A refit can put a hard point already inside a mesh.
            if (face < 0 && x0 > boxes[d * 6] && x0 < boxes[d * 6 + 3] && z0 > boxes[d * 6 + 2] && z0 < boxes[d * 6 + 5] && y0 > boxes[d * 6 + 1] + 2 && y0 < boxes[d * 6 + 4] - 2 && this.insideCheck(arr, s, e, x0, y0, z0, index)) at = 0;
            if (at >= best) continue;
            best = at; result = { tile, building: d, point: i, at };
            nx = ny = nz = 0;
            if (face >= 0) {
              const a = (index ? index[face] : face) * 3, b = (index ? index[face + 1] : face + 1) * 3, c = (index ? index[face + 2] : face + 2) * 3;
              const ux = (arr[b] - arr[a]) * sx, uy = arr[b + 1] - arr[a + 1], uz = arr[b + 2] - arr[a + 2];
              const vx = (arr[c] - arr[a]) * sx, vy = arr[c + 1] - arr[a + 1], vz = arr[c + 2] - arr[a + 2];
              nx = uy * vz - uz * vy; ny = uz * vx - ux * vz; nz = ux * vy - uy * vx;
              if (nx * dx * sx + ny * dy + nz * dz > 0) { nx = -nx; ny = -ny; nz = -nz; }
            }
          }
        }
        if (best === 0) break;
      }
    }
    for (let i = 0; i < n; i++) { prev[i * 3] = cur[i].x; prev[i * 3 + 1] = cur[i].y; prev[i * 3 + 2] = cur[i].z; }
    if (result) {
      result.position = this.prevPos.clone().lerp(fdm.pos, result.at);
      result.normal = new THREE.Vector3(nx, ny, nz).normalize();
      // Enriched impact telemetry for real-time building destruction & physics
      const speed = fdm.vel ? fdm.vel.length() : 0;
      const mass = fdm.mass || 14000;
      result.buildingIdx = result.building;
      result.hitPoint = result.position;
      result.hitNormal = result.normal;
      result.impactSpeed = speed;
      result.kineticEnergy = 0.5 * mass * speed * speed;
    }
    (this.prevPos ??= new THREE.Vector3()).copy(fdm.pos);
    this.hasPrev = true; this.hit = result; return result;
  }
  // Recompute a single building's live bounding box immediately after breach/collapse
  // and invalidate WASM buffers so sliding debris & aircraft collide with the real rubble pile.
  updateBuildingBox(tile, d) {
    if (!tile || !tile.mesh || (!tile.cb && !tile.boxes) || d < 0 || d >= tile.count) return false;
    const pos = tile.mesh.geometry?.attributes?.position;
    if (!pos) return false;
    const arr = pos.array;
    const s = tile.bStart[d], c = tile.bCount[d];
    if (c <= 0) return false;
    let x0 = Infinity, y0 = Infinity, z0 = Infinity, x1 = -Infinity, y1 = -Infinity, z1 = -Infinity;
    for (let i = s, e = s + c; i < e; i++) {
      const o = i * 3;
      const x = arr[o], y = arr[o + 1], z = arr[o + 2];
      if (x < x0) x0 = x; if (x > x1) x1 = x;
      if (y < y0) y0 = y; if (y > y1) y1 = y;
      if (z < z0) z0 = z; if (z > z1) z1 = z;
    }
    const bo = d * 6;
    // Runtime tiles use cb, not boxes. Only advance the cached version when
    // this was the sole geometry edit since its last full calculation.
    if (tile.cb && tile.cbVer === (pos.version ?? 0) - 1) {
      tile.cb.set([x0, y0, z0, x1, y1, z1], bo);
      tile.cbVer = pos.version;
      // A stale high maximum is conservative; lowering it here could exclude
      // another taller building in the same tile from collision detection.
      tile.cbMaxY = Math.max(tile.cbMaxY ?? -Infinity, y1);
    }
    if (tile.boxes) tile.boxes.set([x0, y0, z0, x1, y1, z1], bo);
    // The deform/reset path edits this building's contiguous vertices only.
    // Update that slice in an existing WASM tile buffer when it represents the
    // immediately preceding version; otherwise force a full copy on next use.
    const cache = tile.wasmArrCache, ver = pos.version ?? 0, W = buildingsWasm();
    if (cache) {
      if (W && cache.src === arr && cache.epoch === permEpoch && cache.ver === ver - 1) {
        try {
          new Float32Array(W.memory.buffer, cache.off + s * 12, c * 3).set(arr.subarray(s * 3, (s + c) * 3));
          cache.ver = ver;
        } catch { cache.ver = -1; }
      } else cache.ver = -1;
    }
    if (tile.wasmBoxCache) tile.wasmBoxCache = null;
    return true;
  }
  // ray up from the point: an odd number of roof/floor crossings means inside the building
  insideCheck(arr, s, e, x, y, z, index) {
    let c = 0;
    for (let v = s; v + 2 < e; v += 3) if (segTri(x, y, z, 0, 400, 0, arr, index ? index[v] : v, index ? index[v + 1] : v + 1, index ? index[v + 2] : v + 2)) c++;
    return c % 2 === 1;
  }
}
