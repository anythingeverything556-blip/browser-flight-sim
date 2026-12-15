import * as THREE from 'three';
import { B738AnimationController } from './b738-animation.js';
import { B738PoseDriver } from './b738-pose.js';
import { B738_FLIGHT_DECK_LIGHTS, batchB738FixedCockpit, loadB738Cockpit, loadB738Prepared } from './b738-cockpit.js';
import { SilShadow } from './silshadow.js';
import { approximateB738Materials, correctB738ExteriorWinding, hideB738NonflightEquipment, prepareB738ExteriorMaterials, rebaseB738Skins, registerB738FlapCarriages } from './b738-msfs-skin.js';

export const B738_EYE = new THREE.Vector3(13.59, 1.48, -0.53);
export const B738_SEAT_TRAVEL = Object.freeze({ height: [-16, 14], reach: [-18, 12] });
export function b738SeatCm(raw, axis) {
  const value = typeof raw === 'string' || typeof raw === 'number' ? Number(raw) : NaN;
  return Number.isFinite(value) ? THREE.MathUtils.clamp(Math.round(value), ...B738_SEAT_TRAVEL[axis]) : 0;
}
export function b738CameraPose(seat, panel) {
  const eye = B738_EYE.clone();
  eye.x += b738SeatCm(seat.reach, 'reach') / 100;
  eye.y += b738SeatCm(seat.height, 'height') / 100;
  return { eye, yaw: 0, pitch: panel ? -0.48 : -0.16, fov: panel ? 61 : 64 };
}


export function makeB738NoseSteering(root) {
  const ring = root.getObjectByName('NLG_Steering_Ring_helper');
  if (!ring) return () => {};
  const neutral = ring.quaternion.clone();
  const q = new THREE.Quaternion(), axis = new THREE.Vector3(0, 1, 0);
  // The authored strut's local Y axis can point down. Preserve the positive
  // world-Y yaw convention used by the tire forces rather than guess its sign.
  const up = axis.clone().applyQuaternion(ring.getWorldQuaternion(q)).y < 0 ? -1 : 1;
  return angle => ring.quaternion.copy(neutral).multiply(q.setFromAxisAngle(axis, up * THREE.MathUtils.degToRad(angle)));
}
const B738_LAMP_NODES = Object.freeze({
  navigation: [['LIGHT_position_left', 0xff2323], ['LIGHT_position_right', 0x3cff83], ['LIGHT_left_trailing_nav', 0xfff6df], ['LIGHT_right_trailing_nav', 0xfff6df]],
  beacon: [['LIGHT_upper_beacon', 0xff2525], ['LIGHT_lower_beacon', 0xff2525]],
  strobe: [['LIGHT_wing_strobes_left', 0xf2f6ff], ['LIGHT_wing_strobes_right', 0xf2f6ff], ['LIGHT_tail_strobe', 0xf2f6ff]],
  landing: [['LIGHT_ll_wing_left', 0xfff6dc], ['LIGHT_ll_wing_right', 0xfff6dc]],
  taxi: [['LIGHT_nose_gear', 0xfff4d5]],
  wing: [['LIGHT_wing_inspection_left', 0xffefd7], ['LIGHT_wing_inspection_right', 0xffefd7]],
});
const B738_ALTERNATE_EMITTER = /^LIGHT_(?:(?:upper|lower)_beaconPIP|LED_ll_wing_(?:left|right)|ll_(?:left|right)_ret|(?:left|right)_runway_turnoff|LED_runway_turnoff_(?:left|right))$/;

