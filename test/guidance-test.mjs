// ILS / GPS guidance renderer: FMA wording per style, scales, markers, CDI scaling, snapshot transport, and a draw smoke test.
import assert from 'node:assert/strict';
import { fmaCells, fmaBoxed, expandedLoc, cdiScaleNm, navPhase, markerAt, drawPfd, drawHudGuidance, drawHsi, LOC_FULL } from '../src/guidance.js';
import { Runway } from '../src/airportdb.js';

const ap = { on: true, ap1: true, ap2: false, athr: true, thr: 'SPEED', lat: 'HDG', vert: 'ALT', appr: true, locCap: false, gsCap: false, tgtAlt: 3000, spdTgt: 180, vsTgt: 0 };
const base = { t: 0, alt: 3000, ap, ils: { valid: true, gsValid: true, loc: 0.4, gs: -0.1, ident: 'I-SFO', freq: '109.55', crs: 284, dme: 9.1 } };
const main = (skin, a = ap) => fmaCells({ ...base, skin, ap: a }).map((c) => c.main);
const sub = (skin, a = ap) => fmaCells({ ...base, skin, ap: a }).map((c) => c.sub);
// Boeing: A/T | roll | pitch | CMD; LOC armed shows VOR/LOC white under the roll column; G/S armed under pitch
assert.deepEqual(main('boeing'), ['MCP SPD', 'HDG SEL', 'ALT HOLD', 'CMD']);
assert.deepEqual(sub('boeing').slice(1, 3), ['VOR/LOC', 'G/S']);
assert.deepEqual(main('boeing', { ...ap, locCap: true, gsCap: true, ap2: true }).slice(1), ['VOR/LOC', 'G/S', 'LAND 3']);
// Airbus: five columns, armed modes in the second row, ALT* while capturing, OP CLB / OP DES
assert.deepEqual(main('airbus'), ['SPEED', 'ALT', 'HDG', 'CAT 1', 'AP1']);
assert.deepEqual(sub('airbus').slice(1, 3), ['G/S', 'LOC']);
assert.equal(main('airbus', { ...ap, tgtAlt: 3400 })[1], 'ALT*');
assert.equal(main('airbus', { ...ap, vert: 'FLCH', tgtAlt: 9000, thr: 'THR CLB' })[1], 'OP CLB');
assert.equal(main('airbus', { ...ap, vert: 'FLCH', tgtAlt: 1000, thr: 'THR IDLE' })[0], 'THR IDLE');
assert.equal(main('airbus', { ...ap, ap2: true, locCap: true })[4], 'AP1+2');
assert.equal(fmaCells({ ...base, skin: 'airbus' })[4].sub2, 'A/THR');
// Garmin AFCS bar
assert.deepEqual(main('garmin', { ...ap, lat: 'LNAV', vert: 'V/S', vsTgt: -700 }), ['AT SPD', 'GPS', 'AP', 'VS -700FPM']);
// mode-change box: 10 s after a change
const memo = {}, c1 = fmaCells({ ...base, skin: 'boeing' });
assert.deepEqual(fmaBoxed(c1, memo, 0), [false, false, false, false]); // opening the display boxes nothing
const c2 = fmaCells({ ...base, skin: 'boeing', ap: { ...ap, vert: 'V/S' } });
assert.deepEqual(fmaBoxed(c2, memo, 1000), [false, false, true, false]);
assert.deepEqual(fmaBoxed(c2, memo, 10900), [false, false, true, false]);
assert.deepEqual(fmaBoxed(c2, memo, 11100), [false, false, false, false]);
// expanded localizer: Boeing, LOC engaged and inside half a dot
assert.equal(expandedLoc({ ...base, skin: 'boeing', ap: { ...ap, locCap: true }, ils: { ...base.ils, loc: 0.3 } }), true);
assert.equal(expandedLoc({ ...base, skin: 'boeing', ap: { ...ap, locCap: true }, ils: { ...base.ils, loc: LOC_FULL / 3 } }), false);
assert.equal(expandedLoc({ ...base, skin: 'airbus', ap: { ...ap, locCap: true }, ils: { ...base.ils, loc: 0.3 } }), false);
// GPS CDI scale by phase, markers by distance
assert.deepEqual([cdiScaleNm('ENR'), cdiScaleNm('TERM'), cdiScaleNm('APR')], [2, 1, 0.3]);
assert.deepEqual([navPhase(80), navPhase(20), navPhase(1), navPhase(null)], ['ENR', 'TERM', 'APR', 'ENR']);
assert.deepEqual([markerAt(4.6), markerAt(0.55), markerAt(2), markerAt(null)], ['OM', 'MM', '', '']);
// simulated localizer frequencies are on the 40 ILS channels (odd tenths, 108.10-111.95)
const ok = (f) => f >= 108.1 && f <= 111.95 && Math.floor(f * 10 + 1e-6) % 2 === 1;
const rw = Object.create(Runway.prototype); Object.assign(rw, { paved: true, len: 3000, ap: { ident: 'EGLL' }, leIdent: '09L' });
for (let i = 0; i < 2; i++) for (const id of ['EGLL', 'KSFO', 'RJTT', 'LFPG', 'YSSY']) { rw.ap = { ident: id }; const f = +rw.ils(i).split(' ')[1]; assert.ok(ok(f), `${id} ${f}`); }
// the snapshot crosses a BroadcastChannel: structured-clone safe
assert.deepEqual(structuredClone(base), base);

// draw smoke test against a recording 2D context: every style draws without throwing and uses the deviation inputs
const calls = []; const ctx = new Proxy({}, { get: (t, k) => (k in t ? t[k] : (k === 'measureText' ? () => ({ width: 40 }) : (...a) => { calls.push([k, ...a]); })), set: (t, k, v) => { t[k] = v; return true; } });
for (const skin of ['boeing', 'airbus', 'garmin']) {
  const snap = { ...base, skin, att: { pitch: 2, bank: -5, hdg: 280 }, ias: 182, alt: 3020, vs: -700, ra: 180, mins: 200, mach: 0.28, fd: { pitch: 1, roll: 3 }, atc: 'HDG 250 · 3,000 ft', nav: { valid: true, wpt: 'ALPHA', dtk: 270, dis: 4, xtk: 0.1, phase: 'TERM' } };
  calls.length = 0; drawPfd(ctx, 560, 520, snap, {});
  assert.ok(calls.some((c) => c[0] === 'fillText' && c[1] === 'MINIMUMS'), `${skin}: minimums at 180 ft RA under DA 200 while descending`);
  assert.ok(calls.some((c) => c[0] === 'fillText' && /I-SFO/.test(c[1])), `${skin}: ILS ident shown`);
  calls.length = 0; drawHudGuidance(ctx, snap, { cx: 640, cy: 340, ppd: 12, fpv: { x: 640, y: 360 }, k: 1, tone: '#0f0', soft: '#0a0', bank: -5, pitch: 2 });
  assert.ok(calls.some((c) => c[0] === 'setLineDash'), `${skin}: HUD -3 degree reference line`);
}
drawHsi(ctx, 100, 100, 60, { ...base, skin: 'garmin', att: { hdg: 10 } });
console.log('PASS guidance-test');
