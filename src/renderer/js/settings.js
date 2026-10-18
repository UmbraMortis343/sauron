// Settings: your research brief, how Claude connects, and the library folder.
import { el, modal, toast, copyText } from "./dom.js";
import { S } from "./state.js";
import { refreshClaudeStatus } from "./discuss.js";
import { renderAll } from "./views.js";
import { menuTrigger, setMenuTrigger } from "./hlmenu.js";
import { checkUpdates, installUpdate } from "./updates.js";

const INSTALL_CMD = "irm https://claude.ai/install.ps1 | iex";

export async function openSettings({ focus } = {}) {
  const api = window.marginalia;
  const [lib, info] = await Promise.all([api.libraryInfo(), api.appInfo()]);
  await refreshClaudeStatus();

  /* ---- research brief ---- */
  const briefDoc = S.backend.get("meta", "brief") || {};
  const brief = el("textarea", { id: "briefText", rows: 5, maxlength: "4000", placeholder: "What are you researching, and why? What would make a paper useful to you?" });
  brief.value = briefDoc.text || "";
  const briefMsg = el("span", { class: "hint", text: briefDoc.suggested ? "Suggested from your project. Edit it so it says what you mean." : "" });
  let briefTimer;
  const saveBrief = async () => {
    clearTimeout(briefTimer);
    const text = brief.value.trim();
    if (text === (S.backend.get("meta", "brief") || {}).text) return;
    await S.backend.put("meta", "brief", { text, at: Date.now() });
    briefMsg.className = "ok-text"; briefMsg.textContent = "Saved. Claude will use this in new conversations.";
  };
  brief.addEventListener("input", () => { clearTimeout(briefTimer); briefTimer = setTimeout(saveBrief, 800); });
  brief.addEventListener("blur", saveBrief);

  /* ---- Claude ---- */
  const claudeSec = el("section", { class: "settings-sec", id: "claudeSec" });
  const renderClaude = () => {
    const c = S.claude;
    const engineRadio = (value, label, sub) => {
      const input = el("input", { type: "radio", name: "engine", id: "engine-" + value, value, checked: c.engine === value });
      input.addEventListener("change", async () => { await api.claude.configure({ engine: value }); await refreshClaudeStatus(); renderClaude(); renderAll(); });
      return el("label", { class: "radio", for: "engine-" + value }, input, el("span", {}, el("b", { text: label }), el("small", { text: sub })));
    };

    const nodes = [
      el("h3", { text: "Claude" }),
      el("div", { class: "radios" },
        engineRadio("claude-code", "Your Claude plan, through Claude Code", "Uses the Claude Code app installed on this computer and the account you signed in with. Replies count toward your plan's usage."),
        engineRadio("api", "Anthropic API key", "Billed per reply on an API account, separate from your Claude plan.")),
    ];

    if (c.engine === "claude-code") {
      const cli = c.cli || {};
      let status;
      if (!cli.found) {
        status = el("div", { class: "status-box warn" },
          el("p", {}, el("b", { text: "Claude Code isn't installed yet. " }), "It needs a Pro, Max, Team or Enterprise plan. To install it, open PowerShell and run:"),
          el("div", { class: "key-row" }, el("code", { class: "cmd", text: INSTALL_CMD }), el("button", { class: "btn", type: "button", onclick: () => copyText(INSTALL_CMD) }, "Copy")),
          el("p", { text: "Then open a new terminal, run claude once, and sign in with your Claude account. Come back and press Check again." }));
      } else if (!cli.loggedIn) {
        status = el("div", { class: "status-box warn" },
          el("p", {}, el("b", { text: "Claude Code is installed but not signed in. " }), "Open a terminal, run claude, and sign in with your Claude account."));
      } else if (cli.authMethod && cli.authMethod !== "claude.ai") {
        status = el("div", { class: "status-box" },
          el("p", {}, el("b", { text: "Connected to Claude Code" + (cli.version ? " " + cli.version : "") + ". " }),
            "It's signed in with " + (cli.authMethod === "api_key" ? "an API key" : "a token") + " rather than a Claude account, so replies may be billed to that instead of your plan. To use your plan, run claude auth login in a terminal."));
      } else {
        status = el("div", { class: "status-box ok" },
          el("p", {}, el("b", { text: "Connected to Claude Code" + (cli.version ? " " + cli.version : "") + ". " }), "Replies use your Claude plan."));
      }
      const model = el("select", { id: "claudeModel" },
        ...[["default", "Claude Code's default"], ["sonnet", "Sonnet"], ["opus", "Opus"], ["haiku", "Haiku (fastest)"]]
          .map(([v, l]) => el("option", { value: v, selected: c.model === v }, l)));
      model.addEventListener("change", async () => { await api.claude.configure({ model: model.value }); await refreshClaudeStatus(); });
      const web = el("input", { type: "checkbox", id: "claudeWeb", checked: !!c.web });
      web.addEventListener("change", async () => { await api.claude.configure({ web: web.checked }); await refreshClaudeStatus(); });
      const cliPath = el("input", { type: "text", id: "cliPath", value: c.cliPath || "", placeholder: cli.path || "Found automatically", spellcheck: "false" });
      cliPath.addEventListener("change", async () => { await api.claude.configure({ cliPath: cliPath.value.trim() || null }); await refreshClaudeStatus(true); renderClaude(); renderAll(); });

      nodes.push(status,
        el("div", { class: "row-end", style: "justify-content:flex-start" },
          el("button", { class: "btn", type: "button", onclick: async (e) => { e.currentTarget.textContent = "Checking…"; await refreshClaudeStatus(true); renderClaude(); renderAll(); } }, "Check again")),
        el("div", { class: "field" }, el("label", { for: "claudeModel", text: "Model" }), model),
        el("label", { class: "check", for: "claudeWeb" }, web, el("span", { text: "Let Claude search the web when it helps (it lists its sources)" })),
        el("details", {}, el("summary", { text: "Advanced" }),
          el("div", { class: "field" }, el("label", { for: "cliPath", text: "Path to claude.exe" }), cliPath,
            el("span", { class: "hint", text: "Only needed if Marginalia can't find Claude Code on its own." }))));
    } else {
      const keyInput = el("input", { type: "password", id: "claudeKey", placeholder: c.hasKey ? "A key is saved. Paste a new one to replace it." : "sk-ant-…", autocomplete: "off", spellcheck: "false" });
      const keyMsg = el("span", { class: c.hasKey ? "ok-text" : "hint", text: c.hasKey ? "Key saved." : "No key saved yet. Create one at console.anthropic.com." });
      const saveKey = async () => {
        const v = keyInput.value.trim(); if (!v) { keyInput.focus(); return; }
        const r = await api.claude.setKey(v);
        if (r.ok) { await refreshClaudeStatus(); renderClaude(); renderAll(); toast("API key saved."); }
        else { keyMsg.className = "hint"; keyMsg.textContent = r.message; }
      };
      keyInput.addEventListener("keydown", (e) => { if (e.key === "Enter") saveKey(); });
      nodes.push(
        el("div", { class: "key-row" }, keyInput, el("button", { class: "btn primary", type: "button", onclick: saveKey }, "Save key")),
        el("div", { class: "row-end", style: "justify-content:space-between;align-items:center" }, keyMsg,
          c.hasKey ? el("button", { class: "btn ghost danger", type: "button", onclick: async () => { await api.claude.setKey(""); await refreshClaudeStatus(); renderClaude(); renderAll(); } }, "Remove key") : null),
        el("p", { class: "hint", text: "The key is encrypted with your Windows account. Model: " + (c.apiModel || "") + "." }));
    }
    claudeSec.replaceChildren(...nodes);
  };
  renderClaude();

  /* ---- library ---- */
  const changeBtn = el("button", { class: "btn", type: "button", onclick: async () => {
    const r = await api.changeLibrary();
    if (r.changed) { toast("Library moved to " + r.path + ". Reloading…"); setTimeout(() => location.reload(), 800); }
  } }, "Use a different folder…");

  const box = el("div", { class: "dialog wide", role: "dialog", "aria-label": "Settings" },
    el("h2", { text: "Settings" }),
    el("section", { class: "settings-sec", id: "briefSec" },
      el("h3", { text: "Your research" }),
      el("p", { class: "hint", text: "Claude reads this at the start of every discussion, along with the paper, your highlights and your glossary." }),
      brief, briefMsg),
    syncSec(),
    claudeSec,
    readingSec(),
    lookupsSec(),
    updatesSec(),
    el("section", { class: "settings-sec" },
      el("h3", { text: "Library folder" }),
      el("p", { class: "hint", text: "Everything is saved here: one database file (library.db) with your papers' records, highlights, glossary, discussions and search index, plus a pdfs folder. Sync keeps your computers in step; Export → Full backup saves a copy you can keep anywhere." }),
      el("div", { class: "path", text: lib.path }),
      el("div", { class: "row-end", style: "justify-content:flex-start" },
        el("button", { class: "btn", type: "button", onclick: () => api.revealLibrary() }, "Open folder"), changeBtn)),
    el("section", { class: "settings-sec" },
      el("h3", { text: "About" }),
      el("p", { class: "hint", text: "Marginalia " + info.version + " · Electron " + info.electron })),
    el("div", { class: "row-end" }, el("button", { class: "btn primary", type: "button", onclick: () => m.close() }, "Done")));
  const m = modal(box, { onClose: () => { saveBrief(); renderAll(); } });

  if (focus === "sync") { const s = document.getElementById("syncSec"); if (s) { s.scrollIntoView({ block: "start" }); const f = s.querySelector("input"); if (f) f.focus(); } }
  else if (focus === "brief") { brief.focus(); brief.setSelectionRange(brief.value.length, brief.value.length); }
  else if (focus === "claude") claudeSec.scrollIntoView({ block: "start" });
}

