// Règles pures (sans réseau) des petites annonces : constantes, nettoyage du texte, validation de la sortie IA,
// authenticité de l'expéditeur, décision de publication, nettoyage des pièces jointes. Testé dans tests/annonces.test.js.

const CATEGORIES = {
  location_cabinet: 'Location de cabinet', remplacement: 'Remplacement', collaboration: 'Collaboration',
  recherche_associe: "Recherche d'associé", materiel_occasion: "Matériel d'occasion", secretariat: 'Secrétariat',
  assistant_medical: 'Assistant médical', recherche_infirmier: "Recherche d'infirmier(e)", colocation: 'Colocation', autre: 'Autre',
};
const SENS = ['offre', 'recherche'];
const DEPARTEMENTS_IDF = ['75', '77', '78', '91', '92', '93', '94', '95'];

const DRAPEAUX = {
  spam: 'attention', arnaque: 'bloquant', contenu_illegal: 'bloquant', discrimination: 'bloquant',
  promesse_douteuse: 'attention', exercice_illegal: 'bloquant', loyer_aberrant: 'attention', doublon: 'attention',
  non_concurrence: 'attention', publicite: 'attention', categorie_interdite: 'attention', donnees_patient: 'bloquant',
  expediteur_non_authentifie: 'attention', hors_perimetre: 'info', reformulation_infidele: 'attention',
  injection_suspectee: 'bloquant', analyse_invalide: 'attention',
};
const GRAVITES = ['info', 'attention', 'bloquant'];

const retirerControles = (s) => String(s ?? '').replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F​-‏‪-‮⁦-⁩]/g, '');
const tronquer = (s, n) => retirerControles(s).trim().slice(0, n);

