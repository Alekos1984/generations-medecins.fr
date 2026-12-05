// Orchestration des petites annonces : réception d'un e-mail, identification, analyse, décision, publication,
// alertes, libération des annonces en attente, relances. Les règles pures sont dans _annonces-regles.js.
const crypto = require('crypto');
const C = require('./_commun');
const R = require('./_annonces-regles');
const M = require('./_annonces-mails');
const LLM = require('./_annonces-llm');
const { sb, rpc, enc, envoyerMail, journal, siteUrl } = C;

const sha = (s) => crypto.createHash('sha256').update(String(s)).digest('hex').slice(0, 24);
const jours = (n) => new Date(Date.now() + n * 86400000).toISOString();

// ── Région d'un département (même découpage que la migration 042) ───────────
const REGIONS = {
  AURA: '01 03 07 15 26 38 42 43 63 69 73 74', BFC: '21 25 39 58 70 71 89 90', BRE: '22 29 35 56', CVL: '18 28 36 37 41 45',
  COR: '2A 2B 20', GES: '08 10 51 52 54 55 57 67 68 88', HDF: '02 59 60 62 80', IDF: '75 77 78 91 92 93 94 95',
  NOR: '14 27 50 61 76', NAQ: '16 17 19 23 24 33 40 47 64 79 86 87', OCC: '09 11 12 30 31 32 34 46 48 65 66 81 82',
  PDL: '44 49 53 72 85', PACA: '04 05 06 13 83 84', GUA: '971', MTQ: '972', GUY: '973', REU: '974', MAY: '976',
};
const REGION_DE = {};
for (const [r, l] of Object.entries(REGIONS)) for (const d of l.split(' ')) REGION_DE[d] = r;
const regionDe = (dep) => REGION_DE[String(dep || '').toUpperCase()] || 'FR';

// ── Paramètres ───────────────────────────────────────────────────────────────
async function parametres() {
  const rows = await sb('GET', 'annonces_parametres?select=cle,valeur');
  const p = {}; for (const r of rows) p[r.cle] = r.valeur;
  return {
    regions_actives: Array.isArray(p.regions_actives) ? p.regions_actives : ['IDF'],
    seuil_confiance: Number(p.seuil_confiance ?? 0.8),
    tout_en_moderation_jusqua: p.tout_en_moderation_jusqua || null,
    fourchettes_prix: p.fourchettes_prix || {},
    relance_jours: Number(p.relance_jours ?? 21),
    relance_max: Number(p.relance_max ?? 3),
  };
}

// ── Identification de l'expéditeur ───────────────────────────────────────────
// actif | importe (fiche reprise, compte non activé) | en_attente | suspendu | inconnu
async function situationExpediteur(email) {
  const [membre] = await sb('GET', `membres?email=eq.${enc(email)}&select=id,email,prenom,nom,statut,user_id,specialite,origine&limit=1`);
  if (!membre) return { type: 'inconnu', membre: null };
  if (membre.statut === 'suspendu') return { type: 'suspendu', membre };
  if (membre.statut === 'actif' && !membre.user_id) return { type: 'importe', membre };
  if (membre.statut === 'actif') return { type: 'actif', membre };
  return { type: 'en_attente', membre };
}
const peutEcrire = async (email, nom) => { try { return (await rpc('check_rate_limit', { p_key: `${nom}:${sha(email)}`, p_max: 1, p_window_seconds: 86400 })) === true; } catch { return false; } };

