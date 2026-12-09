import { CanvasTexture, LinearFilter, MeshBasicMaterial, NoColorSpace, Vector3 } from 'three';

const RAD=Math.PI/180, KT=1.943844492, FT=3.2808399;
const clamp=(n,lo,hi)=>Math.min(hi,Math.max(lo,n));
const wrap=n=>((n%360)+360)%360;
const hdg=n=>String(Math.round(wrap(n))%360||360).padStart(3,'0');
const rounded=n=>String(Math.round(n));
export const HORN_RADAR_MAX_FT=5000;
export const HORNET_UFC_ITEMS=Object.freeze(['BINGO','RALT','BALT','NAV','ILS']);
export function hornetAltitudeCues({mslFt,aglFt,radar,onGround,descending,raltFt,baltFt}){
  const radarValid=Number.isFinite(aglFt)&&aglFt>=0&&aglFt<=HORN_RADAR_MAX_FT;
  const radarSelected=!!radar;
  return {radarValid,radarSelected,altFt:radarSelected?(radarValid?aglFt:null):mslFt,
    low:!onGround&&descending&&(radarValid&&raltFt>0&&aglFt<raltFt||baltFt>0&&mslFt<baltFt)};
}

export class HornetUfc {
  constructor(){this.field='NAV';this.buffer='';this.power=true;this.ils=true;this.radar=false;this.raltFt=0;this.baltFt=0;this.notice='';}
  rows(){return HORNET_UFC_ITEMS.map(id=>`${id===this.field?':':' '} ${id}${id==='ILS'&&this.ils?' ✓':''}`);}
  readout(nav,bingo,altitude){
    if(this.buffer)return this.notice==='RANGE'?'RNG':'> '+this.buffer;
    if(this.field==='NAV')return nav?.valid?`${nav.distNm.toFixed(1)} NM`:'NO FIX';
    if(this.field==='BINGO')return `${bingo} LB`;
    if(this.field==='ILS')return this.ils?(nav?.ilsValid?'ILS':'ARMED'):'OFF';
    if(this.field==='RALT')return this.raltFt?`${this.raltFt} FT`:altitude.radarValid?'RALT OFF':'RALT ---';
    return this.baltFt?`${this.baltFt} FT`:'BALT OFF';
  }
  press(key,displays){
    if(key==='POWER'){this.power=!this.power;this.buffer='';this.notice='';return true;}
    if(!this.power)return false;
    if(key==='ILS'){this.ils=!this.ils;this.field='ILS';this.buffer='';this.notice='';return true;}
    if(HORNET_UFC_ITEMS.includes(key)){this.field=key;this.buffer='';this.notice='';return true;}
    const entry=['BINGO','RALT','BALT'].includes(this.field);
    if(!entry)return false;
    if(/^\d$/.test(key)){if(this.buffer.length<5){this.buffer+=key;this.notice='';}return true;}
    if(key==='CLR'){this.buffer='';this.notice='';return true;}
    if(key!=='ENT'||!this.buffer)return false;
    const n=Number(this.buffer),max={BINGO:10000,RALT:HORN_RADAR_MAX_FT,BALT:60000}[this.field];
    if(n>max){this.notice='RANGE';return true;}
    if(this.field==='BINGO')displays.setBingo(n);
    else this[this.field==='RALT'?'raltFt':'baltFt']=n;
    this.notice='SET';this.buffer='';return true;
  }
  altitude(f,agl){return hornetAltitudeCues({mslFt:f.pos.y*FT,aglFt:Math.max(0,agl)*FT,radar:this.radar,
    onGround:f.onGround,descending:f.vel.y<-.25,raltFt:this.raltFt,baltFt:this.baltFt});}
}

