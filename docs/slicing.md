# Slicing

Forge3D slices the built model with your installed PrusaSlicer and previews the layers. It does not include a slicer. PrusaSlicer is a separate program under its own licence (AGPL-3.0); Forge3D starts the copy on your machine and reads the G-code it writes.

Status: the slice, the layer preview and the saved G-code have been checked against PrusaSlicer run directly. No print has been made from this G-code yet, and the Geeetech M1 values come from Cura's definition of that printer, untested on the machine. Check the first layer yourself before leaving a print unattended.

## Using it

1. Build the model. Set **Render** to **Final** first; a Quick render has coarser curves.
2. Click **Export** at the right end of the toolbar and choose **3D print**.
3. Pick the printer and adjust the settings: layer height, walls, infill, nozzle and bed temperature, speed, bed adhesion and supports.
4. Click **Slice**. The print time, filament and layer count appear, and the layers are drawn on the bed outline.
5. Drag the layer slider to look inside the print. **Show the solid model** puts the model back over the layers.
6. Click **Save G-code**. The dialog opens in the model's folder. **Open in PrusaSlicer** opens the model in the PrusaSlicer window instead, for settings Forge3D does not offer.

Building the model again clears the slice, because the layers would describe the old model.

## Finding PrusaSlicer

Forge3D looks in this order:

1. The path in the `FORGE3D_PRUSASLICER_BIN` environment variable.
2. The default install location: `/Applications/PrusaSlicer.app` on macOS, `C:\Program Files\Prusa3D\PrusaSlicer\prusa-slicer-console.exe` on Windows, `/usr/bin/prusa-slicer` on Linux.
3. `prusa-slicer` on `PATH`.

On macOS, open PrusaSlicer once from Finder after installing it. Until you approve the first-launch prompt, the command line waits and Forge3D reports that PrusaSlicer did not answer.

## Printers

| Printer | Bed | Height | Source of the values |
| --- | --- | --- | --- |
| Geeetech M1 | 105 × 105 mm | 95 mm | Cura's `geeetech_M1` definition |
| Generic 220 × 220 (Marlin) | 220 × 220 mm | 250 mm | Common defaults |

Both use a 0.4 mm nozzle, 1.75 mm filament, Marlin G-code and a bed origin at the front-left corner. Printers are defined in `src/forge3d/print-profile.js`.

The M1's start G-code sets the bed temperature and waits only for the nozzle, as Cura's definition does.

## Limits

- Design Mode only. An Assembly with several parts cannot be sliced yet.
- The part is centred on the bed in the orientation it was modelled. There is no rotate or lay-flat step.
- Supports are on or off. Other slicer settings use PrusaSlicer's defaults; use **Open in PrusaSlicer** for full control.
- The preview draws each extrusion as a line. Arcs (G2/G3) are drawn as straight chords.
- Tested on macOS with PrusaSlicer 2.9.7. Windows and Linux use the same code path and have not been run.

## Screenshots

![The Export dialog with STL file, 3D print and CNC G-code](screenshots/slicing-export-dialog.png)

![A sliced bracket on the Geeetech M1 bed with print time, filament and layer count](screenshots/slicing-all-layers.png)

![The layer slider part-way up, showing infill and walls](screenshots/slicing-layer-slider.png)
