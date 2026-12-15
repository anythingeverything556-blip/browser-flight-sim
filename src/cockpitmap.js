import { R_EARTH, D2R, haversine } from './geo.js';
import { NAVAID_KIND } from './navaids.js';
import './cockpitmap.css';

// Compact moving map for the cockpit: a canvas MFD (no tiles, no Leaflet). Flat projection around the aircraft, heading-up or north-up.
export const RANGES = [5, 10, 20, 40, 80, 160, 320];
export const NM_PER_DEG = (R_EARTH * D2R) / 1852;
const REDRAW_MS = 100, APPROACH_NM = 15, FAF_NM = 9.4, MONO = '"Geist Mono", ui-monospace, Menlo, Consolas, monospace';
const BASE = { ring: 'rgba(108,196,228,0.28)', ringTxt: 'rgba(169,180,192,0.9)', apt: '#8fc4da', mil: '#f2b84b', txt: '#c9d3dc', route: '#e35bd8', routeOld: 'rgba(227,91,216,0.35)', arr: '#5fd49a', own: '#f2f5f8', trk: 'rgba(242,245,248,0.55)', traffic: '#f2b84b', north: '#6cc4e4',
  ls: '#e35bd8', bug: '#e35bd8', arc: '#5fd49a', active: '#e35bd8', toWpt: '#e35bd8', card: '#f2f5f8', vor: '#55d8f2', ndb: '#55d8f2', fix: '#55d8f2' };
// Boeing ND: magenta active route and heading bug, green altitude arc; Airbus ND: green active leg, white TO waypoint, magenta LS course, cyan bug;
// Garmin MFD: magenta active leg, white legs, green LOC course, cyan heading bug
export const ND_SKINS = {
  boeing: { ...BASE },
  airbus: { ...BASE, route: '#5fd49a', routeOld: 'rgba(95,212,154,0.35)', active: '#5fd49a', toWpt: '#f2f5f8', bug: '#55d8f2', arc: '#5fd49a', vor: '#e35bd8', ndb: '#e35bd8', fix: '#e35bd8' },
  garmin: { ...BASE, route: '#f2f5f8', routeOld: 'rgba(242,245,248,0.35)', active: '#e35bd8', toWpt: '#e35bd8', ls: '#5fd49a', bug: '#55d8f2', arc: '#55d8f2', vor: '#4f9cf0', ndb: '#b07ad8', fix: '#f2f5f8' },
};
let C = ND_SKINS.boeing;

const finite = (v) => typeof v === 'number' && Number.isFinite(v);
const dLonWrap = (a, b) => ((((a - b + 180) % 360) + 360) % 360) - 180;
const pad3 = (n) => String(((Math.round(n) % 360) + 360) % 360).padStart(3, '0');

// px relative to the aircraft symbol; x right, y down, so ahead is negative y. hdgUp = true heading at the top (deg), pxPerNm = scale
export function project(lat, lon, centre, hdgUp, pxPerNm) {
  const dN = (lat - centre.lat) * NM_PER_DEG, dE = dLonWrap(lon, centre.lon) * NM_PER_DEG * Math.cos(centre.lat * D2R);
  const h = (hdgUp || 0) * D2R, c = Math.cos(h), s = Math.sin(h);
  return { x: (dE * c - dN * s) * pxPerNm, y: -(dE * s + dN * c) * pxPerNm };
}
// point at distance nm along bearing (deg true) from lat/lon (flat, matches project)
export function offset(lat, lon, brgDeg, nm) {
  const b = brgDeg * D2R, cl = Math.max(0.01, Math.cos(lat * D2R));
  const la = lat + (nm * Math.cos(b)) / NM_PER_DEG, lo = lon + (nm * Math.sin(b)) / (NM_PER_DEG * cl);
  return { lat: la, lon: ((lo + 540) % 360) - 180 };
}
export const distNm = (a, b) => haversine(a.lat, a.lon, b.lat, b.lon) / 1852;
export const fmtDist = (nm, metric) => { const v = metric ? nm * 1.852 : nm; return `${v < 10 ? v.toFixed(1) : Math.round(v)} ${metric ? 'KM' : 'NM'}`; };

// Liang-Barsky: the part of a segment inside the rect, or null (keeps dashed lines to far waypoints cheap and exact)
export function clipSeg(x0, y0, x1, y1, xmin, ymin, xmax, ymax) {
  let t0 = 0, t1 = 1; const dx = x1 - x0, dy = y1 - y0;
  for (const [p, q] of [[-dx, x0 - xmin], [dx, xmax - x0], [-dy, y0 - ymin], [dy, ymax - y0]]) {
    if (p === 0) { if (q < 0) return null; continue; }
    const r = q / p;
    if (p < 0) { if (r > t1) return null; if (r > t0) t0 = r; } else { if (r < t0) return null; if (r < t1) t1 = r; }
  }
  return [x0 + t0 * dx, y0 + t0 * dy, x0 + t1 * dx, y0 + t1 * dy];
}

