# Forge3D — Current Status

_Last updated: 2026-12-21_

**Current state (v3.2.0+ source):** Forge3D ships native OpenSCAD Design rendering, **Assembly Project V1** (multi-part `.scad`/`.stl` scenes, portable version 2 `.forge3d` projects, live source/dependency watching and source-aware rebuilds, native OpenSCAD booleans, and combined Z-up STL export — verified end-to-end in headless Electron), Design-model slicing with a user-installed PrusaSlicer and layer preview, 2.5D GRBL G-code export, and 15 provider-neutral [local MCP modeling tools](MCP.md) covering Design, Assembly, print-bed arrangement, STL export, and viewport PNG capture.

## ✅ Completed Features

### Core Design & Viewport
- [x] Native OpenSCAD rendering via Electron IPC (`openscad` / `openscad.com`, with `-d` dependency tracking)
- [x] Three.js 3D viewport with orbit/pan/zoom controls, grid, axes, edge overlay, and appearance controls
- [x] Monaco-based code editor with OpenSCAD syntax highlighting, diff view, auto-close, undo/redo
- [x] File operations (open, save, drag-and-drop, live disk sync with conflict diff) via native dialogs
- [x] Z-up STL export (Design model and combined visible Assembly parts)
- [x] Dark/light theme support (Forge Carbon + Ember)
- [x] Auto-run mode (on by default for new workspaces; saved off choices and MCP/screenshot sessions respected)
- [x] Automatic dimension brackets — CAD-style measurement overlays (width/depth/height)
- [x] Enhanced parameter system (`// @param` annotations + auto-detected top-level variables + jump-to-source)
- [x] Recent files tracking, workspace folder browser, and Start gallery (including Math Lab)

### Assembly Project V1
- [x] **Multi-part Assembly Mode** — bring in the active Final render plus external `.scad` and `.stl` source files without mutating source files
- [x] **Shared transform policy** — position, rotation, and non-uniform scale controls (Inspector + viewport gizmos), Drop to Floor, Center Selected, snap toggle, visibility, and part locks
- [x] **Version 2 `.forge3d` Assembly Project sidecar** — plain-text JSON with relative `/` paths, Z-up transforms and measurements, source/dependency SHA-256 hashes, `.forge3d-cache/` binary STL cache with orphan pruning, and version 1 `.forge3dscene.json` read-only migration
- [x] **Source-aware refresh & live watching** — explicit `current`, `stale`, `missing`, and `failed` states; cross-document active-render guards; lock enforcement; last-good geometry preserved on failure/missing; `Locate…` relinking; manual and auto-rebuild preserving transforms
- [x] **Native OpenSCAD booleans & surface-pick holes** — `union`, `subtract`, `intersect`, and round through-holes executed via the native OpenSCAD adapter, producing derived parts while keeping inputs hidden and unmodified
- [x] **Combined Z-up STL export** — exports visible parts with transforms applied and mirrored winding preserved, excluding hidden operands and helper overlays

### Print, CAM, MCP & Tooling
- [x] **PrusaSlicer CLI integration** — slices the current Design render with the user's installed PrusaSlicer and previews toolpath layers on the bed ([Slicing](slicing.md))
- [x] **2.5D GRBL G-code export** — pocket and through-cut toolpaths with holding tabs ([CNC G-code export](cnc-gcode-export.md))
- [x] **Optional external OpenSCAD LSP** — auto-detects a user-installed `openscad-language-server` (`FORGE3D_LSP_BIN` or `PATH`); no LSP binary is bundled
- [x] **Local MCP modeling server & companion** — 15 stdio tools for Design, Assembly, print-bed arrangement, STL export, and viewport PNG capture ([MCP](MCP.md))
- [x] **Headless Electron capture & verification** — `FORGE3D_HEADLESS=1` with isolated `userData` for release screenshots and automated Assembly V1 verification

---

## 📋 Next Priorities

See [next-features.md](next-features.md) and [direct-modeling-tools.md](direct-modeling-tools.md) for active follow-ups.

1. **Print Mode (multi-part bed UI)** — extend the Design-model PrusaSlicer panel to multi-part bed arrangement, profiles, and assembly-to-print handoff
2. **Direct modeling tools** — Merge multi-select, Split plane, and Align built on the native OpenSCAD boolean adapter
3. **Code ↔ geometry explorer** — jump between viewport regions, params, and OpenSCAD source
4. **File history / snapshots** — local timeline with diff and restore

---

## 📦 Runtime Stack

- **Desktop shell:** Electron 33, React 18, Three.js 0.170, Monaco Editor, Vite 6 (no native Node addons or embedded PTY/terminal)
- **External tools (user-installed, never bundled):** OpenSCAD (required for `.scad` renders and Assembly booleans), PrusaSlicer (optional, for Design-model slicing), `openscad-language-server` (optional, for live LSP diagnostics)
