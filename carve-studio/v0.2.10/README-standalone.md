# Carve Studio Standalone

This is the standalone browser build of Carve Studio. It runs without gSender and saves project, vector, and G-code files through browser downloads. Projects and preferences stay in this browser; signing in does not upload them. Tool libraries are stored locally and separated by signed-in account.

**Live app:** [carve-studio.app](https://carve-studio.app) · **Download:** [Standalone package](https://github.com/bakstaaj/gSender-Plugins/releases/download/carve-studio-standalone-v0.2.10/carve-studio-standalone-v0.2.10.zip)

## Run it

Serve the contents of this folder from any static web server, then open its `index.html` URL. For a quick local preview with Node.js, run `npm run preview:standalone` from the source folder after building.

Imported SVG and DXF objects stay selected and, with **Scale to fit stock** enabled, fit inside the stock with a 5% margin. In the selection panel, enter X/Y, width, height, or rotation and commit the field to apply the edit. **Maintain proportions** links the width and height edits. The toolbar rotates by 90° around the selection center; selection-panel flips also use that center.

The included `Welcome.carve` example loads on first visit. Use **Open project** and **Save project** to move `.carve` project files between browsers.

The Tool Library includes a default **T99 Custom Bit** and lets you add custom router-bit presets. Selecting a tool fills its applicable rates and pass depth in the toolpath panel; edits are saved with that project and do not change the library preset. Custom Edge Forming uses the selected custom bit's tool number and diameter for its outside spiral path; set the cut depth and shared feeds and speeds in the Edge Forming panel.

Edge Forming includes **Finish to full stock depth**, enabled by default. It adds a final contour finish to the bottom of the stock, with holding tabs applied when they are enabled. Turn it off to end at the selected profile depth.

Standalone mode does not connect to gSender, send G-code to the gSender visualizer or Surface Height Map plugin, or read machine travel limits. Download the generated `.nc`/G-code file and load it into your preferred sender or simulator.

Before importing, Carve Studio warns about unsupported DXF entities, multi-subpath SVG paths, unreadable paths, and invalid coordinates. Classic R10 2D DXF polylines are imported; 3D, mesh, and polyface polylines are skipped.

Toolpath generation shows an animated spinner and progress bar before and while processing, and disables the other Generate buttons until it finishes. V Groove can also trace selected SVG/DXF vectors directly at a constant depth.

## Accounts and trial

Open **Account** to create an account or sign in with a six-digit code sent to your email. The first verified sign-in starts a 14-day trial. After the trial, project editing and local saves remain available, but generating and exporting G-code requires an active license. SVG and DXF imports also require a registered license during the trial.

After purchase, sign in with the email address assigned to your Carve Studio license and enter the code from the license email. Payment is handled separately; license codes are issued manually. Accounts store the email, trial dates, and license association. Projects and tool libraries remain in local browser storage and do not sync between browsers.

## Build

From this directory, run `npm install` followed by `npm run build:standalone`. The static site is written to `standalone-web/` and is independent from the gSender plugin output in `ui/`.

## Cloudflare hosting

This build is configured as a Cloudflare Worker with Static Assets. After authenticating Wrangler with the Cloudflare account, `npm run deploy:cloudflare` rebuilds and deploys the app to `carve-studio.app` and its `workers.dev` address.
