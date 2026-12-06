// Settings: your research brief, how Claude connects, and the library folder.
import { el, modal, toast, copyText } from "./dom.js";
import { S, DOWNLOAD_URL } from "./state.js";
import { refreshClaudeStatus } from "./discuss.js";
import { renderAll } from "./views.js";
import { menuTrigger, setMenuTrigger } from "./hlmenu.js";
import { checkUpdates, installUpdate } from "./updates.js";
import { UI_SIZES, uiSize, setUiSize, pageStyle, setPageStyle } from "./layout.js";
import { autoTranscribe, setAutoTranscribe, ensureModel, speechStatus, removeModel } from "./speech.js";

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
    teamSec(),
    claudeSec,
    readingSec(),
    appearanceSec(),
    voiceSec(),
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

  if (focus === "team") { const s = document.getElementById("teamSec"); if (s) s.scrollIntoView({ block: "start" }); }
  else if (focus === "sync") { const s = document.getElementById("syncSec"); if (s) { s.scrollIntoView({ block: "start" }); const f = s.querySelector("input"); if (f) f.focus(); } }
  else if (focus === "brief") { brief.focus(); brief.setSelectionRange(brief.value.length, brief.value.length); }
  else if (focus === "claude") claudeSec.scrollIntoView({ block: "start" });
}

// Paper lookups: OpenAlex and Semantic Scholar, for the paper map, references and suggestions.
function voiceSec() {
  const sec = el("section", { class: "settings-sec", id: "voiceSec" });
  const draw = async () => {
    const st = await speechStatus().catch(() => ({ ready: false, mb: 80 }));
    const msg = el("span", { class: "hint", text: st.ready ? "Speech model downloaded (" + st.mb + " MB)." : "Speech model not downloaded yet (" + st.mb + " MB). It downloads the first time you use the mic." });
    sec.replaceChildren(
      el("h3", { text: "Voice" }),
      el("p", { class: "hint", text: "The mic in Discuss and in note editors writes down what you say. Voice notes on highlights keep the recording and can write it into the note. Speech is turned into text on this computer (Whisper), so no audio is sent anywhere and it works offline. English only for now." }),
      el("label", { class: "check" }, el("input", { type: "checkbox", checked: autoTranscribe() ? true : null, onchange: (e) => { setAutoTranscribe(e.target.checked); toast(e.target.checked ? "Voice notes will be written into notes." : "Voice notes will be kept as recordings only."); } }), "Write voice notes into the note"),
      el("div", { class: "row-end", style: "justify-content:flex-start;align-items:center" },
        st.ready
          ? el("button", { class: "btn", type: "button", onclick: async () => { await removeModel(); toast("Speech model removed. It downloads again when you next use the mic."); draw(); } }, "Remove model")
          : el("button", { class: "btn", type: "button", onclick: async (e) => { e.currentTarget.disabled = true; try { await ensureModel(); toast("Speech model ready."); } catch (err) { toast(err.message, true); } draw(); } }, "Download now"),
        msg));
  };
  draw();
  return sec;
}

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
        el("button", { class: "btn", type: "button", onclick: async () => { await window.marginalia.scholar.configure({ openalexKey: key.value.trim() || null }); msg.textContent = key.value.trim() ? "Key saved." : "Key removed."; } }, "Save key"), msg),
      el("p", { class: "hint", style: "margin-top:10px", text: "Open on a paper uses Marginalia's own browser window: sign in through your university there, and any PDF you download in it goes straight into your library. It remembers those logins (separately from your usual browser)." }),
      el("div", { class: "row-end", style: "justify-content:flex-start;align-items:center" },
        el("button", { class: "btn", type: "button", onclick: async (e) => { await window.marginalia.paperBrowser.clearLogins(); e.currentTarget.nextElementSibling.textContent = "Signed out of every site in that window."; } }, "Sign out of publisher sites"), el("span", { class: "hint" })));
  });
  return sec;
}

