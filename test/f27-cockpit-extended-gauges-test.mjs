// Every original F27 instrument clip driven from real telemetry or an explicitly
// supplied systems feed. Extends f27-cockpit-gauges-test (base solver state):
// here a full optional systems feed must wire the whole shipped instrument
// inventory, engine 2 optional channels included, with needle smoothing, digit/
// flag snap, and no invented channels when feed data is absent or invalid.
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { loadModel } from './_glb-node.mjs';
import { F27Model } from '../src/f27.js';
import { createFokkerAdapter } from '../src/f27adapter.js';
import { f27InstrumentState, f27GaugeFractions, radioAltitudeFraction } from '../src/f27instruments.js';

const gltf = await loadModel('f27/f27-white-vc-v2');
const adapter = createFokkerAdapter(THREE, gltf, { lighting: JSON.parse((await import('node:fs')).readFileSync(new URL('../src/f27lighting.json', import.meta.url))), model: 'cockpit' });
const controller = adapter.instruments;
const available = new Set(gltf.animations.map(c => c.name));
const instrumentPattern = /^x0_(ADI|ALTI|HSI|IAS|RALT|VSI|VOR|Clock|Chrono|PressPneu|Temp_Aig|Surf_|CRS_.*_n_|ADF_.*_(n_|Tune)|NAV_.*_n_|COM_.*_n_|DME_n_|TSP_n_|Pressu_|FuelPress|OilPress|OilTemp|Sync_Aig|RPM|Torq|G_Ind|ExhTemp|FFFU|Flaps_Aig|FuelQtty|Elec_|WaterMeth|Deice_.*_(Aig|ind)|DeIce_AMPS|Compass_Wheel|Trim_.*(ind|Ind|Aig)|FuelDatum|SteerW_ind|HorizSec)/;
const instrumentClips = [...available].filter(n => instrumentPattern.test(n));
assert.equal(instrumentClips.length, 261, 'shipped instrument inventory');

const fdm = new F27Model();
fdm.pos.set(0, 3048, 0); fdm.vel.set(100, 5.08, 0); fdm.out = { ias: 100, T: 268.15, nz: 1.3 };
fdm.flaps = 20; fdm.gearPos = 1; fdm.trim = .4;
fdm.engines[0].rpm = 14200; fdm.engines[1].rpm = 7000; fdm.engines[0].egt = 700; fdm.engines[1].egt = 300;
fdm.engines[0].ff = .1; fdm.engines[1].ff = .025;
fdm.surfN = { el: .4, ail: -.2, rud: .6 };
const feed = {
  groundM: 3000, localTimeSeconds: 3 * 3600 + 15 * 60 + 30, selectedHeadingDeg: 180,
  engines: [
    { oilPressurePsi: 30, oilTempC: 60, fuelPressurePsi: 14, torquePsi: 350, fuelUsedKg: 1234, waterMeth: .4 },
    { oilPressurePsi: 26, oilTempC: 55, fuelPressurePsi: 12, torquePsi: 300, fuelUsedKg: 1100, waterMeth: .8 },
  ],
  nav: [{ valid: true, gsValid: true, dmeNm: 123, cdi: -.5, gs: .3, toFrom: 1, courseDeg: 180, bearingDeg: 175 }, { valid: true, gsValid: false, dmeNm: 40, cdi: 0, toFrom: 2, courseDeg: 90, bearingDeg: 250 }],
  adfBearingDeg: [80, 200],
  electrical: { acVolts: 115, dcVolts: 28, alt1Volts: 28.5, alt2Volts: 27.5, bat1Amps: 20, bat2Amps: 15, gen1Amps: 180, gen2Amps: 160, deice1Amps: 90, deice2Amps: 85 },
  cabinDiffPsi: 5.2, cabinAltSelFt: 8000, cabinAltFt: 7500, cabinVsFpm: 500,
  deice: { wingSuctionInHg: 5.5, wingPressurePsi: 16, windshield1: true, windshield2: false },
  chronoSeconds1: 3661, chronoSeconds2: 90,
  iasBugKt: [[80, 120], [90, 140]], raltBugFt: [200, 300], radioAltOn: true,
  obsDeg: [115, 220], adfFreqKhz: [345, 512.5], navFreqMhz: [113.4, 108.9], comFreqMhz: [121.5, 118.7], dmeFreqMhz: 113.4, squawk: 1200,
  fuelDatumKg: [100, 200], fuelUsedReset1: false, fuelUsedReset2: true,
  horizAdjDeg: 10, horizCaged: false, adiTest: false, brakePneumaticPsi: 1800, emergencyPneumaticPsi: 1200, qnhHpa: 1013.25,
};

controller.update(fdm, feed, 0); adapter.evaluatePose();
const values = controller.values;
let wired = 0; const missing = [];
for (const name of instrumentClips) {
  const v = values[name];
  if (Number.isFinite(v) && v >= 0 && v <= 1) wired++;
  else missing.push(name);
}
console.log(`wired ${wired}/${instrumentClips.length} instrument clips under the full systems feed`);
if (missing.length) console.log('unwired:', missing.join(', '));
assert.equal(wired, instrumentClips.length, 'every original instrument clip gets a real channel');
for (const [name, v] of Object.entries(values)) assert.ok(available.has(name), `scrubbed names are real source clips: ${name}`);