// ── Pièces jointes ───────────────────────────────────────────────────────────
async function stockerPiece(annonceId, nom, mime, buf) {
  const chemin = `${annonceId}/${crypto.randomUUID().slice(0, 8)}-${R.nomFichierSur(nom, mime)}`;
  const r = await fetch(`${C.SB()}/storage/v1/object/annonces/${chemin}`, {
    method: 'POST', headers: { apikey: C.SRK(), Authorization: `Bearer ${C.SRK()}`, 'Content-Type': mime, 'x-upsert': 'false' }, body: buf,
  });
  if (!r.ok) throw new Error(`Stockage HTTP ${r.status}`);
  await sb('POST', 'annonces_pieces', { annonce_id: annonceId, type: R.TYPES_PIECES[mime], nom: R.nomFichierSur(nom, mime), chemin, mime, taille: buf.length });
}
async function supprimerPieces(annonceId) {
  const pieces = await sb('GET', `annonces_pieces?annonce_id=eq.${annonceId}&select=chemin`).catch(() => []);
  if (!pieces.length) return;
  await fetch(`${C.SB()}/storage/v1/object/annonces`, { method: 'DELETE', headers: C.srv(), body: JSON.stringify({ prefixes: pieces.map(p => p.chemin) }) }).catch(() => {});
}

// ── Analyse ──────────────────────────────────────────────────────────────────
async function analyser(texte, params, annonceIdExclue) {
  const ext = await LLM.extraire(texte);
  let ctrl = { drapeaux: [] };
  try { ctrl = await LLM.controler(texte, ext.annonces); }
  catch (e) { console.error('Contrôle IA indisponible :', e.message); ctrl = { drapeaux: [{ code: 'analyse_invalide', gravite: 'attention', motif: 'Contrôle indépendant indisponible' }] }; }
  const globaux = R.fusionnerDrapeaux(ext.drapeaux, ctrl.drapeaux);
  const resultats = [];
  for (const fiche of ext.annonces) {
    const locaux = [];
    const prix = R.controlerPrix(fiche, params.fourchettes_prix); if (prix) locaux.push(prix);
    const inventes = R.nombresInventes(texte, fiche);
    if (inventes.length) locaux.push({ code: 'reformulation_infidele', gravite: 'attention', motif: `Nombres absents du texte d'origine : ${inventes.slice(0, 5).join(', ')}` });
    if (R.horsPerimetre(fiche, params.regions_actives, regionDe)) locaux.push({ code: 'hors_perimetre', gravite: 'info', motif: `Région ${regionDe(fiche.departement)} non ouverte` });
    try {
      const dbl = await rpc('annonces_doublons', { p_titre: fiche.titre, p_resume: fiche.resume, p_exclure: annonceIdExclue || null });
      if (dbl && dbl.length) locaux.push({ code: 'doublon', gravite: 'attention', motif: `Très proche de l'annonce ${dbl[0].id}` });
    } catch (e) { console.error('Doublons :', e.message); }
    resultats.push({ fiche, drapeaux: R.fusionnerDrapeaux(globaux, locaux) });
  }
  return { resultats, modele: ext.modele };
}

const COLONNES_FICHE = ['sens', 'categorie', 'titre', 'resume', 'ville', 'code_postal', 'departement', 'specialite', 'date_debut', 'date_fin', 'prix', 'prix_unite', 'details', 'telephone_affiche', 'reformule'];
const ficheVersColonnes = (f) => Object.fromEntries(COLONNES_FICHE.map(k => [k, f[k] ?? (k === 'details' ? {} : k === 'reformule' ? false : null)]));
const ficheDepuisLigne = (a) => ({ ...Object.fromEntries(COLONNES_FICHE.map(k => [k, a[k] ?? null])), details: a.details || {}, reformule: !!a.reformule, confiance: Number(a.score_confiance ?? 0), completude: 1 });

async function destinataire(a) {
  if (a.membre_id) { const [m] = await sb('GET', `membres?id=eq.${a.membre_id}&select=email,prenom,nom&limit=1`); return m || null; }
  return a.expediteur_email ? { email: a.expediteur_email, prenom: '' } : null;
}
async function notifierAdmin(a, raison) {
  if (!process.env.ADMIN_EMAIL) return;
  await envoyerMail({
    to: process.env.ADMIN_EMAIL, subject: `Annonce à relire : ${a.titre || '(sans titre)'}`,
    html: C.gabarit({ titre: 'Une annonce attend une relecture', corpsHtml: C.para(`Motif : ${raison}`) + C.para(a.titre || String(a.texte_origine || '').slice(0, 200)),
      boutons: [{ texte: 'Ouvrir l\'administration', url: `${siteUrl()}/admin.html` }] }),
  });
}

