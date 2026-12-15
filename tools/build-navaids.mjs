// Builds public/data/navaids.json from OurAirports navaids.csv (public domain: https://ourairports.com/data/).
// Usage: node tools/build-navaids.mjs <path/to/navaids.csv>
// Row: [ident, name, type, frequency (kHz), lat, lon, magnetic variation (deg, + east)]. Types: V VOR, D VOR-DME, T VORTAC, C TACAN, M DME, N NDB, B NDB-DME.
import fs from 'node:fs';
const TYPES = { VOR: 'V', 'VOR-DME': 'D', VORTAC: 'T', TACAN: 'C', DME: 'M', NDB: 'N', 'NDB-DME': 'B' };
// RFC 4180 rows (quoted fields may hold commas)
function parseCsv(text) {
  const rows = []; let row = [], f = '', q = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) { if (c === '"' && text[i + 1] === '"') { f += '"'; i++; } else if (c === '"') q = false; else f += c; }
    else if (c === '"') q = true; else if (c === ',') { row.push(f); f = ''; } else if (c === '\n') { row.push(f); rows.push(row); row = []; f = ''; } else if (c !== '\r') f += c;
  }
  if (f || row.length) { row.push(f); rows.push(row); }
  return rows;
}
const [head, ...rows] = parseCsv(fs.readFileSync(process.argv[2], 'utf8'));
const col = (n) => head.indexOf(n), I = { ident: col('ident'), name: col('name'), type: col('type'), freq: col('frequency_khz'), lat: col('latitude_deg'), lon: col('longitude_deg'), mv: col('magnetic_variation_deg') };
const out = [];
for (const r of rows) {
  const t = TYPES[r[I.type]], lat = +r[I.lat], lon = +r[I.lon];
  if (!t || !r[I.ident] || !Number.isFinite(lat) || !Number.isFinite(lon) || (lat === 0 && lon === 0)) continue;
  out.push([r[I.ident].trim(), r[I.name].trim(), t, Math.round(+r[I.freq] || 0), +lat.toFixed(5), +lon.toFixed(5), r[I.mv] === '' ? null : +(+r[I.mv]).toFixed(1)]);
}
out.sort((a, b) => a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0);
fs.writeFileSync(new URL('../public/data/navaids.json', import.meta.url), JSON.stringify(out));
console.log(`${out.length} navaids written`);