// navaid symbols: VOR hexagon; VOR-DME hexagon in a box; VORTAC / TACAN hexagon with three lobes; DME box; NDB ring of dots
export function drawNavaid(g, type, x, y, col) {
  g.save(); g.translate(x, y); g.strokeStyle = col; g.fillStyle = col; g.lineWidth = 1.3;
  const hex = () => { g.beginPath(); for (let i = 0; i < 6; i++) { const a = i * Math.PI / 3; g[i ? 'lineTo' : 'moveTo'](Math.cos(a) * 5, Math.sin(a) * 5); } g.closePath(); g.stroke(); };
  if (type === 'N' || type === 'B') { for (let i = 0; i < 10; i++) { const a = i * Math.PI / 5; g.fillRect(Math.cos(a) * 6 - 0.8, Math.sin(a) * 6 - 0.8, 1.6, 1.6); } g.beginPath(); g.arc(0, 0, 1.8, 0, 6.2832); g.fill(); if (type === 'B') g.strokeRect(-8, -8, 16, 16); }
  else if (type === 'M') { g.strokeRect(-5, -5, 10, 10); g.fillRect(-1, -1, 2, 2); }
  else {
    if (type !== 'C') hex();
    if (type === 'D') g.strokeRect(-6.5, -6.5, 13, 13);
    if (type === 'T' || type === 'C') for (let i = 0; i < 3; i++) { g.save(); g.rotate(i * 2 * Math.PI / 3); g.fillRect(-2.5, 4.3, 5, 3); g.restore(); }
    g.fillRect(-1, -1, 2, 2);
  }
  g.restore();
}
// a waypoint / fix: a four-pointed star (Boeing ND style), outlined
export function drawFix(g, x, y, col) {
  g.save(); g.strokeStyle = col; g.lineWidth = 1.3; g.beginPath();
  for (let i = 0; i < 8; i++) { const a = i * Math.PI / 4, r = i % 2 ? 2 : 6; g[i ? 'lineTo' : 'moveTo'](x + Math.sin(a) * r, y - Math.cos(a) * r); }
  g.closePath(); g.stroke(); g.restore();
}
export { NAVAID_KIND };

// airports (db.near items {a, d} or airports) within rangeNm * reach of the centre, nearest first; small fields drop out at long range
export function pickVisibleAirports(list, centre, rangeNm, { max = 40, reach = 1, keep = null } = {}) {
  const cl = Math.cos(centre.lat * D2R), rows = [];
  for (const it of list || []) {
    const a = it && it.a ? it.a : it;
    if (!a || !finite(a.lat) || !finite(a.lon)) continue;
    const d = Math.hypot((a.lat - centre.lat) * NM_PER_DEG, dLonWrap(a.lon, centre.lon) * NM_PER_DEG * cl);
    if (d <= rangeNm * reach) rows.push({ apt: a, dNm: d });
  }
  rows.sort((p, q) => p.dNm - q.dNm);
  let lim = rangeNm <= 10 ? 2 : rangeNm <= 40 ? 1 : 0, out;
  for (;; lim++) { out = rows.filter((r) => r.apt.type <= lim || r.apt === keep).slice(0, max); if (out.length >= 3 || lim >= 2) break; }
  if (keep && !out.some((r) => r.apt === keep)) { const k = rows.find((r) => r.apt === keep); if (k) out.push(k); }
  return out;
}

// header strings: ground speed, track, and the target (ILS, else the active waypoint, else the arrival runway)
export function headerInfo(s) {
  const metric = !!s.metric, gs = finite(s.gsKt) ? s.gsKt : 0, trk = gs >= 20 && finite(s.trackDeg) ? s.trackDeg : finite(s.hdg) ? s.hdg : 0;
  const out = { gs: metric ? `GS ${Math.round(gs * 1.852)} KM/H` : `GS ${Math.round(gs)} KT`, trk: `TRK ${pad3(trk)}°`, tgt: '—', kind: 'none', distNm: null };
  const me = { lat: s.lat, lon: s.lon }, wp = s.route && s.route[Math.min(Math.max(0, s.activeIdx | 0), s.route.length - 1)];
  if (s.ils && s.ils.valid) { out.kind = 'ils'; out.distNm = finite(s.ils.distNm) ? s.ils.distNm : null; out.tgt = `ILS ${s.ils.ident || ''} ${out.distNm == null ? '' : fmtDist(out.distNm, metric)}`.trim(); }
  else if (wp && finite(wp.lat) && finite(wp.lon)) { out.kind = 'wpt'; out.distNm = distNm(me, wp); out.tgt = `${String(wp.name || 'WPT').slice(0, 10)} ${fmtDist(out.distNm, metric)}`; }
  else if (s.arrival && s.arrival.rwy) { const e = arrivalEnd(s.arrival); out.kind = 'arr'; out.distNm = distNm(me, e.start); out.tgt = `${s.arrival.rwy.ap.ident} ${e.ident} ${fmtDist(out.distNm, metric)}`; }
  return out;
}
export const arrivalEnd = (arr) => (arr && arr.rwy ? (typeof arr.end === 'object' ? arr.end : arr.rwy.ends[arr.end | 0]) : null);

