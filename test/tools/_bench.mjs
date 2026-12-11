// Visual baseline + render-cost benchmark for the scenery port.
// usage: node tools/_bench.mjs <outdir> [presets=max,vibrant]   (SCENES=a,b to pick scenes)
// Per scene: place, settle streaming, then wrap post.render so the real frame loop's render is timed with a GPU sync
// (1-pixel readPixels) - median of 10 frames, clock frozen. Also a UI-free capture of the canvas.
// Software GL (SwiftShader) - a proxy for shader cost; relative comparisons only.
import puppeteer from 'puppeteer-core';
import fs from 'node:fs';
const out = process.argv[2] || 'bench'; fs.mkdirSync(out, { recursive: true });
const presets = (process.argv[3] || 'max,vibrant').split(',');
const only = (process.env.SCENES || '').split(',').filter(Boolean);
const W = +(process.env.W || 640), H = +(process.env.H || 360), sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const SCENES = [
  { name: 'airport-day', lat: 47.4585, lon: 8.5530, alt: 60, hdg: 2.9, pitch: -0.02, hour: 11.0, wx: 'few', view: 'chase', agl: true },
  { name: 'grass-low', lat: 47.4585, lon: 8.5530, alt: 14, hdg: 2.2, pitch: -0.16, hour: 11.0, wx: 'few', view: 'chase', agl: true },
  { name: 'rwy-ground', lat: 47.4585, lon: 8.5530, alt: 3, hdg: 2.9, pitch: 0.0, hour: 11.0, wx: 'few', view: 'chase', agl: true },
  { name: 'gnd-rwy16', lat: 47.4747, lon: 8.5366, alt: 2.2, hdg: -2.70, pitch: 0.0, hour: 15.5, wx: 'few', view: 'chase', agl: true },
  { name: 'gnd-rwy16-am', lat: 47.4747, lon: 8.5366, alt: 2.2, hdg: -2.70, pitch: 0.0, hour: 8.5, wx: 'clear', view: 'chase', agl: true },
  { name: 'gnd-wet', lat: 47.4747, lon: 8.5366, alt: 2.2, hdg: -2.70, pitch: 0.0, hour: 14.0, wx: 'rain', view: 'chase', agl: true, wet: 1 },
  { name: 'gnd-storm', lat: 47.4585, lon: 8.5530, alt: 6, hdg: 2.2, pitch: -0.08, hour: 14.0, wx: 'storm', view: 'chase', agl: true, wet: 1 },
  { name: 'bld-oldtown', lat: 47.371, lon: 8.544, alt: 120, hdg: 0.5, pitch: -0.18, hour: 14.0, wx: 'few', view: 'chase', agl: true },
  { name: 'bld-city', lat: 47.372, lon: 8.53, alt: 350, hdg: 0.3, pitch: -0.12, hour: 14.0, wx: 'scattered', view: 'chase', agl: true },
  { name: 'bld-night', lat: 47.372, lon: 8.53, alt: 300, hdg: 0.3, pitch: -0.15, hour: 22.0, wx: 'clear', view: 'chase', agl: true },
  { name: 'city-low', lat: 47.372, lon: 8.53, alt: 350, hdg: 0.3, pitch: -0.12, hour: 14.0, wx: 'scattered', view: 'chase', agl: true },
  { name: 'lake-alps', lat: 47.25, lon: 8.70, alt: 2200, hdg: 2.6, pitch: -0.08, hour: 15.0, wx: 'scattered', view: 'cockpit' },
  { name: 'forest-low', lat: 47.36, lon: 8.62, alt: 250, hdg: 1.2, pitch: -0.05, hour: 9.5, wx: 'clear', view: 'chase', agl: true },
  { name: 'sunset', lat: 47.30, lon: 8.56, alt: 900, hdg: -1.4, pitch: 0.0, hour: 19.6, wx: 'few', view: 'chase' },
  { name: 'lake-clouds', lat: 47.27, lon: 8.62, alt: 950, hdg: 2.45, pitch: -0.14, hour: 16.0, wx: 'scattered', view: 'chase' },
  { name: 'rain-cockpit', lat: 47.40, lon: 8.50, alt: 500, hdg: 0.4, pitch: -0.03, hour: 13.0, wx: 'rain', view: 'cockpit', agl: true, spd: 77 },
  { name: 'rain-chase', lat: 47.40, lon: 8.50, alt: 500, hdg: 0.4, pitch: -0.03, hour: 13.0, wx: 'rain', view: 'chase', agl: true, spd: 77 },
  { name: 'rain-storm-dusk', lat: 47.40, lon: 8.50, alt: 500, hdg: 0.4, pitch: -0.03, hour: 19.3, wx: 'storm', view: 'chase', agl: true, spd: 77, strike: 2500 },
  { name: 'rain-storm-cockpit', lat: 47.40, lon: 8.50, alt: 500, hdg: 0.4, pitch: -0.03, hour: 19.3, wx: 'storm', view: 'cockpit', agl: true, spd: 77, strike: 2500 },
  { name: 'overcast-rain', lat: 47.40, lon: 8.50, alt: 500, hdg: 0.4, pitch: -0.03, hour: 13.0, wx: 'rain', view: 'cockpit', agl: true },
  { name: 'cl-runway', lat: 47.4585, lon: 8.5530, alt: 3, hdg: 2.9, pitch: 0.42, hour: 11.0, wx: 'scattered', view: 'chase', agl: true },
  { name: 'cl-air', lat: 47.30, lon: 8.56, alt: 1500, hdg: 2.2, pitch: 0.22, hour: 13.0, wx: 'scattered', view: 'chase' },
  { name: 'cl-overcast', lat: 47.40, lon: 8.50, alt: 700, hdg: 0.4, pitch: -0.02, hour: 13.0, wx: 'overcast', view: 'chase', agl: true },
  { name: 'cl-rain', lat: 47.40, lon: 8.50, alt: 450, hdg: 0.4, pitch: 0.2, hour: 13.0, wx: 'rain', view: 'chase', agl: true },
  { name: 'cl-storm', lat: 47.40, lon: 8.50, alt: 900, hdg: 0.4, pitch: 0.1, hour: 14.0, wx: 'storm', view: 'chase', agl: true, wet: 1 },
];
const b = await puppeteer.launch({ executablePath: '/usr/local/bin/google-chrome', headless: 'new', protocolTimeout: 3600000,
  args: ['--no-sandbox', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--disable-gpu-sandbox', '--ignore-gpu-blocklist', `--window-size=${W},${H}`] });
const p = await b.newPage(); await p.setViewport({ width: W, height: H });
const errs = [];
p.on('pageerror', (e) => { errs.push(e.message); console.log('PAGEERR', e.message); });
p.on('console', (m) => { const t = m.text(); if (m.type() === 'error' || /GLSL|shader|WebGL: INVALID/i.test(t)) { errs.push(t.slice(0, 300)); console.log('CONSOLE', m.type(), t.slice(0, 300)); } });
await p.goto(`${process.env.BASE || 'http://127.0.0.1:' + (process.env.PORT || 5173)}/?aircraft=${process.env.AC || 'f18c'}`, { waitUntil: 'domcontentloaded' });
await p.waitForFunction(() => window.__sim, { timeout: 240000 });
await p.click('#start-btn');
await p.waitForFunction(() => window.__sim.state.started && !window.__sim.state.pending && window.__sim.visual.loaded, { timeout: 400000 });
await sleep(4000);
const results = [];
for (const preset of presets) for (const sc of SCENES) {
  if (only.length && !only.includes(sc.name)) continue;
  const place = (sc, preset) => {
    const S = window.__sim;
    if (preset && S.gfxMode() !== preset) S.applyGfx(preset);
    if (preset) S.applyWeather(sc.wx, false);
    S.settings.runClock = false; S.settings.shake = false; S.hud.visible = false;
    S.env.hour = sc.hour;
    const { x, z } = S.geo.toXZ(sc.lat, sc.lon);
    let y = sc.alt; if (sc.agl) { const g = S.terrain.heightAt?.(sc.lat, sc.lon); if (Number.isFinite(g)) y = g + sc.alt; }
    S.fdm.pos.set(x, y, z); S.fdm.vel.set(0, 0, 0);
    S.fdm.quat.setFromEuler(new S.THREE.Euler(sc.pitch, sc.hdg, 0, 'YXZ'));
    if (sc.spd) S.fdm.vel.set(sc.spd, 0, 0).applyQuaternion(S.fdm.quat);
    if (sc.wet != null) S.env.wet = sc.wet;
    if (sc.spd && /^rain/.test(sc.name)) { const g = S.visual.glassWater; if (g) { g.wet = 0.9; const kt = sc.spd * 1.9438, q = Math.min(2.5, (sc.spd / 75) ** 2), fx = -1.7 * q, m = Math.hypot(fx, 0.55); g.dir.set(fx / m, 0.55 / m); g.flow = 1.7; } }
    S.state.paused = true; S.setView(sc.view);
  };
  await p.evaluate(place, sc, preset);
  await sleep(6000);
  await p.evaluate(place, sc, null);
  if (sc.strike) await p.evaluate(async (d) => { const L = window.__sim.lightning; L.queue(d); await new Promise((r) => setTimeout(r, 1500)); for (const f of L.flashes) f.age = 0.02; await new Promise((r) => setTimeout(r, 1500)); }, sc.strike);
  await p.evaluate((v) => { window.__SETTLE = v; }, +(process.env.SETTLE || 60000));
  const settle = await p.evaluate(async () => {
    const S = window.__sim, t0 = performance.now(); let still = 0, last = '';
    const lim = +(window.__SETTLE || 60000);
    while (performance.now() - t0 < lim) {
      await new Promise((r) => setTimeout(r, 1000));
      const st = S.terrain.stats, bt = S.buildings ? [...S.buildings.tiles.values()].filter((t) => !t.mesh && ['new', 'fetching', 'queued', 'decoding'].includes(t.state)).length : 0, k = `${st.visible}/${st.imgActive}/${st.demActive}/${bt}`;
      if (st.imgActive === 0 && st.demActive === 0 && bt === 0 && k === last) { if (++still >= 3) break; } else still = 0;
      last = k;
    }
    return { secs: Math.round((performance.now() - t0) / 1000), visible: S.terrain.stats.visible, tris: S.terrain.stats.tris };
  });
  const r = await p.evaluate(async () => {
    const S = window.__sim, post = S.post, gl = S.renderer.getContext(), orig = post.render, px = new Uint8Array(4);
    const times = [], info = []; let shot = null, n = 0;
    post.render = function (...a) {
      const t0 = performance.now(); orig.apply(this, a); gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px);
      const dt = performance.now() - t0; n++;
      if (n > 4) { times.push(dt); info.push(S.renderer.info.render.calls); }
      if (n === 6) shot = S.renderer.domElement.toDataURL('image/png');
    };
    try { while (times.length < 10) await new Promise((res) => requestAnimationFrame(res)); } finally { post.render = orig; }
    const s = [...times].sort((a, c) => a - c);
    return { med: +s[5].toFixed(1), min: +s[0].toFixed(1), max: +s[9].toFixed(1), calls: [Math.min(...info), Math.max(...info)], shot };
  });
  fs.writeFileSync(`${out}/${preset}-${sc.name}.png`, Buffer.from(r.shot.split(',')[1], 'base64')); delete r.shot;
  const res = { preset, scene: sc.name, settle, ...r };
  results.push(res); console.log('BENCH', JSON.stringify(res));
}
fs.writeFileSync(`${out}/bench.json`, JSON.stringify({ results, errs }, null, 1));
console.log('DONE errors:', errs.length);
await b.close();
