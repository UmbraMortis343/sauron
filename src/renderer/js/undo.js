// Undo for deletes. Anything removed goes through remove()/change(): it keeps
// a copy of what was there, shows a toast with an Undo button, and Ctrl+Z
// (outside a text box) brings back the most recent one. The last 20 are kept
// for this session. Files (a deleted paper's PDF, a voice clip) are only
// removed from disk once they can no longer be undone.
import { $, el } from "./dom.js";
import { S } from "./state.js";

const MAX = 20, LIFE = 15 * 60 * 1000;
const stack = [];   // { label, before: [{ c, id, doc|null }], files: [fn], at }

const strip = (d) => { if (!d) return null; const { id, ...rest } = d; return rest; };

function expire(entry) { for (const f of entry.files || []) { try { f(); } catch {} } }
function prune() {
  while (stack.length > MAX) expire(stack.shift());
  const now = Date.now();
  while (stack.length && now - stack[0].at > LIFE) expire(stack.shift());
}

// Delete these docs ([collection, id] pairs) with undo. files: cleanups to run once it can't be undone.
export async function remove(label, keys, { files = [] } = {}) {
  const seen = new Set(), before = [];
  for (const [c, id] of keys) {
    const k = c + "/" + id; if (seen.has(k)) continue; seen.add(k);
    const doc = S.backend.get(c, id); if (!doc) continue;
    before.push({ c, id, doc: strip(doc) });
  }
  for (const b of before) await S.backend.del(b.c, b.id).catch(() => {});
  return record(label, before, files);
}

// Replace docs with new versions, with undo (e.g. a voice clip taken off a highlight).
export async function change(label, edits, { files = [] } = {}) {
  const before = [];
  for (const { c, id, doc } of edits) { before.push({ c, id, doc: strip(S.backend.get(c, id)) }); await S.backend.put(c, id, doc).catch(() => {}); }
  return record(label, before, files);
}

function record(label, before, files) {
  if (!before.length && !files.length) return null;
  const entry = { label, before, files, at: Date.now() };
  stack.push(entry); prune();
  showToast(entry);
  return entry;
}

export async function undo(entry = stack[stack.length - 1]) {
  if (!entry) { notice("Nothing to undo."); return false; }
  const i = stack.indexOf(entry); if (i < 0) return false;
  stack.splice(i, 1);
  // Put things back in a sensible order: papers before what hangs off them.
  const order = ["papers", "annotations", "threads", "refs", "links", "glossary", "meta"];
  const sorted = [...entry.before].sort((a, b) => order.indexOf(a.c) - order.indexOf(b.c));
  for (const b of sorted) {
    if (b.doc) await S.backend.put(b.c, b.id, b.doc).catch(() => {});
    else await S.backend.del(b.c, b.id).catch(() => {});
  }
  if (entry.toast) entry.toast.remove();
  notice("Restored: " + entry.label.replace(/^(Deleted|Removed) /, "") + ".");
  return true;
}

export const canUndo = () => stack.length > 0;

// Highlights go with their discussion and voice notes.
export function removeHighlights(list) {
  list = list.filter(Boolean); if (!list.length) return;
  const keys = list.flatMap((a) => [["annotations", a.id], ["threads", "t-" + a.id]]);
  const files = list.flatMap((a) => (a.voice || []).map((v) => () => window.marginalia.deleteVoice(v.key).catch(() => {})));
  const label = list.length === 1 ? "Deleted the highlight “" + short(list[0].term || list[0].text) + "”" : "Deleted " + list.length + " highlights";
  return remove(label, keys, { files });
}
const short = (t) => { const s = String(t || "").replace(/\s+/g, " ").trim(); return s.length > 40 ? s.slice(0, 40) + "…" : s; };

/* ---------- the toast with an Undo button ---------- */
function notice(text) {
  const t = el("div", { class: "toast", role: "status", text }); $("#toasts").append(t);
  setTimeout(() => t.remove(), 2600);
}
function showToast(entry) {
  $$toasts().forEach((t) => t.remove());   // only the newest offers undo
  const t = el("div", { class: "toast undo-toast", role: "status" },
    el("span", { text: entry.label + "." }),
    el("button", { class: "undo-btn", type: "button", onclick: () => undo(entry) }, "Undo"),
    el("span", { class: "undo-key", text: "Ctrl+Z" }));
  entry.toast = t;
  $("#toasts").append(t);
  setTimeout(() => t.remove(), 8000);
}
const $$toasts = () => [...document.querySelectorAll(".undo-toast")];

// Run any pending file cleanups when the window closes.
addEventListener("beforeunload", () => { for (const e of stack.splice(0)) expire(e); });
setInterval(prune, 60 * 1000);