const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };

export class CockpitMap {
  constructor(parentEl, db, { onPickAirport = null, onClose = null, navaids = null, fixes = null } = {}) {
    this.db = db; this.navaids = navaids; this.fixes = fixes; this.onPickAirport = onPickAirport; this.onClose = onClose;
    this.skin = 'boeing'; this.rangeIdx = 2; this.headingUp = true; this.showWpt = true; this.large = false; this._on = false; this.s = null; this.hits = [];
    this._last = -1e9; this._dirty = true; this._sel = null; this.w = 320; this.h = 284; this.dpr = 1;
    const root = this.el = el('div', 'cockpitmap'); root.hidden = true;
    root.setAttribute('role', 'region'); root.setAttribute('aria-label', 'Moving map');
    const head = el('div', 'cm-head');
    this.hGs = el('span', 'cm-gs', 'GS —'); this.hTrk = el('span', 'cm-trk', 'TRK —'); this.hTgt = el('span', 'cm-tgt', '—');
    head.append(this.hGs, this.hTrk, this.hTgt);
    const body = el('div', 'cm-body'); this.canvas = el('canvas', 'cm-canvas'); this.canvas.setAttribute('aria-hidden', 'true');
    this.ctx = this.canvas.getContext('2d');
    const bar = el('div', 'cm-btns');
    this.bOut = this._btn('−', 'Zoom out (longer range)', () => this.zoom(1));
    this.hRange = el('span', 'cm-rng', '');
    this.bIn = this._btn('+', 'Zoom in (shorter range)', () => this.zoom(-1));
    this.bMode = this._btn('HDG', 'Heading up / north up', () => this.setHeadingUp(!this.headingUp));
    this.bWpt = this._btn('WPT', 'Waypoints (named GPS fixes) on / off', () => { this.showWpt = !this.showWpt; this._dirty = true; this._syncUi(); this._redrawNow(); });
    this.bSize = this._btn('⤢', 'Bigger / smaller map', () => this.setLarge(!this.large));
    this.bClose = this._btn('✕', 'Hide the map', () => { this.toggle(false); this.onClose && this.onClose(); });
    bar.append(this.bOut, this.hRange, this.bIn, this.bWpt, this.bMode, this.bSize, this.bClose);
    body.append(this.canvas, bar); root.append(head, body); parentEl.appendChild(root);
    this.canvas.addEventListener('click', (e) => this._click(e));
    this.canvas.addEventListener('pointermove', (e) => { this.canvas.style.cursor = this._hit(e) ? 'pointer' : ''; });
    this.canvas.addEventListener('wheel', (e) => { e.preventDefault && e.preventDefault(); this.zoom(e.deltaY > 0 ? 1 : -1); }, { passive: false });
    if (typeof ResizeObserver !== 'undefined') { this._ro = new ResizeObserver(() => this._resize()); this._ro.observe(this.canvas); }
    this._syncUi();
  }
  _btn(txt, title, fn) {
    const b = el('button', 'cm-btn', txt); b.type = 'button'; b.title = title; b.setAttribute('aria-label', title);
    b.addEventListener('click', (e) => { fn(); b.blur && b.blur(); e.stopPropagation && e.stopPropagation(); });
    return b;
  }
  get visible() { return this._on; }
  setSkin(skin) { this.skin = ND_SKINS[skin] ? skin : 'boeing'; this._dirty = true; this._redrawNow(); }
  get range() { return RANGES[this.rangeIdx]; }
  toggle(on) {
    this._on = on === undefined ? !this._on : !!on; this.el.hidden = !this._on; this._dirty = true;
    if (this._on) { this._resize(); if (this.s) this._draw(); }
    return this._on;
  }
  setRange(nm) {
    let best = 0;
    RANGES.forEach((r, i) => { if (Math.abs(Math.log(r / nm)) < Math.abs(Math.log(RANGES[best] / nm))) best = i; });
    this.rangeIdx = best; this._sel = null; this._dirty = true; this._syncUi(); this._redrawNow();
  }
  zoom(dir) { this.setRange(RANGES[Math.min(RANGES.length - 1, Math.max(0, this.rangeIdx + dir))]); }
  setHeadingUp(on) { this.headingUp = !!on; this._dirty = true; this._syncUi(); this._redrawNow(); }
  setLarge(on) { this.large = !!on; this.el.classList.toggle('cm-large', this.large); this._dirty = true; this._syncUi(); this._resize(); this._redrawNow(); }
  _syncUi() {
    const rt = fmtDist(this.range, this.s ? this.s.metric : false).replace(/\.0 /, ' '), mt = this.headingUp ? 'HDG' : 'N';
    if (this.hRange.textContent !== rt) this.hRange.textContent = rt;
    if (this.bMode.textContent !== mt) this.bMode.textContent = mt;
    this.bOut.disabled = this.rangeIdx >= RANGES.length - 1; this.bIn.disabled = this.rangeIdx <= 0;
    if (this.bWpt) { this.bWpt.classList.toggle('on', this.showWpt); this.bWpt.setAttribute('aria-pressed', String(this.showWpt)); }
  }
  _redrawNow() { if (this._on && this.s) this._draw(); }
  _resize() {
    const w = this.canvas.clientWidth || (this.large ? 520 : 320), h = this.canvas.clientHeight || (this.large ? 492 : 284);
    const dpr = Math.min(2, (typeof devicePixelRatio === 'number' && devicePixelRatio) || 1);
    if (w === this.w && h === this.h && dpr === this.dpr && this.canvas.width) return;
    this.w = w; this.h = h; this.dpr = dpr; this.canvas.width = Math.round(w * dpr); this.canvas.height = Math.round(h * dpr); this._dirty = true;
    this._redrawNow();
  }
  update(s, now = typeof performance !== 'undefined' ? performance.now() : Date.now()) {
    this.s = s;
    if (!this._on || !s || (!this._dirty && now - this._last < REDRAW_MS)) return;
    this._last = now; this._dirty = false; this._draw();
  }
  _hit(e) {
    const r = this.canvas.getBoundingClientRect ? this.canvas.getBoundingClientRect() : { left: 0, top: 0 }, x = e.clientX - r.left, y = e.clientY - r.top;
    let best = null, bd = 14 * 14;
    for (const h of this.hits) { const d = (h.x - x) ** 2 + (h.y - y) ** 2; if (d <= bd) { bd = d; best = h.apt; } }
    return best;
  }
  _click(e) { const a = this._hit(e); if (a && this.onPickAirport) this.onPickAirport(a); }
  destroy() { this._ro && this._ro.disconnect(); this.el.remove && this.el.remove(); }

