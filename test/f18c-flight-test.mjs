import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { Box3, Matrix4, PerspectiveCamera, Quaternion, Scene, Texture, Triangle, Vector3 } from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { HornetModel, HORNET, HORNET_HARD, hornetSteeringAngle, hornetApproachCas, hornetThrust, hornetWarnings } from '../src/f18c.js';
import { attitude } from '../src/autopilot.js';
import { HornetVisual, HornetCabinLighting, HORNET_EYE, hornetOrbitFrame, bindHornetPaint } from '../src/f18c-visual.js';
import { HORNET_NOZZLES, hornetReheat } from '../src/f18c-reheat.js';
import { HornetDisplays, HORNET_DDI_BUTTONS, hornetFuelPlan } from '../src/f18c-displays.js';
import { HornetCombiner, HornetUfc, hornetAltitudeCues, projectHornetRay } from '../src/f18c-hud.js';
import { Airflow } from '../src/airflow.js';
import { isa } from '../src/atmosphere.js';
import { trueAirspeedFromCas } from '../src/airdata.js';
import { isBetWasmReady, setBetWasmEnabled } from '../src/bet-wasm.js';

const wind = new Vector3(), ground = () => 0, dt = 1 / 240, KT = 1.943844;
const pass = (model, seconds) => { for (let t = 0; t < Math.round(seconds / dt); t++) model.step(dt, ground, wind); };
// A gust or a yaw rate must not command rudder on the runway. Pedals
// still work, and the airborne yaw damper is not removed to hide motion.
{
  const jet=new HornetModel();
  jet.reset(new Vector3(0,HORNET.CG_H,0),90,0,true,0,{cold:true});
  jet.w.y=.25;jet.step(dt,ground,new Vector3(0,0,8));
  assert.equal(jet.surf.dr,0);
  jet.ctrl.dr=.7;jet.step(dt,ground,wind);assert(jet.surf.dr>0);
  jet.reset(new Vector3(0,1200,0),90,130,false,0,{gearDown:false});
  jet.w.y=.25;jet.step(dt,ground,wind);assert(jet.surf.dr>0);
}
assert(hornetSteeringAngle(1,4)>.34,'taxi steering remains useful');
assert(hornetSteeringAngle(1,60)<.05,'steering tapers on the takeoff roll');
assert.equal(hornetSteeringAngle(0,60),0);
const outcomes = [];
for (const mode of ['easy', 'medium', 'realistic']) {
  const model = new HornetModel();
  assert.equal(model.bet.elements.length, 56);
  model.setMode(mode);
  model.reset(new Vector3(0, HORNET.CG_H, 0), 90, 0, true, 0, { flapNotch: 1 });
  model.trim = .04;
  assert.equal(model.setGear(false), false, 'gear is locked down on wheels');
  model.throttle = 1;
  let liftOff = null, released = false;
  const startFuel = model.fuel;
  for (let i = 0; i < 30 / dt; i++) {
    if(model.pos.y>12)released=true;
    model.ctrl.de=!released&&model.out.cas*KT>124?.64:0;
    model.step(dt, ground, wind);
    if (!liftOff && model.pos.y > 4) liftOff = { elapsed: i * dt, casKt: model.out.cas * KT };
  }
  assert.ok(liftOff && model.pos.y > 150 && !model.crashed, `${mode}: lifts off and climbs`);
  assert.ok(model.engines.every(e => e.abLit && e.ab > .95));
  assert.ok(model.fuel < startFuel);
  model.setGear(false); pass(model, 6);
  assert.equal(model.gearPos, 0);
  model.setEngineRunning(false, 1); pass(model, 1);
  assert.ok(!model.engines[0].abLit && model.engines[0].thrust === 0 && model.engines[1].abLit);
  outcomes.push({mode, sinkLimit: model.land.sinkMax, liftOff});
}
assert.ok(outcomes[0].sinkLimit > outcomes[1].sinkLimit && outcomes[1].sinkLimit > outcomes[2].sinkLimit);

const cold=new HornetModel();
const runway=new Vector3(0,HORNET.CG_H,0);
cold.reset(runway,90,0,true,0,{flapNotch:1,cold:true});cold.parkingBrake=true;
assert.ok(cold.engines.every(e=>e.n2===0&&!e.lit&&!e.fuelOn));
cold.setEngineRunning(true,1);pass(cold,.35);
assert.ok(cold.engines[0].n2>0&&cold.engines[0].n2<25&&!cold.engines[0].abLit&&cold.engines[1].n2===0);
pass(cold,6);assert.ok(cold.engines[0].lit&&cold.engines[0].n2>59&&cold.engines[0].thrust>0&&!cold.engines[1].lit);
cold.setEngineRunning(false,1);pass(cold,.25);
assert.ok(cold.engines[0].thrust===0&&cold.engines[0].n2>0&&cold.engines[0].n2<59);
cold.reset(runway,90,0,true,0,{cold:true});assert.ok(cold.engines.every(e=>!e.fuelOn&&e.n2===0));
cold.reset(runway,90,0,true,0);assert.ok(cold.engines.every(e=>e.lit&&e.n2===61));

