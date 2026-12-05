import * as THREE from 'three';
import { R_EARTH, D2R, destination, haversine } from './geo.js';

// Worldwide airports and runways from OurAirports (public domain), compacted by tools_build_airports.py.
// Record: [ident, iata, name, city, country, flags, lat, lon, elevM, runways]
// Runway: [leIdent, heIdent, leLat, leLon, heLat, heLon, leElevM, heElevM, widthM, paved, lighted]
const smooth = (a, b, x) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };
const CURVE = (0.5 / R_EARTH).toExponential(8);
const TYPE_NAMES = ['Large', 'Medium', 'Small'];
const wrapLon = lon => lon >= -180 && lon < 180 ? lon : ((lon + 180) % 360 + 360) % 360 - 180;
const AIRPORT_RUNWAY_LIMIT = 25000; // database rejects runway ends farther from the airport reference point

export class Runway {
  constructor(ap, r) {
    this.ap = ap;
    [this.leIdent, this.heIdent] = r;
    this.a = { lat: r[2], lon: r[3] }; this.b = { lat: r[4], lon: r[5] };
    this.ea = r[6]; this.eb = r[7]; this.width = Math.max(18, r[8]); this.paved = !!r[9]; this.lighted = !!r[10];
    this.lat = (this.a.lat + this.b.lat) / 2; this.lon = (this.a.lon + this.b.lon) / 2;
    this.cos = Math.cos(this.lat * D2R);
    const dx = (this.b.lon - this.a.lon) * D2R * R_EARTH * this.cos, dy = (this.b.lat - this.a.lat) * D2R * R_EARTH;
    this.len = Math.hypot(dx, dy);
    this.hdg = (Math.atan2(dx, dy) / D2R + 360) % 360;
    this.sinH = Math.sin(this.hdg * D2R); this.cosH = Math.cos(this.hdg * D2R);
    this.elev = (this.ea + this.eb) / 2;
    this.reach = Math.hypot(this.len / 2 + 750, this.width / 2 + 570) + 1; this.flatH = 0; // every point with flatten() != null lies inside this circle around the centre
    this.ends = [
      { ident: this.leIdent, start: this.a, hdg: this.hdg, elev: this.ea, rwy: this, idx: 0 },
      { ident: this.heIdent, start: this.b, hdg: (this.hdg + 180) % 360, elev: this.eb, rwy: this, idx: 1 },
    ];
    this.group = null;
  }
  get name() { return `${this.leIdent}/${this.heIdent}`; }
  local(lat, lon) {
    const e = (((lon - this.lon + 540) % 360) - 180) * D2R * R_EARTH * this.cos, n = (lat - this.lat) * D2R * R_EARTH;
    return { s: e * this.sinH + n * this.cosH, t: e * this.cosH - n * this.sinH };
  }
  pointAlong(s, t = 0) {
    const e = s * this.sinH + t * this.cosH, n = s * this.cosH - t * this.sinH;
    return { lat: this.lat + n / R_EARTH / D2R, lon: this.lon + e / (R_EARTH * this.cos) / D2R };
  }
  // surface height along the runway (published end elevations, linear slope)
  surfaceAt(s) { const k = Math.min(1, Math.max(0, s / this.len + 0.5)); return this.ea + (this.eb - this.ea) * k; }
  // returns { f, h }: f = 0 on the levelled strip, 1 where natural terrain resumes; null when far
  flatten(lat, lon) {
    const f = this.flatF(lat, lon);
    return f < 0 ? null : { f, h: this.flatH };
  }
  // allocation-free flatten: returns f (or -1 when far) and leaves the strip height in this.flatH; the cheap northing/easting box test rejects almost every call before the rotation
  flatF(lat, lon) {
    const n = (lat - this.lat) * D2R * R_EARTH;
    if (n > this.reach || n < -this.reach) return -1;
    const e = (((lon - this.lon + 540) % 360) - 180) * D2R * R_EARTH * this.cos;
    if (e > this.reach || e < -this.reach) return -1;
    const s = e * this.sinH + n * this.cosH, t = e * this.cosH - n * this.sinH;
    const ds = Math.max(0, Math.abs(s) - (this.len / 2 + 300)), dt = Math.max(0, Math.abs(t) - (this.width / 2 + 120));
    const d = Math.hypot(ds, dt);
    if (d > 450) return -1;
    this.flatH = this.surfaceAt(s);
    return smooth(0, 450, d);
  }
  spawn(endIdx, mode) {
    const end = this.ends[endIdx];
    if (mode === 'runway') {
      const p = destination(end.start.lat, end.start.lon, end.hdg, 90);
      return { ...p, alt: end.elev, hdg: end.hdg, speed: 0, ground: true };
    }
    if (mode === 'approach' || mode === 'final') {
      const d = mode === 'final' ? 9260 : 18520, p = destination(end.start.lat, end.start.lon, (end.hdg + 180) % 360, d);
      return { ...p, alt: end.elev + 4 + (d + 300) * Math.tan(3 * D2R), hdg: end.hdg, speed: 92, ground: false, gamma: -3 };
    }
    const p = destination(end.start.lat, end.start.lon, end.hdg, 30000);
    return { ...p, alt: 24384, hdg: end.hdg, speed: 3.2 * 295.07, ground: false };
  }
  ils(endIdx) { return this.paved && this.len >= 1500 ? `I-${this.ap.ident.slice(-3)} ${(108.1 + ((this.ap.ident.charCodeAt(1) + endIdx * 7 + this.leIdent.charCodeAt(0)) % 39) * 0.05).toFixed(2)}` : null; }

