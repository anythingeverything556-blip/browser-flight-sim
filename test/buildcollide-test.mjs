// Solid buildings: segment/box/triangle sweeps and the per-tile test with a synthetic 20 x 30 x 20 m building.
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { segBox, segTri, buildingBoxes, BuildingCollider, COLLIDE_POINTS, C172_COLLIDE_POINTS, C172_PAD } from '../src/buildcollide.js';
import { indexBuildingMesh } from '../src/buildings-worker.js';
const t = (n, f) => { f(); console.log('PASS ', n); };

// a closed box (12 triangles) from (x0,y0,z0) to (x1,y1,z1), as flat vertex triples
function boxMesh(x0, y0, z0, x1, y1, z1) {
  const c = [[x0, y0, z0], [x1, y0, z0], [x1, y1, z0], [x0, y1, z0], [x0, y0, z1], [x1, y0, z1], [x1, y1, z1], [x0, y1, z1]];
  const f = [[0, 1, 2, 3], [5, 4, 7, 6], [4, 0, 3, 7], [1, 5, 6, 2], [3, 2, 6, 7], [4, 5, 1, 0]], v = [];
  for (const [a, b, d, e] of f) for (const i of [a, b, d, a, d, e]) v.push(...c[i]);
  return new Float32Array(v);
}
const tile = (verts, count = 1) => ({ mesh: { geometry: { attributes: { position: { array: verts, version: 1 } } }, scale: { x: 1 } }, wx: 0, wz: 0, W: 1000, H: 1000, count, bStart: [0], bCount: [verts.length / 3], sited: true });

