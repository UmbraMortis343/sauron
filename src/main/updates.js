// In-app updates from a folder on this computer.
//
// New versions arrive as "Marginalia Setup X.Y.Z.exe" files in an updates
// folder (by default the project's dist folder, where new builds land). The
// app looks there on start-up and every few minutes. When a newer version is
// waiting, the page shows an Update button. Clicking it runs that installer
// silently (/S) and reopens Marginalia (--force-run) once it's done.
// Papers and notes live in the library folder, so updating never touches them.
const { app } = require("electron");
const fs = require("node:fs");
const path = require("node:path");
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
function check(settings) {
  const folder = folderFor(settings);
  const current = app.getVersion();
  let best = null;
  try {
    for (const name of fs.readdirSync(folder)) {
      const m = name.match(FILE_RE); if (!m) continue;
      const version = `${m[1]}.${m[2]}.${m[3]}`;
      if (newer(version, current) && (!best || newer(version, best.version))) best = { version, file: path.join(folder, name) };
    }
  } catch { /* folder missing: nothing to offer */ }
  return { current, folder, folderExists: fs.existsSync(folder), available: best, canInstall: process.platform === "win32" && app.isPackaged };
}

function install(settings, version) {
  const status = check(settings);
  const target = status.available;
  if (!target || (version && target.version !== version)) return { ok: false, message: "That update isn't in the updates folder any more. Check again." };
  if (!status.canInstall) return { ok: false, message: "Updates install from the installed app on Windows. In development, run npm start to use the newest code." };
  try {
    const child = spawn(target.file, ["/S", "--updated", "--force-run"], { detached: true, stdio: "ignore", windowsHide: false });
    child.unref();
  } catch (e) {
    return { ok: false, message: "Couldn't start the installer: " + e.message };
  }
  // Give the installer a moment to start, then close so it can replace the app.
  setTimeout(() => app.quit(), 300);
  return { ok: true };
}

module.exports = { check, install, defaultFolders, folderFor };
