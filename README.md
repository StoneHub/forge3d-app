# Forge3D: OpenSCAD modeling IDE

A desktop OpenSCAD IDE built with Electron. Write parametric code, render it with the native OpenSCAD executable, and export STL for your slicer.

![Version](https://img.shields.io/badge/version-3.2.0-blue) ![License](https://img.shields.io/badge/license-MIT-green) ![Platform](https://img.shields.io/badge/platform-Windows%20%7C%20macOS%20%7C%20Linux-lightgrey)

![Forge3D with automatic dimension brackets showing width, depth, and height measurements](docs/screenshots/forge3d-dimensions-demo.png)

> Parametric tower rendered through native OpenSCAD with automatic dimension brackets.

---

## What it is

Forge3D runs the OpenSCAD executable installed on your machine and shows the result in a Three.js viewport with orbit controls.

It is a public example of Monroe's desktop product engineering alongside his Android, cloud, and automation work.

Current workflow: write `.scad`, render with native OpenSCAD, combine multiple `.scad` / `.stl` parts in **Assembly Mode** with portable `.forge3d` projects and native OpenSCAD booleans, then export a Z-up STL (or slice the Design model with your installed PrusaSlicer and preview the layers before saving G-code). See [Assembly Project format](docs/forge3d-file-format.md) and [Slicing](docs/slicing.md).

---

## Requirements

- **Windows**, **macOS**, or **Linux**
- **[OpenSCAD](https://openscad.org/downloads.html)** installed locally
- **Node.js 22+** for the MCP companion; **Node.js 22 and npm 10** for the CI-matching source build (neither is required by the installed GUI)

Forge3D looks for OpenSCAD in common platform locations and on `PATH`. Set `FORGE3D_OPENSCAD_BIN` when your OpenSCAD executable lives somewhere custom.
Set `FORGE3D_OPENSCAD_ARCH=x86_64` on macOS if a universal OpenSCAD build exposes an unstable native Apple Silicon renderer and you want Forge3D to force the Rosetta slice.

If OpenSCAD is not installed, Forge3D will show an in-app helper that points to the official OpenSCAD downloads page and community resources.

On Apple Silicon Macs, prefer the current OpenSCAD snapshot because the stable Homebrew cask may be Intel-only:

```bash
brew install --cask openscad@snapshot
```

---

## Install

The [v3.2.0 preview release](https://github.com/StoneHub/forge3d-app/releases/tag/v3.2.0) includes a locally built ad-hoc-signed Apple Silicon Mac DMG and a separate provider-neutral MCP companion ZIP. Windows and Linux installers are not included in this release. The desktop app needs native OpenSCAD; the optional [MCP companion](docs/MCP.md) also needs Node.js 22+, but no source checkout or npm dependencies.

> **macOS development preview note:** Forge3D does not currently use a paid Apple Developer ID certificate. The app has a verified ad-hoc integrity signature but no Apple Developer ID or notarization. Downloaded copies may require individual approval. See [Mac installation](docs/INSTALL-MAC.md) for drag-to-Applications and Apple’s normal Open Anyway flow. Managed Macs may prohibit this approval.
>
> **macOS OpenSCAD note:** Homebrew's stable OpenSCAD cask may require Gatekeeper approval and Rosetta because the stable cask can be Intel-based. The snapshot cask includes an Apple Silicon slice and is preferred for local Forge3D development.
> If the snapshot app crashes during render on your Mac, run Forge3D with `FORGE3D_OPENSCAD_ARCH=x86_64` until the upstream native snapshot is stable.

---

## Build from Source

```bash
git clone https://github.com/StoneHub/forge3d-app
cd forge3d-app
npm install

# Dev mode (hot reload)
npm run dev

# Build a package under release/
npm run dist

# Capture deterministic release screenshot
npm run build
npm run capture:release-screenshot
```

> **Build requirements:** Node.js 22, npm 10, and OpenSCAD. No native C++ compiler or Python toolchain is required.

See the [Windows build and smoke test runbook](docs/BUILD-WINDOWS.md) for the CI-matching Node/npm toolchain, NSIS packaging, and native render/export check.

---

## Features

- **Full OpenSCAD compatibility** — runs your installed binary, supports all fonts, includes, and libraries
- **Live build** — Auto Render is on by default for new workspaces, re-rendering edits after a 400 ms debounce; saved off choices are preserved
- **Automatic dimension brackets** — CAD-style measurement overlays showing width, depth, and height of rendered objects
- **[Math Lab](docs/math-lab.md)** — six original, editable studies in knots, recursion, wave interference, polar curves, phyllotaxis, and ruled surfaces (current source)
- **Smart templates** — categorized OpenSCAD templates with safe append, cursor, and replace workflows
- **Resilient params workflow** — top-level params are detected anywhere in the file, including after appended template blocks
- **Optional external OpenSCAD LSP** — auto-detects a user-installed `openscad-language-server` (`FORGE3D_LSP_BIN` or `PATH`) on macOS, Windows, and Linux; no binary is bundled. When absent, OpenSCAD render diagnostics still populate Problems
- **Syntax-highlighted editor** — bracket matching, auto-close, auto-indent, tab-to-spaces
- **Three.js viewport** — orbit (LMB), pan (RMB), zoom (scroll), grid, axes, edge overlay, dimensions
- **Workspace helpers** — recent files, workspace browser, and parameter jump-to-source links
- **STL export** — Z-up export of the rendered Design model or combined visible Assembly parts
- **Assembly Mode & [`.forge3d` Assembly Projects](docs/forge3d-file-format.md)** — import external `.scad` and `.stl` files beside the active render without mutating source files, apply position/rotation/scale transforms, track source and OpenSCAD dependency hashes with live stale detection, lock guards, last-good geometry, and `Locate…` relinking, run native OpenSCAD booleans (`union`, `subtract`, `intersect`) and surface-pick through-holes, save portable version 2 `.forge3d` projects with `.forge3d-cache/`, and export combined Z-up STLs
- **[GRBL G-code export](docs/cnc-gcode-export.md)** — pocket and through-cut toolpaths with holding tabs for 2.5D parts on a CNC router
- **[Local MCP modeling tools](docs/MCP.md)** — 15 provider-neutral tools for Design, multi-part Assembly, print-bed arrangement, STL export, and actual viewport PNG capture. The companion generates local client configuration; no provider account is required by Forge3D
- **Dark / light theme**

![54-part assembly built and captured through the packaged Mac MCP tools](docs/screenshots/forge3d-mcp-assembly.png)

The packaged Mac demo renders three OpenSCAD part sources, creates 51 additional instances, and exports all 54 parts as a 7,960-triangle STL. Agents can also arrange the parts on a visible bed and export selected parts for an external slicer.

---

## Keyboard Shortcuts

| Key | Action |
|-----|--------|
| `Shift+Enter` / `F5` | Build |
| `Ctrl+S` | Save |
| `Ctrl+O` | Open |
| `Ctrl+N` | New workspace |
| `Ctrl+Z` / `Ctrl+Y` | Undo / Redo |
| `LMB drag` | Orbit |
| `RMB drag` | Pan |
| Scroll | Zoom |

---

## Project Structure

```
forge3d-app/
├── electron/
│   ├── main.mjs                    # IPC: native render, Assembly project/boolean, slicer, optional LSP
│   ├── assembly-project-io.mjs     # .forge3d v2 persistence, relative paths, hashes, cache pruning
│   ├── assembly-boolean-openscad.mjs # Native OpenSCAD boolean adapter for Assembly Mode
│   ├── slicer-prusa.mjs            # External PrusaSlicer CLI adapter
│   ├── lsp-bin.mjs                 # External openscad-language-server discovery
│   └── preload.cjs                 # Context bridge
├── src/
│   ├── Forge3D.jsx                 # Main UI
│   └── forge3d/
│       ├── assembly.js             # Assembly scene data + metrics
│       ├── assembly-project.js     # .forge3d v2 serialization, dirty detection, watch paths
│       ├── assembly-refresh.js     # Source-aware refresh/rebuild guards
│       ├── assembly-boolean.js     # Backend-agnostic boolean intent + derived part helpers
│       ├── assembly-sidebar.jsx    # Assembly parts list + project actions
│       ├── assembly-inspector.jsx  # Selected-part source, transform, measurement, boolean controls
│       ├── renderer.js             # Three.js viewport
│       ├── editor.jsx              # Code editor
│       ├── lsp-client.js           # Optional external LSP hook
│       ├── params-sidebar.jsx      # Param controls and jump-to-source
│       ├── start-sidebar.jsx       # Start panel with examples/templates
│       ├── stl-parser.js           # Binary + ASCII STL
│       ├── exporter.js             # Z-up STL export
│       ├── gcode-export.js         # 2.5D CAM planning + GRBL G-code
│       ├── cam-geometry.js         # Mesh sections + polygon offsets
│       ├── interpreter.js          # OpenSCAD keyword/builtin tables for syntax highlighting
│       ├── workspace-sidebar.jsx   # Recent files + workspace browser
│       └── workspace.js            # localStorage persistence
├── public/fonts/                   # Liberation Sans TTFs
├── src/forge3d/start-catalog/      # Built-in examples, helpers, and previews
├── scripts/                        # Preview generation and repo utilities
└── docs/
    ├── DEVPLAN.md                  # Active development plan
    └── WORKFLOW.md                 # UX spec
```

---

## Roadmap

- [x] Native OpenSCAD binary render (Electron IPC)
- [x] Optional external OpenSCAD LSP diagnostics (Problems tab)
- [x] STL export, file open/save with native dialogs
- [x] Automatic dimension brackets with CAD-style measurements
- [x] Recent files menu + workspace folder browser
- [x] Enhanced Params tab with slider/input UI from `// @param` annotations
- [x] Smart templates with safe append / cursor / replace modes
- [x] Resizable panels — drag handles between editor/viewport and editor/console
- [x] Windows installer (NSIS) via `npm run dist`
- [x] Release screenshot fixture and per-platform capture automation
- [x] GitHub Actions packaging for Windows, macOS, and Linux
- [x] MIT license, public repo
- [x] Assembly Mode & version 2 `.forge3d` Assembly Projects (external `.scad`/`.stl` imports, transforms, live source refresh, native OpenSCAD booleans, combined Z-up STL export)
- [x] Slice the Design model with an installed PrusaSlicer and preview the layers
- [ ] Print Mode — bed arrangement of several parts, slicer profiles
- [ ] Slicer settings embedded in `.scad` file as comment block
- [ ] AI code generation (plain English → OpenSCAD)
- [ ] Editor upgrades: LSP squiggles, find/replace, multi-cursor

---

## License

MIT © 2026 monro
