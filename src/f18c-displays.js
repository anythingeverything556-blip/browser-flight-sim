import * as T from 'three';
import { attitude } from './autopilot.js';

// Simulator pages drawn on the three original display polygons. No mock
// numbers or native add-on avionics: each changing value comes from flight state.
const S=512, green='#8ef6b0', slate='#4d7069', amber='#ffd17a';
const KT=1.943844492, LB=2.20462262, RAD=Math.PI/180;
export const HORNET_DDI_BUTTONS=Object.freeze({1:'ADI',2:'HSI',11:'CHECKLIST',12:'ENGINE',15:'FCS',18:'MENU',19:'FPAS',20:'FUEL'});
export const HORNET_DDI_NAMES=Object.freeze({MENU:'Support menu',ADI:'Attitude',HSI:'Navigation',CHECKLIST:'Checklist',ENGINE:'Engine',FCS:'Flight controls',FPAS:'Fuel planning',FUEL:'Fuel and airframe'});
export const HORNET_DDI_POSITIONS=Object.freeze(['Left','Right','Center']);
const initial=['ADI','HSI','ENGINE'];
export const HORNET_BINGO_DEFAULT=2000;
export function hornetFuelPlan(fuelKg,flowKgSec,groundSpeedMs,bingoLb,unlimited=false){
  const totalLb=Math.max(0,fuelKg)*LB, flowLbHr=Math.max(0,flowKgSec)*LB*3600;
  const usableLb=Math.max(0,totalLb-bingoLb);
  const hours=!unlimited&&flowLbHr>1?usableLb/flowLbHr:null;
  const rangeNm=hours!==null&&groundSpeedMs*KT>=20?hours*groundSpeedMs*KT:null;
  return {totalLb,flowLbHr,usableLb,hours,rangeNm,bingo:!unlimited&&totalLb<bingoLb};
}
const integer=(x,width=0)=>Number.isFinite(x)?Math.round(x).toString().padStart(width,'0'):'---';
const decimal=(x,places=1)=>Number.isFinite(x)?x.toFixed(places):'---';
function text(g,s,x,y,n=25,align='left'){
  g.font=`500 ${n}px ui-monospace, monospace`;g.textAlign=align;g.fillText(s,x,y);
}
function line(g,...points){
  g.beginPath();g.moveTo(points[0],points[1]);
  for(let i=2;i<points.length;i+=2)g.lineTo(points[i],points[i+1]);g.stroke();
}
function header(g,left,right){
  text(g,left,38,59,24);text(g,right,474,59,21,'right');line(g,38,76,474,76);
}
function datum(g,label,val,x,y){
  g.fillStyle='#6caa84';text(g,label,x,y,18);g.fillStyle=green;text(g,val,x,y+39,32);
}
function flight(g,f,a){
  header(g,'ATT / NAV',`${integer(a.heading,3)}°`);
  const pitch=a.pitch*180/Math.PI;
  g.save();g.beginPath();g.roundRect(100,107,312,287,13);g.clip();
  g.translate(256,254);g.rotate(-a.bank);g.translate(0,pitch*5.2);
  // Vibrant MSFS-style Synthetic Vision attitude sphere (cerulean sky + contoured terrain)
  const skyGrad=g.createLinearGradient(0,-260,0,0);
  skyGrad.addColorStop(0,'#0858b8');skyGrad.addColorStop(1,'#38a6f0');
  g.fillStyle=skyGrad;g.fillRect(-1000,-1000,2000,1000);
  const gndGrad=g.createLinearGradient(0,0,0,260);
  gndGrad.addColorStop(0,'#8ea438');gndGrad.addColorStop(0.42,'#4e6a26');gndGrad.addColorStop(1,'#243218');
  g.fillStyle=gndGrad;g.fillRect(-1000,0,2000,1000);
  g.fillStyle='rgba(205,190,72,0.34)';
  g.beginPath();g.moveTo(-240,0);g.lineTo(-95,-14);g.lineTo(18,-4);g.lineTo(140,-20);g.lineTo(240,0);g.fill();
  g.strokeStyle='rgba(255,255,255,0.28)';g.lineWidth=1.5;
  for(let r=1;r<=5;r++){const ry=r*r*9;line(g,-420,ry,420,ry);}
  g.lineWidth=2.5;g.fillStyle='#e8fff4';g.strokeStyle='#ffffff';line(g,-420,0,420,0);
  for(let i=-80;i<=80;i+=5){
    if(!i)continue;
    const y=-i*5.2,w=i%10?18:42;
    line(g,-w,y,w,y);
    if(i%10===0){text(g,Math.abs(i).toString(),-w-10,y+6,18,'right');text(g,Math.abs(i).toString(),w+10,y+6,18);}
  }
  g.restore();
  g.strokeStyle='#48c4ff';g.lineWidth=2;g.strokeRect(100,107,312,287);
  g.strokeStyle='#ffe24a';g.lineWidth=3;
  line(g,193,254,225,254,236,270);line(g,276,270,287,254,319,254);
  g.beginPath();g.arc(256,254,6,0,6.29);g.stroke();
  g.lineWidth=2;
  g.fillStyle=green;
  datum(g,'AIRSPEED',`${integer(f.out.cas*1.94384)} KT`,39,433);
  datum(g,'ALTITUDE',`${integer(f.pos.y*3.28084)} FT`,265,433);
}
function engine(g,f){
  header(g,'ENGINE',f.engines.some(e=>e.abLit)?'REHEAT':'MONITOR');
  for(let i=0;i<2;i++){
    const e=f.engines[i],x=42+i*232,c=x+97;
    g.fillStyle=green;text(g,i?'R ENG':'L ENG',c,126,22,'center');
    const start=Math.PI*.75, sweep=Math.PI*1.5, turn=Math.min(1,Math.max(0,e.n2/105||0));
    g.lineWidth=5;g.strokeStyle='#35514b';g.beginPath();g.arc(c,223,71,start,start+sweep);g.stroke();
    g.strokeStyle=e.abLit?'#e9c481':green;
    g.beginPath();g.arc(c,223,71,start,start+turn*sweep);g.stroke();
    // Gauge arc and real percentage are deliberately readable separately.
    text(g,`${integer(e.n2)}%`,c,233,32,'center');text(g,'N2',c,270,19,'center');g.lineWidth=2;
    datum(g,'FUEL FLOW',`${integer((e.ff||0)*7936.64)}`,x,340);
    text(g,'LB/HR',x,404,17);text(g,e.fuelOn&&e.spoolUp<.95?'START':e.lit?(e.abLit?'A/B LIT':'RUN'):'OFF',x,453,25);
  }
}
function rows(g,entries,{top=132,step=51}={}){
  for(const [i,[label,value,flag]] of entries.entries()){
    const y=top+i*step;g.strokeStyle='#29413d';line(g,42,y+13,470,y+13);
    g.fillStyle='#74a892';text(g,label,42,y,20);g.fillStyle=flag?amber:green;text(g,value,470,y,25,'right');
  }
}
const gear=f=>f.gearPos>.99?'DOWN':f.gearPos<.01?'UP':'TRANSIT';
const pct=x=>`${x>0?'+':''}${integer(x*100)}`;
function systems(g,f,a,{plan,bingoLb,warn}){
  header(g,'FUEL',warn?.lowFuel?'FUEL LO':plan.bingo?'BINGO':'AIRFRAME');
  datum(g,'FUEL REMAINING',f.unlimitedFuel?'UNLIMITED':`${integer(plan.totalLb)} LB`,42,126);
  const frac=Math.min(1,Math.max(0,f.fuel/4926));
  g.strokeStyle=slate;g.strokeRect(42,182,428,12);g.fillRect(42,182,428*frac,12);
  rows(g,[['BINGO SET',`${bingoLb} LB`,plan.bingo],['GEAR',gear(f)],['FLAPS',`${integer(f.flaps)}°`],
    ['SPEED BRK',f.spoilers>.04?'EXT':'IN'],['HOOK',f.hook?'DOWN':'UP']],{top:239,step:48});
}
function fuelPlanning(g,f,a,{plan,bingoLb}){
  header(g,'FPAS',plan.bingo?'BINGO':'ESTIMATE');
  rows(g,[['ON BOARD',f.unlimitedFuel?'UNLIMITED':`${integer(plan.totalLb)} LB`],['TOTAL FLOW',`${integer(plan.flowLbHr)} LB/H`],
    ['BINGO SET',`${bingoLb} LB`,plan.bingo],['TIME TO BINGO',plan.hours===null?'---':`${integer(plan.hours*60)} MIN`],
    ['DIST TO BINGO',plan.rangeNm===null?'---':`${integer(plan.rangeNm)} NM`]],{step:57});
  g.fillStyle=slate;text(g,'AT PRESENT FLOW AND GROUND SPEED',256,427,16,'center');
}
function controls(g,f){
  header(g,'FCS','SURFACES');
  rows(g,[['STABILATOR',`${pct(f.surf.de)} %`],['ROLL COMMAND',`${pct(f.surf.da)} %`],['RUDDER',`${pct(f.surf.dr)} %`],
    ['LE / TE FLAP',`${integer(f.slats)}° / ${integer(f.flaps)}°`],['SPEED BRK',`${integer((f.spoilers||0)*100)} %`],
    ['GEAR',gear(f)],['LOAD',`${decimal(f.out.nz,2)} G`]],{top:120,step:49});
}
function checklist(g,f){
  header(g,'CHKLST',f.onGround?'DEPARTURE':'ARRIVAL');
  const set=f.onGround?[
    ['ENGINES',f.engines.every(e=>e.lit&&e.n2>55)?'2 RUN':'CHECK'],['WINGS',f.fold?'FOLDED':'SPREAD'],
    ['FLAPS',f.flapCmd===1?'HALF':'CHECK'],['TRIM',`${pct(f.trim)} %`],['HOOK',f.hook?'DOWN':'UP'],['PARK BRAKE',f.parkingBrake?'SET':'OFF']
  ]:[['WHEELS',gear(f)],['FLAPS',f.flapCmd===2?'FULL':'CHECK'],['HOOK',f.hook?'DOWN':'UP'],
    ['SPD BRK',f.spoilers>.04?'EXT':'IN'],['A/C WT',`${integer(f.mass*LB)} LB`],['MAX NZ',`${decimal(f.maxNz,2)} G`]];
  rows(g,set.map(([k,v])=>[k,v,v==='CHECK'||v==='FOLDED']),{top:121,step:53});
  g.fillStyle=slate;text(g,'SIM STATUS · NOT A FLIGHT PROCEDURE',256,447,16,'center');
}
function navigation(g,f,a,{nav,ils}){
  const approach=ils&&nav?.ilsValid;
  header(g,'HSI',`${integer(a.heading,3)}° T`);
  const cx=256,cy=261,r=142;
  // Glowing cobalt-blue moving-map / HSI compass rose backdrop
  const mapGrad=g.createRadialGradient(cx,cy,18,cx,cy,r+6);
  mapGrad.addColorStop(0,'#1248f0');mapGrad.addColorStop(1,'#041c86');
  g.fillStyle=mapGrad;g.beginPath();g.arc(cx,cy,r+4,0,2*Math.PI);g.fill();
  g.save();g.beginPath();g.arc(cx,cy,r,0,2*Math.PI);g.clip();
  g.translate(cx,cy);g.rotate(-a.heading*RAD);
  g.fillStyle='#040812';
  g.beginPath();g.moveTo(-48,96);g.lineTo(-56,18);g.lineTo(-22,-68);g.lineTo(24,-84);g.lineTo(54,-22);g.lineTo(36,88);g.fill();
  g.restore();
  g.strokeStyle='#7cc8ff';g.lineWidth=2.5;g.beginPath();g.arc(cx,cy,r,0,2*Math.PI);g.stroke();
  for(let h=0;h<360;h+=10){
    const angle=(h-a.heading)*RAD,x=Math.sin(angle),y=-Math.cos(angle),big=h%30===0;
    g.strokeStyle=big?'#ffffff':'#82c4ff';line(g,cx+x*r,cy+y*r,cx+x*(r-(big?13:6)),cy+y*(r-(big?13:6)));
    if(big){g.fillStyle='#ffffff';text(g,({0:'N',90:'E',180:'S',270:'W'})[h]||String(h/10),cx+x*(r-27),cy+y*(r-27)+6,17,'center');}
  }
  g.strokeStyle=green;line(g,cx-8,111,cx,120,cx+8,111);
  line(g,237,263,275,263);line(g,256,246,256,274);
  if(nav?.valid){
    const angle=(nav.brgDeg-a.heading)*RAD;
    g.save();g.translate(cx,cy);g.rotate(angle);g.strokeStyle='#b9ffd0';g.setLineDash([8,7]);line(g,0,-24,0,-100);g.setLineDash([]);line(g,-9,-88,0,-100,9,-88);g.restore();
    if(approach){
      const course=nav.ilsCourse??nav.course;
      g.save();g.translate(cx,cy);g.rotate((course-a.heading)*RAD);
      g.strokeStyle=green;line(g,0,-118,0,-42);line(g,-7,-107,0,-118,7,-107);line(g,0,42,0,113);
      g.strokeStyle=slate;for(const dx of [-54,-27,27,54]){g.beginPath();g.arc(dx,0,2.6,0,Math.PI*2);g.stroke();}
      const x=Math.max(-58,Math.min(58,nav.locDev/2.5*54));g.strokeStyle=green;line(g,x,-35,x,35);g.restore();
      g.strokeStyle=slate;line(g,452,195,452,327);
      for(const y of [195,228,261,294,327])line(g,447,y,456,y);
      const y=261+Math.max(-66,Math.min(66,nav.gsDev/.7*66));
      g.strokeStyle=green;line(g,443,y,437,y-6,429,y,437,y+6,443,y);
      g.fillStyle=green;text(g,`CRS ${integer(course,3)}° T`,45,99,17);text(g,`SIM ILS ${nav.ilsIdent||''}`.trim(),467,99,17,'right');
    }
    g.fillStyle=green;text(g,String(nav.ident).slice(0,18),43,442,23);text(g,`${integer(nav.brgDeg,3)}° / ${decimal(nav.distNm)} NM`,470,442,22,'right');
  }else{g.fillStyle=slate;text(g,'NO ACTIVE FIX',256,442,22,'center');}
}
function menu(g){
  header(g,'SUPPORT','PAGE SELECT');
  // Labels follow the actual source button order: left keys count upward,
  // right keys count downward, and the bottom keys count right-to-left.
  g.strokeStyle=slate;g.strokeRect(30,104,452,338);
  g.fillStyle=green;
  text(g,'HSI',45,334,25);text(g,'ADI',45,403,25);
  text(g,'CHKLST',467,134,24,'right');text(g,'ENG',467,203,25,'right');text(g,'FCS',467,403,25,'right');
  text(g,'FUEL',94,486,22,'center');text(g,'FPAS',177,486,22,'center');
  g.fillStyle=slate;text(g,'SELECT A BEZEL KEY',256,273,21,'center');
}
const drawPage={MENU:menu,ADI:flight,ENGINE:engine,HSI:navigation,FCS:controls,CHECKLIST:checklist,FPAS:fuelPlanning,FUEL:systems};

