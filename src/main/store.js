// The library on disk: one JSON file per collection plus a pdfs/ folder.
// Plain files, so you can back the folder up, inspect it, or move it.
//
//   <library>/papers.json        { app, version, items: { [id]: paper } }
//   <library>/annotations.json
//   <library>/glossary.json
//   <library>/threads.json      discussions with Claude, one per note or paper
//   <library>/meta.json         research brief and first-run flags
//   <library>/pdfs/<key>.pdf
const fs = require("node:fs");
const fsp = fs.promises;
const path = require("node:path");

const COLLECTIONS = ["papers", "annotations", "glossary", "threads", "meta", "refs", "links"];
const KEY_RE = /^[a-z0-9-]{1,80}$/i;

class LibraryStore {
  constructor(dir) {
    this.dir = dir;
    this.data = Object.fromEntries(COLLECTIONS.map((c) => [c, {}]));
    this.timers = {};
    this.chains = {};
    this.listeners = [];
  }

  // Sync listens here. origin is "local" (you changed it) or "remote" (it came from the cloud).
  onChange(fn) { this.listeners.push(fn); return () => { this.listeners = this.listeners.filter((f) => f !== fn); }; }
  emit(c, id, doc, origin) { for (const f of this.listeners) { try { f(c, id, doc, origin); } catch (e) { console.error("store listener", e); } } }
  get(c, id) { this.check(c); const d = this.data[c][id]; return d ? { ...d, id } : null; }
  ids(c) { this.check(c); return Object.keys(this.data[c]); }

  file(c) { return path.join(this.dir, c + ".json"); }
  pdfPath(key) {
    if (!KEY_RE.test(key)) throw new Error("Invalid PDF key");
    return path.join(this.dir, "pdfs", key + ".pdf");
  }
  check(c) { if (!COLLECTIONS.includes(c)) throw new Error("Unknown collection: " + c); }

  async init() {
    await fsp.mkdir(path.join(this.dir, "pdfs"), { recursive: true });
    for (const c of COLLECTIONS) {
      let raw;
      try { raw = await fsp.readFile(this.file(c), "utf8"); }
      catch (e) { if (e.code === "ENOENT") continue; throw e; }
      try {
        const parsed = JSON.parse(raw);
        this.data[c] = parsed && typeof parsed.items === "object" && parsed.items ? parsed.items : {};
      } catch {
        // Keep a copy of an unreadable file instead of overwriting it.
        const backup = this.file(c).replace(/\.json$/, ".unreadable-" + Date.now() + ".json");
        await fsp.copyFile(this.file(c), backup).catch(() => {});
        this.data[c] = {};
      }
    }
  }

  all() {
    return Object.fromEntries(COLLECTIONS.map((c) => [c, Object.entries(this.data[c]).map(([id, d]) => ({ ...d, id }))]));
  }

  put(c, id, doc, origin = "local") {
    this.check(c);
    if (typeof id !== "string" || !id) throw new Error("Missing id");
    const body = { ...doc }; delete body.id;
    this.data[c][id] = body;
    this.schedule(c);
    this.emit(c, id, body, origin);
  }

  del(c, id, origin = "local") {
    this.check(c);
    delete this.data[c][id];
    this.schedule(c);
    this.emit(c, id, null, origin);
  }

  schedule(c) {
    clearTimeout(this.timers[c]);
    this.timers[c] = setTimeout(() => this.flush(c), 200);
  }

  // Writes are serialised per collection and go through a temp file, so a
  // crash mid-write never leaves a half-written library.
  flush(c) {
    clearTimeout(this.timers[c]);
    const run = async () => {
      const body = JSON.stringify({ app: "marginalia", version: 1, savedAt: new Date().toISOString(), items: this.data[c] }, null, 1);
      const tmp = this.file(c) + ".tmp";
      await fsp.writeFile(tmp, body, "utf8");
      try { await fsp.rename(tmp, this.file(c)); }
      catch { await fsp.writeFile(this.file(c), body, "utf8"); await fsp.unlink(tmp).catch(() => {}); }
    };
    this.chains[c] = (this.chains[c] || Promise.resolve()).then(run, run);
    return this.chains[c];
  }

  flushAll() { return Promise.all(COLLECTIONS.map((c) => this.flush(c))); }

  async savePdf(key, bytes) { await fsp.writeFile(this.pdfPath(key), Buffer.from(bytes)); return key; }
  async loadPdf(key) {
    try { return new Uint8Array(await fsp.readFile(this.pdfPath(key))); }
    catch (e) { if (e.code === "ENOENT") return null; throw e; }
  }
  async deletePdf(key) { await fsp.unlink(this.pdfPath(key)).catch(() => {}); }

  // True when the folder already holds a Marginalia library.
  static async isLibrary(dir) {
    try { await fsp.access(path.join(dir, "papers.json")); return true; } catch { return false; }
  }
}

module.exports = { LibraryStore, COLLECTIONS };
