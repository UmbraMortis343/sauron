// The reader: opening a PDF, rendering pages lazily with pdf.js, drawing
// highlights, and turning a text selection into an annotation.
import { $, $$, el, uid, toast } from "./dom.js";
import { S, R, byMe, whoWrote } from "./state.js";
import { markTerms, glossFor, closeAllPanels } from "./glossary.js";
import { renderAll, renderWelcome, setPane, setTab } from "./views.js";
import { openThread, threadCount, threadIdFor } from "./discuss.js";
import { identifyPaper } from "./scholar.js";
import { noteDone } from "./guide.js";
import { applyFind } from "./search.js";
import { checkScanned, renderOcrBar } from "./ocr.js";

/* ---------- open / close ---------- */
export function closeReader() {
  R.token++;
  if (R.pdf && R.pdf.destroy) R.pdf.destroy();
  R.pdf = null; R.pdfFor = null; R.paperId = null; R.pages = []; S.cur = null;
  $("#pages").replaceChildren(); $("#readerBar").hidden = true; renderOcrBar();
  renderWelcome();
}

export async function openPaper(id) {
  const p = S.papers.get(id);
  if (!p) { S.pendingOpen = id; return; }
  S.pendingOpen = null; noteDone("opened");
  const token = ++R.token; S.cur = id; R.paperId = id; R.pages = []; closeAllPanels(true);
  try { localStorage.setItem("marginalia:last", id); } catch {}
  $("#readerBar").hidden = false; $("#paperTitle").textContent = p.title; $("#pageNo").textContent = "";
  $("#pages").replaceChildren(el("div", { class: "loading", text: "Opening " + p.title + "…" })); renderOcrBar();
  setPane("read"); renderAll();

  let bytes;
  try { bytes = await S.backend.loadPdf(p.ref); if (!bytes) throw new Error("This PDF isn't on this computer yet. If you added it on your other computer, check that sync is signed in and you're online, then open it again."); }
  catch (e) { if (token === R.token) $("#pages").replaceChildren(el("div", { class: "loading", text: e.message || "Couldn't open this PDF." })); return; }
  if (token !== R.token) return;

  let pdf;
  try { pdf = await pdfjsLib.getDocument({ data: new Uint8Array(bytes), isEvalSupported: false }).promise; }
  catch { $("#pages").replaceChildren(el("div", { class: "loading", text: "This file couldn't be read as a PDF." })); return; }
  if (token !== R.token) { pdf.destroy(); return; }
  if (R.pdf && R.pdf.destroy) R.pdf.destroy();
  R.pdf = pdf; R.pdfFor = id;   // which paper this file is (R.paperId changes before the file has loaded)

  // Every page starts at page 1's size, so a long PDF shows at once; the real sizes
  // (if any differ) are filled in just after, and each page is loaded when it's needed.
  const first = await pdf.getPage(1); if (token !== R.token) return;
  const vp1 = first.getViewport({ scale: 1 });
  const pages = [];
  for (let i = 1; i <= pdf.numPages; i++) {
    const node = el("div", { class: "page", dataset: { page: i } }, el("span", { class: "num", text: i }));
    const hl = el("div", { class: "hlLayer" }); node.append(hl);
    pages.push({ num: i, page: i === 1 ? first : null, w: vp1.width, h: vp1.height, el: node, hlLayer: hl, canvas: null, textLayer: null, renderedScale: 0, busy: false, text: "" });
  }
  R.pages = pages;
  $("#pages").replaceChildren(...pages.map((pg) => pg.el));
  if (R.fit) fitWidth(); else layout();
  if (R.observer) R.observer.disconnect();
  R.observer = new IntersectionObserver((entries) => {
    for (const e of entries) {
      const pg = pages[+e.target.dataset.page - 1];
      pg.visible = e.isIntersecting;
      if (e.isIntersecting) renderPage(pg);
    }
  }, { root: $("#scroller"), rootMargin: "600px 0px" });
  pages.forEach((pg) => R.observer.observe(pg.el));
  refreshHighlights(); updatePageNo();
  $("#scroller").scrollTop = 0;
  sizePages(pdf, pages, token);
  // Quietly match the paper to OpenAlex (for the map and references). Remembered, so it happens once.
  if (!p.oa) setTimeout(() => { if (R.paperId === id) identifyPaper(id).catch(() => {}); }, 1500);
  // Pages that are only scanned images: offer to make them readable (or just do it, for a scanned paper).
  setTimeout(() => { if (R.paperId === id && R.pdf === pdf) checkScanned(id, pdf).catch((e) => console.warn("scan check", e)); }, 400);
}

