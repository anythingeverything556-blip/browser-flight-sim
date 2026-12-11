// During the orbit-from-below turn: does the cloud layer's output (what the composite blends) touch the jet's pixels?
// Reads the whole cloud output target every frame and counts jet pixels (mask by hiding the jet) where it is not empty.
import puppeteer from 'puppeteer-core';
import fs from 'node:fs';
const out = process.argv[2] || 'crt2'; fs.mkdirSync(out, { recursive: true });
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
  const grab = () => { const el = S.renderer.domElement, c = window.__c || (window.__c = document.createElement('canvas')); c.width = el.width; c.height = el.height;
    const x = c.getContext('2d', { willReadFrequently: true }); x.drawImage(el, 0, 0); const d = x.getImageData(0, 0, c.width, c.height).data, l = new Float32Array(c.width * c.height);
    for (let i = 0; i < l.length; i++) l[i] = d[i * 4] * 0.299 + d[i * 4 + 1] * 0.587 + d[i * 4 + 2] * 0.114; return l; };
  const f16 = (h) => { const s = (h & 0x8000) ? -1 : 1, e = (h >> 10) & 0x1f, m = h & 0x3ff; return e === 0 ? s * 6.1e-5 * (m / 1024) : e === 31 ? NaN : s * Math.pow(2, e - 15) * (1 + m / 1024); };
  const { x, z } = S.geo.toXZ(47.30, 8.575); const base = S.post.cloudParams?.base ?? 1829;
  S.fdm.vel.set(0, 0, 0); S.fdm.pos.set(x, base - 250, z); S.fdm.quat.setFromEuler(new S.THREE.Euler(0.05, 2.6, 0, 'YXZ'));
  S.state.paused = true; S.setView('orbit'); S.rig.orbit.el = -0.35; S.rig.orbit.dist = 30; S.rig.orbit.az = 2.6;
  for (let i = 0; i < 25; i++) await raf();
  const frames = [];
  for (let f = 0; f < 8; f++) {
    S.rig.orbit.az += 0.008;
    S.visual.root.visible = false; S.post.dbg.clouds = true; await raf(); const noJet = grab();
    S.visual.root.visible = true; await raf(); const withJet = grab(); S.post.dbg.clouds = false; await raf(); const comp = grab(); S.post.dbg.clouds = true; await raf(); const ctrl = grab(); S.post.dbg.clouds = false;
    const cw = S.renderer.domElement.width, ch = S.renderer.domElement.height;
    const rt = S.vclouds.outRT, w = rt.width, h = rt.height, buf = new Uint16Array(w * h * 4); S.renderer.readRenderTargetPixels(rt, 0, 0, w, h, buf);
    let noise = 0, shown = 0, jet = 0, touched = 0, inner = 0, innerTouched = 0, maxA = 0;
    for (let yy = 0; yy < ch; yy++) for (let xx = 0; xx < cw; xx++) {
      const i = yy * cw + xx; if (Math.abs(withJet[i] - noJet[i]) <= 14) continue; jet++;
      // canvas rows run top-down, render targets bottom-up
      const tx = Math.min(w - 1, Math.floor(xx * w / cw)), ty = Math.min(h - 1, Math.floor((ch - 1 - yy) * h / ch)), j = (ty * w + tx) * 4;
      const a = f16(buf[j + 3]), rr = f16(buf[j]); const t = Math.abs(a - 1) > 2e-3 || rr > 2e-3;
      if (t) { touched++; maxA = Math.max(maxA, 1 - a); }
      if (Math.abs(comp[i] - withJet[i]) > 8) shown++; if (Math.abs(ctrl[i] - withJet[i]) > 8) noise++;
      // interior: all 4 neighbours (2 px away) also jet
      const nb = [i - 2, i + 2, i - 2 * cw, i + 2 * cw].every((q) => q >= 0 && q < withJet.length && Math.abs(withJet[q] - noJet[q]) > 14);
      if (nb) { inner++; if (t) innerTouched++; }
    }
    frames.push({ noise, shown, jet, touched, inner, innerTouched, maxA: +maxA.toFixed(3) });
    if (f === 0) { const c = window.__c, ctx = c.getContext("2d"), im = ctx.createImageData(cw, ch); for (let i = 0; i < comp.length; i++) { const m = Math.abs(withJet[i] - noJet[i]) > 14, s = m && Math.abs(comp[i] - withJet[i]) > 8, g = withJet[i] * 0.5; im.data[i*4] = s ? 255 : g + (m ? 50 : 0); im.data[i*4+1] = s ? 255 : g; im.data[i*4+2] = s ? 0 : g; im.data[i*4+3] = 255; } ctx.putImageData(im, 0, 0); window.__dbgImg = c.toDataURL("image/png"); }
  }
  return { frames, march: S.vclouds._skip, img: window.__dbgImg };
});
fs.writeFileSync(`${out}/shown.png`, Buffer.from(r.img.split(",")[1], "base64")); delete r.img; console.log("CLOUDRT2", JSON.stringify(r));
await b.close();
