# CNC G-code export (GRBL)

Forge3D can turn a rendered 2.5D part into G-code for a GRBL router such as a FoxAlien. It is meant for flat stock: frames, plaques, signs, brackets and plates.

## What it supports

- **Parts:** flat floors and vertical walls, cut from one side. The rendered mesh is sliced into depth bands, so any OpenSCAD model built from `linear_extrude`, `cube` and `difference` cuts as designed.
- **Pockets and rabbets:** material above a lower surface (a rabbet ledge, a magnet recess, a step on the outside) is cleared with concentric passes, finishing at the wall.
- **Cut-outs:** the deepest footprint is profiled straight through, inside cut-outs first and the outside last, with holding tabs.
- **Cut from the back:** "Cut from the back (flip)" turns the part over about the Y axis. Use it when the rabbet or recess is on the back of the model. Export says so when a part has undercuts from the top.
- **Safety checks:** every pass is checked against the material it must keep before any G-code is written. A tool that does not fit a feature is refused rather than cut.

## What it does not do

- No 3D finishing. Sloped or curved faces are cut as vertical walls at their widest point, with a warning.
- No V-carving, engraving, drilling cycles, ramping or helical entry. Passes start with a straight plunge at the plunge rate.
- No toolpath preview inside Forge3D yet. Open the file in your G-code sender's preview before cutting.
- Links between passes retract to Safe Z. That is safe but not the fastest.

## Program conventions

- `G21` millimetres, `G90` absolute, `G94` feed per minute, `G17` XY plane. Moves are `G0` and `G1` only.
- **Z0 is the top of the stock**, and the stock must be as thick as the model. The header states the thickness.
- **X0 Y0** is the part's front-left corner by default; the outside profile runs one tool radius past it. "Centre of part" and "Model origin" are also available.
- The spindle starts with `M3 S…` and a `G4` dwell, stops with `M5`, and the program ends with `M2` after returning to X0 Y0 at Safe Z.
- The cut-through depth is the model thickness plus the overcut (0.2 mm by default) into the spoilboard.
- Lines stay under GRBL's 80-character limit; comments use `;`.
- **Direction:** conventional milling by default, which is gentler on a hobby router. Climb milling is available.

## Defaults

| Setting | Default |
| --- | --- |
| Tool | 3.175 mm (1/8") flat end mill |
| Step-down | 1.0 mm |
| Stepover | 40% of the tool (max 50%) |
| Feed / plunge | 800 / 250 mm/min |
| Spindle | S10000, scaled by GRBL `$30` |
| Safe Z | 5 mm above the stock |
| Tabs | 4 per cut, 6 mm wide, 1.5 mm tall |

These are starting values for softwood or plywood. Check them against your tool and material.

## Before a first cut

1. Check `$30` on the controller. GRBL scales `S` to it, so `S10000` means full speed when `$30=10000` or `$30=1000`.
2. Measure the stock and match the model thickness to it.
3. Set Safe Z above every clamp, and keep clamps outside the cutter travel shown after export.
4. Zero X and Y at the chosen origin and Z on the top of the stock.
5. Preview the file in your sender and air-cut the first pass above the stock if in doubt.

The planner lives in `src/forge3d/gcode-export.js` and `src/forge3d/cam-geometry.js`, with tests in `scripts/gcode-export.test.mjs`.
