// The library on disk: one SQLite database plus a pdfs/ folder.
//
//   <library>/library.db     every paper record, highlight, glossary term,
//                            discussion, saved reference, map link and setting,
//                            plus a full-text index of all of it (and of the
//                            papers' own text) for search
//   <library>/pdfs/<key>.pdf the PDFs themselves
//
// SQLite is built into Electron (node:sqlite), so there is nothing to install.
// Libraries from before 0.8 were one JSON file per collection; they're imported
// the first time this version opens the folder, and the old files are moved to
// json-backup-<date>/ (not deleted).
//
// The rest of the app sees the same interface as before: get, ids, all, put,
// del, onChange, PDFs. Search adds indexText() and search().
const fs = require("node:fs");
const fsp = fs.promises;
const path = require("node:path");
const { DatabaseSync } = require("node:sqlite");

const COLLECTIONS = ["papers", "annotations", "glossary", "threads", "meta", "refs", "links"];
const KEY_RE = /^[a-z0-9-]{1,80}$/i;
const SCHEMA = 1;
const TEXT_VERSION = "2";   // bump to rebuild every paper's text index

// What each kind of record contributes to search: a title and a body.
function searchable(c, d) {
  const s = (v) => (v == null ? "" : String(v));
  switch (c) {
    case "papers": { const w = d.oa || {}; return { kind: "paper", paper: null, title: s(d.title), body: [d.fileName, w.title !== d.title ? w.title : "", (w.authors || []).join(", "), w.venue, w.year, w.topic && w.topic.name].filter(Boolean).join(" · ") }; }
    case "annotations": return { kind: "note", paper: d.paperId, title: s(d.term), body: [d.text, d.note].filter(Boolean).join("\n") };
    case "glossary": return { kind: "term", paper: null, title: s(d.term), body: [(d.aliases || []).join(", "), d.def, d.source].filter(Boolean).join("\n") };
    case "threads": return { kind: "thread", paper: d.paperId || null, title: "", body: (d.messages || []).map((m) => m.text).filter(Boolean).join("\n\n") };
    case "refs": { const w = d.work || {}; return { kind: "ref", paper: d.paperId || null, title: s(w.title || d.label), body: [d.raw, d.note, d.why, (w.authors || []).join(", ")].filter(Boolean).join("\n") }; }
    case "links": return d.reason ? { kind: "link", paper: d.a || null, title: "", body: s(d.reason) } : null;
    default: return null;
  }
}

class LibraryStore {
  constructor(dir) {
    this.dir = dir;
    this.data = Object.fromEntries(COLLECTIONS.map((c) => [c, {}]));
    this.listeners = [];
    this.db = null;
    this.migrated = null;   // { from, count, backup } when JSON files were imported this run
  }

  // Sync listens here. origin is "local" (you changed it) or "remote" (it came from the cloud).
  onChange(fn) { this.listeners.push(fn); return () => { this.listeners = this.listeners.filter((f) => f !== fn); }; }
  emit(c, id, doc, origin) { for (const f of this.listeners) { try { f(c, id, doc, origin); } catch (e) { console.error("store listener", e); } } }
  get(c, id) { this.check(c); const d = this.data[c][id]; return d ? { ...d, id } : null; }
  ids(c) { this.check(c); return Object.keys(this.data[c]); }

  dbFile() { return path.join(this.dir, "library.db"); }
  jsonFile(c) { return path.join(this.dir, c + ".json"); }
  pdfPath(key) {
    if (!KEY_RE.test(key)) throw new Error("Invalid PDF key");
    return path.join(this.dir, "pdfs", key + ".pdf");
  }
  // Voice notes on highlights: one small .webm file per clip.
  voicePath(key) {
    if (!KEY_RE.test(key)) throw new Error("Invalid voice note key");
    return path.join(this.dir, "voice", key + ".webm");
  }
  check(c) { if (!COLLECTIONS.includes(c)) throw new Error("Unknown collection: " + c); }

