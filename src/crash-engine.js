import * as THREE from 'three';
import { loadCrashWasm, isCrashWasmReady, initCrashWasmSync, splitMeshPlaneWasm, stepDebrisWasm } from './crash-wasm.js';

const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));

// Structural crash physics engine: computes exact failure mode, localized
// structural breakup plan, surface-normal reflection/damping, and lever-arm
// cartwheel/yaw/pitch impulses (r x J) from actual impact geometry.

const _fwd = new THREE.Vector3();
const _up = new THREE.Vector3();
const _right = new THREE.Vector3();
const _norm = new THREE.Vector3();

export function analyzeImpact(fdm, kind, velIn, upIn, scale) {
  const sc = scale || { fuelCap: 36000, speedRef: 280, sinkRef: 58, size: 1 };
  const ci = fdm.crashInfo || {};
  const vel = velIn || fdm.crashVel || fdm.vel;
  const speed = ci.speed === undefined ? vel.length() : ci.speed;
  const sink = ci.sinkRate === undefined ? Math.max(0, -vel.y) : ci.sinkRate;
  const horizontal = Math.hypot(vel.x, vel.z);
  const q = fdm.quat;

  if (q) {
    _fwd.set(1, 0, 0).applyQuaternion(q);
    if (upIn) _up.copy(upIn); else _up.set(0, 1, 0).applyQuaternion(q);
    _right.set(0, 0, 1).applyQuaternion(q);
  } else {
    _fwd.set(1, 0, 0);
    if (upIn) _up.copy(upIn); else _up.set(0, 1, 0);
    _right.set(0, 0, 1);
  }

  const signedPitch = ci.pitch !== undefined ? ci.pitch : Math.asin(clamp(_fwd.y, -1, 1));
  const signedBank = ci.bank !== undefined ? ci.bank : Math.atan2(-_right.y, _up.y);
  const absPitch = Math.abs(signedPitch), absBank = Math.abs(signedBank);
  const yaw = ci.yaw !== undefined ? ci.yaw : Math.atan2(_fwd.z, _fwd.x);
  const course = Math.atan2(vel.z, vel.x);
  const yawError = speed > 5 ? Math.atan2(Math.sin(yaw - course), Math.cos(yaw - course)) : 0;
  const gear = ci.gearPosition === undefined ? (fdm.gearPos || 0) : ci.gearPosition;
  const airspeed = ci.airspeed === undefined ? ((fdm.out && fdm.out.V) || speed) : ci.airspeed;
  const mach = ci.mach === undefined ? ((fdm.out && fdm.out.M) || 0) : ci.mach;
  const g = Math.abs(ci.loadFactor === undefined ? ((fdm.out && fdm.out.nz) || 1) : ci.loadFactor);
  const ks = sc.speedRef / 280, kz = sc.sinkRef / 58;

  const rawN = ci.impactNormal;
  if (rawN && (rawN.x * rawN.x + rawN.y * rawN.y + rawN.z * rawN.z) > 1e-4) {
    _norm.set(rawN.x, rawN.y, rawN.z).normalize();
  } else {
    _norm.set(0, 1, 0);
  }
  const normalSpeed = ci.obstacleSpeed ?? Math.max(0, -vel.dot(_norm));
  const tangentialSpeed = Math.sqrt(Math.max(0, speed * speed - normalSpeed * normalSpeed));
  const impactAngle = Math.atan2(normalSpeed, Math.max(0.5, tangentialSpeed));

  let impactSide = ci.impactSide ?? (absBank > 0.32 ? Math.sign(signedBank) : 0);
  let impactPart = ci.impactPart || (
    absBank > 0.42 ? (signedBank < 0 ? 'left-wing' : 'right-wing') :
    signedPitch < -0.26 ? 'nose' :
    signedPitch > 0.24 ? 'tail' :
    gear > 0.55 ? 'gear' : 'belly'
  );
  const attitude = clamp(absPitch / 0.95 + absBank / 1.1 + Math.abs(yawError) / 1.3 + Math.max(0, 0.65 - _up.y) * 0.65, 0, 1.5);

  let outcome, failureMode, score;
  if (kind === 'overstress') {
    outcome = 'structural-failure';
    failureMode = 'structural-failure';
    const failure = Math.max(clamp((airspeed - 180) / 720, 0, 1), clamp((mach - 1.5) / 2.1, 0, 1), clamp((g - 2) / 10, 0, 1));
    score = clamp(0.68 + failure * 0.32, 0.7, 1);
  } else if (kind === 'building-impact') {
    const contactSpeed = ci.obstacleSpeed ?? speed;
    const steep = sink > sc.sinkRef * 0.7 || _up.y < 0.13 || impactAngle > 0.55;
    outcome = steep ? 'steep-impact' : 'fast-shallow';
    const minimum = steep ? 0.78 : 0.64;
    score = clamp(minimum + 0.43 * contactSpeed / sc.speedRef + 0.08 * attitude, minimum, 1);
    failureMode = 'building-impact';
  } else if (kind === 'tree-impact') {
    const contactSpeed = ci.obstacleSpeed ?? speed;
    const multi = (ci.treesBroken || 1) >= 2;
    const steep = sink > sc.sinkRef * 0.7 || _up.y < 0.13 || multi;
    const minimum = steep ? 0.68 : 0.36;
    score = clamp(minimum + 0.43 * contactSpeed / sc.speedRef + 0.08 * attitude, minimum, 1);
    if (impactPart === 'left-wing' || impactPart === 'right-wing') {
      failureMode = 'wing-shear';
      outcome = steep || contactSpeed > 75 * ks ? 'steep-impact' : 'fast-shallow';
    } else {
      failureMode = 'tree-breakup';
      outcome = steep ? 'steep-impact' : 'fast-shallow';
    }
  } else {
    score = clamp(0.08 + 0.32 * clamp(speed / sc.speedRef, 0, 1) + 0.42 * clamp(sink / sc.sinkRef, 0, 1) + 0.12 * attitude + (gear < 0.45 ? 0.04 : 0), 0, 1);
    const upright = _up.y > 0.76 && absPitch < 0.42 && absBank < 0.62 && Math.abs(yawError) < 0.65;
    if (absBank > 0.52 && speed > 32 * ks) {
      failureMode = 'wing-shear';
      outcome = sink > 24 * kz || speed > 140 * ks ? 'steep-impact' : 'fast-shallow';
      score = Math.max(0.54, score + 0.14);
      impactSide = Math.sign(signedBank) || 1;
      impactPart = impactSide < 0 ? 'left-wing' : 'right-wing';
    } else if (signedPitch < -0.34 && (sink > 18 * kz || speed > 75 * ks)) {
      failureMode = 'nose-impact';
      outcome = 'steep-impact';
      score = Math.max(0.76, score + 0.12);
      impactPart = 'nose';
    } else if (speed < 125 * ks && sink < 9 * kz && upright) {
      outcome = 'belly-slide';
      failureMode = gear > 0.55 ? 'gear-collapse' : 'belly-slide';
      score = Math.min(0.29, score);
    } else if (sink > 40 * kz || _up.y < 0.13 || (speed > 285 * ks && sink > 19 * kz)) {
      outcome = 'steep-impact';
      failureMode = 'nose-impact';
      score = Math.max(0.78, score);
    } else if (horizontal > 175 * ks && sink < 24 * kz) {
      outcome = 'fast-shallow';
      failureMode = 'fast-shallow';
      score = Math.max(0.72, score + 0.22);
    } else {
      outcome = 'hard-landing';
      failureMode = signedPitch > 0.26 ? 'tail-break' : gear > 0.45 ? 'gear-collapse' : 'hard-landing';
      score = Math.max(0.34, score);
    }
  }

  const leverScale = clamp(normalSpeed / Math.max(20, sc.speedRef * 0.55), 0.15, 2.2);
  const cartwheel = {
    roll: impactSide ? -impactSide * (0.9 + 1.8 * leverScale) : 0,
    yaw: impactSide ? impactSide * (0.7 + 1.4 * leverScale) : (Math.abs(yawError) > 0.25 ? -Math.sign(yawError) * 0.8 * leverScale : 0),
    pitch: impactPart === 'nose' ? -1.4 * leverScale : impactPart === 'tail' ? 1.1 * leverScale : 0,
  };

  return {
    outcome,
    failureMode,
    score,
    speed,
    sink,
    horizontal,
    normalSpeed,
    tangentialSpeed,
    impactAngle,
    impactSide,
    impactPart,
    impactNormal: _norm.clone(),
    cartwheel,
    pitch: absPitch,
    signedPitch,
    bank: absBank,
    signedBank,
    yaw,
    yawError,
    gear,
    airspeed,
    mach,
    g,
    fuel: Math.max(0, fdm.fuel || 0),
    up: _up.clone(),
    treesBroken: ci.treesBroken || 0,
  };
}

