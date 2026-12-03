// Activation only: spawn/physics/loading policy remains in main.js.
// Strict TypeScript contract; src/flight-lifecycle.js re-exports this module for every .js/.mjs importer.

export interface FlightLifecycleDocument {
  readonly body: { classList: { remove(name: string): void } };
}

export interface ActivateFlightDeps {
  readonly document: FlightLifecycleDocument;
  readonly state: { setup: unknown; started: boolean };
  readonly controls: { enabled: boolean };
  readonly cmap: { readonly visible: boolean; toggle(visible: boolean): void };
  readonly settings: { readonly cmap?: boolean };
  readonly logbook: { begin(setup: unknown): void };
  readonly renderLogbook: () => void;
  readonly openSheet: (id: string | null) => void;
  readonly placeAircraftPicker: () => void;
  readonly syncStripH: () => void;
  readonly toast: (message: string) => void;
}

export function activateFlight(deps: ActivateFlightDeps): void {
  const { document, state, controls, cmap, settings, logbook, renderLogbook, openSheet, placeAircraftPicker, syncStripH, toast } = deps;
  logbook.begin(state.setup); renderLogbook();
  if (settings.cmap !== false && !cmap.visible) cmap.toggle(true);
  document.body.classList.remove('intro'); state.started = true; controls.enabled = true;
  openSheet(null); placeAircraftPicker(); syncStripH();
  toast('W/S pitch · A/D roll (steer the nose wheel on the ground) · ? all keys');
}
