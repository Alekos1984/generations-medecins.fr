-- Migration 066 - Petites annonces v2 (voir docs/specs-petites-annonces.md)
-- Refonte de petites_annonces (aucune interface ne l'utilisait) + tables annexes, vue d'aperçu publique,
-- bucket privé de pièces jointes, RPC d'action de l'auteur. RLS partout ; les écritures de masse passent par
-- les fonctions Netlify (clé de service).

-- ── 1. Table principale ──────────────────────────────────────────────────────
ALTER TABLE petites_annonces ALTER COLUMN membre_id DROP NOT NULL;   -- annonce en attente d'un compte : pas encore de membre
ALTER TABLE petites_annonces ALTER COLUMN type DROP NOT NULL;        -- ancien enum, remplacé par categorie
ALTER TABLE petites_annonces ALTER COLUMN titre DROP NOT NULL;       -- renseigné après analyse

ALTER TABLE petites_annonces
  ADD COLUMN IF NOT EXISTS sens              text,
  ADD COLUMN IF NOT EXISTS categorie         text,
  ADD COLUMN IF NOT EXISTS statut            text NOT NULL DEFAULT 'recue',
  ADD COLUMN IF NOT EXISTS suspendue_par     text,
  ADD COLUMN IF NOT EXISTS resume            text,
  ADD COLUMN IF NOT EXISTS ville             text,
  ADD COLUMN IF NOT EXISTS code_postal       text,
  ADD COLUMN IF NOT EXISTS departement       text,
  ADD COLUMN IF NOT EXISTS region            text,
  ADD COLUMN IF NOT EXISTS specialite        text,
  ADD COLUMN IF NOT EXISTS date_debut        date,
  ADD COLUMN IF NOT EXISTS date_fin          date,
  ADD COLUMN IF NOT EXISTS prix              numeric,
  ADD COLUMN IF NOT EXISTS prix_unite        text,
  ADD COLUMN IF NOT EXISTS details           jsonb NOT NULL DEFAULT '{}'::jsonb,
  ADD COLUMN IF NOT EXISTS telephone_affiche text,
  ADD COLUMN IF NOT EXISTS source            text NOT NULL DEFAULT 'site',
  ADD COLUMN IF NOT EXISTS reformule         boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS score_confiance   numeric,
  ADD COLUMN IF NOT EXISTS drapeaux          jsonb NOT NULL DEFAULT '[]'::jsonb,
  ADD COLUMN IF NOT EXISTS bidon             boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS texte_origine     text,
  ADD COLUMN IF NOT EXISTS message_id        text,
  ADD COLUMN IF NOT EXISTS expediteur_email  text,
  ADD COLUMN IF NOT EXISTS jeton             text NOT NULL DEFAULT replace(gen_random_uuid()::text, '-', ''),
  ADD COLUMN IF NOT EXISTS echeance_attente  timestamptz,
  ADD COLUMN IF NOT EXISTS rappel_envoye     boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS raison_refus      text,
  ADD COLUMN IF NOT EXISTS publiee_le        timestamptz,
  ADD COLUMN IF NOT EXISTS derniere_relance_le timestamptz,
  ADD COLUMN IF NOT EXISTS nb_relances       integer NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS nb_vues           integer NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS pourvue_via       text,
  ADD COLUMN IF NOT EXISTS diffusion_facebook boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS diffusion_whatsapp boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS diffusee_le       timestamptz;

ALTER TABLE petites_annonces DROP CONSTRAINT IF EXISTS annonces_sens_chk;
ALTER TABLE petites_annonces ADD CONSTRAINT annonces_sens_chk CHECK (sens IS NULL OR sens IN ('offre','recherche'));
ALTER TABLE petites_annonces DROP CONSTRAINT IF EXISTS annonces_categorie_chk;
ALTER TABLE petites_annonces ADD CONSTRAINT annonces_categorie_chk CHECK (categorie IS NULL OR categorie IN
  ('location_cabinet','remplacement','collaboration','recherche_associe','materiel_occasion','secretariat',
   'assistant_medical','recherche_infirmier','colocation','autre'));
ALTER TABLE petites_annonces DROP CONSTRAINT IF EXISTS annonces_statut_chk;
ALTER TABLE petites_annonces ADD CONSTRAINT annonces_statut_chk CHECK (statut IN
  ('recue','en_analyse','en_attente_compte','en_attente_complements','en_moderation','publiee',
   'pourvue','suspendue','retiree','refusee','expiree'));
ALTER TABLE petites_annonces DROP CONSTRAINT IF EXISTS annonces_source_chk;
ALTER TABLE petites_annonces ADD CONSTRAINT annonces_source_chk CHECK (source IN ('email','site'));

CREATE UNIQUE INDEX IF NOT EXISTS ux_annonces_message_id ON petites_annonces (message_id) WHERE message_id IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS ux_annonces_jeton ON petites_annonces (jeton);
CREATE INDEX IF NOT EXISTS ix_annonces_statut ON petites_annonces (statut, publiee_le DESC);
CREATE INDEX IF NOT EXISTS ix_annonces_membre ON petites_annonces (membre_id);
CREATE INDEX IF NOT EXISTS ix_annonces_expediteur ON petites_annonces (lower(expediteur_email)) WHERE statut = 'en_attente_compte';
CREATE INDEX IF NOT EXISTS ix_annonces_dept ON petites_annonces (departement);
CREATE INDEX IF NOT EXISTS ix_annonces_titre_trgm ON petites_annonces USING gin (titre gin_trgm_ops);

-- Département déduit du code postal ; région (sigle) via la fonction de la migration 042 ;
-- `actif` (ancienne colonne) reste le miroir de statut = 'publiee' pour les anciennes policies.
CREATE OR REPLACE FUNCTION annonces_normaliser()
RETURNS trigger LANGUAGE plpgsql SET search_path = public AS $$
BEGIN
  IF NEW.departement IS NULL AND NEW.code_postal ~ '^\d{5}$' THEN
    NEW.departement := CASE WHEN left(NEW.code_postal, 2) IN ('97','98') THEN left(NEW.code_postal, 3)
                            ELSE left(NEW.code_postal, 2) END;
  END IF;
  IF NEW.departement IS NOT NULL THEN
    NEW.region := region_abbrev_from_code_postal(NEW.departement || '000');
  END IF;
  NEW.actif := (NEW.statut = 'publiee');
  IF NEW.statut = 'publiee' AND NEW.publiee_le IS NULL THEN
    NEW.publiee_le := now();
    IF NEW.derniere_relance_le IS NULL THEN NEW.derniere_relance_le := now(); END IF;
  END IF;
  NEW.updated_at := now();
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS trg_annonces_normaliser ON petites_annonces;
CREATE TRIGGER trg_annonces_normaliser BEFORE INSERT OR UPDATE ON petites_annonces
  FOR EACH ROW EXECUTE FUNCTION annonces_normaliser();

-- ── 2. RLS de la table principale ────────────────────────────────────────────
-- Lecture : membres actifs voient les annonces publiées ; chacun voit les siennes ; admins tout.
-- Écriture : plus d'UPDATE/INSERT direct pour les membres (RPC ci-dessous et fonctions serveur).
DROP POLICY IF EXISTS "annonces: adhérents actifs peuvent lire" ON petites_annonces;
DROP POLICY IF EXISTS "annonces: adhérents actifs peuvent publier" ON petites_annonces;
DROP POLICY IF EXISTS "annonces: modifier la sienne" ON petites_annonces;
DROP POLICY IF EXISTS annonces_select ON petites_annonces;
DROP POLICY IF EXISTS annonces_admin_write ON petites_annonces;

CREATE POLICY annonces_select ON petites_annonces FOR SELECT TO authenticated
  USING (is_admin()
         OR (statut = 'publiee' AND is_membre_actif())
         OR (membre_id IS NOT NULL AND membre_id = mon_membre_id()));
CREATE POLICY annonces_admin_write ON petites_annonces FOR ALL TO authenticated
  USING (is_admin()) WITH CHECK (is_admin());

-- ── 3. Tables annexes ────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS annonces_pieces (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  annonce_id  uuid NOT NULL REFERENCES petites_annonces(id) ON DELETE CASCADE,
  type        text NOT NULL CHECK (type IN ('image','pdf')),
  nom         text NOT NULL,
  chemin      text NOT NULL,
  mime        text NOT NULL,
  taille      integer NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS ix_annonces_pieces ON annonces_pieces (annonce_id);

CREATE TABLE IF NOT EXISTS annonces_reponses (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  annonce_id     uuid NOT NULL REFERENCES petites_annonces(id) ON DELETE CASCADE,
  de_membre_id   uuid REFERENCES membres(id) ON DELETE SET NULL,
  created_at     timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS ix_annonces_reponses ON annonces_reponses (annonce_id);

CREATE TABLE IF NOT EXISTS annonces_signalements (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  annonce_id   uuid NOT NULL REFERENCES petites_annonces(id) ON DELETE CASCADE,
  par_membre_id uuid REFERENCES membres(id) ON DELETE SET NULL,
  motif        text,
  created_at   timestamptz NOT NULL DEFAULT now(),
  UNIQUE (annonce_id, par_membre_id)
);

CREATE TABLE IF NOT EXISTS annonces_alertes (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  membre_id     uuid NOT NULL REFERENCES membres(id) ON DELETE CASCADE,
  nom           text,
  sens          text CHECK (sens IS NULL OR sens IN ('offre','recherche')),   -- sens des annonces à recevoir ; NULL = les deux
  categories    text[] NOT NULL DEFAULT '{}',
  departements  text[] NOT NULL DEFAULT '{}',
  specialite    text,
  mots_cles     text,
  frequence     text NOT NULL DEFAULT 'immediate' CHECK (frequence IN ('immediate','hebdo')),
  actif         boolean NOT NULL DEFAULT true,
  derniere_envoi timestamptz,
  created_at    timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS ix_annonces_alertes ON annonces_alertes (membre_id);

CREATE TABLE IF NOT EXISTS annonces_alertes_envois (   -- une alerte ne déclenche qu'une fois par annonce
  alerte_id   uuid NOT NULL REFERENCES annonces_alertes(id) ON DELETE CASCADE,
  annonce_id  uuid NOT NULL REFERENCES petites_annonces(id) ON DELETE CASCADE,
  envoye_le   timestamptz,                 -- NULL tant que seulement en file (alerte hebdo)
  PRIMARY KEY (alerte_id, annonce_id)
);

CREATE TABLE IF NOT EXISTS annonces_diffusions (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  canal        text NOT NULL CHECK (canal IN ('facebook','whatsapp')),
  mode         text NOT NULL,                       -- manuel | zapier | meta | page
  statut       text NOT NULL DEFAULT 'a_faire' CHECK (statut IN ('a_faire','envoyee','erreur','manuelle')),
  annonce_ids  uuid[] NOT NULL DEFAULT '{}',
  texte        text,
  url_externe  text,
  erreur       text,
  created_at   timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS annonces_newsletters (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  periode_debut     timestamptz,
  periode_fin       timestamptz NOT NULL,
  nb_annonces       integer NOT NULL DEFAULT 0,
  brevo_campagne_id text,
  statut            text NOT NULL CHECK (statut IN ('envoyee','ignoree','erreur')),
  raison            text,
  created_at        timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS ux_annonces_newsletters_semaine ON annonces_newsletters (((periode_fin AT TIME ZONE 'UTC')::date));

CREATE TABLE IF NOT EXISTS annonces_journal (
  id          bigserial PRIMARY KEY,
  annonce_id  uuid REFERENCES petites_annonces(id) ON DELETE CASCADE,
  acteur      text NOT NULL,          -- systeme | ia | auteur | admin:<user_id>
  action      text NOT NULL,
  detail      jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS ix_annonces_journal ON annonces_journal (annonce_id, created_at);

CREATE TABLE IF NOT EXISTS annonces_courriers (   -- dédoublonnage des e-mails reçus (traités, ignorés ou rejetés)
  message_id   text PRIMARY KEY,
  recu_le      timestamptz NOT NULL DEFAULT now(),
  expediteur   text,
  resultat     text NOT NULL,         -- annonce | ignore | rejete | erreur
  detail       text,
  annonce_ids  uuid[] NOT NULL DEFAULT '{}'
);

CREATE TABLE IF NOT EXISTS annonces_parametres (
  cle     text PRIMARY KEY,
  valeur  jsonb NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now()
);
INSERT INTO annonces_parametres (cle, valeur) VALUES
  ('regions_actives',  '["IDF"]'),
  ('seuil_confiance',  '0.8'),
  ('tout_en_moderation_jusqua', to_jsonb((CURRENT_DATE + 14)::text)),   -- calibrage : deux premières semaines
  ('fourchettes_prix', '{"location_cabinet":[200,8000],"colocation":[100,5000],"remplacement":[100,1500],"materiel_occasion":[1,200000],"collaboration":[0,10000],"recherche_associe":[0,2000000],"secretariat":[0,10000],"assistant_medical":[0,10000],"recherche_infirmier":[0,10000],"autre":[0,2000000]}'),
  ('relance_jours',    '21'),
  ('relance_max',      '3')
ON CONFLICT (cle) DO NOTHING;

-- RLS : tout est fermé par défaut ; les fonctions serveur utilisent la clé de service.
ALTER TABLE annonces_pieces           ENABLE ROW LEVEL SECURITY;
ALTER TABLE annonces_reponses         ENABLE ROW LEVEL SECURITY;
ALTER TABLE annonces_signalements     ENABLE ROW LEVEL SECURITY;
ALTER TABLE annonces_alertes          ENABLE ROW LEVEL SECURITY;
ALTER TABLE annonces_alertes_envois   ENABLE ROW LEVEL SECURITY;
ALTER TABLE annonces_diffusions       ENABLE ROW LEVEL SECURITY;
ALTER TABLE annonces_newsletters      ENABLE ROW LEVEL SECURITY;
ALTER TABLE annonces_journal          ENABLE ROW LEVEL SECURITY;
ALTER TABLE annonces_courriers        ENABLE ROW LEVEL SECURITY;
ALTER TABLE annonces_parametres       ENABLE ROW LEVEL SECURITY;

-- pièces : lisibles par les membres actifs pour les annonces publiées, par l'auteur pour les siennes, par les admins
CREATE POLICY pieces_select ON annonces_pieces FOR SELECT TO authenticated USING (
  is_admin() OR EXISTS (SELECT 1 FROM petites_annonces a WHERE a.id = annonce_id AND (
    (a.statut = 'publiee' AND is_membre_actif()) OR (a.membre_id IS NOT NULL AND a.membre_id = mon_membre_id()))));
-- réponses : l'auteur de l'annonce compte les réponses reçues
CREATE POLICY reponses_select ON annonces_reponses FOR SELECT TO authenticated USING (
  is_admin() OR EXISTS (SELECT 1 FROM petites_annonces a WHERE a.id = annonce_id AND a.membre_id = mon_membre_id()));
-- signalements : un membre actif signale ; seuls les admins lisent
CREATE POLICY signalements_insert ON annonces_signalements FOR INSERT TO authenticated
  WITH CHECK (is_membre_actif() AND par_membre_id = mon_membre_id());
CREATE POLICY signalements_admin ON annonces_signalements FOR SELECT TO authenticated USING (is_admin());
-- alertes : propriétaire
CREATE POLICY alertes_proprio ON annonces_alertes FOR ALL TO authenticated
  USING (is_admin() OR (membre_id = mon_membre_id() AND is_membre_actif()))
  WITH CHECK (is_admin() OR (membre_id = mon_membre_id() AND is_membre_actif()));
-- tables d'exploitation : admins en lecture, paramètres en écriture
CREATE POLICY diffusions_admin  ON annonces_diffusions  FOR SELECT TO authenticated USING (is_admin());
CREATE POLICY newsletters_admin ON annonces_newsletters FOR SELECT TO authenticated USING (is_admin());
CREATE POLICY journal_admin     ON annonces_journal     FOR SELECT TO authenticated USING (is_admin());
CREATE POLICY courriers_admin   ON annonces_courriers   FOR SELECT TO authenticated USING (is_admin());
CREATE POLICY parametres_admin  ON annonces_parametres  FOR ALL TO authenticated USING (is_admin()) WITH CHECK (is_admin());

-- ── 4. Aperçu public (non connecté) : jamais la table elle-même ─────────────
CREATE OR REPLACE VIEW annonces_apercu AS
  SELECT id, sens, categorie, titre, departement, publiee_le::date AS date_publication
  FROM petites_annonces
  WHERE statut = 'publiee' AND titre IS NOT NULL;
ALTER VIEW annonces_apercu OWNER TO postgres;
REVOKE ALL ON annonces_apercu FROM PUBLIC;
GRANT SELECT ON annonces_apercu TO anon, authenticated;

-- ── 5. Actions de l'auteur (RPC) ─────────────────────────────────────────────
CREATE OR REPLACE FUNCTION annonce_action(p_id uuid, p_action text)
RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE a petites_annonces%ROWTYPE;
BEGIN
  IF NOT is_membre_actif() THEN RAISE EXCEPTION 'Réservé aux adhérents actifs'; END IF;
  SELECT * INTO a FROM petites_annonces WHERE id = p_id AND membre_id = mon_membre_id();
  IF NOT FOUND THEN RAISE EXCEPTION 'Annonce introuvable'; END IF;

  IF p_action = 'suspendre' THEN
    IF a.statut <> 'publiee' THEN RAISE EXCEPTION 'Action impossible dans cet état'; END IF;
    UPDATE petites_annonces SET statut = 'suspendue', suspendue_par = 'auteur' WHERE id = p_id;
  ELSIF p_action = 'reactiver' THEN
    IF a.statut <> 'suspendue' OR a.suspendue_par = 'moderation' THEN RAISE EXCEPTION 'Réactivation impossible'; END IF;
    UPDATE petites_annonces SET statut = 'publiee', suspendue_par = NULL, nb_relances = 0, derniere_relance_le = now() WHERE id = p_id;
  ELSIF p_action = 'pourvue' THEN
    IF a.statut NOT IN ('publiee','suspendue') THEN RAISE EXCEPTION 'Action impossible dans cet état'; END IF;
    UPDATE petites_annonces SET statut = 'pourvue' WHERE id = p_id;
  ELSIF p_action = 'prolonger' THEN
    IF a.statut <> 'publiee' THEN RAISE EXCEPTION 'Action impossible dans cet état'; END IF;
    UPDATE petites_annonces SET nb_relances = 0, derniere_relance_le = now() WHERE id = p_id;
  ELSIF p_action = 'retirer' THEN
    UPDATE petites_annonces SET statut = 'retiree' WHERE id = p_id;
  ELSE
    RAISE EXCEPTION 'Action inconnue';
  END IF;
  INSERT INTO annonces_journal (annonce_id, acteur, action) VALUES (p_id, 'auteur', p_action);
  RETURN p_action;
END $$;
REVOKE ALL ON FUNCTION annonce_action(uuid, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION annonce_action(uuid, text) TO authenticated;

-- Champs structurés modifiables par l'auteur (les textes titre/résumé passent par la fonction serveur annonces-modifier)
CREATE OR REPLACE FUNCTION annonce_modifier_champs(p_id uuid, p jsonb)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE a petites_annonces%ROWTYPE;
BEGIN
  IF NOT is_membre_actif() THEN RAISE EXCEPTION 'Réservé aux adhérents actifs'; END IF;
  SELECT * INTO a FROM petites_annonces WHERE id = p_id AND membre_id = mon_membre_id();
  IF NOT FOUND THEN RAISE EXCEPTION 'Annonce introuvable'; END IF;
  IF a.statut IN ('refusee','retiree') THEN RAISE EXCEPTION 'Annonce non modifiable'; END IF;
  UPDATE petites_annonces SET
    ville             = CASE WHEN p ? 'ville' THEN left(NULLIF(p->>'ville',''), 120) ELSE ville END,
    code_postal       = CASE WHEN p ? 'code_postal' AND (p->>'code_postal') ~ '^\d{5}$' THEN p->>'code_postal'
                             WHEN p ? 'code_postal' AND COALESCE(p->>'code_postal','') = '' THEN NULL ELSE code_postal END,
    departement       = CASE WHEN p ? 'code_postal' THEN NULL ELSE departement END,   -- recalculé par le trigger
    specialite        = CASE WHEN p ? 'specialite' THEN left(NULLIF(p->>'specialite',''), 120) ELSE specialite END,
    date_debut        = CASE WHEN p ? 'date_debut' THEN NULLIF(p->>'date_debut','')::date ELSE date_debut END,
    date_fin          = CASE WHEN p ? 'date_fin' THEN NULLIF(p->>'date_fin','')::date ELSE date_fin END,
    prix              = CASE WHEN p ? 'prix' THEN NULLIF(p->>'prix','')::numeric ELSE prix END,
    prix_unite        = CASE WHEN p ? 'prix_unite' THEN left(NULLIF(p->>'prix_unite',''), 30) ELSE prix_unite END,
    telephone_affiche = CASE WHEN p ? 'telephone_affiche' THEN left(NULLIF(p->>'telephone_affiche',''), 30) ELSE telephone_affiche END,
    diffusion_facebook = CASE WHEN p ? 'diffusion_facebook' THEN (p->>'diffusion_facebook')::boolean ELSE diffusion_facebook END,
    diffusion_whatsapp = CASE WHEN p ? 'diffusion_whatsapp' THEN (p->>'diffusion_whatsapp')::boolean ELSE diffusion_whatsapp END
  WHERE id = p_id;
  INSERT INTO annonces_journal (annonce_id, acteur, action) VALUES (p_id, 'auteur', 'modifier_champs');
END $$;
REVOKE ALL ON FUNCTION annonce_modifier_champs(uuid, jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION annonce_modifier_champs(uuid, jsonb) TO authenticated;

-- Compteur de vues (membres actifs, annonces publiées, hors auteur)
CREATE OR REPLACE FUNCTION annonce_compter_vue(p_id uuid)
RETURNS void LANGUAGE sql SECURITY DEFINER SET search_path = public AS $$
  UPDATE petites_annonces SET nb_vues = nb_vues + 1
  WHERE id = p_id AND statut = 'publiee' AND is_membre_actif() AND membre_id IS DISTINCT FROM mon_membre_id();
$$;
REVOKE ALL ON FUNCTION annonce_compter_vue(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION annonce_compter_vue(uuid) TO authenticated;

-- Marquer / démarquer « bidon » (admin) : retrait immédiat de la publication
CREATE OR REPLACE FUNCTION annonce_marquer_bidon(p_id uuid, p_bidon boolean, p_motif text DEFAULT NULL)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF NOT is_admin() THEN RAISE EXCEPTION 'Réservé aux administrateurs'; END IF;
  UPDATE petites_annonces
     SET bidon = p_bidon,
         statut = CASE WHEN p_bidon AND statut = 'publiee' THEN 'suspendue' ELSE statut END,
         suspendue_par = CASE WHEN p_bidon AND statut = 'publiee' THEN 'moderation' ELSE suspendue_par END,
         raison_refus = CASE WHEN p_bidon THEN COALESCE(p_motif, raison_refus) ELSE raison_refus END
   WHERE id = p_id;
  INSERT INTO annonces_journal (annonce_id, acteur, action, detail)
  VALUES (p_id, 'admin:' || auth.uid()::text, CASE WHEN p_bidon THEN 'marquer_bidon' ELSE 'demarquer_bidon' END, jsonb_build_object('motif', p_motif));
END $$;
REVOKE ALL ON FUNCTION annonce_marquer_bidon(uuid, boolean, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION annonce_marquer_bidon(uuid, boolean, text) TO authenticated;

-- ── 6. Fonctions réservées aux fonctions serveur (service_role) ─────────────
-- Alertes correspondant à une annonce publiée (auteur exclu). Une alerte ne correspond qu'une fois par annonce.
CREATE OR REPLACE FUNCTION annonces_alertes_correspondantes(p_annonce uuid)
RETURNS TABLE (alerte_id uuid, membre_id uuid, email text, prenom text, frequence text)
LANGUAGE sql SECURITY DEFINER SET search_path = public AS $$
  SELECT al.id, m.id, m.email, m.prenom, al.frequence
  FROM petites_annonces a
  JOIN annonces_alertes al ON al.actif
  JOIN membres m ON m.id = al.membre_id AND m.statut = 'actif'
  WHERE a.id = p_annonce AND a.statut = 'publiee'
    AND m.id IS DISTINCT FROM a.membre_id
    AND (al.sens IS NULL OR al.sens = a.sens)
    AND (cardinality(al.categories) = 0 OR a.categorie = ANY (al.categories))
    AND (cardinality(al.departements) = 0 OR a.departement = ANY (al.departements))
    AND (al.specialite IS NULL OR al.specialite = '' OR a.specialite ILIKE '%' || al.specialite || '%')
    AND (al.mots_cles IS NULL OR al.mots_cles = '' OR NOT EXISTS (
          SELECT 1 FROM regexp_split_to_table(lower(al.mots_cles), '[,;\s]+') w
          WHERE w <> '' AND position(w IN lower(coalesce(a.titre,'') || ' ' || coalesce(a.resume,''))) = 0))
    AND NOT EXISTS (SELECT 1 FROM annonces_alertes_envois e WHERE e.alerte_id = al.id AND e.annonce_id = a.id);
$$;
REVOKE ALL ON FUNCTION annonces_alertes_correspondantes(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION annonces_alertes_correspondantes(uuid) TO service_role;

-- Doublons : annonces similaires sur 60 jours (seuil 0,8 sur titre + résumé), hors annonce elle-même
CREATE OR REPLACE FUNCTION annonces_doublons(p_titre text, p_resume text, p_exclure uuid DEFAULT NULL)
RETURNS TABLE (id uuid, similarite real)
LANGUAGE sql SECURITY DEFINER SET search_path = public AS $$
  SELECT a.id, similarity(coalesce(a.titre,'') || ' ' || coalesce(a.resume,''), coalesce(p_titre,'') || ' ' || coalesce(p_resume,'')) AS s
  FROM petites_annonces a
  WHERE a.id IS DISTINCT FROM p_exclure
    AND a.statut IN ('publiee','en_moderation','pourvue','suspendue')
    AND a.created_at > now() - interval '60 days'
    AND similarity(coalesce(a.titre,'') || ' ' || coalesce(a.resume,''), coalesce(p_titre,'') || ' ' || coalesce(p_resume,'')) > 0.8
  ORDER BY s DESC LIMIT 3;
$$;
REVOKE ALL ON FUNCTION annonces_doublons(text, text, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION annonces_doublons(text, text, uuid) TO service_role;

-- ── 7. Stockage des pièces jointes (bucket privé) ───────────────────────────
-- Chemin : {annonce_id}/{fichier}. Lecture par URL signée : membres actifs pour les annonces publiées, auteur, admins.
-- Écriture : fonctions serveur uniquement (clé de service, qui contourne la RLS).
INSERT INTO storage.buckets (id, name, public, file_size_limit)
VALUES ('annonces', 'annonces', false, 5242880)
ON CONFLICT (id) DO UPDATE SET public = false, file_size_limit = 5242880;

DROP POLICY IF EXISTS "annonces: lecture pieces" ON storage.objects;
CREATE POLICY "annonces: lecture pieces" ON storage.objects FOR SELECT TO authenticated USING (
  bucket_id = 'annonces' AND (
    public.is_admin() OR EXISTS (
      SELECT 1 FROM public.petites_annonces a
      WHERE a.id::text = (storage.foldername(name))[1]
        AND ((a.statut = 'publiee' AND public.is_membre_actif())
             OR (a.membre_id IS NOT NULL AND a.membre_id = public.mon_membre_id())))));

-- ── 8. Conservation (intégration à purge_retention, migration 052) ──────────
CREATE OR REPLACE FUNCTION annonces_purger()
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE a int; b int; c int;
BEGIN
  -- e-mail d'origine effacé 30 jours après traitement
  UPDATE petites_annonces SET texte_origine = NULL
   WHERE texte_origine IS NOT NULL AND created_at < now() - interval '30 days';
  GET DIAGNOSTICS a = ROW_COUNT;
  -- annonces closes depuis plus de 2 ans
  DELETE FROM petites_annonces
   WHERE statut IN ('pourvue','retiree','refusee','expiree','suspendue')
     AND updated_at < now() - interval '2 years';
  GET DIAGNOSTICS b = ROW_COUNT;
  DELETE FROM annonces_courriers WHERE recu_le < now() - interval '90 days';
  GET DIAGNOSTICS c = ROW_COUNT;
  RETURN jsonb_build_object('annonces_texte_origine', a, 'annonces_supprimees', b, 'annonces_courriers', c);
END $$;
REVOKE ALL ON FUNCTION annonces_purger() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION annonces_purger() TO service_role;

SELECT pg_notify('pgrst', 'reload schema');