export function breakupPlan(info) {
  if (info.outcome === 'belly-slide') return { fuselageSegments: 1, wingSections: 1, separateTail: false };
  if (info.failureMode === 'wing-shear') {
    return { fuselageSegments: info.score > 0.65 ? 4 : 2, wingSections: 3, separateTail: info.score > 0.58 };
  }
  if (info.failureMode === 'tail-break') {
    return { fuselageSegments: 2, wingSections: 1, separateTail: true };
  }
  if (info.failureMode === 'tree-breakup') {
    return { fuselageSegments: info.score > 0.65 ? 5 : 3, wingSections: 3, separateTail: true };
  }
  if (info.outcome === 'hard-landing') return { fuselageSegments: info.score > 0.5 ? 3 : 2, wingSections: info.score > 0.52 ? 2 : 1, separateTail: false };
  if (info.outcome === 'fast-shallow') return { fuselageSegments: 6, wingSections: 2, separateTail: true };
  if (info.outcome === 'steep-impact') return { fuselageSegments: 8, wingSections: 3, separateTail: true };
  return { fuselageSegments: 5, wingSections: 2, separateTail: true };
}

export function describeFailure(info) {
  switch (info.failureMode) {
    case 'wing-shear': {
      const side = info.impactSide < 0 ? 'left' : 'right';
      return `The ${side} wing struck first, shearing off and cartwheeling the airframe.`;
    }
    case 'nose-impact':
      return 'A steep nose-in impact crushed the forward fuselage and scattered the engines and wings.';
    case 'tail-break':
      return 'A severe tail strike sheared off the empennage while the forward fuselage pitched down and skidded.';
    case 'gear-collapse':
      return info.outcome === 'belly-slide'
        ? 'The landing gear collapsed and the airframe slid out on its belly.'
        : 'Excessive touchdown loads snapped the gear and tore away major assemblies.';
    case 'tree-breakup':
      return info.treesBroken > 1
        ? `The aircraft tore through ${info.treesBroken} trees, shearing wings and breaking up on impact.`
        : 'Tree impact tore into the airframe and broke it apart.';
    case 'building-impact':
      return 'Direct structural impact against a building deflected and fragmented the airframe.';
    case 'belly-slide':
      return 'The aircraft skidded on its belly; the main airframe stayed intact and only light fittings or gear separated.';
    case 'structural-failure':
      return 'The airframe failed in flight; major sections separated and fell independently.';
    default:
      return info.outcome === 'fast-shallow'
        ? 'A fast, shallow impact tore off the wings and broke the fuselage into a long debris field.'
        : 'The landing loads collapsed the gear and tore away several assemblies, leaving a partly intact fuselage.';
  }
}

