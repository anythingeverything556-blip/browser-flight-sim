import * as THREE from 'three';

const MAX_DEBRIS = 896;
const GRAVITY = 9.81;
const _mat4 = new THREE.Matrix4();
const _pos = new THREE.Vector3();
const _quat = new THREE.Quaternion();
const _scale = new THREE.Vector3();
const _euler = new THREE.Euler();
const _col = new THREE.Color();

// Deterministic hash for per-vertex jagged shear & debris scatter
function hash3(x, y, z) {
  const h = Math.sin(x * 12.9898 + y * 78.233 + z * 37.719) * 43758.5453;
  return h - Math.floor(h);
}

export class BuildingDestruction {
  constructor(scene, wrapCurvature = null) {
    this.scene = scene;
    const curv = typeof wrapCurvature === 'function' ? wrapCurvature : (m) => m;
    this.damaged = new Map(); // key `${tile.key}:${buildingIdx}` -> state
    this.activeCollapses = [];

    // Single-draw-call pooled InstancedMesh for concrete slabs, broken wall chunks,
    // steel I-beams, roof panels, and tumbling glass shards (hidden when idle).
    const geo = new THREE.BoxGeometry(1, 1, 1);
    this.debrisMat = curv(new THREE.MeshStandardMaterial({
      color: 0xffffff,
      roughness: 0.78,
      metalness: 0.12,
      vertexColors: false,
    }));
    this.debrisMesh = new THREE.InstancedMesh(geo, this.debrisMat, MAX_DEBRIS);
    this.debrisMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.debrisMesh.frustumCulled = false;
    this.debrisMesh.visible = false;
    this.debrisMesh.count = 0;
    // Allocate instance colors before shader warm-up; lazily adding them on the
    // first impact would select a new instanced-color shader in the crash frame.
    this.debrisMesh.setColorAt(0, new THREE.Color(1, 1, 1));
    this.debrisMesh.castShadow = false;
    this.debrisMesh.receiveShadow = true;
    scene.add(this.debrisMesh);

    // Pre-allocated flat typed arrays (zero per-frame GC)
    this.dActive = new Uint8Array(MAX_DEBRIS);
    this.dSleep = new Uint8Array(MAX_DEBRIS);
    this.dPos = new Float32Array(MAX_DEBRIS * 3);
    this.dVel = new Float32Array(MAX_DEBRIS * 3);
    this.dRot = new Float32Array(MAX_DEBRIS * 3);
    this.dAng = new Float32Array(MAX_DEBRIS * 3);
    this.dScl = new Float32Array(MAX_DEBRIS * 3);
    this.dAge = new Float32Array(MAX_DEBRIS);
    this.dWrite = 0;
    this.dCount = 0;
    this.dMoving = 0;

    // Expanding concrete dust shockwave ring (1 mesh, hidden when idle)
    const ringGeo = new THREE.RingGeometry(0.62, 1.0, 32);
    ringGeo.rotateX(-Math.PI * 0.5);
    this.shockMat = curv(new THREE.MeshBasicMaterial({
      color: 0xc8c0b4,
      transparent: true,
      opacity: 0,
      depthWrite: false,
      side: THREE.DoubleSide,
    }));
    this.shockMesh = new THREE.Mesh(ringGeo, this.shockMat);
    this.shockMesh.frustumCulled = false;
    this.shockMesh.visible = false;
    scene.add(this.shockMesh);
    this.shock = { active: false, t: 0, dur: 1.8, world: new THREE.Vector3(), maxR: 65 };

    // Breach glow beacons (reusable pooled point light for internal skyscraper breach fire)
    this.breachLight = new THREE.PointLight(0xff6b1a, 0, 120, 1.6);
    this.breachLight.visible = false;
    scene.add(this.breachLight);
    this.breachWorld = new THREE.Vector3();
    this.breachTimer = 0;

    // Persistent structural smoke/fire sites (fed into wreck/smoke emitters)
    this.fireSites = [];
    this.stats = { damagedCount: 0, collapsedCount: 0, activeDebris: 0, sleepingDebris: 0 };
  }

