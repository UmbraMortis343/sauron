// The paper map: your library as a graph.
//   • lines come from the papers themselves (one cites the other; they share references)
//     and from links you draw, each with a reason (yours, or drafted by Claude)
//   • a side panel shows the selected paper or link, and suggestions to read next
//   • select papers and export them for Litmaps, or look one up there
import { $, el, toast, uid, searchGoogle } from "./dom.js";
import { S, byMe, whoWrote } from "./state.js";
import { identifyPaper, setPaperMatch, findInLitmaps, exportForLitmaps, openWork, workLine, addWorkToLibrary, inLibrary } from "./scholar.js";
import { computeSuggestions, dismiss, libraryWorks } from "./recs.js";
import { saveSuggestion } from "./refs.js";

const NS = "http://www.w3.org/2000/svg";
const svgEl = (tag, attrs = {}, ...kids) => { const n = document.createElementNS(NS, tag); for (const [k, v] of Object.entries(attrs)) if (v != null) n.setAttribute(k, v); n.append(...kids.filter(Boolean)); return n; };

const M = {
  sel: new Set(),          // selected paper ids
  edge: null,              // selected link key "a|b"
  linkFrom: null,          // paper id while drawing a link
  pos: {},                 // paper id -> {x, y}
  view: { x: 0, y: 0, k: 1 },
  tab: "details",          // side panel: details | suggest
  recs: null, recFilter: "all", recBusy: false, recStatus: "",
  why: {},                 // suggestion key -> Claude's note
  status: "",
  showShared: true, showSugg: false,
  addState: {},            // suggestion key -> "busy" | "missing" while adding it to the library
};
// Three arrangements. The first two remember where you dragged papers:
//   "links" – connected papers pull together;  "year" – oldest at the top, newest at the bottom;
//   "cites" – a chart: when it was published across, how often it's cited up (nothing to drag).
M.posLinks = {}; M.posYear = {}; M.posCites = {}; M.mode = "links";
try { M.posLinks = JSON.parse(localStorage.getItem("marginalia:mapPos") || "{}"); M.posYear = JSON.parse(localStorage.getItem("marginalia:mapPosYear") || "{}"); const m = localStorage.getItem("marginalia:mapMode"); M.mode = m === "year" || m === "cites" ? m : "links"; } catch {}
const posFor = (mode) => (mode === "year" ? M.posYear : mode === "cites" ? M.posCites : M.posLinks);
M.pos = posFor(M.mode);
const savePos = () => { try { localStorage.setItem("marginalia:mapPos", JSON.stringify(M.posLinks)); localStorage.setItem("marginalia:mapPosYear", JSON.stringify(M.posYear)); localStorage.setItem("marginalia:mapMode", M.mode); } catch {} };
function setMode(mode) { M.mode = mode; M.pos = posFor(mode); M.fit = true; savePos(); renderMap(); }
function resetLayout() { if (M.mode === "year") M.posYear = {}; else if (M.mode === "links") M.posLinks = {}; M.pos = posFor(M.mode); M.fit = true; renderMap(); }

// The title to show: the real one once matched, even if the PDF only had a file name.
const nameOf = (p) => (p.oa && p.oa.title && looksLikeFileName(p.title) && !p.titleSetByYou ? p.oa.title : p.title);
// Circle size: how often the paper is cited (fixed; doesn't change as you annotate).
const radiusOf = (p) => (p.oa ? 7 + Math.min(13, Math.log10(1 + (p.oa.cited || 0)) * 3.6) : 8);
const pairKey = (a, b) => (a < b ? a + "|" + b : b + "|" + a);
const linkId = (a, b) => "l-" + pairKey(a, b).replace("|", "-");

