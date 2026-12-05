const { isSchedulerCall, cronSlot } = require('./_security');
const F = require('./_annonces-flux');

/** Planifiée (quotidienne) : relances « toujours d'actualité ? », suspension après trop de relances sans réponse. */
exports.handler = async (event) => {
  if (!isSchedulerCall(event)) return { statusCode: 403, body: 'Acces refuse' };
  if (!(await cronSlot(event, 'annonces-relances', 72000))) return { statusCode: 200, body: 'Déjà exécuté sur cette période' };
  try { const bilan = await F.relancerAuteurs(); console.log('annonces-relances', JSON.stringify(bilan)); return { statusCode: 200, body: JSON.stringify(bilan) }; }
  catch (e) { console.error('annonces-relances :', e.message); return { statusCode: 500 }; }
};
