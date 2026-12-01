import assert from 'node:assert/strict';
import * as THREE from 'three';
import { C172Model, C172_CG } from '../src/c172.js';
import { surfaceTyreGrip, tyre, MU_PEAK } from '../src/flight.js';

assert.equal(surfaceTyreGrip(0, 70), MU_PEAK, 'dry friction unchanged at speed');
assert.equal(surfaceTyreGrip(1, 2), MU_PEAK, 'low speed grip unchanged on wet ground');
assert.equal(surfaceTyreGrip(2, -32), surfaceTyreGrip(1, 32), 'wetness clamped; symmetric speed');
assert(surfaceTyreGrip(1, 30) < surfaceTyreGrip(0.5, 30));
const dryForce = [...tyre(-0.08, 0.08, 2200)];
const wetForce = [...tyre(-0.08, 0.08, 2200, surfaceTyreGrip(1, 26))];
assert(wetForce[0] > dryForce[0] && wetForce[0] < 0, 'less longitudinal braking');
assert(wetForce[1] > dryForce[1] && wetForce[1] < 0, 'less lateral grip');

const ground = () => 0, wind = new THREE.Vector3();
function rollout(wetness) {
  const f = new C172Model();
  f.reset(new THREE.Vector3(0, C172_CG.y, 0), 90, 26, true);
  f.throttle = 0; f.magnetos = false; f.parkingBrake = false; f.brakes = 1;
  f.surfaceWetness = wetness;
  for (let i = 0; i < 20 * 120; i++) {
    f.step(1 / 120, ground, wind);
    assert(!f.crashed, f.crashed);
    if (Math.hypot(f.vel.x, f.vel.z) < 1) return { seconds: (i + 1) / 120, distance: Math.hypot(f.pos.x, f.pos.z) };
  }
  throw new Error('rollout did not slow to 1 m/s');
}
const dry = rollout(0), damp = rollout(0.5), wet = rollout(1);
assert(dry.distance < damp.distance && damp.distance < wet.distance);
assert(dry.seconds < damp.seconds && damp.seconds < wet.seconds);
console.log(`PASS C172 braking from 26 m/s to 1 m/s: ${dry.distance.toFixed(1)} m dry, ${damp.distance.toFixed(1)} m damp, ${wet.distance.toFixed(1)} m wet`);

function airborne(wetness) {
  const f = new C172Model();
  f.reset(new THREE.Vector3(0, 450, 0), 90, 45, false);
  f.surfaceWetness = wetness;
  for (let i = 0; i < 240; i++) f.step(1 / 120, ground, wind);
  assert(!f.onGround);
  return [f.pos.toArray(), f.vel.toArray(), f.quat.toArray()];
}
assert.deepEqual(airborne(0), airborne(1), 'wet grip does not alter airborne dynamics');
console.log('PASS wet tyre limits and airborne invariance');
