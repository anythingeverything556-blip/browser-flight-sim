import { Vector3, Quaternion } from 'three';
import { airData } from './airdata.js';
import { gravityAt, isa } from './atmosphere.js';
import { FlightModel, clamp } from './flight.js';
import { createBetModel } from './bet-aircraft.js';
import { landingLimits, modeOf } from './difficulty.js';

// Browser flight model. Geometry and full-reheat static rating are public reference points;
// element polars, inertia, engine lapse, fuel flow and control gains are estimates, not OEM data.
const RAD=Math.PI/180, KT=1.943844492, Y=new Vector3(0,1,0), Z=new Vector3(0,0,1);
export const HORNET={S:37.16,B:12.32,C:3.45,LENGTH:17.07,EMPTY:10886,FUEL_MAX:4926,DRY:48900,REHEAT:78730,CG_H:1.78,DETENT:.8};
export const HORNET_FLAP=[0,20,35];
export const HORNET_GEAR=[
  {p:new Vector3(3.26,-1.85,0),k:215000,c:22000,steer:true},
  {p:new Vector3(-1.31,-1.85,-1.49),k:410000,c:41000},
  {p:new Vector3(-1.31,-1.85,1.49),k:410000,c:41000},
];
// Clean wingtip samples measured on the drawn skin in flight-model axes.
// These are impact probes only; BET and the suspension retain their own data.
export const HORNET_HARD=[new Vector3(8.65,-.33,0),new Vector3(0,-.75,0),new Vector3(-7.7,-.38,0),new Vector3(-3.657,.290,5.715),new Vector3(-3.628,.243,-5.715)];
const HORNET_HARD_NAMES=['nose','belly','tail','right wingtip','left wingtip'];
const rise=(x,v,t)=>x+(v-x)*(1-Math.exp(-t));
const walk=(x,v,d)=>x+clamp(v-x,-d,d);
// Keep useful steering at taxi pace without carrying it into the takeoff roll.
// Simulation schedule, not a reproduction of the aircraft's steering computer.
export function hornetSteeringAngle(pedal,speed){
  return clamp(pedal,-1,1)*(.035+.405/(1+(Math.max(0,speed)/8)**2));
}
const MIL=HORNET.DETENT, ELEV=.34, AIL=.29, RUD=.33;
const ON_SPEED=8.1*RAD, THRUST_Y=-.10;
// Earthwing manual flap mode: leading-edge travel follows the selected flap setting only.
const slatAngle=flaps=>clamp(flaps*.55,0,25);

export function hornetApproachCas(fuel,intercept=false){
  return (intercept?155:148)*Math.sqrt((HORNET.EMPTY+fuel)/(HORNET.EMPTY+2800));
}