/* ---------- zoom + rendering ---------- */
export function fitWidth() {
  if (!R.pages.length) return;
  const avail = $("#scroller").clientWidth - (innerWidth < 760 ? 16 : 72);
  R.scale = Math.max(0.4, Math.min(2.6, avail / R.pages[0].w)); R.fit = true; layout();
}
export function setZoom(s) { if (!R.pages.length) return; R.scale = Math.max(0.4, Math.min(3, s)); R.fit = false; layout(); }
export const zoomBy = (f) => setZoom(R.scale * f);

function layout() {
  $("#zoomVal").textContent = Math.round(R.scale * 100) + "%";
  for (const pg of R.pages) {
    pg.el.style.width = (pg.w * R.scale) + "px"; pg.el.style.height = (pg.h * R.scale) + "px";
    if (pg.visible) renderPage(pg);
  }
}

// Load a page's details from the PDF (once).
export async function pageObj(pg) {
  if (!pg.page) {
    pg.page = await R.pdf.getPage(pg.num);
    const vp = pg.page.getViewport({ scale: 1 });
    if (Math.abs(vp.width - pg.w) > 0.5 || Math.abs(vp.height - pg.h) > 0.5) { pg.w = vp.width; pg.h = vp.height; pg.el.style.width = (pg.w * R.scale) + "px"; pg.el.style.height = (pg.h * R.scale) + "px"; }
  }
  return pg.page;
}

// Pages of a different size than page 1 (a landscape table, a fold-out figure): fix them in the background.
async function sizePages(pdf, pages, token) {
  for (let i = 1; i < pages.length; i++) {
    if (token !== R.token) return;
    if (!pages[i].page) { try { await pageObj(pages[i]); } catch { return; } }
    if (i % 25 === 0) await new Promise((r) => setTimeout(r, 0));   // stay responsive
  }
}

// Only pages near where you're reading keep their drawing; the rest are let go,
// so a 300-page PDF doesn't hold hundreds of page images in memory.
const KEEP = 12;
function evictFarPages() {
  const drawn = R.pages.filter((p) => p.canvas && !p.busy);
  if (drawn.length <= KEEP) return;
  const cur = currentPage();
  drawn.sort((a, b) => Math.abs(b.num - cur) - Math.abs(a.num - cur));
  for (const pg of drawn.slice(0, drawn.length - KEEP)) {
    if (pg.visible || Math.abs(pg.num - cur) < 4) continue;
    if (pg.textLayer && pg.textLayer.contains(getSelection().anchorNode)) continue;
    pg.canvas.width = pg.canvas.height = 0; pg.canvas.remove(); pg.canvas = null;
    if (pg.textLayer) { pg.textLayer.remove(); pg.textLayer = null; }
    pg.renderedScale = 0;
  }
}
function currentPage() {
  const sc = $("#scroller"); const mid = sc.getBoundingClientRect().top + sc.clientHeight / 3;
  let cur = 1; for (const pg of R.pages) if (pg.el.getBoundingClientRect().top <= mid) cur = pg.num; else break;
  return cur;
}

