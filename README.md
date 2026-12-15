<div align="center">

# Earthwing

**Browser flight simulation · real-world scenery · seven flyable aircraft**

[![Play Earthwing](https://img.shields.io/badge/PLAY-EARTHWING-1677ff?style=for-the-badge)](https://earthwing.pages.dev/) [![WebGL 2](https://img.shields.io/badge/Renderer-WebGL%202-23354d?style=for-the-badge)](#start-flying)

[Flight deck](#aircraft-in-the-live-simulator) · [Systems](#simulation-stack) · [Development](#run-the-repository-locally)

</div>

Earthwing is a browser flight simulator. Pick an aircraft, start on a real runway or on final approach, and fly over satellite imagery and terrain. No install or account is needed to play.

**[Play Earthwing](https://earthwing.pages.dev/)** · [Blackbird mirror](https://sr71-blackbird.pages.dev/) · [Discord](https://discord.gg/weP7fUzyyn)

[![SR-71 Blackbird flying over the Grand Canyon in Earthwing](docs/earthwing.gif)](https://earthwing.pages.dev/)

## Start flying

1. Open Earthwing in a desktop browser with **WebGL 2**.
2. Pick an aircraft, then choose an airport, runway, start position and weather. For a quick flight, use **Just fly**.
3. Select **Start flight**. Open the in-game controls for your current key bindings and aircraft-specific systems.

## Aircraft in the live simulator

| Aircraft | What to try |
| --- | --- |
| Diamond DA40 and Cessna 172 | Pattern work, navigation and short finals |
| Cirrus Vision Jet | Single-engine jet flying |
| Fokker F27 Friendship | Turboprop regional flying and cockpit systems |
| Ilyushin Il-76 | Heavy-jet departures and approaches |
| SR-71 Blackbird | High-altitude, high-speed flight |
| F/A-18C Hornet | Eight liveries, clickable cockpit controls, independent engine starts and modeled HUD and displays |

## Simulation stack

| Layer | Implementation |
| --- | --- |
| Flight dynamics | Fixed-step simulation with aircraft-specific controls, engines, fuel and ground contact. The Hornet uses blade-element aerodynamics and load-command pitch in clean flight. |
| World | Georeferenced terrain and satellite imagery, runway selection, time of day and weather. |
| Rendering | Three.js/WebGL 2, animated aircraft geometry, cockpit canvas displays, cloud shading and condition-based airflow effects. |
| Runtime | Vite frontend, JavaScript and selected Rust/WASM physics kernels; Cloudflare Pages hosts the live build. |

## Release highlights

- **Hornet flight and cockpit:** Tuned runway rotation, approach trim and taxi steering. Corrected aircraft scale, folding wings and runway tire contact. Added clickable switches, a combiner HUD, and navigation, engine and fuel displays.
- **Weather and visuals:** Scattered clouds have more gaps and less opacity without thinning dense overcast. Added condition-based wing vapor and contrails, aligned afterburner plumes, and restored native-resolution Hornet paint maps.
- **Setup and performance:** Redesigned aircraft and weather selection. Reduced exterior rendering work by skipping distant cockpit detail and staggering cockpit display updates. A hosted software-WebGL runway check dropped from 1,086 to 371 draw calls; this was not an FPS benchmark.

These are simulator implementations, not certified aircraft models or training procedures. The aircraft list above describes the **hosted build**; this repository may not contain all of its assets or features.

## Run the repository locally

Install Node.js 24, then run:

```sh
npm ci
npm run fetch:f18c:runtime
npm run dev
```

`npm run fetch:f18c:runtime` downloads the F/A-18C Hornet models, native-resolution liveries and audio into `public/models/f18c/` (use `npm run fetch:f18c` to also fetch the test audition clips needed by `npm test`).

Open the local URL printed by Vite. Use `npm test` for the repository tests and `npm run build` to build into `dist/`. If a model or scenery asset is absent from the checkout, use the hosted simulator to try that feature.

## Display defaults and local data

The render-resolution slider defaults to **100%** (75–250%) and **Ultra** is the default preset for a new profile. Preset and render scale change only when you select them; saved manual choices are retained. **Local logbook** entries, settings and key bindings stay in your browser.

## Imagery sources

<details>
<summary>Where the imagery comes from</summary>

`src/imagery-sources.js` picks the first source whose area and zoom range contain a terrain tile; city sources come before
the state or national layer they sit in. A tile a source fails on (HTTP error, CORS), has no data for (404) or leaves blank
(transparent, white, black or one flat colour) is taken from the next source covering it, then from Esri. Elsewhere the
imagery is Esri World Imagery (© Esri, Maxar, Earthstar Geographics and the GIS User Community); at zoom 15-20, inside the
areas listed in `public/data/wayback.json`, an Esri World Imagery Wayback release is used instead (Esri World Imagery
Wayback, same credit). Tiles are 256 px; the finest zoom is reached by the 512 px upgrade of zoom-20 tiles (graphics
Normal and up).

| Source | Area | Zoom | Attribution |
|---|---|---|---|
| `lu` | Luxembourg | 13-21 | © Administration du cadastre et de la topographie (ACT), geoportail.lu |
| `thr` | Paris, Marseille, Le Havre | 13-21 | © IGN |
| `lyon23` | Lyon | 15-21 | Métropole de Lyon |
| `rennes21` | Rennes | 15-20 | Rennes Métropole |
| `ge24` | Geneva canton | 15-21 | Données SITG |
| `bs23` | Basel-Stadt | 15-20 | Quelle: Geodaten Kanton Basel-Stadt |
| `ign` | France | 13-19 | IGN France (Licence Ouverte) |
| `koeln` | Cologne | 15-21 | Stadt Köln |
| `rvr` | Ruhr | 15-21 | Regionalverband Ruhr |
| `nrw_dop` | North Rhine-Westphalia | 13-21 | © Geobasis NRW |
| `berlin` | Berlin | 13-20 | Senatsverwaltung für Stadtentwicklung, Bauen und Wohnen Berlin / TrueDOP 2024 |
| `hh` | Hamburg | 13-20 | Freie und Hansestadt Hamburg, LGV |
| `sh` | Schleswig-Holstein | 13-20 | © GeoBasis-DE/LVermGeo SH/CC BY 4.0 |
| `bw` | Baden-Württemberg | 13-20 | LGL-BW (2026) Datenlizenz Deutschland – Namensnennung – Version 2.0, www.lgl-bw.de |
| `hessen` | Hesse | 13-20 | Geobasisdaten © HVBG |
| `sl` | Saarland | 13-20 | © LVGL Saarland, dl-de/by-2-0 |
| `wien_lb` | Vienna | 13-21 | Datenquelle: Stadt Wien – data.wien.gv.at |
| `vogis10` | Vorarlberg | 13-21 | Datenquelle: Land Vorarlberg – data.vorarlberg.gv.at |
| `by` | Bavaria | 13-20 | Bayerische Vermessungsverwaltung (CC BY 4.0) |
| `rlp` | Rhineland-Palatinate | 13-20 | GeoBasis-DE / LVermGeoRP (dl-de/by-2.0) |
| `be_bxl` | Brussels | 13-21 | UrbIS © CIRB |
| `vl_omw` | Flanders | 13-20 | © Digitaal Vlaanderen |
| `be_wal` | Wallonia | 13-20 | Source : Service public de Wallonie (SPW) |
| `cz` | Czechia | 13-20 | ČÚZK Czechia (CC BY 4.0) |
| `bz` | South Tyrol | 13-20 | Provincia autonoma di Bolzano |
| `act3857` | Australian Capital Territory | 13-21 | CCBY – Australian Capital Territory and Aerometrex |
| `nsw` | New South Wales | 13-21 | NSW Spatial Services (CC BY 4.0) |
| `ch` | Switzerland | 13-20 | swisstopo (SWISSIMAGE, open government data) |
| `nl` | Netherlands | 13-21 | PDOK Netherlands (CC BY 4.0) |
| `at` | Austria | 13-19 | basemap.at Austria (CC BY 4.0) |
| `jp` | Japan | 13-18 | Geospatial Information Authority of Japan |
| `madrid_ayto` | Madrid city | 15-20 | Origen de los datos: Ayuntamiento de Madrid |
| `icgc_orto` | Catalonia | 13-20 | Institut Cartogràfic i Geològic de Catalunya (ICGC) |
| `es` | Spain | 13-20 | PNOA cedido por © Instituto Geográfico Nacional |
| `pt_2025` | mainland Portugal | 13-20 | Direção-Geral do Território |
| `plwHighResolution` | Poland (z20-21) | 20-21 | Źródło: GUGiK (geoportal.gov.pl) |
| `pl` | Poland | 13-19 | Źródło: GUGiK (geoportal.gov.pl) |
| `ee` | Estonia | 13-18 | Maa- ja Ruumiamet |
| `gbg21` | Gothenburg | 15-20 | Göteborgs Stad |
| `bologna26` | Bologna | 15-21 | Comune di Bologna |
| `ky3` | Kentucky | 13-20 | KyFromAbove |
| `ky2` | Kentucky (Phase 3 gaps) | 13-20 | KyFromAbove |
| `dc25` | Washington DC | 13-21 | Government of the District of Columbia, OCTO |
| `pa2123` | Pennsylvania | 13-20 | PEMA, via PASDA |
| `ct23` | Connecticut | 13-20 | CT ECO |
| `bog25` | Bogotá | 14-21 | SDP / SIGLA S.A.S. / IDECA – UAECD |
| `ont2327` | southern Ontario (not Toronto, Ottawa) | 13-20 | © King's Printer for Ontario, 2024 |
| `qcwmts` | southern Québec | 13-21 | © Gouvernement du Québec – MRNF |
| `uyurb` | Uruguay towns | 15-21 | IDEuy – AGESIC, Licencia de Datos Abiertos – Uruguay |
| `tas_AerialPhoto2024` | Tasmania (2024 captures) | 15-20 | CC BY 3.0 AU © State of Tasmania |
| `qld21` | Queensland urban footprints | 17-20 | © State of Queensland (CC BY 4.0); © Planet Labs Netherlands B.V. reproduced under licence from Planet and Geoplex, all rights reserved |


</details>

## License and credits

See [LICENSE](LICENSE) for project terms and [NOTICE.md](NOTICE.md) for asset credits and separate third-party terms. See [CHANGELOG.md](CHANGELOG.md) for earlier releases.

Scenery © Esri, Maxar, Earthstar Geographics (and Esri World Imagery Wayback), OpenAerialMap contributors (CC BY 4.0), plus the official orthophoto services listed under *Imagery sources* · Terrain © Mapzen / AWS Terrain Tiles · Airports and navaids © OurAirports (public domain) · US waypoints: FAA CIFP (public domain, not for navigation) · Runway geometry © OpenStreetMap contributors (ODbL) · Buildings © Overture Maps Foundation (ODbL; includes OpenStreetMap, Google Open Buildings CC BY 4.0, Microsoft Building Footprints ODbL), fallback OpenMapTiles via OpenFreeMap · Charts © FAA.
