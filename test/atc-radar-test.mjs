// ATC phraseology, callsigns and radar vectors to an ILS (pure functions).
import assert from 'node:assert/strict';
import { parseCallsign, spell, altitudePhrase, altitudeClearance, headingClearance, speedClearance, pressurePhrase, runwayPhrase, regionFor, centreName,
  approachSpeed, vectorToIls, runwayFrame } from '../src/atcphrase.js';

// NATO / ICAO spellings and digits
assert.equal(spell('N172SP'), 'November one seven two Sierra Papa');
assert.equal(spell('9J'), 'niner Juliett');
assert.equal(spell('A'), 'Alfa');
// callsigns: airline telephony, registrations, telephony + number, wake category
assert.deepEqual(parseCallsign('BAW123'), { text: 'Speedbird 123', spoken: 'Speedbird one two three' });
assert.deepEqual(parseCallsign('ezy 49a'), { text: 'Easy 49A', spoken: 'Easy four niner Alfa' });
assert.equal(parseCallsign('G-ABCD').spoken, 'Golf Alfa Bravo Charlie Delta');
assert.equal(parseCallsign('N172SP').text, 'N172SP');
assert.equal(parseCallsign('Skyhawk 172SP').spoken, 'Skyhawk one seven two Sierra Papa');
assert.equal(parseCallsign('UAE7', 'super').spoken, 'Emirates seven super');
assert.equal(parseCallsign('XYZ12').spoken, 'X-ray Yankee Zulu one two'); // unknown designator: spelled
assert.equal(parseCallsign('  '), null);
// altitudes: feet below the transition altitude, flight levels above
assert.deepEqual(altitudePhrase(3000, 'FAA'), { text: '3,000 ft', spoken: 'three thousand', fl: false });
assert.equal(altitudePhrase(10000, 'FAA').spoken, 'one zero thousand');
assert.equal(altitudePhrase(2500, 'FAA').spoken, 'two thousand five hundred');
assert.equal(altitudePhrase(9000, 'FAA').spoken, 'niner thousand');
assert.deepEqual(altitudePhrase(24000, 'FAA'), { text: 'FL240', spoken: 'flight level two four zero', fl: true });
assert.equal(altitudePhrase(7000, 'ICAO').text, 'FL070'); // ICAO default transition altitude 6,000 ft
assert.equal(altitudePhrase(6000, 'ICAO').text, '6,000 ft'); // at the transition altitude it is still an altitude
assert.equal(altitudePhrase(18000, 'FAA').text, 'FL180');
assert.equal(altitudePhrase(7000, 'FAA').text, '7,000 ft');
// verbs differ by region
assert.equal(altitudeClearance(3000, 8000, 'FAA').text, 'descend and maintain 3,000 ft');
assert.equal(altitudeClearance(3000, 8000, 'ICAO').spoken, 'descend to altitude three thousand feet');
assert.equal(altitudeClearance(24000, 8000, 'ICAO').text, 'climb to FL240');
assert.equal(headingClearance(270, 300).text, 'turn left heading 270');
assert.equal(headingClearance(10, 340).spoken, 'turn right heading zero one zero');
assert.equal(headingClearance(360, 2).text, 'fly heading 360');
assert.equal(speedClearance(180, 230).text, 'reduce speed to 180 knots');
assert.equal(pressurePhrase(1013.2, 'ICAO').spoken, 'QNH one zero one three');
assert.equal(pressurePhrase(1013.2, 'FAA').text, 'altimeter 29.92');
assert.equal(runwayPhrase('27L').spoken, 'runway two seven left');
// region and unit names
assert.equal(regionFor('KSFO'), 'FAA'); assert.equal(regionFor('PHNL'), 'FAA'); assert.equal(regionFor('EGLL'), 'ICAO'); assert.equal(regionFor('1O2'), 'FAA');
assert.equal(centreName('KSFO', 'Oakland', 'FAA'), 'Oakland Center');
assert.equal(centreName('EGLL', 'Heathrow', 'ICAO'), 'London Control');
assert.equal(centreName('ZZZZ', 'Somewhere', 'ICAO'), 'Somewhere Control');
// speeds stay inside the type's envelope: no 210 kt for a Skyhawk, no 160 kt for the SR-71
assert.equal(approachSpeed(20, 'c172'), null);
assert.equal(approachSpeed(20, 'il76'), 210);
assert.equal(approachSpeed(4, 'sr71'), null);
assert.equal(approachSpeed(10, 'f27'), 180);

