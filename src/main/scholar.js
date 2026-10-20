// Looking papers up in public scholarly databases. No Claude involved.
//
//  • OpenAlex (openalex.org): who cites whom, topics and fields. Used to match
//    your PDFs to real papers, resolve references, link papers on the map and
//    find "close" and "further afield" suggestions. Works without a key on a
//    small daily allowance; a free key (Settings → Paper lookups) gives 10× more.
//  • Semantic Scholar (semanticscholar.org): "related" suggestions based on
//    what papers are about, which also catches new papers nothing cites yet.
//
// Answers are cached on this computer for a week so the same lookups don't
// spend the allowance twice.
const { app } = require("electron");
const fs = require("node:fs");
const path = require("node:path");

const OA = process.env.MARGINALIA_TEST_OPENALEX || "https://api.openalex.org";
const S2 = process.env.MARGINALIA_TEST_S2 || "https://api.semanticscholar.org";
const WEEK = 7 * 24 * 3600 * 1000;
const SELECT = "id,doi,display_name,publication_year,authorships,primary_location,cited_by_count,primary_topic,referenced_works,related_works";

/* ---------- cache ---------- */
let cache = null, cacheTimer = null;
const cacheFile = () => path.join(app.getPath("userData"), "scholar-cache.json");
function loadCache() {
  if (cache) return cache;
  try { cache = JSON.parse(fs.readFileSync(cacheFile(), "utf8")); } catch { cache = {}; }
  const now = Date.now(); for (const k of Object.keys(cache)) if (now - cache[k].at > WEEK) delete cache[k];
  return cache;
}
function saveCache() {
  clearTimeout(cacheTimer);
  cacheTimer = setTimeout(() => { try { fs.writeFileSync(cacheFile(), JSON.stringify(cache)); } catch {} }, 1000);
}

/* ---------- HTTP ---------- */
class LookupError extends Error {}
async function getJson(url, { method = "GET", body, headers = {}, cacheKey, retries = 1 } = {}) {
  const key = cacheKey || (method === "GET" ? url : null);
  const c = loadCache();
  if (key && c[key]) return c[key].v;
  let res;
  for (let attempt = 0; ; attempt++) {
    try { res = await fetch(url, { method, body, headers: { "User-Agent": "Marginalia/" + app.getVersion(), ...(body ? { "Content-Type": "application/json" } : {}), ...headers }, signal: AbortSignal.timeout(20000) }); }
    catch { throw new LookupError("Couldn't reach " + new URL(url).hostname + ". Check your internet connection."); }
    if (res.status === 429 && attempt < retries) { await new Promise((r) => setTimeout(r, 1500 * (attempt + 1))); continue; }
    break;
  }
  if (res.status === 404) { if (key) { c[key] = { at: Date.now(), v: null }; saveCache(); } return null; }
  if (res.status === 429) throw new LookupError(new URL(url).hostname.includes("semanticscholar") ? "Semantic Scholar is busy right now. Try again in a minute." : "OpenAlex's free daily allowance is used up. It resets at midnight UTC (around midday in NZ), or add a free OpenAlex key in Settings → Paper lookups.");
  if (!res.ok) throw new LookupError("Lookup failed (" + res.status + ").");
  const v = await res.json();
  if (key) { c[key] = { at: Date.now(), v }; saveCache(); }
  return v;
}

