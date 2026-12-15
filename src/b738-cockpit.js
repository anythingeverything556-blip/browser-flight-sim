import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { B738AnimationController } from './b738-animation.js';
import { b738GearLamp } from './b738-controls.js';
import { readResponseBytes } from './load-tracker.js';
import { correctB738RigidWinding, useB738TwoChannelNormals } from './b738-msfs-skin.js';

export const B738_COCKPIT_CLIPS = ['yokes_l_r_ca', 'yokes_l_r_fo', 'yokes_fore_aft_ca', 'yokes_fore_aft_fo', 'ngx_rudder_pedals_l_r'];
export const B738_LEVER_CLIPS = Object.freeze({
  flap:'ngx_switch_714_a', gear:'ngx_switch_455_a', speedbrake:'ngx_switch_679_a',
  thrust1:'ngx_switch_683_a', thrust2:'ngx_switch_686_a', reverse1:'ngx_switch_680_a', reverse2:'ngx_switch_681_a',
  brake1:'ngx_left_footbrake', brake2:'ngx_right_footbrake',
});
const LIVE_CLIPS = new Set([...B738_COCKPIT_CLIPS, ...Object.values(B738_LEVER_CLIPS)]);
export const b738LeverChannel = (name, node) => node === `${name}_helper`;
export function b738LeverPhases(fdm) {
  const unit = v => THREE.MathUtils.clamp(Number.isFinite(v) ? v : 0, 0, 1);
  const brake = unit(fdm.brakes);
  // In the supplied clip phase 0 is physically forward, toward the MCP.
  const thrust = i => 1 - unit(fdm.throttle + (fdm.leverTrim?.[i] || 0));
  const rev = i => { const x = unit(fdm.engines?.[i]?.rev); return x === 0 ? 0 : .5 + .5 * x; };
  return { flap: .8 * unit(fdm.flapCmd / 8), gear: fdm.gearDown ? .6 : 0, speedbrake: unit(fdm.spoilers),
    thrust1:thrust(0), thrust2:thrust(1), reverse1:rev(0), reverse2:rev(1), brake1:brake, brake2:brake };
}
const STOWED = /collision|ngx_shade|window_shade|environmental_occluder|sunblock_main|yoke.*checklist|^(?:Combiner[ _]|MCP_Honeywell_Group$|BBJ Panel$|BBJ_Hide_AHI$|tablet_vis$|HGS$|HGS Pedestal Group$|pressurization_panel_Old$|ER only annuns overhead$)/i;
const DISPLAY_MATERIAL = /^(?:DUS|EICASCDU|VC(?:ISFD|MCP|RADIO|CHRONO|HGS|TABLET(?:CA|FO)))$/i;
const NEAR_PANEL_DETAIL = /^(?:VC025x|VC006x?|VC024|VC057|VC039c?|VC037xxx|VC035x?|VC084|VC069b|VC050|VC095x+|VC096x|VC046x|VC122)$/i;
// Keep the supplied lighting layers, not the annunciator, windshield or
// cabin sheets. A generic dimmer must never light all warning lamps at once.
const MCP_KEYS = {
  396:['VOR LOC'], 381:['N1'], 386:['VNAV'], 382:['SPEED','mode:spd','apSpdOn'],
  393:['APP','mode:appr','apApprOn'], 391:['LVL CHG','mode:flch','apFlchOn'],
  392:['HDG SEL','mode:hdg','apHdgSel'], 397:['LNAV','mode:nav','apNavOn'],
  394:['ALT HLD','mode:alt','apAltOn'], 395:['V/S','mode:vs','apVsOn'],
  402:['CMD A','ap','apOn'], 404:['CWS A'], 403:['CMD B'], 405:['CWS B'],
};
const MCP_SELECTORS = {376:['courseL','Captain course'], 384:['spd','Selected speed'], 390:['hdg','Selected heading'],
  400:['alt','Selected altitude'], 401:['vs','Selected vertical speed'], 409:['courseR','First officer course']};
const ALERTS = {339:'A/P', 340:'A/T', 341:'FMC', 443:'A/P', 444:'A/T', 445:'FMC'};
const LEVER_PICKS = {
  455:{kind:'b738',action:'gear',label:'Landing gear'},
  714:{kind:'b738',action:'flaps',label:'Flaps — scroll or click down; Shift-click up'},
  679:{kind:'b738',action:'spoilers',label:'Speedbrake'},
  680:{kind:'b738',action:'reverse',label:'Reverse thrust (on ground)'},
  681:{kind:'b738',action:'reverse',label:'Reverse thrust (on ground)'},
  683:{kind:'throttle',engineIndex:0,label:'Left thrust lever — drag'},
  686:{kind:'throttle',engineIndex:1,label:'Right thrust lever — drag'},
};
const LEGEND_LIGHTS = /^(?:VC0(?:38x?|31(?: FO| CAx?| Captain)?|55|71|70|68x?|24c Capt|29 (?:Captain|opaque)|53 (?:Capt|FO)|51|59|65(?:_Opaque|x)?|40 Emissivex?|41 Emissivex?|49 Emissivex?|49 Emiss OPQ|38 Emis OH|62[de]|43 Emissive|90|39D|39e Farenheit)|VC24 Emis|VC62H|VC12[12])$/i;
// Keep authored lettering readable independently of scenery LOD and camera angle.
export const b738HighDetailLegend = name => NEAR_PANEL_DETAIL.test(name || '') || LEGEND_LIGHTS.test(name || '') || /^(?:ANNUNS|Knobs|MASTER CAUTION|DuBezel25B)$/i.test(name || '');
export const B738_FLIGHT_DECK_LIGHTS = Object.freeze({ day:1, panel:0.20, dome:0.50, displays:0.94 });
export function b738LightLevels({ day, panel, dome, displays } = B738_FLIGHT_DECK_LIGHTS) {
  const level = (value, key) => THREE.MathUtils.clamp(Number.isFinite(value) ? value : B738_FLIGHT_DECK_LIGHTS[key], 0, 1);
  return { day:level(day, 'day'), panel:level(panel, 'panel'), dome:level(dome, 'dome'), displays:level(displays, 'displays') };
}

export function b738CabinDaylight(day, overcast) {
  return THREE.MathUtils.clamp(day, 0, 1) * (1 - .55 * THREE.MathUtils.clamp(overcast || 0, 0, 1));
}

