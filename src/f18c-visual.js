import {hornetSteeringAngle} from './f18c.js';
import * as T from 'three';
import {GLTFLoader} from 'three/examples/jsm/loaders/GLTFLoader.js';
import {mergeGeometries} from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import {HornetReheat} from './f18c-reheat.js';
import {HornetDisplays,HORNET_DDI_BUTTONS,HORNET_DDI_NAMES,HORNET_DDI_POSITIONS} from './f18c-displays.js';
import {HornetCombiner,HornetUfc,HornetUfcDisplays,HORNET_UFC_ITEMS} from './f18c-hud.js';
import {SilShadow} from './silshadow.js';
import {GlassWater} from './glasswater.js';
import {readResponseBytes} from './load-tracker.js';
const unit=x=>T.MathUtils.clamp(x,0,1), signed=x=>T.MathUtils.clamp(x,-1,1);
const xAxis=new T.Vector3(1,0,0), axis=new T.Vector3(0,1,0), zAxis=new T.Vector3(0,0,1), rad=Math.PI/180;
const turn=new T.Quaternion(), neutral=new T.Quaternion();
const stickPreviewAxis=new Map([['Stick_ForeAft_Action','pitch'],['Stick_LR_Action','roll']]);
const gearJoints=[['Oleo_hyd_lower','Oleo_Wheels',.38],['Gear_Left_Lower','L_Tire',.24],['Right_Gear_Main_Lower','TireR',.24]];
const gearProbe=new T.Vector3(),gearShift=new T.Vector3(),gearInv=new T.Matrix3(),gearLow=new T.Vector3();
const cabinLampDefs=[
  ['flood',0xffefdb,[-.26,1.13,4.1],2.35,1.55],['flood',0xffefdb,[.26,1.13,4.1],2.35,1.55],
  ['console',0xb3d3ff,[-.35,.86,4.01],.76,1.04],['console',0xb3d3ff,[.35,.86,4.01],.76,1.04],
  ['instruments',0xc5ecda,[0,1.09,4.26],.62,.80],
];

// These lamps light just the cabin's materials. Scene PointLights changed
// the light count for every material on view switch, including distant scenery.
export class HornetCabinLighting {
  constructor(root){
    this.lamps=cabinLampDefs.map(([channel,color,powerAt,power,range])=>({channel,color:new T.Color(color),local:new T.Vector3(...powerAt),power,range}));
    this.positions={value:this.lamps.map(()=>new T.Vector4())};this.energy={value:this.lamps.map(()=>new T.Color(0))};
    const illuminate=shader=>{
      shader.uniforms.hornetLampPos=this.positions;shader.uniforms.hornetLampRGB=this.energy;
      shader.vertexShader=shader.vertexShader.replace('#include <common>',`#include <common>
        uniform vec4 hornetLampPos[5];
        uniform vec3 hornetLampRGB[5];
        varying vec3 vHornetLamp;`).replace('#include <project_vertex>',`#include <project_vertex>
        vHornetLamp=vec3(0.0);
        for(int j=0;j<5;j++){
          vec3 power=hornetLampRGB[j];
          if(dot(power,power)>0.0){
            vec4 lamp=hornetLampPos[j];
            vec3 delta=(viewMatrix*vec4(lamp.xyz,1.0)).xyz-mvPosition.xyz;
            float d2=max(dot(delta,delta),0.035);
            float dist=sqrt(d2);
            float cut=clamp(1.0-pow(dist/lamp.w,4.0),0.0,1.0);
            float facing=max(dot(normalize(transformedNormal),delta/dist),0.0);
            vHornetLamp+=power*cut*cut*facing/d2;
          }
        }`);
      shader.fragmentShader=shader.fragmentShader.replace('#include <common>','#include <common>\n varying vec3 vHornetLamp;')
        .replace('#include <lights_fragment_end>','#include <lights_fragment_end>\n reflectedLight.directDiffuse+=vHornetLamp*BRDF_Lambert(material.diffuseColor);');
    };
    const lit=new Set();root.traverse(o=>{
      for(const material of o.isMesh?[o.material].flat():[])if(material.isMeshStandardMaterial)lit.add(material);
    });
    for(const m of lit){m.onBeforeCompile=illuminate;m.customProgramCacheKey=()=> 'hornet-cabin-local-lamps-v1';m.needsUpdate=true;}
  }
  update(model,inside,settings,night){
    if(inside)model.updateWorldMatrix(true,false);
    for(const [i,lamp] of this.lamps.entries()){
      const level=inside?settings[lamp.channel]:0;
      this.energy.value[i].copy(lamp.color).multiplyScalar(level*lamp.power*(.82+night*.18));
      if(level){gearProbe.copy(lamp.local).applyMatrix4(model.matrixWorld);this.positions.value[i].set(gearProbe.x,gearProbe.y,gearProbe.z,lamp.range);}
    }
  }
}
const exteriorHinges=['Elevator_parent','Elevator_Left','Elevator_right','AileronL_Cover','AileronR_Cover','AileronL','AileronR','Left_Flaperon','Right_Flaperon','FlapL','FlapR','Left_Slat_Inner','Left_slat_outer','Right_Slat_inner','Right_Slat_Outer','Rudder_Left','Rudder_Right','CWheel_Parent'];
// Naval History and Heritage Command, Aircraft Data Appendix 1.3, F/A-18C:
// 56 ft long, 37 ft 6 in bare span, 15 ft 3½ in gear-down; exact SI conversion.
// Folded width (27 ft 6 in): https://man.fas.org/dod-101/sys/ac/f-18.htm
export const HORNET_SIZE=Object.freeze({length:56*.3048,span:37.5*.3048,height:(15*12+3.5)*.0254,foldedSpan:27.5*.3048});
// Exterior GLB rudders are baked deflected at rest (k=0 of rudder_percent_key).
// Rotating around each rudder's local hinge +Y by these offsets centers both trailing edges flush with the canted vertical fins.
export const HORNET_RUDDER_NEUTRAL_DEG=Object.freeze({left:15.8,right:20.6});
// Original exterior vertex extents: gear down, wings spread, surfaces neutral.
const modelScale=new T.Vector3(HORNET_SIZE.span/11.55312,HORNET_SIZE.height/4.70971,HORNET_SIZE.length/17.12619);
const wingFoldHinges=[['Left_Wing_Outer',1],['Right_wing_outer',-1]];
const wingFoldStop=96.63*rad; // both outer panels reach the 8.382 m folded ground envelope

