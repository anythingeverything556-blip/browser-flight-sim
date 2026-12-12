import assert from 'node:assert/strict';
import { getDayOfYear, getTreeClimateVariant } from '../src/treeclimate.js';

const locations = [
  ['Beale CA', 39.1, -121.4, 'temperate-broadleaf'],
  ['Amazon', -3, -60, 'tropical'],
  ['Sahara edge', 25, 0, 'desert-scrub'],
  ['Siberia', 60, 110, 'boreal-conifer'],
  ['Norway', 60, 10, 'boreal-conifer'],
  ['Florida mangrove coast', 25.7, -80.2, 'mangrove'],
  ['Kenya savanna', 0.5, 37.9, 'savanna'],
  ['Sydney', -33.9, 151.2, 'temperate-broadleaf'],
];

for (const [name, lat, lon, biome] of locations) {
  const variant = getTreeClimateVariant(lat, lon, 20, 172);
  assert.equal(variant.biome, biome, `${name} biome`);
  assert.ok(variant.crownShape && variant.shapeIndex >= 0 && variant.shapeIndex <= 2, `${name} crown`);
  assert.ok(variant.crownScale > 0 && variant.heightScale > 0 && variant.densityFactor > 0, `${name} scales`);
  assert.ok(variant.color.every((value) => Number.isFinite(value) && value >= 0.55 && value <= 1.35), `${name} tint bounds`);
  const brightness = variant.color.reduce((sum, value) => sum + value, 0) / 3;
  assert.ok(brightness >= 0.7 && brightness <= 1.25, `${name} tint brightness`);
}

const sydneySummer = getTreeClimateVariant(-33.9, 151.2, 20, 15);
const sydneyWinter = getTreeClimateVariant(-33.9, 151.2, 20, 196);
assert.ok(sydneySummer.seasonalFactor > sydneyWinter.seasonalFactor, 'southern seasons flip');
assert.notDeepEqual(sydneySummer.color, sydneyWinter.color, 'southern winter tint changes');

const taggedConifer = getTreeClimateVariant(39.1, -121.4, 20, 15, {
  leaf_type: 'needleleaved',
  leaf_cycle: 'evergreen',
  genus: 'Pinus',
  natural: 'wood',
});
assert.equal(taggedConifer.biome, 'temperate-conifer', 'needleleaf OSM tags override climate default');
assert.equal(taggedConifer.crownShape, 'conical');
assert.equal(taggedConifer.seasonalFactor, 1, 'evergreen OSM tag suppresses deciduous seasonality');
assert.equal(
  getTreeClimateVariant(25, 0, 20, 172, { leaf_type: 'broadleaved', landuse: 'forest' }).biome,
  'temperate-broadleaf',
  'broadleaf OSM tag overrides desert default',
);
assert.equal(
  getTreeClimateVariant(25.7, -80.2, 20, 172, { species: 'Rhizophora mangle' }).biome,
  'mangrove',
  'mangrove species tag overrides climate default',
);
assert.equal(getDayOfYear(new Date('2026-10-12T00:00:00Z')), 285);
assert.equal(getDayOfYear(new Date('2024-12-31T00:00:00Z')), 365, 'leap-year dates normalize to the seasonal calendar');

console.log(`checked ${locations.length} regional tree variants, seasonal colours, and OSM overrides`);

{
  const {Trees}=await import('../src/trees.js');
  const {Vector3,Quaternion}=await import('three');
  const tree=Object.create(Trees.prototype);
  tree.enabled=true; tree.radius=1000; tree.geo={version:1,cos0:1};
  const attrs={iA:{}};
  const chunk={sited:true,count:2,iPos:new Float32Array([0,0,0,10,0,0]),iA:new Float32Array([12,3,0,0,12,3,0,0]),
    dist:0,wver:1,wx:0,wz:0,W:80,H:80,cosT:1,maxTreeY:50,meshes:[{geometry:{attributes:attrs}}]};
  tree.chunks=new Map([['test',chunk]]);
  const a=new Vector3(-5,7,1), b=new Vector3(15,7,0), pts=[new Vector3()], q=new Quaternion();
  const first=tree.hitBetween(a,b,pts,q,.2);
  assert.equal(first.i,0,'an earlier crown contact is not dropped for a later trunk'); assert(!first.trunk);
  tree.breakTree(first,0); assert(chunk.iA[3]<0); assert.equal(attrs.iA.needsUpdate,true);
  assert.equal(tree.hitBetween(a,b,pts,q,.2).i,1,'fallen tree is no longer an upright obstacle');
  const fixed=new Vector3(10,5,4), wing=[new Vector3(4,0,0)], towards=new Quaternion().setFromAxisAngle(new Vector3(0,1,0), Math.PI/2);
  assert.equal(tree.hitBetween(fixed,fixed,wing,towards,.2,q).i,1,'rotating wing tip is swept even with a stationary centre');
  tree.enabled=false;assert.equal(tree.hitBetween(a,b,pts,q,.2),null);
  console.log('PASS swept crown/trunk ordering, tree toppling, rotating hard points and disabled scenery');
}

