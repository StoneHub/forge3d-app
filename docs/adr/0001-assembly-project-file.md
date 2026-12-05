# ADR 0001: The Assembly Project file

- **Status:** Accepted by Monroe, 2026-12-04
- **Issue:** #10. Unblocks the rest of #17 and #11; part of #6.

## Context

An Assembly today is saved as `*.forge3dscene.json`, version 1 (`serializeAssemblyScene` in `src/forge3d/assembly.js`). Every part stores its full triangle mesh as `position` and `normal` float arrays. That mesh is the only thing a reopened scene shows. As a result:

- **Nothing can refresh after reopening.** Each part has a `source` (`active-render`, `scad-file`, `stl-file`, `mcp-openscad`, `derived` or `hole`), but only `active-render` parts can refresh, and only while their design is open. Imported files store an absolute path and nothing else.
- **The file isn't portable.** Absolute paths break when the folder moves to another machine or OS.
- **Changes go unnoticed.** Nothing records which revision of a source built the stored mesh, so an edited source can't be detected.
- **Derived results are frozen.** Booleans and holes keep their operand IDs in `metadata`, but the result can't be rebuilt.
- **People and agents can't work with the file.** A small assembly is megabytes of floats that nobody can read, diff or edit.

Forge3D's first audience is someone who already knows OpenSCAD and works with coding agents (decided in #41). That user keeps models in git and lets an agent edit files. The project file should suit them in the same way as a `.scad` file: small, plain text, stable under diff, and safe for an agent to edit.

## Decision

### 1. One JSON file that never stores a mesh

`<name>.forge3d`: JSON content under a Forge3D extension, with `"format": "forge3d.assembly"`, `"version": 2`, and a `"guide"` URL pointing to [the agent guide](../forge3d-file-format.md). Any agent that opens the file finds its instructions from the file itself. It holds:

- references to source files;
- the inputs used to build each part;
- each part's placement and flags;
- each part's measurements;
- derived operations;
- the source hashes recorded at the last successful build.

The file is pretty-printed with keys in a fixed order, so a git diff of a moved part is one line. A JSON Schema ships at `docs/schemas/forge3d-assembly-v2.schema.json`, so agents and tests can validate a file.

Source files are never written. Forge3D writes only the project file and its cache.

### 2. Paths are relative to the project file

A path is stored relative to the folder containing the project file, with `/` separators on every OS. `../` is allowed, so `parts/arm.scad` and `../shared/bolt.stl` both work. An unsaved project holds absolute paths, and Save converts them. On Windows, a source on a different drive from the project can't be made relative; it stays absolute and Save warns that the project isn't portable.

### 3. A revision is a content hash, including dependencies

When a build succeeds, the part records:

- `sha256` of the source file;
- for SCAD, the hash of every file it read. OpenSCAD's `-d <depfile>` lists the `include`, `use`, `import` and `surface` files, so a change to a shared library counts as a change.

Modification times aren't used; they change with git checkouts and copies.

### 4. Geometry is a cache, keyed by what built it

Built meshes go to `.forge3d-cache/` next to the project file, as binary STL named by a cache key. The key is the hash of:

- the source and dependency hashes;
- the `-D` parameter overrides;
- the render profile (quick or final);
- the OpenSCAD version.

The cache is disposable and gitignored by default. On open, a part whose key matches a cached STL loads immediately; any other part is rebuilt. Each part also keeps a `lastGood` key, so a failed or pending build never replaces geometry already shown.

### 5. Part sources

| `kind` | Fields | Refresh |
| --- | --- | --- |
| `scad` | `path`, `params` (map of `-D` overrides), `profile` | Re-render from disk |
| `stl` | `path` | Re-read from disk |
| `inline-scad` | `code` (and `origin`: `unsaved` or `mcp`) | Re-render the stored code |
| `derived` | `operation` (`union`, `subtract`, `intersect`), `operands` (part IDs, in order) | Rebuild from the operands' current geometry |
| `hole` | `diameter`, `depth`, `through`, surface frame | Rebuild the cutter |

`active-render` stops being a saved kind. It is how a part is added. On save it becomes `scad` once the design has a path, or `inline-scad` until then. `inline-scad` keeps a project self-contained without saving each scratch buffer as its own file; an agent's `add_assembly_part` MCP call creates one.

