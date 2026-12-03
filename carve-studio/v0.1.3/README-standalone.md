# Carve Studio Standalone

This is the standalone browser build of Carve Studio. It runs without gSender and saves project, vector, and G-code files through browser downloads. Projects and preferences are stored in this browser's local storage.

**Live app:** [carve-studio.app](https://carve-studio.app) · **Download:** [Standalone package](https://github.com/bakstaaj/gSender-Plugins/releases/download/carve-studio-standalone-v0.1.3/carve-studio-standalone-v0.1.3.zip)

## Run it

Serve the contents of this folder from any static web server, then open its `index.html` URL. For a quick local preview with Node.js, run `npm run preview:standalone` from the source folder after building.

The included `Welcome.carve` example loads on first visit. Use **Open project** and **Save project** to move `.carve` project files between browsers.

Standalone mode does not connect to gSender, send G-code to the gSender visualizer or Surface Height Map plugin, or read machine travel limits. Download the generated `.nc`/G-code file and load it into your preferred sender or simulator.

## Build

From this directory, run `npm install` followed by `npm run build:standalone`. The static site is written to `standalone-web/` and is independent from the gSender plugin output in `ui/`.

## Cloudflare hosting

This build is configured as a Cloudflare Worker with Static Assets. After authenticating Wrangler with the Cloudflare account, `npm run deploy:cloudflare` rebuilds and deploys the app to `carve-studio.app` and its `workers.dev` address.