  getWarmMaterials() {
    return [this.debrisMat, this.shockMat];
  }

  // Expose the actual instanced debris and breach light to the startup compiler.
  // Restore everything synchronously so no warm-up frame draws these effects.
  warmSetup() {
    if (this.dCount || this.breachTimer > 0 || this.shock.active) return null;
    const debrisVisible = this.debrisMesh.visible, count = this.debrisMesh.count;
    const shockVisible = this.shockMesh.visible, lightVisible = this.breachLight.visible;
    this.debrisMesh.visible = true; this.debrisMesh.count = 1;
    this.shockMesh.visible = true; this.breachLight.visible = true;
    return () => {
      this.debrisMesh.visible = debrisVisible; this.debrisMesh.count = count;
      this.shockMesh.visible = shockVisible; this.breachLight.visible = lightVisible;
    };
  }

  _ensureBuildingMeta(tile, idx) {
    if (!tile || !tile.mesh || !tile.bStart || idx < 0 || idx >= tile.count) return null;
    const key = `${tile.key}:${idx}`;
    let st = this.damaged.get(key);
    if (st) return st;
    const geom = tile.mesh.geometry;
    const posAttr = geom.attributes.position;
    const colAttr = geom.attributes.color;
    const vStart = tile.bStart[idx];
    const vCount = tile.bCount[idx];
    if (!posAttr || vCount <= 0) return null;

    // Lazily clone ONLY this building's vertex & color slice (0 extra RAM on intact tiles)
    const pArr = posAttr.array;
    const origPos = new Float32Array(vCount * 3);
    origPos.set(pArr.subarray(vStart * 3, (vStart + vCount) * 3));
    let origCol = null;
    if (colAttr) {
      origCol = new Float32Array(vCount * 3);
      origCol.set(colAttr.array.subarray(vStart * 3, (vStart + vCount) * 3));
    }

    let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity, minZ = Infinity, maxZ = -Infinity;
    for (let i = 0; i < vCount; i++) {
      const o = i * 3;
      const x = origPos[o], y = origPos[o + 1], z = origPos[o + 2];
      if (x < minX) minX = x; if (x > maxX) maxX = x;
      if (y < minY) minY = y; if (y > maxY) maxY = y;
      if (z < minZ) minZ = z; if (z > maxZ) maxZ = z;
    }
    const sx = tile.mesh.scale.x || 1;
    const cx = (minX + maxX) * 0.5;
    const cz = (minZ + maxZ) * 0.5;
    const radius = Math.max(3, 0.5 * Math.hypot((maxX - minX) * sx, maxZ - minZ));
    const height = Math.max(2, maxY - minY);

    st = {
      key,
      tile,
      idx,
      vStart,
      vCount,
      baseY: minY,
      topY: maxY,
      height,
      cx,
      cz,
      sx,
      radius,
      origPos,
      origCol,
      intact: true,
      damage: 0,
      collapsing: false,
      collapsed: false,
      collapseT: 0,
      collapseDur: 1.5,
      tiltDirX: 1,
      tiltDirZ: 0,
      breachY: minY + height * 0.5,
      breachX: cx,
      breachZ: cz,
      breachR: 8,
    };
    this.damaged.set(key, st);
    this.stats.damagedCount = this.damaged.size;
    return st;
  }

