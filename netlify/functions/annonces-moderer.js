const { rateLimit, TOO_MANY } = require('./_security');
const C = require('./_commun');
const R = require('./_annonces-regles');
const M = require('./_annonces-mails');
const F = require('./_annonces-flux');
const { sb, enc, journal, envoyerMail } = C;

/**
 * POST + Bearer admin : {annonce_id, action:'publier'|'refuser'|'supprimer', motif?, titre?, resume?}
 *                    ou {action:'diffusion_faite', diffusion_id}
 */
exports.handler = async (event) => {
  if (event.httpMethod === 'OPTIONS') return { statusCode: 204, headers: C.entetes() };
  if (event.httpMethod !== 'POST') return C.json(405, { error: 'Méthode non autorisée' });
  const u = await C.utilisateur(event);
  if (!u) return C.json(401, { error: 'Connexion requise' });
  if (!C.estAdmin(u)) return C.json(403, { error: 'Réservé aux administrateurs' });
  if (!(await rateLimit(event, 'annonces-moderer', 200, 3600, u.user.id))) return { ...TOO_MANY, headers: C.entetes({ 'Retry-After': '600' }) };
  let b; try { b = JSON.parse(event.body || '{}'); } catch { return C.json(400, { error: 'JSON invalide' }); }
  const acteur = `admin:${u.user.id}`;

  if (b.action === 'diffusion_faite') {
    if (!/^[0-9a-f-]{36}$/i.test(String(b.diffusion_id))) return C.json(400, { error: 'Diffusion invalide' });
    await sb('PATCH', `annonces_diffusions?id=eq.${enc(b.diffusion_id)}`, { statut: 'manuelle' });
    return C.json(200, { ok: true, message: 'Marquée comme publiée.' });
  }
  if (!/^[0-9a-f-]{36}$/i.test(String(b.annonce_id))) return C.json(400, { error: 'Annonce invalide' });
  const [a] = await sb('GET', `petites_annonces?id=eq.${enc(b.annonce_id)}&select=*&limit=1`);
  if (!a) return C.json(404, { error: 'Annonce introuvable' });

  if (b.action === 'publier') {
    const modifs = {};
    if (typeof b.titre === 'string' && b.titre.trim()) modifs.titre = R.tronquer(b.titre, 90);
    if (typeof b.resume === 'string' && b.resume.trim()) modifs.resume = R.tronquer(b.resume, 600);
    if (!(modifs.titre || a.titre) || !(modifs.resume || a.resume)) return C.json(400, { error: 'Titre et résumé requis pour publier.' });
    if (!a.membre_id) return C.json(409, { error: 'Cette annonce n\'a pas encore de compte rattaché : publication impossible.' });
    await F.publier(a.id, acteur, modifs);
    return C.json(200, { ok: true, message: 'Annonce publiée.' });
  }
  if (b.action === 'refuser') {
    const motif = R.tronquer(b.motif, 300);
    if (!motif) return C.json(400, { error: 'Un motif est obligatoire.' });
    await sb('PATCH', `petites_annonces?id=eq.${a.id}`, { statut: 'refusee', raison_refus: motif });
    await journal(a.id, acteur, 'refuser', { motif });
    const dest = await F.destinataire(a);
    if (dest) await envoyerMail({ to: dest.email, ...M.mailRefus({ prenom: dest.prenom, motif }) });
    return C.json(200, { ok: true, message: 'Annonce refusée, l\'auteur a été prévenu.' });
  }
  if (b.action === 'supprimer') {
    await F.supprimerPieces(a.id);
    await sb('PATCH', `petites_annonces?id=eq.${a.id}`, { statut: 'retiree', texte_origine: null });
    await journal(a.id, acteur, 'supprimer');
    return C.json(200, { ok: true, message: 'Annonce supprimée.' });
  }
  return C.json(400, { error: 'Action inconnue' });
};
