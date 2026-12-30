export interface DesktopStorageInfo {
  isDesktop: boolean;
  appVersion: string;
  platform: string;
  dataDir: string;
  backupDir: string;
  dbFilePath: string;
  setupCompleted: boolean;
}

export interface DesktopLoadAllResponse {
  setupCompleted: boolean;
  updatedAt?: string;
  dataDir: string;
  backupDir: string;
  dbFilePath: string;
  tables: Record<string, unknown[]>;
}

export interface PosTechDesktopBridge {
  isDesktop: true;
  getInfo: () => Promise<DesktopStorageInfo>;
  loadAll: () => Promise<DesktopLoadAllResponse>;
  saveTables: (payload: {
    setupCompleted?: boolean;
    tables: Record<string, unknown[]>;
  }) => Promise<{ ok: boolean; savedAt: string }>;
  hashPassword: (password: string) => Promise<string>;
  verifyPassword: (password: string, storedHash: string) => Promise<boolean>;
  createBackup: (customPath?: boolean) => Promise<{ ok: boolean; filePath?: string; canceled?: boolean; error?: string }>;
  getGoogleSyncStatus: () => Promise<GoogleSyncStatus>;
  setGoogleOAuthClientCredentials: (clientId: string, clientSecret: string) => Promise<GoogleSyncStatus>;
  connectGoogleAccount: () => Promise<GoogleSyncStatus>;
  setGoogleAutoSyncEnabled: (enabled: boolean) => Promise<GoogleSyncStatus>;
  syncGoogleNow: () => Promise<{ ok: boolean; status: GoogleSyncStatus }>;
  disconnectGoogleAccount: () => Promise<GoogleSyncStatus>;
  openGoogleSpreadsheet: () => Promise<boolean>;
  openDataFolder: () => Promise<boolean>;
  searchProductImages?: (query: string) => Promise<Array<{
    id: string;
    title: string;
    imageUrl: string;
    thumbnailUrl: string;
    sourceLabel: string;
    pageUrl?: string;
  }>>;
  fetchImageDataUrl?: (url: string) => Promise<{ ok: boolean; dataUrl?: string; error?: string }>;
}

export interface GoogleSyncStatus {
  configured: boolean;
  clientId: string;
  clientSecretConfigured: boolean;
  connected: boolean;
  email: string | null;
  autoSyncEnabled: boolean;
  lastSyncAt: string | null;
  lastError: string | null;
  spreadsheetUrl: string | null;
  syncing: boolean;
}

declare global {
  interface Window {
    posTechDesktop?: PosTechDesktopBridge;
  }
}

export function getDesktopBridge(): PosTechDesktopBridge | null {
  if (typeof window === 'undefined') return null;
  if (window.posTechDesktop && window.posTechDesktop.isDesktop) {
    return window.posTechDesktop;
  }
  return null;
}

export function isDesktopEdition(): boolean {
  if (typeof window !== 'undefined' && window.posTechDesktop?.isDesktop) {
    return true;
  }
  return import.meta.env.VITE_APP_MODE === 'desktop';
}

export function resolvePublicAsset(assetPath: string): string {
  if (typeof window !== 'undefined' && window.location.protocol === 'file:' && assetPath.startsWith('/')) {
    return `.${assetPath}`;
  }
  return assetPath;
}
