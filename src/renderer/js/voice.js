// Voice notes on highlights: record a short clip with the microphone, play it
// back from the highlight menu or the Notes list. Clips are small .webm files
// in the library's "voice" folder and sync like PDFs do. In a team library,
// each clip shows who recorded it.
import { el, toast, uid } from "./dom.js";
import { S, byMe, whoWrote, isMine } from "./state.js";

const MAX_MS = 5 * 60 * 1000;
const api = () => window.marginalia;
export const fmt = (ms) => { const s = Math.max(0, Math.round(ms / 1000)); return Math.floor(s / 60) + ":" + String(s % 60).padStart(2, "0"); };

/* ---------- recording ---------- */
let rec = null;   // { annId, mr, stream, chunks, start, tick, stopTimer, box, cancelled }
export const recording = () => !!rec;

function micError(e) {
  const n = e && e.name;
  if (n === "NotAllowedError" || n === "SecurityError") return "Marginalia isn't allowed to use the microphone. On Windows: Settings → Privacy & security → Microphone → turn on \"Let desktop apps access your microphone\".";
  if (n === "NotFoundError" || n === "OverconstrainedError") return "No microphone found. Plug one in (or a headset) and try again.";
  if (n === "NotReadableError") return "The microphone is busy in another app. Close that app's call or recording and try again.";
  return "Couldn't start recording: " + ((e && e.message) || "unknown problem");
}

// Swap `slot` (an element in the menu or a card) for a small recorder. Calls onEnd() when it closes.
export async function startRecording(annId, slot, onEnd = () => {}) {
  if (rec) { toast("Already recording. Stop that one first.", true); return; }
  if (S.canWrite === false) return;
  const box = el("div", { class: "recorder", role: "group", "aria-label": "Recording a voice note" },
    el("span", { class: "rec-dot", "aria-hidden": "true" }),
    el("span", { class: "rec-time", "aria-live": "off", text: "Starting…" }),
    el("span", { class: "spacer" }),
    el("button", { class: "btn ghost small", type: "button", onclick: () => stop(true) }, "Cancel"),
    el("button", { class: "btn primary small", type: "button", onclick: () => stop(false) }, "Stop and save"));
  slot.replaceWith(box);
  const end = () => { const back = slot; if (box.isConnected) box.replaceWith(back); onEnd(); };

  let stream;
  try { stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } }); }
  catch (e) { toast(micError(e), true); end(); return; }
  const type = ["audio/webm;codecs=opus", "audio/webm"].find((t) => MediaRecorder.isTypeSupported(t)) || "";
  const mr = new MediaRecorder(stream, type ? { mimeType: type, audioBitsPerSecond: 32000 } : {});
  rec = { annId, mr, stream, chunks: [], start: performance.now(), box, cancelled: false };
  mr.ondataavailable = (e) => { if (e.data && e.data.size) rec && rec.chunks.push(e.data); };
  mr.onstop = async () => {
    const r = rec; rec = null;
    clearInterval(r.tick); clearTimeout(r.stopTimer);
    r.stream.getTracks().forEach((t) => t.stop());
    document.removeEventListener("keydown", onKey, true);
    if (r.cancelled) { end(); return; }
    const ms = Math.round(performance.now() - r.start);
    if (ms < 600) { toast("Too short to keep. Hold on a moment longer next time."); end(); return; }
    try { await saveClip(r.annId, new Blob(r.chunks, { type: "audio/webm" }), ms); toast("Voice note saved (" + fmt(ms) + ")."); }
    catch (e) { toast("Couldn't save the voice note: " + e.message, true); }
    end();
  };
  const timeEl = box.querySelector(".rec-time");
  const show = () => { const ms = performance.now() - rec.start; timeEl.textContent = "Recording " + fmt(ms) + (ms > MAX_MS - 30000 ? " · stops at 5:00" : ""); };
  rec.tick = setInterval(show, 250); show();
  rec.stopTimer = setTimeout(() => stop(false), MAX_MS);
  document.addEventListener("keydown", onKey, true);
  mr.start(1000);
  box.querySelector(".btn.primary").focus();
}

function onKey(e) {
  if (!rec) return;
  if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); stop(true); }
}

export function stop(cancel) {
  if (!rec || rec.mr.state === "inactive") return;
  rec.cancelled = !!cancel;
  rec.mr.stop();
}

async function saveClip(annId, blob, ms) {
  const key = "v-" + uid();
  await api().saveVoice(key, new Uint8Array(await blob.arrayBuffer()));
  urls.set(key, URL.createObjectURL(blob));
  const a = S.anns.get(annId);
  if (!a) { api().deleteVoice(key); throw new Error("the highlight was deleted"); }
  await S.backend.put("annotations", a.id, { ...a, voice: [...(a.voice || []), { key, ms, at: Date.now(), ...byMe() }] });
}

