# Otter Lab

From the repository root, run `pnpm install --frozen-lockfile` once, then
`pnpm exec vite tools/otter --open`. Use a WebGL 2 browser. The desktop app can stay closed.

The lab opens on Swim. The hips lead each push, the tail opens and the tip
flicks through before curling back. Swim and Washes share the gesture.
In `acting.js`, edit `gesture` for the target angles and `bakeTail` for the
spring rates and damping. Playback samples the same curve at every frame rate.

Select Washes to isolate the painted body on plain paper. Use Show face to add the
illustrated head without changing the frame. The orbit and droplets are
omitted from this study. In `study.js`, six overlapping meshes share the
painting's resting coordinates. Hue, value and granulation determine how
much pigment each wash carries. Each has its own pressure and delay along
the curved coat. The renderer combines the light absorbed by overlapping
washes before adding the paper grain.

Wet brush samples the same stroke about a third of a second earlier.
Local travel sets how far wet tufts trail, where the brush runs dry and how
far the tip reaches. Wet brush starts off. Toggle it while paused to compare
both treatments at the same time. This affects Washes only.

`transport.js` bakes a 96 × 32 pigment field along the coat. A
prescribed velocity field carries the shoulder wash downstream with small
eddies, diffusion and drying. Two neighbouring density samples are blended
at playback time. The 162 samples cover the loop and use about 486 KiB.
They modulate the colour and coverage of each wash.

Select Idle and move the slider to 0 for the resting pose. Each motion loops in 13.5
seconds at 1×. Switching cues blends at the current time. Seeking, stepping or
replaying samples the selected motion directly. Hold either frame button to repeat.
Reduced motion starts paused. Choose 12, 24, 30 or 60 fps under Inspect motion.
The loop keeps its duration. Stepping advances one frame at the chosen
rate. At half speed a 60 fps motion presents up to 30 unique frames per second.

The small canvas downsamples the same transparent render. The measured rate
counts redraws including both sizes. GPU time and sidebar cost remain unmeasured.

The supplied Watercolor Otter Mascot Splash painting is stored as `watercolor.png`.
The rig uses the painting for the coat and samples swatches for the articulated
features. It is designed for the lab's fixed camera. Edit the 4.5 second stroke and drift in
`acting.js`, the spine and tail in `spine.js`, tucked paws and blinks in
`character.js` and the moving coat edge in `brush.js`.
Idle leaves the paper around the otter clear. In Swim, the orbit in
`wake.js` follows the body with a delay while pressure moves along the arc.
The droplets toggle affects only the separate painted marks in `splashes.js`.
The spine samples the pose 100 ms earlier to let dilute pigment trail a stroke.
The coat shader in `wash.js` carries pigment blooms across the moving mesh.
`paper.js` composites the meshes and splashes on one transparent sheet, then
adds paper grain, edge deposits and colour bleed. The sheet uses a fixed seed
and wetness follows the pose, so scrubbing needs no prior simulation frames.
Run `node tools/otter/verify.mjs`
from the root for a disposable Electron playback check and screenshots in
`test-reports/screenshots/`. The comparison screenshot requires the local approved mockup.
