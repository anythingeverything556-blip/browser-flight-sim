# Earthwing Crash & Imagery Streaming Hotfix Release (2026-12-05)

Public-safe diff against `anythingeverything556-blip/browser-flight-sim@9ba65e9` (27 modified, 5 added files).
Live deployments:
- https://earthwing.pages.dev (https://d5044652.earthwing.pages.dev)
- https://sr71-blackbird.pages.dev (https://4e7e525c.sr71-blackbird.pages.dev)

## Fixes Included
- **Instant, pre-warmed crashes (`src/main.js`):** Restored synchronous `Wreck` import and `crash: crashWarmSetup` in `warmArgs()` so crash shaders compile before flight and impact triggers `wreck.start()` synchronously with zero hang or missing fragments/audio.
- **Full-speed base imagery streaming (`src/terrain.js`, `src/main.js`):** Removed the 1-tile/frame throttle on 256×256 base imagery tiles (restoring 4–5 tiles/frame within the existing 2 ms / 1.5 MiB upload budget) while keeping 1/frame pacing only for heavy >=512 px mipmap uploads and never blocking `reusePhotoDetail` or buildings on normal 256×256 tiles.
- **Preload-safe off-thread airports parsing (`src/airportdb.js`):** Consumes `<link rel="preload" href="data/airports.json">` on the main thread and transfers the ArrayBuffer zero-copy to the Worker for off-thread JSON parsing (eliminating double fetch).
