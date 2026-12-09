import assert from 'node:assert/strict';
import * as THREE from 'three';
import { HornetModel } from '../src/f18c.js';
import { FlightModel } from '../src/flight.js';
import { C172Model } from '../src/c172.js';
import { DA40Model } from '../src/da40.js';
import { SF50Model } from '../src/sf50.js';
import { F27Model } from '../src/f27.js';
import * as IL76 from '../src/il76.js';
import { DamageEngine } from '../src/damage-engine.js';

const IL76Model = Object.values(IL76).find((v) => typeof v === 'function' && v.prototype?.step);
const flatGround = () => 0;
const noWind = new THREE.Vector3();

function attitudeDeg(q) {
  const f = new THREE.Vector3(1, 0, 0).applyQuaternion(q);
  const u = new THREE.Vector3(0, 1, 0).applyQuaternion(q);
  const r = new THREE.Vector3(0, 0, 1).applyQuaternion(q);
  return {
    pitch: Math.asin(Math.max(-1, Math.min(1, f.y))) * 180 / Math.PI,
    bank: Math.atan2(-r.y, u.y) * 180 / Math.PI,
  };
}

// 1. Over-G snaps 1st wing (flyable with strong roll pull), then 2nd over-G detaches BOTH wings -> wingless tumble!
{
  const fdm = new HornetModel();
  fdm.reset(new THREE.Vector3(0, 1500, 0), 90, 190, false, 0, { gearDown: false });
  const dmg = new DamageEngine('f18c', fdm);
  fdm.out.nzAero = 8.4;
  fdm.w.x = 0.2;
  fdm.crash('airframe overstressed (8.4 g)', 'overstress');

  assert.equal(fdm.crashed, null, 'Moderate over-G should shear one wing, not instantly end the flight');
  assert.ok(dmg.parts.leftWing.detached !== dmg.parts.rightWing.detached, 'Exactly one wing should detach');
  assert.ok(dmg.hasActiveFire(), 'Severed wing root should ignite fuel fire');

  const missingSide = dmg.parts.leftWing.detached ? -1 : 1;
  fdm.w.set(0, 0, 0);
  for (let i = 0; i < 60; i++) dmg.stepPhysics(fdm, 1 / 240, flatGround);
  assert.equal(Math.sign(fdm.w.x), missingSide, 'Missing wing must roll the aircraft toward the severed side');
  assert.ok(Math.abs(fdm.w.x) > 0.15, `Asymmetric roll rate should be substantial (${fdm.w.x.toFixed(3)} rad/s)`);

  // Second overstress shears the remaining wing -> BOTH wings detached, wingless fuselage drops rapidly!
  fdm.crash('airframe overstressed (8.8 g)', 'overstress');
  assert.equal(fdm.crashed, null, 'Second moderate over-G detaches the second wing into ballistic tumble');
  assert.ok(dmg.parts.leftWing.detached && dmg.parts.rightWing.detached, 'Both wings must be detached');
  assert.ok(dmg.hudBadges().some((b) => b.label === 'BOTH WINGS LOST'), 'HUD must show BOTH WINGS LOST');

  const y0 = fdm.pos.y;
  for (let i = 0; i < 360; i++) {
    fdm.step(1 / 120, flatGround, noWind);
    dmg.stepPhysics(fdm, 1 / 120, flatGround);
  }
  assert.ok(fdm.pos.y < y0 - 20 && fdm.vel.y < -15, `Wingless fuselage must lose lift and fall rapidly (dY=${(fdm.pos.y - y0).toFixed(1)}, vy=${fdm.vel.y.toFixed(1)})`);

  // High-sink ground impact with both wings gone must trigger fatal crash breakup.
  fdm.vel.set(70, -10, 0);
  fdm.crash('belly hit the ground', 'impact');
  assert.ok(fdm.crashed, 'High-sink wingless ground impact must be fatal');
}

