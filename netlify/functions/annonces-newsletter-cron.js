const { cronSecret, isSchedulerCall, cronSlot, isCron } = require('./_security');

/**
 * Planifiée : vendredi 14 h, heure de Paris. Les crons Netlify sont en UTC et l'heure de Paris change (été/hiver) :
 * le déclenchement a lieu à 12 h ET 13 h UTC le vendredi, et seule l'exécution où il est 14 h à Paris continue.
 * cronSlot garantit un seul passage par fenêtre (une semaine).
 */
function heureParis(d = new Date()) {
  const p = new Intl.DateTimeFormat('fr-FR', { timeZone: 'Europe/Paris', weekday: 'short', hour: '2-digit', hour12: false }).formatToParts(d);
  return { jour: p.find(x => x.type === 'weekday').value, heure: Number(p.find(x => x.type === 'hour').value) % 24 };
}
exports.heureParis = heureParis;

exports.handler = async (event) => {
  if (!isSchedulerCall(event)) return { statusCode: 403, body: 'Acces refuse' };
  if (!isCron(event.headers || {})) {
    const { jour, heure } = heureParis();
    if (!/^ven/i.test(jour) || heure !== 14) return { statusCode: 200, body: 'Hors créneau' };
  }
  if (!(await cronSlot(event, 'annonces-newsletter', 6 * 86400))) return { statusCode: 200, body: 'Déjà exécuté sur cette période' };
  const base = process.env.URL || process.env.DEPLOY_PRIME_URL || process.env.DEPLOY_URL;
  if (!base) return { statusCode: 500 };
  await fetch(`${base}/.netlify/functions/annonces-newsletter-background`, {
    method: 'POST', headers: { 'x-cron-key': cronSecret(), 'Content-Type': 'application/json' }, body: '{}',
  }).catch(e => console.error('annonces-newsletter-cron :', e.message));
  return { statusCode: 200, body: 'Lettre déclenchée' };
};
