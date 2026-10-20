// Keeping notes short. Saving a Claude reply as a note keeps only its key points
// (the full reply stays in the discussion); long notes can be shortened the same
// way, and any note card can be minimised to a single line.
import { toast, uid } from "./dom.js";
import { S } from "./state.js";

/* ---------- key points ---------- */
// The opening sentence of a paragraph (two, if the first is only a label like
// "Separation network."). Abbreviations such as "Fig." and "p." don't end a sentence.
const ABBR = /(?:\b(?:fig|figs|eq|eqs|p|pp|vs|e\.g|i\.e|et al|approx|no|ref|refs|sec|ch|cf)|\b[A-Z])\.$/i;
function firstSentences(p) {
  const parts = []; let cur = "";
  for (const bit of p.split(/(?<=[.!?])\s+/)) { cur = cur ? cur + " " + bit : bit; if (!ABBR.test(cur)) { parts.push(cur); cur = ""; } }
  if (cur) parts.push(cur);
  let out = parts[0] || p;
  if (out.length < 40 && parts[1]) out += " " + parts[1];
  return out.trim();
}

// Without Claude: the opening sentence of each paragraph or list item, up to five.
export function roughPoints(text) {
  const pieces = String(text || "").replace(/\r/g, "").split(/\n+/).map((l) => l.replace(/^\s*(?:[-*•]|\d+[.)])\s+/, "").trim()).filter(Boolean);
  const out = [];
  for (let p of pieces) {
    if (/:$/.test(p) && p.length < 90) continue;                         // a lead-in line ("How this paper uses it:")
    p = p.replace(/^[^.:]{3,40}:\s+(?=\S)/, (m) => (/\b(how|why|what|note|in short|here)\b/i.test(m) ? "" : m));   // "Why this matters for your project: …"
    let first = firstSentences(p);
    if (first.length > 150) first = first.slice(0, 147).replace(/\s+\S*$/, "") + "…";
    if (first.length < 12) continue;
    out.push("- " + first);
    if (out.length === 5) break;
  }
  return out.join("\n");
}

// With Claude: 3–5 short points, keeping page references.
export async function keyPoints(text, { about = "" } = {}) {
  const src = String(text || "").trim();
  if (!src) return "";
  if (!(S.claude && S.claude.ready)) return roughPoints(src);
  const prompt = "Condense this into 3 to 5 key points for a short margin note" + (about ? " on the passage \"" + about.slice(0, 120) + "\"" : "") + ".\n" +
    "Each point is one line under 20 words and starts with \"- \". Keep page references like (p. 4). No intro, no headings, nothing else.\n\n<text>\n" + src.slice(0, 8000) + "\n</text>";
  try {
    const r = await window.marginalia.claude.ask({ reqId: uid(), system: "You condense explanations into brief key points for a researcher's margin notes.", prompt, ephemeral: true });
    if (!r.ok) throw new Error(r.message);
    const lines = String(r.text || "").split(/\n+/).map((l) => l.trim()).filter((l) => /^[-*•]\s+/.test(l)).map((l) => "- " + l.replace(/^[-*•]\s+/, "").replace(/\*\*/g, ""));
    return lines.length ? lines.slice(0, 6).join("\n") : roughPoints(src);
  } catch { return roughPoints(src); }
}

// Replace a long note with its key points (undoable).
export async function shortenNote(a) {
  const cur = S.anns.get(a.id); if (!cur || !cur.note) return;
  toast(S.claude && S.claude.ready ? "Picking out the key points…" : "Shortening to the key sentences…");
  const pts = await keyPoints(cur.note, { about: cur.term || cur.text });
  if (!pts || pts.length >= cur.note.length) { toast("That note is already about as short as it gets."); return; }
  const now = S.anns.get(a.id); if (!now) return;
  const { change } = await import("./undo.js");
  await change("Shortened the note to key points", [{ c: "annotations", id: a.id, doc: { ...now, note: pts } }]);
}

/* ---------- minimised cards (this computer only) ---------- */
const KEY = "marginalia:minimised";
const load = () => { try { return new Set(JSON.parse(localStorage.getItem(KEY) || "[]")); } catch { return new Set(); } };
let MIN = load();
const save = () => { try { localStorage.setItem(KEY, JSON.stringify([...MIN].slice(-2000))); } catch {} };
export const isMinimised = (id) => MIN.has(id);
export function setMinimised(ids, on) { for (const id of ids) { if (on) MIN.add(id); else MIN.delete(id); } save(); }
