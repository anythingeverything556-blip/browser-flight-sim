// SR-71 analog cockpit needles/drums beyond the shipped 44-clip active subset.
// The native SRFT calibration laws are inside the original compiled WASM, so
// every mapping here is a documented browser dial calibration driven by real
// Earthwing solver telemetry. Clips bind only when the loaded asset carries
// them (full-detail interior) and are a safe no-op in the shipped cockpit.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { decompress } from '../src/vendor/fzstd.mjs';
import { SR71Cockpit, cockpitPose, analogPose, bindCockpitClips, SR71_COCKPIT_CLIPS, SR71_ANALOG_CLIPS } from '../src/sr71cockpit.js';
import { existsSync as _ewExistsSync } from 'node:fs';
if (!_ewExistsSync(new URL('../public/models/sr71/cockpit/cockpit-flight.gltf', import.meta.url))) { console.log('SKIP test/sr71-analog-gauges-test.mjs: owner-only SR-71 assets omitted in public mirror'); process.exit(0); }

const dir = new URL('../public/models/sr71/cockpit/', import.meta.url);
const full = JSON.parse(fs.readFileSync(new URL('cockpit.gltf', dir)));
const flight = JSON.parse(fs.readFileSync(new URL('cockpit-flight.gltf', dir)));
const fullNames = new Set(full.animations.map(a => a.name));

