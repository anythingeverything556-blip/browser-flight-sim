// Probe: cloud shadow map state and cloud layer at the lake-clouds scene; capture a steep look-down at the lake.
import puppeteer from 'puppeteer-core';
import fs from 'node:fs';
const W = 640, H = 360, sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const b = await puppeteer.launch({ executablePath: '/usr/local/bin/google-chrome', headless: 'new', protocolTimeout: 1800000,
  args: ['--no-sandbox', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--disable-gpu-sandbox', '--ignore-gpu-blocklist', `--window-size=${W},${H}`] });
const p = await b.newPage(); await p.setViewport({ width: W, height: H });
p.on('pageerror', (e) => console.log('PAGEERR', e.message));
await p.goto(`http://127.0.0.1:${process.env.PORT || 5173}/?aircraft=f18c`, { waitUntil: 'domcontentloaded' });
await p.waitForFunction(() => window.__sim, { timeout: 240000 });
await p.click('#start-btn');
await p.waitForFunction(() => window.__sim.state.started && !window.__sim.state.pending && window.__sim.visual.loaded, { timeout: 400000 });
await sleep(3000);
const r = await p.evaluate(async () => {
  const S = window.__sim; S.applyGfx('max'); S.applyWeather('scattered', false); S.settings.runClock = false; S.hud.visible = false; S.env.hour = 16;
  const { x, z } = S.geo.toXZ(47.27, 8.62); S.fdm.pos.set(x, 700, z); S.fdm.vel.set(0, 0, 0);
  S.fdm.quat.setFromEuler(new S.THREE.Euler(-0.35, 2.45, 0, 'YXZ')); S.state.paused = true; S.setView('chase');
  await new Promise((r) => setTimeout(r, 25000));
  const cs = S.cloudShadow; return { map: cs.map && cs.map.toArray(), cover: S.post.cloudParams?.coverage, base: S.post.cloudParams?.base, sun: S.env.sunDir.toArray() };
});
console.log(JSON.stringify(r));
await sleep(1000);
await p.screenshot({ path: process.argv[2] || '/tmp/probe.png' });
await b.close();
