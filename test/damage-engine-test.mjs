import assert from 'node:assert/strict';
import * as THREE from 'three';
import { HornetModel } from '../src/f18c.js';
import { FlightModel } from '../src/flight.js';
import { DamageEngine } from '../src/damage-engine.js';

const flatGround = () => 0;
const noWind = new THREE.Vector3();

// 1. Over-G snaps ONE wing instead of instant death, and creates asymmetric roll/drag/fire.
{
  const fdm = new HornetModel();
  fdm.reset(new THREE.Vector3(0, 1200, 0), 90, 190, false, 0, { gearDown: false });
  const dmg = new DamageEngine('f18c', fdm);
  fdm.out.nzAero = 8.4; // just past 7.5g limit
  fdm.w.x = 0.2;
  fdm.crash('airframe overstressed (8.4 g)', 'overstress');

  assert.equal(fdm.crashed, null, 'Moderate over-G should shear one wing, not instantly end the flight');
  assert.ok(dmg.parts.leftWing.detached !== dmg.parts.rightWing.detached, 'Exactly one wing should detach');
  assert.ok(dmg.hasActiveFire(), 'Severed wing root should ignite fuel fire');

  // Step 1-wing aerodynamics and confirm strong roll pull toward the severed wing!
  const missingSide = dmg.parts.leftWing.detached ? -1 : 1;
  fdm.w.set(0, 0, 0);
  for (let i = 0; i < 60; i++) dmg.stepPhysics(fdm, 1 / 240, flatGround);
  assert.equal(Math.sign(fdm.w.x), missingSide, 'Missing wing must roll the aircraft toward the severed side');
  assert.ok(Math.abs(fdm.w.x) > 0.15, `Asymmetric roll rate should be substantial (${fdm.w.x.toFixed(3)} rad/s)`);

  // Overstressing a SECOND time while already on 1 wing triggers total structural breakup.
  fdm.crash('airframe overstressed (8.8 g)', 'overstress');
  assert.ok(fdm.crashed, 'Second overstress on remaining wing must trigger fatal breakup');
}

// 2. Hard landing collapses landing gear rather than instant death, then forces a real belly slide to a stop!
{
  const fdm = new HornetModel();
  fdm.reset(new THREE.Vector3(0, 3.0, 0), 90, 62, false, -5, { gearDown: true });
  const dmg = new DamageEngine('f18c', fdm);
  fdm.vel.set(60, -6.4, 0); // hard touchdown past sinkMax (~4.5) but below catastrophic (~11.8)
  fdm.crash('Hard landing', 'hard-landing');

  assert.equal(fdm.crashed, null, 'Survivable hard landing should collapse gear instead of instant death');
  assert.ok(dmg.gear.some((g) => g.broken), 'At least one landing gear leg must collapse');
  assert.ok(fdm.gearBroken.some(Boolean), 'FDM gearBroken array must reflect collapsed legs');

  // Now lose all gear and slide on the belly to a stop!
  dmg.breakGear([0, 1, 2], fdm);
  assert.ok(dmg.allGearLost(fdm), 'All gear legs should be broken');
  fdm.pos.set(0, 0.96, 0);
  fdm.vel.set(45, -1.2, 0);
  fdm.throttle = 0;
  for (const e of fdm.engines) { e.dry = 0; e.ab = 0; e.thrust = 0; }

  let sawSparks = false;
  for (let step = 0; step < 3600 && !fdm.crashed && !dmg.bellySurvived; step++) {
    fdm.step(1 / 120, flatGround, noWind);
    dmg.stepPhysics(fdm, 1 / 120, flatGround);
    if (dmg.scrapeCount > 0) sawSparks = true;
  }
  assert.equal(fdm.crashed, null, 'Controlled gearless belly landing should be survivable');
  assert.ok(sawSparks, 'Belly slide must generate friction spark points');
  assert.ok(dmg.bellySurvived, 'Belly slide should decelerate cleanly to a survived stop');
}

// 3. Catastrophic inverted lawn-dart slam STILL triggers full fatal crash!
{
  const fdm = new FlightModel();
  fdm.reset(new THREE.Vector3(0, 5, 0), 90, 210, false, -45, { gearDown: false });
  const dmg = new DamageEngine('sr71', fdm);
  fdm.vel.set(140, -140, 0);
  fdm.crash('nose hit the ground', 'impact');
  assert.ok(fdm.crashed, 'High-speed steep nose-in slam must remain fatal');
}

// 4. Engine fire damages engine over time and eventually seizes it
{
  const fdm = new HornetModel();
  fdm.reset(new THREE.Vector3(0, 1000, 0), 90, 160, false, 0, { gearDown: false });
  const dmg = new DamageEngine('f18c', fdm);
  fdm.throttle = 1.0;
  dmg.igniteEngine(0, fdm, 0.95);
  assert.ok(dmg.engines[0].fire > 0.8);
  for (let i = 0; i < 600; i++) dmg.stepPhysics(fdm, 1 / 60, flatGround);
  assert.ok(dmg.engines[0].failed, 'Sustained full-throttle engine fire must seize the engine');
  assert.ok(dmg.hudBadges().some((b) => b.label.includes('ENG 1')));
}

console.log('damage-engine-test ok');