const instruments=Object.assign(Object.create(HornetDisplays.prototype),{selection:['ADI','ENGINE','HSI']});
assert.ok(!instruments.press(0,15)&&instruments.press(0,18)&&instruments.press(0,15));
assert.deepEqual(instruments.selection,['FCS','ENGINE','HSI']);
assert.ok(instruments.press(2,18)&&instruments.press(2,19)&&instruments.select(1,'CHECKLIST'));
assert.ok(!instruments.select(3,'HSI')&&!instruments.select(1,'toString'));
assert.ok(instruments.setBingo(2500));assert.equal(instruments.bingoLb,2500);
const nearReserve=lb=>hornetFuelPlan(lb/2.20462262,1,200,2500);
assert.equal(nearReserve(2499).bingo,true);assert.equal(nearReserve(2499).usableLb,0);
assert.ok(Math.abs(nearReserve(2501).usableLb-1)<1e-6);
const cruisePlan=nearReserve(4500);
assert.ok(cruisePlan.hours>0&&cruisePlan.rangeNm>0);
assert.ok(hornetFuelPlan(1000,0,200,2500).hours===null&&hornetFuelPlan(1000,1,0,2500,true).rangeNm===null);
assert.equal(hornetFuelPlan(3000,1,0,2500).rangeNm,null);
console.log('PASS Hornet source features: independent cold-start spool, local bezel navigation, and continuous pound-based fuel planning');

const ufc=new HornetUfc();
const key=(...keys)=>keys.forEach(k=>ufc.press(k,instruments));
key('BINGO','2','4','0','0','ENT');assert.equal(instruments.bingoLb,2400);
key('RALT','5','0','0','1','ENT');assert.equal(ufc.raltFt,0);assert.equal(ufc.notice,'RANGE');
key('CLR','5','0','0','ENT');assert.equal(ufc.raltFt,500);
key('BALT','2','5','0','0','ENT');assert.equal(ufc.baltFt,2500);
const cue={mslFt:3100,aglFt:500,radar:true,onGround:false,descending:true,raltFt:ufc.raltFt,baltFt:ufc.baltFt};
assert.deepEqual(hornetAltitudeCues(cue),{radarValid:true,radarSelected:true,altFt:500,low:false});
assert.equal(hornetAltitudeCues({...cue,aglFt:499}).low,true);
assert.equal(hornetAltitudeCues({...cue,aglFt:499,onGround:true}).low,false);
assert.equal(hornetAltitudeCues({...cue,mslFt:2499,descending:false}).low,false);
assert.equal(hornetAltitudeCues({...cue,mslFt:2499}).low,true);
assert.equal(hornetAltitudeCues({...cue,aglFt:5001}).altFt,null);
key('ILS');assert.equal(ufc.ils,false);key('POWER','ILS');assert.equal(ufc.ils,false);
const collimation=new PerspectiveCamera(62,1.6,.05,10000), ray=new Vector3(.04,-.12,-1);
const project=()=>{collimation.updateMatrixWorld();return projectHornetRay(ray,collimation.matrixWorldInverse,collimation.projectionMatrix,1600,1000);};
const neutralRay=project();collimation.position.set(15,-200,700);assert.deepEqual(project(),neutralRay);
collimation.rotation.y=.08;assert.ok(Math.abs(project().x-neutralRay.x)>30);assert.ok(neutralRay.y>500);
assert.equal(projectHornetRay(ray.clone().negate(),collimation.matrixWorldInverse,collimation.projectionMatrix,1600,1000),null);
console.log('PASS Hornet UFC keypad, altitude boundaries and projection of world velocity independent of eye translation');

