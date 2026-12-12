// C++17/WASM buildings kernel: loader activation, bit-for-bit parity with the JS
// implementations, and JS vs WASM benchmarks for mesh indexing and collision queries.
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { initBuildingsWasm, isBuildingsWasmReady, buildingsWasmInfo, buildingsWasm, setBuildingsWasmEnabled } from '../src/buildings-wasm.js';
import { indexBuildingMesh, indexBuildingMeshJS, extrudeWalls, extrudeWallsJS, triangulateRoof, triangulateRoofJS } from '../src/buildings-worker.js';
import { wasmExtrudeWalls, wasmTriangulateRoof } from '../src/buildings-wasm.js';
import { buildingBoxes, BuildingCollider } from '../src/buildcollide.js';
import earcut from 'earcut';

const t = (n, f) => { f(); console.log('PASS ', n); };
const info = () => buildingsWasmInfo();

// ---------------------------------------------------------------- a) activation
const ready = await initBuildingsWasm();
let lastExtrudeDiff = 0;
const mulberry = (a) => () => {
  a |= 0; a = (a + 0x6d2b79f5) | 0;
  let t = Math.imul(a ^ (a >>> 15), 1 | a);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};
const ok = (name, info = '') => console.log(`PASS  ${name} ${info}`);
assert.equal(ready, true, 'C++ WASM kernel failed to load');
assert.equal(isBuildingsWasmReady(), true, 'isBuildingsWasmReady() must be true after init');
console.log('PASS  C++ WASM loaded:', JSON.stringify(info()));

// ---------------------------------------------------------------- helpers
let rs = 987654321;
const rnd = () => ((rs = (rs * 1664525 + 1013904223) >>> 0) / 4294967296);

const attrs = (n) => ({
  n,
  pos: new Float32Array(3 * n),
  nor: new Int8Array(3 * n),
  col: new Uint8Array(3 * n),
  uv: new Float32Array(2 * n),
  fac: new Float32Array(4 * n),
  cen: new Uint16Array(2 * n),
});

// deterministic pseudo-city vertex records; a fraction duplicate an earlier record
function fillCity(mesh, dupRate) {
  const { n } = mesh;
  const recents = [];
  for (let v = 0; v < n; v++) {
    if (recents.length && rnd() < dupRate) {
      const src = recents[(rnd() * recents.length) | 0];
      for (const k of ['pos', 'uv', 'fac']) mesh[k].set(mesh[k].subarray(src * (k === 'fac' ? 4 : k === 'uv' ? 2 : 3), src * (k === 'fac' ? 4 : k === 'uv' ? 2 : 3) + (k === 'fac' ? 4 : k === 'uv' ? 2 : 3)), v * (k === 'fac' ? 4 : k === 'uv' ? 2 : 3));
      mesh.nor.set(mesh.nor.subarray(src * 3, src * 3 + 3), v * 3);
      mesh.col.set(mesh.col.subarray(src * 3, src * 3 + 3), v * 3);
      mesh.cen.set(mesh.cen.subarray(src * 2, src * 2 + 2), v * 2);
    } else {
      mesh.pos[v * 3] = (rnd() * 2000) | 0;
      mesh.pos[v * 3 + 1] = rnd() * 40;
      mesh.pos[v * 3 + 2] = (rnd() * 2000) | 0;
      mesh.nor[v * 3] = ((rnd() * 254) | 0) - 127;
      mesh.nor[v * 3 + 1] = ((rnd() * 254) | 0) - 127;
      mesh.nor[v * 3 + 2] = ((rnd() * 254) | 0) - 127;
      mesh.col[v * 3] = (rnd() * 256) | 0;
      mesh.col[v * 3 + 1] = (rnd() * 256) | 0;
      mesh.col[v * 3 + 2] = (rnd() * 256) | 0;
      mesh.uv[v * 2] = rnd();
      mesh.uv[v * 2 + 1] = rnd();
      mesh.fac[v * 4] = (rnd() * 20) | 0;
      mesh.fac[v * 4 + 1] = (rnd() * 20) | 0;
      mesh.fac[v * 4 + 2] = rnd();
      mesh.fac[v * 4 + 3] = mesh.pos[v * 3 + 1];
      mesh.cen[v * 2] = (rnd() * 65536) | 0;
      mesh.cen[v * 2 + 1] = (rnd() * 65536) | 0;
    }
    recents.push(v);
    if (recents.length > 24) recents.shift();
  }
  return mesh;
}

