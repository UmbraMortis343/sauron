// Getting started: a small checklist in the corner that ticks itself off as you
// use each part of Marginalia, a "What's what" page of one-line explanations,
// and a one-off welcome card the first time you open a team library.
// The ? button in the top bar opens it any time.
import { $, el, modal } from "./dom.js";
import { S } from "./state.js";

const KEY = "marginalia:guide";
const load = () => { try { return JSON.parse(localStorage.getItem(KEY) || "{}"); } catch { return {}; } };
const save = (g) => { try { localStorage.setItem(KEY, JSON.stringify(g)); } catch {} };
let G = load();

// Things the app can't see from your data (opening the map, a paper) are noted here.
export function noteDone(flag) { if (!G[flag]) { G[flag] = Date.now(); save(G); renderGuide(); } }

const go = (fn) => () => import(fn[0]).then((m) => fn[1](m));
const STEPS = [
  { id: "open", title: "Open a paper", how: "Pick one from the library on the left, or add your own PDF.",
    done: () => !!G.opened || !!S.cur,
    show: go(["./library.js", async (m) => { if (!S.papers.size) await m.loadSample(false); else { const { openPaper } = await import("./reader.js"); openPaper([...S.papers.values()][0].id); } }]) },
  { id: "highlight", title: "Highlight something", how: "Select any text, then press 1 Important, 2 Look up, 3 Thought or 4 Discuss.",
    done: () => S.anns.size > 0, show: () => coach("Select a sentence in the paper, then choose a colour (or press 1–4).") },
  { id: "define", title: "Look up a term, then define it", how: "Look up words you don't know. Define them in To research and they're underlined in every paper.",
    done: () => [...S.gloss.values()].some((g) => !g.example), show: go(["./views.js", (m) => { m.setTab("research"); }]) },
  { id: "cite", title: "Right-click a citation", how: "Right-click a [12] in the text to see that reference and save it for later.",
    done: () => S.refs.size > 0, show: () => coach("Right-click a citation number like [12] in the paper.") },
  { id: "map", title: "Open the paper map", how: "See how your papers cite each other, and get suggestions of what to read next.",
    done: () => !!G.map, show: go(["./map.js", (m) => m.toggleMap(true)]) },
  { id: "claude", title: "Connect Claude", how: "Discuss passages with Claude using your own Claude plan (or an API key).",
    done: () => !!(S.claude && S.claude.ready), show: go(["./settings.js", (m) => m.openSettings({ focus: "claude" })]) },
  { id: "sync", title: "Sign in to Sync", how: "Keeps your computers in step, and gets you updates.",
    done: () => !!(S.sync && S.sync.email), show: go(["./settings.js", (m) => m.openSettings({ focus: "sync" })]) },
  { id: "team", title: "Make or join a team", how: "A shared library for your team. Your own stays private.",
    done: () => (S.lib.teams || []).length > 0, show: go(["./settings.js", (m) => m.openSettings({ focus: "team" })]) },
];

