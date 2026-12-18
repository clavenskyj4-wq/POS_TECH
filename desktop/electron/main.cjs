'use strict';

const path = require('path');
const { app, BrowserWindow, Menu, dialog, ipcMain, shell } = require('electron');
const { LocalDiskStore, hashPassword, verifyPassword } = require('./localDiskStore.cjs');
const { searchProductImagesDesktop, fetchSafeExternalImageDataUrl } = require('./productSearch.cjs');

let mainWindow = null;
let diskStore = null;

function getStore() {
  if (!diskStore) {
    diskStore = new LocalDiskStore(app.getPath('userData'));
  }
  return diskStore;
}

function buildAppMenu() {
  const template = [
    {
      label: 'Fichier',
      submenu: [
        {
          label: 'Sauvegarder la base sur le disque...',
          accelerator: 'Ctrl+S',
          click: async () => {
            if (!mainWindow) return;
            const store = getStore();
            const defaultName = `POS_TECH_Sauvegarde_${new Date().toISOString().slice(0, 10)}.json`;
            const { canceled, filePath } = await dialog.showSaveDialog(mainWindow, {
              title: 'Exporter une sauvegarde POS_TECH',
              defaultPath: path.join(app.getPath('documents'), defaultName),
              filters: [{ name: 'Sauvegarde JSON POS_TECH', extensions: ['json'] }],
            });
            if (!canceled && filePath) {
              store.writeManualBackupTo(filePath);
            }
          },
        },
        {
          label: 'Ouvrir le dossier des données locales',
          click: async () => {
            const store = getStore();
            await shell.openPath(store.dataDir);
          },
        },
        { type: 'separator' },
        { role: 'quit', label: 'Quitter POS_TECH' },
      ],
    },
    {
      label: 'Affichage',
      submenu: [
        { role: 'reload', label: 'Actualiser' },
        { role: 'togglefullscreen', label: 'Plein écran' },
        { type: 'separator' },
        { role: 'zoomIn', label: 'Zoom +' },
        { role: 'zoomOut', label: 'Zoom -' },
        { role: 'resetZoom', label: 'Taille réelle' },
      ],
    },
    {
      label: 'Aide',
      submenu: [
        {
          label: 'À propos de POS_TECH Bureau',
          click: () => {
            const store = getStore();
            dialog.showMessageBox(mainWindow, {
              type: 'info',
              title: 'POS_TECH Édition Bureau',
              message: `POS_TECH v${app.getVersion()}`,
              detail: `Logiciel de caisse et gestion commerciale 100 % local.\n\nDossier des données :\n${store.dataDir}`,
            });
          },
        },
      ],
    },
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

function createWindow() {
  const store = getStore();
  store.ensureDirectories();

  const iconPath = path.join(__dirname, '..', 'app-dist', 'assets', 'aistudio', 'pos-tech-icon.png');
  mainWindow = new BrowserWindow({
    width: 1320,
    height: 840,
    minWidth: 1024,
    minHeight: 680,
    title: 'POS_TECH — Gestion Commerciale Locale',
    backgroundColor: '#071B3B',
    icon: iconPath,
    show: false,
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
    },
  });

  mainWindow.once('ready-to-show', () => {
    if (mainWindow) {
      mainWindow.maximize();
      mainWindow.show();
    }
  });

  // Security: disallow navigating away from bundled local files or opening arbitrary popups
  mainWindow.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  mainWindow.webContents.on('will-navigate', (event, targetUrl) => {
    if (!targetUrl.startsWith('file://')) {
      event.preventDefault();
    }
  });

  const indexPath = path.join(__dirname, '..', 'app-dist', 'index.html');
  mainWindow.loadFile(indexPath);

  mainWindow.on('closed', () => {
    mainWindow = null;
  });
}

function registerIpcHandlers() {
  ipcMain.handle('pos-tech:get-info', () => {
    const store = getStore();
    const current = store.readStore();
    return {
      isDesktop: true,
      appVersion: app.getVersion(),
      platform: process.platform,
      dataDir: store.dataDir,
      backupDir: store.backupDir,
      dbFilePath: store.dbFilePath,
      setupCompleted: Boolean(current.setupCompleted),
    };
  });

  ipcMain.handle('pos-tech:load-all', () => {
    const store = getStore();
    const current = store.readStore();
    return {
      setupCompleted: Boolean(current.setupCompleted),
      updatedAt: current.updatedAt,
      dataDir: store.dataDir,
      backupDir: store.backupDir,
      dbFilePath: store.dbFilePath,
      tables: current.tables || {},
    };
  });

  ipcMain.handle('pos-tech:save-tables', (_event, payload) => {
    const store = getStore();
    if (!payload || typeof payload !== 'object') {
      throw new Error('Invalid persistence payload');
    }
    return store.saveTables({
      setupCompleted: payload.setupCompleted,
      tables: payload.tables,
    });
  });

  ipcMain.handle('pos-tech:hash-password', (_event, password) => {
    return hashPassword(password);
  });

  ipcMain.handle('pos-tech:verify-password', (_event, password, storedHash) => {
    return verifyPassword(password, storedHash);
  });

  ipcMain.handle('pos-tech:create-backup', async (_event, promptSaveDialog) => {
    const store = getStore();
    try {
      if (promptSaveDialog && mainWindow) {
        const defaultName = `POS_TECH_Sauvegarde_${new Date().toISOString().slice(0, 10)}.json`;
        const { canceled, filePath } = await dialog.showSaveDialog(mainWindow, {
          title: 'Enregistrer la sauvegarde sur le disque',
          defaultPath: path.join(app.getPath('documents'), defaultName),
          filters: [{ name: 'Fichier JSON', extensions: ['json'] }],
        });
        if (canceled || !filePath) {
          return { ok: false, canceled: true };
        }
        const saved = store.writeManualBackupTo(filePath);
        return { ok: true, filePath: saved };
      }
      const saved = store.createDefaultBackup();
      return { ok: true, filePath: saved };
    } catch (err) {
      return {
        ok: false,
        error: err instanceof Error ? err.message : 'Erreur de sauvegarde sur le disque.',
      };
    }
  });

  ipcMain.handle('pos-tech:open-data-folder', async () => {
    const store = getStore();
    store.ensureDirectories();
    await shell.openPath(store.dataDir);
    return true;
  });

  ipcMain.handle('pos-tech:search-product-images', async (_event, query) => {
    try {
      return await searchProductImagesDesktop(query);
    } catch {
      return [];
    }
  });

  ipcMain.handle('pos-tech:fetch-image-data-url', async (_event, rawUrl) => {
    try {
      const dataUrl = await fetchSafeExternalImageDataUrl(rawUrl);
      return { ok: true, dataUrl };
    } catch (err) {
      return {
        ok: false,
        error: err instanceof Error ? err.message : "Impossible de télécharger l'image.",
      };
    }
  });
}

const gotSingleInstanceLock = app.requestSingleInstanceLock();
if (!gotSingleInstanceLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.focus();
    }
  });

  app.whenReady().then(() => {
    registerIpcHandlers();
    buildAppMenu();
    createWindow();
  });

  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') {
      app.quit();
    }
  });

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      createWindow();
    }
  });
}
