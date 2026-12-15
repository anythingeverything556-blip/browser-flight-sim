// Compare an abrupt V/S selection with the eased command using all seven
// production FDMs. Synthetic tests measure servo command steps, not passenger
// comfort, real-world turbulence, or certification.
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { FlightModel } from '../src/flight.js';
import { HornetModel } from '../src/f18c.js';
import { C172Model } from '../src/c172.js';
import { DA40Model } from '../src/da40.js';
import { SF50Model } from '../src/sf50.js';
import { F27Model } from '../src/f27.js';
import { IL76Model } from '../src/il76.js';
import { Autopilot, SR71_AP, attitude } from '../src/autopilot.js';
import { C172_AP, DA40_AP, F27_AP } from '../src/propap.js';
import { SF50_AP, apTrimServo } from '../src/sf50ap.js';
import { IL76_AP } from '../src/il76ap.js';
import { F18C_AP } from '../src/f18cap.js';
import { isa } from '../src/atmosphere.js';
import { airData, trueAirspeedFromCas } from '../src/airdata.js';
const FT=3.28084, KT=1.943844, dt=1/60, flat=()=>0;
const fleet=[['SR-71',FlightModel,SR71_AP,300,12000],['F/A-18C',HornetModel,F18C_AP,250,8000],
 ['C172',C172Model,C172_AP,105,5000],['DA40',DA40Model,DA40_AP,125,5000],
 ['SF50',SF50Model,SF50_AP,180,10000],['F27',F27Model,F27_AP,180,5000],['Il-76',IL76Model,IL76_AP,250,10000]];
function scenario(name,Model,base,kias,altFt,tau,direction){
 const cfg={...base,vsCommandTau:tau}, f=new Model(),alt=altFt/FT,wind=new THREE.Vector3();
 if(f.setMode)f.setMode('realistic');
 f.reset(new THREE.Vector3(0,alt,0),90,trueAirspeedFromCas(kias/KT,isa(alt)),false,0,{gearDown:false,flapNotch:0});f.unlimitedFuel=true;
 if(f.setFlaps)f.setFlaps(0);if('flaps'in f)f.flaps=0;if('slats'in f)f.slats=0;
 if('gearPos'in f){f.gearDown=false;f.gearPos=0;}if(f.trimLevel&&name!=='F/A-18C')f.trimLevel(0);
 f.step(dt,flat,wind);const ap=new Autopilot(cfg);
 Object.assign(ap.target,{alt,hdg:90,spd:kias/KT});Object.assign(ap.modes,{alt:true,hdg:true,spd:!cfg.manualThrottle});ap.engage({ctrl:f.ctrl,throttle:f.throttle});
 let maxStep=0,prev=0,maxPitchRate=0;
 for(let i=0;i<120/dt;i++){
  if(i===90/dt){Object.assign(ap.target,{alt:alt+direction*5000/FT,vs:direction*1000/196.85});Object.assign(ap.modes,{alt:false,vs:true});}
  const att=attitude(f.quat),ias=name==='SR-71'?f.out.ias:airData(f.out).cas;
  const o=ap.update(dt,{fdm:f,out:f.out,att,alt:f.pos.y,vs:f.vel.y,ias,nav:{},rudder:0});
  if(i>=90/dt && i<95/dt){maxStep=Math.max(maxStep,Math.abs(o.de-prev));maxPitchRate=Math.max(maxPitchRate,Math.abs(f.w.z));}prev=o.de;
  Object.assign(f.ctrl,{de:o.de,da:o.da,dr:o.dr});if(ap.modes.spd||ap.modes.mach||o.thrOverride)f.throttle=o.th;
  if((cfg.manualThrottle||name==='SF50')&&!f.onGround)apTrimServo(ap,f,dt,.6);f.step(dt,flat,wind);
  assert.ok(ap.on && !f.crashed && Number.isFinite(f.pos.y));
 }
 assert.equal(ap.target.vs,direction*1000/196.85,'pilot target is unchanged');
 return {maxStep,maxPitchRate};
}
for(const [name,Model,cfg,kias,altFt] of fleet)for(const direction of [1,-1]){
 const baseline=scenario(name,Model,cfg,kias,altFt,0,direction), eased=scenario(name,Model,cfg,kias,altFt,3,direction);
 console.log(`V/S smoothing ${name} ${direction>0?'climb':'descent'}: control step ${baseline.maxStep.toFixed(6)} -> ${eased.maxStep.toFixed(6)}, pitch rate ${baseline.maxPitchRate.toFixed(5)} -> ${eased.maxPitchRate.toFixed(5)}`);
 assert.ok(eased.maxStep < baseline.maxStep*.4+0.00002,`${name}: eased command should reduce initial elevator command step`);
}
console.log('PASS fleet V/S mode selections ease elevator command steps');
