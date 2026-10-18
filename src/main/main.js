// Marginalia — Electron main process.
// Creates the window, serves the page from the app:// scheme, owns the
// library on disk, and answers the page's requests from preload.js.
const { app, BrowserWindow, protocol, net, ipcMain, dialog, shell, Menu, nativeTheme, screen } = require("electron");
const path = require("node:path");
const fs = require("node:fs");
const { pathToFileURL } = require("node:url");
const { LibraryStore } = require("./store");
const settings = require("./settings");
const claude = require("./claude");
const updates = require("./updates");
const scholar = require("./scholar");
const { Sync } = require("./sync");

const ROOT = path.join(__dirname, "..", "..");
const RENDERER = path.join(ROOT, "src", "renderer");
const DEV = process.argv.includes("--dev");
const BAR_HEIGHT = 48;

protocol.registerSchemesAsPrivileged([
  { scheme: "app", privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true } },
]);

if (!app.requestSingleInstanceLock()) app.quit();
if (process.platform === "win32") app.setAppUserModelId("nz.karthik.marginalia");

let win = null;
let store = null;
let quitting = false;
let sync = null;
const toPage = (channel, payload) => { if (win && !win.isDestroyed()) win.webContents.send(channel, payload); };

const defaultLibrary = () => path.join(app.getPath("documents"), "Marginalia Library");
const libraryDir = () => settings.read().libraryPath || defaultLibrary();

/* ---------- serving the page ---------- */
// app://marginalia/index.html          -> src/renderer/index.html
// app://marginalia/node_modules/x/y.js -> node_modules/x/y.js (pdf.js, fonts)
function resolveAsset(urlPath) {
  const p = decodeURIComponent(urlPath);
  const base = p.startsWith("/node_modules/") ? ROOT : RENDERER;
  const file = path.normalize(path.join(base, p));
  return file.startsWith(base) ? file : null;
}

/* ---------- window ---------- */
function overlayColors() {
  return nativeTheme.shouldUseDarkColors
    ? { color: "#131b22", symbolColor: "#e2e9ef", height: BAR_HEIGHT }
    : { color: "#fbfcfd", symbolColor: "#16212b", height: BAR_HEIGHT };
}

function savedBounds() {
  const s = settings.read();
  const b = s.bounds;
  if (!b) return { width: 1440, height: 920 };
  // Ignore saved bounds that are now off-screen (e.g. a monitor was unplugged).
  const visible = screen.getAllDisplays().some((d) => {
    const a = d.workArea;
    return b.x < a.x + a.width - 80 && b.x + b.width > a.x + 80 && b.y >= a.y - 20 && b.y < a.y + a.height - 80;
  });
  return visible ? b : { width: b.width, height: b.height };
}

function createWindow() {
  const bounds = savedBounds();
  win = new BrowserWindow({
    ...bounds,
    minWidth: 860,
    minHeight: 560,
    show: false,
    title: "Marginalia",
    backgroundColor: nativeTheme.shouldUseDarkColors ? "#0c1217" : "#e9eef2",
    titleBarStyle: "hidden",
    titleBarOverlay: overlayColors(),
    icon: path.join(ROOT, "build", "icon.png"),
    webPreferences: {
      preload: path.join(__dirname, "preload.js"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      spellcheck: true,
    },
  });
  if (settings.read().maximized) win.maximize();
  win.once("ready-to-show", () => win.show());
  win.loadURL("app://marginalia/index.html");

  // Links open in the browser; the window itself never navigates away.
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//.test(url)) shell.openExternal(url);
    return { action: "deny" };
  });
  win.webContents.on("will-navigate", (e, url) => { if (!url.startsWith("app://")) e.preventDefault(); });

  const remember = () => {
    if (!win || win.isDestroyed()) return;
    const maximized = win.isMaximized();
    settings.write(maximized ? { maximized } : { maximized, bounds: win.getBounds() });
  };
  win.on("resize", debounce(remember, 400));
  win.on("move", debounce(remember, 400));
  win.on("closed", () => { win = null; });
  win.on("focus", () => { if (sync && sync.user) sync.schedulePull(200); });

  if (DEV) win.webContents.openDevTools({ mode: "detach" });
}

nativeTheme.on("updated", () => {
  if (win && !win.isDestroyed() && process.platform !== "darwin") win.setTitleBarOverlay(overlayColors());
});