function useB738CockpitFill(material, fill, domeFill, pilotUp, windowLight, panelLight) {
  const prev = material.onBeforeCompile, key = material.customProgramCacheKey();
  material.onBeforeCompile = function (shader, renderer) {
    prev.call(this, shader, renderer);
    Object.assign(shader.uniforms, { b738FlightDeckFill: fill, b738DomeFill: domeFill, b738DeckUp: pilotUp,
      b738WindowLight: windowLight, b738PanelLight: panelLight });
    shader.fragmentShader = `uniform vec3 b738FlightDeckFill, b738DomeFill, b738DeckUp;
      uniform float b738WindowLight, b738PanelLight;\n` + shader.fragmentShader.replace('#include <lights_fragment_end>', `
      #include <lights_fragment_end>
      // The world lights describe an unobstructed airframe. The deck is
      // enclosed: attenuate the global sun/sky and admit diffuse window light.
      reflectedLight.directDiffuse *= b738WindowLight;
      reflectedLight.directSpecular *= b738WindowLight * 0.60;
      reflectedLight.indirectDiffuse *= 0.32;
      reflectedLight.indirectSpecular *= 0.45;
      vec3 worldN = inverseTransformDirection(normal, viewMatrix);
      float towardDome = max(dot(worldN, b738DeckUp), 0.0);
      // The warm dome falls on upward-facing surfaces rather than making the
      // entire cockpit glow. Flood from the panel dimmer stays much weaker.
      reflectedLight.indirectDiffuse += diffuseColor.rgb * (b738FlightDeckFill
        + b738DomeFill * (0.24 + 0.76 * towardDome) + b738PanelLight * vec3(1.0, 0.65, 0.33));`);
  };
  material.customProgramCacheKey = () => `${key}:b738-flight-deck-fill-v2`;
}

export function prepareB738CockpitNodes(json) {
  // A single passenger NG configuration: keep Collins MCP and the newer
  // pressurization panel. The prepared model contains optional equipment at
  // overlapping positions; MSFS normally selects variants using behaviors.
  const visited = new Set();
  const stow = index => {
    if (visited.has(index)) return;
    visited.add(index);
    const node = json.nodes[index];
    delete node.mesh;
    delete node.skin;
    for (const child of node.children || []) stow(child);
  };
  for (const [i, node] of json.nodes.entries()) if (STOWED.test(node.name || '')) stow(i);
  return json;
}

// Keep base colour pixels, the selected authored lighting layers, vertex
// colours, blend alpha and MASK cutoffs; do not fetch discarded maps.
export function prepareB738CockpitMaterials(json) {
  if (!json || !Array.isArray(json.materials)) throw new TypeError('Expected glTF materials.');
  for (const material of json.materials) {
    const ext = material.extensions || {};
    const hidden = Object.hasOwn(ext, 'ASOBO_material_invisible') || Object.hasOwn(ext, 'ASOBO_material_environment_occluder')
      || (/^Layer \d+$/i.test(material.name || '') && Object.hasOwn(ext, 'ASOBO_material_alphamode_dither'));
    const modeLight = material.name === 'VC034 Backlight Collins';
    const legend = !hidden && LEGEND_LIGHTS.test(material.name || '') && !!material.emissiveTexture;
    const lit = modeLight || legend || (!hidden && material.alphaMode !== 'BLEND' && !DISPLAY_MATERIAL.test(material.name || '')
      && !!material.pbrMetallicRoughness?.baseColorTexture && !Object.hasOwn(ext, 'ASOBO_material_blend_gbuffer'));
    if (!lit || !NEAR_PANEL_DETAIL.test(material.name || '')) {
      delete material.normalTexture;
      delete material.occlusionTexture;
    }
    if (!legend && !modeLight) {
      // glTF applies emissiveFactor even without a map. Leaving the authored
      // factor behind turns an unlit annunciator (or switch) solid white.
      delete material.emissiveTexture;
      delete material.emissiveFactor;
    } else material.emissiveFactor = [1, 1, 1];
    if (material.pbrMetallicRoughness) {
      delete material.pbrMetallicRoughness.metallicRoughnessTexture;
      if (hidden || modeLight) delete material.pbrMetallicRoughness.baseColorTexture;
      if (modeLight) material.pbrMetallicRoughness.baseColorFactor = [0,0,0,1];
      if (lit) {
        material.pbrMetallicRoughness.metallicFactor = 0;
        material.pbrMetallicRoughness.roughnessFactor = 0.87;
      }
    }
    material.doubleSided = true;
    material.extras = { ...material.extras, b738Hidden: hidden, b738Legend: legend,
      b738Decal: Object.hasOwn(ext, 'ASOBO_material_blend_gbuffer'),
      b738Order: ext.ASOBO_material_draw_order?.drawOrderOffset || 0 };
    material.extensions = lit ? {} : { KHR_materials_unlit: {} };
  }
  json.extensionsUsed = [...new Set([...(json.extensionsUsed || []), 'KHR_materials_unlit'])];
  return json;
}