  // edge, centreline, threshold/end, touchdown-zone, approach lights and PAPI (colour computed per pixel from the viewer's angle)
  buildLights(geo) {
    const pos = [], col = [], papi = [];
    const c = geo.toXZ(this.lat, this.lon);
    this.wx = c.x; this.wz = c.z;
    const add = (s, t, color, p = 0, lift = 0.4) => {
      const ll = this.pointAlong(s, t), q = geo.toXZ(ll.lat, ll.lon);
      pos.push(q.x - this.wx, this.surfaceAt(s) + lift, q.z - this.wz); col.push(...color); papi.push(p);
    };
    const L = this.len / 2, W = this.width / 2;
    const white = [1, 0.93, 0.78], green = [0.25, 1, 0.35], red = [1, 0.15, 0.1], amber = [1, 0.7, 0.25];
    for (let s = -L; s <= L + 0.1; s += 60) { const caution = Math.abs(s) > L - 600; add(s, -W - 1.5, caution ? amber : white); add(s, W + 1.5, caution ? amber : white); }
    if (this.len > 1800) for (let s = -L + 15; s < L; s += 15) { const r = L - Math.abs(s); add(s, 0, r < 300 ? red : (r < 900 && Math.floor(s / 15) % 2 ? red : white)); }
    for (let t = -W; t <= W + 0.1; t += 3) { add(-L - 2, t, green); add(L + 2, t, green); add(-L + 2, t, red); add(L - 2, t, red); }
    for (const sg of [-1, 1]) {
      // touchdown zone barrettes
      if (this.len > 2400) for (let d = 60; d <= 900; d += 60) for (const tt of [-11, -9, -7, 7, 9, 11]) add(sg * (L - d), tt, white, 0, 0.15);
      // approach lighting system with sequenced flasher line
      if (this.lighted || this.len > 2400) for (let d = 30; d <= 900; d += 30) {
        add(sg * (L + d), 0, white, 0, 0.6 + d * 0.004);
        if (d % 60 === 0) for (let t = -6; t <= 6; t += 1.5) add(sg * (L + d), t, white, 0, 0.6 + d * 0.004);
        if (d === 300) for (let t = -15; t <= 15; t += 1.5) add(sg * (L + d), t, white, 0, 1.8);
      }
      // PAPI: four boxes left of the runway as the landing pilot sees it, 300 m past the threshold; the box nearest the runway has the highest setting (3.5°), the outermost the lowest (2.5°)
      const ths = [3.5, 3.17, 2.83, 2.5];
      ths.forEach((th, i) => add(sg * (L - 300), sg * (W + 15 + i * 9), [1, 1, 1], th, 1.0));
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    g.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
    g.setAttribute('papi', new THREE.Float32BufferAttribute(papi, 1));
    const pts = new THREE.Points(g, LIGHT_MAT);
    // The shader bends the visible lights down by at most 91 m at the
    // 34 km fade limit. A padded sphere lets Three reject off-camera runways
    // without clipping any lights at the horizon.
    g.computeBoundingSphere(); g.boundingSphere.radius += 92;
    const born = performance.now();
    pts.onBeforeRender = () => {
      LIGHT_MAT.uniforms.uBorn.value = smooth(0, 900, performance.now() - born);
      LIGHT_MAT.uniformsNeedUpdate = true;
    };
    this.group = new THREE.Group(); this.group.add(pts);
    return this.group;
  }
  // Database-only fallback: a sloped strip with basic markings, not a
  // reconstructed airport. Segment the pavement so it follows earth curvature.
  buildFallbackStrip(geo) {
    if (!this.group || this.strip) return;
    const pos = [], color = [];
    const pavement = new THREE.Color(this.paved ? 0x4b4e54 : 0x626343), marking = new THREE.Color(0xd2d1be);
    const quad = (a, b, t0, t1, c, lift) => {
      const point = (s, t) => { const ll = this.pointAlong(s,t), p = geo.toXZ(ll.lat,ll.lon); return [p.x-this.wx,this.surfaceAt(s)+lift,p.z-this.wz]; };
      const v = [point(a,t0),point(b,t0),point(b,t1),point(a,t1)];
      for (const i of [0,1,2,0,2,3]) { pos.push(...v[i]); color.push(c.r,c.g,c.b); }
    };
    const L = this.len/2, W = this.width/2;
    for (let s=-L;s<L;s+=120) quad(s,Math.min(L,s+120),-W,W,pavement,.23);
    if (this.paved && this.len > 130) {
      for (let s=-L+36;s<L-58;s+=42) quad(s,s+18,-.25,.25,marking,.25);
      for (let s=-L+12;s<L-12;s+=120) for (const t of [-W+1,W-1]) quad(s,Math.min(L-12,s+120),t-.22,t+.22,marking,.25);
      for (const sign of [-1,1]) for (const u of [-.78,-.54,-.30,.30,.54,.78]) {
        const s=sign*(L-8), e=sign*(L-24), t=u*W;
        quad(Math.min(s,e),Math.max(s,e),t-.65,t+.65,marking,.25);
      }
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(pos,3));
    g.setAttribute('color', new THREE.Float32BufferAttribute(color,3));
    g.computeBoundingSphere(); g.boundingSphere.radius += 4;
    const strip = this.strip = new THREE.Mesh(g, STRIP_MAT);
    strip.onBeforeRender = () => { STRIP_MAT.uniforms.uAlpha.value = this.stripAlpha; STRIP_MAT.uniformsNeedUpdate = true; };
    this.group.add(strip);
  }
  disposeLights() {
    if (this.group) { this.group.removeFromParent(); for (const o of this.group.children) o.geometry.dispose(); this.group = null; }
    this.strip = null; this.stripAlpha = 0;
  }
}

const STRIP_MAT = new THREE.ShaderMaterial({
  uniforms: { uAlpha: { value: 0 }, uDay: { value: 1 } },
  vertexColors: true, side: THREE.DoubleSide, transparent: true, forceSinglePass: true, depthWrite: false,
  vertexShader: `#include <common>
    #include <logdepthbuf_pars_vertex>
    varying vec3 vPaint; varying float vDistance;
    void main() {
      vec4 p = modelMatrix * vec4(position, 1.0);
      vDistance = length(p.xz); p.y -= dot(p.xz, p.xz) * ${CURVE};
      vPaint = color;
      gl_Position = projectionMatrix * viewMatrix * p;
      #include <logdepthbuf_vertex>
    }`,
  fragmentShader: `#include <common>
    #include <logdepthbuf_pars_fragment>
    varying vec3 vPaint; varying float vDistance; uniform float uAlpha, uDay;
    void main() {
      #include <logdepthbuf_fragment>
      gl_FragColor = vec4(vPaint * mix(0.07, 1.0, uDay), uAlpha * (1.0-smoothstep(5200.0, 6700.0, vDistance)));
      #include <colorspace_fragment>
    }`,
});

export const LIGHT_MAT = new THREE.ShaderMaterial({
  uniforms: { uNight: { value: 1 }, uBorn: { value: 1 } },
  vertexShader: `#include <common>
    #include <logdepthbuf_pars_vertex>
    attribute vec3 color; attribute float papi; varying vec3 vC; varying float vVis; uniform float uNight, uBorn;
    void main(){
      vec4 w = modelMatrix * vec4(position, 1.0);
      float hd = length(w.xz);
      w.y -= hd * hd * ${CURVE};
      vC = color; vVis = uNight;
      if (papi > 0.0) {
        // camera sits at the world origin: elevation angle of the viewer seen from the light box
        float ang = degrees(atan(-w.y, hd));
        vC = ang > papi ? vec3(1.0, 0.95, 0.9) : vec3(1.0, 0.12, 0.08);
        vVis = max(uNight, 0.55);
      }
      // Fade to zero before the airport streaming boundary, including PAPI.
      vVis *= uBorn * (1.0 - smoothstep(9500.0, 34000.0, hd));
      vec4 mv = viewMatrix * w; gl_Position = projectionMatrix * mv;
      #include <logdepthbuf_vertex>
      gl_PointSize = clamp(1500.0 / -mv.z, 1.6 + 2.4 * vVis, papi > 0.0 ? 14.0 : 10.0);
    }`,
  fragmentShader: `#include <common>
    #include <logdepthbuf_pars_fragment>
    varying vec3 vC; varying float vVis;
    void main(){
      #include <logdepthbuf_fragment>
      if (vVis < 0.002) discard;
      float a = 1.0 - smoothstep(0.0, 0.5, length(gl_PointCoord - 0.5));
      gl_FragColor = vec4(vC * (0.6 + 1.6 * vVis), a * vVis);
    }`,
  transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
});

export class Airport {
  constructor(rec) {
    [this.ident, this.iata, this.name, this.city, this.country] = rec;
    const flags = rec[5];
    this.type = flags & 3; this.mil = !!(flags & 4);
    this.lat = rec[6]; this.lon = rec[7]; this.elev = rec[8];
    this.rawRunways = rec[9];
    this._runways = null;
  }
  get runways() { return this._runways || (this._runways = this.rawRunways.map((r) => new Runway(this, r))); }
  get typeName() { return (this.mil ? 'Military · ' : '') + TYPE_NAMES[this.type]; }
  get longest() { return this.runways[0]; }
  // tower camera: beside the middle of the longest runway, on the side away from the other runways
  towerLatLon() { const r = this.longest; return r.pointAlong(-r.len * 0.12, r.width / 2 + 280); }
  label() { return `${this.ident}${this.iata ? ' / ' + this.iata : ''} — ${this.name}`; }
}

// Fetch via main thread (reusing <link rel="preload">) and JSON-parse the ArrayBuffer off-thread in a Worker.
async function fetchAirportsJson(url) {
  const res = await fetch(url);
  if (res.ok === false) throw new Error(`HTTP ${res.status}`);
  if (typeof res.arrayBuffer === 'function' && typeof Worker === 'function' && typeof Blob === 'function' && typeof URL !== 'undefined' && typeof URL.createObjectURL === 'function' && typeof TextDecoder === 'function') {
    const buf = await res.arrayBuffer();
    const code = `self.onmessage=e=>{try{const d=JSON.parse(new TextDecoder().decode(e.data));self.postMessage({ok:true,data:d});}catch(err){self.postMessage({ok:false,err:String(err)});}};`;
    let blobUrl = null, worker = null;
    try {
      blobUrl = URL.createObjectURL(new Blob([code], { type: 'application/javascript' }));
      worker = new Worker(blobUrl);
      const data = await new Promise((resolve, reject) => {
        worker.onmessage = (ev) => (ev.data && ev.data.ok ? resolve(ev.data.data) : reject(new Error(ev.data?.err || 'worker parse failed')));
        worker.onerror = (err) => reject(err);
        worker.postMessage(buf, [buf]);
      });
      return data;
    } catch {
      // If buf was detached by transfer, fall back to a fresh fetch; otherwise decode locally.
      if (buf.byteLength) return JSON.parse(new TextDecoder().decode(buf));
      const r2 = await fetch(url);
      if (r2.ok === false) throw new Error(`HTTP ${r2.status}`);
      return r2.json();
    } finally {
      if (worker) worker.terminate();
      if (blobUrl) URL.revokeObjectURL(blobUrl);
    }
  }
  return res.json();
}

export class AirportDB {
  constructor() { this.list = []; this.grid = new Map(); this.byIdent = new Map(); this.active = []; this.activeKey = ''; this.ready = false; }
  async load(url, onProgress) {
    const data = await fetchAirportsJson(url);
    // a runway whose ends are far from its airport is a data error: drop it rather than draw it across a continent; an airport left with no runway cannot be spawned at, toured or listed (every caller reads longest/runways[0]), so it is dropped too
    this.list = data.map((r) => new Airport(r)).filter((a) => (a.rawRunways = (a.rawRunways || []).filter((r) => haversine(a.lat, a.lon, r[2], r[3]) < AIRPORT_RUNWAY_LIMIT && haversine(a.lat, a.lon, r[4], r[5]) < AIRPORT_RUNWAY_LIMIT)).length > 0);
    for (const a of this.list) {
      if (!this.byIdent.has(a.ident.toUpperCase())) this.byIdent.set(a.ident.toUpperCase(), a);
      if (a.iata && !this.byIdent.has(a.iata)) this.byIdent.set(a.iata.toUpperCase(), a);
      const k = `${Math.floor(a.lat)},${Math.floor(wrapLon(a.lon))}`;
      if (!this.grid.has(k)) this.grid.set(k, []);
      this.grid.get(k).push(a);
    }
    this.ready = true; onProgress && onProgress(1);
    return this;
  }
  get(ident) { return this.byIdent.get(String(ident).toUpperCase()); }
  near(lat, lon, km) {
    if (!Number.isFinite(lat) || Math.abs(lat) > 90 || !Number.isFinite(lon) || !Number.isFinite(km) || km <= 0) return [];
    lon = wrapLon(lon);
    const out = [], radius = km * 1000, angle = radius / R_EARTH, span = angle / D2R;
    const lo = Math.max(-90, Math.floor(lat - span)), hi = Math.min(90, Math.floor(lat + span));
    // A cap that reaches a pole can cover every longitude. Otherwise its
    // widest cross-section is not at the query latitude (important in the Arctic).
    const lonSpan = Math.abs(lat) + span >= 90 ? 180 : Math.asin(Math.min(1, Math.sin(angle) / Math.cos(lat * D2R))) / D2R;
    const first = Math.floor(lon - lonSpan), last = Math.min(first + 359, Math.floor(lon + lonSpan));
    const add = a => { const d = haversine(lat, lon, a.lat, a.lon); if (d < radius) out.push({ a, d }); };
    // Large ocean/tower searches are cheaper over real entries than tens of
    // thousands of empty string-key cells and their temporary dedupe set.
    if ((hi - lo + 1) * (last - first + 1) >= this.list.length / 2) {
      for (const a of this.list) if (Math.abs(a.lat - lat) <= span) add(a);
    } else {
      const columns = Array.from({ length: last - first + 1 }, (_, i) => wrapLon(first + i));
      for (let row = lo; row <= hi; row++) for (const column of columns) {
        const cell = this.grid.get(`${row},${column}`);
        if (cell) for (const a of cell) add(a);
      }
    }
    return out.sort((x, y) => x.d - y.d);
  }
  runwayAt(lat, lon, alongPad = 0, acrossPad = 0) {
    let best = null, score = Infinity;
    // Check the pavement, not the distance to the airport's reference point.
    for (const { a } of this.near(lat, lon, (AIRPORT_RUNWAY_LIMIT + 1000 + alongPad + acrossPad) / 1000)) {
      for (const r of a.runways) {
        const { s, t } = r.local(lat, lon), cross = Math.abs(t);
        if (Math.abs(s) > r.len / 2 + alongPad || cross > r.width / 2 + acrossPad) continue;
        const d = Math.max(0, Math.abs(s) - r.len / 2) + cross;
        if (d < score) { best = r; score = d; }
      }
    }
    return best;
  }
  arrivalAirport(lat, lon) {
    return this.runwayAt(lat, lon, 20, 8)?.ap || this.near(lat, lon, 3)[0]?.a || null;
  }
  nearest(lat, lon, filter) {
    for (const km of [50, 200, 800, 3000]) { const n = this.near(lat, lon, km).filter((x) => !filter || filter(x.a)); if (n.length) return n[0]; }
    return null;
  }
  search(q, filter = 'all', limit = 60) {
    q = q.trim().toUpperCase();
    const pass = (a) => filter === 'all' || (filter === 'mil' && a.mil) || (filter === 'large' && a.type === 0) || (filter === 'long' && a.rawRunways.some((r) => haversine(r[2], r[3], r[4], r[5]) > 3000));
    if (!q) return this.list.filter(pass).slice(0, limit);
    const exact = this.get(q);
    const scored = [];
    for (const a of this.list) {
      if (!pass(a)) continue;
      let s = 0;
      if (a.ident.toUpperCase().startsWith(q) || a.iata.toUpperCase() === q) s = 3;
      else if (a.name.toUpperCase().includes(q)) s = 2;
      else if (a.city.toUpperCase().includes(q)) s = 1;
      if (s) scored.push([s - a.type * 0.3, a]);
    }
    scored.sort((x, y) => y[0] - x[0]);
    const out = scored.slice(0, limit).map((x) => x[1]);
    if (exact && pass(exact) && !out.includes(exact)) out.unshift(exact);
    return out;
  }
  // airports near the camera get levelled runways and lights
  updateActive(lat, lon, scene, geo, force) {
    const near = this.near(lat, lon, 45).slice(0, 24).map((x) => x.a);
    // Passing an equal-distance point reshuffles the search results but does
    // not change which runways flatten the ground. Don't restitch for a reorder.
    const key = near.map((a) => a.ident).sort().join(',') + '|' + geo.version;
    if (key === this.activeKey && !force) return false;
    for (const a of this.active) if (!near.includes(a) || force || geo.version !== this.geoVersion) a.runways.forEach((r) => r.disposeLights());
    for (const a of near) for (const r of a.runways) if (!r.group) scene.add(r.buildLights(geo));
    this.active = near; this.activeKey = key; this.geoVersion = geo.version; this.geo = geo;
    this.activeRunways = near.flatMap((a) => a.runways);
    this.setActiveBox();
    return true;
  }
  // one box around every active runway (longitude relative to the first runway so the antimeridian does not matter): most terrain samples are outside it and return before any runway maths
  setActiveBox() {
    const rs = this.activeRunways;
    if (!rs.length) { this.box = null; return; }
    let la0 = Infinity, la1 = -Infinity, lo0 = Infinity, lo1 = -Infinity;
    const ref = rs[0].lon;
    for (const r of rs) {
      const dlat = r.reach / R_EARTH / D2R, dlon = r.reach / (R_EARTH * Math.max(0.01, r.cos)) / D2R, rl = ref + (((r.lon - ref + 540) % 360) - 180);
      la0 = Math.min(la0, r.lat - dlat); la1 = Math.max(la1, r.lat + dlat); lo0 = Math.min(lo0, rl - dlon); lo1 = Math.max(lo1, rl + dlon);
    }
    this.box = { la0: la0 - 1e-4, la1: la1 + 1e-4, lo0: lo0 - 1e-4, lo1: lo1 + 1e-4, ref };
  }
  flatten(lat, lon, h) {
    const runways = this.activeRunways, box = this.box;
    if (!runways || !runways.length) return h;
    if (box) {
      if (lat < box.la0 || lat > box.la1) return h;
      const dl = box.ref + (((lon - box.ref + 540) % 360) - 180);
      if (dl < box.lo0 || dl > box.lo1) return h;
    }
    let bestF = 2, bestH = 0;
    for (let i = 0; i < runways.length; i++) {
      const r = runways[i], f = r.flatF(lat, lon);
      if (f >= 0 && f < bestF) { bestF = f; bestH = r.flatH; }
    }
    if (bestF > 1) return h;
    return h === null ? bestH : bestH * (1 - bestF) + h * bestF;
  }
  positionLights(cw, night, fallback = false, dt = 0, daylight = 1, hasPhoto = null) {
    LIGHT_MAT.uniforms.uNight.value = night;
    STRIP_MAT.uniforms.uDay.value = daylight;
    for (const r of this.activeRunways || []) if (r.group) {
      const x = r.wx - cw.x, z = r.wz - cw.z;
      r.group.position.set(x, -cw.y, z);
      const dist = Math.hypot(x, z), reach = r.len / 2 + 1000;
      r.group.children[0].visible = dist < 34000 + reach;
      const nearbyFallback = fallback && dist < 6700 + reach;
      // The wider area can still need shaded tiles after this runway has
      // recovered. Retire the local markings without waiting for every tile.
      if (nearbyFallback && hasPhoto) {
        const now = performance.now();
        if (!(now < r.stripPhotoAt)) { r.stripPhoto = hasPhoto(r); r.stripPhotoAt = now + 400; }
      } else { r.stripPhoto = false; r.stripPhotoAt = 0; }
      const want = nearbyFallback && !r.stripPhoto;
      const prev = r.stripAlpha || 0;
      if (want && !r.strip) r.buildFallbackStrip(this.geo);
      if (!r.strip) continue;
      r.stripAlpha = want ? Math.min(1, prev + dt * 4) : Math.max(0, prev - dt * 2);
      r.strip.visible = r.stripAlpha > 0;
    }
  }
}
