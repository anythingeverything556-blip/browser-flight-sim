// Long, calm, trimmed flight holds for all seven actual simulation models.
// This tests controller behavior in-process; it is not a browser or pilot validation.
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
const FT=3.28084, KT=1.943844, dt=1/120, ground=()=>0, wind=new THREE.Vector3();
const fleet=[['SR-71',FlightModel,SR71_AP,300,12000],['F/A-18C',HornetModel,F18C_AP,250,8000],
 ['C172',C172Model,C172_AP,105,5000],['DA40',DA40Model,DA40_AP,125,5000],
 ['SF50',SF50Model,SF50_AP,180,10000],['F27',F27Model,F27_AP,180,5000],['Il-76',IL76Model,IL76_AP,250,10000]];
for (const [name,Model,cfg,kias,altFt] of fleet) {
 const f=new Model(),alt=altFt/FT;
 if(f.setMode) f.setMode('realistic');
 f.reset(new THREE.Vector3(0,alt,0),90,trueAirspeedFromCas(kias/KT,isa(alt)),false,0,{gearDown:false,flapNotch:0});
 f.unlimitedFuel=true; if(f.setFlaps)f.setFlaps(0); if('flaps'in f)f.flaps=0;
 if('slats'in f)f.slats=0; if('gearPos'in f){f.gearDown=false; f.gearPos=0;}
 if(f.trimLevel && name!=='F/A-18C')f.trimLevel(0);
 f.step(dt,ground,wind);
 const ap=new Autopilot(cfg); Object.assign(ap.target,{alt,hdg:90,spd:kias/KT});
 Object.assign(ap.modes,{alt:true,hdg:true,spd:!cfg.manualThrottle}); ap.engage({ctrl:f.ctrl,throttle:f.throttle});
 let maxErr=0,maxBank=0,minSpeed=Infinity,maxSpeed=0;
 for(let i=0;i<600/dt;i++) {
  const att=attitude(f.quat),ias=name==='SR-71'?f.out.ias:airData(f.out).cas;
  const c=ap.update(dt,{fdm:f,out:f.out,att,vs:f.vel.y,alt:f.pos.y,ias,nav:{},rudder:0});
  assert.ok(ap.on,`${name}: ${ap.status.warn}`);
  Object.assign(f.ctrl,{de:c.de,da:c.da,dr:c.dr}); if(ap.modes.spd||ap.modes.mach||c.thrOverride)f.throttle=c.th;
  // Mirrors main.js: SF50 and manual-throttle aircraft have trim servos.
  if((cfg.manualThrottle||name==='SF50')&&!f.onGround)apTrimServo(ap,f,dt,0.6);
  f.step(dt,ground,wind); assert.equal(f.crashed,null,`${name} crashed`);
  if(i>300/dt) { maxErr=Math.max(maxErr,Math.abs(f.pos.y-alt)*FT); maxBank=Math.max(maxBank,Math.abs(att.bank)*180/Math.PI);
   minSpeed=Math.min(minSpeed,ias*KT); maxSpeed=Math.max(maxSpeed,ias*KT); }
 }
 console.log(`${name}: max altitude error ${maxErr.toFixed(1)} ft, bank ${maxBank.toFixed(2)}°, speed ${minSpeed.toFixed(1)}–${maxSpeed.toFixed(1)} kt`);
 assert.ok(maxErr<80,`${name} excessive settled altitude error`); assert.ok(maxBank<5,`${name} excessive bank`);
 if(!cfg.manualThrottle)assert.ok(maxSpeed-minSpeed<8,`${name} excessive settled speed oscillation`);
 // A small simultaneous pitch/roll upset after the hold. Track the final minute
 // rather than treating the instant of disturbance as settled flight.
 f.quat.multiply(new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1,0,0),6*Math.PI/180));
 f.quat.multiply(new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0,0,1),2*Math.PI/180));
 let finalErr=0,finalBank=0;
 for(let i=0;i<300/dt;i++) {
  const att=attitude(f.quat),ias=name==='SR-71'?f.out.ias:airData(f.out).cas;
  const c=ap.update(dt,{fdm:f,out:f.out,att,vs:f.vel.y,alt:f.pos.y,ias,nav:{},rudder:0});
  assert.ok(ap.on,`${name}: ${ap.status.warn}`); Object.assign(f.ctrl,{de:c.de,da:c.da,dr:c.dr});
  if(ap.modes.spd||ap.modes.mach||c.thrOverride)f.throttle=c.th;
  if((cfg.manualThrottle||name==='SF50')&&!f.onGround)apTrimServo(ap,f,dt,0.6);
  f.step(dt,ground,wind); assert.equal(f.crashed,null,`${name} upset`);
  if(i>240/dt) {finalErr=Math.max(finalErr,Math.abs(f.pos.y-alt)*FT);finalBank=Math.max(finalBank,Math.abs(att.bank)*180/Math.PI);}
 }
 console.log(`${name}: post-upset max altitude error ${finalErr.toFixed(1)} ft, bank ${finalBank.toFixed(2)}°`);
 assert.ok(finalErr<120,`${name} did not recover altitude`); assert.ok(finalBank<5,`${name} did not recover bank`);
}
console.log('PASS fleet 10-minute hold and recovery from a small attitude upset');
