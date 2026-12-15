import assert from 'node:assert/strict';
import * as THREE from 'three';
import { B738Model, B738, B738_CG, B738_GEAR, B738_ENGINES, NOTCHES, b738Lift, stallAlpha, thrustMax, vfeFor, CD0, K_IND } from '../src/b738-flight.js';
import { isa } from '../src/atmosphere.js';
import { makeB738Controls } from '../src/b738-controls.js';

// Regression and numerical sanity tests only. These are not real-aircraft
// validation and do not make the prototype suitable for aviation use.
const dt = 1 / 120, wind = new THREE.Vector3(), ground = () => 0;
function run(f, seconds, update = () => {}) {
  for (let i = 0; i < seconds / dt; i++) {
    update(f, i * dt); f.step(dt, ground, wind);
    assert.ok(!f.crashed, `unexpected crash: ${f.crashed}`);
    for (const n of [f.pos.x, f.pos.y, f.pos.z, f.vel.x, f.vel.y, f.vel.z, f.w.x, f.w.y, f.w.z, f.fuel]) assert.ok(Number.isFinite(n));
  }
}
function fresh({ airborne = true, speed = 0, altitude = 0, fuel = B738.FUEL_START, mode = 'realistic' } = {}) {
  const f = new B738Model(); f.setMode(mode); f.fuel = fuel;
  f.reset(new THREE.Vector3(0, airborne ? altitude : B738_CG.y, 0), 90, speed, !airborne);
  return f;
}
assert.equal(B738_GEAR.length, 3); assert.equal(B738_ENGINES.length, 2);
assert.equal(B738.S, 124.577); assert.equal(CD0, 0.023); assert.equal(K_IND, 0.044);
assert.deepEqual(NOTCHES.map(n => n.flap), [0, 1, 2, 5, 10, 15, 25, 30, 40]);
assert.equal(vfeFor(5, 14), 250); assert.equal(vfeFor(40, 25), 162);
assert.ok(thrustMax(isa(0).rho, 0) > thrustMax(isa(10000).rho, 0.5));
assert.ok(b738Lift(0.1, 40, 25) > b738Lift(0.1, 0, 0));
assert.ok(stallAlpha(0, 0) > 0);
{
  const f = fresh({ airborne: false }); f.parkingBrake = true;
  f.placeOnGround(90, ground, 0);
  const cg = f.massProps().cgx;
  for (const [i, gear] of B738_GEAR.entries()) {
    const contact = gear.p.clone(); contact.x -= cg; contact.y += f.compress[i];
    const residual = contact.applyQuaternion(f.quat).add(f.pos).y;
    assert.ok(Math.abs(residual) < 0.012, `${gear.name} tire on runway: ${residual} m`);
    assert.ok(f.contacts[i] > 0, `${gear.name} strut loaded at spawn`);
  }
  run(f, 25);
  const W = f.mass * 9.80665, reaction = f.contacts.reduce((a, b) => a + b, 0);
  assert.ok(Math.abs(reaction / W - 1) < 0.05, `gear reaction ${reaction / W}`);
  assert.ok(f.vel.length() < 0.5, `parking speed ${f.vel.length()}`);
  assert.equal(f.engines.length, 2);
  assert.equal(f.setGear(false), false, 'gear interlock on the ground');
}
{
  const f = fresh({ airborne: true, speed: 145, altitude: 3000 });
  f.setFlaps(0); f.flaps = 0; f.slats = 0; f.gearDown = false; f.gearPos = 0; f.trimLevel();
  const y = f.pos.y, fuel = f.fuel;
  run(f, 30);
  assert.ok(Math.abs(f.pos.y - y) < 100, `trim drift ${f.pos.y - y} m`);
  assert.ok(f.fuel < fuel, 'fuel is consumed');
  assert.ok(f.out.nz > 0.8 && f.out.nz < 1.2, `load ${f.out.nz}`);
  f.failEngine(0); run(f, 2);
  assert.equal(f.engines[0].lit, false); assert.equal(f.engines[1].lit, true);
  assert.equal(f.out.enginesOut, 1);
}
{
  const f = fresh({ airborne: true, speed: 100, altitude: 2000 });
  f.setFlaps(99); assert.equal(f.flapCmd, 8);
  f.setFlaps(-5); assert.equal(f.flapCmd, 0);
  assert.equal(f.setReverser(true), false, 'reverse inhibited in flight');
  f.gearDown = true; f.gearPos = 1; assert.equal(f.setGear(false), true);
  run(f, 2); assert.ok(f.gearPos < 1 && f.gearPos > 0, 'gear transitions continuously');
}
{
  // A smoke test, not a real-world takeoff-distance validation.
  const f = fresh({ airborne: false });
  f.setFlaps(3); f.flaps = 5; f.slats = 14; f.setTakeoffTrim();
  f.parkingBrake = false;
  let lift = null;
  run(f, 40, (aircraft, t) => {
    aircraft.throttle = 1;
    const kias = (aircraft.out.ias || 0) * 1.943844;
    const pitch = Math.asin(new THREE.Vector3(1, 0, 0).applyQuaternion(aircraft.quat).y);
    aircraft.ctrl.de = kias > 138 ? Math.max(-1, Math.min(1, 3 * (8 * Math.PI / 180 - pitch) - 0.8 * aircraft.w.z)) : 0;
    if (!lift && !aircraft.onGround) lift = { t, kias, distance: Math.hypot(aircraft.pos.x, aircraft.pos.z) };
  });
  assert.ok(lift && lift.t > 10 && lift.t < 40 && lift.kias > 120 && lift.kias < 190, `takeoff ${JSON.stringify(lift)}`);
  assert.ok(f.pos.y > B738_CG.y + 1, `climb ${f.pos.y}`);
}
{
  // Representative loading only: fuel burn should not create an extreme aft
  // CG in the default setup or unload the nose strut at a runway spawn.
  for (const fuel of [0, B738.FUEL_START, B738.FUEL_MAX]) {
    const f = fresh({ airborne: false, fuel });
    const cgMac = .25 - (f.massProps().cgx - B738_CG.x) / B738.C;
    assert.ok(cgMac >= .24 && cgMac <= .27, `prototype CG at ${fuel} kg: ${cgMac}`);
    f.placeOnGround(90, ground, 0);
    for (const [i, g] of B738_GEAR.entries()) {
      const p = g.p.clone(); p.x -= f.massProps().cgx - B738_CG.x; p.y += f.compress[i];
      assert.ok(f.contacts[i] > 0 && Math.abs(p.applyQuaternion(f.quat).add(f.pos).y) < .012,
        `${g.name} loaded on runway at ${fuel} kg fuel`);
    }
  }
}
{
  // Same no-wind, Flaps 5 runway scenario across modes. A neutral column with
  // takeoff trim must not rotate by itself; a deliberate pull may lift off
  // but must not trigger the old rapid pitch-up transient.
  const takeoff = mode => {
    const f = fresh({ airborne: false, mode }); f.placeOnGround(90, ground, 0);
    f.setFlaps(3); f.flaps = 5; f.slats = 14; f.setTakeoffTrim();
    f.parkingBrake = false; f.throttle = 1;
    return f;
  };
  const speed = f => (f.out.ias || 0) * 1.943844, deg = 180 / Math.PI;
  const neutral = takeoff('medium');
  for (let i = 0; i < 50 / dt && speed(neutral) < neutral.vSpeed(155); i++) {
    neutral.step(dt, ground, wind);
    assert.ok(neutral.onGround && neutral.contacts[0] > 0 && !neutral.crashed, 'takeoff trim alone pulled the nose up');
  }
  assert.ok(speed(neutral) >= neutral.vSpeed(155), 'neutral-column takeoff roll reached the test speed');
  for (const [mode, pull] of [['realistic', .65], ['medium', .65], ['easy', .33]]) {
    const f = takeoff(mode);
    let rotateAt, lift, peak = 0;
    for (let i = 0; i < 48 / dt; i++) {
      const t = i * dt;
      if (speed(f) >= f.vSpeed(B738.VR_210)) rotateAt ??= t;
      if (rotateAt !== undefined) f.ctrl.de = Math.min(pull, (t - rotateAt) * pull);
      f.step(dt, ground, wind);
      assert.ok(!f.crashed && !f.scrapeT, `${mode}: tail scrape or crash on a controlled pull`);
      peak = Math.max(peak, f.w.z * deg);
      if (!f.onGround) lift ??= { t, ias: speed(f), pitch: Math.asin(new THREE.Vector3(1, 0, 0).applyQuaternion(f.quat).y) * deg };
      if (lift && t - lift.t >= 1.1) break;
    }
    assert.ok(lift && lift.ias >= 155 && lift.ias <= 175 && lift.pitch >= 6 && lift.pitch <= 9,
      `${mode}: controlled liftoff ${JSON.stringify(lift)}`);
    assert.ok(peak > 2 && peak < 4.5, `${mode}: peak rotation ${peak.toFixed(2)}°/s`);
    console.log(`737 ${mode}: peak ${peak.toFixed(2)}°/s, liftoff ${lift.ias.toFixed(1)} KIAS at ${lift.pitch.toFixed(2)}°`);
  }
}
// Test the landing assist separately from wheel, runway and flight integration.
for (const mode of ['easy','medium','realistic']) {
  const f = fresh({airborne:false, mode});
  const lever = makeB738Controls({fdm:f, toast(){}});
  const update = () => f.updateSpeedbrakes(1/60, 135);
  const hold = seconds => { for (let i=0;i<seconds*60;i++) update(); };
  const mainContact = () => { f.contacts = [0, 250000, 250000]; f.onGround = true; };
  const approach = () => { f.contacts = [0,0,0]; f.onGround = false; hold(2); };
  f.throttle = 0;
  f.vel.set(60,0,0); mainContact(); hold(4);
  assert.equal(f.spoilers, 0, `${mode}: runway roll at idle cannot deploy the brakes`);
  approach(); f.onGround = true; f.contacts = [100000,0,0]; update();
  assert.equal(f.speedbrakesSelected, false, 'nose-only contact cannot deploy the assist');
  mainContact(); hold(4);
  assert.equal(f.spoilers, mode === 'realistic' ? 0 : 1, `${mode}: main-gear touchdown`);
  if (mode !== 'realistic') {
    lever.spoilers(); assert.equal(f.speedbrakesSelected, false, 'one press overrides automatic deployment');
    hold(4); assert.equal(f.spoilers, 0, 'manual stow remains selected even at idle and rollout speed');
    approach(); mainContact(); hold(4); assert.equal(f.spoilers, 1, 'assist resets on a new landing');
    f.leverTrim = [.55,-.2]; hold(4); assert.equal(f.spoilers, 0, 'advancing one thrust lever stows the assist');
    f.leverTrim = [0,0]; hold(4); assert.equal(f.spoilers, 0, 'reducing thrust during a roll does not redeploy');
    approach(); mainContact(); hold(4); f.vel.set(4,0,0); hold(4);
    assert.equal(f.spoilers, 0, 'assist retracts at taxi speed');
  }
  lever.spoilers(); hold(4); assert.equal(f.spoilers, 1, 'manual deployment works');
  lever.spoilers(); hold(4); assert.equal(f.spoilers, 0, 'manual stow works');
}
console.log('PASS experimental B738 geometry, flaps, engines, balance, ground equilibrium, trim, interlocks, takeoff and speedbrake control');