async function renderPage(pg) {
  if (pg.busy || pg.renderedScale === R.scale || !R.pdf) return;
  pg.busy = true; const scale = R.scale; const token = R.token;
  try {
    await pageObj(pg); if (token !== R.token) return;
    const vp = pg.page.getViewport({ scale });
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const canvas = el("canvas"); canvas.width = Math.floor(vp.width * dpr); canvas.height = Math.floor(vp.height * dpr);
    canvas.style.width = "100%"; canvas.style.height = "100%";
    await pg.page.render({ canvasContext: canvas.getContext("2d"), viewport: vp, transform: dpr !== 1 ? [dpr, 0, 0, dpr, 0, 0] : null }).promise;
    if (token !== R.token) return;
    if (pg.canvas) pg.canvas.replaceWith(canvas); else pg.el.prepend(canvas);
    pg.canvas = canvas;
    if (!pg.tc) { pg.tc = await pg.page.getTextContent(); pg.text = pg.tc.items.map((i) => i.str + (i.hasEOL ? "\n" : "")).join(""); }
    const tl = el("div", { class: "textLayer" }); tl.style.setProperty("--scale-factor", scale);
    await pdfjsLib.renderTextLayer({ textContentSource: pg.tc, container: tl, viewport: vp, textDivs: [] }).promise;
    if (token !== R.token) return;
    if (pg.textLayer) pg.textLayer.replaceWith(tl); else pg.el.append(tl);
    // pdf.js's trick for selecting in columns: while you drag, a block behind the text
    // catches the pointer in the gaps, so the selection doesn't jump to the other column.
    tl.append(el("div", { class: "endOfContent" }));
    pg.textLayer = tl; markTerms(tl); applyFind(pg);
    pg.renderedScale = scale;
  } catch (e) { console.warn("page render", e); }
  finally { pg.busy = false; }
  evictFarPages();
  if (pg.visible && pg.renderedScale !== R.scale) renderPage(pg);
}

export function updatePageNo() {
  if (!R.pages.length) return;
  $("#pageNo").textContent = "p. " + currentPage() + " / " + R.pages.length;
}

/* ---------- highlights ---------- */
// Boxes are stored as fractions of the page, so zooming never needs a redraw.
export function refreshHighlights() {
  if (!R.pages.length) return;
  for (const pg of R.pages) pg.hlLayer.replaceChildren();
  $$(".thoughtPin").forEach((n) => n.remove());
  for (const a of S.anns.values()) {
    if (a.paperId !== R.paperId) continue;
    const done = a.type === "lookup" && !!glossFor(a.term || a.text);
    let pinned = false;
    const nThread = threadCount(threadIdFor({ annId: a.id }));
    for (const r of a.rects || []) {
      const pg = R.pages[r.p - 1]; if (!pg) continue;
      pg.hlLayer.append(el("div", { class: "hl " + a.type + (done ? " done" : ""), dataset: { ann: a.id }, style: `left:${r.x * 100}%;top:${r.y * 100}%;width:${r.w * 100}%;height:${r.h * 100}%` }));
      if ((nThread || a.type === "thought") && !pinned) {
        pinned = true;
        const last = a.rects.filter((q) => q.p === r.p).at(-1);
        const style = `left:${(last.x + last.w) * 100}%;top:${(last.y + last.h / 2) * 100}%`;
        if (nThread) {
          const pin = el("button", { class: "thoughtPin chatPin", "aria-label": "Open discussion (" + nThread + ")", title: "Discussion · " + nThread, style, onclick: () => openThread({ annId: a.id }) });
          pin.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4"><path d="M5 5h14v10H9l-4 4z"/></svg>';
          pg.el.append(pin);
        } else pg.el.append(el("button", { class: "thoughtPin", "aria-label": "Open thought", title: a.note || "Thought", style, onclick: () => focusAnnotation(a.id, false) }, "✎"));
      }
    }
  }
  // references you saved from this paper: a small star by the citation
  for (const r of S.refs.values()) {
    if (r.paperId !== R.paperId || !r.rect) continue;
    const pg = R.pages[r.rect.p - 1]; if (!pg) continue;
    pg.hlLayer.append(el("div", { class: "refMark" + (r.status === "done" ? " done" : ""), dataset: { ref: r.id }, title: (r.work ? r.work.title : r.raw || "") + (r.status === "done" ? " (followed up)" : " (saved to follow up)"),
      style: `left:${r.rect.x * 100}%;top:${r.rect.y * 100}%;width:${r.rect.w * 100}%;height:${r.rect.h * 100}%` }));
  }
}

