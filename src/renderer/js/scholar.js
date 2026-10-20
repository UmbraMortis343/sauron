// Connecting your PDFs to the wider literature (OpenAlex, Semantic Scholar,
// Litmaps). No Claude involved: these are plain database lookups.
//
//  identifyPaper(id)        match a PDF to a real paper (DOI → arXiv → title)
//  bibliography(paperId)    the paper's numbered reference list, parsed from its text
//  resolveCitation(…)       which work "[11]" points to
//  findInLitmaps / bibtex   hand papers over to Litmaps
import { toast } from "./dom.js";
import { S, R } from "./state.js";

const api = () => window.marginalia.scholar;

/* ---------- text from a PDF ---------- */
const pageText = (tc) => tc.items.map((i) => i.str + (i.hasEOL ? "\n" : "")).join("");

async function withPdf(paper, fn) {
  if (R.pdf && R.pdfFor === paper.id) return fn(R.pdf);
  const bytes = await S.backend.loadPdf(paper.ref); if (!bytes) return null;
  const pdf = await pdfjsLib.getDocument({ data: new Uint8Array(bytes), isEvalSupported: false }).promise;
  try { return await fn(pdf); } finally { pdf.destroy(); }
}

const textCache = new Map();   // paperId -> [page texts]
// The paper's file changed (e.g. scanned pages were made readable): read it again next time.
export function forgetText(paperId) { textCache.delete(paperId); bibCache.delete(paperId); }
export async function allText(paper) {
  if (textCache.has(paper.id)) return textCache.get(paper.id);
  const texts = await withPdf(paper, async (pdf) => {
    const out = [];
    for (let i = 1; i <= pdf.numPages; i++) out.push(pageText(await (await pdf.getPage(i)).getTextContent()));
    return out;
  });
  if (texts) textCache.set(paper.id, texts);
  return texts || [];
}

/* ---------- identifiers ---------- */
const DOI_RE = /\b(10\.\d{4,9}\/[^\s"<>()[\]{},;]+[^\s"<>()[\]{},;.:])/i;
const ARXIV_RE = /arXiv:\s?(\d{4}\.\d{4,5})(v\d+)?/i;
export const findDoi = (s) => { const m = String(s || "").match(DOI_RE); return m ? m[1].toLowerCase() : null; };
const findArxiv = (s) => { const m = String(s || "").match(ARXIV_RE); return m ? m[1] : null; };

// A PDF with no proper title shows its file name ("2004.00871v2"); use the real one once matched.
const fileNameish = (t) => { const s = String(t || "").trim(); return !s || /^\(?(anonymous|untitled|no title)\)?$/i.test(s) || /^\d{4}\.\d{4,5}(v\d+)?$/i.test(s) || /\.(pdf|docx?)$/i.test(s) || (!/\s/.test(s) && /[\d_]/.test(s)) || s.length < 6; };
const betterTitle = (p, w) => (w && w.title && fileNameish(p.title) && !p.titleSetByYou ? { title: w.title, fileName: p.title } : {});

// Match a library paper to OpenAlex and remember the result on the paper (it syncs).
const identifying = new Map();
export function identifyPaper(id, { force = false } = {}) {
  const p = S.papers.get(id); if (!p || p.sample) return Promise.resolve(null);
  if (p.oa && !force) return Promise.resolve(p.oa);
  if (p.oaMiss && !force && Date.now() - p.oaMiss < 7 * 864e5) return Promise.resolve(null);
  if (identifying.has(id)) return identifying.get(id);
  const job = (async () => {
    let first = "";
    try { first = (await withPdf(p, async (pdf) => pageText(await (await pdf.getPage(1)).getTextContent()))) || ""; } catch {}
    // The paper's own DOI is near the top of page 1 (references come later).
    const doi = p.doi || findDoi(first.slice(0, 4000));
    const arxiv = findArxiv(first.slice(0, 4000)) || ((String(p.fileName || p.title).match(/^(\d{4}\.\d{4,5})(v\d+)?$/) || [])[1]);
    const r = await api().lookup("resolvePaper", { doi, arxiv, title: p.title });
    const cur = S.papers.get(id); if (!cur) return null;
    if (!r.ok) throw new Error(r.message);
    if (r.work) { await S.backend.put("papers", id, { ...cur, ...betterTitle(cur, r.work), oa: { ...r.work, by: r.by, at: Date.now() }, oaMiss: null, oaCandidates: null }); return r.work; }
    await S.backend.put("papers", id, { ...cur, oaMiss: Date.now(), oaCandidates: (r.candidates || []).map((w) => ({ id: w.id, title: w.title, year: w.year, authors: w.authors.slice(0, 2), doi: w.doi })) });
    return null;
  })().finally(() => identifying.delete(id));
  identifying.set(id, job);
  return job;
}