/* ---------- the corner checklist ---------- */
let box = null;
export function renderGuide() {
  if (!box) return;
  const done = STEPS.filter((s) => s.done()).length;
  $("#helpBtn").classList.toggle("has-news", !G.dismissed && done < STEPS.length);
  if (G.hidden || G.dismissed) { box.hidden = true; return; }
  box.hidden = false;
  if (G.collapsed || S.view === "map") {   // the map needs the room: just the pill there
    box.className = "guide collapsed";
    box.replaceChildren(el("button", { class: "guide-pill", onclick: async () => { if (S.view === "map") (await import("./map.js")).toggleMap(false); G.collapsed = false; save(G); renderGuide(); } },
      el("span", { class: "guide-ring", style: "--p:" + done / STEPS.length }), "Getting started · " + done + " of " + STEPS.length));
    return;
  }
  box.className = "guide";
  const next = STEPS.find((s) => !s.done());
  box.replaceChildren(
    el("div", { class: "guide-head" },
      el("b", { text: done === STEPS.length ? "You've tried everything" : "Getting started" }),
      el("span", { class: "hint", text: done + " of " + STEPS.length }),
      el("span", { class: "spacer" }),
      el("button", { class: "icon small", title: "Shrink", "aria-label": "Shrink", onclick: () => { G.collapsed = true; save(G); renderGuide(); } }, "–"),
      el("button", { class: "icon small", title: "Close (the ? button brings it back)", "aria-label": "Close", onclick: () => { G.hidden = true; save(G); renderGuide(); } }, "×")),
    el("div", { class: "guide-bar" }, el("i", { style: "width:" + Math.round((done / STEPS.length) * 100) + "%" })),
    el("ol", { class: "guide-steps" }, ...STEPS.map((s) => {
      const ok = s.done();
      return el("li", { class: ok ? "ok" : s === next ? "next" : "" },
        el("span", { class: "tick", "aria-hidden": "true", text: ok ? "✓" : "" }),
        el("div", {}, el("b", { text: s.title }), s === next ? el("p", { text: s.how }) : null),
        !ok ? el("button", { class: "btn small", onclick: () => s.show() }, "Show me") : null);
    })),
    el("div", { class: "guide-foot" },
      el("button", { class: "linklike small", onclick: openHelp }, "What's what"),
      el("button", { class: "linklike small", onclick: () => { G.dismissed = true; save(G); renderGuide(); } }, done === STEPS.length ? "Done, hide this" : "Don't show again")));
}

// A small speech bubble over the paper for steps you do in the text.
function coach(text) {
  const go2 = async () => {
    if (!S.cur && S.papers.size) { const { openPaper } = await import("./reader.js"); await openPaper([...S.papers.values()][0].id); }
    const { setPane } = await import("./views.js"); setPane("read");
    const old = $(".coach"); if (old) old.remove();
    const c = el("div", { class: "coach", role: "status" }, text, el("button", { class: "linklike small", onclick: () => c.remove() }, "OK"));
    $("#reader").append(c); setTimeout(() => c.remove(), 9000);
  };
  go2();
}

