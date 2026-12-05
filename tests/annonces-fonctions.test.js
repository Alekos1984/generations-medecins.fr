const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const FN = path.join(__dirname, '..', 'netlify', 'functions');
const { creer } = require('./_faux-supabase');

Object.assign(process.env, { SUPABASE_URL: 'https://x.supabase.co', SUPABASE_SERVICE_ROLE_KEY: 'srk', SUPABASE_ANON_KEY: 'anon', BREVO_API_KEY: 'b', SENDER_EMAIL: 'n@generations-medecins.fr',
  ANTHROPIC_API_KEY: 'a', OPENAI_API_KEY: 'o', URL: 'https://generations-medecins.fr', ANNONCES_TOKEN_SECRET: 'secret-test', NEWSLETTER_LIST_ID: '3', CRON_SECRET: 'cron', ADMIN_EMAIL: 'bureau@x.fr' });
const charger = (nom) => { for (const k of Object.keys(require.cache)) if (k.startsWith(FN)) delete require.cache[k]; return require(path.join(FN, nom)); };
const ev = (corps, jwt, extra = {}) => ({ httpMethod: 'POST', headers: jwt ? { authorization: `Bearer ${jwt}` } : {}, body: typeof corps === 'string' ? corps : JSON.stringify(corps), ...extra });
function base() {
  const faux = creer({ extraction: () => ({ annonces: [], drapeaux: [] }) }); global.fetch = faux.fetch;
  faux.tables.membres.push(
    { id: 'mA', email: 'alice@x.fr', prenom: 'Alice', nom: 'A', statut: 'actif', user_id: 'u-alice' },
    { id: 'mB', email: 'bob@x.fr', prenom: 'Bob', nom: 'B', statut: 'actif', user_id: 'u-bob' },
    { id: 'mC', email: 'carl@x.fr', prenom: 'Carl', nom: 'C', statut: 'en_attente', user_id: 'u-carl' });
  faux.tables.admins.push({ user_id: 'u-admin', role: 'admin' }, { user_id: 'u-super', role: 'super_admin' });
  faux.tables.petites_annonces.push({ id: 'aaaaaaaa-0000-4000-8000-000000000001', membre_id: 'mA', statut: 'publiee', titre: 'Cabinet à louer', resume: 'Beau cabinet', categorie: 'location_cabinet', sens: 'offre', departement: '75', publiee_le: new Date().toISOString(), derniere_relance_le: new Date().toISOString(), bidon: false });
  return faux;
}

