// Route waypoints, active legs, direct-to, arrivals and sequencing for LNAV/ILS guidance.
// Strict TypeScript contract; src/nav.js re-exports this module for every .js/.mjs importer.
import { D2R, bearing, greatCircleLeg, haversine } from './geo.js';

export interface NavPosition { lat: number; lon: number; }
export interface GroundVelocity { x: number; z: number; }

export interface NavFix extends NavPosition { name: string; }

export interface NavRunwayEnd { ident: string; start: NavPosition; hdg: number; elev: number; }

export interface NavRunway {
  len: number;
  ends: Record<string, NavRunwayEnd>;
  ap: { ident: string };
}

export interface NavArrival { rwy: NavRunway; end: string; }

export interface NavUpdate {
  valid: boolean;
  routeComplete: boolean;
  routeActive: boolean;
  ident: string;
  brgDeg: number;
  distNm: number;
  course: number;
  xtkNm: number;
  ilsValid: boolean;
  ilsId: string | null;
  locDev: number;
  gsDev: number;
  lnavHdg: number | null;
  locHdg: number | null;
  gsVs: number | null;
  gsSignal?: boolean;
  ilsIdent?: string;
  thrDist?: number;
  agl?: number;
  locXtk?: number;
  turnInS?: number | null;
  turnDeg?: number;
  turnRadiusNm?: number;
}

const gT = (s: number): number => ((s + 540) % 360) - 180,
  cm = (s: number, t: number, e: number): number => Math.min(e, Math.max(t, s));
