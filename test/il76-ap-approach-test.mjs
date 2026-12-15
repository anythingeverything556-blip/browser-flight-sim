// Il-76 virtual ILS tracking, using the production navigation and flight model.
// These are synthetic simulated approaches, NOT automatic landings or certification.
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { IL76Model } from '../src/il76.js';
import { IL76_AP } from '../src/il76ap.js';
import { Autopilot, attitude } from '../src/autopilot.js';
import { isa } from '../src/atmosphere.js';
import { airData, trueAirspeedFromCas } from '../src/airdata.js';
import { Navigation } from '../src/nav.js';
import { Runway } from '../src/airportdb.js';
import { Geo, destination } from '../src/geo.js';
const FT=3.28084,KT=1.943844,dt=1/60,flat=()=>0;
const geo=new Geo(39,-121),end=destination(39,-121,90,1800);
const runway=new Runway({ident:'KTST'},['09','27',39,-121,end.lat,end.lon,0,0,30,1,1]);
const failures=[], cases=[];
for(const z of [-400,-150,40,150,400]) for(const crosswind of [-10,0,10]) for(const fuelFraction of [.3,1]) for(const kias of [200,220])
 cases.push({z,crosswind,fuelFraction,kias,stopFt:700,maxXtk:60});
// Lower-speed, configured approaches continue to 100 ft, not a landing.
for(const z of [-150,40,150]) for(const crosswind of [-10,0,10]) for(const fuelFraction of [.3,1]) for(const kias of [145,160,180])
 cases.push({z,crosswind,fuelFraction,kias,stopFt:100,maxXtk:15});
for(const {z,crosswind,fuelFraction,kias,stopFt,maxXtk} of cases) for(const gust of [false,true]){
 const f=new IL76Model(),alt=2600/FT,wind=new THREE.Vector3(0,0,crosswind);
 f.unlimitedFuel=true;f.fuel*=fuelFraction;
 f.reset(new THREE.Vector3(-15000,alt,z),90,trueAirspeedFromCas(kias/KT,isa(alt)),false,-3,{gearDown:false,flapNotch:0});
 // Keep the model's speed-dependent gear/flap configuration from reset.
 f.vel.add(wind);f.step(dt,flat,wind);
 const cfg=IL76_AP;
 const ap=new Autopilot(cfg),nav=new Navigation();nav.setArrival(runway,0);
 Object.assign(ap.target,{alt,hdg:90,spd:kias/KT});Object.assign(ap.modes,{hdg:true,alt:true,appr:true,spd:true});
 ap.engage({ctrl:f.ctrl,throttle:f.throttle});let state,captured=false;
 for(let i=0;i<400/dt;i++){
  if(gust)wind.set(0,1.5*Math.sin(i*dt/11),crosswind+2*Math.sin(i*dt/17));
  const att=attitude(f.quat);state=nav.update(geo.toLatLon(f.pos.x,f.pos.z),f.pos.y,Math.hypot(f.vel.x,f.vel.z),cfg.bank(f.out.M||0,true));
  const out=ap.update(dt,{fdm:f,out:f.out,att,alt:f.pos.y,vs:f.vel.y,ias:airData(f.out).cas,nav:state,rudder:0});
  Object.assign(f.ctrl,{de:out.de,da:out.da,dr:out.dr});if(ap.modes.spd||ap.modes.mach||out.thrOverride)f.throttle=out.th;
  f.step(dt,flat,wind);if(ap.status.gs)captured=true;
  if(!ap.on||f.crashed||f.pos.y*FT<stopFt)break;
 }
 const heightError=(Math.tan((3+state.gsDev)*Math.PI/180)-Math.tan(3*Math.PI/180))*Math.max(0,state.thrDist+300);
 const result={z,crosswind,fuelFraction,gust,initialKias:kias,stopFt,captured,loc:ap.status.loc,gs:ap.status.gs,gsDev:state.gsDev,heightError,xtk:state.locXtk,
  alt:f.pos.y*FT,kias:airData(f.out).cas*KT,on:ap.on,crashed:f.crashed};
 console.log('IL76_ILS',JSON.stringify(result));
 if(![state.gsDev,state.locXtk,f.pos.y,heightError].every(Number.isFinite)||!captured||!ap.status.loc||!ap.status.gs||Math.abs(heightError)>8||Math.abs(state.locXtk)>maxXtk||f.pos.y*FT>=stopFt+5||!ap.on||f.crashed)failures.push(result);
}
assert.deepEqual(failures,[],'Il-76 should converge on the virtual ILS in these simulated approach fixtures');
console.log('PASS Il-76 virtual ILS tracking with offset and crosswinds');
