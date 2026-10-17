// A stand-in "server" kept in a folder, used to test sync between two copies
// of the app without the internet. Turn it on with MARGINALIA_TEST_REMOTE=<folder>.
// It mimics the Supabase remote's behaviour, including server-side timestamps.
const fs = require("node:fs");
const path = require("node:path");

function createFolderRemote(dir, storage) {
  fs.mkdirSync(path.join(dir, "pdfs"), { recursive: true });
  const dbFile = path.join(dir, "db.json");
  const read = () => { try { return JSON.parse(fs.readFileSync(dbFile, "utf8")); } catch { return { users: {}, libraries: {}, docs: {}, clock: 0 }; } };
  const write = (db) => { const tmp = dbFile + "." + process.pid + ".tmp"; fs.writeFileSync(tmp, JSON.stringify(db)); fs.renameSync(tmp, dbFile); };
  let me = null, watcher = null;
  try { me = JSON.parse(storage.getItem("test-user") || "null"); } catch {}
  const remember = (u) => { me = u; storage.setItem("test-user", JSON.stringify(u)); return u; };
  const stamp = (db) => { db.clock += 1; return new Date(Date.UTC(2026, 0, 1) + db.clock).toISOString(); };

  return {
    kind: "test-folder",
    async user() { return me; },
    async signUp(email, password) { const db = read(); if (db.users[email]) throw new Error("User already registered"); db.users[email] = { id: "u-" + Object.keys(db.users).length, password }; write(db); return remember({ id: db.users[email].id, email }); },
    async signIn(email, password) { const u = read().users[email]; if (!u || u.password !== password) throw new Error("Invalid login credentials"); return remember({ id: u.id, email }); },
    async signOut() { this.unsubscribe(); me = null; storage.removeItem("test-user"); },
    // Drop a file called "reject" in the folder to make library creation fail (tests recovery).
    async ensureLibrary() { if (fs.existsSync(path.join(dir, "reject"))) throw new Error('new row violates row-level security policy for table "libraries"'); const db = read(); let lib = Object.entries(db.libraries).find(([, l]) => l.owner === me.id); if (lib) return lib[0]; const id = "lib-" + me.id; db.libraries[id] = { owner: me.id }; write(db); return id; },
    async push(libraryId, rows) { const db = read(); for (const r of rows) db.docs[`${libraryId}|${r.collection}|${r.id}`] = { library_id: libraryId, collection: r.collection, id: r.id, data: r.data, deleted: r.deleted, updated_at: stamp(db) }; write(db); },
    async pull(libraryId, cursor, limit = 500) {
      return Object.values(read().docs).filter((d) => d.library_id === libraryId && (!cursor || d.updated_at >= cursor))
        .sort((a, b) => a.updated_at.localeCompare(b.updated_at) || a.collection.localeCompare(b.collection) || a.id.localeCompare(b.id)).slice(0, limit);
    },
    async uploadPdf(libraryId, key, bytes) { const f = path.join(dir, "pdfs", libraryId + "-" + key + ".pdf"); if (!fs.existsSync(f)) fs.writeFileSync(f, Buffer.from(bytes)); },
    async downloadPdf(libraryId, key) { try { return new Uint8Array(fs.readFileSync(path.join(dir, "pdfs", libraryId + "-" + key + ".pdf"))); } catch { return null; } },
    async getRelease() { try { return JSON.parse(fs.readFileSync(path.join(dir, "releases", "latest.json"), "utf8")); } catch { return null; } },
    async downloadReleasePart(p) { return fs.readFileSync(path.join(dir, "releases", p)); },
    subscribe(libraryId, onChange) { this.unsubscribe(); let t; watcher = fs.watch(dir, () => { clearTimeout(t); t = setTimeout(onChange, 100); }); },
    unsubscribe() { if (watcher) { watcher.close(); watcher = null; } },
  };
}

module.exports = { createFolderRemote };
