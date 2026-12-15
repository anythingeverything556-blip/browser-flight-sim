// Software-only navigation and FDM regression, not real ILS calibration.
import assert from 'node:assert/strict';
import { Vector3 } from 'three';
import { Geo } from '../src/geo.js';
import { Navigation } from '../src/nav.js';
import { B738Model } from '../src/b738-flight.js';
import { B738_AP } from '../src/b738-autopilot.js';
import { Autopilot, attitude } from '../src/autopilot.js';
const slope = Math.tan(Math.PI / 60), tch = 50 * 0.3048;
const site = { lat: 40, lon: -105 }, geo = new Geo(site.lat, site.lon);
const nav = new Navigation();
nav.setArrival({ ap: { ident: 'TEST' }, len: 3000, ends: { '09': { ident: '09', start: site, hdg: 90, elev: 0 } } }, '09');
const signal = (distance, y, v) => nav.update(geo.toLatLon(-distance, 0), y, Math.hypot(v.x, v.z), 25, v);
for (const meters of [0, 1000, 6000]) {
  const a = signal(meters, tch + meters * slope, { x: 75, z: 25 });
  assert.ok(a.gsSignal);
  assert.ok(Math.abs(a.gsDev) < 0.001, JSON.stringify(a));
  assert.ok(Math.abs(a.gsVs + 75 * slope) < 0.001, 'crosswind does not add to required sink');
}
assert.equal(signal(5000, 270, { x: -75, z: 0 }).gsSignal, false);
assert.equal(signal(-310, 2, { x: 75, z: 0 }).gsVs, null);
const ap = new Autopilot(B738_AP);
Object.assign(ap.modes, { appr: true });
const director = ap.director;
const navSample = { ilsId: 'demo', ilsValid: true, locHdg: 90, locDev: 0, gsSignal: true, gsVs: -4, thrDist: 3000 };
const step = gsDev => director.advance(ap, { dt: 0.02, state: { att: {heading: 90}, vs: 0, alt: ap.target.alt }, nav: { ...navSample, gsDev }, rec: false, flch: {active: false} });
step(0.2); assert.ok(ap.status.loc && !ap.status.gs, 'do not dive to capture the glide path from above');
assert.ok(step(-0.23).vertical > -0.1 && ap.status.gs, 'ease into descent after capture');
for (let f = 0; f < 400; f++) step(0);
assert.ok(Math.abs(director.gsCommand + 4) < 0.03);

for (const cross of [0, 10]) {
  const wind = new Vector3(-6, 0, cross), f = new B738Model();
  const initial = new Vector3(-7600, tch + 7600*slope - 26, 0);
  f.reset(initial, 90, 79, false, 0, { flapNotch: 7, gearDown: true });
  f.vel.add(wind);
  const pilot = new Autopilot(B738_AP);
  Object.assign(pilot.target, { alt: f.pos.y, hdg: 90, spd: 79 });
  Object.assign(pilot.modes, { alt:true, hdg:true, spd:true, appr:true });
  f.step(1/120, () => 0, wind); pilot.engage(f);
  let captured = false, checked = 0, maxPathError = 0, maxCrossTrack = 0;
  for (let i = 0; i < 150*120 && -f.pos.x > 1100; i++) {
    const v = f.vel;
    const n = nav.update(geo.toLatLon(f.pos.x, f.pos.z), f.pos.y, Math.hypot(v.x,v.z), 25, v);
    const c = pilot.update(1/120, { fdm:f, out:f.out, att:attitude(f.quat), vs:v.y, alt:f.pos.y, ias:f.out.cas, nav:n });
    assert.ok(pilot.on, pilot.status.warn);
    if (pilot.status.gs) captured = true;
    f.throttle = c.th; Object.assign(f.ctrl, {de:c.de,da:c.da,dr:c.dr});
    f.step(1/120, () => 0, wind); assert.equal(f.crashed, null);
    if (-f.pos.x < 3900) {
      assert.ok(pilot.status.gs, 'glideslope stays captured in steady approach');
      maxPathError = Math.max(maxPathError, Math.abs(f.pos.y - (tch - f.pos.x*slope)));
      maxCrossTrack = Math.max(maxCrossTrack, Math.abs(f.pos.z)); checked++;
    }
  }
  console.log(`737 prototype approach, crosswind ${cross} m/s: max path error ${maxPathError.toFixed(2)} m; max cross-track ${maxCrossTrack.toFixed(2)} m`);
  assert.ok(captured && checked > 1000 && maxPathError < 15 && maxCrossTrack < 60);
}