export function scrollToAnn(id) {
  const a = S.anns.get(id); if (!a || !a.rects || !a.rects.length) return;
  const pg = R.pages[a.rects[0].p - 1]; if (!pg) return;
  const sc = $("#scroller");
  const top = pg.el.offsetTop + a.rects[0].y * pg.el.offsetHeight - sc.clientHeight * 0.3;
  sc.scrollTo({ top, behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" });
  setTimeout(() => { $$(`.hl[data-ann="${id}"]`).forEach((h) => { h.classList.remove("flash"); void h.offsetWidth; h.classList.add("flash"); }); }, 350);
}

export async function gotoAnn(id) {
  const a = S.anns.get(id); if (!a) return;
  if (a.paperId !== R.paperId) { await openPaper(a.paperId); await new Promise((r) => setTimeout(r, 150)); }
  setPane("read"); scrollToAnn(id);
}

export function focusAnnotation(id, scroll = true) {
  S.focusAnn = id; S.filter = "all"; setTab("notes");
  if (innerWidth < 760) setPane("inspect");
  requestAnimationFrame(() => { const c = $(`.card[data-id="${id}"]`); if (c) c.scrollIntoView({ block: "center" }); });
  if (scroll) scrollToAnn(id);
}

/* ---------- selection → annotation ---------- */
let SEL = null;
let thoughtOpen = null;

function readSelection() {
  const sel = getSelection(); if (!sel.rangeCount || sel.isCollapsed) return null;
  const range = sel.getRangeAt(0);
  const host = range.commonAncestorContainer.nodeType === 1 ? range.commonAncestorContainer : range.commonAncestorContainer.parentElement;
  if (!host || !host.closest("#pages")) return null;
  const text = sel.toString().replace(/\s+/g, " ").trim(); if (!text) return null;
  const raw = [];
  for (const r of range.getClientRects()) {
    if (r.width < 2 || r.height < 1) continue;   // line-break markers and empty pieces
    const cx = r.left + r.width / 2, cy = r.top + r.height / 2;
    const pg = R.pages.find((p) => { const b = p.el.getBoundingClientRect(); return cx >= b.left && cx <= b.right && cy >= b.top && cy <= b.bottom; });
    if (!pg) continue;
    const b = pg.el.getBoundingClientRect();
    const q = { p: pg.num, x: (r.left - b.left) / b.width, y: (r.top - b.top) / b.height, w: r.width / b.width, h: r.height / b.height };
    if (q.h > 0.08 || q.w > 0.98) continue;   // skip whole-container boxes
    raw.push(q);
  }
  if (!raw.length) return null;
  raw.sort((a, b) => a.p - b.p || a.y - b.y || a.x - b.x);
  const rects = [];   // merge boxes on the same line
  for (const q of raw) {
    const l = rects.at(-1);
    if (l && l.p === q.p && Math.abs((l.y + l.h / 2) - (q.y + q.h / 2)) < Math.min(l.h, q.h) * 0.6 && q.x <= l.x + l.w + 0.015) {
      const x = Math.min(l.x, q.x), r = Math.max(l.x + l.w, q.x + q.w), y = Math.min(l.y, q.y), bt = Math.max(l.y + l.h, q.y + q.h);
      Object.assign(l, { x, y, w: r - x, h: bt - y });
    } else rects.push({ ...q });
  }
  // Even heights: a superscript, a formula or a bigger font on one line shouldn't make that line's
  // highlight taller than the rest. Lines far from the usual height are trimmed to it, keeping the bottom.
  const hs = rects.map((r) => r.h).sort((a, b) => a - b), med = hs[Math.floor(hs.length / 2)];
  if (rects.length > 1) for (const r of rects) if (r.h > med * 1.25 || r.h < med * 0.75) { const bottom = r.y + r.h; r.h = med; r.y = bottom - med; }
  rects.forEach((r) => { for (const k of ["x", "y", "w", "h"]) r[k] = Math.round(r[k] * 10000) / 10000; });
  const pg = R.pages[rects[0].p - 1];
  let context = "";
  if (pg && pg.text) {
    const flat = pg.text.replace(/\s+/g, " "); const i = flat.toLowerCase().indexOf(text.toLowerCase().slice(0, 60));
    if (i >= 0) context = (i > 200 ? "…" : "") + flat.slice(Math.max(0, i - 200), i + text.length + 200).trim() + (i + text.length + 200 < flat.length ? "…" : "");
  }
  const list = range.getClientRects();
  const box = list[list.length - 1] || range.getBoundingClientRect();
  const first = list[0] || box;
  return { text, rects, context, box, first };
}

const tools = el("div", { class: "seltools", role: "toolbar", "aria-label": "Annotate selection", hidden: true },
  el("button", { onclick: () => annotate("important"), title: "Mark as important (1)" }, el("span", { class: "sw", style: "background:var(--imp)" }), "Important", el("kbd", { text: "1" })),
  el("button", { onclick: () => annotate("lookup"), title: "Add to your to-research list (2)" }, el("span", { class: "sw", style: "background:var(--look)" }), "Look up", el("kbd", { text: "2" })),
  el("button", { onclick: () => openThoughtBox(), title: "Write a thought about this (3)" }, el("span", { class: "sw", style: "background:var(--thought)" }), "Thought", el("kbd", { text: "3" })),
  el("button", { onclick: () => discussSelection(), title: "Discuss this passage with Claude (4)" }, el("span", { class: "sw", style: "background:var(--disc)" }), "Discuss", el("kbd", { text: "4" })));

// Highlight in the Discuss colour and open its thread, ready to type.
export async function discussSelection() {
  const id = await annotate("discuss");
  if (id) openThread({ annId: id });
}
tools.addEventListener("mousedown", (e) => e.preventDefault());   // keep the selection when clicking

export const toolsVisible = () => !tools.hidden;
export const thoughtBoxOpen = () => !!thoughtOpen;

function showTools() {
  if (S.canWrite === false || !R.paperId) return hideTools();
  SEL = readSelection(); if (!SEL) return hideTools();
  tools.hidden = false;
  const tw = tools.offsetWidth, th = tools.offsetHeight;
  let x = SEL.first.left, y = SEL.first.top - th - 8;
  if (y < 56) y = SEL.box.bottom + 8;
  x = Math.max(8, Math.min(innerWidth - tw - 8, x));
  tools.style.left = x + "px"; tools.style.top = y + "px";
}
export function hideTools() { tools.hidden = true; }

export async function annotate(type, note = "") {
  const s = SEL || readSelection(); if (!s || !R.paperId) return;
  const id = uid();
  const doc = { paperId: R.paperId, type, text: s.text.slice(0, 1500), note, rects: s.rects, page: s.rects[0].p, y: s.rects[0].y, context: s.context.slice(0, 700), ...byMe(), at: Date.now() };
  if (type === "lookup") doc.term = s.text.length <= 80 ? s.text.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, "") : s.text.slice(0, 80);
  getSelection().removeAllRanges(); hideTools(); closeThoughtBox(); SEL = null;
  try { await S.backend.put("annotations", id, doc); } catch { toast("Couldn't save that highlight.", true); return null; }
  if (type === "lookup") {
    if (glossFor(doc.term)) toast("“" + doc.term + "” is already in your glossary. Hover it to read the definition.");
    else toast(s.text.length > 80 ? "Added to your to-research list. Look-up works best on a word or short phrase." : "Added “" + doc.term + "” to your to-research list.");
  }
  return id;
}

export function openThoughtBox() {
  const s = SEL || readSelection(); if (!s) return; SEL = s; hideTools();
  const ta = el("textarea", { id: "thoughtText", rows: 3, placeholder: "What are you thinking here?", maxlength: "4000" });
  const box = el("div", { class: "thoughtBox", role: "dialog", "aria-label": "Add a thought" },
    el("q", { text: s.text }), ta,
    el("div", { class: "row-end" },
      el("button", { class: "btn ghost", onclick: closeThoughtBox }, "Cancel"),
      S.claude.ready ? el("button", { class: "btn", title: "Save the thought and ask Claude what it makes of it", onclick: async () => {
        const note = ta.value.trim();
        const id = await annotate("thought", note);
        if (id) { focusAnnotation(id, false); openThread({ annId: id }, { ask: note || "What do you make of this passage?" }); }
      } }, "Save and ask Claude") : null,
      el("button", { class: "btn primary", onclick: () => annotate("thought", ta.value.trim()) }, "Save thought")));
  ta.addEventListener("keydown", (e) => {
    if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) annotate("thought", ta.value.trim());
    if (e.key === "Escape") closeThoughtBox();
  });
  document.body.append(box); thoughtOpen = box;
  const w = box.offsetWidth, h = box.offsetHeight;
  const x = Math.max(8, Math.min(innerWidth - w - 8, s.first.left));
  let y = s.box.bottom + 8; if (y + h > innerHeight - 8) y = Math.max(56, s.first.top - h - 8);
  box.style.left = x + "px"; box.style.top = y + "px"; ta.focus();
}
export function closeThoughtBox() { if (thoughtOpen) { thoughtOpen.remove(); thoughtOpen = null; } }

