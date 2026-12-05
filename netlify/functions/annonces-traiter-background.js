const { isCron } = require('./_security');
const F = require('./_annonces-flux');
const { sb, enc } = require('./_commun');

/** Analyse d'une annonce créée depuis le site (appelée par annonces-creer avec x-cron-key). Corps : {annonce_id}. */
exports.handler = async (event) => {
  if (!isCron(event.headers || {})) return { statusCode: 403, body: 'Acces refuse' };
  let id; try { id = JSON.parse(event.body || '{}').annonce_id; } catch { return { statusCode: 400 }; }
  if (!/^[0-9a-f-]{36}$/i.test(String(id))) return { statusCode: 400 };
  try {
    const [a] = await sb('GET', `petites_annonces?id=eq.${enc(id)}&statut=eq.recue&select=id&limit=1`);
    if (a) await F.traiterAnnonce(id, { authentifie: true });
  } catch (e) { console.error('annonces-traiter :', e.message); }
  return { statusCode: 202 };
};
