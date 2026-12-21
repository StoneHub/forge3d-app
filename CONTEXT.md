# Forge3D Domain Context

Core domain vocabulary for Forge3D's Design → Assembly → Print workflow (see [ADR 0001](docs/adr/0001-assembly-project-file.md) and [`.forge3d` File Format](docs/forge3d-file-format.md)).

## Terms

- **Assembly Project**: A portable plain-text JSON sidecar (`<name>.forge3d`, `"format": "forge3d.assembly"`, `"version": 2`) that references part sources via relative `/` paths, stores placements and measurements in OpenSCAD's Z-up frame (millimetres and degrees), and never embeds triangle meshes. Source files on disk remain the source of truth and are never modified by Assembly Project operations.
- **Part source**: The origin descriptor of an assembly part (`source.kind`):
  - `scad`: a `.scad` file on disk, with optional `-D` `params` overrides, render `profile` (`quick` or `final`), and `origin: "design"` when linked from the Design editor.
  - `stl`: a mesh file on disk.
  - `inline-scad`: self-contained OpenSCAD code stored in the project (`origin: "unsaved"` or `"mcp"`), with optional `params` and `profile`.
  - `derived`: a boolean operation (`union`, `subtract`, `intersect`) referencing ordered operand part IDs.
  - `hole`: a surface-placed cutter definition.
- **Revision**: The content-based build provenance recorded in `part.build` when a part is built (never fabricated at save time): SHA-256 digests (`build.sources`) of the primary source file and every OpenSCAD `-d` dependency (`include`, `use`, `import`, `surface`), plus `build.key` covering non-file build inputs (`params`, `profile`, inline code, derived operands). Modification times are never used for staleness.
- **Last-good geometry**: The cached Z-up binary STL stored in `.forge3d-cache/<lastGood>.stl` beside the project file. Displayed immediately on open and preserved untouched whenever a source is `stale`, `missing` (shown dimmed), or `failed` during rebuild, so broken or out-of-order builds never overwrite working geometry.
- **Derived part**: An assembly part produced by combining other parts (`source.kind === "derived"` with `operation` and `operands`). Its inputs stay symbolic in `.forge3d` so changes to an operand mark the derived part `stale` rather than silently freezing it. Legacy v1 parts without recorded inputs carry `"frozen": true`.
- **Part status**: Ephemeral runtime state computed on load, watch, and build (never saved to `.forge3d`): `current`, `stale`, `missing`, or `failed`. Rebuilds replace geometry only and never alter transform, visibility, lock state, or measurements; locked parts stay `stale` until unlocked.