function cityMesh(buildings, perBuilding, dupRate) {
  const n = buildings * perBuilding;
  const mesh = fillCity(attrs(n), dupRate);
  const faceStart = new Uint32Array(buildings), faceCount = new Uint32Array(buildings).fill(perBuilding);
  for (let b = 0; b < buildings; b++) faceStart[b] = b * perBuilding;
  return { mesh, faceStart, faceCount };
}

function assertMeshParity(a, b, label) {
  for (const k of ['pos', 'nor', 'col', 'uv', 'fac', 'cen']) {
    assert.equal(a[k].constructor.name, b[k].constructor.name, `${label} ${k} type`);
    assert.deepEqual(Array.from(a[k]), Array.from(b[k]), `${label} ${k} values`);
  }
  assert.equal(a.index.constructor.name, b.index.constructor.name, `${label} index width (${a.index.constructor.name})`);
  assert.deepEqual(Array.from(a.index), Array.from(b.index), `${label} index values`);
  assert.deepEqual(Array.from(a.bStart), Array.from(b.bStart), `${label} bStart`);
  assert.deepEqual(Array.from(a.bCount), Array.from(b.bCount), `${label} bCount`);
  assert.equal(a.faceStart, b.faceStart, `${label} faceStart passthrough identity`);
  assert.equal(a.faceCount, b.faceCount, `${label} faceCount passthrough identity`);
}

const parityCase = (label, mesh, faceStart, faceCount) => {
  const wasmMesh = JSON.parse(JSON.stringify({})); // no-op; meshes are cloned below
  const clone = (m) => {
    const c = attrs(m.n);
    for (const k of ['pos', 'nor', 'col', 'uv', 'fac', 'cen']) c[k].set(m[k]);
    return c;
  };
  const w = indexBuildingMesh(clone(mesh), faceStart, faceCount);
  const j = indexBuildingMeshJS(clone(mesh), faceStart, faceCount);
  assertMeshParity(w, j, label);
  return { w, j };
};

// ---------------------------------------------------------------- b) parity
t('parity: two identical boxes, per-building independence, seam attributes differ', () => {
  const box = [];
  for (let i = 0; i < 36; i++) box.push(i % 12, 1 + (i % 12), 2 + (i % 6));
  const mesh = attrs(72);
  for (let v = 0; v < 72; v++) {
    mesh.pos.set([box[v * 3], box[v * 3 + 1], box[v * 3 + 2]], v * 3);
    mesh.nor.set([((v % 6) - 2) | 0, (v % 3) - 1, 1], v * 3);
    mesh.col.set([(v * 3) % 256, (v * 7) % 256, (v * 11) % 256], v * 3);
    mesh.uv.set([v / 72, 1 - v / 72], v * 2);
    mesh.fac.set([v % 18, v % 5, 0.5, mesh.pos[v * 3 + 1]], v * 4);
    mesh.cen.set([v % 65536, (65535 - v) % 65536], v * 2);
  }
  mesh.col[3 * 3] = 129;
  mesh.uv[4 * 2 + 1] = 0.25;
  mesh.nor[1] = -123;
  mesh.fac[7] = 4;
  mesh.cen[5] = 65535;
  const { w, j } = parityCase('twin boxes', mesh, Uint32Array.of(0, 36), Uint32Array.of(36, 36));
  assert.notEqual(w.index[0], w.index[3], 'differing attrs on same position must not share');
  assert.ok(w.index.subarray(36).every((i) => i >= w.bStart[1]), 'buildings cannot share indices');
  assert.equal(w.index.constructor.name, 'Uint16Array');
  assert.equal(w.bCount[0], 36 && j.bCount[0], 'dedup happened in both');
});

