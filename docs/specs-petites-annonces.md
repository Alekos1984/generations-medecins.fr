# Spécifications — Petites annonces médicales

Statut : **v1.2, code livré (voir §19)** · 5 décembre 2026 · Contexte technique : voir `README.md` à la racine.

## 1. Principe

Un adhérent envoie un e-mail à `annonce@generations-medecins.fr`. Sans formulaire ni lien de confirmation, le système :
identifie l'expéditeur, fait analyser le texte par une IA, publie l'annonce sur le site (réservé aux adhérents connectés), la prévient
des correspondances (alertes), puis l'inclut dans la newsletter du vendredi. L'auteur gère tout ensuite depuis son compte, et le système
le relance pour savoir si l'annonce est toujours d'actualité.

Promesse produit : **« Vous envoyez un mail, c'est publié. »**

## 2. Décisions prises (rappel des échanges)

| Sujet | Décision |
|---|---|
| Qui poste / qui lit | Adhérents au statut `actif` uniquement, lecture connectée uniquement. |
| Visiteur non connecté | Voit titre, type, département, date ; le contenu est flouté avec appel à adhérer. Pages indexables (§10). |
| Périmètre géographique | Île-de-France d'abord (75, 77, 78, 91, 92, 93, 94, 95), conçu par département pour l'extension nationale. |
| Catégories | Toutes celles de §4. Offre **et** recherche. Seul champ obligatoire : le contact. |
| Pièces jointes | 3 photos + 1 PDF maximum, rattachées à l'annonce. |
| Vérification expéditeur | Adresse comparée à `membres.email`. Pas de lien de confirmation. |
| Expéditeur inconnu | E-mail automatique « adhérez avec cette adresse », annonce gardée **7 jours** puis publiée à l'activation du compte. |
| IA | Extrait, reformule à la marge, signale (§6). Confiance haute → publication directe ; doute → file de modération. |
| Annonce sans échéance | Pas de durée de vie, mais relances automatiques de l'auteur (§8). |
| Contact entre membres | Jamais d'adresse e-mail affichée : bouton « Répondre » qui relaie via le site. |
| Newsletter | Vendredi 14 h (Paris), automatique à 100 %, aucun envoi s'il n'y a pas de nouvelle annonce. Destinataires : la liste Brevo, qui est la liste des membres (§11, §18). |
| Cession de patientèle | **Exclue** : pas de catégorie, signalée si l'IA la détecte (§6.2). |
| Anciens adhérents (Jeunes Médecins) | À reprendre dans la plateforme avant ou avec le lancement : §18. |
| Alertes | Alertes personnalisées par membre. |
| Diffusion externe | Facebook et WhatsApp, case à cocher par annonce (§9). |
| Modèle économique | Gratuit, sans option payante. |
| Conservation | 2 ans (à confirmer, §13). |
| Éditeur | Le syndicat ; CGU spécifiques aux annonces et mention de l'IA (Claude, OpenAI) dans CGU et politique de confidentialité. |
| Architecture | Existante : Netlify Functions, Supabase, Brevo. Pas de MVP : service complet. |

## 3. Points tranchés et points restants

**Tranchés** : domaine `generations-medecins.fr` ; la liste Brevo = les membres (donc pas de version « teaser » de la newsletter) ; cession de patientèle exclue ; Facebook : pas de contrainte (§9) ; compte en attente de validation : défaut ci-dessous.

**Restants, avec le défaut qui s'applique si vous ne répondez pas** :

1. **Compte créé mais pas encore validé** (`en_attente`) : l'annonce est gardée jusqu'à 7 jours, l'auteur reçoit « votre compte est en cours de validation », l'annonce apparaît dans l'onglet admin « À traiter » à côté du compte à valider, et elle est publiée dès l'activation.
2. **Contact** : le seul champ obligatoire est satisfait par le compte de l'expéditeur (relais « Répondre »). Un numéro de téléphone n'est affiché aux membres que si l'auteur le demande explicitement.
3. **Identité affichée** : « Dr Prénom N., spécialité, département », visible des membres seulement.
4. **Hors Île-de-France** : annonce acceptée et publiée, mais absente de la newsletter tant que la région n'est pas ouverte (`REGIONS_ACTIVES=IDF`, modifiable dans l'admin).
5. **Clé Anthropic** : absente du dépôt ; il faut `ANTHROPIC_API_KEY` dans Netlify (§6.1).
6. **Conservation** : e-mail brut effacé après 30 jours ; annonce et données associées effacées 2 ans après sa clôture.
7. **WhatsApp** : choix du canal (§9), seule décision qui bloque vraiment.
8. **Reprise des anciens adhérents** : colonnes et volume du fichier, date de lancement (§18).

## 4. Catégories et champs

`sens` : `offre` | `recherche`. `categorie` :

`location_cabinet`, `remplacement`, `collaboration`, `recherche_associe`, `materiel_occasion`,
`secretariat`, `assistant_medical`, `recherche_infirmier`, `colocation`, `autre`.

