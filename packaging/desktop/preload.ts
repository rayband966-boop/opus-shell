// Preload bridge for the Opus Shell desktop window.
// The Settings page uses these three calls to read and change the server target.
import { contextBridge, ipcRenderer } from 'electron';

contextBridge.exposeInMainWorld('opusDesktop', {
  getServerConfig: () => ipcRenderer.invoke('opus:get-server'),
  setRemoteServer: (url: string | null) => ipcRenderer.invoke('opus:set-server', url ?? ''),
  testRemoteServer: (url: string) => ipcRenderer.invoke('opus:test-server', url),
  openRouterLogin: () => ipcRenderer.invoke('opus:openrouter-login'),
});
