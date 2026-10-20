// Adding and removing papers, the sample paper, exports and backups.
import { norm, toast, b64ToBytes, bytesToB64, hashBytes } from "./dom.js";
import { S, R, KIND } from "./state.js";
import { openPaper, closeReader } from "./reader.js";
import { paperAnns, researchGroups } from "./views.js";
import { SAMPLE_TITLE, SAMPLE_GLOSSARY } from "./sample-data.js";
import { allText } from "./scholar.js";

export async function importFiles(files) {
  for (const f of files) {
    if (!/\.pdf$/i.test(f.name) && f.type !== "application/pdf") { toast(f.name + " isn't a PDF.", true); continue; }
    await addPdf(new Uint8Array(await f.arrayBuffer()), f.name.replace(/\.pdf$/i, ""));
  }
}

export async function addPdf(bytes, fallbackTitle, extra = {}, { open = true } = {}) {
  const hash = await hashBytes(bytes);
  const existing = [...S.papers.values()].find((p) => p.hash === hash);
  if (existing) { toast("“" + existing.title + "” is already in the library."); if (open) openPaper(existing.id); return existing.id; }

  let title = fallbackTitle, pages = 0;
  try {
    const d = await pdfjsLib.getDocument({ data: bytes.slice(0), isEvalSupported: false }).promise;
    pages = d.numPages;
    const meta = await d.getMetadata().catch(() => null);
    const t = meta && meta.info && meta.info.Title;
    if (t && t.trim().length > 4 && !/^(microsoft word|untitled|\w+\.(docx?|tex|pdf))/i.test(t.trim())) title = t.trim();
    d.destroy();
  } catch { toast(fallbackTitle + " couldn't be read as a PDF.", true); return; }

  let ref;
  try { ref = await S.backend.storePdf(bytes, hash); }
  catch { toast("Couldn't save that PDF to the library folder.", true); return; }
  const id = "p" + hash;
  await S.backend.put("papers", id, { title, ref, pages, size: bytes.byteLength, hash, addedBy: S.me.id, addedByName: S.me.name || undefined, addedAt: Date.now(), ...extra }).catch(() => {});
  if (open && S.cur !== id) openPaper(id);
  return id;
}

export async function loadSample(quiet) {
  const res = await fetch("assets/sample.pdf");
  await addPdf(new Uint8Array(await res.arrayBuffer()), SAMPLE_TITLE, { sample: true });
  for (const g of SAMPLE_GLOSSARY) {
    if ([...S.gloss.values()].some((x) => norm(x.term) === norm(g.term))) continue;
    await S.backend.put("glossary", "ex-" + norm(g.term).replace(/[^a-z0-9]+/g, "-"), { ...g, example: true, by: S.me.id, at: Date.now() }).catch(() => {});
  }
  if (!quiet) toast("Sample paper added with a few example glossary terms.");
}

export async function removeExamples() {
  for (const g of [...S.gloss.values()]) if (g.example) await S.backend.del("glossary", g.id).catch(() => {});
  toast("Example terms removed.");
}

export async function deletePaper(id) {
  const p = S.papers.get(id); if (!p) return;
  if (S.cur === id) closeReader();
  const anns = [...S.anns.values()].filter((a) => a.paperId === id);
  const keys = [
    ...anns.map((a) => ["annotations", a.id]),
    ...anns.map((a) => ["threads", "t-" + a.id]),
    ["threads", "tp-" + id],
    ...[...S.threads.values()].filter((t) => t.paperId === id).map((t) => ["threads", t.id]),
    ...[...S.refs.values()].filter((r) => r.paperId === id).map((r) => ["refs", r.id]),
    ...[...S.links.values()].filter((l) => l.a === id || l.b === id).map((l) => ["links", l.id]),
    ["papers", id],
  ];
  const voice = anns.flatMap((a) => (a.voice || []).map((v) => v.key));
  const { remove } = await import("./undo.js");
  await remove("Deleted “" + p.title + "”" + (anns.length ? " and its " + anns.length + " highlight" + (anns.length > 1 ? "s" : "") : ""), keys, {
    files: [() => S.backend.deletePdf(p.ref).catch(() => {}), ...voice.map((k) => () => window.marginalia.deleteVoice(k).catch(() => {}))],
  });
}

/* ---------- exports ---------- */
export async function saveFile(name, data, filters) {
  try {
    const where = await window.marginalia.saveFile({ name, data, filters });
    if (where) toast("Saved to " + where);
  } catch { toast("Couldn't save the file.", true); }
}
const MD = [{ name: "Markdown", extensions: ["md"] }];

