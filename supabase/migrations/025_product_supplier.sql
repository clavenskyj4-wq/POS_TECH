-- POS_TECH — Migration 025 :
-- Ajout du fournisseur associé directement sur la fiche produit (pour import catalogue & gestion rapide)

ALTER TABLE public.products
  ADD COLUMN IF NOT EXISTS supplier_id UUID REFERENCES public.suppliers(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS supplier_name TEXT;

CREATE INDEX IF NOT EXISTS idx_products_supplier_id ON public.products (supplier_id);
