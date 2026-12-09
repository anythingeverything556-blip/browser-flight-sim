import {Audio} from './audio.js';
const keys=['engine','starter','apu','gear','wings','flaps','hook','lever','brake','switch','check','caution'];
export class HornetAudio extends Audio {
  constructor(){super();this.original=new Map();this.edge={};this.layers=[];this.pending=null;this.errors=[];}
  playOriginal(key){const b=this.original.get(key);if(!b||!this.ctx||!this.enabled||this.held)return false;
    const s=this.ctx.createBufferSource(),g=this.ctx.createGain();s.buffer=b;g.gain.value=key==='check'?.72:.47;s.connect(g);g.connect(this.master);s.start();
    if(key==='flaps'||key==='wings')s.stop(this.ctx.currentTime+Math.min(b.duration,key==='flaps'?3:4));return true;}
  loadOriginal(){
    if(this.pending||!this.ctx)return;
    const localBase=`${import.meta.env.BASE_URL}models/f18c/audio/`;
    const remoteBases=['https://earthwing.pages.dev/models/f18c/audio/','https://sr71-blackbird.pages.dev/models/f18c/audio/'];
    const canFallback=typeof location!=='undefined'&&/^(localhost|127\.0\.0\.1|\[::1\])$/.test(location.hostname);
    const loadClip=async (base,k)=>{const res=await fetch(`${base}${k}.mp3`);const ct=(res.headers.get('content-type')||'').toLowerCase();if(!res.ok||ct.includes('text/html'))throw Error(res.ok?'HTML fallback':res.status);return this.ctx.decodeAudioData(await res.arrayBuffer());};
    this.pending=Promise.all(keys.map(async k=>{
      try{this.original.set(k,await loadClip(localBase,k));}
      catch(e){
        if(canFallback){
          for(const rb of remoteBases){try{this.original.set(k,await loadClip(rb,k));return;}catch{}}
        }
        this.errors.push(`${k}: ${e.message}`);
      }
    }));
  }
  update(s){
    if(!this.ctx)return;
    const useOriginal=this.original.has('engine');
    const mutedEngines=s.engines.map(e=>({...e,dry:0,ab:0}));
    // Generic Earthwing environmental sounds remain; the engine beds and cues use source recordings.
    super.update({...s,engines:useOriginal?mutedEngines:s.engines,piston:useOriginal?{rpm:0,thr:0}:null,callout:null,gearMoving:false,warnTone:s.warn.pullUp?2:s.warn.stall?1:0});
    this.loadOriginal();if(!useOriginal)return;
    const ctxt=this.ctx, now=ctxt.currentTime;
    if(!this.layers.length){
      for(let i=0;i<2;i++){
        const a=ctxt.createBufferSource(),lp=ctxt.createBiquadFilter(),pan=ctxt.createStereoPanner(),g=ctxt.createGain();
        a.buffer=this.original.get('engine');a.loop=true;lp.type='lowpass';g.gain.value=0;pan.pan.value=i===0?-.22:.22;
        a.connect(lp).connect(pan).connect(g).connect(this.master);a.start(0,i*a.buffer.duration*.43);this.layers.push({a,lp,g});
      }
    }
    const live=s.started&&!s.paused&&!s.crashed;
    for(let i=0;i<this.layers.length;i++){
      const {a,lp,g}=this.layers[i],e=s.engines[i], near=s.cockpit?.43:Math.min(1,32/Math.max(12,s.camDist));
      const p=e?.dry||0,b=e?.ab||0;
      const audible=live&&e?.lit&&!(s.inMachConeAhead&&!s.cockpit);
      g.gain.setTargetAtTime(audible?near*(.11+.29*p+.19*b)*(s.cockpit?1:.72-.28*s.camFwdDot):0,now,.12);
      a.playbackRate.setTargetAtTime(Math.max(.5,Math.min(2.5,(.72+.4*p+.13*b)*(s.cockpit?1:s.doppler))),now,.12);
      lp.frequency.setTargetAtTime(s.cockpit?1850:5200+4300*b,now,.18);
    }
    const transitions={gear:!!s.gearMovingHornet,check:!!s.warn.checkGear,caution:!!s.warn.gearUnsafe,flaps:!!s.flapsMovingHornet};
    for(const [k,v] of Object.entries(transitions)){if(live&&v&&!this.edge[k]&&(k!=='check'&&k!=='caution'||s.cockpit))this.playOriginal(k);this.edge[k]=live&&v&&(k!=='check'&&k!=='caution'||s.cockpit);}
  }
}
