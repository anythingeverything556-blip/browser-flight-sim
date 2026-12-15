// ATC radiotelephony: ICAO / FAA phrases (text for the log, words for the voice), callsigns and radar vectors to an ILS.
// Pure functions, no DOM. Simulator service: real frequencies, procedures and terrain clearances are not modelled.
const D2R = Math.PI / 180, NM = 1852, FT = 3.28084;
export const NATO = { A: 'Alfa', B: 'Bravo', C: 'Charlie', D: 'Delta', E: 'Echo', F: 'Foxtrot', G: 'Golf', H: 'Hotel', I: 'India', J: 'Juliett', K: 'Kilo', L: 'Lima', M: 'Mike',
  N: 'November', O: 'Oscar', P: 'Papa', Q: 'Quebec', R: 'Romeo', S: 'Sierra', T: 'Tango', U: 'Uniform', V: 'Victor', W: 'Whiskey', X: 'X-ray', Y: 'Yankee', Z: 'Zulu' };
const DIGIT = ['zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'niner'];
// each digit and letter on its own: "two seven zero", "one seven two Sierra Papa"
export const spell = (s) => String(s).toUpperCase().split('').map((c) => (/\d/.test(c) ? DIGIT[+c] : NATO[c] || '')).filter(Boolean).join(' ');
const pad3 = (n) => String(((Math.round(n) % 360) + 360) % 360 || 360).padStart(3, '0');

// ICAO three-letter designator -> radiotelephony designator (ICAO Doc 8585)
export const AIRLINES = {
  AAL: 'American', ACA: 'Air Canada', AFR: 'Airfrans', AIC: 'Air India', ANA: 'All Nippon', ASA: 'Alaska', AUA: 'Austrian', BAW: 'Speedbird', CCA: 'Air China',
  CES: 'China Eastern', CLX: 'Cargolux', CPA: 'Cathay', CSN: 'China Southern', DAL: 'Delta', DLH: 'Lufthansa', EIN: 'Shamrock', ETD: 'Etihad', ETH: 'Ethiopian',
  EZY: 'Easy', FDX: 'FedEx', FFT: 'Frontier Flight', GTI: 'Giant', IBE: 'Iberia', JAL: 'Japan Air', JBU: 'JetBlue', KAL: 'Koreanair', KLM: 'KLM', NKS: 'Spirit Wings',
  QFA: 'Qantas', QTR: 'Qatari', RYR: 'Ryanair', SAS: 'Scandinavian', SIA: 'Singapore', SVA: 'Saudia', SWA: 'Southwest', SWR: 'Swiss', TAP: 'Air Portugal',
  THY: 'Turkish', UAE: 'Emirates', UAL: 'United', UPS: 'UPS', VIR: 'Virgin', WJA: 'WestJet',
};
// written: what the pilot typed ("BAW123", "N172SP", "G-ABCD", "Speedbird 123"); wake: '', 'heavy' or 'super'
export function parseCallsign(written, wake = '') {
  const raw = String(written || '').trim().replace(/\s+/g, ' ');
  if (!raw) return null;
  const up = raw.toUpperCase(), suffix = wake ? ` ${wake}` : '';
  const airline = up.match(/^([A-Z]{3})\s?(\d[0-9A-Z]{0,3})$/);
  if (airline && AIRLINES[airline[1]]) return { text: `${AIRLINES[airline[1]]} ${airline[2]}${suffix}`, spoken: `${AIRLINES[airline[1]]} ${spell(airline[2])}${suffix}` };
  const words = raw.match(/^([A-Za-z][A-Za-z ]*[A-Za-z])\s+([0-9][0-9A-Za-z]*)$/); // a telephony word and a number: "Speedbird 123", "Skyhawk 172SP"
  if (words) return { text: `${words[1]} ${words[2].toUpperCase()}${suffix}`, spoken: `${words[1]} ${spell(words[2])}${suffix}` };
  return { text: `${up}${suffix}`, spoken: `${spell(up.replace(/[^0-9A-Z]/g, ''))}${suffix}` }; // a registration: every letter and digit
}

// FAA phraseology in the US (K, PA Alaska, PH Hawaii, PG Guam, TJ Puerto Rico, TI US Virgin Islands, and US local idents with digits); ICAO elsewhere
export function regionFor(ident) {
  const id = String(ident || '').toUpperCase();
  return /^(K[A-Z0-9]{3}|P[AHGJKMOPW][A-Z0-9]{2}|TJ[A-Z]{2}|TI[A-Z]{2})$/.test(id) || /^(?=.*\d)[A-Z0-9]{3}$/.test(id) ? 'FAA' : 'ICAO';
}
// the en-route unit: FAA "Center"; elsewhere the area control centre by ICAO prefix, else "<airport> Control"
const ACC = { EG: 'London Control', EI: 'Shannon Control', LF: 'Paris Control', ED: 'Langen Radar', EH: 'Amsterdam Radar', EB: 'Brussels Control', LE: 'Madrid Control',
  LI: 'Roma Control', LS: 'Swiss Radar', LO: 'Vienna Radar', EK: 'Copenhagen Control', ES: 'Sweden Control', EN: 'Polaris Control', EF: 'Helsinki Control', EP: 'Warszawa Radar',
  RJ: 'Tokyo Control', RK: 'Incheon Control', VH: 'Hong Kong Radar', WS: 'Singapore Radar', YM: 'Melbourne Centre', YS: 'Melbourne Centre', YB: 'Brisbane Centre', YP: 'Melbourne Centre',
  NZ: 'Christchurch Control', CY: 'Centre', OM: 'Emirates Control', OT: 'Doha Control', LL: 'Tel Aviv Control', FA: 'Johannesburg Control', SB: 'Brasilia Center', MM: 'Mexico Control' };
export function centreName(ident, airportName, region) {
  if (region === 'FAA') return `${airportName} Center`;
  const id = String(ident || '').toUpperCase(), acc = ACC[id.slice(0, 2)];
  return acc === 'Centre' ? `${airportName} Centre` : acc || `${airportName} Control`;
}

export const transitionAltitude = (region) => (region === 'FAA' ? 18000 : 6000);
const thousands = (n) => (n >= 10 ? spell(String(n)) : DIGIT[n] === 'niner' ? 'niner' : DIGIT[n]);
// feet in words, never as a flight level: "three thousand", "one zero thousand", "two thousand five hundred", "five hundred"
export function feetWords(ft) {
  const f = Math.max(0, Math.round(ft / 100) * 100), th = Math.floor(f / 1000), h = Math.round((f % 1000) / 100);
  return [th ? `${thousands(th)} thousand` : '', h ? `${DIGIT[h]} hundred` : ''].filter(Boolean).join(' ') || 'zero';
}
const CLOCK = ['', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten', 'eleven', 'twelve'];
export const clockWords = (n) => CLOCK[n] || spell(n);
// altitude (ft MSL) as ATC says it: FL240 / "flight level two four zero" at or above the transition altitude, else "three thousand", "one zero thousand", "two thousand five hundred"
export function altitudePhrase(ft, region = 'ICAO') {
  const f = Math.max(0, Math.round(ft / 100) * 100);
  // ICAO: flight levels above the transition altitude; FAA: 18,000 ft and up is FL180 (Class A)
  if (region === 'FAA' ? f >= transitionAltitude(region) : f > transitionAltitude(region)) { const fl = String(Math.round(f / 100)).padStart(3, '0'); return { text: `FL${fl}`, spoken: `flight level ${spell(fl)}`, fl: true }; }
  return { text: `${f.toLocaleString('en-US')} ft`, spoken: feetWords(f), fl: false };
}
export const headingPhrase = (deg) => ({ text: `heading ${pad3(deg)}`, spoken: `heading ${spell(pad3(deg))}` });
export const speedPhrase = (kt) => ({ text: `${Math.round(kt)} knots`, spoken: `${spell(Math.round(kt))} knots` });
export function pressurePhrase(qnhHpa, region = 'ICAO') {
  if (!Number.isFinite(qnhHpa)) return null;
  if (region === 'FAA') { const inHg = (qnhHpa / 33.8638866667).toFixed(2); return { text: `altimeter ${inHg}`, spoken: `altimeter ${spell(inHg.replace('.', ''))}` }; }
  const q = String(Math.round(qnhHpa)); return { text: `QNH ${q}`, spoken: `QNH ${spell(q)}` };
}
export const runwayPhrase = (id) => ({ text: `runway ${id}`, spoken: `runway ${spell(String(id).replace(/[LRC]$/i, ''))}${/L$/i.test(id) ? ' left' : /R$/i.test(id) ? ' right' : /C$/i.test(id) ? ' center' : ''}` });

const wrap180 = (a) => ((a + 540) % 360) - 180;
// "climb and maintain FL240" (FAA) / "climb to flight level two four zero" (ICAO); "descend to altitude three thousand feet" below the transition altitude (ICAO)
export function altitudeClearance(targetFt, currentFt, region) {
  const a = altitudePhrase(targetFt, region), dir = targetFt > currentFt + 50 ? 'climb' : targetFt < currentFt - 50 ? 'descend' : 'maintain';
  if (dir === 'maintain') return { text: `maintain ${a.text}`, spoken: `maintain ${a.spoken}`, readback: `maintain ${a.text}` };
  if (region === 'FAA') return { text: `${dir} and maintain ${a.text}`, spoken: `${dir} and maintain ${a.spoken}`, readback: `${dir} and maintain ${a.text}` };
  return a.fl ? { text: `${dir} to ${a.text}`, spoken: `${dir} to ${a.spoken}`, readback: `${dir} to ${a.text}` }
    : { text: `${dir} to altitude ${a.text}`, spoken: `${dir} to altitude ${a.spoken} feet`, readback: `${dir} to altitude ${a.text}` };
}
export function headingClearance(targetHdg, currentHdg) {
  const h = headingPhrase(targetHdg), d = wrap180(targetHdg - currentHdg);
  const turn = Math.abs(d) < 5 ? 'fly' : d > 0 ? 'turn right' : 'turn left';
  return { text: `${turn} ${h.text}`, spoken: `${turn} ${h.spoken}`, readback: `${turn === 'fly' ? '' : turn.replace('turn ', '') + ' '}${h.text}`.replace(/^ /, '') };
}
export function speedClearance(kt, currentKt) {
  const s = speedPhrase(kt), verb = kt < currentKt - 5 ? 'reduce speed to' : kt > currentKt + 5 ? 'increase speed to' : 'maintain';
  return { text: `${verb} ${s.text}`, spoken: `${verb} ${s.spoken}`, readback: `speed ${s.text}` };
}

// Per-type speed envelope for ATC assignments (kt): no speed below the type's approach speed or above what it flies at low level.
export const TYPE_SPEEDS = { c172: [70, 120], da40: [75, 135], f27: [115, 220], sf50: [100, 240], il76: [150, 300], sr71: [180, 300], f18c: [140, 300], b747: [150, 300], a380x: [145, 300] };
export const typeSpeeds = (aircraft) => TYPE_SPEEDS[aircraft] || [140, 300];
// the speed ATC would give at this distance on the approach (210 -> 180 -> 160), or null when the type is too slow or too fast for it
export function approachSpeed(distNm, aircraft) {
  const [vapp, vmax] = typeSpeeds(aircraft), want = distNm > 15 ? 210 : distNm > 6 ? 180 : 160;
  return want > vmax || want < vapp + 10 ? null : want;
}

// Local frame around the runway threshold: along > 0 towards the runway (landing direction), right > 0 right of the extended centreline seen landing.
export function runwayFrame(own, thr, courseDeg) {
  const dN = (own.lat - thr.lat) * 60, dE = (((own.lon - thr.lon + 540) % 360) - 180) * 60 * Math.cos(thr.lat * D2R);
  const c = courseDeg * D2R, along = dN * Math.cos(c) + dE * Math.sin(c), right = -dN * Math.sin(c) + dE * Math.cos(c);
  return { along, right, distNm: Math.hypot(dN, dE) };
}
// Radar vectors to an ILS (downwind, base, 30 degree intercept outside the final approach fix, from below the glideslope).
// own: { lat, lon, altFt, hdg }; rwy: { lat, lon (threshold), course, elevFt }. Returns { hdg, altFt, leg, cleared, distNm } or null beyond 30 NM.
export function vectorToIls(own, rwy, { interceptNm = 10, startNm = 30 } = {}) {
  const f = runwayFrame(own, rwy, rwy.course), x = f.right, a = f.along, s = x >= 0 ? 1 : -1, D = interceptNm;
  if (f.distNm > startNm) return null;
  const altFt = Math.ceil((rwy.elevFt + (f.distNm > 18 ? 4500 : 2500)) / 1000) * 1000; // whole thousands, 2,500-3,500 ft above the field // intercept from below: 3,000 ft above the field at about 9.5 NM is under the 3 degree path
  const hdgTo = (dx, da) => (rwy.course + Math.atan2(dx, da) / D2R + 360) % 360; // heading of a displacement (right, along)
  let hdg, leg, cleared = false;
  if (a > -(D - 1)) {
    // inside the intercept point, abeam or beyond the field: build a downwind 5 NM off the centreline
    if (Math.abs(x) < 4) { hdg = hdgTo(s, 0); leg = 'offset'; } else { hdg = (rwy.course + 180) % 360; leg = 'downwind'; }
  } else if (a > -(D + 5) && Math.abs(x) >= 3) { hdg = (rwy.course + 180) % 360; leg = 'downwind'; } // extend the downwind: a base from here joins outside the intercept point
  else if (Math.abs(x) > 2.5) { hdg = hdgTo(-s, 0); leg = 'base'; } // towards the centreline
  else if (Math.abs(x) > 0.8) { hdg = rwy.course - s * 30; leg = 'intercept'; cleared = a > -(D + 14); }
  else { hdg = rwy.course - s * Math.min(20, Math.abs(x) * 25); leg = 'final'; cleared = a > -(D + 14); }
  return { hdg: (Math.round(((hdg % 360) + 360) % 360 / 5) * 5) % 360 || 360, altFt, leg, cleared, distNm: f.distNm, along: a, right: x };
}
export { NM, FT };