// ── Publication ──────────────────────────────────────────────────────────────
async function publier(id, acteur = 'ia', modifs = {}) {
  const [a] = await sb('PATCH', `petites_annonces?id=eq.${id}`, { ...modifs, statut: 'publiee', suspendue_par: null, raison_refus: null, echeance_attente: null, derniere_relance_le: new Date().toISOString(), nb_relances: 0 });
  if (!a) throw new Error('Annonce introuvable');
  await journal(id, acteur, 'publier');
  let nb = 0;
  try {
    const al = await rpc('annonces_alertes_correspondantes', { p_annonce: id });
    const immediates = new Map();
    for (const x of al || []) {
      await sb('POST', 'annonces_alertes_envois?on_conflict=alerte_id,annonce_id', { alerte_id: x.alerte_id, annonce_id: id, envoye_le: x.frequence === 'immediate' ? new Date().toISOString() : null }, { Prefer: 'resolution=ignore-duplicates,return=minimal' });
      if (x.frequence === 'immediate' && !immediates.has(x.membre_id)) immediates.set(x.membre_id, x);
      nb++;
    }
    for (const x of immediates.values()) { const mail = M.mailAlerte({ prenom: x.prenom, annonces: [a] }); await envoyerMail({ to: x.email, ...mail }); }
  } catch (e) { console.error('Alertes :', e.message); }
  const dest = await destinataire(a);
  if (dest && a.source) { const mail = M.mailPubliee({ prenom: dest.prenom, annonce: a, nbCorrespondances: nb, reformulee: a.reformule }); await envoyerMail({ to: dest.email, ...mail }); }
  return a;
}

// ── Décision sur une fiche analysée ──────────────────────────────────────────
async function appliquerDecision(a, fiche, drapeaux, { authentifie = true, completeurDemande = false, params, modele }) {
  const d = R.decider({ fiche, drapeaux, params, authentifie, completeurDemande });
  const base = { ...ficheVersColonnes(fiche), drapeaux, score_confiance: fiche.confiance };
  const dest = await destinataire(a);
  await journal(a.id, 'ia', 'analyse', { decision: d.statut, raison: d.raison, modele, drapeaux: drapeaux.map(x => x.code) });
  if (d.statut === 'publiee') { await sb('PATCH', `petites_annonces?id=eq.${a.id}`, base); await publier(a.id, 'ia'); return 'publiee'; }
  if (d.statut === 'en_moderation') {
    await sb('PATCH', `petites_annonces?id=eq.${a.id}`, { ...base, statut: 'en_moderation' });
    await notifierAdmin({ ...a, ...base }, d.raison);
    if (dest && authentifie && a.membre_id) await envoyerMail({ to: dest.email, ...M.mailEnVerification({ prenom: dest.prenom }) });
    return 'en_moderation';
  }
  if (d.statut === 'en_attente_complements') {
    await sb('PATCH', `petites_annonces?id=eq.${a.id}`, { ...base, statut: 'en_attente_complements', echeance_attente: jours(3) });
    if (dest) {
      const q = d.manque.includes('categorie')
        ? 's\'agit-il d\'une offre ou d\'une recherche, et de quel type (remplacement, location de cabinet, collaboration, matériel, personnel…) ?'
        : 'dans quel département (ou quelle ville) se situe votre proposition ?';
      const issue = d.manque.includes('categorie') ? 'nous clôturerons votre demande' : 'nous la publierons sans cette information';
      const inbox = process.env.ANNONCES_INBOX || 'annonce@generations-medecins.fr';
      const [loc, dom] = inbox.split('@');
      await envoyerMail({ to: dest.email, replyTo: `${loc}+${a.jeton}@${dom}`, ...M.mailComplements({ prenom: dest.prenom, question: q, issue }) });
    }
    return 'en_attente_complements';
  }
  // expiree : catégorie introuvable après question
  await sb('PATCH', `petites_annonces?id=eq.${a.id}`, { ...base, statut: 'expiree', raison_refus: 'Nature de l\'annonce indéterminée' });
  if (dest) await envoyerMail({ to: dest.email, ...M.mailRefus({ prenom: dest.prenom, motif: 'nous n\'avons pas pu déterminer la nature de votre annonce' }) });
  return 'expiree';
}