export function applyImpactPhysicsToPiece(pieceVel, pieceW, recKey, localX, localZ, info, bodyX, bodyY, bodyZ, outVel = pieceVel) {
  const n = info.impactNormal;
  const vn = outVel.dot(n);
  if (vn < -1 && (info.failureMode === 'building-impact' || info.failureMode === 'nose-impact')) {
    const restitution = info.failureMode === 'building-impact' ? 0.24 : 0.14;
    outVel.addScaledVector(n, -(1 + restitution) * vn);
  }
  if (info.failureMode === 'wing-shear' || info.failureMode === 'tree-breakup') {
    const side = localZ < 0 ? -1 : 1;
    const struck = info.impactSide && side === info.impactSide;
    if (recKey.startsWith('wing-') && struck) {
      outVel.multiplyScalar(0.52);
      outVel.addScaledVector(bodyZ, side * (3.5 + info.score * 11));
      outVel.addScaledVector(bodyY, 1.5 + info.score * 5);
      pieceW.y += side * (1.8 + info.score * 3.0);
      pieceW.x -= side * (1.2 + info.score * 2.2);
    } else if (recKey.startsWith('fuse-') || recKey === 'body') {
      pieceW.x += info.cartwheel.roll * 0.65;
      pieceW.y += info.cartwheel.yaw * 0.65;
      pieceW.z += info.cartwheel.pitch * 0.45;
    }
  } else if (info.failureMode === 'tail-break' && recKey.startsWith('tail-')) {
    outVel.multiplyScalar(0.62);
    outVel.addScaledVector(bodyY, 1.8 + info.score * 4.5);
    pieceW.z -= 1.5 + info.score * 2.2;
  } else if (info.failureMode === 'nose-impact' && recKey.startsWith('fuse-')) {
    if (localX > 0) outVel.multiplyScalar(0.45);
    pieceW.z += info.cartwheel.pitch * 0.55;
  }
  return outVel;
}

