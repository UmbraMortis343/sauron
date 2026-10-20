// Entry point: start-up, data subscriptions and global wiring.
import { $, $$, el, toast } from "./dom.js";
import { S, R, P } from "./state.js";
import { LocalBackend } from "./storage.js";
import { rebuildGlossIndex, remarkAllPages, refreshPanels, initPanelEvents, closeTopPanel } from "./glossary.js";
import { openPaper, closeReader, refreshHighlights, initReaderEvents, hideTools, toolsVisible, thoughtBoxOpen, closeThoughtBox, annotate, openThoughtBox, discussSelection, zoomBy, fitWidth } from "./reader.js";
import { renderAll, renderInspector, setTab, setPane, setSync, renderSwitcher } from "./views.js";
import { importFiles, loadSample, restoreBackup, exportKind, indexLibraryText, reindexPaper } from "./library.js";
import { renderOcrBar } from "./ocr.js";
import { initLayout } from "./layout.js";
import { openSettings } from "./settings.js";
import { initUpdates } from "./updates.js";
import { initHighlightMenu, closeMenu, menuOpen, refreshMenu } from "./hlmenu.js";
import { initRefEvents, closeRefMenu, refMenuOpen } from "./refs.js";
import { initGuide, renderGuide, teamWelcome } from "./guide.js";
import { initSearch, searchOpen, closeSearch } from "./search.js";
import { checkRecording } from "./voice.js";
import { initMap, renderMap, mapOpen, toggleMap } from "./map.js";
import { initDiscussEvents, refreshClaudeStatus, openThread, closeThread, threadCount, threadIdFor } from "./discuss.js";

// A starting brief, taken from what the project is for. Edit it in Settings.
const SUGGESTED_BRIEF = "I'm working out how to turn two orthogonal X-rays (front and side views) into a 3D model of the anatomy. I read papers to understand existing reconstruction methods, what inputs and calibration they need, how accurate they are, and where they fail, so I can choose and build an approach.";

// pdf.js runs its parser in a worker served from the app's own files.
pdfjsLib.GlobalWorkerOptions.workerSrc = "/node_modules/pdfjs-dist/build/pdf.worker.min.js";

async function boot() {
  document.body.dataset.pane = "read";
  renderAll();
  const api = window.marginalia;
  if (!api) { $("#pages").replaceChildren(el("div", { class: "loading", text: "Marginalia needs to run inside its desktop app. Start it with npm start." })); return; }

  S.backend = LocalBackend(api);
  try { await S.backend.init(); }
  catch (e) { toast("Couldn't read the library folder: " + e.message, true); }

  const lib = await api.libraryInfo();
  S.libraryPath = lib.path;
  const libs = await api.libraries();
  S.lib = { active: libs.active, teams: libs.teams };
  document.body.dataset.library = libs.active === "personal" ? "personal" : "team";
  if (lib.migrated) toast("Your library now lives in one database file, library.db (" + lib.migrated.count + " records moved). The old files are kept in " + lib.migrated.backup.split(/[\\/]/).pop() + ".");
  showSync(await api.sync.status());
  api.sync.onStatus(showSync);
  api.onRemoteChanges((changes) => S.backend.applyRemote(changes));
  refreshClaudeStatus().then(() => { renderAll(); renderGuide(); });

  S.backend.subscribe("papers", (list) => { S.papers = new Map(list.map((d) => [d.id, d])); onData("papers"); });
  S.backend.subscribe("annotations", (list) => { S.anns = new Map(list.map((d) => [d.id, d])); onData("annotations"); });
  S.backend.subscribe("glossary", (list) => { S.gloss = new Map(list.map((d) => [d.id, d])); onData("glossary"); });
  S.backend.subscribe("threads", (list) => { S.threads = new Map(list.map((d) => [d.id, d])); onData("threads"); });
  S.backend.subscribe("refs", (list) => { S.refs = new Map(list.map((d) => [d.id, d])); onData("refs"); });
  S.backend.subscribe("links", (list) => { S.links = new Map(list.map((d) => [d.id, d])); onData("links"); });
  S.backend.subscribe("meta", (list) => { S.meta = new Map(list.map((d) => [d.id, d])); S.brief = (S.meta.get("brief") || {}).text || ""; onData("meta"); });

  // The getting-started checklist, and a welcome the first time you open a team library.
  initGuide();
  teamWelcome();

  // Index papers' text for search, in the background.
  setTimeout(indexLibraryText, 3000);
  if (S.lib.active !== "personal") return;   // team libraries start empty: no sample, no starter brief

  // First run: a suggested research brief so Claude has context from day one.
  if (!S.backend.get("meta", "brief")) await S.backend.put("meta", "brief", { text: SUGGESTED_BRIEF, suggested: true, at: Date.now() });

  // First run: open the sample so there's something to try.
  if (S.papers.size === 0 && !S.backend.get("meta", "sampled")) {
    await S.backend.put("meta", "sampled", { at: Date.now() });
    await loadSample(true);
  }
}

