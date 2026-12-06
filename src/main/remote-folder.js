// A stand-in "server" kept in a folder, used to test sync between two copies
// of the app without the internet. Turn it on with MARGINALIA_TEST_REMOTE=<folder>.
// It mimics the Supabase remote's behaviour, including server-side timestamps.
const fs = require("node:fs");
const path = require("node:path");
const { readReset } = require("./reset-input");

function createFolderRemote(dir, storage) {
  fs.mkdirSync(path.join(dir, "pdfs"), { recursive: true });
  fs.mkdirSync(path.join(dir, "voice"), { recursive: true });
  const dbFile = path.join(dir, "db.json");
  const read = () => { try { return JSON.parse(fs.readFileSync(dbFile, "utf8")); } catch { return { users: {}, libraries: {}, docs: {}, clock: 0 }; } };
  const write = (db) => { const tmp = dbFile + "." + process.pid + ".tmp"; fs.writeFileSync(tmp, JSON.stringify(db)); fs.renameSync(tmp, dbFile); };
  let me = null; const watchers = new Map();
  try { me = JSON.parse(storage.getItem("test-user") || "null"); } catch {}
  const remember = (u) => { me = u; storage.setItem("test-user", JSON.stringify(u)); return u; };
  const stamp = (db) => { db.clock += 1; return new Date(Date.UTC(2026, 0, 1) + db.clock).toISOString(); };

  return {
    kind: "test-folder",
    async user() { return me; },
    async signUp(email, password) { const db = read(); if (db.users[email]) throw new Error("User already registered"); db.users[email] = { id: "u-" + Object.keys(db.users).length, password }; write(db); return remember({ id: db.users[email].id, email }); },
    async signIn(email, password) { const u = read().users[email]; if (!u || u.password !== password) throw new Error("Invalid login credentials"); return remember({ id: u.id, email }); },
    async signOut() { this.unsubscribe(); me = null; storage.removeItem("test-user"); },
    // Password reset: the "email" is written to resets[email] in db.json (a code, a link, and where the link lands).
    async sendReset(email) { const db = read(); const code = String(100000 + Math.floor(Math.random() * 900000)); const hash = "h" + code; (db.resets ||= {})[email] = { code, hash, link: "https://cloud.test/auth/v1/verify?token=" + hash + "&type=recovery&redirect_to=http://localhost:3000", landed: "http://localhost:3000/#access_token=a" + code + "&expires_in=3600&refresh_token=r" + code + "&token_type=bearer&type=recovery" }; if (db.users[email]) write(db); },
    async useReset(email, input) {
      const r = readReset(input); if (r.error) throw new Error(r.error);
      const db = read(); const [who, rec] = Object.entries(db.resets || {}).find(([e, x]) => (r.code && e === email && x.code === r.code) || (r.tokenHash && x.hash === r.tokenHash) || (r.session && r.session.access_token === "a" + x.code)) || [];
      if (!rec) throw new Error("That code or link has expired or was already used. Send a new email.");
      delete db.resets[who]; write(db); return remember({ id: db.users[who].id, email: who });
    },
    async setPassword(password) { const db = read(); const u = db.users[me.email]; if (u.password === password) throw new Error("That's your current password. Choose a different one."); u.password = password; write(db); },
    // Drop a file called "reject" in the folder to make library creation fail (tests recovery).
    async ensureLibrary() { if (fs.existsSync(path.join(dir, "reject"))) throw new Error('new row violates row-level security policy for table "libraries"'); const db = read(); let lib = Object.entries(db.libraries).find(([, l]) => l.owner === me.id && (l.kind || "personal") === "personal"); if (lib) return lib[0]; const id = "lib-" + me.id; db.libraries[id] = { owner: me.id, kind: "personal" }; write(db); return id; },
    // teams (no access rules here: this is only a test stand-in)
    async teams() { const db = read(); return Object.entries(db.libraries).filter(([id, l]) => l.kind === "team" && (l.owner === me.id || (db.members || {})[id + "|" + me.id])).map(([id, l]) => ({ id, name: l.name, owner: l.owner === me.id })); },
    async createTeam(name) { const db = read(); const id = "team-" + Object.keys(db.libraries).length; db.libraries[id] = { owner: me.id, kind: "team", name }; write(db); return { id, name, owner: true }; },
    async createInvite(libraryId, code) { const db = read(); (db.invites ||= {})[code] = { library: libraryId }; write(db); return { code, expires: new Date(Date.now() + 14 * 864e5).toISOString() }; },
    async joinTeam(code) { const db = read(); const inv = (db.invites || {})[String(code).trim().toUpperCase()]; if (!inv) throw new Error("That invite code isn't valid any more. Ask for a new one."); (db.members ||= {})[inv.library + "|" + me.id] = true; write(db); return inv.library; },
    async members(libraryId) { const db = read(); const l = db.libraries[libraryId]; const name = (id) => ((db.profiles || {})[id] || "Teammate"); return [{ id: l.owner, name: name(l.owner), owner: true, role: "owner" }, ...Object.keys(db.members || {}).filter((k) => k.startsWith(libraryId + "|")).map((k) => { const id = k.split("|")[1]; return { id, name: name(id), owner: false, role: "editor" }; })]; },
    async removeMember(libraryId, userId) { const db = read(); delete (db.members || {})[libraryId + "|" + userId]; write(db); },
    async renameTeam(libraryId, name) { const db = read(); db.libraries[libraryId].name = name; write(db); },
    async getProfile() { const n = (read().profiles || {})[me && me.id]; return n ? { name: n } : null; },
    async setProfile(name) { const db = read(); (db.profiles ||= {})[me.id] = name; write(db); },
    async push(libraryId, rows) { const db = read(); for (const r of rows) db.docs[`${libraryId}|${r.collection}|${r.id}`] = { library_id: libraryId, collection: r.collection, id: r.id, data: r.data, deleted: r.deleted, updated_at: stamp(db) }; write(db); },
    async pull(libraryId, cursor, limit = 500) {
      return Object.values(read().docs).filter((d) => d.library_id === libraryId && (!cursor || d.updated_at >= cursor))
        .sort((a, b) => a.updated_at.localeCompare(b.updated_at) || a.collection.localeCompare(b.collection) || a.id.localeCompare(b.id)).slice(0, limit);
    },
    async uploadPdf(libraryId, key, bytes) { const f = path.join(dir, "pdfs", libraryId + "-" + key + ".pdf"); if (!fs.existsSync(f)) fs.writeFileSync(f, Buffer.from(bytes)); },
    async uploadVoice(libraryId, key, bytes) { const f = path.join(dir, "voice", libraryId + "-" + key + ".webm"); if (!fs.existsSync(f)) fs.writeFileSync(f, Buffer.from(bytes)); },
    async downloadVoice(libraryId, key) { try { return new Uint8Array(fs.readFileSync(path.join(dir, "voice", libraryId + "-" + key + ".webm"))); } catch { return null; } },
    async downloadPdf(libraryId, key) { try { return new Uint8Array(fs.readFileSync(path.join(dir, "pdfs", libraryId + "-" + key + ".pdf"))); } catch { return null; } },
    async getRelease() { try { return JSON.parse(fs.readFileSync(path.join(dir, "releases", "latest.json"), "utf8")); } catch { return null; } },
    async downloadReleasePart(p) { return fs.readFileSync(path.join(dir, "releases", p)); },
    subscribe(libraryId, onChange) { this.unsubscribe(libraryId); let t; watchers.set(libraryId, fs.watch(dir, () => { clearTimeout(t); t = setTimeout(onChange, 100); })); },
    unsubscribe(libraryId) { for (const [id, w] of [...watchers]) if (!libraryId || id === libraryId) { w.close(); watchers.delete(id); } },
  };
}

module.exports = { createFolderRemote };