// You picked the right match (or typed a DOI) for a paper.
export async function setPaperMatch(id, { workId, doi }) {
  const cur = S.papers.get(id); if (!cur) return;
  let work = null;
  if (doi) { const r = await api().lookup("resolvePaper", { doi }); if (!r.ok) return toast(r.message, true); work = r.work; if (!work) return toast("OpenAlex doesn't know that DOI.", true); }
  else { const r = await api().lookup("works", { ids: [workId] }); if (!r.ok) return toast(r.message, true); work = r.works[0]; }
  if (!work) return;
  await S.backend.put("papers", id, { ...cur, ...betterTitle(cur, work), oa: { ...work, by: "you", at: Date.now() }, oaMiss: null, oaCandidates: null });
  toast("Matched to “" + work.title + "”.");
}

/* ---------- reference lists ---------- */
const HEAD_RE = /(?:^|\n)\s*(?:\d+\.?\s*)?(references|bibliography|literature cited|works cited|reference list)\s*:?\s*(?:\n|$)/gi;

// Parse the numbered reference list: "[11] A. Author, …" or "11. Author …".
export function parseBibliography(pages) {
  const full = pages.join("\n");
  let start = -1, m; HEAD_RE.lastIndex = 0;
  while ((m = HEAD_RE.exec(full))) start = m.index + m[0].length;   // the last such heading
  const tail = start >= 0 ? full.slice(start) : full.slice(Math.floor(full.length * 0.6));
  const entries = new Map();
  const grab = (re) => {
    const marks = [...tail.matchAll(re)].map((x) => ({ n: +x[1], at: x.index, len: x[0].length }));
    // keep a mostly increasing run starting near 1
    const run = []; let want = 1;
    for (const k of marks) if (k.n === want || (k.n > want && k.n <= want + 3 && run.length)) { run.push(k); want = k.n + 1; }
    for (let i = 0; i < run.length; i++) {
      const raw = tail.slice(run[i].at + run[i].len, i + 1 < run.length ? run[i + 1].at : run[i].at + run[i].len + 700);
      entries.set(run[i].n, raw.replace(/-\n(?=\p{Ll})/gu, "").replace(/\s+/g, " ").trim().slice(0, 700));
    }
    return run.length;
  };
  if (grab(/(?:^|\n)\s*\[(\d{1,3})\]\s*/g) < 3) { entries.clear(); grab(/(?:^|\n)\s*(\d{1,3})\.\s+(?=\p{Lu})/gu); }
  return entries;
}

const bibCache = new Map();
export async function bibliography(paperId) {
  if (bibCache.has(paperId)) return bibCache.get(paperId);
  const p = S.papers.get(paperId); if (!p) return new Map();
  const b = parseBibliography(await allText(p));
  bibCache.set(paperId, b);
  return b;
}