  registerImpact(hit, fdm, { groundAt, shadows, wreck, audio, buildingHit } = {}) {
    if (!hit || !hit.tile) return null;
    const idx = hit.buildingIdx ?? hit.building;
    const st = this._ensureBuildingMeta(hit.tile, idx);
    if (!st) return null;

    const speed = hit.impactSpeed ?? (fdm?.vel ? fdm.vel.length() : 80);
    const mass = fdm?.mass ?? 14000;
    const ke = hit.kineticEnergy ?? (0.5 * mass * speed * speed);
    const worldPt = hit.hitPoint || hit.position || fdm.pos;
    const hitNorm = hit.hitNormal || hit.normal || new THREE.Vector3(0, 1, 0);
    const vel = fdm?.vel || new THREE.Vector3(0, 0, -speed);

    // Local impact coords in tile space
    const lx = (worldPt.x - st.tile.wx) / (st.sx || 1);
    const ly = worldPt.y;
    const lz = worldPt.z - st.tile.wz;
    st.breachX = lx;
    st.breachY = Math.max(st.baseY + 1.5, Math.min(st.topY - 1, ly));
    st.breachZ = lz;
    st.breachR = Math.min(st.radius * 1.15, Math.max(6.5, 5 + speed * 0.08));

    // Direction of structural lean follows aircraft momentum
    const vLen = Math.hypot(vel.x, vel.z) || 1;
    st.tiltDirX = vel.x / vLen;
    st.tiltDirZ = vel.z / vLen;

    // Energy-scaled structural integrity loss:
    // Small/medium buildings (< 38 m) or very high-energy jet impacts collapse immediately;
    // Tall skyscrapers/wide terminals first suffer a jagged blackened breach and collapse if integrity drops < 0.35.
    const structuralCapacity = Math.max(1.2e7, st.height * st.radius * st.radius * 3200);
    const dmgDelta = Math.min(1.0, (ke / structuralCapacity) * 1.65 + (st.height < 38 ? 0.55 : 0.28));
    st.damage = Math.min(1.0, st.damage + dmgDelta);
    st.intact = false;

    const shouldCollapse = st.height < 38 || st.radius < 14 || st.damage >= 0.65 || speed > 135;
    if (shouldCollapse && !st.collapsing && !st.collapsed) {
      st.collapsing = true;
      st.collapseT = 0;
      st.collapseDur = Math.max(1.2, Math.min(2.2, 1.15 + st.height * 0.016));
      if (!this.activeCollapses.includes(st)) this.activeCollapses.push(st);
    }

    // Immediately carve impact breach & scorch the struck band
    this._deformBuilding(st, st.collapsing ? 0.08 : 0.0, buildingHit, shadows);

    // Launch pooled instanced debris (concrete slabs, wall chunks, steel beams, glass shards)
    const chunkCount = Math.min(180, Math.max(48, Math.round(52 + speed * 0.65 + (shouldCollapse ? 45 : 0))));
    this._spawnDebris(worldPt, vel, hitNorm, chunkCount, st.height > 32);

    // Expanding concrete dust shockwave at ground level beneath impact
    const gY = groundAt ? groundAt(worldPt.x, worldPt.z) : st.baseY;
    this.shock.active = true;
    this.shock.t = 0;
    this.shock.dur = shouldCollapse ? 2.1 : 1.4;
    this.shock.maxR = Math.min(110, Math.max(38, st.radius * 2.2 + speed * 0.25));
    this.shock.world.set(worldPt.x, gY + 0.65, worldPt.z);
    this.shockMesh.visible = true;

    // Glowing breach fire light
    this.breachWorld.copy(worldPt);
    this.breachTimer = 9.0;
    this.breachLight.visible = true;
    this.breachLight.intensity = 18;

    // Track persistent fire/smoke site
    this.fireSites.push({ world: worldPt.clone(), t: 0, maxT: 22 });
    if (this.fireSites.length > 6) this.fireSites.shift();

    // Trigger layered structural crunch/collapse audio if available
    if (audio && typeof audio.playBuildingCollapse === 'function') {
      audio.playBuildingCollapse(Math.min(1, ke / 8e7), shouldCollapse);
    }

    return { state: st, collapsing: st.collapsing, damage: st.damage, chunksSpawned: chunkCount };
  }

