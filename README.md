# SynTeX

An AI-assisted LaTeX editor that runs locally on your computer. Built for writing academic papers and converting a draft
to different journal formats in one click.

## Features

**Editor and compiling (step 1)**
- LaTeX editor with syntax highlighting (CodeMirror 6) and line wrapping; undo history is kept when switching files
- **Ctrl+S** saves and compiles. Opening a project shows its last PDF without compiling. The **Auto** switch next to
  Compile makes it compile by itself: when you pause typing, when files change outside SynTeX (an agent, a co-author),
  and on opening if something changed since the last PDF
- PDF preview in a side panel (pdf.js): zoom, and the scroll position is kept on recompile
- Compile errors and warnings are listed; clicking one jumps to the line, and failing lines are marked in the editor
- Comments are shown in grey italics. **% Hide comments** (above the editor, remembered) folds runs of comment lines
  into one "⋯ N comment lines hidden" bar and end-of-line comments into "%…"; the line with the cursor always stays
  visible and the file itself is unchanged. Click a bar to show them again. **Ctrl+/** comments or uncomments lines.
- **History** (above the editor): every save keeps a version of the file in the project's `.syntex/history/` folder
  (saves within 5 minutes are merged; the newest 150 automatic versions are kept). The first save also keeps the file as
  it was before ("original"), and **Save version now** keeps a version that is never merged or pruned. Pick a version to
  see what restoring it would change, line by line; **Restore this version** puts it in the editor (Ctrl+Z undoes it),
  saves and recompiles, and keeps the replaced text as a "before restore" version.
- **Search** (next to Files, or <kbd>Ctrl+Shift+F</kbd>): finds text in all of the project's text files, optionally with
  the same capitals, as whole words, or as a regular expression. The arrow next to it opens the replacement: every match
  shows what it would become, and one, a file's, or all of them can be replaced. **Undo** in the message takes it back,
  and the earlier texts stay in the files' History as "before replace".
- **Table** (top bar): a grid to type in or to paste cells into from Excel, LibreOffice or Google Sheets; `%`, `&` and
  the like are escaped and number columns align right. With the cursor in a `tabular`, the button edits that table
  (tables with merged cells are left to the source).
- **Paste a picture** (<kbd>Ctrl+V</kbd> in a `.tex` file): it's saved in `figures/` under the name you give, and a
  `figure` with it goes in under the cursor's line.
- **Word count** in the log panel's header, counted as you type in all files of the document; click it for the abstract,
  captions and each section.
- **Search in the PDF**: the magnifier above the preview, or <kbd>Ctrl+F</kbd> after clicking the PDF. Words
  hyphenated at a line's end are found too.
- **Spelling** (above the editor, off by default): marks misspelled words and leaves commands, formulas, keys,
  comments and abbreviations (DFT, MoS2) alone. In the desktop app several languages can be checked at once (such as English and Turkish);
  right-click a word for suggestions or **Add to dictionary**. On Linux and Windows each dictionary is downloaded once
  from Google's servers, where Chromium keeps them; macOS uses its own. In a browser its own
  dictionaries are used, and only the paragraphs you type in are marked.
- **>_ Terminal** (<kbd>Ctrl+`</kbd>): a terminal docked at the bottom of the window, started in the project's folder
  with your own shell (a login shell on Linux and macOS, PowerShell on Windows; `SYNTEX_SHELL` overrides it). Drag its top
  edge to resize; hiding it (▾ or <kbd>Ctrl+`</kbd>) keeps the shell running, ✕ ends it. <kbd>Ctrl+C</kbd> copies when
  text is selected, <kbd>Ctrl+Shift+V</kbd> pastes, and <kbd>Ctrl+S</kbd> still saves and compiles. The shell runs on
  the local SynTeX server (node-pty) and only SynTeX's own page can connect to it.
- **>_ Coding agent**: the terminal's header button (**▶**) starts a terminal agent in the project folder; it edits the
  files itself with your own subscription, no API key. **▾** next to it picks the agent (Claude Code `claude`, Antigravity `agy`, Gemini CLI `gemini` or Codex CLI
  `codex`, whichever are installed), the model (Antigravity's list comes from `agy models`, shown as models with the
  effort levels each takes; any model name can be typed) and the effort level; empty means the agent's own default.
  The choice is remembered per agent. Compile problems are fixed with the log panel's **Fix** buttons, which use the
  agent or API chosen for fixes in AI settings.

**Projects and references (step 2)**
- **☰ Projects** lists every project, most recently opened first (or by name or last change), with where it is, when
  it was opened and changed, and whether it's synced with Google Drive; type to search, Enter opens the first match.
  From there: **New project** (from a template, with Unicode support, so non-English names and text work), **Open
  folder**, **Open shared** (Google Drive), and per project **Rename**, **Duplicate** (a fresh copy in the projects
  folder, without build output, history or the Drive link), **Show folder** (desktop app) and **Move to trash** (to the
  projects folder's `.trash`, from where it can be moved back) or, for an outside folder, **Remove from list**. Opening
  times are kept in `~/.config/syntex/recent-projects.json`. The project menu in the top bar switches quickly, most
  recent first; each project is marked 💻 (only on this computer) or ☁ (synced with Google Drive), and so is the open
  one. **✕** takes a project off the menu and **Clear menu** takes off all but the open one; nothing is deleted, the
  Projects screen still lists them, and opening one puts it back (kept in `~/.config/syntex/project-menu.json`).
- **Open folder** (<kbd>Ctrl+O</kbd>): open any folder on your computer as a project without moving it. The folder stays
  where it is and shows up in the list with 📂; removing it from the list doesn't touch its files, and renaming it only
  changes its name in SynTeX. Build output goes to the folder's `.syntex/` subfolder. The list of added folders is kept
  in `~/.config/syntex/linked-projects.json`. The desktop app shows the system folder picker; in the browser you type the
  folder's full path.
- Files added or changed by other programs (file manager, terminal, another editor) show up within a few seconds.
- Create files (with folder paths such as `sections/intro.tex`), rename/move, delete (deleted files are moved to the
  `.syntex/trash` folder, not removed permanently), and choose the main file. Compiling while a `.tex` file of its own
  (one with `\documentclass`) is open compiles that file and shows its PDF, without making it the main file; parts
  such as `sections/intro.tex` compile the main file. **Save PDF** saves the PDF shown.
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
  | Physical Review Letters (Letter) | `revtex4-2`, `prl` | as PRB; length checked against 3750 word equivalents |
  | Applied Physics Letters (Letter) | `revtex4-2`, `aip,apl` | optionally removes section headings; 3000-word and five-figure checks; AIP "Supplementary Material" section |
  | Applied Physics Reviews (Original Research) | `revtex4-2`, `aip,jap` | REVTeX has no APR option, so the general AIP style is used |
  | J. Phys. Chem. Lett. (Letter) | `achemso`, `jpclcd` | optionally removes headings but keeps "Experimental Methods"; 150-word abstract, 1500–4000 words, 3–5 figures |
  | J. Phys. Chem. C (Article) | `achemso`, `jpccck` | labeled sections, 100–200-word abstract |
  | ACS Applied Materials & Interfaces (Article) | `achemso`, `aamick` | 300-word abstract, separate Introduction |
  | Chemistry of Materials (Article) | `achemso`, `cmatex` | Experimental Section before the Results |
  | Nanoscale, J. Mater. Chem. A, J. Mater. Chem. C, PCCP (Full paper) | `article` + `rsc.bst` | RSC's template is optional and not on CTAN; superscript references and placeholders for the required Conflicts of interest and Data availability statements |
  | Carbon (Research paper) | `elsarticle` | front matter, Highlights placeholders, graphical abstract, `\sep` keywords, `elsarticle-num` references |
  | General draft | `article` + `authblk` | journal-independent, convertible structure |

- Journal requirements are checked before converting: abstract length (ACS Nano 250, Nano Letters 150 words), keyword
  count (ACS Nano 5–7), word equivalents for PRB Letters per the APS length guide (4500), Nano Letters text length and
  figure count, required sections (Methods last), TOC graphic, Data Availability Statement, citations in the abstract,
  citations missing from the `.bib` file, and references without titles.
- **Times-like font** (checkbox in the conversion dialog, remembered): no journal class sets a body font, so by
  default the PDF uses LaTeX's Latin Modern. With the option on, text is set in TeX Gyre Termes (sans: Heros) and math
  in newtx under Tectonic/XeTeX, and `newtxtext`/`newtxmath` under pdfLaTeX; clashing packages such as `amssymb` or
  `mathptmx` are removed. Journals re-typeset accepted papers in their own fonts, so this only changes how the
  submission PDF looks.
- **Journal look** (checkbox, every journal except the general draft): a preview styled after the journal's published
  page, measured from published papers: two columns, Times-like text with sans-serif headings, and the publisher's
  masthead colours and running heads (AIP red band with the journal URL, ACS blue rules, "Article"/"Letter" tag and grey
  abstract box with "■ INTRODUCTION" headings, RSC grey-blue "PAPER" band, APS "PHYSICAL REVIEW B" running head on the
  REVTeX reprint layout; Elsevier (Carbon) as on its 2026 pages: 210 × 280 mm, Charis SIL text and STIX Two math, grey masthead box,
  flush-left title with blue author marks, ARTICLE INFO column beside the abstract, "Fig. 1." captions). Single-column figures sized with `\textwidth` get `\columnwidth`. It is
  written under a `-<journal>-look` name so the submission version stays; logos, DOIs and volume
  details aren't reproduced. Use it to read or share a preprint, not to submit.
- The dialog asks where the result goes:
  - **A new .tex file** in the project, beside the main file, under a name you give (suggested: `main-prb.tex`,
    `main-acsnano.tex`, `main-draft.tex`…). Figures and `.bib` files are shared; **Make it the main file** afterwards
    compiles it instead of the old one (switch back with right-click → Set as main file).
  - **Overwrite the main file.** Its current text stays in the file's History as "before conversion".
  - **A copy of the whole project in a new folder** next to it, such as `<project>-prb`. For a folder opened from
    elsewhere (📂) the copy goes beside that folder and is added to the project list; the dialog shows the full path.
    If the folder exists, the old one is moved to the projects folder's `.trash` after you confirm.

  An existing file or folder is only replaced after you tick "Replace it".
- Recognized author formats: `authblk` (`\author[1]{…}` + `\affil[1]{…}`, used by the new-project template),
  REVTeX/achemso (`\author` + `\affiliation` + `\email`) and standard `\author{… \thanks{…} \and …}`.
  The corresponding author's email is taken from `\email{}` or `\thanks{}`.

> Journal requirements come from the publishers' author guidelines (APS: [PRB](https://journals.aps.org/prb/authors),
> [PRL](https://journals.aps.org/prl/authors), [length guide](https://journals.aps.org/authors/length-guide); AIP:
> [author instructions](https://pubs.aip.org/pages/author-instructions); ACS: author guidelines for
> [ACS Nano](https://researcher-resources.acs.org/publish/author_guidelines?coden=ancac3),
> [Nano Letters](https://researcher-resources.acs.org/publish/author_guidelines?coden=nalefd),
> [JPC Letters](https://researcher-resources.acs.org/publish/author_guidelines?coden=jpclcd),
> [JPC C](https://researcher-resources.acs.org/publish/author_guidelines?coden=jpccck),
> [ACS AMI](https://researcher-resources.acs.org/publish/author_guidelines?coden=aamick),
> [Chem. Mater.](https://researcher-resources.acs.org/publish/author_guidelines?coden=cmatex); RSC:
> [Nanoscale](https://www.rsc.org/publishing/publish-with-us/publish-a-journal-article/nanoscale),
> [JMC A](https://www.rsc.org/publishing/publish-with-us/publish-a-journal-article/journal-of-materials-chemistry-a),
> [JMC C](https://www.rsc.org/publishing/publish-with-us/publish-a-journal-article/journal-of-materials-chemistry-c),
> [PCCP](https://www.rsc.org/publishing/publish-with-us/publish-a-journal-article/pccp)).
> Carbon's [guide for authors](https://www.sciencedirect.com/journal/carbon/publish/guide-for-authors) couldn't be read
> automatically, so its checks are warnings based on Elsevier's general rules. Guidelines can change; check before you submit.

**AI features (step 4: Claude, OpenAI or Gemini)**
- **Fix with AI**: "Fix errors with AI" appears in the log panel when compiling fails, and every error or warning row
  has its own **Fix** button (e.g. for overfull boxes or undefined references). Claude reads the file and the compiler
  output and proposes the smallest fix, shown as a line-by-line diff; if you accept, it's applied in the editor (undo with
  Ctrl+Z). For harmless warnings it says so instead of changing anything.
- **AI assistant** (the button in the top bar, or <kbd>Ctrl+Shift+A</kbd> for the selected text or the paragraph at the
  cursor): one window and one conversation for questions, changes to the project and rewriting a passage. The
  conversation is kept until SynTeX is reloaded.
  - **Ask or say what to change**: "which references are never cited?", then "remove them from the .bib file". A coding
    agent (Claude Code or Antigravity, whichever is installed; its own sign-in, no API key) answers, or edits the
    project's files, without its terminal screen. Every changed file is listed with a line-by-line diff, **Undo changes**
    puts the files back, and the earlier texts are kept in their History ("before AI change"). Unsaved edits are saved
    first. The window can be closed while it works. With **Only answer, don't change files** ticked it isn't given
    permission to edit. It can't run commands here; for that, or for Gemini CLI and Codex, use the terminal (**▶**).
  - **Rewrite the selected text**: the buttons above the box improve its academic tone, fix grammar, shorten it, translate
    it into English, or follow the instruction you wrote (<kbd>Ctrl+Enter</kbd>). The result is shown as a word-level diff
    and goes in the file only when you press **Replace text**. Lost or added `\cite`, `\ref`, `\label` and math are
    flagged. Also on the editor's right-click menu.
  - **Without an agent**, the AI chosen in the settings answers from the project's `.tex` and `.bib` files, and other text
    files you name, up to a size limit; under each answer it says which files it read. It doesn't see inside figures or
    PDFs and never changes a file. Rewriting the selected text works as above.
- **AI content review**: in the conversion dialog, reads the paper against the chosen journal's expectations (whether the
  abstract stands alone, emphasis on novelty and significance, unsupported claims, missing method details) and returns
  quoted findings ordered by importance. Counting and formatting rules are already checked automatically, so they aren't
  repeated.
- **Model per task**: in the **AI** settings choose the model for fixing, the writing assistant and the journal review
  separately (prices per million tokens, input / output):

  | Model | Price | Good for |
  |---|---|---|
  | Claude Fable 5.2 | $8 / $40 | most capable; demanding journal reviews |
  | Claude Opus 5.5 (default) | $4 / $20 | balanced; fixing errors and reviews |
  | Claude Sonnet 5.5 | $2 / $10 | faster and cheaper; the writing assistant |
  | Claude Haiku 5.5 | $0.10 / $0.50 | very cheap; grammar and shortening |
  | GPT-6.3 Astra / GPT-6.2 Sol / GPT-6.1 Terra / GPT-6 Luna | $8 / $40 · $2 / $10 · $1 / $5 · $0.10 / $0.50 | OpenAI (Responses API) |
  | Gemini 4 Carbon / 4 Neon / 4 Hydrogen / 3.8 Flash | $4 / $20 · $3 / $15 · $1.50 / $7.50 · $0.75 / $3.75 | Google Gemini API |

  OpenAI and Gemini are called over plain HTTPS (no extra packages) and return the same structured fixes and reviews
  through JSON schemas.

  If a request is caught by a safety classifier, the API's server-side fallback (`fallbacks: "default"`) reruns it with
  a suitable model. Haiku 5.5 doesn't support this, so a refused request there simply returns an error.

> **Connecting AI:** Open the app's **AI** settings and add a key for any of the three providers; you only need the
> ones whose models you choose. For Claude the easiest way is `ant auth login` in a terminal (no key needed); the
> `ANTHROPIC_API_KEY`, `OPENAI_API_KEY` and `GEMINI_API_KEY` (or `GOOGLE_API_KEY`) environment variables also work. Keys
> entered in the app are stored in `~/.config/syntex/settings.json`, readable only by you. AI requests send the selected
> text or paper content to the provider of the chosen model and are billed to your account there.

**PDF ↔ source navigation (step 5, SyncTeX)**
- **Double-click** anywhere in the PDF preview: the editor opens the file and line that produced it, and briefly
  highlights the line (including section files included with `\input`).
- With the cursor on a line, press **Alt+Enter** or click **Show in PDF →**: the PDF scrolls there and highlights the line.
- Positions come from the last compile; unsaved changes can shift lines, so compile with Ctrl+S first.
  Clicking a compile error also highlights its line.

**Asking AI about text on the PDF**
- Drag over a passage, a formula or a word in the PDF preview: a small window opens under it, where you can ask about it
  (or copy it). The answer appears there, so the page stays in view, and you can go on asking.
- The AI gets the selected text, the LaTeX behind it (found with SyncTeX, as formulas come out garbled in a PDF) and the
  project's files. It's the AI assistant's conversation: **Open in the assistant** continues it there, for example to
  have something changed; from the PDF, questions are only answered. Pictures aren't sent.

**Translating text on the PDF and in Citations (optional)**
- Off by default; turn on **Translate text on the PDF and in Citations** in AI settings. Then drag over a passage, or
  <kbd>Alt</kbd>+double-click a word: its language is detected, and you choose the language to translate into in the popup
  (remembered) or in the settings. The free translation sends the selected text to MyMemory; **AI translation** uses your AI
  settings. On the PDF, the box for questions is in the same popup. In the **Citations** column a plain double-click on a
  word is enough.

**Submitting and revising** (**Submit** in the top bar)
- **Submission package**: a `.zip` with only the files the paper uses, ready for a journal or arXiv. By default sections
  are put into one `.tex` file and comments are removed (your own files keep them); the reference list can go inside the
  `.tex`, and the PDF can be added. Missing figures, unknown citations and labels and the like are listed first, and the
  package is compiled on its own to check that nothing is missing.
- **PDF with marked changes**: compares the paper with an earlier version from its History or with another `.tex` file, and
  saves `<project>-changes.pdf` with added text in blue and deleted text in red, struck through. Your files aren't changed.
- **Answer the referees**: paste the editor's letter; it is split into its points, in the referees' own words. Choose the
  version they read, and each point is linked to what you changed since, with a drafted reply to edit. A reply never
  claims a change that isn't there: what only you can say is left as `[AUTHORS: …]`. **Make the letter** writes
  `response-to-reviewers.tex` with each comment, your reply and the changed sentences. Your paper isn't changed.
- **Check the references**: cited but missing entries, entries never cited (removable), incomplete ones, repeated works
  and keys, and author lists BibTeX would misread; no AI and no internet needed. **Check online** compares the cited
  entries with Crossref and arXiv: retracted papers, preprints published since, and a wrong DOI, year, volume, page or
  journal, each with a button to put it right. Only DOIs, arXiv numbers, titles and the first author's name are sent.
- **Check the numbers**: the AI looks for quantities that the abstract, text, tables, captions or SI give differently, and
  for percentages that don't follow from their values. Each finding is checked a second time; click a place to go to it.
- **Check with Paperpal**: for those with a [Paperpal](https://paperpal.com) account. Connect it once in the browser, then
  choose similarity, references or journal requirements. SynTeX makes the PDF, shows how many words it has and, as far as
  known, how many you have left; only when you press **Send to Paperpal** does the PDF go to your Paperpal account. The
  results appear in the window, with links to the full reports. Paperpal's grammar check isn't included: it only takes
  Word files. The sign-in is kept on this computer, in `paperpal.json` in SynTeX's settings folder.
- **Citations** (top bar): a column with every sentence that cites something and, for each cited paper, whether it says
  so, under its number in the PDF's reference list: *Supported*, *Partly*, *Contradicted* or *Not found*, with the
  reason and the passage it rests on. Click a sentence to go to it, or a passage to see it in the paper's PDF; the arrows open and close each sentence
  and each source on its own. Papers are
  read from the PDFs in the folder `pdf_of_references` next to the `.tex` file (spelling variants of the name are
  recognised); each PDF finds its reference by title, DOI or arXiv number, and you can choose it yourself. Without a PDF
  the abstract in the `.bib` entry is used. A passage that isn't in the source word for word is never shown. The AI's
  model is chosen in the **AI** settings (one request per paper); the papers' text and the results stay in the project's
  `.syntex/` folder.
  - **Find the other …** looks for free, legal copies of the missing PDFs (arXiv, open-access archives) and puts them in the
    folder once their text shows they are the right paper. For the others there's a link to the publisher.
  - **Find a better source** (in an open sentence) searches the literature and your own `.bib` file, reads the most
    promising papers and shows those that say what the sentence says. Only general search words are sent. *Use instead*
    or *Add beside it* changes the `\cite` and adds the `.bib` entry; nothing changes before that, and it can be undone.
  - **Needs a citation** lists statements that need a source and have none; *Find a source* works there too.
  - The searches use OpenAlex, which allows a limited number a day without a key; then Crossref is searched instead. A free
    OpenAlex key raises the limit: paste it in the **AI** settings under *Paper search* (or set `OPENALEX_API_KEY`).
- **Columns**: the source, the citations and the PDF go in any order: drag a column by its **⠿** handle, or click the
  handle for *Move left / Move right / Hide*. Drag the borders for the widths. SynTeX remembers both.

**Notes**
- Select text and choose **Add a note…** (right-click) or **+** in the **Notes** tab. The words are marked in the editor;
  a note can be answered, resolved, opened again or deleted, and follows its words as the text changes. The `.tex` files
  aren't touched: notes are kept in the project's `.syntex-notes/` folder, which travels through Google Drive, so
  co-authors see and answer them (they need this version of SynTeX or later).

**Working together through Google Drive (step 6)**
- **☁ Drive** (top bar) → **Share with Google Drive** copies the open project to a `SynTeX – <project>` folder in your
  Drive, every file as it is: `.tex` and `.bib` files stay plain text files, figures stay images, subfolders stay
  subfolders. You then share the folder with co-authors in Drive itself (Share → their e-mail, as Editor); SynTeX never
  invites anyone or changes sharing settings.
- In a co-author's SynTeX the project then shows up under **☁ Drive → Open from Google Drive** (with who shared it):
  **Download and open**. **Choose a folder in Google Drive…** browses *My Drive* and *Shared with me* folder by folder,
  so any Drive folder can be opened as a project, also one SynTeX didn't make (up to 2000 files); pasting the folder's
  Drive link works too. SynTeX downloads it (into a new project, or an empty
  folder chosen on the desktop) and keeps it in sync. Everyone uses SynTeX on their own computer and compiles there, so
  each computer always has the project's files; the Drive folder is where they meet.
- While a shared project is open, SynTeX saves as you type (after a 1.5-second pause) and sends the change to Drive;
  others' changes arrive within a few seconds and are applied in the editor without moving your cursor (Ctrl+Z undoes
  only your own typing). Files added in the file panel (also by dropping them there) go to the Drive folder, and files
  someone puts in the Drive folder appear in the file panel. **Save and compile** first sends your pending changes and
  fetches everyone's latest text. The button shows the state: *Synced · 3 s ago*, *Sending…*, *Offline*.
- Edits to the same file merge, line by line and then word by word. Where two people changed the very same words, your
  text is kept and the other version is saved in the file's **History** as a *sync conflict*; no version is lost
  silently. That holds when two people send a change within the same moment too: each upload records which version it
  was built on, and the SynTeX whose upload was replaced merges its change back in. Figures and other files changed on
  both sides keep Drive's version; yours goes to `.syntex/trash`. Renames, new files and deletions travel both ways;
  deleting moves files to Drive's trash and locally to `.syntex/trash`, never deleting permanently. The project's
  `.syntex/` folder is never sent to Drive; notes on the text (`.syntex-notes/`) are.
- **Who's where:** co-authors appear as coloured initials in the top bar (click to jump to their line), as a dot next to
  the file they're in, and as a coloured mark with their name on their line in the editor. Records older than a minute
  are hidden. This isn't live typing or live cursors.
- Earlier versions of SynTeX kept text files as Google Docs. The first time this version syncs such a project, each Doc
  becomes a plain file of the same name (with any unsent local changes merged in) and the Doc goes to Drive's trash.
  Everyone working on the project needs this version: an older SynTeX can't see the new files.
- **Stop syncing…** in the same dialog unlinks the project; the files stay on your computer and in Drive.

**Keeping all your projects in Drive (to work on other computers)**
- **☁ Drive → Keep all my projects in Google Drive** copies every project on this computer, including folders added with
  **Open folder**, to its own `SynTeX – <project>` Drive folder, the same way as **Share with Google Drive**. Only you
  can see these folders unless you share them in Drive. New, duplicated and added projects follow by themselves within a
  few seconds, and SynTeX checks again every 5 minutes.
- Nothing has to be saved or uploaded by hand. Linked projects save as you type, and the change reaches Drive within a
  few seconds. When the desktop app closes, it saves what was just typed and sends whatever Drive doesn't have yet
  (waiting at most about 10 seconds). Stopping `npm start` with Ctrl+C does the same. Anything that still didn't get
  through (e.g. offline) is sent at the next start, as are changes made by other programs to projects that aren't open.
- On another computer: choose the same Google client file (or copy `google-client.json`, see below), connect the same Google
  account, and open **☁ Drive**. **In your Drive, not on this computer** lists your projects there: **Download and open**
  one, or **Download all**.
- A project you stop syncing (**Stop syncing…**) isn't uploaded again by itself. If a project here has the same name as
  an unlinked one in your Drive (the same paper copied another way), it isn't uploaded twice: the dialog offers **Upload as
  a separate copy** or **Don't back up**. To keep Drive's version instead, move the local copy to the trash and
  download it. The setting is kept in `~/.config/syntex/gdrive-backup.json`.

> **Setting up Google (once per research group):** the published installers have no Google client built in, so that nobody
> depends on someone else's Google Cloud project and its limit of 100 people. One person sets a client up, for free, and
> gives its file to the others, who only do steps 4 and 5. **☁ Drive** shows these steps too, with links to the pages.
> 1. In the [Google Cloud console](https://console.cloud.google.com), create a project and enable the **Google Drive
>    API** (no other API is needed).
> 2. Configure the OAuth consent screen (External, or Internal for a Google Workspace organization) with the scopes
>    `openid`, `email`, `profile` and `.../auth/drive`. SynTeX needs the whole Drive to see every file in a shared
>    project folder, including the ones co-authors add. Google calls this scope *restricted*: while the app is in
>    *Testing*, add your co-authors as test users, and Google expires the sign-in after 7 days (SynTeX then asks to
>    connect again). **Publish app** (Audience → *In production*) lifts both without verification; until the app is
>    verified, Google shows *"Google hasn't verified this app"* at sign-in (*Advanced → Go to* your app's name) and allows at
>    most 100 users, enough for a research group. Internal apps of a Workspace organization have neither limit.
> 3. Create an **OAuth client ID** of type **Desktop app** and press **Download JSON** right away: Google shows the
>    secret only then.
> 4. In SynTeX, open **☁ Drive** and choose that file (or enter the client ID and client secret). They're saved in
>    `~/.config/syntex/google-client.json` (`%APPDATA%\SynTeX\google-client.json` on Windows), readable only by you;
>    each computer needs them once. Send the file to co-authors privately. They can also set up clients of their own: who can
>    open a project depends only on how its Drive folder is shared. Everyone then needs a SynTeX later than 0.4.2: earlier
>    versions can undo a co-author's change if the co-author uses another client. Alternatively set `SYNTEX_GOOGLE_CLIENT_ID`
>    and `SYNTEX_GOOGLE_CLIENT_SECRET` (they take precedence; set when building `npm run desktop` / `dist:*`, they're embedded
>    in that build, so co-authors using it enter nothing; `npm run release` leaves them out). Google treats a desktop
>    app's client secret as not secret, but keep it out of version control anyway.
> 5. **☁ Drive → Connect Google account** opens Google's sign-in in your browser and comes back to SynTeX on
>    `http://127.0.0.1:<port>/api/google/callback`. The connection (refresh token) is stored in
>    `~/.config/syntex/google.json` (`%APPDATA%\SynTeX\google.json` on Windows), readable only by you; the interface
>    never receives it. On Google's page, tick *"See, edit, create and delete all of your Google
>    Drive files"*: Google leaves it unticked, and SynTeX can't connect without it. **Disconnect** deletes the
>    connection from this computer only. To withdraw SynTeX's access on all your computers, remove it under
>    [your Google Account's connections](https://myaccount.google.com/connections). A connection made by an earlier
>    SynTeX (which asked only for its own files) has to be made again; SynTeX says so.

## Installation

Requirements: Node.js 22+ and [Tectonic](https://tectonic-typesetting.github.io). Works on Linux, Windows and macOS.
On a Mac, shortcuts use ⌘ where this README says Ctrl (⌘S, ⌘O, ⌘/…) and the interface shows them that way; Ctrl+`
(terminal) stays Ctrl, and in the terminal Ctrl+C always interrupts while ⌘C/⌘V copy and paste.

```bash
npm install
```

The terminal uses `node-pty`, a native module. It ships prebuilt binaries for Windows and macOS; on Linux `npm install`
compiles it, which needs `python3`, `make` and a C++ compiler (`sudo apt install build-essential python3`). If npm
skipped its install script, run `npm rebuild node-pty`. Without it everything else works; the terminal says it's missing.
On macOS npm installs node-pty's helper program without permission to run; `npm install` fixes that
(`desktop/scripts/node-pty-permissions.mjs`), and so does SynTeX when it starts a terminal.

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

For macOS, with [Homebrew](https://brew.sh) (`brew install tectonic`, found through `PATH`), or the release build in
`bin/` (Apple silicon; use `x86_64-apple-darwin` for an Intel Mac):

```bash
curl -L -o /tmp/tectonic.tar.gz "https://github.com/tectonic-typesetting/tectonic/releases/download/tectonic%400.17.0/tectonic-0.17.0-aarch64-apple-darwin.tar.gz"
tar -xzf /tmp/tectonic.tar.gz -C bin/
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
- **Updates:** a few seconds after starting, SynTeX checks for a newer version and shows **⬆ Update** in the top bar
  when there is one; **Help → Check for Updates…** (or the link in ☰ Projects) checks now. Run from the repository
  (this build, the dock launcher), it compares the branch with its remote branch (`git fetch`); **Update and restart**
  saves open files, fast-forwards the branch, runs `npm install` if a package file changed, rebuilds and restarts. It
  won't update over uncommitted changes to SynTeX's own files or over local commits; use git then. The installed app
  compares its version with the latest [release](https://github.com/tugbey89/SynTeX/releases) of this
  repository. On Windows and as an AppImage,
  **Update and restart** saves open files, downloads the new version (electron-updater), installs it and restarts; on
  macOS (not signed, so it can't replace itself) it links to the download.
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

To open the development build without a terminal, `npm run desktop:install-launcher:win` puts a **SynTeX (dev)** shortcut
on the desktop. It opens SynTeX with the repository's latest code, committed or not, and rebuilds only when the code has
changed. It shares projects and settings with the installed SynTeX, so only one of the two runs at a time. To remove it:
`powershell -ExecutionPolicy Bypass -File desktop\scripts\install-windows-launcher.ps1 -Uninstall`.

**macOS:** `npm run desktop` works the same way (install the Xcode command line tools for git: `xcode-select --install`).
Projects go to `~/Documents/SynTeX`; settings are kept in `~/.config/syntex`, as on Linux. SynTeX has the usual Mac
menus (SynTeX, File, Edit, View, Window, Help), and closing its window quits it. Started from the Finder or the Dock, the
app takes `PATH` from your login shell, so Tectonic, git and `claude` installed with Homebrew are found; other variables
from your shell profile (such as `ANTHROPIC_API_KEY`) still aren't seen, so use `ant auth login` or the **AI** button.
File names that differ only in case are the same file on a Mac, as on Windows.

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

**Packaging (macOS):** run this on a Mac, with the macOS `bin/tectonic` in place (the Homebrew one isn't bundled):

```bash
npm run dist:mac
```

Produces `desktop/release/SynTeX-<version>-<arch>.dmg` for the Mac's own processor (`arm64` on Apple silicon, `x64` on
Intel); CI builds both. Open it and drag SynTeX to Applications. The app has no Apple Developer ID signature (only an ad-hoc one) and
isn't notarized, so the first time macOS refuses to open it: right-click SynTeX in Applications → **Open** → **Open**,
or **System Settings → Privacy & Security → Open Anyway**. If macOS says the app "is damaged" (a copy downloaded from
the internet), run `xattr -cr /Applications/SynTeX.app` once.

**Publishing a release:** installers are published as [releases](https://github.com/tugbey89/SynTeX/releases) of this
repository, made from the `v<version>` tag (the script pushes the tag if GitHub doesn't have it yet); installed copies
look for new versions there. With the GitHub CLI signed in (`gh auth login`) and a clean working tree:

```bash
npm run release -- 0.2.0
```

sets the version, commits `Release 0.2.0`, tags `v0.2.0`, builds the installer for this platform and creates the
release with the installer, its `.blockmap` and the update feed (`latest.yml` on Windows, `latest-linux.yml` on Linux).
Run `npm run release` (no version) on the other platform to add its installer to the same release. `--dry-run` builds
and lists the files without publishing, `--skip-build` publishes what `desktop/release` holds, `--notes "…"` replaces
the notes (by default the commit subjects since the last `v*` tag). Push the commit and tag afterwards
(`git push --follow-tags`). Releases are public, so the script builds them without Google client settings, even if the
`SYNTEX_GOOGLE_*` variables are set; with `--skip-build`, make sure the installer was built without them.

*From CI, without building anything here:* every CI run on `master` uploads, as artifacts, all a release needs from
Linux (`SynTeX-<version>-x86_64.AppImage`, which carries its own blockmap, and `latest-linux.yml`), Windows
(`SynTeX-Setup-<version>-x64.exe`, its `.blockmap`, `latest.yml`) and macOS (`SynTeX-<version>-arm64.dmg` and
`SynTeX-<version>-x64.dmg`, each with its `.blockmap`). To publish them:

```bash
npm run release -- 0.2.0 --prepare
```

```bash
git push --follow-tags
```

```bash
npm run release -- --from-ci <run-id> --dry-run
```

```bash
npm run release -- --from-ci <run-id>
```

`--prepare` only sets the version, commits `Release 0.2.0` and tags `v0.2.0`. Once the CI run for that push has passed
(its id is the number at the end of its URL, or see `gh run list --workflow ci.yml`), `--from-ci` downloads its
artifacts with `gh run download`, checks that the run succeeded and built the commit tagged `v<version>` here, and that each
`latest*.yml` names this version and only installers being published, then creates the `v<version>` release,
or adds the files to it (`gh release upload --clobber`) if it exists. `--dry-run` downloads and checks
without publishing. The AppImage is built from a clean checkout on Ubuntu 22.04, so it also starts on Linux systems older than
the one it was published from. CI's installers have no Google client settings (see *Setting up
Google*). Artifacts are kept for 90 days.

**CI:** `.github/workflows/ci.yml` runs type checks, tests and an end-to-end smoke test (`server/scripts/smoke.ts`:
compile, SyncTeX, paths) on Linux (Ubuntu 22.04), Windows and macOS for every push and pull request, and builds the Linux AppImage, the Windows installer
and the macOS `.dmg`s (Apple silicon on `macos-latest`, Intel on `macos-15-intel`) as downloadable artifacts, with the
blockmaps and update feed a release needs (see *From CI* above). It can also be started by hand (**Actions → CI → Run workflow**).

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
          Claude API (src/ai: error fixes, writing assistant, content review), SyncTeX (src/synctex.ts),
          Google Drive sync (src/google: sign-in, Drive/Docs client, sync engine, fake Google for tests)
web/      React interface: editor, PDF preview, compile log, file tree, dialogs
shared/   Code shared by server and interface (BibTeX parser and check, word diff, line diff and three-way merge,
          project search, tables, notes, word count, marked changes)
projects/ Paper projects (build output in each project's .syntex/ folder)
```

## Roadmap

1. ~~MVP: editor, compiling, PDF preview~~
2. ~~Projects and references: new projects/files, image uploads, BibTeX from DOI~~
3. ~~Journal conversion: APS, AIP, ACS, RSC and Elsevier journals~~
4. ~~AI features: writing assistant, error fixes, journal requirement review~~
5. Polish: ~~SyncTeX (PDF ↔ source)~~, ~~desktop package (Linux AppImage, Windows installer, macOS .dmg)~~ (later: .deb, signed builds)

## License

SynTeX is released under the [MIT License](LICENSE). It builds on, and its installers bundle, third-party software
(Tectonic, Electron, PDF.js, CodeMirror, KaTeX and others) under their own licenses; see
[THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