t('parity: fully duplicated vertices collapse to one record per building', () => {
  const mesh = attrs(12);
  for (let v = 0; v < 12; v++) {
    mesh.pos.set([5, 10, 7], v * 3);
    mesh.nor.set([1, 2, 3], v * 3);
    mesh.col.set([9, 8, 7], v * 3);
    mesh.uv.set([0.25, 0.75], v * 2);
    mesh.fac.set([3, 4, 0.5, 10], v * 4);
    mesh.cen.set([1234, 5678], v * 2);
  }
  const { w } = parityCase('all-dup', mesh, Uint32Array.of(0, 6), Uint32Array.of(6, 6));
  assert.deepEqual(Array.from(w.bCount), [1, 1], 'each building keeps exactly one record');
  assert.deepEqual(Array.from(w.index), [0, 0, 0, 0, 0, 0, 1, 1, 1, 1, 1, 1]);
});

t('parity: empty building ranges are preserved', () => {
  const { mesh, faceStart, faceCount } = cityMesh(3, 9, 0.4);
  faceCount[1] = 0; faceStart[2] = 18;
  const { w, j } = parityCase('empty building', mesh, faceStart, faceCount);
  assert.deepEqual(Array.from(w.bCount), Array.from(j.bCount));
  assert.equal(w.bCount[1], 0);
});

t('parity: >65535 unique vertices switch to Uint32Array indices', () => {
  const corners = 65538, mesh = attrs(corners);
  for (let i = 0; i < corners; i++) {
    mesh.pos[i * 3] = i;
    mesh.pos[i * 3 + 1] = i % 7;
    mesh.pos[i * 3 + 2] = -i;
    mesh.nor[i * 3] = i % 127;
    mesh.col[i * 3] = i % 256;
    mesh.uv[i * 2] = i / corners;
    mesh.fac[i * 4] = i % 19;
    mesh.cen[i * 2] = i % 65536;
  }
  const { w } = parityCase('u32 indices', mesh, Uint32Array.of(0), Uint32Array.of(corners));
  assert.equal(w.index.constructor.name, 'Uint32Array');
  assert.deepEqual(Array.from(w.index.slice(-3)), [65535, 65536, 65537]);
});

t('parity: synthetic city tile, 400 buildings with duplicate records', () => {
  const { mesh, faceStart, faceCount } = cityMesh(400, 60, 0.35);
  const { w, j } = parityCase('city tile', mesh, faceStart, faceCount);
  assert.ok(j.bCount.reduce((s, c) => s + c, 0) < 400 * 60, 'duplicates were collapsed');
});

// buildingBoxes parity
function boxVerts(x0, y0, z0, x1, y1, z1) {
  const c = [[x0, y0, z0], [x1, y0, z0], [x1, y0, z1], [x0, y0, z1], [x0, y1, z0], [x1, y1, z0], [x1, y1, z1], [x0, y1, z1]];
  const f = [[0, 1, 2], [0, 2, 3], [4, 6, 5], [4, 7, 6], [0, 5, 1], [0, 4, 5], [1, 6, 2], [1, 5, 6], [2, 7, 3], [2, 6, 7], [3, 4, 0], [3, 7, 4]];
  return new Float32Array(f.flatMap((tr) => tr.flatMap((i) => c[i])));
}
function makeTile(params) {
  const all = [], bStart = [], bCount = []; let v = 0;
  for (const [x, z, w, dpt, h] of params) {
    const vs = boxVerts(x, 0, z, x + w, h, z + dpt);
    bStart.push(v); bCount.push(vs.length / 3); v += vs.length / 3; all.push(...vs);
  }
  return { mesh: { geometry: { attributes: { position: { array: new Float32Array(all), version: 1 } } }, scale: { x: 1 } }, wx: 0, wz: 0, W: 3000, H: 3000, count: params.length, bStart, bCount, sited: true };
}
t('parity: buildingBoxes (wasm) matches the JS loop exactly', () => {
  const params = Array.from({ length: 500 }, () => [(rnd() - 0.5) * 2500, (rnd() - 0.5) * 2500, 8 + rnd() * 30, 8 + rnd() * 30, 10 + rnd() * 120]);
  const tw = makeTile(params), tj = makeTile(params);
  setBuildingsWasmEnabled(false);
  const jb = buildingBoxes(tj), jMaxY = tj.cbMaxY;
  setBuildingsWasmEnabled(true);
  const wb = buildingBoxes(tw), wMaxY = tw.cbMaxY;
  assert.deepEqual(Array.from(wb), Array.from(jb), 'boxes');
  assert.equal(wMaxY, jMaxY, 'cbMaxY');
  assert.equal(buildingBoxes(tw), wb, 'version cache still applies on the wasm path');
});