  _deformBuilding(st, collapseFrac, buildingHit, shadows) {
    const geom = st.tile.mesh?.geometry;
    if (!geom) return;
    const posAttr = geom.attributes.position;
    const colAttr = geom.attributes.color;
    if (!posAttr) return;
    const pArr = posAttr.array;
    const cArr = colAttr ? colAttr.array : null;
    // Real building colors are normalized Uint8 attributes, unlike the float
    // fixture. Preserve their component range when applying scorch and embers.
    const colorMax = colAttr?.normalized && cArr instanceof Uint8Array ? 255 : 1;
    const orig = st.origPos;
    const oCol = st.origCol;
    const vStart = st.vStart;
    const vCount = st.vCount;
    const bx = st.breachX, by = st.breachY, bz = st.breachZ, br = st.breachR;
    const baseY = st.baseY, h = st.height;
    const ease = collapseFrac * collapseFrac * (3 - 2 * collapseFrac);
    const rubbleH = Math.max(1.8, Math.min(7.5, h * 0.16));
    const tilt = ease * Math.min(0.32, 0.08 + st.damage * 0.18);

    for (let i = 0; i < vCount; i++) {
      const o = i * 3;
      const gi = (vStart + i) * 3;
      let x = orig[o], y = orig[o + 1], z = orig[o + 2];
      const relH = Math.max(0, y - baseY);
      const nh = Math.min(1, relH / h);
      const j1 = hash3(x * 0.17, y * 0.23, z * 0.19) - 0.5;
      const j2 = hash3(z * 0.29, x * 0.13, y * 0.31) - 0.5;

      // 1. Jagged blackened impact breach corridor around struck floor band
      const dx = (x - bx) * st.sx, dy = y - by, dz = z - bz;
      const dist = Math.hypot(dx, dy * 1.15, dz);
      const breachW = Math.max(0, 1 - dist / br);
      let scorch = breachW * breachW;
      if (breachW > 0.01) {
        const bSmooth = breachW * breachW * (3 - 2 * breachW);
        const inward = bSmooth * Math.min(st.radius * 0.62, br * 0.52);
        const rx = x - st.cx, rz = z - st.cz;
        const rLen = Math.hypot(rx, rz) || 1;
        x -= (rx / rLen) * (inward / (st.sx || 1)) * (0.75 + 0.5 * j1);
        z -= (rz / rLen) * inward * (0.75 + 0.5 * j2);
        y -= bSmooth * Math.min(relH, 2.8 + 2.2 * Math.abs(j1));
      }

      // 2. Progressive structural collapse: uneven floor shear, upper tilt & outward lower-wall splay
      if (ease > 0.001) {
        const targetY = baseY + rubbleH * (0.35 + 0.65 * Math.abs(j1 * 2)) * (0.4 + 0.6 * nh);
        const shearLag = Math.max(0, Math.min(1, (ease - nh * 0.16) / 0.84));
        y = y + (targetY - y) * shearLag;
        const rx = x - st.cx, rz = z - st.cz;
        const rLen = Math.hypot(rx, rz) || 1;
        const splay = ease * (1 - nh * 0.55) * Math.min(6.5, st.radius * 0.38) * (0.6 + 0.8 * Math.abs(j2));
        x += ((rx / rLen) * splay + st.tiltDirX * relH * tilt * (1 - shearLag * 0.65)) / (st.sx || 1);
        z += (rz / rLen) * splay + st.tiltDirZ * relH * tilt * (1 - shearLag * 0.65);
        scorch = Math.min(1, scorch + ease * 0.55 * (0.4 + 0.6 * (1 - nh)));
      }

      pArr[gi] = x;
      pArr[gi + 1] = y;
      pArr[gi + 2] = z;

      if (cArr && oCol) {
        const charMul = 1 - scorch * 0.72;
        const ember = breachW > 0.55 ? (breachW - 0.55) * 1.4 * (1 - ease * 0.6) : 0;
        cArr[gi] = Math.min(colorMax, oCol[o] * charMul + ember * 0.85 * colorMax);
        cArr[gi + 1] = Math.min(colorMax, oCol[o + 1] * charMul + ember * 0.26 * colorMax);
        cArr[gi + 2] = Math.min(colorMax, oCol[o + 2] * charMul + ember * 0.04 * colorMax);
      }
    }

    // Upload ONLY this damaged building's vertex & color slice to the GPU
    if (typeof posAttr.addUpdateRange === 'function') posAttr.addUpdateRange(vStart * 3, vCount * 3);
    posAttr.needsUpdate = true;
    if (colAttr) {
      if (typeof colAttr.addUpdateRange === 'function') colAttr.addUpdateRange(vStart * 3, vCount * 3);
      colAttr.needsUpdate = true;
    }

    // Immediate live collider box & shadow cascade sync
    if (buildingHit && typeof buildingHit.updateBuildingBox === 'function') {
      buildingHit.updateBuildingBox(st.tile, st.idx);
    }
    if (shadows && typeof shadows.invalidate === 'function') {
      shadows.invalidate(true);
    }
  }

