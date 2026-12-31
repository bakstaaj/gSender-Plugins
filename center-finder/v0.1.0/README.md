# Center Finder v0.1.0 — experimental test build
**Release package:** [Download Center Finder v0.1.0](https://github.com/bakstaaj/gSender-Plugins/releases/download/center-finder-v0.1.0/center-finder-v0.1.0.zip)

This plugin finds the XY center of a circle, axis-aligned rectangle, or oriented regular polygon using a 3D touch probe. It moves to the calculated center and sets G54 X/Y zero there. The initial bed or opening-bottom contact establishes G54 Z zero. Save existing G54 offsets before testing.

## Setup

1. Connect and home the controller in gSender. Verify the probe signal and enter the ball diameter and usable shaft length. A homed machine with positive-up Z, compatible GRBL probe reports, and correct controller travel settings is required.
2. Select inside or outside, the shape, approximate X and Y bounds, and the number of probes. Circles and rectangles default to four; polygons default to their number of sides and require at least that many probes. Additional rectangle samples repeat the four cardinal directions. For a regular polygon, enter its side count and the angle of an outward face normal from +X. An inaccurate orientation can produce an incorrect result.
3. For outside probing, place the probe at the front center over exposed bed, at least one diameter in front of the part. For inside probing, place it inside the opening, over its bottom, approximately centered. The initial downward probe must be able to reach the bed or bottom.
4. Raise the probe to a starting Z that clears the entire part and all fixtures along every planned XY move. The plugin cannot detect overhanging fixtures ahead of a rapid move. Select Start Probe and complete the probe-signal test.

The polygon face-normal angle describes the direction perpendicular to a flat face. Use 0° when one outward face normal points toward +X, or 90° when one points toward +Y. The calculation uses this orientation to associate contacts with faces; it does not measure orientation automatically.

The initial touch establishes Z0. Side probing is at 1D above that contact. For an inside opening, after each side contact the probe releases and returns to the starting XY at that same 1D height before probing the next side. For outside probing, between samples the probe raises to its travel Z, moves in XY, then uses a probing move to descend. Travel Z is the starting height unless that is too close to the reported upper Z limit; in that case it is limited to 0.51 mm below the limit. Verify that this slightly lower height clears the part and fixtures before starting. If an outside descent touches early, that contact becomes the reference for subsequent probing heights and the probe retracts to 1D above it. After the final contact, the probe returns to travel Z, moves to the calculated center, and sets G54 X0 Y0 while preserving Z.

The bounds and orientation guide the probe paths. A missed contact, invalid travel, probe fault, or unsuitable starting height stops the workflow. During a scan G54 is first changed to the initial probe contact, so an interrupted scan can leave G54 changed. The Stop button stops after the current move; use the machine's physical stop for an emergency.

**Testing status:** Automated geometry and workflow tests pass. Inside and outside circle scans were exercised in the plugin simulator from the upper Z limit, including the capped travel height, move to center, and X/Y zero. The inside test also checked that the probe remains at its probing height between contacts. The plugin has not been validated with a physical probe or CNC machine. Supervise testing closely with the physical stop accessible and verify the resulting coordinates independently before machining.
