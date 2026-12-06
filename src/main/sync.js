// Cloud sync, local-first.
//
// Your library folder stays the working copy, so the app is fast and works
// offline. Sync runs alongside it:
//   • every change you make is marked "pending" and uploaded a moment later;
//   • changes from your other computer are downloaded (live while online, and
//     on start-up, every minute and when you switch back to the app) and
//     written into the library folder, then shown on screen;
//   • PDFs are uploaded once, and downloaded only when you open them.
// If both computers edit the same item before syncing, the most recent upload
// wins. Pending changes survive restarts (they're kept in sync-state.json).
const { app, safeStorage } = require("electron");
const fs = require("node:fs");
const path = require("node:path");
const { createSupabaseRemote } = require("./remote-supabase");
const { createFolderRemote } = require("./remote-folder");
const DEFAULTS = require("./sync-config");

const COLLECTIONS = ["papers", "annotations", "glossary", "threads", "meta", "refs", "links"];
const keyOf = (c, id) => c + "|" + id;
const splitKey = (k) => { const i = k.indexOf("|"); return [k.slice(0, i), k.slice(i + 1)]; };

/* ---------- small files in the app's data folder ---------- */
const dataFile = (name) => path.join(app.getPath("userData"), name);
function readJson(name, fallback) { try { return JSON.parse(fs.readFileSync(dataFile(name), "utf8")); } catch { return fallback; } }
function writeJson(name, value) { const f = dataFile(name); fs.mkdirSync(path.dirname(f), { recursive: true }); const tmp = f + ".tmp"; fs.writeFileSync(tmp, JSON.stringify(value)); fs.renameSync(tmp, f); }

// Sign-in tokens, encrypted with your Windows account when possible.
function secureStorage() {
  const file = dataFile("sync-auth.bin");
  let map = {};
  try {
    const raw = fs.readFileSync(file);
    map = JSON.parse(safeStorage.isEncryptionAvailable() ? safeStorage.decryptString(raw) : raw.toString("utf8"));
  } catch { map = {}; }
  const save = () => {
    const text = JSON.stringify(map);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, safeStorage.isEncryptionAvailable() ? safeStorage.encryptString(text) : Buffer.from(text));
  };
  return {
    getItem: (k) => (k in map ? map[k] : null),
    setItem: (k, v) => { map[k] = v; save(); },
    removeItem: (k) => { delete map[k]; save(); },
  };
}

// One Sync per library. Your personal library's Sync owns the sign-in; each
// team library gets its own Sync that borrows it (`account`) and syncs a fixed
// cloud library (`fixedLibrary`) into its own folder, with its own state file.
class Sync {
  constructor({ settings, onRemoteChanges, onStatus, stateFile = "sync-state.json", fixedLibrary = null, account = null }) {
    this.settings = settings;
    this.stateFile = stateFile; this.fixedLibrary = fixedLibrary; this.account = account;
    this.onRemoteChanges = onRemoteChanges;
    this.onStatus = onStatus;
    this.store = null;
    this.unlisten = null;
    this.remote = null;
    this.user = null;
    this.state = Object.assign({ libraryId: null, libraryDir: null, cursor: null, seen: [], dirty: {}, lastSync: null }, readJson(stateFile, {}));
    this.phase = "off";       // off | signed-out | syncing | synced | offline | error
    this.message = "";
    this.version = 0;          // bumps on every local change, so a push knows what it covered
    this.pushTimer = null; this.pullTimer = null; this.interval = null;
    this.busy = Promise.resolve();
  }

  /* ---------- setup ---------- */
  config() {
    const s = this.settings.read().sync || {};
    return { url: s.url || DEFAULTS.url, key: s.key || DEFAULTS.key };
  }
  configured() { return !!process.env.MARGINALIA_TEST_REMOTE || !!(this.config().url && this.config().key); }

  buildRemote() {
    if (this.account) return (this.remote = this.account.buildRemote());
    if (this.remote) return this.remote;
    const storage = secureStorage();
    if (process.env.MARGINALIA_TEST_REMOTE) this.remote = createFolderRemote(process.env.MARGINALIA_TEST_REMOTE, storage);
    else if (this.configured()) this.remote = createSupabaseRemote({ ...this.config(), storage });
    return this.remote;
  }

