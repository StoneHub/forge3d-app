# Working with `.forge3d` files: a guide for agents

A `.forge3d` file is a Forge3D **Assembly Project**: a list of parts, where each part comes from, and where it sits. It is JSON. Read and edit it with ordinary file tools. Forge3D watches the file and shows your edits live. The design record is [ADR 0001](adr/0001-assembly-project-file.md).

> **Status:** Forge3D saves and opens version 2 files. **Save Scene** writes a `.forge3d` file with relative paths and a mesh cache, and **Open Scene** reads it back. Version 1 `*.forge3dscene.json` scenes still open; saving one writes a new `.forge3d` file and leaves the old file alone. Not built yet: watching the file for your edits, `params` and `profile` (Save drops them from parts it has open), source hashes in `build`, automatic rebuilds, part status and the schema file. A part with no cached mesh, such as one you add by hand or any part in a fresh clone, isn't shown yet, but Save writes it back unchanged. For now, Forge3D reads your edits when you open the file again, and every part reopens from its cached mesh. A `hole` part keeps its app data under `hole`, in the viewport's frame, and can't be edited by hand yet. A part whose inputs Forge3D never recorded is written with `"frozen": true`. It reopens from the cache but can't be rebuilt.

## The rules

1. **Edit the `.scad` sources to change shape. Edit the `.forge3d` file to change placement, parameters or which parts are in the assembly.** The project file never holds geometry.
2. **Never edit `build`.** Forge3D writes the source hashes and cache keys after a successful build. Leave the field out when you add a part; Forge3D fills it in.
3. **Keep `id`s stable.** Derived parts refer to other parts by `id`. To rename a part, change `name`.
4. **Paths are relative to the `.forge3d` file and use `/`**, even on Windows. `../` is fine.
5. **Don't touch `.forge3d-cache/`.** It is disposable, gitignored, and rebuilt as needed.

## Coordinates

- Millimetres and degrees, in OpenSCAD's Z-up frame.
- `rotation` means the same as OpenSCAD's `rotate([x, y, z])`: about the fixed X axis, then Y, then Z.
- A part is drawn as `translate(position) rotate(rotation) scale(scale)` applied to its source, so you can check a placement by writing that OpenSCAD yourself.

## Shape

```json
{
  "format": "forge3d.assembly",
  "version": 2,
  "guide": "https://github.com/StoneHub/forge3d-app/blob/main/docs/forge3d-file-format.md",
  "units": "mm",
  "parts": [],
  "measurements": [],
  "snap": { "enabled": true, "translateStepMm": 1, "rotateStepDeg": 15 }
}
```

`parts` holds one object per part, with this shape:

| Field | Type | Notes |
| --- | --- | --- |
| `id` | string | Unique within the file. Stable. |
| `name` | string | Shown in the app. |
| `source` | object | One of the kinds below. |
| `transform` | object | `position` `[x,y,z]` mm, `rotation` `[x,y,z]` degrees, `scale` `[x,y,z]`. |
| `visible` | boolean | Hidden parts aren't drawn or exported. |
| `locked` | boolean | A locked part is never moved or rebuilt by the app. You may still edit it. |
| `build` | object | Written by Forge3D. Don't edit it. |

### Source kinds

| `kind` | Fields | Use it for |
| --- | --- | --- |
| `scad` | `path`; optional `origin: "design"` (the part follows the model open in the editor), `params` (values passed as `-D name=value`) and `profile` (`quick` or `final`) | A part rendered from a `.scad` file |
| `stl` | `path` | A ready-made mesh |
| `inline-scad` | `code` | A small part that doesn't deserve its own file |
| `derived` | `operation` (`union`, `subtract`, `intersect`) and `operands` (part `id`s, in order) | A boolean of other parts. The first operand is the base. |
| `hole` | `diameter`, `depth`, `through`, and the surface frame | A cutter placed on a surface (normally created in the app) |

`params` override top-level variables, as OpenSCAD's `-D` option does: `{ "width": 72, "label": "\"A\"" }`. Strings need their OpenSCAD quotes.

## Recipes

**Add a part from a file:**

```json
{ "id": "bracket-2", "name": "Bracket (right)",
  "source": { "kind": "scad", "path": "parts/bracket.scad", "params": { "width": 72 } },
  "transform": { "position": [80, 0, 0], "rotation": [0, 0, 180], "scale": [1, 1, 1] },
  "visible": true, "locked": false }
```

**Change a parameter:** edit `source.params`. The part goes `stale` and rebuilds, and its placement stays the same.

**Cut one part from another:** add a `derived` part with `"operation": "subtract"` and `"operands": ["base-id", "tool-id"]`. To show only the result, set `"visible": false` on the operands.

## What Forge3D does with your edit

Forge3D validates the file against [the schema](schemas/forge3d-assembly-v2.schema.json) when the format ships. If it's invalid, nothing changes and the error shows in Problems. Otherwise each part's status updates:

- **`current`**: the sources match the last build.
- **`stale`**: a source or parameter changed, and a rebuild runs automatically.
- **`missing`**: a path doesn't resolve. The last good mesh is shown dimmed.
- **`failed`**: OpenSCAD reported an error. The last good mesh stays, and the error is in Problems.

A rebuild never moves a part. If the app has unsaved changes to the same project, it shows a diff and asks before applying yours.

To verify your work without the GUI, use the [Forge3D MCP tools](MCP.md): render, inspect, capture and export.
