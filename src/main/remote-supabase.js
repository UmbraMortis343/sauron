// The cloud side of sync, on Supabase: sign-in, a "docs" table holding every
// paper, highlight, glossary term, discussion and meta record, a private
// "pdfs" storage bucket, and live change notifications.
// Row-level security means each account only ever sees its own libraries.
const { createClient } = require("@supabase/supabase-js");

function createSupabaseRemote({ url, key, storage }) {
  const sb = createClient(url, key, {
    auth: { storage, persistSession: true, autoRefreshToken: true, detectSessionInUrl: false, storageKey: "marginalia-auth" },
  });
  let channel = null;

  const fail = (error, fallback) => { const e = new Error((error && error.message) || fallback); e.code = error && (error.code || error.status); throw e; };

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

    // The library this account syncs into. Creates one the first time.
    async ensureLibrary() {
      const { data, error } = await sb.from("libraries").select("id,name").order("created_at", { ascending: true }).limit(1);
      if (error) fail(error, "Couldn't reach your library.");
      if (data.length) return data[0].id;
      const ins = await sb.from("libraries").insert({ name: "My library" }).select("id").single();
      if (ins.error) fail(ins.error, "Couldn't create your library.");
      return ins.data.id;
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
      this.unsubscribe();
      channel = sb.channel("docs-" + libraryId)
        .on("postgres_changes", { event: "*", schema: "public", table: "docs", filter: `library_id=eq.${libraryId}` }, () => onChange())
        .subscribe();
    },
    async unsubscribe() { if (channel) { const c = channel; channel = null; await sb.removeChannel(c).catch(() => {}); } },
  };
}

module.exports = { createSupabaseRemote };