  _spawnDebris(worldPt, vel, hitNorm, count, hasGlass) {
    for (let k = 0; k < count; k++) {
      const slot = this.dWrite;
      this.dWrite = (this.dWrite + 1) % MAX_DEBRIS;
      const wasMoving = this.dActive[slot] && !this.dSleep[slot];
      this.dActive[slot] = 1;
      this.dSleep[slot] = 0;
      this.dAge[slot] = 0;
      if (!wasMoving) this.dMoving++;
      if (this.dCount < MAX_DEBRIS) this.dCount++;

      const o = slot * 3;
      const r1 = hash3(k, worldPt.x, this.dWrite);
      const r2 = hash3(worldPt.y, k * 1.7, slot);
      const r3 = hash3(worldPt.z, slot * 2.3, k);
      const ang = r1 * Math.PI * 2;
      const spread = 1.5 + r2 * 7.5;

      this.dPos[o] = worldPt.x + Math.cos(ang) * spread;
      this.dPos[o + 1] = worldPt.y + (r3 - 0.35) * 6.0;
      this.dPos[o + 2] = worldPt.z + Math.sin(ang) * spread;

      const blast = (12 + r2 * 36);
      this.dVel[o] = vel.x * 0.38 + hitNorm.x * blast * 0.4 + Math.cos(ang) * blast;
      this.dVel[o + 1] = Math.max(6, vel.y * 0.25 + 8 + r3 * 28);
      this.dVel[o + 2] = vel.z * 0.38 + hitNorm.z * blast * 0.4 + Math.sin(ang) * blast;

      this.dRot[o] = r1 * 6.28;
      this.dRot[o + 1] = r2 * 6.28;
      this.dRot[o + 2] = r3 * 6.28;
      this.dAng[o] = (r1 - 0.5) * 11;
      this.dAng[o + 1] = (r2 - 0.5) * 11;
      this.dAng[o + 2] = (r3 - 0.5) * 11;

      const kind = slot % 5;
      if (kind === 0) {
        this.dScl[o] = 1.2 + r1 * 2.2; this.dScl[o + 1] = 0.28 + r2 * 0.35; this.dScl[o + 2] = 1.0 + r3 * 1.8;
        _col.setRGB(0.48 + r1 * 0.12, 0.46 + r1 * 0.12, 0.43 + r1 * 0.11);
      } else if (kind === 1) {
        this.dScl[o] = 0.22; this.dScl[o + 1] = 0.26; this.dScl[o + 2] = 2.6 + r3 * 3.8;
        _col.setRGB(0.24, 0.26, 0.29);
      } else if (kind === 2 && hasGlass) {
        this.dScl[o] = 0.7 + r1 * 1.1; this.dScl[o + 1] = 0.06; this.dScl[o + 2] = 0.8 + r2 * 1.2;
        _col.setRGB(0.45, 0.62, 0.74);
      } else if (kind === 3) {
        this.dScl[o] = 1.6 + r2 * 2.0; this.dScl[o + 1] = 0.12; this.dScl[o + 2] = 1.3 + r3 * 1.8;
        _col.setRGB(0.18 + r1 * 0.1, 0.17 + r1 * 0.09, 0.16 + r1 * 0.08);
      } else {
        this.dScl[o] = 0.55 + r1 * 0.9; this.dScl[o + 1] = 0.45 + r2 * 0.7; this.dScl[o + 2] = 0.55 + r3 * 0.9;
        _col.setRGB(0.55 + r2 * 0.15, 0.44 + r2 * 0.1, 0.38 + r2 * 0.08);
      }
      this.debrisMesh.setColorAt(slot, _col);
    }
    if (this.debrisMesh.instanceColor) this.debrisMesh.instanceColor.needsUpdate = true;
    this.debrisMesh.count = this.dCount;
    this.debrisMesh.visible = this.dCount > 0;
  }

