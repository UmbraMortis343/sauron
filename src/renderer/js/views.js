// Everything drawn outside the PDF: library list, welcome screen, and the
// inspector tabs (notes, to-research list, glossary).
import { $, $$, el, norm, ago, iconBtn, labelBtn, searchGoogle, toast } from "./dom.js";
import { S, R, KIND, whoWrote } from "./state.js";
import { glossFor, openPanel, openGlossaryEditor } from "./glossary.js";
import { openPaper, gotoAnn, fitWidth } from "./reader.js";
import { deletePaper, loadSample, removeExamples, exportKind } from "./library.js";
import { renderThread, openThread, threadIdFor, threadCount } from "./discuss.js";
import { openRefs, doneRefs, refCard } from "./refs.js";
import { startRecording, clipList, micButton } from "./voice.js";
import { isMinimised, setMinimised, shortenNote } from "./notes.js";

/* ---------- derived data ---------- */
export function paperAnns(pid) {
  return [...S.anns.values()].filter((a) => a.paperId === pid).sort((a, b) => a.page - b.page || a.y - b.y);
}
export function researchGroups() {
  const map = new Map();
  for (const a of S.anns.values()) {
    if (a.type !== "lookup") continue;
    const k = norm(a.term || a.text); if (!k) continue;
    if (!map.has(k)) map.set(k, { key: k, term: a.term || a.text, items: [] });
    map.get(k).items.push(a);
  }
  const out = [...map.values()];
  out.forEach((g) => { g.gid = glossFor(g.key); g.done = !!g.gid; g.latest = Math.max(...g.items.map((a) => a.at || 0)); });
  return out.sort((a, b) => (a.done - b.done) || (b.latest - a.latest));
}

/* ---------- status pill ---------- */
export function setSync(state, text, title) {
  const p = $("#syncPill"); p.dataset.state = state;
  $("#syncText").textContent = text;
  if (title) p.title = title;
}

/* ---------- layout ---------- */
export function renderAll() { renderLibrary(); renderInspector(); if (!S.cur) renderWelcome(); }

export function setTab(t) {
  S.tab = t; S.thread = null;
  $$(".tab").forEach((b) => b.setAttribute("aria-selected", String(b.dataset.tab === t)));
  $$("#tabbar button").forEach((b) => b.setAttribute("aria-selected", String(document.body.dataset.pane === "inspect" ? b.dataset.m === t : b.dataset.m === "read")));
  renderInspector();
}
export function setPane(p) {
  document.body.dataset.pane = p;
  $$("#tabbar button").forEach((b) => b.setAttribute("aria-selected", String(p === "inspect" ? b.dataset.m === S.tab : b.dataset.m === "read")));
  if (p === "read" && R.fit && R.pages.length) requestAnimationFrame(fitWidth);
}

/* ---------- library rail ---------- */
// "My library | Team" at the top of the rail.
export function renderSwitcher() {
  const box = $("#libSwitch"); if (!box) return;
  const teams = S.lib.teams || [];
  if (!teams.length) {
    box.replaceChildren(el("span", { class: "eyebrow", text: "Library" }));
    return;
  }
  const pick = (key) => { if (key !== S.lib.active) window.marginalia.switchLibrary(key); };
  box.replaceChildren(el("div", { class: "seg lib-seg", role: "tablist", "aria-label": "Libraries" },
    el("button", { role: "tab", "aria-selected": String(S.lib.active === "personal"), onclick: () => pick("personal"), title: "Your own library" }, "My library"),
    ...teams.map((t) => el("button", { role: "tab", "aria-selected": String(S.lib.active === t.id), onclick: () => pick(t.id), title: "Shared with your team" }, t.name))));
}

