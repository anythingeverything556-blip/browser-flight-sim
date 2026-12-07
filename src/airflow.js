import * as THREE from 'three';
import { FX_LAYER } from './layers.js';
import { HORNET_NOZZLES } from './f18c-reheat.js';

// Visible airflow around the jet, driven by what the flight model says the air is doing:
//  * wingtip and chine vortices: vortex cores drop below the dew point and show as vapour ropes once the wing is loaded (high angle of
//    attack or load factor) in humid air at low level, like the vapour streaming off a delta wing on landing or in a hard turn;
//  * engine contrails: the exhaust freezes into ice trails in cold air (about 7 to 16 km), longer and denser the more humid it is;
//  * transonic condensation: a vapour sheath that forms over the wing and fuselage around Mach 1 in humid air, where the air expands
//    and cools (the Prandtl-Glauert cloud).
// Trails are particles left in the air, so they hang where the jet passed, are blown by the wind and spread as they age.
const VERT = `
#include <common>
#include <logdepthbuf_pars_vertex>
attribute float aA, aS, aR;
uniform float uPx; varying float vA, vR;
void main() {
  vec4 mv = modelViewMatrix * vec4(position, 1.0);
  gl_Position = projectionMatrix * mv;
  float z = max(-mv.z, 0.2), px = aS * uPx * projectionMatrix[1][1] / z;
  gl_PointSize = clamp(px, 0.0, 420.0);
  vA = aA * smoothstep(0.0, 1.0, z / max(aS * 1.5, 1.0)) * step(0.6, px);
  vR = aR;
  #include <logdepthbuf_vertex>
}`;
const FRAG = `
#include <common>
#include <logdepthbuf_pars_fragment>
uniform vec3 uCol; varying float vA, vR;
float h2(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
float n2(vec2 p) { vec2 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f); return mix(mix(h2(i), h2(i + vec2(1, 0)), f.x), mix(h2(i + vec2(0, 1)), h2(i + vec2(1, 1)), f.x), f.y); }
void main() {
  #include <logdepthbuf_fragment>
  vec2 q = gl_PointCoord * 2.0 - 1.0; float c = cos(vR * 6.2832), s = sin(vR * 6.2832); q = mat2(c, -s, s, c) * q;
  float r = length(q); if (r > 1.0) discard;
  float w = n2(q * 3.0 + vR * 17.0) * 0.6 + n2(q * 7.0 + vR * 5.0) * 0.4;
  float a = (1.0 - smoothstep(0.2 + 0.35 * w, 1.0, r)) * (0.5 + 0.7 * w) * vA;
  if (a < 0.003) discard;
  gl_FragColor = vec4(uCol * (0.82 + 0.28 * w), a);
}`;

const D2R = Math.PI / 180, sm = (a, b, x) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };

// Native Hornet model axes (+Z forward, +X port), not the Blackbird's.
const hornetTips = [[5.68,.24,-2.58],[-5.68,.24,-2.58]];
const hornetLEX = [[1.06,.57,2.28],[-1.06,.57,2.28]];
const hornetExhaust = HORNET_NOZZLES.map(([x,y,z])=>[x,y,z-.18]);
const hornetSpots = [[0,.55,1.1,2.25],[1.25,.52,.7,2.85],[-1.25,.52,.7,2.85],[2.1,.52,-.6,3.2],[-2.1,.52,-.6,3.2],[2.5,.45,-1.5,2.65],[-2.5,.45,-1.5,2.65],[0,.35,-3.65,2.65]];

