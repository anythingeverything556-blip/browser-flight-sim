// Zig WASM terrain kernels: exact parity against the JS reference
// (src/terrain-dem.js / terrain-worker.js) plus a JS-vs-WASM speed benchmark.
// Offline, no network.
import assert from 'node:assert/strict';
import { statSync } from 'node:fs';

globalThis.OffscreenCanvas = class { constructor(w, h) { this.width = w; this.height = h; } getContext() { return {}; } };

const { terrariumToHeights, demStats, setTerrainWasmEnabled } = await import('../src/terrain-dem.js');
const { isTerrainWasmReady, terrainWasmInfo } = await import('../src/terrain-wasm.js');
const { balancePhoto, terrainBuildMesh, terrainBuildMeshJS } = await import('../src/terrain-worker.js');
const { wasmTerrainBuildMesh, terrainMeshSizes } = await import('../src/terrain-wasm.js');
const { lat2ty, tx2lon, ty2lat } = await import('../src/geo.js');

const ok = (name, info = '') => console.log(`PASS  ${name} ${info}`);

// a) the Zig kernel is loaded and active
assert.equal(isTerrainWasmReady(), true, 'Zig terrain WASM should be ready in Node');
const info = terrainWasmInfo();
assert.ok(info && info.ready && info.kernel === 'zig-terrain');
const wasmBytes = statSync(new URL('../public/wasm/terrain_dem.wasm', import.meta.url)).size;
ok('zig wasm loaded and active', `(${wasmBytes} bytes on disk, ${(info.memoryBytes / 65536).toFixed(0)} wasm pages resident)`);

const encode = (h, N) => {
  const px = new Uint8ClampedArray(N * N * 4);
  for (let i = 0; i < N * N; i++) {
    const v = h[i] + 32768, r = Math.floor(v / 256), g = Math.floor(v % 256), b = Math.floor((v - Math.floor(v)) * 256);
    px[i * 4] = r; px[i * 4 + 1] = g; px[i * 4 + 2] = b; px[i * 4 + 3] = 255;
  }
  return px;
};

// Runs one tile through both paths and checks heights (< 1e-4 m) and demStats deltas.
const PARITY = [];
function parity(name, makeData, size, z, x, y) {
  setTerrainWasmEnabled(false);
  const before = { ...demStats };
  const js = terrariumToHeights(makeData(), size, z, x, y);
  const jsStats = { lines: demStats.lines - before.lines, borderSpikes: demStats.borderSpikes - before.borderSpikes, compactSpikes: demStats.compactSpikes - before.compactSpikes };
  setTerrainWasmEnabled(true);
  const before2 = { ...demStats };
  const wz = terrariumToHeights(makeData(), size, z, x, y);
  const wzStats = { lines: demStats.lines - before2.lines, borderSpikes: demStats.borderSpikes - before2.borderSpikes, compactSpikes: demStats.compactSpikes - before2.compactSpikes };
  setTerrainWasmEnabled(true);
  assert.equal(js.length, size * size);
  let maxDiff = 0, bad = 0;
  for (let i = 0; i < js.length; i++) {
    const d = Math.abs(js[i] - wz[i]);
    if (!(d < 1e-4)) bad++; // NaN-safe: counts NaN mismatches too
    if (d > maxDiff) maxDiff = d;
  }
  assert.equal(bad, 0, `${name}: ${bad} samples outside 1e-4 m (max ${maxDiff})`);
  assert.deepEqual(wzStats, jsStats, `${name}: demStats mismatch`);
  PARITY.push({ name, maxDiff, jsStats });
  ok(`parity ${name}`, `(max diff ${maxDiff} m; stats lines ${jsStats.lines} border ${jsStats.borderSpikes} compact ${jsStats.compactSpikes})`);
}

const terrain = (N, base = 5200) => {
  const h = new Float32Array(N * N);
  for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) h[y * N + x] = base + 380 * Math.sin(x / 38) + 300 * Math.cos(y / 51) + 2.1 * x + 1.4 * y;
  return h;
};
const withBand = (N, axis, lines, offsets, mutate) => {
  const h = mutate ? mutate() : terrain(N);
  lines.forEach((l, i) => { for (let k = 0; k < N; k++) h[axis ? k * N + l : l * N + k] += offsets[i]; });
  return h;
};

// b) parity cases ------------------------------------------------------------
const N = 256, Z = 14, X = 12146, Y = 6863; // z14 tile in the Himalaya (~8 m/px)

parity('normal terrain 256', () => encode(terrain(N), N), N, Z, X, Y);