  _airports(s, rng) {
    const sel = this._sel, move = sel ? distNm(sel.c, s) : 1e9;
    if (!sel || move > rng * 0.1 || sel.r !== rng) {
      const items = this.db && this.db.near ? this.db.near(s.lat, s.lon, rng * 1.5 * 1.852) : [];
      this._sel = { c: { lat: s.lat, lon: s.lon }, r: rng, items };
    }
    const arr = s.arrival && s.arrival.rwy ? s.arrival.rwy.ap : null;
    return pickVisibleAirports(this._sel.items, s, rng, { max: 40, reach: 1.4, keep: arr });
  }

  _draw() {
    C = ND_SKINS[this.skin] || ND_SKINS.boeing;
    const s = this.s, g = this.ctx, W = this.w, H = this.h, rng = this.range, up = this.headingUp;
    // heading up = the ND MAP / ARC mode: aircraft low in the display under a compass arc; north up = a full rose around the aircraft
    const hdg = finite(s.hdg) ? s.hdg : 0, rot = up ? hdg : 0, ox = W / 2, oy = up ? H * 0.76 : H * 0.5;
    const R = Math.max(40, up ? Math.min(W * 0.58, oy - 62) : Math.min(W / 2, H / 2) - 6), ppn = R / rng, me = { lat: s.lat, lon: s.lon };
    const P = (la, lo) => { const p = project(la, lo, me, rot, ppn); return { x: ox + p.x, y: oy + p.y }; };
    const info = headerInfo(s), metric = !!s.metric;
    this._head(info);
    this.hits = [];
    g.setTransform(this.dpr, 0, 0, this.dpr, 0, 0); g.clearRect(0, 0, W, H);
    g.font = `10px ${MONO}`; g.textBaseline = 'middle'; g.lineJoin = 'round';
    const rects = [], free = (x, y, w) => !rects.some((r) => x < r[2] && x + w > r[0] && y - 6 < r[3] && y + 6 > r[1]);
    const label = (txt, x, y, col, force) => {
      const w = g.measureText(txt).width;
      if (!force && !free(x, y, w)) return false;
      rects.push([x, y - 6, x + w, y + 6]); g.fillStyle = col; g.textAlign = 'left'; g.fillText(txt, x, y); return true;
    };
    this._rings(g, ox, oy, R, rot, rng, metric);

    // arrival: highlighted runway, 10 NM extended centreline with a +-5 deg cone and 2 NM ticks
    const arr = s.arrival && s.arrival.rwy ? s.arrival : null, ae = arr ? arrivalEnd(arr) : null;
    if (ae) this._approach(g, P, ae, arr.rwy, s, ppn, label);

    // airports
    const aptArr = arr ? arr.rwy.ap : null, list = this._airports(s, rng), clip = [-20, -20, W + 20, H + 20];
    for (const { apt } of list) {
      const p = P(apt.lat, apt.lon);
      if (p.x < clip[0] || p.x > clip[2] || p.y < clip[1] || p.y > clip[3]) continue;
      const col = apt === aptArr ? C.arr : apt.mil ? C.mil : C.apt, long = apt.longest ? (apt.longest.len / 1852) * ppn : 0, runways = long >= 10;
      if (runways) {
        g.strokeStyle = col; g.lineCap = 'butt';
        for (const rw of apt.runways) { const a = P(rw.a.lat, rw.a.lon), b = P(rw.b.lat, rw.b.lon); g.lineWidth = Math.min(4, Math.max(1.4, (rw.width / 1852) * ppn)); g.beginPath(); g.moveTo(a.x, a.y); g.lineTo(b.x, b.y); g.stroke(); }
      } else {
        const r = apt.type === 0 ? 4.5 : apt.type === 1 ? 3.5 : 2.6;
        g.fillStyle = col; g.strokeStyle = 'rgba(7,10,14,0.8)'; g.lineWidth = 1; g.beginPath(); g.arc(p.x, p.y, r, 0, 6.2832); g.fill(); g.stroke();
      }
      label(apt.ident, p.x + (runways ? Math.min(30, long / 2 + 4) : 7), p.y - (runways ? 8 : 0), apt === aptArr || (aptArr && apt.ident === aptArr.ident) ? C.arr : C.txt, apt === aptArr);
      this.hits.push({ apt, x: p.x, y: p.y });
    }

    this._navaids(g, s, P, rng, W, H, label);

    // route: past legs dim, the active leg and the rest magenta, the active waypoint ringed and named
    const route = (s.route || []).filter((w) => w && finite(w.lat) && finite(w.lon));
    if (route.length) {
      const act = Math.min(Math.max(0, s.activeIdx | 0), route.length - 1), pts = route.map((w) => P(w.lat, w.lon));
      g.lineWidth = 1.8; g.lineCap = 'round';
      const seg = (a, b, col) => { const c = clipSeg(a.x, a.y, b.x, b.y, -10, -10, W + 10, H + 10); if (!c) return; g.strokeStyle = col; g.beginPath(); g.moveTo(c[0], c[1]); g.lineTo(c[2], c[3]); g.stroke(); };
      for (let i = 1; i < pts.length; i++) seg(pts[i - 1], pts[i], i < act ? C.routeOld : i === act ? C.active : C.route);
      seg({ x: ox, y: oy }, pts[act], C.active);
      route.forEach((w, i) => {
        const p = pts[i]; if (p.x < -10 || p.x > W + 10 || p.y < -10 || p.y > H + 10) return;
        g.strokeStyle = g.fillStyle = i === act ? C.toWpt : i < act ? C.routeOld : C.route;
        g.lineWidth = i === act ? 2 : 1.4; g.beginPath(); g.moveTo(p.x, p.y - 5); g.lineTo(p.x + 5, p.y); g.lineTo(p.x, p.y + 5); g.lineTo(p.x - 5, p.y); g.closePath();
        if (i === act) g.fill(); else g.stroke();
        if (w.name) label(String(w.name).slice(0, 10), p.x + 8, p.y + 1, i === act ? C.toWpt : i < act ? C.routeOld : C.route, i === act);
      });
    }

    // traffic: dot with relative altitude in hundreds of feet
    for (const t of s.traffic || []) {
      if (!t || !finite(t.lat) || !finite(t.lon)) continue;
      const p = P(t.lat, t.lon); if (p.x < 4 || p.x > W - 4 || p.y < 4 || p.y > H - 4) continue;
      g.fillStyle = C.traffic; g.beginPath(); g.moveTo(p.x, p.y - 4); g.lineTo(p.x + 3, p.y + 3); g.lineTo(p.x - 3, p.y + 3); g.closePath(); g.fill();
      if (finite(t.alt) && finite(s.altFt)) { const d = Math.round((t.alt - s.altFt) / 100); label(`${d >= 0 ? '+' : '-'}${String(Math.abs(d)).padStart(2, '0')}`, p.x + 6, p.y, C.traffic); }
    }

    // track line and own symbol (symbol points along heading; track line along the ground track)
    const tk = finite(s.trackDeg) && (s.gsKt || 0) >= 20 ? s.trackDeg : hdg, ta = (tk - rot) * D2R, tc = clipSeg(ox, oy, ox + Math.sin(ta) * R, oy - Math.cos(ta) * R, 0, 0, W, H);
    if (tc) { g.strokeStyle = C.trk; g.lineWidth = 1; g.setLineDash([4, 4]); g.beginPath(); g.moveTo(tc[0], tc[1]); g.lineTo(tc[2], tc[3]); g.stroke(); g.setLineDash([]); }
    g.save(); g.translate(ox, oy); g.rotate((hdg - rot) * D2R);
    g.fillStyle = C.own; g.strokeStyle = 'rgba(7,10,14,0.9)'; g.lineWidth = 1;
    g.beginPath(); g.moveTo(0, -9); g.lineTo(6, 7); g.lineTo(0, 3.5); g.lineTo(-6, 7); g.closePath(); g.fill(); g.stroke(); g.restore();
    // selected heading bug on the compass ring
    if (finite(s.selHdg)) { const a = (s.selHdg - rot) * D2R; g.save(); g.translate(ox + Math.sin(a) * R, oy - Math.cos(a) * R); g.rotate(a); g.strokeStyle = C.bug; g.lineWidth = 2; g.strokeRect(-6, -2, 12, 6); g.restore(); }
    // range-to-altitude arc (Boeing green arc): where the selected altitude is reached at the present vertical speed and ground speed
    if (finite(s.selAltFt) && finite(s.vsFpm) && Math.abs(s.vsFpm) > 300 && (s.gsKt || 0) > 40) {
      const t = (s.selAltFt - s.altFt) / s.vsFpm; // minutes
      const dNm = t > 0 ? t / 60 * s.gsKt : -1;
      if (dNm > 0.3 && dNm < rng * 1.2) { const a = (tk - rot) * D2R - Math.PI / 2; g.strokeStyle = C.arc; g.lineWidth = 1.8; g.beginPath(); g.arc(ox, oy, dNm * ppn, a - 0.3, a + 0.3); g.stroke(); }
    }
    this._ilsBox(g, s, W, H, metric);
    this._airData(g, s, W, H, rot);
  }
  // radio navaids by range, as an ND / MFD draws them: VORs to 160 NM, NDBs and DMEs to 40 NM; identifier, and the frequency at short range
  _navaids(g, s, P, rng, W, H, label) {
    // named GPS waypoints (EFIS WPT): enroute fixes to 40 NM range; terminal (approach / SID / STAR) fixes and VFR "VP" points to 10 NM.
    // Like an ND, a fix is only drawn where its name fits, and at most 40 of them, nearest first.
    if (this.showWpt && this.fixes && this.fixes.ready && rng <= 40) {
      const f = this._fix, mv = f ? distNm(f.c, s) : 1e9;
      if (!f || mv > rng * 0.1 || f.r !== rng) this._fix = { c: { lat: s.lat, lon: s.lon }, r: rng, items: this.fixes.near(s.lat, s.lon, rng * 1.4).filter(({ n }) => rng <= 10 || (n.type === 'E' && !n.ident.startsWith('VP'))) };
      const onRoute = new Set((s.route || []).map((w) => w && w.name));
      let drawn = 0;
      for (const { n } of this._fix.items) {
        if (drawn >= 40) break;
        if (onRoute.has(n.ident)) continue; // the flight plan draws its own fixes
        const p = P(n.lat, n.lon); if (p.x < 8 || p.x > W - 8 || p.y < 8 || p.y > H - 8) continue;
        if (!label(n.ident, p.x + 7, p.y + 7, C.fix)) continue;
        drawn++;
        if (this.skin === 'garmin') { g.strokeStyle = C.fix; g.lineWidth = 1.2; g.beginPath(); g.moveTo(p.x, p.y - 4); g.lineTo(p.x + 4, p.y + 3); g.lineTo(p.x - 4, p.y + 3); g.closePath(); g.stroke(); }
        else drawFix(g, p.x, p.y, C.fix);
      }
    }
    if (!this.navaids || !this.navaids.ready || rng > 160) return;
    const sel = this._nav, move = sel ? distNm(sel.c, s) : 1e9;
    if (!sel || move > rng * 0.1 || sel.r !== rng) this._nav = { c: { lat: s.lat, lon: s.lon }, r: rng, items: this.navaids.near(s.lat, s.lon, rng * 1.5).slice(0, 120) };
    for (const { n } of this._nav.items) {
      const ndb = n.type === 'N' || n.type === 'B', dme = n.type === 'M';
      if ((ndb || dme) && rng > 40) continue;
      const p = P(n.lat, n.lon); if (p.x < 6 || p.x > W - 6 || p.y < 6 || p.y > H - 6) continue;
      drawNavaid(g, n.type, p.x, p.y, ndb ? C.ndb : C.vor);
      if (label(n.ident, p.x + 8, p.y - 6, ndb ? C.ndb : C.vor) && rng <= 20 && n.freq) label(n.freq, p.x + 8, p.y + 6, ndb ? C.ndb : C.vor);
    }
  }
  // true airspeed and the wind (from, kt) with an arrow, lower left as on an ND
  _airData(g, s, W, H, rot) {
    g.font = `10px ${MONO}`; g.textAlign = 'left'; g.textBaseline = 'middle'; g.fillStyle = C.card;
    if (finite(s.tasKt)) g.fillText(`TAS ${Math.round(s.tasKt)}`, 6, 10);
    if (finite(s.windDir) && finite(s.windKt)) { // under the speeds, as on the Boeing ND; the arrow points where the wind blows, in map orientation
      const y = 24;
      g.fillText(s.windKt < 1 ? 'CALM' : `${pad3(s.windDir)}°/${Math.round(s.windKt)}`, 6, y);
      if (s.windKt >= 1) { g.save(); g.translate(14, y + 20); g.rotate((s.windDir + 180 - rot) * D2R); g.strokeStyle = C.card; g.lineWidth = 1.5; g.beginPath(); g.moveTo(0, -9); g.lineTo(0, 9); g.moveTo(-4, 4); g.lineTo(0, 9); g.lineTo(4, 4); g.stroke(); g.restore(); }
    }
  }
  // ILS (or the active waypoint) data box in the upper corner, and the localizer / glideslope deviation scales along the edges (Boeing ND APP mode)
  _ilsBox(g, s, W, H, metric) {
    const ils = s.ils;
    g.font = `10px ${MONO}`; g.textAlign = 'right'; g.textBaseline = 'top';
    if (ils && ils.ident && finite(ils.crs)) {
      g.fillStyle = C.ls; g.fillText(`${ils.ident} ${ils.freq || ''}`.trim(), W - 6, 6);
      g.fillStyle = C.card; g.fillText(`CRS ${pad3(ils.crs)}`, W - 6, 19);
      if (finite(ils.dme)) g.fillText(`DME ${ils.dme.toFixed(1)}`, W - 6, 32);
    } else if (s.wpt && s.wpt.name) {
      g.fillStyle = C.toWpt; g.fillText(String(s.wpt.name).slice(0, 10), W - 6, 6);
      g.fillStyle = C.card; if (finite(s.wpt.distNm)) g.fillText(fmtDist(s.wpt.distNm, metric), W - 6, 19);
      if (finite(s.wpt.eteS)) g.fillText(`ETE ${Math.floor(s.wpt.eteS / 60)}:${String(Math.round(s.wpt.eteS % 60)).padStart(2, '0')}`, W - 6, 32);
    }
    g.textBaseline = 'middle';
    if (!ils || !ils.valid) return;
    const cx = W / 2, y = H - 44, half = Math.min(60, W * 0.2), gx = W - 14, cy = H * 0.45, gh = Math.min(50, H * 0.18);
    g.strokeStyle = C.card; g.lineWidth = 1.2;
    for (const k of [-2, -1, 1, 2]) { g.beginPath(); g.arc(cx + k / 2 * half, y, 2.6, 0, 6.2832); g.stroke(); }
    const lx = cx + Math.max(-1.05, Math.min(1.05, (ils.loc || 0) / 2.5)) * half;
    g.fillStyle = C.ls; g.beginPath(); g.moveTo(lx, y - 6); g.lineTo(lx + 4, y); g.lineTo(lx, y + 6); g.lineTo(lx - 4, y); g.closePath(); g.fill();
    if (ils.gsValid !== false) {
      for (const k of [-2, -1, 1, 2]) { g.beginPath(); g.arc(gx, cy + k / 2 * gh, 2.6, 0, 6.2832); g.stroke(); }
      const gy = cy + Math.max(-1.05, Math.min(1.05, (ils.gs || 0) / 0.7)) * gh;
      g.beginPath(); g.moveTo(gx, gy - 6); g.lineTo(gx + 4, gy); g.lineTo(gx, gy + 6); g.lineTo(gx - 4, gy); g.closePath(); g.fill();
    }
  }

