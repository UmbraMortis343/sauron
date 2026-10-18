// Search the whole library: paper titles, the text inside papers, highlights
// and notes, the glossary, discussions, saved references and map link reasons.
// The index lives in library.db (see src/main/store.js). Ctrl+K opens the box.
import { $, $$, el } from "./dom.js";
import { S, R, KIND } from "./state.js";

const GROUPS = [
  { kind: "paper", label: "Papers" },
  { kind: "page", label: "Inside papers" },
  { kind: "note", label: "Highlights and notes" },
  { kind: "term", label: "Glossary" },
  { kind: "thread", label: "Discussions" },
  { kind: "ref", label: "Saved references" },
  { kind: "link", label: "Map links" },
];
const Q = { text: "", results: [], sel: 0, scope: "all", timer: null, seq: 0, indexed: null };
// Redrawing results under a resting pointer fires a "mousemove" with no movement;
// only real moves (movementX/Y) pick a result, so arrow keys aren't overridden.

/* ---------- the box ---------- */
let panel = null;
export const searchOpen = () => panel && !panel.hidden;
export function openSearch(prefill) {
  const input = $("#searchInput");
  input.focus(); input.select();
  if (prefill != null) { input.value = prefill; run(prefill); }
  else if (input.value.trim()) show();
}
export function closeSearch() { if (panel) panel.hidden = true; }

function show() { if (panel) { panel.hidden = false; position(); } }
function position() {
  const r = $("#searchInput").getBoundingClientRect();
  panel.style.top = r.bottom + 6 + "px";
  const w = Math.min(620, innerWidth - 24);
  panel.style.width = w + "px";
  panel.style.left = Math.max(12, Math.min(innerWidth - w - 12, r.left + r.width / 2 - w / 2)) + "px";
}

// Turn the index's \u0001…\u0002 markers into <mark>s, safely.
function snippet(text) {
  const out = el("span", { class: "snip" });
  const parts = String(text || "").split(/(\u0001[^\u0002]*\u0002)/);
  for (const p of parts) { if (p.startsWith("\u0001")) out.append(el("mark", { text: p.slice(1, -1) })); else if (p) out.append(p); }
  return out;
}

async function run(text) {
  Q.text = text; const seq = ++Q.seq;
  if (!text.trim()) { Q.results = []; render(); return; }
  const kinds = Q.scope === "paper" ? ["page", "note", "thread", "ref"] : null;
  let rows = [];
  try { rows = await window.marginalia.search(text, { limit: 80, kinds }); } catch {}
  if (seq !== Q.seq) return;
  if (Q.scope === "paper" && S.cur) rows = rows.filter((r) => r.paper === S.cur || r.ref === S.cur);
  // drop results whose record has gone (deleted since indexing)
  rows = rows.filter((r) => r.kind === "page" ? S.papers.has(r.paper) : r.kind === "paper" ? S.papers.has(r.ref) : r.kind === "note" ? S.anns.has(r.ref) : r.kind === "term" ? S.gloss.has(r.ref) : r.kind === "thread" ? S.threads.has(r.ref) : r.kind === "ref" ? S.refs.has(r.ref) : r.kind === "link" ? S.links.has(r.ref) : true);
  Q.results = rows; Q.sel = 0;
  if (Q.indexed == null) refreshIndexed();
  render(); show();
}
async function refreshIndexed() { try { Q.indexed = new Set(await window.marginalia.textIndexed()); } catch { Q.indexed = new Set(); } if (searchOpen()) render(); }

function titleFor(r) {
  const paper = (id) => (S.papers.get(id) || {}).title || "Removed paper";
  switch (r.kind) {
    case "paper": return paper(r.ref);
    case "page": return paper(r.paper) + " · p. " + r.page;
    case "note": { const a = S.anns.get(r.ref); return a ? KIND[a.type] + " · " + paper(a.paperId) + " p. " + a.page : "Highlight"; }
    case "term": return (S.gloss.get(r.ref) || {}).term || "Term";
    case "thread": { const t = S.threads.get(r.ref); return "Discussion · " + (t ? paper(t.paperId) : ""); }
    case "ref": { const x = S.refs.get(r.ref); return x && x.work ? x.work.title : (x && x.label) || "Reference"; }
    case "link": { const l = S.links.get(r.ref); return l ? paper(l.a).slice(0, 40) + " ↔ " + paper(l.b).slice(0, 40) : "Link"; }
  }
  return r.title || "";
}