  attach(store) {
    if (this.unlisten) this.unlisten();
    this.store = store;
    this.unlisten = store.onChange((c, id, doc, origin) => this.onLocalChange(c, id, doc, origin));
    // A different library folder means a fresh first sync.
    if (this.state.libraryDir && this.state.libraryDir !== store.dir) { this.state.libraryId = null; this.state.cursor = null; this.state.seen = []; this.state.dirty = {}; }
    this.state.libraryDir = store.dir;
    // An older version skipped kinds of data it didn't know (e.g. saved references).
    // When this version knows more kinds, download everything again once to catch them.
    const kinds = COLLECTIONS.join(",");
    if (this.state.kinds !== kinds) { if (this.state.libraryId) { this.state.cursor = null; this.state.seen = []; } this.state.kinds = kinds; }
    this.saveState();
  }

  async start() {
    if (!this.configured()) return this.setPhase("off");
    const remote = this.buildRemote();
    if (this.account) this.user = this.account.user;
    else try { this.user = await remote.user(); } catch { this.user = null; }
    if (!this.user) return this.setPhase("signed-out");
    await this.begin();
  }

  // Connect this computer to your cloud library. Until this has worked once in
  // this run (`connected`), Sync now, window focus and the timer all retry it.
  begin() {
    if (!this.beginning) this.beginning = this._begin().finally(() => { this.beginning = null; });
    return this.beginning;
  }
  async _begin() {
    this.setPhase("syncing");
    clearInterval(this.interval);
    this.interval = setInterval(() => this.syncNow().catch(() => {}), 60 * 1000);
    try {
      const lib = this.fixedLibrary || await this.remote.ensureLibrary();
      if (this.state.libraryId !== lib) { this.state.libraryId = lib; this.state.cursor = null; this.state.seen = []; await this.firstSync(); }
      else { await this.pull(); await this.push(); }
      if (!this.connected) this.remote.subscribe(lib, () => this.schedulePull(300));
      this.connected = true;
      this.done();
    } catch (e) { this.fail(e); }
  }

  /* ---------- sign-in ---------- */
  async signIn(email, password) {
    const remote = this.buildRemote(); if (!remote) throw new Error("Sync isn't set up in this copy of Marginalia.");
    this.user = await remote.signIn(email.trim(), password);
    this.begin();
    return this.status();
  }
  async signUp(email, password) {
    const remote = this.buildRemote(); if (!remote) throw new Error("Sync isn't set up in this copy of Marginalia.");
    const r = await remote.signUp(email.trim(), password);
    if (r.needsConfirm) { this.setPhase("signed-out", "Check your email and click the confirmation link, then sign in here."); return { ...this.status(), needsConfirm: true }; }
    this.user = r; this.begin();
    return this.status();
  }
  // Forgotten password: email a reset; the code or link from it signs you in; then choose a new password.
  async sendReset(email) {
    const remote = this.buildRemote(); if (!remote) throw new Error("Sync isn't set up in this copy of Marginalia.");
    await remote.sendReset(email.trim());
    return true;
  }
  async useReset(email, input) {
    const remote = this.buildRemote(); if (!remote) throw new Error("Sync isn't set up in this copy of Marginalia.");
    const u = await remote.useReset(email.trim(), input);
    return { email: u.email };
  }
  // Signed in (normally, or from a reset): change the password, then (re)start syncing.
  async setPassword(password) {
    const remote = this.buildRemote(); if (!remote) throw new Error("Sync isn't set up in this copy of Marginalia.");
    if (String(password || "").length < 8) throw new Error("Use at least 8 characters.");
    const u = await remote.user(); if (!u) throw new Error("Sign in first.");
    await remote.setPassword(password);
    if (!this.user) { this.user = u; this.begin(); }
    return this.status();
  }
  // A team library's Sync stops when you sign out or leave the team.
  async stop() {
    clearInterval(this.interval); clearTimeout(this.pushTimer); clearTimeout(this.pullTimer);
    if (this.remote && this.state.libraryId) await this.remote.unsubscribe(this.state.libraryId);
    if (this.unlisten) this.unlisten();
    this.user = null; this.connected = false;
  }
  async signOut() {
    clearInterval(this.interval);
    if (this.remote) await this.remote.signOut();
    this.user = null; this.connected = false;
    // Forget which cloud library this folder belonged to; your files stay as they are.
    Object.assign(this.state, { libraryId: null, cursor: null, seen: [], dirty: {}, lastSync: null, voiceUp: {} }); this.saveState();
    this.setPhase("signed-out", "Signed out. Your library on this computer is unchanged.");
    return this.status();
  }

