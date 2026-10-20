// Right-click a citation like "[11]" while reading to see what it points to and
// save it for later. Saved references (and saved suggestions from the paper
// map) live in the "refs" collection and show in the To research tab.
import { $, el, toast, searchGoogle, hashText } from "./dom.js";
import { S, R, byMe, whoWrote } from "./state.js";
import { bibliography, findAuthorYear, resolveEntry, findInLitmaps, openWork, workLine, identifyPaper, addWorkToLibrary, inLibrary } from "./scholar.js";

let menu = null;
export const refMenuOpen = () => !!menu;
export function closeRefMenu() { if (menu) { menu.remove(); menu = null; } }

/* ---------- what was clicked ---------- */
// Look around the click for "[3, 11–13]" style citations, then "(Smith et al., 2020)".
function citationAt(x, y) {
  const caret = document.caretRangeFromPoint ? document.caretRangeFromPoint(x, y) : null;
  if (!caret || caret.startContainer.nodeType !== 3) return null;
  const node = caret.startContainer;
  const layer = node.parentElement && node.parentElement.closest(".textLayer");
  if (!layer) return null;
  // Citations are often split into many pieces ("[", "12", ", ", "15", ",", "21", "]"),
  // sometimes across a line break, so read the text around the click across pieces.
  const walker = document.createTreeWalker(layer, NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT, { acceptNode: (n) => (n.nodeType === 3 || n.tagName === "BR" ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_SKIP) });
  const items = []; let ci = -1;
  while (walker.nextNode()) { const n = walker.currentNode; if (n === node) ci = items.length; items.push(n); }
  if (ci < 0) return null;
  const segs = []; let text = "";
  for (let i = Math.max(0, ci - 14); i < Math.min(items.length, ci + 15); i++) {
    const n = items[i];
    const t = n.nodeType === 3 ? n.nodeValue : " ";
    // pdf.js leaves no space between pieces on different lines; add one at line breaks
    if (n.nodeType === 3 && text && i > 0 && items[i - 1].nodeType === 3 && items[i - 1].parentElement && n.parentElement && items[i - 1].parentElement.closest("span") !== n.parentElement.closest("span")) {
      const a = items[i - 1].parentElement.getBoundingClientRect(), b = n.parentElement.getBoundingClientRect();
      if (Math.abs(a.top - b.top) > a.height * 0.6 && !/\s$/.test(text)) text += " ";
    }
    segs.push({ n, start: text.length, end: text.length + t.length });
    text += t;
  }
  const at = segs.find((g) => g.n === node).start + caret.startOffset;
  const segFor = (s0, e0) => segs.find((g) => g.n.nodeType === 3 && s0 >= g.start && e0 <= g.end);

  let l = at, r = at;
  while (l > 0 && at - l < 80 && text[l - 1] !== "[" && text[l - 1] !== "]") l--;
  while (r < text.length && r - at < 80 && text[r] !== "]" && text[r] !== "[") r++;
  const numbersIn = (inner) => {
    const nums = [];
    for (const part of inner.split(/[,;]/)) {
      const m = part.trim().match(/^(\d{1,3})\s*[–—-]\s*(\d{1,3})$/);
      if (m) { for (let n = +m[1]; n <= +m[2] && nums.length < 30; n++) nums.push(n); } else if (/^\d{1,3}$/.test(part.trim())) nums.push(+part.trim());
    }
    return nums;
  };
  const numberAt = (lo, hi, nums) => { let s0 = at, e0 = at; while (s0 > lo && /\d/.test(text[s0 - 1])) s0--; while (e0 < hi && /\d/.test(text[e0])) e0++; return { s0, e0, n: /^\d+$/.test(text.slice(s0, e0)) ? +text.slice(s0, e0) : nums[0] }; };
  if (text[l - 1] === "[" && text[r] === "]") {
    const inner = text.slice(l, r);
    if (/^[\d\s,;–—\-]+$/.test(inner) && /\d/.test(inner)) {
      const nums = numbersIn(inner); const u = numberAt(l, r, nums);
      const g = segFor(u.s0, u.e0);
      return { kind: "num", num: u.n, nums, label: "[" + u.n + "]", rect: g ? rectFor(g.n, g.start, u.s0, u.e0) : null };
    }
  }
  // superscript citations ("…shape¹²˒¹⁵"): small digits set above the line
  const host = node.parentElement.closest(".textLayer > span") || node.parentElement;
  const tok = numberAt(Math.max(0, at - 20), Math.min(text.length, at + 20), []);
  if (tok.n && /^[\d,–\-\s]+$/.test(host.textContent.trim())) {
    const h = host.getBoundingClientRect().height;
    const sib = [host.previousElementSibling, host.nextElementSibling].filter((e) => e && e.tagName === "SPAN").map((e) => e.getBoundingClientRect().height);
    if (sib.length && h < Math.max(...sib) * 0.8) {
      const nums = numbersIn(host.textContent); const g = segFor(tok.s0, tok.e0);
      return { kind: "num", num: tok.n, nums: nums.length ? nums : [tok.n], label: "[" + tok.n + "]", rect: g ? rectFor(g.n, g.start, tok.s0, tok.e0) : null };
    }
  }
  // author–year: "Smith et al., 2020", "Smith and Lee (2019)", "Smith, 2020"
  const around = text.slice(Math.max(0, at - 50), at + 50);
  const re = /(\p{Lu}[\p{L}'’-]+)(?:\s+et\s+al\.?|\s+(?:and|&)\s+\p{Lu}[\p{L}'’-]+)?,?\s*\(?(\d{4})[a-z]?\)?/gu;
  let m, best = null; const rel = at - Math.max(0, at - 50);
  while ((m = re.exec(around))) if (m.index <= rel + 2 && m.index + m[0].length >= rel - 2) best = m;
  if (best) return { kind: "authoryear", surname: best[1], year: best[2], label: best[0].replace(/[()]/g, "").trim() };
  return null;
}