// Analyse complète d'une annonce déjà créée (statut recue / en_analyse / complément reçu / libérée d'une attente).
async function traiterAnnonce(id, { authentifie = true, completeurDemande = false } = {}) {
  const [a] = await sb('GET', `petites_annonces?id=eq.${id}&select=*&limit=1`);
  if (!a) throw new Error('Annonce introuvable');
  await sb('PATCH', `petites_annonces?id=eq.${id}`, { statut: 'en_analyse' });
  const params = await parametres();
  let analyse;
  try { analyse = await analyser(a.texte_origine || '', params, id); }
  catch (e) {
    console.error('Analyse impossible :', e.message);
    const drapeaux = [{ code: 'analyse_invalide', gravite: 'attention', motif: 'Analyse automatique indisponible : relecture humaine' }];
    await sb('PATCH', `petites_annonces?id=eq.${id}`, { statut: 'en_moderation', drapeaux });
    await journal(id, 'systeme', 'analyse_echec', { erreur: e.message.slice(0, 200) });
    await notifierAdmin(a, 'analyse automatique indisponible');
    const dest = await destinataire(a);
    if (dest && a.membre_id) await envoyerMail({ to: dest.email, ...M.mailEnVerification({ prenom: dest.prenom }) });
    return ['en_moderation'];
  }
  const sorties = [];
  for (let i = 0; i < analyse.resultats.length; i++) {
    const { fiche, drapeaux } = analyse.resultats[i];
    let cible = a;
    if (i > 0) {
      const [n] = await sb('POST', 'petites_annonces', {
        membre_id: a.membre_id, expediteur_email: a.expediteur_email, source: a.source, texte_origine: a.texte_origine,
        message_id: a.message_id ? `${a.message_id}#${i + 1}` : null, statut: 'en_analyse',
        diffusion_facebook: a.diffusion_facebook, diffusion_whatsapp: a.diffusion_whatsapp });
      cible = n;
    }
    sorties.push(await appliquerDecision(cible, fiche, drapeaux, { authentifie, completeurDemande, params, modele: analyse.modele }));
  }
  return sorties;
}