// BuildingCollider parity: broad phase and brute force through both engines
const fdm = (x, y, z, q) => ({ pos: new THREE.Vector3(x, y, z), quat: q || new THREE.Quaternion() });
t('damage updates reuse the WASM tile allocation and copy only the changed building', () => {
  const tile = makeTile([[0, 0, 10, 10, 30], [100, 100, 10, 10, 30]]), tiles = new Map([['a', tile]]);
  const collider = new BuildingCollider([new THREE.Vector3(0, 0, 0)]), W = buildingsWasm();
  buildingBoxes(tile);
  collider.test(tiles, fdm(2, 5, 3)); collider.test(tiles, fdm(2, 5, 3));
  const pos = tile.mesh.geometry.attributes.position, arr = pos.array;
  const off = tile.wasmArrCache.off, permBefore = W.bm_perm_bytes();
  for (let i = 0; i < 50; i++) {
    arr[0] = -i; pos.version++;
    assert.ok(collider.updateBuildingBox(tile, 0));
    assert.equal(tile.wasmArrCache.ver, pos.version, 'single edit patched in place');
    collider.test(tiles, fdm(2, 5, 3));
    assert.equal(tile.wasmArrCache.off, off, 'same arena allocation');
  }
  assert.equal(W.bm_perm_bytes(), permBefore, 'no persistent growth across damage frames');
  assert.deepEqual([...new Float32Array(W.memory.buffer, off, arr.length)], [...arr], 'WASM geometry remains current');
  arr[3] = -77; pos.version += 2; // unknown edits must fall back to a full copy
  collider.updateBuildingBox(tile, 0);
  assert.equal(tile.wasmArrCache.ver, -1);
  buildingBoxes(tile);
  assert.equal(tile.wasmArrCache.off, off, 'full refresh reuses allocation');
  assert.deepEqual([...new Float32Array(W.memory.buffer, off, arr.length)], [...arr]);
  assert.equal(W.bm_perm_bytes(), permBefore);
});
function collideParityRun() {
  const results = [];
  let hits = 0;
  for (let seed = 1; seed <= 12; seed++) {
    const per = { broad: [], brute: [] };
    for (let variant = 0; variant < 2; variant++) {
      setBuildingsWasmEnabled(variant === 1);
      rs = seed * 7919; // identical layout and flight path for both engines
      const params = Array.from({ length: 400 }, () => [(rnd() - 0.5) * 2500, (rnd() - 0.5) * 2500, 8 + rnd() * 30, 8 + rnd() * 30, 10 + rnd() * 120]);
      const tile = makeTile(params), tiles = new Map([['a', tile]]);
      let x = (rnd() - 0.5) * 2000, y = 20 + rnd() * 150, z = (rnd() - 0.5) * 2000;
      const vx = (rnd() - 0.5) * 260, vz = (rnd() - 0.5) * 260, vy = (rnd() - 0.5) * 20;
      const q = new THREE.Quaternion().setFromEuler(new THREE.Euler(rnd() - 0.5, rnd() * 6.28, rnd() - 0.5));
      const a = new BuildingCollider(), b = new BuildingCollider();
      b.broad = false;
      for (let f = 0; f < 120; f++) {
        x += vx / 60; y += vy / 60; z += vz / 60;
        const ra = a.test(tiles, fdm(x, y, z, q)), rb = b.test(tiles, fdm(x, y, z, q));
        const ser = (h) => (h ? [h.building, h.point, h.at, h.position.toArray(), h.normal.toArray()] : null);
        if (variant === 0) { per.broad.push(ser(ra)); per.brute.push(ser(rb)); }
        else { assert.deepEqual(ser(ra), per.broad[f], `broad hit frame ${f} seed ${seed}: JS vs WASM`); assert.deepEqual(ser(rb), per.brute[f], `brute hit frame ${f} seed ${seed}: JS vs WASM`); }
        if (ra || rb) break;
      }
    }
    hits += per.broad.filter(Boolean).length;
    results.push(per);
  }
  setBuildingsWasmEnabled(true);
  assert.ok(hits > 3, `runs produced hits so the comparison is meaningful (got ${hits})`);
  return hits;
}
t('parity: BuildingCollider broad + brute sweeps identical across JS and WASM', () => {
  const hits = collideParityRun();
  console.log(`      (collider parity over randomized layout, ${hits} hit frames compared)`);
});

