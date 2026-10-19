// Glossary: the term index, underlining terms in text, the nested hover
// panels (like the encyclopedia tooltips in 4X games), and the term editor.
import { $, $$, el, uid, norm, escRe, toast, iconBtn, modal } from "./dom.js";
import { S, R, P, GL } from "./state.js";
import { openSettings } from "./settings.js";

/* ---------- index ---------- */
export function rebuildGlossIndex() {
  const map = new Map(); const loose = [], exact = [];
  for (const g of S.gloss.values()) {
    for (const t of [g.term, ...(g.aliases || [])]) {
      const k = norm(t); if (k.length < 2 || map.has(k)) continue;
      map.set(k, g.id);
      if (g.underline === "off") continue;
      (matchCase(t, g) ? exact : loose).push(t.trim());
    }
  }
  GL.map = map;
  const build = (alts, flags, plural) => {
    if (!alts.length) return null;
    alts.sort((a, b) => b.length - a.length);   // longest first, so "epipolar line" beats "line"
    return new RegExp("(?<![\\p{L}\\p{N}])(" + alts.map((a) => escRe(a).replace(/\s+/g, "\\s+")).join("|") + ")" + plural + "(?![\\p{L}\\p{N}])", flags);
  };
  GL.re = build(loose, "giu", "(?:e?s)?");
  GL.reExact = build(exact, "gu", "s?");   // abbreviations: "DLT" and "DLTs", but not "dlt"
}

// Abbreviations and very short terms only count with the same capitals, so "US"
// (ultrasound) doesn't underline "us", and "PCA" doesn't catch "pca" in a URL.
// You can also set this per term in the editor.
export function matchCase(t, g) {
  if (g && g.underline === "case") return true;
  if (g && g.underline === "loose") return false;
  const s = String(t).trim();
  const caps = (s.match(/\p{Lu}/gu) || []).length;
  return s.length <= 3 || (caps >= 2 && s.length <= 10);
}

// Which glossary term (if any) does this text name? Handles simple plurals.
export function glossFor(text) {
  const k = norm(text);
  if (GL.map.has(k)) return GL.map.get(k);
  for (const suf of ["s", "es"]) if (k.endsWith(suf) && GL.map.has(k.slice(0, -suf.length))) return GL.map.get(k.slice(0, -suf.length));
  return null;
}

/* ---------- underlining ---------- */
export function markTerms(root, skipId) {
  if (!GL.re && !GL.reExact) return;
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
    acceptNode: (n) => (n.parentElement.closest("mark.gl") ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT),
  });
  const nodes = []; while (walker.nextNode()) nodes.push(walker.currentNode);
  for (const node of nodes) {
    const text = node.nodeValue; let last = 0, frag = null;
    // matches from both lists, earliest first; on overlap the longer wins
    const hits = [];
    for (const re of [GL.re, GL.reExact]) { if (!re) continue; re.lastIndex = 0; let m; while ((m = re.exec(text))) hits.push({ i: m.index, s: m[0], k: m[1] }); }
    hits.sort((a, b) => a.i - b.i || b.s.length - a.s.length);
    for (const h of hits) {
      if (h.i < last) continue;
      const id = GL.map.get(norm(h.k)); if (!id || id === skipId) continue;
      frag ||= document.createDocumentFragment();
      if (h.i > last) frag.append(text.slice(last, h.i));
      frag.append(el("mark", { class: "gl", dataset: { term: id } }, h.s));
      last = h.i + h.s.length;
    }
    if (frag) { if (last < text.length) frag.append(text.slice(last)); node.replaceWith(frag); }
  }
}
export function unmarkTerms(root) {
  for (const m of $$("mark.gl", root)) { const p = m.parentNode; m.replaceWith(document.createTextNode(m.textContent)); p.normalize(); }
}
export function remarkAllPages() {
  for (const pg of R.pages) if (pg.textLayer) { unmarkTerms(pg.textLayer); markTerms(pg.textLayer); }
}