// ---- crash kernels: plane split + debris step (WASM fast path, JS mirror) ----
//
// splitMeshPlaneJS and stepDebrisJS below are the authoritative references;
// native/rust-bet/src/crash.rs mirrors them 1:1 (same f64 operation order, f32
// mesh storage) and the parity test pins both paths. The WASM loader boots
// lazily on first use: in Node it loads synchronously, in the browser the
// first calls run on the JS mirror until the module arrives.

let crashBooted = false;
function ensureCrashWasm() {
  if (!crashBooted) {
    crashBooted = true;
    if (!initCrashWasmSync()) loadCrashWasm().catch(() => { /* JS fallback stays */ });
  }
  return isCrashWasmReady();
}

// Splits a triangle soup (Float32Array, 9 floats per triangle) by the plane
// dot(v, n) - d. Returns { front, back } triangle lists; a cut triangle yields
// one triangle on the lone-sign side and two on the other.
export function splitMeshPlaneJS(verts, nx, ny, nz, d) {
  const ntri = (verts.length / 9) | 0;
  const front = new Float32Array(ntri * 18), back = new Float32Array(ntri * 18);
  let nf = 0, nb = 0;
  for (let t = 0; t < ntri; t++) {
    const o = t * 9;
    const px = verts[o], py = verts[o + 1], pz = verts[o + 2];
    const qx = verts[o + 3], qy = verts[o + 4], qz = verts[o + 5];
    const rx = verts[o + 6], ry = verts[o + 7], rz = verts[o + 8];
    const s0 = px * nx + py * ny + pz * nz - d;
    const s1 = qx * nx + qy * ny + qz * nz - d;
    const s2 = rx * nx + ry * ny + rz * nz - d;
    const pos = (s0 > 0 ? 1 : 0) + (s1 > 0 ? 1 : 0) + (s2 > 0 ? 1 : 0);
    const neg = (s0 < 0 ? 1 : 0) + (s1 < 0 ? 1 : 0) + (s2 < 0 ? 1 : 0);
    const V = [px, py, pz, qx, qy, qz, rx, ry, rz];
    if (neg === 0) {
      let fo = nf * 9;
      front[fo] = px; front[fo + 1] = py; front[fo + 2] = pz;
      front[fo + 3] = qx; front[fo + 4] = qy; front[fo + 5] = qz;
      front[fo + 6] = rx; front[fo + 7] = ry; front[fo + 8] = rz;
      nf++;
    } else if (pos === 0) {
      let bo = nb * 9;
      back[bo] = px; back[bo + 1] = py; back[bo + 2] = pz;
      back[bo + 3] = qx; back[bo + 4] = qy; back[bo + 5] = qz;
      back[bo + 6] = rx; back[bo + 7] = ry; back[bo + 8] = rz;
      nb++;
    } else if (pos === 1) {
      // one positive vertex p, two negative q/r in cyclic order
      const S = [s0, s1, s2];
      const ip = s0 > 0 ? 0 : s1 > 0 ? 1 : 2, iq = (ip + 1) % 3, ir = (ip + 2) % 3;
      const P = V.slice(ip * 3, ip * 3 + 3), Q = V.slice(iq * 3, iq * 3 + 3), R = V.slice(ir * 3, ir * 3 + 3);
      const sp = S[ip], sq = S[iq], sr = S[ir];
      const t1 = sp / (sp - sq);
      const i1 = [P[0] + (Q[0] - P[0]) * t1, P[1] + (Q[1] - P[1]) * t1, P[2] + (Q[2] - P[2]) * t1];
      const t2 = sp / (sp - sr);
      const i2 = [P[0] + (R[0] - P[0]) * t2, P[1] + (R[1] - P[1]) * t2, P[2] + (R[2] - P[2]) * t2];
      let fo = nf * 9;
      front.set([...P, ...i1, ...i2], fo); nf++;
      let bo = nb * 9;
      back.set([...Q, ...R, ...i2, ...Q, ...i2, ...i1], bo); nb += 2;
    } else {
      // two positive vertices p/q, one negative n
      const S = [s0, s1, s2];
      const inn = s0 < 0 ? 0 : s1 < 0 ? 1 : 2, ip = (inn + 1) % 3, iq = (inn + 2) % 3;
      const Nn = V.slice(inn * 3, inn * 3 + 3), P = V.slice(ip * 3, ip * 3 + 3), Q = V.slice(iq * 3, iq * 3 + 3);
      const sn = S[inn], sp = S[ip], sq = S[iq];
      const t1 = sp / (sp - sn);
      const i1 = [P[0] + (Nn[0] - P[0]) * t1, P[1] + (Nn[1] - P[1]) * t1, P[2] + (Nn[2] - P[2]) * t1];
      const t2 = sq / (sq - sn);
      const i2 = [Q[0] + (Nn[0] - Q[0]) * t2, Q[1] + (Nn[1] - Q[1]) * t2, Q[2] + (Nn[2] - Q[2]) * t2];
      let fo = nf * 9;
      front.set([...P, ...Q, ...i2, ...P, ...i2, ...i1], fo); nf += 2;
      let bo = nb * 9;
      back.set([...Nn, ...i1, ...i2], bo); nb++;
    }
  }
  return { front: front.slice(0, nf * 9), back: back.slice(0, nb * 9) };
}

