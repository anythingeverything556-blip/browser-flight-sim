import assert from 'node:assert/strict';
import { Vector3 } from 'three';
import { B738Model, B738, B738_CG, NOTCH_TAKEOFF, NOTCHES } from '../src/b738-flight.js';
import { attitude } from '../src/autopilot.js';

const dt = 1/120, ground = () => 0, wind = new Vector3(), degrees = 180/Math.PI, KT = 1.943844;
const step = (f, n) => { for (let i = 0; i < n; i++) f.step(dt, ground, wind); assert.equal(f.crashed, null); };
const modes = ['realistic', 'medium', 'easy'];
for (const mode of modes) for (const fuel of [0, B738.FUEL_START, B738.FUEL_MAX]) {
  function make() {
    const f = new B738Model(); f.setMode(mode); f.fuel = fuel;
    // At zero modeled fuel mass, override fuel availability only so that
    // thrust can exercise the mass extremes without inventing a fuel load.
    f.unlimitedFuel = fuel === 0;
    return f;
  }
  const roll = make();
  roll.reset(new Vector3(0, B738_CG.y, 0), 90, 0, true);
  roll.placeOnGround(90, ground, 0);
  roll.setFlaps(NOTCH_TAKEOFF);
  roll.flaps = NOTCHES[NOTCH_TAKEOFF].flap; roll.slats = NOTCHES[NOTCH_TAKEOFF].slat;
  const trim = roll.setTakeoffTrim(), vr = roll.vSpeed(B738.VR_210);
  roll.throttle = 1;
  let maxRise = -Infinity;
  const takeoffAttitude = attitude(roll.quat).pitch * degrees;
  for (let i = 0; roll.out.ias * KT < vr && i < 40 / dt; i++) {
    step(roll, 1);
    const rise = attitude(roll.quat).pitch * degrees - takeoffAttitude;
    maxRise = Math.max(maxRise, rise);
    assert.ok(roll.onGround && roll.contacts[0] > 0 && rise < 1, `${mode}/${fuel}: neutral column before VR`);
  }
  assert.ok(roll.out.ias * KT >= vr, `${mode}/${fuel}: reached modeled VR`);
  const clean = () => {
    const f = make();
    f.reset(new Vector3(0,3000,0), 63, 145, false, 0, { flapNotch: 0, gearDown: false });
    return f;
  };
  const level = clean();
  const before = level.quat.clone(), vv = level.vel.clone();
  assert.equal(level.flaps, 0); assert.equal(level.gearPos, 0);
  level.trimLevel();
  assert.ok(before.angleTo(level.quat) < 1e-6 && vv.distanceTo(level.vel) < 1e-6, 're-trimming at the same state must not add pitch or flight path angle');
  step(level, 60 / dt);
  assert.ok(Math.abs(level.pos.y - 3000) < 8 && Math.abs(level.vel.y) < .2 && level.out.staticMargin > 0, `${mode}/${fuel}: trimmed flight`);
  for (const direction of [-1, 1]) {
    const f = clean(), start = attitude(f.quat).pitch;
    f.ctrl.de = direction * .2;
    step(f, 120);
    const delta = (attitude(f.quat).pitch - start) * degrees;
    assert.ok(delta * direction > .3 && Math.abs(delta) < 7, `${mode}/${fuel}: commanded ${direction} produced ${delta}°`);
  }
  console.log(`${mode} fuel=${fuel} kg VR=${vr.toFixed(1)} kt trim=${trim.toFixed(3)} neutral pitch rise=${maxRise.toFixed(2)}° clean 60s altitude drift=${(level.pos.y - 3000).toFixed(2)} m`);
}
console.log('PASS B738 prototype neutral-column acceleration, trim, pitch response and fuel matrix');
