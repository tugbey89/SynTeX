# Third-party notices

SynTeX's own code is released under the MIT License (see [LICENSE](LICENSE)). The app is built on, and its installers
ship, the third-party software below. Each component stays under its own license; the full license texts are in the
packages under `node_modules/` (and, in the installed app, next to the bundled files).

## Bundled in the installers

| Component | Used for | License |
| --- | --- | --- |
| [Tectonic](https://github.com/tectonic-typesetting/tectonic) | Compiling LaTeX (bundled executable) | MIT |
| [Electron](https://github.com/electron/electron) (with Chromium and Node.js) | Desktop app shell | MIT; Chromium's components are listed in `LICENSES.chromium.html` inside the installed app |
| [React](https://github.com/facebook/react) | User interface | MIT |
| [CodeMirror 6](https://github.com/codemirror/dev) and [Lezer](https://github.com/lezer-parser) | Editor | MIT |
| [PDF.js](https://github.com/mozilla/pdf.js) (`pdfjs-dist`) | PDF preview | Apache-2.0 |
| [KaTeX](https://github.com/KaTeX/KaTeX) (including its fonts) | Math preview | MIT |
| [xterm.js](https://github.com/xtermjs/xterm.js) | Terminal | MIT |
| [node-pty](https://github.com/microsoft/node-pty) | Terminal | MIT |
| [Fastify](https://github.com/fastify/fastify) and its plugins | Local server | MIT |
| [Anthropic TypeScript SDK](https://github.com/anthropics/anthropic-sdk-typescript) | Claude API client | Apache-2.0 |
| [Zod](https://github.com/colinhacks/zod) | Input validation | MIT |
| [electron-updater](https://github.com/electron-userland/electron-builder) | Automatic updates | MIT |

Their remaining runtime dependencies are under permissive licenses (MIT, ISC, BSD-2-Clause, BSD-3-Clause,
Apache-2.0, BlueOak-1.0.0, 0BSD). Run `npx license-checker --production --summary` for the full, current list.

## Build tools only (not shipped)

Vite, esbuild, TypeScript, tsx, electron-builder and their dependencies are used only to build SynTeX. Among them,
Lightning CSS is under MPL-2.0 and a few small packages are under WTFPL or dual licenses; none of them is part of the
installers.

## Apache-2.0 components

PDF.js and the Anthropic TypeScript SDK are licensed under the Apache License, Version 2.0
(<https://www.apache.org/licenses/LICENSE-2.0>). They are distributed unmodified, with their own `LICENSE` and `NOTICE`
files where present.

## Project templates

The IUCr journals template (`server/templates/iucr`) is the International Union of Crystallography's own submission
template. `iucrjournals.cls`, `main.tex` (the IUCr `template.tex`) and the sample files are dedicated to the public
domain under CC0 1.0. `iucr.bst` is © International Union of Crystallography (generated with Patrick W. Daly's
`custom-bib`), and `harvard.sty` is © Peter Williams; both are distributed unmodified, as IUCr provides them to
authors.

## Trademarks

LaTeX, TeX, Claude, Google Drive and Google Docs are trademarks of their respective owners. SynTeX is an independent
project and is not affiliated with or endorsed by them.
