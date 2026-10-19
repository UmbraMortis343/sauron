// Quick menu on a highlight: click it (or hover, set in Settings) to chat with
// Claude, edit the note, change its type, file it into the glossary, or delete it.
import { $, el, toast, searchGoogle, GOOGLE_SVG } from "./dom.js";
import { S, R, KIND, whoWrote } from "./state.js";
import { openGlossaryEditor, glossFor } from "./glossary.js";
import { openThread, threadIdFor, threadCount, lastClaudeText } from "./discuss.js";
import { focusAnnotation } from "./reader.js";
import { startRecording, clipList, MIC, recording, micButton } from "./voice.js";

const TYPES = ["important", "lookup", "thought", "discuss"];
const TRIGGER_KEY = "marginalia:hlTrigger";
export function menuTrigger() { try { return localStorage.getItem(TRIGGER_KEY) === "hover" ? "hover" : "click"; } catch { return "click"; } }
export function setMenuTrigger(v) { try { localStorage.setItem(TRIGGER_KEY, v === "hover" ? "hover" : "click"); } catch {} }

const ICON = {
  chat: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><path d="M5 5h14v10H9l-4 4z"/></svg>',
  note: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><path d="M4 20h4L19 9l-4-4L4 16z"/><path d="m13 7 4 4"/></svg>',
  book: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><path d="M5 4h11a3 3 0 0 1 3 3v13H8a3 3 0 0 1-3-3z"/><path d="M5 17a3 3 0 0 1 3-3h11"/></svg>',
  list: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><path d="M9 6h11M9 12h11M9 18h11M4 6h.01M4 12h.01M4 18h.01"/></svg>',
  trash: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><path d="M4 7h16M10 11v6M14 11v6M6 7l1 13h10l1-13M9 7V4h6v3"/></svg>',
};
const iconBtn = (name, label, onclick, extra) => {
  const b = el("button", { class: "hm-btn", title: label, "aria-label": label, onclick });
  b.innerHTML = ICON[name]; if (extra) b.append(extra);
  return b;
};

let menu = null;         // { el, annId }
let hoverTimer = null, sweepTimer = null;

/* ---------- finding the highlight under the pointer ---------- */
export function annAt(x, y) {
  const pg = R.pages.find((p) => { const b = p.el.getBoundingClientRect(); return x >= b.left && x <= b.right && y >= b.top && y <= b.bottom; });
  if (!pg) return null;
  const b = pg.el.getBoundingClientRect();
  const fx = (x - b.left) / b.width, fy = (y - b.top) / b.height;
  let best = null, bestArea = Infinity;
  for (const a of S.anns.values()) {
    if (a.paperId !== R.paperId) continue;
    for (const r of a.rects || []) {
      if (r.p !== pg.num) continue;
      const padY = r.h * 0.15;
      if (fx >= r.x && fx <= r.x + r.w && fy >= r.y - padY && fy <= r.y + r.h + padY) {
        const area = (a.rects || []).reduce((s, q) => s + q.w * q.h, 0);
        if (area < bestArea) { best = a; bestArea = area; }
      }
    }
  }
  return best;
}

/* ---------- the menu ---------- */
export function closeMenu() { if (menu && !(recording() && menu.el.querySelector(".recorder"))) { menu.el.remove(); menu = null; } }
export const menuOpen = () => !!menu;

export function openMenu(annId, at) {
  const a = S.anns.get(annId); if (!a) return;
  if (menu && menu.annId === annId) return;
  if (recording() && menu && menu.el.querySelector(".recorder")) return;   // finish the recording first
  closeMenu();
  const node = el("div", { class: "hmenu", role: "dialog", "aria-label": KIND[a.type] + " highlight" });
  menu = { el: node, annId, at };
  fill();
  document.body.append(node);
  place(at);
  node.addEventListener("pointerenter", () => clearTimeout(sweepTimer));
  node.addEventListener("pointerleave", () => { if (menuTrigger() === "hover") scheduleClose(); });
}

function place(at) {
  const node = menu.el, w = node.offsetWidth, h = node.offsetHeight;
  let x = at.x - 20, y = at.y + 14;
  if (y + h > innerHeight - 10) y = at.y - h - 14;
  node.style.left = Math.max(10, Math.min(innerWidth - w - 10, x)) + "px";
  node.style.top = Math.max(56, Math.min(innerHeight - h - 10, y)) + "px";
}

