// The only bridge between the page and the computer. Everything the page can
// ask the main process to do is listed here.
const { contextBridge, ipcRenderer, webFrame } = require("electron");

const invoke = (channel, ...args) => ipcRenderer.invoke(channel, ...args);

contextBridge.exposeInMainWorld("marginalia", {
  platform: process.platform,

  // library data
  load: () => invoke("lib:load"),
  put: (collection, id, doc) => invoke("lib:put", collection, id, doc),
  del: (collection, id) => invoke("lib:del", collection, id),

  // PDF files
  savePdf: (key, bytes) => invoke("pdf:save", key, bytes),
  loadPdf: (key) => invoke("pdf:load", key),
  deletePdf: (key) => invoke("pdf:delete", key),

  // voice notes on highlights
  saveVoice: (key, bytes) => invoke("voice:save", key, bytes),
  loadVoice: (key) => invoke("voice:load", key),
  deleteVoice: (key) => invoke("voice:delete", key),
  // speech-to-text model (downloaded once; transcription runs on this computer)
  speech: {
    status: () => invoke("speech:status"),
    download: () => invoke("speech:download"),
    remove: () => invoke("speech:remove"),
    onProgress: (fn) => { const h = (_e, pct) => fn(pct); ipcRenderer.on("speech:progress", h); return () => ipcRenderer.removeListener("speech:progress", h); },
  },

  // library folder
  libraryInfo: () => invoke("lib:info"),
  search: (q, opts) => invoke("lib:search", q, opts),
  indexText: (paperId, pages) => invoke("lib:indexText", paperId, pages),
  textIndexed: () => invoke("lib:textIndexed"),
  revealLibrary: () => invoke("lib:reveal"),
  // your library and team libraries
  libraries: () => invoke("lib:libraries"),
  switchLibrary: (key) => invoke("lib:switch", key),
  sharePaper: (paperId, teamId) => invoke("lib:share", paperId, teamId),
  team: {
    create: (name) => invoke("team:create", name),
    join: (code) => invoke("team:join", code),
    invite: (id) => invoke("team:invite", id),
    members: (id) => invoke("team:members", id),
    remove: (id, userId) => invoke("team:remove", id, userId),
    leave: (id) => invoke("team:leave", id),
    rename: (id, name) => invoke("team:rename", id, name),
    refresh: () => invoke("team:refresh"),
  },
  profile: { get: () => invoke("profile:get"), set: (name) => invoke("profile:set", name) },
  changeLibrary: () => invoke("lib:change"),

  // saving exports through the system Save dialog
  saveFile: (opts) => invoke("file:save", opts),

  // Claude: status, settings, and asking (replies stream through onEvent)
  claude: {
    status: (force) => invoke("claude:status", !!force),
    configure: (patch) => invoke("claude:configure", patch),
    setKey: (key) => invoke("claude:setKey", key),
    ask: (req) => invoke("claude:ask", req),
    cancel: (reqId) => invoke("claude:cancel", reqId),
    onEvent: (fn) => {
      const handler = (_e, ev) => fn(ev);
      ipcRenderer.on("claude:event", handler);
      return () => ipcRenderer.removeListener("claude:event", handler);
    },
  },

  appInfo: () => invoke("app:info"),
  // how big everything looks (Settings → Appearance)
  ui: { setZoom: (f) => webFrame.setZoomFactor(Math.max(0.75, Math.min(1.6, +f || 1))) },

  // opens a Google search in your default browser (no Claude involved)
  webSearch: (query) => invoke("web:search", query),

  // paper lookups in OpenAlex and Semantic Scholar (no Claude involved)
  scholar: {
    lookup: (op, args) => invoke("scholar:lookup", op, args),
    config: () => invoke("scholar:config"),
    configure: (patch) => invoke("scholar:configure", patch),
  },
  // opens a scholarly link (DOI, OpenAlex, Litmaps, arXiv…) in your browser
  openLink: (url) => invoke("web:open", url),
  // the "Get a paper" window: PDFs downloaded there come back here to be added
  paperBrowser: {
    open: (url, opts) => invoke("browser:open", url, opts),
    added: (result) => invoke("browser:added", result),
    clearLogins: () => invoke("browser:clear"),
    onPdf: (fn) => { const h = (_e, pdf) => fn(pdf); ipcRenderer.on("browser:pdf", h); return () => ipcRenderer.removeListener("browser:pdf", h); },
  },

  // cloud sync
  sync: {
    status: () => invoke("sync:status"),
    signIn: (email, password) => invoke("sync:signIn", email, password),
    signUp: (email, password) => invoke("sync:signUp", email, password),
    sendReset: (email) => invoke("sync:sendReset", email),
    useReset: (email, input) => invoke("sync:useReset", email, input),
    setPassword: (password) => invoke("sync:setPassword", password),
    signOut: () => invoke("sync:signOut"),
    now: () => invoke("sync:now"),
    configure: (patch) => invoke("sync:configure", patch),
    onStatus: (fn) => { const h = (_e, st) => fn(st); ipcRenderer.on("sync:status", h); return () => ipcRenderer.removeListener("sync:status", h); },
  },
  // changes that arrived from your other computer
  onRemoteChanges: (fn) => { const h = (_e, changes) => fn(changes); ipcRenderer.on("lib:remote", h); return () => ipcRenderer.removeListener("lib:remote", h); },

  // in-app updates from the updates folder
  updates: {
    check: () => invoke("update:check"),
    install: (version) => invoke("update:install", version),
    chooseFolder: () => invoke("update:chooseFolder"),
    reveal: () => invoke("update:reveal"),
    onProgress: (fn) => { const h = (_e, pct) => fn(pct); ipcRenderer.on("update:progress", h); return () => ipcRenderer.removeListener("update:progress", h); },
  },

  // menu shortcuts (Ctrl+O, zoom, export…) arrive here
  onMenu: (fn) => {
    const handler = (_e, action) => fn(action);
    ipcRenderer.on("menu", handler);
    return () => ipcRenderer.removeListener("menu", handler);
  },
});
