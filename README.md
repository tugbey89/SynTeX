# SynTeX

An AI-assisted LaTeX editor that runs locally on your computer. Built for writing academic papers and converting a draft
to different journal formats in one click.

## Features

**Editor and compiling (step 1)**
- LaTeX editor with syntax highlighting (CodeMirror 6) and line wrapping; undo history is kept when switching files
- **Ctrl+S** saves and compiles; optional auto-compile as you type
- PDF preview in a side panel (pdf.js): zoom, and the scroll position is kept on recompile
- Compile errors and warnings are listed; clicking one jumps to the line, and failing lines are marked in the editor

**Projects and references (step 2)**
- Create new projects from a template (with Unicode support, so non-English names and text work)
- **Open folder** (<kbd>Ctrl+O</kbd>): open any folder on your computer as a project without moving it. The folder stays
  where it is and shows up in the list with 📂; **✕** removes it from the list without touching its files. Build output goes
  to the folder's `.syntex/` subfolder. The list of added folders is kept in `~/.config/syntex/linked-projects.json`.
  The desktop app shows the system folder picker; in the browser you type the folder's full path.
- Create files (with folder paths such as `sections/intro.tex`), rename/move, delete (deleted files are moved to the
  `.syntex/trash` folder, not removed permanently), and choose the main file
- Upload files with the button or by drag and drop; figures go to `figures/` with LaTeX-safe names
  (`Şekil 1.PNG` → `figures/Sekil-1.png`)
- Image preview and one-click insertion of a `figure` environment
- **Add reference from DOI**: paste a DOI or doi.org link, and a tidy BibTeX entry with a non-clashing key is added to the
  `.bib` file; optionally `\cite{…}` is inserted at the cursor. Adding the same DOI twice gives a warning.
- Autocompletion: reference keys inside `\cite{` (with author, year and title), labels inside `\ref{`

**Journal conversion (step 3)**
- The **⇄ Convert to journal** button converts the draft to:

  | Target | Class | What it does |
  |---|---|---|
  | Physical Review B (Regular Article / Letter) | `revtex4-2` | author–affiliation blocks, `\maketitle` after the abstract, `acknowledgments` environment; keywords are removed (APS has you pick PhySH terms at submission) |
  | ACS Nano (Article) | `achemso`, `ancac3` | TOC graphic, lowercase `\keywords`, introduction heading removed, `suppinfo` / `acknowledgement` |
  | Nano Letters (Letter) | `achemso`, `nalefd` | optionally turns section headings into comments (statement sections are kept) |
  | General draft | `article` + `authblk` | journal-independent, convertible structure |

- Journal requirements are checked before converting: abstract length (ACS Nano 250, Nano Letters 150 words), keyword
  count (ACS Nano 5–7), word equivalents for PRB Letters per the APS length guide (4500), Nano Letters text length and
  figure count, required sections (Methods last), TOC graphic, Data Availability Statement, citations in the abstract,
  citations missing from the `.bib` file, and references without titles.
- The source project isn't changed: the result is written to a new project such as `<project>-prb`, `<project>-acsnano`,
  `<project>-nanolett` or `<project>-draft`. If a project with that name exists, the old one is moved to `projects/.trash`
  after you confirm.
- Recognized author formats: `authblk` (`\author[1]{…}` + `\affil[1]{…}`, used by the new-project template),
  REVTeX/achemso (`\author` + `\affiliation` + `\email`) and standard `\author{… \thanks{…} \and …}`.
  The corresponding author's email is taken from `\email{}` or `\thanks{}`.