  async init() {
    await fsp.mkdir(path.join(this.dir, "pdfs"), { recursive: true });
    await fsp.mkdir(path.join(this.dir, "voice"), { recursive: true });
    const fresh = !fs.existsSync(this.dbFile());
    const db = this.db = new DatabaseSync(this.dbFile());
    // A plain rollback journal (no -wal files) keeps the folder safe to copy or back up.
    db.exec("PRAGMA journal_mode = DELETE; PRAGMA synchronous = FULL; PRAGMA busy_timeout = 3000;");
    db.exec(`
      CREATE TABLE IF NOT EXISTS docs (collection TEXT NOT NULL, id TEXT NOT NULL, data TEXT NOT NULL, updated_at INTEGER NOT NULL, PRIMARY KEY (collection, id)) WITHOUT ROWID;
      CREATE TABLE IF NOT EXISTS page_text (paper_id TEXT NOT NULL, page INTEGER NOT NULL, text TEXT NOT NULL, PRIMARY KEY (paper_id, page)) WITHOUT ROWID;
      CREATE TABLE IF NOT EXISTS search_keys (rowid INTEGER PRIMARY KEY, kind TEXT NOT NULL, ref TEXT NOT NULL, UNIQUE (kind, ref));
      CREATE VIRTUAL TABLE IF NOT EXISTS search USING fts5(kind UNINDEXED, ref UNINDEXED, paper UNINDEXED, page UNINDEXED, title, body, tokenize = 'porter unicode61 remove_diacritics 2');
      CREATE TABLE IF NOT EXISTS info (key TEXT PRIMARY KEY, value TEXT);
    `);
    db.prepare("INSERT OR REPLACE INTO info (key, value) VALUES ('schema', ?)").run(String(SCHEMA));
    // Text indexed by 0.8.0–0.10.2 could come from the wrong paper; drop it once so it's redone.
    const tv = db.prepare("SELECT value FROM info WHERE key = 'textVersion'").get();
    this.resetText = !tv || tv.value !== TEXT_VERSION;
    this.q = {
      put: db.prepare("INSERT INTO docs (collection, id, data, updated_at) VALUES (?, ?, ?, ?) ON CONFLICT (collection, id) DO UPDATE SET data = excluded.data, updated_at = excluded.updated_at"),
      del: db.prepare("DELETE FROM docs WHERE collection = ? AND id = ?"),
      all: db.prepare("SELECT collection, id, data FROM docs"),
      keyGet: db.prepare("SELECT rowid FROM search_keys WHERE kind = ? AND ref = ?"),
      keyAdd: db.prepare("INSERT INTO search_keys (kind, ref) VALUES (?, ?)"),
      keyDel: db.prepare("DELETE FROM search_keys WHERE rowid = ?"),
      ftsDel: db.prepare("DELETE FROM search WHERE rowid = ?"),
      ftsAdd: db.prepare("INSERT INTO search (rowid, kind, ref, paper, page, title, body) VALUES (?, ?, ?, ?, ?, ?, ?)"),
      textDel: db.prepare("DELETE FROM page_text WHERE paper_id = ?"),
      textAdd: db.prepare("INSERT OR REPLACE INTO page_text (paper_id, page, text) VALUES (?, ?, ?)"),
      textHas: db.prepare("SELECT DISTINCT paper_id FROM page_text"),
    };
    if (this.resetText) {
      this.tx(() => {
        for (const r of db.prepare("SELECT paper_id, page FROM page_text").all()) this.unindex("page", r.paper_id + ":" + r.page);
        db.exec("DELETE FROM page_text");
        db.prepare("INSERT OR REPLACE INTO info (key, value) VALUES ('textVersion', ?)").run(TEXT_VERSION);
      });
    }
    if (fresh) await this.importJson();
    for (const r of this.q.all.all()) {
      if (!COLLECTIONS.includes(r.collection)) continue;
      try { this.data[r.collection][r.id] = JSON.parse(r.data); } catch {}
    }
  }

