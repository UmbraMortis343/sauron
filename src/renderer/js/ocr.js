// Scanned papers. Pages that are only pictures (no text) are read with
// Tesseract on this computer, then a copy of the PDF is saved with an
// invisible text layer on those pages, the way "make searchable" works in
// Acrobat. From then on the paper behaves like any other: highlighting,
// search, citations, Claude and the map all see its text. The readable copy
// replaces the original in your library and syncs, so it's done once.
import { $, el, toast, hashBytes } from "./dom.js";
import { S, R } from "./state.js";

const MIN_CHARS = 20;          // fewer letters than this on a page = no real text
const AUTO_SHARE = 0.5;        // read it straight away when at least half the pages are scans
const vendor = (p) => new URL("../vendor/" + p, import.meta.url).href;

/* ---------- loading the engines (only when needed) ---------- */
const scripts = new Map();
function script(src) {
  if (!scripts.has(src)) scripts.set(src, new Promise((res, rej) => { const s = el("script", { src }); s.onload = res; s.onerror = () => rej(new Error("Couldn't load " + src)); document.head.append(s); }));
  return scripts.get(src);
}

let tess = null;
async function engine(onLog) {
  await script(vendor("tesseract/tesseract.min.js"));
  if (!tess) tess = window.Tesseract.createWorker("eng", 1, {
    workerPath: vendor("tesseract/worker.min.js"),
    corePath: vendor("tesseract/tesseract-core-simd-lstm.wasm.js"),
    langPath: vendor("tesseract").replace(/\/$/, ""),
    workerBlobURL: false, cacheMethod: "none", gzip: true,
    logger: (m) => onLog && onLog(m),
  }).catch((e) => { tess = null; throw e; });
  return tess;
}

/* ---------- which pages are scans ---------- */
async function pageNeedsOcr(page) {
  const tc = await page.getTextContent();
  const chars = tc.items.reduce((n, i) => n + i.str.replace(/\s+/g, "").length, 0);
  if (chars >= MIN_CHARS) return false;
  const ops = await page.getOperatorList();
  const O = pdfjsLib.OPS;
  return ops.fnArray.some((f) => f === O.paintImageXObject || f === O.paintJpegXObject || f === O.paintInlineImageXObject || f === O.paintImageMaskXObject);
}

export async function scannedPages(pdf) {
  const out = [];
  for (let i = 1; i <= pdf.numPages; i++) { try { if (await pageNeedsOcr(await pdf.getPage(i))) out.push(i); } catch {} }
  return out;
}

const CHECKED = "marginalia:scanChecked";   // paperId -> PDF file already found to have text throughout
const checked = () => { try { return JSON.parse(localStorage.getItem(CHECKED) || "{}"); } catch { return {}; } };

/* ---------- the banner over the paper ---------- */
const jobs = new Map();   // paperId -> { page, of, stop, done }

function bar() {
  let b = $("#ocrBar");
  if (!b) { b = el("div", { class: "ocr-bar", id: "ocrBar", role: "status", hidden: true }); $("#scroller").before(b); }
  return b;
}
export function renderOcrBar() {
  const b = bar(); const id = R.paperId; const p = id && S.papers.get(id);
  const job = id && jobs.get(id);
  if (!p || (!job && !p.ocrOffer)) { b.hidden = true; return; }
  b.hidden = false;
  if (job) {
    const pct = job.of ? Math.round(((job.page - 1 + (job.frac || 0)) / job.of) * 100) : 0;
    b.replaceChildren(
      el("span", { class: "ocr-spin", "aria-hidden": "true" }),
      el("span", { text: job.step || ("Scanned paper: reading page " + job.page + " of " + job.of + " on this computer…") }),
      el("span", { class: "ocr-prog" }, el("i", { style: "width:" + pct + "%" })),
      el("span", { class: "spacer" }),
      el("button", { class: "btn ghost small", type: "button", onclick: () => { job.stop = true; job.step = "Stopping…"; renderOcrBar(); } }, "Stop"));
    return;
  }
  const n = p.ocrOffer.pages.length;
  b.replaceChildren(
    el("span", { text: n === 1 ? "Page " + p.ocrOffer.pages[0] + " is a scanned image, so its text can't be selected or searched." : n + " pages are scanned images, so their text can't be selected or searched." }),
    el("span", { class: "spacer" }),
    el("button", { class: "btn small primary", type: "button", onclick: () => makeReadable(id, p.ocrOffer.pages) }, "Make readable"),
    el("button", { class: "btn ghost small", type: "button", onclick: async () => { const cur = S.papers.get(id); await S.backend.put("papers", id, { ...cur, ocrOffer: null, ocrSkip: Date.now() }); renderOcrBar(); } }, "Not now"));
}

