// Regress a persistent altitude/speed oscillation after a NAV turn in calm/steady wind.
// Manual throttle is held at the initial trimmed level-flight setting throughout.
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { F27Model } from '../src/f27.js';
import { F27_AP } from '../src/propap.js';
import { Autopilot, attitude } from '../src/autopilot.js';
import { apTrimServo } from '../src/sf50ap.js';
import { isa } from '../src/atmosphere.js';
import { airData, trueAirspeedFromCas } from '../src/airdata.js';
import { Navigation } from '../src/nav.js';
import { Geo, destination } from '../src/geo.js';

const FT = 3.28084, KT = 1.943844, dt = 1 / 60, ground = () => 0;
for (const [altFt, kias, windZ, newCourse] of [[5000, 180, 10, 0], [5000, 180, -10, 180], [10000, 170, 0, 0]]) {
  const geo = new Geo(39, -121), nav = new Navigation(), f = new F27Model();
  const alt = altFt / FT, wind = new THREE.Vector3(0, 0, windZ);
  f.reset(new THREE.Vector3(0, alt, 0), 90, trueAirspeedFromCas(kias / KT, isa(alt)), false, 0, { gearDown: false, flapNotch: 0 });
  f.unlimitedFuel = true; f.setFlaps(0); f.gearDown = false; f.gearPos = 0;
  f.trimLevel(0); f.vel.add(wind); f.step(dt, ground, wind);
  const power = f.throttle;
  nav.directTo({ ...destination(39, -121, 90, 250000), name: 'EAST' }, { lat: 39, lon: -121 });
  const ap = new Autopilot(F27_AP);
  Object.assign(ap.target, { alt, hdg: 90, spd: kias / KT });
  Object.assign(ap.modes, { alt: true, hdg: false, nav: true });
  ap.engage({ ctrl: f.ctrl, throttle: f.throttle });
  let maxErr = 0, maxVs = 0, minIas = Infinity, maxIas = 0;
  for (let i = 0; i < 1080 / dt; i++) {
    if (i === 180 / dt) {
      const here = geo.toLatLon(f.pos.x, f.pos.z);
      nav.directTo({ ...destination(here.lat, here.lon, newCourse, 250000), name: 'TURN' }, here);
    }
    const att = attitude(f.quat), ias = airData(f.out).cas;
    const n = nav.update(geo.toLatLon(f.pos.x, f.pos.z), f.pos.y, Math.hypot(f.vel.x, f.vel.z), F27_AP.bank());
    const c = ap.update(dt, { fdm: f, out: f.out, att, alt: f.pos.y, vs: f.vel.y, ias, nav: n, rudder: 0 });
    assert.ok(ap.on, `AP disconnected: ${ap.status.warn}`);
    assert.equal(c.thrOverride, false, 'manual power must not be overridden');
    Object.assign(f.ctrl, { de: c.de, da: c.da, dr: c.dr });
    apTrimServo(ap, f, dt, 0.6); f.step(dt, ground, wind);
    assert.equal(f.crashed, null);
    if (i > 780 / dt) {
      maxErr = Math.max(maxErr, Math.abs(f.pos.y - alt) * FT);
      maxVs = Math.max(maxVs, Math.abs(f.vel.y) * 196.85);
      minIas = Math.min(minIas, ias * KT); maxIas = Math.max(maxIas, ias * KT);
    }
  }
  console.log(`F27 ${altFt} ft ${kias} kt wind ${windZ}: settled altitude error ${maxErr.toFixed(1)} ft; V/S ${maxVs.toFixed(0)} fpm; IAS spread ${(maxIas-minIas).toFixed(1)} kt`);
  assert.equal(f.throttle, power, 'the pilot retains the throttle');
  assert.ok(maxErr < 90, 'persistent altitude oscillation after turn');
  assert.ok(maxVs < 300, 'persistent vertical-speed oscillation after turn');
  assert.ok(maxIas - minIas < 8, 'persistent speed oscillation after turn');
}
console.log('PASS F27 sustained post-turn altitude stability with manual power');
