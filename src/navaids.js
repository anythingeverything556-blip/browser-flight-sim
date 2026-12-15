// Radio navaids (VOR, VOR-DME, VORTAC, TACAN, DME, NDB) from OurAirports (public domain), indexed on a 1 degree grid for the moving map.
// Rows of public/data/navaids.json: [ident, name, type, frequency kHz, lat, lon, magnetic variation].
export const NAVAID_KIND = { V: 'VOR', D: 'VOR-DME', T: 'VORTAC', C: 'TACAN', M: 'DME', N: 'NDB', B: 'NDB-DME' };
const D2R = Math.PI / 180;
// "113.90" for VHF navaids, "385" for NDBs; TACANs show no VHF frequency
export function navaidFreq(type, khz) {
  if (!khz) return '';
  if (type === 'N' || type === 'B') return String(Math.round(khz));
  return (khz / 1000).toFixed(2);
}
export class NavaidDb {
  constructor() { this.cells = new Map(); this.ready = false; this.loading = null; this.count = 0; }
  // rows already parsed (tests) or fetched once on first use
  item(r) { return { ident: r[0], name: r[1], type: r[2], khz: r[3], lat: r[4], lon: r[5], magVar: r[6] ?? null, freq: navaidFreq(r[2], r[3]) }; }
  set(rows) {
    this.cells.clear();
    for (const r of rows) {
      const n = this.item(r);
      const k = `${Math.floor(n.lat)},${Math.floor(n.lon)}`;
      (this.cells.get(k) || this.cells.set(k, []).get(k)).push(n);
    }
    this.count = rows.length; this.ready = true; return this;
  }
  load(url) {
    this.loading ??= fetch(url).then((r) => { if (!r.ok) throw new Error(`navaids ${r.status}`); return r.json(); }).then((rows) => this.set(rows))
      .catch((e) => { console.warn('navaids unavailable:', e.message); this.loading = null; });
    return this.loading;
  }
  // navaids within nm of a point, nearest first: [{ n, dNm }]
  near(lat, lon, nm) {
    if (!this.ready) return [];
    const dLat = Math.ceil(nm / 60), cl = Math.max(0.05, Math.cos(lat * D2R)), dLon = Math.min(180, Math.ceil(nm / (60 * cl))), out = [];
    for (let a = Math.floor(lat) - dLat; a <= Math.floor(lat) + dLat; a++) {
      for (let b = Math.floor(lon) - dLon; b <= Math.floor(lon) + dLon; b++) {
        const cell = this.cells.get(`${a},${((b + 180) % 360 + 360) % 360 - 180}`); if (!cell) continue;
        for (const n of cell) {
          const dN = (n.lat - lat) * 60, dE = ((((n.lon - lon) + 540) % 360) - 180) * 60 * cl, d = Math.hypot(dN, dE);
          if (d <= nm) out.push({ n, dNm: d });
        }
      }
    }
    return out.sort((p, q) => p.dNm - q.dNm);
  }
}

// Named GPS / RNAV waypoints (US: FAA CIFP, public domain). Rows of public/data/fixes-us.json: [ident, lat, lon, 'E' enroute | 'T' terminal].
export class FixDb extends NavaidDb {
  item(r) { return { ident: r[0], lat: r[1], lon: r[2], type: r[3] }; }
}
// the area the US fix file covers: the 50 states, Puerto Rico, the Virgin Islands and Guam (so the file is fetched only there)
export const inUsFixArea = (lat, lon) => (lat > 15 && lat < 72 && (lon < -64 || lon > 170)) || (lat > 12 && lat < 16 && lon > 144 && lon < 146);