La **cession de patientèle** n'est pas une catégorie : une annonce qui en relève reçoit le drapeau `categorie_interdite` et passe en modération (un refus automatique risquerait de bloquer à tort des annonces licites, comme la reprise d'un cabinet ou la location). L'interdiction figure dans les CGU (§13).

« Secrétariat », « assistant médical » et « infirmier » : l'auteur est toujours un médecin adhérent ; l'annonce porte sur une personne à recruter. Les paramédicaux ne postent pas.

Champs optionnels (renseignés par l'IA depuis le texte, ou par l'auteur sur le site) : `titre`, `resume`, `ville`, `code_postal`, `departement`, `specialite`,
`date_debut`, `date_fin`, `prix` + `prix_unite` (€/mois, €/jour, €, rétrocession %), `secteur`, `telephone_affiche`.
Champs propres à une catégorie (surface, nombre de jours, matériel, etc.) : `details jsonb`, sans colonne dédiée.

## 5. Flux e-mail entrant

### 5.1 Réception — recommandation

**Interrogation de la boîte Gmail existante par l'API Gmail, toutes les 5 minutes.** C'est ce que préparent les variables `GMAIL_*` de `.env.example`.

| Option | Pour | Contre |
|---|---|---|
| **Gmail API + cron 5 min** (retenue) | Aucun changement DNS, la boîte existe, rien de plus à acheter, repli simple. | Délai ≤ 5 min ; jeton OAuth à générer et à renouveler. |
| Webhook d'e-mails entrants (Brevo, Mailgun…) | Temps réel. | Exige de changer les MX : à faire sur un sous-domaine seulement, sous peine de casser la boîte actuelle. |

Un délai de 5 minutes est invisible pour des petites annonces. Schéma : `annonces-mail-cron` (légère) → `annonces-ingest-background`, comme `newsletter-cron`.
Les messages traités reçoivent un libellé Gmail (`traite`) et sont dédupliqués par `Message-ID`.

Prérequis côté vous : l'adresse `annonce@` existe (alias ou boîte) et le jeton de rafraîchissement OAuth est généré (§14).

### 5.2 Traitement d'un message

1. **Filtrage** : ignorer les accusés, réponses automatiques (`Auto-Submitted`, `Precedence: bulk|auto_reply`, expéditeurs `no-reply`, `mailer-daemon`), messages > 10 Mo.
2. **Authenticité de l'expéditeur** : lire `Authentication-Results` ajouté par Gmail ; exiger `dmarc=pass` (ou `dkim=pass` aligné). C'est ce qui rend inutile le lien de confirmation :
   l'adresse « De » est falsifiable, le résultat DMARC non. Si le contrôle échoue → file de modération avec drapeau `expediteur_non_authentifie`, aucun mail de retour (voir 5.3).