export async function deleteClip(annId, key) {
  const a = S.anns.get(annId); if (!a) return;
  if (player.key === key) { audio.pause(); player.key = null; paint(key); }
  await S.backend.put("annotations", a.id, { ...a, voice: (a.voice || []).filter((v) => v.key !== key) });
  api().deleteVoice(key).catch(() => {});
}

/* ---------- playback (one clip at a time) ---------- */
const audio = new Audio();
const urls = new Map();   // key -> blob: URL
const player = { key: null, loading: null };

async function urlFor(key) {
  if (urls.has(key)) return urls.get(key);
  const bytes = await api().loadVoice(key);
  if (!bytes) return null;
  const u = URL.createObjectURL(new Blob([bytes], { type: "audio/webm" }));
  urls.set(key, u);
  return u;
}

export async function toggle(key) {
  if (player.key === key && !audio.paused) { audio.pause(); return; }
  if (player.key === key && audio.src) { audio.play().catch(() => {}); return; }
  const was = player.key;
  audio.pause(); player.key = key; player.loading = key; paint(was); paint(key);
  const u = await urlFor(key).catch(() => null);
  if (player.key !== key) return;
  player.loading = null;
  if (!u) { player.key = null; paint(key); toast("This voice note hasn't downloaded yet. Check you're online and signed in to Sync.", true); return; }
  audio.src = u; audio.currentTime = 0;
  audio.play().catch((e) => { toast("Couldn't play it: " + e.message, true); });
}

// Keep every on-screen copy of a clip (menu and Notes card) in step.
function paint(key) {
  if (!key) return;
  for (const n of document.querySelectorAll('.vclip[data-key="' + key + '"]')) {
    const on = player.key === key;
    const playing = on && !audio.paused;
    n.classList.toggle("playing", playing);
    n.classList.toggle("loading", player.loading === key);
    const b = n.querySelector(".vplay");
    b.setAttribute("aria-label", playing ? "Pause voice note" : "Play voice note");
    b.innerHTML = playing ? PAUSE : PLAY;
    const total = +n.dataset.ms || (audio.duration * 1000) || 0;
    const t = on ? audio.currentTime * 1000 : 0;
    n.querySelector(".vbar i").style.width = (on && total ? Math.min(100, (t / total) * 100) : 0) + "%";
    n.querySelector(".vtime").textContent = on && t > 0 ? fmt(t) + " / " + fmt(total) : fmt(total);
  }
}
for (const ev of ["play", "pause", "timeupdate"]) audio.addEventListener(ev, () => paint(player.key));
audio.addEventListener("ended", () => { const k = player.key; player.key = null; paint(k); });

const PLAY = '<svg viewBox="0 0 24 24" fill="currentColor"><path d="M8 5.5v13l10.5-6.5z"/></svg>';
const PAUSE = '<svg viewBox="0 0 24 24" fill="currentColor"><path d="M7 5h3.5v14H7zM13.5 5H17v14h-3.5z"/></svg>';
export const MIC = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><rect x="9" y="3" width="6" height="11" rx="3"/><path d="M5.5 11a6.5 6.5 0 0 0 13 0M12 17.5V21M8.5 21h7"/></svg>';

// The list of clips on a highlight.
export function clipList(a) {
  const list = (a.voice || []).filter((v) => v && v.key);
  if (!list.length) return null;
  const editable = S.canWrite !== false;
  return el("div", { class: "vclips" }, ...list.map((v) => {
    const b = el("button", { class: "vplay", type: "button", "aria-label": "Play voice note", onclick: (e) => { e.stopPropagation(); toggle(v.key); } });
    b.innerHTML = PLAY;
    const seek = el("span", { class: "vbar", title: "Click to jump", onclick: (e) => {
      if (player.key !== v.key || !audio.src) return toggle(v.key);
      const r = e.currentTarget.getBoundingClientRect(); const total = (v.ms || audio.duration * 1000) / 1000;
      audio.currentTime = Math.max(0, Math.min(total, ((e.clientX - r.left) / r.width) * total));
    } }, el("i"));
    const who = whoWrote(v);
    const del = editable && (isMine(v) || S.lib.active !== "personal") ? el("button", { class: "vdel", type: "button", title: "Delete voice note", "aria-label": "Delete voice note", onclick: (e) => {
      e.stopPropagation();
      const x = e.currentTarget;
      if (x.dataset.confirm) return deleteClip(a.id, v.key);
      x.dataset.confirm = "1"; x.textContent = "Delete?"; x.classList.add("confirm");
      setTimeout(() => { if (x.isConnected) { delete x.dataset.confirm; x.textContent = "×"; x.classList.remove("confirm"); } }, 3500);
    } }, "×") : null;
    const n = el("div", { class: "vclip", dataset: { key: v.key, ms: String(v.ms || 0) } },
      b, seek, el("span", { class: "vtime", text: fmt(v.ms || 0) }), who ? el("span", { class: "vwho", text: who }) : null, del);
    queueMicrotask(() => paint(v.key));
    return n;
  }));
}

// Stop recording if the highlight it belongs to disappears.
export function checkRecording() { if (rec && !S.anns.has(rec.annId)) stop(true); }
