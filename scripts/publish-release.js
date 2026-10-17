// Uploads a built installer to the cloud so every computer's Update button can
// fetch it. Run by .github/workflows/release.yml; needs SUPABASE_SECRET_KEY.
//
//   node scripts/publish-release.js check            prints version=… and needed=true|false
//   node scripts/publish-release.js upload <exe>     uploads the installer, then switches latest.json to it
//
// The free plan caps a file at 50 MB, so the installer goes up in 40 MB parts
// (releases/<version>/part-00, part-01, …). latest.json is written last, so an
// app never sees a version whose parts aren't all there yet. Older versions are
// removed, keeping the current one and the one before it.
const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");
const { execSync } = require("node:child_process");
const url = process.env.SUPABASE_URL || require("../src/main/sync-config.js").url;

const BUCKET = "releases";
const PART = 40 * 1024 * 1024;
const KEY = process.env.SUPABASE_SECRET_KEY;
const version = require("../package.json").version;

const headers = (extra = {}) => ({ apikey: KEY, Authorization: "Bearer " + KEY, ...extra });
const sha256 = (buf) => crypto.createHash("sha256").update(buf).digest("hex");

async function api(method, p, body, extra) {
  const res = await fetch(`${url}/storage/v1/${p}`, { method, headers: headers(extra), body });
  if (!res.ok) throw new Error(`${method} ${p}: ${res.status} ${await res.text()}`);
  return res;
}

async function latest() {
  const res = await fetch(`${url}/storage/v1/object/${BUCKET}/latest.json`, { headers: headers() });
  if (res.status === 400 || res.status === 404) return null;
  if (!res.ok) throw new Error(`latest.json: ${res.status} ${await res.text()}`);
  return res.json();
}

async function check() {
  if (!KEY) {
    console.error("::warning::SUPABASE_SECRET_KEY isn't set, so nothing was built. Add it under the repo's Settings → Secrets and variables → Actions, then run this workflow again.");
    console.log(`version=${version}`); console.log("needed=false"); return;
  }
  const cur = await latest();
  console.log(`version=${version}`);
  console.log(`needed=${!cur || cur.version !== version}`);
}

async function upload(file) {
  if (!KEY) throw new Error("SUPABASE_SECRET_KEY isn't set.");
  const bytes = fs.readFileSync(file);
  const parts = [];
  for (let i = 0, n = 0; i < bytes.length; i += PART, n++) {
    const chunk = bytes.subarray(i, i + PART);
    const p = `${version}/part-${String(n).padStart(2, "0")}`;
    await api("POST", `object/${BUCKET}/${p}`, chunk, { "Content-Type": "application/octet-stream", "x-upsert": "true" });
    parts.push({ path: p, size: chunk.length, sha256: sha256(chunk) });
    console.log(`uploaded ${p} (${(chunk.length / 1048576).toFixed(1)} MB)`);
  }
  let notes = "";
  try { notes = execSync("git log -1 --format=%s", { encoding: "utf8" }).trim(); } catch {}
  const manifest = { version, file: path.basename(file), size: bytes.length, sha256: sha256(bytes), parts, notes, publishedAt: new Date().toISOString() };
  await api("POST", `object/${BUCKET}/latest.json`, JSON.stringify(manifest, null, 2), { "Content-Type": "application/json", "x-upsert": "true", "Cache-Control": "no-cache" });
  console.log(`latest.json now points at ${version}`);

  // Tidy up: keep this version and the one before it.
  const list = await (await api("POST", `object/list/${BUCKET}`, JSON.stringify({ prefix: "", limit: 1000 }), { "Content-Type": "application/json" })).json();
  const versions = list.filter((e) => !e.id && /^\d+\.\d+\.\d+$/.test(e.name)).map((e) => e.name)
    .sort((a, b) => { const x = a.split(".").map(Number), y = b.split(".").map(Number); return x[0] - y[0] || x[1] - y[1] || x[2] - y[2]; });
  const old = versions.filter((v) => v !== version).slice(0, -1);
  for (const v of old) {
    const files = await (await api("POST", `object/list/${BUCKET}`, JSON.stringify({ prefix: v + "/", limit: 100 }), { "Content-Type": "application/json" })).json();
    const prefixes = files.map((f) => `${v}/${f.name}`);
    if (prefixes.length) await api("DELETE", `object/${BUCKET}`, JSON.stringify({ prefixes }), { "Content-Type": "application/json" });
    console.log(`removed old version ${v}`);
  }
}

const [cmd, arg] = process.argv.slice(2);
(cmd === "check" ? check() : cmd === "upload" ? upload(arg) : Promise.reject(new Error("Use: check | upload <installer.exe>")))
  .catch((e) => { console.error(e.message); process.exit(1); });