function render() {
  if (!panel) return;
  const nodes = [];
  const head = el("div", { class: "search-head" },
    el("div", { class: "chips" },
      el("button", { class: "chip", "aria-pressed": String(Q.scope === "all"), onclick: () => { Q.scope = "all"; run(Q.text); } }, "Whole library"),
      S.cur ? el("button", { class: "chip", "aria-pressed": String(Q.scope === "paper"), onclick: () => { Q.scope = "paper"; run(Q.text); } }, "This paper") : null),
    el("span", { class: "hint", text: Q.results.length ? Q.results.length + (Q.results.length === 80 ? "+" : "") + " found" : "" }));
  nodes.push(head);
  if (!Q.text.trim()) nodes.push(el("p", { class: "hint pad", text: "Search titles, the text of your papers, highlights, notes, the glossary and discussions. Words match as you type; put a phrase in \"quotes\"." }));
  else if (!Q.results.length) nodes.push(el("p", { class: "hint pad", text: "Nothing matches “" + Q.text + "”." }));
  let i = 0; const flat = [];
  for (const g of GROUPS) {
    const rows = Q.results.filter((r) => r.kind === g.kind);
    if (!rows.length) continue;
    nodes.push(el("div", { class: "search-group", text: g.label }));
    for (const r of rows.slice(0, g.kind === "page" ? 30 : 12)) {
      const idx = i++; flat.push(r);
      const snip = (r.snip && r.snip.includes("\u0001")) ? r.snip : (r.tsnip && r.tsnip.includes("\u0001")) ? r.tsnip : r.snip || r.tsnip;
      nodes.push(el("button", { class: "search-hit" + (idx === Q.sel ? " sel" : ""), dataset: { i: idx }, onclick: () => choose(r), onmousemove: (e) => { if (!e.movementX && !e.movementY) return; if (Q.sel !== idx) { Q.sel = idx; $$(".search-hit", panel).forEach((b) => b.classList.toggle("sel", +b.dataset.i === idx)); } } },
        el("span", { class: "hit-title", text: titleFor(r) }),
        r.kind !== "paper" || (snip && snip.includes("\u0001")) ? snippet(snip) : null));
    }
  }
  Q.flat = flat;
  const missing = Q.indexed ? [...S.papers.keys()].filter((id) => !Q.indexed.has(id)).length : 0;
  if (missing && Q.text.trim()) nodes.push(el("p", { class: "hint pad", text: missing + " paper" + (missing > 1 ? "s aren't" : " isn't") + " searchable inside yet. That happens in the background, and papers from your other computer need opening once." }));
  nodes.push(el("div", { class: "search-foot hint" }, "↑ ↓ to move · Enter to open · Esc to close"));
  panel.replaceChildren(...nodes);
  const sel = $(".search-hit.sel", panel); if (sel) sel.scrollIntoView({ block: "nearest" });
}

/* ---------- opening a result ---------- */
async function choose(r) {
  closeSearch();
  const words = Q.text.match(/"[^"]+"|\S+/g) || [];
  const { openPaper, gotoAnn } = await import("./reader.js");
  const { setTab, setPane } = await import("./views.js");
  switch (r.kind) {
    case "paper": if (S.view === "map") (await import("./map.js")).toggleMap(false); return openPaper(r.ref);
    case "page": if (S.view === "map") (await import("./map.js")).toggleMap(false); return gotoPage(r.paper, r.page, words);
    case "note": if (S.view === "map") (await import("./map.js")).toggleMap(false); return gotoAnn(r.ref);
    case "term": { const { openPanel } = await import("./glossary.js"); setTab("glossary"); return openPanel(r.ref, null, { locked: true }); }
    case "thread": { const t = S.threads.get(r.ref); if (!t) return; const { openThread } = await import("./discuss.js"); if (S.cur !== t.paperId && S.papers.has(t.paperId)) await openPaper(t.paperId); setPane("inspect"); return openThread(t.annId ? { annId: t.annId } : { paperId: t.paperId }); }
    case "ref": { const { showRefInList } = await import("./refs.js"); return showRefInList(r.ref); }
    case "link": { const m = await import("./map.js"); m.toggleMap(true); return m.selectLink && m.selectLink(r.ref); }
  }
}

