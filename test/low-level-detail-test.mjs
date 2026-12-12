import assert from 'node:assert/strict';
import * as THREE from 'three';
import { Geo, lat2ty, lon2tx } from '../src/geo.js';
import { Trees, partitionTrees, sweepTree } from '../src/trees.js';
import { WorldShadows } from '../src/shadows.js';

// Record 1:1 source copies and exercise the real upload/disposal path.
globalThis.OffscreenCanvas = class {
  constructor(width, height) { this.width = width; this.height = height; this.blits = []; }
  getContext() {
    return { drawImage: (image, ...args) => this.blits.push([image instanceof OffscreenCanvas ? image.blits.at(-1)[0] : image, ...args]),
      clearRect: () => { this.blits = []; }, createLinearGradient: () => ({ addColorStop() {} }), fillRect() {} };
  }
  transferToImageBitmap() {
    const image = { width: this.width, height: this.height, blits: this.blits, close() { this.closed = true; } };
    this.blits = [];
    return image;
  }
};
const { Terrain, flightCorridorDistance, omdbGroundCorrection } = await import('../src/terrain.js');
// OMDB's elevation tiles contain mound-like 72 m spikes near the runways.
assert.equal(omdbGroundCorrection(25.262492, 55.344036, 71.9), 22);
assert.equal(omdbGroundCorrection(25.24979, 55.37099, 12), 12, 'do not raise low terrain');
assert.equal(omdbGroundCorrection(25.24979, 55.37099, null), null, 'preserve missing DEM samples');
assert.equal(omdbGroundCorrection(25.5, 55.4, 100), 100, 'leave other areas untouched');
const transition = omdbGroundCorrection(25.24979 + 5000 / (6371000 * Math.PI / 180), 55.37099, 62);
assert.ok(transition > 22 && transition < 62, 'correction blends smoothly at the perimeter');
const terrain = new Terrain(new THREE.Scene(), new Geo(46.6, 7.8));
assert.equal(terrain.flatten(25.262492, 55.344036, 71.9), 22, 'rendered mesh and height queries use the correction');
terrain.db = { ready: true, flatten: (_lat, _lon, h) => h - 2 };
assert.equal(terrain.flatten(25.262492, 55.344036, 71.9), 20, 'airport runway correction is applied afterwards');
terrain.db = null;
const omdbTile = terrain.getTile(17, Math.floor(lon2tx(55.344036, 17)), Math.floor(lat2ty(25.262492, 17)));
omdbTile.raw = new Float32Array(35 * 35).fill(71.9);
omdbTile.rawC = new Float32Array(4 * 33).fill(71.9);
terrain.shapeTile(omdbTile);
assert.ok(omdbTile.H.every(h => h === 22), 'OMDB mesh is corrected even without an active runway');
assert.equal(omdbTile.Hc[0], 22, 'stitched coarse edge receives the same correction');
terrain.loader.request = () => { throw Error('Photo reuse must not fetch'); };
terrain.photoReuseRadius = 4200;
terrain.cam.agl = 230;
const parent = terrain.getTile(13, 4273, 2894);
parent.d = 450;
const near = { z: 15, d: 250, inView: true, score: 151 };
const far = { z: 10, d: 4500, inView: true, score: 101 };
assert(terrain.photoPriority(near) < terrain.photoPriority(far));
assert(terrain.photoPriority(near) > terrain.photoPriority({ z: 6, d: 0, inView: true, score: 69 }));
assert.equal(terrain.photoPriority({ ...near, inView: false }), near.score);
const path = { e: 4800, n: 0, u: 0 };
assert.deepEqual(flightCorridorDistance(2400, 150, path, 70, 50), { f: 0.5, d: 100 });
assert.deepEqual(flightCorridorDistance(6000, 0, path, 100, 50), { f: 1, d: 1100 });
terrain.cam.fast = true;
assert(terrain.photoPriority({ ...near, inView: false, onTrack: true }) < terrain.photoPriority(far));
terrain.cam.fast = false;
const image = (key) => ({ width: 256, height: 256, key, close() { this.closed = true; } });
parent.tex = new THREE.Texture(image('parent'));
const old = parent.tex.image;
const children = terrain.children(parent);
for (const k of children.slice(0, 3)) { k.img = 'ready'; k.bmp = image(k.key); }
terrain.reusePhotoDetail([parent]);
assert.equal(parent.pendingTex, null, 'incomplete child set does not paste partial chunks over the visible parent');
assert.equal(parent.photoMask, 0);
const low = children[3]; low.img = 'ready'; low.bmp = image(low.key);
terrain.now += 110; terrain.texBytes = terrain.texCap;
terrain.reusePhotoDetail([parent]);
assert.equal(parent.pendingTex, null, 'budget blocks new composite');
terrain.now += 110; terrain.texBytes = 0;
terrain.reusePhotoDetail([parent]);
assert.equal(parent.pendingTex.image.width, 512);
assert.deepEqual(parent.pendingTex.image.blits, children.map((k, i) => [k.bmp, (i % 2) * 256, Math.floor(i / 2) * 256, 256, 256]));
terrain.uploadTextures();
assert(old.closed);
terrain.now += 110;
terrain.reusePhotoDetail([parent]);
assert.equal(parent.pendingTex, null, 'completed 4-of-4 mosaic is not re-uploaded');
assert.equal(terrain.stats.photoCacheQuadrants, 4);
assert.equal(parent.photoMask, 15);
assert(children.every(k => !k.bmp.closed));
assert.equal(parent.tex.image.width, 512);
for (const k of children) for (const g of terrain.children(k)) { g.img = 'ready'; g.bmp = image(g.key); }
terrain.now += 110;
terrain.reusePhotoDetail([parent]);
assert.equal(parent.pendingTex.image.width, 1024);
for (const [bitmap, x, y] of parent.pendingTex.image.blits) {
  const quad = children[Math.floor(y / 512) * 2 + Math.floor(x / 512)];
  assert.equal(bitmap, quad.kids[((y / 256) % 2) * 2 + (x / 256) % 2].bmp);
}
terrain.uploadTextures();
assert.equal(parent.tex.image.width, 1024);
assert(!parent.mesh, 'photo sharpening does not change geometry');
console.log('PASS local imagery priority, complete 512/1024 photo mosaics, budget and upload/ownership');