// Called when a paper has opened: offer (or start) reading its scanned pages.
export async function checkScanned(id, pdf) {
  const p = S.papers.get(id);
  if (!p || p.sample || p.ocr || p.ocrSkip || jobs.has(id) || S.canWrite === false) { renderOcrBar(); return; }
  const seen = checked(); if (seen[id] === p.ref) { renderOcrBar(); return; }   // this file was checked before
  const pages = await scannedPages(pdf);
  if (R.paperId !== id) return;
  if (!pages.length) { seen[id] = p.ref; try { localStorage.setItem(CHECKED, JSON.stringify(seen)); } catch {} renderOcrBar(); return; }
  if (pages.length / pdf.numPages >= AUTO_SHARE) makeReadable(id, pages);
  else { await S.backend.put("papers", id, { ...S.papers.get(id), ocrOffer: { pages, at: Date.now() } }); renderOcrBar(); }
}

/* ---------- reading the pages and writing the text layer ---------- */
export async function makeReadable(id, pages) {
  if (jobs.has(id)) return;
  const job = { page: 1, of: pages.length, stop: false, frac: 0, step: "Getting the text reader ready…" };
  jobs.set(id, job); renderOcrBar();
  const tick = () => { if (R.paperId === id) renderOcrBar(); };
  let pdf = null;
  try {
    const p0 = S.papers.get(id);
    const bytes = await S.backend.loadPdf(p0.ref);
    if (!bytes) throw new Error("the PDF isn't on this computer yet");
    pdf = await pdfjsLib.getDocument({ data: new Uint8Array(bytes).slice(), isEvalSupported: false }).promise;
    const w = await engine((m) => { if (m.status === "recognizing text") { job.frac = m.progress || 0; tick(); } });
    job.step = null;

    const found = [];   // { page, words: [{ text, quad }] }
    for (let i = 0; i < pages.length; i++) {
      if (job.stop) throw Object.assign(new Error("stopped"), { stopped: true });
      job.page = i + 1; job.frac = 0; tick();
      const page = await pdf.getPage(pages[i]);
      const base = page.getViewport({ scale: 1 });
      const scale = Math.min(4, Math.max(1.5, 3000 / Math.max(base.width, base.height)));   // about 280 dpi on a letter page
      const vp = page.getViewport({ scale });
      const canvas = document.createElement("canvas"); canvas.width = Math.ceil(vp.width); canvas.height = Math.ceil(vp.height);
      const ctx = canvas.getContext("2d", { willReadFrequently: true }); ctx.fillStyle = "#fff"; ctx.fillRect(0, 0, canvas.width, canvas.height);
      await page.render({ canvasContext: ctx, viewport: vp }).promise;
      const { data } = await w.recognize(canvas, {}, { blocks: true, text: false });
      const words = [];
      for (const seg of readingOrder(data.blocks || [], canvas.width)) for (const wd of seg) {
        const t = (wd.text || "").trim(); if (!t || wd.confidence < 20) continue;
        if (!/[\p{L}\p{N}]/u.test(t) && wd.confidence < 70) continue;   // specks read as "." or ","
        const { x0, y0, x1, y1 } = wd.bbox;
        words.push({ text: t, bl: vp.convertToPdfPoint(x0, y1), br: vp.convertToPdfPoint(x1, y1), tl: vp.convertToPdfPoint(x0, y0) });
      }
      found.push({ page: pages[i], words });
      canvas.width = canvas.height = 0;
    }
    job.step = "Saving the readable copy…"; job.page = pages.length; job.frac = 1; tick();
    const out = await withTextLayer(bytes, found);
    const cur = S.papers.get(id); if (!cur) return;
    const hash = await hashBytes(out);
    const ref = await S.backend.storePdf(out, hash);
    const words = found.reduce((n, f) => n + f.words.length, 0);
    await S.backend.put("papers", id, { ...cur, ref, size: out.byteLength, origRef: cur.origRef || cur.ref, ocr: { at: Date.now(), pages: pages.length, words, engine: "tesseract-eng" }, ocrOffer: null, ocrSkip: null, oaMiss: null });
    if (cur.ref !== ref) S.backend.deletePdf(cur.ref).catch(() => {});
    jobs.delete(id);
    await afterReadable(id);
    toast(words ? "Done: " + words.toLocaleString() + " words on " + pages.length + " page" + (pages.length > 1 ? "s" : "") + " are now selectable and searchable." : "Read the scanned pages, but found no words on them.");
  } catch (e) {
    jobs.delete(id);
    if (!e.stopped) toast("Couldn't make this paper readable: " + e.message, true);
    else toast("Stopped. Use \"Make readable\" to try again.");
    if (e.stopped) { const cur = S.papers.get(id); if (cur) await S.backend.put("papers", id, { ...cur, ocrOffer: { pages, at: Date.now() } }); }
  } finally {
    if (pdf) pdf.destroy();
    tick();
  }
}

// The new text is in the PDF now: reopen it where you were, and refresh what read the old (empty) text.
async function afterReadable(id) {
  const { forgetText, identifyPaper } = await import("./scholar.js");
  forgetText(id);
  if (R.paperId === id) {
    const sc = $("#scroller"); const frac = sc.scrollTop / Math.max(1, sc.scrollHeight);
    const { openPaper } = await import("./reader.js");
    await openPaper(id);
    await new Promise((r) => setTimeout(r, 50)); sc.scrollTop = frac * sc.scrollHeight;
  }
  const { reindexPaper } = await import("./library.js");
  await reindexPaper(id);
  const p = S.papers.get(id);
  if (p && !p.oa) identifyPaper(id, { force: true }).catch(() => {});
}

