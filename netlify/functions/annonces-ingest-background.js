const { isCron } = require('./_security');
const C = require('./_commun');
const gm = require('./_annonces-gmail');
const F = require('./_annonces-flux');

/**
 * Fonction d'arrière-plan : relève de la boîte annonce@ (API Gmail), traitement de chaque message, puis
 * libération des annonces en attente de compte (compte activé entre-temps) et gestion des échéances.
 * Appel autorisé : planificateur (x-cron-key) ou super-admin (bouton « Relever la boîte maintenant »).
 */
exports.handler = async (event) => {
  const u = isCron(event.headers || {}) ? { cron: true } : await C.utilisateur(event);
  if (!u || (!u.cron && !C.estSuperAdmin(u))) return { statusCode: 403, body: 'Acces refuse' };
  const bilan = { messages: 0, resultats: {}, attentes: null, erreurs: 0 };
  try {
    if (process.env.GMAIL_REFRESH_TOKEN) {
      const token = await gm.jetonAcces();
      const ids = await gm.listerNonTraites(token);
      for (const id of ids) {
        try { const res = await F.traiterEmail(gm, token, id); bilan.resultats[res] = (bilan.resultats[res] || 0) + 1; bilan.messages++; }
        catch (e) { bilan.erreurs++; console.error('Message', id, ':', e.message); }
      }
    } else console.error('annonces-ingest : GMAIL_REFRESH_TOKEN absent, relève ignorée');
    bilan.attentes = await F.gererAttentes();
  } catch (e) { console.error('annonces-ingest :', e.message); bilan.erreurs++; }
  console.log('annonces-ingest bilan', JSON.stringify(bilan));
  return { statusCode: 202 };
};
