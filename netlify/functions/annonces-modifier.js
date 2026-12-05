const { rateLimit, TOO_MANY } = require('./_security');
const C = require('./_commun');
const R = require('./_annonces-regles');
const LLM = require('./_annonces-llm');
const { sb, enc, journal } = C;

/**
 * POST {annonce_id, titre?, resume?} + Bearer : l'auteur modifie le texte de son annonce.
 * Le texte modifié est recontrôlé (passe de contrôle OpenAI, délai court) : tout drapeau ou indisponibilité
 * renvoie l'annonce en relecture, pour qu'une modification ne contourne pas la modération.
 */
exports.handler = async (event) => {
  if (event.httpMethod === 'OPTIONS') return { statusCode: 204, headers: C.entetes() };
  if (event.httpMethod !== 'POST') return C.json(405, { error: 'Méthode non autorisée' });
  const u = await C.utilisateur(event);
  if (!u) return C.json(401, { error: 'Connexion requise' });
  if (!C.estMembreActif(u)) return C.json(403, { error: 'Réservé aux adhérents actifs' });
  if (!(await rateLimit(event, 'annonces-modifier', 30, 3600, u.user.id))) return { ...TOO_MANY, headers: C.entetes({ 'Retry-After': '600' }) };
  let b; try { b = JSON.parse(event.body || '{}'); } catch { return C.json(400, { error: 'JSON invalide' }); }
  if (!/^[0-9a-f-]{36}$/i.test(String(b.annonce_id))) return C.json(400, { error: 'Annonce invalide' });
  const [a] = await sb('GET', `petites_annonces?id=eq.${enc(b.annonce_id)}&membre_id=eq.${u.membre.id}&select=*&limit=1`);
  if (!a) return C.json(404, { error: 'Annonce introuvable' });
  if (['refusee', 'retiree', 'expiree'].includes(a.statut)) return C.json(409, { error: 'Annonce non modifiable' });
  const titre = b.titre === undefined ? a.titre : R.tronquer(b.titre, 90);
  const resume = b.resume === undefined ? a.resume : R.tronquer(b.resume, 600);
  if (!titre || !resume) return C.json(400, { error: 'Titre et résumé obligatoires' });
  if (titre === a.titre && resume === a.resume) return C.json(200, { ok: true, statut: a.statut, message: 'Aucun changement.' });

  let drapeaux = [];
  try {
    const ctrl = await LLM.controler(`${titre}\n\n${resume}`, [{ ...a, titre, resume }], { timeoutMs: 7000 });
    drapeaux = ctrl.drapeaux.filter(d => d.gravite !== 'info');
  } catch (e) { drapeaux = [{ code: 'analyse_invalide', gravite: 'attention', motif: 'Contrôle indisponible lors de la modification' }]; }
  const enRelecture = a.statut === 'publiee' && drapeaux.length > 0;
  await sb('PATCH', `petites_annonces?id=eq.${a.id}`, { titre, resume, ...(enRelecture ? { statut: 'en_moderation', drapeaux } : {}) });
  await journal(a.id, 'auteur', 'modifier_texte', { en_relecture: enRelecture, drapeaux: drapeaux.map(d => d.code) });
  return C.json(200, { ok: true, statut: enRelecture ? 'en_moderation' : a.statut,
    message: enRelecture ? 'Modification enregistrée. Votre annonce repasse en relecture avant d\'être de nouveau visible.' : 'Modification enregistrée.' });
};