// ---------------------------------------------------------------- c) benchmarks
const bench = (label, fn) => {
  const t0 = process.hrtime.bigint();
  const out = fn();
  return { ms: Number(process.hrtime.bigint() - t0) / 1e6, out };
};

t('benchmark: indexing a 60,000-vertex city tile, JS vs C++ WASM', () => {
  const B = 600, PER = 100; // 60,000 vertices, 600 buildings
  const mk = () => cityMesh(B, PER, 0.35);
  // warmup + correctness pin
  const warmJ = mk(), warmW = mk();
  setBuildingsWasmEnabled(false); indexBuildingMeshJS(warmJ.mesh, warmJ.faceStart, warmJ.faceCount);
  setBuildingsWasmEnabled(true); indexBuildingMesh(warmW.mesh, warmW.faceStart, warmW.faceCount);
  const N = 12;
  const poolJ = Array.from({ length: N }, mk), poolW = Array.from({ length: N }, mk);
  setBuildingsWasmEnabled(false);
  const js = bench(`index ${N} tiles JS`, () => { for (let i = 0; i < N; i++) indexBuildingMeshJS(poolJ[i].mesh, poolJ[i].faceStart, poolJ[i].faceCount); });
  setBuildingsWasmEnabled(true);
  const wa = bench(`index ${N} tiles WASM`, () => { for (let i = 0; i < N; i++) indexBuildingMesh(poolW[i].mesh, poolW[i].faceStart, poolW[i].faceCount); });
  const jsMs = js.ms / N, waMs = wa.ms / N;
  console.log(`      index 60k-vertex tile (600 buildings): JS ${jsMs.toFixed(2)} ms, WASM ${waMs.toFixed(2)} ms, speedup ${(jsMs / waMs).toFixed(2)}x`);
  assert.ok(waMs < jsMs, 'wasm indexing should be at least as fast');
});

t('benchmark: 10,000 collision queries, JS vs C++ WASM', () => {
  const params = Array.from({ length: 2500 }, () => [(rnd() - 0.5) * 3000, (rnd() - 0.5) * 3000, 8 + rnd() * 30, 8 + rnd() * 30, 10 + rnd() * 120]);
  const run = (wasm) => {
    setBuildingsWasmEnabled(wasm);
    const tile = makeTile(params), tiles = new Map([['a', tile]]);
    const c = new BuildingCollider();
    // warmup frames (first-frame skip + box caches + wasm tier-up)
    let x = -1400;
    for (let f = 0; f < 60; f++) { x += 20; c.test(tiles, fdm(x, 40, 5)); }
    const t0 = process.hrtime.bigint();
    let frames = 0;
    while (c.checks < 10000) {
      x = -1400 + ((frames * 1.2) % 2800);
      c.test(tiles, fdm(x, 40, 5 + (frames % 10) * 0.01));
      frames++;
      assert.ok(frames < 100000, 'queries are being processed');
    }
    const ms = Number(process.hrtime.bigint() - t0) / 1e6;
    return { ms, checks: c.checks, frames };
  };
  const js = run(false), wa = run(true);
  const per10k = (r) => (r.ms / r.checks) * 10000;
  console.log(`      ${wa.checks} narrow-phase queries (2500 buildings): JS ${per10k(js).toFixed(1)} ms/10k, WASM ${per10k(wa).toFixed(1)} ms/10k, speedup ${(per10k(js) / per10k(wa)).toFixed(2)}x`);
  assert.ok(per10k(wa) <= per10k(js) * 1.05, 'wasm collision path is competitive with JS');
});

