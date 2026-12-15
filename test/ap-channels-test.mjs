// AP1 / AP2 engagement rules and the A/THR thrust path (no browser).
import assert from 'node:assert/strict';
import { Autopilot, SR71_AP } from '../src/autopilot.js';
import { C172_AP, supportsApMode } from '../src/propap.js';

const st = { ctrl: { de: 0 }, throttle: 0.5 };
// a bare jet controller keeps its legacy integrated speed hold; a prop fit has no A/THR until engaged
assert.equal(new Autopilot(SR71_AP).athr, true);
assert.equal(new Autopilot(C172_AP).athr, false);

const ap = new Autopilot(SR71_AP);
assert.equal(ap.on, false);
ap.engageChannel(1, st); assert.deepEqual([ap.ap1, ap.ap2, ap.on], [true, false, true]);
// outside the approach, engaging AP2 hands over from AP1
ap.engageChannel(2, st); assert.deepEqual([ap.ap1, ap.ap2], [false, true]);
// with the approach armed both channels stay (AP1+2)
ap.modes.appr = true; ap.engageChannel(1, st); assert.deepEqual([ap.ap1, ap.ap2], [true, true]);
// the on flag stays a single switch for every older caller
ap.on = false; assert.deepEqual([ap.ap1, ap.ap2, ap.on], [false, false, false]);
ap.on = true; assert.deepEqual([ap.ap1, ap.ap2], [true, false]);
ap.disengage(); assert.equal(ap.on, false);

// A/THR without the AP: speed error -> throttle, finite, in the right direction, Mach mode reports MACH
const a = new Autopilot(C172_AP); a.athr = true; a.thI = 0.6; a.target.spd = 55;
const fdm = { mass: 1100, flaps: 0, gearPos: 1 }, out = { M: 0.16 };
const slow = a.thrustFor(0.02, { fdm, out, ias: 45 });
a.thI = 0.6; a.lastIas = null; a.accF = 0;
const fast = a.thrustFor(0.02, { fdm, out, ias: 65 });
assert.ok(Number.isFinite(slow) && Number.isFinite(fast));
assert.ok(slow > 0.6 && fast < 0.6, `slow ${slow} fast ${fast}`);
assert.equal(a.status.thr, 'SPEED');
assert.equal(a.modes.spd, true);

// prop SPD / FLCH only with A/THR; Mach never fitted
assert.equal(supportsApMode(C172_AP, 'spd', false), false);
assert.equal(supportsApMode(C172_AP, 'flch', true), true);
assert.equal(supportsApMode(C172_AP, 'mach', true), false);

// the A/THR disconnect rule in main.js: any lever change since the A/THR last wrote it
import fs from 'node:fs';
const src = fs.readFileSync(new URL('../src/main.js', import.meta.url), 'utf8');
assert.match(src, /Math\.abs\(controls\.throttle - state\.athrLast\) > 0\.001\) \{ setAthr\(false, true\)/);
assert.match(src, /state\.athrLast = ap\.athr \? controls\.throttle : null;/);
console.log('PASS ap-channels-test');