// 2. Repeated wing strikes must NEVER get stuck at 24% — both wings wear to 0% and detach cleanly!
{
  const fdm = new F27Model();
  fdm.reset(new THREE.Vector3(0, 2.29, 0), 90, 25, true, 0, { gearDown: true });
  const dmg = new DamageEngine('f27', fdm);
  fdm.vel.set(25, -1.0, 0);
  for (let hit = 0; hit < 6; hit++) {
    dmg._lastWingStrikeAt.left = -1e9;
    fdm.crash('left wingtip hit the ground', 'impact');
  }
  for (let hit = 0; hit < 6; hit++) {
    dmg._lastWingStrikeAt.right = -1e9;
    fdm.crash('right wingtip hit the ground', 'impact');
  }
  assert.ok(dmg.parts.leftWing.detached && dmg.parts.rightWing.detached, 'Both wings must detach after repeated strikes (never stuck at 24%)');
  assert.equal(dmg.parts.leftWing.hp, 0);
  assert.equal(dmg.parts.rightWing.hp, 0);
}

// 3. Losing ONE wheel (left main or nose) follows real rigid-body physics across ALL 7 aircraft:
//    zero pos.y teleports, and the missing-gear side drops smoothly onto the runway!
for (const [id, Cls, cgH] of [
  ['f18c', HornetModel, 1.85],
  ['sr71', FlightModel, 2.30],
  ['c172', C172Model, 1.15],
  ['da40', DA40Model, 0.79],
  ['sf50', SF50Model, 1.20],
  ['f27', F27Model, 2.29],
  ['il76', IL76Model, 3.80],
]) {
  // 3a. Lose LEFT main gear while rolling
  const fdm = new Cls();
  fdm.reset(new THREE.Vector3(0, cgH, 0), 90, 0, true, 0, { gearDown: true });
  const dmg = new DamageEngine(id, fdm);
  for (let i = 0; i < 120; i++) { fdm.step(1 / 120, flatGround, noWind); dmg.stepPhysics(fdm, 1 / 120, flatGround); }
  const yStart = fdm.pos.y;
  fdm.vel.set(20, 0, 0);
  dmg.breakGearSide(-1, fdm);

  let maxStepJumpY = 0;
  let prevY = fdm.pos.y;
  let sawSparks = false;
  for (let i = 0; i < 360; i++) {
    fdm.step(1 / 120, flatGround, noWind);
    dmg.stepPhysics(fdm, 1 / 120, flatGround);
    const dy = Math.abs(fdm.pos.y - prevY);
    if (dy > maxStepJumpY) maxStepJumpY = dy;
    prevY = fdm.pos.y;
    if (dmg.scrapeCount > 0) sawSparks = true;
    assert.equal(fdm.crashed, null, `${id}: losing left main wheel at 20 m/s should not fatally explode`);
  }
  const att = attitudeDeg(fdm.quat);
  assert.ok(maxStepJumpY < 0.05, `${id}: left gear loss must not teleport vertically (maxStepJumpY=${maxStepJumpY.toFixed(4)}m)`);
  assert.ok(fdm.pos.y < yStart - 0.05, `${id}: CG must settle lower when left gear is gone (${yStart.toFixed(2)} -> ${fdm.pos.y.toFixed(2)})`);
  assert.ok(att.bank < -4.0, `${id}: missing left gear side must drop down (bank=${att.bank.toFixed(1)}°)`);
  assert.ok(sawSparks, `${id}: leaning missing-gear side must generate runway scrape sparks`);

  // 3b. Lose NOSE gear while rolling -> nose must pitch down cleanly with zero teleport
  const fdmN = new Cls();
  fdmN.reset(new THREE.Vector3(0, cgH, 0), 90, 0, true, 0, { gearDown: true });
  const dmgN = new DamageEngine(id, fdmN);
  for (let i = 0; i < 120; i++) { fdmN.step(1 / 120, flatGround, noWind); dmgN.stepPhysics(fdmN, 1 / 120, flatGround); }
  fdmN.vel.set(15, 0, 0);
  dmgN.breakGearSide(0, fdmN);
  let maxStepJumpN = 0;
  let prevYN = fdmN.pos.y;
  for (let i = 0; i < 360; i++) {
    fdmN.step(1 / 120, flatGround, noWind);
    dmgN.stepPhysics(fdmN, 1 / 120, flatGround);
    const dy = Math.abs(fdmN.pos.y - prevYN);
    if (dy > maxStepJumpN) maxStepJumpN = dy;
    prevYN = fdmN.pos.y;
  }
  const attN = attitudeDeg(fdmN.quat);
  assert.ok(maxStepJumpN < 0.05, `${id}: nose gear loss must not teleport vertically (maxStepJumpN=${maxStepJumpN.toFixed(4)}m)`);
  assert.ok(attN.pitch < -4.0, `${id}: missing nose gear must pitch nose down (pitch=${attN.pitch.toFixed(1)}°)`);
}

