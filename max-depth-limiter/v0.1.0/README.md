# Max Depth Limiter v0.1.0

**Download:** [max-depth-limiter-v0.1.0.zip](https://github.com/bakstaaj/gSender-Plugins/releases/download/max-depth-limiter-v0.1.0/max-depth-limiter-v0.1.0.zip)

Max Depth Limiter adds a control to the gSender Carve visualizer overlay and Tools page. After setting the material top to WPOS Z0 in gSender, move the tool or probe to the spoilboard and capture the controller's WPOS Z reading. The plugin measures the loaded stock's available depth from that second reading. Set the maximum cut depth and load a capped copy of an NC file into the visualizer. Adjustment buttons use **0.001 in** or **0.01 mm** increments. Positive values move the limit deeper; negative values move it shallower.

The plugin SDK cannot read the file that is already open in Carve. Load that NC file in the plugin, then apply the limit; the adjusted copy replaces the current visualizer job. The source file on disk is unchanged. **Read WPOS** captures the current WPOS Z only; it does not move the machine or run a probe cycle. Use gSender's normal jog or probing controls to position the tool/probe at the spoilboard first.

The tool rewrites explicit work-coordinate Z destinations that exceed the selected limit. It supports ordinary G20/G21, G90/G91, G0/G1/G2/G3, and standard drilling-cycle Z words. It assumes the material top is programmed as Z0. Units come from G20/G21; files without either code default to millimeters. It rejects probing cycles, macros/subprograms, machine-coordinate moves, coordinate resets, tool length compensation, and G28/G30 because their runtime Z position cannot be established by this version.

The loaded output is a new visualizer job; the source file on disk is not changed. Review the adjusted path in gSender before running it.

## Use

1. Choose **Load NC File** and select the program.
2. After setting the material top to WPOS Z0, position the tool or probe at the spoilboard and choose **Read WPOS**. The current Z reading sets Max Depth.
3. Adjust Max Depth with the numeric field or **− / +** buttons.
4. Choose **Apply to NC**. The adjusted program loads into the visualizer.

## Build

```sh
npm install
npm run build
```

Run `./package-plugin.sh` in MSYS2 to create the install ZIP and SHA-256 file.