// Two-people button on each paper in your library: share it with a team,
// or, if you're not in one yet, go and make one.
function teamButton(p, row) {
  const teams = S.lib.teams || [];
  const shared = teams.filter((t) => (p.sharedTo || []).includes(t.id));
  const label = !teams.length ? "Share with a team (make a team library first)" : shared.length ? "Shared with " + shared.map((t) => t.name).join(", ") + ". Click to share again or with another team" : "Share with your team";
  const b = iconBtn("team", label, (e) => {
    e.stopPropagation();
    if (!teams.length) { import("./settings.js").then((m) => m.openSettings({ focus: "team" })); return; }
    const li = row(); const old = $(".share-row", li); if (old) { old.remove(); return; }
    const box = el("div", { class: "confirm-row share-row" },
      el("span", { class: "hint", text: "Copy this paper, your highlights, notes and discussions on it, and the terms you looked up, into:" }),
      el("div", { class: "row" }, ...teams.map((t) => el("button", { class: "btn primary", disabled: (p.sharedTo || []).includes(t.id) ? true : null, onclick: () => sharePaper(p, t, box) }, (p.sharedTo || []).includes(t.id) ? "Already in " + t.name : t.name))));
    li.append(box);
  }, "icon team-btn" + (shared.length ? " on" : ""));
  return b;
}