  // First run on a pre-0.8 library: copy the JSON files in, then move them aside.
  async importJson() {
    const found = {};
    for (const c of COLLECTIONS) {
      try { const parsed = JSON.parse(await fsp.readFile(this.jsonFile(c), "utf8")); found[c] = (parsed && parsed.items) || {}; }
      catch (e) { if (e.code !== "ENOENT") throw new Error("Couldn't read " + c + ".json to move it into the new library database: " + e.message); }
    }
    if (!Object.keys(found).length) return;
    let count = 0;
    this.tx(() => {
      const now = Date.now();
      for (const [c, items] of Object.entries(found)) for (const [id, doc] of Object.entries(items)) {
        this.q.put.run(c, id, JSON.stringify(doc), now); this.index(c, id, doc); count++;
      }
    });
    const backup = path.join(this.dir, "json-backup-" + new Date().toISOString().slice(0, 10));
    await fsp.mkdir(backup, { recursive: true });
    for (const c of Object.keys(found)) await fsp.rename(this.jsonFile(c), path.join(backup, c + ".json")).catch(() => {});
    await fsp.writeFile(path.join(backup, "README.txt"), "Marginalia moved your library into library.db (one SQLite file) on " + new Date().toString() + ".\nThese are the files it was moved from. Marginalia doesn't use them any more; keep them as a backup or delete them.\n").catch(() => {});
    this.migrated = { count, backup };
  }

  tx(fn) {
    this.db.exec("BEGIN");
    try { const r = fn(); this.db.exec("COMMIT"); return r; } catch (e) { this.db.exec("ROLLBACK"); throw e; }
  }

  /* ---------- search index ---------- */
  unindex(kind, ref) {
    const k = this.q.keyGet.get(kind, ref); if (!k) return;
    this.q.ftsDel.run(k.rowid); this.q.keyDel.run(k.rowid);
  }
  addIndex(kind, ref, paper, page, title, body) {
    this.unindex(kind, ref);
    if (!title && !body) return;
    const { lastInsertRowid } = this.q.keyAdd.run(kind, ref);
    this.q.ftsAdd.run(lastInsertRowid, kind, ref, paper, page, title || "", body || "");
  }
  index(c, id, doc) {
    const s = doc && searchable(c, doc);
    const kind = { papers: "paper", annotations: "note", glossary: "term", threads: "thread", refs: "ref", links: "link" }[c];
    if (!kind) return;
    if (!s) return this.unindex(kind, id);
    this.addIndex(kind, id, s.paper || (c === "papers" ? id : null), null, s.title, s.body);
  }

  // The text of a paper's pages, extracted by the reader, for full-text search.
  indexText(paperId, pages) {
    this.tx(() => {
      this.dropText(paperId);
      for (const { page, text } of pages || []) {
        const t = String(text || "").replace(/-\n(?=\p{Ll})/gu, "").replace(/\s+/g, " ").trim();
        if (!t) continue;
        this.q.textAdd.run(paperId, page, t);
        this.addIndex("page", paperId + ":" + page, paperId, page, "", t);
      }
    });
    return true;
  }
  dropText(paperId) {
    for (const r of this.db.prepare("SELECT page FROM page_text WHERE paper_id = ?").all(paperId)) this.unindex("page", paperId + ":" + r.page);
    this.q.textDel.run(paperId);
  }
  textIndexed() { return this.q.textHas.all().map((r) => r.paper_id); }

