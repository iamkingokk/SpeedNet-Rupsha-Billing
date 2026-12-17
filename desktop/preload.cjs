const { contextBridge, ipcRenderer } = require('electron');

let meta = {
  version: '1.0.0',
  serverPort: 3000,
  lanUrls: [],
  dataDir: '',
  envFilePath: '',
};

for (const arg of process.argv) {
  if (arg.startsWith('--speednet-meta=')) {
    try {
      const decoded = Buffer.from(arg.slice('--speednet-meta='.length), 'base64').toString('utf-8');
      meta = { ...meta, ...JSON.parse(decoded) };
    } catch {
      // ignore parse errors
    }
  }
}

contextBridge.exposeInMainWorld('speednetDesktop', {
  isElectron: true,
  platform: process.platform,
  version: meta.version,
  serverPort: meta.serverPort,
  lanUrls: Array.isArray(meta.lanUrls) ? meta.lanUrls : [],
  dataDir: meta.dataDir || '',
  envFilePath: meta.envFilePath || '',
  openEnvFolder: () => ipcRenderer.invoke('speednet:open-env-folder'),
  getAutoStart: () => ipcRenderer.invoke('speednet:get-autostart'),
  setAutoStart: (enabled) => ipcRenderer.invoke('speednet:set-autostart', Boolean(enabled)),
  showOsNotification: (payload) => ipcRenderer.invoke('speednet:show-os-notification', payload),
});