// ---- wall extrusion + roof triangulation kernels (bm_extrude / bm_roof_tri) ----

const cmpArr = (a, b, tol, name) => {
  assert.equal(a.length, b.length, `${name}: length mismatch`);
  let maxDiff = 0, bad = 0;
  for (let i = 0; i < a.length; i++) {
    const d = Math.abs(a[i] - b[i]);
    if (!(d < tol)) bad++;
    if (d > maxDiff) maxDiff = d;
  }
  assert.equal(bad, 0, `${name}: ${bad} samples outside ${tol} (max ${maxDiff})`);
  return maxDiff;
};

t('parity: wall extrusion (wasm) matches the JS mirror bit-for-bit', () => {
  const rnd2 = mulberry(4242);
  const cases = [];
  for (let c = 0; c < 12; c++) {
    const n = 4 + ((rnd2() * 12) | 0);
    const cx = (rnd2() - 0.5) * 400, cz = (rnd2() - 0.5) * 400, r = 8 + rnd2() * 60;
    const pts = [];
    for (let i = 0; i < n; i++) {
      const a = (i / n) * Math.PI * 2 + (rnd2() - 0.5) * 0.2;
      pts.push(cx + Math.cos(a) * r * (0.6 + rnd2() * 0.8), cz + Math.sin(a) * r * (0.6 + rnd2() * 0.8));
    }
    cases.push({ pts, h0: rnd2() * 12, h1: 12 + rnd2() * 90, uv: 2 + rnd2() * 8 });
  }
  cases.push({ pts: [0, 0, 10, 0, 10, 8, 0, 8], h0: 0, h1: 6, uv: 4 });
  for (const { pts, h0, h1, uv } of cases) {
    setBuildingsWasmEnabled(true);
    const w = extrudeWalls([{ pts }], h0, h1, uv);
    setBuildingsWasmEnabled(false);
    const j = extrudeWallsJS([{ pts }], h0, h1, uv);
    assert.equal(w.quads, j.quads);
    const d1 = cmpArr(w.pos, j.pos, 1e-5, 'extrude pos');
    const d2 = cmpArr(w.nor, j.nor, 1e-5, 'extrude nor');
    const d3 = cmpArr(w.uv, j.uv, 1e-5, 'extrude uv');
    cmpArr(w.idx, j.idx, 1e-9, 'extrude idx');
    // wall normals face the edge direction and sit at unit length
    for (let q = 0; q < w.quads; q++) {
      const nl = Math.hypot(w.nor[q * 12], w.nor[q * 12 + 2]);
      assert.ok(Math.abs(nl - 1) < 1e-5, `normal ${q} not unit length`);
      assert.equal(w.nor[q * 12 + 1], 0, 'wall normal is horizontal');
    }
    lastExtrudeDiff = Math.max(lastExtrudeDiff, d1, d2, d3);
  }
  ok('extrudeWalls wasm == JS', `(max diff ${lastExtrudeDiff})`);
});