  update(dt, camWorld, groundAt, buildingHit, shadows, wreck) {
    if (!this.activeCollapses.length && this.dCount === 0 && !this.shock.active && this.breachTimer <= 0) return;
    const step = Math.min(dt, 0.05);

    for (let i = this.activeCollapses.length - 1; i >= 0; i--) {
      const st = this.activeCollapses[i];
      if (!st.tile || st.tile.state === 'disposed' || !st.tile.mesh) {
        this.activeCollapses.splice(i, 1);
        continue;
      }
      st.collapseT += step;
      const frac = Math.min(1, st.collapseT / st.collapseDur);
      this._deformBuilding(st, frac, buildingHit, shadows);
      if (frac >= 1) {
        st.collapsing = false;
        st.collapsed = true;
        this.activeCollapses.splice(i, 1);
        this.stats.collapsedCount++;
      }
    }

    if (this.dCount > 0) {
      let moving = 0;
      let sleeping = 0;
      for (let i = 0; i < this.dCount; i++) {
        if (!this.dActive[i]) continue;
        const o = i * 3;
        if (!this.dSleep[i]) {
          this.dAge[i] += step;
          this.dVel[o + 1] -= GRAVITY * step;
          const drag = Math.max(0.85, 1 - 0.18 * step);
          this.dVel[o] *= drag; this.dVel[o + 2] *= drag;
          this.dPos[o] += this.dVel[o] * step;
          this.dPos[o + 1] += this.dVel[o + 1] * step;
          this.dPos[o + 2] += this.dVel[o + 2] * step;
          this.dRot[o] += this.dAng[o] * step;
          this.dRot[o + 1] += this.dAng[o + 1] * step;
          this.dRot[o + 2] += this.dAng[o + 2] * step;

          const gY = groundAt ? groundAt(this.dPos[o], this.dPos[o + 2]) : 0;
          const halfH = this.dScl[o + 1] * 0.5;
          if (this.dPos[o + 1] <= gY + halfH) {
            this.dPos[o + 1] = gY + halfH;
            if (this.dVel[o + 1] < -2.2) {
              this.dVel[o + 1] = -this.dVel[o + 1] * 0.24;
            } else {
              this.dVel[o + 1] = 0;
            }
            this.dVel[o] *= 0.62;
            this.dVel[o + 2] *= 0.62;
            this.dAng[o] *= 0.55;
            this.dAng[o + 1] *= 0.55;
            this.dAng[o + 2] *= 0.55;
            const spdSq = this.dVel[o] ** 2 + this.dVel[o + 1] ** 2 + this.dVel[o + 2] ** 2;
            if (spdSq < 0.35 || this.dAge[i] > 4.2) {
              this.dSleep[i] = 1;
              this.dVel[o] = this.dVel[o + 1] = this.dVel[o + 2] = 0;
            }
          }
          if (!this.dSleep[i]) moving++;
          else sleeping++;
        } else {
          sleeping++;
        }
        _pos.set(this.dPos[o] - camWorld.x, this.dPos[o + 1] - camWorld.y, this.dPos[o + 2] - camWorld.z);
        _euler.set(this.dRot[o], this.dRot[o + 1], this.dRot[o + 2]);
        _quat.setFromEuler(_euler);
        _scale.set(this.dScl[o], this.dScl[o + 1], this.dScl[o + 2]);
        _mat4.compose(_pos, _quat, _scale);
        this.debrisMesh.setMatrixAt(i, _mat4);
      }
      this.debrisMesh.instanceMatrix.needsUpdate = true;
      this.dMoving = moving;
      this.stats.activeDebris = moving;
      this.stats.sleepingDebris = sleeping;
    }

    if (this.shock.active) {
      this.shock.t += step;
      const u = this.shock.t / this.shock.dur;
      if (u >= 1) {
        this.shock.active = false;
        this.shockMesh.visible = false;
      } else {
        const easeOut = 1 - (1 - u) * (1 - u);
        const r = 4 + easeOut * this.shock.maxR;
        this.shockMesh.position.set(
          this.shock.world.x - camWorld.x,
          this.shock.world.y - camWorld.y,
          this.shock.world.z - camWorld.z,
        );
        this.shockMesh.scale.set(r, 1, r);
        this.shockMat.opacity = (1 - u) * (1 - u) * 0.52;
      }
    }

    if (this.breachTimer > 0) {
      this.breachTimer = Math.max(0, this.breachTimer - step);
      if (this.breachTimer <= 0) {
        this.breachLight.visible = false;
        this.breachLight.intensity = 0;
      } else {
        const flicker = 0.78 + 0.22 * Math.sin(this.breachTimer * 29.0) * Math.cos(this.breachTimer * 17.3);
        this.breachLight.intensity = Math.min(1, this.breachTimer / 2.5) * 18 * flicker;
        this.breachLight.position.set(
          this.breachWorld.x - camWorld.x,
          this.breachWorld.y - camWorld.y,
          this.breachWorld.z - camWorld.z,
        );
      }
    }

    if (wreck && typeof wreck.emitExternalSmoke === 'function') {
      for (let i = this.fireSites.length - 1; i >= 0; i--) {
        const s = this.fireSites[i];
        s.t += step;
        if (s.t >= s.maxT) { this.fireSites.splice(i, 1); continue; }
        wreck.emitExternalSmoke(s.world, step, Math.max(0.2, 1 - s.t / s.maxT));
      }
    }
  }