// Author–year citations ("Smith et al., 2020"): find the entry by surname and year.
export async function findAuthorYear(paperId, surname, year) {
  const p = S.papers.get(paperId); if (!p) return null;
  const pages = await allText(p);
  const full = pages.join("\n");
  let start = -1, m; HEAD_RE.lastIndex = 0;
  while ((m = HEAD_RE.exec(full))) start = m.index + m[0].length;
  if (start < 0) return null;
  const lines = full.slice(start).split(/\n/);
  // entries start with a capitalised surname; join wrapped lines
  const entries = []; for (const l of lines) { if (/^\s*\p{Lu}[\p{L}'’-]+,/u.test(l) || !entries.length) entries.push(l); else entries[entries.length - 1] += " " + l; }
  const hit = entries.find((e) => e.trim().toLowerCase().startsWith(surname.toLowerCase()) && e.includes(year));
  return hit ? hit.replace(/\s+/g, " ").trim().slice(0, 700) : null;
}

// Which work a reference-list entry points to.
export async function resolveEntry(paperId, raw) {
  const p = S.papers.get(paperId);
  const r = await api().lookup("resolveReference", { raw, doi: findDoi(raw), refs: (p && p.oa && p.oa.refs) || [] });
  if (!r.ok) throw new Error(r.message);
  return r.work || null;
}

/* ---------- links out ---------- */
export const doiUrl = (w) => (w && w.doi ? "https://doi.org/" + w.doi : null);
export const workUrl = (w) => doiUrl(w) || (w && w.id ? "https://openalex.org/" + w.id : null) || (w && w.url) || null;
// Open a paper's page in the "Get a paper" window: sign in through your university
// there if needed, download the PDF, and it's added to your library.
export function openWork(w, { refId = null } = {}) {
  const u = workUrl(w);
  if (!u) { toast("No link for this one. Try Google.", true); return; }
  const pb = window.marginalia.paperBrowser;
  if (pb) pb.open(u, { work: w && w.title ? { id: w.id, doi: w.doi, title: w.title, year: w.year, authors: w.authors, venue: w.venue, cited: w.cited, topic: w.topic, refs: w.refs, related: w.related } : null, refId });
  else window.marginalia.openLink(u);
}

// A PDF downloaded in the "Get a paper" window.
export async function receiveBrowserPdf(pdf) {
  const pb = window.marginalia.paperBrowser;
  try {
    const { addPdf } = await import("./library.js");
    const before = S.papers.size;
    const w = pdf.work;
    const extra = w ? { title: w.title, oa: { ...w, by: "browser", at: Date.now() } } : {};
    const id = await addPdf(new Uint8Array(pdf.bytes), w ? w.title : pdf.name, { ...extra, source: "browser", sourceUrl: pdf.url }, { open: false });
    if (!id) throw new Error("it couldn't be read as a PDF");
    const p = S.papers.get(id) || {};
    const dup = S.papers.size === before;
    if (!dup) {
      toast("Added “" + (p.title || pdf.name).slice(0, 70) + "” to your library.");
      if (pdf.refId && S.refs.has(pdf.refId)) S.backend.put("refs", pdf.refId, { ...S.refs.get(pdf.refId), status: "done", addedPaper: true }).catch(() => {});
      if (!p.oa) identifyPaper(id).catch(() => {});
    }
    pb.added({ ok: true, dup, title: p.title || pdf.name });
  } catch (e) { pb.added({ ok: false, message: e.message }); }
}

// Litmaps has no links that start a search, so copy what to paste and open it.
export async function findInLitmaps(w, raw) {
  const q = w ? [w.title, w.doi].filter(Boolean).join("  ") : String(raw || "").slice(0, 300);
  try { await navigator.clipboard.writeText(q); } catch {}
  window.marginalia.openLink("https://app.litmaps.com/");
  toast(w && w.doi ? "Copied the title and DOI. Paste it into Litmaps' search." : "Copied. Paste it into Litmaps' search.");
}

// BibTeX for Litmaps' Import (also works in Zotero, Mendeley…).
export function bibtex(list) {
  const esc = (s) => String(s || "").replace(/[{}\\]/g, "").replace(/\s+/g, " ").trim();
  const seen = new Set();
  return list.filter(Boolean).map((w, i) => {
    const first = (w.authors && w.authors[0] || "anon").split(/\s+/).pop().replace(/[^\p{L}]/gu, "").toLowerCase() || "anon";
    let key = first + (w.year || "") + (w.title || "").split(/\s+/).find((t) => t.length > 3)?.replace(/[^\p{L}]/gu, "").toLowerCase();
    while (seen.has(key)) key += "x"; seen.add(key);
    const f = [["title", esc(w.title)], ["author", (w.authors || []).map(esc).join(" and ")], ["year", w.year], ["journal", esc(w.venue)], ["doi", w.doi], ["url", w.doi ? null : workUrl(w)]].filter(([, v]) => v);
    return "@article{" + (key || "ref" + i) + ",\n" + f.map(([k, v]) => "  " + k + " = {" + v + "}").join(",\n") + "\n}";
  }).join("\n\n") + "\n";
}

export async function exportForLitmaps(list, name = "for-litmaps") {
  const works = list.filter((w) => w && w.title);
  if (!works.length) return toast("None of these are matched to a known paper yet.", true);
  const where = await window.marginalia.saveFile({ name: name + ".bib", data: bibtex(works), filters: [{ name: "BibTeX", extensions: ["bib"] }] }).catch(() => null);
  if (where) toast("Saved " + works.length + " paper" + (works.length > 1 ? "s" : "") + ". In Litmaps, choose Import and drop in the .bib file.");
}

export const shortAuthors = (a) => !a || !a.length ? "" : a.length === 1 ? a[0] : a.length === 2 ? a[0] + " & " + a[1] : a[0].split(/\s+/).pop() + " et al.";
export const workLine = (w) => [shortAuthors(w.authors), w.year, w.venue].filter(Boolean).join(" · ");

/* ---------- adding a suggested or saved paper to the library ---------- */
// Is this work already in the library?
export const inLibrary = (w) => !!w && [...S.papers.values()].some((p) => p.oa && ((w.id && p.oa.id === w.id) || (w.doi && p.oa.doi === w.doi)));

// Find a free copy online (open access, arXiv, Semantic Scholar) and add it,
// already matched to the paper so it shows up on the map straight away.
const adding = new Set();
export async function addWorkToLibrary(w, { onDone } = {}) {
  if (!w || !w.title) return;
  const key = w.id || w.doi || w.title;
  if (adding.has(key)) return;
  if (inLibrary(w)) { toast("“" + w.title + "” is already in your library."); return; }
  adding.add(key); onDone && onDone("busy");
  toast("Looking for a free copy of “" + w.title.slice(0, 60) + "”…");
  try {
    const r = await api().lookup("findPdf", { work: w });
    if (!r.ok) throw new Error(r.message);
    if (!r.found) {
      toast((r.reason === "none" ? "No free copy of this one online." : "Found a copy, but it's behind a login.") + " Use Open: sign in through your university there and download the PDF. It goes straight into your library.", true);
      onDone && onDone("missing"); return;
    }
    const { addPdf } = await import("./library.js");
    const id = await addPdf(r.bytes, w.title, { title: w.title, oa: { ...w, by: "suggestion", at: Date.now() }, source: r.source, sourceUrl: r.url }, { open: false });
    if (id) { toast("Added “" + w.title.slice(0, 60) + "” to your library (from " + r.source + ")."); onDone && onDone("added", id); }
  } catch (e) { toast("Couldn't add it: " + e.message, true); onDone && onDone("error"); }
  finally { adding.delete(key); }
}