const D = 180 / Math.PI;
// A keyboard or a short digital trigger can demand full aft stick even when
// the pilot starts rotation early. Check dry power as well as full reheat.
for(const power of [HORNET.DETENT,1]){
  const model=new HornetModel();model.fuel=4200;model.setMode('realistic');
  model.reset(new Vector3(0,HORNET.CG_H,0),90,0,true,0,{flapNotch:1});model.throttle=power;
  let rotate=null,released=false;
  for(let t=0;t<26&&!model.crashed;t+=dt){
    if(model.pos.y>7)released=true;
    model.ctrl.de=(!released&&model.out.cas*KT>140)?1:0;
    model.step(dt,ground,wind);
    if(model.pos.y>5&&!rotate)rotate={pitch:attitude(model.quat).pitch*D,cas:model.out.cas*KT};
  }
  assert.ok(rotate&&rotate.pitch>7&&rotate.pitch<12&&rotate.cas>155&&rotate.cas<190&&!model.crashed&&model.pos.y>100, `bounded runway rotation at throttle ${power}: ${JSON.stringify(rotate)}`);
  assert.equal(model.engines.every(e=>e.abLit),power>HORNET.DETENT);
}
const airStart = ({cas, mach, alt = 3000, fuel = 4200, landing = false, mode = 'realistic'}) => {
  const model = new HornetModel(), atm = isa(alt);
  model.fuel = fuel; model.setMode(mode);
  model.reset(new Vector3(0, alt, 0), 90, mach ? mach * atm.a : trueAirspeedFromCas(cas / KT, atm), false,
    landing ? -3 : 0, {gearDown:landing, flapNotch:landing ? 2 : 0});
  return model;
};
const approach = backend => {
  const model = airStart({cas:148,alt:550,fuel:2800,landing:true});
  pass(model, 10);
  assert.ok(!model.crashed && model.vel.y < -3 && model.out.stall < .03, `${backend}: stable descending approach`);
  assert.ok(Math.abs(model.out.cas * KT - 148) < 1);
  assert.ok(Math.abs(model.out.alpha * D - 8.1) < .6);
  assert.ok(attitude(model.quat).pitch * D > 4, `${backend}: nose up on a descending path`);
  if(backend === 'WASM') assert.ok(model.bet._betWasm, 'Hornet foil IDs used by the compiled kernel, not JS fallback');
  return [model.pos.y, model.out.cas * KT, model.out.alpha];
};
const wasmAvailable = isBetWasmReady(), a = approach(wasmAvailable ? 'WASM' : 'JS');
if (wasmAvailable) {
  setBetWasmEnabled(false);
  try { const b = approach('JS'); assert.ok(a.every((x, i) => Math.abs(x - b[i]) < .03), `${a} vs ${b}`); }
  finally { setBetWasmEnabled(true); }
}
for(const fuel of [2800,HORNET.FUEL_MAX]){
  const speed=hornetApproachCas(fuel), model=airStart({cas:speed,alt:45,fuel,landing:true});
  let touchdown=null;
  for(let t=0;t<40&&!model.crashed;t+=dt){
    model.step(dt,ground,wind);
    if(model.onGround){
      touchdown??={contacts:[...model.contacts],pitch:attitude(model.quat).pitch*D,sink:model.vel.y};
      model.throttle=0;model.brakes=.75;
    }
  }
  assert.ok(touchdown?.contacts[0]===0&&touchdown.contacts[1]>0&&touchdown.contacts[2]>0, 'main gear touches first');
  assert.ok(touchdown.pitch>4&&touchdown.sink< -1&&!model.crashed&&model.onGround&&model.vel.length()<3, 'land and brake to a stop');
}
assert.ok(hornetApproachCas(HORNET.FUEL_MAX)>hornetApproachCas(2800)+10, 'weight changes on-speed airspeed');

const {hornetOverstress}=await import('../src/f18c.js');
assert(!hornetOverstress(7.5) && hornetOverstress(8.6) && hornetOverstress(-3.6));
for(const input of [.2,1]){
  const fast=airStart({cas:600});fast.ctrl.de=input;let sustained=0;
  for(let t=0;t<2;t+=dt){fast.step(dt,ground,wind);sustained=hornetOverstress(fast.out.nzAero??fast.out.nz)?sustained+dt:0;assert(sustained<=.25,'600 kt pull must not trigger breakup');}
}
const pull=airStart({cas:510}); let maxG=0;
pull.ctrl.de=1;
for(let t=0;t<2;t+=dt){pull.step(dt,ground,wind);maxG=Math.max(maxG,pull.out.nz);}
assert.ok(maxG>6.5&&maxG<7.8, `full pull peaks at ${maxG} g, not an unrestricted elevator throw`);
pull.ctrl.de=0;pass(pull,4);
assert.ok(Math.abs(pull.w.z)<.08&&Math.abs(pull.out.nz-1)<.15, 'release settles without pitching through level or auto-levelling');
const push=airStart({cas:510}); let minG=0;
push.ctrl.de=-1;
for(let t=0;t<2;t+=dt){push.step(dt,ground,wind);minG=Math.min(minG,push.out.nz);}
assert.ok(minG< -2.6&&minG> -3.4, `full push peaks at ${minG} g`);
for(const direction of [-1,1]){
  const roll=airStart({cas:330});roll.ctrl.da=direction;pass(roll,.7);
  assert.ok(roll.w.x*direction*D>70&&attitude(roll.quat).bank*direction*D>35, 'positive roll input banks right; negative banks left');
  roll.ctrl.da=0;pass(roll,1);
  assert.ok(Math.abs(roll.w.x*D)<5&&attitude(roll.quat).bank*direction*D>35, 'centred roll damps the rate; Realistic does not level wings');
  const yaw=airStart({cas:250});yaw.ctrl.dr=direction*.5;pass(yaw,.3);
  assert.ok(yaw.w.y*direction< -.04, 'pedals command yaw in the correct direction');
}
const slow=airStart({cas:165,alt:1500});slow.ctrl.de=1;
let peakAlpha=0;for(let t=0;t<4;t+=dt){slow.step(dt,ground,wind);peakAlpha=Math.max(peakAlpha,slow.out.alpha*D);}
assert.ok(peakAlpha>18&&peakAlpha<30,'low-speed pitch authority schedules with AoA, not just g');
const cruise=airStart({mach:.79,alt:7620});pass(cruise,20);
assert.ok(Math.abs(cruise.pos.y-7620)<6&&Math.abs(cruise.out.M-.79)<.005, 'cruise spawns in stable trim');
const accel=airStart({mach:.8,alt:11000});accel.throttle=1;pass(accel,95);
assert.ok(accel.out.M>1.18&&accel.out.M<1.45&&Math.abs(accel.pos.y-11000)<400, `clean full reheat passes Mach 1: ${accel.out.M}`);
assert.ok(hornetThrust(1,1,isa(11000),1.8)<hornetThrust(1,1,isa(11000),1.1), 'ram loss reduces net thrust beyond transonic');
console.log(`PASS Hornet FBW: ${maxG.toFixed(2)} / ${minG.toFixed(2)} g full stick, clean reheat Mach ${accel.out.M.toFixed(2)}, weight-adjusted approach and main-wheels-first rollout`);