export function researchMarkdown() {
  const groups = researchGroups().filter((g) => !g.done);
  let md = "# To research\n\n";
  for (const g of groups) {
    const where = [...new Set(g.items.map((a) => (S.papers.get(a.paperId) || {}).title + " p." + a.page))].join("; ");
    md += "- [ ] **" + g.term + "** — " + where + "\n";
    const c = g.items.find((a) => a.context); if (c) md += "  > " + c.context + "\n";
  }
  return md + (groups.length ? "" : "_Nothing left to research._\n");
}
export function glossaryMarkdown() {
  const list = [...S.gloss.values()].sort((a, b) => a.term.localeCompare(b.term));
  return "# Glossary\n\n" + list.map((g) => "## " + g.term + ((g.aliases || []).length ? " (" + g.aliases.join(", ") + ")" : "") + "\n\n" + (g.def || "") + (g.source ? "\n\n_Source: " + g.source + "_" : "") + "\n").join("\n");
}
export function notesMarkdown() {
  const p = S.papers.get(R.paperId); if (!p) return null;
  return "# Notes: " + p.title + "\n\n" + paperAnns(R.paperId).map((a) => "- **" + KIND[a.type] + "**, p." + a.page + ": “" + a.text + "”" + (a.note ? "\n  - " + a.note.replace(/\n/g, "\n    ") : "") + ((a.voice || []).length ? "\n  - 🎙 " + a.voice.length + " voice note" + (a.voice.length > 1 ? "s" : "") + " (in Marginalia)" : "")).join("\n") + "\n";
}

export async function exportKind(kind) {
  if (kind === "research") return saveFile("to-research.md", researchMarkdown(), MD);
  if (kind === "glossary") return saveFile("glossary.md", glossaryMarkdown(), MD);
  if (kind === "notes") {
    const md = notesMarkdown(); if (!md) return toast("Open a paper first.");
    return saveFile("notes-" + S.papers.get(R.paperId).title.replace(/[^\w-]+/g, "-").slice(0, 60) + ".md", md, MD);
  }
  if (kind === "backup") {
    toast("Packing your library…");
    return saveFile("marginalia-backup-" + new Date().toISOString().slice(0, 10) + ".json", await backupJson(), [{ name: "Marginalia backup", extensions: ["json"] }]);
  }
}

// A backup holds everything, PDFs included, so it can move a library between
// computers (or into the claude.ai version, which reads the same format).
async function backupJson() {
  const papers = [];
  for (const p of S.papers.values()) {
    let pdf = null; try { const b = await S.backend.loadPdf(p.ref); if (b) pdf = bytesToB64(b); } catch {}
    papers.push({ ...p, pdf });
  }
  const voice = {};
  for (const a of S.anns.values()) for (const v of a.voice || []) {
    try { const b = await window.marginalia.loadVoice(v.key); if (b) voice[v.key] = bytesToB64(b); } catch {}
  }
  return JSON.stringify({ app: "marginalia", version: 1, exportedAt: new Date().toISOString(), papers, annotations: [...S.anns.values()], glossary: [...S.gloss.values()], voice });
}

export async function restoreBackup(file) {
  let data;
  try { data = JSON.parse(await file.text()); if (data.app !== "marginalia") throw 0; }
  catch { toast("That file isn't a Marginalia backup.", true); return; }
  toast("Restoring backup…");
  const idMap = {};
  for (const p of data.papers || []) {
    if (!p.pdf) continue;
    const bytes = b64ToBytes(p.pdf); const hash = await hashBytes(bytes); const id = "p" + hash; idMap[p.id] = id;
    if (S.papers.has(id)) continue;
    try {
      const ref = await S.backend.storePdf(bytes, hash);
      await S.backend.put("papers", id, { title: p.title, ref, pages: p.pages, size: bytes.byteLength, hash, addedBy: p.addedBy || S.me.id, addedAt: p.addedAt || Date.now(), sample: !!p.sample });
    } catch {}
  }
  for (const [key, b64] of Object.entries(data.voice || {})) { try { await window.marginalia.saveVoice(key, b64ToBytes(b64)); } catch {} }
  for (const a of data.annotations || []) {
    if (S.anns.has(a.id)) continue;
    const d = { ...a, paperId: idMap[a.paperId] || a.paperId }; delete d.id;
    await S.backend.put("annotations", a.id, d).catch(() => {});
  }
  for (const g of data.glossary || []) {
    if ([...S.gloss.values()].some((x) => norm(x.term) === norm(g.term))) continue;
    const d = { ...g }; delete d.id;
    await S.backend.put("glossary", g.id, d).catch(() => {});
  }
  toast("Backup restored.");
}

/* ---------- full-text index ---------- */
// Each paper's text goes into the library database once, so search can find
// words inside papers. Runs quietly in the background, one paper at a time.
let indexing = null, indexAgain = false;
// A paper's file changed: forget its old text and index the new.
export async function reindexPaper(id) {
  const { forgetText } = await import("./scholar.js");
  forgetText(id);
  const p = S.papers.get(id); if (!p) return;
  try { const pages = await allText(p); if (pages.length) await window.marginalia.indexText(id, pages.map((text, i) => ({ page: i + 1, text }))); } catch {}
}

export function indexLibraryText() {
  if (indexing) { indexAgain = true; return indexing; }
  indexing = (async () => {
    const api = window.marginalia;
    const done = new Set(await api.textIndexed().catch(() => []));
    for (const p of [...S.papers.values()]) {
      if (done.has(p.id) || !S.papers.has(p.id)) continue;
      try {
        const pages = await allText(p);
        if (pages.length) await api.indexText(p.id, pages.map((text, i) => ({ page: i + 1, text })));
      } catch { /* PDF not on this computer yet; try again next time */ }
      await new Promise((r) => setTimeout(r, 150));
    }
  })().finally(() => { indexing = null; if (indexAgain) { indexAgain = false; setTimeout(indexLibraryText, 1000); } });
  return indexing;
}