// Use authored emitter meshes without touching the separate light lenses.
// Switch visibility, not the scene's light count or per-frame geometry.
export function attachB738ExteriorLights(root) {
  const lamps = {}, materials = new Map();
  for (const [key, list] of Object.entries(B738_LAMP_NODES)) {
    lamps[key] = list.map(([name, color]) => {
      const mesh = root.getObjectByName(name);
      if (!mesh?.isMesh) return null;
      if (!materials.has(color)) materials.set(color, new THREE.MeshBasicMaterial({ color, toneMapped:false, side:THREE.DoubleSide }));
      mesh.material = materials.get(color);
      mesh.visible = false;
      return mesh;
    });
  }
  root.traverse(o => { if (B738_ALTERNATE_EMITTER.test(o.name)) o.visible = false; });
  return { lamps,
    update(switches, time, gearLocked) {
      for (const [key, meshes] of Object.entries(lamps)) {
        const phase = time % (key === 'beacon' ? 1.15 : 1.35);
        const on = !!switches[key] && (key === 'taxi' ? gearLocked : key === 'beacon' ? phase < .16
          : key === 'strobe' ? phase < .07 || (phase > .19 && phase < .26) : true);
        for (const mesh of meshes) if (mesh) mesh.visible = on;
      }
    },
    dispose() { for (const m of materials.values()) m.dispose(); },
  };
}

// Weld the authored pane boundaries (one loop per pane despite glTF UV/normal
// seams). Model a recessed, continuous seal where the VC glazing sits inside
// the exterior opening. Reusing those perimeters preserves the steel pillars
// and glass shapes, instead of painting a dark slab across the whole nose.
function addWindshieldSeals(pane, matrix, strips) {
  const g = pane.geometry, pos = g.getAttribute('position'), index = g.index;
  const points = new Map(), edges = new Map(), ids = [];
  for (let i = 0; i < pos.count; i++) {
    const p = new THREE.Vector3().fromBufferAttribute(pos, i).applyMatrix4(matrix);
    const id = p.toArray().map(v => Math.round(v * 10000)).join(',');
    if (!points.has(id)) points.set(id, p);
    ids.push(id);
  }
  for (let i = 0, n = index?.count ?? pos.count; i + 2 < n; i += 3) {
    const tri = [];
    for (let j = 0; j < 3; j++) tri[j] = ids[index ? index.getX(i + j) : i + j];
    for (let j = 0; j < 3; j++) {
      const pair = [tri[j], tri[(j + 1) % 3]].sort(), key = pair.join(' ');
      if (pair[0] === pair[1]) continue;
      if (edges.has(key)) edges.get(key).count++;
      else edges.set(key, { pair, count: 1 });
    }
  }
  const neighbours = new Map();
  for (const { pair: [a, b], count } of edges.values()) if (count === 1) {
    for (const [p, q] of [[a, b], [b, a]]) {
      if (!neighbours.has(p)) neighbours.set(p, []);
      neighbours.get(p).push(q);
    }
  }
  const visited = new Set();
  for (const id of neighbours.keys()) {
    if (visited.has(id)) continue;
    const loop = [id]; visited.add(id);
    for (const p of loop) for (const q of neighbours.get(p)) if (!visited.has(q)) { loop.push(q); visited.add(q); }
    if (loop.length < 3 || loop.some(p => neighbours.get(p).length !== 2)) continue;
    const center = new THREE.Vector3();
    for (const p of loop) center.add(points.get(p));
    center.multiplyScalar(1 / loop.length);
    const inset = new THREE.Vector3(center.x, center.y - 0.85, center.z - 13.1).normalize().multiplyScalar(-0.026);
    const ring = new Map();
    for (const key of loop) {
      const p = points.get(key), out = p.clone().sub(center).normalize();
      ring.set(key, [p.clone().add(inset).addScaledVector(out, -.046), p.clone().add(inset).addScaledVector(out, .115)]);
    }
    for (const a of loop) for (const b of neighbours.get(a)) if (a < b) {
      const [ai, ao] = ring.get(a), [bi, bo] = ring.get(b);
      for (const p of [ai, ao, bo, ai, bo, bi]) strips.push(p.x, p.y, p.z);
    }
  }
}

