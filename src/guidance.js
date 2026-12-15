// ILS / GPS guidance display: one renderer for the HUD cue, the docked panel and the pop-out window, in Boeing, Airbus or Garmin style.
// Pure canvas drawing from a plain snapshot (structured-clone safe, so it can cross a BroadcastChannel). Conventions:
// loc (deg) > 0 = the localizer is to the right (fly right); gs (deg) > 0 = the aircraft is above the glideslope (the pointer sits low).
export const SKINS = ['boeing', 'airbus', 'garmin'];
export const LOC_FULL = 2.5, GS_FULL = 0.7; // 2 dots each side: about 2.5 deg of localizer, 0.7 deg of glideslope
const MONO = '"Geist Mono", ui-monospace, Menlo, Consolas, monospace';
const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
const wrap180 = (a) => ((a + 540) % 360) - 180;
const pad3 = (n) => String(((Math.round(n) % 360) + 360) % 360 || 360).padStart(3, '0');
const finite = Number.isFinite;

export const PALETTE = {
  boeing: { sky: '#1f7fd6', ground: '#8a5a24', white: '#f4f6f8', active: '#3ee26b', armed: '#f4f6f8', target: '#e05ad8', ls: '#e05ad8', fd: '#e05ad8', plane: '#111', planeEdge: '#f4f6f8', amber: '#f2b52a', cyan: '#55d8f2', locTxt: '#e05ad8', bg: '#060708' },
  airbus: { sky: '#2a86d8', ground: '#7c5220', white: '#f4f6f8', active: '#3ee26b', armed: '#3fd3f0', target: '#e05ad8', ls: '#e05ad8', fd: '#3ee26b', plane: '#f2d31c', planeEdge: '#111', amber: '#f2a31e', cyan: '#3fd3f0', locTxt: '#e05ad8', bg: '#050608' },
  garmin: { sky: '#2a74d2', ground: '#7a4b20', white: '#f4f6f8', active: '#3ee26b', armed: '#f4f6f8', target: '#3fd3f0', ls: '#3ee26b', fd: '#e05ad8', plane: '#f2d31c', planeEdge: '#111', amber: '#f2c21e', cyan: '#3fd3f0', locTxt: '#3ee26b', bg: '#06080a' },
};
export const skinOf = (s) => (SKINS.includes(s) ? s : 'boeing');

// ---- data helpers (pure, tested) ----
// GPS CDI full scale by flight phase (Garmin: ENR 2 NM, TERM 1 NM, APR 0.3 NM)
export const cdiScaleNm = (phase) => (phase === 'APR' ? 0.3 : phase === 'TERM' ? 1 : 2);
export function navPhase(distToArrNm) { return !finite(distToArrNm) ? 'ENR' : distToArrNm < 2 ? 'APR' : distToArrNm < 30 ? 'TERM' : 'ENR'; }
// Boeing expanded localizer: once LOC is engaged and within half a dot the scale doubles
export const expandedLoc = (snap) => skinOf(snap.skin) === 'boeing' && !!snap.ils?.valid && !!snap.ap?.locCap && Math.abs(snap.ils.loc) < LOC_FULL / 4;
// marker beacons by distance to the threshold (NM): outer about 4-7 NM, middle about 0.5-0.6 NM
export function markerAt(dNm) { if (!finite(dNm)) return ''; if (dNm > 4.4 && dNm < 4.9) return 'OM'; if (dNm > 0.48 && dNm < 0.62) return 'MM'; return ''; }

