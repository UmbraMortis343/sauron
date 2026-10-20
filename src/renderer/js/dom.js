// Small DOM and text helpers shared by every module.

export const $ = (s, r = document) => r.querySelector(s);
export const $$ = (s, r = document) => [...r.querySelectorAll(s)];

// el("button", {class:"btn", onclick}, "Label", childNode, ...)
export function el(tag, attrs, ...kids) {
  const n = document.createElement(tag);
  if (attrs) for (const [k, v] of Object.entries(attrs)) {
    if (v == null || v === false) continue;
    if (k === "class") n.className = v;
    else if (k === "text") n.textContent = v;
    else if (k.startsWith("on")) n.addEventListener(k.slice(2), v);
    else if (k === "dataset") Object.assign(n.dataset, v);
    else n.setAttribute(k, v === true ? "" : v);
  }
  for (const k of kids.flat()) if (k != null && k !== false) n.append(k.nodeType ? k : document.createTextNode(String(k)));
  return n;
}

// Short stable id for a piece of text.
export function hashText(s) { let h = 2166136261; for (const c of String(s)) { h ^= c.codePointAt(0); h = Math.imul(h, 16777619); } return (h >>> 0).toString(36); }

export const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 8);

// Normalise a term for matching: lower case, single spaces, no edge punctuation.
export const norm = (s) => String(s || "").toLowerCase().replace(/[‘’]/g, "'").replace(/\s+/g, " ")
  .replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, "").trim();

export const escRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

export const ago = (t) => {
  const s = (Date.now() - t) / 1000;
  if (s < 60) return "just now";
  if (s < 3600) return Math.floor(s / 60) + "m ago";
  if (s < 86400) return Math.floor(s / 3600) + "h ago";
  return new Date(t).toLocaleDateString(undefined, { day: "numeric", month: "short" });
};

export function toast(msg, err) {
  const t = el("div", { class: "toast" + (err ? " err" : ""), text: msg });
  $("#toasts").append(t);
  setTimeout(() => t.remove(), err ? 6000 : 3200);
}

export function b64ToBytes(b64) { const s = atob(b64); const u = new Uint8Array(s.length); for (let i = 0; i < s.length; i++) u[i] = s.charCodeAt(i); return u; }
export function bytesToB64(bytes) { const u = new Uint8Array(bytes); let s = ""; for (let i = 0; i < u.length; i += 0x8000) s += String.fromCharCode.apply(null, u.subarray(i, i + 0x8000)); return btoa(s); }

export async function hashBytes(bytes) {
  const d = await crypto.subtle.digest("SHA-256", bytes);
  return [...new Uint8Array(d)].slice(0, 10).map((b) => b.toString(16).padStart(2, "0")).join("");
}

const ICONS = {
  share: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><circle cx="18" cy="5" r="2.5"/><circle cx="6" cy="12" r="2.5"/><circle cx="18" cy="19" r="2.5"/><path d="m8.2 10.8 7.6-4.4M8.2 13.2l7.6 4.4"/></svg>',
  team: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><circle cx="9" cy="8" r="3.2"/><path d="M3.5 19.5c.6-3.3 2.8-5.2 5.5-5.2s4.9 1.9 5.5 5.2"/><circle cx="16.5" cy="9.2" r="2.6"/><path d="M15.6 14.4c2.5-.3 4.4 1.4 4.9 4.6"/></svg>',
  more: '<svg viewBox="0 0 24 24" fill="currentColor"><circle cx="5" cy="12" r="1.6"/><circle cx="12" cy="12" r="1.6"/><circle cx="19" cy="12" r="1.6"/></svg>',
  pin: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><path d="M9 4h6l-1 6 3 3H7l3-3z"/><path d="M12 13v7"/></svg>',
  x: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><path d="m6 6 12 12M18 6 6 18"/></svg>',
  locate: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><circle cx="12" cy="12" r="6"/><path d="M12 3v3M12 18v3M3 12h3M18 12h3"/></svg>',
  note: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><path d="M4 20h4L19 9l-4-4L4 16z"/><path d="m13 7 4 4"/></svg>',
  mic: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><rect x="9" y="3" width="6" height="11" rx="3"/><path d="M5.5 11a6.5 6.5 0 0 0 13 0M12 17.5V21M8.5 21h7"/></svg>',
  chat: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><path d="M5 5h14v10H9l-4 4z"/></svg>',
  book: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><path d="M5 4h11a3 3 0 0 1 3 3v13H8a3 3 0 0 1-3-3z"/><path d="M5 17a3 3 0 0 1 3-3h11"/></svg>',
  trash: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><path d="M4 7h16M10 11v6M14 11v6M6 7l1 13h10l1-13M9 7V4h6v3"/></svg>',
};
// A small button with an icon and (optionally) a word after it.
export function labelBtn(name, label, onclick, { text = label, cls = "btn", title = label } = {}) {
  const b = el("button", { class: cls + (text ? "" : " icon-only"), "aria-label": label, title, onclick });
  b.innerHTML = ICONS[name];
  if (text) b.append(document.createTextNode(text));
  return b;
}
export function iconBtn(name, label, onclick, cls = "icon") {
  const b = el("button", { class: cls, "aria-label": label, title: label, onclick });
  b.innerHTML = ICONS[name];
  return b;
}

