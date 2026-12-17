-- POS_TECH — Migration 024 :
-- Ajout du site web et de la signature autorisée de l'entreprise sur public.tenants
-- pour l'affichage sur les badges professionnels employés et documents officiels

ALTER TABLE public.tenants
  ADD COLUMN IF NOT EXISTS website TEXT,
  ADD COLUMN IF NOT EXISTS signature_url TEXT;
