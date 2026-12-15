import * as THREE from 'three';

// Captures the terrain around the aircraft into a small cube map, one face per frame,
// so the airframe reflects the real ground around it instead of a flat ground colour.
// The terrain shader writes display-referred colour; sky.js converts it back to scene
// radiance (invTone) before it enters the reflection map.
const _clear = new THREE.Color();

export class ReflectionProbe {
  constructor(renderer, size = 128, faceInterval = 70) {
    this.renderer = renderer;
    const makeTarget = () => new THREE.WebGLCubeRenderTarget(size, { type: THREE.HalfFloatType, generateMipmaps: false });
    // Never let an unrelated sky refresh convolve a partially replaced cube.
    this.rt = makeTarget(); this.work = makeTarget();
    // The near plane must sit well below wheel height or the downward face clips the runway away.
    this.cam = new THREE.CubeCamera(0.05, 2e5, this.work);
    this.faceInterval = faceInterval; this.nextFaceAt = -Infinity;
    this.anchor = new THREE.Vector3(); this.anchored = false; this.startSunY = NaN;
    this.face = 6;
    this.startedAt = -1e9;
    this.interval = 3500;
    this.hasCaptured = false;
    this.lastPos = new THREE.Vector3();
    this.lastSunY = NaN;
  }

  reset() {
    this.face = 6;
    this.startedAt = -1e9;
    this.hasCaptured = false;
    this.lastSunY = NaN;
    this.nextFaceAt = -Infinity;
  }

  shiftOrigin(x, z) {
    this.anchor.x -= x; this.anchor.z -= z;
    this.lastPos.x -= x; this.lastPos.z -= z;
  }

  // True when step() will render a face this frame. Once a full 6-face capture
  // exists, skip redundant re-captures when the aircraft and sun have barely moved.
  due(now, worldPos = null, sunY = NaN, agl = 0) {
    if (this.face < 6) return now >= this.nextFaceAt;
    if (!this.hasCaptured) return true;
    if (now - this.startedAt < this.interval) return false;
    if (worldPos) {
      const minMove = Math.max(60, Math.min(800, (agl || 0) * 0.25));
      const movedSq = worldPos.distanceToSquared(this.lastPos);
      const sunMoved = Number.isFinite(sunY) && Number.isFinite(this.lastSunY) && Math.abs(sunY - this.lastSunY) > 0.008;
      if (movedSq < minMove * minMove && !sunMoved) return false;
    }
    return true;
  }

  // Renders the next face from `position`; returns true when a capture's sixth face has just been drawn.
  step(now, target, position, worldPos = null, sunY = NaN, agl = 0) {
    if (!this.due(now, worldPos, sunY, agl)) return false;
    // Slow frames alone do not invalidate the world-space anchor. Restart
    // only when flight or a time-of-day change makes the partial cube stale.
    const stalePartial = this.face < 6 && ((Number.isFinite(sunY) && Number.isFinite(this.startSunY) && Math.abs(sunY - this.startSunY) > 0.04) ||
      (this.anchored && worldPos && this.anchor.distanceToSquared(worldPos) > 360000));
    if (this.face >= 6 || stalePartial) {
      this.face = 0; this.startedAt = now; this.startSunY = sunY;
      this.anchored = worldPos !== null;
      if (this.anchored) this.anchor.copy(worldPos);
    }
    this.nextFaceAt = now + this.faceInterval;
    const r = this.renderer, cam = this.cam;
    if (cam.coordinateSystem !== r.coordinateSystem) { cam.coordinateSystem = r.coordinateSystem; cam.updateCoordinateSystem(); }
    cam.position.copy(position);
    // position is camera-relative; anchor all six faces at the same world point.
    if (this.anchored && worldPos) cam.position.sub(worldPos).add(this.anchor);
    cam.updateMatrixWorld(true);
    const prevTarget = r.getRenderTarget(), prevFace = r.getActiveCubeFace(), prevLevel = r.getActiveMipmapLevel();
    const prevAlpha = r.getClearAlpha(), prevAutoClear = r.autoClear;
    r.getClearColor(_clear);
    // Alpha 0 marks directions with no terrain; sky.js keeps its own sky and ground there.
    r.setClearColor(0x000000, 0);
    r.autoClear = true;
    try {
      r.setRenderTarget(this.work, this.face);
      r.render(target, cam.children[this.face]);
    } finally {
      r.setRenderTarget(prevTarget, prevFace, prevLevel);
      r.setClearColor(_clear, prevAlpha);
      r.autoClear = prevAutoClear;
    }
    const finished = ++this.face === 6;
    if (finished) {
      this.hasCaptured = true;
      const finishedTarget = this.work; this.work = this.rt; this.rt = finishedTarget;
      if (this.anchored) this.lastPos.copy(this.anchor);
      if (Number.isFinite(this.startSunY)) this.lastSunY = this.startSunY;
    }
    return finished;
  }

  dispose() { this.rt.dispose(); this.work.dispose(); }
}
