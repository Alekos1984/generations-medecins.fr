/**
 * Netlify Function - Import du fichier des anciens adhérents (super-admin).
 * POST { csv: "<contenu>", mode: 'apercu' | 'importer', lot?: "nom-du-lot" }
 *  - 'apercu'   : n'écrit RIEN, renvoie le rapport.
 *  - 'importer' : crée les fiches `membres` (statut actif, origine reprise_jm, sans compte de connexion)
 *                 et leur ligne de suivi `reprise_invitations`. Idempotent : clé = e-mail, les fiches existantes ne sont pas touchées.
 * Ne journalise jamais d'adresses ni de noms : uniquement des compteurs.
 */
const { sb, enc, json, entetes, utilisateur, estSuperAdmin, normaliserEmail, emailValide } = require('./_commun');
const { rateLimit, TOO_MANY } = require('./_security');

const MAX_CORPS = 5 * 1024 * 1024;

// ── CSV ──────────────────────────────────────────────────────────────────────
// Analyseur CSV : BOM, séparateur , ou ; (détecté sur la 1re ligne hors guillemets), guillemets "" échappés, \r\n ou \n.
function parseCsv(texte) {
  let t = String(texte || '').replace(/^﻿/, '');
  // détection du séparateur sur la première ligne
  let virg = 0, pvirg = 0, tab = 0, dansGuillemets = false;
  for (const c of t) {
    if (c === '"') dansGuillemets = !dansGuillemets;
    else if (!dansGuillemets) {
      if (c === '\n') break;
      if (c === ',') virg++; else if (c === ';') pvirg++; else if (c === '\t') tab++;
    }
  }
  const sep = pvirg > virg && pvirg >= tab ? ';' : (tab > virg && tab > pvirg ? '\t' : ',');

  const lignes = [];
  let ligne = [], champ = '', q = false;
  for (let i = 0; i < t.length; i++) {
    const c = t[i];
    if (q) {
      if (c === '"') { if (t[i + 1] === '"') { champ += '"'; i++; } else q = false; }
      else champ += c;
    } else if (c === '"') q = true;
    else if (c === sep) { ligne.push(champ); champ = ''; }
    else if (c === '\n' || c === '\r') {
      if (c === '\r' && t[i + 1] === '\n') i++;
      ligne.push(champ); champ = '';
      lignes.push(ligne); ligne = [];
    } else champ += c;
  }
  if (champ !== '' || ligne.length) { ligne.push(champ); lignes.push(ligne); }
  return lignes;
}

const sansAccents = (s) => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '');
function normaliserEntete(h) {
  const n = sansAccents(h).toLowerCase().trim().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '');
  const alias = {
    email: 'email', mail: 'email', e_mail: 'email', adresse_e_mail: 'email', adresse_email: 'email', courriel: 'email',
    nom: 'nom', nom_de_famille: 'nom',
    prenom: 'prenom',
    rpps: 'rpps', numero_rpps: 'rpps', n_rpps: 'rpps',
    specialite: 'specialite',
    code_postal: 'code_postal', cp: 'code_postal', codepostal: 'code_postal',
    date_adhesion: 'date_adhesion', adhesion: 'date_adhesion', date_d_adhesion: 'date_adhesion',
  };
  return alias[n] || null;
}

function dateIso(v) {
  const s = String(v || '').trim();
  let m = s.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (!m) { const f = s.match(/^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})$/); if (f) m = [null, f[3], f[2].padStart(2, '0'), f[1].padStart(2, '0')]; }
  if (!m) return null;
  const d = new Date(`${m[1]}-${m[2]}-${m[3]}T00:00:00Z`);
  return Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== `${m[1]}-${m[2]}-${m[3]}` ? null : `${m[1]}-${m[2]}-${m[3]}`;
}

/**
 * Analyse des lignes CSV. existants = { emails:Set, rpps:Set } déjà présents en base.
 * Renvoie { resume, anomalies, fiches } ; fiches = lignes à créer (jamais journalisées).
 * Les anomalies ne contiennent que le numéro de ligne et la nature du problème.
 */