export function initReaderEvents() {
  document.body.append(tools);
  // While a selection is being dragged, the text layer under the pointer fills its gaps (see .endOfContent).
  const pagesEl = $("#pages");
  pagesEl.addEventListener("pointerdown", (e) => {
    if (e.button !== 0) return;
    const tl = e.target.closest && e.target.closest(".textLayer"); if (!tl) return;
    const end = tl.querySelector(".endOfContent"); if (end) end.classList.add("active");
  });
  const release = () => { for (const n of pagesEl.querySelectorAll(".endOfContent.active")) n.classList.remove("active"); };
  document.addEventListener("pointerup", release); window.addEventListener("blur", release);
  let selTimer;
  document.addEventListener("selectionchange", () => {
    clearTimeout(selTimer);
    if (getSelection().isCollapsed) { if (!thoughtOpen) hideTools(); return; }
    selTimer = setTimeout(showTools, 260);
  });
  document.addEventListener("pointerup", (e) => {
    if (e.target.closest && e.target.closest(".seltools,.thoughtBox")) return;
    setTimeout(() => { if (!getSelection().isCollapsed) showTools(); }, 10);
  });
  let scrollT;
  $("#scroller").addEventListener("scroll", () => {
    cancelAnimationFrame(scrollT); scrollT = requestAnimationFrame(updatePageNo);
    if (!tools.hidden && SEL) hideTools();
  }, { passive: true });
  let resizeT;
  addEventListener("resize", () => { clearTimeout(resizeT); resizeT = setTimeout(() => { if (R.fit) fitWidth(); }, 150); });
  $("#zoomIn").addEventListener("click", () => zoomBy(1.15));
  $("#zoomOut").addEventListener("click", () => zoomBy(1 / 1.15));
  $("#zoomFit").addEventListener("click", fitWidth);
}