{
  const { Trees } = await import('../src/trees.js');
  for (const [lat, lon] of [[39.1, -121.4], [-3, -60], [39, 179.99]]) {
    const t = Object.create(Trees.prototype); t.chunks = new Map();
    t._scheduleChunks(lat, lon, 4760);
    const chunks = [...t.chunks.values()];
    assert.ok(chunks.length <= 44, 'tile cache remains bounded');
    assert.ok(chunks.filter(c => c.dist < 2500).length >= 20, 'near coverage retained');
    assert.ok(chunks.some(c => c.dist > 3800), 'billboards reach the outer range');
    assert.ok(chunks.some(c => c.dist > 2500 && c.clat > lat) && chunks.some(c => c.dist > 2500 && c.clat < lat), 'far tiles span north and south');
  }
  const t = Object.create(Trees.prototype);
  t._lastSchedule = {lat: 39, lon: 179.9999, radius: 4760};
  assert.equal(t._needsSchedule(39, -179.9999, 4760), false, 'antimeridian movement wraps');
  assert.equal(t._needsSchedule(39.002, 179.9999, 4760), true, 'movement triggers rescheduling');
  assert.equal(t._needsSchedule(39, 179.9999, 4900), true, 'radius changes trigger rescheduling');
  t._scheduleDirty = true;
  assert.equal(t._needsSchedule(39, 179.9999, 4760), true, 'stale worker completion triggers rescheduling');
  const stale = {key: 'old', state: 'decoding'}, slot = {id: 4, busy: stale};
  t._wanted = new Set(['new']); t._scheduleDirty = false; t.stats = {};
  t._drop = (chunk) => { chunk.state = 'disposed'; };
  t._decoded(slot, {id: 4, count: 0});
  assert.equal(stale.state, 'disposed', 'stale worker result releases its cache slot');
  assert.equal(t._scheduleDirty, true, 'stale worker result schedules its replacement');
  console.log('PASS bounded directional distant tree scheduling and movement cache');
}

{
  const { Trees } = await import('../src/trees.js');
  const THREE = await import('three');
  const t = Object.create(Trees.prototype);
  t.stats = {}; t.group = new THREE.Group(); t.casterOf = new Map();
  t.quad = new THREE.PlaneGeometry(1, 1); t.nearGeo = [new THREE.BoxGeometry(1, 1, 1)];
  t.impMat = new THREE.MeshBasicMaterial(); t.nearMat = [new THREE.MeshBasicMaterial()]; t.tris = [12];
  const chunk = {state: 'decoding', meshes: [], W: 1000, H: 1000};
  const slot = {id: 1, busy: chunk};
  t._decoded(slot, {id: 1, count: 2, counts: [2], pos: new Float32Array([0, 0, 300, 300]),
    A: new Float32Array([10, 3, 0, 0, 10, 3, 0, 0]), C: new Uint8Array(8).fill(255)});
  assert.equal(chunk.meshes.length, 1, 'distant decode creates just one impostor');
  assert.equal(chunk.pendingBatches.length, 2, 'near batches are deferred');
  chunk.grid = new Float32Array(625).fill(15); chunk.fineAtStart = true;
  t._applyHeights(chunk);
  const batch = chunk.pendingBatches.shift(), mesh = chunk.buildNear(batch);
  assert.equal(chunk.meshes.length, 2);
  assert.ok(Math.abs(mesh.geometry.attributes.iPos.array[1] - 14.7) < 1e-5, 'late batch receives sited heights');
  assert.ok(Number.isFinite(mesh.geometry.boundingSphere.radius), 'late batch has terrain-aware bounds');
  t._free(chunk);
  assert.equal(chunk.pendingBatches, null, 'deferred metadata released on eviction');
  console.log('PASS lazy near-tree geometry, sited bounds and cleanup');
}

{
  const { Trees } = await import('../src/trees.js');
  const THREE = await import('three');
  const t = Object.create(Trees.prototype);
  Object.assign(t, {enabled: true, chunks: new Map(), stats: {}, group: new THREE.Group(), casterOf: new Map(),
    quad: new THREE.PlaneGeometry(1, 1), nearGeo: [new THREE.BoxGeometry(1, 1, 1)], impMat: new THREE.MeshBasicMaterial(),
    nearMat: [new THREE.MeshBasicMaterial()], tris: [12], geo: {version: 1, cos0: 1},
    terrain: {heightReady: () => false}, uniforms: {uTime:{value:0}, uBiome:{value:new THREE.Vector3()},
      uLod:{value:new THREE.Vector4()}, uFade:{value:1}}, frame: 0, schedT: Infinity, _sitList: [], sitMs: 3,
    radiusScale: 1, altGrowth: 1, shadowRadius: 1000, impostorShadows: false, workers: [], _checkWorkers: () => {}});
  for (let c = 0; c < 2; c++) {
    const chunk = {state:'decoding', meshes:[], W:1000, H:1000, wver:1, wx:0, wz:0, cosT:1};
    const pos = new Float32Array([-350,-350, -350,-100, -100,-350, -100,-100, 100,100, 100,350, 350,100, 350,350]);
    t._decoded({id:c, busy:chunk}, {id:c, count:8, counts:[8], pos, A:new Float32Array(32), C:new Uint8Array(32)});
    chunk.grid = new Float32Array(625); chunk.fineAtStart = true; t._applyHeights(chunk);
    t.chunks.set(c, chunk);
  }
  t.update(new THREE.Vector3(), 0, 0, 0, null);
  const meshes = () => [...t.chunks.values()].reduce((n,c) => n + c.meshes.length - 1, 0);
  assert.equal(meshes(), 4, 'at most four near batches are built across all chunks per frame');
  t.update(new THREE.Vector3(), 0, 0, 0, null);
  assert.equal(meshes(), 8, 'remaining near batches continue on subsequent frames');
  console.log('PASS shared per-frame near-tree creation budget');
}
