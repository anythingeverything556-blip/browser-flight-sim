// The aircraft the simulator can fly. The choice is read once at load (settings.aircraft, or ?aircraft= in the address) and the page reloads on
// a switch: the flight model, the 3D model, the cockpit and the sounds are built for one aircraft at a time.
// Strict TypeScript contract; src/aircrafts.js re-exports this module so every .js/.mjs importer keeps working.

export type AircraftId = 'sr71' | 'c172' | 'da40' | 'sf50' | 'f27' | 'il76' | 'f18c' | 'b738';

export interface AircraftSpec {
  readonly id: AircraftId;
  readonly name: string;
  readonly short: string;
  readonly model: string;
  readonly blurb: string;
  /** [label, value] pairs shown on the launch card. */
  readonly stats: readonly (readonly [string, string])[];
}

export type AircraftChoiceSettings = { aircraft?: unknown } | null | undefined;

export const AIRCRAFT_TYPES: Readonly<Record<AircraftId, AircraftSpec>> = {
  b738: {
    id: 'b738', name: 'Boeing 737-800 · experimental', short: '737-800', model: 'b738/PMDG_738NG3_BW_LOD0.gltf',
    blurb: 'Work-in-progress exterior and estimated flight model. Cockpit, aircraft systems and original audio are incomplete; not for real-world use.',
    stats: [['Cruise', '≈ Mach 0.78'], ['Engines', '2 × CFM56'], ['Status', 'Experimental']],
  },
  f18c: {
    id: 'f18c', name: 'Boeing F/A-18C Hornet', short: 'F/A-18C', model: 'f18c/f18c-exterior.glb',
    blurb: 'Private, noncombat browser port of the DC Designs add-on. Original art and sound samples, estimated blade-element flight dynamics.',
    stats: [['Reference speed', 'Mach 1.7+'], ['Engines', '2 × F404'], ['Liveries', '8']],
  },
  sr71: {
    id: 'sr71', name: 'Lockheed SR-71A Blackbird', short: 'SR-71A', model: 'sr71/exterior/manifest.json',
    blurb: 'Mach 3.2 strategic reconnaissance jet. Two J58 turbo-ramjets with afterburner, 85,000 ft.',
    stats: [['Cruise', 'Mach 3.2'], ['Ceiling', '85,000 ft'], ['Crew', '2']],
  },
  c172: {
    id: 'c172', name: 'Cessna 172SP Skyhawk', short: 'C172SP', model: 'C172.glb',
    blurb: 'Four-seat high-wing trainer. 180 hp Lycoming IO-360, fixed-pitch propeller, flaps 0-30°, fixed gear.',
    stats: [['Cruise', '122 KTAS'], ['Stall', '48 KIAS'], ['Ceiling', '14,000 ft']],
  },
  da40: {
    id: 'da40', name: 'Diamond DA40 NG · G1000', short: 'DA40 NG', model: 'da40/da40-ng.glb',
    blurb: 'Four-seat composite trainer with the Austro AE300 diesel and fixed tricycle gear. Flight dynamics and G1000 displays are simplified, not the original FlightGear systems.',
    stats: [['Cruise', '154 KTAS'], ['Engine', '168 hp diesel'], ['Seats', '4']],
  },
  sf50: {
    id: 'sf50', name: 'Cirrus Vision Jet SF50 G3', short: 'SF50', model: 'SF50_fullres_v1.glb',
    blurb: 'Seven-seat single-engine personal jet. One Williams FJ33-5A turbofan, V-tail, retractable gear, flaps 0-15-39°, Perspective Touch+ flight displays.',
    stats: [['Cruise', '311-317 KTAS'], ['Ceiling', 'FL310'], ['Seats', '7 · 1 × FJ33-5A']],
  },
  f27: {
    id: 'f27', name: 'Fokker F27 Mk500', short: 'F27 Mk500', model: 'f27/f27-white-ext-v3.glb',
    blurb: 'Twin Rolls-Royce Dart turboprop. Original Benoît Gaurant white livery and English cockpit, prepared in the background. Simplified browser flight and systems; private noncommercial prototype only (original manual prohibits commercial/business/payware use).',
    stats: [['Normal cruise', '≈240 KTAS'], ['Engines', '2 × Dart'], ['Seats', '50']],
  },
  il76: {
    id: 'il76', name: 'Ilyushin Il-76MD-90A', short: 'Il-76', model: 'IL76_v6.glb',
    blurb: 'Four-engine heavy military transport. Four PS-90A-76 turbofans, slats and double-slotted flaps, spoilers, thrust reversers, 20-wheel gear and a rear cargo ramp.',
    stats: [['Cruise TAS', '750–780 km/h'], ['Payload', '60 t'], ['Ceiling', '12,200 m']],
  },
};

export function isAircraftId(value: unknown): value is AircraftId {
  return typeof value === 'string' && Object.hasOwn(AIRCRAFT_TYPES, value);
}

export function aircraftChoice(settings: AircraftChoiceSettings, search = '', fallback: AircraftId = 'da40'): AircraftId {
  let q: string | null = null;
  try { q = new URLSearchParams(search).get('aircraft'); } catch { /* no URL */ }
  const raw = q || (settings && settings.aircraft);
  const id = typeof raw === 'string' ? raw.toLowerCase() : '';
  return isAircraftId(id) ? id : fallback;
}
