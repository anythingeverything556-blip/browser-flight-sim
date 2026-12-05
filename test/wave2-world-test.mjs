// Wave-2 Terrain & Scenery optimizations: stale WASM collision cache, pooled
// city-tile materials, recycled terrain textures/meshes, tree crossfade shrink
// and coarser far render batches.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import * as THREE from 'three';
import { buildingBoxes, BuildingCollider } from '../src/buildcollide.js';
import { initBuildingsWasm, isBuildingsWasmReady } from '../src/buildings-wasm.js';
import { partitionTrees } from '../src/trees.js';

const ok = (name, c, info) => { assert.ok(c, name + ' ' + (info || '')); console.log('PASS  ' + name + ' ' + (info || '')); };

// ---- 1. stale WASM building collision cache after an in-place terrain refit ----

// a closed box (12 triangles) from (x0,y0,z0) to (x1,y1,z1), as flat vertex triples
function boxMesh(x0, y0, z0, x1, y1, z1) {
  const c = [[x0, y0, z0], [x1, y0, z0], [x1, y1, z0], [x0, y1, z0], [x0, y0, z1], [x1, y0, z1], [x1, y1, z1], [x0, y1, z1]];
  const f = [[0, 1, 2, 3], [5, 4, 7, 6], [4, 0, 3, 7], [1, 5, 6, 2], [3, 2, 6, 7], [4, 5, 1, 0]], v = [];
  for (const [a, b, d, e] of f) for (const i of [a, b, d, a, d, e]) v.push(...c[i]);
  return new Float32Array(v);
}
const mkTile = (verts, pos) => ({
  mesh: { geometry: { attributes: { position: pos }, index: null }, scale: { x: 1 } },
  wx: 0, wz: 0, W: 1000, H: 1000, count: 1, bStart: [0], bCount: [verts.length / 3], sited: true,
});

await initBuildingsWasm();
console.log('WASM buildings kernel ready: ' + isBuildingsWasmReady());

{
  // Terrain refits mutate geom.attributes.position.array IN PLACE and bump
  // position.version. The WASM upload cache must be keyed on that version, or
  // the kernel keeps colliding against the pre-refit building heights.
  const verts = boxMesh(5, 0, 5, 25, 30, 25);
  const pos = { array: verts, version: 1 };
  const tile = mkTile(verts, pos);

  const before = buildingBoxes(tile);
  assert.deepEqual([...before], [5, 0, 5, 25, 30, 25]);
  assert.equal(tile.cbMaxY, 30);

  for (let i = 0; i < verts.length; i++) if (verts[i] === 30) verts[i] = 10; // in-place refit: same Float32Array
  pos.version++;
  const after = buildingBoxes(tile);
  assert.deepEqual([...after], [5, 0, 5, 25, 10, 25], 'refit heights reach buildingBoxes');
  assert.equal(tile.cbMaxY, 10, 'tile top follows the in-place refit');
  ok('buildingBoxes sees in-place refit heights', tile.cbMaxY === 10, '(wasm=' + isBuildingsWasmReady() + ')');

  // the same staleness through a full sweep: y=15 crossed the 30 m roof, clears the 10 m one
  const fdm = (x, y, z) => ({ pos: new THREE.Vector3(x, y, z), quat: new THREE.Quaternion() });
  const collider = new BuildingCollider();
  const tiles = new Map([['a', tile]]);
  let hit = null;
  for (let x = -100; x <= 140; x += 10) hit = collider.test(tiles, fdm(x, 15, 0)) || hit;
  assert.equal(hit, null, 'sweep above the refit roof is not a hit');
  ok('collideTileWasm sweep respects in-place refit', hit === null, '(wasm=' + isBuildingsWasmReady() + ')');
}

// ---- 2. city tiles recycle MeshStandardMaterial objects (one shared program) ----
{
  globalThis.OffscreenCanvas = globalThis.OffscreenCanvas || class { constructor(w, h) { this.width = w; this.height = h; } getContext() { return {}; } };
  const { Buildings } = await import('../src/buildings.js');
  const b = Object.create(Buildings.prototype);
  b._matPool = [];
  b.blank = new THREE.DataTexture(new Uint8Array([128, 128, 128, 255]), 1, 1);
  const m1 = b._material();
  assert.equal(m1.isMeshStandardMaterial, true);
  assert.equal(m1.userData.own.uBorn.value, 1);
  b._reclaimMaterial(m1);
  b._reclaimMaterial(m1); // duplicate reclaim is harmless while pooled
  const m2 = b._material();
  assert.equal(m2, m1, 'dropped city-tile materials are recycled, not reallocated');
  assert.equal(m2.userData.own.uRoof.value, b.blank, 'recycled material resets uRoof to blank');
  assert.equal(m2.userData.own.uImg.value, 0, 'recycled material resets uImg');
  assert.match(m2.customProgramCacheKey(), /^buildings/, 'all pooled materials share the buildings program');
  ok('buildings.js recycles per-tile materials', m2 === m1);
}

// ---- 3. terrain: pooled tile meshes and recycled textures ----

// ---- 4. trees: coarser far render batches, crossfade by vertex shrink ----
{
  // 10x10 far trees at 100 m spacing from 950..1850 m of the chunk centre: fine
  // 220 m cells would make 25 batches, the coarse far tier at most a few.
  const xy = [], A = [], C = [];
  for (let j = 0; j < 10; j++) for (let i = 0; i < 10; i++) { xy.push(950 + i * 100, -(950 + j * 100)); A.push(12, 3, 0, 0); C.push(40, 80, 40, 255); }
  // two near trees 300 m apart stay in separate fine 220 m cells
  const pos = new Float32Array([...xy, 10, -10, 310, -10]);
  A.push(12, 3, 0, 0, 12, 3, 0, 0);
  C.push(40, 80, 40, 255, 40, 80, 40, 255);
  const packed = partitionTrees({ pos, A: new Float32Array(A), C: new Uint8Array(C), count: 102, counts: [102] });
  const farBatches = packed.batches.filter((b) => Math.max(Math.abs(b.x), Math.abs(b.z)) > 400);
  const nearBatches = packed.batches.filter((b) => Math.max(Math.abs(b.x), Math.abs(b.z)) <= 400);
  assert.ok(farBatches.length <= 8, 'far trees batch coarsely (' + farBatches.length + ' <= 8)');
  assert.equal(nearBatches.length, 2, 'near trees keep fine 220 m batching');
  ok('far tree render cells are coarsened beyond ~400 m', farBatches.length <= 8, 'far=' + farBatches.length + ' near=' + nearBatches.length);
  const src = fs.readFileSync('src/trees.js', 'utf8');
  assert.ok(!src.includes('hs >= vFade * shown'), 'colour pass no longer dither-discards the mesh crossfade');
  assert.ok(!src.includes('firstFar + vFade * shown'), 'colour pass no longer dither-discards the impostor crossfade');
  assert.ok(src.includes('grow = clamp(fade * uFade * uBorn'), 'crossfade shrinks vertices toward the tree base');
  assert.ok(src.includes('COLLISION_CELL = 24'), 'collision cell stays at 24 m');
  ok('tree crossfade is vertex-based, collision cell untouched', true);
}

console.log('ALL WAVE2 WORLD TESTS PASSED');
