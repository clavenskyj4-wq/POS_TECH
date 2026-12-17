'use strict';

const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('posTechDesktop', {
  isDesktop: true,
  getInfo: () => ipcRenderer.invoke('pos-tech:get-info'),
  loadAll: () => ipcRenderer.invoke('pos-tech:load-all'),
  saveTables: (payload) => ipcRenderer.invoke('pos-tech:save-tables', payload),
  hashPassword: (password) => ipcRenderer.invoke('pos-tech:hash-password', password),
  verifyPassword: (password, storedHash) =>
    ipcRenderer.invoke('pos-tech:verify-password', password, storedHash),
  createBackup: (promptSaveDialog) =>
    ipcRenderer.invoke('pos-tech:create-backup', Boolean(promptSaveDialog)),
  openDataFolder: () => ipcRenderer.invoke('pos-tech:open-data-folder'),
  searchProductImages: (query) => ipcRenderer.invoke('pos-tech:search-product-images', query),
  fetchImageDataUrl: (url) => ipcRenderer.invoke('pos-tech:fetch-image-data-url', url),
});
