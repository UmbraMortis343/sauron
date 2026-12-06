// Marginalia — Electron main process.
// Creates the window, serves the page from the app:// scheme, owns the
// library on disk, and answers the page's requests from preload.js.
const { app, BrowserWindow, protocol, net, ipcMain, dialog, shell, Menu, nativeTheme, screen, session } = require("electron");
const path = require("node:path");
const fs = require("node:fs");
const { pathToFileURL } = require("node:url");
const { LibraryStore } = require("./store");
const settings = require("./settings");
const claude = require("./claude");
const updates = require("./updates");
const scholar = require("./scholar");
const { Sync } = require("./sync");
const { Teams } = require("./teams");
const speech = require("./speech");
const paperBrowser = require("./browser");

const ROOT = path.join(__dirname, "..", "..");
const RENDERER = path.join(ROOT, "src", "renderer");
const DEV = process.argv.includes("--dev");
const BAR_HEIGHT = 47;   // the top bar is 48px with a 1px line under it; the window buttons sit above the line

protocol.registerSchemesAsPrivileged([
  { scheme: "app", privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true } },
]);

if (!app.requestSingleInstanceLock()) app.quit();
if (process.platform === "win32") app.setAppUserModelId("nz.karthik.marginalia");

let win = null;
let store = null;          // your personal library
let quitting = false;
let sync = null;           // its Sync (also holds your sign-in)
let teams = null;          // team libraries (see teams.js)
let lastTeamCheck = 0, teamsReady = false;
// Which library the window shows: "personal" or a team id.
const activeKey = () => { const a = settings.read().activeLibrary; return a && a !== "personal" && teams && teams.get(a) ? a : "personal"; };
const cur = () => { const k = activeKey(); return k === "personal" ? store : teams.get(k).store; };
const curSync = () => { const k = activeKey(); return k === "personal" ? sync : teams.get(k).sync; };
function syncStatus() {
  const st = curSync().status();
  return { ...st, email: sync.user ? sync.user.email : st.email, userId: sync.user ? sync.user.id : null, myName: settings.read().myName || null, active: activeKey(), teams: teams ? teams.list() : [] };
}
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
    ? { color: "#17181a", symbolColor: "#e9e6df", height: BAR_HEIGHT }
    : { color: "#e6e2da", symbolColor: "#23261f", height: BAR_HEIGHT };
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
    backgroundColor: nativeTheme.shouldUseDarkColors ? "#17181a" : "#e6e2da",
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
  win.on("focus", () => {
    if (!sync || !sync.user) return;
    curSync().schedulePull(200);
    if (Date.now() - lastTeamCheck > 60000) { lastTeamCheck = Date.now(); teams.refresh().then(() => toPage("sync:status", syncStatus())).catch(() => {}); }
  });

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
    { label: "Edit", submenu: [{ label: "Undo", accelerator: "CmdOrCtrl+Z", click: () => send("undo") }, { role: "redo" }, { type: "separator" }, { role: "cut" }, { role: "copy" }, { role: "paste" }, { role: "selectAll" }] },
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
  ipcMain.handle("lib:load", () => cur().all());
  ipcMain.handle("lib:put", (_e, c, id, doc) => { cur().put(c, id, doc); return true; });
  ipcMain.handle("lib:del", (_e, c, id) => { cur().del(c, id); return true; });

  ipcMain.handle("pdf:save", (_e, key, bytes) => cur().savePdf(key, bytes));
  ipcMain.handle("pdf:load", async (_e, key) => (await cur().loadPdf(key)) || (curSync() ? await curSync().fetchPdf(key) : null));

  ipcMain.handle("sync:status", () => syncStatus());
  ipcMain.handle("sync:signIn", (_e, email, password) => sync.signIn(email, password));
  ipcMain.handle("sync:signUp", (_e, email, password) => sync.signUp(email, password));
  ipcMain.handle("sync:sendReset", (_e, email) => sync.sendReset(email));
  ipcMain.handle("sync:useReset", (_e, email, input) => sync.useReset(email, input));
  ipcMain.handle("sync:setPassword", (_e, password) => sync.setPassword(password));
  ipcMain.handle("sync:signOut", async () => { await teams.signedOut(); settings.write({ activeLibrary: "personal", myName: null }); const r = await sync.signOut(); if (win) win.webContents.reload(); return r; });
  ipcMain.handle("sync:now", async () => { await curSync().syncNow(); teams.refresh().catch(() => {}); return syncStatus(); });
  ipcMain.handle("sync:configure", (_e, patch) => sync.configure(patch || {}));
  ipcMain.handle("pdf:delete", (_e, key) => cur().deletePdf(key));
  ipcMain.handle("voice:save", (_e, key, bytes) => {
    if (!(bytes instanceof Uint8Array) || bytes.length > 10 * 1024 * 1024) throw new Error("That recording is too long.");
    return cur().saveVoice(key, bytes);
  });
  ipcMain.handle("voice:load", async (_e, key) => (await cur().loadVoice(key)) || (curSync() ? await curSync().fetchVoice(key) : null));
  ipcMain.handle("voice:delete", (_e, key) => cur().deleteVoice(key));
  ipcMain.handle("speech:status", () => speech.status());
  ipcMain.handle("speech:download", async () => { try { return { ok: true, value: await speech.download((pct) => toPage("speech:progress", pct)) }; } catch (e) { return { ok: false, message: e.message }; } });
  ipcMain.handle("speech:remove", () => speech.remove());

  ipcMain.handle("lib:info", () => ({ path: cur().dir, isDefault: cur().dir === defaultLibrary(), migrated: cur().migrated, active: activeKey(), personal: activeKey() === "personal" }));
  // Full-text search over everything in the library, and indexing papers' text for it.
  ipcMain.handle("lib:search", (_e, q, opts) => cur().search(q, opts || {}));
  ipcMain.handle("lib:indexText", (_e, paperId, pages) => cur().indexText(paperId, pages));
  ipcMain.handle("lib:textIndexed", () => cur().textIndexed());
  // Libraries: yours and your teams'. Switching reloads the window onto the other one.
  ipcMain.handle("lib:libraries", () => ({ active: activeKey(), teams: teams.list(), signedIn: !!sync.user }));
  ipcMain.handle("lib:switch", (_e, key) => { settings.write({ activeLibrary: key === "personal" || teams.get(key) ? key : "personal" }); if (win) win.webContents.reload(); return true; });
  ipcMain.handle("lib:share", async (_e, paperId, teamId) => {
    if (activeKey() !== "personal") throw new Error("Share papers from your own library.");
    return teams.share(paperId, teamId, store, { id: sync.user ? sync.user.id : "me", name: settings.read().myName || (sync.user && sync.user.email) || "Me" });
  });
  const teamCall = (fn) => async (...args) => { try { return { ok: true, value: await fn(...args) }; } catch (e) { return { ok: false, message: e.message }; } };
  ipcMain.handle("team:create", teamCall((_e, name) => teams.create(name)));
  ipcMain.handle("team:join", teamCall((_e, code) => teams.join(code)));
  ipcMain.handle("team:invite", teamCall((_e, id) => teams.invite(id)));
  ipcMain.handle("team:members", teamCall((_e, id) => teams.members(id)));
  ipcMain.handle("team:remove", teamCall((_e, id, userId) => teams.removeMember(id, userId)));
  ipcMain.handle("team:leave", teamCall(async (_e, id) => { const r = await teams.leave(id); if (activeKey() === "personal" && settings.read().activeLibrary === id) settings.write({ activeLibrary: "personal" }); return r; }));
  ipcMain.handle("team:rename", teamCall((_e, id, name) => teams.rename(id, name)));
  ipcMain.handle("team:refresh", teamCall(() => teams.refresh()));
  ipcMain.handle("profile:get", teamCall(async () => { const p = await teams.profile(); if (p && p.name) settings.write({ myName: p.name }); return p; }));
  ipcMain.handle("profile:set", teamCall((_e, name) => teams.setProfile(name)));
  ipcMain.handle("lib:reveal", () => shell.openPath(store.dir));
  ipcMain.handle("lib:change", async () => {
    if (activeKey() !== "personal") return { changed: false, message: "Team libraries keep their own folder. Switch to your library to move it." };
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
  // "Get a paper": a browser window whose PDF downloads go into the library.
  ipcMain.handle("browser:open", (_e, url, opts) => paperBrowser.open(url, opts || {}, path.join(ROOT, "build", "icon.png")));
  ipcMain.handle("browser:command", (e, cmd, arg) => { if (cmd === "hello") return paperBrowser.command("noop"); return paperBrowser.command(cmd, arg); });
  ipcMain.handle("browser:added", (_e, result) => paperBrowser.added(result));
  ipcMain.handle("browser:clear", () => paperBrowser.clearLogins());
  paperBrowser.onPdf((pdf) => toPage("browser:pdf", pdf));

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
  protocol.handle("app", async (req) => {
    const p = new URL(req.url).pathname;
    const file = p.startsWith("/models/") ? speech.resolve(p) : resolveAsset(p);
    if (!file) return new Response("Not found", { status: 404 });
    const res = await net.fetch(pathToFileURL(file).toString());
    // Cross-origin isolation lets the speech engine use several CPU cores.
    const headers = new Headers(res.headers);
    headers.set("Cross-Origin-Opener-Policy", "same-origin");
    headers.set("Cross-Origin-Embedder-Policy", "require-corp");
    if (file.endsWith(".mjs")) headers.set("Content-Type", "text/javascript");
    if (file.endsWith(".wasm")) headers.set("Content-Type", "application/wasm");
    return new Response(res.body, { status: res.status, headers });
  });

  store = new LibraryStore(libraryDir());
  try { await store.init(); }
  catch (e) {
    dialog.showErrorBox("Marginalia couldn't open its library", `${store.dir}\n\n${e.message}\n\nUsing the default library folder instead.`);
    settings.write({ libraryPath: null });
    store = new LibraryStore(defaultLibrary());
    await store.init();
  }

  sync = new Sync({
    settings,
    onRemoteChanges: (changes) => { if (activeKey() === "personal") toPage("lib:remote", changes); },
    onStatus: (st) => {
      if (!teams) return;
      if (activeKey() === "personal") toPage("sync:status", syncStatus());
      // Once signed in and synced, open (or start syncing) your team libraries.
      if (st.phase === "synced" && !teamsReady) { teamsReady = true; teams.refresh().then(() => toPage("sync:status", syncStatus())).catch(() => { teamsReady = false; }); }
      if (st.phase === "signed-out") teamsReady = false;
    },
  });
  sync.attach(store);
  teams = new Teams({
    settings, account: sync,
    onRemoteChanges: (id, changes) => { if (activeKey() === id) toPage("lib:remote", changes); },
    onStatus: (id) => { if (activeKey() === id) toPage("sync:status", syncStatus()); },
  });
  await teams.openCached();   // so a team library opens straight away, even offline
  registerIpc();
  buildMenu();
  // The microphone is for voice notes only: audio yes, camera no.
  session.defaultSession.setPermissionRequestHandler((_wc, permission, cb, details) => {
    if (permission === "media") return cb(!(details.mediaTypes || []).includes("video"));
    cb(true);
  });
  createWindow();
  // Tidy up files left behind by deletes that could no longer be undone.
  setTimeout(() => { const st = store; if (st && st.db) st.sweep().catch(() => {}); }, 60 * 1000);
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
  const engines = sync && sync.user ? [sync, ...(teams ? [...teams.open.values()].map((o) => o.sync) : [])] : [];
  const pushed = Promise.race([Promise.all(engines.map((s) => s.push().catch(() => {}))), new Promise((r) => setTimeout(r, 3000))]);
  pushed.then(() => store.flushAll()).catch(() => {}).finally(() => { store.close(); if (teams) teams.closeAll(); app.quit(); });
});

app.on("window-all-closed", () => { if (process.platform !== "darwin") app.quit(); });

function debounce(fn, ms) { let t; return (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); }; }