/* ---------- team libraries ---------- */
function teamSec() {
  const sec = el("section", { class: "settings-sec", id: "teamSec" });
  const api = window.marginalia;
  const call = async (p) => { const r = await p; if (!r.ok) throw new Error(r.message); return r.value; };
  const refreshTeams = async () => { try { S.lib.teams = await call(api.team.refresh()); } catch {} };

  const render = () => {
    const st = S.sync || {};
    if (!st.email) {
      sec.replaceChildren(el("h3", { text: "Team" }), el("p", { class: "hint", text: "Sign in to Sync above first. Then you can make a team library, or join one with an invite code someone sent you." }));
      return;
    }
    const nameIn = el("input", { type: "text", id: "myName", maxlength: "60", placeholder: "Your name", value: st.myName || "" });
    const nameMsg = el("span", { class: "hint" });
    const saveName = async () => {
      try { await call(api.profile.set(nameIn.value)); S.me.name = nameIn.value.trim(); if (S.sync) S.sync.myName = S.me.name; nameMsg.textContent = "Saved. Your team sees this name on what you write."; }
      catch (e) { nameMsg.textContent = e.message; }
    };
    const teamName = el("input", { type: "text", id: "newTeam", maxlength: "60", placeholder: "Team name, e.g. Project Superman" });
    const code = el("input", { type: "text", id: "joinCode", maxlength: "24", placeholder: "Invite code", autocomplete: "off", style: "text-transform:uppercase;letter-spacing:.08em" });
    const msg = el("p", { class: "hint" });
    sec.replaceChildren(
      el("h3", { text: "Team" }),
      el("p", { class: "hint", text: "A team library is shared with everyone in it: papers, highlights, notes, the glossary and discussions with Claude. Your own library stays private. Share a paper into the team with the share button next to it in your library." }),
      el("div", { class: "field" }, el("label", { for: "myName", text: "Your name (shown to your team)" }),
        el("div", { class: "row-end", style: "justify-content:flex-start;align-items:center" }, nameIn, el("button", { class: "btn", type: "button", onclick: saveName }, "Save")), nameMsg),
      ...(S.lib.teams || []).map(teamCard),
      el("div", { class: "field" }, el("label", { for: "newTeam", text: (S.lib.teams || []).length ? "Make another team library" : "Make a team library" }),
        el("div", { class: "row-end", style: "justify-content:flex-start" }, teamName, el("button", { class: "btn primary", type: "button", onclick: async () => {
          if (!st.myName && !nameIn.value.trim()) { msg.textContent = "Add your name first, so your team knows who's who."; nameIn.focus(); return; }
          if (!st.myName) await saveName();
          try { const t = await call(api.team.create(teamName.value)); await refreshTeams(); toast("Made “" + t.name + "”. Invite people below."); render(); } catch (e) { msg.textContent = e.message; }
        } }, "Create"))),
      el("div", { class: "field" }, el("label", { for: "joinCode", text: "Join a team with an invite code" }),
        el("div", { class: "row-end", style: "justify-content:flex-start" }, code, el("button", { class: "btn", type: "button", onclick: async () => {
          if (!st.myName && !nameIn.value.trim()) { msg.textContent = "Add your name first, so your team knows who's who."; nameIn.focus(); return; }
          if (!st.myName) await saveName();
          try { const t = await call(api.team.join(code.value)); await refreshTeams(); toast("Joined " + (t.name || "the team") + ". Switch to it at the top of your library."); render(); } catch (e) { msg.textContent = e.message; }
        } }, "Join"))),
      msg);
  };

  const teamCard = (t) => {
    const list = el("ul", { class: "team-members" }, el("li", { class: "hint", text: "Loading members…" }));
    const extra = el("div");
    const loadMembers = async () => {
      try {
        const ms = await call(api.team.members(t.id));
        list.replaceChildren(...ms.map((m) => el("li", {},
          el("span", { text: m.name + (m.id === S.me.id ? " (you)" : "") }), el("span", { class: "role", text: m.owner ? "owner" : "member" }),
          t.owner && !m.owner ? el("button", { class: "linklike small", type: "button", onclick: async (e) => {
            e.currentTarget.replaceWith(el("button", { class: "btn danger", type: "button", onclick: async () => { try { await call(api.team.remove(t.id, m.id)); loadMembers(); } catch (err) { toast(err.message, true); } } }, "Remove " + m.name + "?"));
          } }, "Remove") : null)));
      } catch (e) { list.replaceChildren(el("li", { class: "hint", text: e.message })); }
    };
    loadMembers();
    const invite = async () => {
      try {
        const inv = await call(api.team.invite(t.id));
        const text = "Join my Marginalia team, “" + t.name + "”:\n1. Install Marginalia (Windows): " + DOWNLOAD_URL + "\n2. Open it, go to Settings → Sync and create an account, confirm your email, then sign in.\n3. In Settings → Team, enter this invite code: " + inv.code + "\nThe code works for 14 days. Marginalia keeps itself up to date after that.\n\n(Windows may say \"Windows protected your PC\" because the installer isn't signed by a paid certificate. Click More info, then Run anyway. It only asks once.)";
        extra.replaceChildren(el("div", { class: "invite-box" },
          el("span", { class: "hint", text: "Invite code (works for 14 days, up to 20 people):" }),
          el("span", { class: "invite-code", text: inv.code }),
          el("span", { class: "hint" }, "They install Marginalia from ", el("button", { class: "linklike small", type: "button", onclick: () => copyText(DOWNLOAD_URL) }, "the download page"), ", sign in, then enter the code in Settings → Team."),
          el("div", { class: "row-end", style: "justify-content:flex-start" }, el("button", { class: "btn primary", type: "button", onclick: () => copyText(text) }, "Copy invite message"), el("button", { class: "btn", type: "button", onclick: () => copyText(inv.code) }, "Copy code"))));
      } catch (e) { toast(e.message, true); }
    };
    return el("div", { class: "team-card" },
      el("h4", { text: t.name + (t.owner ? "  ·  yours" : "") }),
      list,
      el("div", { class: "row-end", style: "justify-content:flex-start" },
        S.lib.active !== t.id ? el("button", { class: "btn", type: "button", onclick: () => api.switchLibrary(t.id) }, "Open this library") : el("span", { class: "hint", text: "Showing now." }),
        t.owner ? el("button", { class: "btn", type: "button", onclick: invite }, "Invite someone") : null,
        !t.owner ? el("button", { class: "btn ghost danger", type: "button", onclick: (e) => {
          e.currentTarget.replaceWith(el("button", { class: "btn danger", type: "button", onclick: async () => { try { await call(api.team.leave(t.id)); await refreshTeams(); toast("You left " + t.name + ". Its folder stays on this computer."); if (S.lib.active === t.id) api.switchLibrary("personal"); else render(); } catch (err) { toast(err.message, true); } } }, "Leave " + t.name + "?"));
        } }, "Leave team") : null),
      extra);
  };
  render();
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

function appearanceSec() {
  const size = el("select", { id: "uiSize", onchange: (e) => setUiSize(+e.target.value) },
    ...UI_SIZES.map(([f, label]) => el("option", { value: String(f), text: label + " (" + Math.round(f * 100) + "%)", selected: Math.abs(uiSize() - f) < 0.01 ? true : null })));
  const cur = pageStyle();
  const opt = (value, label, sub) => {
    const input = el("input", { type: "radio", name: "pageStyle", id: "pageStyle-" + value, value, checked: cur === value });
    input.addEventListener("change", () => setPageStyle(value));
    return el("label", { class: "radio", for: "pageStyle-" + value }, input, el("span", {}, el("b", { text: label }), el("small", { text: sub })));
  };
  return el("section", { class: "settings-sec", id: "appearanceSec" },
    el("h3", { text: "Appearance" }),
    el("div", { class: "field" }, el("label", { for: "uiSize", text: "Size of text and buttons" }), size,
      el("p", { class: "hint", text: "Makes everything bigger or smaller, which helps on high-resolution screens. The side panel can also be made wider by dragging its left edge." })),
    el("p", { class: "hint", style: "margin-top:12px", text: "Pages in dark mode (when Windows is set to dark):" }),
    el("div", { class: "radios" },
      opt("dim", "Dimmed", "Pages stay as printed, a little darker and warmer. Easier on the eyes at night."),
      opt("dark", "Dark pages", "Light text on dark pages. Photos and X-rays will look like negatives."),
      opt("paper", "Bright white", "Exactly as printed.")));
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
  // Forgot password: null, or { step: "email" | "paste" | "new", email }
  let reset = null;
  let last = null;
  const explain = (e) => {
    const m = String(e && e.message || e).replace(/^Error invoking remote method '[^']+': (Error: )?/, "");
    return /fetch failed|network|ENOTFOUND/i.test(m) ? "Can't reach the sync server. Check your internet connection and try again."
      : /invalid login/i.test(m) ? "That email and password don't match an account. Check them, create an account, or use Forgot password."
      : /already registered/i.test(m) ? "There's already an account with that email. Sign in instead."
      : /not confirmed/i.test(m) ? "Confirm your email first: click the link we sent, then sign in."
      : /rate limit/i.test(m) ? "Too many emails sent in the last hour. Use the newest email you already have, or try again in an hour."
      : /isn't answering|expired|already used|doesn't look like|didn't work|current password|security purposes|at least 8|Paste the/i.test(m) ? m
      : "Couldn't do that: " + (m || "the cloud didn't say why. Try again in a minute.");
  };
  const actions = (...b) => el("div", { class: "row-end", style: "justify-content:flex-start" }, ...b);
  const newPasswordFields = (idPrefix) => {
    const a = el("input", { type: "password", id: idPrefix + "New", placeholder: "8+ characters", autocomplete: "new-password" });
    const b = el("input", { type: "password", id: idPrefix + "Again", placeholder: "Same again", autocomplete: "new-password" });
    return { a, b, fields: [el("div", { class: "field" }, el("label", { for: idPrefix + "New", text: "New password" }), a), el("div", { class: "field" }, el("label", { for: idPrefix + "Again", text: "Type it again" }), b)],
      check: () => a.value.length < 8 ? "Use at least 8 characters." : a.value !== b.value ? "The two passwords don't match." : null };
  };
  const renderReset = (head) => {
    const msg = el("p", { class: "hint" });
    const back = el("button", { class: "btn ghost", type: "button", onclick: () => { reset = null; render(last); } }, "Back to sign in");
    const run = async (fn) => { if (busy) return; busy = true; try { await fn(); } catch (e) { msg.textContent = explain(e); } busy = false; };
    if (reset.step === "email") {
      const email = el("input", { type: "email", id: "resetEmail", placeholder: "you@example.com", autocomplete: "username", value: reset.email || "" });
      const send = () => run(async () => {
        if (!email.value.trim()) { msg.textContent = "Enter the email you signed up with."; return; }
        msg.textContent = "Sending…";
        await window.marginalia.sync.sendReset(email.value);
        reset = { step: "paste", email: email.value.trim() }; render(last);
      });
      email.addEventListener("keydown", (e) => { if (e.key === "Enter") send(); });
      msg.textContent = "We'll email you a way back in. Then you choose a new password here.";
      sec.replaceChildren(...head, el("h4", { text: "Forgot password" }),
        el("div", { class: "field" }, el("label", { for: "resetEmail", text: "Email" }), email), msg,
        actions(el("button", { class: "btn primary", type: "button", onclick: send }, "Send reset email"), back));
      return;
    }
    if (reset.step === "paste") {
      const box = el("textarea", { id: "resetPaste", rows: 3, placeholder: "Paste the code, or the link, here" });
      const go = () => run(async () => {
        msg.textContent = "Checking…";
        await window.marginalia.sync.useReset(reset.email, box.value);
        reset = { ...reset, step: "new" }; render(last);
      });
      box.addEventListener("keydown", (e) => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); go(); } });
      sec.replaceChildren(...head, el("h4", { text: "Forgot password" }),
        el("div", { class: "status-box ok" }, el("p", {}, "Sent to ", el("b", { text: reset.email }), ". If it isn't there in a few minutes, check spam.")),
        el("ol", { class: "reset-steps" },
          el("li", { text: "If the email shows a code, type it below." }),
          el("li", { text: "If it only has a link: right-click it, choose Copy link, and paste it below." }),
          el("li", { text: "Already clicked it? Your browser opens a page that won't load. That's fine: copy that page's address from the address bar and paste it below." })),
        el("div", { class: "field" }, el("label", { for: "resetPaste", text: "Code or link" }), box), msg,
        actions(el("button", { class: "btn primary", type: "button", onclick: go }, "Continue"),
          el("button", { class: "btn ghost", type: "button", onclick: () => { reset = { step: "email", email: reset.email }; render(last); } }, "Send another email"), back));
      return;
    }
    const pw = newPasswordFields("reset");
    const save = () => run(async () => {
      const bad = pw.check(); if (bad) { msg.textContent = bad; return; }
      msg.textContent = "Saving…";
      const st = await window.marginalia.sync.setPassword(pw.a.value);
      reset = null; toast("Password changed. Syncing your library…"); render(st);
    });
    pw.b.addEventListener("keydown", (e) => { if (e.key === "Enter") save(); });
    msg.textContent = "Use this new password on your other computers too.";
    sec.replaceChildren(...head, el("h4", { text: "Choose a new password" }),
      el("div", { class: "status-box ok" }, el("p", {}, "That worked: you're signed in as ", el("b", { text: reset.email }), ".")),
      ...pw.fields, msg, actions(el("button", { class: "btn primary", type: "button", onclick: save }, "Save password")));
  };
  const render = (st) => {
    last = st;
    if (!st) { sec.replaceChildren(el("h3", { text: "Sync" }), el("p", { class: "hint", text: "Checking…" })); return; }
    const head = [el("h3", { text: "Sync" }), el("p", { class: "hint", text: "Keeps your papers, highlights, glossary and discussions the same on every computer you sign in on. Your library on each computer still works offline." })];
    if (!st.configured) {
      sec.replaceChildren(...head, el("div", { class: "status-box" }, el("p", { text: "Cloud sync isn't set up in this copy of Marginalia yet." })));
      return;
    }
    if (st.email && reset && reset.step !== "new") reset = null;
    if (reset && (!st.email || reset.step === "new")) { renderReset(head); return; }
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
        } catch (e) { msg.textContent = explain(e); }
        busy = false;
      };
      pw.addEventListener("keydown", (e) => { if (e.key === "Enter") go("in"); });
      sec.replaceChildren(...head,
        el("div", { class: "field" }, el("label", { for: "syncEmail", text: "Email" }), email),
        el("div", { class: "field" }, el("label", { for: "syncPassword", text: "Password" }), pw),
        msg,
        el("div", { class: "row-end", style: "justify-content:flex-start" },
          el("button", { class: "btn primary", type: "button", onclick: () => go("in") }, "Sign in"),
          el("button", { class: "btn", type: "button", onclick: () => go("up") }, "Create account"),
          el("button", { class: "btn ghost", type: "button", id: "forgotPw", onclick: () => { reset = { step: "email", email: email.value.trim() }; render(last); } }, "Forgot password?")));
      return;
    }
    const when = st.lastSync ? new Date(st.lastSync).toLocaleString([], { day: "numeric", month: "short", hour: "numeric", minute: "2-digit" }) : "not yet";
    const box = st.phase === "error" ? el("div", { class: "status-box warn" }, el("p", {}, el("b", { text: "Sync hit a problem. " }), st.message || ""))
      : st.phase === "offline" ? el("div", { class: "status-box warn" }, el("p", { text: st.message }))
      : el("div", { class: "status-box ok" }, el("p", {}, el("b", { text: "Signed in as " + st.email + ". " }), st.phase === "syncing" ? "Syncing now…" : "Everything's up to date."));
    const change = el("div", { class: "change-pw", hidden: true });
    const openChange = () => {
      if (!change.hidden) { change.hidden = true; return; }
      const pw = newPasswordFields("change");
      const msg = el("p", { class: "hint", text: "Use the new password on your other computers next time they ask." });
      const save = async () => {
        if (busy) return;
        const bad = pw.check(); if (bad) { msg.textContent = bad; return; }
        busy = true; msg.textContent = "Saving…";
        try { await api.sync.setPassword(pw.a.value); toast("Password changed."); change.hidden = true; } catch (e) { msg.textContent = explain(e); }
        busy = false;
      };
      pw.b.addEventListener("keydown", (e) => { if (e.key === "Enter") save(); });
      change.replaceChildren(...pw.fields, msg, actions(el("button", { class: "btn primary", type: "button", onclick: save }, "Save password"), el("button", { class: "btn ghost", type: "button", onclick: () => { change.hidden = true; } }, "Cancel")));
      change.hidden = false; pw.a.focus();
    };
    sec.replaceChildren(...head, box,
      el("p", { class: "hint", text: "Last synced: " + when + (st.pending ? " · " + st.pending + " change" + (st.pending > 1 ? "s" : "") + " waiting to upload" : "") }),
      change,
      el("div", { class: "row-end", style: "justify-content:flex-start" },
        el("button", { class: "btn", type: "button", onclick: async () => render(await api.sync.now()) }, "Sync now"),
        el("button", { class: "btn", type: "button", id: "changePw", onclick: openChange }, "Change password"),
        el("button", { class: "btn ghost danger", type: "button", onclick: async (e) => {
          const b = e.currentTarget;
          if (!b.dataset.confirm) { b.dataset.confirm = "1"; b.textContent = "Sign out? Your library here stays"; return; }
          render(await api.sync.signOut());
        } }, "Sign out")));
  };
  render(null);
  api.sync.status().then(render);
  // Live status updates redraw the section, except while you're typing or partway through a password change.
  const off = api.sync.onStatus((st) => {
    if (!sec.isConnected) { off(); return; }
    if (reset || sec.querySelector("input:focus, textarea:focus, .change-pw:not([hidden])")) { last = st; return; }
    render(st);
  });
  return sec;
}