  _head(info) {
    if (this.hGs.textContent !== info.gs) this.hGs.textContent = info.gs;
    if (this.hTrk.textContent !== info.trk) this.hTrk.textContent = info.trk;
    if (this.hTgt.textContent !== info.tgt) { this.hTgt.textContent = info.tgt; this.hTgt.dataset && (this.hTgt.dataset.kind = info.kind); }
    this._syncUi();
  }

  _rings(g, ox, oy, R, rot, rng, metric) {
    const arc = this.headingUp, span = arc ? Math.min(75, Math.asin(Math.min(1, (this.w / 2 - 4) / R)) / D2R) : 180;
    const lab = (nm) => fmtDist(nm, metric).replace(/\.0 /, ' ');
    g.lineWidth = 1; g.strokeStyle = C.ring; g.fillStyle = C.ringTxt; g.textAlign = 'left';
    // range arcs: the outer compass arc solid, half range dashed
    const a0 = -Math.PI / 2 - span * D2R, a1 = -Math.PI / 2 + span * D2R;
    g.beginPath(); g.arc(ox, oy, R, arc ? a0 : 0, arc ? a1 : 6.2832); g.stroke();
    g.setLineDash([3, 4]); g.beginPath(); g.arc(ox, oy, R * 0.5, arc ? a0 : 0, arc ? a1 : 6.2832); g.stroke(); g.setLineDash([]);
    g.fillText(lab(rng / 2), ox - R * 0.5 * Math.sin(span * 0.7 * D2R) - 4, oy - R * 0.5 * Math.cos(span * 0.7 * D2R));
    // compass card: 5 deg ticks, numbers every 10 deg in the arc (tens of degrees, as on the ND), every 30 deg on the rose
    g.strokeStyle = C.card; g.fillStyle = C.card;
    for (let d = 0; d < 360; d += 5) {
      const rel = ((d - rot + 540) % 360) - 180; if (arc && Math.abs(rel) > span) continue;
      const a = (d - rot) * D2R, sn = Math.sin(a), cs = Math.cos(a), len = d % 10 === 0 ? 8 : 4;
      g.beginPath(); g.moveTo(ox + sn * R, oy - cs * R); g.lineTo(ox + sn * (R + (arc ? len : -len)), oy - cs * (R + (arc ? len : -len))); g.stroke();
      const every = arc ? 10 : 30;
      if (d % every === 0) { const t = arc ? String(d / 10) : d % 90 === 0 ? 'N E S W'.split(' ')[d / 90] : String(d / 10), rr = arc ? R + 16 : R - 14; g.fillStyle = t === 'N' ? C.north : C.card; g.textAlign = 'center'; g.fillText(t, ox + sn * rr, oy - cs * rr); }
    }
    if (arc) { // heading readout and lubber line at the top of the arc
      g.textAlign = 'center'; g.fillStyle = '#000'; g.fillRect(ox - 21, oy - R - 44, 42, 15); g.strokeRect(ox - 21, oy - R - 44, 42, 15);
      g.fillStyle = C.card; g.fillText(pad3(rot), ox, oy - R - 36); g.beginPath(); g.moveTo(ox, oy - R - 28); g.lineTo(ox, oy - R + 6); g.stroke();
    }
    g.textAlign = 'left';
  }

