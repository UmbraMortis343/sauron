// Works out what someone pasted back from a password-reset email:
//  - the code from the email ("123456")                       → { code }
//  - the link itself (…/verify?token=…&type=recovery)          → { tokenHash }
//  - the address the link ended up on after clicking it,
//    a page that doesn't load (…#access_token=…&refresh_token=…) → { session }
//  - that address when the link had expired (…#error_description=…) → { error }
// Links wrapped by mail apps (Gmail, Outlook safe links) are unwrapped first.
function readReset(input) {
  let s = String(input || "").trim();
  if (!s) return { error: "Paste the code or the link from the email." };
  if (/^\d{6,10}$/.test(s.replace(/\s+/g, ""))) return { code: s.replace(/\s+/g, "") };
  for (let i = 0; i < 3; i++) { try { const d = decodeURIComponent(s); if (d === s) break; s = d; } catch { break; } }
  const get = (name) => { const m = s.match(new RegExp("[?&#]" + name + "=([^&#\\s]+)")); return m ? m[1].replace(/\+/g, " ") : null; };
  const err = get("error_description") || get("error");
  if (err) return { error: /expired|invalid/i.test(err) ? "That link has expired or was already used. Send a new email." : "The link didn't work: " + err };
  const access = get("access_token"), refresh = get("refresh_token");
  if (access && refresh) return { session: { access_token: access, refresh_token: refresh } };
  const hash = get("token");
  if (hash) return { tokenHash: hash };
  return { error: "That doesn't look like the code or link from the email. Paste the whole link, or just the code." };
}

module.exports = { readReset };
