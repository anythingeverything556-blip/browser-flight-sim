import assert from 'node:assert/strict';
import * as THREE from 'three';
globalThis.OffscreenCanvas = class { getContext() { return {}; } };
const { Terrain } = await import('../src/terrain.js');
import { Geo } from '../src/geo.js';
import { ReflectionProbe } from '../src/reflection-probe.js';
import { lightAirframeFromFlash } from '../src/lightning.js';
let clock = 1000;
Object.defineProperty(performance, 'now', { value: () => clock, configurable: true });
const dem = new Float32Array(65536), low = new Float32Array(768);
function fixture(stable) {
  const geo = new Geo(34.92, -117.88), scene = new THREE.Scene(), terrain = new Terrain(scene, geo, null);
  const camera = new THREE.PerspectiveCamera(55, 16/9, .05, 4e6), p = new THREE.Vector3(0, 130, 0);
  terrain.leafCap = 230; terrain.setSeg(16); terrain.imageryFallback = true;
  const pending = new Map();
  terrain.loader.request = (msg, cb) => { const id = terrain.loader.nextId++; pending.set(id, {msg, cb}); return id; };
  terrain.loader.cancel = id => pending.delete(id);
  let f = 0;
  function step() {
    clock += 1000 / 60;
    p.x += 1.2;
    camera.rotation.set(-0.18, -1.6 + 0.055*Math.sin(f++ * 0.15), 0, 'YXZ'); camera.updateMatrixWorld();
    const jobs = [...pending.values()]; pending.clear();
    for (const {msg, cb} of jobs) {
      if (msg.type === 'dem') cb({data: dem});
      else if (msg.type === 'mask') cb({water: 0});
      else cb({bmp: {width:256, height:256, close() {}}, low});
    }
    const ll = geo.toLatLon(p.x, p.z);
    terrain.update(p, ll.lat, ll.lon, camera, {x:72,y:-4,z:0}, stable);
  }
  for (let i = 0; i < 220; i++) step();
  const start = terrain.stats.selections;
  for (let i = 0; i < 120; i++) step();
  const selectionPasses = terrain.stats.selections - start;
  assert.ok(terrain.drawn.filter(t => t.tex && t.inView).length > 50, 'the final remains textured');
  if (stable) {
    const child = terrain.drawn.find(t => t.inView && t.tex && t.z >= 12 && t.up?.tex);
    assert.ok(child, 'test needs a refined tile and a cached parent');
    child.tex = null; // deterministic DEM-only quadrant, e.g. a provider outage
    step();
    assert.ok(!terrain.drawn.includes(child) && terrain.drawn.includes(child.up), 'keep textured parent during a photo outage');
    const last = terrain.stats.selections;
    p.x += 700; step();
    assert.equal(terrain.stats.selections, last + 1, 'large movement invalidates the plan immediately');
  }
  return selectionPasses;
}
const unpaced = fixture(false), cockpit = fixture(true);
assert.equal(unpaced, 120); assert.ok(cockpit >= 15 && cockpit <= 25);
console.log(`Synthetic cockpit pass: ${cockpit} versus ${unpaced} quadtree selections over 120 frames; textured parent retained on photo loss.`);

const shots = [];
const r = { coordinateSystem: THREE.WebGLCoordinateSystem, autoClear: false, target: null, face: 0,
  getRenderTarget(){return this.target;}, getActiveCubeFace(){return this.face;}, getActiveMipmapLevel(){return 0;},
  getClearAlpha(){return 1;}, getClearColor(c){return c.set(0xffffff);}, setClearColor(){},
  setRenderTarget(t, face){this.target=t;this.face=face;}, render(scene, camera){shots.push({target:this.target, face:this.face, position:camera.parent.position.clone()});} };
const probe = new ReflectionProbe(r, 64), target = new THREE.Scene(), front = probe.rt;
const world = new THREE.Vector3(100, 3, 0), cameraRelative = new THREE.Vector3(2, 1.5, 0);
assert.equal(probe.step(100, target, cameraRelative, world, 0.5), false);
assert.equal(probe.step(110, target, cameraRelative, world, 0.5), false);
for (let face = 1; face < 6; face++) {
  world.x += 5;
  assert.equal(probe.step(100 + 100 * face, target, cameraRelative, world, 0.5), face === 5);
  assert.equal(probe.rt === front, face !== 5, 'only publish a complete capture');
  assert.equal(shots[face].position.x + world.x, 102, 'anchor all faces to the same point in the world');
}
assert.deepEqual(shots.map(s => s.face), [0,1,2,3,4,5]);
assert.ok(shots.every(s => s.target === probe.rt));
assert.equal(r.target, null); assert.equal(r.autoClear, false);
probe.shiftOrigin(50, 0); assert.equal(probe.lastPos.x, 50);
probe.dispose();

const flash = new THREE.DirectionalLight(), point = new THREE.Vector3(0,0,0);
const a = [new THREE.Vector4(-700, 1000, 0, 1), new THREE.Vector4(20000,3000,0,2)];
const b = [new THREE.Vector4(-700, 1000, 4000, 1), new THREE.Vector4(20000,3000,4000,1)];
lightAirframeFromFlash(flash,point,a,b,2);
assert.ok(flash.intensity > 1 && flash.position.x < 0 && flash.position.y > 0 && flash.position.z === 0);
lightAirframeFromFlash(flash,point,a,b,0); assert.equal(flash.intensity,0);
console.log('Reflection faces are paced and swap atomically; the strongest lightning channel drives bounded directional light.');
