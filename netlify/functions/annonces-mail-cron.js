const { cronSecret, isSchedulerCall, cronSlot } = require('./_security');

/**
 * Fonction planifiée (toutes les 5 minutes, voir netlify.toml) : relève la boîte annonce@ via la fonction
 * d'arrière-plan (limite 30 s côté planifiée, 15 min côté arrière-plan). Même schéma que newsletter-cron.js.
 */
exports.handler = async (event) => {
  if (!isSchedulerCall(event)) return { statusCode: 403, body: 'Acces refuse' };
  if (!(await cronSlot(event, 'annonces-mail', 240))) return { statusCode: 200, body: 'Déjà exécuté sur cette période' };
  const base = process.env.URL || process.env.DEPLOY_PRIME_URL || process.env.DEPLOY_URL;
  if (!base) { console.error('annonces-mail-cron : URL du site introuvable'); return { statusCode: 500 }; }
  await fetch(`${base}/.netlify/functions/annonces-ingest-background`, {
    method: 'POST', headers: { 'x-cron-key': cronSecret(), 'Content-Type': 'application/json' }, body: '{}',
  }).catch(e => console.error('annonces-mail-cron : échec invocation', e.message));
  return { statusCode: 200, body: 'Relève déclenchée' };
};