const distantPhoto = { z: 12, size: 2600, photoDistanceSq: 9300 ** 2, inView: true };
terrain.hiZ = 16; terrain.photoFocalPx = 1600;
assert.equal(terrain.farPhotoWorthwhile(distantPhoto), false);
terrain.farPhotoDetail = true;
assert.equal(terrain.farPhotoWorthwhile(distantPhoto), true, 'Ultra may upgrade a visible 447px projected photo without changing its mesh');
assert.equal(terrain.farPhotoWorthwhile({ ...distantPhoto, inView: false }), false);
assert.equal(terrain.farPhotoWorthwhile({ ...distantPhoto, photoDistanceSq: 18000 ** 2 }), false, 'no requests for sub-texel distant photos');
terrain.farPhotoDetail = false;
assert.equal(terrain.farPhotoWorthwhile({ ...distantPhoto, clat: 25.2, clon: 55.3 }), true, 'Dubai gets visible photo detail independently of mesh LOD');
assert.equal(terrain.farPhotoWorthwhile({ ...distantPhoto, clat: 46.6, clon: 7.8 }), false, 'other regions retain their configured photo policy');
terrain.hiZ = 99;
assert.equal(terrain.farPhotoWorthwhile({ ...distantPhoto, clat: 25.2, clon: 55.3 }), false, 'Eco does not silently enable extra downloads');
terrain.hiZ = 16;
terrain.photoPasteMax = 512;
const cityParent = terrain.getTile(13, Math.floor(lon2tx(55.3, 13)), Math.floor(lat2ty(25.2, 13)));
terrain.frame++;
terrain.metrics(cityParent, { lat: cityParent.clat, lon: cityParent.clon, cos: Math.cos(cityParent.clat * Math.PI / 180), h: 500, ground: 0, ahead: null }, null);
assert.equal(cityParent.photoDistanceSq, 500 ** 2, 'Dubai-specific detail computes its projected distance even when global far detail is off');
assert.equal(terrain.farPhotoWorthwhile(cityParent), true, 'real tile metrics make Dubai coarse photos eligible');
cityParent.d = 100; cityParent.inView = true; cityParent.photoMask = 15;
cityParent.tex = new THREE.Texture({ ...image('city-parent'), width: 512, height: 512 });
for (const child of terrain.children(cityParent)) for (const grandchild of terrain.children(child)) { grandchild.img = 'ready'; grandchild.bmp = image(grandchild.key); }
terrain.now += 110;
terrain.reusePhotoDetail([cityParent]);
assert.equal(cityParent.pendingTex?.image.width, 1024, 'Dubai reuses already available grandchild imagery at full resolution');
assert.equal(cityParent.pendingTex.image.blits.length, 16);
terrain.uploadTextures();
assert(!cityParent.mesh, 'Dubai photo upgrade does not add bumps or change terrain geometry');