// ── Réception d'un e-mail ────────────────────────────────────────────────────
async function traiterEmail(gm, token, id) {
  const msg = await gm.lireMessage(token, id);
  const cle = msg.messageIdRfc || msg.id;
  const expediteur = R.extraitAdresse(msg.from);
  const [verrou] = await sb('POST', 'annonces_courriers?on_conflict=message_id', { message_id: cle, expediteur: sha(expediteur), resultat: 'en_cours' }, { Prefer: 'resolution=ignore-duplicates,return=representation' });
  if (!verrou) return 'deja_traite';
  const fin = async (resultat, detail = '', annonceIds = []) => {
    await sb('PATCH', `annonces_courriers?message_id=eq.${enc(cle)}`, { resultat, detail: String(detail).slice(0, 200), annonce_ids: annonceIds }).catch(() => {});
    await gm.marquerTraite(token, id).catch(e => console.error('Libellé Gmail :', e.message));
    return resultat;
  };
  const siens = [process.env.SENDER_EMAIL, process.env.ANNONCES_SENDER_EMAIL, process.env.ANNONCES_INBOX].filter(Boolean).map(x => x.toLowerCase());
  if (!expediteur || siens.includes(expediteur) || R.estReponseAutomatique(msg.headers, expediteur)) return fin('ignore', 'automatique');
  if (msg.tailleEstimee > 25 * 1024 * 1024) return fin('rejete', 'trop_volumineux');
  const authentifie = R.expediteurAuthentifie(msg.headers, expediteur);
  const corps = R.nettoyerTexte(msg.texte);
  if (corps.length < 15) return fin('ignore', 'vide');
  const texte = `Objet : ${R.tronquer(msg.sujet, 200)}\n\n${corps}`;

  // Réponse à une question de complément ?
  const jeton = R.jetonDansAdresses(msg.to);
  if (jeton) {
    const [a] = await sb('GET', `petites_annonces?jeton=eq.${jeton}&statut=eq.en_attente_complements&select=*&limit=1`);
    if (a && authentifie) {
      const dest = await destinataire(a);
      if (dest && dest.email.toLowerCase() === expediteur) {
        await sb('PATCH', `petites_annonces?id=eq.${a.id}`, { texte_origine: `${a.texte_origine}\n\n--- Complément de l'auteur ---\n${corps}`.slice(0, 12000) });
        await journal(a.id, 'auteur', 'complement_recu');
        await traiterAnnonce(a.id, { authentifie: true, completeurDemande: true });
        return fin('annonce', 'complement', [a.id]);
      }
    }
    return fin('ignore', 'complement_non_rattache');
  }

  const sit = await situationExpediteur(expediteur);
  const baseAnnonce = { texte_origine: texte, source: 'email', message_id: cle, expediteur_email: expediteur, membre_id: sit.membre ? sit.membre.id : null };

  // Expéditeur non authentifié : on n'écrit à personne (anti-rétrodiffusion)
  if (!authentifie && sit.type !== 'actif') return fin('ignore', 'non_authentifie');

  if (sit.type === 'suspendu') {
    if (await peutEcrire(expediteur, 'annonces-refus')) await envoyerMail({ to: expediteur, ...M.mailRefus({ prenom: sit.membre.prenom, motif: 'votre compte est suspendu. Contactez le bureau pour en savoir plus' }) });
    return fin('rejete', 'compte_suspendu');
  }

  // Création de la ligne (+ pièces) pour tous les cas qui conservent l'annonce
  const [a] = await sb('POST', 'petites_annonces', { ...baseAnnonce, statut: sit.type === 'actif' ? 'recue' : 'en_attente_compte', echeance_attente: sit.type === 'actif' ? null : jours(7) });
  await journal(a.id, 'systeme', 'recue', { expediteur_connu: sit.type, authentifie });
  const gardees = await retenirPieces(gm, token, msg, a.id);
  if (gardees.ignorees) await journal(a.id, 'systeme', 'pieces_ignorees', { n: gardees.ignorees });

  if (sit.type !== 'actif') {
    const dateLimite = a.echeance_attente;
    if (await peutEcrire(expediteur, 'annonces-attente')) {
      if (sit.type === 'inconnu') await envoyerMail({ to: expediteur, ...M.mailInconnu({ adresse: expediteur, extrait: corps, dateLimite }) });
      else if (sit.type === 'importe') { const { lienActivation } = require('./_activation'); await envoyerMail({ to: expediteur, ...M.mailImporteNonActive({ prenom: sit.membre.prenom, extrait: corps, dateLimite, lienActivation: await lienActivation(sit.membre.id) }) }); }
      else await envoyerMail({ to: expediteur, ...M.mailEnAttenteValidation({ prenom: sit.membre.prenom, extrait: corps, dateLimite }) });
    }
    return fin('annonce', `attente_${sit.type}`, [a.id]);
  }

  await traiterAnnonceAuth(a.id, authentifie);
  return fin('annonce', 'traitee', [a.id]);
}
async function traiterAnnonceAuth(id, authentifie) {
  if (!authentifie) await journal(id, 'systeme', 'expediteur_non_authentifie');
  const sorties = await traiterAnnonce(id, { authentifie });
  if (!authentifie) {
    // marquage explicite : une annonce non authentifiée n'est jamais publiée sans relecture
    await sb('PATCH', `petites_annonces?id=eq.${id}&statut=eq.en_moderation`, { drapeaux: [{ code: 'expediteur_non_authentifie', gravite: 'attention', motif: 'DMARC/DKIM non validés' }] }).catch(() => {});
  }
  return sorties;
}