// Fit the metre-sized envelope from a three-quarter side angle. The mesh and
// the scenery never change scale when switching to a narrower display.
export function hornetOrbitFrame(aspect,heading,azOffset=1.06,el=.54,minDist=17){
  const sinA=Math.sin(azOffset),cosA=Math.cos(azOffset),cosE=Math.cos(el),sinE=Math.sin(el);
  const tanY=Math.tan(55*rad/2)*.86,tanX=tanY*Math.max(.2,aspect);
  let dist=minDist;
  for(const x of [-HORNET_SIZE.length/2+.14,HORNET_SIZE.length/2+.14])for(const y of [-1.78,3])for(const z of [-HORNET_SIZE.span/2,HORNET_SIZE.span/2]){
    const depth=-cosA*x+sinA*z;
    const h=cosE*depth+sinE*y;
    dist=Math.max(dist,h+Math.abs(sinA*x+cosA*z)/tanX,h+Math.abs(cosE*y-sinE*depth)/tanY);
  }
  return {az:-heading*rad+azOffset,el,dist};
}
const pickNames={Wing_Fold_Switch:{kind:"hornet",action:"hornetFold",label:"Fold / spread wings"},Hook_Handle:{kind:"hornet",action:"hornetHook",label:"Tailhook"},LANDING_Gear_Lever_Hook:{kind:"hornet",action:"hornetHook",label:"Tailhook"},Switch_Strobe_LeftPanel:{kind:"hornet",action:"hornetLights",label:"Exterior lights (master)"},Switch_LDG_Light_LeftPanel:{kind:"hornet",action:"hornetLandingLight",label:"Landing light"},lever_throttle0:{kind:'throttle',engineIndex:0,label:'Drag left throttle'},lever_throttle1:{kind:'throttle',engineIndex:1,label:'Drag right throttle'},Gear_handle:{kind:'gear',label:'Landing gear'},lever_flap:{kind:'hornet',action:'flapsDown',label:'Flap selector (Shift: retract)'},Canopy_Switch:{kind:'hornet',action:'canopy',label:'Canopy'},LANDING_GEAR_Switch_ParkingBrake:{kind:'hornet',action:'parkingBrake',label:'Parking brake'},Knob_FLOOD_RightPanel:{kind:'hornet',action:'flood',label:'Cockpit floodlight'},Knob_CONSOLES_RIGHTPANEL:{kind:'hornet',action:'console',label:'Console lighting'},Knob_INSTPNL_RightPanel:{kind:'hornet',action:'instruments',label:'Instrument lighting'}};
// Keep a stabilized final's flight-path ray inside the actual combiner.
export const HORNET_EYE=new T.Vector3(3.79*modelScale.z,1.35*modelScale.y,0);
const LOCAL_BASE=()=>`${import.meta.env.BASE_URL}models/f18c/`;
const REMOTE_F18C_BASES=['https://earthwing.pages.dev/models/f18c/','https://sr71-blackbird.pages.dev/models/f18c/'];
const isLocalHost=()=>typeof location!=='undefined'&&/^(localhost|127\.0\.0\.1|\[::1\])$/.test(location.hostname);
const isGlbBuffer=b=>b.byteLength>=28&&new DataView(b).getUint32(0,true)===0x46546c67;
async function fetchHornetCatalog(base){
  const r=await fetch(`${base}liveries-hd.json`);
  const ct=(r.headers.get('content-type')||'').toLowerCase();
  if(!r.ok||ct.includes('text/html'))throw Error(`Hornet paint catalog ${base}liveries-hd.json: HTTP ${r.status}`);
  return r.json();
}
async function resolveHornetBase(){
  const local=LOCAL_BASE();
  try{return {path:local,catalog:await fetchHornetCatalog(local)};}
  catch(localErr){
    if(isLocalHost()){
      for(const remote of REMOTE_F18C_BASES){try{return {path:remote,catalog:await fetchHornetCatalog(remote)};}catch{}}
    }
    throw Error(`${localErr.message}. Run "npm run fetch:f18c:runtime" to download the F/A-18C assets locally.`);
  }
}
export const HORNET_PAINT=[['common','Standard Hornet'],['ba1','Blue Angels · No. 1'],['vmfa314','VMFA-314'],['vfa132','VFA-132'],['vfc13','VFC-13'],['canada','Royal Canadian Air Force'],['australia','Royal Australian Air Force'],['spain','Spanish Air Force']];
function tireHullPoints(tire) {
  const p = tire?.geometry?.attributes?.position;
  if (!p || p.count < 4) return null;
  const arr = p.array, stride = p.itemSize || 3, n = p.count;
  const picked = new Set(), dirs = 128, ga = Math.PI * (3 - Math.sqrt(5));
  for (let d = 0; d < dirs; d++) {
    const dy = 1 - (2 * (d + 0.5)) / dirs, r = Math.sqrt(Math.max(0, 1 - dy * dy));
    const theta = ga * d, dx = Math.cos(theta) * r, dz = Math.sin(theta) * r;
    let best = 0, bestDot = -Infinity;
    for (let j = 0; j < n; j++) {
      const o = j * stride;
      const dot = dx * arr[o] + dy * arr[o + 1] + dz * arr[o + 2];
      if (dot > bestDot) { bestDot = dot; best = j; }
    }
    picked.add(best);
  }
  const out = new Float32Array(picked.size * 3);
  let k = 0;
  for (const j of picked) {
    const o = j * stride;
    out[k++] = arr[o]; out[k++] = arr[o + 1]; out[k++] = arr[o + 2];
  }
  return out;
}

