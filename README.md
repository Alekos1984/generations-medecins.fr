# Générations Médecins — notes techniques du dépôt

Faits **vérifiés dans le code** (décembre 2026). À lire avant toute spécification ou développement, pour ne pas reposer des
questions déjà tranchées. En cas de doute, le code fait foi : corriger ce fichier plutôt que le contredire.

## Contexte et précisions de l'équipe

- Les consignes du bureau sont **dictées à la voix** (Wispr) : des mots peuvent être déformés (ex. « session » pour « cession »). Reformuler et confirmer en cas de doute plutôt que deviner.
- Domaine : `generations-medecins.fr` (« générations » et « médecins » avec un s).
- La liste Brevo (`NEWSLETTER_LIST_ID`) est la liste des **membres**.
- Les anciens adhérents de Jeunes Médecins (fichier repris) n'ont pas encore de compte sur la plateforme : reprise prévue, voir `docs/specs-petites-annonces.md` §18. Ne jamais commiter ce fichier.
- Cession de patientèle : exclue des petites annonces.

## Stack

| Couche | Réalité |
|---|---|
| Front | HTML/JS statique dans `mockup/` (c'est le site de production : `netlify.toml` → `publish = "mockup"`). Pas de framework. Un `hugo.toml` et `content/` existent mais ne sont pas publiés. |
| Hébergement | Netlify. Fonctions serverless dans `netlify/functions/` (bundler esbuild). **Pas de `package.json`** : aucune dépendance npm à ce jour, les fonctions n'utilisent que `fetch`. |
| Base + auth + stockage | Supabase (projet `faegpfkhlkkwmtaichin`). Migrations numérotées dans `supabase/migrations/` (dernière : `065`). |
| E-mail sortant | **Brevo** : transactionnel `POST /v3/smtp/email` (cf. `_consultation-mail.js`) et campagnes `/v3/emailCampaigns` (cf. `send-newsletter.js`). Variables : `BREVO_API_KEY`, `SENDER_EMAIL`, `SENDER_NAME`, `NEWSLETTER_LIST_ID`. |
| E-mail entrant | **Rien n'existe.** Les variables `GMAIL_*` figurent dans `.env.example` mais aucun code ne les utilise. |
| LLM | **OpenAI uniquement** aujourd'hui (`gpt-4o-mini`, `gpt-4o`) : newsletter auto, veille, reformulation. Aucune clé ni code Anthropic dans le dépôt. |
| Domaine | `generations-medecins.fr` (avec « s ») dans `hugo.toml`, `.env.example` et partout dans le code. |

## Membres, comptes, vérification RPPS (déjà en place — ne pas redemander)

- Un adhérent = une ligne `membres`, liée à `auth.users`. `membres.email` est **unique**, en minuscules (forcé par `handle_new_user()`, migrations 053 et 060).
- Statut : `en_attente` → `actif` | `suspendu`. À l'inscription le compte est `en_attente` ; un **admin valide** pour le passer `actif`.
  Tous les droits « adhérent » passent par `is_membre_actif()` (= `statut = 'actif'`), jamais par la simple existence du compte.
- Vérification RPPS : le numéro (11 chiffres) est saisi à l'inscription ; `netlify/functions/verifier-rpps.js` (déclenché par un admin) le confronte à la table
  `rpps_medecins` (import annuaire santé, migration 036) et pose `rpps_verifie`, `rpps_match_*`. Repli par nom + prénom + code postal.
- Numéro d'adhérent `GM<RÉGION>NNNNNN` (migration 042) ; `region_abbrev_from_code_postal(cp)` renvoie le sigle région (`IDF`, `AURA`, …) : **à réutiliser** pour toute logique par région.
- Fonctions SQL utilitaires : `is_admin()`, `is_membre_actif()`, `mon_membre_id()`. Table `admins` (colonne `role`, valeur `super_admin` pour les droits étendus).
- Consentements : `cgu_version`, `cgu_acceptees_le`, `newsletter_consent`, `newsletter_consent_le` (migration 049).

## Conventions Netlify / sécurité

- Fonctions planifiées : déclarées dans `netlify.toml` (`[functions."nom"] schedule = "…"`, **en UTC**). Une fonction planifiée est limitée à 30 s :
  elle ne fait que déclencher une **fonction `-background`** (15 min) avec l'en-tête `x-cron-key` (`CRON_SECRET`). Modèle : `newsletter-cron.js` → `generer-newsletter-background.js`.
- `netlify/functions/_security.js` : `isSchedulerCall`, `cronSlot` (un seul passage par fenêtre), `rateLimit` (empreinte salée de l'IP, table `rate_limits`), `bearer`. **À utiliser pour toute nouvelle fonction.**
- Les fonctions appellent Supabase en REST avec la clé `SUPABASE_SERVICE_ROLE_KEY` (jamais exposée au navigateur) ; le navigateur utilise la clé anon + RLS.
- RLS activée sur toutes les tables ; revue à chaque migration (`026`, `046`–`048`, `060`, `065` pour le durcissement). Pas de table sans policy.
- En-têtes dans `netlify.toml`, dont une **CSP stricte** : tout nouvel hôte appelé depuis le navigateur doit être ajouté à `connect-src`.
- Secrets : jamais dans le dépôt (gitleaks + CodeQL en CI, `.github/workflows/security.yml`).

## Admin

`mockup/admin.html` : barre latérale `sidebar-link` → `showSection('nom')` → `<div id="section-nom" class="section-panel">`. Entrées réservées aux super-admins : classe `super-admin-only`.
Sections existantes : membres, en attente, RPPS, plaidoyer, bureau, consultations, articles, décrypteurs, newsletter, communiqué, mass-mailing, doctrine, grève, écosystème, observatoire.

## Newsletter existante

Bimensuelle (1er et 15, 6 h UTC) : sélection + rédaction par OpenAI → table `newsletters_auto` (`pending`) → relecture admin → envoi Brevo. Elle est **indépendante** de celle des petites annonces.

## RGPD / conservation

- `purge_retention()` (migration 052) appelée chaque lundi par `.github/workflows/retention.yml` ; rappel de conservation via `conservation-cron.js`.
- `mes-donnees.js` exporte les données d'un membre (y compris `petites_annonces`) : toute nouvelle table contenant des données personnelles doit y être ajoutée.
- `mockup/politique-confidentialite.html` liste les sous-traitants (OpenAI n'y figure que pour SOS Juridique et l'éditeur de courriers) ; `mockup/cgu.html` mentionne les petites annonces « à venir ».

## Tests

`node --test tests/annonces.test.js tests/annonces-fonctions.test.js tests/reprise.test.js` (aucune dépendance ; les appels réseau sont simulés par `tests/_faux-supabase.js`).
Les migrations se vérifient sur un PostgreSQL local avec des stubs `auth`/`storage` (voir l'historique de la session de décembre 2026).

## Petites annonces — état actuel

Fonction **codée** (migrations 066-067, fonctions `annonces-*`, pages `annonces`/`annonce`/`mes-annonces`, onglet admin « Annonces ») ; mise en service
conditionnée à la configuration listée dans `docs/specs-petites-annonces.md` §19. Textes des e-mails : `docs/textes-annonces.md`.
Reprise des anciens adhérents : `reprise-*`, `activer-compte`, `activer.html`, migration 067.