// Reading order for two-column pages. The OCR engine sometimes runs a line
// straight across both columns, so lines are cut wherever there's a wide gap,
// then read: left column, then right, between any full-width parts (title,
// wide figure captions). Keeps search snippets and Claude's copy in order.
function readingOrder(blocks, pageW) {
  const segs = [];
  for (const b of blocks) for (const para of b.paragraphs || []) for (const line of para.lines || []) {
    const ws = (line.words || []).filter((w) => (w.text || "").trim());
    if (!ws.length) continue;
    const h = Math.max(1, line.bbox.y1 - line.bbox.y0);
    let cur = [ws[0]];
    for (let i = 1; i < ws.length; i++) {
      if (ws[i].bbox.x0 - ws[i - 1].bbox.x1 > h * 1.2) { segs.push(cur); cur = []; }
      cur.push(ws[i]);
    }
    segs.push(cur);
  }
  const box = (seg) => ({ x0: Math.min(...seg.map((w) => w.bbox.x0)), x1: Math.max(...seg.map((w) => w.bbox.x1)), y0: Math.min(...seg.map((w) => w.bbox.y0)) });
  const items = segs.map((seg) => ({ seg, b: box(seg) })).sort((p, q) => p.b.y0 - q.b.y0);
  const col = (it) => ((it.b.x0 + it.b.x1) / 2 < pageW / 2 ? 0 : 1);
  const out = []; let band = [];
  const flush = () => { band.sort((p, q) => col(p) - col(q) || p.b.y0 - q.b.y0); out.push(...band.map((it) => it.seg)); band = []; };
  for (const it of items) { if (it.b.x1 - it.b.x0 > pageW * 0.6) { flush(); out.push(it.seg); } else band.push(it); }
  flush();
  return out;
}

// Write each word as invisible text over where it appears on the page.
async function withTextLayer(bytes, found) {
  await script(vendor("pdf-lib/pdf-lib.min.js"));
  const L = window.PDFLib;
  const doc = await L.PDFDocument.load(bytes, { ignoreEncryption: true, updateMetadata: false });
  if (doc.isEncrypted) throw new Error("the PDF is locked by its publisher, so text can't be added to it");
  const font = await doc.embedFont(L.StandardFonts.Helvetica);
  const ok = new Map();
  const encodable = (s) => [...s].map((c) => {
    if (!ok.has(c)) { try { font.encodeText(c); ok.set(c, true); } catch { ok.set(c, false); } }
    return ok.get(c) ? c : ({ "ﬁ": "fi", "ﬂ": "fl", "ﬀ": "ff", "ﬃ": "ffi", "ﬄ": "ffl" }[c] || "?");
  }).join("");
  for (const { page: n, words } of found) {
    if (!words.length) continue;
    const page = doc.getPage(n - 1);
    const key = page.node.newFontDictionary(font.name, font.ref);
    const ops = [L.pushGraphicsState(), L.beginText(), L.setTextRenderingMode(L.TextRenderingMode.Invisible)];
    for (const w of words) {
      const text = encodable(w.text);
      const [bx, by] = w.bl, [rx, ry] = w.br, [tx, ty] = w.tl;
      const width = Math.hypot(rx - bx, ry - by), height = Math.hypot(tx - bx, ty - by);
      if (width < 0.5 || height < 0.5) continue;
      const size = height;
      const natural = font.widthOfTextAtSize(text, size); if (!natural) continue;
      const angle = Math.atan2(ry - by, rx - bx);
      // the baseline sits a little above the bottom of the word's box (room for descenders)
      const ux = (tx - bx) / height, uy = (ty - by) / height;
      const x = bx + ux * height * 0.2, y = by + uy * height * 0.2;
      ops.push(L.setFontAndSize(key, size), L.setCharacterSqueeze(Math.max(10, Math.min(400, (width / natural) * 100))),
        L.rotateAndSkewTextRadiansAndTranslate(angle, 0, 0, x, y), L.showText(font.encodeText(text)));
    }
    ops.push(L.endText(), L.popGraphicsState());
    page.pushOperators(...ops);
  }
  return doc.save();
}

export const ocrRunning = (id) => jobs.has(id);

// From the paper's menu: read whichever pages have no text.
export async function readScannedPages(id) {
  const p = S.papers.get(id); if (!p) return;
  if (jobs.has(id)) return toast("Already reading this one.");
  const bytes = await S.backend.loadPdf(p.ref); if (!bytes) return toast("This PDF isn't on this computer yet.", true);
  const pdf = await pdfjsLib.getDocument({ data: new Uint8Array(bytes), isEvalSupported: false }).promise;
  let pages; try { pages = await scannedPages(pdf); } finally { pdf.destroy(); }
  if (!pages.length) return toast("Every page of this paper already has text you can select.");
  if (R.paperId !== id) { const { openPaper } = await import("./reader.js"); await openPaper(id); }
  makeReadable(id, pages);
}
