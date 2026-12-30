'use strict';

const crypto = require('crypto');
const fs = require('fs');
const http = require('http');
const path = require('path');

const GOOGLE_AUTH_URL = 'https://accounts.google.com/o/oauth2/v2/auth';
const GOOGLE_TOKEN_URL = 'https://oauth2.googleapis.com/token';
const GOOGLE_USERINFO_URL = 'https://www.googleapis.com/oauth2/v3/userinfo';
const DRIVE_API = 'https://www.googleapis.com/drive/v3';
const DRIVE_UPLOAD_API = 'https://www.googleapis.com/upload/drive/v3';
const SHEETS_API = 'https://sheets.googleapis.com/v4';
const GOOGLE_SCOPES = [
  'openid',
  'email',
  'https://www.googleapis.com/auth/drive.file',
  'https://www.googleapis.com/auth/spreadsheets',
];
const BACKUP_PREFIX = 'POS_TECH_Sauvegarde_';
const BACKUP_RETENTION_DAYS = 30;
const OVERVIEW_TITLE = 'Vue d’ensemble';
const TABLE_TITLES = {
  tenants: 'Entreprises',
  tenantSettings: 'Paramètres entreprise',
  subscriptions: 'Abonnements',
  profiles: 'Profils',
  tenantUsers: 'Utilisateurs entreprise',
  roles: 'Rôles',
  permissions: 'Autorisations',
  rolePermissions: 'Autorisations des rôles',
  categories: 'Catégories',
  products: 'Produits',
  productBarcodes: 'Codes-barres produits',
  customers: 'Clients',
  suppliers: 'Fournisseurs',
  sales: 'Ventes',
  saleItems: 'Lignes de vente',
  saleReturns: 'Retours de vente',
  payments: 'Paiements',
  promotions: 'Promotions',
  purchases: 'Achats',
  purchaseItems: 'Lignes d’achat',
  stockBatches: 'Lots de stock',
  inventoryCounts: 'Inventaires',
  inventoryCountLines: 'Lignes d’inventaire',
  stockMovements: 'Mouvements de stock',
  supplierPayments: 'Paiements fournisseurs',
  loyaltyTransactions: 'Transactions fidélité',
  stores: 'Magasins',
  storeStocks: 'Stocks magasins',
  stockTransfers: 'Transferts de stock',
  stockTransferItems: 'Lignes de transfert',
  quotes: 'Devis',
  cashRegisters: 'Caisses',
  cashSessions: 'Sessions de caisse',
  cashTransactions: 'Transactions de caisse',
  expenses: 'Dépenses',
  mobileMoneyTransactions: 'Transactions Mobile Money',
  notifications: 'Notifications',
  auditLogs: 'Journal d’audit',
  employees: 'Employés',
  employeeAttendances: 'Présences employés',
  employeeLeaves: 'Congés employés',
  employeePayrolls: 'Paie',
  suspendedCarts: 'Paniers en attente',
};
const COLUMN_LABELS = {
  id: 'ID',
  tenantId: 'ID entreprise',
  userId: 'ID utilisateur',
  productId: 'ID produit',
  customerId: 'ID client',
  supplierId: 'ID fournisseur',
  employeeId: 'ID employé',
  categoryId: 'ID catégorie',
  name: 'Nom',
  email: 'E-mail',
  phone: 'Téléphone',
  address: 'Adresse',
  description: 'Description',
  status: 'Statut',
  type: 'Type',
  isActive: 'Actif',
  createdAt: 'Créé le',
  updatedAt: 'Modifié le',
  deletedAt: 'Supprimé le',
  createdBy: 'Créé par',
  updatedBy: 'Modifié par',
  date: 'Date',
  saleDate: 'Date de vente',
  dueDate: 'Date d’échéance',
  startDate: 'Date de début',
  endDate: 'Date de fin',
  quantity: 'Quantité',
  price: 'Prix',
  costPrice: 'Prix coûtant',
  sellingPrice: 'Prix de vente',
  subtotal: 'Sous-total',
  total: 'Total',
  discount: 'Remise',
  tax: 'Taxe',
  currency: 'Devise',
  paymentMethod: 'Mode de paiement',
  reference: 'Référence',
  barcode: 'Code-barres',
  sku: 'SKU',
  notes: 'Notes',
};

