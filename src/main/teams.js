// Team libraries.
//
// Your personal library is one cloud library; each team you're in is another.
// Every team library gets its own folder on this computer
// (Documents\Marginalia Teams\<name>) and its own Sync, which borrows your
// sign-in from the personal one. All of them sync all the time, whichever one
// you're looking at, so a paper you share uploads straight away.
//
// Joining works with invite codes: the team's owner makes one in Settings and
// sends it with the download link; the teammate signs in and enters it.
const { app } = require("electron");
const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");
const { LibraryStore, COLLECTIONS } = require("./store");
const { Sync } = require("./sync");

const slug = (s) => String(s || "team").replace(/[<>:"/\\|?*\u0000-\u001f]+/g, " ").replace(/\s+/g, " ").trim().slice(0, 40) || "team";
const norm = (s) => String(s || "").toLowerCase().replace(/\s+/g, " ").replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, "").trim();
const CODE_CHARS = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";   // no 0/O or 1/I
const newCode = () => [...crypto.randomBytes(10)].map((b) => CODE_CHARS[b % CODE_CHARS.length]).join("");

class Teams {
  constructor({ settings, account, onRemoteChanges, onStatus }) {
    this.settings = settings;
    this.account = account;            // the personal library's Sync (owns the sign-in)
    this.onRemoteChanges = onRemoteChanges;
    this.onStatus = onStatus;
    this.open = new Map();             // team id -> { id, name, owner, store, sync }
    this.refreshing = null;
  }

  remote() { const r = this.account.buildRemote(); if (!r || !this.account.user) throw new Error("Sign in to Sync first (Settings → Sync)."); return r; }
  cached() { return this.settings.read().teams || []; }
  list() { return this.cached().map((t) => ({ id: t.id, name: t.name, owner: !!t.owner, open: this.open.has(t.id) })); }
  get(id) { return this.open.get(id) || null; }

  dirFor(t) {
    const dirs = this.settings.read().teamDirs || {};
    if (dirs[t.id]) return dirs[t.id];
    const dir = path.join(app.getPath("documents"), "Marginalia Teams", slug(t.name) + " (" + String(t.id).slice(0, 6) + ")");
    this.settings.write({ teamDirs: { ...dirs, [t.id]: dir } });
    return dir;
  }

  // Open the teams we knew about last time, so a team library works offline too.
  async openCached() {
    for (const t of this.cached()) { try { await this.openTeam(t, { syncNow: false }); } catch (e) { console.error("team open", e); } }
  }

  async openTeam(t, { syncNow = true } = {}) {
    if (this.open.has(t.id)) { const o = this.open.get(t.id); o.name = t.name; o.owner = t.owner; return o; }
    const store = new LibraryStore(this.dirFor(t));
    await store.init();
    const sync = new Sync({
      settings: this.settings, account: this.account, fixedLibrary: t.id, stateFile: "sync-state-" + t.id + ".json",
      onRemoteChanges: (changes) => this.onRemoteChanges(t.id, changes),
      onStatus: (st) => this.onStatus(t.id, st),
    });
    sync.attach(store);
    const o = { id: t.id, name: t.name, owner: !!t.owner, store, sync };
    this.open.set(t.id, o);
    if (syncNow && this.account.user) sync.start();
    return o;
  }

  async closeTeam(id) {
    const o = this.open.get(id); if (!o) return;
    this.open.delete(id);
    await o.sync.stop().catch(() => {});
    o.store.close();
  }

  // After signing in (and now and then): which teams am I in? Open new ones, close ones I've left.
  refresh() {
    if (this.refreshing) return this.refreshing;
    this.refreshing = (async () => {
      if (!this.account.user) { for (const id of [...this.open.keys()]) await this.closeTeam(id); return this.list(); }
      const teams = await this.remote().teams();
      this.settings.write({ teams });
      for (const t of teams) { const o = await this.openTeam(t, { syncNow: false }); if (!o.sync.user) { o.sync.user = this.account.user; o.sync.start(); } }
      for (const id of [...this.open.keys()]) if (!teams.some((t) => t.id === id)) await this.closeTeam(id);
      return this.list();
    })().finally(() => { this.refreshing = null; });
    return this.refreshing;
  }

  async signedOut() { for (const id of [...this.open.keys()]) await this.closeTeam(id); this.settings.write({ teams: [] }); }

  /* ---------- managing teams ---------- */
  async create(name) { const t = await this.remote().createTeam(String(name || "").trim().slice(0, 60) || "Team"); await this.refresh(); return t; }
  async join(code) { const id = await this.remote().joinTeam(String(code || "").replace(/[\s-]/g, "").toUpperCase()); await this.refresh(); return this.list().find((t) => t.id === id) || { id }; }
  async invite(id) { return this.remote().createInvite(id, newCode()); }
  async members(id) { return this.remote().members(id); }
  async removeMember(id, userId) { await this.remote().removeMember(id, userId); return this.members(id); }
  async leave(id) { await this.remote().removeMember(id, this.account.user.id); await this.refresh(); return this.list(); }
  async rename(id, name) { await this.remote().renameTeam(id, String(name).trim().slice(0, 60)); await this.refresh(); return this.list(); }
  async profile() { try { return await this.remote().getProfile(); } catch { return null; } }
  async setProfile(name) { const n = String(name || "").trim().slice(0, 60); if (!n) throw new Error("Type your name first."); await this.remote().setProfile(n); this.settings.write({ myName: n }); return { name: n }; }

  // Copy a paper from your library into a team library: the PDF, your highlights
  // and notes on it, its discussions, saved references, and the glossary terms
  // you looked up in it. The two copies are separate from then on.
  async share(paperId, teamId, from, me) {
    const team = this.open.get(teamId); if (!team) throw new Error("That team library isn't open. Check you're signed in.");
    const to = team.store;
    const paper = from.get("papers", paperId); if (!paper) throw new Error("Paper not found.");
    const mine = (by) => (!by || by === "me" ? me.id : by);
    const stamp = { by: me.id, byName: me.name };
    let pdf = await from.loadPdf(paper.ref);
    if (!pdf && this.account.fetchPdf) pdf = await this.account.fetchPdf(paper.ref);
    if (!pdf) throw new Error("The PDF isn't on this computer yet. Open the paper once, then share it.");
    await to.savePdf(paper.ref, pdf);
    const counts = { notes: 0, threads: 0, terms: 0, refs: 0 };
    const anns = from.ids("annotations").map((id) => from.get("annotations", id)).filter((a) => a.paperId === paperId);
    for (const a of anns) {
      const { id, ...d } = a;
      // voice notes travel with their highlight
      for (const v of d.voice || []) {
        let b = await from.loadVoice(v.key).catch(() => null);
        if (!b && this.account.fetchVoice) b = await this.account.fetchVoice(v.key);
        if (b) await to.saveVoice(v.key, b);
      }
      if (d.voice) d.voice = d.voice.map((v) => ({ ...v, by: mine(v.by), byName: v.byName || me.name }));
      to.put("annotations", id, { ...d, by: mine(d.by), byName: d.byName || me.name }); counts.notes++;
    }
    const annIds = new Set(anns.map((a) => a.id));
    for (const id of from.ids("threads")) {
      const t = from.get("threads", id);
      if (t.paperId !== paperId && !annIds.has(t.annId)) continue;
      const { id: _, ...d } = t;
      to.put("threads", id, { ...d, messages: (d.messages || []).map((m) => (m.role === "user" ? { ...m, by: mine(m.by), byName: m.byName || me.name } : m)) });
      counts.threads++;
    }
    for (const id of from.ids("refs")) { const r = from.get("refs", id); if (r.paperId !== paperId) continue; const { id: _, ...d } = r; to.put("refs", id, { ...d, by: mine(d.by), byName: d.byName || me.name }); counts.refs++; }
    const wanted = new Set(anns.filter((a) => a.type === "lookup").map((a) => norm(a.term || a.text)));
    const have = new Set(to.ids("glossary").flatMap((id) => { const g = to.get("glossary", id); return [g.term, ...(g.aliases || [])].map(norm); }));
    for (const id of from.ids("glossary")) {
      const g = from.get("glossary", id);
      const names = [g.term, ...(g.aliases || [])].map(norm);
      if (!names.some((n) => wanted.has(n)) || names.some((n) => have.has(n))) continue;
      const { id: _, example, ...d } = g;
      to.put("glossary", id, { ...d, by: mine(d.by), byName: d.byName || me.name }); counts.terms++;
    }
    const { id: _p, sharedTo, oaMiss, oaCandidates, ...pd } = paper;
    to.put("papers", paperId, { ...pd, ...stamp, sharedFrom: "personal", sharedAt: Date.now(), addedAt: Date.now() });
    from.put("papers", paperId, { ...paper, sharedTo: [...new Set([...(paper.sharedTo || []), teamId])] });
    return { team: team.name, ...counts, paper: from.get("papers", paperId) };
  }

  closeAll() { for (const o of this.open.values()) { o.sync.stop().catch(() => {}); o.store.close(); } }
}

module.exports = { Teams, COLLECTIONS };
