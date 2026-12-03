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