class Navigation {
  wps: NavFix[] = [];
  active = 0;
  legStart: NavPosition | null = null;
  done = false;
  terminalCourse: number | null = null;
  sequenced: string | null = null;
  arrival: NavArrival | null = null;
  locCap = false;
  gsCap = false;
  listeners: Array<() => void> = [];
  onChange(t: () => void): void {
    this.listeners.push(t);
  }
  changed(): void {
    this.listeners.forEach((t) => t());
  }
  add(t: NavFix, e?: number): void {
    const append = e === undefined || e >= this.wps.length;
    if (this.done && append) {
      // Extending a finished route creates a new active leg from wherever
      // the aircraft is now, not a second trip to the completed fix.
      this.active = this.wps.length;
      this.legStart = this.sequenced = this.terminalCourse = null;
    }
    this.done = false;
    if (append) { if (!this.wps.length) this.legStart = null; this.wps.push(t); }
    else {
      const n = Math.max(0, e as number);
      (this.wps.splice(n, 0, t), n <= this.active && this.active++);
    }
    this.changed();
  }
  remove(t: number): void {
    if (t < 0 || t >= this.wps.length) return;
    this.done = false;
    const [e] = this.wps.splice(t, 1);
    (t < this.active
      ? (this.active--, this.active === 0 && (this.legStart = { lat: e.lat, lon: e.lon }))
      : t === this.active && (this.legStart = null),
      this.active >= this.wps.length && (this.active = Math.max(0, this.wps.length - 1)),
      this.changed());
  }
  move(t: number, e: number): void {
    const n = t + e;
    n < 0 ||
      n >= this.wps.length ||
      ((this.done = false), ([this.wps[t], this.wps[n]] = [this.wps[n], this.wps[t]]),
      this.active === t ? (this.active = n) : this.active === n && (this.active = t),
      this.changed());
  }
  clear(): void {
    ((this.wps = []), (this.active = 0), (this.legStart = null), (this.done = false), (this.sequenced = null), this.changed());
  }
  directTo(t: NavFix, e: NavPosition): void {
    ((this.done = false), (this.sequenced = null), (this.wps = [t]), (this.active = 0), (this.legStart = { ...e }), this.changed());
  }
  setArrival(t: NavRunway | null, e: string): void {
    ((this.arrival = t ? { rwy: t, end: e } : null), (this.locCap = this.gsCap = false), this.changed());
  }
  activate(t: number, e: NavPosition): void {
    if (!this.wps.length) return;
    ((this.done = false), (this.sequenced = null), (this.active = cm(t, 0, this.wps.length - 1)), (this.legStart = { ...e }), this.changed());
  }
  totalNm(t: NavPosition): number {
    if (this.done) return 0;
    let e = 0,
      n: NavPosition = t;
    for (let i = this.active; i < this.wps.length; i++)
      ((e += haversine(n.lat, n.lon, this.wps[i].lat, this.wps[i].lon)), (n = this.wps[i]));
    return e / 1852;
  }
  update(t: NavPosition, e: number, n: number, bankDeg?: number, approachVelocity?: GroundVelocity): NavUpdate {
    const i: NavUpdate = {
      valid: false,
      routeComplete: !!this.done,
      routeActive: false,
      ident: '',
      brgDeg: 0,
      distNm: 0,
      course: 0,
      xtkNm: 0,
      ilsValid: false,
      ilsId: null,
      locDev: 0,
      gsDev: 0,
      lnavHdg: null,
      locHdg: null,
      gsVs: null,
    };
    if (this.wps.length) {
      !this.legStart && (this.legStart = { lat: t.lat, lon: t.lon });
      const r = this.wps[this.active],
        a = this.legStart || (this.active > 0 ? this.wps[this.active - 1] : t),
        leg = greatCircleLeg(a, r, t),
        l = leg.course,
        h = haversine(t.lat, t.lon, r.lat, r.lon),
        u = bearing(t.lat, t.lon, r.lat, r.lon),
        p = leg.crossTrack,
        v = leg.remaining,
        y = (n * n) / (9.80665 * Math.tan((bankDeg ?? (n > 340 ? 35 : 25)) * D2R)),
        x = this.wps[this.active + 1],
        g = x ? Math.abs(gT(bearing(r.lat, r.lon, x.lat, x.lon) - leg.endCourse)) : 0,
        _ = x ? Math.min(Math.max(1e3, y * Math.tan((Math.min(150, g) * D2R) / 2)), Math.max(300, 0.5 * Math.min(haversine(r.lat, r.lon, x.lat, x.lon), leg.length))) : 300;
      i.turnInS = x && g > 8 ? Math.max(0, (h - _) / Math.max(n, 1)) : null; i.turnDeg = x ? g : 0; i.turnRadiusNm = y / 1852;
      !this.done && (h < _ || v < 0)
        ? x
          ? (this.active++, (this.legStart = { lat: r.lat, lon: r.lon }), this.changed(), (this.sequenced = r.name))
          : ((this.done = true), (this.terminalCourse = l), (this.sequenced = r.name + ' (end of route)'))
        : null;
      const w = Math.max(25, (y / Math.max(n, 1)) * 0.6);
      // A final fix is complete on close capture OR passing its perpendicular
      // great-circle plane, even after a lateral miss. Latch the local heading
      // for the intended straight terminal handoff; never chase behind us.
      ((i.lnavHdg = this.done ? this.terminalCourse : (l - Math.atan2(p, n * w) / D2R + 360) % 360),
        Object.assign(i, { valid: !this.done, routeActive: !this.done, routeComplete: !!this.done, ident: r.name, brgDeg: u, distNm: this.done ? 0 : h / 1852, course: l, xtkNm: p / 1852 }));
    }
    if (this.arrival) {
      const { rwy: r, end: a } = this.arrival,
        l = r.ends[a],
        h = l.start,
        u = l.hdg,
        f = haversine(t.lat, t.lon, h.lat, h.lon),
        d = bearing(h.lat, h.lon, t.lat, t.lon) * D2R,
        p = u * D2R,
        v = f * Math.cos(d - p),
        y = f * Math.sin(d - p),
        x = r.len + 300 - v,
        g = 300 - v,
        _ = -Math.atan2(y, x) / D2R,
        w = Math.atan2(e - l.elev - 4, Math.max(1, g)) / D2R - 3;
      // Physical runway/end identity, independent of signal coverage and route-fix labels.
      // Geometry also distinguishes relocated/edited runways with the same displayed ident.
      i.ilsId = JSON.stringify([r.ap.ident, l.ident, h.lat, h.lon, u, l.elev, r.len]);
      if (x > 0 && f < 46e3 && Math.abs(_) < 18 && v < r.len) {
        ((i.ilsValid = true),
          (i.locDev = _),
          (i.gsDev = g > 0 ? w : 0),
          (i.ilsIdent = r.ap.ident + ' ' + l.ident),
          (i.locHdg = (u + cm(-Math.atan2(y, n * 45) / D2R, -25, 25) + 360) % 360));
        const slope = Math.tan(3 * D2R);
        const S = l.elev + 4 + Math.max(0, g) * slope;
        i.gsVs = -n * slope + (S - e) * 0.06;
        if (approachVelocity) {
          // The 737's synthetic 3° glide path crosses the threshold 50 ft
          // above runway elevation. Only closure along the runway drives the
          // feed-forward sink rate; a crosswind or intercept is not closure.
          const closure = approachVelocity.x * Math.sin(p) - approachVelocity.z * Math.cos(p);
          const thresholdHeight = 50 * 0.3048;
          const distance = -v + thresholdHeight / slope;
          i.gsSignal = distance > 0 && Number.isFinite(closure) && closure > 10;
          i.gsDev = i.gsSignal ? Math.atan2(e - l.elev, distance) / D2R - 3 : 0;
          i.gsVs = i.gsSignal ? -closure * slope + (l.elev + distance * slope - e) * 0.045 : null;
        }
        (
          (i.thrDist = -v),
          (i.agl = e - l.elev),
          (i.locXtk = y),
          i.valid ||
            Object.assign(i, {
              valid: true,
              ident: i.ilsIdent,
              brgDeg: bearing(t.lat, t.lon, h.lat, h.lon),
              distNm: f / 1852,
              course: u,
              xtkNm: y / 1852,
            }));
      }
    }
    return i;
  }
}

export { Navigation };