export function splitMeshPlane(verts, nx, ny, nz, d) {
  if (ensureCrashWasm()) {
    try {
      const w = splitMeshPlaneWasm(verts, nx, ny, nz, d);
      if (w) return w;
    } catch { /* arena exhaustion or loader race: JS mirror below */ }
  }
  return splitMeshPlaneJS(verts, nx, ny, nz, d);
}

// One explicit-Euler debris step in place over Float64Array st
// ([px,py,pz, vx,vy,vz, wx,wy,wz] per body): gravity, quadratic drag, ground
// bounce with tangential friction, angular damping.
export function stepDebrisJS(st, n, params) {
  const p = params || {};
  const dt = p.dt ?? 0.016, g = p.g ?? 9.81, drag = p.drag ?? 0, restitution = p.restitution ?? 0,
    friction = p.friction ?? 1, groundY = p.groundY ?? -1e9, angDamp = p.angDamp ?? 0;
  for (let i = 0; i < n; i++) {
    const o = i * 9;
    let vx = st[o + 3], vy = st[o + 4], vz = st[o + 5];
    vy -= g * dt;
    const sp = Math.sqrt(vx * vx + vy * vy + vz * vz);
    const q = drag * sp * dt;
    vx -= q * vx; vy -= q * vy; vz -= q * vz;
    let py = st[o + 1] + vy * dt;
    const px = st[o] + vx * dt, pz = st[o + 2] + vz * dt;
    if (py < groundY) {
      py = groundY;
      if (vy < 0) {
        vy = -vy * restitution;
        vx *= friction;
        vz *= friction;
      }
    }
    const damp = 1 - angDamp * dt;
    const dd = damp < 0 ? 0 : damp;
    st[o] = px; st[o + 1] = py; st[o + 2] = pz;
    st[o + 3] = vx; st[o + 4] = vy; st[o + 5] = vz;
    st[o + 6] *= dd; st[o + 7] *= dd; st[o + 8] *= dd;
  }
  return st;
}

export function stepDebris(st, n, params) {
  if (ensureCrashWasm()) {
    try {
      if (stepDebrisWasm(st, n, params)) return st;
    } catch { /* loader race: JS mirror below */ }
  }
  return stepDebrisJS(st, n, params);
}
