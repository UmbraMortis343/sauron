// A small browser inside Marginalia for getting papers: open a paper's page,
// sign in through your university as usual, download the PDF, and it lands in
// your library (matched to the paper you opened). Only downloads made in this
// window are picked up; anything you download elsewhere is untouched.
//
// It has its own cookie store ("persist:papers"), so university logins stay
// signed in between uses and are kept apart from the app itself.
const path = require("node:path");
const fs = require("node:fs");
const fsp = require("node:fs/promises");
const crypto = require("node:crypto");
const { app, BaseWindow, WebContentsView, session, shell, nativeTheme } = require("electron");

const PARTITION = "persist:papers";
const BAR = 52;
// Publishers block unusual browsers; present as plain Chrome.
const UA = () => `Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${process.versions.chrome} Safari/537.36`;

let win = null, bar = null, web = null;
let ctx = null;              // { work, refId } — the paper this window was opened for (used for the first PDF only)
let state = { url: "", title: "", loading: false, canBack: false, canFwd: false, pdfUrl: null, status: "", added: [] };
let sendToApp = () => {};
let ses = null;

function push(patch = {}) {
  Object.assign(state, patch);
  if (bar && !bar.webContents.isDestroyed()) bar.webContents.send("browser:state", { ...state, context: ctx && ctx.work ? { title: ctx.work.title } : null });
}

function layout() {
  if (!win) return;
  const [w, h] = win.getContentSize();
  bar.setBounds({ x: 0, y: 0, width: w, height: BAR });
  web.setBounds({ x: 0, y: BAR, width: w, height: Math.max(0, h - BAR) });
}

function setupSession() {
  if (ses) return ses;
  ses = session.fromPartition(PARTITION);
  ses.setUserAgent(UA());
  // Pages here don't get the camera, microphone, location or notifications.
  ses.setPermissionRequestHandler((_wc, permission, cb) => cb(["fullscreen", "clipboard-sanitized-write", "pointerLock"].includes(permission)));
  // A PDF shown in the page (rather than downloaded): offer to add it.
  ses.webRequest.onHeadersReceived((d, cb) => {
    if (d.resourceType === "mainFrame" && web && d.webContentsId === web.webContents.id) {
      const type = String((d.responseHeaders && (d.responseHeaders["content-type"] || d.responseHeaders["Content-Type"]) || [""])[0]).toLowerCase();
      push({ pdfUrl: type.includes("application/pdf") ? d.url : null });
    }
    cb({});
  });
  // Downloads from this window: PDFs go to the library; anything else asks where to save, as normal.
  ses.on("will-download", (_e, item) => {
    const name = item.getFilename() || "paper.pdf";
    const isPdf = item.getMimeType() === "application/pdf" || /\.pdf$/i.test(name);
    if (!isPdf) return;
    const dir = path.join(app.getPath("temp"), "marginalia-downloads");
    fs.mkdirSync(dir, { recursive: true });
    const tmp = path.join(dir, crypto.randomUUID() + ".pdf");
    item.setSavePath(tmp);
    push({ status: "Downloading “" + name + "”…" });
    item.on("updated", (_e2, st) => {
      if (st !== "progressing") return;
      const total = item.getTotalBytes(), got = item.getReceivedBytes();
      push({ status: "Downloading “" + name + "”" + (total ? " " + Math.round((got / total) * 100) + "%" : "…") });
    });
    item.once("done", async (_e2, st) => {
      if (st !== "completed") { push({ status: st === "cancelled" ? "Download cancelled." : "The download didn't finish. Try again." }); fsp.unlink(tmp).catch(() => {}); return; }
      try {
        const bytes = new Uint8Array(await fsp.readFile(tmp));
        if (String.fromCharCode(...bytes.slice(0, 5)) !== "%PDF-") { push({ status: "That download wasn't a PDF, so it wasn't added." }); return; }
        const use = ctx; ctx = ctx ? { ...ctx, used: true } : null;   // the paper this was opened for describes the first PDF only
        push({ status: "Adding to your library…" });
        sendToApp({ bytes, name: name.replace(/\.pdf$/i, ""), url: item.getURL(), work: use && !use.used ? use.work : null, refId: use && !use.used ? use.refId : null });
      } finally { fsp.unlink(tmp).catch(() => {}); }
    });
  });
  return ses;
}