async function retenirPieces(gm, token, msg, annonceId) {
  // Décision du bureau (5 déc. 2026) : aucune pièce jointe, car publication automatique sans modération préalable (risque de contenus illicites).
  if (process.env.ANNONCES_PIECES_ACTIVES !== 'oui') return { images: 0, pdf: 0, ignorees: msg.pieces.filter(p => !(p.inline && p.taille < 20 * 1024)).length };
  let images = 0, pdf = 0, ignorees = 0;
  for (const p of msg.pieces) {
    const type = R.TYPES_PIECES[p.mime];
    if (!type) { ignorees++; continue; }
    if (p.taille > 5 * 1024 * 1024) { ignorees++; continue; }
    if (p.inline && p.taille < 20 * 1024) continue;   // logos de signature
    if (type === 'image' && images >= 3) { ignorees++; continue; }
    if (type === 'pdf' && pdf >= 1) { ignorees++; continue; }
    try {
      const buf = await gm.telechargerPiece(token, msg.id, p);
      const reel = R.typeReel(buf);
      if (!reel || R.TYPES_PIECES[reel] !== type) { ignorees++; continue; }   // extension ou type déclaré trompeur
      await stockerPiece(annonceId, p.nom, reel, type === 'image' ? R.nettoyerImage(buf, reel) : buf);
      if (type === 'image') images++; else pdf++;
    } catch (e) { console.error('Pièce jointe :', e.message); ignorees++; }
  }
  return { images, pdf, ignorees };
}

// ── Annonces en attente de compte : libération, rappel, échéance ────────────
async function gererAttentes() {
  const bilan = { liberees: 0, rappels: 0, supprimees: 0, complements_expires: 0 };
  const attentes = await sb('GET', 'petites_annonces?statut=eq.en_attente_compte&select=*&order=created_at.asc&limit=100');
  for (const a of attentes) {
    try {
      const sit = a.expediteur_email ? await situationExpediteur(a.expediteur_email) : { type: 'inconnu' };
      if (sit.type === 'actif') {
        await sb('PATCH', `petites_annonces?id=eq.${a.id}`, { membre_id: sit.membre.id, statut: 'recue', echeance_attente: null });
        await journal(a.id, 'systeme', 'liberee', {});
        await traiterAnnonce(a.id, { authentifie: true });
        bilan.liberees++;
      } else if (new Date(a.echeance_attente) < new Date()) {
        await supprimerPieces(a.id);
        await sb('DELETE', `petites_annonces?id=eq.${a.id}`);
        if (a.expediteur_email) await envoyerMail({ to: a.expediteur_email, ...M.mailDelaiDepasse() });
        bilan.supprimees++;
      } else if (!a.rappel_envoye && Date.now() - new Date(a.created_at).getTime() > 5 * 86400000) {
        await sb('PATCH', `petites_annonces?id=eq.${a.id}`, { rappel_envoye: true });
        const importe = sit.type === 'importe';
        const { lienActivation } = importe ? require('./_activation') : {};
        await envoyerMail({ to: a.expediteur_email, ...M.mailRappel({ extrait: a.texte_origine || '', adresse: a.expediteur_email, activer: importe || sit.type === 'en_attente',
          lien: importe ? await lienActivation(sit.membre.id) : `${siteUrl()}/adherer.html` }) });
        bilan.rappels++;
      }
    } catch (e) { console.error('Attente :', a.id, e.message); }
  }
  // Compléments demandés : échéance dépassée → décision avec ce qu'on a
  const comp = await sb('GET', `petites_annonces?statut=eq.en_attente_complements&echeance_attente=lt.${enc(new Date().toISOString())}&select=*&limit=50`);
  const params = await parametres();
  for (const a of comp) {
    try { await appliquerDecision(a, ficheDepuisLigne(a), Array.isArray(a.drapeaux) ? a.drapeaux : [], { authentifie: true, completeurDemande: true, params, modele: 'echeance' }); bilan.complements_expires++; }
    catch (e) { console.error('Complément échu :', a.id, e.message); }
  }
  return bilan;
}

