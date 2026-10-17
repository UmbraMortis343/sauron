// Paper suggestions, in three flavours:
//   close    – the citation neighbourhood: papers several of yours cite, or that cite several of yours
//   related  – similar in content (Semantic Scholar), which also finds new papers nothing cites yet
//   afield   – from other fields: papers outside your library's usual fields that cite or relate to yours
// Each suggestion carries a plain-language reason ("why").
import { S } from "./state.js";

const api = () => window.marginalia.scholar;
const call = async (op, args) => { const r = await api().lookup(op, args); if (!r.ok) throw new Error(r.message); return r; };
const keyOf = (w) => (w.id ? "id:" + w.id : w.doi ? "doi:" + w.doi : "t:" + String(w.title || "").toLowerCase().replace(/\W+/g, " ").trim());
const short = (t) => { const s = String(t || ""); return "‘" + (s.length > 48 ? s.slice(0, 46).trim() + "…" : s) + "’"; };

export function libraryWorks() { return [...S.papers.values()].filter((p) => p.oa && p.oa.id).map((p) => ({ paper: p, work: p.oa })); }
export function dismissed() { return new Set(((S.meta.get("recs") || {}).dismissed) || []); }
export async function dismiss(w) {
  const cur = S.meta.get("recs") || {};
  const list = [...new Set([...(cur.dismissed || []), keyOf(w)])].slice(-2000);
  await S.backend.put("meta", "recs", { ...cur, dismissed: list });
}

// The fields your library mostly lives in (cover ~75% of matched papers).
export function homeFields(lib) {
  const count = new Map();
  for (const { work } of lib) { const f = work.topic && work.topic.field; if (f) count.set(f, (count.get(f) || 0) + 1); }
  const sorted = [...count.entries()].sort((a, b) => b[1] - a[1]);
  const total = sorted.reduce((s, [, n]) => s + n, 0), out = new Set(); let acc = 0;
  for (const [f, n] of sorted) { if (acc / Math.max(1, total) >= 0.75) break; out.add(f); acc += n; }
  return out;
}
const firstWord = (s) => String(s || "").toLowerCase().split(/[\s,]+/)[0];