  /* ---------- local → cloud ---------- */
  onLocalChange(c, id, doc, origin) {
    if (origin === "remote") return;
    this.version += 1;
    this.state.dirty[keyOf(c, id)] = this.version;
    this.saveState();
    if (this.user) { this.setPhase("syncing"); this.schedulePush(1500); }
  }
  schedulePush(ms) { clearTimeout(this.pushTimer); this.pushTimer = setTimeout(() => this.push().then(() => this.done(), (e) => this.fail(e)), ms); }

  push() { return this.serial(() => this._push()); }
  async _push() {
    if (!this.user || !this.state.libraryId) return;
    const entries = Object.entries(this.state.dirty);
    if (!entries.length) return;
    const lib = this.state.libraryId;
    const rows = [];
    for (const [k] of entries) {
      const [c, id] = splitKey(k);
      const doc = this.store.get(c, id);
      if (doc && c === "papers" && doc.ref) {
        const bytes = await this.store.loadPdf(doc.ref);
        if (bytes) await this.remote.uploadPdf(lib, doc.ref, bytes);
      }
      if (doc && c === "annotations" && Array.isArray(doc.voice) && this.remote.uploadVoice) {
        this.state.voiceUp ||= {};
        for (const v of doc.voice) {
          if (!v || !v.key || this.state.voiceUp[v.key]) continue;
          const bytes = await this.store.loadVoice(v.key).catch(() => null);
          if (!bytes) continue;   // recorded on another computer: it's already in the cloud
          await this.remote.uploadVoice(lib, v.key, bytes);
          this.state.voiceUp[v.key] = 1;
        }
      }
      if (doc) delete doc.id;
      rows.push({ collection: c, id, data: doc, deleted: !doc });
    }
    // Send them together; if the cloud turns the batch down, send them one by one so a
    // single record it won't take doesn't hold back everything else.
    const failed = new Map();
    try { await this.remote.push(lib, rows); }
    catch (e) {
      if (rows.length === 1 || /fetch failed|network|ENOTFOUND|ECONNREFUSED|ETIMEDOUT|Failed to fetch|JWT|auth/i.test(e.message || "")) throw e;
      for (const r of rows) { try { await this.remote.push(lib, [r]); } catch (e2) { failed.set(keyOf(r.collection, r.id), e2.message || "rejected"); } }
    }
    // Clear only what this push covered; anything edited meanwhile (or turned down) stays pending.
    for (const [k, v] of entries) if (this.state.dirty[k] === v && !failed.has(k)) delete this.state.dirty[k];
    this.saveState();
    if (failed.size) {
      const [k, msg] = failed.entries().next().value;
      throw new Error(failed.size + " change" + (failed.size > 1 ? "s" : "") + " couldn't be uploaded (the rest synced). First: " + k.replace("|", " ") + ": " + msg);
    }
  }

  /* ---------- cloud → local ---------- */
  schedulePull(ms) { clearTimeout(this.pullTimer); this.pullTimer = setTimeout(() => this.syncNow().catch(() => {}), ms); }