// This is an approximation, not the MSFS/PMDG display or behavior runtime.
// Bind only the controls with simulated functions, not every modeled switch.
export async function loadB738Cockpit(url, options = {}) {
  if (typeof url !== 'string' || !url.trim()) throw new TypeError('A prepared 737 cockpit URL is required.');
  const gltf = await loadB738Prepared(url, json => {
    prepareB738CockpitNodes(prepareB738CockpitMaterials(json));
    // Drop inactive clips while retaining node and joint identities.
    json.animations = json.animations.filter(clip => LIVE_CLIPS.has(clip.name)).map(clip =>
      B738_COCKPIT_CLIPS.includes(clip.name) ? clip : {...clip, channels:clip.channels.filter(c => b738LeverChannel(clip.name, json.nodes[c.target.node]?.name))});
  }, options);
  // The authored triangle order opposes the vertex normals on this flight
  // deck too. DoubleSide alone reverses the lighting on the visible surfaces.
  correctB738RigidWinding(gltf.scene);
  const tuned = new Set(), litMaterials = [], legends = [], mcpFaces = [], pickMeshes = [];
  const fill = {value:new THREE.Color()}, domeFill = {value:new THREE.Color()}, pilotUp = {value:new THREE.Vector3(0, 1, 0)};
  const windowLight = {value:.35}, panelLight = {value:0};
  let environment = null, previousLights;
  function setLights(values) {
    if (values?.up) pilotUp.value.copy(values.up);
    const next = b738LightLevels(values);
    next.day = b738CabinDaylight(next.day, values?.overcast);
    if (previousLights && Object.keys(next).every(k => Math.abs(previousLights[k] - next[k]) < .005)) return;
    previousLights = next;
    const {day, panel, dome, displays} = next;
    fill.value.setRGB(.009 + day * .26, .011 + day * .28, .016 + day * .31);
    const domePower = dome ** 1.4;
    domeFill.value.setRGB(domePower * .72, domePower * .55, domePower * .39);
    windowLight.value = .19 + day * .24;
    panelLight.value = .065 * panel ** 1.35;
    for (const m of legends) m.emissiveIntensity = panel * 1.2;
    for (const {material} of mcpFaces) material.color.setScalar(.66 + day * .21 + panel * .13);
    panels.setBrightness(displays);
  }
  gltf.scene.traverse(object => {
    if (!object.isMesh) return;
    for (const material of (Array.isArray(object.material) ? object.material : [object.material])) {
      if (!tuned.has(material)) {
        tuned.add(material);
        if (material.userData.b738Hidden) material.visible = false;
        if (material.transparent) { material.depthWrite = false; material.forceSinglePass = true; }
        if (material.map) material.map.anisotropy = 4;
        if (material.isMeshStandardMaterial) {
          material.envMapIntensity = 0.18;
          litMaterials.push(material);
          if (material.aoMap) { material.aoMapIntensity = 0.65; material.aoMap.anisotropy = 8; }
          useB738TwoChannelNormals(material);
          if (material.userData.b738Legend && material.emissiveMap) {
            material.emissiveMap.anisotropy = 8;
            legends.push(material);
          }
          if (!material.transparent) useB738CockpitFill(material, fill, domeFill, pilotUp, windowLight, panelLight);
        }
      }
      if (material.userData.b738Decal && material.map) {
        material.polygonOffset = true;
        material.polygonOffsetFactor = -1;
        material.polygonOffsetUnits = -2;
        object.renderOrder = 10 + material.userData.b738Order;
      }
    }
  });
  gltf.scene.updateMatrixWorld(true);
  gltf.scene.traverse(object => {
    if (!object.isMesh) return;
    if (object.material?.name === 'VC034 Backlight Collins') { object.visible = false; return; }
    let control = null, mcp = null;
    for (let o = object; o && !control; o = o.parent) {
      if (/^(?:YOKE_LEFT|yokes_l_r_fo)$/i.test(o.name)) control = {kind:'b738Yoke', action:'yoke', label:'Control wheel — drag to roll or pitch'};
      if (/^ngx_(?:left|right)_footbrake_helper$/.test(o.name)) control = {kind:'b738Brake', action:'brake', label:'Toe brakes — hold'};
      if (control) break;
      const key = /^(?:x\d+_)?ngx_switch_(\d+)_(?:a(?:_|$)|anim$)/.exec(o.name)?.[1];
      if (!key) continue;
      if (LEVER_PICKS[key]) control = LEVER_PICKS[key];
      else if (MCP_KEYS[key] && object.material?.name === 'ANNUNS') {
        mcp = MCP_KEYS[key];
        control = {kind:'b738', action:mcp[1], label:mcp[1] ? mcp[0] : `${mcp[0]} — not simulated`};
      } else if (MCP_SELECTORS[key] && object.material?.name === 'Knobs') {
        const [action,label] = MCP_SELECTORS[key];
        control = {kind:'b738Selector', action, label:`${label} — scroll or click; Shift-click decreases`};
      } else if ((key === '342' || key === '442') && object.material?.name === 'DuBezel25B') {
        control = {kind:'b738', action:'test', label:'Hold for TEST 1; Shift-hold for TEST 2'};
      } else if (ALERTS[key] && object.material?.name === 'VCFOHGS') {
        mcp = [ALERTS[key],null,null,true];
        control = {kind:'b738', action:'alert', label:`${ALERTS[key]} annunciator`};
      }
    }
    if (!control || !object.material?.visible) return;
    object.userData.b738Pick = control;
    pickMeshes.push(object);
    if (!mcp) return;
    const geometry = b738ReferencedVertices(object.geometry);
    if (!cockpitButtonUV(geometry, object.matrixWorld)) { geometry.dispose(); return; }
    const canvas = document.createElement('canvas'); canvas.width = 128; canvas.height = 64;
    const ctx = canvas.getContext('2d'), map = new THREE.CanvasTexture(canvas);
    map.colorSpace = THREE.SRGBColorSpace;
    const material = new THREE.MeshBasicMaterial({map, side:THREE.DoubleSide, toneMapped:false});
    object.geometry = geometry; object.material = material;
    mcpFaces.push({ctx, map, material, geometry, label:mcp[0], key:mcp[2], alert:!!mcp[3], active:null});
  });
  const hits = [];
  const isPickVisible = object => {
    for (let o = object; o; o = o.parent) if (!o.visible) return false;
    return true;
  };
  const panels = makePanels(gltf.scene);
  const batches = batchB738FixedCockpit(gltf.scene, gltf.animations);
  setLights();
  const animations = new B738AnimationController(gltf);
  const leverPose = Object.create(null);
  const fraction = value => (Math.max(-1, Math.min(1, Number.isFinite(value) ? value : 0)) + 1) / 2;
  return {
    root: gltf.scene, batches: batches.stats, setLights, pickMeshes,
    pick(ray) {
      hits.length = 0;
      ray.intersectObjects(pickMeshes, false, hits);
      return hits.find(h => isPickVisible(h.object))?.object.userData.b738Pick || null;
    },
    setEnvironment(map) {
      if (environment === (map ||= null)) return;
      const recompile = Boolean(environment) !== Boolean(map);
      environment = map;
      for (const material of litMaterials) {
        if (recompile) material.needsUpdate = true;
        material.envMap = map;
      }
    },
    update(dt, panel, fdm) {
      const surf = fdm?.surfN || {};
      // Airframe trim changes the effective elevator angle, not the pilot's column.
      const column = fdm?.surf?.de ?? surf.el;
      for (const [name, value] of [['yokes_l_r_ca', surf.ail], ['yokes_l_r_fo', surf.ail], ['yokes_fore_aft_ca', column], ['yokes_fore_aft_fo', column], ['ngx_rudder_pedals_l_r', surf.rud]]) {
        if (animations.clips.has(name)) animations.setClipFraction(name, fraction(value));
      }
      if (fdm) for (const [key, target] of Object.entries(b738LeverPhases(fdm))) {
        const clip = B738_LEVER_CLIPS[key];
        if (!animations.clips.has(clip)) continue;
        const before = leverPose[key] ?? target;
        const step = Math.max(0, Math.min(dt || 0, .1)) * 8;
        const pose = key === 'thrust1' || key === 'thrust2' ? target : before + THREE.MathUtils.clamp(target - before, -step, step);
        leverPose[key] = pose;
        animations.setClipFraction(clip, pose);
      }
      animations.evaluate();
      for (const face of mcpFaces) {
        const active = face.alert ? (panel?.b738LampTest || 0) : !!(face.key && panel?.apOn && panel[face.key]);
        if (face.active === active) continue;
        face.active = active;
        const {ctx} = face;
        const amber = face.label === 'FMC' || active === 1;
        ctx.fillStyle = face.alert && active ? (amber ? '#eb9b34' : '#e5453d') : '#121619';
        ctx.fillRect(0,0,128,64);
        ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
        ctx.fillStyle = face.alert ? (active ? '#1c0e09' : '#8f886f') : '#f1f0dd';
        ctx.font = 'bold 34px sans-serif'; ctx.fillText(face.label, 64, 36, 116);
        if (active && !face.alert) { ctx.fillStyle = '#7cfc9e'; ctx.fillRect(23, 6, 82, 5); }
        face.map.needsUpdate = true;
      }
      panels.update(dt, panel, fdm);
    },
    dispose() {
      animations.dispose(); panels.dispose(); batches.dispose();
      for (const f of mcpFaces) { f.geometry.dispose(); f.material.dispose(); f.map.dispose(); }
    },
  };
}