// Claude's replies as plain sentences: no markdown, no filing suggestions.
const plain = (t) => String(t || "").replace(/\[\[suggest-[^\]]*\]\]/g, "").replace(/\*\*|__|`/g, "").replace(/(^|\s)\*(\S[^*]*\S|\S)\*/g, "$1$2")
  .replace(/^\s*[-•]\s+/gm, "").replace(/^#+\s*/gm, "").replace(/\n{2,}/g, "\n").trim();

/* ---------- open / close ---------- */
export function mapOpen() { return S.view === "map"; }
export function toggleMap(on = !mapOpen()) {
  S.view = on ? "map" : "read";
  document.body.dataset.view = S.view;
  import("./guide.js").then((g) => g.renderGuide());
  $("#mapBtn").setAttribute("aria-pressed", String(on));
  if (on) { M.fit = true; renderMap(); matchAll(); import("./guide.js").then((g) => g.noteDone("map")); }
}

// Match every paper that isn't matched yet, one at a time. Anyone waiting
// (e.g. suggestions) waits for the same run.
let matching = null;
function matchAll() {
  if (matching) return matching;
  matching = (async () => {
    const todo = [...S.papers.values()].filter((p) => !p.sample && !p.oa && !(p.oaMiss && Date.now() - p.oaMiss < 7 * 864e5));
    let n = 0;
    for (const p of todo) {
      M.status = "Matching papers to OpenAlex (" + (++n) + "/" + todo.length + ")…"; renderMap();
      try { await identifyPaper(p.id); } catch (e) { M.status = e.message; renderMap(); break; }
    }
    if (M.status.startsWith("Matching")) M.status = "";
    fixTitles();
  })().finally(() => { matching = null; renderMap(); });
  return matching;
}

// A PDF without a proper title shows its file name (e.g. "2004.00871v2").
// Once it's matched, use the real title instead.
export const looksLikeFileName = (t) => { const s = String(t || "").trim(); return !s || /^\(?(anonymous|untitled|no title)\)?$/i.test(s) || /^\d{4}\.\d{4,5}(v\d+)?$/i.test(s) || /\.(pdf|docx?)$/i.test(s) || (!/\s/.test(s) && /[\d_]/.test(s)) || s.length < 6; };
async function fixTitles() {
  for (const p of [...S.papers.values()]) if (p.oa && p.oa.title && looksLikeFileName(p.title) && !p.titleSetByYou) await S.backend.put("papers", p.id, { ...p, title: p.oa.title, fileName: p.title }).catch(() => {});
}

// Papers you've hidden from the map (kept in your synced settings).
const hiddenSet = () => new Set(((S.meta.get("map") || {}).hidden) || []);
async function setHidden(ids, hide) {
  const cur = S.meta.get("map") || {}; const set = new Set(cur.hidden || []);
  for (const id of ids) { if (hide) set.add(id); else set.delete(id); }
  await S.backend.put("meta", "map", { ...cur, hidden: [...set] });
}

/* ---------- graph data ---------- */
function graph() {
  const hidden = hiddenSet();
  const papers = [...S.papers.values()].filter((p) => !hidden.has(p.id));
  const byWork = new Map(papers.filter((p) => p.oa).map((p) => [p.oa.id, p]));
  const edges = new Map();
  const add = (a, b, patch) => { const k = pairKey(a, b); const e = edges.get(k) || { a: k.split("|")[0], b: k.split("|")[1], key: k, cites: null, shared: 0, user: null }; Object.assign(e, patch(e)); edges.set(k, e); };
  for (const p of papers) {
    if (!p.oa) continue;
    const mine = new Set(p.oa.refs || []);
    for (const id of mine) { const q = byWork.get(id); if (q && q.id !== p.id) add(p.id, q.id, () => ({ cites: { from: p.id, to: q.id } })); }
    for (const q of papers) {
      if (!q.oa || q.id <= p.id) continue;
      let n = 0; for (const id of q.oa.refs || []) if (mine.has(id)) n++;
      if (n >= 2) add(p.id, q.id, () => ({ shared: n }));
    }
  }
  for (const l of S.links.values()) {
    if (!S.papers.has(l.a) || !S.papers.has(l.b)) continue;
    add(l.a, l.b, () => ({ user: l }));
  }
  return { papers, edges: [...edges.values()] };
}
const edgeKind = (e) => (e.user && e.user.kind === "user" ? "user" : e.cites ? "cites" : "shared");
const visibleEdge = (e) => edgeKind(e) !== "shared" || M.showShared || (e.user && e.user.reason);

/* ---------- layout ---------- */
function layout(papers, edges, { fresh = false } = {}) {
  const W = 1200, H = 820;
  const nodes = papers.map((p, i) => {
    const saved = !fresh && M.pos[p.id];
    const a = (i / Math.max(1, papers.length)) * Math.PI * 2;
    return { id: p.id, x: saved ? saved.x : W / 2 + Math.cos(a) * 250 + (Math.random() - 0.5) * 20, y: saved ? saved.y : H / 2 + Math.sin(a) * 200 + (Math.random() - 0.5) * 20, fixed: !!saved };
  });
  if (nodes.every((n) => n.fixed)) return;
  const idx = new Map(nodes.map((n, i) => [n.id, i]));
  const springs = edges.filter(visibleEdge).map((e) => ({ s: idx.get(e.a), t: idx.get(e.b), len: e.user ? 150 : e.cites ? 170 : 230 - Math.min(60, e.shared * 6) }));
  for (let it = 0; it < 320; it++) {
    const cool = 1 - it / 320;
    for (let i = 0; i < nodes.length; i++) for (let j = i + 1; j < nodes.length; j++) {
      const a = nodes[i], b = nodes[j]; let dx = b.x - a.x, dy = b.y - a.y; let d2 = dx * dx + dy * dy || 0.01;
      const f = 24000 / d2, d = Math.sqrt(d2); dx /= d; dy /= d;
      if (!a.fixed) { a.x -= dx * f * cool; a.y -= dy * f * cool; } if (!b.fixed) { b.x += dx * f * cool; b.y += dy * f * cool; }
    }
    for (const sp of springs) {
      const a = nodes[sp.s], b = nodes[sp.t]; const dx = b.x - a.x, dy = b.y - a.y, d = Math.hypot(dx, dy) || 1;
      const f = (d - sp.len) * 0.04 * cool;
      if (!a.fixed) { a.x += dx / d * f; a.y += dy / d * f; } if (!b.fixed) { b.x -= dx / d * f; b.y -= dy / d * f; }
    }
    for (const n of nodes) if (!n.fixed) { n.x += (W / 2 - n.x) * 0.006 * cool; n.y += (H / 2 - n.y) * 0.006 * cool; }
  }
  for (const n of nodes) M.pos[n.id] = { x: Math.round(n.x), y: Math.round(n.y) };
  savePos();
}

// By year: rows by publication year (oldest at the top), papers spread sideways,
// with connected papers nudged towards each other. Papers with no year go at the bottom.
function layoutYear(papers, edges) {
  const yearOf = (p) => (p.oa && p.oa.year) || null;
  const years = papers.map(yearOf).filter(Boolean);
  // one row per year that has a paper (a gap of years just shows as a longer step)
  const distinct = [...new Set(years)].sort((a, b) => a - b);
  const rowOf = new Map(distinct.map((yr, i) => [yr, i]));
  const step = Math.max(60, Math.min(110, 640 / Math.max(1, distinct.length)));
  const yFor = (yr) => (yr ? 80 + rowOf.get(yr) * step : 80 + distinct.length * step + 40);
  M.yearRows = [...new Set(years)].sort((a, b) => a - b).map((yr) => ({ year: yr, y: yFor(yr) }));
  if (papers.some((p) => !yearOf(p))) M.yearRows.push({ year: null, y: yFor(null) });
  const nodes = papers.map((p, i) => { const saved = M.pos[p.id]; return { id: p.id, x: saved ? saved.x : 500 + (i % 2 ? 1 : -1) * ((40 + i * 37) % 420), y: yFor(yearOf(p)), fixed: !!saved }; });
  if (!nodes.every((n) => n.fixed)) {
    const idx = new Map(nodes.map((n, i) => [n.id, i]));
    const springs = edges.filter(visibleEdge).map((e) => [idx.get(e.a), idx.get(e.b)]).filter(([a, b]) => a != null && b != null);
    for (let it = 0; it < 260; it++) {
      const cool = 1 - it / 260;
      for (let i = 0; i < nodes.length; i++) for (let j = i + 1; j < nodes.length; j++) {
        const a = nodes[i], b = nodes[j]; const dy = Math.abs(a.y - b.y); if (dy > step * 1.2) continue;
        let dx = b.x - a.x || (Math.random() - 0.5); const d = Math.abs(dx); const f = Math.min(30, 30000 / (d * d + 400)) * cool * (1 - dy / (step * 1.3));
        if (!a.fixed) a.x -= Math.sign(dx) * f; if (!b.fixed) b.x += Math.sign(dx) * f;
      }
      for (const [s, t] of springs) { const a = nodes[s], b = nodes[t]; const f = (b.x - a.x) * 0.02 * cool; if (!a.fixed) a.x += f; if (!b.fixed) b.x -= f; }
      for (const n of nodes) if (!n.fixed) n.x += (500 - n.x) * 0.006 * cool;
    }
  }
  for (const n of nodes) M.pos[n.id] = { x: Math.round(n.x), y: n.y };   // y always follows the year
  savePos();
}

// Citations over time: a chart. Across: when the paper came out (newest on the
// right). Up: how often it's cited, on a log scale so a 9,000-citation classic
// and a 12-citation preprint both fit. Nothing to drag here; the place is the data.
const CX = { w: 920, h: 560, left: 70, top: 40 };
function layoutCites(papers) {
  // size the chart to the canvas it's drawn in, so it fills the space without zooming
  const svg = $("#mapView .map-svg"); const b = svg && svg.getBoundingClientRect();
  if (b && b.width > 300 && b.height > 200) { CX.w = Math.round(b.width) - 24; CX.h = Math.round(b.height) - 60; }
  const yearOf = (p) => (p.oa && p.oa.year) || null;
  const years = papers.map(yearOf).filter(Boolean);
  let y0 = years.length ? Math.min(...years) : new Date().getFullYear() - 5, y1 = years.length ? Math.max(...years) : new Date().getFullYear();
  if (y1 - y0 < 4) { const mid = (y0 + y1) / 2; y0 = Math.floor(mid - 2); y1 = Math.ceil(mid + 2); }
  y1 = Math.max(y1, Math.min(new Date().getFullYear(), y1 + 1));   // a little room after the newest paper
  const cites = papers.map((p) => (p.oa ? p.oa.cited || 0 : null)).filter((c) => c != null);
  const top = Math.max(10, ...cites);
  const logTop = Math.ceil(Math.log10(top + 1));
  const xFor = (yr) => CX.left + ((yr - y0) / (y1 - y0)) * (CX.w - CX.left - 150);   // room on the right for labels
  const yFor = (c) => CX.top + (1 - Math.log10((c || 0) + 1) / logTop) * (CX.h - CX.top - 60);
  // axes: every year (or every other, when there are many), citation powers of ten
  const step = y1 - y0 > 24 ? 5 : y1 - y0 > 12 ? 2 : 1;
  const xs = []; for (let yr = Math.ceil(y0 / step) * step; yr <= y1; yr += step) xs.push({ year: yr, x: xFor(yr) });
  const ys = []; for (let e = 0; e <= logTop; e++) ys.push({ n: e === 0 ? 0 : 10 ** e, y: yFor(e === 0 ? 0 : 10 ** e) });
  M.axes = { xs, ys, x0: CX.left, x1: CX.w - 130, y0: CX.top - 10, y1: CX.h - 50, noDateX: CX.w - 100, right: CX.w };
  const nodes = papers.map((p) => ({ id: p.id, x: yearOf(p) ? xFor(yearOf(p)) : M.axes.noDateX, y: p.oa ? yFor(p.oa.cited || 0) : M.axes.y1 + 24, r: radiusOf(p) }));
  // nudge overlapping papers apart a little, so two from the same year with the same count both show
  for (let it = 0; it < 40; it++) for (let i = 0; i < nodes.length; i++) for (let j = i + 1; j < nodes.length; j++) {
    const a = nodes[i], b = nodes[j]; let dx = b.x - a.x, dy = b.y - a.y; const d = Math.hypot(dx, dy) || 0.01, min = a.r + b.r + 4;
    if (d >= min) continue;
    const push = (min - d) / 2; dx /= d; dy /= d;
    a.x -= dx * push * 0.3; a.y -= dy * push; b.x += dx * push * 0.3; b.y += dy * push;
  }
  M.posCites = {}; for (const n of nodes) M.posCites[n.id] = { x: Math.round(n.x), y: Math.round(n.y) };
  M.pos = M.posCites;
}

// A soft S-curve between two papers, the way Litmaps draws them: it leaves and enters
// each circle level (sideways when the papers sit side by side, up/down when they're
// stacked), starting and ending at the circles' edges.
function curve(A, B, rA = 0, rB = 0) {
  const dx = B.x - A.x, dy = B.y - A.y;
  if (Math.abs(dx) >= Math.abs(dy)) {
    const sx = Math.sign(dx) || 1, x1 = A.x + sx * rA, x2 = B.x - sx * rB, m = (x2 - x1) * 0.5;
    return `M${x1} ${A.y} C${x1 + m} ${A.y} ${x2 - m} ${B.y} ${x2} ${B.y}`;
  }
  const sy = Math.sign(dy) || 1, y1 = A.y + sy * rA, y2 = B.y - sy * rB, m = (y2 - y1) * 0.5;
  return `M${A.x} ${y1} C${A.x} ${y1 + m} ${B.x} ${y2 - m} ${B.x} ${y2}`;
}

// Short labels like Litmaps: first author's surname and the year ("Mitton 2000").
// Papers that aren't matched yet show the start of their title.
const surname = (n) => { const parts = String(n || "").replace(/,.*$/, "").trim().split(/\s+/); return parts[parts.length - 1] || ""; };
export function shortName(p) {
  const w = p.oa;
  if (w && w.authors && w.authors.length && surname(w.authors[0])) return surname(w.authors[0]) + (w.year ? " " + w.year : "");
  const t = nameOf(p); return t.length > 24 ? t.slice(0, 22).trim() + "…" : t;
}

/* ---------- your colours for papers (synced with the map settings) ---------- */
export const MAP_COLOURS = [["c1", "Slate"], ["c2", "Blue"], ["c3", "Teal"], ["c4", "Green"], ["c5", "Amber"], ["c6", "Orange"], ["c7", "Rose"], ["c8", "Violet"]];
const colourOf = (id) => (((S.meta.get("map") || {}).colours) || {})[id] || null;
async function setColour(ids, token) {
  const cur = S.meta.get("map") || {}; const colours = { ...(cur.colours || {}) };
  for (const id of ids) { if (token) colours[id] = token; else delete colours[id]; }
  await S.backend.put("meta", "map", { ...cur, colours });
}
function swatches(ids) {
  const cur = ids.length === 1 ? colourOf(ids[0]) : null;
  return el("div", { class: "swatches", role: "group", "aria-label": "Colour on the map" },
    el("button", { class: "swatch-btn none", "aria-pressed": String(!cur), title: "No colour", "aria-label": "No colour", onclick: (e) => { e.stopPropagation(); setColour(ids, null); closeNodeMenu(); } }),
    ...MAP_COLOURS.map(([t, name]) => el("button", { class: "swatch-btn", style: "--sw:var(--m" + t + ")", "aria-pressed": String(cur === t), title: name, "aria-label": name, onclick: (e) => { e.stopPropagation(); setColour(ids, t); closeNodeMenu(); } })));
}

// Right-click a paper: colour it, open it, link it, or hide it.
let nodeMenu = null;
function closeNodeMenu() { if (nodeMenu) { nodeMenu.remove(); nodeMenu = null; } }
function openNodeMenu(p, x, y) {
  closeNodeMenu();
  const ids = M.sel.has(p.id) && M.sel.size > 1 ? [...M.sel] : [p.id];
  nodeMenu = el("div", { class: "map-pop", role: "menu", "aria-label": "Paper options" },
    el("div", { class: "map-pop-head" }, el("b", { text: ids.length > 1 ? ids.length + " papers" : shortName(p) }), ids.length > 1 ? null : el("span", { text: nameOf(p) })),
    el("div", { class: "map-pop-label", text: "Colour" }), swatches(ids),
    el("div", { class: "map-pop-actions" },
      ids.length === 1 ? el("button", { role: "menuitem", onclick: async () => { closeNodeMenu(); const { openPaper } = await import("./reader.js"); toggleMap(false); openPaper(p.id); } }, "Open") : null,
      ids.length === 1 ? el("button", { role: "menuitem", onclick: () => { closeNodeMenu(); M.linkFrom = p.id; renderMap(); } }, "Link to…") : null,
      el("button", { role: "menuitem", onclick: async () => { closeNodeMenu(); await setHidden(ids, true); M.sel.clear(); toast(ids.length > 1 ? "Hid " + ids.length + " papers from the map." : "Hidden from the map. Bring it back from “hidden” at the top."); } }, "Hide from map")));
  document.body.append(nodeMenu);
  const w = nodeMenu.offsetWidth, h = nodeMenu.offsetHeight;
  nodeMenu.style.left = Math.max(8, Math.min(innerWidth - w - 8, x + 4)) + "px";
  nodeMenu.style.top = Math.max(56, Math.min(innerHeight - h - 8, y + 4)) + "px";
  const away = (e) => { if (nodeMenu && !nodeMenu.contains(e.target)) { closeNodeMenu(); off(); } };
  const esc = (e) => { if (e.key === "Escape") { e.stopPropagation(); closeNodeMenu(); off(); } };
  const off = () => { document.removeEventListener("pointerdown", away, true); document.removeEventListener("keydown", esc, true); };
  setTimeout(() => { document.addEventListener("pointerdown", away, true); document.addEventListener("keydown", esc, true); }, 0);
}

/* ---------- drawing ---------- */
export function renderMap() {
  if (!mapOpen()) { closeNodeMenu(); return; }
  { const old = $("#mapView .map-svg"); if (old) M.visW = old.getBoundingClientRect().width; }
  const root = $("#mapView");
  const { papers, edges } = graph();
  if (M.mode === "year") layoutYear(papers, edges); else if (M.mode === "cites") layoutCites(papers); else layout(papers, edges);


  const unmatched = papers.filter((p) => !p.oa).length;
  const bar = el("div", { class: "map-bar" },
    el("h2", { text: "Paper map" }),
    el("span", { class: "hint map-status", text: M.status || (papers.length ? papers.length + " papers · " + edges.filter(visibleEdge).length + " links" + (unmatched ? " · " + unmatched + " not matched yet" : "") : "") }),
    el("div", { class: "spacer" }),
    (() => { const h = [...hiddenSet()].filter((id) => S.papers.has(id)); return h.length ? el("div", { class: "menu" },
      el("button", { class: "btn ghost", title: "Papers you've hidden from the map", onclick: (e) => { const pop = e.currentTarget.nextElementSibling; pop.hidden = !pop.hidden; } }, h.length + " hidden"),
      el("div", { class: "menu-pop hidden-pop", hidden: true },
        ...h.map((id) => el("button", { onclick: () => setHidden([id], false) }, (S.papers.get(id) || {}).title || "?", el("small", { text: "Show on the map again" }))),
        h.length > 1 ? el("button", { onclick: () => setHidden(h, false) }, "Show all " + h.length) : null)) : null; })(),
    el("label", { class: "check" }, el("input", { type: "checkbox", checked: M.showShared ? true : null, onchange: (e) => { M.showShared = e.target.checked; renderMap(); } }), "Shared references"),
    el("label", { class: "check" }, el("input", { type: "checkbox", checked: M.showSugg ? true : null, onchange: (e) => { M.showSugg = e.target.checked; if (M.showSugg && !M.recs) loadSuggestions(); renderMap(); } }), "Suggestions on map"),
    el("div", { class: "seg", role: "group", "aria-label": "Arrange the map" },
      el("button", { "aria-pressed": String(M.mode === "links"), title: "Connected papers pull together", onclick: () => setMode("links") }, "By links"),
      el("button", { "aria-pressed": String(M.mode === "year"), title: "Oldest at the top, newest at the bottom", onclick: () => setMode("year") }, "By year"),
      el("button", { "aria-pressed": String(M.mode === "cites"), title: "A chart: when each paper came out across, how often it's cited up", onclick: () => setMode("cites") }, "Citations over time")),
    M.mode !== "cites" ? el("button", { class: "btn", title: "Lay the map out again", onclick: resetLayout }, "Re-arrange") : null,
    el("button", { class: "btn", disabled: M.sel.size ? null : true, title: "Save the selected papers as a .bib file to import into Litmaps", onclick: () => exportForLitmaps([...M.sel].map((id) => S.papers.get(id)).filter((p) => p && p.oa).map((p) => p.oa), "marginalia-papers") }, "Export " + (M.sel.size || "") + " for Litmaps"));

  const svg = svgEl("svg", { class: "map-svg", role: "img", "aria-label": "Map of your papers and how they connect" });
  const g = svgEl("g", { transform: `translate(${M.view.x},${M.view.y}) scale(${M.view.k})` });
  svg.append(g);

  // the chart's axes
  if (M.mode === "cites" && M.axes) {
    const ax = M.axes, grid = svgEl("g", { class: "axis" });
    for (const t of ax.ys) grid.append(svgEl("line", { x1: ax.x0, y1: t.y, x2: ax.x1, y2: t.y, class: t.n === 0 ? "major" : null }), svgEl("text", { x: ax.x0 - 10, y: t.y + 4, "text-anchor": "end" }, t.n === 0 ? "0" : t.n >= 1000 ? t.n / 1000 + "k" : String(t.n)));
    for (const t of ax.xs) grid.append(svgEl("line", { x1: t.x, y1: ax.y0, x2: t.x, y2: ax.y1 }), svgEl("text", { x: t.x, y: ax.y1 + 18, "text-anchor": "middle" }, String(t.year)));
    grid.append(svgEl("text", { x: ax.x0 - 10, y: ax.y0 - 8, "text-anchor": "end", class: "title" }, "Citations"), svgEl("text", { x: ax.x1, y: ax.y1 + 36, "text-anchor": "end", class: "title" }, "Published →"));
    if (papers.some((p) => !(p.oa && p.oa.year))) grid.append(svgEl("text", { x: ax.noDateX, y: ax.y1 + 18, "text-anchor": "middle" }, "no date"));
    g.append(grid);
  }
  // year rows
  if (M.mode === "year" && M.yearRows) {
    const xs = papers.map((p) => M.pos[p.id]).filter(Boolean).map((q) => q.x);
    const x0 = (xs.length ? Math.min(...xs) : 0) - 160, x1 = (xs.length ? Math.max(...xs) : 1000) + 160;
    for (const r of M.yearRows) g.append(svgEl("g", { class: "year-row" }, svgEl("line", { x1: x0 + 52, y1: r.y, x2: x1, y2: r.y }), svgEl("text", { x: x0, y: r.y + 4 }, r.year ? String(r.year) : "No year")));
  }

  // edges
  for (const e of edges) {
    if (!visibleEdge(e)) continue;
    const A = M.pos[e.a], B = M.pos[e.b]; if (!A || !B) continue;
    const kind = edgeKind(e);
    const pa = S.papers.get(e.a), pb = S.papers.get(e.b);
    const d = curve(A, B, pa ? radiusOf(pa) : 8, pb ? radiusOf(pb) : 8);
    // with a paper selected, its own lines stand out and the rest step back
    const focus = M.sel.size ? (M.sel.has(e.a) || M.sel.has(e.b) ? " hot" : " dim") : "";
    const line = svgEl("path", { d, class: "edge " + kind + focus + (M.edge === e.key ? " sel" : "") + (e.user && e.user.reason ? " reasoned" : "") });
    const hit = svgEl("path", { d, class: "edge-hit" });
    const grp = svgEl("g", { class: "edge-g" }, line, hit, svgEl("title", {}, edgeLabel(e)));
    grp.addEventListener("click", (ev) => { ev.stopPropagation(); M.edge = e.key; M.tab = "details"; M.sel.clear(); renderMap(); });
    g.append(grp);
  }

  // suggestions as small satellites
  if (M.showSugg && M.recs) {
    const shown = filteredRecs().slice(0, 12);
    shown.forEach((r, i) => {
      const anchors = r.via.map((id) => [...S.papers.values()].find((p) => p.oa && p.oa.id === id)).filter(Boolean).map((p) => M.pos[p.id]).filter(Boolean);
      const base = anchors.length ? { x: anchors.reduce((s, a) => s + a.x, 0) / anchors.length, y: anchors.reduce((s, a) => s + a.y, 0) / anchors.length } : { x: 500, y: 350 };
      const ang = i * 2.399, rad = 70 + (i % 3) * 22;
      const x = base.x + Math.cos(ang) * rad, y = base.y + Math.sin(ang) * rad;
      for (const a of anchors) g.append(svgEl("path", { d: curve(a, { x, y }, 8, 7), class: "edge sugg " + r.kind }));
      const c = svgEl("g", { class: "node sugg " + r.kind, transform: `translate(${x},${y})`, tabindex: "0" }, svgEl("circle", { r: 6 }), svgEl("title", {}, r.work.title + "\n" + r.why));
      c.addEventListener("click", (ev) => { ev.stopPropagation(); M.tab = "suggest"; M.focusRec = recKey(r); renderMap(); });
      g.append(c);
    });
  }

  // In the chart, labels find a free spot around their circle (most-cited first) and
  // give way rather than pile up; the title is still in the tooltip and the side panel.
  const labelAt = new Map();
  if (M.mode !== "year") {
    const boxes = papers.map((p) => { const P = M.pos[p.id]; const r = radiusOf(p); return P ? { x: P.x - r - 5, y: P.y - r - 5, w: 2 * r + 10, h: 2 * r + 10 } : null; }).filter(Boolean);
    const hits = (b) => b.x < 4 || b.x + b.w > (M.axes ? M.axes.right : 1e9) || b.y < 4 || boxes.some((o) => b.x < o.x + o.w && b.x + b.w > o.x && b.y < o.y + o.h && b.y + b.h > o.y);
    const order = [...papers].sort((a, b) => (M.sel.has(b.id) - M.sel.has(a.id)) || ((b.oa && b.oa.cited) || 0) - ((a.oa && a.oa.cited) || 0));
    for (const p of order) {
      const P = M.pos[p.id]; if (!P) continue;
      const r = radiusOf(p), sel = M.sel.has(p.id);
      const text = sel ? pillText(p) : shortName(p);
      const w = text.length * (sel ? 6.9 : 6.6) + (sel ? 28 : 8), h = sel ? 26 : 16;
      const spots = sel ? [["below", P.x - w / 2, P.y + r + 8], ["above", P.x - w / 2, P.y - r - 8 - h]]   // the title pill sits under (or over) its paper
        : [["below", P.x - w / 2, P.y + r + 6], ["right", P.x + r + 7, P.y - h / 2], ["above", P.x - w / 2, P.y - r - 6 - h], ["left", P.x - r - 7 - w, P.y - h / 2]];
      if (M.mode === "cites" && P.x < M.axes.x0 + w / 2) spots.unshift(spots.splice(1, 1)[0]);   // near the left axis: to the right first
      let placed = null;
      for (const [where, x, y] of spots) { const b = { x, y, w, h }; if (!hits(b)) { placed = { where, text }; boxes.push(b); break; } }
      if (!placed && sel) { placed = { where: "below", text }; boxes.push({ x: P.x - w / 2, y: P.y + r + 6, w, h }); }
      labelAt.set(p.id, placed);
    }
  }
  // the selected papers' neighbours stay bright; everything else fades a little
  const neighbours = new Set();
  if (M.sel.size) for (const e of edges) { if (!visibleEdge(e)) continue; if (M.sel.has(e.a)) neighbours.add(e.b); if (M.sel.has(e.b)) neighbours.add(e.a); }
  // paper nodes (selected ones last, so their title pill sits on top)
  for (const p of [...papers].sort((a, b) => M.sel.has(a.id) - M.sel.has(b.id))) {
    const P = M.pos[p.id]; if (!P) continue;
    const field = p.oa && p.oa.topic && p.oa.topic.field;
    const r = radiusOf(p), name = nameOf(p), sel = M.sel.has(p.id);
    const lab = M.mode !== "year" ? labelAt.get(p.id) : null;
    const colour = colourOf(p.id);
    const node = svgEl("g", { class: "node" + (p.oa ? "" : " unmatched") + (p.sample ? " sample" : "") + (sel ? " sel" : "") + (colour ? " coloured" : "") + (M.linkFrom === p.id ? " linking" : "") + (M.sel.size && !sel && !neighbours.has(p.id) ? " dim" : ""), transform: `translate(${P.x},${P.y})`, tabindex: "0", role: "button", "aria-label": name, style: colour ? "--nc:var(--m" + colour + ")" : null },
      sel ? svgEl("circle", { r: r + 5, class: "halo" }) : null,
      svgEl("circle", { r, class: "dot" }),
      // by year: names sit to the right (the row shows the year); otherwise around the circle
      ...(M.mode === "year"
        ? (sel ? pill(pillText(p), r, "right", P.x) : [svgEl("text", { x: r + 8, y: 4, class: "label side" }, shortName(p))])
        : labelBlock(p, sel, lab, r)),
      svgEl("title", {}, name + (field ? "\n" + field : "") + (p.oa ? "\nCited " + (p.oa.cited || 0) + " times" : "\nNot matched to a known paper yet")));
    attachNode(node, p, P);
    g.append(node);
  }

  svg.addEventListener("click", () => { if (M.linkFrom) { M.linkFrom = null; toast("Link cancelled."); } M.sel.clear(); M.edge = null; renderMap(); });
  attachPanZoom(svg, g);

  const legend = el("div", { class: "map-legend" },
    el("span", {}, el("i", { class: "lg cites" }), "cites"),
    el("span", {}, el("i", { class: "lg shared" }), "share references"),
    el("span", {}, el("i", { class: "lg user" }), "your link"),
    el("span", { title: "Circle size shows how often a paper is cited (from OpenAlex)" }, el("i", { class: "lg size" }), "bigger = more cited"),
    el("span", { class: "lg-tip" }, "Right-click a paper to colour it"));

  const canvas = el("div", { class: "map-canvas" }, svg, legend,
    !papers.length ? el("div", { class: "map-empty" }, el("b", { text: "No papers yet" }), "Add PDFs to see how they connect.") : null,
    M.linkFrom ? el("div", { class: "map-banner" }, "Click the paper to link “" + (S.papers.get(M.linkFrom) || {}).title + "” to. ", el("button", { class: "linklike", onclick: () => { M.linkFrom = null; renderMap(); } }, "Cancel")) : null);

  const side = el("aside", { class: "map-side" },
    el("div", { class: "tabs", role: "tablist" },
      el("button", { class: "tab", role: "tab", "aria-selected": String(M.tab === "details"), onclick: () => { M.tab = "details"; renderMap(); } }, "Details"),
      el("button", { class: "tab", role: "tab", "aria-selected": String(M.tab === "suggest"), onclick: () => { M.tab = "suggest"; if (!M.recs) loadSuggestions(); renderMap(); } }, "Suggestions", M.recBusy ? el("span", { class: "count", text: "…" }) : M.recs ? el("span", { class: "count", text: String(allRecs().length) }) : null)),
    el("div", { class: "map-pane" }, M.tab === "suggest" ? suggestPane() : detailsPane(edges)));

  const scroll = root.querySelector(".map-pane") ? root.querySelector(".map-pane").scrollTop : 0;
  const focused = document.activeElement && root.contains(document.activeElement) && document.activeElement.id;
  if (root.querySelector(".map-pane textarea:focus")) { root.querySelector(".map-bar").replaceWith(bar); root.querySelector(".map-canvas").replaceWith(canvas); return; }
  root.replaceChildren(bar, el("div", { class: "map-body" }, canvas, side));
  if (papers.length !== M.lastCount) { M.fit = true; M.lastCount = papers.length; }
  if (M.fit) requestAnimationFrame(fitView);
  const pane = root.querySelector(".map-pane"); if (pane) pane.scrollTop = scroll;
  if (focused) { const f = document.getElementById(focused); if (f) f.focus(); }
}

// Zoom and centre so every paper is in view.
function fitView() {
  const svg = $("#mapView .map-svg"), g = svg && svg.querySelector(":scope > g"); if (!g) return;
  const pts = [...S.papers.keys()].map((id) => M.pos[id]).filter(Boolean); if (!pts.length) return;
  const b = svg.getBoundingClientRect(), W = b.width, H = b.height; if (!W || !H) return;
  M.fit = false;
  const xs = pts.map((p) => p.x), ys = pts.map((p) => p.y);
  let x0 = Math.min(...xs) - 120, x1 = Math.max(...xs) + 120, y0 = Math.min(...ys) - 70, y1 = Math.max(...ys) + 90;
  if (M.mode === "cites" && M.axes) { x0 = M.axes.x0 - 62; x1 = Math.max(x1, M.axes.x1 + 24); y0 = M.axes.y0 - 36; y1 = Math.max(y1, M.axes.y1 + 50); }
  const k = Math.max(0.35, Math.min(M.mode === "cites" ? 1 : 1.15, W / (x1 - x0), H / (y1 - y0)));
  M.view = { k, x: W / 2 - ((x0 + x1) / 2) * k, y: H / 2 - ((y0 + y1) / 2) * k };
  g.setAttribute("transform", `translate(${M.view.x},${M.view.y}) scale(${M.view.k})`);
}

// The selected paper's title, in a pill under it (like Litmaps).
const pillText = (p) => { const t = nameOf(p); return t.length > 58 ? t.slice(0, 56).trim() + "…" : t; };
function pill(text, r, where = "below", px = null) {
  const w = text.length * 6.9 + 28, h = 26;
  let x = where === "right" ? r + 8 : where === "left" ? -r - 8 - w : -w / 2;
  // keep it inside the part of the map you can see
  if (px != null && M.visW) {
    const v0 = -M.view.x / M.view.k + 8, v1 = (M.visW - M.view.x) / M.view.k - 8;
    if (px + x + w > v1) x = v1 - w - px;
    if (px + x < v0) x = v0 - px;
  }
  const y = where === "below" ? r + 8 : where === "above" ? -r - 8 - h : -h / 2;
  return [svgEl("rect", { x, y, width: w, height: h, rx: 13, class: "pill-bg" }), svgEl("text", { x: x + w / 2, y: y + h / 2 + 4.5, class: "label pill-t" }, text)];
}
// A node's caption: its short name, or (when selected) its title in a pill,
// on whichever side the label placer found room.
function labelBlock(p, sel, lab, r) {
  if (!lab) return [];
  if (sel) return pill(lab.text, r, lab.where, (M.pos[p.id] || {}).x);
  const t = lab.text;
  if (lab.where === "below") return [svgEl("text", { y: r + 16, class: "label" }, t)];
  if (lab.where === "above") return [svgEl("text", { y: -r - 8, class: "label" }, t)];
  return [svgEl("text", { x: lab.where === "right" ? r + 8 : -r - 8, y: 4, class: "label side" + (lab.where === "left" ? " end" : "") }, t)];
}

// Break a title into lines for the map.
function wrap(text, width, max) {
  const out = []; let line = "";
  for (const w of String(text).split(/\s+/)) {
    if ((line + " " + w).trim().length > width && line) { out.push(line); line = w; } else line = (line + " " + w).trim();
    if (out.length === max) break;
  }
  if (line && out.length < max) out.push(line);
  if (out.join(" ").length < String(text).trim().length) out[out.length - 1] = out[out.length - 1].replace(/\s*\S*$/, "") + "…";
  return out;
}

function edgeLabel(e) {
  const t = (id) => (S.papers.get(id) || {}).title || "?";
  const bits = [];
  if (e.user && e.user.kind === "user") bits.push("Your link");
  if (e.cites) bits.push(t(e.cites.from).slice(0, 50) + " cites " + t(e.cites.to).slice(0, 50));
  if (e.shared) bits.push("Share " + e.shared + " references");
  if (e.user && e.user.reason) bits.push("Why: " + e.user.reason);
  return bits.join("\n");
}

function attachNode(node, p, P) {
  let drag = null;
  node.addEventListener("pointerdown", (ev) => { ev.stopPropagation(); drag = { x: ev.clientX, y: ev.clientY, ox: P.x, oy: P.y, moved: false }; node.setPointerCapture(ev.pointerId); });
  node.addEventListener("pointermove", (ev) => {
    if (!drag) return;
    const dx = (ev.clientX - drag.x) / M.view.k, dy = (ev.clientY - drag.y) / M.view.k;
    if (Math.abs(dx) + Math.abs(dy) > 3) drag.moved = true;
    if (drag.moved && M.mode !== "cites") { P.x = drag.ox + dx; if (M.mode !== "year") P.y = drag.oy + dy; node.setAttribute("transform", `translate(${P.x},${P.y})`); }
  });
  node.addEventListener("pointerup", (ev) => {
    const d = drag; drag = null; if (!d) return;
    if (d.moved && M.mode !== "cites") { savePos(); renderMap(); return; }
    if (d.moved) return;
    ev.stopPropagation();
    if (M.linkFrom) { const from = M.linkFrom; M.linkFrom = null; if (from !== p.id) startLink(from, p.id); else renderMap(); return; }
    if (ev.shiftKey || ev.ctrlKey || ev.metaKey) { if (M.sel.has(p.id)) M.sel.delete(p.id); else M.sel.add(p.id); }
    else { M.sel = new Set([p.id]); }
    M.edge = null; M.tab = "details"; renderMap();
  });
  node.addEventListener("click", (ev) => ev.stopPropagation());
  node.addEventListener("contextmenu", (ev) => { ev.preventDefault(); ev.stopPropagation(); openNodeMenu(p, ev.clientX, ev.clientY); });
  node.addEventListener("dblclick", async (ev) => { ev.stopPropagation(); const { openPaper } = await import("./reader.js"); toggleMap(false); openPaper(p.id); });
  node.addEventListener("keydown", (ev) => { if (ev.key === "Enter") { M.sel = new Set([p.id]); M.edge = null; M.tab = "details"; renderMap(); } });
}

function attachPanZoom(svg, g) {
  let pan = null;
  svg.addEventListener("pointerdown", (ev) => { if (ev.target.closest(".node,.edge-g")) return; pan = { x: ev.clientX, y: ev.clientY, vx: M.view.x, vy: M.view.y, moved: false }; svg.setPointerCapture(ev.pointerId); });
  svg.addEventListener("pointermove", (ev) => {
    if (!pan) return;
    const dx = ev.clientX - pan.x, dy = ev.clientY - pan.y; if (Math.abs(dx) + Math.abs(dy) > 3) pan.moved = true;
    M.view.x = pan.vx + dx; M.view.y = pan.vy + dy; g.setAttribute("transform", `translate(${M.view.x},${M.view.y}) scale(${M.view.k})`);
  });
  svg.addEventListener("pointerup", (ev) => { if (pan && pan.moved) { ev.stopPropagation(); svg.addEventListener("click", (e) => e.stopPropagation(), { once: true, capture: true }); } pan = null; });
  svg.addEventListener("wheel", (ev) => {
    ev.preventDefault();
    const b = svg.getBoundingClientRect(), mx = ev.clientX - b.left, my = ev.clientY - b.top;
    const k = Math.max(0.3, Math.min(3, M.view.k * (ev.deltaY < 0 ? 1.1 : 1 / 1.1)));
    M.view.x = mx - (mx - M.view.x) * (k / M.view.k); M.view.y = my - (my - M.view.y) * (k / M.view.k); M.view.k = k;
    g.setAttribute("transform", `translate(${M.view.x},${M.view.y}) scale(${M.view.k})`);
  }, { passive: false });
}

/* ---------- side panel: details ---------- */
function detailsPane(edges) {
  if (M.edge) { const e = edges.find((x) => x.key === M.edge); if (e) return edgePane(e); M.edge = null; }
  if (M.sel.size > 1) {
    const ps = [...M.sel].map((id) => S.papers.get(id)).filter(Boolean);
    return el("div", { class: "map-detail" },
      el("h3", { text: ps.length + " papers selected" }),
      el("ul", { class: "plain" }, ...ps.map((p) => el("li", { text: nameOf(p) }))),
      el("div", { class: "colour-row" }, el("span", { class: "hint", text: "Colour them on the map" }), swatches(ps.map((p) => p.id))),
      el("div", { class: "card-actions" },
        el("button", { class: "btn primary", onclick: () => exportForLitmaps(ps.filter((p) => p.oa).map((p) => p.oa), "marginalia-papers") }, "Export for Litmaps (.bib)"),
        ps.length === 2 ? el("button", { class: "btn", onclick: () => startLink(ps[0].id, ps[1].id) }, "Link these two") : null,
        el("button", { class: "btn ghost", onclick: async () => { await setHidden(ps.map((p) => p.id), true); M.sel.clear(); toast("Hid " + ps.length + " papers from the map. Bring them back from “hidden” at the top."); } }, "Hide from map")),
      el("p", { class: "hint", text: "Shift-click papers to add or remove them. In Litmaps, choose Import and drop in the .bib file, then Explore Related Articles." }));
  }
  const p = M.sel.size === 1 && S.papers.get([...M.sel][0]);
  if (!p) return el("div", { class: "map-detail" },
    el("p", { class: "hint", text: "Click a paper to see how it connects. Click a line to see or write why two papers are linked. Shift-click to select several. Double-click a paper to open it." }),
    el("p", { class: "hint", text: "Lines come from the papers' own citations (OpenAlex): a solid line means one cites the other, a dashed line means they share references, and a thicker line is a link you made. Right-click a paper to give it a colour." }));

  const w = p.oa;
  const mine = edges.filter((e) => e.a === p.id || e.b === p.id);
  const other = (e) => S.papers.get(e.a === p.id ? e.b : e.a);
  return el("div", { class: "map-detail" },
    el("h3", { class: "select-all", title: "Click to select the whole title", text: nameOf(p) }),
    w ? el("div", { class: "ref-meta", text: workLine(w) }) : null,
    w && w.topic ? el("div", { class: "chips" }, el("span", { class: "chip static", text: w.topic.field || "" }), el("span", { class: "chip static", text: w.topic.name })) : null,
    matchBox(p),
    el("div", { class: "colour-row" }, el("span", { class: "hint", text: "Colour on the map" }), swatches([p.id])),
    el("div", { class: "card-actions" },
      el("button", { class: "btn primary", onclick: async () => { const { openPaper } = await import("./reader.js"); toggleMap(false); openPaper(p.id); } }, "Open"),
      el("button", { class: "btn", onclick: () => { M.linkFrom = p.id; renderMap(); } }, "Link to…"),
      el("button", { class: "btn", onclick: () => findInLitmaps(w, p.title) }, "Find in Litmaps"),
      w ? el("button", { class: "btn", onclick: () => exportForLitmaps([w], "litmaps-" + (w.title || "paper").replace(/[^\w]+/g, "-").slice(0, 40)) }, "Export .bib") : null,
      w ? el("button", { class: "btn ghost", onclick: () => openWork(w) }, "Paper page") : null,
      el("button", { class: "btn ghost", title: "Hide this paper from the map (it stays in your library)", onclick: async () => { await setHidden([p.id], true); M.sel.clear(); toast("Hidden from the map. Bring it back from “hidden” at the top."); } }, "Hide from map")),
    el("h4", { text: mine.length ? "Connections" : "No connections yet" }),
    ...mine.map((e) => {
      const q = other(e); if (!q) return null;
      const how = e.user && e.user.kind === "user" ? "Your link" : e.cites ? (e.cites.from === p.id ? "Cites" : "Cited by") : "Shares " + e.shared + " references with";
      return el("button", { class: "conn", onclick: () => { M.edge = e.key; renderMap(); } },
        el("span", { class: "conn-how", text: how }), el("span", { class: "conn-t", text: nameOf(q) }),
        e.user && e.user.reason ? el("span", { class: "conn-why", text: e.user.reason }) : el("span", { class: "conn-why faint", text: "No reason written yet" }));
    }),
    w ? el("button", { class: "linklike", onclick: () => { M.tab = "suggest"; M.recFilter = "all"; M.recVia = w.id; if (!M.recs) loadSuggestions(); renderMap(); } }, "Suggestions connected to this paper →") : null);
}

function matchBox(p) {
  if (p.sample && !p.oa) return el("p", { class: "hint", text: "This is Marginalia's built-in sample, not a published paper, so there's nothing to match it to. Real papers show their authors, year, journal and field here." });
  if (p.oa) return el("p", { class: "hint" }, "Matched on OpenAlex" + ({ doi: " by its DOI", arxiv: " by its arXiv id", title: " by its title", you: " (you chose this)" }[p.oa.by] || "") + ". ",
    el("button", { class: "linklike", onclick: () => askDoi(p) }, "Not this paper?"));
  const cands = p.oaCandidates || [];
  return el("div", { class: "matchbox" },
    el("p", { class: "hint", text: p.oaMiss ? "Couldn't match this PDF to a known paper by its title." + (cands.length ? " Is it one of these?" : "") : "Not matched yet." }),
    ...cands.map((c) => el("button", { class: "conn", onclick: () => setPaperMatch(p.id, { workId: c.id }) }, el("span", { class: "conn-t", text: c.title }), el("span", { class: "conn-why", text: [c.authors && c.authors.join(", "), c.year].filter(Boolean).join(" · ") }))),
    el("div", { class: "row-end", style: "justify-content:flex-start" },
      el("button", { class: "btn", onclick: () => askDoi(p) }, "Enter its DOI"),
      el("button", { class: "btn ghost", onclick: () => identifyPaper(p.id, { force: true }).then(renderMap, (e) => toast(e.message, true)) }, "Try again")));
}

function askDoi(p) {
  const inp = el("input", { type: "text", id: "doiInput", placeholder: "10.1234/abcd.5678 or a doi.org link" });
  const box = el("div", { class: "field" }, el("label", { for: "doiInput", text: "DOI for “" + p.title.slice(0, 60) + "”" }), inp,
    el("div", { class: "row-end" }, el("button", { class: "btn ghost", onclick: () => box.remove() }, "Cancel"),
      el("button", { class: "btn primary", onclick: async () => { const v = inp.value.trim(); if (!v) return; box.remove(); await setPaperMatch(p.id, { doi: v }); } }, "Match")));
  $(".map-detail").append(box); inp.focus();
}

/* ---------- side panel: a link and its reason ---------- */
function edgePane(e) {
  const A = S.papers.get(e.a), B = S.papers.get(e.b);
  const doc = e.user;
  const ta = el("textarea", { id: "reason-" + e.key.replace("|", "-"), rows: 4, maxlength: "1500", placeholder: "Why are these connected? e.g. B tests A's method on hip X-rays" });
  ta.value = (doc && doc.reason) || "";
  const status = el("span", { class: "hint" });
  const save = async () => {
    const reason = ta.value.trim();
    const reasonBy = ta.dataset.draft && reason === ta.dataset.draft ? "claude" : doc && doc.reason === reason ? doc.reasonBy : "you";
    await S.backend.put("links", linkId(e.a, e.b), { a: e.a, b: e.b, kind: (doc && doc.kind) || "auto", reason, reasonBy, ...byMe(), at: Date.now() });
    toast(reason ? "Reason saved." : "Saved.");
  };
  const draft = el("button", { class: "btn", onclick: () => draftReason(e, ta, status, draft) }, "Draft with Claude");
  return el("div", { class: "map-detail" },
    el("h3", { text: e.user && e.user.kind === "user" ? "Your link" : e.cites ? "Citation" : "Shared references" }),
    el("div", { class: "pair" },
      el("button", { class: "conn", onclick: () => { M.sel = new Set([A.id]); M.edge = null; renderMap(); } }, el("span", { class: "conn-t", text: A.title })),
      el("span", { class: "pair-how", text: e.cites ? (e.cites.from === A.id ? "cites ↓" : "is cited by ↓") : e.shared ? "shares " + e.shared + " references with" : "linked to" }),
      el("button", { class: "conn", onclick: () => { M.sel = new Set([B.id]); M.edge = null; renderMap(); } }, el("span", { class: "conn-t", text: B.title }))),
    el("div", { class: "field" }, el("label", { for: ta.id, text: "Reason" }), ta,
      el("div", { class: "row-end", style: "justify-content:space-between;align-items:center" }, status, el("span", { class: "row-end" }, S.claude.ready ? draft : null, el("button", { class: "btn primary", onclick: () => save() }, "Save")))),
    doc && doc.reasonBy === "claude" ? el("p", { class: "hint", text: "Drafted by Claude. Edit it so it says what you think." }) : null,
    doc && doc.kind === "user" ? el("button", { class: "btn ghost danger", onclick: async () => { M.edge = null; const { remove } = await import("./undo.js"); await remove("Removed the link", [["links", doc.id]]); } }, "Remove this link") : null);
}

function startLink(a, b) {
  const id = linkId(a, b);
  const cur = S.links.get(id);
  S.backend.put("links", id, { ...(cur || {}), a: cur ? cur.a : a, b: cur ? cur.b : b, kind: "user", reason: (cur && cur.reason) || "", reasonBy: (cur && cur.reasonBy) || null, ...byMe(), at: Date.now() })
    .then(() => { M.sel.clear(); M.edge = pairKey(a, b); M.tab = "details"; renderMap(); setTimeout(() => { const t = document.querySelector(".map-detail textarea"); if (t) t.focus(); }, 50); });
}

// Claude drafts a reason from what both papers are and what you've marked in them.
async function draftReason(e, ta, status, btn) {
  const A = S.papers.get(e.a), B = S.papers.get(e.b);
  const about = (p) => {
    const w = p.oa || {};
    const marks = [...S.anns.values()].filter((a) => a.paperId === p.id && (a.type === "important" || a.type === "thought")).slice(0, 8)
      .map((a) => "- " + (a.type === "thought" && a.note ? "Your thought: " + a.note + " (on: " + a.text.slice(0, 160) + ")" : "Marked important: " + a.text.slice(0, 220))).join("\n");
    return "Title: " + p.title + (w.year ? " (" + w.year + ")" : "") + (w.venue ? ", " + w.venue : "") + (w.topic ? "\nTopic: " + w.topic.name + " (" + w.topic.field + ")" : "") + (marks ? "\nWhat the reader marked:\n" + marks : "");
  };
  const facts = [e.cites ? "Paper " + (e.cites.from === A.id ? "A cites paper B" : "B cites paper A") + "." : null, e.shared ? "They share " + e.shared + " references." : null].filter(Boolean).join(" ");
  const prompt = "Two papers in a reader's library are linked on their map. In one or two plain sentences, say how they relate in a way that helps the reader: what one does with or against the other, or what they have in common that matters for the reader's goal. Be specific; don't restate the titles. If you can't tell, say what the reader should check.\n\n" +
    "Paper A\n" + about(A) + "\n\nPaper B\n" + about(B) + (facts ? "\n\nKnown: " + facts : "") +
    (S.brief.trim() ? "\n\nWhat the reader is researching: " + S.brief.trim() : "") + "\n\nPlain text only.";
  btn.disabled = true; status.textContent = "Claude is drafting…";
  const reqId = uid();
  // Once you type, Claude's draft stops overwriting the box.
  let typed = false; const onType = () => { typed = true; status.textContent = "Kept your text. Claude's draft was not applied."; };
  ta.addEventListener("input", onType, { once: true });
  const off = window.marginalia.claude.onEvent((ev) => { if (!typed && ev.reqId === reqId && ev.type === "text") ta.value = plain(ev.text); });
  try {
    const r = await window.marginalia.claude.ask({ reqId, system: "You help a researcher explain connections between papers, briefly and concretely.", prompt, ephemeral: true });
    if (typed) return;
    ta.removeEventListener("input", onType);
    if (r.ok) { ta.value = ta.dataset.draft = plain(r.text); status.textContent = "Claude's draft. Edit it if you like, then Save."; ta.focus(); }
    else status.textContent = r.message;
  } catch { status.textContent = "Claude couldn't draft this one."; }
  finally { off(); btn.disabled = false; }
}

/* ---------- side panel: suggestions ---------- */
const recKey = (r) => r.work.id || r.work.doi || r.work.title;
const allRecs = () => (M.recs ? [...M.recs.close, ...M.recs.related, ...M.recs.afield] : []);
function filteredRecs() {
  let list = M.recFilter === "all" ? allRecs().sort((a, b) => b.score - a.score) : (M.recs ? M.recs[M.recFilter] : []);
  if (M.recVia) list = list.filter((r) => r.via.includes(M.recVia));
  return list;
}

export async function loadSuggestions() {
  if (M.recBusy) return; M.recBusy = true; M.recStatus = "Matching your papers first…"; renderMap();
  try {
    await matchAll();
    M.recs = await computeSuggestions((s) => { M.recStatus = s; renderMap(); });
    M.recStatus = "";
  } catch (e) { M.recStatus = e.message; }
  finally { M.recBusy = false; renderMap(); }
}

function suggestPane() {
  const LABEL = { close: "Close", related: "Related", afield: "Further afield" };
  const BLURB = { close: "From the citations around your papers.", related: "Similar in content. Catches new papers nothing cites yet.", afield: "Outside your usual fields" + (M.recs && M.recs.home && M.recs.home.length ? " (" + M.recs.home.join(", ") + ")" : "") + ", but connected to your papers." };
  const head = el("div", { class: "pane-head" },
    el("div", { class: "chips", style: "flex:1" }, ...["all", "close", "related", "afield"].map((f) => el("button", { class: "chip", "aria-pressed": String(M.recFilter === f), onclick: () => { M.recFilter = f; renderMap(); } }, f === "all" ? "All" : LABEL[f], M.recs ? " " + (f === "all" ? allRecs().length : M.recs[f].length) : ""))),
    el("button", { class: "btn", disabled: M.recBusy ? true : null, onclick: () => { M.recs = null; loadSuggestions(); } }, M.recs ? "Refresh" : "Find suggestions"));
  const nodes = [head];
  if (M.recVia) { const p = [...S.papers.values()].find((q) => q.oa && q.oa.id === M.recVia); nodes.push(el("p", { class: "hint" }, "Only suggestions connected to “" + (p ? p.title.slice(0, 50) : "one paper") + "”. ", el("button", { class: "linklike", onclick: () => { M.recVia = null; renderMap(); } }, "Show all"))); }
  if (M.recFilter !== "all") nodes.push(el("p", { class: "hint", text: BLURB[M.recFilter] }));
  if (M.recStatus) nodes.push(el("p", { class: "hint", text: M.recStatus }));
  if (M.recs && M.recs.notes && M.recs.notes.length) nodes.push(el("p", { class: "hint err", text: M.recs.notes.join(" ") }));
  if (!M.recs && !M.recBusy) nodes.push(el("p", { class: "hint", text: "Suggestions come from OpenAlex (citations and fields) and Semantic Scholar (similar content). They don't use Claude." }));
  const list = filteredRecs();
  if (M.recs && !list.length && !M.recBusy) nodes.push(el("p", { class: "hint", text: "Nothing here yet. Add and match more papers for better suggestions." }));
  for (const r of list) nodes.push(recCard(r));
  return el("div", { class: "map-detail" }, ...nodes);
}

function recCard(r) {
  const k = recKey(r), w = r.work;
  const LABEL = { close: "Close", related: "Related", afield: "Further afield" };
  const card = el("div", { class: "rec" + (M.focusRec === k ? " focus" : ""), dataset: { kind: r.kind } },
    el("div", { class: "rec-top" }, el("span", { class: "rec-kind " + r.kind, text: LABEL[r.kind] }), r.field ? el("span", { class: "hint", text: r.field }) : null),
    el("div", { class: "rec-title", text: w.title }),
    el("div", { class: "ref-meta", text: workLine(w) + (w.cited ? " · cited " + w.cited + "×" : "") }),
    el("div", { class: "rec-why", text: r.why }),
    M.why[k] ? el("div", { class: "rec-claude", text: M.why[k] }) : null,
    el("div", { class: "card-actions" },
      inLibrary(w) ? el("span", { class: "badge", text: "In your library" })
        : M.addState[k] === "missing" ? el("button", { class: "btn small primary", title: "No free copy online. Open the paper's page, sign in through your university and download it: it goes straight into your library.", onclick: () => openWork(w) }, "Get it via Open")
        : el("button", { class: "btn small primary", disabled: M.addState[k] === "busy" ? true : null, title: "Find a free copy online and add it to your library", onclick: () => addWorkToLibrary(w, { onDone: (st) => { M.addState[k] = st; renderMap(); } }) }, M.addState[k] === "busy" ? "Finding a PDF…" : "Add to library"),
      el("button", { class: "btn ghost", title: "Save to References to follow up", onclick: () => saveSuggestion(w, r.why, r.kind) }, "★ Save"),
      el("button", { class: "btn ghost", onclick: () => findInLitmaps(w) }, "Litmaps"),
      el("button", { class: "btn ghost", onclick: () => openWork(w) }, "Open"),
      el("button", { class: "btn ghost", onclick: () => searchGoogle(w.title) }, "Google"),
      S.claude.ready && !M.why[k] ? el("button", { class: "btn ghost", title: "Ask Claude why this might matter to your research", onclick: (e) => whyItMatters(r, e.currentTarget) }, "Why might it matter?") : null,
      el("button", { class: "btn ghost danger", title: "Hide this suggestion", onclick: async () => { await dismiss(w); for (const f of ["close", "related", "afield"]) M.recs[f] = M.recs[f].filter((x) => recKey(x) !== k); renderMap(); } }, "Dismiss")));
  if (M.focusRec === k) requestAnimationFrame(() => card.scrollIntoView({ block: "center" }));
  return card;
}

async function whyItMatters(r, btn) {
  const k = recKey(r), w = r.work;
  const mine = libraryWorks().slice(0, 12).map(({ work }) => "- " + work.title + (work.topic ? " [" + work.topic.field + "]" : "")).join("\n");
  const prompt = "A researcher was suggested this paper:\n" + w.title + (w.year ? " (" + w.year + ")" : "") + (w.venue ? ", " + w.venue : "") + (r.field ? "\nField: " + r.field : "") + "\nWhy it was suggested: " + r.why +
    "\n\nPapers in their library:\n" + mine + (S.brief.trim() ? "\n\nWhat they're researching: " + S.brief.trim() : "") +
    "\n\nIn two or three plain sentences, say what this paper might offer their research, especially any idea or method that could transfer from its field. If it's probably not useful, say so. Don't invent details of the paper; reason from the title and field, and say when you're guessing. Plain text only.";
  btn.disabled = true; btn.textContent = "Thinking…";
  try {
    const r2 = await window.marginalia.claude.ask({ reqId: uid(), system: "You help a researcher judge whether a suggested paper is worth reading. Be brief and honest.", prompt, ephemeral: true });
    M.why[k] = r2.ok ? plain(r2.text) : r2.message;
  } catch { M.why[k] = "Claude couldn't answer that one."; }
  renderMap();
}

// Show one link (from search): select it and open its reason.
export function selectLink(linkDocId) {
  const l = S.links.get(linkDocId); if (!l) return;
  M.edge = pairKey(l.a, l.b); M.sel.clear(); M.tab = "details"; renderMap();
}

export function initMap() {
  $("#mapBtn").addEventListener("click", () => toggleMap());
}
