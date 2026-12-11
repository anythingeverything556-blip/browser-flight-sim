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
  { name: 'sky-cu', lat: 47.27, lon: 8.62, alt: 1100, hdg: 2.45, pitch: 0.42, hour: 14.0, wx: 'scattered', look: 0.32, view: 'chase' },
  { name: 'sky-cu2', lat: 47.27, lon: 8.62, alt: 1000, hdg: 0.6, pitch: 0.22, hour: 11.0, wx: 'scattered', look: 0.22, view: 'chase' },
  { name: 'sky-few', lat: 47.27, lon: 8.62, alt: 1000, hdg: 2.0, pitch: 0.35, hour: 15.0, wx: 'few', look: 0.3, view: 'chase' },
  { name: 'above', lat: 47.27, lon: 8.62, alt: 3000, hdg: 2.45, pitch: -0.2, hour: 14.0, wx: 'scattered', look: -0.22, view: 'chase' },
  { name: 'over', lat: 47.27, lon: 8.62, alt: 700, hdg: 1.0, pitch: 0.4, hour: 13.0, wx: 'overcast', look: 0.3, view: 'chase' },
  { name: 'rain', lat: 47.27, lon: 8.62, alt: 700, hdg: 1.0, pitch: 0.4, hour: 13.0, wx: 'rain', look: 0.3, view: 'chase' },
  { name: 'storm', lat: 47.27, lon: 8.62, alt: 700, hdg: 1.0, pitch: 0.4, hour: 13.0, wx: 'storm', look: 0.3, view: 'chase' },
  { name: 'rwy-cu', lat: 47.4585, lon: 8.5530, alt: 25, hdg: 2.9, pitch: 0.38, hour: 11.0, wx: 'scattered', look: 0.3, view: 'chase', agl: true },
  { name: 'air-cu', lat: 47.27, lon: 8.62, alt: 1500, hdg: 2.45, pitch: 0.02, hour: 14.0, wx: 'scattered', look: 0.12, view: 'chase' },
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
    S.state.paused = true; S.setView(sc.view);
    if (sc.look != null) { if (!window.__lk) { const o = S.post.render; S.post.render = function (...a) { const l = window.__lk; if (l) { S.camera.rotation.set(l[0], l[1], 0, 'YXZ'); S.camera.updateMatrixWorld(true); } return o.apply(this, a); }; } window.__lk = [sc.look, sc.hdg]; } else window.__lk = null;
  };
  await p.evaluate(place, sc, preset);
  await sleep(6000);
  await p.evaluate(place, sc, null);
  const settle = await p.evaluate(async () => {
    const S = window.__sim, t0 = performance.now(); let still = 0, last = '';
    while (performance.now() - t0 < 60000) {
      await new Promise((r) => setTimeout(r, 1000));
      const st = S.terrain.stats, k = `${st.visible}/${st.imgActive}/${st.demActive}`;
      if (st.imgActive === 0 && st.demActive === 0 && k === last) { if (++still >= 3) break; } else still = 0;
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