/* ---------- nested panels ---------- */
// A panel stays open while the pointer is on its term, on it, or on any panel
// opened from it. Pinned panels stay until closed and can be dragged.
export function openPanel(termId, anchor, opts = {}) {
  const g = S.gloss.get(termId); if (!g) return null;
  const parent = anchor && anchor.closest ? (anchor.closest(".gpanel") || {})._panel || null : null;
  const same = P.list.find((p) => p.anchor === anchor && p.termId === termId);
  if (same) { if (opts.locked) setLocked(same, true); return same; }
  for (const p of [...P.list]) if (p.parent === parent && !p.locked) closePanel(p);
  const depth = parent ? parent.depth + 1 : 0;
  const node = el("div", { class: "gpanel", role: "dialog", "aria-label": "Glossary: " + g.term });
  const panel = { el: node, termId, anchor, parent, depth, locked: false };
  node._panel = panel;
  // Right-click a panel to close it (and the panels opened from it). Shift+right-click closes them all.
  node.addEventListener("contextmenu", (e) => { e.preventDefault(); e.stopPropagation(); if (e.shiftKey) closeAllPanels(true); else closePanel(panel); });
  fillPanel(panel);
  $("#panelRoot").append(node); node.style.zIndex = ++P.z;
  placePanel(node, anchor && anchor.getBoundingClientRect ? anchor.getBoundingClientRect() : null);
  P.list.push(panel);
  if (opts.locked) setLocked(panel, true);
  return panel;
}

function crumbsFor(panel) {
  const out = []; for (let q = panel.parent; q; q = q.parent) { const t = S.gloss.get(q.termId); if (t) out.unshift(t.term); }
  return out;
}

function fillPanel(panel) {
  const g = S.gloss.get(panel.termId); if (!g) return;
  const crumbs = crumbsFor(panel);
  const node = panel.el; node.replaceChildren();
  const pin = iconBtn("pin", "Keep this panel open", () => setLocked(panel, !panel.locked), "icon pin");
  const head = el("div", { class: "gp-head" },
    el("div", { class: "crumbs" }, crumbs.length ? crumbs.join(" › ") + " ›" : "Glossary"),
    panel.depth ? el("span", { class: "depth", title: "Panel depth", text: "L" + (panel.depth + 1) }) : null,
    pin, iconBtn("x", "Close panel", () => closePanel(panel)));
  const def = el("div", { class: "gp-def" });
  (g.def || "").split(/\n{2,}/).forEach((par) => def.append(el("p", { text: par.trim() })));
  if (!g.def) def.append(el("p", { class: "hint", text: "No definition yet." }));
  markTerms(def, g.id);
  const seen = new Set([...S.anns.values()].filter((a) => a.type === "lookup" && glossFor(a.term || a.text) === g.id).map((a) => a.paperId));
  const foot = el("div", { class: "gp-foot" },
    el("span", {}, seen.size ? "Looked up in " + seen.size + " paper" + (seen.size > 1 ? "s" : "") : (g.source || "")),
    g.example ? el("span", { class: "badge ex", text: "Example" }) : null,
    el("span", { class: "spacer" }),
    el("span", { class: "gp-tip", text: "Right-click to close" }),
    el("button", { class: "btn", onclick: () => { closeAllPanels(true); openGlossaryEditor({ id: g.id }); } }, "Edit"));
  node.append(head,
    el("div", { class: "gp-body" }, el("h3", { text: g.term }),
      (g.aliases && g.aliases.length) ? el("div", { class: "aka", text: "Also: " + g.aliases.join(", ") }) : null, def),
    foot);
  head.addEventListener("pointerdown", (e) => startDrag(e, panel));
}

function placePanel(node, r) {
  const w = node.offsetWidth, h = node.offsetHeight, m = 10;
  let x, y;
  if (r) { x = r.left - 8; y = r.bottom + 6; if (y + h > innerHeight - m) y = r.top - h - 6; }
  else { x = (innerWidth - w) / 2; y = innerHeight * 0.18; }
  node.style.left = Math.max(m, Math.min(innerWidth - w - m, x)) + "px";
  node.style.top = Math.max(m, Math.min(innerHeight - h - m, y)) + "px";
}

function setLocked(p, v) {
  p.locked = v; p.el.classList.toggle("locked", v);
  const b = $(".pin", p.el);
  if (b) { b.setAttribute("aria-pressed", v); b.title = v ? "Unpin (closes when you move away)" : "Keep this panel open"; }
  if (!v) scheduleSweep();
}
export function closePanel(p) { for (const c of P.list.filter((c) => c.parent === p)) closePanel(c); p.el.remove(); P.list = P.list.filter((q) => q !== p); }
export function closeAllPanels(force) { for (const p of [...P.list]) if (force || !p.locked) closePanel(p); }
export function closeTopPanel() { const top = P.list.at(-1); if (top) { closePanel(top); return true; } return false; }
export function refreshPanels() {
  for (const p of [...P.list]) {
    if (!P.list.includes(p)) continue;
    if (!S.gloss.has(p.termId)) { closePanel(p); continue; }
    fillPanel(p); setLocked(p, p.locked);
  }
}
const keepPanel = (p) => p.locked || p.el.matches(":hover") || (p.anchor && p.anchor.isConnected && p.anchor.matches(":hover")) || P.list.some((c) => c.parent === p && keepPanel(c));
function sweep() { for (const p of [...P.list].reverse()) if (P.list.includes(p) && !keepPanel(p)) closePanel(p); }
function scheduleSweep() { clearTimeout(P.sweepTimer); P.sweepTimer = setTimeout(sweep, 300); }

