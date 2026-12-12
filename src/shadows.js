import * as THREE from 'three';
import { stat } from './workstats.js';
import { isReversed } from './depth.js';
import { subsetScene } from './layers.js';

// the jet is drawn into the finest cascade only (every frame, so its shadow never lags); in the coarser cascades it was redrawn every 2 to 90 frames while it
// moved 100-300 m/s, so its shadow on the ground stood still and then jumped. Above ~130 m a smooth contact shadow takes over (aircraft.js).
const AC_SHADOW_LAYER = 3,
  SHADOW_LAYER = 2,
  SHADOW_UNIFORMS = {
    uSh0: { value: null },
    uSh1: { value: null },
    uSh2: { value: null },
    uShM0: { value: new THREE.Matrix4() },
    uShM1: { value: new THREE.Matrix4() },
    uShM2: { value: new THREE.Matrix4() },
    uShP: { value: new THREE.Vector4(0, 1, 2, 0) },
    uShB: { value: new THREE.Vector4() },
    uShZ: { value: new THREE.Vector3() },
    uShSun: { value: new THREE.Vector3(0, 1, 0) },
  },
  sd = `
#ifdef WORLD_SHADOWS
uniform highp sampler2DShadow uSh0, uSh1, uSh2;
uniform mat4 uShM0, uShM1, uShM2;
uniform vec4 uShP, uShB; uniform vec3 uShZ, uShSun;
// FableFlight common.wgsl shadow_world (MIT, Copyright 2026 Rolandjg):
// 3x3 comparison filtering and a texel-scaled normal/light-direction bias.
float wsPcf(highp sampler2DShadow m, vec3 c, float t) {
  float sh = 0.0;
  for (int j = -1; j <= 1; j++) for (int i = -1; i <= 1; i++)
    sh += texture(m, vec3(c.xy + vec2(float(i), float(j)) * t, c.z));
  return sh / 9.0;
}
bool wsIn(vec3 c) { return all(greaterThan(c, vec3(0.004, 0.004, 0.0))) && all(lessThan(c, vec3(0.996, 0.996, 1.0))); }
vec3 wsCoord(mat4 m, vec3 rel, vec3 n, float texel, float bias) {
  vec3 c = (m * vec4(rel + n * texel * 1.8 + uShSun * texel * 0.8, 1.0)).xyz;
  c.z -= bias; return c;
}
float wsEdge(vec3 c) {
  return smoothstep(0.0, 0.08, min(min(c.x, 1.0 - c.x), min(c.y, 1.0 - c.y)));
}
// rel: camera-relative world position (curvature applied), n: unit world normal. 1 = sunlit, 0 = shadowed.
float worldShadow(vec3 rel, vec3 n) {
  if (uShP.x < 0.5 || uShP.w <= 0.0) return 1.0;
  float d = length(rel);
  if (d > uShP.z) return 1.0;
  // cascades blend into the next one across the outer 8 % of their map, so the edge of a cascade is not a visible seam that crawls
  float s = 1.0;
  vec3 c0 = wsCoord(uShM0, rel, n, uShB.y, uShZ.x);
  if (wsIn(c0)) {
    s = wsPcf(uSh0, c0, uShB.x);
    float w = wsEdge(c0);
    if (w < 1.0) {
      float outer = 1.0;
      if (uShP.x > 1.5) {
        vec3 c1 = wsCoord(uShM1, rel, n, uShB.z, uShZ.y);
        if (wsIn(c1)) outer = wsPcf(uSh1, c1, uShB.x);
      }
      s = mix(outer, s, w);
    }
  } else if (uShP.x > 1.5) {
    vec3 c1 = wsCoord(uShM1, rel, n, uShB.z, uShZ.y);
    bool in1 = wsIn(c1);
    float w = in1 ? wsEdge(c1) : 0.0;
    if (in1) s = wsPcf(uSh1, c1, uShB.x);
    if (w < 1.0) {
      float outer = 1.0;
      if (uShP.x > 2.5) {
        vec3 c2 = wsCoord(uShM2, rel, n, uShB.w, uShZ.z);
        if (wsIn(c2)) outer = wsPcf(uSh2, c2, uShB.x);
      }
      s = mix(outer, s, w);
    }
  }
  return mix(1.0, s, (1.0 - smoothstep(uShP.y, uShP.z, d)) * uShP.w);
}
#else
float worldShadow(vec3 rel, vec3 n) { return 1.0; }
#endif
`,
  Nb = new THREE.Matrix4().set(0.5, 0, 0, 0.5, 0, 0.5, 0, 0.5, 0, 0, 0.5, 0.5, 0, 0, 0, 1),
  // reversed depth: clip z is already 0..1 (1 nearest the sun), so z passes through; the compare is >= and the bias moves toward the sun (uShZ < 0)
  NbR = new THREE.Matrix4().set(0.5, 0, 0, 0.5, 0, 0.5, 0, 0.5, 0, 0, 1, 0, 0, 0, 0, 1),
  qp = 900;