const descending = { out: { V: 80, alpha: 0, nz: 1, M: .23 }, onGround: false, vel: { y: -2 }, pos: { y: 40 }, gearDown: false, gearPos: 0, fuel: 600 };
const warn = (sample, casKt, agl) => hornetWarnings(sample, { casKt, agl });
assert.ok(warn(descending, 174, 45).gearUnsafe && warn(descending, 174, 45).checkGear);
assert.ok(!warn(descending, 175, 45).gearUnsafe && !warn(descending, 174, 45.72).checkGear);
assert.ok(!warn({...descending, onGround:true}, 174, 45).checkGear);

const base = 'public/models/f18c/';
const bytes = readFileSync(base + 'f18c-exterior.glb');
const gltf = JSON.parse(bytes.toString('utf8', 20, 20 + bytes.readUInt32LE(12)));
const paints = JSON.parse(readFileSync(base + 'liveries.json', 'utf8'));
assert.equal(new Set(paints.map(p => p.id)).size, 8);
for (const p of paints) for (const [index, file] of p.maps) assert.ok(gltf.images[index] && existsSync(base + 'paint/' + file));
const hd=JSON.parse(readFileSync(base+'liveries-hd.json','utf8'));
assert.deepEqual(Object.keys(hd.paints).sort(),paints.map(p=>p.id).sort());
const getLayout=b=>{
  const n=b.readUInt32LE(12);return {doc:JSON.parse(b.toString('utf8',20,20+n)),bin:b.subarray(28+n)};
};
const geomHash=({doc,bin})=>{
  const hash=createHash('sha256');for(const a of doc.accessors){const b=doc.bufferViews[a.bufferView],start=b.byteOffset||0;hash.update(bin.subarray(start,start+b.byteLength));}return hash.digest('hex');
};
const originalGeom=geomHash(getLayout(bytes)),rawGlb=bytes.buffer.slice(bytes.byteOffset,bytes.byteOffset+bytes.byteLength);
const colorIDs=[1,4,7,10,13,16],surfaceIDs=[2,5,8,11,14,17],normalIDs=[3,6,9,12,15,18];
const variantColors=new Set();
for(const id of Object.keys(hd.paints)){
  const {buffer,files}=bindHornetPaint(rawGlb,hd,id),result=getLayout(Buffer.from(buffer));
  assert.equal(geomHash(result),originalGeom,`${id}: geometry and motion bytes match`);
  assert.deepEqual(result.doc.animations,gltf.animations);
  assert.equal(files.length,25);
  const names=result.doc.images.map(i=>i.name);variantColors.add(colorIDs.map(i=>names[i]).join(','));
  for(const [idx,w] of [...colorIDs.map(i=>[i,1024]),...normalIDs.map(i=>[i,1024]),...surfaceIDs.map(i=>[i,2048])]){
    assert.deepEqual(hd.files[names[idx]].slice(0,2),[w,w]);
    if(surfaceIDs.includes(idx))assert.equal(names[idx]===hd.base[idx],id!=='ba1',`${id}: use the exact source finish`);
  }
}
assert.equal(variantColors.size,7,'the archive intentionally has one shared set of exterior colors');
for(const [file,[w,h,size]] of Object.entries(hd.files)){
  const b=readFileSync(base+'paint-hd/'+file);assert.equal(b.length,size);
  assert.equal(createHash('sha256').update(b).digest('hex').slice(0,24)+'.webp',file);
  assert.equal(b.toString('ascii',8,16),'WEBPVP8L');assert.equal(b[20],0x2f);
  const header=b.readUInt32LE(21);assert.equal((header&16383)+1,w);assert.equal(((header>>>14)&16383)+1,h);
}
console.log('PASS all Hornet liveries use lossless, native-size source color and surface maps; original geometry and animations unchanged');
const { banks } = JSON.parse(readFileSync(base + 'banks.json', 'utf8'));
const entries = banks.flatMap(b => b.items).filter(i => i.token && !i.unavailable);
assert.equal(entries.length, 992);
for (const {token} of entries) assert.ok(existsSync(base + 'clips/' + token + '.ogg'));
console.log(`PASS Hornet: takeoff, climb, gear and independent reheat in three modes; ${wasmAvailable ? 'WASM/JS approach parity' : 'JS approach'}; warnings; 8 exterior paints; ${entries.length} audition entries`);
console.log(JSON.stringify(outcomes));

