// Closed-loop crosswind route tracking with the seven production flight models.
// A NAV course is a ground track, not a commanded magnetic/true heading.
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { FlightModel } from '../src/flight.js';
import { HornetModel } from '../src/f18c.js';
import { C172Model } from '../src/c172.js';
import { DA40Model } from '../src/da40.js';
import { SF50Model } from '../src/sf50.js';
import { F27Model } from '../src/f27.js';
import { IL76Model } from '../src/il76.js';
import { Autopilot, SR71_AP, attitude } from '../src/autopilot.js';
import { C172_AP, DA40_AP, F27_AP } from '../src/propap.js';
import { SF50_AP, apTrimServo } from '../src/sf50ap.js';
import { IL76_AP } from '../src/il76ap.js';
import { F18C_AP } from '../src/f18cap.js';
import { isa } from '../src/atmosphere.js';
import { airData, trueAirspeedFromCas } from '../src/airdata.js';
import { Navigation } from '../src/nav.js';
import { Geo, destination } from '../src/geo.js';

const FT = 3.28084, KT = 1.943844, dt = 1 / 60, flat = () => 0;
const fleet = [
  ['SR-71', FlightModel, SR71_AP, 300, 12000],
  ['F/A-18C', HornetModel, F18C_AP, 250, 8000],
  ['C172', C172Model, C172_AP, 105, 5000],
  ['DA40', DA40Model, DA40_AP, 125, 5000],
  ['SF50', SF50Model, SF50_AP, 180, 10000],
  ['F27', F27Model, F27_AP, 180, 5000],
  ['Il-76', IL76Model, IL76_AP, 250, 10000],
];
for (const [name, Model, cfg, kias, altFt] of fleet) for (const crosswind of [-10, 10]) {
  const geo = new Geo(39, -121), nav = new Navigation(), fdm = new Model(), alt = altFt / FT;
  const wind = new THREE.Vector3(0, 0, crosswind); // 19.4 kt crosswind, from either side
  if (fdm.setMode) fdm.setMode('realistic');
  fdm.reset(new THREE.Vector3(0, alt, 0), 90, trueAirspeedFromCas(kias / KT, isa(alt)), false, 0, { gearDown: false, flapNotch: 0 });
  fdm.unlimitedFuel = true;
  if (fdm.setFlaps) fdm.setFlaps(0);
  if ('flaps' in fdm) fdm.flaps = 0;
  if ('slats' in fdm) fdm.slats = 0;
  if ('gearPos' in fdm) { fdm.gearDown = false; fdm.gearPos = 0; }
  if (fdm.trimLevel && name !== 'F/A-18C') fdm.trimLevel(0);
  fdm.vel.add(wind);
  fdm.step(dt, flat, wind);
  nav.directTo({ ...destination(39, -121, 90, 250000), name: 'EAST' }, { lat: 39, lon: -121 });
  const ap = new Autopilot(cfg);
  Object.assign(ap.target, { alt, hdg: 90, spd: kias / KT });
  Object.assign(ap.modes, { alt: true, hdg: false, nav: true, spd: !cfg.manualThrottle });
  ap.engage({ ctrl: fdm.ctrl, throttle: fdm.throttle });
  let result;
  for (let i = 0; i < 900 / dt; i++) {
    const att = attitude(fdm.quat), ias = name === 'SR-71' ? fdm.out.ias : airData(fdm.out).cas;
    result = nav.update(geo.toLatLon(fdm.pos.x, fdm.pos.z), fdm.pos.y, Math.hypot(fdm.vel.x, fdm.vel.z), cfg.bank(fdm.out.M || 0, true));
    const c = ap.update(dt, { fdm, out: fdm.out, att, vs: fdm.vel.y, alt: fdm.pos.y, ias, nav: result, rudder: 0 });
    assert.ok(ap.on, `${name}: autopilot disconnected: ${ap.status.warn}`);
    assert.equal(fdm.crashed, null, `${name}: ${fdm.crashed}`);
    Object.assign(fdm.ctrl, { de: c.de, da: c.da, dr: c.dr });
    if (ap.modes.spd || ap.modes.mach || c.thrOverride) fdm.throttle = c.th;
    if ((cfg.manualThrottle || name === 'SF50') && !fdm.onGround) apTrimServo(ap, fdm, dt, 0.6);
    fdm.step(dt, flat, wind);
  }
  console.log(`${name} wind ${crosswind}: cross-track ${result.xtkNm.toFixed(3)} NM, heading ${attitude(fdm.quat).heading.toFixed(1)}°`);
  assert.ok(Math.abs(result.xtkNm) < 0.05, `${name}: cannot hold the course in a steady crosswind`);
  assert.ok(Math.abs(fdm.pos.y - alt) * FT < 150, `${name}: altitude not held during navigation`);
}
console.log('PASS seven-aircraft crosswind course tracking');