// vectors: fly them kinematically from many starts; the localizer must be joined outside 8 NM, from below the 3 degree path, at <= 30 degrees
const rwy = { lat: 40, lon: -75, course: 270, elevFt: 100 };
const move = (p, hdg, nm) => ({ lat: p.lat + nm / 60 * Math.cos(hdg * Math.PI / 180), lon: p.lon + nm / 60 * Math.sin(hdg * Math.PI / 180) / Math.cos(p.lat * Math.PI / 180) });
for (const [brg, dist, h0] of [[45, 20, 200], [135, 20, 320], [0, 15, 180], [180, 15, 0], [270, 10, 90], [300, 25, 120], [80, 28, 260], [90, 12, 0]]) {
  let p = move(rwy, brg, dist), hdg = h0, joined = null, maxCut = 0;
  for (let t = 0; t < 3600 && !joined; t++) {
    const v = vectorToIls({ ...p, hdg }, rwy); assert.ok(v, `in range from ${brg}/${dist}`);
    if (Math.abs(v.right) < 2 && v.along < -1) maxCut = Math.max(maxCut, Math.abs(((v.hdg - rwy.course + 540) % 360) - 180));
    if (v.leg === 'intercept') assert.ok(v.altFt < rwy.elevFt + 50 + -v.along * 6076 * Math.tan(3 * Math.PI / 180), 'assigned altitude under the glideslope while intercepting');
    const d = ((v.hdg - hdg + 540) % 360) - 180; hdg = (hdg + Math.max(-3, Math.min(3, d)) + 360) % 360; p = move(p, hdg, 180 / 3600);
    if (v.leg === 'final' && Math.abs(v.right) < 0.3) joined = { along: v.along, alt: v.altFt, cleared: v.cleared };
  }
  assert.ok(joined, `joined from ${brg}/${dist}/${h0}`);
  assert.ok(joined.along < -8, `outside 8 NM (${joined.along.toFixed(1)})`);
  const gsFt = rwy.elevFt + 50 + -joined.along * 6076 * Math.tan(3 * Math.PI / 180);
  assert.ok(joined.alt < gsFt, `from below the glideslope (${joined.alt} < ${gsFt.toFixed(0)})`);
  assert.ok(maxCut <= 30.1, `intercept ${maxCut} deg`);
  assert.ok(joined.cleared, 'cleared for the approach by the time it is established');
}
assert.equal(vectorToIls({ ...move(rwy, 90, 45), hdg: 270 }, rwy), null); // beyond 30 NM: no vectors yet
const f = runwayFrame(move(rwy, 90, 10), rwy, 270); assert.ok(Math.abs(f.along + 10) < 0.05 && Math.abs(f.right) < 0.05);
console.log('PASS atc-radar-test (pure)');

// the controller class: a synthetic arrival flown on the vectors, through Atc.update
globalThis.window = globalThis.window || {};
const atcMod = await import('../src/atc.js'), { Atc, setCustomCallsign, spokenize } = atcMod;
assert.equal(setCustomCallsign('BAW123', 'heavy'), true);
assert.equal(atcMod.CALLSIGN, 'Speedbird 123 heavy'); // a live binding
assert.equal(spokenize('Speedbird 123 heavy, turn left heading 270, descend and maintain 3,000 ft, runway 27L, FL240.'),
  'Speedbird one two three heavy, turn left heading two seven zero, descend and maintain three thousand feet, runway two seven left, flight level two four zero.');