// Bake only fixed, opaque, non-interactive meshes, grouped by material and
// aircraft-local region. No decimation, texture resampling, or culling a
// movable part as though it were static. The originals remain in the tree.
export function batchB738FixedCockpit(root, clips, cellSize = 2.3) {
  root.updateMatrixWorld(true);
  const inverse = root.matrixWorld.clone().invert();
  const nodes = new Set(), groups = new Map(), generated = [], hidden = [];
  for (const clip of clips) for (const track of clip.tracks) {
    const target = THREE.PropertyBinding.findNode(root, THREE.PropertyBinding.parseTrackName(track.name).nodeName);
    if (target) nodes.add(target);
  }
  const moving = new Set();
  for (const node of nodes) node.traverse(o => moving.add(o));
  const mat4 = new THREE.Matrix4(), center = new THREE.Vector3();
  const negative = new Set();
  root.traverseVisible(mesh => {
    const g = mesh.geometry, m = mesh.material;
    if (!mesh.isMesh || mesh.isSkinnedMesh || moving.has(mesh) || mesh.children.length ||
        !m?.visible || m.transparent || mesh.userData.b738LiveDisplay || mesh.userData.b738Pick ||
        /^(?:LIGHT_|.*(?:_tire_still|nose_wheel_still)$)/i.test(mesh.name) ||
        /glass|window|windshield/i.test(m.name) || g.groups.length || Object.keys(g.morphAttributes).length ||
        !g.getAttribute('position') || g.drawRange.start !== 0 || g.drawRange.count !== Infinity) return;
    mat4.multiplyMatrices(inverse, mesh.matrixWorld);
    const determinant = mat4.determinant();
    if (!determinant || (determinant < 0 && !g.index)) return;
    if (determinant < 0) negative.add(mesh);
    if (!g.boundingBox) g.computeBoundingBox();
    g.boundingBox.getCenter(center).applyMatrix4(mat4);
    const attrs = Object.keys(g.attributes).sort().map(name => `${name}/${g.attributes[name].itemSize}`);
    const cell = [center.x,center.y,center.z].map(v => Math.floor(v / cellSize));
    const key = [m.id, mesh.renderOrder, mesh.layers.mask, mesh.castShadow, mesh.receiveShadow, !!g.index, cell, attrs].join('|');
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(mesh);
  });
  for (const meshes of groups.values()) {
    if (meshes.length < 2) continue;
    const geometries = meshes.map(mesh => {
      const g = b738ReferencedVertices(mesh.geometry).applyMatrix4(mat4.multiplyMatrices(inverse, mesh.matrixWorld));
      if (negative.has(mesh)) {
        for (let i = 0; i < g.index.count; i += 3) {
          const b = g.index.getX(i + 1); g.index.setX(i + 1, g.index.getX(i + 2)); g.index.setX(i + 2, b);
        }
        const tangents = g.getAttribute('tangent');
        if (tangents) for (let i = 0; i < tangents.count; i++) tangents.setW(i, -tangents.getW(i));
      }
      return g;
    });
    const geometry = mergeGeometries(geometries);
    geometries.forEach(g => g.dispose());
    if (!geometry) continue;
    const first = meshes[0], mesh = new THREE.Mesh(geometry, first.material);
    mesh.name = 'B738 fixed cockpit batch';
    mesh.layers.mask = first.layers.mask;
    mesh.castShadow = first.castShadow; mesh.receiveShadow = first.receiveShadow; mesh.renderOrder = first.renderOrder;
    root.add(mesh); generated.push(mesh);
    // These are non-animated leaves. Remove them from the hot matrix and
    // render walks, but keep their original parents for reversible disposal.
    for (const source of meshes) { hidden.push([source, source.parent]); source.visible = false; source.removeFromParent(); }
  }
  return { stats:{ sources:hidden.length, batches:generated.length }, dispose() {
    for (const mesh of generated) { mesh.removeFromParent(); mesh.geometry.dispose(); }
    for (const [mesh, parent] of hidden) { mesh.visible = true; parent.add(mesh); }
  } };
}

// The source interleaves quantized normals/tangents and shares one vertex
// accessor across several material primitives. Copy only used vertices and
// bake into float32 so rotating a batch never re-quantizes those directions.
function b738ReferencedVertices(source) {
  const geo = new THREE.BufferGeometry(), ids = [];
  if (source.index) {
    const local = new Map(), indices = [];
    for (let i = 0; i < source.index.count; i++) {
      const v = source.index.getX(i);
      if (!local.has(v)) { local.set(v, ids.length); ids.push(v); }
      indices.push(local.get(v));
    }
    geo.setIndex(indices);
  } else {
    for (let i = 0; i < source.getAttribute('position').count; i++) ids.push(i);
  }
  for (const [name, a] of Object.entries(source.attributes)) {
    const values = new Float32Array(ids.length * a.itemSize);
    for (let i = 0; i < ids.length; i++) for (let j = 0; j < a.itemSize; j++) values[i * a.itemSize + j] = a.getComponent(ids[i], j);
    geo.setAttribute(name, new THREE.BufferAttribute(values, a.itemSize));
  }
  return geo;
}