test('répondre : relais sans divulguer l\'adresse de l\'auteur, limites, droits', async () => {
  const faux = base(); const { handler } = charger('repondre-annonce.js');
  assert.equal((await handler(ev({ annonce_id: 'aaaaaaaa-0000-4000-8000-000000000001', message: 'Bonjour, je suis intéressé.' }, null))).statusCode, 401);
  assert.equal((await handler(ev({ annonce_id: 'aaaaaaaa-0000-4000-8000-000000000001', message: 'Bonjour, je suis intéressé.' }, 'u-carl'))).statusCode, 403);   // compte non actif
  assert.equal((await handler(ev({ annonce_id: 'aaaaaaaa-0000-4000-8000-000000000001', message: 'Bonjour, je suis intéressé.' }, 'u-alice'))).statusCode, 400);   // sa propre annonce
  const r = await handler(ev({ annonce_id: 'aaaaaaaa-0000-4000-8000-000000000001', message: 'Bonjour, je suis intéressé par votre cabinet.' }, 'u-bob'));
  assert.equal(r.statusCode, 200); assert.ok(!r.body.includes('alice@x.fr'));
  assert.equal(faux.mails.length, 1); assert.deepEqual(faux.mails[0].to, ['alice@x.fr']); assert.equal(faux.mails[0].replyTo, 'bob@x.fr');
  assert.equal(faux.tables.annonces_reponses.length, 1); assert.ok(!JSON.stringify(faux.tables.annonces_reponses).includes('intéressé'));   // pas de texte conservé
  for (let i = 0; i < 2; i++) await handler(ev({ annonce_id: 'aaaaaaaa-0000-4000-8000-000000000001', message: 'Bonjour, je relance mon message.' }, 'u-bob'));
  assert.equal((await handler(ev({ annonce_id: 'aaaaaaaa-0000-4000-8000-000000000001', message: 'Bonjour, encore moi, désolé.' }, 'u-bob'))).statusCode, 429);
});
test('modérer : réservé aux admins ; publier, refuser avec motif, supprimer', async () => {
  const faux = base(); const { handler } = charger('annonces-moderer.js');
  faux.tables.petites_annonces.push({ id: 'aaaaaaaa-0000-4000-8000-000000000002', membre_id: 'mB', statut: 'en_moderation', titre: 'Annonce douteuse', resume: 'Texte', categorie: 'autre', sens: 'offre' });
  assert.equal((await handler(ev({ annonce_id: 'aaaaaaaa-0000-4000-8000-000000000002', action: 'publier' }, 'u-bob'))).statusCode, 403);
  assert.equal((await handler(ev({ annonce_id: 'aaaaaaaa-0000-4000-8000-000000000002', action: 'refuser' }, 'u-admin'))).statusCode, 400);   // motif obligatoire
  assert.equal((await handler(ev({ annonce_id: 'aaaaaaaa-0000-4000-8000-000000000002', action: 'refuser', motif: 'Publicité commerciale' }, 'u-admin'))).statusCode, 200);
  const a = faux.tables.petites_annonces.find(x => x.id === 'aaaaaaaa-0000-4000-8000-000000000002'); assert.equal(a.statut, 'refusee');
  assert.ok(faux.mails.some(m => m.to[0] === 'bob@x.fr' && /pas pu être publiée/.test(m.subject) && /Publicité commerciale/.test(m.html)));
  a.statut = 'en_moderation';
  assert.equal((await handler(ev({ annonce_id: 'aaaaaaaa-0000-4000-8000-000000000002', action: 'publier', titre: 'Titre corrigé' }, 'u-admin'))).statusCode, 200);
  assert.equal(a.statut, 'publiee'); assert.equal(a.titre, 'Titre corrigé');
  assert.equal((await handler(ev({ annonce_id: 'aaaaaaaa-0000-4000-8000-000000000002', action: 'supprimer' }, 'u-admin'))).statusCode, 200); assert.equal(a.statut, 'retiree'); assert.equal(a.texte_origine, null);
});
test('liens de relance : GET ne change rien, POST exécute, jeton falsifié refusé', async () => {
  const faux = base(); const C = charger('_commun.js'); const { handler } = charger('annonces-action.js');
  const jeton = C.signer('ANNONCES_TOKEN_SECRET', { a: 'aaaaaaaa-0000-4000-8000-000000000001', k: 'retirer' }, 3600);
  const get = await handler({ httpMethod: 'GET', headers: {}, queryStringParameters: { t: jeton } });
  assert.equal(get.statusCode, 200); assert.match(get.body, /<form method="post"/); assert.equal(faux.tables.petites_annonces[0].statut, 'publiee');   // l'antivirus d'une messagerie ne retire rien
  assert.equal((await handler({ httpMethod: 'GET', headers: {}, queryStringParameters: { t: jeton.slice(0, -3) + 'abc' } })).statusCode, 400);
  const post = await handler({ httpMethod: 'POST', headers: {}, body: 't=' + encodeURIComponent(jeton) });
  assert.equal(post.statusCode, 200); assert.equal(faux.tables.petites_annonces[0].statut, 'retiree');
});
test('lien « oui » : remet en ligne une annonce suspendue par relance, pas par la modération', async () => {
  const faux = base(); const C = charger('_commun.js'); const { handler } = charger('annonces-action.js');
  const a = faux.tables.petites_annonces[0]; Object.assign(a, { statut: 'suspendue', suspendue_par: 'moderation' });
  const jeton = C.signer('ANNONCES_TOKEN_SECRET', { a: 'aaaaaaaa-0000-4000-8000-000000000001', k: 'oui' }, 3600);
  assert.equal((await handler({ httpMethod: 'POST', headers: {}, body: 't=' + encodeURIComponent(jeton) })).statusCode, 409);
  a.suspendue_par = 'relance';
  assert.equal((await handler({ httpMethod: 'POST', headers: {}, body: 't=' + encodeURIComponent(jeton) })).statusCode, 200); assert.equal(a.statut, 'publiee');
});
test('lettre hebdomadaire : rien à envoyer → pas de campagne ; sinon une campagne, une seule fois', async () => {
  const faux = base(); faux.tables.annonces_parametres.push({ cle: 'regions_actives', valeur: ['IDF'] });
  const { handler } = charger('annonces-newsletter-background.js');
  const appels = []; const f0 = global.fetch; global.fetch = async (u, o) => { if (String(u).includes('emailCampaigns')) appels.push(u); return f0(u, o); };
  const cron = { headers: { 'x-cron-key': 'cron' }, httpMethod: 'POST', body: '{}' };
  faux.tables.petites_annonces[0].publiee_le = new Date(Date.now() - 20 * 86400000).toISOString();   // ancienne
  await handler(cron);
  assert.equal(appels.length, 0); assert.equal(faux.tables.annonces_newsletters[0].statut, 'ignoree');
  faux.tables.petites_annonces.push({ id: 'aaaaaaaa-0000-4000-8000-000000000009', membre_id: 'mB', statut: 'publiee', titre: 'Remplacement', resume: 'r', categorie: 'remplacement', sens: 'recherche', departement: '92', publiee_le: new Date().toISOString(), diffusion_whatsapp: true, bidon: false });
  await handler(cron);
  assert.equal(appels.length, 2);   // création + envoi
  const nl = faux.tables.annonces_newsletters.find(n => n.statut === 'envoyee'); assert.equal(nl.nb_annonces, 1);
  assert.equal(faux.tables.annonces_diffusions[0].canal, 'whatsapp'); assert.equal(faux.tables.annonces_diffusions[0].statut, 'a_faire');
  assert.ok(!/@/.test(faux.tables.annonces_diffusions[0].texte), 'la diffusion publique ne contient aucune adresse e-mail');
  await handler(cron); assert.equal(appels.length, 2, 'pas de second envoi le même jour');
  assert.equal((await handler({ headers: {}, httpMethod: 'POST', body: '{}' })).statusCode, 403);
});
test('lettre hebdomadaire : créneau 14 h Paris, vendredi seulement', () => {
  const { heureParis } = charger('annonces-newsletter-cron.js');
  const hiver = heureParis(new Date('2026-12-04T13:00:00Z')), ete = heureParis(new Date('2026-07-03T12:00:00Z')), faux = heureParis(new Date('2026-12-04T12:00:00Z'));
  assert.deepEqual([/^ven/i.test(hiver.jour), hiver.heure], [true, 14]); assert.deepEqual([/^ven/i.test(ete.jour), ete.heure], [true, 14]); assert.equal(faux.heure, 13);
});
test('teaser public : titre seulement, jamais le contenu ni l\'auteur ; plan du site', async () => {
  const faux = base(); faux.tables.annonces_apercu.push({ id: '11111111-2222-3333-4444-555555555555', sens: 'offre', categorie: 'remplacement', titre: 'Remplacement pédiatre', departement: '75', date_publication: '2026-12-01' });
  const { handler } = charger('annonce-public.js');
  const r = await handler({ queryStringParameters: { p: '11111111-2222-3333-4444-555555555555-remplacement-pediatre' } });
  assert.equal(r.statusCode, 200); assert.match(r.body, /Remplacement pédiatre/); assert.match(r.body, /isAccessibleForFree/); assert.doesNotMatch(r.body, /alice|@x\.fr/i);
  assert.equal((await handler({ queryStringParameters: { p: '99999999-2222-3333-4444-555555555555-x' } })).statusCode, 404);
  const sm = await handler({ queryStringParameters: { sitemap: '1' } }); assert.match(sm.body, /annonces\/11111111-2222-3333-4444-555555555555-remplacement-pediatre/);
});
test('création depuis le site : adhérents actifs seulement, texte borné', async () => {
  const faux = base(); const { handler } = charger('annonces-creer.js');
  assert.equal((await handler(ev({ texte: 'x'.repeat(50) }, 'u-carl'))).statusCode, 403);
  assert.equal((await handler(ev({ texte: 'trop court' }, 'u-bob'))).statusCode, 400);
  const r = await handler(ev({ texte: 'Je propose un remplacement de pédiatre à Paris en juillet. '.repeat(2), diffusion_facebook: true }, 'u-bob'));
  assert.equal(r.statusCode, 202);
  const a = faux.tables.petites_annonces.find(x => x.source === 'site' && x.membre_id === 'mB'); assert.ok(a); assert.equal(a.statut, 'recue'); assert.equal(a.diffusion_facebook, true); assert.equal(a.diffusion_whatsapp, false);
});