// Solver-driven indicators track the flight model exactly.
const st = f27InstrumentState(fdm, feed, 0);
assert.equal(values.x0_SteerW_ind01, .5 + Math.max(-1, Math.min(1, st.steerDeg / 50)) / 2, 'steering indicator');
assert.equal(values.x0_Surf_Elev, .5 + .4 / 2); assert.equal(values.x0_Surf_Ail, .5 - .2 / 2); assert.equal(values.x0_Surf_Rud, .5 + .6 / 2);
assert.ok(Math.abs(values.x0_G_Ind_Aig - (1.3 + 1) / 4) < 1e-12, 'G meter from solver nz');
assert.equal(values.x0_Sync_Aig, 1, 'prop sync from the real RPM pair (pinned at the dial stop for a 7,200 rpm split)');
assert.ok(Math.abs(values.x0_OilPress_Aig2 - 26 / 40) < 1e-12, 'engine 2 oil pressure channel');
assert.ok(Math.abs(values.x0_WaterMeth_Aig02 - .8) < 1e-12, 'engine 2 water-methanol channel');
assert.ok(Math.abs(values.x0_RALT_01_index - radioAltitudeFraction(200)) < 1e-12, 'decision-height bug uses the radio-alt scale');
assert.equal(values.x0_RALT_01_KnobOnOff, 1, 'radio-alt on/off follows the switch');
assert.ok(Math.abs(values.x0_Chrono01_Needle_Sec - 1 / 60) < 1e-12, 'chronograph seconds');
assert.ok(Math.abs(values.x0_NAV_01_n_DecimU - 0.4) < 1e-12, 'NAV decimal digit drum');
assert.ok(Math.abs(values.x0_ADI_01_BarV - .25) < 1e-12, 'FD roll bar from localiser deviation');
assert.ok(Math.abs(values.x0_ADI_01_BarH - .65) < 1e-12, 'FD pitch bar from glideslope deviation');

// Damping: needles ease toward new targets, digits and flags snap.
fdm.engines[0].rpm = 0; controller.update(fdm, feed, 1); adapter.evaluatePose();
const q1 = gltf.scene.getObjectByName('x0_RPM_01_Aig').quaternion.clone();
fdm.engines[0].rpm = 14200; controller.update(fdm, feed, 1.02); adapter.evaluatePose();
const q2 = gltf.scene.getObjectByName('x0_RPM_01_Aig').quaternion.clone();
fdm.engines[0].rpm = 14200; controller.update(fdm, feed, 1.5); adapter.evaluatePose();
const q3 = gltf.scene.getObjectByName('x0_RPM_01_Aig').quaternion.clone();
assert.ok(q2.angleTo(q1) > .02 && q2.angleTo(q3) > .02, 'needle still settling between frames (smoothed, not teleported)');
controller.update(fdm, feed, 2.5); adapter.evaluatePose();
assert.ok(q1.angleTo(gltf.scene.getObjectByName('x0_RPM_01_Aig').quaternion) > .5, 'needle converges on the target');
feed.radioAltValid = true; controller.update(fdm, feed, 2.5); adapter.evaluatePose();
const raltFlag = gltf.scene.getObjectByName('x0_RALT_01_Flag').quaternion.clone();
feed.radioAltOn = false; feed.radioAltValid = false; controller.update(fdm, feed, 2.52); adapter.evaluatePose();
assert.ok(raltFlag.angleTo(gltf.scene.getObjectByName('x0_RALT_01_Flag').quaternion) > .1, 'flags snap, never lag');
feed.radioAltOn = true; delete feed.radioAltValid; controller.update(fdm, feed, 2.54);

// Missing or invalid systems stay unbound instead of being synthesised.
controller.update(fdm, {}, 3);
const bare = controller.values;
for (const name of ['x0_OilPress_Aig1', 'x0_Torq_01_Aig', 'x0_Elec_Volt_DC_Aig', 'x0_Pressu_Press_Aig1', 'x0_Chrono01_Needle_Sec', 'x0_CRS_01_n_Unit', 'x0_IAS_01_Index', 'x0_FuelDatum_Aig1'])
  assert.ok(!Object.hasOwn(bare, name), `no invented ${name}`);
// Solver channels keep reporting; optional engine data disappears per engine.
assert.ok(Object.hasOwn(bare, 'x0_Surf_Rud')); assert.ok(Object.hasOwn(bare, 'x0_Sync_Aig'));
assert.ok(!Object.hasOwn(bare, 'x0_OilPress_Aig2'), 'engine 2 oil channel needs engine 2 feed');

// A partial feed updates only its own channels; nothing stale survives.
controller.update(fdm, { ...feed, engines: [{ oilPressurePsi: 5, oilTempC: 50, fuelPressurePsi: 10, torquePsi: 300 }] }, 4);
assert.equal(controller.values.x0_OilPress_Aig1, .125);
assert.ok(!Object.hasOwn(controller.values, 'x0_WaterMeth_Aig01'), 'dropped channels leave the display feed');
controller.update(fdm, feed, 5);

// Clip-inventory consistency: the gauges test's committed inventory plus the
// optional channels wired here account for the whole instrument set.
const inventory = JSON.parse((await import('node:fs')).readFileSync(new URL('./f27-cockpit-gauges-inventory.json', import.meta.url)));
assert.equal(inventory.instrumentClips, 261);
assert.equal(inventory.live + inventory.optional + inventory.unimplemented, 261);
console.log(`inventory baseline: ${inventory.live} live + ${inventory.optional} optional-feed + ${inventory.unimplemented} feed-only channels, ${wired}/261 wired with a full systems feed`);

adapter.dispose();
console.log('f27-cockpit-extended-gauges-test ok');
