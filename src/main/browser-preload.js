// The toolbar of the "Get a paper" window. It can only steer that window.
const { contextBridge, ipcRenderer } = require("electron");
contextBridge.exposeInMainWorld("paperBrowser", {
  command: (cmd, arg) => ipcRenderer.invoke("browser:command", cmd, arg),
  onState: (fn) => { const h = (_e, st) => fn(st); ipcRenderer.on("browser:state", h); ipcRenderer.invoke("browser:command", "hello"); return () => ipcRenderer.removeListener("browser:state", h); },
});
