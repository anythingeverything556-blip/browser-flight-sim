// Flicker round the jet against clouds while the view turns (chase camera, jet yawing a little every frame).
// Motion changes pixels smoothly; flicker alternates. Counts |f[k] - 2 f[k-1] + f[k-2]| > 24 in a band round the
// jet's silhouette (mask from hiding the jet with clouds off, dilated), clouds on vs off.
// usage: node _flicker2.mjs <outdir>
import puppeteer from 'puppeteer-core';
import fs from 'node:fs';
const out = process.argv[2] || 'flk2'; fs.mkdirSync(out, { recursive: true });
const W = 640, H = 360, sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const b = await puppeteer.launch({ executablePath: '/usr/local/bin/google-chrome', headless: 'new', protocolTimeout: 1800000,
  args: ['--no-sandbox', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--disable-gpu-sandbox', '--ignore-gpu-blocklist', `--window-size=${W},${H}`] });
const p = await b.newPage(); await p.setViewport({ width: W, height: H });
p.on('pageerror', (e) => console.log('PAGEERR', e.message));
await p.goto('http://127.0.0.1:5173/?aircraft=f18c', { waitUntil: 'domcontentloaded' });
await p.waitForFunction(() => window.__sim, { timeout: 240000 });
await p.evaluate(() => window.__sim.applyWeather('scattered', false));
await p.click('#start-btn');
await p.waitForFunction(() => window.__sim.state.started && !window.__sim.state.pending && window.__sim.visual.loaded, { timeout: 400000 });
await sleep(5000);
if (process.env.HALF === '0') await p.evaluate(() => { window.__noHalf = true; });
const r = await p.evaluate(async () => {
  const S = window.__sim; if (window.__noHalf) S.settings.cloudHalfRate = false; S.applyGfx('max'); S.hud.visible = false; S.settings.shake = false; S.settings.runClock = false;
  const raf = () => new Promise((r) => requestAnimationFrame(() => r()));
  const grab = () => { const el = S.renderer.domElement, c = window.__c || (window.__c = document.createElement('canvas')); c.width = el.width; c.height = el.height;
    const x = c.getContext('2d', { willReadFrequently: true }); x.drawImage(el, 0, 0); const d = x.getImageData(0, 0, c.width, c.height).data, l = new Float32Array(c.width * c.height);
    for (let i = 0; i < l.length; i++) l[i] = d[i * 4] * 0.299 + d[i * 4 + 1] * 0.587 + d[i * 4 + 2] * 0.114; return l; };
  const { x, z } = S.geo.toXZ(47.30, 8.575); const base = S.post.cloudParams?.base ?? 1829;
  S.fdm.vel.set(0, 0, 0); S.fdm.pos.set(x, base - 250, z); S.state.paused = true; S.setView('orbit'); S.rig.orbit.el = -0.35; S.rig.orbit.dist = 30;
  const T = S.THREE, yaw0 = 2.6, pitch = 0.05;
  const pose = (yaw) => S.fdm.quat.setFromEuler(new T.Euler(pitch, yaw, 0, 'YXZ'));
  pose(yaw0); for (let i = 0; i < 25; i++) await raf();
  const W = S.renderer.domElement.width, H = S.renderer.domElement.height;
  const res = {};
  for (const [k, clouds] of [1, 0, 1].entries()) {
    S.post.dbg.clouds = !clouds;
    let yaw = yaw0; pose(yaw); S.rig.orbit.az = 2.6 + k * 0.4; for (let i = 0; i < 6; i++) await raf();
    // silhouette band: hide the jet (clouds off for a stable mask), dilate by 5 px
    const dc = S.post.dbg.clouds; S.post.dbg.clouds = true; await raf(); await raf(); const withJet = grab();
    S.visual.root.visible = false; await raf(); await raf(); const noJet = grab(); S.visual.root.visible = true; S.post.dbg.clouds = dc; await raf(); await raf();
    const jet = withJet.map((v, i) => (Math.abs(v - noJet[i]) > 14 ? 1 : 0)), band = new Uint8Array(jet.length);
    for (let yy = 0; yy < H; yy++) for (let xx = 0; xx < W; xx++) if (jet[yy * W + xx]) for (let dy = -8; dy <= 8; dy++) for (let dx = -8; dx <= 8; dx++) {
      const X = xx + dx, Y = yy + dy; if (X >= 0 && Y >= 0 && X < W && Y < H) band[Y * W + X] = 1; }
    const frames = [];
    for (let f = 0; f < 10; f++) { S.rig.orbit.az += 0.008; await raf(); frames.push(grab()); }
    let n = 0, alt = 0; const hit = new Uint8Array(jet.length);
    for (let f = 2; f < frames.length; f++) for (let i = 0; i < band.length; i++) if (band[i]) { n++; if (Math.abs(frames[f][i] - 2 * frames[f - 1][i] + frames[f - 2][i]) > 24) { alt++; hit[i] = 1; } }
    if (k === 0) { const c = window.__c, ctx = c.getContext('2d'), im = ctx.createImageData(W, H);
      for (let i = 0; i < hit.length; i++) { const g = frames[0][i] * 0.4; im.data[i * 4] = hit[i] ? 255 : g + (band[i] ? 40 : 0); im.data[i * 4 + 1] = hit[i] ? 0 : g; im.data[i * 4 + 2] = hit[i] ? 0 : g; im.data[i * 4 + 3] = 255; }
      ctx.putImageData(im, 0, 0); res.heat = c.toDataURL('image/png'); }
    res[(clouds ? 'cloudsOn' : 'cloudsOff') + k] = { bandPx: band.reduce((a, v) => a + v, 0), altShare: +(alt / Math.max(1, n)).toFixed(4) };
  }
  S.post.dbg.clouds = false;
  res.halfRate = S.vclouds.halfRate; return res;
});
fs.writeFileSync(`${out}/turn-heat.png`, Buffer.from(r.heat.split(',')[1], 'base64')); delete r.heat;
console.log('FLICKER2', JSON.stringify(r));
await p.screenshot({ path: `${out}/turn.png` });
await b.close();
