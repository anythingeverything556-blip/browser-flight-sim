// One page load, one scene, several in-page variants -> PNGs. usage: node tools/_rain-session.mjs <outdir> <spec.json>
// spec: { scene: {...as _bench SCENES...}, variants: [{ name, js: "code run with S = window.__sim", frames: 3 }] }
import puppeteer from 'puppeteer-core';
import fs from 'node:fs';
const out = process.argv[2]; fs.mkdirSync(out, { recursive: true });
const spec = JSON.parse(fs.readFileSync(process.argv[3], 'utf8'));
const W = +(process.env.W || 800), H = +(process.env.H || 450), sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const b = await puppeteer.launch({ executablePath: '/usr/local/bin/google-chrome', headless: 'new', protocolTimeout: 3600000,
  args: ['--no-sandbox', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--disable-gpu-sandbox', '--ignore-gpu-blocklist', `--window-size=${W},${H}`] });
const p = await b.newPage(); await p.setViewport({ width: W, height: H });
p.on('pageerror', (e) => console.log('PAGEERR', e.message));
p.on('console', (m) => { const t = m.text(); if (m.type() === 'error' || /GLSL|shader|WebGL: INVALID/i.test(t)) console.log('CONSOLE', m.type(), t.slice(0, 400)); });
await p.goto(`http://127.0.0.1:${process.env.PORT || 5403}/?aircraft=${process.env.AC || 'f18c'}`, { waitUntil: 'domcontentloaded' });
await p.waitForFunction(() => window.__sim, { timeout: 240000 });
await p.click('#start-btn');
await p.waitForFunction(() => window.__sim.state.started && !window.__sim.state.pending && window.__sim.visual.loaded, { timeout: 400000 });
await sleep(3000);
const place = (sc, preset) => {
  const S = window.__sim;
  if (preset && S.gfxMode() !== preset) S.applyGfx(preset);
  if (preset) S.applyWeather(sc.wx, false);
  S.settings.runClock = false; S.settings.shake = false; S.hud.visible = false;
  S.env.hour = sc.hour;
  const { x, z } = S.geo.toXZ(sc.lat, sc.lon);
  let y = sc.alt; if (sc.agl) { const g = S.terrain.heightAt?.(sc.lat, sc.lon); if (Number.isFinite(g)) y = g + sc.alt; }
  S.fdm.pos.set(x, y, z); S.fdm.vel.set(0, 0, 0); if (S.visual.glassWater) { S.visual.glassWater.wet = 0; S.visual.glassWater.flow = 0; }
  S.fdm.quat.setFromEuler(new S.THREE.Euler(sc.pitch, sc.hdg, 0, 'YXZ'));
  if (sc.spd) S.fdm.vel.set(sc.spd, 0, 0).applyQuaternion(S.fdm.quat);
  if (sc.spd) { const g = S.visual.glassWater; if (g) { g.wet = 0.9; const q = Math.min(2.5, (sc.spd / 75) ** 2), fx = -1.7 * q, m = Math.hypot(fx, 0.55); g.dir.set(fx / m, 0.55 / m); g.flow = 1.7; } }
  S.state.paused = true; S.setView(sc.view);
};
const sc = spec.scene;
await p.evaluate(place, sc, spec.preset || 'max'); await sleep(6000); await p.evaluate(place, sc, null);
await p.evaluate(async () => { const S = window.__sim, t0 = performance.now(); let still = 0, last = ''; while (performance.now() - t0 < 60000) { await new Promise((r) => setTimeout(r, 1000)); const st = S.terrain.stats, k = `${st.visible}/${st.imgActive}/${st.demActive}`; if (st.imgActive === 0 && st.demActive === 0 && k === last) { if (++still >= 3) break; } else still = 0; last = k; } });
for (const v of spec.variants) {
  if (v.scene) { await p.evaluate(place, { ...sc, ...v.scene }, 'max'); await sleep(+(v.settle || 8000)); }
  await p.evaluate(async (js, frames) => {
    const S = window.__sim; await new Function('S', `return (async () => { ${js} })()`)(S);
    for (let i = 0; i < (frames || 3); i++) await new Promise((r) => requestAnimationFrame(r));
  }, v.js || '', v.frames);
  if (v.time) {
    const r = await p.evaluate(async () => {
      const S = window.__sim, post = S.post, gl = S.renderer.getContext(), orig = post.render, px = new Uint8Array(4), times = []; let n = 0;
      post.render = function (...a) { const t0 = performance.now(); orig.apply(this, a); gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px); if (++n > 3) times.push(performance.now() - t0); };
      try { while (times.length < 7) await new Promise((res) => requestAnimationFrame(res)); } finally { post.render = orig; }
      times.sort((a, c) => a - c); return times[3];
    });
    console.log('TIME', v.name, r.toFixed(0));
  }
  const shot = await p.evaluate(async () => { await new Promise((r) => requestAnimationFrame(r)); return window.__sim.renderer.domElement.toDataURL('image/png'); });
  fs.writeFileSync(`${out}/${v.name}.png`, Buffer.from(shot.split(',')[1], 'base64')); console.log('SHOT', v.name);
}
await b.close();