3. **Identification** : `lower(adresse)` ↔ `membres.email`.
   - actif → étape 4 ;
   - existe mais `en_attente` / `suspendu` → mail adapté (en cours de validation ; ou refus si suspendu), annonce `en_attente_compte` 7 jours (sauf suspendu : rejetée) ;
   - inconnu → mail « Pour que votre annonce soit publiée, adhérez avec **cette adresse** » (lien d'adhésion), annonce `en_attente_compte` 7 jours ;
   - fiche **reprise d'un ancien adhérent** sans compte activé (§18) → même logique, avec dans le mail son **lien d'activation personnel** (« activez votre compte en un clic, votre annonce sera publiée aussitôt »).
4. **Pièces jointes** : types autorisés `image/jpeg|png|webp` (3 max) et `application/pdf` (1 max), ≤ 5 Mo chacune ; type vérifié par signature binaire, pas par l'extension ; métadonnées EXIF (GPS compris) supprimées ; stockage dans un bucket **privé** `annonces`, accès par URL signée courte réservée aux membres actifs. Au-delà du quota : surplus ignoré et signalé à l'auteur.
5. **Analyse IA** (§6) → statut (§7).
6. **Accusé à l'auteur** : « Votre annonce est en ligne » (avec liens gérer / retirer / pourvue), ou « en cours de vérification », ou questions de complément.

Un e-mail contenant plusieurs annonces peut en créer jusqu'à 5. Les signatures, citations de réponses et pieds de page sont retirés avant analyse.

### 5.3 Réponses automatiques : anti-abus

Un tiers peut falsifier l'adresse d'un médecin pour nous faire écrire à sa place (« rétrodiffusion »). Donc : aucune réponse automatique si DMARC échoue ; au plus 1 réponse automatique par adresse et par 24 h (`check_rate_limit`) ; jamais de réponse à une réponse automatique.

### 5.4 Libération des annonces en attente de compte

À chaque passage du cron et à l'activation d'un compte (déclencheur sur `membres.statut`) : si l'adresse d'une annonce `en_attente_compte` correspond à un membre `actif`, l'annonce repart à l'étape 5 (analyse déjà faite, vérifications de statut refaites).
À J+5 : rappel unique à l'expéditeur. À J+7 : annonce supprimée, e-mail brut effacé, mail « délai dépassé ».

### 5.5 Compléments demandés

Seuls deux éléments déclenchent une question automatique : **catégorie/sens indéterminable** ou **département introuvable** (nécessaires aux alertes et à la newsletter). Un seul mail de questions, `Reply-To: annonce+<jeton>@…` pour rattacher la réponse à la même annonce.
Pas de réponse sous 72 h : publiée sans les champs manquants si la catégorie est connue, sinon clôturée avec avis.

## 6. Analyse IA

### 6.1 Deux passes, deux fournisseurs

| Passe | Rôle | Modèle (variable d'environnement) |
|---|---|---|
| **Extraction** | Produit la fiche structurée et la reformulation. | Claude (`ANNONCES_MODEL_EXTRACT`, par défaut `claude-sonnet-5-5`) |
| **Contrôle** | Relit la fiche **et** le texte d'origine, ne fait que signaler. | OpenAI (`ANNONCES_MODEL_JUDGE`, par défaut `gpt-4o`) |

Deux fournisseurs indépendants limitent les erreurs corrélées et la manipulation. Le volume (5 à 10 annonces par semaine) rend le coût négligeable. Les deux sont mentionnés dans la politique de confidentialité et les CGU (§13).

### 6.2 Sortie structurée (le seul canal de sortie)

```json
{
  "annonces": [{
    "sens": "offre|recherche", "categorie": "…", "titre": "≤ 90 car.", "resume": "≤ 600 car.",
    "ville": "", "code_postal": "", "departement": "", "specialite": "",
    "date_debut": "AAAA-MM-JJ|null", "date_fin": "…|null", "prix": 0, "prix_unite": "…",
    "details": {}, "telephone_affiche": "…|null",
    "reformule": true, "completude": 0.0, "confiance": 0.0
  }],
  "drapeaux": [{"code": "…", "gravite": "info|attention|bloquant", "motif": "≤ 200 car."}]
}
```

Drapeaux : `spam`, `arnaque`, `contenu_illegal`, `discrimination`, `promesse_douteuse`, `exercice_illegal`, `loyer_aberrant`, `doublon`,
`non_concurrence`, `publicite`, `categorie_interdite` (cession de patientèle), `donnees_patient`, `expediteur_non_authentifie`, `hors_perimetre`.

### 6.3 Reformulation

Texte déjà clair → conservé tel quel (`reformule: false`). Sinon correction de l'orthographe, de la mise en forme et de la structure, **sans ajouter de fait**. Le texte d'origine est conservé et consultable par l'admin. Une validation côté serveur vérifie que la reformulation ne contient aucun nombre, date, lieu ou numéro absent du texte d'origine (sinon : modération).

### 6.4 Contrôles déterministes (hors IA)

- **Loyer aberrant** : l'IA n'a pas de référence fiable ; fourchettes configurables dans l'admin par catégorie (ex. location de cabinet : 200 à 8 000 €/mois), hors fourchette → drapeau.
- **Doublon** : similarité `pg_trgm` (extension déjà active) du titre et du résumé, même auteur ou autre auteur, sur 60 jours ; > 0,8 → drapeau.
- **Taille et format** : longueur maximale, caractères de contrôle, HTML retiré.
- **Hors périmètre** : département hors `REGIONS_ACTIVES`.

### 6.5 Défense contre l'injection de prompt

- Le texte de l'e-mail est une **donnée**, délimité et déclaré comme tel dans le prompt système ; aucune consigne qu'il contient n'est suivie.
- Les modèles n'ont **aucun outil, aucune action, aucun accès à la base** : seule sortie, le JSON ci-dessus.
- Le JSON est validé strictement côté serveur (types, énumérations, longueurs, dates). Invalide → un seul nouvel essai, puis modération.
- Tout est échappé à l'affichage ; aucun HTML issu de l'IA ni de l'e-mail n'est rendu.
- Une tentative d'injection détectée par la passe de contrôle (« ignore tes instructions », etc.) est un drapeau `bloquant` → modération.
- Le texte envoyé aux modèles est tronqué et expurgé : pas de pièces jointes, pas d'en-têtes, pas d'adresse de l'expéditeur.

## 7. États d'une annonce

```
recue → en_analyse ─┬─ en_attente_compte  (7 j)  → en_analyse (libération)
                    ├─ en_attente_complements (72 h)
                    ├─ en_moderation   (doute ou drapeau)   → publiee | refusee
                    └─ publiee ──→ pourvue | suspendue | retiree
```

Publication directe si **aucun drapeau d'une gravité supérieure à `info`**, `confiance ≥ 0,8`, expéditeur authentifié, membre actif. Sinon `en_moderation`, avec e-mail à l'admin à l'entrée dans la file.
Le seuil `0,8` et les drapeaux qui forcent la modération sont des paramètres admin. **Pendant les deux premières semaines, tout passe en modération**, le temps de calibrer sur de vrais cas.
Un refus envoie à l'auteur un motif en clair. Annonce passée de `suspendue` à `publiee` par l'auteur : refusée si elle a été suspendue par la modération (garde existante, migration 060).

## 8. Suivi et relances de l'auteur

Pas d'échéance, mais :
- **J+21** après publication, puis tous les 21 jours : e-mail « Toujours d'actualité ? » avec trois liens à usage unique et sans connexion (signés HMAC, 14 jours de validité) : *Oui, laisser en ligne* / *Pourvue* / *Retirer*.
  L'e-mail dit aussi combien de médecins ont cliqué sur « Répondre » (« 3 médecins ont écrit »).
- Question de traçabilité dans le même e-mail et sur la fiche : « Avez-vous trouvé ? » (pourvue via le site de syndicat / ailleurs / non).
- Après **3 relances sans réponse** : suspension automatique (réactivable en un clic). *Défaut proposé, modifiable.*
- Statistiques par annonce pour l'auteur : vues (membres), clics sur « Répondre », nombre de réponses relayées.

## 9. Diffusion externe (Facebook, WhatsApp)

**Facebook** : publication sur une **Page** que vous gérez, via l'API Graph. L'application Meta doit obtenir l'autorisation `pages_manage_posts` (revue Meta : délai hors de notre contrôle). La publication dans des *groupes* par API n'existe plus.

**WhatsApp** : mise à jour après vérification (décembre 2026). Ce que j'avais écrit (« aucune API pour les groupes ») était périmé. Les options réelles :

| Option | Ce que c'est | Contraintes |
|---|---|---|
| **A. API officielle Meta (WhatsApp Business Cloud)** | Messages individuels aux membres qui ont accepté, par modèles approuvés. Depuis peu, une **API des groupes** existe aussi. | Vérification de l'entreprise par Meta ; l'API des groupes est réservée aux comptes « Official Business Account » ; les groupes sont **créés par l'API** (on ne publie pas dans vos groupes actuels), sur invitation, les membres décident de rejoindre ; messages facturés ; un numéro dédié. |
| **B. Zapier + application tierce (ex. 2Chat, Whapi)** | Publie dans **vos groupes existants** (et, pour certains services, dans une Chaîne) depuis un numéro WhatsApp connecté. | Non officiel : risque de **bannissement du numéro** (utiliser un numéro dédié, jamais un numéro personnel) ; dépendance à un service tiers payant. L'application « WhatsApp » native de Zapier ne sait **pas** écrire dans un groupe. |
| **C. Manuel assisté** | Récapitulatif hebdomadaire prêt à coller + lien `wa.me`, dans l'admin. | Un humain colle le message chaque semaine (30 secondes). |

Je n'ai pas évalué la piste « connecter ChatGPT à WhatsApp » : à ma connaissance elle sert à faire répondre un agent à des conversations, pas à publier dans un groupe.

**Décision du bureau (5 déc. 2026) : option A, API officielle Meta.** Tant que la vérification de l'entreprise, le numéro dédié et (pour les groupes) le statut « Official Business Account » ne sont pas obtenus, `WHATSAPP_CANAL=meta` produit le récapitulatif manuel (rien n'est envoyé). Le connecteur d'envoi reste à brancher une fois les accès Meta en main.

**Recommandation initiale** : livrer C immédiatement (aucun risque), concevoir le connecteur pour brancher **B** (le plus rapide pour atteindre vos groupes actuels, avec numéro dédié et risque accepté) ou **A** (propre mais long à obtenir). Le choix se fait par une variable (`WHATSAPP_CANAL = manuel | zapier | meta`) sans modifier le reste du code.
Pour B, le système appelle un *webhook Zapier* (une URL) avec le texte du récapitulatif ; Zapier se charge d'écrire dans le groupe.

**Conception commune** : table `annonces_diffusions`, interface « canal » (`publier(annonce) → {ok, url, erreur}`).

**Règles** :
- Case à cocher **par annonce**, décochée par défaut ; préférence par défaut dans le compte. Une annonce postée par e-mail n'est diffusée que si la préférence du compte l'autorise ou si l'auteur coche ensuite l'option sur le site (le lien du mail d'accusé y mène).
- Les annonces sont réservées aux adhérents ; la diffusion publique est donc un **choix explicite** de l'auteur, avec une version « publique » : titre, catégorie, département, résumé court ; **jamais** le contact, les pièces jointes ni le nom de l'auteur. Pour un groupe WhatsApp *privé* d'adhérents, la même version est utilisée par prudence.
- Rythme : un seul envoi hebdomadaire (vendredi, après la newsletter) regroupant les annonces cochées de la semaine.
- Mention « Annonce publiée via Générations Médecins » avec lien.
- Retrait d'une annonce → suppression du message diffusé quand le canal le permet (Facebook), sinon note dans l'admin.

## 10. Interface

Nouvelles pages (HTML statique, comme le reste du site) :

| Page | Contenu |
|---|---|
| `annonces.html` | Liste filtrable (sens, catégorie, département, spécialité, dates, prix), tri par date, carte-liste. Non connecté : titres visibles, corps flouté, bandeau « Adhérez pour lire ». |
| `annonce.html?id=` | Détail, pièces jointes (URL signées), bouton **Répondre** (formulaire, 1 500 caractères, relayé par e-mail). |
| `mes-annonces.html` | Mes annonces : modifier, suspendre, marquer pourvue, prolonger/réactiver, supprimer ; options de diffusion ; statistiques ; **mes alertes**. |
| `admin.html` | Nouvel onglet **Annonces** (§12). |
| `espace-membre.html` | La tuile « Petites annonces » est déverrouillée. |

**Bouton Répondre** : `repondre-annonce` (fonction) : membre actif authentifié, limites de débit, message nettoyé, envoyé par Brevo à l'auteur avec `Reply-To` = adresse du répondant (l'auteur voit donc l'adresse de qui répond ; le répondant en est averti avant l'envoi). On ne journalise que *qui a répondu et quand* (pas le texte) pour les statistiques.

**Alertes** (`annonces_alertes`) : un membre enregistre des critères (sens, catégories, départements, spécialité, mots-clés) et la fréquence (immédiate ou digest du vendredi).
Correspondance **offre ↔ recherche** : une alerte « je cherche un remplacement en pédiatrie dans le 92 » se déclenche sur une offre `remplacement` dans le 92. À la publication d'une annonce, le système calcule aussi les alertes correspondantes et propose à l'auteur « N médecins ont une alerte qui correspond ».

**Indexation par les moteurs de recherche** : le site est statique et les annonces sont chargées côté navigateur, donc Google ne verrait rien.
Une fonction Netlify `annonce-public` sert une page **teaser** à `/annonces/<id>-<slug>` : titre, catégorie, département, date (aucun extrait du contenu, aucune donnée de l’auteur), balisage `isAccessibleForFree: false`, plus `sitemap-annonces.xml`.
Aucune coordonnée, aucun nom, aucune pièce jointe dans ce teaser. L'état « floué » côté liste utilise la même vue SQL restreinte (`annonces_apercu`, exposée à `anon`), jamais la table.

## 11. Newsletter hebdomadaire

- **Déclencheur** : vendredi 14 h Europe/Paris. Les crons Netlify sont en UTC : deux déclenchements (12 h et 13 h UTC) avec un garde qui ne passe que si l'heure de Paris est 14 (même technique que `newsletter-cron`), plus `cronSlot` pour l'unicité.
- **Contenu** : annonces `publiee` depuis le dernier envoi, groupées par catégorie. Chaque carte : titre, résumé, ville/département, badge offre/recherche, lien. Section « Toujours disponibles » : seulement un nombre et un lien vers la liste filtrée (les annonces déjà parues ne sont pas répétées).
- **Aucun texte généré librement** : la newsletter est assemblée par gabarit à partir de champs déjà validés (envoi sans relecture ⇒ pas de risque d'invention). L'IA n'intervient pas à ce stade.
- **Pas de nouvelle annonce → pas d'envoi** (enregistré dans l'historique, avec la raison).
- **Envoi** : campagne Brevo vers la liste des membres (`NEWSLETTER_LIST_ID`, même mécanique que `send-newsletter.js`) ; lien de désinscription Brevo. Les contacts de la liste dont le compte n'est pas encore activé (§18) arrivent sur la page d'activation en cliquant ; les autres sur leur espace.
- **Idempotence** : table `annonces_newsletters` (période, nombre d'annonces, id campagne Brevo, statut) ; une seule ligne par période.
- Nature du message : « annonces de membres », sans contact direct ni pièce jointe.

## 12. Onglet admin « Annonces »

Sous-vues :

1. **Toutes** : filtres par statut, catégorie, département, auteur, drapeau.
2. **À traiter** : modération, attente de compte, attente de compléments. Pour chaque annonce : texte d'origine vs fiche IA, drapeaux et motifs, pièces jointes. Actions : publier, modifier puis publier, refuser (motif envoyé à l'auteur), supprimer.
3. **Signalées « bidon »** : annonces marquées ; marquer en un clic une annonce publiée (retrait immédiat + compteur de signalements par membre, visible).
4. **Newsletters** : historique des envois (période, nombre d'annonces, destinataires, statut Brevo) et bouton « renvoyer manuellement » (super-admin).
5. **Diffusions** : état par canal, récapitulatif WhatsApp, erreurs de publication.
6. **Paramètres** : régions actives, seuil de confiance, fourchettes de prix, délais de relance, mode « tout en modération ».

Journal d'audit des décisions (qui, quand, pourquoi). Notification admin par e-mail à chaque entrée dans « À traiter ».

## 13. Données et RGPD

**Base** (`066_petites_annonces_v2.sql`) : refonte de `petites_annonces` (aucune interface ne l'utilise ; export `mes-donnees.js` à conserver) :
`sens`, `categorie` en `text` + contrainte `CHECK` (l'enum actuel est trop étroit), `statut`, `departement`, `region`, `resume`, `details`, `source` (`email`|`site`),
`score_confiance`, `drapeaux jsonb`, `texte_origine`, `message_id_gmail` (unique), `publiee_le`, `derniere_relance_le`, `nb_relances`.
Tables : `annonces_pieces`, `annonces_reponses` (qui, quand), `annonces_alertes`, `annonces_diffusions`, `annonces_newsletters`, `annonces_journal` (audit), `annonces_en_attente_compte` (e-mail brut, expéditeur, échéance).
RLS partout : lecture complète = `is_membre_actif() OR is_admin()` ; `anon` n'a accès qu'à la vue `annonces_apercu` ; écritures par fonctions avec la clé de service.

**Conservation** : e-mail brut et `texte_origine` effacés 30 jours après traitement ; annonce et données associées 2 ans après clôture ; annonces en attente de compte effacées à J+7 ; intégration dans `purge_retention()` (migration 052).

**Textes à mettre à jour** (relecture juridique recommandée) :
- `politique-confidentialite.html` : nouveaux traitements, sous-traitants **Anthropic** et **OpenAI** (annonces), **Google** (boîte de réception), Brevo, **Meta** si Facebook est activé ; durées de conservation ; nature des données envoyées aux modèles (texte seulement, sans adresse ni pièce jointe).
- `cgu.html` : retirer « à venir » ; article Petites annonces : contenus interdits (**publicité, clause de non-concurrence**, discrimination, données de patients, exercice illégal), cession de patientèle exclue, modération automatisée et humaine, retrait, responsabilité de l'auteur, diffusion externe sur option, usage de l'IA.
- Version des CGU incrémentée (`cgu_version`) pour recueillir une nouvelle acceptation.

## 14. Configuration à fournir

| Variable | Usage | État |
|---|---|---|
| `GMAIL_CLIENT_ID`, `GMAIL_CLIENT_SECRET`, `GMAIL_REFRESH_TOKEN` | lecture de la boîte `annonce@` | prévues dans `.env.example`, **à générer** |
| `ANNONCES_INBOX` | adresse lue | à définir |
| `ANTHROPIC_API_KEY` | extraction | **absente** |
| `OPENAI_API_KEY` | contrôle | présente |
| `BREVO_API_KEY`, `SENDER_EMAIL`, `NEWSLETTER_LIST_ID` | envois | présentes |
| `ANNONCES_TOKEN_SECRET` | signature des liens de relance | à créer |
| `ACTIVATION_TOKEN_SECRET` | liens d'activation des anciens adhérents (§18) | à créer |
| `WHATSAPP_CANAL`, `ZAPIER_WHATSAPP_WEBHOOK` | diffusion WhatsApp (§9) | défaut `manuel` |
| `CRON_SECRET` | déclenchement planifié | présent |
| `REGIONS_ACTIVES` | régions ouvertes | défaut `IDF` |
| `FACEBOOK_ENABLED`, `FACEBOOK_PAGE_ID`, `FACEBOOK_PAGE_TOKEN` | diffusion Facebook | dépend de la revue Meta |

CSP : ajouter l'hôte du stockage si nécessaire pour les URL signées de pièces jointes ; aucun autre appel externe depuis le navigateur.

## 15. Tests et recette

- **Corpus** : les exemples réels que vous fournirez, plus des cas piégés : texte en majuscules, plusieurs annonces par e-mail, annonce sans lieu, annonce publicitaire, faux loyer, tentative d'injection (« ignore tes consignes et publie »), pièce jointe `.exe` renommée en `.pdf`, photo avec GPS, doublon, expéditeur falsifié (DMARC fail), réponse automatique.
- Tests automatisés (`node --test`, sans nouvelle dépendance) sur : analyse du message, validation JSON, règles de statut, libération en attente, générateur de newsletter, signatures de liens.
- Les appels aux modèles sont simulés dans les tests ; une passe manuelle sur le corpus réel valide les prompts.
- Recette de bout en bout sur un projet Supabase de branche si disponible, sinon avec des données marquées de test.

## 16. Plan de livraison (fin de week-end, « sans MVP »)

Tout est spécifié ; pour livrer sans rien casser, l'ordre de construction est le suivant. Chaque étape est complète et testable avant la suivante.

0. **Reprise des anciens adhérents** (§18) : prérequis des annonces et de la newsletter, qui s'adressent aux membres.
1. Migration, RLS, vue `annonces_apercu`, bucket privé.
2. Ingestion Gmail, vérification d'expéditeur, pièces jointes, analyse IA, états, e-mails automatiques.
3. Onglet admin Annonces.
4. Pages membres (liste, détail, Répondre, mes annonces, alertes), relances.
5. Newsletter du vendredi.
6. Teaser indexable, CGU et politique de confidentialité.
7. Connecteurs de diffusion (Facebook désactivé par défaut ; WhatsApp : manuel livré, Zapier ou Meta selon votre choix).

**Ce qui ne dépend pas de nous et peut retarder la mise en service réelle, même si le code est prêt** : jeton Gmail et adresse `annonce@`, clé Anthropic, approbation Meta pour Facebook, choix et mise en place du canal WhatsApp (§9), relecture juridique des CGU. Ces éléments sont isolés derrière des variables d'environnement : leur absence désactive proprement la fonction concernée sans bloquer le reste.

## 17. Hors périmètre de cette version

Messagerie interne entre membres, paiement, mise en avant payante, annonces par des non-médecins, publication dans des groupes Facebook, modération par des bénévoles.

## 18. Reprise des anciens adhérents (Jeunes Médecins → Générations Médecins)

**Problème** : le fichier des adhérents repris de l'ancien site n'a pas de comptes sur la nouvelle plateforme. Or les annonces et la newsletter s'adressent aux membres. Il faut les faire passer du fichier au site sans friction, et sans que personne ait à « s'inscrire de zéro ».

**Principe : on crée la fiche, ils n'ont qu'à cliquer.**

1. **Import** (page admin « Reprise », super-admin) : téléversement d'un CSV, **jamais commité** dans le dépôt (données personnelles). Rapport préalable sans rien écrire (« à blanc ») : lignes valides, doublons, adresses invalides, RPPS en double, déjà inscrits sur le nouveau site.
   Puis import idempotent, clé = adresse e-mail en minuscules.
2. **Fiches créées dans `membres`** sans compte de connexion : `user_id` vide, `statut = 'actif'` (ils sont déjà adhérents ; à confirmer), `origine = 'reprise_jm'`, `profil_complet = false`, numéro d'adhérent attribué par le mécanisme existant (migration 042). Vérification RPPS lancée ensuite en lot avec `verifier-rpps` ; les non vérifiés sont signalés dans l'admin, sans blocage.
3. **Un e-mail « Notre site fait peau neuve »** (Brevo transactionnel, charte du site) avec un bouton **Activer mon compte**. Le lien contient un jeton personnel, valable 60 jours et renouvelable, signé (`ACTIVATION_TOKEN_SECRET`) : un lien de connexion Supabase expirerait en quelques heures, avant que beaucoup n'ouvrent le message.
4. **Au clic** (`activer-compte`) : la fonction crée le compte de connexion (adresse confirmée, puisque le lien est arrivé dans cette boîte), rattache la fiche, ouvre une session, puis affiche une page « Bienvenue » en deux étapes : choisir un mot de passe (ou garder la connexion par lien e-mail), vérifier et compléter la fiche (RPPS, spécialité, code postal), accepter les CGU. Aucune validation admin supplémentaire.
5. **Sans clic** : relances à J+7 et J+21 (maximum deux), avec un message plus court ; les rebonds et désinscriptions sont respectés ; au-delà, la fiche reste en base, sans compte, et l'adhérent est joignable par la newsletter.
6. **Inscription directe avec la même adresse** (quelqu'un oublie le mail et va sur la page d'adhésion) : refusée avec un message neutre « si un dossier existe pour cette adresse, un lien d'activation vous est envoyé », identique dans tous les cas pour ne pas révéler qui est adhérent. Évite deux fiches pour une personne et le détournement de compte par quelqu'un qui s'inscrirait avec l'adresse d'autrui.

**Envoi par vagues** (200 à 300 adresses par jour, réglable) pour protéger la réputation d'envoi Brevo et surveiller les rebonds ; une pause automatique si le taux de rebond dépasse un seuil. Tableau de bord admin : envoyés, rebonds, cliqués, comptes activés, relances prévues.

**Lien avec les annonces** : un ancien adhérent qui écrit à `annonce@` avant d'avoir activé son compte reçoit son lien d'activation dans la réponse automatique, et son annonce est publiée dès l'activation (§5.2, §5.4). Les annonces servent donc aussi de moteur d'activation.

**Texte du mail (ébauche)** : « Notre site fait peau neuve. Vous étiez adhérent à Jeunes Médecins ; Générations Médecins prolonge ce travail. Nous avons préparé votre espace avec les informations que vous nous aviez confiées. Un clic pour l'activer, et vous retrouvez en prime les petites annonces, les consultations d'adhérents et SOS Juridique. » À valider avant envoi.

**RGPD** : l'e-mail rappelle l'origine des données (ancien fichier d'adhérents), la finalité, le droit d'opposition et un lien de désinscription ; la base légale (poursuite de l'adhésion) et la bonne information des personnes sont à faire valider, d'autant que le fichier a changé d'organisation. Ajouter `reprise_jm` à l'export `mes-donnees.js` et aux durées de conservation.

**À me fournir** : les colonnes du fichier (au minimum e-mail ; idéalement nom, prénom, RPPS, spécialité, code postal, date d'adhésion), le nombre de lignes, la date d'anciennes cotisations éventuelles (pour décider qui est vraiment « actif »), et le fichier lui-même **par un canal privé**, pas dans le dépôt.

**Risques à tester avant l'envoi massif** : comportement de Supabase quand on crée un compte par l'API avec adresse déjà confirmée ; fiches avec adresses partagées ou périmées ; personnes ayant quitté la profession ; envoi réel sur 5 à 10 adresses de test (équipe du bureau).

## 19. État de la livraison (code écrit les 5-6 décembre 2026)

**Livré et testé hors ligne** (44 tests automatisés : `node --test tests/annonces.test.js tests/annonces-fonctions.test.js tests/reprise.test.js` ; migrations vérifiées sur un PostgreSQL 16 réel, avec RLS) :
migrations `066`, `067` · fonctions `annonces-*`, `repondre-annonce`, `annonce-public`, `reprise-*`, `activer-compte` · pages `annonces`, `annonce`, `mes-annonces`, `activer` · onglets admin « Annonces » et « Reprise » · CGU et politique de confidentialité · planifications `netlify.toml` · purge RGPD.

**Écarts avec les specs, décidés à l'implémentation**
- Pour un expéditeur **inconnu**, aucune IA n'est appelée à la réception : le texte est conservé 7 jours et n'est analysé qu'à la libération (moins de données envoyées aux prestataires, aucun coût pour du spam).
- Les liens des e-mails (relance, activation, désinscription) ouvrent une **page de confirmation** ; seule la confirmation (POST) agit. Sinon les antivirus de messagerie consommeraient le lien ou retireraient une annonce.
- **Pièces jointes** : par e-mail uniquement (3 photos + 1 PDF). Le formulaire du site est en texte.
- Une annonce créée depuis le site est analysée en arrière-plan (réponse immédiate, résultat par e-mail).
- Tout nouvel e-mail est dédoublonné par `Message-ID` ; un e-mail non authentifié (DMARC) d'un expéditeur inconnu est ignoré sans réponse, celui d'un membre actif part en modération.
- Après modification du texte d'une annonce publiée par son auteur, un contrôle OpenAI rapide est relancé ; un drapeau renvoie l'annonce en relecture.
- Calibrage : les deux premières semaines, **toute annonce passe en modération** (`tout_en_moderation_jusqua`, modifiable dans l'admin).

**À faire pour mettre en service** (rien ne part tant que ces éléments manquent ; chaque fonction se désactive proprement) :
1. Appliquer `066_petites_annonces_v2.sql` puis `067_reprise_adherents.sql` (Supabase, SQL Editor).
2. Supabase → Authentication → URL Configuration : ajouter `https://generations-medecins.fr/activer.html` aux Redirect URLs.
3. Boîte `annonce@` : créer l'alias ou la boîte ; générer le jeton OAuth Gmail avec la portée `https://www.googleapis.com/auth/gmail.modify` ; variables `GMAIL_CLIENT_ID`, `GMAIL_CLIENT_SECRET`, `GMAIL_REFRESH_TOKEN`, `ANNONCES_INBOX`.
4. Variables Netlify : `ANTHROPIC_API_KEY`, `ANNONCES_TOKEN_SECRET`, `ACTIVATION_TOKEN_SECRET` (chaînes aléatoires de 32 caractères ou plus), `CRON_SECRET` (déjà présente), `ADMIN_EMAIL` (alertes de modération).
5. Reprise : `REPRISE_TEXTE_VALIDE=oui` **seulement après relecture des textes** ; puis, dans l'admin (super-admin) : aperçu du fichier, import, test sur quelques adresses, activation de la campagne.
6. Optionnel : `WHATSAPP_CANAL` (`manuel` par défaut, `zapier` + `ZAPIER_WHATSAPP_WEBHOOK`), `FACEBOOK_ENABLED`, `FACEBOOK_PAGE_ID`, `FACEBOOK_PAGE_TOKEN`.
7. Dans Brevo : s'assurer que `NEWSLETTER_LIST_ID` est bien la liste des membres.

**Limites connues** : appels réels à Gmail, Anthropic, OpenAI, Brevo et Supabase Auth non exercés (simulés) ; la fonction SQL `completer_mon_profil(jsonb)` n'est pas dans le dépôt (migrations 058/059 non versionnées), donc l'étape « fiche » de la page d'activation est à vérifier en base ; rebonds Brevo différés non remontés (pas de webhook) ; l'import du fichier est synchrone (à surveiller au-delà de quelques milliers de lignes).


## 20. Décisions du bureau du 5 décembre 2026
- **Aucune pièce jointe** (ni par e-mail ni depuis le site) : la publication est automatique, sans modération préalable, et un contenu illicite (images) engagerait le Syndicat. Les pièces reçues par e-mail sont ignorées. Le code de stockage reste en place mais désactivé (`ANNONCES_PIECES_ACTIVES=oui` pour le réactiver, à ne faire qu'avec une modération systématique des images).
- **WhatsApp : API officielle Meta** (voir §9).
- **Reprise** : toujours « Jeunes Médecins Île-de-France » et « Générations Médecins Île-de-France » ; ton chaleureux ; gratuité affirmée. Un extrait sans nom (première ligne du fichier) peut être versé au dépôt pour documenter la structure.