// The last regression passed pivot-motion checks while the only skin on
// each pivot was hidden. Test the actual GLB vertices and ancestor visibility.
const scene = new Scene(), visual = new HornetVisual(scene, 'ba1');
const loader = new GLTFLoader().register(parser => {
  parser.loadTextureImage = async () => new Texture(); // exact geometry, no image decoder in Node
  return {name:'HEADLESS_GEOMETRY'};
});
const parse = b => loader.parseAsync(b.buffer.slice(b.byteOffset,b.byteOffset+b.byteLength),'');
const cockpitBytes = readFileSync(base + 'f18c-cockpit.glb'), cockpitJsonLen = cockpitBytes.readUInt32LE(12);
const cockpitJson = JSON.parse(cockpitBytes.toString('utf8',20,20+cockpitJsonLen));
assert.equal(cockpitJson.images.length,26);
for(const image of cockpitJson.images){
  assert.equal(image.mimeType,'image/png');
  const start=28+cockpitJsonLen+cockpitJson.bufferViews[image.bufferView].byteOffset;
  const [w,h]=[cockpitBytes.readUInt32BE(start+16),cockpitBytes.readUInt32BE(start+20)];
  assert.ok(w===h&&(w===512||w===1024),`${image.name}: non-downsampled source mip`);
  if(image.name==='FA_18_06_NIGHT_C.PNG'||image.name==='FA_18_01_METALLIC.PNG')assert.equal(w,1024);
}
const [exterior,cockpit] = await Promise.all([parse(bytes),parse(cockpitBytes)]);
const combiner=new HornetCombiner(cockpit.scene.getObjectByName('HUD'));
assert.equal(combiner.corners.length,6);
for(const n of ['VC_MFD_3','VC_MFD_4','OCU_1','OCU_5','Keypad_ENTER','Switch_ALT_HudPanel'])assert.ok(cockpit.scene.getObjectByName(n)?.isMesh,n);
for(const index of [1,2,3])for(const key of Object.keys(HORNET_DDI_BUTTONS))assert.ok(cockpit.scene.getObjectByName(`DDI_Push_${key}_MFD_${index}`)?.isMesh,`modeled bezel button ${index}:${key}`);
visual.exterior = visual.bind(exterior);
visual.interior = visual.bind(cockpit);
visual.model.add(exterior.scene,cockpit.scene);
const seatCam=new PerspectiveCamera(62,1.6,.05,10000);
seatCam.position.copy(HORNET_EYE);seatCam.lookAt(HORNET_EYE.clone().add(new Vector3(1,Math.tan(-.085),0)));
const nominalFinal={quat:new Quaternion(),vel:new Vector3(80,-80*Math.tan(7.3*Math.PI/180),0),out:{cas:80,alpha:7.3*Math.PI/180,M:.24,nz:1},gearPos:1,onGround:false};
const inertCanvas=new Proxy({}, {get:(_o,k)=>['canvas'].includes(k)?null:()=>{}});
combiner.draw(inertCanvas,1440,900,nominalFinal,seatCam,{night:0,brightness:.9,nav:{valid:true,distNm:10,ilsValid:true,locDev:0,gsDev:0},altitude:{altFt:4635},ils:true});
assert.ok(combiner.debug.approach&&!combiner.debug.flightPath.limited,'the original combiner and pilot eye contain a nominal final flight-path marker and ILS cue');
visual.bindFlightHinges();
const e = visual.exterior, c = visual.interior, nodes = e.nodes;
const fdm = {surf:{de:0,da:0,dr:0},ctrl:{dr:0,de:0,da:0},flaps:0,slats:0,vel:new Vector3(),onGround:true,gearPos:1};
for (const prefix of ['l','r','c']) visual.pose(e,`${prefix}_gear`,1);
const pose = () => { e.mixer.update(0); visual.flightHinges(e,c,fdm); scene.updateMatrixWorld(true); };
// Test the actual stick triangles against a padded envelope of the original
// center screen, bezel, and buttons in cockpit space (independent of camera).
{
  const grip=c.nodes.get('Control_Column'), pivot=c.nodes.get('Column_Base');
  c.root.updateWorldMatrix(true,true);
  const inverse=c.root.matrixWorld.clone().invert(), matrix=new Matrix4(), point=new Vector3();
  const forVertices=(o,fn)=>{
    matrix.multiplyMatrices(inverse,o.matrixWorld);
    const p=o.geometry.attributes.position;
    for(let i=0;i<p.count;i++)fn(point.fromBufferAttribute(p,i).applyMatrix4(matrix),i);
  };
  const obstacle=new Box3();
  for(const [name,o] of c.nodes)if(name==='MFD_Center'||name==='node72'||/^DDI_Push_\d+_MFD_3$/.test(name))forVertices(o,v=>obstacle.expandByPoint(v));
  obstacle.expandByScalar(.008);
  const meshes=[];
  grip.traverse(o=>{if(o.isMesh)meshes.push([o,new Float64Array(o.geometry.attributes.position.count*3)]);});
  const tri=new Triangle(), bounds=new Box3();
  function intersectsPanel(){
    grip.updateWorldMatrix(true,true);
    return meshes.some(([o,verts])=>{
      bounds.makeEmpty();forVertices(o,(v,i)=>{v.toArray(verts,i*3);bounds.expandByPoint(v);});
      if(!obstacle.intersectsBox(bounds))return false;
      const index=o.geometry.index;
      for(let j=0,end=index?index.count:verts.length/3;j<end;j+=3){
        for(const [i,p] of [tri.a,tri.b,tri.c].entries())p.fromArray(verts,3*(index?index.getX(j+i):j+i));
        if(obstacle.intersectsTriangle(tri))return true;
      }
      return false;
    });
  }
  const input=(pitch,roll)=>visual.flightHinges(e,c,fdm,{pitch,roll});
  input(0,0);pivot.quaternion.setFromAxisAngle(new Vector3(1,0,0),16*Math.PI/180);
  assert(intersectsPanel(),'previous full forward pose clips the center-panel envelope');
  const pos=(pitch,roll)=>{input(pitch,roll);return grip.localToWorld(new Vector3(.06,.34,.03)).applyMatrix4(inverse);};
  assert(pos(-1,0).z-pos(1,0).z>.10,'push and pull still move the grip in the correct direction');
  assert(Math.abs(pos(0,-1).x-pos(0,1).x)>.15,'the grip still moves left and right');
  for(let pitch=-10;pitch<=10;pitch++)for(let roll=-10;roll<=10;roll++){
    input(pitch/10,roll/10);
    assert(!intersectsPanel(),`stick clears center panel at pitch ${pitch/10}, roll ${roll/10}`);
  }
  for(const [name,axis] of [['Stick_ForeAft_Action','pitch'],['Stick_LR_Action','roll']]){
    assert(visual.preview('cockpit',name));
    for(let i=0;i<=20;i++){
      visual.demo.t=i/10;input(-1,1);
      assert(!intersectsPanel(),`${axis} preview respects live stick clearance`);
    }
    assert.equal(c.actions.get(name).isScheduled(),false,'unsafe source track is not used by the stick preview');
    visual.clearPreview();
  }
  input(0,0);
  console.log('PASS original stick stays clear of the padded center display and bezel at 441 combined inputs and in both parked previews');
}
const surfaceNames = ['FlapL','FlapR','AileronL','AileronR'];
const effectiveVisibility = o => { for (;o;o=o.parent) if (!o.visible) return false; return true; };
const bounds = n => new Box3().setFromObject(n,true);
const height = name => bounds(nodes.get(name)).min.y;
const heights = [];
for (const angle of [0,20,35]) {
  fdm.flaps = angle; fdm.slats = angle / 35 * 25; pose();
  for (const name of surfaceNames) {
    const mesh = nodes.get(name);
    assert(mesh.isMesh && mesh.geometry.attributes.position.count > 50 && effectiveVisibility(mesh),`${name}: visible geometry at ${angle}°`);
  }
  assert(effectiveVisibility(nodes.get('Elevator_Left')) && effectiveVisibility(nodes.get('Elevator_right')));
  heights.push(surfaceNames.map(height));
}
for (let i=0;i<surfaceNames.length;i++) assert(heights[0][i]>heights[1][i]+.075 && heights[1][i]>heights[2][i]+.075,`${surfaceNames[i]}: actual trailing-edge travel ${heights.map(x=>x[i])}`);
for (const da of [-.75,.75]) {
  fdm.surf.da=da; pose();
  assert(da*(height('AileronR')-height('AileronL'))>.10,'roll is differential with the flaps down');
  assert(surfaceNames.every(name=>effectiveVisibility(nodes.get(name))));
}
fdm.surf.da=0; fdm.flaps=0; fdm.slats=0; pose();
const unfolded=bounds(exterior.scene);
const dims=unfolded.getSize(new Vector3());
for (const [actual,ref] of [[dims.x,17.0688],[dims.y,4.6609],[dims.z,11.43]]) assert(Math.abs(actual-ref)<.002,`clean F/A-18C rendered dimensions: ${dims.toArray()}`);
for(const [i,name] of ['Right_wing_outer','Left_Wing_Outer'].entries()){
  const node=nodes.get(name),a=node.geometry.attributes.position,p=new Vector3();
  let dist=Infinity;
  for(let j=0;j<a.count;j++)dist=Math.min(dist,p.fromBufferAttribute(a,j).applyMatrix4(node.matrixWorld).distanceTo(HORNET_HARD[3+i]));
  assert(dist<.002,'wingtip collision probe lies on the drawn outer panel');
}
const foldMax = name => bounds(nodes.get(name)).max.y;
const neutral = ['AileronL','AileronR'].map(foldMax);
// The parked source clips are kept, but their asymmetric stops no longer
// decide the width of the live model, and flaps must not widen it when folded.
for(const name of ['Left_Wing_Outer','Right_wing_outer'])assert(e.actions.has(name));
for(let i=0;i<=20;i++){
  visual.foldPos=i/20; pose();
  assert(bounds(exterior.scene).getSize(new Vector3()).z<11.48,'hinge arc stays within 5 cm of the spread envelope');
}
for(const [i,name] of ['AileronL','AileronR'].entries()) assert(effectiveVisibility(nodes.get(name))&&foldMax(name)>neutral[i]+.8,`${name}: skin stays attached through wing fold`);
for(const angle of [0,20,35]){
  fdm.flaps=angle;fdm.slats=angle/35*25;fdm.surf.da=.8;pose();
  assert(Math.abs(bounds(exterior.scene).getSize(new Vector3()).z-8.382)<.002,'folded exterior remains 27 ft 6 in wide');
}
visual.foldPos=0;fdm.flaps=0;fdm.slats=0;fdm.surf.da=0;pose();
for(const aspect of [16/9,4/3,9/16,390/844]){
  const cam=new PerspectiveCamera(55,aspect,.5,500);
  const {az,el,dist}=hornetOrbitFrame(aspect,90);
  cam.position.set(Math.sin(az)*Math.cos(el),Math.sin(el),Math.cos(az)*Math.cos(el)).multiplyScalar(dist);
  cam.lookAt(0,0,0);cam.updateMatrixWorld();
  for(const x of [unfolded.min.x,unfolded.max.x])for(const y of [unfolded.min.y,unfolded.max.y])for(const z of [unfolded.min.z,unfolded.max.z]){
    const p=new Vector3(x,y,z).project(cam);
    assert(Math.abs(p.x)<.88&&Math.abs(p.y)<.88,`full-sized Hornet fits ${aspect}: ${p.toArray()}`);
  }
}
console.log('PASS meter-scale Hornet: clean 17.0688 × 11.43 × 4.6609 m, 8.382 m folded, aligned wingtip probes, and full outline in wide/portrait orbit framing');

