// Localizer tracking during simulated ILS approaches for the civil fleet.
// Prop-aircraft power is adjusted by a synthetic pilot; AP must never alter it.
// Evaluated at 300 ft, not a landing or a full gust/glideslope qualification.
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { C172Model, FLAP_DEG as C172_FLAPS } from '../src/c172.js';
import { DA40Model, DA40_FLAP_DEG as DA40_FLAPS } from '../src/da40.js';
import { F27Model, F27_FLAP_DEG as F27_FLAPS } from '../src/f27.js';
import { SF50Model } from '../src/sf50.js';
import {C172_AP, DA40_AP, F27_AP} from '../src/propap.js';
import {SF50_AP} from '../src/sf50ap.js';
import { Autopilot, attitude } from '../src/autopilot.js';
import { apTrimServo } from '../src/sf50ap.js';
import { isa } from '../src/atmosphere.js';
import { airData, trueAirspeedFromCas } from '../src/airdata.js';
import { Navigation } from '../src/nav.js';
import { Runway } from '../src/airportdb.js';
import { Geo, destination } from '../src/geo.js';
const FT=3.28084, KT=1.943844, dt=1/120, flat=()=>0;
const geo=new Geo(39,-121), end=destination(39,-121,90,1800);
const runway=new Runway({ident:'KTST'},['09','27',39,-121,end.lat,end.lon,0,0,30,1,1]);
const failures=[];
for(const [name,Model,base,speeds] of [['C172',C172Model,C172_AP,[70,75]],['DA40',DA40Model,DA40_AP,[90,95]],['F27',F27Model,F27_AP,[125]],['SF50',SF50Model,SF50_AP,[120]]])
 for(const z of [-150,150]) for(const crosswind of [-8,8]) for(const fuelFraction of [.3,1]) for(const kias of speeds) for(const gust of [false,true]){
  const cfg=base;
  const f=new Model(), alt=3000/FT, wind=new THREE.Vector3(0,0,crosswind);
  f.unlimitedFuel=true; f.fuel*=fuelFraction;
  f.reset(new THREE.Vector3(-17400,alt,z),90,trueAirspeedFromCas(kias/KT,isa(alt)),false,-3,
    {gearDown:true,flapNotch:2});
  if(name!=='SF50'){
    const notch=name==='F27'?2:1,flaps=name==='C172'?C172_FLAPS:name==='DA40'?DA40_FLAPS:F27_FLAPS;
    f.gearDown=true;f.gearPos=1;f.setFlaps(notch);f.flaps=flaps[notch];
    f.quat.setFromAxisAngle(new THREE.Vector3(0,1,0),0); f.trimLevel(-3);
  }
  f.vel.add(wind);f.step(dt,flat,wind);
  let expectedPower=f.throttle, pilotIntegral=0, manualPowerUnchanged=true;
  const ap=new Autopilot(cfg),nav=new Navigation(); nav.setArrival(runway,0);
  Object.assign(ap.target,{alt,hdg:90,spd:kias/KT}); Object.assign(ap.modes,{hdg:true,alt:true,appr:true,spd:!cfg.manualThrottle});
  ap.engage({ctrl:f.ctrl,throttle:expectedPower}); let state,captured=false;
  for(let i=0;i<900/dt;i++){
    if(gust)wind.set(0,1.5*Math.sin(i*dt/11),crosswind+2*Math.sin(i*dt/17));
    const att=attitude(f.quat);state=nav.update(geo.toLatLon(f.pos.x,f.pos.z),f.pos.y,Math.hypot(f.vel.x,f.vel.z),cfg.bank(f.out.M||0,true));
    const out=ap.update(dt,{fdm:f,out:f.out,att,alt:f.pos.y,vs:f.vel.y,ias:airData(f.out).cas,nav:state,rudder:0});
    if(cfg.manualThrottle && (out.thrOverride || out.th !== f.throttle)) manualPowerUnchanged=false;
    Object.assign(f.ctrl,{de:out.de,da:out.da,dr:out.dr}); if(ap.modes.spd||ap.modes.mach||out.thrOverride)f.throttle=out.th;
    if(cfg.manualThrottle){const error=kias-airData(f.out).cas*KT;pilotIntegral=Math.max(-0.3,Math.min(0.3,pilotIntegral+error*0.0001*dt));f.throttle=Math.max(0,Math.min(1,expectedPower+error*0.01+pilotIntegral));} if(cfg.manualThrottle || name==='SF50')apTrimServo(ap,f,dt,.6);f.step(dt,flat,wind); if(ap.status.gs)captured=true;
    if(!ap.on||f.crashed||f.pos.y*FT<300)break;
  }
  // An angular deviation very near the threshold can exaggerate a tiny
  // height error, so check actual distance from the 3-degree glide path.
  const heightError=(Math.tan((3+state.gsDev)*Math.PI/180)-Math.tan(3*Math.PI/180))*Math.max(0,state.thrDist+300);
  const data={name,z,crosswind,fuelFraction,gust,initialKias:kias,captured,loc:ap.status.loc,gs:ap.status.gs,gsDev:state.gsDev,heightError,thrDist:state.thrDist,
    xtk:state.locXtk,alt:f.pos.y*FT,kias:airData(f.out).cas*KT,on:ap.on,crashed:f.crashed,
    manualPowerUnchanged};
  console.log('CIVIL_ILS',JSON.stringify(data));
  if(![state.gsDev,state.locXtk,f.pos.y,state.thrDist].every(Number.isFinite)||!captured||!ap.status.loc||!ap.status.gs||Math.abs(state.locXtk)>15||state.thrDist<0||f.pos.y*FT>=305||!ap.on||f.crashed||!data.manualPowerUnchanged)failures.push(data);
 }
assert.deepEqual(failures,[],'civil fleet should track the localizer during these simulator cases');
console.log('PASS civil fleet localizer tracking with crosswind and gusts (not a landing)');