// FMA columns for the skin. ap: { on, ap1, ap2, athr, thr, lat, vert, appr, locCap, gsCap, nav, alt, vs, flch, tgtAlt, alt (ft), vsTgt, spdTgt, machMode }
export function fmaCells(snap) {
  const a = snap.ap || {}, skin = skinOf(snap.skin), altCap = a.vert === 'ALT' && finite(a.tgtAlt) && Math.abs((snap.alt ?? 0) - a.tgtAlt) > 50;
  const climbing = finite(a.tgtAlt) && a.tgtAlt > (snap.alt ?? 0);
  const vsTxt = (v) => `${v >= 0 ? '+' : ''}${Math.round((v || 0) / 100) * 100}`;
  const latArmed = a.appr && !a.locCap ? 'LOC' : '', vertArmed = a.appr && !a.gsCap ? 'G/S' : (a.vert === 'V/S' || a.vert === 'FLCH') ? 'ALT' : '';
  if (skin === 'airbus') {
    const thr = !a.athr ? '' : a.thr === 'THR CLB' ? 'THR CLB' : a.thr === 'THR IDLE' ? 'THR IDLE' : a.thr === 'TOGA' ? 'MAN TOGA' : a.thr === 'A.FLOOR' ? 'A.FLOOR' : a.thr === 'RETARD' ? 'IDLE' : a.thr === 'MACH' ? 'MACH' : 'SPEED';
    const vert = !a.on && !a.fd ? '' : a.gsCap ? 'G/S' : a.vert === 'FLCH' ? (climbing ? 'OP CLB' : 'OP DES') : a.vert === 'V/S' ? `V/S ${vsTxt(a.vsTgt)}` : a.vert === 'ALT' ? (altCap ? 'ALT*' : 'ALT') : a.vert || '';
    const lat = !a.on && !a.fd ? '' : a.locCap ? 'LOC' : a.lat === 'LNAV' ? 'NAV' : a.lat === 'HDG' ? 'HDG' : a.lat || '';
    return [
      { main: thr, sub: '' },
      { main: vert, sub: vertArmed === 'G/S' ? 'G/S' : vertArmed ? 'ALT' : '', subColor: 'armed' },
      { main: lat, sub: latArmed, subColor: 'armed' },
      { main: snap.ils?.valid && a.appr ? 'CAT 1' : '', sub: '', color: 'white' },
      { main: a.ap1 && a.ap2 ? 'AP1+2' : a.ap1 ? 'AP1' : a.ap2 ? 'AP2' : '', sub: `1 FD 2`, sub2: a.athr ? 'A/THR' : '', color: 'white', subColor: 'white' },
    ];
  }
  if (skin === 'garmin') {
    const lat = a.locCap ? 'LOC' : a.lat === 'LNAV' ? 'GPS' : a.lat === 'HDG' ? 'HDG' : a.lat === 'WLV' ? 'ROL' : a.lat || '';
    const vert = a.gsCap ? 'GS' : a.vert === 'FLCH' ? `FLC ${Math.round(a.spdTgt || 0)}KT` : a.vert === 'V/S' ? `VS ${vsTxt(a.vsTgt)}FPM` : a.vert === 'ALT' ? (altCap ? 'ALTS' : 'ALT') : a.vert === 'PITCH' ? 'PIT' : a.vert || '';
    return [
      { main: a.athr ? `AT ${a.thr === 'MACH' ? 'MACH' : 'SPD'}` : '', sub: '' },
      { main: lat, sub: latArmed, subColor: 'armed' },
      { main: a.on ? 'AP' : '', sub: a.on ? 'YD' : '', color: 'active', subColor: 'active' },
      { main: vert, sub: vertArmed === 'G/S' ? 'GS' : vertArmed ? 'ALTS' : '', subColor: 'armed' },
    ];
  }
  // Boeing (737NG / 777 style): A/T | roll | pitch, armed modes in white below, CMD / FD status in the middle
  const thr = !a.athr ? '' : a.thr === 'THR CLB' || a.thr === 'TOGA' ? 'N1' : a.thr === 'THR IDLE' ? 'RETARD' : a.thr === 'RETARD' ? 'RETARD' : 'MCP SPD';
  const roll = !a.on && !a.fd ? '' : a.locCap ? 'VOR/LOC' : a.lat === 'LNAV' ? 'LNAV' : a.lat === 'HDG' ? 'HDG SEL' : a.lat || '';
  const pitch = !a.on && !a.fd ? '' : a.gsCap ? 'G/S' : a.vert === 'FLCH' ? 'MCP SPD' : a.vert === 'V/S' ? 'V/S' : a.vert === 'ALT' ? (altCap ? 'ALT ACQ' : 'ALT HOLD') : a.vert || '';
  return [
    { main: thr, sub: a.athr ? '' : '' },
    { main: roll, sub: latArmed ? 'VOR/LOC' : '', subColor: 'armed' },
    { main: pitch, sub: vertArmed === 'G/S' ? 'G/S' : '', subColor: 'armed' },
    { main: a.ap1 && a.ap2 ? 'LAND 3' : a.on ? 'CMD' : a.fd ? 'FD' : '', sub: a.ap1 && a.ap2 ? '' : a.on && a.appr ? 'SINGLE CH' : '', color: 'active', subColor: 'amber' },
  ];
}
// a box around a mode for 10 s after it changes (Boeing and Airbus both do this). Stateful: keep `memo` between frames.
export function fmaBoxed(cells, memo, now) {
  return cells.map((c, i) => {
    const m = memo[i] || (memo[i] = { text: c.main, at: -1e9 });
    if (m.text !== c.main) { m.text = c.main; m.at = now; }
    return !!c.main && now - m.at < 10000;
  });
}