// ── Relances « toujours d'actualité ? » ──────────────────────────────────────
const lienAction = (id, k) => `${siteUrl()}/.netlify/functions/annonces-action?t=${enc(C.signer('ANNONCES_TOKEN_SECRET', { a: id, k }, 30 * 86400))}`;
async function relancerAuteurs() {
  const params = await parametres();
  const limite = new Date(Date.now() - params.relance_jours * 86400000).toISOString();
  const dues = await sb('GET', `petites_annonces?statut=eq.publiee&derniere_relance_le=lt.${enc(limite)}&select=*&order=derniere_relance_le.asc&limit=100`);
  const bilan = { relances: 0, suspendues: 0 };
  for (const a of dues) {
    try {
      const dest = await destinataire(a);
      if (!dest) continue;
      if (a.nb_relances >= params.relance_max) {
        await sb('PATCH', `petites_annonces?id=eq.${a.id}`, { statut: 'suspendue', suspendue_par: 'relance' });
        await journal(a.id, 'systeme', 'suspendue_relances');
        await envoyerMail({ to: dest.email, ...M.mailSuspendue({ prenom: dest.prenom, titre: a.titre, lienReactiver: lienAction(a.id, 'oui') }) });
        bilan.suspendues++;
      } else {
        const rep = await sb('GET', `annonces_reponses?annonce_id=eq.${a.id}&select=id`);
        await sb('PATCH', `petites_annonces?id=eq.${a.id}`, { nb_relances: a.nb_relances + 1, derniere_relance_le: new Date().toISOString() });
        await envoyerMail({ to: dest.email, ...M.mailRelance({ prenom: dest.prenom, annonce: a, jours: Math.round((Date.now() - new Date(a.publiee_le || a.created_at)) / 86400000), nbReponses: rep.length,
          liens: { oui: lienAction(a.id, 'oui'), pourvue: lienAction(a.id, 'pourvue'), retirer: lienAction(a.id, 'retirer') }, derniere: a.nb_relances + 1 >= params.relance_max }) });
        await journal(a.id, 'systeme', 'relance', { n: a.nb_relances + 1 });
        bilan.relances++;
      }
    } catch (e) { console.error('Relance :', a.id, e.message); }
  }
  return bilan;
}

// ── Création depuis le site (déjà authentifié) ──────────────────────────────
async function creerDepuisSite(membre, { texte, diffusion_facebook, diffusion_whatsapp }) {
  const propre = R.nettoyerTexte(texte, 6000);
  const [a] = await sb('POST', 'petites_annonces', {
    membre_id: membre.id, source: 'site', statut: 'recue', texte_origine: propre,
    diffusion_facebook: diffusion_facebook === true, diffusion_whatsapp: diffusion_whatsapp === true,
  });
  await journal(a.id, 'auteur', 'creee_depuis_site');
  return a;
}

module.exports = {
  regionDe, parametres, situationExpediteur, analyser, appliquerDecision, traiterAnnonce, traiterEmail, publier,
  gererAttentes, relancerAuteurs, creerDepuisSite, supprimerPieces, lienAction, ficheDepuisLigne, destinataire, notifierAdmin, sha,
};
