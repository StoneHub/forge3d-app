# Windows build and smoke test

## From the Mac

From the Forge3D repo root, run:

```sh
ssh -T -o BatchMode=yes priscilla 'powershell.exe -NoProfile -NonInteractive -Command "& ([scriptblock]::Create([Console]::In.ReadToEnd()))"' < scripts/windows-build-test.ps1
```

The script uses the dedicated checkout at `E:\Forge3D\forge3d-app`. It clones or fast-forwards a clean `main` to `origin/main`, installs locked project dependencies with `npm ci`, runs the Node suite, and builds the x64 NSIS installer without publishing it. It then launches the unpacked executable from the same packaging run, renders a bracket through native OpenSCAD, and checks the exported STL and viewport PNG through the existing [MCP replay](../scripts/mcp-demo.mjs).

| Output | Path on Windows |
| --- | --- |
| NSIS installer | `E:\Forge3D\forge3d-app\release\Forge3D Setup <version>.exe` |
| Executable used for the smoke test | `E:\Forge3D\forge3d-app\release\win-unpacked\Forge3D.exe` |
| Smoke evidence | `E:\Forge3D\smoke\report.json`, `mounting-bracket.scad`, `mounting-bracket.stl`, `mounting-bracket.png` |

Success prints an installer SHA-256 and `FORGE3D_MCP_DEMO_READY`. The smoke test uses a temporary app profile and exits; it does not run the installer, publish a release, or test an interactive desktop. Do not run concurrent builds or smoke tests in this checkout.

## Prerequisites

- SSH alias `priscilla` configured for the designated build account, `monroe`. The Windows SSH default shell is cmd; the command above runs Windows PowerShell explicitly.
- Git in `E:\BuildTools\Git\cmd`; Visual Studio 2022 Build Tools with the x64 C++ toolset and Windows SDK. Both are already present on this host.
- [Node 22 Windows x64 ZIP](https://nodejs.org/dist/v22.23.5/) extracted to `E:\Forge3D\tools\node-v22.23.5-win-x64` (bundled npm 10). Use the CI-matching Node/npm for source builds, not the host's Node 26/npm 11. The latter skipped Electron's install step during the initial test.
- [Python 3.11.9 Windows x64 embeddable ZIP](https://www.python.org/downloads/release/python-3119/) extracted to `E:\Forge3D\tools\python-3.11.9`. This supplies the interpreter and `distutils` for the locked native rebuild toolchain. The Windows Store alias is not an interpreter.
- [OpenSCAD 2021.01 Windows x64 ZIP](https://openscad.org/downloads.html) extracted with `openscad.com` at `E:\Forge3D\tools\openscad\openscad-2021.01\openscad.com`. The script passes this path via `FORGE3D_OPENSCAD_BIN`.

The command changes only the build process's environment. It does not install tools, change system PATH, or reboot. If setup is missing, stop and get approval before adding tools or modifying the existing Visual Studio installation.

## Troubleshooting

- **Electron failed to install correctly:** confirm `node --version` and `npm --version` in the build shell. Use the portable Node 22/npm 10 and rerun `npm ci`.
- **Python not found:** confirm the portable `python.exe` runs. The script sets `PYTHON` explicitly.
- **MCP readiness timeout over SSH:** wait for other packaging and Electron processes from this build to exit, then retry the smoke test. The SSH session may log an initial Chromium GPU restart; judge the smoke run by its report and exported geometry, not that message alone.
- **Missing language server in the package:** expected for this release. The x64 Windows development build has an OpenSCAD language-server executable; packaged LSP is not part of this smoke test.