let lastAutoOpen = null, lastPaperCount = 0;
const lastRefs = new Map();   // paperId -> PDF file it uses (changes when scanned pages are made readable)
function onData(kind) {
  if (kind === "glossary") { rebuildGlossIndex(); remarkAllPages(); refreshPanels(); }
  if (kind === "annotations" || kind === "glossary" || kind === "threads" || kind === "refs") refreshHighlights();
  if (kind === "annotations") checkRecording();
  if (kind === "annotations" || kind === "threads") refreshMenu();
  if (S.pendingOpen && S.papers.has(S.pendingOpen)) openPaper(S.pendingOpen);
  else if (!S.cur && S.papers.size) {
    let want = null; try { want = localStorage.getItem("marginalia:last"); } catch {}
    const id = want && S.papers.has(want) ? want : [...S.papers.values()].sort((a, b) => (b.addedAt || 0) - (a.addedAt || 0))[0].id;
    if (lastAutoOpen !== id) { lastAutoOpen = id; openPaper(id); }
  }
  if (S.cur && kind === "papers" && !S.papers.has(S.cur)) closeReader();
  updatePaperThreadButton();
  renderAll();
  renderGuide();
  if (kind === "papers") {
    for (const p of S.papers.values()) {
      const was = lastRefs.get(p.id); lastRefs.set(p.id, p.ref);
      if (was && was !== p.ref) reindexPaper(p.id);   // e.g. made readable on your other computer
    }
    renderOcrBar();
  }
  if (kind === "papers" && S.papers.size !== lastPaperCount) { const grew = S.papers.size > lastPaperCount; lastPaperCount = S.papers.size; if (grew) setTimeout(indexLibraryText, 1500); }
  if (mapOpen() && (kind === "papers" || kind === "links" || kind === "annotations" || kind === "meta")) renderMap();
}

function updatePaperThreadButton() {
  const n = S.cur ? threadCount(threadIdFor({ paperId: S.cur })) : 0;
  $("#paperThreadLabel").textContent = n ? "Discuss paper · " + n : "Discuss paper";
}