// Approximate Hornet-like response, not a reproduction of the aircraft's software.
// Mode limits are sim tuning; landing keeps its own lower maneuvering authority.
const HANDLING={
  easy:{positive:6,negative:-1.5,roll:105},
  medium:{positive:7,negative:-2.5,roll:130},
  realistic:{positive:7.5,negative:-3,roll:155},
};
export function hornetThrust(dry,ab,atm,mach){
  // Static rating, density lapse and an estimated inlet/ram-loss curve.
  // Keep transonic acceleration, but don't increase net thrust indefinitely with Mach.
  const pressure=(atm.rho/1.225)**.67;
  const speedFactor=(1+.22*Math.min(mach,1.1)**1.7)/(1+1.12*Math.max(0,mach-1.06)**2);
  return ((.045+.955*dry**2.15)*HORNET.DRY+ab*(HORNET.REHEAT-HORNET.DRY))*pressure*speedFactor;
}
// Gameplay damage envelope, not a real aircraft structural rating.
export const hornetOverstress = nz => nz > 8.5 || nz < -3.5;
export function hornetWarnings(fdm,{casKt,agl}){
  const {out,onGround,vel,pos,gearDown,gearPos,unlimitedFuel,fuel}=fdm;
  const descending=vel.y< -1.27;
  return {stall:!onGround&&out.V>24&&(out.alpha>.36||out.stall>.47),pullUp:!onGround&&agl<450&&vel.y< -8&&agl/-vel.y<7,
    gearUnsafe:!onGround&&!gearDown&&casKt<175&&pos.y<2286&&descending,
    checkGear:!onGround&&agl<45.72&&out.V*KT<200&&vel.y<0&&gearPos<.995,
    overspeed:casKt>650||out.M>1.8||gearPos>.02&&casKt>250,
    overG:out.nz>7.5||out.nz< -3,lowFuel:!unlimitedFuel&&fuel<510};
}
export class HornetModel extends FlightModel {
  constructor(){
    super();this.type='f18c';this.bet=createBetModel('f18c');this.fuel=HORNET.FUEL_MAX;this.mode='medium';
    this.flaps=0;this.flapCmd=0;this.slats=0;this.spoilers=0;this.speedbrake=false;this.fold=false;
    this.v={};for(const k of ['air','body','force','moment','wp','rate','r','p','pvel','fwd','right','gforce','cross','axis'])this.v[k]=new Vector3();
    this.inv=new Quaternion();this.dq=new Quaternion();this.betCtrl={ctrlScale:1};this.betIn={ctrl:this.betCtrl,updateState:true};
  }
  get mass(){return HORNET.EMPTY+this.fuel;}
  massProps(){return {m:this.mass,cgx:0,Ix:30500+2*this.fuel,Iy:171000+4*this.fuel,Iz:145000+4*this.fuel};}
  scheduleCG(){}
  setMode(m){this.mode=modeOf(m);this.land=landingLimits(this.type,this.mode);}
  setFlaps(n){this.flapCmd=clamp(Math.round(n),0,2);}
  setGear(d){if(!d&&this.onGround)return false;this.gearDown=!!d;return true;}
  weightOnWheels(){return this.onGround;}
  setEngines(th){
    this.throttle=clamp(th,0,1);
    for(const e of this.engines){
      const live=e.fuelOn&&(this.fuel>0||this.unlimitedFuel);
      e.spoolUp=+live;e.dry=live?clamp(th/MIL,0,1):0;e.ab=live?clamp((th-MIL)/(1-MIL),0,1):0;
      e.abLit=e.ab>.02;e.lit=live;e.n1=live?58+42*e.dry:0;e.n2=live?61+39*e.dry:0;e.rpm=e.n1;
    }
  }
  setEngineRunning(on,sel=0){this.engines.forEach((e,i)=>{if(!sel||i+1===sel)e.fuelOn=!!on;});}
  reset(pos,hdg,speed,ground,gamma=0,config={}){
    this.fuel=Number.isFinite(this.fuel)?clamp(this.fuel,0,HORNET.FUEL_MAX):HORNET.FUEL_MAX;
    const cas=airData({V:speed,M:speed/isa(pos.y).a,rho:isa(pos.y).rho,T:isa(pos.y).T}).cas;
    const gear=ground||(config.gearDown??cas<95);
    this.setFlaps(config.flapNotch??(ground?1:gear?2:0));this.flaps=HORNET_FLAP[this.flapCmd];this.slats=this.flaps*.55;
    this.speedbrake=false;this.spoilers=0;this.fold=false;this.hook=false;
    super.reset(pos,hdg,speed,ground,gamma,{...config,gearDown:gear});
    if(ground&&config.cold){this.setEngineRunning(false);this.setEngines(0);}
    this.wheel=HORNET_GEAR.map(leg=>ground?speed/(leg.steer?.35:.49):0);
    if(ground)this.trim=.04;
    this.trimDatum=this.trim;this.surf.de=this.trim;this.pitchBias=0;
    this.airBlend=ground?0:1;
    this.departure=ground;
    this.approachBlend=!ground&&gear?1:0;
    this.approachAlpha=ground||!gear?ON_SPEED:clamp(this.out.alpha,4*RAD,12*RAD);
    this.nzSensed=1;this.nzDemand=1;this.maxNz=1;
    this.out.flaps=this.flaps;this.out.nz=1;
  }
  trimLevel(gamma=0){
    const V=this.vel.length(),atm=isa(this.pos.y),g=gamma*RAD,M=V/atm.a;
    const t=this.bet.solveTrim({V,gammaRad:g,mass:this.mass,grav:gravityAt(this.pos.y),atm,cgDx:0,flaps:this.flaps*RAD,
      slatSchedule:()=>slatAngle(this.flaps)*RAD,gearPos:this.gearPos,thrustLineY:THRUST_Y,deMin:-.30,deMax:.30});
    const a=clamp(t.alpha,-.2,.35);this.quat.multiply(this.dq.setFromAxisAngle(Z,a+g));
    this.vel.set(Math.cos(a),-Math.sin(a),0).applyQuaternion(this.quat).multiplyScalar(V);
    this.trim=clamp(t.de/ELEV,-.95,.95);this.out.alpha=a;this.slats=slatAngle(this.flaps);
    let lo=0,hi=1;for(let i=0;i<22;i++){const n=(lo+hi)*.5;if(2*hornetThrust(clamp(n/MIL,0,1),clamp((n-MIL)/(1-MIL),0,1),atm,V/atm.a)<t.T)lo=n;else hi=n;}
    this.setEngines((lo+hi)*.5);
  }
  step(dt,groundAt,wind){
    if(this.crashed)return;
    const v=this.v,p=this.pos,q=this.quat,w=this.w,m=this.mass,at=isa(p.y),g=gravityAt(p.y);
    const vb=v.body.copy(this.vel).sub(wind).applyQuaternion(this.inv.copy(q).invert()),V=vb.length(),M=V/at.a;
    const qbar=.5*at.rho*V*V,alpha=V>1?Math.atan2(-vb.y,vb.x):0,beta=V>1?Math.asin(clamp(vb.z/V,-1,1)):0;
    const data=airData({V,M,rho:at.rho,T:at.T});
    this.gearPos=walk(this.gearPos,+this.gearDown,dt/5.6);
    this.flaps=walk(this.flaps,HORNET_FLAP[this.flapCmd],dt*12);
    this.slats=walk(this.slats,slatAngle(this.flaps),dt*18);
    this.spoilers=walk(this.spoilers,+this.speedbrake,dt*1.2);

    // Clean flight: the stick requests normal acceleration, not a fixed tail angle.
    // In landing configuration, use a trimmed AoA reference instead. On wheels,
    // retain direct, damped rotation authority and blend out of it after liftoff.
    const handling=HANDLING[this.mode], stick=clamp(this.ctrl.de,-1,1);
    this.airBlend=walk(this.airBlend,this.onGround?0:1,dt*(this.onGround?3:1.2));
    if(this.gearPos<.10)this.departure=false;
    const landing=this.departure?0:clamp((this.gearPos-.15)/.85,0,1)*(.72+this.flaps/35*.28);
    if(landing<.15||this.airBlend<.25)this.approachAlpha=clamp(alpha,6*RAD,10*RAD);
    this.approachBlend=rise(this.approachBlend,landing,dt*2);
    const pa=this.approachBlend, trimDelta=this.trim-this.trimDatum;
    const sinPath=V>1?clamp((this.vel.y-wind.y)/V,-1,1):0;
    const neutralLoad=Math.sqrt(1-sinPath*sinPath);
    const nzTarget=clamp(neutralLoad+trimDelta*1.2+stick*(stick>=0?handling.positive-1:1-handling.negative),handling.negative,handling.positive);
    const alphaTarget=clamp(this.approachAlpha+(trimDelta*13+stick*11)*RAD,-3*RAD,19*RAD);
    this.nzDemand=rise(this.nzDemand,nzTarget,dt*6);
    const errG=this.nzDemand-this.nzSensed;
    const errAlpha=(alphaTarget-alpha)*13;
    const maxAlpha=(27-8*pa)*RAD, minAlpha=(-14+8*pa)*RAD;
    const predictedAlpha=alpha+w.z*.19;
    const err=clamp(errG*(1-pa)+errAlpha*pa,(minAlpha-predictedAlpha)*14,(maxAlpha-predictedAlpha)*14);
    const scale=clamp((19000/Math.max(4800,qbar))**.35,.57,1.5);
    const base=this.trimDatum+this.pitchBias;
    const airCmd=base+.106*scale*err-.76*w.z;
    if(this.airBlend>.85&&qbar>1800){
      const di=clamp(err,-2,2)*.19*scale;
      if(Math.abs(airCmd)<1||Math.sign(di)!==Math.sign(airCmd))this.pitchBias=clamp(this.pitchBias+di*dt,-.82,.82);
    }else if(this.onGround)this.pitchBias=rise(this.pitchBias,0,dt*3);
    // A full keyboard pull must not pitch the tail into the runway before the
    // wing can carry the jet. Keep the rotation limit through the initial lift.
    const ground=groundAt(p.x,p.z);
    const pitch=Math.asin(clamp(2*(q.w*q.z+q.x*q.y),-1,1));
    const rotate=stick*.94*(stick>0?clamp((data.cas*KT-95)/43,0,1):1);
    const rotationCap=clamp(.18+(10.5*RAD-pitch-Math.max(0,w.z)*.18)*7,-.3,1);
    const groundCmd=this.trim+Math.min(rotate,rotationCap)-w.z*1.28;
    const blend=this.departure?this.airBlend*clamp((p.y-ground-2)/15,0,1):this.airBlend;
    const de=clamp(groundCmd*(1-blend)+airCmd*blend,-1,1);
    const rollRate=handling.roll*RAD*clamp((qbar/12500)**.38,.33,1)*(1-pa*.40)
      *(1-.62*clamp((Math.abs(alpha)-.18)/.28,0,1));
    const da=clamp((this.ctrl.da*rollRate-w.x)*.68*scale,-1,1);
    const dr=clamp(this.ctrl.dr*.68*scale+(this.onGround?0:this.airBlend)*(w.y*.55+beta*.72),-1,1);
    this.surf.de=rise(this.surf.de,de,dt*11);this.surf.da=rise(this.surf.da,da,dt*12);this.surf.dr=rise(this.surf.dr,dr,dt*10);
    Object.assign(this.betCtrl,{de:this.surf.de*ELEV,da:this.surf.da*AIL,dr:this.surf.dr*RUD,flaps:this.flaps*RAD,slats:this.slats*RAD,gearPos:this.gearPos});
    Object.assign(this.betIn,{vb,w,quat:q,agl:Math.max(.3,p.y-ground),cgDx:0,atm:at,dt,skipTelemetry:!this.betTelemetry});
    const aero=this.bet.evaluate(this.betIn), f=v.force.set(aero.fx,aero.fy,aero.fz),mom=v.moment.set(aero.mx,aero.my,aero.mz);
    if(V>1)f.addScaledVector(v.air.copy(vb).divideScalar(V),-qbar*HORNET.S*(.072*this.spoilers+.28*Number(this.fold)));
    let thrust=0,ff=0;
    for(const [i,e] of this.engines.entries()){
      const th=clamp(this.throttle+(this.leverTrim?.[i]||0),0,1),live=e.fuelOn&&(this.fuel>0||this.unlimitedFuel);
      // Simplified independent start/coast-down for the cold runway preset.
      // Hot starts have spoolUp=1 and keep the existing power curves.
      e.spoolUp=rise(e.spoolUp??0,+live,dt*(live?.72:.70));
      const ready=e.spoolUp>.95, lit=live&&e.spoolUp>.40;
      e.dry=rise(e.dry,live&&ready?clamp(th/MIL,0,1):0,dt*(live?1.3:.65));
      e.ab=rise(e.ab,live&&ready&&e.dry>.88?clamp((th-MIL)/(1-MIL),0,1):0,dt*2.6);
      e.abLit=live&&e.ab>.025;e.lit=lit;e.n1=(58+42*e.dry)*e.spoolUp;e.n2=(61+39*e.dry)*e.spoolUp;e.rpm=e.n1;
      e.thrust=lit?hornetThrust(e.dry,e.ab,at,M)*Math.min(1,e.spoolUp/.98):0;
      e.ff=lit?.065+e.thrust*(.000023+.000024*e.ab):0;
      thrust+=e.thrust;ff+=e.ff;mom.y+=(i===0?-1:1)*.68*e.thrust;
    }
    if(!this.unlimitedFuel)this.fuel=Math.max(0,this.fuel-ff*dt);
    f.x+=thrust;mom.z-=THRUST_Y*thrust;
    const nz=f.y/(m*g);this.nzSensed=rise(this.nzSensed,nz,dt*32);this.maxNz=Math.max(this.maxNz,nz);f.applyQuaternion(q);f.y-=m*g;
    const wp=v.wp.copy(w).applyQuaternion(q), fw=v.fwd.set(1,0,0).applyQuaternion(q),vel=this.vel;
    const wasGround=this.onGround;this.onGround=false;
    for(const [i,leg] of HORNET_GEAR.entries()){
      const wasContact=this.contacts[i]>0;
      this.contacts[i]=0;
      if(this.gearPos<.94||this.gearBroken?.[i]){this.wheel[i]*=Math.max(0,1-(this.gearPos<.94?3:.3)*dt);continue;}
      const r=v.r.copy(leg.p).applyQuaternion(q),pt=v.p.copy(p).add(r);
      const depth=groundAt(pt.x,pt.z)-pt.y;
      if(depth<=0){this.wheel[i]*=Math.max(0,1-(!this.gearDown?3:.3)*dt);continue;}
      const pv=v.pvel.crossVectors(wp,r).add(vel);
      if(!wasContact&&pv.y<-.3)this.events.push({type:'touch',vs:-pv.y,wheel:i});
      if(!wasGround&&-pv.y>this.land.sinkMax){if(!this.crashOff){this.crash('Hard landing','hard-landing',{legIndex:i});if(this.crashed)return;if(this.gearBroken?.[i])continue;}else this.absorb(depth*.4);}
      const n=clamp(leg.k*depth-leg.c*pv.y,0,m*g*3.5);this.contacts[i]=n;this.onGround||=n>50;
      const forward=v.axis.set(fw.x,0,fw.z).normalize();
      if(leg.steer)forward.applyAxisAngle(Y,-hornetSteeringAngle(this.ctrl.dr,vel.length()));
      const right=v.right.crossVectors(forward,Y),u=pv.dot(forward),side=pv.dot(right);
      const friction=(1-.38*this.surfaceWetness)*n, brake=this.parkingBrake?.93:leg.steer?0:.72*this.brakes;
      const gf=v.gforce.set(0,n,0).addScaledVector(forward,-(brake+.016)*friction*Math.tanh(u*.65)).addScaledVector(right,-.63*friction*Math.tanh(side*.6));
      f.add(gf);mom.add(v.cross.crossVectors(r,gf).applyQuaternion(this.inv));this.wheel[i]=u/(leg.steer?.35:.49);
    }
    const mp=this.massProps();
    mom.x-=(mp.Iz-mp.Iy)*w.y*w.z;mom.y-=(mp.Ix-mp.Iz)*w.x*w.z;mom.z-=(mp.Iy-mp.Ix)*w.x*w.y;
    w.x+=mom.x/mp.Ix*dt;w.y+=mom.y/mp.Iy*dt;w.z+=mom.z/mp.Iz*dt;
    const wm=w.length();if(wm>1e-6)q.multiply(this.dq.setFromAxisAngle(v.rate.copy(w).divideScalar(wm),Math.min(.2,wm*dt))).normalize();
    vel.addScaledVector(f,dt/m);p.addScaledVector(vel,dt);
    for(let hi=0;hi<HORNET_HARD.length;hi++){const hard=HORNET_HARD[hi],hname=HORNET_HARD_NAMES[hi],pt=v.p.copy(hard).applyQuaternion(q).add(p),gy=groundAt(pt.x,pt.z),d=gy-pt.y;if(d>.03){if(this.damageState?.shouldDeferHardpoint(this,hname,pt.y,gy))continue;if(!this.crashOff){this.crash(this.gearPos<.94?'Gear-up touchdown':`${hname} struck terrain`,'impact');if(this.crashed)return;}else{this.absorb(d+.025);break;}}}
    this.spool=this.engines.reduce((s,e)=>s+e.dry,0)*.5;
    Object.assign(this.out,{V,M,T:at.T,rho:at.rho,a:at.a,qbar,alpha,beta,nz:this.onGround?Math.max(1,nz):nz,eas:data.eas,cas:data.cas,ias:data.cas,iasReference:'CAS',thrust,ff,stall:aero.stall,CL:aero.CL,CD:aero.CD,
      buffet:clamp((alpha-.25)*5,0,1),flaps:this.flaps,drag:qbar*HORNET.S*aero.CD,cg:0,staticMargin:.12,pitchPower:qbar*HORNET.S*HORNET.C/mp.Iz*.75,rollPower:qbar*HORNET.S*HORNET.B/mp.Ix*.07,yawPower:qbar*HORNET.S*HORNET.B/mp.Iy*.06});
  }
}
