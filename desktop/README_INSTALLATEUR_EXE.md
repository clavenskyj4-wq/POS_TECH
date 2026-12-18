# POS_TECH Édition Bureau — Génération de l'Installateur Windows (`.exe`)

Ce dossier `desktop/` contient une édition **autonome et indépendante** de POS_TECH conçue pour être livrée à vos clients sous forme d'un véritable assistant d'installation Windows (`POS_TECH_Setup_1.0.0.exe`).

## Caractéristiques de cette édition `.exe`

1. **Installateur Windows NSIS standard (`x64` 64 bits & `ia32` 32 bits)** :
   - Assistant d'installation complet (choix du dossier d'installation, raccourci Bureau, menu Démarrer, désinstallateur Windows).
2. **Configuration administrateur au premier démarrage** :
   - Au tout premier lancement après l'installation, le logiciel demande uniquement les informations de l'entreprise, l'**adresse e-mail** et le **mot de passe administrateur**.
   - Aucun module de tarifs SaaS, aucun essai 7 jours, aucun espace Super Admin, aucune création ou bascule multi-entreprises.
3. **Données enregistrées localement sur le disque dur** :
   - Toutes les données (catalogue, ventes, caisse, clients, fournisseurs, employés, journaux) sont enregistrées de façon atomique sur le disque dur dans :
     `%APPDATA%\pos-tech-desktop\data\pos_tech_store.json`
   - Des sauvegardes automatiques quotidiennes (14 derniers jours) sont également conservées dans `%APPDATA%\pos-tech-desktop\data\backups\`, avec possibilité de sauvegarde manuelle depuis **Paramètres → Créer une sauvegarde sur le disque** ou **Fichier → Sauvegarder**.
4. **Désinstallation avec purge complète des données locales** :
   - Le désinstallateur demande si vous souhaitez exporter les données POS_TECH avant la suppression. Si vous acceptez, la base locale et les sauvegardes automatiques sont copiées dans un dossier horodaté `Documents\POS_TECH_Sauvegarde_...`.
   - Après ce choix, le dossier local sous `%APPDATA%\pos-tech-desktop` est purgé. Une nouvelle installation repart donc sur la configuration initiale et redemande la création du compte administrateur.
   - Une désinstallation silencieuse ne peut pas afficher ce choix : elle purge les données sans export.
   - Les sauvegardes exportées manuellement vers un autre emplacement, par exemple Documents ou une clé USB, ne sont pas supprimées.

---

## Comment générer `POS_TECH_Setup_1.0.0.exe` sous Windows

### Méthode rapide (1 clic)
Double-cliquez simplement sur **`desktop\BUILD_EXE_WINDOWS.bat`** sous Windows (avec Node.js LTS installé).

### Méthode en ligne de commande (PowerShell / CMD)
À la racine du projet :

```bash
npm install
npm run build:desktop
cd desktop
npm install
npm run dist:win
```

Le fichier final prêt à distribuer sera créé ici :
`desktop\dist-exe\POS_TECH_Setup_1.0.0.exe`
