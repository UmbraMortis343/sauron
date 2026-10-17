// The Update button in the top bar. It appears when a newer version is waiting,
// either in your cloud account or in the updates folder (see src/main/updates.js),
// and downloads and installs it in one click.
import { $, toast } from "./dom.js";

let latest = null;
let busy = false;

export async function checkUpdates() {
  try { latest = await window.marginalia.updates.check(); } catch { latest = null; }
  const btn = $("#updateBtn");
  if (busy) return latest;
  if (latest && latest.available) {
    $("#updateLabel").textContent = "Update to " + latest.available.version;
    btn.title = latest.available.notes ? "What's new: " + latest.available.notes : "Install the new version and reopen Marginalia";
    btn.hidden = false;
  } else btn.hidden = true;
  return latest;
}

export async function installUpdate(version) {
  if (busy) return;
  busy = true;
  const btn = $("#updateBtn");
  btn.hidden = false; btn.disabled = true;
  const cloud = latest && latest.available && latest.available.source === "cloud";
  $("#updateLabel").textContent = cloud ? "Downloading…" : "Updating…";
  const r = await window.marginalia.updates.install(version || (latest && latest.available && latest.available.version));
  busy = false;
  if (r.ok) { $("#updateLabel").textContent = "Installing…"; toast("Installing the update. Marginalia will reopen in a few seconds."); }
  else { btn.disabled = false; toast(r.message, !r.downloaded); checkUpdates(); }
}

export function initUpdates() {
  if (!window.marginalia || !window.marginalia.updates) return;
  $("#updateBtn").addEventListener("click", () => installUpdate());
  window.marginalia.updates.onProgress((pct) => { if (busy) $("#updateLabel").textContent = "Downloading… " + pct + "%"; });
  // Recheck when sync signs in, so a cloud update shows up straight away.
  if (window.marginalia.sync) window.marginalia.sync.onStatus((st) => { if (st && st.phase === "synced" && !(latest && latest.cloud && latest.cloud.signedIn)) checkUpdates(); });
  checkUpdates();
  setInterval(checkUpdates, 5 * 60 * 1000);
  window.addEventListener("focus", () => checkUpdates());
}
