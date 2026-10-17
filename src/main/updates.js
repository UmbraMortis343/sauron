// In-app updates.
//
// New versions reach a computer two ways:
//  1. From the cloud. When code with a new version number is pushed to GitHub,
//     a GitHub Action builds the installer and uploads it to your cloud account
//     (see scripts/publish-release.js). Any computer signed in to Sync sees it.
//  2. From a folder on this computer: "Marginalia Setup X.Y.Z.exe" files in the
//     updates folder (by default the project's dist folder, where builds land).
//
// When either has a version newer than the running app, the page shows an
// Update button. Clicking it downloads the installer if needed (into the
// updates folder, checking it against its fingerprint), runs it silently (/S)
// and reopens Marginalia (--force-run) once it's done.
// Papers and notes live in the library folder, so updating never touches them.
const { app } = require("electron");
const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");
const { spawn } = require("node:child_process");

const FILE_RE = /^Marginalia Setup (\d+)\.(\d+)\.(\d+)\.exe$/i;

function defaultFolders() {
  const docs = app.getPath("documents");
  return [path.join(docs, "VS FOLDER", "marginalia", "dist"), path.join(docs, "Marginalia Updates")];
}

function folderFor(settings) {
  const chosen = settings.read().updatesFolder;
  if (chosen) return chosen;
  return defaultFolders().find((d) => fs.existsSync(d)) || defaultFolders()[1];
}

const parse = (v) => String(v).split(".").map((n) => parseInt(n, 10) || 0);
function newer(a, b) {
  const x = parse(a), y = parse(b);
  for (let i = 0; i < 3; i++) { if (x[i] !== y[i]) return x[i] > y[i]; }
  return false;
}

// The newest installer in the folder that's newer than the running app, or null.
function localBest(folder, current) {
  let best = null;
  try {
    for (const name of fs.readdirSync(folder)) {
      const m = name.match(FILE_RE); if (!m) continue;
      const version = `${m[1]}.${m[2]}.${m[3]}`;
      if (newer(version, current) && (!best || newer(version, best.version))) best = { version, source: "folder", file: path.join(folder, name) };
    }
  } catch { /* folder missing: nothing to offer */ }
  return best;
}

let lastRelease = null; // the cloud's latest.json from the last check

async function check(settings, sync) {
  const folder = folderFor(settings);
  const current = app.getVersion();
  let available = localBest(folder, current);
  let cloud = { signedIn: !!(sync && sync.user), error: null, version: null };
  if (cloud.signedIn) {
    try {
      lastRelease = await sync.release();
      cloud.version = lastRelease ? lastRelease.version : null;
      if (lastRelease && newer(lastRelease.version, current) && (!available || newer(lastRelease.version, available.version))) {
        available = { version: lastRelease.version, source: "cloud", size: lastRelease.size, notes: lastRelease.notes || "" };
      }
    } catch (e) { cloud.error = e.message; }
  }
  return { current, folder, folderExists: fs.existsSync(folder), available, cloud, canInstall: process.platform === "win32" && app.isPackaged, downloading: !!downloading };
}

let downloading = null;

// Fetch the installer from the cloud into the updates folder. Returns its path.
async function download(settings, sync, release, onProgress) {
  const folder = folderFor(settings);
  fs.mkdirSync(folder, { recursive: true });
  const final = path.join(folder, release.file || `Marginalia Setup ${release.version}.exe`);
  const fingerprint = (buf) => crypto.createHash("sha256").update(buf).digest("hex");
  if (fs.existsSync(final) && fs.statSync(final).size === release.size && fingerprint(fs.readFileSync(final)) === release.sha256) return final;
  const tmp = final + ".download";
  const out = fs.openSync(tmp, "w");
  const whole = crypto.createHash("sha256");
  let done = 0;
  try {
    for (const part of release.parts) {
      const buf = await sync.releasePart(part.path);
      if (fingerprint(buf) !== part.sha256) throw new Error("A piece of the update arrived damaged. Try again.");
      fs.writeSync(out, buf); whole.update(buf);
      done += buf.length; onProgress(Math.round((done / release.size) * 100));
    }
    if (whole.digest("hex") !== release.sha256) throw new Error("The update didn't download correctly. Try again.");
  } catch (e) {
    fs.closeSync(out); fs.rmSync(tmp, { force: true }); throw e;
  }
  fs.closeSync(out);
  fs.renameSync(tmp, final);
  return final;
}

async function install(settings, sync, version, onProgress = () => {}) {
  if (downloading) return { ok: false, message: "The update is already downloading." };
  const status = await check(settings, sync);
  const target = status.available;
  if (!target || (version && target.version !== version)) return { ok: false, message: "That update isn't available any more. Check again." };
  let file = target.file;
  if (target.source === "cloud") {
    try {
      downloading = download(settings, sync, lastRelease, onProgress);
      file = await downloading;
    } catch (e) {
      return { ok: false, message: e.message || "Couldn't download the update." };
    } finally { downloading = null; }
  }
  if (!status.canInstall) return { ok: false, downloaded: file, message: "Downloaded. Updates install from the installed app on Windows; in development, run npm start to use the newest code." };
  try {
    const child = spawn(file, ["/S", "--updated", "--force-run"], { detached: true, stdio: "ignore", windowsHide: false });
    child.unref();
  } catch (e) {
    return { ok: false, message: "Couldn't start the installer: " + e.message };
  }
  // Give the installer a moment to start, then close so it can replace the app.
  setTimeout(() => app.quit(), 300);
  return { ok: true };
}

module.exports = { check, install, defaultFolders, folderFor };
