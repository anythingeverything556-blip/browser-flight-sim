// Fleet regression: neutral pilot controls should not command a turn, but the
// pilot and autopilot must be able to change heading normally.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import * as THREE from 'three';
import { FlightModel } from '../src/flight.js';
import { HornetModel } from '../src/f18c.js';
import { C172Model } from '../src/c172.js';
import { DA40Model } from '../src/da40.js';
import { SF50Model } from '../src/sf50.js';
import { F27Model } from '../src/f27.js';
import { IL76Model } from '../src/il76.js';
import { c172HandsOffCommand, lateralHandsOffFrame, resetHandsOff } from '../src/handsoff.js';
import { meanWindVector, Turbulence } from '../src/turbulence.js';

const fleet = [
  ['SR-71', FlightModel, 310, 8000], ['F/A-18C', HornetModel, 130, 4000],
  ['C172', C172Model, 55, 2000], ['DA40', DA40Model, 62, 2000],
  ['SF50', SF50Model, 130, 5000], ['F27', F27Model, 105, 3000],
  ['Il-76', IL76Model, 195, 6000],
];
const attitude = f => {
  const forward = new THREE.Vector3(1, 0, 0).applyQuaternion(f.quat);
  const right = new THREE.Vector3(0, 0, 1).applyQuaternion(f.quat);
  return { heading: Math.atan2(forward.z, forward.x), bank: Math.asin(Math.max(-1, Math.min(1, -right.y))) };
};
const wrap = n => Math.atan2(Math.sin(n), Math.cos(n));
const dt = 1 / 60, rad = 180 / Math.PI;
for (const [name, Model, speed, altitude] of fleet) {
  const f = new Model();
  f.reset(new THREE.Vector3(0, altitude, 0), 90, speed, false); f.crashOff = true;
  const wind = meanWindVector(8 / 1.943844, 320, altitude, altitude);
  f.vel.add(wind);
  const random = Math.random; let seed = 7;
  Math.random = () => ((seed = seed * 16807 % 2147483647) / 2147483647);
  const turbulence = new Turbulence(), h = {}, axes = { roll: 0, yaw: 0 }, start = attitude(f).heading;
  let maxBank = 0;
  try {
    for (let i = 0; i < 3600; i++) {
      f.ctrl.da = f.ctrl.dr = 0;
      lateralHandsOffFrame(f, axes, h, dt, true);
      const gust = turbulence.update(dt, f.out.V || speed, altitude, 0.1, f.vel);
      f.step(dt, () => 0, wind.clone().add(gust));
      assert.ok(!f.crashed && Number.isFinite(f.pos.y), `${name} flight model failed`);
      maxBank = Math.max(maxBank, Math.abs(attitude(f).bank));
    }
  } finally { Math.random = random; }
  const heading = Math.abs(wrap(attitude(f).heading - start)) * rad;
  assert.ok(heading < 2 && maxBank * rad < 3, `${name}: heading ${heading.toFixed(2)}, bank ${(maxBank * rad).toFixed(2)}`);
  console.log(`PASS ${name}: 60s neutral controls, heading change ${heading.toFixed(2)}°, max bank ${(maxBank * rad).toFixed(2)}°`);
}
{
  const f = new C172Model(); f.reset(new THREE.Vector3(0, 1.15, 0), 90, 0, true);
  f.onGround = true; const h = {}, ax = { roll: 0, yaw: 0 };
  c172HandsOffCommand(f, ax, h, dt);
  assert.notEqual(h.hold, null, 'capture runway heading while stationary, before the aircraft begins to drift');
  const first = h.hold;
  f.quat.premultiply(new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), 0.1));
  f.vel.set(10, 0, 0); c172HandsOffCommand(f, ax, h, dt);
  assert.equal(h.hold, first, 'heading target survives the first motion');
  resetHandsOff(h); c172HandsOffCommand(f, ax, h, dt);
  assert.notEqual(h.hold, first, 'a new flight or autopilot handoff captures the new heading');
}
{
  const f = new HornetModel(); f.reset(new THREE.Vector3(0, 4000, 0), 90, 130, false);
  const h = {}, ax = { roll: 0.7, yaw: -0.6 };
  f.ctrl.da = 0.7; f.ctrl.dr = -0.6; f.ctrl.de = 0.3;
  lateralHandsOffFrame(f, ax, h, dt, true);
  assert.equal(f.ctrl.da, 0.7, 'pilot roll is not overridden');
  assert.equal(f.ctrl.dr, -0.6, 'pilot yaw is not overridden');
  assert.equal(f.ctrl.de, 0.3, 'pitch is not touched');
  h.hold = 2; lateralHandsOffFrame(f, ax, h, dt, false);
  assert.equal(h.hold, undefined, 'disabled assist clears its old heading');
}
const main = fs.readFileSync(new URL('../src/main.js', import.meta.url), 'utf8');
assert.match(main, /if \(!STICK_GA\) lateralHandsOffFrame\(fdm, controls\.axes, gaCtl\.h/);
assert.match(main, /else \{ c172Rotation\.active = false; resetHandsOff\(\); assist\.release\(\)/, 'autopilot/tour handoff clears stale heading');
assert.match(main, /!takeoff\.on && !landAid\.on/, 'lateral assist yields to takeoff and landing automation');
console.log('fleet straight-flight regression passed');
