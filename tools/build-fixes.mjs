// Builds public/data/fixes-us.json: named GPS / RNAV waypoints from the FAA Coded Instrument Flight Procedures (CIFP, ARINC 424,
// US public domain: https://www.faa.gov/air_traffic/flight_info/aeronav/digital_products/cifp/). Usage: node tools/build-fixes.mjs <FAACIFP18>
// Row: [ident, lat, lon, kind] — kind 'E' enroute waypoint, 'T' terminal waypoint (approach / SID / STAR fix).
import fs from 'node:fs';
const dms = (s, degLen) => { // N32413827 -> 32 deg 41 min 38.27 s; W078030466
  const h = s[0], d = +s.slice(1, 1 + degLen), m = +s.slice(1 + degLen, 3 + degLen), sec = +s.slice(3 + degLen) / 100;
  const v = d + m / 60 + sec / 3600; return h === 'S' || h === 'W' ? -v : v;
};
const out = [], seen = new Set();
for (const rec of fs.readFileSync(process.argv[2], 'latin1').split('\n')) {
  if (rec[0] !== 'S' || rec.length < 51) continue;
  const enroute = rec[4] === 'E' && rec[5] === 'A', terminal = rec[4] === 'P' && rec[12] === 'C';
  if (!enroute && !terminal) continue;
  if (rec[21] !== '0' && rec[21] !== '1') continue; // primary records only, not continuations
  const ident = rec.slice(13, 18).trim(), lat = rec.slice(32, 41), lon = rec.slice(41, 51);
  if (!ident || !/^[NS]\d{8}$/.test(lat) || !/^[EW]\d{9}$/.test(lon)) continue;
  const la = +dms(lat, 2).toFixed(4), lo = +dms(lon, 3).toFixed(4), key = `${ident} ${la} ${lo}`;
  if (seen.has(key)) continue; seen.add(key);
  out.push([ident, la, lo, enroute ? 'E' : 'T']);
}
fs.writeFileSync(new URL('../public/data/fixes-us.json', import.meta.url), JSON.stringify(out));
console.log(`${out.length} fixes written (${out.filter((r) => r[3] === 'E').length} enroute)`);