export class Airflow {
  constructor(scene) {
    this.N = 6000; this.i = 0;
    const N = this.N;
    this.abs = new Float64Array(N * 3); this.rel = new Float32Array(N * 3); this.vel = new Float32Array(N * 3);
    this.age = new Float32Array(N).fill(1e9); this.life = new Float32Array(N).fill(1); this.s0 = new Float32Array(N); this.s1 = new Float32Array(N); this.a0 = new Float32Array(N); this.drag = new Float32Array(N); this.sink = new Float32Array(N);
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(this.rel, 3));
    g.setAttribute('aA', new THREE.BufferAttribute(new Float32Array(N), 1)); g.setAttribute('aS', new THREE.BufferAttribute(new Float32Array(N), 1));
    g.setAttribute('aR', new THREE.BufferAttribute(Float32Array.from({ length: N }, () => Math.random()), 1));
    this.mat = new THREE.ShaderMaterial({ transparent: true, depthWrite: false, toneMapped: false, blending: THREE.CustomBlending, blendEquation: THREE.AddEquation, blendSrc: THREE.SrcAlphaFactor, blendDst: THREE.OneMinusSrcAlphaFactor, blendSrcAlpha: THREE.OneFactor, blendDstAlpha: THREE.OneFactor, uniforms: { uPx: { value: 500 }, uCol: { value: new THREE.Color(0.9, 0.93, 1) } }, vertexShader: VERT, fragmentShader: FRAG });
    g.setDrawRange(0, 0); this.nLive = 0; this.iDone = 0; this.lo0 = N; this.hi0 = -1;
    this.pts = new THREE.Points(g, this.mat); this.pts.frustumCulled = false; this.pts.renderOrder = 8; scene.add(this.pts); this.g = g;
    this.em = { tipL: {}, tipR: {}, chL: {}, chR: {}, nzL: {}, nzR: {} };
    this.p = new THREE.Vector3(); this.q = new THREE.Vector3(); this.v = new THREE.Vector3();
    this.gv = null; this.sprites = null; this.force = null; this.state = { vortex: 0, contrail: 0, mach: 0 };
  }

  clear() { this.age.fill(1e9); this.nLive = 1; for (const k in this.em) this.em[k] = {}; }

  emit(x, y, z, vx, vy, vz, life, s0, s1, a0, drag, sink = 0) {
    const k = this.i++ % this.N, j = k * 3;
    this.abs[j] = x; this.abs[j + 1] = y; this.abs[j + 2] = z; this.vel[j] = vx; this.vel[j + 1] = vy; this.vel[j + 2] = vz;
    this.age[k] = 0; this.life[k] = life; this.s0[k] = s0; this.s1[k] = s1; this.a0[k] = a0; this.drag[k] = drag; this.sink[k] = sink;
  }

  // lay puffs every `spacing` metres along the path the emitter travelled this frame
  trail(e, p, spacing, fn) {
    if (!e.last) { e.last = p.clone(); e.acc = 0; return; }
    const d = p.distanceTo(e.last);
    if (d > 3000 || d < 1e-4) { e.last.copy(p); e.acc = 0; return; }
    let need = spacing - e.acc, n = 0;
    while (need <= d && n++ < 60) { const t = need / d; fn(e.last.x + (p.x - e.last.x) * t, e.last.y + (p.y - e.last.y) * t, e.last.z + (p.z - e.last.z) * t); need += spacing; }
    e.acc = d - (need - spacing); e.last.copy(p);
  }

  // c: { fdm, model, camWorld, humidity, daylight, px, geoVersion, wind: {x, z} m/s }
  update(dt, c) {
    const { fdm, model, camWorld: cw } = c, out = fdm.out || {}, V = out.V || 0;
    if (c.geoVersion !== this.gv) { this.gv = c.geoVersion; this.clear(); }
    this.mat.uniforms.uPx.value = c.px;
    this.mat.uniforms.uCol.value.setRGB(0.93, 0.95, 1).multiplyScalar(0.07 + 0.93 * c.daylight);
    const hornet=c.airframe==='f18c';
    const alt = fdm.pos.y, H = Math.min(1, Math.max(0, c.humidity)), F = this.force || {};
    const alphaDeg = Math.abs(out.alpha || 0) / D2R, nz = out.nz || 1, M = out.M || 0, thr = fdm.crashed ? 0 : Math.max(0.25, fdm.throttle);
    // strengths 0..1
    const lowAir = 1 - sm(4500, 9000, alt);
    const flying=!fdm.onGround&&!fdm.crashed;
    const vortex = F.vortex ?? Math.min(1, H * lowAir * (0.85 * sm(3.5, 12, alphaDeg) + 0.6 * sm(1.5, 3.2, nz)) * sm(35, 70, V) * Number(flying));
    const cold = hornet?sm(7300,10100,alt):sm(6500,9500,alt);
    const contrail = F.contrail ?? Math.min(1,(0.25+0.75*H)*cold*(1-sm(15000,19500,alt))*thr*Number(V>60&&flying));
    const mach = F.mach ?? Math.min(1,H*lowAir*Math.exp(-(((M-1)/(hornet ? .055 : .085))**2))*(hornet ? .95 : 1.4)*Number(flying));
    Object.assign(this.state, { vortex, contrail, mach });
    if (dt > 0 && model) {
      (model.parent || model).updateMatrixWorld(true); // this frame's root position, not last frame's render
      const at = (x, y, z) => this.p.set(x, y, z).applyMatrix4(model.matrixWorld).add(cw);
      const vel = fdm.vel, sp = Math.max(V, 1), em = this.em;
      // wingtip vortex ropes: thin, bright, tight; left in the air where the tip passed
      if (vortex > 0.04) {
        const sx = Math.max(1.4, sp * 0.012); // dense enough that the puffs overlap into one continuous rope
        const tips=hornet?hornetTips:[[-11,2.05,-8.45],[-11,2.05,8.45]];
        const lex=hornet?hornetLEX:[[3,2.55,-1.575],[3,2.55,1.575]];
        for(const [i,key] of ['tipL','tipR'].entries())this.trail(em[key],at(...tips[i]),sx,(x,y,z)=>
          this.emit(x,y,z,vel.x*.05,vel.y*.05+.18,vel.z*.05,3+3*vortex,.46,hornet?1.8+3.2*vortex:3.5+4*vortex,.20*vortex,.6));
        for(const [i,key] of ['chL','chR'].entries())this.trail(em[key],at(...lex[i]),sx*.63,(x,y,z)=>
          this.emit(x,y,z,vel.x*.82,vel.y*.82,vel.z*.82,1.1+.9*vortex,.64,hornet?2.1:3.2,.16*vortex,3.2));
      } else { em.tipL.last = em.tipR.last = em.chL.last = em.chR.last = null; }
      // engine contrails: wide, slow to fade, they hang and spread
      if (contrail > 0.04) {
        const sx = Math.max(16, sp * 0.034);
        for(const [i,key] of ['nzL','nzR'].entries()){
          if(hornet&&!fdm.engines?.[i]?.lit){em[key].last=null;continue;}
          const origin=hornet?hornetExhaust[i]:[-14.2,2.2,i?4.3:-4.3];
          const spread=hornet?1.35:3;
          this.trail(em[key],at(...origin),hornet?Math.max(3.4,sp*.016):sx,(x,y,z)=>
            this.emit(x+(Math.random()-.5)*spread,y+(Math.random()-.5)*spread,z+(Math.random()-.5)*spread,
              (Math.random()-.5)*2+(c.wind?.x||0)*.24,(Math.random()-.5)*.6-.35,(Math.random()-.5)*2+(c.wind?.z||0)*.24,
              hornet?14+45*H*contrail:30+20*contrail,hornet?5.5:9,hornet?21+32*contrail:60+40*contrail,(hornet?.54:.30)*contrail,.3,.24));
        }
      } else { em.nzL.last = em.nzR.last = null; }
    }
    // age and move the puffs
    const emitted = this.i !== this.iDone; this.iDone = this.i;
    if (this.nLive || emitted) {
      const at = this.g.attributes, A = at.aA.array, S = at.aS.array; let lo = this.N, hi = -1;
      for (let k = 0; k < this.N; k++) {
        const j = k * 3;
        if (this.age[k] >= this.life[k]) { A[k] = 0; this.rel[j] = this.rel[j + 1] = this.rel[j + 2] = 0; continue; }
        this.age[k] += dt; const f = Math.min(1, this.age[k] / this.life[k]), dr = Math.exp(-dt * this.drag[k]);
        this.vel[j] *= dr; this.vel[j + 1] = this.vel[j + 1] * dr - this.sink[k] * dt; this.vel[j + 2] *= dr;
        this.abs[j] += this.vel[j] * dt; this.abs[j + 1] += this.vel[j + 1] * dt; this.abs[j + 2] += this.vel[j + 2] * dt;
        this.rel[j] = this.abs[j] - cw.x; this.rel[j + 1] = this.abs[j + 1] - cw.y; this.rel[j + 2] = this.abs[j + 2] - cw.z;
        A[k] = this.a0[k] * Math.pow(1 - f, 1.3) * Math.min(1, this.age[k] / Math.min(0.25, 0.04 * this.life[k])); S[k] = this.s0[k] + (this.s1[k] - this.s0[k]) * Math.sqrt(f);
        if (k < lo) lo = k; hi = k;
      }
      this.nLive = hi >= 0 ? 1 : 0;
      const ul = Math.min(lo, this.lo0), uh = Math.max(hi, this.hi0);
      if (uh >= ul) for (const a of [at.position, at.aA, at.aS]) { a.clearUpdateRanges(); a.addUpdateRange(ul * a.itemSize, (uh - ul + 1) * a.itemSize); a.needsUpdate = true; }
      this.lo0 = lo; this.hi0 = hi; this.g.setDrawRange(lo, hi >= lo ? hi - lo + 1 : 0);
    }
    this.updateSprites(model, c);
  }

  // transonic condensation: soft vapour sheets lying over the wing, tail and nacelles, attached to the airframe
  updateSprites(model, c) {
    if (!model) return;
    if (!this.sprites) {
      // four soft cloud-like patches. The old single 128 px texture had gradients running to its edge, so every sprite showed a hard square outline
      // ("boxy"): each patch is now faded to zero toward its border with a radial mask, and the four differ so the sheets do not repeat.
      const texs = [];
      for (let v = 0; v < 4; v++) {
        const cv = document.createElement('canvas'); cv.width = cv.height = 256; const x = cv.getContext('2d');
        for (let k = 0; k < 70; k++) {
          const a = Math.random() * 6.2832, d = Math.pow(Math.random(), 0.7) * 78, px = 128 + Math.cos(a) * d * (1.15 + 0.3 * Math.sin(v)), py = 128 + Math.sin(a) * d * 0.8, r = 16 + Math.random() * 38, g = x.createRadialGradient(px, py, 0, px, py, r);
          g.addColorStop(0, 'rgba(255,255,255,0.17)'); g.addColorStop(0.55, 'rgba(255,255,255,0.07)'); g.addColorStop(1, 'rgba(255,255,255,0)'); x.fillStyle = g; x.fillRect(px - r, py - r, r * 2, r * 2);
        }
        x.globalCompositeOperation = 'destination-in';
        const m = x.createRadialGradient(128, 128, 0, 128, 128, 126); m.addColorStop(0, 'rgba(0,0,0,1)'); m.addColorStop(0.55, 'rgba(0,0,0,0.85)'); m.addColorStop(1, 'rgba(0,0,0,0)'); x.fillStyle = m; x.fillRect(0, 0, 256, 256);
        const t = new THREE.CanvasTexture(cv); t.colorSpace = THREE.SRGBColorSpace; texs.push(t);
      }
      this.sprites = [];
      const spots = c.airframe==='f18c'?hornetSpots:[[-3, 2.55, 1.6, 5], [-3, 2.55, -1.6, 5], [-6.5, 2.4, 3.2, 6], [-6.5, 2.4, -3.2, 6], [-9, 2.4, 2.2, 5], [-9, 2.4, -2.2, 5], [-7, 3.1, 4.3, 4.5], [-7, 3.1, -4.3, 4.5], [1.5, 2.9, 0.9, 4], [1.5, 2.9, -0.9, 4], [-11.5, 2.2, 6, 5], [-11.5, 2.2, -6, 5], [8, 3.5, 0, 3.5]];
      for (const [x, y, z, sc] of spots) {
        const sp = new THREE.Sprite(new THREE.SpriteMaterial({ map: texs[Math.floor(Math.random() * texs.length)], transparent: true, depthWrite: false, opacity: 0, color: 0xffffff, toneMapped: false, blending: THREE.CustomBlending, blendEquation: THREE.AddEquation, blendSrc: THREE.SrcAlphaFactor, blendDst: THREE.OneMinusSrcAlphaFactor, blendSrcAlpha: THREE.OneFactor, blendDstAlpha: THREE.OneFactor }));
        sp.position.set(x, y, z); sp.scale.setScalar(sc); sp.userData.base = sc; sp.userData.ph = Math.random() * 6; sp.material.rotation = Math.random() * 6.28; sp.renderOrder = 7; sp.visible = false; sp.layers.set(FX_LAYER); model.add(sp); this.sprites.push(sp);
      }
    }
    const m = c.cockpit?0:this.state.mach, t = performance.now() / 1000, day = 0.1 + 0.9 * c.daylight;
    for (const sp of this.sprites) {
      sp.visible = m > 0.02; if (!sp.visible) continue;
      const flick = 0.75 + 0.25 * Math.sin(t * 3.1 + sp.userData.ph);
      sp.material.opacity = Math.min(0.55, m * flick * 0.7); sp.material.color.setScalar(day); sp.scale.setScalar(sp.userData.base * (0.9 + 0.2 * Math.sin(t * 1.7 + sp.userData.ph)));
    }
  }
}