// 1. Documented dial calibrations are exact, monotonic and clamped.
const engines = [{ dry: .8, ab: .5, ff: 2, spike: .7, n2: .92 }, { dry: .75, ab: 0, ff: 1.5, spike: .6 }];
const fdm = { out: { M: 3.0, T: 230, nz: 2.5, alpha: .05, beta: -.03 }, pos: {}, fuel: 18000, cgx: -2.6, trim: .3, engines };
const q = analogPose(fdm, 3661);
assert.equal(q.MAIN_INST_PANEL_MACH_GAUGE_NEEDLE, 3.0 / 3.3, 'Mach needle over the 0–3.3 dial');
assert.equal(q.MAIN_INST_PANEL_MACH_DIAL_NEEDLE, q.MAIN_INST_PANEL_MACH_GAUGE_NEEDLE);
assert.equal(q.MAIN_INST_PANEL_SPIKE_NEEDLE_L, .7, 'inlet spike needle straight from the inlet schedule');
assert.ok(Math.abs(q.MAIN_INST_PANEL_RPM_NEEDLE_L_100 - 92 / 104) < 1e-12, 'tachometer %N2 needle from the supplied n2');
assert.ok(Math.abs(q.MAIN_INST_PANEL_RPM_NEEDLE_R_100 - (55 + 45 * .75) / 104) < 1e-12, 'spool-derived %N2 when n2 is absent');
assert.ok(Math.abs(q.MAIN_INST_PANEL_RPM_NEEDLE_L_1000 - .92) < 1e-12, 'coarse tachometer needle wraps per 100 %');
assert.equal(q.MAIN_INST_PANEL_EGT_L_DRUM_1, .9, 'EGT ones drum');
assert.equal(q.MAIN_INST_PANEL_EGT_L_DRUM_100, .8, 'EGT hundreds drum (320+480·dry+250·A/B °C)');
assert.equal(q.EGT_L_OFF_FLAG, 0, 'EGT off flag hidden while data is valid');
assert.ok(Math.abs(q.MAIN_INST_PANEL_FUEL_POUNDS_NEEDLE - 18000 * 2.204622621848476 / 85000) < 1e-9, 'fuel totaliser in pounds');
assert.equal(q.MAIN_INST_PANEL_FUEL_POUNDS_DRUM_10, .8, 'fuel pounds tens drum');
assert.ok(Math.abs(q.MAIN_INST_PANEL_CG_NEEDLE - ((0.18 - .14) / .22)) < 1e-9, 'CG %MAC from solver mass properties');
assert.equal(q.MAIN_INST_PANEL_CG_OFF_FLAG, 0);
assert.ok(Math.abs(q.MAIN_INST_PANEL_ACCELERATION_NEEDLE_1 - (2.5 + 1) / 6) < 1e-12, 'accelerometer −1..+5 g');
assert.ok(Math.abs(q.MAIN_INST_PANEL_AOA_NEEDLE - (.05 * 180 / Math.PI) / 20) < 1e-12, 'AOA 0–20 units');
assert.ok(Math.abs(q.MAIN_INST_PANEL_ADI_SLIP_BALL - (.5 + (-1.7188733853924395 / 15) / 2)) < 1e-9, 'slip ball ±15° travel');
assert.ok(Math.abs(q.MAIN_INST_PANEL_pitch_trim_needle - (.5 + .3 / .6 / 2)) < 1e-12, 'elevon trim −0.6..0.6');
assert.ok(Math.abs(q.MAIN_INST_PANEL_FUEL_FLW_L_NEEDLE - 2 * 3600 * 2.204622621848476 / 60000) < 1e-9, 'fuel flow lb/h');
assert.ok(Math.abs(q.MAIN_INST_PANEL_L_INLET_TEMP_NEEDLE - (230 * (1 + .2 * 9) - 273.15) / 700) < 1e-9, 'inlet total temperature');
assert.ok(Math.abs(q.MAIN_INSTR_PANEL_CLOCK00 - (3661 / 3600 % 12) / 12) < 1e-12, 'clock hours');
assert.ok(Math.abs(q.MAIN_INSTR_PANEL_CLOCK02 - 1 / 60) < 1e-12, 'clock seconds');
// Clamps and absence rules.
const big = analogPose({ out: { M: 99, nz: 99, alpha: 99, beta: -99 }, fuel: 1e6, cgx: 0, trim: 9, engines: [{ dry: 9, ab: 9, ff: 9, spike: 9 }] });
for (const [k, v] of Object.entries(big)) assert.ok(v >= 0 && v <= 1, `clamped: ${k}`);
assert.equal(Object.keys(analogPose({})).length, 0, 'no telemetry → no invented needle poses');
assert.ok(!('MAIN_INST_PANEL_RPM_NEEDLE_R_100' in analogPose({ out: {}, engines: [{ dry: 0 }] })), 'a missing right engine never invents data');
assert.ok(!('MAIN_INST_PANEL_ACCELERATION_NEEDLE_1' in analogPose({ out: {} })), 'no nz → no G needle');
assert.ok(!('MAIN_INSTR_PANEL_CLOCK00' in analogPose({ out: { M: 1 } })), 'no elapsed → no clock hands');

// 2. Every analog clip exists in the retained full-detail interior.
for (const name of SR71_ANALOG_CLIPS) assert.ok(fullNames.has(name), `full-detail clip: ${name}`);
assert.equal(SR71_COCKPIT_CLIPS.size, 32, 'the shipped required clip set is unchanged');

