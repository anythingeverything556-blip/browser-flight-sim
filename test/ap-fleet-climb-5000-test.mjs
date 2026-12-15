// Synthetic closed-loop climbs to 5,000 ft across the seven production FDMs.
// Manual-power aircraft model a pilot selecting climb power; not aircraft qualification.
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
const fleet=[
 ['SR71',FlightModel,SR71_AP,300,1500,.8],
 ['F18C',HornetModel,F18C_AP,250,1500,.78],
 ['C172',C172Model,C172_AP,85,400,1],
 ['DA40',DA40Model,DA40_AP,90,500,1],
 ['SF50',SF50Model,SF50_AP,160,800,1],
 ['F27',F27Model,F27_AP,160,800,.85],
 ['IL76',IL76Model,IL76_AP,240,1200,1],
];
for(const [name,Model,cfg,kias,rate,power] of fleet){
 const f=new Model(),alt=1200/FT,wind=new THREE.Vector3();
 if(f.setMode)f.setMode('realistic');
 f.reset(new THREE.Vector3(0,alt,0),90,trueAirspeedFromCas(kias/KT,isa(alt)),false,0,{gearDown:false,flapNotch:0});
 f.unlimitedFuel=true;if(f.setFlaps)f.setFlaps(0);if('flaps'in f)f.flaps=0;if('slats'in f)f.slats=0;
 if('gearPos'in f){f.gearDown=false;f.gearPos=0;}if(f.trimLevel&&name!=='F18C')f.trimLevel(0);f.step(dt,flat,wind);
 const ap=new Autopilot(cfg);Object.assign(ap.target,{alt:5000/FT,hdg:90,vs:rate/196.85,spd:kias/KT});
 Object.assign(ap.modes,{alt:false,vs:true,hdg:true,spd:!cfg.manualThrottle});ap.engage({ctrl:f.ctrl,throttle:f.throttle});
 if(cfg.manualThrottle)f.throttle=power;
 let captured=false,time=0,minIas=Infinity,maxRate=-Infinity;
 for(let i=0;i<1500/dt;i++){
  const ias=name==='SR71'?f.out.ias:airData(f.out).cas;
  if(name==='F18C') f.throttle=Math.max(.1,Math.min(.78,.38+(250-ias*KT)*.004)); // simulated pilot adjusts manual power
  const o=ap.update(dt,{fdm:f,out:f.out,att:attitude(f.quat),alt:f.pos.y,vs:f.vel.y,ias,nav:{},rudder:0});
  if(cfg.manualThrottle){assert.equal(o.thrOverride,false);assert.equal(o.th,f.throttle);}
  Object.assign(f.ctrl,{de:o.de,da:o.da,dr:o.dr});if(ap.modes.spd||ap.modes.mach||o.thrOverride)f.throttle=o.th;
  if((cfg.manualThrottle||name==='SF50')&&!f.onGround)apTrimServo(ap,f,dt,.6);
  f.step(dt,flat,wind);time=i*dt;
  if(time>30){minIas=Math.min(minIas,ias*KT);maxRate=Math.max(maxRate,f.vel.y*196.85);}
  if(!ap.on||f.crashed)break;
  if(ap.modes.alt){captured=true;break;}
 }
 const data={name,rate,time,alt:f.pos.y*FT,ias:(name==='SR71'?f.out.ias:airData(f.out).cas)*KT,minIas,maxRate,captured,on:ap.on,crashed:f.crashed,warn:ap.status.warn};
 console.log('FLEET_CLIMB_5000',JSON.stringify(data));
 assert.ok(captured&&ap.on&&!f.crashed,`${name} did not safely capture 5,000 ft: ${JSON.stringify(data)}`);
 if(name==='DA40') assert.ok(maxRate<800,`DA40 500 fpm climb overshot: ${JSON.stringify(data)}`);
 if(name==='C172') assert.ok(maxRate<560,`C172 400 fpm climb overshot: ${JSON.stringify(data)}`);
}
console.log('PASS all seven models climb towards and capture 5,000 ft');