function fill(mode) {
  const a = S.anns.get(menu.annId); if (!a) return closeMenu();
  const node = menu.el; node.replaceChildren();
  const editable = S.canWrite !== false;
  const nThread = threadCount(threadIdFor({ annId: a.id }));

  node.append(el("div", { class: "hm-head" },
    el("span", { class: "kind " + a.type, text: KIND[a.type] }),
    el("span", { class: "hm-page", text: "p. " + a.page + (whoWrote(a) ? " · " + whoWrote(a) : "") }),
    el("q", { class: "hm-text", text: a.text })));

  if (mode === "note") {
    const ta = el("textarea", { id: "hmNote", rows: 4, maxlength: "4000", placeholder: "Your note on this passage" });
    ta.value = a.note || "";
    const save = async () => { const v = ta.value.trim(); await S.backend.put("annotations", a.id, { ...a, note: v }).catch(() => toast("Couldn't save the note.", true)); fill(); };
    ta.addEventListener("keydown", (e) => { if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) save(); if (e.key === "Escape") { e.stopPropagation(); fill(); } });
    node.append(ta, el("div", { class: "row-end" }, micButton(ta, { cls: "btn ghost" }), el("span", { class: "spacer" }), el("button", { class: "btn ghost", onclick: () => fill() }, "Cancel"), el("button", { class: "btn primary", onclick: save }, "Save note")));
    ta.focus();
    return;
  }

  if (a.note) node.append(el("div", { class: "hm-note", text: a.note }));
  const clips = clipList(a); if (clips) node.append(clips);

  const actions = el("div", { class: "hm-actions" },
    iconBtn("chat", nThread ? "Discuss with Claude (" + nThread + ")" : "Discuss with Claude", () => { closeMenu(); openThread({ annId: a.id }); },
      nThread ? el("span", { class: "hm-count", text: nThread }) : null),
    editable ? iconBtn("note", a.note ? "Edit note" : "Add note", () => fill("note")) : null,
    editable ? (() => { const b = el("button", { class: "hm-btn", title: "Record a voice note", "aria-label": "Record a voice note", onclick: () => startRecording(a.id, actions, () => { if (menu) { fill(); place(menu.at); } }) }); b.innerHTML = MIC; return b; })() : null,
    editable ? iconBtn("book", glossFor(a.term || a.text) ? "Open glossary entry" : "Add to glossary", () => {
      closeMenu();
      const gid = glossFor(a.term || a.text); if (gid) return openGlossaryEditor({ id: gid });
      const term = (a.term || a.text).length <= 80 ? (a.term || a.text) : "";
      openGlossaryEditor({ term, def: lastClaudeText(threadIdFor({ annId: a.id })) });
    }) : null,
    (() => { const b = el("button", { class: "hm-btn", title: "Search Google (no Claude usage)", "aria-label": "Search Google", onclick: () => { closeMenu(); searchGoogle(a.term || a.text); } }); b.innerHTML = GOOGLE_SVG; return b; })(),
    iconBtn("list", "Show in notes", () => { closeMenu(); focusAnnotation(a.id, false); }),
    editable ? iconBtn("trash", "Delete highlight", (e) => {
      const b = e.currentTarget;
      if (b.dataset.confirm) { closeMenu(); import("./undo.js").then((u) => u.removeHighlights([a])); return; }
      b.dataset.confirm = "1"; b.classList.add("confirm"); b.title = "Click again to delete";
      b.append(el("span", { class: "hm-confirm", text: "Delete?" }));
    }) : null);
  node.append(actions);

  if (editable) {
    node.append(el("div", { class: "hm-types", role: "group", "aria-label": "Change type" },
      ...TYPES.map((t) => el("button", {
        class: "hm-type " + t, "aria-pressed": String(a.type === t), title: "Make this " + KIND[t],
        onclick: async () => {
          if (a.type === t) return;
          const next = { ...a, type: t };
          if (t === "lookup" && !next.term) next.term = a.text.length <= 80 ? a.text.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, "") : a.text.slice(0, 80);
          await S.backend.put("annotations", a.id, next).catch(() => toast("Couldn't change it.", true));
          if (t === "lookup") toast("Added to your to-research list.");
          fill();
        },
      }, el("i", { class: "sw " + t }), KIND[t]))));
  }
}

/* ---------- hover mode ---------- */
function scheduleClose() {
  clearTimeout(sweepTimer);
  sweepTimer = setTimeout(() => { if (menu && !menu.el.matches(":hover") && !menu.el.contains(document.activeElement)) closeMenu(); }, 450);
}

export function refreshMenu() { if (menu) { if (!S.anns.has(menu.annId)) closeMenu(); else if (!menu.el.querySelector("textarea, .recorder")) fill(); } }

export function initHighlightMenu() {
  const pages = $("#pages");
  // Capture phase, so a click on a highlight wins over the glossary underline inside it.
  pages.addEventListener("click", (e) => {
    if (menuTrigger() !== "click" || !getSelection().isCollapsed) return;
    const a = annAt(e.clientX, e.clientY); if (!a) { closeMenu(); return; }
    e.stopPropagation(); e.preventDefault();
    openMenu(a.id, { x: e.clientX, y: e.clientY });
  }, true);

  let lastMove = 0;
  pages.addEventListener("pointermove", (e) => {
    if (menuTrigger() !== "hover" || e.buttons || e.pointerType !== "mouse") return;
    const now = performance.now(); if (now - lastMove < 60) return; lastMove = now;
    const a = annAt(e.clientX, e.clientY);
    clearTimeout(hoverTimer);
    if (!a) { if (menu) scheduleClose(); return; }
    if (menu && menu.annId === a.id) { clearTimeout(sweepTimer); return; }
    const x = e.clientX, y = e.clientY;
    hoverTimer = setTimeout(() => { if (getSelection().isCollapsed) openMenu(a.id, { x, y }); }, 380);
  });
  pages.addEventListener("pointerleave", () => { clearTimeout(hoverTimer); if (menu && menuTrigger() === "hover") scheduleClose(); });

  document.addEventListener("pointerdown", (e) => { if (menu && !menu.el.contains(e.target) && !(e.target.closest && e.target.closest("#pages"))) closeMenu(); });
  document.addEventListener("selectionchange", () => { if (menu && !getSelection().isCollapsed && !menu.el.contains(document.activeElement)) closeMenu(); });
  $("#scroller").addEventListener("scroll", () => closeMenu(), { passive: true });
}