// Actual wheel vertices should settle above the drawn surface at both fuel
// loads and on a mild slope. The visual offset must not touch flight state,
// accumulate across frames, or interfere with gear stow or source previews.
for(const [fuel,slope] of [[1200,0],[HORNET.FUEL_MAX,.018]]){
  const jet=new HornetModel(), surface=(x,z)=>10+slope*x-.006*z;
  jet.reset(new Vector3(0,10+HORNET.CG_H,0),90,0,true,0,{cold:true});
  jet.fuel=fuel;jet.parkingBrake=true;
  for(let i=0;i<720;i++)jet.step(1/240,surface,new Vector3());
  assert(jet.onGround);
  const cam=new Vector3(7,24,-5), floorOffset=.038, saved=jet.pos.clone();
  const rendered=(x,z)=>surface(x,z)+floorOffset;
  const tires=['Oleo_Wheels','L_Tire','TireR'];
  const clearance=name=>{
    const tire=nodes.get(name),p=tire.geometry.attributes.position,v=new Vector3();
    tire.updateWorldMatrix(true,false);
    let min=Infinity;
    for(let i=0;i<p.count;i++){
      v.fromBufferAttribute(p,i).applyMatrix4(tire.matrixWorld).add(cam);
      min=Math.min(min,v.y-rendered(v.x,v.z));
    }
    return min;
  };
  visual.root.position.copy(jet.pos).sub(cam);visual.root.quaternion.copy(jet.quat);
  assert(clearance(tires[0])<-.07,'baseline nose tire cuts into the rendered surface');
  for(let i=0;i<40;i++){
    visual.resetWheelOffsets();e.mixer.update(0);visual.flightHinges(e,c,jet);
    visual.settleWheels(1/60,jet,cam,rendered);
  }
  for(const name of tires)assert(clearance(name)>-.004&&clearance(name)<.04,`${name} on the runway: ${clearance(name)}`);
  assert(jet.pos.equals(saved),'visual correction does not move the flight model');
  visual.resetWheelOffsets();
  jet.gearPos=0;visual.settleWheels(1/60,jet,cam,()=>{throw Error('stowed gear must not sample terrain');});
  assert(visual.gear.every(g=>g.travel===0&&g.offset.lengthSq()===0));
  visual.root.position.set(0,0,0);visual.root.quaternion.identity();pose();
}
const cabin=new HornetCabinLighting(c.root), lamps={flood:1,console:.5,instruments:.2};
const nbLight=()=>{let n=0;scene.traverse(o=>{if(o.isPointLight)n++;});return n;};
cabin.update(visual.model,true,lamps,1);
assert(cabin.energy.value[0].r>0&&cabin.energy.value[2].b>0&&cabin.positions.value[0].w>0);
cabin.update(visual.model,false,lamps,1);
assert(cabin.energy.value.every(color=>color.r===0&&color.g===0&&color.b===0));
assert.equal(nbLight(),0,'the Hornet cabin never changes the scene light count');
console.log('PASS actual tires on drawn terrain at two fuel loads; isolated cockpit lamps preserve the exterior shader variants');