async function sharePaper(p, team, row) {
  row.replaceChildren(el("span", { class: "hint", text: "Sharing…" }));
  try {
    const r = await window.marginalia.sharePaper(p.id, team.id);
    if (r.paper) S.backend.applyRemote([{ collection: "papers", id: p.id, doc: r.paper }]);   // shows it as shared
    toast("Shared with " + r.team + (r.notes ? ", with " + r.notes + " highlight" + (r.notes > 1 ? "s" : "") : "") + (r.threads ? ", " + r.threads + " discussion" + (r.threads > 1 ? "s" : "") : "") + (r.terms ? ", " + r.terms + " glossary term" + (r.terms > 1 ? "s" : "") : "") + ".");
  } catch (e) { toast(String(e.message || e).replace(/^Error invoking remote method '[^']+': (Error: )?/, ""), true); }
  row.remove();
}

export function renderLibrary() {
  renderSwitcher();
  if ($("#paperList input")) return;   // don't wipe a rename in progress
  const ul = $("#paperList"); ul.replaceChildren();
  const list = [...S.papers.values()].sort((a, b) => (b.addedAt || 0) - (a.addedAt || 0));
  const counts = {};
  for (const a of S.anns.values()) (counts[a.paperId] ||= { important: 0, lookup: 0, thought: 0, discuss: 0 })[a.type]++;
  if (!list.length) ul.append(S.lib.active !== "personal"
    ? el("li", { class: "empty" }, el("b", { text: "Nothing shared yet" }), "Add a PDF here, or share one from My library with the share button next to it. Everyone in the team sees it, with everyone's highlights and notes.")
    : el("li", { class: "empty" }, el("b", { text: "No papers yet" }), "Add a PDF to start reading. Everything you highlight stays linked to the page it came from."));
  for (const p of list) {
    const c = counts[p.id] || { important: 0, lookup: 0, thought: 0, discuss: 0 };
    const li = el("li", {
      class: "paper", "aria-current": String(p.id === S.cur), tabindex: "0",
      onclick: (e) => { if (e.target.closest("button,.confirm-row")) return; openPaper(p.id); document.body.dataset.rail = ""; },
      onkeydown: (e) => { if (e.key === "Enter" && e.target === li) openPaper(p.id); },
    },
      el("span", { class: "t", text: p.title }),
      iconBtn("more", "Paper options", () => {
        const row = $(".confirm-row", li); if (row) { row.remove(); return; }
        li.append(el("div", { class: "confirm-row" },
          el("button", { class: "btn", onclick: () => renamePaper(p, li) }, "Rename"),
          !p.sample && S.canWrite !== false ? el("button", { class: "btn", title: "Read pages that are scanned images, so their text can be selected and searched", onclick: () => { $(".confirm-row", li)?.remove(); import("./ocr.js").then((m) => m.readScannedPages(p.id)); } }, "Read scanned pages") : null,
          el("button", { class: "btn danger", onclick: (e) => { e.currentTarget.replaceWith(el("span", {}, "Delete it and its notes? ", el("button", { class: "btn danger", onclick: () => deletePaper(p.id) }, "Delete"))); } }, "Delete…")));
      }, "icon more"),
      el("span", { class: "m" },
        el("span", { text: (p.pages || "?") + " pp" }),
        c.important ? el("span", { class: "d", title: "Important" }, el("i", { class: "dot important" }), c.important) : null,
        c.lookup ? el("span", { class: "d", title: "Look up" }, el("i", { class: "dot lookup" }), c.lookup) : null,
        c.thought ? el("span", { class: "d", title: "Thoughts" }, el("i", { class: "dot thought" }), c.thought) : null,
        c.discuss ? el("span", { class: "d", title: "Discussed" }, el("i", { class: "dot discuss" }), c.discuss) : null,
        p.sample ? el("span", { text: "sample" }) : null,
        S.lib.active !== "personal" && whoWrote({ by: p.addedBy || p.by, byName: p.addedByName || p.byName }) ? el("span", { text: "from " + whoWrote({ by: p.addedBy || p.by, byName: p.addedByName || p.byName }) }) : null,
        S.lib.active === "personal" ? teamButton(p, () => li) : null));
    ul.append(li);
  }
  const team = (S.lib.teams || []).find((t) => t.id === S.lib.active);
  const foot = $("#railFoot"); foot.replaceChildren(
    el("span", { text: team ? "Shared with everyone in " + team.name + "." : "Your library is a folder of files on this computer." }),
    el("div", { class: "row" },
      el("button", { class: "linklike", onclick: () => window.marginalia.revealLibrary() }, "Open library folder"),
      !team && !list.some((p) => p.sample) ? el("button", { class: "linklike", onclick: () => loadSample(false) }, "Add the sample paper") : null,
      el("button", { class: "linklike", onclick: () => $("#backupInput").click() }, "Restore a backup")));
}

function renamePaper(p, li) {
  const inp = el("input", { type: "text", id: "rename-" + p.id, value: p.title, maxlength: "200" });
  const row = $(".confirm-row", li);
  const save = async () => {
    const t = inp.value.trim(); row.remove();
    if (t && t !== p.title) { await S.backend.put("papers", p.id, { ...p, title: t, titleSetByYou: true }).catch(() => {}); if (S.cur === p.id) $("#paperTitle").textContent = t; }
    renderLibrary();
  };
  inp.addEventListener("keydown", (e) => { if (e.key === "Enter") save(); if (e.key === "Escape") { row.remove(); renderLibrary(); } });
  row.replaceChildren(inp, el("button", { class: "btn primary", onclick: save }, "Save"));
  inp.focus(); inp.select();
}

/* ---------- welcome ---------- */
export function renderWelcome() {
  if (S.cur) return;
  $("#readerBar").hidden = true;
  $("#pages").replaceChildren(el("div", { class: "welcome" },
    el("span", { class: "eyebrow", text: "On this computer" }),
    el("h2", { text: "Read a paper, mark what you don't know yet, and let the glossary catch up with you." }),
    el("p", { text: "Select any text to highlight it. Terms you mark to look up collect in a list. Once you define one, it's underlined in every paper, and hovering it opens a panel you can pin. Hover a term inside that panel to open the next one." }),
    el("div", { class: "legend" },
      el("div", {}, el("span", { class: "swatch important", text: "Important" }), el("span", { text: "Crucial results, claims and numbers you'll come back to." })),
      el("div", {}, el("span", { class: "swatch lookup", text: "Look up" }), el("span", { text: "Words and phrases you need to read up on. They go to your to-research list." })),
      el("div", {}, el("span", { class: "swatch thought", text: "Thought" }), el("span", { text: "Ideas you have while reading, pinned to the passage that sparked them." })),
      el("div", {}, el("span", { class: "swatch discuss", text: "Discuss" }), el("span", { text: "Passages you want to talk through with Claude. Click any highlight later to chat, add a note or change its type." }))),
    el("div", { class: "row-end", style: "justify-content:flex-start" },
      el("button", { class: "btn primary", onclick: () => $("#fileInput").click() }, "Add a PDF"),
      el("button", { class: "btn", onclick: () => loadSample(false) }, "Try the sample paper")),
    el("p", { class: "hint", text: "You can also drop PDFs onto this window, or press Ctrl+O." })));
}

/* ---------- inspector ---------- */
export function renderInspector(scrollToEnd) {
  const groups = researchGroups();
  $("#cNotes").textContent = S.cur ? paperAnns(S.cur).length : 0;
  $("#cResearch").textContent = groups.filter((g) => !g.done).length + openRefs().length;
  $("#cGloss").textContent = S.gloss.size;
  const pane = $("#pane");
  if (pane.querySelector("textarea[id^='note-'], .recorder")) return;   // don't wipe a note being edited or a recording
  const keepScroll = pane.scrollTop;
  const focused = document.activeElement && pane.contains(document.activeElement) ? document.activeElement.id : null;
  if (S.thread && renderThread(pane)) {
    if (scrollToEnd) pane.scrollTop = pane.scrollHeight; else pane.scrollTop = keepScroll;
    const f = focused && document.getElementById(focused);
    if (f) { f.focus(); if (f.setSelectionRange) try { f.setSelectionRange(f.value.length, f.value.length); } catch {} }
    return;
  }
  if (S.tab === "notes") renderNotes(pane);
  else if (S.tab === "research") renderResearch(pane, groups);
  else renderGlossary(pane);
  pane.scrollTop = keepScroll;
  const f = focused && document.getElementById(focused);
  if (f) { f.focus(); if (f.setSelectionRange && typeof f.value === "string") try { f.setSelectionRange(f.value.length, f.value.length); } catch {} }
}

function renderNotes(pane) {
  if (!S.cur) { pane.replaceChildren(el("div", { class: "empty" }, el("b", { text: "No paper open" }), "Open a paper from the library to see its highlights and thoughts here.")); return; }
  const all = paperAnns(S.cur);
  const list = S.filter === "all" ? all : all.filter((a) => a.type === S.filter);
  const count = (t) => all.filter((a) => a.type === t).length;
  const nodes = [el("div", { class: "chips" }, ...["all", "important", "lookup", "thought", "discuss"].map((f) =>
    el("button", { class: "chip", "aria-pressed": String(S.filter === f), onclick: () => { S.filter = f; renderInspector(); } },
      f !== "all" ? el("i", { class: "dot " + f }) : null, f === "all" ? "All " + all.length : KIND[f] + " " + count(f))))];
  if (!all.length) nodes.push(el("div", { class: "empty" }, el("b", { text: "Nothing marked in this paper yet" }), "Select text in the paper, then choose Important, Look up, Thought or Discuss. Keyboard: select, then press 1, 2, 3 or 4."));
  if (list.length > 1) {
    const allMin = list.every((a) => isMinimised(a.id));
    nodes[0].append(el("span", { class: "spacer" }), el("button", { class: "chip ghost-chip", title: allMin ? "Show every note in full" : "Show each note as one line", onclick: () => { setMinimised(list.map((a) => a.id), !allMin); renderInspector(); } }, allMin ? "Expand all" : "Minimise all"));
  }
  for (const a of list) nodes.push(annCard(a));
  pane.replaceChildren(...nodes);
}

function annCard(a) {
  const card = el("article", { class: "card" + (S.focusAnn === a.id ? " focus" : ""), dataset: { id: a.id } });
  const gid = a.type === "lookup" ? glossFor(a.term || a.text) : null;
  // A compact row: the two things you do most keep their word; the rest are icons with tooltips.
  const nThread = threadCount(threadIdFor({ annId: a.id }));
  const actions = el("div", { class: "card-actions" },
    labelBtn("locate", "Show in paper", () => gotoAnn(a.id), { text: "" }),
    labelBtn("note", a.note ? "Edit note" : "Add note", () => editNote(a, card), { text: "Note" }),
    (() => { const b = labelBtn("chat", nThread ? "Discuss (" + nThread + " so far)" : "Discuss with Claude, or leave notes", () => openThread({ annId: a.id }), { text: "Discuss" }); if (nThread) b.append(el("span", { class: "count", text: nThread })); return b; })(),
    S.canWrite !== false ? labelBtn("mic", "Record a voice note", (e) => startRecording(a.id, e.currentTarget, () => renderInspector()), { text: "" }) : null,
    a.type === "lookup" ? (gid
      ? labelBtn("book", "Open the definition", (e) => openPanel(gid, e.currentTarget, { locked: true }), { text: "" })
      : labelBtn("book", "Define this term", () => openGlossaryEditor({ term: a.term || a.text }), { text: "Define" })) : null,
    labelBtn("trash", "Delete highlight", (e) => {
      const b = e.currentTarget;
      if (b.classList.contains("confirm")) { import("./undo.js").then((u) => u.removeHighlights([a])); return; }
      b.classList.add("confirm"); b.title = "Click again to delete"; b.append(document.createTextNode("Delete?"));
      setTimeout(() => { if (b.isConnected) { b.classList.remove("confirm"); b.title = "Delete highlight"; b.lastChild.nodeType === 3 && b.lastChild.remove(); } }, 3500);
    }, { text: "", cls: "btn danger" }));
  const min = isMinimised(a.id);
  if (min) card.classList.add("min");
  const toggle = el("button", { class: "min-btn", type: "button", "aria-expanded": String(!min), title: min ? "Expand" : "Minimise", "aria-label": min ? "Expand this note" : "Minimise this note",
    onclick: (e) => { e.stopPropagation(); setMinimised([a.id], !min); renderInspector(); } });
  toggle.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="m6 9 6 6 6-6"/></svg>';
  // long notes show their first lines; the rest is a click away (or shorten them to key points)
  const long = a.note && (a.note.length > 360 || a.note.split("\n").length > 7);
  const open = S.openNotes && S.openNotes.has(a.id);
  const noteEl = a.note ? el("div", { class: "note" + (long && !open ? " clamped" : ""), text: a.note }) : null;
  const noteFoot = long ? el("div", { class: "note-foot" },
    el("button", { class: "linklike small", type: "button", onclick: (e) => { e.stopPropagation(); S.openNotes ||= new Set(); if (open) S.openNotes.delete(a.id); else S.openNotes.add(a.id); renderInspector(); } }, open ? "Show less" : "Show all"),
    S.canWrite !== false && a.note.length > 420 ? el("button", { class: "linklike small", type: "button", title: "Replace this note with its 3–5 key points (you can undo)", onclick: (e) => { e.stopPropagation(); shortenNote(a); } }, "Shorten to key points") : null) : null;
  card.append(...[
    el("div", { class: "card-top" }, el("span", { class: "kind " + a.type, text: KIND[a.type] }), el("span", { text: "p. " + a.page }), whoWrote(a) ? el("span", { class: "who", text: whoWrote(a) }) : null,
      min && (a.note || (a.voice || []).length) ? el("span", { class: "min-has", title: "Has a note", text: a.note ? "note" : "voice" }) : null,
      el("span", { class: "by", text: ago(a.at || Date.now()) }), toggle),
    el("blockquote", { text: a.text, title: "Show in paper", onclick: () => gotoAnn(a.id) }),
    min ? null : noteEl,
    min ? null : noteFoot,
    min ? null : clipList(a),
    min ? null : actions,
  ].filter(Boolean));
  card.addEventListener("click", (e) => {
    if (S.focusAnn === a.id || e.target.closest("button")) return;
    S.focusAnn = a.id; $$(".card.focus").forEach((c) => c.classList.remove("focus")); card.classList.add("focus");
  });
  return card;
}

function editNote(a, card) {
  const ta = el("textarea", { id: "note-" + a.id, rows: 3, maxlength: "4000" }); ta.value = a.note || "";
  const box = el("div", { class: "field" }, ta, el("div", { class: "row-end" },
    micButton(ta, { cls: "btn ghost" }), el("span", { class: "spacer" }),
    el("button", { class: "btn ghost", onclick: () => { box.remove(); renderInspector(); } }, "Cancel"),
    el("button", { class: "btn primary", onclick: save }, "Save note")));
  async function save() {
    const v = ta.value.trim(); box.remove();
    if (v !== (a.note || "")) await S.backend.put("annotations", a.id, { ...a, note: v }).catch(() => {});
    renderInspector();
  }
  ta.addEventListener("keydown", (e) => { if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) save(); });
  const old = $(".note", card); if (old) old.replaceWith(box); else $(".card-actions", card).before(box);
  ta.focus();
}

function renderResearch(pane, groups) {
  const open = groups.filter((g) => !g.done), done = groups.filter((g) => g.done);
  const nodes = [el("div", { class: "pane-head" },
    el("p", { class: "hint", style: "flex:1", text: open.length ? open.length + " term" + (open.length > 1 ? "s" : "") + " to look into, across all papers." : "No terms waiting. Mark a word with Look up while reading." }),
    el("button", { class: "btn", onclick: () => exportKind("research") }, "Export"))];
  const refsOpen = openRefs(), refsDone = doneRefs();
  if (!groups.length && !refsOpen.length && !refsDone.length) nodes.push(el("div", { class: "empty" }, el("b", { text: "Your to-research list is empty" }), "When you hit a term you don't know, select it and choose Look up. It lands here with the sentence it came from. Define it and it moves to your glossary."));
  for (const g of open) nodes.push(researchCard(g));
  if (done.length) {
    nodes.push(el("button", { class: "chip", "aria-pressed": String(S.showDone), onclick: () => { S.showDone = !S.showDone; renderInspector(); } }, (S.showDone ? "Hide" : "Show") + " " + done.length + " researched"));
    if (S.showDone) for (const g of done) nodes.push(researchCard(g));
  }
  nodes.push(el("h3", { class: "sec-head" }, "References to follow up", el("span", { class: "count", text: String(refsOpen.length) })));
  if (!refsOpen.length && !refsDone.length) nodes.push(el("p", { class: "hint", text: "Right-click a citation like [11] while reading and choose “Interesting” to save it here. Suggestions you save from the paper map land here too." }));
  for (const r of refsOpen) nodes.push(refCard(r));
  if (refsDone.length) {
    nodes.push(el("button", { class: "chip", "aria-pressed": String(!!S.showDoneRefs), onclick: () => { S.showDoneRefs = !S.showDoneRefs; renderInspector(); } }, (S.showDoneRefs ? "Hide" : "Show") + " " + refsDone.length + " followed up"));
    if (S.showDoneRefs) for (const r of refsDone) nodes.push(refCard(r));
  }
  pane.replaceChildren(...nodes);
}

function researchCard(g) {
  const where = new Map();
  for (const a of g.items) { const t = (S.papers.get(a.paperId) || {}).title || "Removed paper"; if (!where.has(t)) where.set(t, []); where.get(t).push(a); }
  const ctxA = g.items.find((a) => a.context);
  const ctx = el("div", { class: "ctx" });
  if (ctxA) {
    const c = ctxA.context, t = ctxA.term || ctxA.text, i = c.toLowerCase().indexOf(t.toLowerCase());
    if (i >= 0) ctx.append(c.slice(0, i), el("b", { text: c.slice(i, i + t.length) }), c.slice(i + t.length)); else ctx.textContent = c;
  }
  return el("div", { class: "rgroup" + (g.done ? " done" : "") },
    el("div", { class: "term" }, g.term, g.done ? el("span", { class: "badge", text: "In glossary" }) : null, g.items.length > 1 ? el("span", { class: "count", text: "×" + g.items.length }) : null),
    el("div", { class: "where" }, ...[...where.entries()].map(([t, as], i) => el("span", {}, i ? " · " : "",
      el("button", { class: "linklike", style: "font:inherit;color:var(--muted)", onclick: () => gotoAnn(as[0].id) }, t + " p." + [...new Set(as.map((a) => a.page))].join(", "))))),
    ctxA ? ctx : null,
    el("div", { class: "card-actions" },
      g.done
        ? el("button", { class: "btn ghost", onclick: (e) => openPanel(g.gid, e.currentTarget, { locked: true }) }, "Read definition")
        : el("button", { class: "btn primary", style: "margin-left:6px", onclick: () => openGlossaryEditor({ term: g.term, fromKey: g.key }) }, "Define"),
      el("button", { class: "btn ghost", title: "Search Google in your browser. Uses no Claude usage.", onclick: () => searchGoogle(g.term) }, "Google it"),
      el("button", { class: "btn ghost danger", onclick: (e) => { e.currentTarget.replaceWith(el("button", { class: "btn danger", onclick: () => import("./undo.js").then((u) => u.removeHighlights(g.items)) }, "Remove " + g.items.length + " highlight" + (g.items.length > 1 ? "s" : ""))); } }, "Remove")));
}

function renderGlossary(pane) {
  const q = norm(S.glSearch);
  const list = [...S.gloss.values()]
    .filter((g) => !q || norm(g.term).includes(q) || (g.aliases || []).some((a) => norm(a).includes(q)) || norm(g.def).includes(q))
    .sort((a, b) => a.term.localeCompare(b.term, undefined, { sensitivity: "base" }));
  const search = el("input", { type: "search", id: "glSearch", placeholder: "Search terms and definitions", value: S.glSearch, oninput: (e) => { S.glSearch = e.target.value; renderInspector(); } });
  const nodes = [el("div", { class: "pane-head" }, el("div", { style: "flex:1;min-width:160px" }, search), el("button", { class: "btn", onclick: () => openGlossaryEditor({}) }, "New term"))];
  if ([...S.gloss.values()].some((g) => g.example)) nodes.push(el("p", { class: "hint" }, "Includes example terms from the sample paper. ", el("button", { class: "linklike", onclick: removeExamples }, "Remove examples")));
  if (!S.gloss.size) nodes.push(el("div", { class: "empty" }, el("b", { text: "No terms yet" }), "Define something from your to-research list, or add a term here. Defined terms are underlined in every paper."));
  else if (!list.length) nodes.push(el("p", { class: "hint", text: "No terms match “" + S.glSearch + "”." }));
  const wrap = el("div", { class: "gl-list" }); let letter = "";
  for (const g of list) {
    const L = (g.term[0] || "#").toUpperCase();
    if (L !== letter) { letter = L; wrap.append(el("div", { class: "letter", text: L })); }
    wrap.append(el("button", { class: "gl-item", onclick: (e) => openPanel(g.id, e.currentTarget, { locked: true }) },
      el("span", { class: "gt" }, g.term, g.example ? el("span", { class: "badge ex", text: "Example" }) : null),
      (g.aliases || []).length ? el("span", { class: "aka", text: g.aliases.join(", ") }) : null,
      el("span", { class: "gd", text: g.def || "No definition yet." })));
  }
  nodes.push(wrap);
  pane.replaceChildren(...nodes);
}
