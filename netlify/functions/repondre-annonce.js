const { rateLimit, TOO_MANY } = require('./_security');
const C = require('./_commun');
const M = require('./_annonces-mails');
const R = require('./_annonces-regles');
const { sb, enc, envoyerMail } = C;

/** POST {annonce_id, message} + Bearer : relaie la réponse d'un adhérent à l'auteur (e-mail de l'auteur jamais divulgué). */
exports.handler = async (event) => {
  if (event.httpMethod === 'OPTIONS') return { statusCode: 204, headers: C.entetes() };
  if (event.httpMethod !== 'POST') return C.json(405, { error: 'Méthode non autorisée' });
  const u = await C.utilisateur(event);
  if (!u) return C.json(401, { error: 'Connexion requise' });
  if (!C.estMembreActif(u)) return C.json(403, { error: 'Réservé aux adhérents actifs' });
  if (!(await rateLimit(event, 'repondre-annonce', 20, 3600, u.user.id))) return { ...TOO_MANY, headers: C.entetes({ 'Retry-After': '600' }) };
  let b; try { b = JSON.parse(event.body || '{}'); } catch { return C.json(400, { error: 'JSON invalide' }); }
  const message = R.retirerControles(String(b.message || '')).trim();
  if (message.length < 10) return C.json(400, { error: 'Votre message est trop court.' });
  if (message.length > 1500) return C.json(400, { error: 'Message trop long (1 500 caractères maximum).' });
  if (!/^[0-9a-f-]{36}$/i.test(String(b.annonce_id))) return C.json(400, { error: 'Annonce invalide' });
  const [a] = await sb('GET', `petites_annonces?id=eq.${enc(b.annonce_id)}&statut=eq.publiee&select=id,titre,membre_id&limit=1`);
  if (!a || !a.membre_id) return C.json(404, { error: 'Annonce introuvable' });
  if (a.membre_id === u.membre.id) return C.json(400, { error: 'C\'est votre propre annonce.' });
  // Une même personne ne peut pas écrire plus de 3 fois à la même annonce
  const deja = await sb('GET', `annonces_reponses?annonce_id=eq.${a.id}&de_membre_id=eq.${u.membre.id}&select=id`);
  if (deja.length >= 3) return C.json(429, { error: 'Vous avez déjà écrit plusieurs fois à l\'auteur de cette annonce.' });
  const [auteur] = await sb('GET', `membres?id=eq.${a.membre_id}&select=email&limit=1`);
  if (!auteur) return C.json(404, { error: 'Annonce introuvable' });
  const ok = await envoyerMail({
    to: auteur.email, replyTo: u.membre.email,
    ...M.mailReponse({ prenom: u.membre.prenom, nom: u.membre.nom, titre: a.titre, message, adresseRepondant: u.membre.email }),
  });
  if (!ok) return C.json(502, { error: 'Le message n\'a pas pu être envoyé. Réessayez dans quelques minutes.' });
  await sb('POST', 'annonces_reponses', { annonce_id: a.id, de_membre_id: u.membre.id });   // date seulement, jamais le texte
  return C.json(200, { ok: true, message: 'Votre message a été transmis à l\'auteur.' });
};