  // Full-text search. Words are matched as prefixes ("radiogr" finds "radiographs");
  // "quoted phrases" stay together. Best matches first, with a highlighted snippet.
  search(query, { limit = 60, kinds = null } = {}) {
    const terms = [];
    String(query || "").replace(/"([^"]+)"|(\S+)/g, (_, phrase, word) => {
      const t = (phrase || word).replace(/["*^:()]/g, " ").trim();
      if (t) terms.push(phrase ? '"' + t + '"' : t.split(/\s+/).map((w) => '"' + w + '"*').join(" "));
    });
    if (!terms.length) return [];
    const kindFilter = kinds && kinds.length ? " AND kind IN (" + kinds.map(() => "?").join(",") + ")" : "";
    try {
      return this.db.prepare(
        "SELECT kind, ref, paper, page, title, snippet(search, 5, '\u0001', '\u0002', '…', 14) AS snip, snippet(search, 4, '\u0001', '\u0002', '…', 14) AS tsnip, bm25(search, 0, 0, 0, 0, 4.0, 1.0) AS score " +
        "FROM search WHERE search MATCH ?" + kindFilter + " ORDER BY score LIMIT ?"
      ).all(terms.join(" "), ...(kinds || []), limit);
    } catch { return []; }
  }

  /* ---------- records ---------- */
  all() {
    return Object.fromEntries(COLLECTIONS.map((c) => [c, Object.entries(this.data[c]).map(([id, d]) => ({ ...d, id }))]));
  }

  put(c, id, doc, origin = "local") {
    this.check(c);
    if (typeof id !== "string" || !id) throw new Error("Missing id");
    const body = { ...doc }; delete body.id;
    this.tx(() => { this.q.put.run(c, id, JSON.stringify(body), Date.now()); this.index(c, id, body); });
    this.data[c][id] = body;
    this.emit(c, id, body, origin);
  }

  del(c, id, origin = "local") {
    this.check(c);
    this.tx(() => { this.q.del.run(c, id); this.index(c, id, null); if (c === "papers") this.dropText(id); });
    delete this.data[c][id];
    this.emit(c, id, null, origin);
  }

  // Writes go straight to the database, so there's nothing waiting to be saved.
  flush() { return Promise.resolve(); }
  flushAll() { return Promise.resolve(); }
  close() { try { if (this.db) this.db.close(); } catch {} this.db = null; }

  async savePdf(key, bytes) { await fsp.writeFile(this.pdfPath(key), Buffer.from(bytes)); return key; }
  async loadPdf(key) {
    try { return new Uint8Array(await fsp.readFile(this.pdfPath(key))); }
    catch (e) { if (e.code === "ENOENT") return null; throw e; }
  }
  async deletePdf(key) { await fsp.unlink(this.pdfPath(key)).catch(() => {}); }

  async saveVoice(key, bytes) { await fsp.writeFile(this.voicePath(key), Buffer.from(bytes)); return key; }
  async loadVoice(key) {
    try { return new Uint8Array(await fsp.readFile(this.voicePath(key))); }
    catch (e) { if (e.code === "ENOENT") return null; throw e; }
  }
  async deleteVoice(key) { await fsp.unlink(this.voicePath(key)).catch(() => {}); }

  // Files nothing points to any more (a deleted paper's PDF, a removed voice
  // note), left behind if the app closed before they could be cleaned up.
  // Only files older than `minAgeMs` go, so nothing that's still undoable is touched;
  // a PDF the cloud still has is downloaded again if a paper ever needs it.
  async sweep(minAgeMs = 2 * 864e5) {
    if (!Object.keys(this.data.papers || {}).length) return 0;   // never sweep a library that looks empty
    const used = new Set();
    for (const p of Object.values(this.data.papers || {})) { if (p.ref) used.add("pdfs/" + p.ref + ".pdf"); }
    for (const a of Object.values(this.data.annotations || {})) for (const v of a.voice || []) if (v && v.key) used.add("voice/" + v.key + ".webm");
    let removed = 0;
    for (const dir of ["pdfs", "voice"]) {
      let names = []; try { names = await fsp.readdir(path.join(this.dir, dir)); } catch { continue; }
      for (const n of names) {
        if (used.has(dir + "/" + n) || !/\.(pdf|webm)$/.test(n)) continue;
        const f = path.join(this.dir, dir, n);
        try { const st = await fsp.stat(f); if (Date.now() - st.mtimeMs < minAgeMs) continue; await fsp.unlink(f); removed++; } catch {}
      }
    }
    return removed;
  }

  // True when the folder already holds a Marginalia library (old or new format).
  static async isLibrary(dir) {
    for (const f of ["library.db", "papers.json"]) { try { await fsp.access(path.join(dir, f)); return true; } catch {} }
    return false;
  }
}

module.exports = { LibraryStore, COLLECTIONS };
