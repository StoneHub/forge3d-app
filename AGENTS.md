# Forge3D — Project Guide for AI Agents

## What Is This?
Forge3D is an Electron desktop parametric 3D modeling IDE for OpenSCAD `.scad` files. It is evolving into a **unified modeling-to-print pipeline**: edit `.scad` → render STL → arrange on print bed → slice → export G-code.

## Public Direction

Forge3D is one of Monroe's strongest portfolio anchors. Treat public-facing work here as proof that he can ship serious desktop/product engineering, not just experiments.

Direction:

- Emphasize practical CAD-to-print workflow value.
- Prefer credible, working slices over broad claims about replacing mature CAD tools.
- Keep README, screenshots, releases, and demos focused on what actually works today.
- When improving public surfaces, connect the project to Monroe's broader story: Android/cloud/automation engineer building useful tools under real constraints.
- Avoid over-indexing on AI language unless it directly improves the modeling workflow.

## Tech Stack
- **Vite + React 18** — SPA, no router
- **Three.js 0.170** — 3D viewport
- **Electron 33** — desktop shell, preload bridge, native file I/O
- **Native OpenSCAD (`openscad.com`)** — invoked through Electron IPC for real renders
- **PrusaSlicer CLI** — slicing with the copy the user installed, run as a separate process (never bundled: it is AGPL-3.0, Forge3D is MIT)

## Project Structure
```
src/
  main.jsx              # React entry
  Forge3D.jsx           # Main app component (all UI state lives here)
  forge3d/
    assembly.js         # Assembly scene model + transforms
    assembly-sidebar.jsx # Assembly controls + part actions
    bottom-pane.jsx     # Console / problems shell container
    editor.jsx          # Monaco-based editor component
    examples.js         # Built-in .scad example gallery
    exporter.js         # STL export (Three.js scene → STL text)
    export-dialog.jsx   # One Export dialog: STL, 3D print, CNC G-code
    print-profile.js    # Printers + slice settings (plain JSON)
    slice-panel.jsx     # 3D print panel: settings, stats, layer slider
    slice-preview.js    # Sliced layers as one THREE.LineSegments
    use-slicer.js       # Slice state hook
    gcode-export.js     # 2.5D CAM planning + GRBL G-code (pure JS)
    cam-geometry.js     # Mesh sections, polygon offsets, clearance checks
    gcode-export-dialog.jsx # G-code settings dialog
    icons.jsx           # SVG icon components
    interpreter.js      # OpenSCAD keyword/builtin tables for syntax highlighting
    lsp-client.js       # Optional external OpenSCAD language server client
    param-parser.js     # Parse // @param annotations
    params-sidebar.jsx  # Params UI + jump-to-source
    renderer.js         # Three.js scene builder (useThreeRenderer hook)
    start-sidebar.jsx   # Start panel for examples/templates/recipes
    stl-parser.js       # Binary + ASCII STL parsing
    viewport-pane.jsx   # Viewport chrome + overlays
    workspace.js        # localStorage persistence
    workspace-sidebar.jsx # Recent files + workspace folder browser
electron/
  main.mjs              # Electron main process
  preload.cjs           # IPC bridge
  lsp-bin.mjs           # Finds an optional externally installed OpenSCAD LSP
  slicer-bin.mjs        # Finds the installed PrusaSlicer
  slicer-prusa.mjs      # PrusaSlicer adapter (config, run, stats)
  gcode-toolpath.mjs    # G-code → per-layer line segments
scripts/
  generate-start-previews.mjs # Regenerates start gallery thumbnails
```

## Build & Run
```bash
npm install
npm run dev          # Electron dev mode (starts Vite renderer + Electron)
npm run build        # Production build to dist/
npm run dist         # Package desktop app / installer
```

## Verification
- Node tests live under `scripts/*.test.mjs`; run them with `npm run test:node`.
- There is no aggregate `npm test` script.
- For renderer/UI changes, the default "done" bar is `npm run build` succeeding and the touched interaction behaving correctly in Electron.
- For Electron main/preload changes, also run:
  - `node --check electron/main.mjs`
  - `node --check electron/preload.cjs`
- For release workflow, packaging, or catalog metadata changes, run `npm run test:node` and verify the relevant GitHub Actions jobs before claiming cross-platform output.

## Branch Hygiene
- Before editing files, check the current branch with `git status --short --branch` and compare it to both `main` and `origin/main`.
- If the current branch is stale, already merged, or has a gone upstream, move the work to a fresh `codex/...` branch based on updated `origin/main` before continuing.
- If this mismatch is discovered after edits have started, preserve the changes first, then restack them onto the correct branch instead of continuing on the stale branch.

## Architecture Decisions

### Rendering: Native OpenSCAD via Electron IPC
Forge3D renders by shelling out to the locally installed `openscad.com` binary from the Electron main process. Do NOT invest time improving the legacy custom interpreter beyond tokenizer support for the editor.

### Evolving Workflow: Design → Assembly → Print
Forge3D is moving toward a three-stage workflow:
- `Design Mode` for OpenSCAD authoring
- `Assembly Mode` for mesh placement, measurement, and booleans
- `Print Mode` for printer-bed and slicer workflows

See:
- `docs/WORKFLOW.md` for the existing design/print draft
- `docs/assembly-mode-plan.md` for the recommended Assembly Mode split
- `docs/agent-ops.md` for practical Codex/Tavily operating notes

### Slicing: PrusaSlicer CLI
Export → 3D print slices the last Design render with the installed PrusaSlicer and draws the layers on the bed. See `docs/slicing.md`.

- `electron/slicer-bin.mjs` finds the binary: `FORGE3D_PRUSASLICER_BIN`, then the default install path for the platform, then `PATH`.
- `electron/slicer-prusa.mjs` is the adapter (`{ id, name, detect, slice, openInApp }`). It writes the print profile as a config file and runs `--export-gcode --load <ini> --center <bed centre> --output <file> <stl>`. PrusaSlicer exits 0 even when it refuses a part, so success means the output file exists.
- `electron/gcode-toolpath.mjs` parses the G-code into per-layer line segments (typed arrays). Slicer coordinates start at the bed's front-left corner.
- `src/forge3d/print-profile.js` holds the printers and settings; `slice-preview.js`, `slice-panel.jsx` and `use-slicer.js` are the renderer side.
- The slicer input is OpenSCAD's own STL from the last render, kept in the main process. The G-code never passes through the renderer; saving copies the file.
- Public wording stays at "slices with your installed PrusaSlicer and previews the layers" until a real print has been made.

## Coding Conventions
- Design tokens in CSS (`src/styles/tokens.css`) + semantic CSS/inline styles; keep styling lightweight and dependency-free
- Functional components with hooks only
- Colors via CSS variables and `colors` theme object (Forge Carbon + Ember dark/light)
- Keep heavy work out of the renderer; prefer Electron IPC / native processes
- No external UI component libraries (custom buttons, panels, etc.)

## Key Gotchas
- `$`-prefixed OpenSCAD variables (`$fn`, `$preview`) must be handled in tokenizer — the `$` char needs to be in BOTH the identifier start AND continuation regex
- `window.forgeAPI` is required — Forge3D does not support standalone browser runtime
- Three.js scene is rebuilt on every render (no diffing)
- localStorage auto-saves on every code change — bad code persists across reloads

## Issues and domain docs
- Track work in GitHub Issues: `docs/agents/issue-tracker.md`
- Triage labels: `docs/agents/triage-labels.md`
- Domain docs: `docs/agents/domain.md`