function startDrag(e, panel) {
  if (!panel.locked || e.target.closest("button")) return;
  const r = panel.el.getBoundingClientRect(), dx = e.clientX - r.left, dy = e.clientY - r.top;
  const move = (ev) => {
    panel.el.style.left = Math.max(0, Math.min(innerWidth - 40, ev.clientX - dx)) + "px";
    panel.el.style.top = Math.max(0, Math.min(innerHeight - 30, ev.clientY - dy)) + "px";
  };
  const up = () => { removeEventListener("pointermove", move); removeEventListener("pointerup", up); };
  addEventListener("pointermove", move); addEventListener("pointerup", up); e.preventDefault();
}

export function initPanelEvents() {
  document.addEventListener("pointerover", (e) => {
    if (e.pointerType && e.pointerType !== "mouse") return;
    const m = e.target.closest && e.target.closest("mark.gl"); if (!m || e.buttons) return;
    clearTimeout(P.openTimer);
    P.openTimer = setTimeout(() => { if (m.isConnected && m.matches(":hover") && getSelection().isCollapsed) openPanel(m.dataset.term, m); }, 320);
  });
  document.addEventListener("pointerout", (e) => { if (e.target.closest && e.target.closest("mark.gl, .gpanel")) scheduleSweep(); });
  document.addEventListener("click", (e) => {
    const m = e.target.closest && e.target.closest("mark.gl"); if (!m || !getSelection().isCollapsed) return;
    e.preventDefault(); openPanel(m.dataset.term, m, { locked: true });
  });
}

