// Storage backends. The rest of the app only talks to this interface:
//
//   init()                      load everything
//   subscribe(collection, cb)   cb(list) now and after every change
//   put(collection, id, doc)    create or replace
//   del(collection, id)
//   storePdf(bytes, hash) -> ref
//   loadPdf(ref) -> Uint8Array | null
//   deletePdf(ref)
//
// LocalBackend keeps the library in a folder on this computer through the
// main process. A shared backend (Supabase, Firebase…) can implement the same
// interface later and the UI won't need to change.

export const COLLECTIONS = ["papers", "annotations", "glossary", "threads", "meta", "refs", "links"];

export function LocalBackend(api) {
  const mem = Object.fromEntries(COLLECTIONS.map((c) => [c, new Map()]));
  const subs = {};
  const emit = (c) => (subs[c] || []).forEach((cb) => cb([...mem[c].values()]));
  return {
    kind: "local",
    async init() {
      const all = await api.load();
      for (const c of COLLECTIONS) for (const d of all[c] || []) mem[c].set(d.id, d);
    },
    subscribe(c, cb) { (subs[c] ||= []).push(cb); cb([...mem[c].values()]); },
    get(c, id) { return mem[c].get(id); },
    async put(c, id, data) { const doc = { ...data, id }; mem[c].set(id, doc); emit(c); await api.put(c, id, doc); },
    async del(c, id) { mem[c].delete(id); emit(c); await api.del(c, id); },
    async storePdf(bytes, hash) { const key = "pdf-" + hash; await api.savePdf(key, bytes); return key; },
    async loadPdf(ref) { return api.loadPdf(ref); },
    async deletePdf(ref) { await api.deletePdf(ref); },
    // Changes downloaded from your other computer (already saved to disk by the main process).
    applyRemote(changes) {
      const touched = new Set();
      for (const ch of changes) {
        if (!mem[ch.collection]) continue;
        if (ch.doc) mem[ch.collection].set(ch.id, ch.doc); else mem[ch.collection].delete(ch.id);
        touched.add(ch.collection);
      }
      touched.forEach(emit);
    },
  };
}
