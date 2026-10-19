// Speech-to-text model files (Whisper base.en, about 80 MB). They're downloaded
// once, on first use, into the app's data folder and served to the page at
// app://marginalia/models/… . The transcription itself runs in the page
// (src/renderer/js/speech-worker.js), on this computer: no audio leaves it.
const path = require("node:path");
const fs = require("node:fs");
const fsp = require("node:fs/promises");
const { app, net } = require("electron");

const MODEL = "Xenova/whisper-base.en";
const FILES = [
  ["config.json", 2e3], ["generation_config.json", 2e3], ["preprocessor_config.json", 400], ["tokenizer.json", 2.1e6],
  ["tokenizer_config.json", 900], ["special_tokens_map.json", 2e3], ["added_tokens.json", 2e3], ["normalizer.json", 53e3],
  ["onnx/encoder_model_quantized.onnx", 23.2e6], ["onnx/decoder_model_merged_quantized.onnx", 53.7e6],
];
const TOTAL = FILES.reduce((s, [, n]) => s + n, 0);
// Tests point this at a local folder (file://…/) instead of Hugging Face.
const SOURCE = process.env.MARGINALIA_TEST_MODEL_SOURCE || "https://huggingface.co/" + MODEL + "/resolve/main/";

const modelsDir = () => path.join(app.getPath("userData"), "models");
const dirFor = () => path.join(modelsDir(), ...MODEL.split("/"));

function ready() { return FILES.every(([f]) => fs.existsSync(path.join(dirFor(), f))); }
function status() { return { ready: ready(), model: MODEL, mb: Math.round(TOTAL / 1e6), downloading: !!job }; }

// Where app://marginalia/models/<path> lives on disk.
function resolve(urlPath) {
  const rel = decodeURIComponent(urlPath).replace(/^\/models\//, "");
  const file = path.normalize(path.join(modelsDir(), rel));
  return file.startsWith(modelsDir() + path.sep) ? file : null;
}

let job = null;
function download(onProgress = () => {}) {
  if (job) return job;
  job = (async () => {
    let done = 0;
    for (const [f, guess] of FILES) {
      const dest = path.join(dirFor(), f);
      if (fs.existsSync(dest)) { done += fs.statSync(dest).size || guess; onProgress(Math.min(99, Math.round((done / TOTAL) * 100))); continue; }
      await fsp.mkdir(path.dirname(dest), { recursive: true });
      const res = await net.fetch(SOURCE + f);
      if (!res.ok) throw new Error("Couldn't download the speech model (" + res.status + " for " + f + ").");
      const tmp = dest + ".part";
      const out = fs.createWriteStream(tmp);
      try {
        const reader = res.body.getReader(); let last = 0;
        for (;;) {
          const { done: end, value } = await reader.read(); if (end) break;
          if (!out.write(Buffer.from(value))) await new Promise((r) => out.once("drain", r));
          done += value.length;
          const pct = Math.min(99, Math.round((done / TOTAL) * 100)); if (pct !== last) { last = pct; onProgress(pct); }
        }
        await new Promise((r, j) => out.end((e) => (e ? j(e) : r())));
        await fsp.rename(tmp, dest);
      } catch (e) { out.destroy(); await fsp.unlink(tmp).catch(() => {}); throw e; }
    }
    onProgress(100);
    return status();
  })().finally(() => { job = null; });
  return job;
}

async function remove() { await fsp.rm(dirFor(), { recursive: true, force: true }); return status(); }

module.exports = { status, download, remove, resolve };