// Paper lookups: OpenAlex and Semantic Scholar, for the paper map, references and suggestions.
function lookupsSec() {
  const sec = el("section", { class: "settings-sec", id: "lookupsSec" });
  window.marginalia.scholar.config().then((cfg) => {
    const on = cfg.enabled !== false;
    const key = el("input", { type: "password", id: "oaKey", placeholder: "Optional", value: cfg.openalexKey || "", autocomplete: "off" });
    const msg = el("span", { class: "hint" });
    sec.replaceChildren(
      el("h3", { text: "Paper lookups" }),
      el("p", { class: "hint", text: "The paper map, right-clicking a citation, and suggestions look papers up in OpenAlex and Semantic Scholar, two free public databases. They see the titles and DOIs being looked up, nothing else. No Claude usage." }),
      el("label", { class: "check" }, el("input", { type: "checkbox", checked: on ? true : null, onchange: async (e) => { await window.marginalia.scholar.configure({ enabled: e.target.checked }); toast(e.target.checked ? "Paper lookups on." : "Paper lookups off."); } }), "Look papers up online"),
      el("div", { class: "field" }, el("label", { for: "oaKey", text: "OpenAlex key" }), key,
        el("p", { class: "hint" }, "Works without one. A free key (make an account at openalex.org, then copy it from Settings → API) gives 10× the daily allowance.")),
      el("div", { class: "row-end", style: "justify-content:flex-start;align-items:center" },
        el("button", { class: "btn", type: "button", onclick: async () => { await window.marginalia.scholar.configure({ openalexKey: key.value.trim() || null }); msg.textContent = key.value.trim() ? "Key saved." : "Key removed."; } }, "Save key"), msg));
  });
  return sec;
}

