# Time, sky, and weather

Open **Weather → Local solar time** in flight. Set the time with the slider, or choose **Dawn**, **Noon**, **Afternoon**, **Sunset**, or **Night**. Dawn and sunset use the aircraft's latitude and the simulation date; a shortcut is unavailable when the Sun never crosses that elevation. The clock is local solar time, not a civil time zone.

Enable **Run day/night cycle**, or select a clock speed to start it. The 1× setting uses normal flight time; 60×, 600×, and 1200× show one full day in 24 minutes, 2 minutes 24 seconds, and 72 seconds at normal flight speed. Changing the clock does not change aircraft speed, flight dynamics, or weather-report time. Pause also holds the clock. Crossing midnight advances the simulation date so the lunar phase keeps progressing.

The simulator estimates the Sun and Moon from a reference simulation date; the Moon has a changing phase, not a fixed opposite-Sun placement. The modeled stars and night brightness react to twilight and clouds. This is a visual approximation, not a current real-world sky or a celestial-navigation aid.

Weather presets and opt-in METAR remain separate from the clock. Cloud cover, cloud lighting, lower-atmosphere haze, rain and the surface fog veil are now presented separately. Rain fades out at the modeled cloud top. Volumetric clouds use the existing Normal/High/Ultra path; Low uses cheaper sprites and an overcast layer. Actual airport visibility remains labeled as reported or modeled: the manual visibility control is still a render setting. No new packages, texture downloads, paid services, or aircraft assets are required.

For maintainers: run `npm test` and `npm run build` in the original owner project after applying the patch. For the full suite use both locked install sets (`npm ci` and `npm ci --prefix tools/da40-tooling`). Native Chrome comparison script: `node tools/weather-visual-qa.mjs` after a build, with Chrome and a visible Linux display for the screenshot evidence. `WEATHER_DIST`, `WEATHER_OUT`, `WEATHER_MODES`, `WEATHER_GFX`, `WEATHER_HEADLESS` and `CHROME_PATH` are optional test-only overrides. It serves on loopback and does not publish the owner build.