function batchHornetStatic(root, animations, skipNodes, skipMats) {
  const animated = new Set((animations || []).flatMap(c => c.tracks.map(t => T.PropertyBinding.parseTrackName(t.name).nodeName)));
  root.updateMatrixWorld(true);
  const inverse = root.matrixWorld.clone().invert(), rel = new T.Matrix4();
  const groups = new Map();
  root.traverse(o => {
    const m = o.material, g = o.geometry;
    if (!o.isMesh || !o.visible || o.isSkinnedMesh || o.children.length || !g || !m || Array.isArray(m)) return;
    if (m.transparent || m.visible === false || skipMats.has(m) || m.map?.isCanvasTexture || m.emissiveMap?.isCanvasTexture) return;
    if (g.morphAttributes.position?.length || g.groups.length || g.drawRange.start !== 0 || g.drawRange.count !== Infinity) return;
    for (let p = o; p && p !== root; p = p.parent) {
      if (!p.visible || animated.has(p.name) || animated.has(p.uuid) || skipNodes.has(p)) return;
    }
    if (o.matrixWorld.determinant() <= 0) return;
    const attrSig = Object.keys(g.attributes).sort().map(k => `${k}:${g.attributes[k].itemSize}:${g.attributes[k].normalized}`).join(',');
    const key = `${m.uuid}|${o.castShadow ? 1 : 0}|${o.receiveShadow ? 1 : 0}|${o.renderOrder}|${!!g.index}|${attrSig}`;
    let list = groups.get(key);
    if (!list) { list = []; groups.set(key, list); }
    list.push(o);
  });
  const batches = [];
  for (const list of groups.values()) {
    if (list.length < 2) continue;
    const parts = [];
    const copies = list.map(o => {
      const mat = rel.multiplyMatrices(inverse, o.matrixWorld).clone();
      parts.push({ geometry: o.geometry, material: o.material, matrix: mat, name: o.name });
      return o.geometry.clone().applyMatrix4(mat);
    });
    const merged = mergeGeometries(copies, false);
    for (const c of copies) c.dispose();
    if (!merged) continue;
    merged.computeBoundingBox(); merged.computeBoundingSphere();
    const first = list[0], mesh = new T.Mesh(merged, first.material);
    mesh.name = `HornetStaticBatch:${first.material.name || first.name}`;
    mesh.castShadow = first.castShadow; mesh.receiveShadow = first.receiveShadow; mesh.renderOrder = first.renderOrder;
    mesh.userData.mergedParts = parts;
    mesh.matrixAutoUpdate = false;
    root.add(mesh);
    batches.push(mesh);
    for (const o of list) { o.visible = false; o.matrixAutoUpdate = false; }
  }
  return batches;
}
export function hornetInteriorVisible(view,canopy,distanceSq,preview=false){
  return view==='cockpit'||preview||distanceSq<(canopy>.02?28**2:17**2);
}
export class HornetVisual {
  constructor(scene,paint){
    this.root=new T.Group();this.root.name='DC Designs legacy Hornet';scene.add(this.root);
    this.model=new T.Group();this.model.rotation.y=Math.PI/2;this.model.scale.copy(modelScale);this.root.add(this.model);
    this.sil=new SilShadow(scene,[],{size:512,r:11,d:45,fadeEnd:1600});this.shadow=this.sil.mesh;this.lastGearPos=1;
    this.cabinDoor={pos:0,cmd:0};this.parts=[];this.paint=paint;this.loader=new GLTFLoader();
    this.flags={lights:true,landing:true};this.lights=[];this.phase=[0,0,0];this.lampTime=0;this.cabinLighting={flood:.48,console:.55,instruments:.65,hud:.9};
    this.ufc=new HornetUfc();this.hudDeclutter=false;
    this.afterburnerFX=new HornetReheat(this.model);
    this.engines=this.afterburnerFX.engines.map(e=>({grp:e.group}));
    this.lateReady=Promise.resolve([]);this.loaded=false;
  }
  setDoors(on){this.cabinDoor.cmd=+on;return true;}
  attachSelfShadow(){}
  registerOccluders(){}
  async load(_path,progress){
    const {path,catalog}=await resolveHornetBase();
    const dl={ext:{loaded:0,total:4300000},int:{loaded:0,total:19900000}};
    const emitDl=(key,id,label,loaded,total,done)=>{
      dl[key].loaded=loaded;
      if(total>0)dl[key].total=total;
      const tot=(dl.ext.total||4300000)+(dl.int.total||19900000);
      const got=dl.ext.loaded+dl.int.loaded;
      const frac=Math.min(.68,(got/Math.max(1,tot))*.68);
      progress?.(frac,{id,label,category:'aircraft',loaded,total:total||dl[key].total,done});
    };
    emitDl('ext','f18c:exterior','F/A-18C exterior model',0,0,false);
    emitDl('int','f18c:cockpit','F/A-18C cockpit model',0,0,false);
    const read=async (p,key,id,label)=>{
      const r=await fetch(p);
      if(!r.ok)throw Error(`Hornet asset ${p}: HTTP ${r.status}`);
      const bytes=await readResponseBytes(r,(loaded,total)=>emitDl(key,id,label,loaded,total,false));
      const buf=bytes.buffer.slice(bytes.byteOffset,bytes.byteOffset+bytes.byteLength);
      if(!isGlbBuffer(buf))throw Error(`Hornet asset ${p} is not a valid GLB (run "npm run fetch:f18c:runtime")`);
      emitDl(key,id,label,bytes.byteLength,bytes.byteLength,true);
      return buf;
    };
    const [geometry,interior]=await Promise.all([
      read(`${path}f18c-exterior.glb`,'ext','f18c:exterior','F/A-18C exterior model'),
      read(`${path}f18c-cockpit.glb`,'int','f18c:cockpit','F/A-18C cockpit model'),
    ]);
    progress?.(.72,{stage:'Parsing F/A-18C 3D models & textures…'});
    await new Promise(r=>setTimeout(r,0));
    const {buffer,paint,files}=bindHornetPaint(geometry,catalog,this.paint);
    const [e,c]=await Promise.all([this.loader.parseAsync(buffer,path),this.loader.parseAsync(interior,path)]);
    progress?.(.88,{stage:'Optimizing F/A-18C cockpit & exterior meshes…'});
    await new Promise(r=>setTimeout(r,0));
    const nativeMaps=new Set();
    e.scene.traverse(o=>{
      if(!o.isMesh)return;
      for(const m of Array.isArray(o.material)?o.material:[o.material]){
        if(!m)continue;
        for(const k of ['map','normalMap','aoMap','metalnessMap','roughnessMap']){
          const tex=m[k];if(tex?.source?.data?.width){tex.anisotropy=16;nativeMaps.add(tex.name);}
        }
      }
    });
    if(files.some(n=>!nativeMaps.has(n)))throw Error('One or more original Hornet exterior textures failed to load');
    this.livery=paint.label;
    this.exterior=this.bind(e);this.interior=this.bind(c);this.parts=[this.exterior,this.interior];this.model.add(e.scene,c.scene);
    this.bindFlightHinges();
    // Draw the complete source canopy bubble and fixed windscreen from one
    // shell. The virtually invisible old material made a closed canopy look
    // like an open slot. The duplicate inner glass would double the tint.
    this.glazing=canopyGlass();
    // These are the outside-only painted bubble and fixed windscreen trim.
    // Each has a detailed counterpart in the cockpit; from the seat its
    // oversized exterior backface reads as a second, white canopy arch.
    this.outerCanopyPaint=['Canopy','node28_lod_400'].map(name=>{
      const trim=this.exterior.nodes.get(name);
      if(!trim?.material)return null;
      return trim.material=trim.material.clone();
    }).filter(Boolean);
    const mirrors=this.interior.nodes.get('Mirrors');
    // The source has no environment reflection in those surfaces. A muted
    // reflected-sky tint avoids solid white glare; not a live mirror pass.
    if(mirrors?.material){
      mirrors.material=mirrors.material.clone();
      mirrors.material.color.set(0x1b2630);
      mirrors.material.roughness=.08;
      mirrors.material.metalness=.92;
      mirrors.material.envMapIntensity=1.35;
    }
    for(const name of ['Canopy_Glass','node36_lod_400']){
      const mesh=this.exterior.nodes.get(name);
      if(!mesh)continue;
      mesh.material=this.glazing;mesh.castShadow=false;mesh.receiveShadow=false;mesh.renderOrder=4;
    }
    // Physically refractive beaded & wind-streaked canopy rain on F/A-18C (0 dry-weather cost)
    this.glassWater=new GlassWater(1.45);
    for(const name of ['Canopy_Glass','node36_lod_400']){
      const mesh=this.exterior.nodes.get(name);
      if(mesh)this.glassWater.attach(mesh,this.model);
    }
    c.scene.traverse(mesh=>{
      if(!mesh.isMesh)return;
      if(mesh.material.name==='Windsheild'){mesh.visible=false;return;}
      // The exterior shell already casts the aircraft shadow. Do not submit
      // hundreds of small cockpit meshes to the world shadow pass.
      mesh.castShadow=false;
      if(mesh.material.transparent)mesh.material.depthWrite=false;
      for(const k of ['map','normalMap','roughnessMap','metalnessMap','aoMap','emissiveMap'])
        if(mesh.material[k])mesh.material[k].anisotropy=8;
      if(mesh.material.isMeshStandardMaterial&&!mesh.material.transparent){
        const mn=mesh.material.name||'';
        if(mn!=='EMISSIVE_LIGHTS'&&!mn.startsWith('MFD')&&mn!=='HUD'&&mn!=='Mirrors'){
          // Deep satin anodized charcoal/black cockpit structure with crisp metallic rim speculars
          const scale=mn==='Decals'?0.86:(mn==='$Material_9'||mn==='$Material_15'?0.26:0.42);
          if(!mesh.material.userData._hornetDarkened){
            mesh.material.color.multiplyScalar(scale);
            mesh.material.userData._hornetDarkened=true;
          }
          mesh.material.envMapIntensity=0.72;
          if(typeof mesh.material.roughness==='number')mesh.material.roughness=Math.min(0.46,Math.max(0.24,mesh.material.roughness*0.68));
          if(typeof mesh.material.metalness==='number')mesh.material.metalness=Math.min(0.68,Math.max(0.26,mesh.material.metalness));
        }
      }
    });
    // Stock light fixtures stay on the model; don't paint bright green spheres
    // on the tail or leave the formation-light overlay permanently luminous.
    this.exterior.nodes.get('Slime_Lights').visible=false;
    for(const name of ['NavigationGreen2','NavigationRed2']){
      const lens=this.exterior.nodes.get(`LIGHT_ASOBO_${name}`);
      if(lens)lens.material=new T.MeshStandardMaterial({color:0x50575c,roughness:.36,metalness:.16});
    }
    this.pickTargets=[];
    for(const [name,action] of Object.entries(pickNames))this.interior.nodes.get(name)?.traverse(o=>{
      if(o.isMesh){o.userData.hornetPick=action;this.pickTargets.push(o);}
    });
    for(const [type,color,names] of [['nav',0xff4a35,['NavigationRed1','NavigationRed3']],['nav',0x43c095,['NavigationGreen1','NavigationGreen3']],['beacon',0xff5340,['BeaconLeft','BeaconRight']],['landing',0xffedca,['Landing_Light_Emissive']]]){
      for(const name of names){
        const anchor=this.exterior.nodes.get(name)||this.exterior.nodes.get(`LIGHT_ASOBO_${name}`);if(!anchor)continue;
        const mesh=new T.Mesh(new T.SphereGeometry(type==='landing'?.040:.020,8,6),new T.MeshBasicMaterial({color,toneMapped:false}));
        anchor.add(mesh);this.lights.push({mesh,type});
      }
    }
    this.indicators=new Map();
    c.scene.traverse(o=>{
      if(!o.isMesh||o.material.name!=='EMISSIVE_LIGHTS')return;
      const material=o.material.clone(),color=material.color.clone(),glow=material.emissive.clone();o.material=material;
      this.indicators.set(o.name,{material,color,glow});
    });
    this.displays=new HornetDisplays(c.scene);
    const glass=this.interior.nodes.get('HUD');
    if(glass?.isMesh)this.combiner=new HornetCombiner(glass);
    this.ufcDisplays=new HornetUfcDisplays(c.scene);
    this.cabinLamps=new HornetCabinLighting(c.scene);
    const register=(name,key,label)=>{
      const mesh=this.interior.nodes.get(name);if(!mesh?.isMesh)return;
      mesh.userData.hornetPick={kind:'hornetUfc',key,label};this.pickTargets.push(mesh);
    };
    for(let i=0;i<10;i++)register(`Keypad_${i}`,String(i),`UFC keypad ${i}`);
    for(const [name,key,label] of [['Keypad_CLR','CLR','Clear UFC entry'],['Keypad_ENTER','ENT','Enter UFC value'],['Keypad_ONOFF','POWER','UFC power'],['Switch_ALT_HudPanel','RADAR','Toggle HUD barometric / radar altitude'],['Switch_REJ2_HudPanel','DECLUTTER','Toggle HUD declutter'],['HUD_BRT','BRIGHT','Cycle HUD brightness']])register(name,key,label);
    HORNET_UFC_ITEMS.forEach((key,i)=>register(`OCU_${i+1}`,key,`UFC ${key}`));
    // Use the stock mesh buttons, not screen-space hotspots that drift as
    // the pilot changes head position. Source MFDs 1/2/3 are left/right/center.
    HORNET_DDI_POSITIONS.forEach((side,index)=>{
      for(const [key,page] of Object.entries(HORNET_DDI_BUTTONS)){
        const mesh=this.interior.nodes.get(`DDI_Push_${key}_MFD_${index+1}`);
        if(!mesh?.isMesh)continue;
        mesh.userData.hornetPick={kind:'hornetDisplay',index,key,page,label:`${side} display: ${HORNET_DDI_NAMES[page]}`};
        this.pickTargets.push(mesh);
      }
    });
    const skipMats = new Set([...this.outerCanopyPaint, this.glazing]);
    for (const ind of this.indicators.values()) skipMats.add(ind.material);
    const extSkip = new Set(['Canopy','node28_lod_400','Canopy_Glass','node36_lod_400','Slime_Lights'].map(n => this.exterior.nodes.get(n)).filter(Boolean));
    for (const { node } of this.exterior.hinges.values()) extSkip.add(node);
    for (const g of this.gear) { if (g.joint) extSkip.add(g.joint); if (g.tire) extSkip.add(g.tire); }
    for (const l of this.lights) if (l.mesh?.parent) extSkip.add(l.mesh.parent);
    const intSkip = new Set(['Mirrors','HUD'].map(n => this.interior.nodes.get(n)).filter(Boolean));
    for (const { node } of this.interior.hinges.values()) intSkip.add(node);
    // Static UFC/DDI pushbuttons remain raycastable when hidden because Three.js Raycaster ignores Mesh.visible;
    // animated cockpit controls are already excluded by the animation-track check.
    this.staticBatches = [
      ...batchHornetStatic(this.exterior.root, e.animations, extSkip, skipMats),
      ...batchHornetStatic(this.interior.root, c.animations, intSkip, skipMats),
    ];
    const silCasters=[], silStaticGeos=[], silBox=new T.Box3(), silSize=new T.Vector3();
    const extAnim=new Set((e.animations||[]).flatMap(cl=>cl.tracks.map(t=>T.PropertyBinding.parseTrackName(t.name).nodeName)));
    this.exterior.root.updateMatrixWorld(true);
    const extInv=this.exterior.root.matrixWorld.clone().invert(), silRel=new T.Matrix4();
    this.exterior.root.traverse(o=>{
      if(!o.isMesh||!o.visible||!o.castShadow||o.material?.transparent||!o.geometry)return;
      if(!o.geometry.boundingBox)o.geometry.computeBoundingBox();
      if(!o.geometry.boundingBox)return;
      silBox.copy(o.geometry.boundingBox).applyMatrix4(o.matrixWorld);
      silBox.getSize(silSize);
      // Skip sub-25cm exterior fasteners/actuators that are < 1-2 texels in the 512px silhouette shadow.
      if(Math.max(silSize.x,silSize.y,silSize.z)<0.25)return;
      let isDyn=o.isSkinnedMesh||!!o.geometry.morphAttributes?.position?.length;
      for(let p=o;!isDyn&&p&&p!==this.exterior.root;p=p.parent){
        if(extAnim.has(p.name)||extAnim.has(p.uuid)||extSkip.has(p))isDyn=true;
      }
      if(isDyn){silCasters.push(o);return;}
      const src=o.geometry.index?o.geometry.toNonIndexed():o.geometry.clone();
      for(const k of Object.keys(src.attributes))if(k!=='position')src.deleteAttribute(k);
      src.applyMatrix4(silRel.multiplyMatrices(extInv,o.matrixWorld));
      silStaticGeos.push(src);
    });
    if(silStaticGeos.length){
      const mergedSil=mergeGeometries(silStaticGeos,false);
      for(const g of silStaticGeos)g.dispose();
      if(mergedSil){
        mergedSil.computeBoundingSphere();
        const proxy=new T.Mesh(mergedSil,this.sil.mat);
        proxy.name='HornetSilhouetteProxy';
        proxy.layers.set(4);
        proxy.castShadow=false;proxy.receiveShadow=false;proxy.matrixAutoUpdate=false;
        this.exterior.root.add(proxy);
        silCasters.push(proxy);
      }
    }
    this.sil.setCasters(silCasters);
    this.loaded=true;progress?.(1,{stage:'F/A-18C ready'});
  }
  renderShadowMap(renderer){
    if(!this.loaded||!this.sil)return;
    this.sil.render(renderer,this.root,[this.lastGearPos,this.foldPos||0,this.hookPos||0,this.cabinDoor.pos||0]);
  }
  bindFlightHinges(){
    this.gear=gearJoints.map(([joint,tire,max])=>{const tireNode=this.exterior.nodes.get(tire);return {joint:this.exterior.nodes.get(joint),tire:tireNode,rim:tireHullPoints(tireNode),max,offset:new T.Vector3(),travel:0};});
    for(const [part,names] of [[this.exterior,[...exteriorHinges,...wingFoldHinges.map(([name])=>name)]],[this.interior,['Column_Base','Control_Column']]]){
      part.hinges=new Map(names.map(name=>{const node=part.nodes.get(name);if(!node)return null;return [name,{node,rest:node.quaternion.clone()}];}).filter(Boolean));
    }
  }
  bind(g){
    const mixer=new T.AnimationMixer(g.scene),actions=new Map(),times=new Map(),nodes=new Map();
    g.scene.traverse(n=>{nodes.set(n.name,n);if(n.isMesh){n.castShadow=true;n.receiveShadow=true;}});
    for(const clip of g.animations){const a=mixer.clipAction(clip);a.setLoop(T.LoopOnce,1);a.clampWhenFinished=true;actions.set(clip.name,a);}
    return {root:g.scene,mixer,actions,times,nodes};
  }
  pose(part,name,x,preview=false){
    const a=part.actions.get(name);if(!a)return;
    if(!preview&&this.demo?.p===part&&a.getClip().tracks.some(t=>this.demo.tracks.has(t.name)))return;
    const v=unit(x);if(part.times.get(name)===v)return;
    if(!a.isScheduled())a.play();a.paused=true;a.time=v*a.getClip().duration;part.times.set(name,v);
  }
  preview(which,name){
    const p=which==='cockpit'?this.interior:this.exterior;if(!p?.actions.has(name))return false;
    this.clearPreview();
    const stickAxis=p===this.interior?stickPreviewAxis.get(name):null;
    // The source stick clips use different axes/ranges. Preview the same
    // geometry-safe travel as the live stick instead of bypassing its stops.
    if(stickAxis){this.demo={p,name,t:0,tracks:new Set(),stickAxis};return true;}
    const tracks=new Set(p.actions.get(name).getClip().tracks.map(t=>t.name));
    for(const [live,a] of p.actions){
      if(a.isScheduled()&&a.getClip().tracks.some(t=>tracks.has(t.name))){a.stop();p.times.delete(live);}
    }
    for(const [key,{node,rest}] of p.hinges)if(tracks.has(`${key}.quaternion`))node.quaternion.copy(rest);
    this.demo={p,name,t:0,tracks};return true;
  }
  clearPreview(){
    if(!this.demo)return;const {p,name}=this.demo;p.actions.get(name).stop();p.times.delete(name);this.demo=null;
  }
  pick(ray){
    const hit=ray.intersectObjects(this.pickTargets||[],false)[0]?.object.userData.hornetPick;
    if(hit?.kind==='hornetDisplay'&&hit.page!=='MENU'&&this.displays.selection[hit.index]!=='MENU')return null;
    return hit||null;
  }
  pressUfc(key){
    if(key==='RADAR')this.ufc.radar=!this.ufc.radar;
    else if(key==='DECLUTTER')this.hudDeclutter=!this.hudDeclutter;
    else if(key==='BRIGHT')this.cabinLighting.hud=this.cabinLighting.hud>.75?.60:this.cabinLighting.hud>.42?.34:.92;
    else return this.ufc.press(key,this.displays);
    return true;
  }
  drawCombiner(ctx,w,h,f,camera,feed){
    if(!this.combiner)return;
    this.combiner.debug=null;
    if(!this.loaded||f.crashed||!(this.cabinLighting.hud>0))return;
    const {nav,night,agl}=feed,altitude=this.ufc.altitude(f,agl);
    const warning=feed.pullUp?'PULL UP':feed.checkGear?'CHECK GEAR':altitude.low?'ALTITUDE':!f.onGround&&!f.unlimitedFuel&&this.displays.bingoLb>0&&f.fuel*2.20462262<this.displays.bingoLb?'BINGO':null;
    this.combiner.draw(ctx,w,h,f,camera,{altitude,nav,warning,night,brightness:this.cabinLighting.hud*(1-night*.25),declutter:this.hudDeclutter,ils:this.ufc.ils});
  }
  hinge(p,name,ax,angle,rest){
    if(this.demo?.p===p&&this.demo.tracks.has(`${name}.quaternion`))return;
    const joint=p.hinges.get(name);
    joint.node.quaternion.copy(rest||joint.rest).multiply(turn.setFromAxisAngle(ax,angle));
  }
  flightHinges(e,c,f,pilot){
    const demoAxis=this.demo?.p===c?this.demo.stickAxis:null;
    const sweep=demoAxis?Math.sin(this.demo.t*Math.PI):0;
    const stickPitch=demoAxis?(demoAxis==='pitch'?sweep:0):signed(pilot?.pitch??f.ctrl.de);
    const stickRoll=demoAxis?(demoAxis==='roll'?sweep:0):signed(pilot?.roll??f.ctrl.da);
    // The stock grip sits too far forward for symmetric pitch travel. Rake
    // it back about the original floor pivot, with a shorter push than pull
    // so the grip clears the center display and bezel even at full roll.
    // These angles affect the drawn stick only, never the pilot's input.
    this.hinge(c,'Column_Base',xAxis,(-17-stickPitch*(stickPitch<0?8:12))*rad);
    this.hinge(c,'Control_Column',zAxis,stickRoll*17*rad);
    const {de,da,dr}=f.surf,roll=signed(da),pitch=signed(de);
    const fold=this.foldPos||0,outerTravel=1-fold;
    const easedFold=fold*fold*(3-2*fold);
    for(const [name,sign] of wingFoldHinges)this.hinge(e,name,zAxis,sign*easedFold*wingFoldStop);
    const flaps=T.MathUtils.clamp(f.flaps,0,35),slats=T.MathUtils.clamp(f.slats,0,30);
    for(const n of ['Left_Slat_Inner','Right_Slat_inner'])this.hinge(e,n,xAxis,slats*rad);
    for(const n of ['Left_slat_outer','Right_Slat_Outer'])this.hinge(e,n,xAxis,slats*outerTravel*rad);
    for(const n of ['FlapL','FlapR'])this.hinge(e,n,xAxis,-flaps*rad);
    // The outboard surfaces travel with the folding panel, not through it.
    // Park their visual deflections as the wing folds; the inboard flaps are independent.
    this.hinge(e,'Left_Flaperon',xAxis,-flaps*outerTravel*rad);
    this.hinge(e,'Right_Flaperon',xAxis,-flaps*outerTravel*rad);
    this.hinge(e,'AileronL',xAxis,(18-18*roll*outerTravel)*rad,neutral);
    this.hinge(e,'AileronR',xAxis,(-15+18*roll*outerTravel)*rad,neutral);
    // The source has competing tracks targeting the same tail parent, one
    // with a half-turn baked in. Keep one horizontal pivot and two halves.
    this.hinge(e,'Elevator_parent',xAxis,0,neutral);
    this.hinge(e,'Elevator_Left',xAxis,(23*pitch-6*roll)*rad,neutral);
    this.hinge(e,'Elevator_right',xAxis,(23*pitch+6*roll)*rad,neutral);
    for(const n of ['AileronL_Cover','AileronR_Cover'])this.hinge(e,n,xAxis,0,neutral);
    const rudder=signed(f.onGround?(pilot?.yaw??f.ctrl.dr):dr);
    this.hinge(e,'Rudder_Left',axis,(HORNET_RUDDER_NEUTRAL_DEG.left+rudder*26)*rad);
    this.hinge(e,'Rudder_Right',axis,(HORNET_RUDDER_NEUTRAL_DEG.right+rudder*26)*rad);
    // The source c_wheel clip makes a full turn, not a steering range.
    this.hinge(e,'CWheel_Parent',axis,f.onGround&&f.gearPos>.96?-hornetSteeringAngle(f.ctrl.dr,f.vel.length()):0);
  }
  updateLighting(f,view,env,warn){
    const night=env?.night||0,settings=this.cabinLighting;
    this.cabinLamps.update(this.model,view==='cockpit',settings,night);
    const isApproach=!f.onGround&&f.gearPos>.96&&f.out.cas*1.94384<200,aoa=f.out.alpha/rad;
    const lamps={HOOK_LIGHT:f.hook,Gear_UP:f.gearPos>.98,FLAPS_Light:f.flapCmd>0,FLAPS_Light_FULL:f.flapCmd===2,
      FLAPS_Light_ALERT:f.flapCmd===2&&f.out.cas*1.94384>240,SAFETY_Indicator_SPD_BRK:f.spoilers>.04,
      SAFETY_Push_Caution_1:warn?.gearUnsafe||warn?.checkGear||warn?.lowFuel||warn?.overspeed||warn?.overG,
      SAFETY_Indicator_FUEL_LO:warn?.lowFuel,SAFETY_Indicator_L_GEN:!f.engines[0].lit,SAFETY_Indicator_R_GEN:!f.engines[1].lit,
      AOA_Low:isApproach&&aoa<7.4,AOA_Middle:isApproach&&aoa>=7.4&&aoa<=8.8,AOA_High:isApproach&&aoa>8.8};
    for(const [name,{material,color,glow}] of this.indicators){
      const on=Boolean(lamps[name]);material.color.copy(color).multiplyScalar(on?1:.24);
      material.emissive.copy(glow).multiplyScalar(on?1.9-night*.65:0);
    }
  }
  resetWheelOffsets(){
    for(const g of this.gear)if(g.offset.lengthSq()){g.joint.position.sub(g.offset);g.offset.set(0,0,0);}
  }
  settleWheels(dt,f,cam,groundAt){
    const rolling=f.onGround&&f.gearPos>.96&&groundAt&&this.demo?.p!==this.exterior;
    const k=dt>0?1-Math.exp(-34*dt):1;
    for(const [i,g] of this.gear.entries()){
      let target=0;
      if(rolling){
        // Find the bottom of the actual turning/steering tire, not its pivot
        // or the approximate invisible spring contact in the flight model.
        g.tire.updateWorldMatrix(true,false);
        const m=g.tire.matrixWorld.elements;
        if (g.rim) {
          const r=g.rim;
          let bx=0,by=0,bz=0,y=Infinity;
          for(let j=0;j<r.length;j+=3){
            const x=r[j],yv=r[j+1],z=r[j+2];
            const h=m[1]*x+m[5]*yv+m[9]*z+m[13];
            if(h<y){y=h;bx=x;by=yv;bz=z;}
          }
          gearLow.set(bx,by,bz).applyMatrix4(g.tire.matrixWorld).add(cam);
        } else {
          const p=g.tire.geometry.attributes.position;
          let index=0,y=Infinity;
          for(let j=0;j<p.count;j++){
            const h=m[1]*p.getX(j)+m[5]*p.getY(j)+m[9]*p.getZ(j)+m[13];
            if(h<y){y=h;index=j;}
          }
          gearLow.fromBufferAttribute(p,index).applyMatrix4(g.tire.matrixWorld).add(cam);
        }
        const floor=groundAt(gearLow.x,gearLow.z);
        if(Number.isFinite(floor)){
          const required=floor-gearLow.y+.012;
          const loaded=f.contacts[i]>50 || (f.vel.lengthSq()<4 && Math.abs(f.vel.y)<.4);
          target=T.MathUtils.clamp(required,loaded?-.24:0,g.max);
        }
      }
      // Don't lag a wheel into the runway. Ease the extension when the load
      // comes off; fully retracting/stowed gear always uses the source pose.
      g.travel=f.gearPos<=.96||this.demo?.p===this.exterior?0:target>g.travel?target:g.travel+(target-g.travel)*k;
      if(Math.abs(g.travel)<1e-5)continue;
      g.joint.parent.updateWorldMatrix(true,false);
      gearInv.setFromMatrix4(g.joint.parent.matrixWorld).invert();
      g.offset.copy(gearShift.set(0,g.travel,0).applyMatrix3(gearInv));g.joint.position.add(g.offset);
    }
  }
  cockpitTextures(){const textures=new Set();this.interior?.root.traverse(n=>{if(n.isMesh)for(const v of Object.values(n.material))if(v?.isTexture)textures.add(v);});return [...textures];}
  update(dt,f,cam,view,env,ground,feed,pilot){
    this.root.position.copy(f.pos).sub(cam);this.root.quaternion.copy(f.quat);
    if(!this.loaded)return;
    const inside=view==='cockpit';
    this.interior.root.visible=hornetInteriorVisible(view,this.cabinDoor.pos,this.root.position.lengthSq(),this.demo?.p===this.interior);
    const move=(a,b,rate)=>a+T.MathUtils.clamp(b-a,-rate*dt,rate*dt);
    if(this.cabinDoor.cmd&&(!f.onGround||f.vel.length()>2))this.cabinDoor.cmd=0;
    this.cabinDoor.pos=move(this.cabinDoor.pos,this.cabinDoor.cmd,.34);
    this.foldPos=move(this.foldPos||0,+f.fold,.30);this.hookPos=move(this.hookPos||0,+f.hook,.55);
    const e=this.exterior,c=this.interior,eng=f.engines,o=f.out;
    if(this.demo&&(!f.onGround||f.vel.length()>2))this.clearPreview();
    for(const [i,n] of ['c','l','r'].entries()){
      this.phase[i]=(this.phase[i]+dt*(f.wheel[i]||0)/(2*Math.PI)+32)%1;
      this.pose(e,`${n}_tire_anim`,this.phase[i]);this.pose(e,`${n}_gear`,f.gearPos);
    }
    this.pose(e,'RefuelDoorAction',0);this.pose(e,'Hook',this.hookPos);this.pose(e,'SPOILER_L',f.spoilers);
    this.pose(e,'Canopy_ParentAction',this.cabinDoor.pos);
    this.pose(e,'EXHAUSTS_LEFT',eng[0].ab||0);this.pose(e,'EXHAUSTS_RIGHT',eng[1].ab||0);
    this.pose(e,'Left_Engine_FanAction',(this.lampTime*eng[0].dry*16)%1);this.pose(e,'Right_Engine_FanAction',(this.lampTime*eng[1].dry*16)%1);
    const intVis=this.interior.root.visible,lights=this.cabinLighting;
    if(intVis){
      const alt=Math.max(0,f.pos.y*3.28084),thr0=unit(f.throttle+(f.leverTrim?.[0]||0)),thr1=unit(f.throttle+(f.leverTrim?.[1]||0));
      const pedals=.5+.5*signed(pilot?.yaw??f.ctrl.dr);
      this.pose(c,'Rudder_Left',pedals);this.pose(c,'Rudder_Right',pedals);
      this.pose(c,'ThrottleLever_LeftAction',thr0);this.pose(c,'Throttle_Lever_RightAction',thr1);
      this.pose(c,'Gear_handle',+f.gearDown);this.pose(c,'lever_flap',f.flapCmd/2);this.pose(c,'LANDING_GEAR_Switch_ParkingBrake',+f.parkingBrake);
      this.pose(c,'Canopy_Switch',this.cabinDoor.cmd);this.pose(c,'Canopy_ParentAction',this.cabinDoor.pos);
      this.pose(c,'LANDING_Gear_Lever_Hook',this.hookPos);this.pose(c,'Wing_Fold_Switch',this.foldPos);
      this.pose(c,'FuelNeedleAction',f.fuel/4926);this.pose(c,'NozzleLAction',eng[0].ab||0);this.pose(c,'NozzleRAction',eng[1].ab||0);
      this.pose(c,'RPMNeedleLAction',(eng[0].n2||0)/110);this.pose(c,'RPMNeedleRAction',(eng[1].n2||0)/110);
      this.pose(c,'needle_altitude_thousand',(alt%1000)/1000);this.pose(c,'digits_altitude_hundred',(alt%1000)/1000);
      this.pose(c,'digits_altitude_thousand',(alt%10000)/10000);this.pose(c,'digits_altitude_tenthousand',(alt%100000)/100000);
      this.pose(c,'Airspeed_Action',(o.cas||0)*1.94384/800);this.pose(c,'VSINeedleAction',.5+f.vel.y/95);
      this.pose(c,'Switch_Strobe_LeftPanel',+this.flags.lights);this.pose(c,'Switch_LDG_Light_LeftPanel',+this.flags.landing);
      this.pose(c,'Knob_FLOOD_RightPanel',lights.flood);this.pose(c,'Knob_CONSOLES_RIGHTPANEL',lights.console);this.pose(c,'Knob_INSTPNL_RightPanel',lights.instruments);
      this.pose(c,'Switch_ALT_HudPanel',this.ufc.radar?1:0);this.pose(c,'Switch_REJ2_HudPanel',this.hudDeclutter?1:.5);this.pose(c,'HUD_BRT',lights.hud);
    }
    if(this.demo){const d=this.demo;d.t=(d.t+dt*.42)%2;if(!d.stickAxis)this.pose(d.p,d.name,d.t>1?2-d.t:d.t,true);}
    this.resetWheelOffsets();
    e.mixer.update(0);if(intVis)c.mixer.update(0);this.flightHinges(e,c,f,pilot);
    this.settleWheels(dt,f,cam,feed?.groundAt);this.lampTime+=dt;
    for(const {mesh,type} of this.lights)mesh.visible=this.flags.lights&&(type==='nav'||(type==='beacon'?this.lampTime%1.14<.24:this.flags.landing&&f.gearPos>.96));
    this.updateLighting(f,view,env,feed);
    // The painted outer hoop is not the interior's detailed canopy frame.
    // Hide only its material from the seat, not its child glass or hinge.
    for(const paint of this.outerCanopyPaint)paint.visible=!inside;
    this.glazing.uniforms.inside.value=+inside;
    this.glazing.uniforms.day.value=env?.daylight??1;
    this.glazing.uniforms.sun.value.copy(env?.sunDir||axis);
    if(this.glassWater){
      this.glassWater.update(dt,{rain:this.rainEff||0,ground:this.rainGround||0,V:f.vel.length(),sun:env?.sunDir||axis,daylight:env?.daylight??1,near:inside||this.root.position.lengthSq()<225});
    }
    const night=env?.night||0;
    this.displays.update(f,dt,lights.instruments,night,inside,{...feed,ils:this.ufc.ils});
    if(inside||this.ufcDisplays.signature===null)this.ufcDisplays.update(this.ufc,feed?.nav,this.displays.bingoLb,this.ufc.altitude(f,feed?.agl),.17+lights.instruments*(1.08-.44*night));
    this.lastGearPos=f.gearPos||0;
    this.sil.place(f,cam,env,ground,Math.max(0,feed?.agl??(f.pos.y-ground-1.7)),this.shadowGroundAt||feed?.groundAt);
    this.afterburnerFX.update(dt,f,cam,ground,view);
  }
}
// Gentle angular reflectance and varying tint give the canopy a readable
// silhouette without dimming the flight view or painting a solid lid on it.
function canopyGlass(){
  return new T.ShaderMaterial({
    uniforms:{inside:{value:0},day:{value:1},sun:{value:new T.Vector3(0,1,0)}},
    transparent:true,depthWrite:false,side:T.DoubleSide,toneMapped:false,
    vertexShader:`
      #include <common>
      #include <logdepthbuf_pars_vertex>
      varying vec3 vNormal,vRay;
      void main(){
        vNormal=normalize(mat3(modelMatrix)*normal);
        vec4 world=modelMatrix*vec4(position,1.);
        vRay=world.xyz-cameraPosition;
        gl_Position=projectionMatrix*viewMatrix*world;
        #include <logdepthbuf_vertex>
      }`,
    fragmentShader:`
      #include <common>
      #include <logdepthbuf_pars_fragment>
      uniform float inside,day;
      uniform vec3 sun;
      varying vec3 vNormal,vRay;
      void main(){
        #include <logdepthbuf_fragment>
        vec3 n=normalize(vNormal),ray=normalize(vRay);
        float angle=abs(dot(n,ray));
        vec3 reflected=reflect(ray,n);
        float sky=smoothstep(-.19,.62,reflected.y);
        float sunDot=max(0.,dot(reflected,sun));
        float gleam=pow(sunDot,48.)+.35*pow(sunDot,12.);
        float sunHalo=pow(max(0.,dot(ray,sun)),14.)*day;
        // DCS-grade canopy optics: subtle micro-scratches catching direct sunlight + Schlick Fresnel
        float scratch=pow(abs(sin(dot(vRay,vec3(41.7,29.3,53.1)))*sin(dot(vNormal,vec3(31.1,67.3,19.7)))),10.)*sunHalo*.28;
        float fres=0.04+0.96*pow(1.-angle,3.2);
        vec3 tint=mix(vec3(.10,.13,.16),vec3(.48,.66,.84),sky)*(.17+.83*day);
        tint+=vec3(.92,.78,.56)*(gleam*day*.65+scratch)+vec3(1.,.90,.72)*sunHalo*.14;
        float alpha=mix(.24+.64*fres+.12*gleam,.010+.055*fres+.018*gleam+scratch*.24+sunHalo*.025,inside);
        gl_FragColor=vec4(tint,clamp(alpha,0.,.91));
      }`
  });
}
export function bindHornetPaint(base,catalog,key){
  const dv=new DataView(base),decoder=new TextDecoder(),encoder=new TextEncoder(),end=20+dv.getUint32(12,true);
  const doc=JSON.parse(decoder.decode(new Uint8Array(base,20,end-20))),bin=new Uint8Array(base,end+8,dv.getUint32(end,true));
  if(catalog.schema!==1)throw Error('Unsupported Hornet paint catalog');
  const paint=Object.hasOwn(catalog.paints,key)?catalog.paints[key]:catalog.paints.common;
  const maps={...catalog.base,...paint.overrides};
  const pad=n=>Math.ceil(n/4)*4,webp='EXT_texture_webp';
  const images=new Set(doc.images.map(im=>im.bufferView)),files=new Set();
  doc.images=doc.images.map((im,i)=>{
    const file=maps[i];if(!/^[0-9a-f]{24}\.webp$/.test(file)||!catalog.files[file])throw Error(`Missing Hornet paint map ${im.name}`);
    files.add(file);return {name:file,mimeType:'image/webp',uri:`paint-hd/${file}`};
  });
  // External, hashed textures let the browser cache the shared maps once.
  // Keep the original GLB intact on disk; compact unused JPEG views at runtime.
  const remap=[],views=[],contents=[];let n=0;
  doc.bufferViews.forEach((v,i)=>{
    if(images.has(i))return;
    remap[i]=views.length;views.push({...v,byteOffset:n});
    const start=v.byteOffset||0;contents.push([n,bin.subarray(start,start+v.byteLength)]);n+=pad(v.byteLength);
  });
  if(doc.accessors.some(a=>remap[a.bufferView]===undefined||a.sparse))throw Error('Unexpected Hornet geometry accessor');
  for(const a of doc.accessors)a.bufferView=remap[a.bufferView];
  doc.bufferViews=views;
  for(const t of doc.textures){t.extensions={...t.extensions,[webp]:{source:t.source}};delete t.source;}
  doc.extensionsUsed=[webp];doc.extensionsRequired=[webp];
  for(const material of doc.materials)if(material.normalTexture){
    material.normalTexture.scale=1;
    // Packed source G/B/R respectively retain roughness, metalness and AO;
    // retain the web scene's lighting calibration instead of forcing all to metal.
  }
  doc.buffers[0].byteLength=n;const json=encoder.encode(JSON.stringify(doc)),len=pad(json.length),bytes=new Uint8Array(28+len+n),o=new DataView(bytes.buffer);
  for(const [p,v] of [[0,0x46546c67],[4,2],[8,bytes.length],[12,len],[16,0x4e4f534a],[20+len,n],[24+len,0x004e4942]])o.setUint32(p,v,true);
  bytes.fill(32,20,20+len);bytes.set(json,20);for(const [p,b] of contents)bytes.set(b,28+len+p);
  return {buffer:bytes.buffer,paint,files:[...files]};
}