class WorldShadows {
  constructor(t, e, exclusiveRoots = false) {
    this.roots = t;
    this.rev = isReversed(e);
    // In the sim these roots own every object on the two world-shadow layers.
    // Keep the source hierarchy (and its matrices) intact; the shadow scene just
    // borrows its root list. Don't walk the terrain, sky or airport lights again
    // for each cascade: they cannot cast into these depth maps.
    this.casterScene = exclusiveRoots ? subsetScene(t) : null;
    const n = new THREE.DepthTexture(1, 1, 1015);
    ((n.compareFunction = this.rev ? 518 : 515),
      (n.minFilter = n.magFilter = 1006),
      (this.dummy = new THREE.WebGLRenderTarget(1, 1, { depthTexture: n, format: 1028, generateMipmaps: !1 })));
    const i = e.getRenderTarget();
    (e.setRenderTarget(this.dummy), e.clear(!0, !0, !1), e.setRenderTarget(i));
    for (const r of ['uSh0', 'uSh1', 'uSh2']) SHADOW_UNIFORMS[r].value = n;
    ((this.count = 0),
      (this.size = 0),
      (this.splits = []),
      (this.cams = [0, 1, 2].map((i) => {
        const r = new THREE.OrthographicCamera();
        r._reversedDepth = this.rev; // three flips it at the first draw; set up front so a cascade with nothing drawn still gets the matching matrix
        r.layers.set(SHADOW_LAYER); if (i === 0) r.layers.enable(AC_SHADOW_LAYER);
        return r;
      })),
      (this.rts = []),
      (this.active = !1),
      (this.maxScale = 0),
      (this._q = new THREE.Quaternion()),
      (this._qi = new THREE.Quaternion()),
      (this._v = new THREE.Vector3()),
      (this._f = new THREE.Vector3()),
      (this._swap = []),
      (this.frame = 0),
      (this.mats = [new THREE.Matrix4(), new THREE.Matrix4(), new THREE.Matrix4()]),
      (this.ats = [new THREE.Vector3(), new THREE.Vector3(), new THREE.Vector3()]),
      (this._m = new THREE.Matrix4()),
      (this.fresh = [!1, !1, !1]),
      (this.lastFrame = [0, 0, 0]),
      (this.sunAt = [new THREE.Vector3(), new THREE.Vector3(), new THREE.Vector3()]),
      (this.sigAt = [0, 0, 0]),
      (this.R = [0, 0, 0]),
      (this.fwdAt = [new THREE.Vector3(), new THREE.Vector3(), new THREE.Vector3()]),
      (this.fovAt = [0, 0, 0]),
      (this.stats = { drawn: 0, skipped: 0 }),
      (this._sig = undefined),
      (this._defer1 = 0), (this._defer2 = 0), (this._scaleDirty = [!1, !1, !1]));
  }
  // cheap signature of what the casters are: changes when a tile, tree chunk or building mesh is added, removed or shown/hidden
  casterSig() {
    let n = 0;
    for (const r of this.roots) {
      for (const c of r.children) n = (n + (c.visible ? 1 + (c.children.length << 8) + (((c.layers?.mask ?? 1) >>> 0) * 7) : 0)) % 2147483647;
      n = (n * 31 + r.children.length) % 2147483647;
    }
    return n;
  }
  invalidate(cascade0Only = true) {
    this._sig = undefined;
    this.fresh[0] = false;
    if (!cascade0Only) { this.fresh[1] = false; this.fresh[2] = false; }
    this.lastFrame[0] = -999;
  }
  // Does cascade E need to be drawn again? A cascade is a depth map of fixed world geometry snapped to its texel grid, and the stale path
  // below already shifts it exactly with the camera, so it only has to be redrawn when something it shows has really changed:
  //   - the camera got close to the edge of what it covers, - the sun moved by more than a fraction of a texel over a caster height,
  //   - the set of casters changed (rate limited), - the moving aircraft may be in it (the two inner cascades, near the ground).
  needsRefresh(E, cam, sunDir, sig, agl, fwd, fov) {
    if (!this.fresh[E] || this.every === 0) return true;
    const age = this.frame - this.lastFrame[E], R = this.R[E], k = this.every || 1;
    // Above ~130 m the aircraft's ground shadow is taken over by the smooth contact shadow
    // (aircraft.js), so cascade 0 stops the every-2-frame redraw at cruise; the relaxed age
    // still refreshes immediately through the edge/sun/view/caster checks below.
    if (age >= (E === 0 ? (agl >= 130 ? 24 : agl >= 45 ? 2 : 1) : E === 1 ? 36 : 120) * k) return true;
    if (E === 0 && agl < 45) return true; // keep the aircraft's close runway shadow current
    if (cam.distanceToSquared(this.ats[E]) > ((agl < 45 ? 0.05 : 0.08) * R) ** 2) return true;
    // the slices follow where the camera looks: a head turn or a zoom moves what must be covered
    if (fwd.dot(this.fwdAt[E]) < 0.9992 || Math.abs(fov - this.fovAt[E]) > 0.5) return true;
    if (sunDir.dot(this.sunAt[E]) < Math.cos(0.5 * (2 * R / this.size) / 80)) return true;
    if (sig !== this.sigAt[E] && age >= (E === 1 ? 4 : 8) * k) return true;
    return false;
  }
  configure(t, e, n) {
    if (!this._rtPool) this._rtPool = new Map();
    if (((this.count = t), (this.splits = n), e !== this.size)) {
      if (this.rts.length && this.size) this._rtPool.set(this.size, this.rts);
      this.rts = this._rtPool.get(e) || [];
      this.size = e;
    }
    this._staggerInit = this.frame > 0;
    for (this.fresh = [!1, !1, !1]; this.rts.length < t;) {
      const r = new THREE.DepthTexture(e, e, 1015);
      ((r.compareFunction = this.rev ? 518 : 515),
        (r.minFilter = r.magFilter = 1006),
        this.rts.push(
          new THREE.WebGLRenderTarget(e, e, { depthTexture: r, format: 1028, type: 1009, generateMipmaps: !1 }),
        ));
    }
    const i = SHADOW_UNIFORMS;
    (['uSh0', 'uSh1', 'uSh2'].forEach((r) => {
      i[r].value = this.dummy.depthTexture;
    }),
      t || ((i.uShP.value.x = 0), (this.active = !1)));
  }
  update(t, e, n, i, r, a, aircraftAgl = r, deferOuter = false) {
    const l = SHADOW_UNIFORMS,
      h = l.uShP.value,
      // fade the shadows out between 4.2 and 6 km above the ground instead of switching them off at 6 km
      u = THREE.MathUtils.smoothstep(a.y, 0, 0.08) * (1 - THREE.MathUtils.smoothstep(r, 4200, 6000));
    if (((this.active = this.count > 0 && u > 0.002), !this.active)) {
      ((h.x = 0), (this.fresh = [!1, !1, !1]));
      return;
    }
    this.frame++;
    l.uShSun.value.copy(a);
    // cascade size follows altitude in steps: a size that changed every frame would defeat the texel snapping and make shadows crawl
    // with hysteresis: climbing past a step grows the cascades at once (they must still cover the view), but they only shrink again once
    // well below it, so hovering around a step height cannot flip the whole shadow map between two scales every frame
    const kRaw = Math.log(Math.max(1, r / 150)) / Math.log(1.3);
    let kStep = this._k === undefined ? Math.ceil(kRaw) : this._k;
    if (kRaw > kStep || kRaw < kStep - 1.7) kStep = Math.ceil(kRaw);
    if (kStep !== this._k) {
      const had = this._k !== undefined && this.fresh[0] && (this.count < 2 || this.fresh[1]);
      this._k = kStep;
      // Stagger altitude-band scale shifts across consecutive frames when valid shadow maps already exist
      // so crossing an altitude threshold never draws all 3 cascades in one frame.
      if (had) { this._scaleDirty = [!0, !0, !0]; }
      else { this.fresh = [!1, !1, !1]; this._scaleDirty = [!1, !1, !1]; }
    }
    const f = this.maxScale > 0 ? Math.min(this.maxScale, Math.pow(1.3, kStep)) : Math.pow(1.3, kStep),
      d = [];
    for (let E = 0; E < this.count; E++) d.push(Math.min(1e4, this.splits[E] * f));
    // Aircraft cast only into cascade 0: ensure cascade 0 covers orbit camera + low-sun shadow near the ground.
    if (this.count > 1 && aircraftAgl < 130 && d[0] < 120) {
      d[0] = Math.min(d[1] * 0.85, 120);
    }
    const p = Math.tan(THREE.MathUtils.degToRad(n.fov) / 2),
      v = p * n.aspect,
      y = v * v + p * p,
      x = this._f.set(0, 0, -1).applyQuaternion(n.quaternion),
      g = this.cams[0];
    (g.position.copy(a),
      g.up.set(0, 1, 0),
      Math.abs(a.y) > 0.99 && g.up.set(0, 0, 1),
      g.lookAt(0, 0, 0),
      this._q.copy(g.quaternion),
      this._qi.copy(this._q).invert());
    const _ = this._swap, need = [];
    _.length = 0;
    // the caster signature walks every root's children; sampling it at most every 4th frame keeps the per-frame cost flat on
    // caster-heavy scenes (a changed set is rate limited by the refresh cadence anyway, so 3 stale frames cost nothing)
    const sig = this._sig !== undefined && this.frame % 4 !== 0 ? this._sig : (this._sig = this.casterSig());
    const kCad = this.every || 1;
    for (let E = 0; E < this.count; E++) need.push((this._scaleDirty && this._scaleDirty[E]) || this.needsRefresh(E, i, a, sig, aircraftAgl, x, n.fov));
    // When a PMREM cubemap refresh ran on this frame, shift non-overdue outer cascades by 1 frame (camera-shift matrix keeps them exact).
    if (deferOuter) {
      if (this.count > 1 && need[1] && this.fresh[1] && this.frame - this.lastFrame[1] < 120 * kCad) need[1] = false;
      if (this.count > 2 && need[2] && this.fresh[2] && this.frame - this.lastFrame[2] < 240 * kCad) need[2] = false;
    }
    // Pace steady-state shadow updates to at most 1 cascade per frame when outer cascades are already fresh and not overdue.
    if (this.count > 1 && need[0] && need[1] && this.fresh[1]) {
      if (this._defer1 >= 1) this._defer1 = 0;
      else if (this.frame - this.lastFrame[1] < 120 * kCad) { need[1] = false; this._defer1 = 1; }
    } else if (need[1]) this._defer1 = 0;
    if (this.count > 2 && (need[0] || need[1]) && need[2] && this.fresh[2]) {
      if (this._defer2 >= 2) this._defer2 = 0;
      else if (this.frame - this.lastFrame[2] < 240 * kCad) { need[2] = false; this._defer2 = (this._defer2 || 0) + 1; }
    } else if (need[2]) this._defer2 = 0;
    // After a live graphics-mode switch, render at most 1 uninitialized cascade per frame to avoid a 3-cascade spike.
    if (this._staggerInit) {
      let picked = false, anyStale = false;
      for (let E = 0; E < this.count; E++) {
        if (!this.fresh[E]) anyStale = true;
        if (need[E]) {
          if (picked) need[E] = false;
          else picked = true;
        }
      }
      if (!anyStale) this._staggerInit = false;
    }
    if (this._scaleDirty) for (let E = 0; E < this.count; E++) if (need[E]) this._scaleDirty[E] = false;
    const refresh = need.includes(true);
    const casterScene = this.casterScene && this.roots.every(root => root.parent === e) ? this.casterScene : e;
    if (refresh) {
      if (casterScene !== e) for (const root of this.roots) if (root.visible) root.updateWorldMatrix(true, true);
      const selected = (need[0] ? 1 << AC_SHADOW_LAYER : 0) | (1 << SHADOW_LAYER);
      for (const E of this.roots)
        E.traverseVisible((A) => {
          if ((A.layers.mask & selected) && A.userData.casterMat) { _.push(A, A.material); A.material = A.userData.casterMat; }
        });
    }
    const w = refresh ? t.getRenderTarget() : null, ac = t.autoClear,
      b = t.shadowMap.autoUpdate, dirty = t.shadowMap.needsUpdate;
    // Only the depth texture is sampled. Clear it once per cascade; don't
    // clear unused color or let a shadow pass consume the main scene's redraw.
    if (refresh) { t.autoClear = false; t.shadowMap.autoUpdate = false; t.shadowMap.needsUpdate = false; }
    let S = n.near;
    try { for (let E = 0; E < this.count; E++) {
      const A = S,
        D = d[E];
      S = D * 0.9;
      if (!need[E]) {
        // a cascade that is not redrawn this frame is still correct in world space, but its matrix is relative to where the camera was
        // when it was drawn: shift it by the camera's movement since, or it slides against the scene at flight speed
        l[`uShM${E}`].value.copy(this.mats[E]).multiply(this._m.makeTranslation(i.x - this.ats[E].x, i.y - this.ats[E].y, i.z - this.ats[E].z));
        this.stats.skipped++; stat.skip('shadow' + E);
        continue;
      }
      this.stats.drawn++; stat.did('shadow' + E);
      this.fresh[E] = false;
      const N = Math.min(D, (D + A) * 0.5 * (1 + y)),
        R = Math.sqrt((D - N) ** 2 + D * D * y),
        C = (2 * R) / this.size,
        F = this._v.copy(x).multiplyScalar(N).add(i).applyQuaternion(this._qi);
      ((F.x = Math.round(F.x / C) * C), (F.y = Math.round(F.y / C) * C), F.applyQuaternion(this._q).sub(i));
      const k = this.cams[E];
      (k.quaternion.copy(this._q),
        k.position.copy(F).addScaledVector(a, R + qp),
        (k.left = -R),
        (k.right = R),
        (k.top = R),
        (k.bottom = -R),
        (k.near = 1),
        (k.far = 2 * R + qp + 200),
        k.updateProjectionMatrix(),
        k.updateMatrixWorld(!0),
        t.setRenderTarget(this.rts[E]),
        t.clear(false, true, false),
        t.render(casterScene, k),
        (this.fresh[E] = true),
        (l[`uSh${E}`].value = this.rts[E].depthTexture),
        l[`uShM${E}`].value.multiplyMatrices(this.rev ? NbR : Nb, k.projectionMatrix).multiply(k.matrixWorldInverse),
        this.mats[E].copy(l[`uShM${E}`].value),
        this.ats[E].copy(i), this.sunAt[E].copy(a), (this.sigAt[E] = sig), (this.lastFrame[E] = this.frame), (this.R[E] = R), this.fwdAt[E].copy(x), (this.fovAt[E] = n.fov),
        l.uShB.value.setComponent(E + 1, C),
        l.uShZ.value.setComponent(E, ((this.rev ? -1 : 1) * (C * 1.2 + 0.05)) / (k.far - k.near)));
    }
    } finally {
      for (let E = 0; E < _.length; E += 2) _[E].material = _[E + 1];
      if (refresh) {
        t.setRenderTarget(w);
        t.autoClear = ac; t.shadowMap.autoUpdate = b; t.shadowMap.needsUpdate = dirty;
      }
    }
    ((l.uShB.value.x = 1 / this.size), h.set(this.count, d[this.count - 1] * 0.8, d[this.count - 1], u));
  }
  dispose() {
    for (const t of this.rts) (t.depthTexture.dispose(), t.dispose());
    this.rts = [];
  }
}

export { AC_SHADOW_LAYER, SHADOW_LAYER, SHADOW_UNIFORMS, WorldShadows, sd };
