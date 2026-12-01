# Blackbird Owner / Earthwing - full private package

This is one complete ZIP, not an overlay or a set of parts. Extract once into an empty directory. All project source, aircraft assets, audio, tools, and notices are included under `blackbird-owner/`. `SHA256SUMS.txt` at the top level covers every project file; on Linux, run `sha256sum -c SHA256SUMS.txt` from the extraction directory.

From `blackbird-owner/`, use Node.js 24 or newer:

```sh
npm ci
npm ci --prefix tools/da40-tooling
npm test
npm run build
npm run dev -- --host 127.0.0.1
```

The second install is for the full regression suite. Dependencies, generated `dist/`, deployment state, Git history, and deployment credentials are not bundled. Use the local server, not a direct `file://` open. In Flight setup you can select the SR-71 and **Start in SR-71 cockpit**, or use the **Cockpit** icon to switch views.

## What's new

This is the updated Blade Element Theory (BET) owner source (`index-BdIPoSR-.js` / `main-CZxdzhLi.js`). All seven aircraft (`SR-71A`, `C172SP`, `DA40 NG`, `F27`, `SF50`, `Il-76`, `A380X`) now run through the multi-strip Blade Element Theory solver (`src/bet-engine.js`, `src/bet-airfoils.js`, `src/bet-aircraft.js`) with Reynolds-interpolated 360-degree airfoil polars, compressibility and transonic/supersonic wave drag, swept-wing sideslip-roll coupling, lagged tail downwash, Wieselsberger ground effect, and BEMT propeller forces/moments. The 197-script suite (including `test/bet-test.mjs`) and production Vite build passed; browser smoke was not run in this environment due to no installed Chromium binary.

The DA40 corresponding source for the included build assets is in `public/models/da40/source/` and is linked by its notice. `RELEASE-STATUS.md` records an earlier baseline only.

The original `LICENSE` and `NOTICE.md` are unchanged. This archive is for private owner use and includes third-party material not cleared for public redistribution. Do not upload this ZIP to GitHub, a public site or a public file host. No separate parts are needed.
