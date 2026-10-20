// Toolbar of the "Get a paper" window.
(() => {
  const $ = (id) => document.getElementById(id);
  const api = window.paperBrowser;
  let editing = false, lastPdf = null;
  $("back").onclick = () => api.command("back");
  $("fwd").onclick = () => api.command("forward");
  $("reload").onclick = () => api.command($("spin").hidden ? "reload" : "stop");
  $("external").onclick = () => api.command("external");
  $("addPdf").onclick = () => api.command("addPdf");
  $("url").addEventListener("focus", () => { editing = true; $("url").select(); });
  $("url").addEventListener("blur", () => { editing = false; });
  $("go").addEventListener("submit", (e) => { e.preventDefault(); api.command("go", $("url").value); $("url").blur(); });
  api.onState((st) => {
    document.title = st.title ? st.title + " — Get a paper" : "Get a paper";
    if (!editing) $("url").value = st.url || "";
    $("back").disabled = !st.canBack; $("fwd").disabled = !st.canFwd;
    $("spin").hidden = !st.loading;
    $("status").textContent = st.status || (st.context ? "PDFs you download here go into your library · " + st.context.title : "PDFs you download here go into your library");
    $("status").title = $("status").textContent;
    $("status").classList.toggle("ok", /^Added/.test(st.status || ""));
    $("addPdf").hidden = !st.pdfUrl;
    if (st.pdfUrl && st.pdfUrl !== lastPdf) { $("addPdf").classList.remove("pulse"); void $("addPdf").offsetWidth; $("addPdf").classList.add("pulse"); }
    lastPdf = st.pdfUrl;
  });
})();