// Compare the FX anchors with the actual moving nozzle-petal vertices, not
// the source FX marker, which was deliberately downstream of the aperture.
const local = new Vector3(), inv = visual.model.matrixWorld.clone().invert();
for(const open of [0,1]){
  for(const side of ['LEFT','RIGHT'])visual.pose(e,`EXHAUSTS_${side}`,open);
  pose();
  for(const [side,[x,y,z]] of HORNET_NOZZLES.entries()){
    const box=new Box3();
    for(let j=1;j<=12;j++){
      const petal=nodes.get('node242_lod_400'+String(side*12+j).padStart(3,'0'));
      const p=petal.geometry.attributes.position;
      for(let v=0;v<p.count;v++)box.expandByPoint(local.fromBufferAttribute(p,v).applyMatrix4(petal.matrixWorld).applyMatrix4(inv));
    }
    assert(Math.abs((box.min.x+box.max.x)/2-x)<.025 && Math.abs((box.min.y+box.max.y)/2-y)<.025);
    assert(z-box.min.z>.06&&z-box.min.z<.16,'effect must start slightly inside the physical aft lip');
  }
}
assert.equal(hornetReheat({lit:true,abLit:true,thrust:75000,ab:.8},{}),.8);
assert.equal(hornetReheat({lit:false,abLit:true,thrust:0,ab:.8},{}),0);
assert.equal(hornetReheat({lit:true,abLit:true,thrust:75000,ab:.8},{crashed:true}),0);
console.log('PASS lossless cockpit image mips and both FX anchors inside their animated nozzle lips');