t('segBox: through, beside, above, and a segment that stops short', () => {
  const b = new Float32Array([0, 0, 0, 20, 30, 20]);
  assert.equal(segBox(-10, 10, 10, 40, 0, 0, b, 0, 0), true); assert.equal(segBox(-10, 10, 40, 40, 0, 0, b, 0, 0), false);
  assert.equal(segBox(-10, 50, 10, 40, 0, 0, b, 0, 0), false); assert.equal(segBox(-10, 10, 10, 5, 0, 0, b, 0, 0), false); assert.equal(segBox(-10, 10, 10, 9.5, 0, 0, b, 0, 0.6), true);
});
t('segTri crosses a triangle once, from both sides', () => {
  const a = new Float32Array([0, 0, 0, 10, 0, 0, 0, 10, 0]);
  assert.equal(segTri(2, 2, -1, 0, 0, 2, a, 0, 1, 2), true); assert.equal(segTri(2, 2, 1, 0, 0, -2, a, 0, 1, 2), true); assert.equal(segTri(8, 8, -1, 0, 0, 2, a, 0, 1, 2), false); assert.equal(segTri(2, 2, -1, 0, 0, 0.5, a, 0, 1, 2), false);
});
t('buildingBoxes finds the extent and the tile top', () => {
  const tl = tile(boxMesh(5, 0, 5, 25, 30, 25)); const b = buildingBoxes(tl);
  assert.deepEqual([...b], [5, 0, 5, 25, 30, 25]); assert.equal(tl.cbMaxY, 30);
});
// a fake aircraft: one body at pos with identity attitude; the hard points are at their body offsets
const fdm = (x, y, z) => ({ pos: new THREE.Vector3(x, y, z), quat: new THREE.Quaternion() });
const run = (verts, path) => { const c = new BuildingCollider(), tiles = new Map([['a', tile(verts)]]); let hit = null; for (const [x, y, z] of path) { hit = c.test(tiles, fdm(x, y, z)) || hit; } return hit; };
const B = boxMesh(100, 0, -10, 120, 30, 10);
t('flying into a wall is a hit', () => { const path = []; for (let x = -100; x <= 140; x += 10) path.push([x, 15, 0]); assert.ok(run(B, path), 'no hit'); });
t('flying over the roof is not', () => { const path = []; for (let x = -100; x <= 140; x += 10) path.push([x, 60, 0]); assert.equal(run(B, path), null); });
t('passing beside the building is not', () => { const path = []; for (let x = -100; x <= 140; x += 10) path.push([x, 15, 40]); assert.equal(run(B, path), null); });
t('a fast pass (300 m between frames) through a thin building is still caught', () => { assert.ok(run(boxMesh(100, 0, -10, 106, 30, 10), [[-60, 15, 0], [-30, 15, 0], [0, 15, 0], [30, 15, 0], [60, 15, 0], [90, 15, 0], [140, 15, 0], [190, 15, 0]])); });
t('a courtyard: flying through the gap of a U-shaped pair of buildings is not a hit', () => {
  const two = new Float32Array([...boxMesh(100, 0, -40, 120, 30, -15), ...boxMesh(100, 0, 15, 120, 30, 40)]);
  const tl = tile(two); tl.bStart = [0, 36]; tl.bCount = [36, 36]; tl.count = 2;
  const c = new BuildingCollider(), tiles = new Map([['a', tl]]); let hit = null;
  for (let x = -100; x <= 220; x += 10) hit = c.test(tiles, fdm(x, 15, 0)) || hit;
  // wingtips (+-8.4 m) clear 15 m of gap on each side
  assert.equal(hit, null);
});
t('a teleport (respawn) between frames is not a hit', () => { const c = new BuildingCollider(), tiles = new Map([['a', tile(B)]]); c.test(tiles, fdm(-500, 15, 0)); assert.equal(c.test(tiles, fdm(110, 15, 0)), null); });
t('hard points include the nose, wingtips and the extra wing points', () => { assert.ok(COLLIDE_POINTS.length >= 17); });
// Skyhawk: its own points (11 m span, wheels 1.15 m below the CG), not the SR-71's (17 m span)
const gap = (half) => { const two = new Float32Array([...boxMesh(100, 0, -40, 120, 30, -half), ...boxMesh(100, 0, half, 120, 30, 40)]); const tl = tile(two); tl.bStart = [0, 36]; tl.bCount = [36, 36]; tl.count = 2; return tl; };
const pass = (c, tl, y = 15) => { const tiles = new Map([['a', tl]]); let hit = null; for (let x = -100; x <= 220; x += 10) hit = c.test(tiles, fdm(x, y, 0)) || hit; return hit; };
t('Skyhawk: the wingtips span 11 m and the wheels hang below the CG', () => {
  const zs = C172_COLLIDE_POINTS.map((p) => p.z), ys = C172_COLLIDE_POINTS.map((p) => p.y);
  assert.ok(Math.abs(Math.max(...zs) - 5.5) < 0.01 && Math.abs(Math.min(...zs) + 5.5) < 0.01); assert.ok(Math.min(...ys) < -1.1 && Math.min(...ys) > -1.4);
});
t('Skyhawk: a 14 m gap the SR-71 hits is clear for the Skyhawk; a 9 m gap is not', () => {
  assert.ok(pass(new BuildingCollider(), gap(7)), 'SR-71 should hit');
  assert.equal(pass(new BuildingCollider(C172_COLLIDE_POINTS, C172_PAD), gap(7)), null);
  assert.ok(pass(new BuildingCollider(C172_COLLIDE_POINTS, C172_PAD), gap(4.5)), 'Skyhawk wingtip should hit');
});
t('Skyhawk: the wheels skimming a 30 m roof are a hit, 2 m above it are not', () => {
  assert.ok(pass(new BuildingCollider(C172_COLLIDE_POINTS, C172_PAD), tile(boxMesh(100, 0, -10, 120, 30, 10)), 31));
  assert.equal(pass(new BuildingCollider(C172_COLLIDE_POINTS, C172_PAD), tile(boxMesh(100, 0, -10, 120, 30, 10)), 33.5), null);
});
t('the first wall across all loaded tiles determines contact position and direction', () => {
  const near = tile(boxMesh(100, 0, -10, 110, 30, 10));
  const far = tile(boxMesh(140, 0, -10, 150, 30, 10));
  const c = new BuildingCollider([new THREE.Vector3()]);
  const tiles = new Map([['far', far], ['near', near]]);
  c.test(tiles, fdm(50, 15, 0));
  const hit = c.test(tiles, fdm(170, 15, 0));
  assert.equal(hit.tile, near); assert.equal(hit.position.x, 100);
  assert.ok(hit.normal.distanceTo(new THREE.Vector3(-1, 0, 0)) < 1e-6);
  c.reset(); assert.equal(c.test(tiles, fdm(100, 15, 0)), null);
});
const attrs = (pos) => {
  const n = pos.length / 3;
  return { n, pos, nor: new Int8Array(3*n), col: new Uint8Array(3*n), uv: new Float32Array(2*n), fac: new Float32Array(4*n), cen: new Uint16Array(2*n) };
};
t('indexed geometry retains every original corner attribute and every material seam', () => {
  const two = new Float32Array([...B, ...B]);
  const mesh = attrs(two); mesh.col[3*3] = 129; // same position as the first corner, different wall tint
  mesh.uv[4*2+1] = 0.25; mesh.nor[1] = -123; mesh.fac[7] = 4; mesh.cen[5] = 65535;
  const fields = {pos:3,nor:3,col:3,uv:2,fac:4,cen:2};
  const original = Object.fromEntries(Object.keys(fields).map(k=>[k,mesh[k].slice()]));
  const out = indexBuildingMesh(mesh, Uint32Array.of(0,36), Uint32Array.of(36,36));
  assert(out.index instanceof Uint16Array);
  for (const [k,n] of Object.entries(fields)) assert.deepEqual(Array.from(out.index, i => Array.from(out[k].subarray(i*n,i*n+n))).flat(), Array.from(original[k]), k);
  assert.notEqual(out.index[0],out.index[3]);
  assert(out.index.subarray(36).every(i=>i>=out.bStart[1]), 'coincident buildings cannot share mutable heights');
});
t('large tiles use 32-bit indices without interpreting 65535 as a restart', () => {
  const corners = 65538, pos = new Float32Array(3*corners);
  for (let i=0;i<corners;i++) pos[i*3]=i;
  const out=indexBuildingMesh(attrs(pos),Uint32Array.of(0),Uint32Array.of(corners));
  assert(out.index instanceof Uint32Array);
  assert.deepEqual(Array.from(out.index.slice(-3)),[65535,65536,65537]);
});
t('indexed roofs and walls produce the same collision normals, hit times and boxes', () => {
  const out=indexBuildingMesh(attrs(B.slice()),Uint32Array.of(0),Uint32Array.of(36));
  const indexed=Object.assign(tile(out.pos),out); indexed.mesh.geometry.index={array:out.index};
  const plain=tile(B);
  assert.deepEqual(buildingBoxes(indexed),buildingBoxes(plain));
  const runPath = (tl, path) => {
    const c=new BuildingCollider([new THREE.Vector3()]), ts=new Map([['b',tl]]);
    c.test(ts,fdm(...path[0])); const hit=c.test(ts,fdm(...path[1]));
    return hit && [hit.at,hit.position.toArray(),hit.normal.toArray()];
  };
  for (const path of [[[50,15,0],[170,15,0]], [[107,40,2],[107,10,2]], [[107,10,2],[106,10,2]]]) {
    const expected=runPath(plain,path); assert(expected); assert.deepEqual(runPath(indexed,path),expected);
  }
});
console.log('all building collision tests passed');