// The BW exterior LOD has openings but no nose windshield triangles. Its
// similarly named glass material is for cabin windows and light lenses.
// Reuse the authored cockpit panes in aircraft coordinates. The flight deck
// is hidden in exterior view, so use a dark, opaque glass finish instead of
// letting terrain show through. The actual cockpit glazing is left untouched.
export function buildB738ExteriorWindshield(cockpitRoot) {
  cockpitRoot.updateWorldMatrix(true, true);
  const toRoot = cockpitRoot.matrixWorld.clone().invert();
  const glass = new THREE.Group();
  glass.name = 'B738-Exterior-Windshield';
  const finish = new THREE.MeshPhysicalMaterial({
    name: 'B738 exterior cockpit glazing', color: 0x182b39, emissive: 0x05090d,
    roughness: 0.28, metalness: 0.14, clearcoat: 0.45, clearcoatRoughness: 0.24,
    side: THREE.DoubleSide,
  });
  const strips = [];
  cockpitRoot.traverse(pane => {
    if (!pane.isMesh || pane.material?.name !== 'windshield_int') return;
    const mesh = new THREE.Mesh(pane.geometry, finish);
    // Do not modify the shared geometry or its authored mounting transform.
    mesh.matrix.copy(toRoot).multiply(pane.matrixWorld);
    mesh.matrixAutoUpdate = false;
    glass.add(mesh);
    addWindshieldSeals(pane, mesh.matrix, strips);
  });
  if (!glass.children.length) {
    finish.dispose();
    throw Error('737 flight-deck windshield geometry is missing');
  }
  const geometry = new THREE.BufferGeometry().setAttribute('position', new THREE.Float32BufferAttribute(strips, 3));
  geometry.computeVertexNormals();
  const rubber = new THREE.MeshStandardMaterial({ color: 0x282e32, roughness: 0.83, side: THREE.DoubleSide });
  // The double-sided seal also covers the inner edge seen at grazing angles.
  const seals = new THREE.Mesh(geometry, rubber);
  seals.name = 'B738 windscreen seals and frame backing';
  glass.add(seals);
  return { glass, dispose: () => { glass.removeFromParent(); finish.dispose(); rubber.dispose(); geometry.dispose(); } };
}

// Use the nose's actual opaque skin as a second wall behind the cockpit trim.
// Keep the authored cutouts, and never add the exterior tinted glass here.
function makeB738InteriorShell(root) {
  root.updateMatrixWorld(true);
  const inverse = root.matrixWorld.clone().invert(), transform = new THREE.Matrix4();
  const positions = [], vertices = [new THREE.Vector3(), new THREE.Vector3(), new THREE.Vector3()];
  root.getObjectByName('fuselage')?.traverse(o => {
    if (!o.isMesh || !/^NG3 Fuselage/.test(o.material?.name)) return;
    const {index, attributes} = o.geometry;
    if (!index || !attributes.position) return;
    transform.multiplyMatrices(inverse, o.matrixWorld);
    for (let i = 0; i < index.count; i += 3) {
      for (let k = 0; k < 3; k++) vertices[k].fromBufferAttribute(attributes.position, index.getX(i + k)).applyMatrix4(transform);
      if (vertices.every(v => v.z < 11.3)) continue;
      for (const {x,y,z} of vertices) positions.push(x, y, z);
    }
  });
  if (!positions.length) return null;
  const mesh = new THREE.Mesh(new THREE.BufferGeometry().setAttribute('position', new THREE.Float32BufferAttribute(positions, 3)),
    new THREE.MeshBasicMaterial({color:0x20252b, side:THREE.BackSide}));
  mesh.name = 'B738 interior nose skin';
  return mesh;
}