// All external image sources referenced by the active scene and the selected
// materials. Register these before parsing so the download totals don't start
// at one texture and grow with every GLTFLoader request.
export function b738ImageUris(json) {
  const materials = new Set();
  for (const n of json.nodes || []) {
    for (const p of json.meshes?.[n.mesh]?.primitives || []) materials.add(p.material);
  }
  const images = new Set();
  for (const index of materials) {
    const m = json.materials?.[index];
    if (!m) continue;
    for (const texture of [m.pbrMetallicRoughness?.baseColorTexture, m.pbrMetallicRoughness?.metallicRoughnessTexture, m.normalTexture, m.occlusionTexture, m.emissiveTexture]) {
      const t = json.textures?.[texture?.index];
      const image = json.images?.[t?.extensions?.EXT_texture_webp?.source ?? t?.source];
      if (image?.uri) images.add(image.uri);
    }
  }
  return images;
}

// The optimized manifest is optional (e.g. the owner ZIP or dev server). No
// fallback for broken packs: fail visibly instead of downloading both versions.
export async function loadB738Prepared(url, prepare, { progress, signal } = {}) {
  const original = new URL(url, globalThis.location.href);
  const base = new URL('.', original);
  const urlFast = new URL(original.href);
  urlFast.pathname = original.pathname.replace(/\.gltf$/, '.fast.gltf.pack');
  const options = { signal };
  const downloads = new Map();
  function track(group, id, loaded = 0, total = 0, done = false) {
    if (!progress) return;
    if (!downloads.has(group)) downloads.set(group, new Map());
    const files = downloads.get(group);
    files.set(id, { loaded, total: done ? loaded : (total || files.get(id)?.total || 0), done });
    let bytes = 0, known = 0, complete = 0, expected = 0;
    for (const f of files.values()) {
      bytes += f.loaded; expected += Math.max(f.loaded, f.total);
      known += Number(f.total > 0 || f.done); complete += Number(f.done);
    }
    progress({ group, loaded: bytes, total: known === files.size ? expected : 0, done: complete === files.size });
  }
  function read(response, group, id) {
    return readResponseBytes(response, (loaded, total, done) => track(group, id, loaded, total, done));
  }
  let json;
  const packedOnly = typeof __B738_PACKED_ONLY__ !== 'undefined' && __B738_PACKED_ONLY__;
  const rawRequested = !packedOnly && new URLSearchParams(globalThis.location.search).has('b738raw');
  if (typeof DecompressionStream === 'function' && urlFast.href !== original.href && !rawRequested) {
    const r = await fetch(urlFast, options);
    if (r.ok && !r.headers.get('content-type')?.includes('text/html')) {
      const bytes = await read(r, 'model index', urlFast.href);
      const packed = await new Response(new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip'))).json();
      if (packed.buffers.every(b => ['brotli', 'brotli-delta', 'gzip'].includes(b.extras?.b738Codec || 'gzip'))) json = packed;
      else throw Error('Unsupported 737 pack codec');
    } else if (!r.ok && r.status !== 404) throw Error(`737 fast manifest: HTTP ${r.status}`);
  }
  if (!json) {
    if (packedOnly) throw Error('The compact 737 model pack is unavailable. No full-resolution fallback was downloaded.');
    const r = await fetch(original, options);
    if (!r.ok) throw Error(`737 model: HTTP ${r.status}`);
    json = JSON.parse(new TextDecoder().decode(await read(r, 'model index', original.href)));
  }
  if (packedOnly) for (const entry of [...json.buffers, ...json.images]) {
    // No absolute URL, parent traversal or network dependencies off the Pages host.
    if (!/^(?:[\w-]+\/)*[\w.-]+\.(?:pack|webp)$/i.test(entry.uri)) throw Error('Invalid compact 737 asset path');
  }
  prepare(json);
  const manager = new THREE.LoadingManager();
  const imageSizes = new Map(json.images?.filter(i => i.uri).map(i => [new URL(i.uri, base).href, i.extras?.b738TransferBytes || 0]));
  const images = new Map();
  // Bound in-flight transfers and image decodes; do not resize, drop mipmaps or change any sampler.
  let active=0; const wait=[];
  async function decodeSlot(job){if(active>=3)await new Promise(r=>wait.push(r));else active++;try{signal?.throwIfAborted();return await job();}finally{if(wait.length)wait.shift()();else active--;}}
  let textureError;
  for (const path of b738ImageUris(json)) {
    const uri = new URL(path, base).href;
    track('textures', uri, 0, imageSizes.get(uri));
  }
  // Stream the same bytes Three.js would normally fetch as a blob, preserving
  // the glTF loader's ImageBitmap decode options and all source pixels.
  const textureTransport = {
    isImageBitmapLoader: true,
    load(path, onLoad, _onProgress, onError) {
      if (!images.has(path)) {
        track('textures', path, 0, imageSizes.get(path));
        images.set(path, decodeSlot(async () => { const response=await fetch(path, options);
          if (!response.ok) throw Error(`737 texture: HTTP ${response.status} (${path})`);
          const bytes = await read(response, 'textures', path);
          const blob = new Blob([bytes], { type: response.headers.get('content-type') || '' });
          if (textureTransport.isImageBitmapLoader) return createImageBitmap(blob, { premultiplyAlpha: 'none', colorSpaceConversion: 'none' });
          const url = URL.createObjectURL(blob);
          try {
            const image = new Image(); image.src = url; await image.decode();
            const texture = new THREE.Texture(image); texture.needsUpdate = true; return texture;
          } finally { URL.revokeObjectURL(url); }
        }));
      }
      images.get(path).then(onLoad, error => { textureError ??= error; onError(error); });
    },
  };
  manager.addHandler(/\.(?:webp|png|jpe?g)(?:\?|$)/i, textureTransport);
  let worker;
  let nextDecode = 0;
  const pending = new Map();
  function decodeBrotli(compressed, byteLength, deltaStride) {
    if (!worker) {
      worker = new Worker(new URL('./b738-pack-worker.js', import.meta.url), { type: 'module' });
      worker.onmessage = ({data:{id, buffer, error}}) => {
        const request = pending.get(id);
        if (!request) return;
        pending.delete(id);
        if (error) request.reject(Error(error)); else request.resolve(buffer);
      };
      worker.onerror = () => {
        for (const request of pending.values()) request.reject(Error('737 geometry decoder failed'));
        pending.clear();
      };
    }
    return new Promise((resolve, reject) => {
      const id = ++nextDecode;
      pending.set(id, {resolve, reject});
      worker.postMessage({id, compressed, byteLength, deltaStride}, [compressed]);
    });
  }
  const loader = new GLTFLoader(manager).register(parser => {
    textureTransport.isImageBitmapLoader = !!parser.textureLoader.isImageBitmapLoader;
    const buffers = new Map();
    for (const { uri, byteLength, extras } of parser.json.buffers) {
      if (uri) track('geometry', uri, 0, extras?.transferBytes || byteLength);
    }
    function unpack(i) {
      if (!buffers.has(i)) {
        const { uri, byteLength, extras } = parser.json.buffers[i];
        const codec = extras?.b738Codec || (extras?.b738Gzip ? 'gzip' : null);
        if (codec && !/^fast-(?:cockpit|exterior)-[a-f0-9]{16}\.pack$/.test(uri)) throw Error('Invalid packed 737 buffer reference');
        buffers.set(i, fetch(new URL(uri, base), options).then(async r => {
          if (!r.ok) throw Error(`737 geometry: HTTP ${r.status}`);
          const bytes = await read(r, 'geometry', uri);
          const delta = codec === 'brotli-delta';
          const stride = extras?.b738DeltaStride;
          if (delta && (!Number.isInteger(stride) || stride < 2 || stride > 64 || byteLength % stride)) throw Error('Invalid 737 geometry delta stride');
          const output = codec === 'brotli' || delta ? await decodeBrotli(bytes.buffer, byteLength, delta ? stride : 0) : codec === 'gzip'
            ? await new Response(new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip'))).arrayBuffer()
            : bytes.buffer;
          if (output.byteLength !== byteLength) throw Error('737 geometry is incomplete');
          return output;
        }));
      }
      return buffers.get(i);
    }
    return { name: 'Earthwing lossless 737 geometry', loadBufferView(index) {
      const v = parser.json.bufferViews[index];
      if (!parser.json.buffers[v.buffer].uri) return null;
      return unpack(v.buffer).then(b => b.slice(v.byteOffset || 0, (v.byteOffset || 0) + v.byteLength));
    } };
  });
  try {
    const gltf = await loader.parseAsync(json, base.href);
    if (textureError) throw textureError;
    signal?.throwIfAborted();
    return gltf;
  } finally { worker?.terminate(); }
}

const DU_MESHES = {
  Main_Panel_DU_Screen_LO: 'pfd', Main_Panel_DU_Screen_RO: 'pfd',
  Main_Panel_DU_Screen_LI: 'nav', Main_Panel_DU_Screen_RI: 'nav',
  DU_Bezel_Center: 'engine', Object1150: 'secondary', Collins_Display: 'mcp',
};

// Refit the browser-generated textures to the authored display glass. The
// source UVs target a proprietary atlas; these meshes use their own flat X/Z
// coordinates. There are no floating rectangles in front of the instruments.
export function flightDisplayUV(geometry) {
  const pos = geometry.getAttribute('position');
  const box = new THREE.Box3(), v = new THREE.Vector3(), index = geometry.index;
  // Some display primitives (the CDU especially) share the housing's vertex
  // accessor. Fit the screen to its own triangles, not to the button panel.
  for (let i = 0, count = index?.count ?? pos.count; i < count; i++) {
    box.expandByPoint(v.fromBufferAttribute(pos, index ? index.getX(i) : i));
  }
  const { min, max } = box;
  if (!(max.x > min.x && max.z > min.z)) return false;
  const uv = new Float32Array(pos.count * 2);
  for (let i = 0; i < pos.count; i++) {
    uv[2 * i] = (pos.getX(i) - min.x) / (max.x - min.x);
    uv[2 * i + 1] = 1 - (pos.getZ(i) - min.z) / (max.z - min.z);
  }
  geometry.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
  return true;
}

// Button faces vary in their local plane. Project onto the flight deck's
// left/right and up axes, viewed along the source model's +Z nose direction.
function cockpitButtonUV(geometry, matrix) {
  const src = geometry.getAttribute('position'), p = new THREE.Vector3(), box = new THREE.Box3();
  const uv = new Float32Array(src.count * 2);
  for (let i = 0; i < src.count; i++) {
    p.fromBufferAttribute(src,i).applyMatrix4(matrix); box.expandByPoint(p);
    uv[i*2] = p.x; uv[i*2+1] = p.y;
  }
  const width = box.max.x - box.min.x, height = box.max.y - box.min.y;
  if (width < 1e-6 || height < 1e-6) return false;
  for (let i = 0; i < src.count; i++) {
    uv[i*2] = (box.max.x - uv[i*2]) / width;
    uv[i*2+1] = (uv[i*2+1] - box.min.y) / height;
  }
  geometry.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
  return true;
}

export function b738McpVsText(selected, targetFpm) {
  if (!selected || !Number.isFinite(targetFpm)) return '';
  const value = Math.round(targetFpm);
  return (value >= 0 ? '+' : '-') + Math.abs(value);
}

function makePanels(root) {
  const panels = new Map(), meshes = [];
  root.traverse(mesh => {
    if (!mesh.isMesh) return;
    const kind = DU_MESHES[mesh.name] || (mesh.material?.name === 'VCISFD' ? 'standby' : undefined) ||
      (mesh.material?.name === 'EICASCDU' && /^CDU_Housing_(?:FO|Captain)(?:_|$)/i.test(mesh.parent?.name || mesh.name) ? 'cdu' : undefined);
    if (!kind) return;
    const geometry = mesh.geometry.clone();
    if (!flightDisplayUV(geometry)) { geometry.dispose(); return; }
    if (!panels.has(kind)) {
      const canvas = document.createElement('canvas');
      canvas.width = kind === 'mcp' ? 1024 : 256;
      canvas.height = kind === 'mcp' ? 64 : 256;
      const context = canvas.getContext('2d'), map = new THREE.CanvasTexture(canvas);
      map.colorSpace = THREE.SRGBColorSpace;
      map.generateMipmaps = false;
      map.minFilter = THREE.LinearFilter;
      const material = new THREE.MeshBasicMaterial({ map, side: THREE.DoubleSide, toneMapped: false });
      panels.set(kind, { context, material, map, lastKey:undefined });
    }
    mesh.geometry = geometry;
    mesh.material = panels.get(kind).material;
    mesh.userData.b738LiveDisplay = kind;
    meshes.push(geometry);
  });
  let elapsed = 1;
  const number = (value, digits = 0) => Number.isFinite(value) ? value.toFixed(digits) : '--';
  const angle = (a) => (a % 360 + 360) % 360;
  const hdg = (a) => Number.isFinite(a) ? String(Math.round(angle(a)) % 360).padStart(3, '0') : '---';
  function update(dt, state, fdm) {
    elapsed += Math.max(0, dt || 0);
    if (elapsed < 0.1 || !state) return;
    elapsed = 0;
    for (const [kind, screen] of panels) {
      const { context:c, map } = screen;
      // Reuse the GPU texture when the painted content is identical. Moving
      // artwork keeps full precision; text-only values use what is printed.
      const [left, right] = fdm?.engines || [];
      const gear = kind === 'secondary' ? [0, 1, 2].map(i => b738GearLamp(fdm, i)) : [];
      const active = kind === 'engine' ? Array.from(state.b738Warnings?.active.values() ?? []) : [];
      const urgent = active.find(alert => alert.level === 'warning') || active[0];
      const alerts = state.b738Warnings;
      const values = kind === 'mcp' ? [state.apMachOn ? number(state.apMach, 2) : number(state.apSpd), hdg(state.apSelectedHdg), number(state.apAltFt), b738McpVsText(state.apVsOn, state.apVsTargetFpm), hdg(state.b738CourseL), hdg(state.b738CourseR)] :
        kind === 'cdu' ? [hdg(state.hdg), number(state.kias), number(state.altFt), number(fdm?.fuel), number(fdm?.flaps, 1), fdm?.onGround] :
        kind === 'nav' ? [hdg(state.hdg), state.hdg, state.apHdgOn, state.apHdg, number(fdm?.vel ? Math.hypot(fdm.vel.x, fdm.vel.z) * 1.943844 : NaN)] :
        kind === 'standby' ? [state.bank, state.pitch, hdg(state.hdg), number(state.kias)] :
        kind === 'pfd' ? [state.bank, state.pitch, state.kias, state.altFt, state.apOn, hdg(state.hdg), number(state.mach, 2), number(state.vsFpm)] :
        kind === 'secondary' ? [number(left?.n2, 1), number(right?.n2, 1), number(left?.ffLbh), number(right?.ffLbh), number(fdm?.fuel), ...gear] :
        kind === 'engine' ? [left?.n1, right?.n1, left?.egt, right?.egt, alerts?.masterCaution, alerts?.masterWarning, urgent?.label, urgent?.level, active.length, number(fdm?.fuel), number(fdm?.flaps)] : null;
      if (values && screen.lastKey && values.every((v, i) => Object.is(v, screen.lastKey[i]))) continue;
      screen.lastKey = values;
      const scale = kind === 'mcp' ? 2 : 1;
      c.setTransform(scale, 0, 0, scale, 0, 0);
      if (kind === 'mcp') {
        c.fillStyle = '#090c0c'; c.fillRect(0, 0, 512, 32);
        c.fillStyle = '#efe5c4'; c.font = '500 23px monospace'; c.textAlign = 'center';
        // Apertures measured on the Collins mesh, left to right. CRS
        // selectors show pilot-entered courses, independent of virtual ILS.
        for (const [x, str] of [[14,hdg(state.b738CourseL)], [103,state.apMachOn ? number(state.apMach,2) : number(state.apSpd)],
          [197,hdg(state.apSelectedHdg)], [291,number(state.apAltFt)],
          [366,b738McpVsText(state.apVsOn, state.apVsTargetFpm)], [497,hdg(state.b738CourseR)]]) c.fillText(str, x, 24, x === 14 || x === 497 ? 23 : 55);
        map.needsUpdate = true;
        continue;
      }
      const bg = '#05090a', white = '#ebeee7', green = '#79e697', cyan = '#64cbe7';
      c.fillStyle = bg; c.fillRect(0, 0, 256, 256);
      const text = (str, x, y, color = white, size = 13, align = 'center') => {
        c.fillStyle = color; c.font = `600 ${size}px monospace`; c.textAlign = align; c.fillText(str, x, y);
      };
      const line = (x0, y0, x1, y1, color = white, width = 1) => {
        c.strokeStyle = color; c.lineWidth = width; c.beginPath(); c.moveTo(x0, y0); c.lineTo(x1, y1); c.stroke();
      };
      if (kind === 'cdu') {
        text('FLIGHT DATA', 128, 26, white, 18);
        line(13, 38, 243, 38, '#427353');
        for (const [i, [label, val]] of [['HDG', `${hdg(state.hdg)}°`], ['IAS', `${number(state.kias)} KT`], ['ALT', `${number(state.altFt)} FT`],
          ['FUEL', `${number(fdm?.fuel)} KG`], ['FLAPS', number(fdm?.flaps, 1)]].entries()) {
          text(label, 14, 64 + i * 29, cyan, 13, 'left');
          text(val, 242, 65 + i * 29, white, 16, 'right');
        }
        line(13, 205, 243, 205, '#427353');
        text(fdm?.onGround ? 'ON GROUND' : 'IN FLIGHT', 14, 227, green, 14, 'left');
        text('DATA ONLY', 242, 227, green, 14, 'right');
      } else if (kind === 'secondary') {
        const e = fdm?.engines || [];
        text('ENGINE', 128, 23, white, 14);
        line(22, 34, 234, 34, '#427353');
        text('1', 53, 56, green); text('2', 203, 56, green);
        for (const [i, [label, data, digits]] of [['N2 %', 'n2', 1], ['FF LB/H', 'ffLbh', 0]].entries()) {
          const y = 93 + 51 * i;
          text(label, 128, y, cyan, 13);
          text(number(e[0]?.[data], digits), 53, y, white, 16);
          text(number(e[1]?.[data], digits), 203, y, white, 16);
          line(24, y + 16, 232, y + 16, '#254841');
        }
        text(`TOTAL FUEL  ${number(fdm?.fuel)} KG`, 128, 200, white, 14);
        for (const [leg, label] of ['NOSE', 'LEFT', 'RIGHT'].entries()) {
          const lamp = gear[leg];
          text(`${label} ${lamp === 'locked' ? 'DN' : lamp === 'unsafe' ? 'FAIL' : lamp === 'transit' ? 'TRANS' : '—'}`, 48 + leg * 80, 235,
            lamp === 'locked' ? green : lamp === 'off' ? '#aebcbd' : '#ff9585', 11);
        }
      } else if (kind === 'pfd') {
        c.save(); c.beginPath(); c.rect(47, 29, 159, 174); c.clip();
        c.translate(126, 118); c.rotate(-(state.bank || 0));
        const pitch = THREE.MathUtils.clamp((state.pitch || 0) * 180 / Math.PI, -70, 70) * 2.8;
        const sky = c.createLinearGradient(0, pitch - 140, 0, pitch);
        sky.addColorStop(0, '#174365'); sky.addColorStop(1, '#61b1d4');
        c.fillStyle = sky; c.fillRect(-270, pitch - 320, 540, 320);
        const earth = c.createLinearGradient(0, pitch, 0, pitch + 100);
        earth.addColorStop(0, '#975c36'); earth.addColorStop(1, '#493026');
        c.fillStyle = earth; c.fillRect(-270, pitch, 540, 440);
        line(-260, pitch, 260, pitch, white, 2);
        for (const deg of [-30, -20, -10, -5, 5, 10, 20, 30]) {
          const y = pitch - deg * 2.8, w = deg % 10 ? 12 : 26;
          line(-w, y, w, y);
          if (deg % 10 === 0) { text(String(Math.abs(deg)), -w - 11, y + 3, white, 9); text(String(Math.abs(deg)), w + 11, y + 3, white, 9); }
        }
        c.restore();
        line(81, 118, 112, 118, '#ffd454', 2); line(140, 118, 171, 118, '#ffd454', 2);
        c.strokeStyle = '#ffd454'; c.lineWidth = 2; c.strokeRect(122, 115, 8, 6);
        for (const [x, val, step, label] of [[3, state.kias, 10, 'IAS'], [207, state.altFt, 200, 'ALT']]) {
          c.fillStyle = '#203037'; c.fillRect(x, 37, 46, 155);
          c.save(); c.beginPath(); c.rect(x, 40, 46, 148); c.clip();
          if (Number.isFinite(val)) for (let v = Math.floor(val / step) * step - 4 * step; v <= val + 4 * step; v += step) {
            if (v < 0) continue;
            const y = 118 - (v - val) * 19 / step;
            line(x + 34, y, x + 45, y, white); text(String(v), x + 31, y + 4, white, 10, 'right');
          }
          c.restore(); c.fillStyle = bg; c.fillRect(x, 106, 45, 25);
          c.strokeStyle = white; c.strokeRect(x + 1, 106, 43, 25);
          text(number(val), x + 23, 122, white, 12); text(label, x + 23, 27, cyan, 10);
        }
        text(state.apOn ? 'A/P' : 'MANUAL', 126, 21, green, 12);
        text(`${hdg(state.hdg)}°`, 126, 225, white, 18);
        text(`M ${number(state.mach, 2)}`, 33, 221, cyan, 10);
        text(`VS ${number(state.vsFpm)}`, 222, 221, cyan, 10);
      } else if (kind === 'standby') {
        c.save(); c.beginPath(); c.rect(46, 42, 164, 158); c.clip();
        c.translate(128, 122); c.rotate(-(state.bank || 0));
        const pitch = THREE.MathUtils.clamp((state.pitch || 0) * 180 / Math.PI, -60, 60) * 2;
        c.fillStyle = '#3688b1'; c.fillRect(-210, -300 + pitch, 420, 300);
        c.fillStyle = '#8a573b'; c.fillRect(-210, pitch, 420, 340);
        line(-210, pitch, 210, pitch, white, 2);
        line(-26, pitch - 20, 26, pitch - 20); line(-26, pitch + 20, 26, pitch + 20);
        c.restore();
        line(81, 122, 112, 122, '#ffd454', 3); line(144, 122, 175, 122, '#ffd454', 3);
        text('STBY', 128, 27, green, 16); text(`${hdg(state.hdg)}°`, 128, 228, white, 19);
        text(number(state.kias), 27, 122, white, 14); text(number(state.altFt), 228, 122, white, 13);
      } else if (kind === 'nav') {
        text('HDG', 86, 24, green, 12); text(`${hdg(state.hdg)}°`, 132, 25, white, 18);
        const baseY = 222;
        for (const r of [52, 102, 152]) { c.strokeStyle = '#31646b'; c.beginPath(); c.arc(128, baseY, r, Math.PI * 1.18, Math.PI * 1.82); c.stroke(); }
        line(128, 209, 128, 55, white);
        for (let i = -50; i <= 50; i += 10) {
          const a = i * Math.PI / 180, sx = Math.sin(a), cy = Math.cos(a);
          line(128 + sx * 151, baseY - cy * 151, 128 + sx * 159, baseY - cy * 159);
          if (i % 20 === 0) text(hdg((state.hdg || 0) + i), 128 + sx * 174, baseY - cy * 174 + 5, white, 11);
        }
        if (state.apHdgOn && Number.isFinite(state.apHdg)) {
          const a = THREE.MathUtils.clamp(angle(state.apHdg - state.hdg + 180) - 180, -52, 52) * Math.PI / 180;
          line(128, baseY, 128 + Math.sin(a) * 144, baseY - Math.cos(a) * 144, '#ea74d3', 2);
        }
        line(116, baseY, 140, baseY, white, 2); line(128, baseY + 5, 128, baseY - 13, white, 2);
        const speed = fdm?.vel ? Math.hypot(fdm.vel.x, fdm.vel.z) * 1.943844 : NaN;
        text(`GS ${number(speed)}`, 42, 242, cyan, 12); text('HDG REF', 208, 242, green, 11);
      } else {
        const gauge = (x, y, value, max, label) => {
          const a = Math.PI * 0.72, b = Math.PI * 2.28;
          c.strokeStyle = '#668585'; c.lineWidth = 2; c.beginPath(); c.arc(x, y, 31, a, b); c.stroke();
          const v = a + (b - a) * THREE.MathUtils.clamp((value || 0) / max, 0, 1);
          line(x + 15 * Math.cos(v), y + 15 * Math.sin(v), x + 28 * Math.cos(v), y + 28 * Math.sin(v), green, 2);
          text(number(value, label === 'N1' ? 1 : 0), x, y + 6, white, 15);
        };
        const master = alerts?.masterWarning ? ['MASTER WARNING', '#ff918d']
          : alerts?.masterCaution ? ['MASTER CAUTION', '#ffd482'] : ['ENGINE', cyan];
        text(master[0], 128, 22, master[1], 14);
        for (const [i, x] of [[0, 73], [1, 183]]) {
          const e = fdm?.engines?.[i];
          gauge(x, 72, e?.n1, 110, 'N1'); gauge(x, 156, e?.egt, 950, 'EGT');
        }
        text('N1 %', 128, 108, green, 11); text('EGT °C', 128, 193, green, 11);
        line(16, 207, 240, 207, '#31646b');
        if (urgent) text(urgent.label + (active.length > 1 ? ` +${active.length - 1}` : ''), 128, 233,
          urgent.level === 'warning' ? '#ff918d' : '#ffd482', 14);
        else {
          text(`FUEL ${number(fdm?.fuel)} KG`, 87, 233, white, 12);
          text(`FLAPS ${number(fdm?.flaps)}`, 203, 233, green, 12);
        }
      }
      map.needsUpdate = true;
    }
  }
  function dispose() {
    for (const {material, map} of panels.values()) { map.dispose(); material.dispose(); }
    for (const geometry of meshes) geometry.dispose();
  }
  return { update, dispose, setBrightness(value) {
    for (const {material} of panels.values()) material.color.setScalar(value * value);
  } };
}
