// A light-weight air traffic controller: it reads the weather, clears the take-off, hands the climb to departure, and talks the ILS
// approach down to the landing, with a squelch click and (optionally) a synthesised voice. Everything is text in the radio log first.
import { metarVisibility, parseMetar } from './metar.js';
import { parseCallsign, spell, feetWords, clockWords, altitudePhrase, altitudeClearance, headingClearance, speedClearance, runwayPhrase, centreName, approachSpeed, vectorToIls } from './atcphrase.js';
const DIG = ['zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'niner'];
const dig = (n, pad = 0) => String(Math.round(n)).padStart(pad, '0').split('').map((d) => DIG[+d] || d).join(' ');
const rwySpoken = (id) => String(id).replace(/(\d+)/, (m) => dig(m, 2)).replace(/L$/, ' left').replace(/R$/, ' right').replace(/C$/, ' centre');
export let CALLSIGN = 'Blackbird 71', SPOKEN = 'Blackbird seven one';
// the Skyhawk flies as 'Skyhawk 172SP' (main.js); live bindings, so every user of CALLSIGN sees the change
export function setCallsign(written, spoken) { CALLSIGN = written; SPOKEN = spoken; }
// a pilot-chosen callsign ("BAW123", "N172SP", "G-ABCD", "Speedbird 123"); wake: '', 'heavy' or 'super'. False if empty.
export function setCustomCallsign(raw, wake = '') { const c = parseCallsign(raw, wake); if (!c) return false; setCallsign(c.text, c.spoken); return true; }
// what the voice says for a log line: the callsign in words, runway and level groups, then every remaining number digit by digit (ICAO)
export function spokenize(text) {
  return String(text).split(CALLSIGN).join(SPOKEN)
    .replace(/\bFL(\d{3})\b/g, (m, fl) => `flight level ${spell(fl)}`)
    .replace(/\b(\d{1,2}),?(\d)00 ft\b/g, (m, th, h) => `${feetWords(+th * 1000 + +h * 100)} feet`)
    .replace(/\b(\d[\d,]*) feet\b/g, (m, n) => `${feetWords(+n.replace(/,/g, ''))} feet`) // traffic: "one thousand feet above"
    .replace(/\b(1[0-2]|[1-9]) o'clock\b/g, (m, n) => `${clockWords(+n)} o'clock`)
    .replace(/\brunway (\d{1,2}[LRC]?)\b/gi, (m, id) => runwayPhrase(id.toUpperCase()).spoken)
    .replace(/\baltimeter (\d{2})\.(\d{2})\b/g, (m, a, b) => `altimeter ${spell(a + b)}`)
    .replace(/\b\d+\b/g, (m) => spell(m));
}

export class Atc {
  constructor(el, audio) {
    this.el = el; this.audio = audio; this.voice = true; this.t = 0; this.ctx = null; this.noise = null; this.timers = new Set(); this.hidden = false; this.reset();
  }
  later(fn, ms) { const id = setTimeout(() => { this.timers.delete(id); fn(); }, ms); this.timers.add(id); return id; }
  hush() {
    for (const id of this.timers) clearTimeout(id);
    this.timers.clear();
    try { 'speechSynthesis' in window && speechSynthesis.cancel(); } catch { /* ignore */ }
  }
  // Browser speech bypasses the Web Audio master gain, so controls must hush it explicitly.
  soundChanged() { if (!this.audio?.enabled || (this.audio.volume ?? 0.7) <= 0) this.hush(); }
  setHidden(hidden) { this.hidden = !!hidden; hidden && this.hush(); }
  reset() { this.hush(); this.s = { atis: false, clr: false, dep: false, app: false, land: false, down: false, goAround: false }; this.t = 0; this.quiet = 0; this.resetArrival(); this.arrivalKey = null; this.wasGoAround = false; this.crashed = false; this.lastAdvisoryAt = 0; this.clr = {}; this.radarAt = -1e9; this.lastAtc = null; this.centre = false; this.vectorsReq = false; this.dev = { hdg: 0, alt: 0, warnedHdg: false, warnedAlt: false }; }
  resetArrival() {
    Object.assign(this.s, { app: false, land: false, down: false, goAround: false });
    if (['approach', 'landing', 'landed', 'goAround'].includes(this.s.phase)) delete this.s.phase;
    this.approachSample = null; this.approachFloor = null;
    if (this.clr) { this.clr.approach = false; this.clr.tower = false; }
  }
  crash() { if (!this.crashed) { this.crashed = true; this.hush(); } }
  squelch() {
    if (!this.audio?.enabled || (this.audio.volume ?? 0.7) <= 0 || this.hidden || this.audio.held) return;
    try {
      const shared = this.audio && this.audio.ctx, AC = window.AudioContext || window.webkitAudioContext;
      if (!shared && !AC) return;
      const a = shared || this.ctx || (this.ctx = new AC());
      if (shared && this.audio.held) return;
      shared && a.state === 'suspended' && a.resume && a.resume();
      if (!this.noise || this.noise.ctx !== a) {
        const n = Math.round(a.sampleRate * 0.11), b = a.createBuffer(1, n, a.sampleRate), d = b.getChannelData(0);
        for (let i = 0; i < n; i++) d[i] = (Math.random() * 2 - 1) * Math.exp(-i / n * 5);
        this.noise = { buf: b, ctx: a };
      }
      const src = a.createBufferSource(), f = a.createBiquadFilter(), g = a.createGain(); f.type = 'bandpass'; f.frequency.value = 1800; f.Q.value = 0.8;
      g.gain.value = 0.16 * (this.audio && this.audio.enabled ? this.audio.volume ?? 0.7 : 0); src.buffer = this.noise.buf; src.connect(f); f.connect(g); g.connect(a.destination); src.start();
      src.onended = () => { try { src.disconnect(); f.disconnect(); g.disconnect(); } catch { /* gone */ } };
    } catch { /* audio is optional */ }
  }
  say(from, text, spoken, you = false) {
    if (this.crashed) return;
    if (!you) this.lastAtc = { from, text, spoken };
    const m = document.createElement('div'); m.className = 'rmsg' + (you ? ' you' : ''); m.innerHTML = `<b></b><span></span>`; m.firstChild.textContent = from; m.lastChild.textContent = text;
    this.el.appendChild(m); while (this.el.children.length > 3) this.el.firstChild.remove();
    setTimeout(() => m.classList.add('old'), 14000 + text.length * 40); setTimeout(() => m.remove(), 16000 + text.length * 40);
    if (!this.audio?.enabled || (this.audio.volume ?? 0.7) <= 0 || this.hidden || this.audio.held) return;
    this.squelch();
    if (spoken === text) spoken = spokenize(text);
    if (this.voice && 'speechSynthesis' in window && spoken) {
      this.later(() => {
        // Settings may change during the squelch delay; never send an old-volume utterance.
        if (!this.audio?.enabled || (this.audio.volume ?? 0.7) <= 0 || this.hidden || this.audio.held || !this.voice) return;
        try {
          const u = new SpeechSynthesisUtterance(spoken);
          u.rate = you ? 1.12 : 1.04; u.pitch = you ? 0.85 : 0.95;
          u.volume = Math.min(1, (this.audio.volume ?? 0.7) * 0.9);
          speechSynthesis.speak(u);
        } catch { /* speech is optional */ }
      }, 140);
    }
  }
  wxLine(c) {
    const w = c.wind, kt = Math.round(w.kt);
    return { text: kt < 1 ? 'wind calm' : `wind ${String(Math.round(w.dir)).padStart(3, '0')} at ${kt}`, spoken: kt < 1 ? 'wind calm' : `wind ${dig(w.dir, 3)} at ${dig(kt)}` };
  }
  sendPhase(phase, c, extra = {}) {
    const airport = c.apt.name.replace(/( (International|Intl|Airport|Air Force Base|AFB))+$/i, '');
    const wind = this.wxLine(c).text.replace(/^wind\s+/, '');
    const message = advanceAtcPhase(this.s, phase, {
      region: c.region, airport, runway: c.rwy, wind, qnhHpa: c.qnhHpa, aircraft: c.aircraft, altitude: c.departureAltitude, ...extra,
    });
    if (!message) return null;
    this.say(`${airport} ${message.station}`, message.text, message.text);
    const readback = buildReadback(message);
    this.later(() => this.say(CALLSIGN, readback, readback, true), 4200);
    return message;
  }
  // c: { started, crashed, onGround, gsKt, agl (ft), gearDown, fixedGear, aircraft, departureAltitude?, goAround,
  //      apt: {ident, name}, rwy, arrApt, arrRwy, arrivalDistance (signed m, independent of ILS), wind, nav, ownship: {lat, lon, alt, heading (deg)}, qnhHpa }
  // departure calls name apt/rwy; approach, landing and landed calls name the arrival (they used the departure airport on a cross-country flight)
  update(dt, c) {
    if (c.crashed) { this.crash(); return; }
    if (!c.started || this.crashed || !c.apt) return;
    const arrival = c.arrApt || c.apt, runway = c.arrApt ? c.arrRwy : c.rwy;
    const key = JSON.stringify([arrival.ident || arrival.name, runway]);
    if (this.arrivalKey !== null && key !== this.arrivalKey) { this.hush(); this.resetArrival(); }
    this.arrivalKey = key;
    const explicitGoAround = c.goAround && !this.wasGoAround;
    this.wasGoAround = !!c.goAround;
    this.lastRegion = c.region; c.dt = dt;
    this.t += dt; const s = this.s, name = c.apt.name.replace(/( (International|Intl|Airport|Air Force Base|AFB))+$/i, '');
    if (c.onGround && c.gsKt < 5 && !s.clr && this.t > 3) {
      s.clr = true;
      this.sendPhase('takeoff', c);
    }
    if (!c.onGround && !s.clr && this.t > 3) { // an airborne start never had a departure: radar identifies it and the arrival service begins
      s.clr = s.dep = true; s.phase = 'climb';
      const from = `${(c.arrApt || c.apt).name.replace(/( (International|Intl|Airport|Air Force Base|AFB))+$/i, '')} Approach`, msg = `${CALLSIGN}, radar contact.`;
      this.say(from, msg, msg); this.radarAt = this.t - 10;
    }
    if (!c.onGround && c.agl > 1800 && (c.fixedGear || !c.gearDown) && s.clr && !s.dep) {
      s.dep = true; this.radarAt = this.t; // radar service starts after the departure call has been read back
      this.sendPhase('climb', c);
    }
    const n = c.nav, distance = c.arrivalDistance ?? n?.thrDist;
    const hasDistance = Number.isFinite(distance), arr = () => ({ ...c, apt: arrival, rwy: runway });
    if (!c.onGround) {
      // A signed threshold distance keeps decreasing on a straight-ahead overshoot.
      // Detect its climb from the approach's low point, even outside the ILS cone.
      const prev = this.approachSample;
      const climbingAway = (s.app || s.land) && this.approachFloor !== null && c.agl > this.approachFloor + 100
        && c.agl < 5000 && (hasDistance ? distance <= 0 || distance > (prev?.distance ?? distance) + 500 : !n?.ilsValid);
      if (!s.goAround && (explicitGoAround || climbingAway)) {
        this.hush(); // obsolete clearance readbacks must not follow the missed approach
        this.sendPhase('approach', arr(), { goAround: true });
        s.goAround = true; s.land = false; s.down = false;
        this.approachSample = hasDistance ? { distance, agl: c.agl } : null;
      }
      if (s.goAround) {
        // Re-entry needs a genuinely inbound, descending leg outside final.
        // Absolute distance also tracks an outbound flight beyond the threshold.
        const sample = this.approachSample, away = hasDistance ? Math.abs(distance) : null;
        if (away !== null && (!sample || away > Math.abs(sample.distance))) this.approachSample = { distance, agl: c.agl };
        else if (n?.ilsValid && distance > 8000 && distance < 24000 && sample
          && away < Math.abs(sample.distance) - 500 && c.agl < sample.agl - 100) {
          this.resetArrival();
        }
      }
      if (n?.ilsValid && hasDistance && !s.goAround) {
        if (!s.app && distance < 24000 && distance > 8000) {
          s.app = true;
          this.approachSample = { distance, agl: c.agl }; this.approachFloor = c.agl;
          if (this.clr.approach) { // radar already cleared the approach: only the handoff to the tower remains
            this.clr.tower = true; s.phase = 'approach';
            const field = arrival.name.replace(/( (International|Intl|Airport|Air Force Base|AFB))+$/i, ''), tw = `${CALLSIGN}, contact ${field} Tower.`;
            this.say(`${field} Approach`, tw, tw);
            this.later(() => this.say(CALLSIGN, `Contact tower, ${CALLSIGN}.`, `Contact tower, ${CALLSIGN}.`, true), 3600);
          } else this.sendPhase('approach', arr());
        }
        if (!s.land && distance < 9500 && distance > 600) {
          s.land = true;
          this.sendPhase('landing', arr());
        }
      }
      if (!s.goAround && (s.app || s.land)) {
        this.approachFloor = Math.min(this.approachFloor ?? c.agl, c.agl);
        if (hasDistance && (!this.approachSample || distance < this.approachSample.distance)) this.approachSample = { distance, agl: c.agl };
      }
    }
    if (s.land && c.onGround && c.gsKt < 60 && !s.down) { s.down = true; this.sendPhase('landed', arr()); }
    if (!c.onGround && s.dep && !s.goAround && !s.land) this.radar(c, arrival, runway);
    if (this.t - (this.lastAdvisoryAt || 0) >= 30 && c.traffic && c.ownship) {
      this.lastAdvisoryAt = this.t;
      const advisory = buildTrafficAdvisory(c.traffic, c.ownship);
      if (advisory) this.say(`${name} Approach`, advisory, advisory);
    }
  }
  // ---- radar service: handoff to the en-route centre, descent, vectors to the ILS, speed control and deviation checks ----
  // c also carries: region, iasKt, altFt (MSL), cruiseFt (the AP altitude target), arrEnd { lat, lon, course, elevFt } of the arrival runway
  issue(from, parts, inst) {
    if (!parts.length) return;
    const text = `${CALLSIGN}, ${parts.map((p) => p.text).join(', ')}.`, spoken = `${SPOKEN}, ${parts.map((p) => p.spoken).join(', ')}.`;
    this.say(from, text, spoken);
    const rb = parts.map((p) => p.readback || p.text).join(', ');
    const readback = `${rb.charAt(0).toUpperCase()}${rb.slice(1)}, ${CALLSIGN}.`;
    this.later(() => this.say(CALLSIGN, readback, spokenize(readback), true), 3800);
    Object.assign(this.clr, inst, { at: this.t, station: from });
    if (inst.hdg != null) { this.dev.hdg = 0; this.dev.warnedHdg = false; }
    if (inst.altFt != null) { this.dev.alt = 0; this.dev.warnedAlt = false; }
    this.onInstruction?.({ ...inst });
  }
  radar(c, arrival, runway) {
    if (!c.ownship || !Number.isFinite(c.altFt)) return;
    const airport = (arrival?.name || '').replace(/( (International|Intl|Airport|Air Force Base|AFB))+$/i, ''), region = c.region === 'FAA' ? 'FAA' : 'ICAO';
    const own = { lat: c.ownship.lat, lon: c.ownship.lon, hdg: c.ownship.heading }, alt = c.altFt, dt = c.dt || 0;
    this.watch(c, alt, own.hdg, dt);
    if (this.t - this.radarAt < 15) return;
    // en-route handoff once established in the climb, when there is no arrival yet to vector for
    if (!this.centre && !c.arrEnd && this.t > 90 && alt > Math.min(10000, (c.cruiseFt || 10000) - 1000)) {
      this.centre = true; this.radarAt = this.t;
      const unit = centreName(c.apt?.ident, airport || c.apt?.name || 'Area', region);
      const msg = `${CALLSIGN}, contact ${unit}.`; this.say(`${airport} Departure`, msg, msg);
      this.later(() => this.say(CALLSIGN, `Contact ${unit}, ${CALLSIGN}.`, `Contact ${unit}, ${CALLSIGN}.`, true), 3600);
      return;
    }
    const end = c.arrEnd;
    if (!end || this.s.app) return;
    const v = vectorToIls(own, end, { startNm: this.vectorsReq ? 400 : 30 });
    if (this.clr.approach) { // cleared: only the speed steps remain (180, then 160 to 4 DME) until the tower handoff
      const sp = v && approachSpeed(v.distNm, c.aircraft);
      if (sp && sp < (this.clr.spdKt ?? 999)) { this.radarAt = this.t; this.issue(`${airport} Approach`, [{ ...speedClearance(sp, c.iasKt ?? sp), ...(sp === 160 ? { text: 'reduce speed to 160 knots until 4 DME', spoken: `reduce speed to ${spell('160')} knots until ${spell('4')} D M E`, readback: 'speed 160 knots until 4 DME' } : {}) }], { spdKt: sp }); }
      return;
    }
    const from = `${airport} ${region === 'FAA' && !v ? 'Center' : 'Approach'}`;
    if (!v) {
      // descent from cruise: about 3 NM per 1,000 ft plus 10, to 10,000 ft (or 5,000 ft above the field when already lower)
      const d = Math.hypot((own.lat - end.lat) * 60, (own.lon - end.lon) * 60 * Math.cos(end.lat * Math.PI / 180));
      const floor = Math.ceil((end.elevFt + 5000) / 1000) * 1000, target = Math.max(floor, alt > 11000 ? 10000 : floor);
      if (alt > target + 1500 && d < (alt - target) / 1000 * 3 + 10 && this.clr.altFt !== target) { this.radarAt = this.t; this.issue(from, [altitudeClearance(target, alt, region)], { altFt: target }); }
      return;
    }
    const parts = [], inst = {};
    // an aircraft already inbound on the localizer needs no vectors
    const onLoc = c.nav?.ilsValid && Math.abs(c.nav.locDev ?? 9) < 2 && Math.abs(((own.hdg - end.course + 540) % 360) - 180) < 40;
    if (!onLoc && (this.clr.hdg == null || Math.abs(((v.hdg - this.clr.hdg + 540) % 360) - 180) >= 5)) { parts.push(headingClearance(v.hdg, own.hdg)); inst.hdg = v.hdg; }
    if (Math.abs(alt - v.altFt) > 300 && this.clr.altFt !== v.altFt && !(alt < v.altFt && v.leg !== 'offset' && v.leg !== 'downwind')) { parts.push(altitudeClearance(v.altFt, alt, region)); inst.altFt = v.altFt; }
    const sp = approachSpeed(v.distNm, c.aircraft);
    if (sp && sp !== this.clr.spdKt && sp < (c.iasKt ?? 0) + 15) { parts.push(speedClearance(sp, c.iasKt ?? sp)); inst.spdKt = sp; }
    if (v.cleared || onLoc) {
      const a = altitudePhrase(Math.max(v.altFt, Math.round(alt / 100) * 100 > v.altFt + 300 ? v.altFt : Math.round(alt / 100) * 100), region), r = runwayPhrase(runway);
      parts.push({ text: `maintain ${a.text} until established on the localizer, cleared ILS ${r.text} approach`, spoken: `maintain ${a.spoken} until established on the localizer, cleared I L S ${r.spoken} approach`, readback: `cleared ILS ${r.text} approach` });
      inst.approach = true; inst.rwy = runway;
    } else if (!this.clr.hdg && parts.length) parts.push({ text: `vectors ILS runway ${runway}`, spoken: `vectors I L S ${runwayPhrase(runway).spoken}`, readback: `vectors ILS runway ${runway}` });
    if (parts.length) { this.radarAt = this.t; this.issue(from, parts, inst); }
  }
  // deviation checks: heading off by >20 deg for 30 s, altitude off by >300 ft for 20 s (not while closing on it)
  watch(c, alt, hdg, dt) {
    const k = this.clr, d = this.dev, from = (k.station || 'Approach');
    if (k.hdg != null && !k.approach) {
      d.hdg = Math.abs(((hdg - k.hdg + 540) % 360) - 180) > 20 ? d.hdg + dt : 0;
      if (d.hdg > 30 && !d.warnedHdg) { d.warnedHdg = true; const h = headingClearance(k.hdg, k.hdg); this.say(from, `${CALLSIGN}, check heading, assigned ${h.text.replace('fly ', '')}.`, `${SPOKEN}, check heading, assigned ${h.spoken.replace('fly ', '')}.`); }
    }
    if (k.altFt != null) {
      const err = alt - k.altFt, closing = (c.vsFpm ?? 0) * err < 0 && Math.abs(c.vsFpm ?? 0) > 300;
      d.alt = Math.abs(err) > 300 && !closing ? d.alt + dt : 0;
      if (d.alt > 20 && !d.warnedAlt) { d.warnedAlt = true; const a = altitudePhrase(k.altFt, c.region === 'FAA' ? 'FAA' : 'ICAO'); this.say(from, `${CALLSIGN}, check altitude, assigned ${a.text}.`, `${SPOKEN}, check altitude, assigned ${a.spoken}.`); }
    }
  }
  // pilot requests from the radio panel. c: the same context as update(); kind: 'higher' | 'lower' | 'vectors' | 'direct' | 'sayAgain'
  request(kind, c, arg) {
    if (this.crashed || !c?.started) return false;
    const region = c.region === 'FAA' ? 'FAA' : 'ICAO', arrival = c.arrApt || c.apt, airport = (arrival?.name || 'Radar').replace(/( (International|Intl|Airport|Air Force Base|AFB))+$/i, '');
    const from = `${airport} ${c.onGround ? 'Ground' : this.s.dep ? 'Approach' : 'Tower'}`;
    const ask = (text) => { const t = `${airport} ${c.onGround ? 'Ground' : 'Approach'}, ${CALLSIGN}, ${text}.`; this.say(CALLSIGN, t, t, true); };
    const reply = (text) => this.later(() => this.say(from, text, text), 2600);
    if (kind === 'sayAgain') { ask('say again'); if (this.lastAtc) this.later(() => this.say(this.lastAtc.from, this.lastAtc.text, this.lastAtc.spoken), 2400); return true; }
    if (c.onGround) { ask(`request ${kind === 'vectors' ? 'vectors' : kind}`); reply(`${CALLSIGN}, contact departure when airborne.`); return true; }
    if (kind === 'higher' || kind === 'lower') {
      const want = Math.round((arg ?? c.cruiseFt ?? c.altFt) / 100) * 100, a = altitudePhrase(want, region);
      ask(`request ${kind === 'higher' ? 'climb' : 'descent'} to ${a.text}`);
      if ((kind === 'higher') !== (want > c.altFt + 50)) { reply(`${CALLSIGN}, maintain present altitude, say requested level.`); return true; }
      this.later(() => this.issue(from, [altitudeClearance(want, c.altFt, region)], { altFt: want }), 2600);
      return true;
    }
    if (kind === 'vectors') {
      const rw = c.arrApt ? c.arrRwy : c.rwy;
      if (!c.arrEnd) { ask('request vectors ILS'); reply(`${CALLSIGN}, no arrival runway, say destination. Select an ILS on the Airports panel.`); return true; }
      ask(`request vectors ILS runway ${rw}`); this.vectorsReq = true; this.radarAt = -1e9; this.clr.approach = false;
      reply(`${CALLSIGN}, roger, expect vectors ILS runway ${rw}.`);
      return true;
    }
    if (kind === 'direct') {
      if (!arg) { ask('request direct'); reply(`${CALLSIGN}, unable, no flight plan waypoint.`); return true; }
      ask(`request direct ${arg}`);
      this.later(() => this.issue(from, [{ text: `proceed direct ${arg}`, spoken: `proceed direct ${arg}`, readback: `direct ${arg}` }], { direct: arg, hdg: null }), 2600);
      return true;
    }
    return false;
  }
  // the standing clearance for displays: "HDG 240 · 3,000 ft · 180 kt · ILS 27L"
  clearanceText() {
    const k = this.clr || {}, out = [];
    if (k.direct) out.push(`DCT ${k.direct}`); else if (k.hdg != null && !k.approach) out.push(`HDG ${String(Math.round(k.hdg) % 360 || 360).padStart(3, '0')}`);
    if (k.altFt != null) out.push(altitudePhrase(k.altFt, this.lastRegion || 'ICAO').text);
    if (k.spdKt != null) out.push(`${k.spdKt} kt`);
    if (k.approach) out.push(`ILS ${k.rwy || ''}`.trim());
    return out.join(' · ');
  }
}

const regionOf = (region) => String(region || 'ICAO').toUpperCase() === 'FAA' ? 'FAA' : 'ICAO';
const pressurePhrase = (region, qnhHpa) => regionOf(region) === 'FAA'
  ? `altimeter ${(qnhHpa / 33.8638866667).toFixed(2)}`
  : `QNH ${Math.round(qnhHpa)}`;

function runwayHeading(runway) {
  if (typeof runway === 'number') return runway % 360;
  const explicit = runway?.headingDeg ?? runway?.heading ?? runway?.hdg ?? runway?.directionDeg;
  if (Number.isFinite(Number(explicit))) return Number(explicit) % 360;
  const id = typeof runway === 'string' ? runway : runway?.ident ?? runway?.id ?? runway?.name ?? '';
  const n = String(id).match(/(?:^|\D)(\d{1,2})(?:[LRC])?(?:$|\D)/i);
  return n ? (Number(n[1]) % 36) * 10 : null;
}

/** Pick the runway with the least crosswind and tailwind exposure. */
export function selectRunwayFromWind(runways, wind = {}) {
  const list = Array.from(runways || []);
  if (!list.length) return null;
  const direction = Number(typeof wind === 'number' ? wind : wind.dir ?? wind.direction ?? wind.wdir);
  const speed = Math.max(0, Number(typeof wind === 'object' ? wind.kt ?? wind.speedKt ?? wind.speed ?? 0 : 0) || 0);
  const firstEnd = list[0]?.ends?.[0];
  if (!Number.isFinite(direction) || speed < 1) return typeof list[0] === 'string' ? list[0] : firstEnd?.ident ?? list[0].ident ?? list[0].id ?? list[0].name ?? list[0];
  let best = null;
  for (const runway of list) {
    const ends = Array.isArray(runway?.ends) ? runway.ends : [null];
    for (const end of ends) {
      const candidate = end || runway, heading = runwayHeading(candidate);
      if (heading == null) continue;
      const delta = ((direction - heading + 540) % 360) - 180;
      const headwind = speed * Math.cos(delta * Math.PI / 180);
      const crosswind = Math.abs(speed * Math.sin(delta * Math.PI / 180));
      const score = crosswind + Math.max(0, -headwind) * 2;
      if (!best || score < best.score) best = { score, runway, end };
    }
  }
  if (!best) return typeof list[0] === 'string' ? list[0] : firstEnd?.ident ?? list[0].ident ?? list[0].id ?? list[0].name ?? list[0];
  if (best.end?.ident) return best.end.ident;
  const runway = best.runway;
  return typeof runway === 'string' ? runway : runway.ident ?? runway.id ?? runway.name ?? runway;
}

const coverSpoken = { FEW: 'few', SCT: 'scattered', BKN: 'broken', OVC: 'overcast', VV: 'vertical visibility', OVX: 'vertical visibility' };
const visibilitySpoken = (metar, region) => {
  const { visibilityMeters: metres, visibilitySM: sm, visibilityQualifier: qualifier } = metarVisibility(metar);
  if (metres === null) return 'unavailable';
  const value = regionOf(region) === 'FAA' ? `${Number(sm.toFixed(2))} miles`
    : metres >= 1000 ? `${Number((metres / 1000).toFixed(2))} kilometres` : `${Math.round(metres)} metres`;
  return qualifier === 'less-than' ? `less than ${value}` : qualifier === 'at-least' ? `${value} or greater` : value;
};

/** Build an ATIS from a raw METAR string or aviationweather.gov record. */
export function buildAtis({ metar, information = 'A', region = 'ICAO', runways = [], runway = null } = {}) {
  const m = typeof metar === 'string' ? parseMetar(metar) : metar;
  if (!m) throw new Error('A METAR is required to build ATIS');
  const clouds = (m.clouds || []).filter((c) => coverSpoken[c.cover]).map((c) => `${c.estimated ? 'estimated ' : ''}${c.cover === 'VV' || c.cover === 'OVX' ? 'sky obscured, ' : ''}${coverSpoken[c.cover]} ${c.base == null ? 'unknown' : `${Math.round(c.base / 100) * 100} feet`}`);
  const windDir = m.wdir ?? m.windDirection ?? 'VRB';
  const windSpeed = Math.round(m.wspd ?? m.windSpeed ?? 0);
  const wind = windSpeed ? `${windDir === 'VRB' ? 'variable' : `wind ${String(windDir).padStart(3, '0')} degrees`} at ${windSpeed}${m.wgst || m.windGust ? ` gusting ${Math.round(m.wgst ?? m.windGust)}` : ''} knots` : 'wind calm';
  const temp = m.temp == null ? 'temperature unavailable' : `temperature ${m.temp}, dew point ${m.dewp ?? 'unavailable'}`;
  const qnh = m.altim ?? m.qnhHpa ?? null;
  const pressure = qnh == null ? 'pressure unavailable' : pressurePhrase(region, qnh);
  // A model cannot establish an airport's actual runway in use.
  const activeRunway = m.modeled ? null : runway || selectRunwayFromWind(runways, { dir: Number(windDir), kt: windSpeed });
  const runwayText = activeRunway ? `runway ${activeRunway} in use` : 'runway in use not available';
  const weather = m.wxString ? ` ${m.wxString}.` : '';
  const cloudText = clouds.length ? clouds.join(', ') : 'no significant cloud';
  return `${m.modeled ? 'Modeled weather. ' : ''}Information ${String(information).toUpperCase()}. ${runwayText}. ${wind}. Visibility ${visibilitySpoken(m, region)}.${weather} ${cloudText}. ${temp}. ${pressure}.`;
}

const PHASE_STATIONS = {
  parked: 'Clearance', taxi: 'Ground', 'hold-short': 'Tower', takeoff: 'Tower', climb: 'Departure', cruise: 'Centre',
  descent: 'Centre', approach: 'Approach', goAround: 'Approach', landing: 'Tower', landed: 'Tower',
};

// Toy-simulator departure targets, not operational route/terrain clearances.
const SIMULATED_CLIMB = { c172: '5,000 feet', da40: '5,000 feet', f27: 'flight level 180', sf50: 'flight level 280', il76: 'flight level 330', sr71: 'flight level 600' };

/** Pure phase call builder for clearance, ground, tower and handoffs. */
export function buildPhaseMessage(phase, context = {}) {
  const region = regionOf(context.region), callsign = context.callsign || CALLSIGN, runway = context.runway || context.rwy || 'not assigned';
  const airport = context.airport || context.apt || 'the airport', qnh = context.qnhHpa == null ? '' : `, ${pressurePhrase(region, context.qnhHpa)}`;
  const altitude = context.altitude || SIMULATED_CLIMB[context.aircraft] || 'assigned altitude';
  const hold = region === 'FAA' ? 'position and hold' : 'line up and wait';
  if (context.goAround || context.missedApproach) return { station: 'Approach', text: `${callsign}, go around. Fly the published missed approach and contact approach.`, readback: `Going around, published missed approach, ${callsign}.` };
  const messages = {
    parked: { station: 'Clearance', text: `${callsign}, cleared to ${context.destination || airport} via ${context.route || 'flight planned route'}, runway ${runway}${qnh}.`, readback: `Cleared to ${context.destination || airport}, runway ${runway}, ${callsign}.` },
    taxi: { station: 'Ground', text: `${callsign}, taxi to runway ${runway} via ${context.taxiRoute || 'the published taxiway'}. Hold short runway ${runway}.`, readback: `Taxi runway ${runway}, hold short, ${callsign}.` },
    'hold-short': { station: 'Tower', text: `${callsign}, runway ${runway}, ${hold}.`, readback: `${hold} runway ${runway}, ${callsign}.` },
    takeoff: { station: 'Tower', text: `${callsign}, wind ${context.wind || 'calm'}, runway ${runway}, cleared for takeoff.`, readback: `Cleared for takeoff runway ${runway}, ${callsign}.` },
    climb: { station: 'Departure', text: `${callsign}, radar contact. Climb and maintain ${altitude}, proceed on course.`, readback: `Climb and maintain ${altitude}, ${callsign}.` },
    cruise: { station: 'Centre', text: `${callsign}, contact centre on the published frequency.`, readback: `Contact centre, ${callsign}.` },
    descent: { station: 'Centre', text: `${callsign}, descend via arrival, expect approach runway ${runway}${qnh}.`, readback: `Descend via arrival, expect runway ${runway}, ${callsign}.` },
    approach: { station: 'Approach', text: `${callsign}, cleared ILS approach runway ${runway}; contact tower.`, readback: `Cleared ILS runway ${runway}, ${callsign}.` },
    landing: { station: 'Tower', text: `${callsign}, wind ${context.wind || 'calm'}, runway ${runway}, cleared to land.`, readback: `Cleared to land runway ${runway}, ${callsign}.` },
    landed: { station: 'Tower', text: `${callsign}, welcome to ${airport}. Vacate when able and contact ground.`, readback: `Vacating when able, contact ground, ${callsign}.` },
  };
  return messages[phase] || null;
}

/** Small phase-keyed state machine; duplicate phase updates emit no duplicate radio call. */
export function advanceAtcPhase(state, phase, context = {}) {
  if (context.goAround || context.missedApproach) phase = 'goAround';
  const previous = state?.phase;
  if (previous === phase && !context.goAround && !context.missedApproach) return null;
  const message = buildPhaseMessage(phase, context);
  if (state) state.phase = phase;
  return message ? { ...message, phase, handoff: previous !== phase && PHASE_STATIONS[previous] !== PHASE_STATIONS[phase] } : null;
}

export function buildTrafficAdvisory(trafficList, ownship = {}) {
  const entries = trafficList instanceof Map ? [...trafficList.values()] : Array.from(trafficList || []);
  if (!Number.isFinite(ownship.lat) || !Number.isFinite(ownship.lon)) return null;
  let nearest = null;
  for (const aircraft of entries) {
    if (!Number.isFinite(aircraft.lat) || !Number.isFinite(aircraft.lon)) continue;
    const lat1 = ownship.lat * Math.PI / 180, lat2 = aircraft.lat * Math.PI / 180;
    const dy = (aircraft.lat - ownship.lat) * 111.32, dx = (aircraft.lon - ownship.lon) * 111.32 * Math.cos(lat1);
    const distance = Math.hypot(dx, dy);
    if (distance < 0.2 || distance > 20 || (nearest && distance >= nearest.distance)) continue;
    const bearing = (Math.atan2(dx, dy) * 180 / Math.PI + 360) % 360;
    const heading = Number.isFinite(ownship.heading) ? ownship.heading : 0;
    const relativeBearing = ((bearing - heading) % 360 + 360) % 360;
    const clock = Math.round(relativeBearing / 30) % 12 || 12;
    nearest = { aircraft, distance, clock };
  }
  if (!nearest) return null;
  const relativeFeet = Math.round(((nearest.aircraft.alt || 0) - (ownship.alt || 0)) * 3.28084 / 100) * 100;
  const relative = relativeFeet === 0 ? 'same altitude' : `${Math.abs(relativeFeet)} feet ${relativeFeet > 0 ? 'above' : 'below'}`;
  return `Traffic ${nearest.clock} o'clock, ${Math.round(nearest.distance * 0.539957)} miles, ${relative}.`;
}

export function buildReadback(message, callsign = CALLSIGN) {
  if (!message) return '';
  return message.readback || `${message.text.replace(new RegExp(callsign.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'g'), '').trim()}, ${callsign}.`;
}
