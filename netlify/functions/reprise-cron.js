const { cronSecret, isSchedulerCall, cronSlot } = require('./_security');

/**
 * Netlify Scheduled Function - déclencheur quotidien des e-mails de reprise des anciens adhérents.
 * La planification (UTC) est déclarée dans netlify.toml : [functions."reprise-cron"] schedule = "30 7 * * *".
 * Fonction légère (limite 30 s) qui invoque la Background Function reprise-envoyer-background (limite 15 min),
 * laquelle ne fait rien tant que la campagne n'a pas été activée dans l'admin.
 */
exports.handler = async (event) => {
  if (!isSchedulerCall(event)) return { statusCode: 403, body: 'Acces refuse' };
  if (!(await cronSlot(event, 'reprise', 3600 * 20))) return { statusCode: 200, body: 'Déjà exécuté sur cette période' };
  const base = process.env.URL || process.env.DEPLOY_PRIME_URL || process.env.DEPLOY_URL;
  if (!base) { console.error('Reprise cron : URL du site introuvable'); return { statusCode: 500 }; }

  await fetch(`${base}/.netlify/functions/reprise-envoyer-background`, {
    method: 'POST',
    headers: { 'x-cron-key': cronSecret(), 'Content-Type': 'application/json' },
    body: '{}',
  }).catch(e => console.error('Reprise cron : échec invocation', e.message));

  return { statusCode: 200, body: 'Envoi reprise déclenché' };
};