// Where the citation sits on the page (fractions), for the marker.
function rectFor(node, offsetInJoined, s, e) {
  try {
    const start = s - offsetInJoined, end = e - offsetInJoined;
    if (start < 0 || end > node.textContent.length || end <= start) return null;
    const rg = document.createRange(); rg.setStart(node, start); rg.setEnd(node, end);
    const b = rg.getBoundingClientRect();
    const pg = R.pages.find((p) => { const q = p.el.getBoundingClientRect(); return b.top >= q.top - 2 && b.bottom <= q.bottom + 2; });
    if (!pg) return null;
    const q = pg.el.getBoundingClientRect();
    return { p: pg.num, x: (b.left - q.left) / q.width, y: (b.top - q.top) / q.height, w: b.width / q.width, h: b.height / q.height };
  } catch { return null; }
}

/* ---------- the menu ---------- */
const refId = (paperId, cit) => cit.kind === "num" ? "r-" + paperId + "-" + cit.num : "r-" + paperId + "-" + hashText(cit.surname + cit.year);

export function initRefEvents() {
  $("#pages").addEventListener("contextmenu", (e) => {
    if (!R.paperId) return;
    const cit = citationAt(e.clientX, e.clientY);
    e.preventDefault();
    if (!cit) { if (e.target.closest && e.target.closest(".textLayer")) toast("Right-click directly on a citation, like the 12 in [12] or “Smith et al., 2020”."); return; }
    openRefMenu(cit, e.clientX, e.clientY);
  });
  document.addEventListener("pointerdown", (e) => { if (menu && !(e.target.closest && e.target.closest(".refmenu"))) closeRefMenu(); }, true);
  $("#scroller").addEventListener("scroll", closeRefMenu, { passive: true });
}