function repeater(root,name,w,h){
  const screen=root.getObjectByName(name);if(!screen?.isMesh)return null;
  const canvas=document.createElement('canvas');canvas.width=w;canvas.height=h;
  const tex=new CanvasTexture(canvas);tex.flipY=false;tex.colorSpace=NoColorSpace;tex.generateMipmaps=false;tex.minFilter=LinearFilter;
  const p=screen.geometry.attributes.position,uv=screen.geometry.attributes.uv;
  screen.geometry.computeBoundingBox();const b=screen.geometry.boundingBox;
  for(let i=0;i<p.count;i++)uv.setXY(i,(b.max.x-p.getX(i))/(b.max.x-b.min.x),(b.max.y-p.getY(i))/(b.max.y-b.min.y));
  uv.needsUpdate=true;
  const material=new MeshBasicMaterial({name:`Hornet UFC ${name}`,map:tex,side:screen.material.side,toneMapped:false});
  screen.material=material;screen.castShadow=false;
  return {g:canvas.getContext('2d'),w,h,tex,material};
}

export class HornetUfcDisplays {
  constructor(root){
    this.options=repeater(root,'VC_MFD_3',192,448);this.scratch=repeater(root,'VC_MFD_4',384,80);
    this.signature=null;
  }
  update(u,nav,bingo,altitude,brightness){
    const lines=u.power?u.rows():[], value=u.power?u.readout(nav,bingo,altitude):'';
    const signature=lines.join('|')+value;
    for(const screen of [this.options,this.scratch])if(screen)screen.material.color.setScalar(brightness);
    if(signature===this.signature)return;this.signature=signature;
    for(const [screen,rows,size,spacing] of [[this.options,lines,37,88],[this.scratch,value?[value]:[],59,80]]){
      if(!screen)continue;
      const {g,w,h,tex}=screen;
      g.fillStyle='#07100c';g.fillRect(0,0,w,h);
      g.fillStyle='#96f6ae';g.textBaseline='middle';g.textAlign='left';g.font=`600 ${size}px ui-monospace, monospace`;
      for(const [i,line] of rows.entries())g.fillText(line,10,spacing*(i+.5),w-18);
      tex.needsUpdate=true;
    }
  }
}

// Project a ray at infinity through the same view as the cockpit. This is
// distinct from projecting the combiner mesh at its actual distance.
export function projectHornetRay(vec,view,projection,w,h,out={}){
  const a=view.elements,p=projection.elements;
  const x=a[0]*vec.x+a[4]*vec.y+a[8]*vec.z;
  const y=a[1]*vec.x+a[5]*vec.y+a[9]*vec.z;
  const z=a[2]*vec.x+a[6]*vec.y+a[10]*vec.z;
  if(z>=-1e-5)return null;
  out.x=w*(.5+.5*(-x*p[0]/z-p[8]));out.y=h*(.5-.5*(-y*p[5]/z-p[9]));return out;
}