// Foundation for the experimental 737 exterior. The caller must supply a
// privately prepared glTF URL; this module does not bundle aircraft assets.
// MSFS material extensions, cockpit logic and model behaviors are not emulated.
export async function loadB738Exterior(url, progress, signal) {
  if (typeof url !== 'string' || !url.trim()) throw new TypeError('A prepared 737 exterior URL is required.');
  const plain = new URLSearchParams(globalThis.location?.search).get('b738paint') === 'plain';
  const gltf = await loadB738Prepared(url, json => prepareB738ExteriorMaterials(json, plain), { progress, signal });
  rebaseB738Skins(gltf.scene);
  correctB738ExteriorWinding(gltf.scene);
  approximateB738Materials(gltf.scene, plain);
  hideB738NonflightEquipment(gltf.scene);
  registerB738FlapCarriages(gltf.scene, gltf.animations);
  const innerShell = makeB738InteriorShell(gltf.scene);
  // Cast exactly the same silhouette and draw exactly the same triangles,
  // but submit fixed pieces that already share a material in a single call.
  const batches = batchB738FixedCockpit(gltf.scene, gltf.animations, 6);
  const animations = new B738AnimationController(gltf);
  for (const name of ['l_aileron_percent_key', 'r_aileron_percent_key', 'c_gear', 'l_gear', 'r_gear']) {
    if (!animations.clips.has(name)) {
      animations.dispose();
      throw new Error(`Not a supported 737 exterior: missing ${name}`);
    }
  }
  let pose;
  try { pose = new B738PoseDriver(animations); }
  catch (error) { animations.dispose(); throw error; }
  return { root: gltf.scene, animations, pose, innerShell, batches, steerNose:makeB738NoseSteering(gltf.scene) }; 
}

// Three updates matrix trees even under invisible objects. Skip the inactive
// view's tree while keeping both loaded and available for shader warm-up.
class B738View extends THREE.Group {
  updateMatrixWorld(force) {
    if (this.visible) super.updateMatrixWorld(force);
  }
}