  pull() { return this.serial(() => this._pull()); }
  async _pull(keysOut) {
    if (!this.user || !this.state.libraryId) return [];
    const applied = [];
    for (;;) {
      const rows = await this.remote.pull(this.state.libraryId, this.state.cursor, 500);
      if (keysOut) rows.forEach((r) => keysOut.add(keyOf(r.collection, r.id)));
      const seen = new Set(this.state.seen);
      const fresh = rows.filter((r) => !(r.updated_at === this.state.cursor && seen.has(keyOf(r.collection, r.id))));
      for (const r of fresh) {
        if (!COLLECTIONS.includes(r.collection)) continue;
        const k = keyOf(r.collection, r.id);
        if (this.state.dirty[k]) continue;            // you changed it here too: yours goes up next
        if (r.deleted) { if (this.store.get(r.collection, r.id)) { this.store.del(r.collection, r.id, "remote"); applied.push({ collection: r.collection, id: r.id, doc: null }); } }
        else { this.store.put(r.collection, r.id, r.data || {}, "remote"); applied.push({ collection: r.collection, id: r.id, doc: { ...(r.data || {}), id: r.id } }); }
      }
      if (rows.length) {
        const last = rows[rows.length - 1].updated_at;
        const atLast = rows.filter((r) => r.updated_at === last).map((r) => keyOf(r.collection, r.id));
        this.state.seen = last === this.state.cursor ? [...new Set([...this.state.seen, ...atLast])] : atLast;
        this.state.cursor = last;
        this.saveState();
      }
      if (rows.length < 500 || !fresh.length) break;
    }
    if (applied.length) this.onRemoteChanges(applied);
    return applied;
  }

  // First time this folder meets this cloud library: take what's in the cloud,
  // then upload anything that only exists here.
  async firstSync() {
    Object.assign(this.state, { dirty: {}, cursor: null, seen: [] });
    const remoteKeys = new Set();
    await this.serial(() => this._pull(remoteKeys));
    for (const c of COLLECTIONS) for (const id of this.store.ids(c)) {
      const k = keyOf(c, id);
      if (!remoteKeys.has(k)) { this.version += 1; this.state.dirty[k] = this.version; }
    }
    this.saveState();
    await this.push();
  }

  async syncNow() {
    if (!this.user) return this.status();
    if (!this.connected || !this.state.libraryId) { await this.begin(); return this.status(); }
    this.setPhase("syncing");
    try { await this.pull(); await this.push(); this.done(); }
    catch (e) { this.fail(e); }
    return this.status();
  }

  // A PDF that isn't on this computer yet (added on your other one).
  async fetchPdf(key) {
    if (!this.user || !this.state.libraryId) return null;
    try {
      const bytes = await this.remote.downloadPdf(this.state.libraryId, key);
      if (bytes) await this.store.savePdf(key, bytes);
      return bytes;
    } catch { return null; }
  }

  // A voice note recorded on another computer (or by a teammate).
  async fetchVoice(key) {
    if (!this.user || !this.state.libraryId || !this.remote.downloadVoice) return null;
    try {
      const bytes = await this.remote.downloadVoice(this.state.libraryId, key);
      if (bytes) await this.store.saveVoice(key, bytes);
      return bytes;
    } catch { return null; }
  }

  /* ---------- in-app updates through the same account ---------- */
  async release() { return this.user && this.remote && this.remote.getRelease ? this.remote.getRelease() : null; }
  async releasePart(p) { return this.remote.downloadReleasePart(p); }

  /* ---------- status ---------- */
  serial(fn) { const run = this.busy.then(fn, fn); this.busy = run.catch(() => {}); return run; }
  done() { this.state.lastSync = new Date().toISOString(); this.saveState(); this.setPhase(Object.keys(this.state.dirty).length ? "syncing" : "synced"); }
  fail(e) {
    const msg = (e && e.message) || "Sync failed.";
    const offline = /fetch failed|network|ENOTFOUND|ECONNREFUSED|ETIMEDOUT|Failed to fetch/i.test(msg);
    this.setPhase(offline ? "offline" : "error", offline ? "You're offline. Changes will upload when you're back online." : msg);
  }
  setPhase(phase, message = "") { this.phase = phase; this.message = message; this.onStatus(this.status()); }
  status() {
    return {
      configured: this.configured(), phase: this.phase, message: this.message,
      email: this.user ? this.user.email : null, userId: this.user ? this.user.id : null, lastSync: this.state.lastSync,
      pending: Object.keys(this.state.dirty).length, server: this.remote ? this.remote.kind : null,
    };
  }
  saveState() { try { writeJson(this.stateFile, this.state); } catch {} }
  configure(patch) {
    const cur = this.settings.read().sync || {};
    this.settings.write({ sync: { ...cur, url: (patch.url ?? cur.url ?? "").trim() || null, key: (patch.key ?? cur.key ?? "").trim() || null } });
    this.remote = null; this.user = null;
    return this.start().then(() => this.status());
  }
}

module.exports = { Sync };