assert.equal(spokenize("Traffic 12 o'clock, 3 miles, 1000 feet above."), "Traffic twelve o'clock, three miles, one thousand feet above.");
const atc = new Atc({ appendChild() {}, children: [] }, { enabled: false });
const log = []; atc.say = (from, text) => log.push(`${from}: ${text}`); atc.later = (fn) => fn();
const issued = []; atc.onInstruction = (i) => issued.push(i);
atc.s.clr = true; atc.s.dep = true;
const apt = { ident: 'KXYZ', name: 'Testfield International' }, end = { lat: 40, lon: -75, course: 270, elevFt: 100 };
let p = move(end, 45, 25), hdg = 200, altFt = 9000, vs = 0;
for (let t = 0; t < 2400 && !(atc.clr.approach && atc.clr.spdKt === 160); t++) {
  atc.update(1, { started: true, onGround: false, gsKt: 200, agl: altFt - 100, altFt, iasKt: 230, vsFpm: vs * 60, aircraft: 'il76', region: 'FAA', apt, rwy: '27', arrApt: apt, arrRwy: '27',
    arrEnd: end, nav: { ilsValid: false }, ownship: { lat: p.lat, lon: p.lon, alt: altFt / 3.28084, heading: hdg }, cruiseFt: 9000 });
  if (atc.clr.hdg != null && !atc.clr.approach) { const d = ((atc.clr.hdg - hdg + 540) % 360) - 180; hdg = (hdg + Math.max(-3, Math.min(3, d)) + 360) % 360; }
  vs = atc.clr.altFt != null ? Math.max(-25, Math.min(25, atc.clr.altFt - altFt)) : 0; altFt += vs;
  if (atc.clr.approach) { const f = runwayFrame(p, end, 270); hdg = (270 - Math.max(-30, Math.min(30, f.right * 25)) + 360) % 360; } // fly the localizer
  p = move(p, hdg, 200 / 3600);
}
console.log(log.join('\n'));
assert.ok(atc.clr.approach, 'cleared for the approach');
assert.ok(log.some((l) => /^Testfield Approach: Speedbird 123 heavy, turn (left|right) heading \d{3}/.test(l)), 'vectors with the callsign');
assert.ok(log.some((l) => /descend and maintain 3,000 ft/.test(l)), 'FAA descent phrase to 3,000 ft above the field');
assert.ok(log.some((l) => /reduce speed to 210 knots/.test(l)) && log.some((l) => /reduce speed to 180 knots/.test(l)), 'speed control');
assert.ok(log.some((l) => /reduce speed to 160 knots until 4 DME/.test(l)), '160 to 4 DME on final');
assert.ok(log.some((l) => /cleared ILS runway 27 approach/.test(l)), 'approach clearance');
assert.ok(!log.some((l) => /check altitude/.test(l)), 'no deviation call while descending to the assigned level');
assert.ok(log.some((l) => /^Speedbird 123 heavy: .*Speedbird 123 heavy\.$/.test(l)), 'pilot reads back');
assert.ok(issued.some((i) => i.approach) && issued.some((i) => Number.isFinite(i.hdg)), 'instructions reach the copilot hook');
assert.match(atc.clearanceText(), /ILS 27/);
// a pilot request is answered with a clearance
log.length = 0; atc.request('higher', { started: true, onGround: false, region: 'ICAO', apt, altFt: 5000, cruiseFt: 9000 }, 9000);
assert.ok(log.some((l) => /climb to FL090/.test(l)), log.join(' | '));
console.log('PASS atc-radar-test');
// station names drop the whole "International Airport" tail: "San Francisco Approach", not "San Francisco International Approach"
{ const a2 = new Atc({ appendChild() {}, children: [] }, { enabled: false }), said = []; a2.say = (f) => said.push(f); a2.later = (fn) => fn();
  a2.update(4, { started: true, onGround: false, agl: 3000, altFt: 3000, gsKt: 150, apt: { ident: 'KSFO', name: 'San Francisco International Airport' }, rwy: '28R', nav: {}, ownship: { lat: 37.7, lon: -122.2, heading: 280 } });
  assert.ok(said.includes('San Francisco Approach'), said.join(' | ')); }
console.log('PASS atc-radar-test (station names)');
