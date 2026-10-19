// Talking to Claude. Two engines:
//
//  • "claude-code" (default): runs the Claude Code CLI installed on this
//    computer in non-interactive mode (`claude -p`). It uses whatever account
//    you signed in to Claude Code with, so on a Pro/Max plan replies come out
//    of your plan's usage, the same as Claude Code itself.
//  • "api": calls the Anthropic API with a key saved in Settings (billed per
//    use on that API account).
//
// The page sends a system prompt and a message; replies stream back through
// the "claude:event" channel and the final result resolves the call.
const { app, net } = require("electron");
const { spawn, execFile } = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const crypto = require("node:crypto");

const API_MODEL = "claude-sonnet-5-5";
const API_ENDPOINT = "https://api.anthropic.com/v1/messages";
const CLI_TIMEOUT_MS = 5 * 60 * 1000;

const running = new Map();   // reqId -> child process

/* ---------- finding the Claude Code CLI ---------- */
function candidatePaths() {
  const home = os.homedir();
  if (process.platform === "win32") {
    const local = process.env.LOCALAPPDATA || path.join(home, "AppData", "Local");
    const roaming = process.env.APPDATA || path.join(home, "AppData", "Roaming");
    return [
      path.join(home, ".local", "bin", "claude.exe"),           // native installer
      path.join(local, "Microsoft", "WinGet", "Links", "claude.exe"),
      path.join(roaming, "npm", "claude.cmd"),                  // npm -g
    ];
  }
  return [path.join(home, ".local", "bin", "claude"), "/opt/homebrew/bin/claude", "/usr/local/bin/claude", "/usr/bin/claude"];
}

function whichClaude() {
  return new Promise((resolve) => {
    const cmd = process.platform === "win32" ? "where" : "which";
    execFile(cmd, ["claude"], { timeout: 5000, windowsHide: true }, (err, stdout) => {
      if (err) return resolve(null);
      const lines = String(stdout).split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
      // On Windows prefer the .exe over a .cmd shim when both exist.
      resolve(lines.find((l) => /\.exe$/i.test(l)) || lines[0] || null);
    });
  });
}

async function findCli(override) {
  if (override && fs.existsSync(override)) return override;
  for (const p of candidatePaths()) if (fs.existsSync(p)) return p;
  return whichClaude();
}

// Environment for the CLI: drop ANTHROPIC_API_KEY so Claude Code signs in
// with your Claude account instead of silently billing an API key.
function cliEnv() {
  const env = { ...process.env };
  delete env.ANTHROPIC_API_KEY;
  delete env.ELECTRON_RUN_AS_NODE;
  return env;
}

