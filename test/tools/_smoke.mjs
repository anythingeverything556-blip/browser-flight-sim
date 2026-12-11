// Smoke test a deployed build: start a flight, report page/shader errors, capture a UI-free frame.
import puppeteer from 'puppeteer-core';
import fs from 'node:fs';
const url = process.argv[2], out = process.argv[3] || '/tmp/smoke.png';
const W = 960, H = 540, sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const b = await puppeteer.launch({ executablePath: '/usr/local/bin/google-chrome', headless: 'new', protocolTimeout: 1800000,
  args: ['--no-sandbox', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--disable-gpu-sandbox', '--ignore-gpu-blocklist', `--window-size=${W},${H}`] });
const p = await b.newPage(); await p.setViewport({ width: W, height: H });
const errs = [];
p.on('pageerror', (e) => errs.push('PAGEERR ' + e.message));
p.on('console', (m) => { const t = m.text(); if (m.type() === 'error' || /GLSL|shader|WebGL: INVALID/i.test(t)) errs.push(m.type() + ' ' + t.slice(0, 200)); });
await p.goto(url + '?aircraft=f18c', { waitUntil: 'domcontentloaded' });
await p.waitForFunction(() => window.__sim, { timeout: 240000 });
await p.evaluate(() => window.__sim.applyWeather('scattered', false));
await p.click('#start-btn');
await p.waitForFunction(() => window.__sim.state.started && !window.__sim.state.pending && window.__sim.visual.loaded, { timeout: 400000 });
const r = await p.evaluate(async () => {
  const S = window.__sim; S.applyGfx('max'); S.hud.visible = false; S.env.hour = 17.5; S.settings.runClock = false;
  const { x, z } = S.geo.toXZ(47.36, 8.62); S.fdm.pos.set(x, 1100, z); S.fdm.vel.set(0, 0, 0);
  S.fdm.quat.setFromEuler(new S.THREE.Euler(0.02, 2.0, 0, 'YXZ')); S.state.paused = true; S.setView('chase');
  await new Promise((res) => setTimeout(res, 30000));
  let shot = null; const orig = S.post.render;
  S.post.render = function (...a) { orig.apply(this, a); shot = S.renderer.domElement.toDataURL('image/png'); };
  await new Promise((res) => requestAnimationFrame(() => requestAnimationFrame(res))); S.post.render = orig;
  return { shot, tone: S.renderer.toneMapping, calls: S.renderer.info.render.calls };
});
fs.writeFileSync(out, Buffer.from(r.shot.split(',')[1], 'base64'));
console.log(JSON.stringify({ toneMapping: r.tone, calls: r.calls, errors: errs }));
await b.close();