// Experimental exterior and cockpit. The source's +Z nose
// becomes Earthwing's +X nose. MSFS materials and behaviors are approximated.
export class B738Visual {
  constructor(scene, loader = loadB738Exterior) {
    if (!scene?.isObject3D || typeof loader !== 'function') throw new TypeError('Expected a scene and loader.');
    this.scene = scene; this.loader = loader; this.root = new THREE.Group();
    scene.add(this.root); this.model = null; this.aircraft = null;
    this.glassWater = null; this.rainEff = 0; this.rainGround = 0;
    this.sil = new SilShadow(scene, [], { size: 512, r: 23, d: 64, fadeEnd: 1000 });
    this.shadow = this.sil.mesh; this.cockpit = []; this.engines = undefined;
    this.lateReady = Promise.resolve([]); this.castsWorldShadow = false;
    this.cockpitModel = null; this.cockpitLoading = null; this.cockpitView = null;
    this.windshield = null; this.disposed = false;
    const { panel, dome, displays } = B738_FLIGHT_DECK_LIGHTS;
    this.lighting = { panel, dome, displays };
    this.exteriorLights = { navigation:true, beacon:true, strobe:false, landing:false, taxi:false, wing:false };
    this.lightTime = 0; this.emitters = null;
    this.deckUp = new THREE.Vector3();
    this.beamOrigin = new THREE.Vector3(); this.beamDirection = new THREE.Vector3();
  }
  async load(url, onProgress, signal) {
    if (this.aircraft) throw new Error('737 exterior is already loaded.');
    const aircraft = await this.loader(url, e => onProgress?.(e.total ? e.loaded / e.total : 0, {
      id: `${url}:${e.group || 'geometry'}`, label: `737 exterior ${e.group || 'geometry'}`,
      loaded: e.loaded || 0, total: e.total || 0, done: e.done ?? !!(e.total && e.loaded >= e.total),
    }), signal);
    this.aircraft = aircraft;
    this.model = new B738View(); this.model.name = 'B738-exterior-prototype';
    aircraft.root.rotation.y = Math.PI / 2; this.model.add(aircraft.root); this.root.add(this.model);
    if (this.windshield) aircraft.root.add(this.windshield.glass);
    if (aircraft.innerShell) this.cockpitModel?.root.add(aircraft.innerShell);
    this.emitters = attachB738ExteriorLights(aircraft.root);
    const casters = [];
    aircraft.root.traverseVisible(o => {
      if (o.isMesh && (Array.isArray(o.material) ? o.material : [o.material]).every(m => m.visible && !m.transparent)) casters.push(o);
    });
    this.sil.setCasters(casters);
    return this;
  }
  async loadWindscreen(url, signal) {
    const response=await fetch(url,{signal}); if(!response.ok)throw Error('Exterior windscreen unavailable');
    const bytes=await response.arrayBuffer(), v=new DataView(bytes);
    if(bytes.byteLength<12 || v.getUint32(0,false)!==1163343667)throw Error('Invalid windscreen header');
    const n=v.getUint32(4,true), k=v.getUint32(8,true);
    if(!n || n>65535 || !k || k%3 || bytes.byteLength!==12+n*12+k*2)throw Error('Invalid windscreen geometry');
    const coords=new Float32Array(bytes,12,n*3), indices=new Uint16Array(bytes,12+n*12,k);
    if(!coords.every(Number.isFinite)||!indices.every(i=>i<n))throw Error('Invalid windscreen data');
    if(this.disposed||this.windshield)return;
    const geo=new THREE.BufferGeometry();geo.setAttribute('position',new THREE.BufferAttribute(coords,3));geo.setIndex(new THREE.BufferAttribute(indices,1));geo.computeVertexNormals();
    const frame=new THREE.Group(), pane=new THREE.Mesh(geo);pane.material.name='windshield_int';frame.add(pane);
    const installed=buildB738ExteriorWindshield(frame);pane.material.dispose();
    this.windshield={glass:installed.glass,dispose:()=>{installed.dispose();geo.dispose();}};this.aircraft?.root.add(this.windshield.glass);
  }
  async preloadCockpit(url, options = {}) {
    if (this.cockpitModel) return this.cockpitModel;
    if (!this.cockpitLoading) {
      this.cockpitLoading = loadB738Cockpit(url, options).then(cockpit => {
        if (this.disposed) { cockpit.dispose(); throw new Error('737 visual disposed while loading cockpit'); }
        try { this.windshield ??= buildB738ExteriorWindshield(cockpit.root); }
        catch (error) { cockpit.dispose(); throw error; }
        this.aircraft?.root.add(this.windshield.glass);
        if (this.aircraft?.innerShell) cockpit.root.add(this.aircraft.innerShell);
        cockpit.root.rotation.y = Math.PI / 2;
        this.cockpitView = new B738View();
        this.cockpitView.name = 'B738-flight-deck-view';
        this.cockpitView.visible = false;
        this.cockpitView.add(cockpit.root);
        this.root.add(this.cockpitView);
        this.cockpitModel = cockpit;
        return cockpit;
      }).catch(error => { this.cockpitLoading = null; throw error; });
    }
    return this.cockpitLoading;
  }
  setCockpitView(inside) {
    if (inside && !this.cockpitView) throw new Error('737 cockpit is not loaded');
    if (this.model) this.model.visible = !inside;
    if (this.cockpitView) this.cockpitView.visible = inside;
  }
  update(dt, fdm, camWorld, view, _env, _ground, panel) {
    this.root.position.copy(fdm.pos).sub(camWorld);
    this.root.quaternion.copy(fdm.quat);
    const model = this.aircraft?.root, inverse = model?.userData.b738PaintInverse;
    if (inverse) {
      this.root.updateMatrix(); model.updateMatrix();
      inverse.copy(this.root.matrix).multiply(model.matrix).invert();
    }
    // The cockpit has its own controls and joint tree. Exterior landing-light
    // beams still use explicit emitter updates below, not the exterior mixer.
    if (view !== 'cockpit') {
      this.aircraft?.pose.update(fdm, dt);
      this.aircraft?.steerNose?.(fdm.gearPos >= .98 && fdm.onGround ? (fdm.nosteer || 0) : 0);
    }
    this.lightTime = (this.lightTime + Math.max(0, dt || 0)) % 621;
    this.emitters?.update(this.exteriorLights, this.lightTime, fdm.gearPos >= 1 && !fdm.gearBroken?.[0]);
    if (view === 'cockpit' && this.cockpitModel) {
      this.cockpitModel.setEnvironment(this.scene.environment);
      this.deckUp.set(0, 1, 0).applyQuaternion(fdm.quat);
      this.cockpitModel.setLights({ ...this.lighting, day:_env?.daylight, overcast:_env?.overcast, up:this.deckUp });
      this.cockpitModel.update(dt, panel, fdm);
    }
    if (view === 'cockpit' || !this.aircraft || !Number.isFinite(_ground)) this.shadow.visible = false;
    else this.sil.place(fdm, camWorld, _env, _ground, Math.max(0, fdm.pos.y - _ground - 2.3), this.shadowGroundAt);
  }
  updateTerrainLights(uniforms, fdm, daylight, enabled) {
    const beams = uniforms.uF27Beam.value, aims = uniforms.uF27Aim.value;
    for (let i = 0; i < 3; i++) {
      const taxi = i === 2;
      const emitter = taxi ? this.emitters?.lamps.taxi[0] : this.emitters?.lamps.landing[i];
      beams[i].w = 0;
      if (!enabled || !emitter?.visible) continue;
      emitter.getWorldPosition(this.beamOrigin);
      const steer = taxi && fdm.onGround ? (fdm.surfN?.rud || 0) * .15 : 0;
      this.beamDirection.set(1, taxi ? -.26 : -.14, steer).normalize().applyQuaternion(fdm.quat);
      beams[i].set(this.beamOrigin.x, this.beamOrigin.y, this.beamOrigin.z, (taxi ? 1.9 : 2.35) * (1 - .72 * daylight));
      const d = this.beamDirection;
      aims[i].set(d.x, d.y, d.z, Math.cos(taxi ? .29 : .20));
    }
  }
  prepareCockpitWarm() {
    if (!this.cockpitModel) return;
    const view = this.cockpitView;
    this.cockpitModel.setEnvironment(this.scene.environment);
    const visible = view.visible;
    view.visible = true;
    return () => { view.visible = visible; };
  }
  cockpitTextures() {
    const textures = new Set();
    for (const child of this.cockpitModel?.root.children || []) child.traverseVisible(object => {
      for (const material of [object.material].flat()) {
        if (!material?.visible) continue;
        for (const value of Object.values(material)) if (value?.isTexture && value !== material.envMap) textures.add(value);
      }
    });
    return textures;
  }
  cargoMoving() { return false; }
  registerOccluders() { return 0; }
  attachSelfShadow() { return false; }
  renderShadowMap(renderer) {
    if (!this.shadow.visible) return;
    const fdm = this.sil.last?.fdm;
    this.sil.render(renderer, this.root, [fdm?.gearPos || 0, (fdm?.flaps || 0) / 40, fdm?.spoilers || 0]);
  }
  event() {}
  dispose() {
    this.disposed = true;
    this.windshield?.dispose(); this.windshield = null;
    this.cockpitModel?.dispose();
    this.cockpitView?.removeFromParent();
    this.cockpitModel = null; this.cockpitView = null;
    this.aircraft?.animations.dispose();
    this.aircraft?.batches?.dispose();
    this.aircraft?.innerShell?.removeFromParent();
    this.aircraft?.innerShell?.geometry.dispose();
    this.aircraft?.innerShell?.material.dispose();
    this.emitters?.dispose(); this.emitters = null;
    if (this.model) this.root.remove(this.model);
    this.scene.remove(this.root); this.aircraft = null; this.model = null;
    this.sil.setCasters([]);
    this.scene.remove(this.shadow);
    this.shadow.geometry.dispose(); this.shadow.material.dispose();
    this.sil.rt.dispose(); this.sil.mat.dispose();
  }
}