/* ---------- What's what ---------- */
export function openHelp() {
  const row = (k, v) => el("div", { class: "help-row" }, el("b", { text: k }), el("span", { text: v }));
  const box2 = el("div", { class: "dialog wide help", role: "dialog", "aria-label": "What's what" },
    el("h2", { text: "What's what in Marginalia" }),
    el("h3", { text: "Reading" }),
    row("Highlights", "Select text, then 1 Important, 2 Look up, 3 Thought, 4 Discuss. Click a highlight for its menu: chat, note, change type, Google, delete."),
    row("Voice notes", "Click a highlight, then the microphone, to record a thought (up to 5 minutes). It's kept as a recording and written into the note. Play it back from the highlight or the Notes list."),
    row("Dictate", "The mic in the Discuss box and in note editors writes down what you say, so you can talk to Claude instead of typing. Speech is turned into text on your computer; the first use downloads an 80 MB model."),
    row("Scanned papers", "Pages that are only pictures are read on your computer when you open the paper, so you can highlight and search them. The readable copy replaces the original and syncs. Paper menu (⋯) → Read scanned pages does it by hand."),
    row("To research", "Every Look up collects here with the sentence it came from. Define a term and it joins the glossary."),
    row("Glossary panels", "Defined terms are underlined in every paper. Hover to open a panel; terms inside open the next one. Pin to keep it; right-click a panel to close it."),
    row("References", "Right-click a citation like [12] to see the reference. Save it, Google it, open it, or find it in Litmaps."),
    row("Discuss", "Talk a passage or the whole paper through with Claude. It knows your research brief, the paper and your notes. It can suggest notes and glossary terms; you choose what to keep."),
    row("Google it", "The Google buttons search in your browser and use no Claude usage."),
    row("Search", "Ctrl+K searches everything: titles, the text inside papers, highlights, notes, the glossary and discussions. Ctrl+F searches the open paper. A match inside a paper opens at its page with the words marked."),
    el("h3", { text: "Seeing the bigger picture" }),
    row("Paper map", "Ctrl+M. Each circle is a paper, labelled by first author and year; bigger means more cited. Solid lines mean one cites the other, dashed lines shared references, thicker lines your own links. Right-click a paper to colour it. Switch By links, By year, or Citations over time (year across, citations up)."),
    row("Get a paper", "Open on a suggestion, reference or map paper opens it in Marginalia's own browser window. Sign in through your university there; any PDF you download (or the Add this PDF button on a PDF page) goes straight into your library, matched to that paper. Downloads anywhere else are left alone."),
    row("Suggestions", "In the map: Close (citations around your papers), Related (similar content), Further afield (other fields), each with a reason."),
    row("Litmaps", "Find in Litmaps copies a paper's title and DOI. Export for Litmaps saves a .bib of selected papers for its Import."),
    el("h3", { text: "Working with others" }),
    row("Sync", "Settings → Sync. One account keeps your computers in step and brings app updates."),
    row("Team library", "Settings → Team. Shared with your team; your own library stays private. The two-people button by a paper shares it into the team."),
    row("Names", "In a team library, what others wrote shows their name."),
    el("h3", { text: "Keys" }),
    row("Ctrl+K", "Search the library"), row("Ctrl+F", "Search this paper"), row("Ctrl+O", "Add PDFs"), row("Ctrl+M", "Paper map"), row("Ctrl+1 / 2 / 3", "Notes, To research, Glossary"), row("Ctrl+,", "Settings"), row("Ctrl+Z", "Bring back what you last deleted (in a text box: undo typing)"), row("Esc", "Close menus and panels"),
    el("div", { class: "row-end" },
      el("button", { class: "btn", type: "button", onclick: () => { m.close(); G.hidden = false; G.dismissed = false; G.collapsed = false; save(G); renderGuide(); } }, "Show the checklist"),
      el("button", { class: "btn primary", type: "button", onclick: () => m.close() }, "Done")));
  const m = modal(box2);
}

/* ---------- first time in a team library ---------- */
export function teamWelcome() {
  if (S.lib.active === "personal") return;
  const team = (S.lib.teams || []).find((t) => t.id === S.lib.active); if (!team) return;
  const seen = G.teams || {};
  if (seen[team.id]) return;
  G.teams = { ...seen, [team.id]: Date.now() }; save(G);
  const box2 = el("div", { class: "dialog", role: "dialog", "aria-label": "Welcome to " + team.name },
    el("h2", { text: "This is " + team.name + "'s library" }),
    el("ul", { class: "plain" },
      el("li", { text: "Everything here is shared with everyone in the team: papers, highlights, notes, the glossary, saved references, map links and discussions with Claude." }),
      el("li", { text: "What others wrote shows their name. Your questions to Claude use your own Claude account." }),
      el("li", { text: "Your own library stays private. Switch with My library / " + team.name + " at the top left." }),
      el("li", { text: "To bring a paper in, add a PDF here, or use the two-people button next to a paper in My library. That copies it along with your notes." })),
    el("div", { class: "row-end" }, el("button", { class: "btn primary", type: "button", onclick: () => m.close() }, "Got it")));
  const m = modal(box2);
}

export function initGuide() {
  box = el("aside", { class: "guide", "aria-label": "Getting started", hidden: true });
  document.body.append(box);
  $("#helpBtn").addEventListener("click", () => {
    if (G.dismissed || G.hidden) { G.dismissed = false; G.hidden = false; G.collapsed = false; save(G); renderGuide(); }
    else openHelp();
  });
  // Someone who's used the app before sees the guide shrunk, not open.
  if (!("collapsed" in G)) { G.collapsed = S.anns.size > 3 || S.papers.size > 2; save(G); }
  renderGuide();
}