/* ---------- OpenAlex ---------- */
let oaKey = null;
const oaUrl = (p, params = {}) => {
  const u = new URL(OA + p);
  for (const [k, v] of Object.entries(params)) if (v != null) u.searchParams.set(k, v);
  if (oaKey) u.searchParams.set("api_key", oaKey);
  return u.toString();
};
const shortId = (id) => (id ? String(id).replace(/^https?:\/\/openalex\.org\//i, "") : null);
const cleanDoi = (d) => (d ? String(d).replace(/^https?:\/\/(dx\.)?doi\.org\//i, "").replace(/^doi:/i, "").trim().toLowerCase() : null);

// The parts of an OpenAlex work the app uses.
function slim(w) {
  if (!w) return null;
  const t = w.primary_topic || {};
  return {
    id: shortId(w.id), doi: cleanDoi(w.doi), title: w.display_name || w.title || "Untitled", year: w.publication_year || null,
    authors: (w.authorships || []).slice(0, 6).map((a) => a.author && a.author.display_name).filter(Boolean),
    venue: (w.primary_location && w.primary_location.source && w.primary_location.source.display_name) || null,
    cited: w.cited_by_count || 0,
    topic: t.display_name ? { name: t.display_name, subfield: t.subfield && t.subfield.display_name, field: t.field && t.field.display_name, domain: t.domain && t.domain.display_name } : null,
    refs: (w.referenced_works || []).map(shortId), related: (w.related_works || []).map(shortId),
  };
}

async function workByDoi(doi) {
  const d = cleanDoi(doi); if (!d) return null;
  return slim(await getJson(oaUrl("/works/doi:" + d, { select: SELECT })));
}

const words = (s) => String(s || "").toLowerCase().normalize("NFKD").replace(/[^\p{L}\p{N}\s]/gu, " ").split(/\s+/).filter((w) => w.length > 2);
// How much of `title` appears in `text` (0..1).
function overlap(title, text) {
  const t = [...new Set(words(title))]; if (!t.length) return 0;
  const set = new Set(words(text));
  return t.filter((w) => set.has(w)).length / t.length;
}

async function searchWorks(query, n = 5) {
  const q = String(query || "").replace(/[^\p{L}\p{N}\s\-:]/gu, " ").replace(/\s+/g, " ").trim().slice(0, 250);
  if (q.length < 8) return [];
  const r = await getJson(oaUrl("/works", { search: q, per_page: n, select: SELECT }));
  return ((r && r.results) || []).map(slim);
}

// Match one of your PDFs to a paper: by DOI, then arXiv id, then title.
async function resolvePaper({ doi, arxiv, title }) {
  if (doi) { const w = await workByDoi(doi); if (w) return { work: w, by: "doi" }; }
  if (arxiv) { const w = await workByDoi("10.48550/arxiv." + arxiv.replace(/v\d+$/i, "")); if (w) return { work: w, by: "arxiv" }; }
  if (title) {
    const hits = await searchWorks(title, 5);
    const scored = hits.map((w) => ({ w, s: Math.min(overlap(w.title, title), overlap(title, w.title)) }));
    const best = scored.sort((a, b) => b.s - a.s)[0];
    if (best && best.s >= 0.8) return { work: best.w, by: "title" };
    // only offer near misses, not every paper that shares a word or two
    return { work: null, candidates: scored.filter((x) => x.s >= 0.45).slice(0, 5).map((x) => x.w) };
  }
  return { work: null, candidates: [] };
}

// Several works by OpenAlex id, up to 50 per request.
async function works(ids) {
  const out = [];
  const list = [...new Set((ids || []).map(shortId).filter(Boolean))];
  for (let i = 0; i < list.length; i += 50) {
    const chunk = list.slice(i, i + 50).sort();
    const r = await getJson(oaUrl("/works", { filter: "openalex:" + chunk.join("|"), per_page: 50, select: SELECT }));
    out.push(...((r && r.results) || []).map(slim));
  }
  return out;
}

// Papers that cite `id`, most cited first.
async function citing(id, n = 50) {
  const r = await getJson(oaUrl("/works", { filter: "cites:" + shortId(id), per_page: n, sort: "cited_by_count:desc", select: SELECT }));
  return ((r && r.results) || []).map(slim);
}

// Resolve one entry of a paper's reference list: DOI, then the paper's own
// referenced works (best title match), then a search.
async function resolveReference({ raw, doi, refs }) {
  if (doi) { const w = await workByDoi(doi); if (w) return { work: w, by: "doi" }; }
  if (refs && refs.length) {
    const ws = await works(refs);
    const best = ws.map((w) => ({ w, s: overlap(w.title, raw) })).sort((a, b) => b.s - a.s)[0];
    if (best && best.s >= 0.75) return { work: best.w, by: "references" };
  }
  const hits = await searchWorks(raw, 5);
  const best = hits.map((w) => ({ w, s: overlap(w.title, raw) })).sort((a, b) => b.s - a.s)[0];
  if (best && best.s >= 0.75) return { work: best.w, by: "search" };
  return { work: null };
}

/* ---------- Semantic Scholar ---------- */
// Suggestions from what papers are about. `seeds` are DOIs (or arXiv ids as "ARXIV:…").
async function s2Recommend(seeds, n = 30) {
  const ids = [...new Set((seeds || []).filter(Boolean))].slice(0, 30).map((s) => (/^ARXIV:/i.test(s) ? s : "DOI:" + cleanDoi(s)));
  if (!ids.length) return [];
  const body = JSON.stringify({ positivePaperIds: ids, negativePaperIds: [] });
  const r = await getJson(S2 + "/recommendations/v1/papers?fields=title,year,authors,venue,externalIds,fieldsOfStudy,url,citationCount&limit=" + n,
    { method: "POST", body, cacheKey: "s2:" + ids.slice().sort().join(","), retries: 2 });
  return ((r && r.recommendedPapers) || []).map((p) => ({
    s2: p.paperId, title: p.title, year: p.year || null, authors: (p.authors || []).slice(0, 6).map((a) => a.name),
    venue: p.venue || null, doi: cleanDoi(p.externalIds && p.externalIds.DOI), arxiv: p.externalIds && p.externalIds.ArXiv,
    fields: p.fieldsOfStudy || [], url: p.url, cited: p.citationCount || 0,
  }));
}

/* ---------- getting a free PDF of a paper ---------- */
// Where a free copy might be: OpenAlex's open-access locations (it includes
// Unpaywall's data), arXiv, then Semantic Scholar's open-access PDF.
async function pdfCandidates(w) {
  const urls = [];
  const add = (u, source) => { if (u && /^https?:\/\//i.test(u) && !urls.some((x) => x.url === u)) urls.push({ url: u, source }); };
  const arxivPdf = (id) => id && add("https://arxiv.org/pdf/" + String(id).replace(/^arxiv:/i, "").replace(/v\d+$/, ""), "arXiv");
  arxivPdf(w.arxiv);
  try {
    const sel = "id,doi,open_access,best_oa_location,locations";
    const ow = w.id && /^W\d+$/i.test(w.id) ? await getJson(oaUrl("/works/" + w.id, { select: sel }))
      : w.doi ? await getJson(oaUrl("/works/https://doi.org/" + cleanDoi(w.doi), { select: sel })) : null;
    if (ow) {
      const locs = [ow.best_oa_location, ...(ow.locations || [])].filter(Boolean);
      for (const l of locs) if (l.pdf_url) add(l.pdf_url, (l.source && l.source.display_name) || "open access");
      for (const l of locs) { const m = String(l.landing_page_url || "").match(/arxiv\.org\/abs\/([\w./-]+)/i); if (m) arxivPdf(m[1]); }
      if (ow.open_access && ow.open_access.oa_url && /\.pdf($|\?)/i.test(ow.open_access.oa_url)) add(ow.open_access.oa_url, "open access");
    }
  } catch {}
  try {
    const key = w.s2 ? w.s2 : w.doi ? "DOI:" + cleanDoi(w.doi) : null;
    if (key) {
      const sp = await getJson(S2 + "/graph/v1/paper/" + encodeURIComponent(key) + "?fields=openAccessPdf,externalIds");
      if (sp) { if (sp.openAccessPdf && sp.openAccessPdf.url) add(sp.openAccessPdf.url, "Semantic Scholar"); if (sp.externalIds && sp.externalIds.ArXiv) arxivPdf(sp.externalIds.ArXiv); }
    }
  } catch {}
  return urls;
}

// Try each place in turn; keep the first answer that really is a PDF.
async function findPdf(w) {
  const cands = await pdfCandidates(w || {});
  if (!cands.length) return { found: false, reason: "none" };
  let tried = 0;
  for (const c of cands.slice(0, 6)) {
    tried++;
    try {
      const res = await fetch(c.url, { redirect: "follow", headers: { "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) Marginalia/" + app.getVersion(), Accept: "application/pdf,*/*;q=0.5" }, signal: AbortSignal.timeout(45000) });
      if (!res.ok) continue;
      const len = +res.headers.get("content-length") || 0; if (len > 120 * 1024 * 1024) continue;
      const bytes = new Uint8Array(await res.arrayBuffer());
      if (bytes.length < 1024 || bytes.length > 120 * 1024 * 1024) continue;
      if (String.fromCharCode(...bytes.slice(0, 5)) !== "%PDF-") continue;   // a landing page or a login wall, not the paper
      return { found: true, bytes, url: c.url, source: c.source };
    } catch {}
  }
  return { found: false, reason: "blocked", tried };
}

/* ---------- entry point for the page ---------- */
async function handle(op, args, settings) {
  const cfg = settings.read().scholar || {};
  if (cfg.enabled === false) return { ok: false, off: true, message: "Paper lookups are turned off in Settings → Paper lookups." };
  oaKey = cfg.openalexKey || null;
  try {
    switch (op) {
      case "resolvePaper": return { ok: true, ...(await resolvePaper(args)) };
      case "resolveReference": return { ok: true, ...(await resolveReference(args)) };
      case "works": return { ok: true, works: await works(args.ids) };
      case "citing": return { ok: true, works: await citing(args.id, args.n) };
      case "search": return { ok: true, works: await searchWorks(args.query, args.n || 5) };
      case "recommend": return { ok: true, papers: await s2Recommend(args.seeds, args.n) };
      case "findPdf": return { ok: true, ...(await findPdf(args.work)) };
      default: return { ok: false, message: "Unknown lookup." };
    }
  } catch (e) {
    return { ok: false, message: e instanceof LookupError ? e.message : "Lookup failed: " + e.message };
  }
}

module.exports = { handle };