const coords = (lat, lon) => [17, Math.floor(lon2tx(lon, 17)), Math.floor(lat2ty(lat, 17))];
const global = terrain.getTile(...coords(-34.031, 18.444));
assert(terrain.hiPlan(global).plan.every(c => c.length === 1 && c[0].u.includes('arcgisonline.com')));
const japan = terrain.getTile(...coords(35.045, 135.755));
assert.equal(terrain.source(japan), null, 'worldwide imagery first in the washed-out GSI region');
assert(terrain.hiPlan(japan).plan.every(c => c[1].u.includes('cyberjapandata') && c[0].u.includes('arcgisonline.com')));
const atCap = terrain.getTile(20, Math.floor(lon2tx(7.851, 20)), Math.floor(lat2ty(46.662, 20)));
assert.equal(terrain.source(atCap).id, 'ch');
atCap.photoSource = 'ch';
assert.equal(terrain.hiPlan(atCap), null, 'do not swap a sharp orthophoto for a lower quality global overzoom');
atCap.photoSource = null;
assert.ok(terrain.hiPlan(atCap), 'if regional request failed, the global fallback can still get finer');
const last = terrain.getTile(17, 131071, 40000).tile;
const first = terrain.getTile(17, 0, 40000).tile;
assert.equal((last.x + last.z) % 4096, first.x, 'material phase matches across the dateline');
let reply, req;
terrain.loader.request = (m, cb) => { req = m; reply = cb; return 1; };
terrain.stats.imgActive = 10;
terrain.startHi(global); assert.equal(global.hiJob, 0, 'four global slots required before start');
terrain.stats.imgActive = 0;
global.tex = new THREE.Texture(image('coarse'));
terrain.startHi(global);
assert.equal(req.quadrants.length, 4); assert.equal(terrain.stats.imgActive, 4);
const overlay = { ...image('fine'), width: 512, height: 512 };
reply({ bmp: overlay, hi: true, quadrants: 2, mask: 5 });
assert.equal(global.photoMask, 5);
assert.equal(global.hi, 'failed', 'partly upgraded photographs retry missing quadrants');
assert.equal(global.hiRetry, terrain.now + 8000);
const globalPlan = terrain.hiPlan(global);
assert.deepEqual(globalPlan.plan.map(c => c.length), [0, 1, 0, 1]);
assert.equal(globalPlan.pools[0].n, 2, 'do not request or reserve slots for quadrants already incorporated');
assert.equal(terrain.stats.imgActive, 0);
assert.deepEqual(global.pendingTex.image.blits, [[global.tex.image, 0, 0, 512, 512], [overlay, 0, 0]]);
assert.ok(overlay.closed); assert.equal(global.pendingTex.image.width, 512);
terrain.uploadTextures();
terrain.now += 8000;
terrain.startHi(global);
assert.deepEqual(req.quadrants.map(c => c.length), [0, 1, 0, 1], 'retry only missing quadrants');
const remaining = { ...image('remaining'), width: 512, height: 512 };
reply({ bmp: remaining, hi: true, quadrants: 2, mask: 10 });
assert.equal(global.photoMask, 15);
assert.equal(global.hi, 'done', 'all quadrants now complete');
assert.ok(remaining.closed);
assert.equal(terrain.noSplit.has(global.key), false, 'optional imagery cannot block the terrain mesh');
console.log('PASS global and Japanese imagery chains, slot guard, partial texture upload and dateline material continuity');

const scheduler = Object.create(Trees.prototype);
scheduler.chunks = new Map();
scheduler._drop = t => scheduler.chunks.delete(t.key);
for (const [lat, lon] of [[46.66, 7.851], [70, -179.999], [70, 179.999], [46.6, 8.4]]) {
  scheduler._scheduleChunks(lat, lon, 3300);
  const x = Math.floor(lon2tx(lon, 15)), y = Math.floor(lat2ty(lat, 15));
  assert(scheduler.chunks.has(`${x}/${y}`), 'keeps chunk under camera');
  const distances = [...scheduler.chunks.values()].map(t => t.dist).sort((a, b) => a - b);
  assert(distances.length >= 28 && distances.length <= 44, 'near and distributed far tiles stay within the cache budget');
  assert(distances[27] < 2300, 'nearby chunks keep their first 28 slots');
  assert(distances.some(d => d > 2500 && d < 3300), 'distant scenery has its own slots');
  if (Math.abs(lon) > 179) {
    assert([...scheduler.chunks.values()].some(t => t.x === 0 && t.dist < 100));
    assert([...scheduler.chunks.values()].some(t => t.x === 32767 && t.dist < 100));
  }
}
console.log('PASS nearby tree coverage and wrapped chunk scheduling');
const packed = partitionTrees({ count: 4, counts: [3, 1, 0], pos: new Float32Array([8, 3, 330, 9, 15, 7, 11, 2]),
  A: new Float32Array([10,2,0,0, 20,2,0,0, 30,2,0,0, 40,2,0,0]), C: new Uint8Array([1,0,0,0, 2,0,0,0, 3,0,0,0, 4,0,0,0]) });