/* ---------- menu (hidden, but its shortcuts still work) ---------- */
function send(action) { if (win) win.webContents.send("menu", action); }
function buildMenu() {
  const template = [
    {
      label: "File",
      submenu: [
        { label: "Add PDFs…", accelerator: "CmdOrCtrl+O", click: () => send("import") },
        { label: "Restore a backup…", click: () => send("restore") },
        { type: "separator" },
        { label: "Export to-research list…", accelerator: "CmdOrCtrl+Shift+R", click: () => send("export-research") },
        { label: "Export glossary…", accelerator: "CmdOrCtrl+Shift+G", click: () => send("export-glossary") },
        { label: "Export notes for this paper…", accelerator: "CmdOrCtrl+Shift+N", click: () => send("export-notes") },
        { label: "Full backup…", accelerator: "CmdOrCtrl+Shift+B", click: () => send("export-backup") },
        { type: "separator" },
        { label: "Settings", accelerator: "CmdOrCtrl+,", click: () => send("settings") },
        { type: "separator" },
        { role: "quit" },
      ],
    },
    { label: "Edit", submenu: [{ role: "undo" }, { role: "redo" }, { type: "separator" }, { role: "cut" }, { role: "copy" }, { role: "paste" }, { role: "selectAll" }] },
    {
      label: "View",
      submenu: [
        { label: "Zoom in", accelerator: "CmdOrCtrl+=", click: () => send("zoom-in") },
        { label: "Zoom in", accelerator: "CmdOrCtrl+Plus", visible: false, click: () => send("zoom-in") },
        { label: "Zoom out", accelerator: "CmdOrCtrl+-", click: () => send("zoom-out") },
        { label: "Fit width", accelerator: "CmdOrCtrl+0", click: () => send("zoom-fit") },
        { type: "separator" },
        { label: "Notes", accelerator: "CmdOrCtrl+1", click: () => send("tab-notes") },
        { label: "To research", accelerator: "CmdOrCtrl+2", click: () => send("tab-research") },
        { label: "Glossary", accelerator: "CmdOrCtrl+3", click: () => send("tab-glossary") },
        { label: "Paper map", accelerator: "CmdOrCtrl+M", click: () => send("map") },
        { type: "separator" },
        { role: "reload", accelerator: "CmdOrCtrl+R" },
        { role: "toggleDevTools", accelerator: "CmdOrCtrl+Shift+I" },
        { role: "togglefullscreen" },
      ],
    },
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

/* ---------- requests from the page ---------- */
function registerIpc() {
  ipcMain.handle("lib:load", () => store.all());
  ipcMain.handle("lib:put", (_e, c, id, doc) => { store.put(c, id, doc); return true; });
  ipcMain.handle("lib:del", (_e, c, id) => { store.del(c, id); return true; });

  ipcMain.handle("pdf:save", (_e, key, bytes) => store.savePdf(key, bytes));
  ipcMain.handle("pdf:load", async (_e, key) => (await store.loadPdf(key)) || (sync ? await sync.fetchPdf(key) : null));

  ipcMain.handle("sync:status", () => sync.status());
  ipcMain.handle("sync:signIn", (_e, email, password) => sync.signIn(email, password));
  ipcMain.handle("sync:signUp", (_e, email, password) => sync.signUp(email, password));
  ipcMain.handle("sync:signOut", () => sync.signOut());
  ipcMain.handle("sync:now", () => sync.syncNow());
  ipcMain.handle("sync:configure", (_e, patch) => sync.configure(patch || {}));
  ipcMain.handle("pdf:delete", (_e, key) => store.deletePdf(key));

  ipcMain.handle("lib:info", () => ({ path: store.dir, isDefault: store.dir === defaultLibrary(), migrated: store.migrated }));
  // Full-text search over everything in the library, and indexing papers' text for it.
  ipcMain.handle("lib:search", (_e, q, opts) => store.search(q, opts || {}));
  ipcMain.handle("lib:indexText", (_e, paperId, pages) => store.indexText(paperId, pages));
  ipcMain.handle("lib:textIndexed", () => store.textIndexed());
  ipcMain.handle("lib:reveal", () => shell.openPath(store.dir));
  ipcMain.handle("lib:change", async () => {
    const r = await dialog.showOpenDialog(win, {
      title: "Choose a folder for your Marginalia library",
      properties: ["openDirectory", "createDirectory"],
      defaultPath: path.dirname(store.dir),
    });
    if (r.canceled || !r.filePaths[0]) return { changed: false };
    const target = r.filePaths[0];
    if (path.resolve(target) === path.resolve(store.dir)) return { changed: false };
    await store.flushAll();
    // An existing library is opened as it is; an empty folder gets a copy of the current one.
    if (!(await LibraryStore.isLibrary(target))) await fs.promises.cp(store.dir, target, { recursive: true, force: false, errorOnExist: false });
    const next = new LibraryStore(target);
    await next.init();
    const old = store; store = next; old.close();
    sync.attach(store); sync.start();
    settings.write({ libraryPath: target });
    return { changed: true, path: target };
  });

  ipcMain.handle("file:save", async (_e, { name, data, filters }) => {
    const r = await dialog.showSaveDialog(win, {
      defaultPath: path.join(app.getPath("documents"), name),
      filters: filters || [{ name: "All files", extensions: ["*"] }],
    });
    if (r.canceled || !r.filePath) return null;
    await fs.promises.writeFile(r.filePath, typeof data === "string" ? data : Buffer.from(data));
    return r.filePath;
  });

  ipcMain.handle("claude:status", async (_e, force) => {
    const cfg = settings.claudeConfig();
    const cli = await claude.cliStatus(cfg.cliPath, !!force);
    const hasKey = settings.hasKey();
    const ready = cfg.engine === "api" ? hasKey : !!(cli.found && cli.loggedIn);
    return { ...cfg, ready, hasKey, cli, apiModel: claude.API_MODEL };
  });
  ipcMain.handle("claude:configure", (_e, patch) => settings.setClaudeConfig(patch || {}));
  ipcMain.handle("claude:setKey", (_e, key) => settings.setKey(key));
  ipcMain.handle("claude:ask", (e, req) => claude.ask(req, settings.claudeConfig(), settings.getKey(),
    (ev) => { if (!e.sender.isDestroyed()) e.sender.send("claude:event", ev); }));
  ipcMain.handle("claude:cancel", (_e, reqId) => claude.cancel(reqId));

  ipcMain.handle("app:info", () => ({ version: app.getVersion(), electron: process.versions.electron, platform: process.platform }));

  // Plain web search in your own browser: no Claude, no usage.
  ipcMain.handle("web:search", (_e, q) => {
    const query = String(q || "").replace(/\s+/g, " ").trim().slice(0, 300);
    if (!query) return false;
    shell.openExternal("https://www.google.com/search?q=" + encodeURIComponent(query));
    return true;
  });

  // Paper lookups (OpenAlex, Semantic Scholar) and opening scholarly links in the browser.
  ipcMain.handle("scholar:lookup", (_e, op, args) => scholar.handle(op, args || {}, settings));
  ipcMain.handle("scholar:configure", (_e, patch) => { const cur = settings.read().scholar || {}; settings.write({ scholar: { ...cur, ...(patch || {}) } }); return settings.read().scholar; });
  ipcMain.handle("scholar:config", () => settings.read().scholar || {});
  const OPENABLE = /^https:\/\/((dx\.)?doi\.org|openalex\.org|app\.litmaps\.com|www\.litmaps\.com|www\.semanticscholar\.org|arxiv\.org|scholar\.google\.com|pubmed\.ncbi\.nlm\.nih\.gov)\//i;
  ipcMain.handle("web:open", (_e, url) => { if (typeof url !== "string" || !OPENABLE.test(url)) return false; shell.openExternal(url); return true; });

  ipcMain.handle("update:check", () => updates.check(settings, sync));
  ipcMain.handle("update:install", (_e, version) => updates.install(settings, sync, version, (pct) => toPage("update:progress", pct)));
  ipcMain.handle("update:chooseFolder", async () => {
    const r = await dialog.showOpenDialog(win, { title: "Choose the folder new Marginalia installers go into", properties: ["openDirectory", "createDirectory"], defaultPath: updates.folderFor(settings) });
    if (r.canceled || !r.filePaths[0]) return updates.check(settings, sync);
    settings.write({ updatesFolder: r.filePaths[0] });
    return updates.check(settings, sync);
  });
  ipcMain.handle("update:reveal", () => { const f = updates.folderFor(settings); fs.mkdirSync(f, { recursive: true }); return shell.openPath(f); });
}

/* ---------- lifecycle ---------- */
app.whenReady().then(async () => {
  protocol.handle("app", (req) => {
    const file = resolveAsset(new URL(req.url).pathname);
    if (!file) return new Response("Not found", { status: 404 });
    return net.fetch(pathToFileURL(file).toString());
  });

  store = new LibraryStore(libraryDir());
  try { await store.init(); }
  catch (e) {
    dialog.showErrorBox("Marginalia couldn't open its library", `${store.dir}\n\n${e.message}\n\nUsing the default library folder instead.`);
    settings.write({ libraryPath: null });
    store = new LibraryStore(defaultLibrary());
    await store.init();
  }

  sync = new Sync({ settings, onRemoteChanges: (changes) => toPage("lib:remote", changes), onStatus: (st) => toPage("sync:status", st) });
  sync.attach(store);
  registerIpc();
  buildMenu();
  createWindow();
  win.webContents.once("did-finish-load", () => sync.start());

  app.on("activate", () => { if (BrowserWindow.getAllWindows().length === 0) createWindow(); });
});

app.on("second-instance", () => {
  if (!win) return;
  if (win.isMinimized()) win.restore();
  win.focus();
});

// Finish writing the library before quitting.
app.on("before-quit", (e) => {
  if (quitting || !store) return;
  e.preventDefault();
  quitting = true;
  // Upload anything still pending (briefly), then finish writing the library.
  const pushed = sync && sync.user ? Promise.race([sync.push().catch(() => {}), new Promise((r) => setTimeout(r, 3000))]) : Promise.resolve();
  pushed.then(() => store.flushAll()).catch(() => {}).finally(() => { store.close(); app.quit(); });
});

app.on("window-all-closed", () => { if (process.platform !== "darwin") app.quit(); });

function debounce(fn, ms) { let t; return (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); }; }