/* ---------- editor ---------- */
export function openGlossaryEditor({ id, term, fromKey, def } = {}) {
  const g = id ? S.gloss.get(id) : null;
  const key = fromKey || norm(term || (g && g.term) || "");
  const contexts = [...S.anns.values()].filter((a) => a.type === "lookup" && norm(a.term || a.text) === key && a.context).slice(0, 3);
  const tTerm = el("input", { type: "text", id: "gTerm", value: g ? g.term : (term || ""), maxlength: "120", autocomplete: "off" });
  const tAka = el("input", { type: "text", id: "gAka", value: g ? (g.aliases || []).join(", ") : "", placeholder: "Abbreviations, plurals or other spellings", maxlength: "300" });
  const tDef = el("textarea", { id: "gDef", rows: 6, maxlength: "6000", placeholder: "Explain it in your own words. Other glossary terms you mention are linked automatically, so you can hover from one to the next." });
  tDef.value = def != null && def !== "" ? def : (g ? (g.def || "") : "");
  const tUnder = el("select", { id: "gUnder" },
    el("option", { value: "auto", text: "Automatically (abbreviations only with matching capitals)" }),
    el("option", { value: "case", text: "Only when the capitals match" }),
    el("option", { value: "loose", text: "Any capitals" }),
    el("option", { value: "off", text: "Don't underline it in papers" }));
  tUnder.value = (g && g.underline) || "auto";
  const tSrc = el("input", { type: "text", id: "gSrc", value: g ? (g.source || "") : "", placeholder: "Where you learned it (optional)", maxlength: "300" });
  const status = el("span", { class: "hint" });
  let drafting = false;
  const draftBtn = el("button", { class: "btn", type: "button", onclick: draft }, "Draft with Claude");

  async function draft() {
    const t = tTerm.value.trim(); if (!t) { tTerm.focus(); return; }
    if (!S.claude.ready) {
      status.replaceChildren("Set up Claude to draft definitions. ", el("button", { class: "linklike", type: "button", onclick: () => openSettings({ focus: "claude" }) }, "Open Settings"));
      return;
    }
    if (drafting) return;
    drafting = true; draftBtn.disabled = true; status.textContent = "Claude is writing…";
    const paper = contexts.length ? (S.papers.get(contexts[0].paperId) || {}).title : (S.papers.get(R.paperId) || {}).title;
    const known = [...S.gloss.values()].map((x) => x.term).filter((x) => norm(x) !== norm(t)).slice(0, 60).join("; ");
    const prompt = "You are helping a student build a personal glossary while reading research papers.\n" +
      "Define the term \"" + t + "\"" + (paper ? " as it is used in the paper \"" + paper + "\"" : "") + ".\n" +
      (contexts.length ? "Passages where it appears:\n" + contexts.map((c) => "- " + c.context).join("\n") + "\n" : "") +
      "Write 2 to 4 plain sentences for a capable reader new to the field. If the passages show a specific meaning, add a short second paragraph starting \"Here:\" that explains how this paper uses it.\n" +
      (known ? "Where it helps, use these existing glossary terms by name: " + known + ".\n" : "") +
      "Plain text only. No markdown, no headings, no preamble." +
      (S.brief.trim() ? "\n\nWhat the reader is researching (for relevance only): " + S.brief.trim() : "");
    const reqId = uid();
    const off = window.marginalia.claude.onEvent((ev) => {
      if (ev.reqId !== reqId || !scrimAlive()) return;
      if (ev.type === "text") tDef.value = ev.text;
      if (ev.type === "status") status.textContent = ev.text;
    });
    try {
      const r = await window.marginalia.claude.ask({ reqId, system: "You write short, accurate glossary definitions for a student reading research papers.", prompt, ephemeral: true });
      if (!scrimAlive()) return;
      if (r.ok) { tDef.value = r.text; status.textContent = "Draft ready. Edit it so it makes sense to you."; }
      else status.textContent = r.message;
    } catch { status.textContent = "Claude couldn't draft this one. Write it yourself or try again."; }
    finally { off(); drafting = false; draftBtn.disabled = false; }
  }

  let del = null;
  if (g) {
    del = el("button", { class: "btn danger ghost", type: "button", onclick: () => {
      del.replaceWith(el("span", { class: "row-end" }, el("span", { class: "hint", text: "Delete this term?" }),
        el("button", { class: "btn danger", type: "button", onclick: async () => { m.close(); const { remove } = await import("./undo.js"); await remove("Deleted “" + g.term + "” from the glossary", [["glossary", g.id]]); } }, "Delete")));
    } }, "Delete");
  }
  const form = el("form", { class: "dialog", role: "dialog", "aria-label": g ? "Edit glossary term" : "New glossary term" },
    el("h2", { text: g ? "Edit term" : "Add to glossary" }),
    contexts.length ? el("div", { class: "field" }, el("label", { text: "Where you saw it" }), el("div", { class: "ctxbox" }, ...contexts.map((c) => el("p", { style: "margin:0 0 6px" }, c.context)))) : null,
    el("div", { class: "field" }, el("label", { for: "gTerm", text: "Term" }), tTerm),
    el("div", { class: "field" }, el("label", { for: "gAka", text: "Also known as" }), tAka),
    el("div", { class: "field" }, el("label", { for: "gDef", text: "Definition" }), tDef,
      el("div", { class: "row-end", style: "justify-content:space-between;align-items:center" }, status, draftBtn)),
    el("div", { class: "field" }, el("label", { for: "gSrc", text: "Source" }), tSrc),
    el("div", { class: "field" }, el("label", { for: "gUnder", text: "Underline in papers" }), tUnder),
    el("div", { class: "row-end", style: "justify-content:space-between" }, del || el("span"),
      el("span", { class: "row-end" },
        el("button", { class: "btn ghost", type: "button", onclick: () => m.close() }, "Cancel"),
        el("button", { class: "btn primary", type: "submit" }, g ? "Save" : "Add term"))));
  const m = modal(form);
  const scrimAlive = () => m.scrim.isConnected;

  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    const t = tTerm.value.trim(); if (!t) { tTerm.focus(); return; }
    const dupe = [...S.gloss.values()].find((x) => norm(x.term) === norm(t) && (!g || x.id !== g.id));
    const target = g || dupe;
    const gid = target ? target.id : uid();
    const doc = {
      term: t,
      aliases: tAka.value.split(",").map((s) => s.trim()).filter(Boolean).slice(0, 12),
      def: tDef.value.trim(), source: tSrc.value.trim(),
      ...(tUnder.value !== "auto" ? { underline: tUnder.value } : {}),
      by: (target && target.by) || S.me.id, byName: (target && target.byName) || S.me.name || undefined, at: (target && target.at) || Date.now(),
      editedAt: Date.now(),
    };
    m.close();
    try { await S.backend.put("glossary", gid, doc); toast((g ? "Saved" : "Added") + " “" + t + "”. It's now underlined wherever it appears."); } catch {}
  });
  (g || term ? tDef : tTerm).focus();
}