assert.deepEqual(packed.batches.map(b => [b.species,b.start,b.end]), [[0,0,2],[0,2,3],[1,3,4]]);
assert.deepEqual(Array.from(packed.xyz), [8,0,-3, 15,0,-7, 330,0,-9, 11,0,-2]);
assert.deepEqual(Array.from(packed.traits).filter((_, i) => i%4 === 0), [10,30,20,40]);
assert.deepEqual(Array.from(packed.colors).filter((_, i) => i%4 === 0), [1,3,2,4]);
assert(packed.batches[0].hx < 32 && packed.batches[1].x === 330, 'only nearby cells submit high-poly crowns');
const shadowRenderer = { getRenderTarget() { return null; }, setRenderTarget() {}, clear() {} };
const shadows = new WorldShadows([], shadowRenderer), cam = new THREE.Vector3(), sun = new THREE.Vector3(0,1,0), fwd = new THREE.Vector3(0,0,-1);
Object.assign(shadows, { every: 3, frame: 2 }); shadows.fresh[0] = true; shadows.R[0] = 1200;
shadows.sunAt[0].copy(sun); shadows.fwdAt[0].copy(fwd); shadows.fovAt[0] = 55;
assert.equal(shadows.needsRefresh(0,cam,sun,0,200,fwd,55),false);
assert.equal(shadows.needsRefresh(0,cam,sun,0,14,fwd,55),true,'runway shadow updates every frame');
assert.equal(shadows.needsRefresh(0,cam,sun,0,200,new THREE.Vector3(1,0,0),55),true,'view changes refresh immediately');
shadows.frame = 3; assert.equal(shadows.needsRefresh(0,cam,sun,0,200,fwd,55),false,'cruise cadence scales by every');
shadows.frame = 72; assert.equal(shadows.needsRefresh(0,cam,sun,0,200,fwd,55),true,'refreshes at 24 * every frames at cruise');
console.log('PASS tree batch data/bounds and distance-aware shadow cadence');
{
  const scene=new THREE.Scene(), root=new THREE.Group(), extra=new THREE.Group(); scene.add(root,extra);
  root.position.x=3;
  const g=new THREE.Mesh(), ac=new THREE.Mesh(); root.add(g,ac);
  g.layers.enable(2); ac.layers.enable(3);
  const gm=g.material, am=ac.material;
  g.userData.casterMat=new THREE.MeshBasicMaterial(); ac.userData.casterMat=new THREE.MeshBasicMaterial();
  let calls=0, active=null, fail=false;
  const renderer={autoClear:true,shadowMap:{autoUpdate:false,needsUpdate:true},getRenderTarget:()=>active,
    setRenderTarget:rt=>{active=rt;},clear(){},render(source, camera){
      calls++;
      assert.deepEqual(source.children,[root]); assert.equal(root.parent,scene);
      assert.equal(g.material,g.userData.casterMat);
      if (camera.layers.isEnabled(3)) assert.equal(ac.material,ac.userData.casterMat);
      assert.equal(g.matrixWorld.elements[12],3);
      if(fail) throw new Error('fixture draw error');
    }};
  const w=new WorldShadows([root],renderer,true), camera=new THREE.PerspectiveCamera(55,1.6,0.05,1e7);
  w.configure(2,128,[60,450]); w.every=3;
  w.update(renderer,scene,camera,cam,200,sun); assert.equal(calls,2);
  w.update(renderer,scene,camera,cam,200,sun); assert.equal(calls,2,'a cached frame draws neither cascade');
  w.every=0; fail=true;
  assert.throws(()=>w.update(renderer,scene,camera,cam,200,sun),/fixture draw error/);
  assert.equal(active,null); assert.equal(renderer.autoClear,true); assert.equal(renderer.shadowMap.needsUpdate,true);
  assert.equal(g.material,gm); assert.equal(ac.material,am); assert.equal(w.fresh[0],false);
  w.dispose();
  console.log('PASS world-shadow submissions keep the same caster transforms and restore state');
}
// This fixture doesn't draw the impostor atlas, but exercises the real templates,
// worker-to-geometry path, shared buffers, and eviction behavior.
const savedDocument = globalThis.document;
globalThis.document = { createElement: () => ({ getContext: () => new Proxy({}, { get: () => () => {} }) }) };
try {
  const trees = new Trees(new THREE.Scene());
  const corners = [552, 210, 300];
  for (const [i, template] of trees.nearGeo.entries()) {
    assert.equal(template.index.count, corners[i], 'keep the original triangle count');
    assert.equal(trees.tris[i], corners[i] / 3);
    assert(template.attributes.position.count < corners[i] * 0.7, 'reuse identical corners, not simplified faces');
    assert.equal(template.attributes.normal.count, template.attributes.position.count);
    assert.equal(template.attributes.aVC.count, template.attributes.position.count);
    assert(template.index.array.every(j => j < template.attributes.position.count));
  }
  const response = { id: 1, count: 3, counts: [1, 1, 1], pos: new Float32Array(6), A: new Float32Array(12), C: new Uint8Array(12) };
  const chunk = () => {
    const chunk = { state: 'decoding', meshes: [] };
    trees._decoded({ id: 1, busy: chunk }, response);
    return chunk;
  };
  const a = chunk(), b = chunk(), templates = [trees.quad, ...trees.nearGeo];
  for (const [i, mesh] of a.meshes.entries()) {
    const g = mesh.geometry;
    assert.equal(g.index, templates[i].index);
    assert.equal(g.attributes.position, templates[i].attributes.position);
    g.addEventListener('dispose', () => {
      assert.equal(g.index, null, 'disposing a batch does not dispose its shared index');
      assert.deepEqual(Object.keys(g.attributes).sort(), ['iA', 'iCol', 'iPos'], 'dispose only per-batch buffers');
    });
  }
  trees._free(a);
  for (const [i, mesh] of b.meshes.entries()) {
    assert.equal(mesh.geometry.index, templates[i].index);
    assert.equal(mesh.geometry.attributes.position, templates[i].attributes.position);
  }
  trees._free(b);
} finally {
  if (savedDocument === undefined) delete globalThis.document;
  else globalThis.document = savedDocument;
}
console.log('PASS indexed tree templates retain every face and survive neighbor eviction');
const v = (x, y, z = 0) => new THREE.Vector3(x, y, z);
assert.equal(sweepTree(v(-20, 5), v(20, 5), 0, 0, 0, 10, 1), 0.475);
assert.equal(sweepTree(v(-20, 11), v(20, 11), 0, 0, 0, 10, 1), null);
assert.equal(sweepTree(v(0, 12), v(0, 2), 0, 0, 0, 10, 1), 0.2);
const forest = Object.create(Trees.prototype);
forest.enabled = true; forest.radius = 1000; forest.geo = { version: 1, cos0: 1 };
const a = { sited: true, dist: 0, wver: 1, wx: 0, wz: 0, W: 100, H: 100, cosT: 1, count: 1, maxTreeY: 11,
  iPos: new Float32Array([0, 0, 0]), iA: new Float32Array([10, 4, 0, 0]), meshes: [] };
forest.chunks = new Map([['0', a]]);
const points = [v(0, 0)], q = new THREE.Quaternion();
const branch = forest.hitBetween(v(-20, 7, 1), v(20, 7, 1), points, q, 0.1);
assert(branch && !branch.trunk);
const trunk = forest.hitBetween(v(-20, 3), v(20, 3), points, q, 0.1);
assert(trunk?.trunk);
forest.breakTree(branch, Math.PI / 2);
assert(a.iA[3] < 0 && a.iPos[1] === 0, 'struck tree falls from its base instead of vanishing');
assert.equal(forest.hitBetween(v(-20, 3), v(20, 3), points, q, 0.1), null, 'tripped tree cannot trigger again');
const ocean = terrain.getTile(12, 240, 1940);
ocean.ocean = true; terrain.sampleTile(ocean);
assert(ocean.raw.every(x => x === 0));
assert.equal(ocean.rawC, null);
const child = terrain.children(ocean)[0]; terrain.startMask(child);
assert(child.ocean && child.water === 2 && !child.mkJob && terrain.maskActive === 0);
console.log('PASS Mach-speed corridor, tree sweep and break, verified-ocean flat mesh and mask reuse');