function readingSec() {
  const cur = menuTrigger();
  const opt = (value, label, sub) => {
    const input = el("input", { type: "radio", name: "hlTrigger", id: "hlTrigger-" + value, value, checked: cur === value });
    input.addEventListener("change", () => setMenuTrigger(value));
    return el("label", { class: "radio", for: "hlTrigger-" + value }, input, el("span", {}, el("b", { text: label }), el("small", { text: sub })));
  };
  return el("section", { class: "settings-sec" },
    el("h3", { text: "Highlight menu" }),
    el("p", { class: "hint", text: "The quick menu on a highlight lets you chat with Claude, edit the note, change the type or add it to the glossary." }),
    el("div", { class: "radios" },
      opt("click", "Open when I click a highlight", "Calmer while reading."),
      opt("hover", "Open when I hover over a highlight", "Faster, but can pop up when you don't mean it.")));
}

function updatesSec() {
  const sec = el("section", { class: "settings-sec", id: "updatesSec" });
  const render = (st) => {
    const a = st && st.available;
    const mb = a && a.size ? ` (${Math.round(a.size / 1048576)} MB download)` : "";
    const status = !st ? el("p", { class: "hint", text: "Checking…" })
      : a ? el("div", { class: "status-box ok" },
          el("p", {}, el("b", { text: "Version " + a.version + " is ready. " }), (a.source === "cloud" ? "Marginalia downloads it" + mb + ", then " : "Marginalia ") + "closes, updates and reopens in a few seconds."),
          a.notes ? el("p", { class: "hint", text: "What's new: " + a.notes }) : null,
          el("div", { class: "row-end", style: "justify-content:flex-start" }, el("button", { class: "btn primary", type: "button", onclick: () => installUpdate(a.version) }, "Update now")))
      : el("p", { class: "ok-text", text: "You're up to date (" + st.current + ")." });
    const cloud = !st ? null
      : !st.cloud.signedIn ? "Sign in to Sync and new versions arrive here automatically."
      : st.cloud.error ? "Couldn't check the cloud for updates: " + st.cloud.error
      : "Checks your cloud account for new versions" + (st.cloud.version ? " (newest there: " + st.cloud.version + ")" : "") + ", and this folder for installers:";
    sec.replaceChildren(
      el("h3", { text: "Updates" }),
      el("p", { class: "hint", text: cloud || "New versions come from your cloud account, or as installers dropped into this folder." }),
      el("div", { class: "path", text: st ? st.folder + (st.folderExists ? "" : " (doesn't exist yet)") : "…" }),
      status,
      el("div", { class: "row-end", style: "justify-content:flex-start" },
        el("button", { class: "btn", type: "button", onclick: async () => render(await checkUpdates()) }, "Check now"),
        el("button", { class: "btn", type: "button", onclick: async () => render(await window.marginalia.updates.chooseFolder()) }, "Use a different folder…"),
        el("button", { class: "btn", type: "button", onclick: () => window.marginalia.updates.reveal() }, "Open folder")));
  };
  render(null);
  checkUpdates().then(render);
  return sec;
}