// 3. The full-detail asset binds required + analog clips with real track data.
const buffers = new Map(full.buffers.map(b => {
  const raw = decompress(fs.readFileSync(new URL(b.uri + '.zst.part00', dir)));
  return [b.uri, raw];
}));
const loader = new GLTFLoader();
loader.register(parser => {
  parser.loadBuffer = async (i) => { const raw = buffers.get(parser.json.buffers[i].uri); return raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.byteLength); };
  parser.loadTextureImage = async () => new THREE.Texture();
  return { name: 'SR71_ANALOG_TEST_BUFFERS' };
});
const fullGltf = await loader.parseAsync(JSON.stringify(full), '');
const fullRoot = fullGltf.scene;
const clips = bindCockpitClips(fullRoot, fullGltf.animations);
assert.equal(clips.size, SR71_COCKPIT_CLIPS.size + SR71_ANALOG_CLIPS.size, 'required plus analog clips all bind');
for (const name of SR71_ANALOG_CLIPS) assert.ok(clips.has(name), `bound: ${name}`);
// The Mach needle really sweeps the authored clip: pose 0 vs 1 differ widely, 0→.5→1 monotonic.
const needlePose = (name, value) => {
  const c = clips.get(name), t = c.start + (c.end - c.start) * Math.min(1, Math.max(0, value));
  for (const track of c.tracks) { track.binding.bind(); track.binding.setValue(track.interpolant.evaluate(t), 0); }
  const node = c.tracks[0].binding.node; fullRoot.updateMatrixWorld(true);
  return node.quaternion.clone();
};
const mach0 = needlePose('MAIN_INST_PANEL_MACH_GAUGE_NEEDLE', 0), machHalf = needlePose('MAIN_INST_PANEL_MACH_GAUGE_NEEDLE', .5), mach1 = needlePose('MAIN_INST_PANEL_MACH_GAUGE_NEEDLE', 1);
// A one-turn needle ends where it began; the half-way poses prove the sweep.
assert.ok(mach0.angleTo(machHalf) > 1.5, 'Mach needle sweeps its dial');
assert.ok(machHalf.angleTo(mach1) > 1.5, 'second half of the sweep');
assert.ok(mach0.angleTo(mach1) < .1, 'full turn closes the circle');
const spike1 = needlePose('MAIN_INST_PANEL_SPIKE_NEEDLE_L', 0), spike2 = needlePose('MAIN_INST_PANEL_SPIKE_NEEDLE_L', 1);
assert.ok(spike1.angleTo(spike2) > 1.2, 'spike needle sweeps');

// 4. The shipped cockpit stays exactly as before: no analog clips, safe no-ops.
const fRaw = decompress(fs.readFileSync(new URL('cockpit-flight.bin.zst.part00', dir)));
const fLoader = new GLTFLoader();
fLoader.register(parser => { parser.loadBuffer = async () => fRaw.buffer.slice(fRaw.byteOffset, fRaw.byteOffset + fRaw.byteLength); parser.loadTextureImage = async () => new THREE.Texture(); return { name: 'SR71_ANALOG_TEST_FLIGHT' }; });
const flightGltf = await fLoader.parseAsync(JSON.stringify(flight), '');
const cockpit = new SR71Cockpit({ root: flightGltf.scene, animations: flightGltf.animations });
assert.equal(cockpit.missing.length, 0, cockpit.missing.join('\n'));
assert.equal([...cockpit.clips.keys()].filter(n => SR71_ANALOG_CLIPS.has(n)).length, 0, 'shipped cockpit binds no analog clips');
const flightFdm = { out: { M: 3.0, T: 230, nz: 2.5, alpha: .05, beta: -.03, eas: 500 / 1.943844492 }, pos: { y: 85432 * .3048 }, vel: { y: 0 }, fuel: 18000, cgx: -2.6, trim: .3, engines, quat: new THREE.Quaternion() };
const pose = cockpitPose(flightFdm, 60);
for (const name of SR71_ANALOG_CLIPS) if (fullNames.has(name) && pose[name] !== undefined) assert.ok(pose[name] >= 0 && pose[name] <= 1, `analog pose ${name}`);
cockpit.update(flightFdm, 1 / 60); cockpit.update(flightFdm, 1 / 60);
assert.ok(cockpit.lastPose.MAIN_INST_PANEL_MACH_GAUGE_NEEDLE > 0, 'analog pose computed each frame');
assert.equal(cockpitPose({}).MAIN_INST_PANEL_MACH_GAUGE_NEEDLE, undefined, 'empty telemetry stays empty');
cockpit.dispose();
console.log(`sr71-analog-gauges-test ok: ${SR71_ANALOG_CLIPS.size} analog clips calibrated, bound from the full-detail interior and inert in the shipped cockpit`);