// A quiet folder to run in, so no project's CLAUDE.md, hooks or MCP servers load.
function workDir() {
  const dir = path.join(app.getPath("userData"), "claude-workspace");
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

function spawnCli(bin, args, opts) {
  const isScript = /\.(cmd|bat)$/i.test(bin);
  if (!isScript) return spawn(bin, args, { ...opts, windowsHide: true });
  // .cmd shims need a shell on Windows; quote every argument ourselves.
  const q = (a) => '"' + String(a).replace(/"/g, '""') + '"';
  return spawn([q(bin), ...args.map(q)].join(" "), { ...opts, shell: true, windowsHide: true });
}

function runQuick(bin, args, timeout = 15000) {
  return new Promise((resolve) => {
    let out = "", err = "";
    let child;
    try { child = spawnCli(bin, args, { cwd: workDir(), env: cliEnv() }); }
    catch (e) { return resolve({ code: -1, out: "", err: e.message }); }
    const t = setTimeout(() => { try { child.kill(); } catch {} }, timeout);
    child.stdout.on("data", (d) => (out += d));
    child.stderr.on("data", (d) => (err += d));
    child.on("error", (e) => { clearTimeout(t); resolve({ code: -1, out, err: e.message }); });
    child.on("close", (code) => { clearTimeout(t); resolve({ code, out, err }); });
  });
}

let cliCache = null;
async function cliStatus(override, force) {
  if (cliCache && !force && Date.now() - cliCache.at < 60000 && cliCache.override === override) return cliCache.value;
  const bin = await findCli(override);
  let value;
  if (!bin) value = { found: false };
  else {
    const v = await runQuick(bin, ["--version"]);
    const version = (v.out.match(/\d+\.\d+\.\d+/) || [null])[0];
    const a = await runQuick(bin, ["auth", "status"]);
    let auth = {};
    try { auth = JSON.parse(a.out); } catch {}
    const loggedIn = a.code === 0 && auth.loggedIn !== false;
    value = { found: true, path: bin, version, loggedIn, authMethod: auth.authMethod || null };
  }
  cliCache = { at: Date.now(), override, value };
  return value;
}

/* ---------- asking through Claude Code ---------- */
function systemFile(system) {
  const file = path.join(workDir(), "system-" + crypto.createHash("sha1").update(system).digest("hex").slice(0, 12) + ".txt");
  if (!fs.existsSync(file)) fs.writeFileSync(file, system, "utf8");
  return file;
}

function cliAsk({ reqId, bin, system, prompt, sessionId, model, web, ephemeral }, emit) {
  return new Promise((resolve) => {
    const tools = web ? "WebSearch,WebFetch" : "";
    const args = [
      "-p", "--output-format", "stream-json", "--verbose", "--include-partial-messages",
      "--system-prompt-file", systemFile(system),
      "--tools", tools, "--strict-mcp-config",
      "--max-turns", web ? "8" : "2",
    ];
    if (web) args.push("--allowedTools", tools);
    if (model && model !== "default") args.push("--model", model);
    if (sessionId) args.push("--resume", sessionId);
    if (ephemeral) args.push("--no-session-persistence");

    let child;
    try { child = spawnCli(bin, args, { cwd: workDir(), env: cliEnv(), stdio: ["pipe", "pipe", "pipe"] }); }
    catch (e) { return resolve({ ok: false, code: "cli_failed", message: "Couldn't start Claude Code: " + e.message }); }
    running.set(reqId, child);

    let buf = "", text = "", result = null, session = sessionId || null, stderr = "";
    const timer = setTimeout(() => { try { child.kill(); } catch {} }, CLI_TIMEOUT_MS);

    const onLine = (line) => {
      let d; try { d = JSON.parse(line); } catch { return; }
      if (d.session_id) session = d.session_id;
      if (d.type === "stream_event" && d.event) {
        const ev = d.event;
        if (ev.type === "message_start") text = "";
        if (ev.type === "content_block_delta" && ev.delta && ev.delta.type === "text_delta") { text += ev.delta.text; const shown = stripFiller(text, true); if (shown) emit({ reqId, type: "text", text: shown }); }
        // Claude is about to search or read: drop the "Let me search…" it just wrote; the status line says it instead.
        if (ev.type === "content_block_start" && ev.content_block && ev.content_block.type === "tool_use") { text = ""; emit({ reqId, type: "text", text: "" }); }
      } else if (d.type === "assistant" && d.message && Array.isArray(d.message.content)) {
        for (const b of d.message.content) {
          if (b.type === "tool_use" && b.name === "WebSearch") emit({ reqId, type: "status", text: "Searching the web" + (b.input && b.input.query ? ": " + b.input.query : "") + "…" });
          if (b.type === "tool_use" && b.name === "WebFetch") emit({ reqId, type: "status", text: "Reading " + (b.input && b.input.url ? b.input.url : "a page") + "…" });
        }
      } else if (d.type === "system" && d.subtype === "api_retry") {
        emit({ reqId, type: "status", text: "Claude is busy, retrying…" });
      } else if (d.type === "result") result = d;
    };

    child.stdout.on("data", (chunk) => {
      buf += chunk;
      let i; while ((i = buf.indexOf("\n")) >= 0) { const line = buf.slice(0, i).trim(); buf = buf.slice(i + 1); if (line) onLine(line); }
    });
    child.stderr.on("data", (d) => { stderr += d; if (stderr.length > 4000) stderr = stderr.slice(-4000); });
    child.on("error", (e) => { stderr += e.message; });
    child.on("close", (code) => {
      clearTimeout(timer); running.delete(reqId);
      if (buf.trim()) onLine(buf.trim());
      if (child.killed && !result) return resolve({ ok: false, code: "cancelled", message: "Stopped." });
      if (result && !result.is_error && result.subtype === "success") {
        return resolve({ ok: true, text: stripFiller(String(result.result || text).trim()) || String(result.result || text).trim(), sessionId: session, engine: "claude-code" });
      }
      const detail = (result && typeof result.result === "string" && result.result) || stderr.trim() || ("Claude Code exited with code " + code);
      const authProblem = /log ?in|sign ?in|auth|credential|401/i.test(detail);
      resolve({
        ok: false,
        code: authProblem ? "not_signed_in" : (result && result.subtype === "error_max_turns") ? "max_turns" : "cli_error",
        message: authProblem ? "Claude Code isn't signed in. Open a terminal, run claude, and sign in with your Claude account." : detail.slice(0, 600),
        sessionId: session,
      });
    });

    child.stdin.on("error", () => {});
    child.stdin.end(prompt);
  });
}

/* ---------- tidying replies ---------- */
// Claude narrates its tool use ("Let me search for…", "Now I'll check…"). That's
// noise in a reading app, so short paragraphs that only announce a search or a
// lookup are dropped. While streaming (partial), a trailing unfinished one is hidden too.
const FILLER = /^(?:(?:ok(?:ay)?|great|good|perfect|alright|now|next|first|then|also)[,!.]?\s+)*(?:let me|let's|i'll|i will|i'm going to|i am going to|i need to|i should|i'll now|i can)\s+(?:\w+\s+){0,3}?(?:search|look(?:\s+up|\s+for|\s+into|\s+at)?|check|find|fetch|read|verify|confirm|get|pull up|browse|try|dig|see if)\b[^\n]{0,180}$/i;
function stripFiller(text, partial = false) {
  const paras = String(text || "").split(/\n{2,}/);
  const keep = paras.filter((p, i) => {
    const t = p.trim(); if (!t) return false;
    const last = i === paras.length - 1;
    if (t.length <= 220 && !/\n/.test(t) && FILLER.test(t) && /[.:…]$/.test(t)) return false;
    if (partial && last && FILLER.test(t)) return false;   // still being written
    return true;
  });
  return keep.join("\n\n").trim();
}

/* ---------- asking through the API ---------- */
async function apiAsk({ system, prompt }, key) {
  if (!key) return { ok: false, code: "no_key", message: "Add an Anthropic API key in Settings, or switch to Claude Code." };
  let res;
  try {
    res = await net.fetch(API_ENDPOINT, {
      method: "POST",
      headers: { "content-type": "application/json", "x-api-key": key, "anthropic-version": "2023-06-01" },
      body: JSON.stringify({ model: API_MODEL, max_tokens: 1500, system, messages: [{ role: "user", content: prompt }] }),
    });
  } catch { return { ok: false, code: "offline", message: "Couldn't reach Claude. Check your internet connection." }; }
  const body = await res.json().catch(() => ({}));
  if (!res.ok) {
    const code = res.status === 401 ? "bad_key" : res.status === 429 ? "rate_limited" : res.status >= 500 ? "unavailable" : "error";
    const message = { bad_key: "The API key was rejected. Check it in Settings.", rate_limited: "Too many requests right now. Try again in a minute.", unavailable: "Claude is busy right now. Try again shortly." }[code]
      || (body.error && body.error.message) || "Claude couldn't answer that.";
    return { ok: false, code, message };
  }
  const text = (body.content || []).filter((b) => b.type === "text").map((b) => b.text).join("").trim();
  return text ? { ok: true, text, engine: "api" } : { ok: false, code: "empty", message: "Claude returned an empty reply. Try again." };
}

/* ---------- entry points ---------- */
// req: { reqId, system, prompt, freshPrompt?, sessionId?, ephemeral? }
// cfg: { engine, model, web, cliPath }
async function ask(req, cfg, apiKey, emit) {
  if (cfg.engine === "api") return apiAsk({ system: req.system, prompt: req.freshPrompt || req.prompt }, apiKey);
  const bin = await findCli(cfg.cliPath);
  if (!bin) return { ok: false, code: "no_cli", message: "Claude Code isn't installed on this computer. See Settings for how to set it up." };
  const base = { reqId: req.reqId, bin, system: req.system, model: cfg.model, web: cfg.web && !req.ephemeral, ephemeral: req.ephemeral };
  if (req.sessionId) {
    const r = await cliAsk({ ...base, prompt: req.prompt, sessionId: req.sessionId }, emit);
    if (r.ok || r.code === "cancelled" || r.code === "not_signed_in") return r;
    // The earlier conversation couldn't be resumed: start again with full context.
    emit({ reqId: req.reqId, type: "status", text: "Starting a fresh conversation…" });
  }
  return cliAsk({ ...base, prompt: req.freshPrompt || req.prompt }, emit);
}

function cancel(reqId) {
  const child = running.get(reqId);
  if (child) { try { child.kill(); } catch {} }
}

module.exports = {
  stripFiller, ask, cancel, cliStatus, API_MODEL };