/* ---------- cloud sync ---------- */
function syncSec() {
  const api = window.marginalia;
  const sec = el("section", { class: "settings-sec", id: "syncSec" });
  let busy = false;
  const render = (st) => {
    if (!st) { sec.replaceChildren(el("h3", { text: "Sync" }), el("p", { class: "hint", text: "Checking…" })); return; }
    const head = [el("h3", { text: "Sync" }), el("p", { class: "hint", text: "Keeps your papers, highlights, glossary and discussions the same on every computer you sign in on. Your library on each computer still works offline." })];
    if (!st.configured) {
      sec.replaceChildren(...head, el("div", { class: "status-box" }, el("p", { text: "Cloud sync isn't set up in this copy of Marginalia yet." })));
      return;
    }
    if (!st.email) {
      const email = el("input", { type: "email", id: "syncEmail", placeholder: "you@example.com", autocomplete: "username" });
      const pw = el("input", { type: "password", id: "syncPassword", placeholder: "Password (8+ characters)", autocomplete: "current-password" });
      const msg = el("p", { class: "hint", text: st.message || "Use the same email and password on both computers." });
      const go = async (kind) => {
        if (busy) return;
        if (!email.value.trim() || pw.value.length < 8) { msg.textContent = "Enter your email and a password of at least 8 characters."; return; }
        busy = true; msg.textContent = kind === "in" ? "Signing in…" : "Creating your account…";
        try {
          const r = kind === "in" ? await api.sync.signIn(email.value, pw.value) : await api.sync.signUp(email.value, pw.value);
          if (r.needsConfirm) { msg.textContent = "Account created. Check your email and click the confirmation link, then come back and sign in."; busy = false; return; }
          toast("Signed in. Syncing your library…"); render(r);
        } catch (e) {
          msg.textContent = /fetch failed|network|ENOTFOUND/i.test(e.message) ? "Can't reach the sync server. Check your internet connection and try again." : /invalid login/i.test(e.message) ? "That email and password don't match an account. Check them, or create an account." : /already registered/i.test(e.message) ? "There's already an account with that email. Sign in instead." : /not confirmed/i.test(e.message) ? "Confirm your email first: click the link we sent, then sign in." : "Couldn't do that: " + e.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, "");
        }
        busy = false;
      };
      pw.addEventListener("keydown", (e) => { if (e.key === "Enter") go("in"); });
      sec.replaceChildren(...head,
        el("div", { class: "field" }, el("label", { for: "syncEmail", text: "Email" }), email),
        el("div", { class: "field" }, el("label", { for: "syncPassword", text: "Password" }), pw),
        msg,
        el("div", { class: "row-end", style: "justify-content:flex-start" },
          el("button", { class: "btn primary", type: "button", onclick: () => go("in") }, "Sign in"),
          el("button", { class: "btn", type: "button", onclick: () => go("up") }, "Create account")));
      return;
    }
    const when = st.lastSync ? new Date(st.lastSync).toLocaleString([], { day: "numeric", month: "short", hour: "numeric", minute: "2-digit" }) : "not yet";
    const box = st.phase === "error" ? el("div", { class: "status-box warn" }, el("p", {}, el("b", { text: "Sync hit a problem. " }), st.message || ""))
      : st.phase === "offline" ? el("div", { class: "status-box warn" }, el("p", { text: st.message }))
      : el("div", { class: "status-box ok" }, el("p", {}, el("b", { text: "Signed in as " + st.email + ". " }), st.phase === "syncing" ? "Syncing now…" : "Everything's up to date."));
    sec.replaceChildren(...head, box,
      el("p", { class: "hint", text: "Last synced: " + when + (st.pending ? " · " + st.pending + " change" + (st.pending > 1 ? "s" : "") + " waiting to upload" : "") }),
      el("div", { class: "row-end", style: "justify-content:flex-start" },
        el("button", { class: "btn", type: "button", onclick: async () => render(await api.sync.now()) }, "Sync now"),
        el("button", { class: "btn ghost danger", type: "button", onclick: async (e) => {
          const b = e.currentTarget;
          if (!b.dataset.confirm) { b.dataset.confirm = "1"; b.textContent = "Sign out? Your library here stays"; return; }
          render(await api.sync.signOut());
        } }, "Sign out")));
  };
  render(null);
  api.sync.status().then(render);
  const off = api.sync.onStatus((st) => { if (sec.isConnected) { if (!sec.querySelector("input:focus")) render(st); } else off(); });
  return sec;
}