// ── Nettoyage d'un e-mail brut → texte d'annonce ─────────────────────────────
function htmlVersTexte(html) {
  return String(html || '')
    .replace(/<(script|style)[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<br\s*\/?>|<\/(p|div|li|tr|h[1-6])>/gi, '\n')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'")
    .replace(/[ \t]+/g, ' ');
}
function nettoyerTexte(brut, max = 6000) {
  let t = retirerControles(brut).replace(/\r\n?/g, '\n');
  const coupures = [
    /^\s*(Le .{5,120} (a|ont) écrit\s*:)/im, /^\s*(On .{5,120} wrote:)/im, /^\s*-{2,}\s*(Original Message|Message d'origine|Message transféré|Forwarded message)/im,
    /^\s*De\s*:\s.+\n\s*(Envoy[ée]|Date)\s*:/im, /^\s*From:\s.+\n\s*(Sent|Date):/im, /^-- ?$/m,
    /^\s*(Envoyé de mon|Sent from my|Obtenir Outlook)/im,
  ];
  let fin = t.length;
  for (const re of coupures) { const m = re.exec(t); if (m && m.index < fin) fin = m.index; }
  t = t.slice(0, fin);
  t = t.split('\n').filter(l => !/^\s*>/.test(l)).join('\n');
  return t.replace(/\n{3,}/g, '\n\n').trim().slice(0, max);
}

// ── Authenticité de l'expéditeur (en-têtes ajoutés par Gmail) ────────────────
// On ne croit que l'en-tête Authentication-Results posé par Google (authserv-id mx.google.com),
// jamais ceux qu'un expéditeur aurait glissés dans son propre message.
function resultatsAuthentification(headers = []) {
  const h = headers.find(x => /^authentication-results$/i.test(x.name) && /^\s*mx\.google\.com/i.test(x.value || ''));
  return h ? h.value : '';
}
function expediteurAuthentifie(headers, fromEmail) {
  const v = resultatsAuthentification(headers);
  if (!v) return false;
  if (/dmarc=pass/i.test(v)) return true;
  const domaine = String(fromEmail || '').split('@')[1] || '';
  const m = /dkim=pass[^;]*header\.(?:i|d)=@?([^\s;]+)/i.exec(v);
  if (m && domaine) { const d = m[1].toLowerCase(); return domaine.toLowerCase() === d || domaine.toLowerCase().endsWith('.' + d); }
  return false;
}
function estReponseAutomatique(headers = [], fromEmail = '') {
  const get = (n) => (headers.find(x => x.name.toLowerCase() === n) || {}).value || '';
  if (/auto-(replied|generated)|auto_reply|auto-notified/i.test(get('auto-submitted')) && !/^no$/i.test(get('auto-submitted').trim())) return true;
  if (/bulk|junk|auto_reply|list/i.test(get('precedence'))) return true;
  if (get('x-autoreply') || get('x-autorespond') || get('list-id') || get('x-auto-response-suppress')) return true;
  return /^(no-?reply|noreply|mailer-daemon|postmaster|bounce|notifications?|donotreply)[+@.-]?/i.test(fromEmail);
}

// ── Sortie IA : validation stricte ────────────────────────────────────────────
const reDate = /^(20[2-9]\d)-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/;
function dateOuNull(v) { return typeof v === 'string' && reDate.test(v) && !Number.isNaN(Date.parse(v)) ? v : null; }
function departementOuNull(v) { const s = String(v ?? '').trim().toUpperCase(); return /^(\d{2}|2A|2B|97\d|98\d)$/.test(s) ? s : null; }

function validerFiche(f) {
  if (!f || typeof f !== 'object') return null;
  const sens = SENS.includes(f.sens) ? f.sens : null;
  const categorie = Object.prototype.hasOwnProperty.call(CATEGORIES, f.categorie) ? f.categorie : null;
  const cp = /^\d{5}$/.test(String(f.code_postal ?? '')) ? String(f.code_postal) : null;
  let dep = departementOuNull(f.departement);
  if (!dep && cp) dep = cp.startsWith('97') || cp.startsWith('98') ? cp.slice(0, 3) : cp.slice(0, 2);
  const prix = typeof f.prix === 'number' && Number.isFinite(f.prix) && f.prix >= 0 && f.prix <= 1e7 ? f.prix : null;
  const clamp = (x) => (typeof x === 'number' && Number.isFinite(x) ? Math.min(1, Math.max(0, x)) : 0);
  const tel = typeof f.telephone_affiche === 'string' && /^[+\d][\d .()-]{6,20}$/.test(f.telephone_affiche.trim()) ? f.telephone_affiche.trim() : null;
  let details = {};
  if (f.details && typeof f.details === 'object' && !Array.isArray(f.details)) {
    for (const [k, v] of Object.entries(f.details).slice(0, 12)) {
      if (/^[a-z_]{1,40}$/.test(k) && (typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean')) details[k] = typeof v === 'string' ? tronquer(v, 200) : v;
    }
  }
  const titre = tronquer(f.titre, 90), resume = tronquer(f.resume, 600);
  if (!titre && !resume) return null;
  return {
    sens, categorie, titre, resume,
    ville: tronquer(f.ville, 120) || null, code_postal: cp, departement: dep,
    specialite: tronquer(f.specialite, 120) || null,
    date_debut: dateOuNull(f.date_debut), date_fin: dateOuNull(f.date_fin),
    prix, prix_unite: prix === null ? null : (tronquer(f.prix_unite, 30) || null),
    details, telephone_affiche: tel, reformule: f.reformule === true,
    completude: clamp(f.completude), confiance: clamp(f.confiance),
  };
}
function validerDrapeaux(arr) {
  const out = [];
  for (const d of Array.isArray(arr) ? arr.slice(0, 20) : []) {
    if (!d || typeof d.code !== 'string' || !Object.prototype.hasOwnProperty.call(DRAPEAUX, d.code)) continue;
    // la gravité plancher est imposée par nous : un modèle ne peut pas minimiser un drapeau
    const demandee = GRAVITES.includes(d.gravite) ? d.gravite : 'attention';
    const gravite = GRAVITES.indexOf(demandee) >= GRAVITES.indexOf(DRAPEAUX[d.code]) ? demandee : DRAPEAUX[d.code];
    out.push({ code: d.code, gravite, motif: tronquer(d.motif, 200) });
  }
  return out;
}
function validerSortieExtraction(obj) {
  if (!obj || typeof obj !== 'object' || !Array.isArray(obj.annonces)) return null;
  const annonces = obj.annonces.slice(0, 5).map(validerFiche).filter(Boolean);
  if (!annonces.length) return null;
  return { annonces, drapeaux: validerDrapeaux(obj.drapeaux) };
}
function validerSortieControle(obj) {
  if (!obj || typeof obj !== 'object' || !Array.isArray(obj.drapeaux)) return null;
  return { drapeaux: validerDrapeaux(obj.drapeaux) };
}

// Une reformulation ne doit introduire aucun nombre absent du texte d'origine (dates, prix, numéros…)
const nombres = (s) => new Set((String(s).match(/\d[\d\s.,]*\d|\d/g) || []).flatMap(n => {
  const brut = n.replace(/\s/g, '');
  return [brut.replace(/^0+(?=\d)/, ''), ...brut.split(/[.,]/).map(p => p.replace(/^0+(?=\d)/, '')).filter(Boolean)];
}));
function nombresInventes(origine, fiche) {
  const connus = nombres(origine);
  const produits = nombres(`${fiche.titre || ''} ${fiche.resume || ''}`);
  return [...produits].filter(n => !connus.has(n));
}

// ── Contrôles déterministes ──────────────────────────────────────────────────
function controlerPrix(fiche, fourchettes = {}) {
  if (fiche.prix === null || fiche.prix === undefined) return null;
  if (/%/.test(fiche.prix_unite || '')) return fiche.prix > 100 ? { code: 'loyer_aberrant', gravite: 'attention', motif: `Pourcentage supérieur à 100 (${fiche.prix})` } : null;
  const f = fourchettes[fiche.categorie || 'autre'];
  if (Array.isArray(f) && (fiche.prix < f[0] || fiche.prix > f[1])) {
    return { code: 'loyer_aberrant', gravite: 'attention', motif: `Prix ${fiche.prix} hors de la fourchette habituelle (${f[0]} à ${f[1]})` };
  }
  return null;
}
const horsPerimetre = (fiche, regions = ['IDF'], regionDe) => !!fiche.departement && !regions.includes(regionDe(fiche.departement));

// ── Décision de publication ──────────────────────────────────────────────────
// entrée : fiche validée, drapeaux fusionnés, paramètres, contexte. Sortie : { statut, raison }
function decider({ fiche, drapeaux, params, authentifie, completeurDemande = false, aujourdhui = new Date() }) {
  const manque = [];
  if (!fiche.categorie || !fiche.sens) manque.push('categorie');
  if (!fiche.departement) manque.push('departement');
  if (manque.length && !completeurDemande) return { statut: 'en_attente_complements', raison: 'informations_manquantes', manque };
  if (!fiche.categorie || !fiche.sens) return { statut: 'expiree', raison: 'categorie_introuvable', manque };

  const graves = drapeaux.filter(d => d.gravite !== 'info');
  if (!authentifie) return { statut: 'en_moderation', raison: 'expediteur_non_authentifie' };
  if (graves.length) return { statut: 'en_moderation', raison: graves.map(d => d.code).join(',') };
  if (fiche.confiance < (params.seuil_confiance ?? 0.8)) return { statut: 'en_moderation', raison: 'confiance_insuffisante' };
  const jusqua = params.tout_en_moderation_jusqua;
  if (jusqua && new Date(jusqua + 'T23:59:59Z') >= aujourdhui) return { statut: 'en_moderation', raison: 'periode_de_calibrage' };
  return { statut: 'publiee', raison: 'ok' };
}

// ── Pièces jointes ───────────────────────────────────────────────────────────
const TYPES_PIECES = { 'image/jpeg': 'image', 'image/png': 'image', 'image/webp': 'image', 'application/pdf': 'pdf' };
function typeReel(buf) {
  if (!buf || buf.length < 12) return null;
  if (buf[0] === 0xFF && buf[1] === 0xD8 && buf[2] === 0xFF) return 'image/jpeg';
  if (buf.slice(0, 8).equals(Buffer.from([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A]))) return 'image/png';
  if (buf.slice(0, 4).toString('latin1') === 'RIFF' && buf.slice(8, 12).toString('latin1') === 'WEBP') return 'image/webp';
  if (buf.slice(0, 5).toString('latin1') === '%PDF-') return 'application/pdf';
  return null;
}
// Retire les métadonnées (EXIF/GPS, XMP, commentaires) sans ré-encoder l'image.
function nettoyerJpeg(buf) {
  const sortie = [buf.slice(0, 2)];
  let i = 2;
  while (i + 4 <= buf.length) {
    if (buf[i] !== 0xFF) { sortie.push(buf.slice(i)); return Buffer.concat(sortie); }
    const marqueur = buf[i + 1];
    if (marqueur === 0xDA) { sortie.push(buf.slice(i)); return Buffer.concat(sortie); }   // début des données image
    if (marqueur === 0xD8 || (marqueur >= 0xD0 && marqueur <= 0xD7) || marqueur === 0x01) { sortie.push(buf.slice(i, i + 2)); i += 2; continue; }
    const longueur = buf.readUInt16BE(i + 2);
    if (longueur < 2 || i + 2 + longueur > buf.length) return Buffer.concat([...sortie, buf.slice(i)]);
    const metadonnee = marqueur === 0xE1 || marqueur === 0xED || marqueur === 0xFE || (marqueur >= 0xE3 && marqueur <= 0xEF);
    if (!metadonnee) sortie.push(buf.slice(i, i + 2 + longueur));
    i += 2 + longueur;
  }
  return Buffer.concat([...sortie, buf.slice(i)]);
}
function nettoyerPng(buf) {
  const sortie = [buf.slice(0, 8)];
  let i = 8;
  while (i + 12 <= buf.length) {
    const len = buf.readUInt32BE(i), type = buf.slice(i + 4, i + 8).toString('latin1');
    const fin = i + 12 + len;
    if (fin > buf.length) return Buffer.concat([...sortie, buf.slice(i)]);
    if (!['eXIf', 'tEXt', 'iTXt', 'zTXt', 'tIME'].includes(type)) sortie.push(buf.slice(i, fin));
    i = fin;
    if (type === 'IEND') break;
  }
  return Buffer.concat(sortie);
}
function nettoyerWebp(buf) {
  const morceaux = [];
  let i = 12;
  while (i + 8 <= buf.length) {
    const type = buf.slice(i, i + 4).toString('latin1'), len = buf.readUInt32LE(i + 4);
    const fin = i + 8 + len + (len % 2);
    if (fin > buf.length + 1) return buf;
    let chunk = buf.slice(i, Math.min(fin, buf.length));
    if (type === 'VP8X') { chunk = Buffer.from(chunk); chunk[8] &= ~0x0C; }   // retire les drapeaux EXIF (0x08) et XMP (0x04)
    if (type !== 'EXIF' && type !== 'XMP ') morceaux.push(chunk);
    i = fin;
  }
  const corps = Buffer.concat([Buffer.from('WEBP'), ...morceaux]);
  const tete = Buffer.alloc(8); tete.write('RIFF', 0, 'latin1'); tete.writeUInt32LE(corps.length, 4);
  return Buffer.concat([tete, corps]);
}
function nettoyerImage(buf, mime) {
  try { return mime === 'image/jpeg' ? nettoyerJpeg(buf) : mime === 'image/png' ? nettoyerPng(buf) : mime === 'image/webp' ? nettoyerWebp(buf) : buf; }
  catch { return buf; }
}
function nomFichierSur(nom, mime) {
  const base = String(nom || 'fichier').split(/[\\/]/).pop().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^A-Za-z0-9._-]+/g, '_').replace(/^\.+/, '').slice(0, 60) || 'fichier';
  const ext = { 'image/jpeg': '.jpg', 'image/png': '.png', 'image/webp': '.webp', 'application/pdf': '.pdf' }[mime] || '';
  return base.replace(/\.[A-Za-z0-9]{1,5}$/, '') + ext;
}

// ── Divers ───────────────────────────────────────────────────────────────────
function slug(titre) {
  return String(titre || 'annonce').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60) || 'annonce';
}
function extraitAdresse(from) {
  const m = /<([^<>@\s]+@[^<>\s]+)>/.exec(from || '') || /([^\s<>"',;]+@[^\s<>"',;]+)/.exec(from || '');
  return m ? m[1].trim().toLowerCase() : '';
}
function jetonDansAdresses(valeur = '') {
  const m = /annonce\+([a-f0-9]{32})@/i.exec(valeur);
  return m ? m[1].toLowerCase() : null;
}
function fusionnerDrapeaux(...listes) {
  const vus = new Map();
  for (const l of listes) for (const d of l || []) {
    const p = vus.get(d.code);
    if (!p || GRAVITES.indexOf(d.gravite) > GRAVITES.indexOf(p.gravite)) vus.set(d.code, d);
  }
  return [...vus.values()];
}

module.exports = {
  CATEGORIES, SENS, DEPARTEMENTS_IDF, DRAPEAUX, GRAVITES,
  htmlVersTexte, nettoyerTexte, resultatsAuthentification, expediteurAuthentifie, estReponseAutomatique,
  validerFiche, validerDrapeaux, validerSortieExtraction, validerSortieControle, nombresInventes,
  controlerPrix, horsPerimetre, decider,
  TYPES_PIECES, typeReel, nettoyerImage, nettoyerJpeg, nettoyerPng, nettoyerWebp, nomFichierSur,
  slug, extraitAdresse, jetonDansAdresses, fusionnerDrapeaux, tronquer, retirerControles,
};