  reset(buildingHit, shadows) {
    let restoredAny = false;
    for (const st of this.damaged.values()) {
      const geom = st.tile?.mesh?.geometry;
      if (!geom || st.tile.state === 'disposed') continue;
      const posAttr = geom.attributes.position;
      const colAttr = geom.attributes.color;
      if (posAttr && st.origPos) {
        posAttr.array.set(st.origPos, st.vStart * 3);
        if (typeof posAttr.addUpdateRange === 'function') posAttr.addUpdateRange(st.vStart * 3, st.vCount * 3);
        posAttr.needsUpdate = true;
        restoredAny = true;
      }
      if (colAttr && st.origCol) {
        colAttr.array.set(st.origCol, st.vStart * 3);
        if (typeof colAttr.addUpdateRange === 'function') colAttr.addUpdateRange(st.vStart * 3, st.vCount * 3);
        colAttr.needsUpdate = true;
      }
      if (buildingHit && typeof buildingHit.updateBuildingBox === 'function') {
        buildingHit.updateBuildingBox(st.tile, st.idx);
      }
    }
    this.damaged.clear();
    this.activeCollapses.length = 0;
    this.dActive.fill(0);
    this.dSleep.fill(0);
    this.dCount = 0;
    this.dWrite = 0;
    this.dMoving = 0;
    this.debrisMesh.count = 0;
    this.debrisMesh.visible = false;
    this.shock.active = false;
    this.shockMesh.visible = false;
    this.breachTimer = 0;
    this.breachLight.visible = false;
    this.breachLight.intensity = 0;
    this.fireSites.length = 0;
    this.stats = { damagedCount: 0, collapsedCount: 0, activeDebris: 0, sleepingDebris: 0 };
    if (restoredAny && shadows && typeof shadows.invalidate === 'function') shadows.invalidate(true);
  }

  dispose() {
    this.scene.remove(this.debrisMesh, this.shockMesh, this.breachLight);
    this.debrisMesh.geometry.dispose();
    this.debrisMat.dispose();
    this.shockMesh.geometry.dispose();
    this.shockMat.dispose();
  }
}
