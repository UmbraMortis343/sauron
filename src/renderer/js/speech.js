// Speech-to-text on this computer (Whisper). The model is downloaded once, the
// first time you need it (~80 MB); after that it works offline and no audio
// leaves your computer.
//
//   transcribe(blob)  → text ("" if nothing was said)
import { $, el } from "./dom.js";

const api = () => window.marginalia.speech;
const SETTING = "marginalia:transcribe";
export const autoTranscribe = () => { try { return localStorage.getItem(SETTING) !== "off"; } catch { return true; } };
export const setAutoTranscribe = (on) => { try { localStorage.setItem(SETTING, on ? "on" : "off"); } catch {} };

/* ---------- a status line that stays up while something long happens ---------- */
let bar = null;
function status(text) {
  if (!text) { if (bar) bar.remove(); bar = null; return; }
  if (!bar) { bar = el("div", { class: "toast speech-toast", role: "status" }); $("#toasts").append(bar); }
  bar.textContent = text;
}

/* ---------- the model ---------- */
let ensuring = null;
export function ensureModel() {
  if (ensuring) return ensuring;
  ensuring = (async () => {
    const st = await api().status();
    if (st.ready) return true;
    status("Downloading the speech model (" + st.mb + " MB, once)…");
    const off = api().onProgress((pct) => status("Downloading the speech model (" + st.mb + " MB, once)… " + pct + "%"));
    try {
      const r = await api().download();
      if (!r.ok) throw new Error(r.message);
      return true;
    } finally { off(); status(null); }
  })().finally(() => { ensuring = null; });
  return ensuring;
}

/* ---------- the worker ---------- */
let worker = null, seq = 0, warm = false;
const waiting = new Map();
function getWorker() {
  if (worker) return worker;
  worker = new Worker(new URL("./speech-worker.js", import.meta.url), { type: "module" });
  worker.onmessage = (e) => {
    const m = e.data || {};
    if (m.loading && !warm) status("Loading the speech model…");
    if (m.ready) { warm = true; status(null); }
    if (m.id && waiting.has(m.id)) { const w = waiting.get(m.id); waiting.delete(m.id); m.error ? w.reject(new Error(m.error)) : w.resolve(m.text); }
  };
  worker.onerror = (e) => {
    status(null);
    for (const w of waiting.values()) w.reject(new Error(e.message || "The speech engine stopped."));
    waiting.clear(); worker = null; warm = false;
  };
  return worker;
}

// Recorded audio (webm/opus) → 16 kHz mono samples, which is what Whisper takes.
async function samples(blob) {
  const buf = await blob.arrayBuffer();
  const ctx = new AudioContext({ sampleRate: 16000 });
  try {
    const audio = await ctx.decodeAudioData(buf);
    if (audio.numberOfChannels === 1) return new Float32Array(audio.getChannelData(0));
    const a = audio.getChannelData(0), b = audio.getChannelData(1), out = new Float32Array(a.length);
    for (let i = 0; i < a.length; i++) out[i] = (a[i] + b[i]) / 2;
    return out;
  } finally { ctx.close(); }
}

// Whisper writes these when it hears nothing useful.
const NOISE = /^\s*[\[(](blank_audio|silence|music|inaudible|no speech|sound|noise|beeping|beep)[^\])]*[\])]\s*$/i;

export async function transcribe(blob) {
  await ensureModel();
  const audio = await samples(blob);
  const id = ++seq;
  const text = await new Promise((resolve, reject) => {
    waiting.set(id, { resolve, reject });
    getWorker().postMessage({ id, audio }, [audio.buffer]);
  });
  return NOISE.test(text) ? "" : text.replace(/\s+/g, " ").trim();
}

export const speechStatus = () => api().status();
export const removeModel = () => api().remove();