export class HornetDisplays {
  constructor(root){
    this.clock=Infinity;this.nextDisplay=0;this.pages=[];this.selection=[...initial];this.bingoLb=HORNET_BINGO_DEFAULT;
    for(const [index,name] of HORNET_DDI_POSITIONS.entries()){
      const screen=root.getObjectByName(`MFD_${name}`);if(!screen?.isMesh)continue;
      const canvas=document.createElement('canvas');canvas.width=canvas.height=S;
      const ctx=canvas.getContext('2d'),tex=new T.CanvasTexture(canvas);
      // These instrument canvases are repainted in flight. Don't rebuild a
      // full mip chain for every display on every update.
      tex.flipY=false;tex.colorSpace=T.NoColorSpace;tex.generateMipmaps=false;tex.minFilter=T.LinearFilter;
      // Flatten the stock atlas UVs onto their four cockpit corners.
      const pos=screen.geometry.attributes.position,uv=screen.geometry.attributes.uv;
      screen.geometry.computeBoundingBox();
      const b=screen.geometry.boundingBox;
      for(let i=0;i<pos.count;i++)uv.setXY(i,(b.max.x-pos.getX(i))/(b.max.x-b.min.x),(b.max.y-pos.getY(i))/(b.max.y-b.min.y));
      uv.needsUpdate=true;
      // Flat emissive phosphor under a drawn glass tint. Applying the close
      // floodlight's PBR specular directly to this polygon blanks the text.
      const material=new T.MeshBasicMaterial({name:`Hornet ${name} display glass`,map:tex,side:screen.material.side,toneMapped:false});
      const glare=ctx.createLinearGradient(0,0,410,512);
      glare.addColorStop(0,'rgba(189,228,228,.13)');glare.addColorStop(.4,'rgba(189,228,228,.027)');glare.addColorStop(1,'rgba(5,12,10,0)');
      screen.material=material;screen.castShadow=false;this.pages.push({name,index,ctx,tex,material,glare});
    }
  }
  select(index,page){
    if(!Number.isInteger(index)||index<0||index>=this.selection.length||!Object.hasOwn(drawPage,page))return false;
    this.selection[index]=page;this.clock=Infinity;return true;
  }
  press(index,key){
    const page=HORNET_DDI_BUTTONS[key];
    return Boolean(page&&(page==='MENU'||this.selection[index]==='MENU')&&this.select(index,page));
  }
  setBingo(value){
    if(!Number.isFinite(value))return false;
    this.bingoLb=Math.min(10000,Math.max(0,Math.round(value/100)*100));this.clock=Infinity;return true;
  }
  update(f,dt,setting,night,visible,feed={}){
    this.clock+=dt;
    if(!visible&&Number.isFinite(this.clock))return; // populate once, then update in cockpit view only
    for(const {material} of this.pages)material.color.setScalar(.24+setting*(1.45-.45*night));
    if(!this.pages.length||this.clock<.035)return;
    const refreshAll=!Number.isFinite(this.clock);
    const active=this.nextDisplay++%this.pages.length;
    this.clock=0;const a=attitude(f.quat);
    const plan=hornetFuelPlan(f.fuel,f.engines.reduce((sum,e)=>sum+(e.ff||0),0),Math.hypot(f.vel.x,f.vel.z),this.bingoLb,f.unlimitedFuel);
    const data={nav:feed?.nav,ils:feed?.ils,warn:feed,plan,bingoLb:this.bingoLb};
    for(const [slot,{ctx:g,tex,index,glare}] of this.pages.entries()){
      if(!refreshAll&&slot!==active)continue;
      g.fillStyle='#050c0b';g.fillRect(0,0,S,S);
      g.fillStyle=green;g.strokeStyle=green;g.lineWidth=2;g.lineJoin='round';
      const page=this.selection[index];g.save();drawPage[page](g,f,a,data);g.restore();
      if(page!=='MENU'){g.fillStyle='#81b89c';text(g,'MENU · 18',256,491,16,'center');}
      g.fillStyle=glare;g.fillRect(0,0,S,S);tex.needsUpdate=true;
    }
  }
}