  _approach(g, P, e, rwy, s, ppn, label) {
    const back = (e.hdg + 180) % 360, thr = e.start, far = offset(thr.lat, thr.lon, back, APPROACH_NM), live = !!(s.ils && s.ils.valid);
    const t = P(thr.lat, thr.lon), f = P(far.lat, far.lon);
    const edge = (da) => { const o = offset(thr.lat, thr.lon, back + da, APPROACH_NM / Math.cos(5 * D2R)); return P(o.lat, o.lon); }, l = edge(5), r = edge(-5);
    g.fillStyle = 'rgba(95,212,154,0.09)'; g.beginPath(); g.moveTo(t.x, t.y); g.lineTo(l.x, l.y); g.lineTo(r.x, r.y); g.closePath(); g.fill();
    g.strokeStyle = live ? C.ls : C.arr; g.lineWidth = live ? 1.8 : 1.2; g.setLineDash(live ? [] : [6, 4]); g.beginPath(); g.moveTo(t.x, t.y); g.lineTo(f.x, f.y); g.stroke(); g.setLineDash([]);
    // final approach fix where a 3,000 ft intercept meets the 3 degree glideslope (about 9.4 NM): a Maltese-cross style fix with its name
    const fafLL = offset(thr.lat, thr.lon, back, FAF_NM), faf = P(fafLL.lat, fafLL.lon);
    g.save(); g.strokeStyle = live ? C.ls : C.arr; g.lineWidth = 1.4; g.beginPath(); g.arc(faf.x, faf.y, 4, 0, 6.2832); g.moveTo(faf.x - 7, faf.y); g.lineTo(faf.x + 7, faf.y); g.moveTo(faf.x, faf.y - 7); g.lineTo(faf.x, faf.y + 7); g.stroke(); g.restore();
    label(`FF${e.ident}`, faf.x + 8, faf.y + 8, live ? C.ls : C.arr, true); // database-style approach fix names
    const cfLL = offset(thr.lat, thr.lon, back, APPROACH_NM), cf = P(cfLL.lat, cfLL.lon);
    drawFix(g, cf.x, cf.y, C.fix); label(`CF${e.ident}`, cf.x + 8, cf.y + 8, C.fix, true);
    const ux = (f.x - t.x) / (APPROACH_NM * ppn || 1), uy = (f.y - t.y) / (APPROACH_NM * ppn || 1);
    g.lineWidth = 1; g.beginPath();
    for (let n = 2; n <= APPROACH_NM; n += 2) { const cx = t.x + ux * n * ppn, cy = t.y + uy * n * ppn; g.moveTo(cx - uy * 4, cy + ux * 4); g.lineTo(cx + uy * 4, cy - ux * 4); }
    g.stroke();
    const a = P(rwy.a.lat, rwy.a.lon), b = P(rwy.b.lat, rwy.b.lon);
    g.lineWidth = Math.min(5, Math.max(2.5, (rwy.width / 1852) * ppn)); g.lineCap = 'butt'; g.beginPath(); g.moveTo(a.x, a.y); g.lineTo(b.x, b.y); g.stroke();
    label(`${e.ident}${live && s.ils.ident ? ' ' + s.ils.ident : ''}`, f.x + 6, f.y, C.arr, true);
  }
}
