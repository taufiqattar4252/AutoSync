const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('pairingApi', {
  getPairingData: () => ipcRenderer.invoke('pairing:get-data'),
  regenerateToken: () => ipcRenderer.invoke('pairing:regenerate'),
  closeWindow: () => ipcRenderer.send('pairing:close'),
  onPairingUpdated: (callback) => {
    const listener = (_event, payload) => callback(payload);
    ipcRenderer.on('pairing:updated', listener);
    return () => ipcRenderer.removeListener('pairing:updated', listener);
  },
});
