// Small app settings (window size, library location) and the Claude API key,
// kept in Electron's per-user data folder. The key is encrypted with the
// operating system's credential store (DPAPI on Windows) via safeStorage.
const { app, safeStorage } = require("electron");
const fs = require("node:fs");
const path = require("node:path");

const settingsFile = () => path.join(app.getPath("userData"), "settings.json");
const keyFile = () => path.join(app.getPath("userData"), "claude-key.bin");

function read() {
  try { return JSON.parse(fs.readFileSync(settingsFile(), "utf8")) || {}; } catch { return {}; }
}
function write(next) {
  const merged = { ...read(), ...next };
  fs.mkdirSync(path.dirname(settingsFile()), { recursive: true });
  fs.writeFileSync(settingsFile(), JSON.stringify(merged, null, 2));
  return merged;
}

function hasKey() { return fs.existsSync(keyFile()); }
function getKey() {
  try {
    const buf = fs.readFileSync(keyFile());
    return safeStorage.isEncryptionAvailable() ? safeStorage.decryptString(buf) : null;
  } catch { return null; }
}
function setKey(key) {
  if (!key) { try { fs.unlinkSync(keyFile()); } catch {} return { ok: true }; }
  if (!safeStorage.isEncryptionAvailable()) return { ok: false, message: "This computer can't store the key securely, so it wasn't saved." };
  fs.writeFileSync(keyFile(), safeStorage.encryptString(key.trim()));
  return { ok: true };
}

// How the app talks to Claude (see claude.js).
const CLAUDE_DEFAULTS = { engine: "claude-code", model: "default", web: true, cliPath: null };
function claudeConfig() { return { ...CLAUDE_DEFAULTS, ...(read().claude || {}) }; }
function setClaudeConfig(patch) {
  const allowed = {};
  if (["claude-code", "api"].includes(patch.engine)) allowed.engine = patch.engine;
  if (["default", "sonnet", "opus", "haiku"].includes(patch.model)) allowed.model = patch.model;
  if (typeof patch.web === "boolean") allowed.web = patch.web;
  if (patch.cliPath === null || typeof patch.cliPath === "string") allowed.cliPath = patch.cliPath || null;
  return write({ claude: { ...claudeConfig(), ...allowed } }).claude;
}

module.exports = { read, write, hasKey, getKey, setKey, claudeConfig, setClaudeConfig };