// ---- drawing ----
function txt(g, s, x, y, color, size, align = 'center', weight = 600) {
  g.font = `${weight} ${size}px ${MONO}`; g.textAlign = align; g.fillStyle = color; g.fillText(s, x, y);
}
function diamond(g, x, y, r, fill, stroke, hollow) {
  g.beginPath(); g.moveTo(x, y - r); g.lineTo(x + r * 0.62, y); g.lineTo(x, y + r); g.lineTo(x - r * 0.62, y); g.closePath();
  if (hollow) { g.strokeStyle = stroke; g.lineWidth = 1.6; g.stroke(); } else { g.fillStyle = fill; g.fill(); }
}
// LS scales. horizontal: the localizer scale centred at (cx, y) of half-length `half`; vertical: the glideslope scale at (x, cy).
// opts: { mono: colour for the HUD (no fill colours), gpsNm: show a GPS CDI scaled by phase instead of the localizer }
export function drawLocScale(g, snap, cx, y, half, opts = {}) {
  const P = PALETTE[skinOf(snap.skin)], ils = snap.ils || {}, dot = opts.mono || P.white;
  const expanded = expandedLoc(snap), gps = !ils.valid && snap.nav?.valid && finite(snap.nav.xtk);
  if (!ils.valid && !gps) return;
  g.save(); g.strokeStyle = dot; g.fillStyle = dot; g.lineWidth = 1.4;
  for (const k of [-2, -1, 1, 2]) {
    const x = cx + (k / 2) * half;
    if (expanded) g.strokeRect(x - 2.5, y - 4, 5, 8); else { g.beginPath(); g.arc(x, y, Math.max(2.4, half * 0.035), 0, 6.283); g.stroke(); }
  }
  g.beginPath(); g.moveTo(cx, y - 8); g.lineTo(cx, y + 8); g.stroke();
  const full = gps ? cdiScaleNm(snap.nav.phase) : LOC_FULL / (expanded ? 4 : 1);
  const dev = gps ? -snap.nav.xtk / full : ils.loc / full, pegged = Math.abs(dev) > 1;
  const col = opts.mono || (gps ? P.target : P.ls), x = cx + clamp(dev, -1.05, 1.05) * half;
  if (skinOf(snap.skin) === 'garmin' && !opts.mono) { g.fillStyle = col; g.fillRect(x - 2, y - 9, 4, 18); }
  else diamond(g, x, y, 8, col, col, pegged);
  g.restore();
}
export function drawGsScale(g, snap, x, cy, half, opts = {}) {
  const P = PALETTE[skinOf(snap.skin)], ils = snap.ils || {}, dot = opts.mono || P.white;
  if (!ils.valid || !ils.gsValid) return;
  g.save(); g.strokeStyle = dot; g.lineWidth = 1.4;
  for (const k of [-2, -1, 1, 2]) { g.beginPath(); g.arc(x, cy + (k / 2) * half, Math.max(2.4, half * 0.035), 0, 6.283); g.stroke(); }
  g.beginPath(); g.moveTo(x - 8, cy); g.lineTo(x + 8, cy); g.stroke();
  const dev = ils.gs / GS_FULL, col = opts.mono || P.ls, y = cy + clamp(dev, -1.05, 1.05) * half;
  diamond(g, x, y, 8, col, col, Math.abs(dev) > 1);
  if (skinOf(snap.skin) === 'garmin' && !opts.mono) txt(g, 'G', x, cy - half - 10, P.ls, 11);
  g.restore();
}