async function openRefMenu(cit, x, y) {
  closeRefMenu();
  const paperId = R.paperId;
  const id = refId(paperId, cit);
  const state = { raw: null, work: null, looking: true, error: null };
  const node = el("div", { class: "hmenu refmenu", role: "dialog", "aria-label": "Reference " + cit.label });
  menu = node;
  const draw = () => {
    if (menu !== node) return;
    const saved = S.refs.get(id);
    const w = state.work || (saved && saved.work);
    node.replaceChildren(...[
      el("div", { class: "hm-head" }, el("span", { class: "kind ref", text: "Reference" }), el("span", { class: "hm-page", text: cit.label })),
      w ? el("div", { class: "ref-title", text: w.title }) : null,
      w ? el("div", { class: "ref-meta", text: workLine(w) + (w.topic && w.topic.field ? " · " + w.topic.field : "") }) : null,
      state.raw ? el("div", { class: "ref-raw" + (w ? " small" : ""), text: state.raw }) : null,
      !state.raw && !state.looking ? el("div", { class: "hint", text: cit.kind === "num" ? "Couldn't find entry " + cit.num + " in this paper's reference list." : "Couldn't find “" + cit.label + "” in the reference list." }) : null,
      state.looking ? el("div", { class: "hint", text: state.raw ? "Looking it up…" : "Reading the reference list…" }) : null,
      state.error ? el("div", { class: "hint err", text: state.error }) : null,
      el("div", { class: "ref-actions" },
        saved
          ? el("button", { class: "btn", onclick: () => { closeRefMenu(); showRefInList(id); } }, "✓ Saved · show in list")
          : el("button", { class: "btn primary", disabled: !state.raw && !w && state.looking ? true : null, onclick: () => saveRef() }, "★ Interesting, save for later"),
        el("div", { class: "row" },
          el("button", { class: "btn ghost", title: "Search Google in your browser", onclick: () => { searchGoogle(w ? w.title : (state.raw || cit.label).slice(0, 200)); closeRefMenu(); } }, "Google"),
          el("button", { class: "btn ghost", title: "Copy it and open Litmaps", onclick: () => { findInLitmaps(w, state.raw); closeRefMenu(); } }, "Litmaps"),
          w ? el("button", { class: "btn ghost", title: "Open the paper's page", onclick: () => { openWork(w); closeRefMenu(); } }, "Open") : null)),
      cit.kind === "num" && cit.nums.length > 1 ? el("div", { class: "hint", text: "This bracket cites " + cit.nums.length + " references. Right-click a number to pick another." }) : null].filter(Boolean));
    place();
  };
  const place = () => {
    const w = node.offsetWidth, h = node.offsetHeight;
    node.style.left = Math.max(8, Math.min(innerWidth - w - 8, x)) + "px";
    node.style.top = Math.max(56, Math.min(innerHeight - h - 8, y + 6)) + "px";
  };
  async function saveRef() {
    const doc = { paperId, num: cit.kind === "num" ? cit.num : null, label: cit.label, raw: state.raw || cit.label, page: cit.rect ? cit.rect.p : null, rect: cit.rect || null, work: state.work || null, status: "open", note: "", source: "citation", ...byMe(), at: Date.now() };
    try { await S.backend.put("refs", id, doc); toast("Saved " + cit.label + " to References to follow up."); } catch { toast("Couldn't save that reference.", true); }
    draw();
  }
  document.body.append(node); draw();

  try {
    if (cit.kind === "num") state.raw = (await bibliography(paperId)).get(cit.num) || null;
    else state.raw = await findAuthorYear(paperId, cit.surname, cit.year);
  } catch {}
  draw();
  if (state.raw) {
    try {
      const p = S.papers.get(paperId);
      if (p && !p.oa) await identifyPaper(paperId).catch(() => null);   // its reference list helps matching
      state.work = await resolveEntry(paperId, state.raw);
      const saved = S.refs.get(id);
      if (saved && !saved.work && state.work) await S.backend.put("refs", id, { ...saved, work: state.work, raw: saved.raw || state.raw });
    } catch (e) { state.error = e.message; }
  }
  state.looking = false; draw();
}

/* ---------- list in the To research tab ---------- */
export function openRefs() { return [...S.refs.values()].filter((r) => r.status !== "done").sort((a, b) => (b.at || 0) - (a.at || 0)); }
export function doneRefs() { return [...S.refs.values()].filter((r) => r.status === "done").sort((a, b) => (b.at || 0) - (a.at || 0)); }

export function showRefInList(id) {
  import("./views.js").then(({ setTab, setPane }) => {
    if (innerWidth < 760) setPane("inspect");
    setTab("research");
    requestAnimationFrame(() => { const c = document.querySelector(`.refcard[data-id="${id}"]`); if (c) { c.scrollIntoView({ block: "center" }); c.classList.add("focus"); } });
  });
}

// Save a suggestion from the paper map to the same list.
export async function saveSuggestion(w, why, kind) {
  const id = "r-w-" + (w.id || w.doi || hashText(w.title));
  if (S.refs.has(id)) return toast("Already in References to follow up.");
  await S.backend.put("refs", id, { paperId: null, raw: w.title, work: w, why, kind, source: "suggestion", status: "open", note: "", ...byMe(), at: Date.now() });
  toast("Saved “" + (w.title.length > 60 ? w.title.slice(0, 58).trim() + "…" : w.title) + "” to follow up.");
}

