// The Update button in the top bar. It appears when a newer installer is in
// the updates folder (see src/main/updates.js) and installs it in one click.
import { $, toast } from "./dom.js";

let latest = null;

export async function checkUpdates() {
  try { latest = await window.marginalia.updates.check(); } catch { latest = null; }
  const btn = $("#updateBtn");
  if (latest && latest.available) {
    $("#updateLabel").textContent = "Update to " + latest.available.version;
    btn.hidden = false;
  } else btn.hidden = true;
  return latest;
}

export async function installUpdate(version) {
  const btn = $("#updateBtn");
  btn.disabled = true; $("#updateLabel").textContent = "Updating…";
  const r = await window.marginalia.updates.install(version || (latest && latest.available && latest.available.version));
  if (r.ok) toast("Installing the update. Marginalia will reopen in a few seconds.");
  else { btn.disabled = false; toast(r.message, true); checkUpdates(); }
}

export function initUpdates() {
  if (!window.marginalia || !window.marginalia.updates) return;
  $("#updateBtn").addEventListener("click", () => installUpdate());
  checkUpdates();
  setInterval(checkUpdates, 5 * 60 * 1000);
  window.addEventListener("focus", () => checkUpdates());
}