// bathymetry: a z8 tile overlapping the [28.5,30.7]x[25.5,29.5] -133 m clamp
{
  const z = 8, x = Math.floor((25.8 + 180) / 360 * 256), y = Math.floor(lat2ty(29.7, z));
  const h = new Float32Array(N * N);
  for (let py = 0; py < N; py++) for (let px = 0; px < N; px++) {
    h[py * N + px] = (px % 5 < 3) ? 400 + 300 * Math.sin(px / 21) + 220 * Math.cos(py / 17) : -2000 - 900 * ((px * 7 + py * 3) % 61);
  }
  h[100 * N + 80] = 9000.5;  // > 9000 -> invalid -> filled by neighbours
  h[100 * N + 81] = -12000.5; // < -12000 -> invalid
  parity('bathymetry clamp + invalid pixels', () => encode(h, N), N, z, x, y);
}

// missing pixels: alpha < 250 scattered across a terrain tile
{
  const h = terrain(N);
  const px = encode(h, N);
  for (let i = 0; i < N * N; i += 29) px[i * 4 + 3] = 249;
  parity('missing (alpha<250) pixels', () => px.slice(), N, Z, X, Y);
}

// constant tile, some alpha holes; and a fully invalid tile
{
  const h = new Float32Array(N * N).fill(34);
  parity('constant tile', () => encode(h, N), N, Z, X, Y);
  const holey = encode(h, N);
  for (let i = 0; i < N * N; i += 11) holey[i * 4 + 3] = 0;
  parity('constant tile with holes', () => holey.slice(), N, Z, X, Y);
  const dead = new Float32Array(N * N * 4); // alpha 0 everywhere
  parity('fully invalid tile', () => dead.slice(), N, Z, X, Y);
}

// corrupt line bands (rows and columns), like the generator's split lines
parity('bad row + partly bad neighbour', () => encode(withBand(N, 0, [120, 121], [-14336, -4448]), N), N, Z, X, Y);
parity('even two-row split', () => encode(withBand(N, 0, [120, 121], [-7168, -7168]), N), N, Z, X, Y);
parity('three-row band', () => encode(withBand(N, 0, [119, 120, 121], [-3000, -9000, -5000]), N), N, Z, X, Y);
parity('bad column + partly bad neighbour', () => encode(withBand(N, 1, [90, 91], [-14336, -4448]), N), N, Z, X, Y);

// border spikes: corner spikes plus a 2x2 pit at the west edge
{
  const h = new Float32Array(N * N).fill(34);
  h[0] = 620; h[5 * N + 255] = 580;
  for (let y = 80; y < 82; y++) for (let x = 0; x < 2; x++) h[y * N + x] = -530;
  parity('border spikes', () => encode(h, N), N, Z, X, Y);
  // ...over varying ground (steep continuous ridge at the border must survive)
  const rg = new Float32Array(N * N);
  for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) rg[y * N + x] = 100 + y * 4 + 300 * Math.exp(-((x - 1) ** 2) / 5);
  parity('border ridge left alone', () => encode(rg, N), N, Z, X, Y);
}

// compact spikes: interior 2x2 pit and a 3x3 needle on sloped terrain (mpp <= 90)
{
  const h = terrain(N);
  for (let y = 100; y < 102; y++) for (let x = 130; x < 132; x++) h[y * N + x] = -530;
  for (let y = 60; y < 63; y++) for (let x = 60; x < 63; x++) h[y * N + x] += 3100;
  parity('compact spikes 2x2 + 3x3', () => encode(h, N), N, Z, X, Y);
}

// coarse tiles: mpp > 90 (single blur pass) and mpp > 120 (outlier pass 2 skipped)
parity('coarse z6 (mpp>90)', () => encode(terrain(N, 900), N), N, 6, 33, 22);
parity('coarse z3 (mpp>120) with bad row', () => encode(withBand(N, 0, [120], [-9000], () => terrain(N, 400)), N), N, 3, 4, 3);

// 512 tile with mixed artifacts
{
  const h = withBand(512, 1, [200, 201], [-6000, -2000], () => terrain(512));
  h[300 * 512 + 400] = 7600;
  parity('512 tile, column band + spike', () => encode(h, 512), 512, 13, 6073, 3431);
}

// 1024x1024: dynamic memory growth beyond the fixed 256/512 scratch sizing
{
  const big = 1024;
  const h = withBand(big, 0, [500], [-7000], () => terrain(big, 1500));
  parity('1024 tile (memory growth)', () => encode(h, big), big, 12, 3036, 1715);
  const after = terrainWasmInfo();
  assert.ok(after.memoryBytes > 16 * 1024 * 1024, `wasm memory should have grown for 1024 tiles (${after.memoryBytes} bytes)`);
  ok('wasm linear memory grew dynamically', `(${(after.memoryBytes / 1048576).toFixed(1)} MiB resident after 1024 tile)`);
}

