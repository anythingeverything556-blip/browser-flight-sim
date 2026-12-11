// Repro harness: F/A-18C parked in the air over Lake Zurich; screenshots per preset/view, plus
// a frame-to-frame flicker measure of the aircraft in front of clouds.
// usage: node shots.mjs <outdir> [presets=max,vibrant] [views=cockpit,chase] [flicker=1]
import puppeteer from 'puppeteer-core';
import fs from 'node:fs';
const out = process.argv[2] || 'shots'; fs.mkdirSync(out, { recursive: true });
const presets = (process.argv[3] || 'max,vibrant').split(',');
const views = (process.argv[4] || 'cockpit,chase').split(',');
const doFlicker = process.argv[5] !== '0';
const W = 960, H = 540;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const b = await puppeteer.launch({ executablePath: '/usr/local/bin/google-chrome', headless: 'new', protocolTimeout: 1800000,
  args: ['--no-sandbox', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--disable-gpu-sandbox', '--ignore-gpu-blocklist', `--window-size=${W},${H}`] });
const p = await b.newPage(); await p.setViewport({ width: W, height: H });
p.on('pageerror', (e) => console.log('PAGEERR', e.message));
p.on('console', (m) => { const t = m.text(); if (/error|GLSL|shader/i.test(t) && m.type() !== 'log') console.log('CONSOLE', m.type(), t.slice(0, 400)); });
await p.goto('http://127.0.0.1:5173/?aircraft=f18c', { waitUntil: 'domcontentloaded' });
await p.waitForFunction(() => window.__sim, { timeout: 240000 });
await p.evaluate(() => window.__sim.applyWeather('scattered', false));
await p.click('#start-btn');
await p.waitForFunction(() => window.__sim.state.started && !window.__sim.state.pending && window.__sim.visual.loaded, { timeout: 400000 });
await sleep(5000);
const place = async (preset) => p.evaluate((preset) => {
  const S = window.__sim;
  S.applyGfx(preset);
  S.settings.runClock = false; S.settings.shake = false;
  const { x, z } = S.geo.toXZ(47.300, 8.575); // Lake Zurich
  S.fdm.pos.set(x, 420, z); S.fdm.vel.set(0, 0, 0);
  S.fdm.quat.setFromEuler(new S.THREE.Euler(0, Math.PI * 0.85, 0, 'YXZ')); // heading roughly along the lake
  S.state.paused = true;
  S.hud.visible = false;
  return { preset: S.gfxMode(), ssr: S.post.ssr };
}, preset);
const shot = async (name) => { await p.screenshot({ path: `${out}/${name}.png` }); console.log('shot', name); };
for (const preset of presets) {
  console.log('placed', JSON.stringify(await place(preset)));
  await sleep(25000); // terrain + imagery
  for (const v of views) {
    await p.evaluate((v) => { window.__sim.setView(v); }, v);
    await sleep(6000);
    await shot(`${preset}-${v}`);
  }
}
if (doFlicker) for (const ssrOff of [false, true]) {
  // chase view, looking at the jet against the cloud layer: share of aircraft-region pixels that change between still frames
  const r = await p.evaluate(async (ssrOff) => {
    const S = window.__sim; S.setView('chase'); if (ssrOff) S.post.ssr = false;
    S.fdm.quat.setFromEuler(new S.THREE.Euler(0.35, Math.PI * 0.85, 0, 'YXZ')); // nose up: clouds behind the jet
    await new Promise((res) => setTimeout(res, 5000));
    const c = document.createElement('canvas'), el = S.renderer.domElement; c.width = el.width; c.height = el.height;
    const x = c.getContext('2d', { willReadFrequently: true }); const frames = [];
    for (let k = 0; k < 8; k++) {
      await new Promise((res) => requestAnimationFrame(() => res()));
      x.drawImage(el, 0, 0); const d = x.getImageData(0, 0, c.width, c.height).data, l = new Uint8Array(c.width * c.height);
      for (let i = 0; i < l.length; i++) l[i] = (d[i * 4] * 77 + d[i * 4 + 1] * 150 + d[i * 4 + 2] * 29) >> 8;
      frames.push(l);
    }
    // central box where the chase camera puts the aircraft
    const w = c.width, h = c.height, x0 = w * 0.3 | 0, x1 = w * 0.7 | 0, y0 = h * 0.35 | 0, y1 = h * 0.8 | 0;
    let flips = 0, tot = 0, sum = 0;
    for (let f = 1; f < frames.length; f++) for (let y = y0; y < y1; y++) for (let xx = x0; xx < x1; xx++) {
      const i = y * w + xx, dd = Math.abs(frames[f][i] - frames[f - 1][i]); tot++; sum += dd; if (dd > 12) flips++;
    }
    const im = x.createImageData(c.width, c.height);
    for (let i = 0; i < frames[0].length; i++) { let fl = 0; for (let f = 1; f < frames.length; f++) fl = Math.max(fl, Math.abs(frames[f][i] - frames[f - 1][i]));
      const g = frames[0][i] * 0.35; im.data[i * 4] = fl > 12 ? 255 : g; im.data[i * 4 + 1] = fl > 12 ? 0 : g; im.data[i * 4 + 2] = fl > 12 ? 0 : g; im.data[i * 4 + 3] = 255; }
    x.putImageData(im, 0, 0);
    return { flipShare: flips / tot, meanDelta: sum / tot, heat: c.toDataURL('image/png') };
  }, ssrOff);
  if (r.heat) { fs.writeFileSync(`${out}/flicker-heat${ssrOff ? "-nossr" : ""}.png`, Buffer.from(r.heat.split(',')[1], 'base64')); delete r.heat; }
  console.log("FLICKER", ssrOff ? "ssr-off" : "ssr-on", JSON.stringify(r));
  await shot('flicker-chase');
}
await b.close();