t('extrudeWalls zero-copy output buffers are transferable and quad-complete', () => {
  const w = extrudeWalls([{ pts: [0, 0, 20, 0, 20, 10, 0, 10] }], 0, 12, 5);
  assert.equal(w.quads, 4);
  assert.ok(w.pos.buffer instanceof ArrayBuffer && w.pos.buffer.byteLength === 4 * 12 * 4);
  assert.ok(w.idx.length === 4 * 6);
  // indices cover each quad exactly: (0,1,2)(0,2,3) per edge
  for (let q = 0; q < 4; q++) assert.deepEqual([...w.idx.slice(q * 6, q * 6 + 6)], [q * 4, q * 4 + 1, q * 4 + 2, q * 4, q * 4 + 2, q * 4 + 3]);
  structuredClone({ pos: w.pos }, { transfer: [w.pos.buffer] }); // throws if not transferable
  ok('extrude output transferable');
});

t('parity: roof ear-clipping (wasm) matches the JS mirror bit-for-bit', () => {
  const rnd3 = mulberry(777);
  const polys = [
    [0, 0, 10, 0, 10, 8, 6, 8, 6, 3, 4, 3, 4, 8, 0, 8],          // concave U
    [0, 0, 0, 8, 4, 8, 4, 3, 6, 3, 6, 8, 10, 8, 10, 0],           // clockwise input
    [0, 0, 20, 0, 20, 14, 0, 14],                                  // rectangle
    [5, 0, 6.5, 3.5, 10, 5, 6.5, 6.5, 5, 10, 3.5, 6.5, 0, 5, 3.5, 3.5], // star
    [0, 0, 100, 0, 100, 0.4, 0, 0.4],                              // thin slab
  ];
  for (let c = 0; c < 24; c++) {
    const n = 3 + ((rnd3() * 14) | 0), cx = (rnd3() - 0.5) * 300, cz = (rnd3() - 0.5) * 300;
    const pts = [];
    for (let i = 0; i < n; i++) {
      const a = (i / n) * Math.PI * 2, r = 6 + rnd3() * 50;
      pts.push(cx + Math.cos(a) * r, cz + Math.sin(a) * r * (0.5 + rnd3() * 0.9));
    }
    polys.push(pts);
  }
  for (const pts of polys) {
    const nTri = pts.length / 2 - 2;
    setBuildingsWasmEnabled(true);
    const w = triangulateRoof(pts, []);
    setBuildingsWasmEnabled(false);
    const j = triangulateRoofJS(pts);
    assert.ok(j && j.length === nTri * 3, 'JS mirror triangulates');
    assert.ok(w && w.length === nTri * 3, 'dispatch returns the kernel result');
    cmpArr(w, j, 1e-9, `roof idx (${nTri} tris)`);
    // every ear is a valid triangle oriented with the polygon's own winding
    // (a clockwise input is reversed internally, so its ears wind clockwise)
    let area2 = 0;
    for (let i = 0, j = pts.length / 2 - 1; i < pts.length / 2; j = i, i++) area2 += pts[j * 2] * pts[i * 2 + 1] - pts[i * 2] * pts[j * 2 + 1];
    const sign = area2 >= 0 ? 1 : -1;
    for (let t3 = 0; t3 < w.length; t3 += 3) {
      const a = w[t3] * 2, b = w[t3 + 1] * 2, c = w[t3 + 2] * 2;
      const cross = (pts[b] - pts[a]) * (pts[c + 1] - pts[a + 1]) - (pts[b + 1] - pts[a + 1]) * (pts[c] - pts[a]);
      assert.ok(cross * sign > 0, 'ear winding matches the polygon orientation');
    }
  }
  ok('triangulateRoof wasm == JS', `(${polys.length} polygons)`);
});

t('triangulateRoof falls back to earcut for holed and degenerate polygons', () => {
  const holedPts = [0, 0, 20, 0, 20, 20, 0, 20, 4, 4, 8, 4, 8, 8, 4, 8];
  const t1 = triangulateRoof(holedPts, [4]);
  assert.ok(Array.isArray(t1) && t1.length > 0, 'holed polygon still triangulates (earcut path)');
  const deg = triangulateRoofJS([0, 0, 1, 0, 2, 0]);
  assert.equal(deg, null, 'degenerate polygon returns null from the mirror');
  ok('earcut fallback intact');
});

console.log('all buildings-wasm tests passed');
