// Runs Whisper on this computer, off the main thread so the app stays responsive.
// Messages in:  { id, audio: Float32Array (16 kHz mono) }
// Messages out: { id, text } | { id, error } | { loading: true } | { ready: true, threads }
import { pipeline, env } from "../vendor/transformers/transformers.min.js";

env.allowRemoteModels = false;          // never fetch from the internet here
env.allowLocalModels = true;
env.localModelPath = "/models/";        // served by the main process from the app's data folder
env.useBrowserCache = false;
env.backends.onnx.wasm.wasmPaths = new URL("../vendor/transformers/", import.meta.url).href;
const threads = self.crossOriginIsolated ? Math.max(1, Math.min(4, (navigator.hardwareConcurrency || 2) - 1)) : 1;
env.backends.onnx.wasm.numThreads = threads;

let asr = null;
async function model() {
  if (asr) return asr;
  postMessage({ loading: true });
  asr = await pipeline("automatic-speech-recognition", "Xenova/whisper-base.en", { dtype: "q8", device: "wasm" });
  postMessage({ ready: true, threads });
  return asr;
}

let queue = Promise.resolve();
self.onmessage = (e) => {
  const { id, audio } = e.data || {};
  if (!id) return;
  queue = queue.then(async () => {
    try {
      const run = await model();
      const long = audio.length > 16000 * 30;
      const out = await run(audio, long ? { chunk_length_s: 30, stride_length_s: 5 } : {});
      postMessage({ id, text: String((out && out.text) || "").trim() });
    } catch (err) {
      postMessage({ id, error: (err && err.message) || String(err) });
    }
  });
};