const trailScene=new Scene(), trailJet=new Scene(), airflow=new Airflow(trailScene);
airflow.updateSprites=()=>{}; // DOM textures are tested by the browser smoke harness.
const trailModel={pos:new Vector3(0,11000,0),out:{V:220,M:.76,alpha:0,nz:1},vel:new Vector3(0,0,220),throttle:.63,onGround:false,engines:[{lit:true},{lit:true}]};
const trailOpt={fdm:trailModel,model:trailJet,camWorld:new Vector3(),airframe:'f18c',daylight:1,humidity:.8,px:500,geoVersion:1,wind:{x:6,z:2}};
trailJet.position.copy(trailModel.pos);airflow.update(.1,trailOpt);
trailModel.pos.z=22;trailJet.position.copy(trailModel.pos);airflow.update(.1,trailOpt);
assert(airflow.g.drawRange.count>=4);
for(const [i,key] of ['nzL','nzR'].entries())assert.equal(airflow.em[key].last.x,HORNET_NOZZLES[i][0]);
trailModel.engines[1].lit=false;airflow.update(.1,trailOpt);assert.equal(airflow.em.nzR.last,null);
for(const [alt,onGround] of [[50,false],[11000,true]]){
  trailModel.pos.y=alt;trailModel.onGround=onGround;airflow.update(.1,trailOpt);
  assert.equal(airflow.state.contrail,0,'contrail only in cold air and off the ground');
}
trailModel.onGround=false;trailModel.pos.y=1200;trailModel.out.alpha=.21;trailModel.out.nz=2.8;
airflow.update(.1,trailOpt);assert(airflow.state.vortex>.3&&airflow.em.tipL.last.x>5&&airflow.em.tipR.last.x< -5);
console.log('PASS weather-gated Hornet vortices and nozzle-spaced contrails, including a shut-down engine');