// balancePhoto parity (max channel diff <= 1; observed 0) -------------------
const photoParity = (name, size, cells, refVals) => {
  const mk = () => {
    const px = new Uint8ClampedArray(size * size * 4);
    let s = 12345 + size;
    const rnd = () => (s = (s * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff;
    for (let i = 0; i < px.length; i += 4) {
      px[i] = 30 + rnd() * 200; px[i + 1] = 30 + rnd() * 200; px[i + 2] = 30 + rnd() * 200; px[i + 3] = 255;
    }
    return px;
  };
  const ref = new Float32Array(refVals);
  assert.equal(ref.length, cells * cells * 3);
  const a = mk(), b = mk();
  setTerrainWasmEnabled(false);
  balancePhoto(a, size, ref, cells);
  setTerrainWasmEnabled(true);
  balancePhoto(b, size, ref, cells);
  let maxDiff = 0;
  for (let i = 0; i < a.length; i++) {
    const d = Math.abs(a[i] - b[i]);
    if (d > maxDiff) maxDiff = d;
  }
  assert.ok(maxDiff <= 1, `${name}: max channel diff ${maxDiff}`);
  ok(`parity balancePhoto ${name}`, `(max channel diff ${maxDiff})`);
};
photoParity('256/cells16', 256, 16, Array.from({ length: 16 * 16 * 3 }, (_, i) => 60 + (i * 37) % 140));
photoParity('512/cells16', 512, 16, Array.from({ length: 16 * 16 * 3 }, (_, i) => 90 + (i * 53) % 100));
photoParity('64/cells1 plain ref', 64, 1, [207, 144, 186]);

// c) benchmark: 200x per path ------------------------------------------------
const timeIt = (fn, n, warm) => {
  for (let i = 0; i < warm; i++) fn();
  const t0 = performance.now();
  for (let i = 0; i < n; i++) fn();
  return (performance.now() - t0) / n;
};

const benchTile = () => {
  const h = terrain(N);
  for (let x = 0; x < N; x++) h[120 * N + x] += 4700; // corrupt band so the full repair pipeline runs
  h[64 * N + 200] = 8600; h[65 * N + 200] = 8600;
  return encode(h, N);
};
const benchPx = benchTile();
setTerrainWasmEnabled(false);
const jsDem = timeIt(() => terrariumToHeights(benchPx, N, Z, X, Y), 200, 20);
setTerrainWasmEnabled(true);
const wzDem = timeIt(() => terrariumToHeights(benchPx, N, Z, X, Y), 200, 20);

const photoOrig = (() => { const px = new Uint8ClampedArray(N * N * 4); let s = 99; const rnd = () => (s = (s * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff; for (let i = 0; i < px.length; i += 4) { px[i] = 30 + rnd() * 200; px[i + 1] = 30 + rnd() * 200; px[i + 2] = 30 + rnd() * 200; px[i + 3] = 255; } return px; })();
const photoRef = new Float32Array(16 * 16 * 3).map((_, i) => 60 + (i * 37) % 140);
const photoWork = new Uint8ClampedArray(N * N * 4);
setTerrainWasmEnabled(false);
const jsPhoto = timeIt(() => { photoWork.set(photoOrig); balancePhoto(photoWork, N, photoRef, 16); }, 200, 20);
setTerrainWasmEnabled(true);
const wzPhoto = timeIt(() => { photoWork.set(photoOrig); balancePhoto(photoWork, N, photoRef, 16); }, 200, 20);
setTerrainWasmEnabled(true);

const fmt = (ms) => `${ms.toFixed(3)} ms/tile`;
ok(`bench terrariumToHeights 256: JS ${fmt(jsDem)} vs Zig WASM ${fmt(wzDem)} -> ${(jsDem / wzDem).toFixed(2)}x`);
ok(`bench balancePhoto 256: JS ${fmt(jsPhoto)} vs Zig WASM ${fmt(wzPhoto)} -> ${(jsPhoto / wzPhoto).toFixed(2)}x`);


// ---- grid mesh builder parity (terrainBuildMesh) ----

const mkHeights = (N, base = 1200) => {
  const h = new Float32Array(N * N);
  for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) h[y * N + x] = base + 380 * Math.sin(x / 7) + 300 * Math.cos(y / 11) + 2.1 * x + 1.4 * y;
  return h;
};

function meshParity(name, N, spacing, skirt, skirtDepth) {
  const h = mkHeights(N);
  setTerrainWasmEnabled(true);
  const w = terrainBuildMesh(h, N, spacing, skirt, skirtDepth);
  setTerrainWasmEnabled(false);
  const j = terrainBuildMeshJS(h, N, spacing, skirt, skirtDepth);
  assert.ok(w && j, `${name}: both paths produce a mesh`);
  const { verts, indices } = terrainMeshSizes(N, skirt);
  assert.equal(w.positions.length / 3, verts);
  assert.equal(w.indices.length, indices);
  let maxDiff = 0;
  for (let i = 0; i < j.positions.length; i++) maxDiff = Math.max(maxDiff, Math.abs(w.positions[i] - j.positions[i]), Math.abs(w.normals[i] - j.normals[i]));
  for (let i = 0; i < j.uvs.length; i++) maxDiff = Math.max(maxDiff, Math.abs(w.uvs[i] - j.uvs[i]));
  for (let i = 0; i < j.indices.length; i++) assert.equal(w.indices[i], j.indices[i], `${name}: index ${i} differs`);
  assert.ok(maxDiff < 1e-5, `${name}: ${maxDiff} outside 1e-5`);
  ok(`mesh parity ${name}`, `(max diff ${maxDiff}, ${verts} verts, ${indices} indices)`);
  // normals are unit length and point up-ish; skirt normals are the outward axes
  for (let v = 0; v < verts; v++) {
    const l = Math.hypot(w.normals[v * 3], w.normals[v * 3 + 1], w.normals[v * 3 + 2]);
    assert.ok(Math.abs(l - 1) < 1e-5, `${name}: normal ${v} not unit`);
  }
  return maxDiff;
}

let lastMeshDiff = 0;
lastMeshDiff = Math.max(lastMeshDiff, meshParity('grid no skirt 33', 33, 8, false, 0));
lastMeshDiff = Math.max(lastMeshDiff, meshParity('grid skirted 65', 65, 30, true, 360));
lastMeshDiff = Math.max(lastMeshDiff, meshParity('grid skirted 129 steep', 129, 4, true, 48));
lastMeshDiff = Math.max(lastMeshDiff, meshParity('flat grid 16', 16, 1, true, 12));
ok('terrainBuildMesh wasm == JS', `(worst diff ${lastMeshDiff})`);

// skirt triangles face their outward axis (cross product against the edge normal)
{
  const N = 9, skirtDepth = 40;
  const { positions, indices } = terrainBuildMeshJS(mkHeights(N), N, 10, true, skirtDepth);
  const gridV = N * N;
  const outward = (v) => (v < gridV ? null : [0, 0, -1.0 / 0, 0, 0, 1, -1, 0, 0, 1, 0, 0][3 * Math.floor((v - gridV) / N) + 0] === undefined ? null : [[0, 0, -1], [0, 0, 1], [-1, 0, 0], [1, 0, 0]][Math.floor((v - gridV) / N)]);
  let checked = 0, bad = 0;
  for (let t = indices.length - (N - 1) * 4 * 6; t < indices.length; t += 3) {
    const a = indices[t], b = indices[t + 1], c = indices[t + 2];
    const o = outward(a) || outward(b) || outward(c);
    if (!o) continue;
    const u = [positions[b * 3] - positions[a * 3], positions[b * 3 + 1] - positions[a * 3 + 1], positions[b * 3 + 2] - positions[a * 3 + 2]];
    const v = [positions[c * 3] - positions[a * 3], positions[c * 3 + 1] - positions[a * 3 + 1], positions[c * 3 + 2] - positions[a * 3 + 2]];
    const n = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]];
    if (n[0] * o[0] + n[1] * o[1] + n[2] * o[2] <= 0) bad++;
    checked++;
  }
  assert.equal(bad, 0, `${bad}/${checked} skirt triangles face inward`);
  ok(`skirt winding faces outward`, `(${checked} triangles checked)`);
}

// small mesh benchmark
{
  const N = 257;
  const h = mkHeights(N);
  setTerrainWasmEnabled(false);
  const t0 = process.hrtime.bigint();
  for (let i = 0; i < 40; i++) terrainBuildMeshJS(h, N, 30, true, 360);
  const jsMs = Number(process.hrtime.bigint() - t0) / 1e6 / 40;
  setTerrainWasmEnabled(true);
  const t1 = process.hrtime.bigint();
  for (let i = 0; i < 40; i++) terrainBuildMesh(h, N, 30, true, 360);
  const wMs = Number(process.hrtime.bigint() - t1) / 1e6 / 40;
  ok(`bench terrainBuildMesh 257: JS ${jsMs.toFixed(3)} ms vs Zig WASM ${wMs.toFixed(3)} ms -> ${(jsMs / wMs).toFixed(2)}x`);
}

// summary (mesh cases appended to the parity count)
const worstAll = Math.max(PARITY.reduce((m, p) => Math.max(m, p.maxDiff), 0), lastMeshDiff);
// summary
console.log(`terrain-wasm-test ok: ${PARITY.length + 4} parity cases, worst diff ${worstAll} (heights m / mesh units); wasm ${wasmBytes} bytes`);