// Primary flight display with the ILS guidance: attitude, FD, tapes, LS scales, FMA, ILS block, RA / minimums, heading or HSI.
export function drawPfd(g, w, h, snap, memo = {}) {
  const skin = skinOf(snap.skin), P = PALETTE[skin], now = snap.t ?? 0;
  g.save(); g.fillStyle = P.bg; g.fillRect(0, 0, w, h); g.textBaseline = 'middle';
  const fmaH = Math.round(h * 0.1), u = Math.min(w / 560, h / 520); // u: scale unit
  const cx = w * 0.47, cy = fmaH + (h - fmaH) * 0.38, R = Math.min(w * 0.23, h * 0.27);
  const ppd = R / 22; // pixels per degree of pitch
  // attitude
  const pitch = snap.att?.pitch ?? 0, bank = snap.att?.bank ?? 0;
  g.save(); g.beginPath();
  if (skin === 'garmin') g.rect(0, fmaH, w, h - fmaH); else g.roundRect ? g.roundRect(cx - R * 1.05, cy - R * 1.15, R * 2.1, R * 2.3, R * 0.18) : g.rect(cx - R * 1.05, cy - R * 1.15, R * 2.1, R * 2.3);
  g.clip();
  g.translate(cx, cy); g.rotate(-bank * Math.PI / 180); g.translate(0, pitch * ppd);
  g.fillStyle = P.sky; g.fillRect(-w * 2, -h * 3, w * 4, h * 3); g.fillStyle = P.ground; g.fillRect(-w * 2, 0, w * 4, h * 3);
  g.strokeStyle = P.white; g.lineWidth = 1.5 * u; g.beginPath(); g.moveTo(-w * 2, 0); g.lineTo(w * 2, 0); g.stroke();
  for (let d = -30; d <= 30; d += 2.5) {
    if (!d) continue; const y = -d * ppd, major = d % 10 === 0, len = (major ? 0.36 : d % 5 === 0 ? 0.2 : 0.09) * R;
    g.beginPath(); g.moveTo(-len, y); g.lineTo(len, y); g.stroke();
    if (major) { txt(g, String(Math.abs(d)), -len - 14 * u, y, P.white, 11 * u); txt(g, String(Math.abs(d)), len + 14 * u, y, P.white, 11 * u); }
  }
  g.restore();
  // bank scale and pointer
  g.save(); g.translate(cx, cy); g.strokeStyle = P.white; g.fillStyle = P.white; g.lineWidth = 1.5 * u;
  const br = R * 0.98;
  for (const d of [-60, -45, -30, -20, -10, 10, 20, 30, 45, 60]) { const a = (d - 90) * Math.PI / 180, l = Math.abs(d) % 30 === 0 ? 12 : 7; g.beginPath(); g.moveTo(Math.cos(a) * br, Math.sin(a) * br); g.lineTo(Math.cos(a) * (br + l * u), Math.sin(a) * (br + l * u)); g.stroke(); }
  g.beginPath(); g.moveTo(0, -br); g.lineTo(-6 * u, -br - 10 * u); g.lineTo(6 * u, -br - 10 * u); g.closePath(); g.fill();
  g.rotate(-bank * Math.PI / 180); g.beginPath(); g.moveTo(0, -br + 2); g.lineTo(-7 * u, -br + 13 * u); g.lineTo(7 * u, -br + 13 * u); g.closePath(); g.fill();
  g.restore();
  // flight director: Boeing / Airbus cross bars, Garmin command bars
  const fd = snap.fd;
  if (fd && finite(fd.pitch) && finite(fd.roll)) {
    g.save(); g.translate(cx, cy); g.strokeStyle = P.fd; g.lineWidth = 3 * u;
    if (skin === 'garmin') {
      g.translate(0, -clamp(fd.pitch, -10, 10) * ppd); g.rotate(clamp(fd.roll, -30, 30) * Math.PI / 180); // command bars bank to the commanded attitude
      g.fillStyle = P.fd; g.beginPath(); g.moveTo(0, 0); g.lineTo(-R * 0.55, R * 0.2); g.lineTo(-R * 0.55, R * 0.1); g.closePath(); g.moveTo(0, 0); g.lineTo(R * 0.55, R * 0.2); g.lineTo(R * 0.55, R * 0.1); g.closePath(); g.fill();
    } else {
      const yy = -clamp(fd.pitch, -10, 10) * ppd, xx = clamp(fd.roll, -30, 30) / 30 * R * 0.5;
      g.beginPath(); g.moveTo(-R * 0.45, yy); g.lineTo(R * 0.45, yy); g.moveTo(xx, -R * 0.55); g.lineTo(xx, R * 0.55); g.stroke();
    }
    g.restore();
  }
  // aircraft symbol
  g.save(); g.translate(cx, cy); g.fillStyle = P.plane; g.strokeStyle = P.planeEdge; g.lineWidth = 1.5 * u;
  if (skin === 'garmin') { g.beginPath(); g.moveTo(0, 0); g.lineTo(-R * 0.5, R * 0.18); g.lineTo(-R * 0.22, R * 0.18); g.closePath(); g.moveTo(0, 0); g.lineTo(R * 0.5, R * 0.18); g.lineTo(R * 0.22, R * 0.18); g.closePath(); g.fill(); g.stroke(); }
  else { for (const s of [-1, 1]) { g.fillRect(s * R * 0.62 - (s > 0 ? 0 : R * 0.28), -3 * u, R * 0.28, 6 * u); g.strokeRect(s * R * 0.62 - (s > 0 ? 0 : R * 0.28), -3 * u, R * 0.28, 6 * u); } g.fillRect(-4 * u, -4 * u, 8 * u, 8 * u); g.strokeRect(-4 * u, -4 * u, 8 * u, 8 * u); }
  g.restore();
  // tapes
  const tapeH = R * 2.2, tapeW = 74 * u;
  drawTape(g, cx - R * 1.12 - tapeW - 10 * u, cy, tapeW, tapeH, snap.ias ?? 0, 10, 4.2 * u, finite(snap.ap?.spdTgt) && snap.ap.athr ? snap.ap.spdTgt : null, P, u, 'left', snap.mach > 0.4 ? `M${snap.mach.toFixed(3).slice(1)}` : '');
  const altX = cx + R * 1.12 + 34 * u;
  drawTape(g, altX, cy, tapeW + 10 * u, tapeH, snap.alt ?? 0, 100, 0.42 * u, finite(snap.ap?.tgtAlt) ? snap.ap.tgtAlt : null, P, u, 'right', '');
  drawVsi(g, altX + tapeW + 16 * u, cy, tapeH * 0.8, snap.vs ?? 0, P, u);
  // LS / CDI scales: localizer under the attitude, glideslope between attitude and altitude tape
  if (skin !== 'garmin') drawLocScale(g, snap, cx, cy + R * 1.27, R * 0.8); // the G1000 has its CDI in the HSI
  drawGsScale(g, snap, cx + R * 1.12 + 16 * u, cy, R * 0.8);
  // ILS identification block
  const ils = snap.ils || {};
  if (ils.ident) {
    const line1 = skin === 'airbus' ? `LS ${ils.ident}` : skin === 'garmin' ? `LOC1 ${ils.ident}` : `ILS ${ils.ident}`;
    const line2 = `${ils.freq ? ils.freq + ' ' : ''}${finite(ils.dme) ? `DME ${ils.dme.toFixed(1)}` : ''}`;
    // Boeing: over the upper left of the attitude display; Airbus: below the speed scale; Garmin: beside the HSI
    const lx = skin === 'airbus' ? 8 * u : skin === 'garmin' ? 8 * u : cx - R * 0.98, ly = skin === 'airbus' ? h - 52 * u : skin === 'garmin' ? h - R * 1.15 : cy - R * 1.02;
    txt(g, line1, lx, ly, ils.valid ? P.locTxt : P.white, 12 * u, 'left'); txt(g, line2, lx, ly + 15 * u, P.white, 11 * u, 'left', 500);
    if (finite(ils.crs) && skin !== 'boeing') txt(g, `CRS ${pad3(ils.crs)}`, lx, ly + 29 * u, P.locTxt, 11 * u, 'left', 500);
  } else if (snap.nav?.valid && snap.nav.wpt) {
    txt(g, `${skin === 'garmin' ? 'GPS ' + (snap.nav.phase || 'ENR') : 'FMC'} ${snap.nav.wpt}`, cx - R * 1.12 - tapeW - 6 * u, fmaH + 14 * u, P.target, 12 * u, 'left');
  }
  // marker beacon, radio altitude and minimums
  const mk = ils.marker;
  if (mk && Math.floor(now / 250) % 2) { const c = mk === 'OM' ? P.cyan : P.amber; g.strokeStyle = c; g.lineWidth = 2; g.strokeRect(cx + R * 0.62, cy - R * 0.95, 34 * u, 18 * u); txt(g, mk, cx + R * 0.62 + 17 * u, cy - R * 0.95 + 9 * u, c, 12 * u); }
  if (finite(snap.ra) && snap.ra < 2500) {
    const atMins = finite(snap.mins) && snap.ra <= snap.mins && (snap.vs ?? 0) < 0;
    txt(g, String(snap.ra < 10 ? Math.round(snap.ra) : snap.ra < 50 ? Math.round(snap.ra / 5) * 5 : Math.round(snap.ra / 10) * 10), cx, cy + R * 0.78, atMins ? P.amber : P.white, 16 * u);
    if (finite(snap.mins)) txt(g, skin === 'airbus' ? `DH ${snap.mins}` : skin === 'garmin' ? `RA MIN ${snap.mins}` : `RADIO ${snap.mins}`, cx + R * 0.95, fmaH + 14 * u, P.active, 11 * u, 'right', 500);
    if (atMins) txt(g, 'MINIMUMS', cx, cy - R * 0.42, P.amber, 16 * u, 'center', 700);
  }
  // heading: Garmin HSI, Boeing / Airbus heading scale
  if (skin === 'garmin') { const hr = Math.max(30 * u, Math.min(R * 0.7, (h - cy - R * 1.05) / 2.1)); drawHsi(g, cx, h - hr - 6 * u, hr, snap, P, u); }
  else drawHeadingScale(g, cx, cy + R * 1.52, R * 1.05, snap, P, u);
  drawFma(g, w, fmaH, snap, memo, P, u);
  if (snap.atc) txt(g, `ATC ${snap.atc}`, w - 8 * u, h - 10 * u, P.cyan, 11 * u, 'right', 500);
  if (snap.stale) { g.fillStyle = 'rgba(0,0,0,.65)'; g.fillRect(0, 0, w, h); txt(g, 'NO DATA', w / 2, h / 2, P.amber, 22 * u, 'center', 700); }
  g.restore();
}
function drawTape(g, x, cy, w, h, v, step, pxPer, bug, P, u, side, foot) {
  g.save(); g.fillStyle = 'rgba(40,44,52,.85)'; g.fillRect(x, cy - h / 2, w, h);
  g.beginPath(); g.rect(x, cy - h / 2, w, h); g.clip(); g.strokeStyle = P.white; g.lineWidth = 1.3 * u;
  const base = Math.round(v / step) * step;
  for (let i = -12; i <= 12; i++) {
    const t = base + i * step, y = cy - (t - v) * pxPer; if (t < 0) continue;
    const major = side === 'left' ? t % 20 === 0 : t % 500 === 0, ex = side === 'left' ? x + w : x;
    g.beginPath(); g.moveTo(ex, y); g.lineTo(ex + (side === 'left' ? -1 : 1) * (major ? 12 : 7) * u, y); g.stroke();
    if (major) txt(g, String(side === 'left' ? t : t), side === 'left' ? x + w - 16 * u : x + 15 * u, y, P.white, 12 * u, side === 'left' ? 'right' : 'left', 500);
  }
  if (finite(bug)) { const y = clamp(cy - (bug - v) * pxPer, cy - h / 2 + 4, cy + h / 2 - 4), ex = side === 'left' ? x + w : x, s = side === 'left' ? -1 : 1; g.fillStyle = P.target; g.beginPath(); g.moveTo(ex, y); g.lineTo(ex + s * 9 * u, y - 6 * u); g.lineTo(ex + s * 9 * u, y + 6 * u); g.closePath(); g.fill(); }
  g.restore();
  // current value window
  g.save(); g.fillStyle = '#000'; g.strokeStyle = P.white; g.lineWidth = 1.5 * u; const bw = w + 6 * u, bx = side === 'left' ? x - 3 * u : x - 3 * u;
  g.fillRect(bx, cy - 14 * u, bw, 28 * u); g.strokeRect(bx, cy - 14 * u, bw, 28 * u);
  txt(g, side === 'left' ? String(Math.round(v)) : String(Math.round(v / 20) * 20), bx + bw / 2, cy, P.white, 16 * u, 'center', 700);
  if (finite(bug)) txt(g, side === 'left' ? String(Math.round(bug)) : String(Math.round(bug)), bx + bw / 2, cy - h / 2 - 12 * u, P.target, 13 * u);
  if (foot) txt(g, foot, bx + bw / 2, cy + h / 2 + 12 * u, P.white, 12 * u);
  g.restore();
}
function drawVsi(g, x, cy, h, vs, P, u) {
  g.save(); g.fillStyle = 'rgba(40,44,52,.85)'; g.fillRect(x, cy - h / 2, 22 * u, h);
  const yOf = (f) => cy - Math.sign(f) * (1 - Math.exp(-Math.abs(f) / 1800)) * h / 2;
  g.strokeStyle = P.white; g.lineWidth = 1.2 * u;
  for (const f of [-6000, -2000, -1000, -500, 0, 500, 1000, 2000, 6000]) { const y = yOf(f); g.beginPath(); g.moveTo(x, y); g.lineTo(x + (f % 1000 === 0 ? 8 : 5) * u, y); g.stroke(); }
  g.strokeStyle = P.white; g.lineWidth = 2.5 * u; g.beginPath(); g.moveTo(x + 22 * u, cy); g.lineTo(x + 2 * u, yOf(vs)); g.stroke();
  if (Math.abs(vs) >= 400) txt(g, String(Math.round(Math.abs(vs) / 50) * 50), x + 11 * u, vs > 0 ? cy - h / 2 - 10 * u : cy + h / 2 + 10 * u, P.white, 11 * u);
  g.restore();
}
function drawHeadingScale(g, cx, y, half, snap, P, u) {
  const hdg = snap.att?.hdg ?? 0, ppdg = half / 30;
  g.save(); g.fillStyle = 'rgba(40,44,52,.85)'; g.fillRect(cx - half, y, half * 2, 30 * u); g.beginPath(); g.rect(cx - half, y, half * 2, 30 * u); g.clip();
  g.strokeStyle = P.white; g.lineWidth = 1.2 * u;
  for (let d = Math.floor((hdg - 35) / 5) * 5; d <= hdg + 35; d += 5) {
    const x = cx + wrap180(d - hdg) * ppdg; g.beginPath(); g.moveTo(x, y); g.lineTo(x, y + (d % 10 === 0 ? 9 : 5) * u); g.stroke();
    if (d % 10 === 0) txt(g, String(((d % 360) + 360) % 360 / 10 | 0).padStart(2, '0'), x, y + 19 * u, P.white, 11 * u, 'center', 500);
  }
  const sel = snap.ap?.selHdg;
  if (finite(sel)) { const x = cx + clamp(wrap180(sel - hdg), -32, 32) * ppdg; g.strokeStyle = P.target; g.lineWidth = 2 * u; g.strokeRect(x - 5 * u, y, 10 * u, 6 * u); }
  if (snap.ils?.valid && finite(snap.ils.crs)) { const x = cx + clamp(wrap180(snap.ils.crs - hdg), -32, 32) * ppdg; g.strokeStyle = P.ls; g.lineWidth = 2 * u; g.beginPath(); g.moveTo(x, y); g.lineTo(x, y + 28 * u); g.stroke(); }
  g.restore();
  g.fillStyle = '#000'; g.strokeStyle = P.white; g.lineWidth = 1.5 * u; g.fillRect(cx - 20 * u, y - 16 * u, 40 * u, 16 * u); g.strokeRect(cx - 20 * u, y - 16 * u, 40 * u, 16 * u);
  txt(g, pad3(hdg), cx, y - 8 * u, P.white, 12 * u, 'center', 700);
}
// Garmin HSI: rotating card, course needle with CDI (green LOC, magenta GPS), heading bug, TO/FROM
export function drawHsi(g, cx, cy, r, snap, P = PALETTE.garmin, u = 1) {
  const hdg = snap.att?.hdg ?? 0, ils = snap.ils || {}, nav = snap.nav || {};
  const src = ils.valid ? 'LOC1' : nav.valid ? 'GPS' : '', crs = ils.valid ? ils.crs : nav.dtk, col = ils.valid ? P.ls : P.target;
  g.save(); g.translate(cx, cy); g.fillStyle = 'rgba(20,24,30,.9)'; g.beginPath(); g.arc(0, 0, r, 0, 6.283); g.fill();
  g.strokeStyle = P.white; g.lineWidth = 1.2 * u;
  for (let d = 0; d < 360; d += 5) { const a = (d - hdg) * Math.PI / 180, l = d % 10 === 0 ? 10 : 5; g.beginPath(); g.moveTo(Math.sin(a) * r, -Math.cos(a) * r); g.lineTo(Math.sin(a) * (r - l * u), -Math.cos(a) * (r - l * u)); g.stroke();
    if (d % 30 === 0) txt(g, d === 0 ? 'N' : d === 90 ? 'E' : d === 180 ? 'S' : d === 270 ? 'W' : String(d / 10), Math.sin(a) * (r - 22 * u), -Math.cos(a) * (r - 22 * u), P.white, 11 * u); }
  if (finite(snap.ap?.selHdg)) { g.save(); g.rotate((snap.ap.selHdg - hdg) * Math.PI / 180); g.fillStyle = P.cyan; g.fillRect(-6 * u, -r, 12 * u, 6 * u); g.restore(); }
  if (finite(crs)) {
    g.save(); g.rotate((crs - hdg) * Math.PI / 180); g.strokeStyle = col; g.fillStyle = col; g.lineWidth = 3 * u;
    g.beginPath(); g.moveTo(0, -r + 14 * u); g.lineTo(0, -r * 0.45); g.moveTo(0, r * 0.45); g.lineTo(0, r - 14 * u); g.stroke();
    g.beginPath(); g.moveTo(0, -r + 6 * u); g.lineTo(-6 * u, -r + 18 * u); g.lineTo(6 * u, -r + 18 * u); g.closePath(); g.fill();
    g.strokeStyle = P.white; g.lineWidth = 1.2 * u; for (const k of [-2, -1, 1, 2]) { g.beginPath(); g.arc(k * r * 0.2, 0, 3 * u, 0, 6.283); g.stroke(); }
    const dev = ils.valid ? ils.loc / LOC_FULL : finite(nav.xtk) ? -nav.xtk / cdiScaleNm(nav.phase) : 0;
    g.strokeStyle = col; g.lineWidth = 3 * u; g.beginPath(); g.moveTo(clamp(dev, -1.1, 1.1) * r * 0.4, -r * 0.42); g.lineTo(clamp(dev, -1.1, 1.1) * r * 0.4, r * 0.42); g.stroke();
    g.fillStyle = P.white; g.beginPath(); g.moveTo(r * 0.24, -r * 0.18); g.lineTo(r * 0.3, -r * 0.08); g.lineTo(r * 0.18, -r * 0.08); g.closePath(); g.fill(); // TO flag
    g.restore();
  }
  g.fillStyle = P.white; g.beginPath(); g.moveTo(0, -9 * u); g.lineTo(5 * u, 7 * u); g.lineTo(0, 3 * u); g.lineTo(-5 * u, 7 * u); g.closePath(); g.fill();
  txt(g, src, -r * 0.42, -r * 0.62, col, 11 * u, 'center', 700);
  g.restore();
  txt(g, pad3(hdg), cx, cy - r - 10 * u, P.white, 12 * u, 'center', 700);
  if (finite(crs)) txt(g, `CRS ${pad3(crs)}`, cx - r - 4 * u, cy - r + 6 * u, col, 11 * u, 'right', 500);
  if (nav.valid && !ils.valid && nav.wpt) txt(g, `${nav.wpt} ${finite(nav.dis) ? nav.dis.toFixed(1) + 'NM' : ''}`, cx + r + 4 * u, cy - r + 6 * u, P.target, 11 * u, 'left', 500);
}
function drawFma(g, w, h, snap, memo, P, u) {
  const cells = fmaCells(snap), boxed = fmaBoxed(cells, memo, snap.t ?? 0), n = cells.length, cw = w / n;
  g.save(); g.fillStyle = '#000'; g.fillRect(0, 0, w, h); g.strokeStyle = 'rgba(255,255,255,.35)'; g.lineWidth = 1;
  for (let i = 1; i < n; i++) { g.beginPath(); g.moveTo(i * cw, 3); g.lineTo(i * cw, h - 3); g.stroke(); }
  const color = (k) => (k === 'armed' ? P.armed : k === 'white' ? P.white : k === 'amber' ? P.amber : P.active);
  cells.forEach((c, i) => {
    const x = i * cw + cw / 2, size = Math.min(14 * u, cw / Math.max(6, (c.main || '').length * 0.72));
    if (c.main) { txt(g, c.main, x, h * 0.32, color(c.color || 'active'), size, 'center', 700); if (boxed[i]) { g.strokeStyle = P.white; g.lineWidth = 1.3; const tw = g.measureText(c.main).width; g.strokeRect(x - tw / 2 - 4, h * 0.32 - size * 0.7, tw + 8, size * 1.4); } }
    if (c.sub) txt(g, c.sub, x, h * 0.7, color(c.subColor || 'armed'), Math.min(12 * u, size), 'center', 600);
    if (c.sub2) txt(g, c.sub2, x, h * 0.92, color('white'), Math.min(11 * u, size), 'center', 600);
  });
  g.restore();
}