function create(icon) {
  setupSession();
  const dark = nativeTheme.shouldUseDarkColors;
  win = new BaseWindow({ width: 1180, height: 860, minWidth: 640, minHeight: 420, title: "Get a paper — Marginalia", backgroundColor: dark ? "#17181a" : "#e6e2da", icon });
  bar = new WebContentsView({ webPreferences: { preload: path.join(__dirname, "browser-preload.js"), contextIsolation: true, sandbox: true, nodeIntegration: false } });
  web = new WebContentsView({ webPreferences: { partition: PARTITION, contextIsolation: true, sandbox: true, nodeIntegration: false } });
  win.contentView.addChildView(web);
  win.contentView.addChildView(bar);
  layout();
  win.on("resize", layout);
  win.on("closed", () => { win = bar = web = null; ctx = null; state = { url: "", title: "", loading: false, canBack: false, canFwd: false, pdfUrl: null, status: "", added: [] }; });
  bar.webContents.loadURL("app://marginalia/browser.html");

  const wc = web.webContents;
  const nav = () => push({ url: wc.getURL(), title: wc.getTitle(), canBack: wc.navigationHistory.canGoBack(), canFwd: wc.navigationHistory.canGoForward() });
  wc.on("did-start-loading", () => push({ loading: true }));
  wc.on("did-stop-loading", () => { push({ loading: false }); nav(); });
  wc.on("did-navigate", () => { push({ status: "" }); nav(); });
  wc.on("did-navigate-in-page", nav);
  wc.on("page-title-updated", nav);
  // Sign-in pop-ups open as small windows in the same session (so their logins and downloads count too).
  wc.setWindowOpenHandler(({ url }) => (/^https?:/i.test(url)
    ? { action: "allow", overrideBrowserWindowOptions: { width: 720, height: 760, autoHideMenuBar: true, webPreferences: { partition: PARTITION, sandbox: true, contextIsolation: true } } }
    : { action: "deny" }));
  wc.on("will-navigate", (e, url) => { if (!/^https?:/i.test(url)) e.preventDefault(); });
}

// Open (or reuse) the window on a paper's page.
function open(url, { work = null, refId = null } = {}, icon) {
  if (!/^https?:\/\//i.test(String(url || ""))) return false;
  if (!win) create(icon);
  ctx = work ? { work, refId, used: false } : null;
  push({ pdfUrl: null, status: work ? "Download the PDF here and it goes straight into your library." : "" });
  web.webContents.loadURL(url);
  if (win.isMinimized()) win.restore();
  win.show(); win.focus();
  return true;
}

// Requests from the toolbar.
function command(cmd, arg) {
  if (cmd === "noop") { push(); return; }
  if (!web) return;
  const wc = web.webContents;
  if (cmd === "back" && wc.navigationHistory.canGoBack()) wc.navigationHistory.goBack();
  else if (cmd === "forward" && wc.navigationHistory.canGoForward()) wc.navigationHistory.goForward();
  else if (cmd === "reload") wc.reload();
  else if (cmd === "stop") wc.stop();
  else if (cmd === "go") {
    let u = String(arg || "").trim(); if (!u) return;
    if (!/^https?:\/\//i.test(u)) u = /^[\w-]+(\.[\w-]+)+(\/|$)/.test(u) ? "https://" + u : "https://www.google.com/search?q=" + encodeURIComponent(u);
    wc.loadURL(u);
  }
  else if (cmd === "addPdf" && state.pdfUrl) wc.downloadURL(state.pdfUrl);
  else if (cmd === "external" && /^https?:/i.test(wc.getURL())) shell.openExternal(wc.getURL());
}

// The app tells us how adding went (shown in the toolbar).
function added(result) {
  if (!result) return;
  push({ status: result.ok ? (result.dup ? "Already in your library: " : "Added to your library: ") + (result.title || "paper") : "Couldn't add it: " + (result.message || "unknown problem"),
    added: result.ok && !result.dup ? [...state.added, result.title].slice(-5) : state.added });
}

// Forget the logins and cookies of publisher and university sites.
async function clearLogins() { await session.fromPartition(PARTITION).clearStorageData(); return true; }

module.exports = { open, command, added, clearLogins, onPdf: (fn) => { sendToApp = fn; }, isOpen: () => !!win, PARTITION };
