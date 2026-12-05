const { rateLimit, TOO_MANY, cronSecret } = require('./_security');
const C = require('./_commun');
const F = require('./_annonces-flux');

/** POST {texte, diffusion_facebook?, diffusion_whatsapp?} + Bearer : crée une annonce depuis le site (analyse en arrière-plan). */
exports.handler = async (event) => {
  if (event.httpMethod === 'OPTIONS') return { statusCode: 204, headers: C.entetes() };
  if (event.httpMethod !== 'POST') return C.json(405, { error: 'Méthode non autorisée' });
  const u = await C.utilisateur(event);
  if (!u) return C.json(401, { error: 'Connexion requise' });
  if (!C.estMembreActif(u)) return C.json(403, { error: 'Réservé aux adhérents actifs' });
  if (!(await rateLimit(event, 'annonces-creer', 10, 3600, u.user.id))) return { ...TOO_MANY, headers: C.entetes({ 'Retry-After': '600' }) };
  let b; try { b = JSON.parse(event.body || '{}'); } catch { return C.json(400, { error: 'JSON invalide' }); }
  const texte = String(b.texte || '').trim();
  if (texte.length < 30) return C.json(400, { error: 'Décrivez votre annonce en quelques phrases (30 caractères minimum).' });
  if (texte.length > 6000) return C.json(400, { error: 'Texte trop long (6 000 caractères maximum).' });
  const a = await F.creerDepuisSite(u.membre, { texte, diffusion_facebook: b.diffusion_facebook, diffusion_whatsapp: b.diffusion_whatsapp });
  const base = process.env.URL || process.env.DEPLOY_PRIME_URL;
  await fetch(`${base}/.netlify/functions/annonces-traiter-background`, {
    method: 'POST', headers: { 'x-cron-key': cronSecret(), 'Content-Type': 'application/json' }, body: JSON.stringify({ annonce_id: a.id }),
  }).catch(e => console.error('annonces-creer : déclenchement', e.message));
  return C.json(202, { ok: true, statut: 'recue', annonce_id: a.id, message: 'Annonce reçue. Elle est en cours d\'analyse : vous recevrez un e-mail dès qu\'elle est en ligne (en général en quelques minutes).' });
};
