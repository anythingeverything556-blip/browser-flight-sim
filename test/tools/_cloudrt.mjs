// Reads the cloud layer's output target at the jet's centre over several frames (orbit-close setup).
import puppeteer from 'puppeteer-core';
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
const r = await p.evaluate(async () => {
  const S = window.__sim; S.applyGfx('max'); S.hud.visible = false; S.settings.shake = false; S.settings.runClock = false;
  const raf = () => new Promise((r) => requestAnimationFrame(() => r()));
  const { x, z } = S.geo.toXZ(47.30, 8.575); const base = S.post.cloudParams?.base ?? 1829;
  S.fdm.vel.set(0, 0, 0); S.fdm.pos.set(x, base - 200, z); S.fdm.quat.setFromEuler(new S.THREE.Euler(0.3, 2.6, 0, 'YXZ')); S.state.paused = true; S.setView('orbit');
  for (let i = 0; i < 25; i++) await raf();
  const v = new S.THREE.Vector3(); S.visual.root.getWorldPosition(v); v.project(S.camera);
  const f16 = (h) => { const s = (h & 0x8000) ? -1 : 1, e = (h >> 10) & 0x1f, m = h & 0x3ff; return e === 0 ? s * 6.1e-5 * (m / 1024) : e === 31 ? NaN : s * Math.pow(2, e - 15) * (1 + m / 1024); };
  const res = { frames: [] };
  for (let f = 0; f < 6; f++) {
    await raf();
    const rt = S.vclouds.outRT, w = rt.width, h = rt.height, cx = Math.round((v.x * 0.5 + 0.5) * w), cy = Math.round((v.y * 0.5 + 0.5) * h);
    const buf = new Uint16Array(9 * 9 * 4); S.renderer.readRenderTargetPixels(rt, cx - 4, cy - 4, 9, 9, buf);
    let nonEmpty = 0, maxA = 0, maxRgb = 0;
    for (let i = 0; i < 81; i++) { const a = f16(buf[i * 4 + 3]), rr = f16(buf[i * 4]); if (Math.abs(a - 1) > 1e-3 || rr > 1e-3) nonEmpty++; maxA = Math.max(maxA, 1 - a); maxRgb = Math.max(maxRgb, rr); }
    const cpz = S.camera.position.clone(); res.cam = res.cam || []; res.cam.push([+cpz.x.toFixed(3), +cpz.y.toFixed(3), +cpz.z.toFixed(3), +S.camera.quaternion.x.toFixed(5), +S.camera.quaternion.y.toFixed(5)]);
    res.frames.push({ nonEmpty, maxCloudAlpha: +maxA.toFixed(3), maxR: +maxRgb.toFixed(3) });
    res.size = [w, h, cx, cy];
  }
  res.ndc = [v.x, v.y, v.z];
  const cp = S.post.cloudParams; res.cp = { base: cp.base, top: cp.top, camAlt: cp.camAlt };
  return res;
});
console.log(JSON.stringify(r));
await b.close();
