const { contextBridge, ipcRenderer } = require('electron');

// Expõe funções seguras para o renderer
contextBridge.exposeInMainWorld('electronAPI', {
  // Bot
  initBot: () => ipcRenderer.invoke('init-bot'),
  login: (credentials) => ipcRenderer.invoke('login', credentials),
  checkLogin: () => ipcRenderer.invoke('check-login'),
  startBot: () => ipcRenderer.invoke('start-bot'),
  stopBot: () => ipcRenderer.invoke('stop-bot'),
  closeBrowser: () => ipcRenderer.invoke('close-browser'),
  unfollowNonFollowersBack: () => ipcRenderer.invoke('unfollow-non-followers-back'),
  
  // Configurações
  saveConfig: (config) => ipcRenderer.invoke('save-config', config),
  saveTargetAccounts: (accounts) => ipcRenderer.invoke('save-target-accounts', accounts),
  saveWhitelistAccounts: (accounts) => ipcRenderer.invoke('save-whitelist-accounts', accounts),
  getConfig: () => ipcRenderer.invoke('get-config'),
  
  // Logs
  getLogs: () => ipcRenderer.invoke('get-logs'),
  clearLogs: () => ipcRenderer.invoke('clear-logs'),
  onLog: (callback) => {
    ipcRenderer.on('log', (event, log) => callback(log));
  }
});