function base64Url(buffer) {
  return buffer.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

function publicStatus(config, syncing) {
  return {
    configured: Boolean(config.clientId && config.encryptedClientSecret),
    clientId: config.clientId || '',
    clientSecretConfigured: Boolean(config.encryptedClientSecret),
    connected: Boolean(config.encryptedRefreshToken && config.email),
    email: config.email || null,
    autoSyncEnabled: Boolean(config.autoSyncEnabled),
    lastSyncAt: config.lastSyncAt || null,
    lastError: config.lastError || null,
    spreadsheetUrl: config.spreadsheetId
      ? `https://docs.google.com/spreadsheets/d/${config.spreadsheetId}/edit`
      : null,
    syncing: Boolean(syncing),
  };
}

function safeTableSnapshot(tables) {
  const cleanTables = {};
  for (const [tableName, rows] of Object.entries(tables || {})) {
    if (!Array.isArray(rows)) continue;
    cleanTables[tableName] = rows.map((row) => {
      const cleanRow = {};
      for (const [key, value] of Object.entries(row || {})) {
        const normalizedKey = key.replace(/([a-z0-9])([A-Z])/g, '$1_$2').toLowerCase();
        if (/(password|(^|[_-])pin([_-]|$)|pincode|pin_code|token|secret|credential|api[_-]?key)/i.test(normalizedKey)) {
          continue;
        }
        cleanRow[key] = value;
      }
      return cleanRow;
    });
  }
  return cleanTables;
}

function toSheetCell(value) {
  if (value === null || value === undefined) return '';
  if (typeof value === 'string') {
    if (/^data:image\//i.test(value)) return '[image conservée dans POS_TECH]';
    if (value.length > 50000) {
      throw new Error('Une valeur dépasse la limite de 50 000 caractères de Google Sheets.');
    }
    return value;
  }
  if (typeof value === 'number' || typeof value === 'boolean') return value;
  const serialized = JSON.stringify(value);
  if (serialized.length > 50000) {
    throw new Error('Une valeur dépasse la limite de 50 000 caractères de Google Sheets.');
  }
  return serialized;
}

function quoteSheetTitle(title) {
  return `'${title.replace(/'/g, "''")}'`;
}

function columnName(number) {
  let result = '';
  let value = number;
  while (value > 0) {
    const remainder = (value - 1) % 26;
    result = String.fromCharCode(65 + remainder) + result;
    value = Math.floor((value - 1) / 26);
  }
  return result;
}

function uniqueSheetTitles(tableNames) {
  const used = new Set([OVERVIEW_TITLE.toLowerCase()]);
  return tableNames.map((name) => {
    const rawTitle = TABLE_TITLES[name] || String(name)
      .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
      .replace(/[_-]+/g, ' ');
    let title = rawTitle.replace(/[\[\]:*?/\\]/g, '_').slice(0, 100) || 'Données';
    const base = title;
    let suffix = 2;
    while (used.has(title.toLowerCase())) {
      const ending = `_${suffix}`;
      title = `${base.slice(0, 100 - ending.length)}${ending}`;
      suffix += 1;
    }
    used.add(title.toLowerCase());
    return { tableName: name, title };
  });
}

function displayColumnName(column) {
  if (COLUMN_LABELS[column]) return COLUMN_LABELS[column];
  return String(column)
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/[_-]+/g, ' ')
    .replace(/\b\w/g, (letter) => letter.toLocaleUpperCase('fr'));
}

class GoogleSyncService {
  constructor({ app, safeStorage, shell }) {
    this.app = app;
    this.safeStorage = safeStorage;
    this.shell = shell;
    this.configPath = path.join(app.getPath('userData'), 'google-sync.json');
    this.accessToken = null;
    this.accessTokenExpiresAt = 0;
    this.syncTimer = null;
    this.syncing = false;
    this.syncPromise = null;
    this.latestTables = null;
  }

  readConfig() {
    if (!fs.existsSync(this.configPath)) {
      return {
        clientId: '',
        encryptedClientSecret: '',
        email: '',
        encryptedRefreshToken: '',
        driveFolderId: '',
        spreadsheetId: '',
        backupFileId: '',
        backupDate: '',
        autoSyncEnabled: false,
        lastSyncAt: '',
        lastError: '',
      };
    }
    try {
      const parsed = JSON.parse(fs.readFileSync(this.configPath, 'utf8'));
      return {
        clientId: typeof parsed.clientId === 'string' ? parsed.clientId : '',
        encryptedClientSecret:
          typeof parsed.encryptedClientSecret === 'string' ? parsed.encryptedClientSecret : '',
        email: typeof parsed.email === 'string' ? parsed.email : '',
        encryptedRefreshToken:
          typeof parsed.encryptedRefreshToken === 'string' ? parsed.encryptedRefreshToken : '',
        driveFolderId: typeof parsed.driveFolderId === 'string' ? parsed.driveFolderId : '',
        spreadsheetId: typeof parsed.spreadsheetId === 'string' ? parsed.spreadsheetId : '',
        backupFileId: typeof parsed.backupFileId === 'string' ? parsed.backupFileId : '',
        backupDate: typeof parsed.backupDate === 'string' ? parsed.backupDate : '',
        autoSyncEnabled: Boolean(parsed.autoSyncEnabled),
        lastSyncAt: typeof parsed.lastSyncAt === 'string' ? parsed.lastSyncAt : '',
        lastError: typeof parsed.lastError === 'string' ? parsed.lastError : '',
      };
    } catch (error) {
      throw new Error(
        `La configuration Google est illisible : ${error instanceof Error ? error.message : 'fichier invalide'}.`
      );
    }
  }

  writeConfig(config) {
    fs.mkdirSync(path.dirname(this.configPath), { recursive: true });
    const tempPath = `${this.configPath}.${process.pid}.tmp`;
    fs.writeFileSync(tempPath, JSON.stringify(config, null, 2), { encoding: 'utf8' });
    fs.renameSync(tempPath, this.configPath);
  }

  getStatus() {
    return publicStatus(this.readConfig(), this.syncing);
  }

  setClientCredentials(rawClientId, rawClientSecret) {
    const clientId = String(rawClientId || '').trim();
    const clientSecret = String(rawClientSecret || '').trim();
    if (!/^[\w.-]+\.apps\.googleusercontent\.com$/.test(clientId)) {
      throw new Error('Saisissez un identifiant client OAuth Google valide (…apps.googleusercontent.com).');
    }
    const config = this.readConfig();
    if (config.encryptedRefreshToken && (config.clientId !== clientId || clientSecret)) {
      throw new Error('Déconnectez le compte Google actuel avant de modifier les identifiants OAuth.');
    }
    if (clientId !== config.clientId && !clientSecret) {
      throw new Error('Saisissez également le secret client OAuth associé à ce nouvel identifiant.');
    }
    if (clientSecret && !this.safeStorage.isEncryptionAvailable()) {
      throw new Error('Le chiffrement sécurisé Windows est indisponible; le secret OAuth n’a pas été enregistré.');
    }
    config.clientId = clientId;
    if (clientSecret) {
      config.encryptedClientSecret = this.safeStorage.encryptString(clientSecret).toString('base64');
    }
    if (!config.encryptedClientSecret) {
      throw new Error('Saisissez l’ID client et le secret client OAuth avant de continuer.');
    }
    config.lastError = '';
    this.writeConfig(config);
    return publicStatus(config, this.syncing);
  }

  decryptClientSecret(config) {
    if (!config.encryptedClientSecret) {
      throw new Error('Enregistrez également le secret client OAuth du client Google Cloud.');
    }
    if (!this.safeStorage.isEncryptionAvailable()) {
      throw new Error('Le chiffrement sécurisé Windows est indisponible.');
    }
    try {
      return this.safeStorage.decryptString(
        Buffer.from(config.encryptedClientSecret, 'base64')
      );
    } catch {
      throw new Error('Le secret client OAuth est illisible. Saisissez-le à nouveau dans Paramètres.');
    }
  }

  async connect() {
    const config = this.readConfig();
    if (!config.clientId) throw new Error('Enregistrez d’abord l’identifiant client OAuth Google.');
    const clientSecret = this.decryptClientSecret(config);
    if (!this.safeStorage.isEncryptionAvailable()) {
      throw new Error('Le chiffrement sécurisé Windows est indisponible; le jeton Google n’a pas été enregistré.');
    }

    const codeVerifier = base64Url(crypto.randomBytes(48));
    const codeChallenge = base64Url(crypto.createHash('sha256').update(codeVerifier).digest());
    const state = base64Url(crypto.randomBytes(32));
    const { code, redirectUri } = await this.waitForAuthorizationCode({
      clientId: config.clientId,
      codeChallenge,
      state,
    });

    const tokenResponse = await fetch(GOOGLE_TOKEN_URL, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        client_id: config.clientId,
        client_secret: clientSecret,
        code,
        code_verifier: codeVerifier,
        grant_type: 'authorization_code',
        redirect_uri: redirectUri,
      }),
    });
    const tokenData = await tokenResponse.json();
    if (!tokenResponse.ok) {
      throw new Error(tokenData.error_description || tokenData.error || 'Google a refusé la connexion OAuth.');
    }
    if (!tokenData.refresh_token) {
      throw new Error(
        'Google n’a pas fourni de jeton de renouvellement. Révoquez l’accès POS_TECH dans votre compte Google puis réessayez.'
      );
    }

    this.accessToken = tokenData.access_token;
    this.accessTokenExpiresAt = Date.now() + Math.max(0, Number(tokenData.expires_in || 3600) - 60) * 1000;
    const profileResponse = await this.googleRequest(GOOGLE_USERINFO_URL);
    if (!profileResponse.email || profileResponse.email_verified !== true) {
      throw new Error('Le compte Google connecté ne fournit pas une adresse e-mail vérifiée.');
    }

    const encryptedRefreshToken = this.safeStorage
      .encryptString(tokenData.refresh_token)
      .toString('base64');
    const sameAccount = config.email.toLowerCase() === profileResponse.email.toLowerCase();
    const nextConfig = {
      ...config,
      email: profileResponse.email,
      encryptedRefreshToken,
      autoSyncEnabled: true,
      lastError: '',
      ...(sameAccount
        ? {}
        : { driveFolderId: '', spreadsheetId: '', backupFileId: '', backupDate: '' }),
    };
    this.writeConfig(nextConfig);
    return publicStatus(nextConfig, this.syncing);
  }

  waitForAuthorizationCode({ clientId, codeChallenge, state }) {
    return new Promise((resolve, reject) => {
      let settled = false;
      let redirectUri;
      const server = http.createServer((request, response) => {
        const requestUrl = new URL(request.url || '/', 'http://127.0.0.1');
        if (requestUrl.pathname !== '/oauth2callback') {
          response.writeHead(404);
          response.end('Not found');
          return;
        }
        if (requestUrl.searchParams.get('state') !== state) {
          response.writeHead(400, { 'content-type': 'text/plain; charset=utf-8' });
          response.end('État OAuth invalide. Vous pouvez fermer cette fenêtre.');
          finish(new Error('La réponse OAuth Google ne correspond pas à cette demande.'));
          return;
        }
        const oauthError = requestUrl.searchParams.get('error');
        const code = requestUrl.searchParams.get('code');
        if (oauthError || !code) {
          response.writeHead(400, { 'content-type': 'text/html; charset=utf-8' });
          response.end('<p>Connexion Google annulée. Vous pouvez fermer cette fenêtre.</p>');
          finish(new Error(`Connexion Google annulée${oauthError ? ` (${oauthError})` : ''}.`));
          return;
        }
        response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
        response.end('<p>Compte Google connecté. Vous pouvez revenir à POS_TECH.</p>');
        finish(null, { code, redirectUri });
      });

      const finish = (error, value) => {
        if (settled) return;
        settled = true;
        clearTimeout(timeout);
        server.close();
        if (error) reject(error);
        else resolve(value);
      };

      server.on('error', (error) => finish(error));
      server.listen(0, '127.0.0.1', async () => {
        const address = server.address();
        if (!address || typeof address === 'string') {
          finish(new Error('Impossible de démarrer le retour OAuth local.'));
          return;
        }
        redirectUri = `http://127.0.0.1:${address.port}/oauth2callback`;
        const authUrl = new URL(GOOGLE_AUTH_URL);
        authUrl.search = new URLSearchParams({
          client_id: clientId,
          redirect_uri: redirectUri,
          response_type: 'code',
          scope: GOOGLE_SCOPES.join(' '),
          access_type: 'offline',
          prompt: 'consent',
          include_granted_scopes: 'true',
          state,
          code_challenge: codeChallenge,
          code_challenge_method: 'S256',
        }).toString();
        try {
          await this.shell.openExternal(authUrl.toString());
        } catch (error) {
          finish(new Error(`Impossible d’ouvrir le navigateur pour Google : ${error.message}`));
        }
      });

      const timeout = setTimeout(
        () => finish(new Error('La connexion Google a expiré. Réessayez depuis Paramètres.')),
        5 * 60 * 1000
      );
    });
  }

  async getAccessToken() {
    if (this.accessToken && Date.now() < this.accessTokenExpiresAt) return this.accessToken;
    const config = this.readConfig();
    if (!config.clientId || !config.encryptedRefreshToken) {
      throw new Error('Connectez d’abord un compte Google dans Paramètres.');
    }
    const clientSecret = this.decryptClientSecret(config);
    if (!this.safeStorage.isEncryptionAvailable()) {
      throw new Error('Le chiffrement sécurisé Windows est indisponible.');
    }

    let refreshToken;
    try {
      refreshToken = this.safeStorage.decryptString(
        Buffer.from(config.encryptedRefreshToken, 'base64')
      );
    } catch {
      throw new Error('Le jeton Google est illisible sur ce compte Windows. Reconnectez le compte Google.');
    }

    const response = await fetch(GOOGLE_TOKEN_URL, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        client_id: config.clientId,
        client_secret: clientSecret,
        refresh_token: refreshToken,
        grant_type: 'refresh_token',
      }),
    });
    const tokenData = await response.json();
    if (!response.ok || !tokenData.access_token) {
      if (tokenData.error === 'invalid_grant') {
        config.encryptedRefreshToken = '';
        config.email = '';
        config.lastError = 'Autorisation Google expirée; reconnectez le compte.';
        this.writeConfig(config);
      }
      throw new Error(tokenData.error_description || tokenData.error || 'Impossible de renouveler la session Google.');
    }
    this.accessToken = tokenData.access_token;
    this.accessTokenExpiresAt = Date.now() + Math.max(0, Number(tokenData.expires_in || 3600) - 60) * 1000;
    return this.accessToken;
  }

  async googleRequest(url, options = {}) {
    const response = await this.googleFetch(url, options);
    const text = await response.text();
    let data = {};
    if (text) {
      try {
        data = JSON.parse(text);
      } catch {
        throw new Error('Google a retourné une réponse illisible.');
      }
    }
    if (!response.ok) {
      throw new Error(data.error?.message || `Erreur Google API (${response.status}).`);
    }
    return data;
  }

  async googleFetch(url, options = {}) {
    const token = await this.getAccessToken();
    return fetch(url, {
      ...options,
      headers: {
        authorization: `Bearer ${token}`,
        ...(options.headers || {}),
      },
    });
  }

  async ensureDriveFolder(config) {
    if (config.driveFolderId) {
      try {
        const metadata = await this.googleRequest(
          `${DRIVE_API}/files/${encodeURIComponent(config.driveFolderId)}?fields=id,trashed`
        );
        if (!metadata.trashed) return config.driveFolderId;
        config.driveFolderId = '';
      } catch (error) {
        if (!/not found|404/i.test(error.message)) throw error;
        config.driveFolderId = '';
      }
    }
    const created = await this.googleRequest(`${DRIVE_API}/files?fields=id`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        name: 'POS_TECH Sauvegardes',
        mimeType: 'application/vnd.google-apps.folder',
        appProperties: { posTechResource: 'backup-folder' },
      }),
    });
    if (!created.id) throw new Error('Google Drive n’a pas retourné l’identifiant du dossier.');
    config.driveFolderId = created.id;
    this.writeConfig(config);
    return created.id;
  }

  async ensureSpreadsheet(config, folderId, tableNames) {
    if (config.spreadsheetId) {
      try {
        await this.googleRequest(
          `${SHEETS_API}/spreadsheets/${encodeURIComponent(config.spreadsheetId)}?fields=spreadsheetId,sheets.properties(sheetId,title)`
        );
        return config.spreadsheetId;
      } catch (error) {
        if (!/not found|404/i.test(error.message)) throw error;
        config.spreadsheetId = '';
      }
    }

    const sheetEntries = uniqueSheetTitles(tableNames);
    const created = await this.googleRequest(`${SHEETS_API}/spreadsheets`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        properties: { title: 'POS_TECH — Données de gestion' },
        sheets: [
          { properties: { title: OVERVIEW_TITLE } },
          ...sheetEntries.map(({ title }) => ({ properties: { title } })),
        ],
      }),
    });
    if (!created.spreadsheetId) throw new Error('Google Sheets n’a pas retourné l’identifiant du classeur.');
    config.spreadsheetId = created.spreadsheetId;
    this.writeConfig(config);

    const driveMetadata = await this.googleRequest(
      `${DRIVE_API}/files/${encodeURIComponent(created.spreadsheetId)}?fields=id,parents`
    );
    if (!driveMetadata.parents?.includes(folderId)) {
      const addParents = folderId;
      const removeParents = (driveMetadata.parents || []).join(',');
      const params = new URLSearchParams({ addParents, fields: 'id,parents' });
      if (removeParents) params.set('removeParents', removeParents);
      await this.googleRequest(
        `${DRIVE_API}/files/${encodeURIComponent(created.spreadsheetId)}?${params}`,
        { method: 'PATCH' }
      );
    }
    return created.spreadsheetId;
  }

  async updateSpreadsheet(spreadsheetId, tables) {
    const entries = uniqueSheetTitles(Object.keys(tables));
    const spreadsheetUrl = `${SHEETS_API}/spreadsheets/${encodeURIComponent(spreadsheetId)}`;
    const detailsFields = 'sheets(properties(sheetId,title,index,gridProperties(rowCount,columnCount)),bandedRanges(bandedRangeId),basicFilter,merges)';
    let details = await this.googleRequest(`${spreadsheetUrl}?fields=${detailsFields}`);
    const existing = new Map(
      (details.sheets || []).map((sheet) => [sheet.properties.title.toLowerCase(), sheet.properties])
    );
    const sheetRequests = [];
    for (const { tableName, title } of entries) {
      const desiredKey = title.toLowerCase();
      const legacyKey = String(tableName).toLowerCase();
      if (!existing.has(desiredKey) && existing.has(legacyKey) && legacyKey !== desiredKey) {
        const properties = existing.get(legacyKey);
        sheetRequests.push({
          updateSheetProperties: {
            properties: { sheetId: properties.sheetId, title },
            fields: 'title',
          },
        });
        existing.delete(legacyKey);
        existing.set(desiredKey, { ...properties, title });
      }
    }

    const sheetTitles = [OVERVIEW_TITLE, ...entries.map(({ title }) => title)];
    for (const title of sheetTitles) {
      if (!existing.has(title.toLowerCase())) {
        sheetRequests.push({ addSheet: { properties: { title } } });
      }
    }
    if (sheetRequests.length) {
      await this.googleRequest(
        `${spreadsheetUrl}:batchUpdate`,
        {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ requests: sheetRequests }),
        }
      );
    }

    details = await this.googleRequest(`${spreadsheetUrl}?fields=${detailsFields}`);
    const sheetDetails = new Map(
      (details.sheets || []).map((sheet) => [sheet.properties.title.toLowerCase(), sheet])
    );
    const sheetProperties = new Map(
      (details.sheets || []).map((sheet) => [sheet.properties.title.toLowerCase(), sheet.properties])
    );
    const cleanupRequests = [];
    for (const title of sheetTitles) {
      const sheet = sheetDetails.get(title.toLowerCase());
      if (!sheet) continue;
      const sheetId = sheet.properties.sheetId;
      for (const bandedRange of sheet.bandedRanges || []) {
        cleanupRequests.push({ deleteBanding: { bandedRangeId: bandedRange.bandedRangeId } });
      }
      if (sheet.basicFilter) cleanupRequests.push({ clearBasicFilter: { sheetId } });
      for (const merge of sheet.merges || []) {
        cleanupRequests.push({ unmergeCells: { range: { sheetId, ...merge } } });
      }
    }
    if (cleanupRequests.length) {
      await this.googleRequest(`${spreadsheetUrl}:batchUpdate`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ requests: cleanupRequests }),
      });
    }

    const syncedAt = new Date().toLocaleString('fr-FR');
    const overviewRows = entries.map(({ tableName, title }) => [
      title,
      (tables[tableName] || []).length,
    ]);
    const totalRows = overviewRows.reduce((total, row) => total + row[1], 0);
    overviewRows.push(['TOTAL', totalRows]);
    const overviewValues = [
      ['POS_TECH — Vue d’ensemble'],
      [`Données locales synchronisées le ${syncedAt}`],
      ['Tableau', 'Enregistrements'],
      ...overviewRows,
    ];
    const updates = [];
    for (const { tableName, title } of entries) {
      const rows = tables[tableName] || [];
      const columns = [...new Set(rows.flatMap((row) => Object.keys(row || {})))];
      const headers = columns.length ? columns.map(displayColumnName) : ['Aucune colonne exportable'];
      const values = [
        [TABLE_TITLES[tableName] || title],
        [`Source : base locale POS_TECH • Synchronisé le ${syncedAt}`],
        headers,
        ...rows.map((row) =>
          columns.length
            ? columns.map((column) => toSheetCell(row?.[column]))
            : ['']
        ),
      ];
      updates.push({ range: `${quoteSheetTitle(title)}!A1`, values });
    }
    updates.unshift({ range: `${quoteSheetTitle(OVERVIEW_TITLE)}!A1`, values: overviewValues });

    const layouts = [
      {
        title: OVERVIEW_TITLE,
        columnCount: overviewValues[2].length,
        rowCount: overviewValues.length,
      },
      ...entries.map(({ tableName, title }) => {
        const rows = tables[tableName] || [];
        const columns = [...new Set(rows.flatMap((row) => Object.keys(row || {})))];
        return {
          title,
          columnCount: Math.max(1, columns.length),
          rowCount: rows.length + 3,
        };
      }),
    ];
    const gridRequests = [];
    for (const layout of layouts) {
      const properties = sheetProperties.get(layout.title.toLowerCase());
      if (!properties) continue;
      const rowCount = Math.max(properties.gridProperties?.rowCount || 1000, layout.rowCount);
      const columnCount = Math.max(properties.gridProperties?.columnCount || 26, layout.columnCount);
      if (
        rowCount !== properties.gridProperties?.rowCount ||
        columnCount !== properties.gridProperties?.columnCount
      ) {
        gridRequests.push({
          updateSheetProperties: {
            properties: {
              sheetId: properties.sheetId,
              gridProperties: { rowCount, columnCount },
            },
            fields: 'gridProperties.rowCount,gridProperties.columnCount',
          },
        });
      }
    }
    if (gridRequests.length) {
      await this.googleRequest(`${spreadsheetUrl}:batchUpdate`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ requests: gridRequests }),
      });
    }
    const clearRanges = sheetTitles.map((title) => {
      const properties = sheetProperties.get(title.toLowerCase());
      const layout = layouts.find((item) => item.title.toLowerCase() === title.toLowerCase());
      const rows = Math.max(properties?.gridProperties?.rowCount || 1000, layout?.rowCount || 0);
      const columns = Math.max(properties?.gridProperties?.columnCount || 26, layout?.columnCount || 0);
      return `${quoteSheetTitle(title)}!A1:${columnName(columns)}${rows}`;
    });
    if (clearRanges.length) {
      await this.googleRequest(
        `${spreadsheetUrl}/values:batchClear`,
        {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ ranges: clearRanges }),
        }
      );
    }

    const chunks = [];
    let current = [];
    let currentBytes = 0;
    for (const update of updates) {
      const bytes = Buffer.byteLength(JSON.stringify(update), 'utf8');
      if (bytes > 900000) {
        throw new Error(`La table « ${update.range} » dépasse la taille maximale d’un lot Google Sheets.`);
      }
      if (current.length && currentBytes + bytes > 900000) {
        chunks.push(current);
        current = [];
        currentBytes = 0;
      }
      current.push(update);
      currentBytes += bytes;
    }
    if (current.length) chunks.push(current);

    for (const data of chunks) {
      await this.googleRequest(
        `${SHEETS_API}/spreadsheets/${encodeURIComponent(spreadsheetId)}/values:batchUpdate`,
        {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ valueInputOption: 'RAW', data }),
        }
      );
    }

    const appearanceRequests = [];
    for (const layout of layouts) {
      const sheet = sheetDetails.get(layout.title.toLowerCase());
      if (!sheet) continue;
      const sheetId = sheet.properties.sheetId;
      const columnCount = layout.columnCount;
      const rowCount = layout.rowCount;
      const range = {
        sheetId,
        startRowIndex: 2,
        endRowIndex: rowCount,
        startColumnIndex: 0,
        endColumnIndex: columnCount,
      };
      appearanceRequests.push({
        updateSheetProperties: {
          properties: {
            sheetId,
            ...(layout.title === OVERVIEW_TITLE ? { index: 0 } : {}),
            tabColorStyle: {
              rgbColor: layout.title === OVERVIEW_TITLE
                ? { red: 0.03, green: 0.16, blue: 0.39 }
                : { red: 0.03, green: 0.46, blue: 0.82 },
            },
            gridProperties: { frozenRowCount: 3, frozenColumnCount: 0 },
          },
          fields: layout.title === OVERVIEW_TITLE
            ? 'index,tabColorStyle,gridProperties.frozenRowCount,gridProperties.frozenColumnCount'
            : 'tabColorStyle,gridProperties.frozenRowCount,gridProperties.frozenColumnCount',
        },
      });
      if (columnCount > 1) {
        for (const rowIndex of [0, 1]) {
          appearanceRequests.push({
            mergeCells: {
              range: {
                sheetId,
                startRowIndex: rowIndex,
                endRowIndex: rowIndex + 1,
                startColumnIndex: 0,
                endColumnIndex: columnCount,
              },
              mergeType: 'MERGE_ALL',
            },
          });
        }
      }
      appearanceRequests.push({ addBanding: {
        bandedRange: {
          range,
          rowProperties: {
            headerColor: { red: 0.03, green: 0.29, blue: 0.62 },
            firstBandColor: { red: 1, green: 1, blue: 1 },
            secondBandColor: { red: 0.94, green: 0.97, blue: 1 },
          },
        },
      } });
      if (columnCount > 0) {
        appearanceRequests.push({
          setBasicFilter: {
            filter: {
              range: {
                sheetId,
                startRowIndex: 2,
                endRowIndex: rowCount,
                startColumnIndex: 0,
                endColumnIndex: columnCount,
              },
            },
          },
        });
        appearanceRequests.push({
          updateDimensionProperties: {
            range: { sheetId, dimension: 'COLUMNS', startIndex: 0, endIndex: columnCount },
            properties: { pixelSize: 160 },
            fields: 'pixelSize',
          },
        });
      }
      appearanceRequests.push(
        {
          repeatCell: {
            range: { sheetId, startRowIndex: 0, endRowIndex: 1, startColumnIndex: 0, endColumnIndex: columnCount },
            cell: {
              userEnteredFormat: {
                backgroundColor: { red: 0.03, green: 0.16, blue: 0.39 },
                textFormat: { foregroundColor: { red: 1, green: 1, blue: 1 }, bold: true, fontSize: 16 },
                verticalAlignment: 'MIDDLE',
                padding: { top: 8, bottom: 8, left: 12, right: 8 },
              },
            },
            fields: 'userEnteredFormat',
          },
        },
        {
          repeatCell: {
            range: { sheetId, startRowIndex: 1, endRowIndex: 2, startColumnIndex: 0, endColumnIndex: columnCount },
            cell: {
              userEnteredFormat: {
                backgroundColor: { red: 0.91, green: 0.95, blue: 0.99 },
                textFormat: { foregroundColor: { red: 0.25, green: 0.32, blue: 0.42 }, italic: true, fontSize: 10 },
                verticalAlignment: 'MIDDLE',
                padding: { left: 12, right: 8 },
              },
            },
            fields: 'userEnteredFormat',
          },
        },
        {
          repeatCell: {
            range: { sheetId, startRowIndex: 2, endRowIndex: 3, startColumnIndex: 0, endColumnIndex: columnCount },
            cell: {
              userEnteredFormat: {
                backgroundColor: { red: 0.03, green: 0.29, blue: 0.62 },
                textFormat: { foregroundColor: { red: 1, green: 1, blue: 1 }, bold: true, fontSize: 10 },
                horizontalAlignment: 'CENTER',
                verticalAlignment: 'MIDDLE',
                wrapStrategy: 'WRAP',
                padding: { top: 6, bottom: 6, left: 8, right: 8 },
              },
            },
            fields: 'userEnteredFormat',
          },
        }
      );
      if (rowCount > 3) {
        appearanceRequests.push({
          repeatCell: {
            range: { sheetId, startRowIndex: 3, endRowIndex: rowCount, startColumnIndex: 0, endColumnIndex: columnCount },
            cell: {
              userEnteredFormat: {
                verticalAlignment: 'MIDDLE',
                wrapStrategy: 'CLIP',
                padding: { top: 3, bottom: 3, left: 8, right: 8 },
              },
            },
            fields: 'userEnteredFormat.verticalAlignment,userEnteredFormat.wrapStrategy,userEnteredFormat.padding',
          },
        });
      }
      appearanceRequests.push(
        {
          updateDimensionProperties: {
            range: { sheetId, dimension: 'ROWS', startIndex: 0, endIndex: 1 },
            properties: { pixelSize: 42 },
            fields: 'pixelSize',
          },
        },
        {
          updateDimensionProperties: {
            range: { sheetId, dimension: 'ROWS', startIndex: 1, endIndex: 2 },
            properties: { pixelSize: 28 },
            fields: 'pixelSize',
          },
        },
        {
          updateDimensionProperties: {
            range: { sheetId, dimension: 'ROWS', startIndex: 2, endIndex: 3 },
            properties: { pixelSize: 36 },
            fields: 'pixelSize',
          },
        }
      );
      if (rowCount > 3) {
        appearanceRequests.push({
          updateDimensionProperties: {
            range: { sheetId, dimension: 'ROWS', startIndex: 3, endIndex: rowCount },
            properties: { pixelSize: 30 },
            fields: 'pixelSize',
          },
        });
      }
    }
    if (appearanceRequests.length) {
      await this.googleRequest(`${spreadsheetUrl}:batchUpdate`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ requests: appearanceRequests }),
      });
    }
  }

  async uploadDailyBackup(config, folderId, tables) {
    const today = new Date().toISOString().slice(0, 10);
    const fileName = `${BACKUP_PREFIX}${today}.json`;
    const backupPayload = {
      product: 'POS_TECH Desktop',
      exportedAt: new Date().toISOString(),
      tables,
    };
    const media = Buffer.from(JSON.stringify(backupPayload), 'utf8');
    const metadata = {
      name: fileName,
      mimeType: 'application/json',
      parents: [folderId],
      appProperties: { posTechBackup: 'true', backupDate: today },
    };

    const isExistingBackup = config.backupFileId && config.backupDate === today;
    const uploadEndpoint = isExistingBackup
      ? `${DRIVE_UPLOAD_API}/files/${encodeURIComponent(config.backupFileId)}?uploadType=resumable&fields=id`
      : `${DRIVE_UPLOAD_API}/files?uploadType=resumable&fields=id`;
    let uploadUrl;
    let uploadedFile;
    try {
      const session = await this.googleFetch(uploadEndpoint, {
        method: isExistingBackup ? 'PATCH' : 'POST',
        headers: {
          'content-type': 'application/json; charset=UTF-8',
          'x-upload-content-type': 'application/json',
          'x-upload-content-length': String(media.length),
        },
        body: JSON.stringify(isExistingBackup ? {} : metadata),
      });
      if (!session.ok) {
        const text = await session.text();
        let data = {};
        try {
          data = text ? JSON.parse(text) : {};
        } catch {
          throw new Error('Google a retourné une réponse illisible.');
        }
        throw new Error(data.error?.message || `Erreur Google API (${session.status}).`);
      }
      uploadUrl = session.headers.get('location');
      if (!uploadUrl) throw new Error('Google Drive n’a pas retourné l’adresse de transfert de la sauvegarde.');
      uploadedFile = await this.googleRequest(uploadUrl, {
        method: 'PUT',
        headers: { 'content-type': 'application/json' },
        body: media,
      });
    } catch (error) {
      if (isExistingBackup && /not found|404/i.test(error.message)) {
        config.backupFileId = '';
        config.backupDate = '';
        return this.uploadDailyBackup(config, folderId, tables);
      }
      throw error;
    }
    if (isExistingBackup) return;

    if (!uploadedFile?.id) throw new Error('Google Drive n’a pas retourné l’identifiant de la sauvegarde.');
    config.backupFileId = uploadedFile.id;
    config.backupDate = today;
    this.writeConfig(config);
    await this.removeExpiredBackups(folderId);
  }

  async removeExpiredBackups(folderId) {
    const cutoff = Date.now() - BACKUP_RETENTION_DAYS * 24 * 60 * 60 * 1000;
    const query = `appProperties has { key='posTechBackup' and value='true' } and '${folderId}' in parents and trashed=false`;
    const params = new URLSearchParams({
      q: query,
      fields: 'files(id,name,createdTime)',
      pageSize: '1000',
    });
    const result = await this.googleRequest(`${DRIVE_API}/files?${params}`);
    for (const file of result.files || []) {
      if (!file.name?.startsWith(BACKUP_PREFIX)) continue;
      if (!file.createdTime || new Date(file.createdTime).getTime() >= cutoff) continue;
      await this.googleRequest(`${DRIVE_API}/files/${encodeURIComponent(file.id)}`, {
        method: 'DELETE',
      });
    }
  }

  async syncTables(rawTables) {
    if (this.syncPromise) {
      this.latestTables = rawTables;
      return { queued: true };
    }
    this.syncing = true;
    const operation = this.performSync(rawTables);
    this.syncPromise = operation;
    try {
      return await operation;
    } finally {
      if (this.syncPromise === operation) this.syncPromise = null;
    }
  }

  async performSync(rawTables) {
    const config = this.readConfig();
    try {
      if (!config.encryptedRefreshToken) throw new Error('Connectez un compte Google avant de synchroniser.');
      const tables = safeTableSnapshot(rawTables);
      const folderId = await this.ensureDriveFolder(config);
      const spreadsheetId = await this.ensureSpreadsheet(config, folderId, Object.keys(tables));
      await this.updateSpreadsheet(spreadsheetId, tables);
      await this.uploadDailyBackup(config, folderId, tables);
      config.lastSyncAt = new Date().toISOString();
      config.lastError = '';
      this.writeConfig(config);
      return { ok: true, status: publicStatus(config, false) };
    } catch (error) {
      config.lastError = error instanceof Error ? error.message : 'Erreur de synchronisation Google.';
      this.writeConfig(config);
      throw error;
    } finally {
      this.syncing = false;
      if (this.latestTables) {
        const nextTables = this.latestTables;
        this.latestTables = null;
        this.scheduleSync(nextTables, 1000);
      }
    }
  }

  scheduleSync(tables, delayMs = 30000) {
    const config = this.readConfig();
    if (!config.autoSyncEnabled || !config.encryptedRefreshToken) return;
    this.latestTables = tables;
    if (this.syncTimer) clearTimeout(this.syncTimer);
    this.syncTimer = setTimeout(() => {
      this.syncTimer = null;
      const nextTables = this.latestTables;
      this.latestTables = null;
      if (nextTables) {
        this.syncTables(nextTables).catch(() => {});
      }
    }, delayMs);
    if (this.syncTimer.unref) this.syncTimer.unref();
  }

  setAutoSyncEnabled(enabled) {
    const config = this.readConfig();
    config.autoSyncEnabled = Boolean(enabled);
    config.lastError = '';
    this.writeConfig(config);
    return publicStatus(config, this.syncing);
  }

  async disconnect() {
    if (this.syncTimer) {
      clearTimeout(this.syncTimer);
      this.syncTimer = null;
    }
    this.latestTables = null;
    this.accessToken = null;
    this.accessTokenExpiresAt = 0;
    const config = this.readConfig();
    config.email = '';
    config.encryptedRefreshToken = '';
    config.driveFolderId = '';
    config.spreadsheetId = '';
    config.backupFileId = '';
    config.backupDate = '';
    config.autoSyncEnabled = false;
    config.lastSyncAt = '';
    config.lastError = '';
    this.writeConfig(config);
    return publicStatus(config, this.syncing);
  }

  async syncNow(tables) {
    if (this.syncTimer) {
      clearTimeout(this.syncTimer);
      this.syncTimer = null;
    }
    if (this.syncPromise) {
      this.latestTables = tables;
      await this.syncPromise;
      if (this.syncTimer) {
        clearTimeout(this.syncTimer);
        this.syncTimer = null;
      }
      this.latestTables = null;
    }
    return this.syncTables(tables);
  }

  async openSpreadsheet() {
    const config = this.readConfig();
    if (!config.spreadsheetId) throw new Error('La feuille Google Sheets n’a pas encore été créée.');
    await this.shell.openExternal(
      `https://docs.google.com/spreadsheets/d/${encodeURIComponent(config.spreadsheetId)}/edit`
    );
    return true;
  }
}

module.exports = { GoogleSyncService, safeTableSnapshot };
