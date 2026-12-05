# Changelog

## Unreleased

- 3D print export: Forge3D slices the built model with your installed PrusaSlicer and previews the layers. Choose a printer (Geeetech M1 or a generic 220 mm Marlin printer) and a short set of settings, slice, scrub through the layers on the bed with the print time and filament shown, then save the G-code or open the model in PrusaSlicer. Forge3D does not include a slicer; it runs the copy you install. The printer settings have not yet been proven by a real print. See [Slicing](docs/slicing.md).
- One Export button at the right end of the toolbar opens a dialog with the three choices: STL file, 3D print and CNC G-code. It replaces the separate "Export STL" and "Export CNC G-code" buttons.
- The viewport can zoom out far enough to see a whole printer bed.
- GRBL G-code export for 2.5D parts. Pockets and rabbets are cleared, cut-outs are profiled through with holding tabs, and every pass is checked against the part before G-code is written. See [CNC G-code export](docs/cnc-gcode-export.md).
- Editing an opened `.scad` file no longer shows a "Disk changed" banner when the file on disk has not changed. A real change on disk under unsaved edits still asks which version to keep.
- STL and CNC G-code exports open the save dialog in the model's folder, and an exported STL is no longer added to Recent Files.
- The toolbar's CNC export is now labelled "Export CNC G-code".

## 3.2.0 - 2026-10-22

Forge3D v3.2.0 adds a real local MCP modeling workflow and fixes everyday preview behavior.

### Included

- Fifteen provider-neutral stdio MCP tools for Design modeling, multi-part Assembly, and print preparation. Agents can render OpenSCAD parts, instance and transform them, inspect the visible scene, arrange parts on a print bed, capture actual viewport PNGs, and export STL.
- A dependency-free MCP companion launcher and configuration generator for installed Forge3D executables. The companion requires Node.js 22+, but does not need a source checkout, npm install, or an Electron development dependency.
- Atomic parameter edits, stale-model/export protection, bounded requests, and clean session shutdown. Ordinary app windows and profiles remain separate.
- Auto Render defaults to on for new ordinary workspaces while preserving an explicitly saved off preference. MCP sessions remain explicitly rendered.
- Correct model framing in narrow viewports and the Forge3D Dock icon in macOS source sessions.
- Repeatable native MCP demonstration, protocol/lifecycle/model tests, and companion packaging checks.
- Reliable companion startup from macOS temporary folders and symlinked installation paths.

### Install and trust boundary

- This release ships a locally built Apple Silicon Mac DMG and the MCP companion. Windows and Linux installers are not included in v3.2.0. Install native OpenSCAD separately. For MCP, also download `forge3d-mcp-3.2.0.zip` and follow its README or [the MCP guide](https://github.com/StoneHub/forge3d-app/blob/v3.2.0/docs/MCP.md).
- Launch the installed `Forge3D.app` for the Forge3D Dock name and icon. Source previews launched through the stock `Electron.app` retain the Electron Dock name.
- The Apple Silicon macOS DMG is an **ad-hoc-signed, unnotarized development preview** with a verified resource seal, without Apple Developer ID signing. It is arm64 only. Follow [Mac installation](https://github.com/StoneHub/forge3d-app/blob/v3.2.0/docs/INSTALL-MAC.md) for individual macOS approval; never disable security protections. Managed Macs may prohibit this approval.
- The MCP companion starts a new visible isolated window. It does not attach to existing workspaces or install a global client configuration.
- OpenSCAD source is trusted executable input and can read local files with OS permissions. This is not a filesystem sandbox. No network listener, API key, shell tool, or AI-provider account is required by Forge3D.
- `SHA256SUMS.txt` covers the downloadable assets. Node.js is needed for the MCP companion/source builds, not ordinary packaged GUI use.
- Print preparation checks bed fit, floor contact and conservative bounding-box overlaps. It does not guarantee manifold meshes or exact collision detection. Combined STL exports do not boolean-union overlapping parts. Slicing, G-code generation, printer control, per-call cancellation, and expanded language-server packaging remain future work.

## 3.1.0 - 2026-09-09

Forge3D v3.1.0 adds a practical assembly workflow while keeping OpenSCAD source portable and editable.

### Included

- Measure between two model surfaces with a persistent session log.
- Place round through-holes while retaining the original part and cutter in the assembly scene.
- Read automatic dimensions and picked distances with consistent, zoom-independent labels.
- Use a cleaner assembly inspector and compact Measure, Hole, and View controls.
- Collapse Console, Problems, and Terminal completely to their tab bar.
- Explore six editable Math Lab studies in knots, recursion, waves, polar curves, phyllotaxis, and ruled surfaces.
- Import SCAD through native OpenSCAD with relative dependencies, preserve assembly transforms, and export STL with corrected coordinates.

### Preview limitations

- OpenSCAD must be installed separately.
- The Apple Silicon DMG is unsigned and unnotarized; Gatekeeper may require manual approval.
- OpenSCAD language-server support is limited to Windows development builds. Packaged Windows support and macOS/Linux binaries remain follow-up work.
- Print Mode, integrated slicing, surface sketches, and compact Merge/Split tools remain planned.

- Reconciled the v3.0.2 release work with the main branch.
- Made manual release runs check out the requested tag.
- Isolated optional release screenshots by operating system.
- Added Windows PATH support for both `openscad.com` and `openscad.exe`.
- Restricted packaged renderer navigation to Forge3D's own entry file.
- Made the macOS release report match the fixed unsigned-preview package configuration.

## 3.0.2 - 2026-05-14

Forge3D v3.0.2 is a public prerelease built from commit `c5ad9ef`. The successful release workflow produced a Windows NSIS installer, an unsigned native Apple Silicon DMG, and a Linux AppImage.

The package files are verified release assets. The screenshots are not platform proof. The three uploaded screenshot files have the same Darwin image digest, so the Windows and Linux screenshots are mislabeled copies.

### Included

- Native OpenSCAD resolution on Windows, macOS, and Linux.
- Cross-platform Electron packaging through GitHub Actions.
- Viewport appearance controls for edges, shading, color, and opacity.
- An unsigned-preview macOS package with explicit Gatekeeper guidance.

## 3.0.1 - 2026-05-13

Forge3D entered preview as an Electron desktop OpenSCAD modeling IDE. No public installer assets were published for this version.

### Current app state

- Native OpenSCAD rendering through the locally installed OpenSCAD binary.
- Three.js viewport with orbit, pan, zoom, grid, axes, edge overlay, and dimension brackets.
- Monaco-based OpenSCAD editor with syntax highlighting, file open/save, and workspace helpers.
- Parameter controls from OpenSCAD variables and `// @param` annotations.
- Windows OpenSCAD LSP diagnostics, embedded terminal, recent files, and STL export.
- Electron Builder packaging was configured, but no public installer assets were published for v3.0.1.

### Known release notes

- OpenSCAD must be installed locally for rendering.
- Windows is the most mature target today; macOS and Linux packaging are configured but should be validated with real release assets before being advertised as ready-to-download builds.
- Print Mode and slicer workflows remain planned work, not a shipped release feature.