// HUD (head-up guidance, monochrome): localizer / glideslope scales around the flight path, a -3 degree reference line, the FD cue and the FMA text.
// x: 2D context, at (cx, cy) the boresight; ppd: pixels per degree; fpv: { x, y } flight path vector; k: scale; tone / soft: the HUD colours.
export function drawHudGuidance(x, snap, { cx, cy, ppd, fpv, k, tone, soft, bank = 0, pitch = 0 }) {
  const ils = snap.ils || {};
  x.save();
  // -3 degree glideslope reference line, as on an HGS: drawn in the pitch ladder frame
  if (ils.valid) {
    x.save(); x.translate(cx, cy); x.rotate(-bank * Math.PI / 180); x.setLineDash([6 * k, 5 * k]); x.strokeStyle = tone; x.lineWidth = 1.2 * k;
    const y = (pitch + 3) * ppd; x.beginPath(); x.moveTo(-80 * k, y); x.lineTo(-30 * k, y); x.moveTo(30 * k, y); x.lineTo(80 * k, y); x.stroke(); x.restore();
  }
  // LS scales: localizer under the flight path vector, glideslope to its right
  const mono = tone, s = { ...snap };
  drawLocScale(x, s, fpv.x, fpv.y + 62 * k, 44 * k, { mono });
  drawGsScale(x, s, fpv.x + 74 * k, fpv.y, 32 * k, { mono });
  // FD guidance cue: steer the flight path vector onto the circle
  const fd = snap.fd;
  if (fd && finite(fd.pitch) && finite(fd.roll)) {
    const gx = fpv.x + clamp(fd.roll, -30, 30) / 30 * 40 * k, gy = fpv.y - clamp(fd.pitch, -6, 6) * ppd;
    x.strokeStyle = tone; x.lineWidth = 1.6 * k; x.beginPath(); x.arc(gx, gy, 5 * k, 0, 6.283); x.stroke();
  }
  // FMA across the top, ILS block lower left, RA / minimums, marker and ATC line
  const cells = fmaCells(snap).filter((c) => c.main || c.sub);
  x.font = `bold ${10 * k}px ${MONO}`; x.textAlign = 'center'; x.textBaseline = 'middle';
  cells.forEach((c, i) => { const px = cx + (i - (cells.length - 1) / 2) * 88 * k; x.fillStyle = tone; if (c.main) x.fillText(c.main, px, 96 * k); x.fillStyle = soft; if (c.sub) x.fillText(c.sub, px, 110 * k); });
  x.textAlign = 'left'; x.font = `bold ${9 * k}px ${MONO}`; x.fillStyle = tone;
  const lx = cx - 198 * k, ly = cy + 112 * k;
  if (ils.ident) { x.fillText(`ILS ${ils.ident}`, lx, ly); x.fillStyle = soft; x.fillText(`${ils.freq || ''}${finite(ils.dme) ? `  DME ${ils.dme.toFixed(1)}` : ''}`, lx, ly + 12 * k); if (finite(ils.crs)) x.fillText(`CRS ${pad3(ils.crs)}`, lx, ly + 24 * k); }
  else if (snap.nav?.valid && snap.nav.wpt) { x.fillText(`${snap.nav.wpt}  ${finite(snap.nav.dis) ? snap.nav.dis.toFixed(1) + ' NM' : ''}`, lx, ly); x.fillStyle = soft; x.fillText(`DTK ${pad3(snap.nav.dtk ?? 0)}  XTK ${(snap.nav.xtk ?? 0).toFixed(2)}`, lx, ly + 12 * k); }
  if (finite(snap.ra) && snap.ra < 2500) {
    const atMins = finite(snap.mins) && snap.ra <= snap.mins && (snap.vs ?? 0) < 0;
    x.textAlign = 'center'; x.font = `bold ${12 * k}px ${MONO}`; x.fillStyle = tone; x.fillText(`${Math.round(snap.ra / 10) * 10}R`, cx + 150 * k, cy + 120 * k);
    if (atMins) { x.font = `bold ${13 * k}px ${MONO}`; x.fillText('MINIMUMS', cx, cy - 60 * k); }
  }
  if (ils.marker) { x.textAlign = 'center'; x.font = `bold ${10 * k}px ${MONO}`; x.fillStyle = tone; x.fillText(ils.marker, cx + 150 * k, cy - 100 * k); }
  if (snap.atc) { x.textAlign = 'right'; x.font = `${8.5 * k}px ${MONO}`; x.fillStyle = soft; x.fillText(`ATC ${snap.atc}`, cx + 198 * k, ly + 24 * k); }
  x.restore();
}
