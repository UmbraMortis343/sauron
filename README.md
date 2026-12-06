# Marginalia

A desktop reader for research papers. Highlight what matters, mark terms you need to look up, and build a glossary that pops up in nested panels while you read.

## Download

**[Download the latest version for Windows](https://github.com/UmbraMortis343/sauron/releases/latest)**: under *Assets*, click **Marginalia-Setup.exe** and run it. If Windows says *Windows protected your PC*, click **More info**, then **Run anyway** (the installer isn't signed with a paid certificate). After that, Marginalia keeps itself up to date once you sign in under Settings → Sync.

## Checking what you're installing

All the code is here, under the MIT licence. Each release notes the exact commit it was built from and the SHA-256 checksum of `Marginalia-Setup.exe`. To check your download matches, run this in PowerShell and compare it with the release notes:

```powershell
Get-FileHash .\Marginalia-Setup.exe -Algorithm SHA256
```

The installer is built by GitHub Actions using [`ci/release.yml`](ci/release.yml) (in the developer's working repo it lives at `.github/workflows/release.yml`). You can also build it yourself from this code: see *Make an installer* below.

What leaves your computer: your library syncs to a cloud database only if you sign in to Sync, and each account can only read its own library and the team libraries it belongs to. Paper lookups send titles and DOIs to OpenAlex and Semantic Scholar (Settings → Paper lookups turns them off). Speech-to-text and OCR run on your computer. Claude is reached with your own Claude Code sign-in or API key.

Third-party code bundled in `src/renderer/vendor/` (pdf-lib, Tesseract.js, Transformers.js with ONNX Runtime) keeps its own licence, included next to it.

## Run it

You need **Node.js 20 or newer**. Check with `node -v` in a terminal. If it's missing, install the LTS version from <https://nodejs.org>.

In VS Code, open this folder, open a terminal (`` Ctrl+` ``), then:

```bash
npm install     # first time only, downloads Electron and pdf.js
npm start       # opens the app
```

`npm run dev` does the same but also opens the developer tools.

To debug, press **F5** in VS Code ("Debug Marginalia"). Breakpoints work in `src/main/*.js`. For the page itself, press `Ctrl+Shift+I` in the app.

## Updating

You don't run installers by hand. When code with a new version number in `package.json` lands on GitHub, the **Release** GitHub Action builds the Windows installer and uploads it to your cloud account. Every computer signed in to Sync then shows an **Update to X.Y.Z** button in the top bar: click it and Marginalia downloads the update, checks it arrived intact, closes, updates and reopens. It checks on start-up, when you switch back to it, and every five minutes.

So to ship a change: bump `"version"` in `package.json`, commit, push. The build takes about 10 minutes (watch it under the repo's **Actions** tab). Each release is also attached to a GitHub release, for installing on a new computer by hand.

Installers dropped into the updates folder (by default this project's `dist` folder) are offered too. Settings → Updates shows both.

One-time setup: the repo needs a secret called `SUPABASE_SECRET_KEY` (Supabase → Project Settings → API Keys → secret key), so the build can upload.

## Make an installer

```bash
npm run dist
```

This builds `dist/Marginalia Setup X.Y.Z.exe` on your own computer, the same thing the GitHub Action builds. Run it to install Marginalia like any other Windows app, with a Start menu entry and a desktop shortcut.

## Using it

- **Search:** `Ctrl+K` searches titles, the text inside every paper, highlights and notes, the glossary, discussions, saved references and map link reasons. Words match as you type, and endings match too: "calibration" finds "calibrated". Put a phrase in "quotes". `Ctrl+F` searches only the open paper. Opening a match inside a paper jumps to that page and marks the words.
- **Getting started:** a checklist in the bottom corner ticks itself off as you try each part of the app. Each step has a **Show me** button. The **?** in the top bar brings it back, and opens *What's what*, which explains every feature in one line.
- **Add papers:** the Add PDF button, `Ctrl+O`, or drag PDFs onto the window.
- **Highlight:** select text, then pick Important, Look up, Thought or Discuss, or press `1` to `4`. Discuss opens a Claude thread straight away.
- **Quick menu:** click any highlight (or hover, in Settings) to chat with Claude, edit the note, record a voice note, change its type, add it to the glossary or delete it.
- **Voice notes:** the microphone button in the quick menu (or **Voice note** on a card in Notes) records a clip of up to 5 minutes. `Esc` cancels. The clip is kept and what you said is written into the highlight's note (turn that off in Settings → Voice; older clips have a **Write it down** link). Clips play from the highlight and the Notes list, sync to your other computers, and travel with a paper you share to a team.
- **Dictate:** the mic button in the Discuss box and in note editors writes down what you say, so you can talk to Claude instead of typing. Speech is turned into text on your computer with Whisper (base.en, English). The first use downloads the model once (about 80 MB, into the app's data folder); after that it works offline and no audio leaves your computer.
- **Filing:** under each Claude reply you can save it as a note or add it to the glossary. When a point is settled, Claude may also suggest an entry with an Add button.
- **To-research list:** every Look up term collects here with the sentence it came from. Click Define to add it to the glossary.
- **Glossary panels:** defined terms are underlined in every paper. Hover one to open its panel, and hover a term inside that panel to open the next. Pin a panel to keep it open; pinned panels can be dragged.
- **Discuss:** every note has a Discuss button, and the reader bar has Discuss paper. Leave notes for yourself, or ask Claude (`Ctrl+Enter`). Follow-up questions continue the same conversation.
- **Google it (free):** a Google button in every discussion, the highlight menu and the To research list opens a normal Google search in your browser. It uses no Claude usage, so it suits quick lookups. In a discussion, `Alt+Enter` googles what you typed, or the passage if the box is empty.
- **Draft with Claude:** in the glossary editor, Claude writes a first draft of a definition from the passages where you found the term.
- **References:** right-click a citation like `[11]` (or "Smith et al., 2020") while reading. Marginalia finds that entry in the paper's reference list, looks it up, and offers **Interesting, save for later**, Google, Litmaps and Open. Saved references get a ★ by the citation and collect under *References to follow up* in the To research tab.
- **Scanned papers:** pages that are only images (old journal scans, theses, phone photos) are read with OCR on your computer when you open the paper. A copy of the PDF with an invisible text layer replaces it in your library, so highlighting, search, citations, Claude and the map all work, and the readable copy syncs. A paper with just a few scanned pages offers **Make readable** instead; the paper's ⋯ menu has **Read scanned pages** too. English only; about 5 to 10 seconds a page.
- **Short notes:** *Save key points as note* under a Claude reply saves 3 to 5 one-line points (Claude writes them; without Claude, the key sentences); *Save all* keeps the whole reply. The full reply always stays in the discussion. Long notes show their first lines with *Show all*, and *Shorten to key points* (undoable). The arrow on each note card minimises it to one line; *Minimise all* does every card. Minimised cards are remembered on this computer.
- **Undo:** deleting a highlight, a paper, a glossary term, a voice note, a saved reference or a map link shows **Undo** in the message at the bottom, and `Ctrl+Z` (outside a text box) brings back the last thing you deleted, up to 20 back in a session. A deleted paper comes back with its highlights, discussions and saved references. Inside a text box `Ctrl+Z` undoes typing as usual.
- **Appearance:** drag the left edge of the side panel to make it wider (double-click resets it). Settings → Appearance sets the size of text and buttons (90% to 140%) and how PDF pages look when Windows is in dark mode: dimmed (default), dark pages, or bright white.
- **Glossary underlines:** abbreviations and very short terms (DLT, US, CT) are only underlined with matching capitals, so "US" doesn't catch "us". Each term's editor has *Underline in papers* to change that, or to stop underlining a common word.

## Paper map

The **Map** button (`Ctrl+M`) shows your library as a graph. Each PDF is matched to a real paper on OpenAlex (by its DOI, arXiv id or title; you can correct a match). Lines come from the papers themselves: a solid line when one cites the other, a dashed line when they share references. Draw your own with **Link to…**. Click any line to write why two papers connect, or have Claude draft a reason you can edit.

- **Suggestions** (side panel) come in three kinds, each with a one-line reason:
  - *Close*: papers several of yours cite, or that cite yours.
  - *Related*: similar in content, from Semantic Scholar. This also finds new papers that nothing cites yet.
  - *Further afield*: papers from other fields that cite or relate to yours.
  Save one to your follow-up list, open it, or ask Claude why it might matter.
- **Litmaps:** Litmaps has no way to start a search from another app. So **Find in Litmaps** copies the title and DOI and opens Litmaps for you to paste. To send a set of papers, select them (shift-click) and **Export for Litmaps**: you get a `.bib` file for Litmaps' Import.
- Lookups use OpenAlex and Semantic Scholar, which are free and use no Claude usage. Settings → Paper lookups can turn them off, or take a free OpenAlex key for a bigger daily allowance.

- **Look:** like Litmaps: each paper is a circle labelled by first author and year (its full title shows when you select it), bigger when it's cited more. Lines curve between papers with no arrowheads: solid for citations, dashed for shared references, thicker for links you made. Selecting a paper brings its connections forward.
- **Colours:** right-click a paper (or use the swatches in its details) to give it a colour; select several to colour them together. Colours sync with your other settings.
- **Citations over time:** the third arrangement is a chart, year published across and citations up (log scale), like Litmaps' default view.
- **Get a paper:** *Open* on a suggestion, saved reference, map paper or citation opens its page in Marginalia's own browser window. Sign in through your university as usual and download the PDF: it goes straight into your library, matched to the paper you opened. A PDF that opens in the page gets an **Add this PDF to library** button. Only that window's PDF downloads are picked up; other files, and anything you download in your usual browser, are left alone. The window keeps its own logins (Settings → Paper lookups → *Sign out of publisher sites* clears them); the arrow button opens the current page in your usual browser.

## Sync between computers

Settings → Sync: create an account once (email and password), then sign in with the same details on each computer. Your papers, highlights, glossary and discussions then stay the same everywhere.

Forgot your password? Click **Forgot password?**, enter your email and send the reset email. Paste the code from it, or the link (right-click → Copy link), into Marginalia. If you already clicked the link and your browser shows a page that won't load, paste that page's address instead. Then choose a new password. Signed in, **Change password** sets a new one. If sign-in says the cloud isn't answering, the cloud project was asleep after a quiet week: try again a minute later.

- Each computer keeps its own copy, so Marginalia still works offline. Changes upload a moment after you make them and download live while you're online.
- PDFs upload once and download the first time you open them on the other computer.
- If both computers change the same item before syncing, the most recent upload wins.
- The first time a computer signs in, what's in the cloud wins for anything both have, and anything only on that computer is uploaded.
- The cloud side is a Supabase project; see `supabase/README.md`.

## Team libraries

Your own library stays private. A **team library** is a second library shared with everyone in it: papers, highlights, notes, the glossary, saved references, map links and discussions with Claude. Each person's questions to Claude use their own Claude account.

- **Make one:** Settings → Team → add your name → Make a team library.
- **Invite people:** Settings → Team → Invite someone. Copy the invite message and send it; it has the download link and an invite code that works for 14 days.
- **Join one:** install Marginalia, sign in under Settings → Sync, then enter the code under Settings → Team.
- **Switch:** use the **My library / <team>** switch at the top of the library list.
- **Share a paper:** in My library, click the share icon next to a paper. It copies the PDF, your highlights, notes and discussions on it, and the glossary terms you looked up, into the team library. From then on the two copies are separate.
- In the team library, things other people wrote show their name.
- Each team library is a separate folder on your computer, `Documents\Marginalia Teams\<team>`, and it syncs the same way your own library does.
- **Download page:** teammates install from `github.com/UmbraMortis343/sauron`, a public repo holding only the installer, no code. The Release action publishes to it when the repo has a `RELEASES_TOKEN` secret. After that, the app updates itself through the cloud like yours does.

## Connecting Claude

Claude can reply in two ways. Choose one in Settings (`Ctrl+,`):

1. **Your Claude plan, through Claude Code (default).** Marginalia runs the Claude Code app on your computer, so replies count toward your Pro or Max plan, the same as using Claude Code yourself. To set it up, open PowerShell and run `irm https://claude.ai/install.ps1 | iex`, then open a new terminal, run `claude` once and sign in. Settings shows "Connected" when it's ready.
2. **An Anthropic API key.** Billed per reply on an API account, separate from your plan.

What Claude is told at the start of each conversation:

- **Your research brief**, from Settings. It starts with a suggestion based on the project; edit it to say what you're after.
- **How Marginalia works**: what the three highlight types mean, how the glossary works, and that it's replying in a thread (`DISCUSS_SYSTEM` in `src/renderer/js/discuss.js`).
- **The paper's full text**, with page numbers. Very long papers are trimmed to the opening pages and the pages around the passage.
- **Your other highlights and notes** on that paper, and **your glossary**.
- **The passage** the thread is about, with your note and the text around it.

Follow-ups only send your new message, because Claude Code keeps the conversation. If that conversation can't be resumed, Marginalia starts a new one with the full context again.

Claude Code runs in a separate folder (`%APPDATA%\Marginalia\claude-workspace`) and gets no file or command tools there, only web search. You can turn web search off in Settings.
- **Export:** Markdown for the research list, glossary or a paper's notes, or a full `.json` backup.

| Shortcut | Action |
| --- | --- |
| `Ctrl+O` | Add PDFs |
| `Ctrl+=` / `Ctrl+-` / `Ctrl+0` | Zoom in / out / fit width |
| `Ctrl+1` / `Ctrl+2` / `Ctrl+3` | Notes / To research / Glossary |
| `Ctrl+Shift+B` | Full backup |
| `Ctrl+,` | Settings |
| `Esc` | Close the top glossary panel |

## Where your data lives

Your library is a folder, by default `Documents\Marginalia Library`:

```
Marginalia Library/
  library.db         everything except the PDFs: papers, highlights, glossary,
                     discussions, saved references, map links, your research brief,
                     and a full-text search index (including the papers' own text)
  pdfs/              the PDFs themselves
  voice/             voice notes on highlights (.webm audio)
  json-backup-<date>/  only if you upgraded from before 0.8: the old JSON files, kept as a backup
```

`library.db` is a standard SQLite file, so any SQLite tool can open it. Every record is in the `docs` table as JSON, and `search` is the full-text index. Marginalia writes to it directly, with no -wal side files, so the folder is safe to copy while the app is closed.

Sync keeps your computers in step. Export → Full backup saves everything, PDFs included, as one file. You can move the folder from Settings. App settings, the encrypted API key and the speech model (`models\`) are kept in `%APPDATA%\Marginalia`.

## Project layout

```
src/
  main/                 Electron main process (Node)
    main.js             window, app:// file serving, menu shortcuts, requests from the page
    preload.js          the bridge: the only things the page can ask the computer to do
    store.js            the library database (SQLite, built into Electron) and its search index
    settings.js         window size, library location, encrypted API key
    claude.js           talks to Claude: runs Claude Code (your plan) or calls the API
    sync.js             keeps the library in step with your cloud account
    remote-supabase.js  the cloud side of sync (and update downloads)
    updates.js          finds, downloads and installs new versions
    scholar.js          OpenAlex and Semantic Scholar lookups, cached for a week
  renderer/             the app's interface (runs like a web page)
    index.html
    styles.css          all styling; colour and font tokens are at the top
    assets/sample.pdf   the sample paper
    js/
      main.js           start-up and global wiring
      state.js          shared state
      storage.js        storage interface (LocalBackend today; a sync backend can slot in here)
      reader.js         pdf.js rendering, highlights, selecting text
      glossary.js       term matching, nested hover panels, term editor
      views.js          library list, notes, to-research list, glossary tab
      library.js        adding papers, sample paper, exports and backups
      discuss.js        discussion threads, and the context Claude gets
      scholar.js        matching PDFs to papers, reading reference lists, Litmaps and BibTeX
      refs.js           right-click a citation; the References to follow up list
      map.js            the paper map: graph, links and reasons, side panel
      recs.js           suggestions: close, related, further afield
      settings.js       settings dialog
      sample-data.js    example glossary terms for the sample paper
      dom.js            small helpers
build/                  app icon for the installer
scripts/publish-release.js   uploads a built installer to the cloud (used by the Release action)
.github/workflows/release.yml  builds and publishes a new version when package.json's version changes
supabase/README.md      what's in the cloud database
```

## Next steps

- **Team sync:** implement the interface in `src/renderer/js/storage.js` with Supabase (logins, database, PDF storage, live updates) and add a "Shared library" option in Settings.
- **Paper map:** a graph of papers and how they connect, with links suggested from shared references and a reason on each link (written by you or drafted by Claude).
- **Reference suggestions:** read each paper's reference list and suggest relevant papers to add.

Tip: run `git init` here and commit before each change, so you can always roll back.