// Light Markdown for Claude's replies: paragraphs, bullet and numbered lists,
// **bold**, *italic*, `code` and links. Built as DOM nodes, never as HTML.
export function renderMarkdown(src) {
  const frag = document.createDocumentFragment();
  const blocks = String(src || "").replace(/\r/g, "").split(/\n{2,}/);
  for (const block of blocks) {
    const lines = block.split("\n").filter((l) => l.trim());
    if (!lines.length) continue;
    const bullet = /^\s*[-*•]\s+/, numbered = /^\s*\d+[.)]\s+/;
    if (lines.every((l) => bullet.test(l)) || lines.every((l) => numbered.test(l))) {
      const isNum = numbered.test(lines[0]);
      const list = el(isNum ? "ol" : "ul");
      for (const l of lines) list.append(el("li", {}, ...inline(l.replace(isNum ? numbered : bullet, ""))));
      frag.append(list);
    } else {
      const p = el("p");
      lines.forEach((l, i) => { if (i) p.append(el("br")); p.append(...inline(l.replace(/^#{1,6}\s+/, ""))); });
      frag.append(p);
    }
  }
  return frag;
}
function inline(text) {
  const out = [];
  const re = /(`[^`]+`)|(\*\*[^*]+\*\*)|(\[[^\]]+\]\((https?:\/\/[^)\s]+)\))|(https?:\/\/[^\s)]+)|((?:^|(?<=\s))[*_][^*_\s][^*_]*[*_](?=\s|[.,;:!?]|$))/g;
  let last = 0, m;
  while ((m = re.exec(text))) {
    if (m.index > last) out.push(text.slice(last, m.index));
    const t = m[0];
    if (m[1]) out.push(el("code", { text: t.slice(1, -1) }));
    else if (m[2]) out.push(el("strong", { text: t.slice(2, -2) }));
    else if (m[3]) out.push(el("a", { href: m[4], target: "_blank", rel: "noreferrer", text: t.slice(1, t.indexOf("](")) }));
    else if (m[5]) { const url = t.replace(/[.,;:]+$/, ""); out.push(el("a", { href: url, target: "_blank", rel: "noreferrer", text: url })); if (url.length < t.length) out.push(t.slice(url.length)); }
    else if (m[6]) out.push(el("em", { text: t.slice(1, -1) }));
    last = m.index + t.length;
  }
  if (last < text.length) out.push(text.slice(last));
  return out;
}

export async function copyText(text) {
  try { await navigator.clipboard.writeText(text); toast("Copied."); } catch { toast("Couldn't copy. Select the text and press Ctrl+C.", true); }
}

// Simple modal shell: returns {scrim, close}. Escape and clicking outside close it.
export function modal(content, { onClose } = {}) {
  const scrim = el("div", { class: "scrim" }, content);
  const esc = (e) => { if (e.key === "Escape") close(); };
  function close() { scrim.remove(); document.removeEventListener("keydown", esc); onClose && onClose(); }
  scrim.addEventListener("click", (e) => { if (e.target === scrim) close(); });
  document.addEventListener("keydown", esc);
  document.body.append(scrim);
  return { scrim, close };
}

// Google a term or passage in the default browser. Costs no Claude usage.
export function googleQuery(text) {
  const t = String(text || "").replace(/\s+/g, " ").trim();
  if (!t) return "";
  if (t.length <= 120) return t;
  return t.slice(0, 120).replace(/\s+\S*$/, "");
}
export function searchGoogle(text) {
  const q = googleQuery(text);
  if (!q) return;
  window.marginalia.webSearch(q);
  toast("Searching Google for “" + (q.length > 50 ? q.slice(0, 50) + "…" : q) + "” in your browser.");
}
export const GOOGLE_SVG = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><circle cx="11" cy="11" r="6.5"/><path d="m16 16 4.5 4.5"/></svg>';