function analyser(lignes, existants = { emails: new Set(), rpps: new Set() }) {
  const anomalies = [];
  const resume = { lignes: 0, valides: 0, doublons: 0, invalides: 0, deja_inscrits: 0, rpps_en_double: 0, rpps_invalides: 0, crees: 0 };
  if (!lignes.length) return { resume, anomalies: [{ ligne: 0, probleme: 'fichier vide' }], fiches: [] };

  const entetes = lignes[0].map(normaliserEntete);
  if (!entetes.includes('email')) return { resume, anomalies: [{ ligne: 1, probleme: "colonne e-mail introuvable (en-têtes attendus : email, mail, e-mail…)" }], fiches: [] };

  const vusEmails = new Set(), vusRpps = new Set(), fiches = [];
  for (let i = 1; i < lignes.length; i++) {
    const brute = lignes[i], numero = i + 1;
    resume.lignes++;
    if (brute.every(c => String(c).trim() === '')) { resume.invalides++; anomalies.push({ ligne: numero, probleme: 'ligne vide' }); continue; }
    const r = {};
    entetes.forEach((cle, k) => { if (cle && r[cle] === undefined) r[cle] = String(brute[k] ?? '').trim(); });

    const email = normaliserEmail(r.email);
    if (!emailValide(email)) { resume.invalides++; anomalies.push({ ligne: numero, probleme: 'adresse e-mail invalide ou absente' }); continue; }
    if (vusEmails.has(email)) { resume.doublons++; anomalies.push({ ligne: numero, probleme: 'doublon dans le fichier (même adresse)' }); continue; }
    vusEmails.add(email);
    if (existants.emails.has(email)) { resume.deja_inscrits++; anomalies.push({ ligne: numero, probleme: 'adresse déjà présente sur la plateforme (ignorée)' }); continue; }

    let rpps = (r.rpps || '').replace(/\s/g, '');
    if (rpps) {
      if (!/^\d{11}$/.test(rpps)) { resume.rpps_invalides++; anomalies.push({ ligne: numero, probleme: 'RPPS invalide (11 chiffres attendus) : fiche créée sans RPPS' }); rpps = ''; }
      else if (vusRpps.has(rpps) || existants.rpps.has(rpps)) { resume.rpps_en_double++; anomalies.push({ ligne: numero, probleme: 'RPPS en double (fichier ou base) : fiche créée sans RPPS' }); rpps = ''; }
      else vusRpps.add(rpps);
    }
    const cp = (r.code_postal || '').replace(/\s/g, '');
    fiches.push({
      email,
      prenom: (r.prenom || '').slice(0, 100) || 'À compléter',
      nom: (r.nom || '').slice(0, 100) || 'À compléter',
      rpps: rpps || null,
      specialite: (r.specialite || '').slice(0, 120) || null,
      code_postal: /^\d{5}$/.test(cp) ? cp : null,
      date_adhesion: dateIso(r.date_adhesion),
    });
    resume.valides++;
  }
  return { resume, anomalies, fiches };
}

// ── Base : adresses et RPPS déjà présents ───────────────────────────────────
async function existantsEnBase() {
  const emails = new Set(), rpps = new Set();
  for (let offset = 0; ; offset += 1000) {
    const page = await sb('GET', `membres?select=email,rpps&order=created_at.asc&limit=1000&offset=${offset}`);
    for (const m of page) { if (m.email) emails.add(String(m.email).toLowerCase()); if (m.rpps) rpps.add(String(m.rpps)); }
    if (page.length < 1000) break;
  }
  return { emails, rpps };
}

const morceaux = (tab, n) => { const r = []; for (let i = 0; i < tab.length; i += n) r.push(tab.slice(i, i + n)); return r; };

async function importer(fiches, lot) {
  let crees = 0;
  for (const paquet of morceaux(fiches, 200)) {
    const lignes = paquet.map(f => ({
      email: f.email, prenom: f.prenom, nom: f.nom, rpps: f.rpps, specialite: f.specialite, code_postal: f.code_postal,
      statut: 'actif', origine: 'reprise_jm', profil_complet: false,
    }));
    const inseres = await sb('POST', 'membres?on_conflict=email', lignes, { Prefer: 'resolution=ignore-duplicates,return=representation' });
    crees += inseres.length;
    if (!inseres.length) continue;
    await sb('POST', 'reprise_invitations?on_conflict=membre_id', inseres.map(m => ({ membre_id: m.id, lot })), { Prefer: 'resolution=ignore-duplicates,return=minimal' });
    // date d'adhésion d'origine, si connue
    const dates = {}; paquet.forEach(f => { if (f.date_adhesion) dates[f.email] = f.date_adhesion; });
    const adhesions = inseres.filter(m => dates[String(m.email).toLowerCase()])
      .map(m => ({ membre_id: m.id, date_debut: dates[String(m.email).toLowerCase()], source: 'reprise_jm' }));
    if (adhesions.length) await sb('POST', 'adhesions', adhesions, { Prefer: 'return=minimal' }).catch(e => console.error('reprise-import : adhésions non enregistrées'));
  }
  return crees;
}

exports.handler = async (event) => {
  if (event.httpMethod === 'OPTIONS') return { statusCode: 204, headers: entetes() };
  if (event.httpMethod !== 'POST') return json(405, { error: 'Method not allowed' });

  const u = await utilisateur(event);
  if (!u) return json(401, { error: 'Authentification requise' });
  if (!estSuperAdmin(u)) return json(403, { error: 'Réservé aux super-administrateurs' });
  if (!(await rateLimit(event, 'reprise-import', 30, 3600, u.user.id))) return TOO_MANY;
  if ((event.body || '').length > MAX_CORPS) return json(413, { error: 'Fichier trop volumineux (5 Mo maximum)' });

  let corps;
  try { corps = JSON.parse(event.body || '{}'); } catch { return json(400, { error: 'JSON invalide' }); }
  const mode = corps.mode === 'importer' ? 'importer' : 'apercu';
  const lot = String(corps.lot || `jm-${new Date().toISOString().slice(0, 10)}`).replace(/[^\w.\-]/g, '').slice(0, 60) || 'jm';

  try {
    const lignes = parseCsv(corps.csv);
    const existants = await existantsEnBase();
    const { resume, anomalies, fiches } = analyser(lignes, existants);
    if (mode === 'importer' && fiches.length) resume.crees = await importer(fiches, lot);
    console.log(`reprise-import (${mode}) : ${resume.lignes} lignes, ${resume.valides} valides, ${resume.crees} créées`);
    return json(200, { mode, lot, resume, anomalies: anomalies.slice(0, 500), anomalies_total: anomalies.length });
  } catch (e) {
    console.error('reprise-import : échec', String(e.message).slice(0, 200).replace(/[\w.+-]+@[\w-]+\.[\w.-]+/g, '<e-mail>'));
    return json(500, { error: "Erreur lors de l'import" });
  }
};

exports.__test = { parseCsv, normaliserEntete, analyser, dateIso };
