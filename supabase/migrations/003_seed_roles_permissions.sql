-- POS_TECH — Migration 003 : Rôles et Permissions RBAC par défaut

INSERT INTO public.roles (code, name, description) VALUES
  ('super_admin', 'Super Administrateur', 'Administration complète de la plateforme SaaS et de toutes les entreprises'),
  ('tenant_admin', 'Administrateur d''entreprise', 'Gestion complète de l''entreprise, utilisateurs, paramètres et finances'),
  ('manager', 'Gestionnaire', 'Gestion des produits, stocks, achats, ventes et rapports'),
  ('cashier', 'Caissier', 'Point de vente, encaissements, impression de tickets et clients'),
  ('stock_keeper', 'Magasinier', 'Entrées/sorties de stock, inventaires et réception des achats'),
  ('accountant', 'Comptable', 'Trésorerie, dépenses, rapports financiers et exports')
ON CONFLICT (code) DO NOTHING;

INSERT INTO public.permissions (code, module, description) VALUES
  ('pos.sell', 'Point de vente', 'Effectuer des ventes et encaisser'),
  ('pos.discount', 'Point de vente', 'Appliquer des remises en caisse'),
  ('sales.view', 'Ventes', 'Consulter l''historique des ventes'),
  ('sales.void', 'Ventes', 'Annuler une vente'),
  ('sales.refund', 'Ventes', 'Effectuer des retours marchandises'),
  ('products.view', 'Produits', 'Consulter le catalogue produits'),
  ('products.write', 'Produits', 'Créer, modifier ou supprimer des produits'),
  ('stock.adjust', 'Stock', 'Effectuer des mouvements et inventaires'),
  ('purchases.write', 'Achats', 'Créer et réceptionner des commandes fournisseurs'),
  ('customers.write', 'Clients', 'Gérer les fiches et soldes clients'),
  ('suppliers.write', 'Fournisseurs', 'Gérer les fournisseurs et dettes'),
  ('treasury.write', 'Trésorerie', 'Gérer les caisses, entrées, sorties et dépenses'),
  ('reports.export', 'Rapports', 'Consulter et exporter les rapports PDF/Excel'),
  ('users.manage', 'Utilisateurs', 'Gérer les utilisateurs et permissions'),
  ('settings.manage', 'Paramètres', 'Configurer les paramètres de l''entreprise'),
  ('saas.admin', 'Plateforme SaaS', 'Gérer les entreprises, licences et abonnements')
ON CONFLICT (code) DO NOTHING;