> Journal requirements come from the APS and ACS author guidelines ([PRB](https://journals.aps.org/prb/authors),
> [APS length guide](https://journals.aps.org/authors/length-guide),
> [ACS Nano](https://researcher-resources.acs.org/publish/author_guidelines?coden=ancac3),
> [Nano Letters](https://researcher-resources.acs.org/publish/author_guidelines?coden=nalefd)).
> Guidelines can change; check before you submit.

**AI features (step 4, Claude API)**
- **✨ Fix with AI**: appears in the log panel when compiling fails. Claude reads the failing file and the compiler output
  and proposes the smallest fix, shown as a line-by-line diff; if you accept, it's applied in the editor (undo with Ctrl+Z).
- **✨ Writing assistant** (<kbd>Ctrl+Shift+A</kbd>): improves the academic tone of the selected text (or the paragraph at
  the cursor), fixes grammar, shortens, translates into English, or follows your own instruction. The response streams in
  and the result is shown as a word-level diff. Lost or added `\cite`, `\ref`, `\label` and math are flagged.
- **AI content review**: in the conversion dialog, reads the paper against the chosen journal's expectations (whether the
  abstract stands alone, emphasis on novelty and significance, unsupported claims, missing method details) and returns
  quoted findings ordered by importance. Counting and formatting rules are already checked automatically, so they aren't
  repeated.
- Model: Claude Opus 5.5. If a request is caught by a safety classifier, the API's server-side fallback
  (`fallbacks: "default"`) reruns it with a suitable model.

> **Connecting AI:** The easiest way is to run `ant auth login` in a terminal and sign in with your Claude Console account
> in the browser (no key needed). Alternatively, set the `ANTHROPIC_API_KEY` environment variable or enter a key with the
> app's **AI** button; the key is then stored in `~/.config/syntex/settings.json`, readable only by you. AI requests send
> the selected text or paper content to Anthropic and are billed to your API account.

**PDF ↔ source navigation (step 5, SyncTeX)**
- **Double-click** anywhere in the PDF preview: the editor opens the file and line that produced it, and briefly
  highlights the line (including section files included with `\input`).
- With the cursor on a line, press **Alt+Enter** or click **Show in PDF →**: the PDF scrolls there and highlights the line.
- Positions come from the last compile; unsaved changes can shift lines, so compile with Ctrl+S first.
  Clicking a compile error also highlights its line.

## Installation

Requirements: Node.js 22+ and [Tectonic](https://tectonic-typesetting.github.io). Works on Linux and Windows.

```bash
npm install
```

### Tectonic

Tectonic is a single executable that downloads missing LaTeX packages on first use. SynTeX looks for it in this order:

1. The `TECTONIC` environment variable
2. `bin/tectonic` (`bin\tectonic.exe` on Windows) in this folder
3. `PATH`

For Linux x86_64:

```bash
curl -L -o /tmp/tectonic.tar.gz "https://github.com/tectonic-typesetting/tectonic/releases/download/tectonic%400.17.0/tectonic-0.17.0-x86_64-unknown-linux-musl.tar.gz"
tar -xzf /tmp/tectonic.tar.gz -C bin/
```

For Windows x64 (PowerShell, in this folder):

```powershell
Invoke-WebRequest -Uri "https://github.com/tectonic-typesetting/tectonic/releases/download/tectonic%400.17.0/tectonic-0.17.0-x86_64-pc-windows-msvc.zip" -OutFile tectonic.zip
Expand-Archive tectonic.zip -DestinationPath bin -Force
```

The first compile can take a few minutes while packages download; later compiles take a few seconds.

> **Non-ASCII characters:** Tectonic uses the XeTeX engine, where `\usepackage[T1]{fontenc}` alone can't typeset
> letters such as ş, ğ or ı. The new-project template handles this with `iftex`: `fontspec` is loaded under XeTeX and
> `fontenc`/`inputenc` under pdfLaTeX, so the same file also compiles on journal submission systems.

## Running

### Desktop app

```bash
npm run desktop
```

Builds the interface and opens SynTeX in its own window. The server runs inside the app; nothing else needs to be started.

- **Projects** live in a `SynTeX` folder in your documents folder (`~/Documents/SynTeX` on this computer).
  On first launch, the development build **copies** the repository's `projects/` folder there; the copy in the repository
  stays as it is, and the two aren't kept in sync. Set the `SYNTEX_PROJECTS` environment variable to use another folder.
  **File → Show Projects Folder** opens it in the file manager.
- DOI and journal guideline links open in the system browser; **Open PDF** opens in a separate window.
- Closing the window with unsaved changes asks for confirmation. Window size and position are remembered.
- When started from the app menu, the app doesn't see shell environment variables (such as `ANTHROPIC_API_KEY` in
  `.bashrc`): use `ant auth login` or the app's **AI** button for AI.

**Dock and app menu (Linux, development build):**

```bash
npm run desktop:install-launcher
```

Adds SynTeX to the app menu; it shows in the dock with its logo and can be pinned. The launcher runs
`desktop/scripts/launch.sh`, which rebuilds only when the code has changed, so it usually opens in under a second. Also sets the logo as the repository
folder's icon. To remove it: `sh desktop/scripts/install-linux-launcher.sh --uninstall`.

On Ubuntu 23.10 and later, AppArmor blocks the user namespaces Electron's sandbox needs, so SynTeX started from the
dock or app menu exits right away ("The SUID sandbox helper binary was found, but is not configured correctly").
Allow it once with an AppArmor profile like the ones Ubuntu ships for other Electron apps; it covers the development
build and the AppImage:

```bash
sudo sh desktop/scripts/install-apparmor-profile.sh
```

`--uninstall` removes it. If you move the repository, run it again.

**Windows:** `npm run desktop` works the same way. Projects go to `Documents\SynTeX`; the API key and the list of
opened folders are kept in `%APPDATA%\SynTeX` (on Linux: `~/.config/syntex`). New file and project names must also be
valid on Windows (no `< > : " | ? * \`, no trailing dot or space, no reserved names such as `CON` or `aux`).

**Packaging (Linux):**

```bash
npm run dist:linux
```

Produces `desktop/release/SynTeX-<version>-x86_64.AppImage` (~140 MB). Tectonic is bundled from `bin/tectonic`, so the
target computer doesn't need it; make sure `bin/tectonic` exists before packaging. The AppImage is a snapshot of the code
at build time, so rebuild it after changes.

**Packaging (Windows):** run this on Windows, with `bin\tectonic.exe` in place:

```bash
npm run dist:win
```

Produces `desktop/release/SynTeX-Setup-<version>-x64.exe`, an installer that installs for the current user without
admin rights and adds Start menu and desktop shortcuts. The installer isn't code-signed, so Windows SmartScreen asks for
confirmation the first time ("More info" → "Run anyway").

**CI:** `.github/workflows/ci.yml` runs type checks, tests and an end-to-end smoke test (`server/scripts/smoke.ts`:
compile, SyncTeX, paths) on Linux and Windows, and builds the Windows installer as a downloadable artifact.

### In the browser (development)

```bash
npm run dev
```

Then open http://127.0.0.1:5173 in a browser. In this mode projects are in the repository's `projects/` folder.
Run tests with `npm test` and type checks with `npm run typecheck`. The server is only reachable from this computer
(`127.0.0.1`).

## Structure

```
desktop/  Electron shell: starts the server in its own process (src/main.ts), bundles with esbuild (build.mjs),
          electron-builder settings (electron-builder.yml)
server/   Fastify server: project/file operations, uploads, DOI lookup, compiling with Tectonic,
          journal conversion (src/convert: parser, journal profiles, requirement checks),
          Claude API (src/ai: error fixes, writing assistant, content review), SyncTeX (src/synctex.ts)
web/      React interface: editor, PDF preview, compile log, file tree, dialogs
shared/   Code shared by server and interface (BibTeX parser, word diff)
projects/ Paper projects (build output in each project's .syntex/ folder)
```

## Roadmap

1. ~~MVP: editor, compiling, PDF preview~~
2. ~~Projects and references: new projects/files, image uploads, BibTeX from DOI~~
3. ~~Journal conversion: PRB, ACS Nano, Nano Letters~~ (later: more journals)
4. ~~AI features: writing assistant, error fixes, journal requirement review~~
5. Polish: ~~SyncTeX (PDF ↔ source)~~, ~~desktop package (Linux AppImage)~~ (later: .deb, Windows/macOS)