function path(c,...points){c.beginPath();c.moveTo(points[0],points[1]);for(let i=2;i<points.length;i+=2)c.lineTo(points[i],points[i+1]);c.stroke();}
function txt(c,v,x,y,align='center'){c.textAlign=align;c.fillText(v,x,y);}
export class HornetCombiner {
  constructor(mesh){
    this.mesh=mesh;this.corners=[];const pos=mesh.geometry.attributes.position;
    for(let i=0;i<pos.count;i++){
      const v=new Vector3().fromBufferAttribute(pos,i);
      if(!this.corners.some(o=>o.distanceToSquared(v)<1e-10))this.corners.push(v);
    }
    this.points=this.corners.map(()=>({x:0,y:0}));this.v=new Vector3();this.fwd=new Vector3();
    this.a={};this.b={};this.mark={};this.water={};this.debug=null;
  }
  draw(c,w,h,f,camera,data){
    this.debug=null;
    if(this.corners.length<3)return;
    camera.updateMatrixWorld();this.mesh.updateWorldMatrix(true,false);
    let x0=Infinity,y0=Infinity,x1=-Infinity,y1=-Infinity;
    for(let i=0;i<this.corners.length;i++){
      this.v.copy(this.corners[i]).applyMatrix4(this.mesh.matrixWorld).applyMatrix4(camera.matrixWorldInverse);
      if(this.v.z>=-camera.near)return;
      this.v.applyMatrix4(camera.projectionMatrix);
      const o=this.points[i];o.x=(1+this.v.x)*w/2;o.y=(1-this.v.y)*h/2;
      x0=Math.min(x0,o.x);y0=Math.min(y0,o.y);x1=Math.max(x1,o.x);y1=Math.max(y1,o.y);
    }
    const cx=(x0+x1)/2,cy=(y0+y1)/2,bw=x1-x0,bh=y1-y0;
    if(bw<32||bh<35||x1<0||y1<0||x0>w||y0>h||bw>w*.9)return;
    // Keep original vertex order for subsequent frames; sort a reusable buffer by precomputed angle.
    const rim = this._rim || (this._rim = []);
    rim.length = this.points.length;
    for (let i = 0; i < this.points.length; i++) {
      const p = this.points[i];
      p._a = Math.atan2(p.y - cy, p.x - cx);
      rim[i] = p;
    }
    rim.sort((a, b) => a._a - b._a);
    c.save();c.beginPath();
    for (let i = 0; i < rim.length; i++) { const p = rim[i]; if (i) c.lineTo(p.x, p.y); else c.moveTo(p.x, p.y); }
    c.closePath();c.clip();
    const k=clamp(bw/135,.60,2.3), pad=8*k;
    c.globalAlpha=data.brightness;c.strokeStyle=c.fillStyle=data.night>.5?'#89ffb6':'#b3ff91';
    c.lineWidth=1.15*k;c.lineCap='round';c.lineJoin='round';c.textBaseline='middle';
    c.font=`bold ${10*k}px ui-monospace, monospace`;c.shadowColor='#183d18';c.shadowOffsetY=.6*k;
    const project=(vec,out)=>projectHornetRay(vec,camera.matrixWorldInverse,camera.projectionMatrix,w,h,out);
    this.fwd.set(1,0,0).applyQuaternion(f.quat);
    const bodyHeading=Math.atan2(this.fwd.x,-this.fwd.z),radar=data.altitude;
    const centered=project(this.fwd,this.water);
    const degrees=Math.round(bodyHeading/RAD/5)*5,tapeY=y0+bh*.18;
    for(let i=-2;i<=2;i++){
      const angle=degrees+i*5, x=cx+(angle-bodyHeading/RAD)*3.9*k;
      if(x<x0+pad||x>x1-pad)continue;
      path(c,x,tapeY,x,tapeY+4*k);
      if(angle%10===0)txt(c,String(wrap(angle)/10||36).padStart(2,'0'),x,tapeY-5*k);
    }
    path(c,cx-3*k,tapeY+10*k,cx,tapeY+6*k,cx+3*k,tapeY+10*k);
    const boxY=y0+bh*.46, bH=15*k, bW=31*k;
    const speed=rounded((f.out.cas||0)*KT), altitude=radar.altFt==null?'---':rounded(radar.altFt);
    const ar=Math.max(bW,altitude.length*6.7*k+5*k);
    c.strokeRect(x0+pad,boxY,bW,bH);txt(c,speed,x0+pad+bW/2,boxY+bH/2);
    c.strokeRect(x1-pad-ar,boxY,ar,bH);txt(c,altitude,x1-pad-ar/2,boxY+bH/2);
    if(radar.radarSelected)txt(c,'R',x1-pad-2*k,boxY+bH+8*k,'right');
    const aoa=f.out.alpha/RAD;
    // Horizon and ladder are world elevation arcs, not viewport-pinned tapes.
    for(let p=-30;p<=40;p+=5){
      if(p&&data.declutter)continue;
      const a=p*RAD, cs=Math.cos(a), sin=Math.sin(a);
      for(const dir of [-1,1]){
        const span=p===0?6.1:2.7, inner=(p===0?1.6:1.15)*dir;
        const rayAt=(deg,out)=>{const h=bodyHeading+deg*RAD;return project(this.v.set(Math.sin(h)*cs,sin,-Math.cos(h)*cs),out);};
        const a1=rayAt(inner,this.a),a2=rayAt(span*dir,this.b);
        if(!a1||!a2||Math.max(a1.y,a2.y)<tapeY+12*k||Math.min(a1.y,a2.y)>y1-pad)continue;
        // Avoid drawing flight numbers over the boxed readouts.
        if(p&&Math.abs((a1.y+a2.y)*.5-(boxY+bH*.5))<bH*.7)continue;
        c.setLineDash(p<0?[3*k,2.5*k]:[]);path(c,a1.x,a1.y,a2.x,a2.y);c.setLineDash([]);
        if(p&&Math.abs(a2.x-cx)<bw*.37)txt(c,String(Math.abs(p)),a2.x+dir*4*k,a2.y,dir<0?'right':'left');
      }
    }
    if(centered&&f.onGround){const {x,y}=centered;path(c,x-9*k,y,x-3*k,y,x,y+2*k,x+3*k,y,x+9*k,y);}
    const velocity=f.vel.lengthSq()>400?f.vel:f.onGround?this.fwd:null;
    const mark=velocity&&project(velocity,this.mark);
    let flightPath=null;
    if(mark){
      const r=4.6*k, x=clamp(mark.x,x0+pad+3*k,x1-pad-3*k),y=clamp(mark.y,tapeY+13*k,y1-17*k);
      const limited=Math.hypot(mark.x-x,mark.y-y)>1.5*k;
      flightPath={x,y,rawX:mark.x,rawY:mark.y,limited};
      if(limited)c.setLineDash([2*k,2*k]);
      c.beginPath();c.arc(x,y,r,0,Math.PI*2);c.stroke();
      path(c,x-12*k,y,x-r,y);path(c,x+r,y,x+12*k,y);path(c,x,y-r,x,y-10*k);
      c.setLineDash([]);
      if(!f.onGround&&f.gearPos>.96&&!limited){
        const error=Number.isFinite(aoa)?aoa-clamp(aoa,7.4,8.8):0;
        const by=y+clamp(error*2.7,-18,18)*k,bx=x-17*k;
        path(c,bx+4*k,by-8*k,bx,by-8*k,bx,by+8*k,bx+4*k,by+8*k);path(c,bx,by,bx+4*k,by);
      }
      if(data.ils&&data.nav?.ilsValid&&!f.onGround&&!limited){
        const vx=x+clamp(data.nav.locDev/2.5,-1,1)*19*k, gy=y+clamp(data.nav.gsDev/.7,-1,1)*15*k;
        path(c,vx,y+8*k,vx,y+15*k);path(c,x+9*k,gy,x+16*k,gy);
      }
    }
    const lo=y1-10*k,lowerInset=Math.max(pad,bw*.112);
    if(data.warning)txt(c,data.warning,cx,lo);
    else if(!data.declutter){
      const info=f.gearPos>.96&&!f.onGround?`α ${Number.isFinite(aoa)?aoa.toFixed(1):'--'}`:`M ${(f.out.M||0).toFixed(2)}`;
      txt(c,info,x0+lowerInset,lo,'left');
      const nav=data.nav;
      txt(c,nav?.valid?`${nav.distNm.toFixed(1)} NM`:`${(f.out.nz||1).toFixed(1)} G`,x1-lowerInset,lo,'right');
    }
    c.restore();
    this.debug={box:[x0,y0,x1,y1],flightPath,alt:altitude,radar:radar.radarSelected,heading:hdg(bodyHeading/RAD),warning:data.warning||null,headingReference:'true',approach:!!(data.ils&&data.nav?.ilsValid&&!f.onGround&&flightPath&&!flightPath.limited)};
  }
}
