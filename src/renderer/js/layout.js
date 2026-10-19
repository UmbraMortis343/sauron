// Look and layout preferences for this computer: the width of the side panel
// (drag its left edge), the size of everything (Settings → Appearance), and how
// PDF pages look in dark mode.
import { $, el } from "./dom.js";
import { R } from "./state.js";

const get = (k, d) => { try { const v = localStorage.getItem(k); return v == null ? d : v; } catch { return d; } };
const set = (k, v) => { try { localStorage.setItem(k, v); } catch {} };

/* ---------- side panel width ---------- */
const W_KEY = "marginalia:panelWidth", W_MIN = 280;
const wMax = () => Math.max(W_MIN, Math.min(820, Math.round(innerWidth * 0.55)));
function setPanelWidth(px, save) {
  const w = Math.round(Math.max(W_MIN, Math.min(wMax(), px)));
  document.documentElement.style.setProperty("--insp-w", w + "px");
  if (save) set(W_KEY, String(w));
  return w;
}
async function refit() { if (R.fit) (await import("./reader.js")).fitWidth(); }

function initSplitter() {
  const insp = $("#inspector"); if (!insp) return;
  const saved = +get(W_KEY, 0); if (saved) setPanelWidth(saved, false);
  const bar = el("div", { class: "splitter", role: "separator", "aria-orientation": "vertical", "aria-label": "Resize the side panel", tabindex: "0", title: "Drag to resize · double-click to reset" });
  insp.prepend(bar);
  let start = null;
  bar.addEventListener("pointerdown", (e) => {
    if (e.button !== 0) return;
    e.preventDefault(); bar.setPointerCapture(e.pointerId);
    start = { x: e.clientX, w: insp.getBoundingClientRect().width };
    document.body.classList.add("resizing");
  });
  bar.addEventListener("pointermove", (e) => { if (start) setPanelWidth(start.w + (start.x - e.clientX), false); });
  const end = (e) => {
    if (!start) return; start = null;
    document.body.classList.remove("resizing");
    setPanelWidth(insp.getBoundingClientRect().width, true); refit();
  };
  bar.addEventListener("pointerup", end); bar.addEventListener("pointercancel", end);
  bar.addEventListener("dblclick", () => { document.documentElement.style.removeProperty("--insp-w"); set(W_KEY, ""); refit(); });
  bar.addEventListener("keydown", (e) => {
    if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
    e.preventDefault();
    setPanelWidth(insp.getBoundingClientRect().width + (e.key === "ArrowLeft" ? 24 : -24), true); refit();
  });
  addEventListener("resize", () => { const s = +get(W_KEY, 0); if (s) setPanelWidth(s, false); });
}

/* ---------- interface size ---------- */
export const UI_SIZES = [[0.9, "Smaller"], [1, "Normal"], [1.1, "Larger"], [1.25, "Large"], [1.4, "Extra large"]];
export const uiSize = () => +get("marginalia:uiZoom", "1") || 1;
export function setUiSize(f) {
  set("marginalia:uiZoom", String(f));
  if (window.marginalia && window.marginalia.ui) window.marginalia.ui.setZoom(f);
  setTimeout(refit, 120);
}

/* ---------- PDF pages in dark mode ---------- */
// dim: a touch darker and warmer (default) · dark: light text on dark pages · paper: bright white
export const pageStyle = () => get("marginalia:pageStyle", "dim");
const dark = () => {
  const t = document.documentElement.dataset.theme;
  return t === "dark" || (t !== "light" && matchMedia("(prefers-color-scheme: dark)").matches);
};
export function applyPageStyle() { document.body.dataset.pages = dark() ? pageStyle() : "paper"; }
export function setPageStyle(v) { set("marginalia:pageStyle", v); applyPageStyle(); }

export function initLayout() {
  initSplitter();
  if (uiSize() !== 1 && window.marginalia && window.marginalia.ui) window.marginalia.ui.setZoom(uiSize());
  applyPageStyle();
  matchMedia("(prefers-color-scheme: dark)").addEventListener("change", applyPageStyle);
}
