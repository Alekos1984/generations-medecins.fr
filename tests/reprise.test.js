// Tests de la reprise des anciens adhérents : node --test tests/reprise.test.js (aucune dépendance)
const test = require('node:test');
const assert = require('node:assert/strict');

process.env.SUPABASE_URL = 'https://exemple.supabase.co';
process.env.SUPABASE_SERVICE_ROLE_KEY = 'cle-service';
process.env.SUPABASE_ANON_KEY = 'cle-anon';
process.env.ACTIVATION_TOKEN_SECRET = 'secret-de-test';
process.env.BREVO_API_KEY = 'brevo';
process.env.SENDER_EMAIL = 'newsletter@generations-medecins.fr';
process.env.URL = 'https://generations-medecins.fr';

const { signer, verifier } = require('../netlify/functions/_commun');
const { __test: imp } = require('../netlify/functions/reprise-import');
const act = require('../netlify/functions/_activation');
const activer = require('../netlify/functions/activer-compte');

const texte = (html) => html.replace(/&#39;/g, "'").replace(/&amp;/g, '&');
const reponse = (corps, statut = 200) => new Response(JSON.stringify(corps), { status: statut, headers: { 'content-type': 'application/json' } });

// ── CSV ──────────────────────────────────────────────────────────────────────
test('CSV : BOM, séparateur point-virgule, guillemets et retours à la ligne', () => {
  const t = '﻿E-mail;Nom;Prénom\r\na@x.fr;"Dupont; fils";Zoé\r\nb@x.fr;"Le ""Grand""";"Jean\nPierre"\r\n';
  const l = imp.parseCsv(t);
  assert.equal(l.length, 3);
  assert.deepEqual(l[0], ['E-mail', 'Nom', 'Prénom']);
  assert.equal(l[1][1], 'Dupont; fils');
  assert.equal(l[2][1], 'Le "Grand"');
  assert.equal(l[2][2], 'Jean\nPierre');
});

test('CSV : séparateur virgule par défaut, dernière ligne sans saut de ligne', () => {
  const l = imp.parseCsv('email,nom\na@x.fr,Dupont');
  assert.deepEqual(l, [['email', 'nom'], ['a@x.fr', 'Dupont']]);
});

test("En-têtes : insensibles à la casse et aux accents", () => {
  assert.equal(imp.normaliserEntete('E-mail'), 'email');
  assert.equal(imp.normaliserEntete('MAIL'), 'email');
  assert.equal(imp.normaliserEntete('Prénom'), 'prenom');
  assert.equal(imp.normaliserEntete(' Spécialité '), 'specialite');
  assert.equal(imp.normaliserEntete('CP'), 'code_postal');
  assert.equal(imp.normaliserEntete('Code postal'), 'code_postal');
  assert.equal(imp.normaliserEntete('Date d\'adhésion'), 'date_adhesion');
  assert.equal(imp.normaliserEntete('Téléphone'), null);
});

// ── Validations ──────────────────────────────────────────────────────────────
test('Analyse : invalides, doublons, déjà inscrits, RPPS', () => {
  const csv = [
    'Email;Nom;Prénom;RPPS;CP',
    'a@x.fr;Dupont;Zoé;10001234567;75011',          // valide
    'A@X.FR;Dupont;Zoé;;',                           // doublon (casse)
    'pas-un-mail;Martin;Luc;;',                      // invalide
    ';;;;',                                          // ligne vide
    'c@x.fr;Durand;Eva;123;7501',                    // RPPS invalide, CP invalide
    'd@x.fr;Petit;Max;10001234567;',                 // RPPS en double (fichier)
    'e@x.fr;Roux;Ana;10009999999;',                  // RPPS déjà en base
    'f@x.fr;Blanc;Tom;;',                            // déjà inscrit
  ].join('\n');
  const existants = { emails: new Set(['f@x.fr']), rpps: new Set(['10009999999']) };
  const { resume, anomalies, fiches } = imp.analyser(imp.parseCsv(csv), existants);
  assert.equal(resume.lignes, 8);
  assert.equal(resume.valides, 4);               // a, c, d, e
  assert.equal(resume.doublons, 1);
  assert.equal(resume.invalides, 2);             // adresse invalide + ligne vide
  assert.equal(resume.deja_inscrits, 1);
  assert.equal(resume.rpps_en_double, 2);
  assert.equal(resume.rpps_invalides, 1);
  const parEmail = Object.fromEntries(fiches.map(f => [f.email, f]));
  assert.equal(parEmail['a@x.fr'].rpps, '10001234567');
  assert.equal(parEmail['a@x.fr'].code_postal, '75011');
  assert.equal(parEmail['c@x.fr'].rpps, null);
  assert.equal(parEmail['c@x.fr'].code_postal, null);
  assert.equal(parEmail['d@x.fr'].rpps, null);
  assert.equal(parEmail['e@x.fr'].rpps, null);
  assert.equal(parEmail['a@x.fr'].prenom, 'Zoé');
  // aucune donnée personnelle dans les anomalies
  for (const a of anomalies) { assert.deepEqual(Object.keys(a).sort(), ['ligne', 'probleme']); assert.doesNotMatch(a.probleme, /@/); }
});

test('Analyse : seul l\'e-mail est obligatoire, nom et prénom par défaut', () => {
  const { fiches, resume } = imp.analyser(imp.parseCsv('mail\nz@x.fr'));
  assert.equal(resume.valides, 1);
  assert.equal(fiches[0].prenom, 'À compléter');
  assert.equal(fiches[0].nom, 'À compléter');
});

test('Analyse : fichier sans colonne e-mail refusé', () => {
  const { anomalies, fiches } = imp.analyser(imp.parseCsv('nom;prenom\nA;B'));
  assert.equal(fiches.length, 0);
  assert.match(anomalies[0].probleme, /e-mail/);
});

test('Date d\'adhésion : formats ISO et français, dates impossibles refusées', () => {
  assert.equal(imp.dateIso('2019-03-04'), '2019-03-04');
  assert.equal(imp.dateIso('4/3/2019'), '2019-03-04');
  assert.equal(imp.dateIso('31/02/2019'), null);
  assert.equal(imp.dateIso('hier'), null);
});

// ── Jetons ───────────────────────────────────────────────────────────────────
test('Jeton : valide, expiré, falsifié, secret différent', () => {
  const ok = signer('ACTIVATION_TOKEN_SECRET', { m: 'abc', n: 'n1' }, 60);
  assert.equal(verifier('ACTIVATION_TOKEN_SECRET', ok).m, 'abc');
  assert.equal(verifier('ACTIVATION_TOKEN_SECRET', signer('ACTIVATION_TOKEN_SECRET', { m: 'abc' }, -5)), null);
  const [corps, sig] = ok.split('.');
  const falsifie = Buffer.from(JSON.stringify({ m: 'autre', n: 'n1', exp: 9999999999 })).toString('base64url') + '.' + sig;
  assert.equal(verifier('ACTIVATION_TOKEN_SECRET', falsifie), null);
  assert.equal(verifier('ACTIVATION_TOKEN_SECRET', 'n-importe-quoi'), null);
  process.env.AUTRE_SECRET = 'autre';
  assert.equal(verifier('AUTRE_SECRET', ok), null);
});

test('Jeton d\'activation : nonce périmé refusé, nonce courant accepté, jeton de désinscription refusé', async () => {
  const vrai = global.fetch;
  try {
    global.fetch = async (url) => String(url).includes('reprise_invitations') ? reponse([{ nonce: 'courant' }]) : reponse([]);
    const bon = signer('ACTIVATION_TOKEN_SECRET', { m: 'm1', n: 'courant' }, 60);
    const perime = signer('ACTIVATION_TOKEN_SECRET', { m: 'm1', n: 'ancien' }, 60);
    const desinsc = signer('ACTIVATION_TOKEN_SECRET', { m: 'm1', u: 1 }, 60);
    assert.deepEqual(await act.verifierJetonActivation(bon), { membreId: 'm1', nonce: 'courant' });
    assert.equal(await act.verifierJetonActivation(perime), null);
    assert.equal(await act.verifierJetonActivation(desinsc), null);
    assert.equal(act.verifierJetonDesinscription(desinsc).membreId, 'm1');
    assert.equal(act.verifierJetonDesinscription(bon), null);
  } finally { global.fetch = vrai; }
});

test('lienActivation : jeton signé avec le nonce de la fiche', async () => {
  const vrai = global.fetch;
  try {
    global.fetch = async () => reponse([{ membre_id: 'm9', nonce: 'nn' }]);
    const lien = await act.lienActivation('m9');
    assert.match(lien, /^https:\/\/generations-medecins\.fr\/\.netlify\/functions\/activer-compte\?t=/);
    const jeton = decodeURIComponent(lien.split('t=')[1]);
    const c = verifier('ACTIVATION_TOKEN_SECRET', jeton);
    assert.equal(c.m, 'm9'); assert.equal(c.n, 'nn');
    assert.ok(c.exp - Math.floor(Date.now() / 1000) > 59 * 24 * 3600);
  } finally { global.fetch = vrai; }
});

// ── Contenu des e-mails ──────────────────────────────────────────────────────
test('E-mails : textes de reprise, relance 1 et relance 2', () => {
  const base = { prenom: 'Zoé', lien: 'https://x/lien', lienDesinscription: 'https://x/desinsc' };
  const m0 = act.contenuMailReprise({ ...base, relance: 0 });
  assert.equal(m0.subject, 'Notre site fait peau neuve ! Votre espace adhérent vous attend 🎉');
  assert.match(texte(m0.html), /Bonjour Zoé 👋/);
  assert.match(texte(m0.html), /Un clic suffit pour l'activer/);
  assert.match(texte(m0.html), /valable 60 jours/);
  assert.match(texte(m0.html), /href="https:\/\/x\/desinsc"/);
  const m1 = act.contenuMailReprise({ ...base, relance: 1 });
  assert.equal(m1.subject, "Votre espace Générations Médecins n'attend plus que vous");
  assert.match(texte(m1.html), /nous ne vous relancerons qu'une dernière fois/);
  const m2 = act.contenuMailReprise({ ...base, relance: 2 });
  assert.equal(m2.subject, 'Dernier rappel : activez votre compte Générations Médecins');
  assert.match(texte(m2.html), /C'est notre dernier message à ce sujet/);
  assert.match(act.contenuMailReprise({ ...base, prenom: 'À compléter' }).html, /Bonjour 👋/);
  // Consigne du bureau : jamais « Jeunes Médecins » sans « Île-de-France » ; gratuité affirmée
  assert.doesNotMatch(texte(m0.html), /Jeunes Médecins(?! Île-de-France)/);
  assert.match(texte(m0.html), /Générations Médecins Île-de-France est gratuit/);
});

// ── Neutralité de la demande de nouveau lien ─────────────────────────────────
function simulerBase({ fiche }) {
  const envois = [];
  global.fetch = async (url, opts = {}) => {
    const u = String(url);
    if (u.includes('/rpc/check_rate_limit')) return reponse(true);
    if (u.includes('/rest/v1/membres?email=')) return reponse(fiche ? [{ id: 'm1', prenom: 'Zoé' }] : []);
    if (u.includes('/rest/v1/reprise_invitations?membre_id') && (opts.method || 'GET') === 'GET') return reponse([{ membre_id: 'm1', nonce: 'nn', desinscrit: false }]);
    if (u.includes('api.brevo.com')) { envois.push(JSON.parse(opts.body)); return reponse({ messageId: 'x' }); }
    return reponse([]);
  };
  return envois;
}
const evenement = (email, json = true) => ({
  httpMethod: 'POST', headers: { 'content-type': json ? 'application/json' : 'application/x-www-form-urlencoded', accept: json ? 'application/json' : 'text/html', 'x-nf-client-connection-ip': '1.2.3.4' },
  body: json ? JSON.stringify({ email }) : `email=${encodeURIComponent(email)}`,
});

test('Demande de lien : réponse identique que la fiche existe ou non, e-mail envoyé seulement si elle existe', async () => {
  const vrai = global.fetch;
  try {
    let envois = simulerBase({ fiche: true });
    const avec = await activer.handler(evenement('docteur@x.fr'));
    assert.equal(envois.length, 1);
    assert.equal(envois[0].to[0].email, 'docteur@x.fr');
    envois = simulerBase({ fiche: false });
    const sans = await activer.handler(evenement('inconnu@x.fr'));
    assert.equal(envois.length, 0);
    assert.equal(avec.statusCode, sans.statusCode);
    assert.equal(avec.body, sans.body);
    assert.match(avec.body, /Si un dossier existe pour cette adresse/);
    // adresse invalide : même réponse, rien d'envoyé
    envois = simulerBase({ fiche: true });
    const invalide = await activer.handler(evenement('pas-une-adresse'));
    assert.equal(invalide.body, avec.body);
    assert.equal(envois.length, 0);
    // formulaire HTML : même message
    simulerBase({ fiche: false });
    const html = await activer.handler(evenement('inconnu@x.fr', false));
    assert.equal(html.statusCode, 200);
    assert.match(html.body, /Si un dossier existe pour cette adresse/);
  } finally { global.fetch = vrai; }
});

test('Demande de lien : au-delà de 3 demandes par jour pour une adresse, la réponse reste identique mais rien n\'est envoyé', async () => {
  const vrai = global.fetch;
  try {
    const envois = [];
    global.fetch = async (url, opts = {}) => {
      const u = String(url);
      if (u.includes('/rpc/check_rate_limit')) { const k = JSON.parse(opts.body).p_key; return reponse(!k.startsWith('activer-email:')); }
      if (u.includes('api.brevo.com')) { envois.push(1); return reponse({}); }
      return reponse([{ id: 'm1', prenom: 'Zoé' }]);
    };
    const r = await activer.handler(evenement('docteur@x.fr'));
    assert.equal(r.statusCode, 200);
    assert.match(r.body, /Si un dossier existe/);
    assert.equal(envois.length, 0);
  } finally { global.fetch = vrai; }
});