export async function gotoRef(r) {
  const { openPaper } = await import("./reader.js");
  if (!r.paperId || !S.papers.has(r.paperId)) return;
  if (R.paperId !== r.paperId) { await openPaper(r.paperId); await new Promise((res) => setTimeout(res, 200)); }
  const { setPane } = await import("./views.js"); setPane("read");
  const pg = r.rect && R.pages[r.rect.p - 1]; if (!pg) return;
  const sc = $("#scroller");
  sc.scrollTo({ top: pg.el.offsetTop + r.rect.y * pg.el.offsetHeight - sc.clientHeight * 0.3, behavior: "smooth" });
  setTimeout(() => { const m = document.querySelector(`.refMark[data-ref="${r.id}"]`); if (m) { m.classList.remove("flash"); void m.offsetWidth; m.classList.add("flash"); } }, 400);
}

export function refCard(r) {
  const w = r.work;
  const from = r.source === "suggestion"
    ? el("div", { class: "where", text: "Suggested" + (r.kind ? " · " + ({ close: "Close", related: "Related", afield: "Further afield" }[r.kind] || r.kind) : "") + (r.why ? ": " + r.why : "") })
    : el("div", { class: "where" }, el("button", { class: "linklike", style: "font:inherit;color:var(--muted)", onclick: () => gotoRef(r) },
        ((S.papers.get(r.paperId) || {}).title || "Removed paper") + " " + (r.label || "") + (r.page ? ", p." + r.page : "")));
  const noteBox = (card) => {
    const ta = el("textarea", { id: "refnote-" + r.id, rows: 2, maxlength: "2000" }); ta.value = r.note || "";
    const save = async () => { const v = ta.value.trim(); box.remove(); if (v !== (r.note || "")) await S.backend.put("refs", r.id, { ...r, note: v }).catch(() => {}); };
    const box = el("div", { class: "field" }, ta, el("div", { class: "row-end" }, el("button", { class: "btn ghost", onclick: () => box.remove() }, "Cancel"), el("button", { class: "btn primary", onclick: save }, "Save note")));
    ta.addEventListener("keydown", (e) => { if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) save(); });
    const old = card.querySelector(".note"); if (old) old.replaceWith(box); else card.querySelector(".card-actions").before(box);
    ta.focus();
  };
  const card = el("div", { class: "rgroup refcard" + (r.status === "done" ? " done" : ""), dataset: { id: r.id } },
    el("div", { class: "term" }, w ? w.title : (r.raw || r.label || "Reference").slice(0, 160), r.status === "done" ? el("span", { class: "badge", text: "Followed up" }) : null),
    w ? el("div", { class: "ref-meta", text: workLine(w) + (w.topic && w.topic.field ? " · " + w.topic.field : "") }) : el("div", { class: "hint", text: "Not matched to a known paper yet. Google or Litmaps can still find it." }),
    from,
    whoWrote(r) ? el("div", { class: "hint", text: "Saved by " + whoWrote(r) }) : null,
    r.note ? el("div", { class: "note", text: r.note }) : null,
    el("div", { class: "card-actions" },
      w ? (inLibrary(w) ? el("span", { class: "badge", text: "In your library" })
        : el("button", { class: "btn small primary", title: "Find a free copy online and add it to your library", onclick: (e) => { const b = e.currentTarget; b.disabled = true; b.textContent = "Finding a PDF…";
            addWorkToLibrary(w, { onDone: (st) => { if (st === "added") S.backend.put("refs", r.id, { ...r, status: "done", addedPaper: true }).catch(() => {}); else if (st !== "busy" && b.isConnected) { b.disabled = false; b.textContent = st === "missing" ? "No free PDF online" : "Add to library"; } } }); } }, "Add to library")) : null,
      w ? el("button", { class: "btn ghost", title: "Open the paper's page; a PDF you download there goes into your library", onclick: () => openWork(w, { refId: r.id }) }, "Open") : null,
      el("button", { class: "btn ghost", onclick: () => findInLitmaps(w, r.raw) }, "Litmaps"),
      el("button", { class: "btn ghost", onclick: () => searchGoogle(w ? w.title : (r.raw || "").slice(0, 200)) }, "Google"),
      el("button", { class: "btn ghost", onclick: (e) => noteBox(e.currentTarget.closest(".refcard")) }, r.note ? "Edit note" : "Note"),
      el("button", { class: "btn ghost", onclick: () => S.backend.put("refs", r.id, { ...r, status: r.status === "done" ? "open" : "done" }).catch(() => {}) }, r.status === "done" ? "Reopen" : "Done"),
      el("button", { class: "btn ghost danger", onclick: (e) => e.currentTarget.replaceWith(el("button", { class: "btn danger", onclick: () => import("./undo.js").then((u) => u.remove("Removed the saved reference", [["refs", r.id]])) }, "Remove")) }, "Remove")));
  return card;
}
