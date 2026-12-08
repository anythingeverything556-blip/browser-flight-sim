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
npm run dev
```

Open the local URL printed by Vite. Use `npm test` for the repository tests and `npm run build` to build into `dist/`. If a model or scenery asset is absent from the checkout, use the hosted simulator to try that feature.

## License and credits

See [LICENSE](LICENSE) for project terms and [NOTICE.md](NOTICE.md) for asset credits and separate third-party terms. See [CHANGELOG.md](CHANGELOG.md) for earlier releases.
