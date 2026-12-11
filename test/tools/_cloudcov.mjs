// Where does the cloud layer touch the aircraft? Same frame state rendered with the cloud pass on and off;
// red = pixels the cloud composite changes by > 6 levels. Clock frozen.
import puppeteer from 'puppeteer-core';
import fs from 'node:fs';
const out = process.argv[2] || 'cov'; fs.mkdirSync(out, { recursive: true });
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
const r = await p.evaluate(async () => {
  const S = window.__sim; S.applyGfx('max'); S.hud.visible = false; S.settings.shake = false; S.settings.runClock = false;
  const raf = () => new Promise((r) => requestAnimationFrame(() => r()));
  const grab = () => { const el = S.renderer.domElement, c = window.__c || (window.__c = document.createElement('canvas')); c.width = el.width; c.height = el.height;
    const x = c.getContext('2d', { willReadFrequently: true }); x.drawImage(el, 0, 0); const d = x.getImageData(0, 0, c.width, c.height).data, l = new Float32Array(c.width * c.height);
    for (let i = 0; i < l.length; i++) l[i] = d[i * 4] * 0.299 + d[i * 4 + 1] * 0.587 + d[i * 4 + 2] * 0.114; return l; };
  const { x, z } = S.geo.toXZ(47.30, 8.575); const base = S.post.cloudParams?.base ?? 1829;
  S.fdm.vel.set(0, 0, 0); S.fdm.pos.set(x, base - 200, z); S.fdm.quat.setFromEuler(new S.THREE.Euler(0.3, 2.6, 0, 'YXZ')); S.state.paused = true; S.setView('orbit');
  for (let i = 0; i < 25; i++) await raf();
  S.visual.root.visible = false; await raf(); await raf(); const bg = grab(); S.visual.root.visible = true; await raf(); await raf();
  const on = grab(); S.post.dbg.clouds = true; await raf(); await raf(); const off = grab(); S.post.dbg.clouds = false;
  const c = window.__c, ctx = c.getContext('2d'), im = ctx.createImageData(c.width, c.height); let onJet = 0, jet = 0;
  for (let i = 0; i < on.length; i++) { const m = Math.abs(on[i] - bg[i]) > 18; const d = Math.abs(on[i] - off[i]) > 6; if (m) { jet++; if (d) onJet++; }
    const g = on[i] * 0.35; im.data[i * 4] = d ? 255 : g + (m ? 60 : 0); im.data[i * 4 + 1] = d ? (m ? 255 : 0) : g; im.data[i * 4 + 2] = d ? 0 : g; im.data[i * 4 + 3] = 255; }
  ctx.putImageData(im, 0, 0);
  return { jet, onJet, url: c.toDataURL('image/png'), cp: S.post.cloudParams && { base: S.post.cloudParams.base, top: S.post.cloudParams.top, camAlt: S.post.cloudParams.camAlt }, size: [S.post.w, S.post.h, S.post.ew, S.post.eh, S.vclouds?.lowRT?.width, S.vclouds?.outRT?.width] };
});
fs.writeFileSync(`${out}/cloud-on-jet.png`, Buffer.from(r.url.split(',')[1], 'base64')); delete r.url;
console.log(JSON.stringify(r));
await p.screenshot({ path: `${out}/view.png` });
await b.close();