// Open a paper at a page and mark the search words on it.
export async function gotoPage(paperId, page, words) {
  const { openPaper } = await import("./reader.js");
  if (R.paperId !== paperId) await openPaper(paperId);
  const { setPane } = await import("./views.js"); setPane("read");
  for (let t = 0; t < 40 && !R.pages.length; t++) await new Promise((r) => setTimeout(r, 100));
  const pg = R.pages[page - 1]; if (!pg) return;
  const sc = $("#scroller");
  sc.scrollTo({ top: pg.el.offsetTop - 12 });
  // wait for the page's text to be drawn, then mark the words
  // the page may be redrawn (e.g. after zooming to fit), so remember what to mark
  R.find = { paperId, page, words, at: Date.now(), scrolled: false };
  for (let t = 0; t < 50 && !pg.textLayer; t++) await new Promise((r) => setTimeout(r, 100));
  applyFind(pg);
}

// Called by the reader whenever a page's text is drawn.
export function applyFind(pg) {
  const f = R.find;
  if (!f || f.paperId !== R.paperId || f.page !== pg.num || Date.now() - f.at > 15000) return;
  markWords(pg, f.words, !f.scrolled); f.scrolled = true;
}

const clean = (w) => w.replace(/^"|"$/g, "").replace(/[^\p{L}\p{N}\s'-]/gu, "").trim();
function markWords(pg, words, scroll = true) {
  $$("mark.find").forEach((m) => { const p = m.parentNode; m.replaceWith(document.createTextNode(m.textContent)); p.normalize(); });
  const terms = words.map(clean).filter((w) => w.length > 1);
  if (!terms.length || !pg.textLayer) return;
  const re = new RegExp("(" + terms.map((t) => t.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/\s+/g, "\\s+")).join("|") + ")", "giu");
  const walker = document.createTreeWalker(pg.textLayer, NodeFilter.SHOW_TEXT);
  const nodes = []; while (walker.nextNode()) nodes.push(walker.currentNode);
  let first = null;
  for (const node of nodes) {
    const text = node.nodeValue; re.lastIndex = 0; let m, last = 0, frag = null;
    while ((m = re.exec(text))) {
      frag ||= document.createDocumentFragment();
      if (m.index > last) frag.append(text.slice(last, m.index));
      const mk = el("mark", { class: "find" }, m[0]); frag.append(mk); first ||= mk;
      last = m.index + m[0].length;
    }
    if (frag) { if (last < text.length) frag.append(text.slice(last)); node.replaceWith(frag); }
  }
  if (first && scroll) first.scrollIntoView({ block: "center" });
  setTimeout(() => $$("mark.find").forEach((m) => m.classList.add("fade")), 6000);
}

/* ---------- wiring ---------- */
export function initSearch() {
  panel = el("div", { class: "search-panel", role: "listbox", "aria-label": "Search results", hidden: true });
  document.body.append(panel);
  const input = $("#searchInput");
  input.addEventListener("input", () => { clearTimeout(Q.timer); Q.timer = setTimeout(() => run(input.value), 120); });
  input.addEventListener("focus", () => { Q.indexed = null; if (input.value.trim()) run(input.value); else { render(); show(); } });
  input.addEventListener("keydown", (e) => {
    const n = (Q.flat || []).length;
    if (e.key === "ArrowDown") { e.preventDefault(); Q.sel = Math.min(n - 1, Q.sel + 1); render(); }
    else if (e.key === "ArrowUp") { e.preventDefault(); Q.sel = Math.max(0, Q.sel - 1); render(); }
    else if (e.key === "Enter") { e.preventDefault(); const r = (Q.flat || [])[Q.sel]; if (r) choose(r); }
    else if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); closeSearch(); input.blur(); }
  });
  document.addEventListener("pointerdown", (e) => { if (searchOpen() && !(e.target.closest && e.target.closest(".search-panel,#searchInput"))) closeSearch(); }, true);
  addEventListener("resize", () => { if (searchOpen()) position(); });
  document.addEventListener("keydown", (e) => {
    if ((e.ctrlKey || e.metaKey) && !e.shiftKey && e.key.toLowerCase() === "k") { e.preventDefault(); openSearch(); }
    if ((e.ctrlKey || e.metaKey) && !e.shiftKey && e.key.toLowerCase() === "f" && S.cur) { e.preventDefault(); Q.scope = "paper"; openSearch(); }
  });
}