// 4. Hard landing collapses gear & gearless belly slide decelerates cleanly to a survived stop!
{
  const fdm = new HornetModel();
  fdm.reset(new THREE.Vector3(0, 3.0, 0), 90, 62, false, -5, { gearDown: true });
  const dmg = new DamageEngine('f18c', fdm);
  fdm.vel.set(60, -6.4, 0);
  fdm.crash('Hard landing', 'hard-landing');

  assert.equal(fdm.crashed, null, 'Survivable hard landing should collapse gear instead of instant death');
  assert.ok(dmg.gear.some((g) => g.broken), 'At least one landing gear leg must collapse');
  assert.ok(fdm.gearBroken.some(Boolean), 'FDM gearBroken array must reflect collapsed legs');

  dmg.breakGear([0, 1, 2], fdm);
  assert.ok(dmg.allGearLost(fdm), 'All gear legs should be broken');
  fdm.pos.set(0, 0.85, 0);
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

// 5. Catastrophic inverted lawn-dart slam STILL triggers full fatal crash!
{
  const fdm = new FlightModel();
  fdm.reset(new THREE.Vector3(0, 5, 0), 90, 210, false, -45, { gearDown: false });
  const dmg = new DamageEngine('sr71', fdm);
  fdm.vel.set(140, -140, 0);
  fdm.crash('nose hit the ground', 'impact');
  assert.ok(fdm.crashed, 'High-speed steep nose-in slam must remain fatal');
}

// 6. Engine fire damages engine over time and eventually seizes it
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

// 7. Double-slicing both wings on a single merged wing+fuselage mesh restores original geometry cleanly on repair!
{
  const fdm = new HornetModel();
  const dmg = new DamageEngine('f18c', fdm);
  const root = new THREE.Group();
  const model = new THREE.Group();
  root.add(model);
  // Build a merged box spanning z in [-6, +6] (left wing + fuselage + right wing)
  const origGeo = new THREE.BoxGeometry(2, 0.4, 12, 1, 1, 12);
  const mesh = new THREE.Mesh(origGeo, new THREE.MeshBasicMaterial());
  mesh.name = 'MergedAirframe';
  model.add(mesh);
  const visual = { root, model };

  dmg.detachWing(-1, fdm);
  dmg.updateVisuals(visual, fdm, null, 1 / 60);
  assert.notEqual(mesh.geometry, origGeo, 'Left wing slice should replace merged geometry');
  assert.ok(mesh.geometry.boundingBox.min.z >= -dmg.spec.wingRootZ - 0.8, 'Left wing triangles sliced off');

  dmg.detachWing(1, fdm);
  dmg.updateVisuals(visual, fdm, null, 1 / 60);
  assert.ok(mesh.geometry.boundingBox.max.z <= dmg.spec.wingRootZ + 0.8, 'Right wing triangles also sliced off');
  assert.equal(dmg._slicedMeshes.length, 1, 'Double-slice must keep a single entry referencing untouched origGeo');
  assert.equal(dmg._slicedMeshes[0].origGeo, origGeo);

  dmg.restoreVisuals();
  assert.equal(mesh.geometry, origGeo, 'Repair/reset must restore the original unmodified BufferGeometry');
}

console.log('damage-engine-test ok');
