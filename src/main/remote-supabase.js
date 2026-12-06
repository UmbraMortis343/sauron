// The cloud side of sync, on Supabase: sign-in, a "docs" table holding every
// paper, highlight, glossary term, discussion and meta record, a private
// "pdfs" storage bucket, and live change notifications.
// Row-level security means each account only ever sees its own libraries.
const { createClient } = require("@supabase/supabase-js");
const { readReset } = require("./reset-input");

function createSupabaseRemote({ url, key, storage }) {
  const sb = createClient(url, key, {
    auth: { storage, persistSession: true, autoRefreshToken: true, detectSessionInUrl: false, storageKey: "marginalia-auth" },
  });
  const channels = new Map();   // library id -> realtime channel

  const fail = (error, fallback) => {
    const status = error && Number(error.status);
    const raw = String((error && error.message) || "").trim();
    // A cloud project that hasn't been used for a while goes to sleep; the first requests get an
    // error page with no message while it wakes up.
    const asleep = status >= 500 || /^(<none>|\{\}|)$/.test(raw);
    const e = new Error(asleep ? "The cloud isn't answering yet. If Marginalia hasn't been used for a week it may be waking up: try again in a minute." : raw || fallback);
    e.code = error && (error.code || error.status); throw e;
  };

  return {
    kind: "supabase",

    async user() { const { data } = await sb.auth.getSession(); return data.session ? { id: data.session.user.id, email: data.session.user.email } : null; },
    async signIn(email, password) {
      const { data, error } = await sb.auth.signInWithPassword({ email, password });
      if (error) fail(error, "Couldn't sign in.");
      return { id: data.user.id, email: data.user.email };
    },
    async signUp(email, password) {
      const { data, error } = await sb.auth.signUp({ email, password });
      if (error) fail(error, "Couldn't create the account.");
      return data.session ? { id: data.user.id, email: data.user.email } : { needsConfirm: true };
    },
    async signOut() { await this.unsubscribe(); await sb.auth.signOut().catch(() => {}); },

    // Forgotten password: email a reset, then sign in with whatever the person pastes back
    // (the code, the link from the email, or the address the link ended up on), then set a new password.
    async sendReset(email) {
      const { error } = await sb.auth.resetPasswordForEmail(email);
      if (error) fail(error, "Couldn't send the email.");
    },
    async useReset(email, input) {
      const r = readReset(input);
      if (r.error) throw new Error(r.error);
      const { data, error } = r.session ? await sb.auth.setSession(r.session)
        : r.tokenHash ? await sb.auth.verifyOtp({ token_hash: r.tokenHash, type: "recovery" })
        : await sb.auth.verifyOtp({ email, token: r.code, type: "recovery" });
      if (error) fail(/expired|invalid/i.test(error.message || "") ? { message: "That code or link has expired or was already used. Send a new email." } : error, "Couldn't use that code.");
      return { id: data.user.id, email: data.user.email };
    },
    async setPassword(password) {
      const { error } = await sb.auth.updateUser({ password });
      if (error) fail(/same/i.test(error.message || "") ? { message: "That's your current password. Choose a different one." } : error, "Couldn't change the password.");
    },

    // The library this account syncs into. Creates one the first time.
    async ensureLibrary() {
      const me = (await this.user()) || {};
      const { data, error } = await sb.from("libraries").select("id").eq("kind", "personal").eq("owner", me.id).order("created_at", { ascending: true }).limit(1);
      if (error) fail(error, "Couldn't reach your library.");
      if (data.length) return data[0].id;
      const ins = await sb.from("libraries").insert({ name: "My library", kind: "personal" }).select("id").single();
      if (ins.error) fail(ins.error, "Couldn't create your library.");
      return ins.data.id;
    },

    /* ---------- teams ---------- */
    async teams() {
      const { data, error } = await sb.from("libraries").select("id,name,owner,created_at").eq("kind", "team").order("created_at");
      if (error) fail(error, "Couldn't load your teams.");
      const me = (await this.user()) || {};
      return data.map((l) => ({ id: l.id, name: l.name, owner: l.owner === me.id }));
    },
    async createTeam(name) {
      const { data, error } = await sb.from("libraries").insert({ name, kind: "team" }).select("id,name").single();
      if (error) fail(error, "Couldn't create the team.");
      return { id: data.id, name: data.name, owner: true };
    },
    async createInvite(libraryId, code) {
      const { data, error } = await sb.from("library_invites").insert({ code, library_id: libraryId }).select("code,expires_at").single();
      if (error) fail(error, "Couldn't make an invite code.");
      return { code: data.code, expires: data.expires_at };
    },
    async joinTeam(code) {
      const { data, error } = await sb.rpc("join_library", { invite_code: code });
      if (error) fail(error, "Couldn't join with that code.");
      return data;
    },
    async members(libraryId) {
      const { data, error } = await sb.rpc("team_members", { lib: libraryId });
      if (error) fail(error, "Couldn't load the team.");
      return data.map((m) => ({ id: m.user_id, name: m.name, owner: m.is_owner, role: m.role }));
    },
    async removeMember(libraryId, userId) {
      const { error } = await sb.from("library_members").delete().eq("library_id", libraryId).eq("user_id", userId);
      if (error) fail(error, "Couldn't remove them.");
    },
    async renameTeam(libraryId, name) {
      const { error } = await sb.from("libraries").update({ name }).eq("id", libraryId);
      if (error) fail(error, "Couldn't rename the team.");
    },
    async getProfile() {
      const me = await this.user(); if (!me) return null;
      const { data } = await sb.from("profiles").select("display_name").eq("user_id", me.id).maybeSingle();
      return data ? { name: data.display_name } : null;
    },
    async setProfile(name) {
      const me = await this.user(); if (!me) return;
      const { error } = await sb.from("profiles").upsert({ user_id: me.id, display_name: name, updated_at: new Date().toISOString() });
      if (error) fail(error, "Couldn't save your name.");
    },

    async push(libraryId, rows) {
      for (let i = 0; i < rows.length; i += 200) {
        const batch = rows.slice(i, i + 200).map((r) => ({ library_id: libraryId, collection: r.collection, id: r.id, data: r.data, deleted: r.deleted }));
        const { error } = await sb.from("docs").upsert(batch, { onConflict: "library_id,collection,id" });
        if (error) fail(error, "Couldn't upload changes.");
      }
    },

    // Rows changed at or after `cursor` (server time), oldest first.
    async pull(libraryId, cursor, limit = 500) {
      let q = sb.from("docs").select("collection,id,data,deleted,updated_at").eq("library_id", libraryId)
        .order("updated_at", { ascending: true }).order("collection").order("id").limit(limit);
      if (cursor) q = q.gte("updated_at", cursor);
      const { data, error } = await q;
      if (error) fail(error, "Couldn't download changes.");
      return data;
    },

    async uploadPdf(libraryId, key, bytes) {
      const { error } = await sb.storage.from("pdfs").upload(`${libraryId}/${key}.pdf`, Buffer.from(bytes), { contentType: "application/pdf", upsert: false });
      if (error && !/exists|duplicate/i.test(error.message || "") && error.statusCode !== "409") fail(error, "Couldn't upload a PDF.");
    },
    async uploadVoice(libraryId, key, bytes) {
      const { error } = await sb.storage.from("voice").upload(`${libraryId}/${key}.webm`, Buffer.from(bytes), { contentType: "audio/webm", upsert: false });
      if (error && !/exists|duplicate/i.test(error.message || "") && error.statusCode !== "409") fail(error, "Couldn't upload a voice note.");
    },
    async downloadVoice(libraryId, key) {
      const { data, error } = await sb.storage.from("voice").download(`${libraryId}/${key}.webm`);
      if (error) return null;
      return new Uint8Array(await data.arrayBuffer());
    },
    async downloadPdf(libraryId, key) {
      const { data, error } = await sb.storage.from("pdfs").download(`${libraryId}/${key}.pdf`);
      if (error) return null;
      return new Uint8Array(await data.arrayBuffer());
    },

    // In-app updates: latest.json describes the newest installer, uploaded in parts by the GitHub build.
    async getRelease() {
      const { data, error } = await sb.storage.from("releases").download("latest.json");
      if (error) { if (/not found|404|400/i.test(String(error.message) + (error.statusCode || ""))) return null; fail(error, "Couldn't check for updates."); }
      return JSON.parse(await data.text());
    },
    async downloadReleasePart(p) {
      const { data, error } = await sb.storage.from("releases").download(p);
      if (error) fail(error, "Couldn't download the update.");
      return Buffer.from(await data.arrayBuffer());
    },

    subscribe(libraryId, onChange) {
      this.unsubscribe(libraryId);
      channels.set(libraryId, sb.channel("docs-" + libraryId)
        .on("postgres_changes", { event: "*", schema: "public", table: "docs", filter: `library_id=eq.${libraryId}` }, () => onChange())
        .subscribe());
    },
    // One library's live updates, or all of them.
    async unsubscribe(libraryId) {
      for (const [id, c] of [...channels]) if (!libraryId || id === libraryId) { channels.delete(id); await sb.removeChannel(c).catch(() => {}); }
    },
  };
}

module.exports = { createSupabaseRemote };