export async function computeSuggestions(onProgress = () => {}) {
  const lib = libraryWorks();
  if (!lib.length) return { close: [], related: [], afield: [], notes: ["Match at least one paper to a known paper first."] };
  const inLib = new Set(lib.flatMap(({ work }) => [keyOf(work), work.doi ? "doi:" + work.doi : null]).filter(Boolean));
  const gone = dismissed();
  const skip = (w) => !w || !w.title || inLib.has(keyOf(w)) || (w.doi && inLib.has("doi:" + w.doi)) || gone.has(keyOf(w));
  const home = homeFields(lib);
  const homeWords = new Set([...home].map(firstWord));
  const titleOf = new Map(lib.map(({ work }) => [work.id, work.title]));
  const notes = [];
  const pool = new Map();   // key -> { work, close:{refBy:Set, cites:Set}, related:{by:Set, s2:bool} }
  const entry = (w) => { const k = keyOf(w); if (!pool.has(k)) pool.set(k, { work: w, refBy: new Set(), cites: new Set(), relBy: new Set(), s2: false }); const e = pool.get(k); if (!e.work.topic && w.topic) e.work = w; return e; };

  // 1. what your papers cite (counted across papers)
  onProgress("Reading your papers' reference lists…");
  const refCount = new Map();
  for (const { work } of lib) for (const id of work.refs || []) { if (!refCount.has(id)) refCount.set(id, new Set()); refCount.get(id).add(work.id); }
  const minShared = lib.length >= 3 ? 2 : 1;
  const topRefs = [...refCount.entries()].filter(([, by]) => by.size >= minShared).sort((a, b) => b[1].size - a[1].size).slice(0, 60).map(([id]) => id);
  if (topRefs.length) {
    const { works } = await call("works", { ids: topRefs });
    for (const w of works) if (!skip(w)) { const e = entry(w); for (const by of refCount.get(w.id) || []) e.refBy.add(by); }
  }

  // 2. who cites your papers
  const seeds = lib.slice().sort((a, b) => (b.work.cited || 0) - (a.work.cited || 0)).slice(0, 15);
  let i = 0;
  for (const { work } of seeds) {
    onProgress("Finding papers that cite yours (" + (++i) + "/" + seeds.length + ")…");
    try { const { works } = await call("citing", { id: work.id, n: 25 }); for (const w of works) if (!skip(w)) entry(w).cites.add(work.id); }
    catch (e) { notes.push(e.message); break; }
  }

  // 3. related in content: Semantic Scholar, else OpenAlex's related works
  onProgress("Asking Semantic Scholar for related papers…");
  const s2 = [];
  try {
    const { papers } = await call("recommend", { seeds: lib.map(({ work }) => work.doi).filter(Boolean), n: 30 });
    s2.push(...papers);
  } catch (e) { notes.push(e.message + " Using OpenAlex's related papers instead."); }
  if (!s2.length) {
    const relCount = new Map();
    for (const { work } of lib) for (const id of (work.related || []).slice(0, 12)) { if (!relCount.has(id)) relCount.set(id, new Set()); relCount.get(id).add(work.id); }
    const ids = [...relCount.entries()].sort((a, b) => b[1].size - a[1].size).slice(0, 40).map(([id]) => id);
    if (ids.length) { const { works } = await call("works", { ids }); for (const w of works) if (!skip(w)) { const e = entry(w); for (const by of relCount.get(w.id) || []) e.relBy.add(by); } }
  }
  for (const p of s2) {
    const w = { id: null, doi: p.doi, title: p.title, year: p.year, authors: p.authors, venue: p.venue, cited: p.cited, topic: null, s2Fields: p.fields, url: p.url };
    if (skip(w)) continue;
    // fold into an OpenAlex entry with the same DOI if we have one
    const same = w.doi && [...pool.values()].find((e) => e.work.doi === w.doi);
    (same || entry(w)).s2 = true;
  }

  // 4. sort into the three groups with reasons
  const fieldOf = (w) => (w.topic && w.topic.field) || (w.s2Fields && w.s2Fields[0]) || null;
  const isAfield = (w) => {
    if (w.topic && w.topic.field) return home.size > 0 && !home.has(w.topic.field);
    if (w.s2Fields && w.s2Fields.length) return homeWords.size > 0 && !w.s2Fields.some((f) => homeWords.has(firstWord(f)));
    return false;
  };
  const names = (set) => [...set].map((id) => short(titleOf.get(id))).slice(0, 2).join(" and ") + (set.size > 2 ? " and " + (set.size - 2) + " more" : "");
  const close = [], related = [], afield = [];
  for (const e of pool.values()) {
    const w = e.work, f = fieldOf(w);
    const strength = e.refBy.size * 2 + e.cites.size * 2 + e.relBy.size + (e.s2 ? 1.5 : 0) + Math.log10(1 + (w.cited || 0)) * 0.5;
    const via = [...new Set([...e.refBy, ...e.cites, ...e.relBy])];
    const base = { work: w, via, score: strength, field: f };
    if (isAfield(w) && (e.cites.size || e.relBy.size || e.s2 || e.refBy.size)) {
      const how = e.cites.size ? "cites " + names(e.cites) : e.refBy.size ? "cited by your " + names(e.refBy) : e.relBy.size ? "related to " + names(e.relBy) : "similar to your papers";
      afield.push({ ...base, kind: "afield", why: "From " + (f || "another field") + ": " + how });
    } else if (e.refBy.size || e.cites.size) {
      const parts = [];
      if (e.refBy.size) parts.push(e.refBy.size >= 2 ? "Cited by " + e.refBy.size + " of your papers" : "Cited by your " + names(e.refBy));
      if (e.cites.size) parts.push(e.cites.size >= 2 ? "Cites " + e.cites.size + " of your papers" : "Cites " + names(e.cites));
      close.push({ ...base, kind: "close", why: parts.join("; ") });
    } else if (e.s2 || e.relBy.size) {
      related.push({ ...base, kind: "related", why: e.relBy.size ? "Related to " + names(e.relBy) : "Similar in content to your papers (Semantic Scholar)" });
    }
  }
  const byScore = (a, b) => b.score - a.score;
  return { close: close.sort(byScore).slice(0, 30), related: related.sort(byScore).slice(0, 30), afield: afield.sort(byScore).slice(0, 30), home: [...home], notes };
}