/* ---------- wiring ---------- */
function wire() {
  initPanelEvents();
  initReaderEvents();
  initLayout();
  initDiscussEvents();
  initHighlightMenu();
  initRefEvents();
  initMap();
  initSearch();
  initUpdates();
  $("#paperThreadBtn").addEventListener("click", () => { if (S.cur) openThread({ paperId: S.cur }); });

  $("#importBtn").addEventListener("click", () => $("#fileInput").click());
  $("#fileInput").addEventListener("change", (e) => { const f = [...e.target.files]; e.target.value = ""; importFiles(f); });
  $("#backupInput").addEventListener("change", (e) => { const f = e.target.files[0]; e.target.value = ""; if (f) restoreBackup(f); });
  $("#settingsBtn").addEventListener("click", openSettings);
  $("#syncPill").addEventListener("click", () => {
    if (S.sync && S.sync.configured) openSettings({ focus: "sync" });
    else if (window.marginalia) window.marginalia.revealLibrary();
  });
  $$(".tab").forEach((b) => b.addEventListener("click", () => setTab(b.dataset.tab)));
  $$("#tabbar button").forEach((b) => b.addEventListener("click", () => { if (b.dataset.m === "read") setPane("read"); else { setPane("inspect"); setTab(b.dataset.m); } }));
  $("#railToggle").addEventListener("click", () => { document.body.dataset.rail = document.body.dataset.rail === "open" ? "" : "open"; });

  const exportBtn = $("#exportBtn"), exportMenu = $("#exportMenu");
  exportBtn.addEventListener("click", (e) => { e.stopPropagation(); exportMenu.hidden = !exportMenu.hidden; exportBtn.setAttribute("aria-expanded", String(!exportMenu.hidden)); });
  exportMenu.addEventListener("click", (e) => { const b = e.target.closest("button[data-export]"); if (!b) return; exportMenu.hidden = true; exportKind(b.dataset.export); });
  document.addEventListener("click", (e) => {
    if (!e.target.closest) return;
    if (!e.target.closest(".menu")) { exportMenu.hidden = true; exportBtn.setAttribute("aria-expanded", "false"); }
    if (document.body.dataset.rail === "open" && !e.target.closest("#rail,#railToggle")) document.body.dataset.rail = "";
  });

  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape") {
      if (searchOpen()) return closeSearch();
      if (refMenuOpen()) return closeRefMenu();
      if (thoughtBoxOpen()) return closeThoughtBox();
      if (toolsVisible()) return hideTools();
      if (menuOpen()) return closeMenu();
      if (closeTopPanel()) return;
      if (S.thread && !(e.target.closest && e.target.closest("input,textarea,.dialog"))) closeThread();
      return;
    }
    if (e.target.closest && e.target.closest("input,textarea,[contenteditable]")) return;
    // Ctrl+Z outside a text box: bring back what you last deleted.
    if ((e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === "z") { e.preventDefault(); import("./undo.js").then((u) => u.undo()); return; }
    if (toolsVisible() && ["1", "2", "3", "4"].includes(e.key)) {
      e.preventDefault();
      if (e.key === "1") annotate("important"); else if (e.key === "2") annotate("lookup"); else if (e.key === "3") openThoughtBox(); else discussSelection();
    }
  });

  // Drop PDFs from File Explorer anywhere on the window.
  let depth = 0; const reader = $("#reader");
  const hasFiles = (e) => [...((e.dataTransfer && e.dataTransfer.types) || [])].includes("Files");
  addEventListener("dragenter", (e) => { if (!hasFiles(e)) return; depth++; if (depth === 1) reader.append(el("div", { class: "dropzone", id: "dz" }, "Drop PDFs to add them")); });
  addEventListener("dragleave", () => { depth = Math.max(0, depth - 1); if (!depth) { const d = $("#dz"); if (d) d.remove(); } });
  addEventListener("dragover", (e) => { if (hasFiles(e)) e.preventDefault(); });
  addEventListener("drop", (e) => { if (!hasFiles(e)) return; e.preventDefault(); depth = 0; const d = $("#dz"); if (d) d.remove(); importFiles([...e.dataTransfer.files]); });

  // PDFs downloaded in the "Get a paper" window go into the library.
  if (window.marginalia && window.marginalia.paperBrowser) window.marginalia.paperBrowser.onPdf((pdf) => import("./scholar.js").then((m) => m.receiveBrowserPdf(pdf)));

  // Keyboard shortcuts from the app menu.
  if (window.marginalia) window.marginalia.onMenu((action) => {
    const map = {
      "import": () => $("#fileInput").click(),
      "restore": () => $("#backupInput").click(),
      "export-research": () => exportKind("research"),
      "export-glossary": () => exportKind("glossary"),
      "export-notes": () => exportKind("notes"),
      "export-backup": () => exportKind("backup"),
      "settings": openSettings,
      // Ctrl+Z: in a text box it undoes typing; anywhere else it brings back what you last deleted.
      "undo": () => {
        const a = document.activeElement;
        if (a && (a.matches("input,textarea") || a.isContentEditable)) document.execCommand("undo");
        else import("./undo.js").then((u) => u.undo());
      },
      "map": () => toggleMap(),
      "zoom-in": () => zoomBy(1.15),
      "zoom-out": () => zoomBy(1 / 1.15),
      "zoom-fit": fitWidth,
      "tab-notes": () => setTab("notes"),
      "tab-research": () => setTab("research"),
      "tab-glossary": () => setTab("glossary"),
    };
    if (map[action]) map[action]();
  });
}

wire();
boot();

// The pill in the top bar shows where your library is saved and how sync is doing.
function showSync(st) {
  S.sync = st;
  // who you are (for "by" on what you write) and which teams you're in
  if (st.userId) S.me = { id: st.userId, name: st.myName || (st.email ? st.email.split("@")[0] : null) };
  if (st.teams) S.lib.teams = st.teams;
  renderSwitcher();
  renderGuide();
  const ago = st.lastSync ? new Date(st.lastSync).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" }) : null;
  const views = {
    off: ["local", "Saved on this computer", "Library folder: " + (S.libraryPath || "") + "\nClick to open it."],
    "signed-out": ["local", "Sync off", "Saved on this computer. Click to sign in and sync with your other computer."],
    syncing: ["saving", "Syncing…", st.pending ? st.pending + " change" + (st.pending > 1 ? "s" : "") + " to upload" : "Checking for changes"],
    synced: ["synced", "Synced", "Signed in as " + st.email + (ago ? ". Last synced at " + ago + "." : "")],
    offline: ["saving", "Offline", st.message || "Changes will upload when you're back online."],
    error: ["error", "Sync problem", (st.message || "Sync stopped.") + " Click for details."],
  };
  const [state, text, title] = views[st.phase] || views.off;
  setSync(state, text, title);
}