**Derived results stay derived** (the open question in #11). The file records the operation and its operands. The mesh is only ever a cache, and it's rebuilt when an operand changes. Exporting a result as a standalone STL or `.scad` remains an explicit command.

### 6. Placement is in OpenSCAD's frame

`position` is in millimetres and `rotation` in degrees, both in OpenSCAD's Z-up frame. `rotation` has the same meaning as OpenSCAD's `rotate([x, y, z])`: about the fixed X axis first, then Y, then Z. Version 1 instead stores the viewport's Y-up frame with Three.js `XYZ` Euler order, which composes the other way round. A part is `translate(position) rotate(rotation) scale(scale)` applied to its geometry, so a transform from the file can be pasted straight into OpenSCAD. It's also the frame an agent writing OpenSCAD already uses. The app converts at load and save; migration converts once, and a test checks the converted bounding boxes.

### 7. Each part has an explicit status

Status is computed when the project loads and is never saved:

- **`current`**: the source hashes match the last build.
- **`stale`**: a source changed. Last-good geometry is shown with a badge, and a rebuild runs or waits according to the auto-rebuild preference.
- **`missing`**: a source path doesn't resolve. Last-good geometry is shown dimmed, and **Locate…** relinks the path without changing placement.
- **`failed`**: the last build failed. Last-good geometry stays, and the diagnostics go to Problems.

Refresh and rebuild replace geometry only. They never change transform, visibility, lock state or measurements. A locked part shows `stale` but isn't rebuilt until unlocked. Dropping to the floor stays a separate, explicit action.

### 8. Version 1 files still open

A `*.forge3dscene.json` version 1 file opens read-only-safe:

- each `scad-file` and `stl-file` part becomes `scad` or `stl`, with the path made relative when possible;
- its stored mesh is seeded into the cache as last-good;
- other parts become `inline-scad`, or `derived` with a `frozen` flag when their inputs weren't recorded.

The first save writes a new `.forge3d` file and leaves the version 1 file alone.

## Example

```json
{
  "format": "forge3d.assembly",
  "version": 2,
  "guide": "https://github.com/StoneHub/forge3d-app/blob/main/docs/forge3d-file-format.md",
  "units": "mm",
  "parts": [
    {
      "id": "arm",
      "name": "Arm",
      "source": { "kind": "scad", "path": "parts/arm.scad", "params": { "width": 72 }, "profile": "final" },
      "transform": { "position": [0, 0, 0], "rotation": [0, 0, 0], "scale": [1, 1, 1] },
      "visible": true,
      "locked": false,
      "build": {
        "sources": {
          "parts/arm.scad": "sha256:9f2c…",
          "lib/bolts.scad": "sha256:41ab…"
        },
        "lastGood": "c0ffee…"
      }
    },
    {
      "id": "arm-drilled",
      "name": "Arm with hole",
      "source": { "kind": "derived", "operation": "subtract", "operands": ["arm", "hole-1"] },
      "transform": { "position": [0, 0, 0], "rotation": [0, 0, 0], "scale": [1, 1, 1] },
      "visible": true,
      "locked": false
    }
  ],
  "measurements": [],
  "snap": { "enabled": true, "translateStepMm": 1, "rotateStepDeg": 15 }
}
```

## Consequences

- An agent can place, add or re-parameterize parts by editing a small text file, and the reason for each change shows in review.
- Moving or cloning a project folder works on any OS, apart from a Windows source on a different drive, which gets a warning.
- The first open on a new machine re-renders every SCAD part, so it's slower than loading a version 1 file with stored meshes. Committing `.forge3d-cache/` is allowed when that matters.
- Native OpenSCAD becomes required to rebuild SCAD and derived parts. STL-only projects open without it.
- #17's remaining states (missing, stale, failed, last-good) and #11's question about derived results are answered here. #11 still has to move the boolean operation itself onto native OpenSCAD.

## Review decisions (Monroe, 2026-12-04)

1. **Extension:** a custom `.forge3d`, with Markdown instructions for agents. The content is still JSON. The guide is [`docs/forge3d-file-format.md`](../forge3d-file-format.md), and every file links to it through its `guide` field.
2. **Frame:** placement is stored in OpenSCAD's Z-up frame, as proposed.
3. **Auto-rebuild:** on by default for `stale` parts.
4. **Cache:** `.forge3d-cache/` is gitignored by default.
5. **Watching:** Forge3D watches the `.forge3d` file itself, so an agent's edits to placement or parameters show up live. Reloading follows the same rules as a `.scad` file. With no unsaved changes in the app it reloads; with unsaved changes it shows a diff and asks.

## Proof gates (from #10)

- Round-trip tests preserve all project state, including relative paths and Z-up transforms.
- Reopening reports missing or changed sources without changing transforms.
- A project folder copied from macOS opens on Windows (priscilla-prisma) with every part `current`.
- A version 1 scene migrates with the same placement, checked against the mesh bounding boxes.
- `CONTEXT.md` gains the terms Assembly Project, part source, revision, last-good geometry and derived part.
