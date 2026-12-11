import assert from 'node:assert/strict';
import * as THREE from 'three';
import { RainField, RAIN_WRAP } from '../src/rain3d.js';
import { Lightning, makeRng, strokeLight } from '../src/lightning.js';
import { flowSpeed, glassMobility } from '../src/glasswater.js';

// rain: nested boxes all divide the wrap so drops keep their place when the offset wraps; heavier rain draws more of them
const rain = new RainField(4096);
const tiers = new Array(4).fill(0), seed = rain.mesh.geometry.getAttribute('iSeed').array;
for (let i = 0; i < 4096; i++) tiers[Math.floor(seed[i * 4 + 3])]++;
assert.ok(tiers[3] > tiers[2] * 0.8 && tiers[2] > tiers[1] * 1.6 && tiers[1] > tiers[0] * 2.4, `nested tiers ${tiers}`);
for (const b of rain.uniforms.uBoxes.value) assert.equal(RAIN_WRAP % b, 0);
rain.setBudget(0.25); assert.equal(rain.mesh.geometry.instanceCount, 1024);
rain.update(0.016, { x: 0, y: 0, z: -77 }, { x: 0, y: 0, z: 0 }, 1, true, 1);
assert.ok(rain.uniforms.uVel.value.z > 70, 'streaks follow the relative velocity at flying speed');
assert.ok(rain.uniforms.uVel.value.y < 0, 'rain falls');

// lightning: a ground flash is a connected, branching channel from the cloud to the ground with a stepped leader and restrikes
const L = new Lightning(makeRng(1234)), cam = new THREE.PerspectiveCamera(60, 1.6, 0.1, 1e5);
cam.position.set(0, 400, 0); cam.updateMatrixWorld();
const ctx = { base: 1500, ground: () => 100, visibility: 20000 };
let ground = 0;
for (let i = 0; i < 12 && ground < 3; i++) { L.flashes.length = 0; L.queue(2500); L.update(0, cam, ctx); if (L.flashes[0]?.kind === 'ground') { ground++; checkGround(L.flashes[0]); } }
assert.ok(ground > 0, 'ground flashes occur');
function checkGround(f) {
  const main = f.segs.filter((s) => s.level === 0);
  assert.ok(main.length >= 100, 'tortuous main channel');
  assert.ok(f.segs.some((s) => s.level === 1), 'branches');
  const foot = main[main.length - 1].b, top = main[0].a;
  assert.ok(Math.abs(foot.y - 100) < 1e-6 && top.y > 1500, 'from the cloud to the ground');
  for (let i = 1; i < main.length; i++) assert.ok(main[i].a.distanceTo(main[i - 1].b) < 1e-9, 'continuous');
  assert.ok(f.age < 0 && f.leader > 0, 'leader before the return stroke');
}
// leader is faint and partial, the return stroke bright and complete, later strokes re-light the channel
const f = L.flashes[0], total = f.segs.length;
L.update(0.016, cam, ctx);
assert.ok(L.segCount > 0 && L.segCount < total && L.level === 0, 'leader feels downward without lighting the scene');
const leaderMax = Math.max(...Array.from({ length: L.segCount }, (_, i) => L.bufB[i * 4 + 3]));
f.age = 0.001; L.update(0.016, cam, ctx);
const strikeMax = Math.max(...Array.from({ length: L.segCount }, (_, i) => L.bufB[i * 4 + 3]));
assert.ok(strikeMax > leaderMax * 10 && L.level > 0.3, 'return stroke is far brighter than the leader');
assert.ok(strokeLight(0, 0.016) > strokeLight(0.3, 0.016) && strokeLight(-0.1, 0) === 0);
f.age = f.end + 1; L.update(0.016, cam, ctx);
assert.equal(L.flashes.length, 0); assert.equal(L.mesh.visible, false);
// in-cloud flash when the camera is inside the storm
L.queue(800); L.update(0, cam, { ...ctx, inCloud: 1 });
assert.equal(L.flashes[0].kind, 'cloud');

// glass: airflow takes over from gravity with airspeed, never faster than 6 m/s
assert.equal(glassMobility(0), 0); assert.equal(glassMobility(60), 1);
assert.ok(flowSpeed(40) < flowSpeed(150) && flowSpeed(1000) === 6);
console.log('rain-lightning ok');
