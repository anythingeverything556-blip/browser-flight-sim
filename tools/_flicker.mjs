// Aircraft flicker against clouds: measures frame-to-frame change on the aircraft's own pixels only
// (mask = pixels that change when the airframe is hidden), with clouds on and off.
// usage: node _flicker.mjs <outdir>
import puppeteer from 'puppeteer-core';
import fs from 'node:fs';
const out = process.argv[2] || 'flk'; fs.mkdirSync(out, { recursive: true });
const W = 640, H = 360;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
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
await p.evaluate(() => {
  const S = window.__sim; S.applyGfx('max'); S.hud.visible = false; S.settings.shake = false;
  window.__grab = () => { const el = S.renderer.domElement, c = window.__c || (window.__c = document.createElement('canvas')); c.width = el.width; c.height = el.height;
    const x = c.getContext('2d', { willReadFrequently: true }); x.drawImage(el, 0, 0); const d = x.getImageData(0, 0, c.width, c.height).data, l = new Float32Array(c.width * c.height);
    for (let i = 0; i < l.length; i++) l[i] = d[i * 4] * 0.299 + d[i * 4 + 1] * 0.587 + d[i * 4 + 2] * 0.114; return l; };
  window.__raf = () => new Promise((r) => requestAnimationFrame(() => r()));
});
const scenario = async (name, setup) => {
  const r = await p.evaluate(async (setup) => {
    const S = window.__sim; new Function('S', setup)(S);
    for (let i = 0; i < 25; i++) await window.__raf();
    const res = {};
    for (const [ci, clouds] of [1, 0, 1].entries()) {
      S.post.dbg.clouds = !clouds;
      for (let i = 0; i < 4; i++) await window.__raf();
      S.visual.root.visible = false; await window.__raf(); await window.__raf(); const bg = window.__grab();
      S.visual.root.visible = true; await window.__raf(); await window.__raf();
      const frames = []; for (let k = 0; k < 10; k++) { await window.__raf(); frames.push(window.__grab()); }
      const mask = frames[0].map((v, i) => Math.abs(v - bg[i]) > 18 ? 1 : 0);
      let n = 0, sum = 0, big = 0;
      for (let f = 1; f < frames.length; f++) for (let i = 0; i < mask.length; i++) if (mask[i]) { const d = Math.abs(frames[f][i] - frames[f - 1][i]); n++; sum += d; if (d > 10) big++; }
      if (clouds && ci === 0) { // heat map: grey = aircraft mask, red = flipping pixels
        const c = window.__c, x = c.getContext('2d'), im = x.createImageData(c.width, c.height);
        for (let i = 0; i < mask.length; i++) { let fl = 0; for (let f = 1; f < frames.length; f++) fl = Math.max(fl, Math.abs(frames[f][i] - frames[f - 1][i]));
          const g = frames[0][i] * 0.35; im.data[i * 4] = fl > 10 ? 255 : g + (mask[i] ? 60 : 0); im.data[i * 4 + 1] = fl > 10 ? 0 : g; im.data[i * 4 + 2] = fl > 10 ? 0 : g; im.data[i * 4 + 3] = 255; }
        x.putImageData(im, 0, 0); res.heat = c.toDataURL('image/png');
      }
      res[(clouds ? 'cloudsOn' : 'cloudsOff') + ci] = { maskPx: mask.reduce((a, c) => a + c, 0), mean: +(sum / Math.max(1, n)).toFixed(2), flipShare: +(big / Math.max(1, n)).toFixed(4) };
    }
    S.post.dbg.clouds = false;
    const cp = S.post.cloudParams; res.cloud = cp ? { base: Math.round(cp.base), camAlt: Math.round(cp.camAlt), cov: cp.coverage } : null;
    return res;
  }, setup);
  if (r.heat) { fs.writeFileSync(`${out}/${name}-heat.png`, Buffer.from(r.heat.split(',')[1], 'base64')); delete r.heat; }
  console.log('FLICKER', name, JSON.stringify(r));
  await p.screenshot({ path: `${out}/${name}.png` });
};
const common = `S.state.paused = false; S.settings.runClock = false; const { x, z } = S.geo.toXZ(47.30, 8.575); S.fdm.vel.set(0,0,0);`;
await scenario('below-base-noseup', `${common} const base = S.post.cloudParams?.base ?? 1500; S.fdm.pos.set(x, Math.max(900, base - 350), z); S.fdm.quat.setFromEuler(new S.THREE.Euler(0.45, 2.6, 0, 'YXZ')); S.state.paused = true; S.setView('chase');`);
await scenario('in-layer-chase', `${common} const base = S.post.cloudParams?.base ?? 1500; S.fdm.pos.set(x, base + 250, z); S.fdm.quat.setFromEuler(new S.THREE.Euler(0.05, 2.6, 0, 'YXZ')); S.state.paused = true; S.setView('chase');`);
await scenario('orbit-close', `${common} const base = S.post.cloudParams?.base ?? 1500; S.fdm.pos.set(x, base - 200, z); S.fdm.quat.setFromEuler(new S.THREE.Euler(0.3, 2.6, 0, 'YXZ')); S.state.paused = true; S.setView('orbit');`);
await b.close();
