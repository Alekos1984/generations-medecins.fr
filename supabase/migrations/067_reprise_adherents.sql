-- Migration 067 - Reprise des anciens adhérents (Jeunes Médecins → Générations Médecins)
-- Voir docs/specs-petites-annonces.md §18. Les fiches sont créées sans compte de connexion (user_id vide) ;
-- le compte est créé au clic sur le lien personnel d'activation (fonction Netlify activer-compte).

ALTER TABLE membres ADD COLUMN IF NOT EXISTS origine text NOT NULL DEFAULT 'inscription';

-- `origine` n'est pas modifiable par l'adhérent lui-même
CREATE OR REPLACE FUNCTION membres_proteger_origine()
RETURNS trigger LANGUAGE plpgsql SET search_path = public AS $$
BEGIN
  IF auth.uid() IS NULL OR is_admin() THEN RETURN NEW; END IF;
  IF TG_OP = 'INSERT' THEN NEW.origine := 'inscription'; RETURN NEW; END IF;
  IF NEW.origine IS DISTINCT FROM OLD.origine THEN RAISE EXCEPTION 'Modification non autorisée sur ce profil'; END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS trg_membres_proteger_origine ON membres;
CREATE TRIGGER trg_membres_proteger_origine BEFORE INSERT OR UPDATE ON membres
  FOR EACH ROW EXECUTE FUNCTION membres_proteger_origine();

-- Suivi des invitations : réservé au service (aucune policy, aucun droit aux rôles clients)
CREATE TABLE IF NOT EXISTS reprise_invitations (
  membre_id       uuid PRIMARY KEY REFERENCES membres(id) ON DELETE CASCADE,
  nonce           text NOT NULL DEFAULT replace(gen_random_uuid()::text, '-', ''),   -- rotation = invalide les anciens liens
  lot             text,
  envoyee_le      timestamptz,
  derniere_le     timestamptz,
  nb_envois       integer NOT NULL DEFAULT 0,
  rebond          boolean NOT NULL DEFAULT false,
  desinscrit      boolean NOT NULL DEFAULT false,
  clique_le       timestamptz,
  active_le       timestamptz,
  created_at      timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE reprise_invitations ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON reprise_invitations FROM anon, authenticated;
CREATE INDEX IF NOT EXISTS ix_reprise_envoi ON reprise_invitations (envoyee_le, active_le);

-- Paramètres de la campagne (débit quotidien, pause)
CREATE TABLE IF NOT EXISTS reprise_parametres (
  cle    text PRIMARY KEY,
  valeur jsonb NOT NULL
);
ALTER TABLE reprise_parametres ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON reprise_parametres FROM anon, authenticated;
INSERT INTO reprise_parametres (cle, valeur) VALUES
  ('actif',                 'false'),    -- les envois ne partent que si un super-admin active la campagne
  ('par_jour',              '250'),
  ('seuil_rebond_pct',      '5'),
  ('relance_1_jours',       '7'),
  ('relance_2_jours',       '21')
ON CONFLICT (cle) DO NOTHING;

-- Tableau de bord (admin) : agrégats de la campagne
CREATE OR REPLACE FUNCTION reprise_tableau_bord()
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE r jsonb;
BEGIN
  IF NOT is_admin() THEN RAISE EXCEPTION 'Réservé aux administrateurs'; END IF;
  SELECT jsonb_build_object(
    'fiches',     (SELECT count(*) FROM reprise_invitations),
    'envoyees',   (SELECT count(*) FROM reprise_invitations WHERE envoyee_le IS NOT NULL),
    'cliquees',   (SELECT count(*) FROM reprise_invitations WHERE clique_le IS NOT NULL),
    'activees',   (SELECT count(*) FROM reprise_invitations WHERE active_le IS NOT NULL),
    'rebonds',    (SELECT count(*) FROM reprise_invitations WHERE rebond),
    'desinscrits',(SELECT count(*) FROM reprise_invitations WHERE desinscrit),
    'a_envoyer',  (SELECT count(*) FROM reprise_invitations WHERE envoyee_le IS NULL AND NOT rebond AND NOT desinscrit),
    'parametres', (SELECT jsonb_object_agg(cle, valeur) FROM reprise_parametres)
  ) INTO r;
  RETURN r;
END $$;
REVOKE ALL ON FUNCTION reprise_tableau_bord() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION reprise_tableau_bord() TO authenticated;

-- Modification des paramètres de la campagne (super-admin)
CREATE OR REPLACE FUNCTION reprise_set_parametre(p_cle text, p_valeur jsonb)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM admins WHERE user_id = auth.uid() AND role = 'super_admin') THEN
    RAISE EXCEPTION 'Réservé aux super-administrateurs';
  END IF;
  IF p_cle NOT IN ('actif','par_jour','seuil_rebond_pct','relance_1_jours','relance_2_jours') THEN RAISE EXCEPTION 'Paramètre inconnu'; END IF;
  UPDATE reprise_parametres SET valeur = p_valeur WHERE cle = p_cle;
END $$;
REVOKE ALL ON FUNCTION reprise_set_parametre(text, jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION reprise_set_parametre(text, jsonb) TO authenticated;

SELECT pg_notify('pgrst', 'reload schema');