test('activation : ouvrir le lien (GET) ne crée aucun compte ; seule la confirmation (POST) le fait', async () => {
  const faux = base(); process.env.ACTIVATION_TOKEN_SECRET = 'secret-act';
  faux.tables.membres.push({ id: 'mR', email: 'ancien@x.fr', prenom: 'Rémi', nom: 'R', statut: 'actif', user_id: null, origine: 'reprise_jm' });
  faux.tables.reprise_invitations.push({ membre_id: 'mR', nonce: 'n0' });
  let comptesCrees = 0; const f0 = global.fetch;
  global.fetch = async (u, o) => {
    const url = new URL(u);
    if (url.pathname === '/auth/v1/admin/users') { comptesCrees++; return { ok: true, status: 200, json: async () => ({ id: 'u-ancien' }), text: async () => '{}' }; }
    if (url.pathname === '/auth/v1/admin/generate_link') return { ok: true, status: 200, json: async () => ({ action_link: 'https://x.supabase.co/auth/v1/verify?token=abc', id: 'u-ancien' }), text: async () => '{}' };
    return f0(u, o);
  };
  const { lienActivation } = charger('_activation.js'); const { handler } = charger('activer-compte.js');
  const lien = await lienActivation('mR'); const t = new URL(lien).searchParams.get('t');
  const get = await handler({ httpMethod: 'GET', headers: {}, queryStringParameters: { t } });
  assert.equal(get.statusCode, 200); assert.match(get.body, /method="POST"/); assert.equal(comptesCrees, 0);
  const post = await handler({ httpMethod: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: 't=' + encodeURIComponent(t) });
  assert.equal(post.statusCode, 302); assert.match(post.headers.Location, /verify\?token=abc/); assert.equal(comptesCrees, 1);
  assert.equal(faux.tables.membres.find(m => m.id === 'mR').user_id, 'u-ancien');
  assert.ok(faux.tables.reprise_invitations[0].active_le);
});
