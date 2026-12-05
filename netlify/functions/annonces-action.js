const { rateLimit } = require('./_security');
const C = require('./_commun');
const { sb, enc, journal, esc, page } = C;

// Liens des e-mails de relance. Un simple GET ne change jamais rien (les antivirus de messagerie ouvrent les liens) :
// la page demande une confirmation, et seul le POST exécute l'action.
const ACTIONS = {
  oui: { titre: 'Garder l\'annonce en ligne', bouton: 'Oui, elle est toujours d\'actualité', fait: 'Merci, votre annonce reste en ligne.' },
  pourvue: { titre: 'Annonce pourvue', bouton: 'Oui, elle est pourvue', fait: 'Merci ! Votre annonce est marquée comme pourvue.' },
  retirer: { titre: 'Retirer l\'annonce', bouton: 'Oui, la retirer', fait: 'Votre annonce a été retirée.' },
};
const habillage = (corps) => `<!DOCTYPE html><html lang="fr"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>Générations Médecins</title>
<style>body{margin:0;background:#eef3f8;font-family:Arial,Helvetica,sans-serif;color:#152033}main{max-width:480px;margin:40px auto;background:#fff;border-radius:16px;padding:28px}h1{font-size:20px}button{background:#1a4a80;color:#fff;border:0;border-radius:999px;padding:12px 22px;font-weight:700;font-size:15px;cursor:pointer}a{color:#1a4a80;font-weight:700}.sec{background:#eef3f8;color:#1a4a80;margin-top:8px}</style></head><body><main>${corps}</main></body></html>`;

exports.handler = async (event) => {
  const params = event.httpMethod === 'POST' ? Object.fromEntries(new URLSearchParams(event.body || '')) : (event.queryStringParameters || {});
  const t = C.verifier('ANNONCES_TOKEN_SECRET', params.t);
  if (t && t.k === 'via' && event.httpMethod === 'POST' && ['site', 'ailleurs'].includes(params.v)) {
    await sb('PATCH', `petites_annonces?id=eq.${enc(t.a)}&statut=eq.pourvue`, { pourvue_via: params.v });
    return page(200, habillage('<h1>Merci !</h1><p>Votre réponse nous aide à améliorer le service.</p><p><a href="/annonces.html">Voir les annonces</a></p>'));
  }
  if (!t || !ACTIONS[t.k]) return page(400, habillage('<h1>Lien non valable</h1><p>Ce lien a expiré ou n\'est pas valable. Vous pouvez gérer votre annonce depuis votre espace.</p><p><a href="/mes-annonces.html">Mes annonces</a></p>'));
  const [a] = await sb('GET', `petites_annonces?id=eq.${enc(t.a)}&select=id,titre,statut,suspendue_par,membre_id&limit=1`);
  if (!a) return page(404, habillage('<h1>Annonce introuvable</h1>'));
  const act = ACTIONS[t.k];

  if (event.httpMethod !== 'POST') {
    return page(200, habillage(`<h1>${esc(act.titre)}</h1><p>« ${esc(a.titre || 'Votre annonce')} »</p>
      <form method="post"><input type="hidden" name="t" value="${esc(params.t)}"><button type="submit">${esc(act.bouton)}</button></form>
      <p><a class="sec" href="/mes-annonces.html">Gérer depuis mon espace</a></p>`));
  }
  if (!(await rateLimit(event, 'annonces-action', 30, 3600, a.id))) return page(429, habillage('<h1>Trop de tentatives</h1><p>Réessayez plus tard.</p>'));
  const maj = {};
  if (t.k === 'oui') {
    if (a.statut === 'suspendue' && a.suspendue_par !== 'moderation') Object.assign(maj, { statut: 'publiee', suspendue_par: null });
    else if (a.statut !== 'publiee') return page(409, habillage('<h1>Action impossible</h1><p>Cette annonce n\'est plus en ligne.</p>'));
    Object.assign(maj, { nb_relances: 0, derniere_relance_le: new Date().toISOString() });
  } else if (t.k === 'pourvue') {
    if (!['publiee', 'suspendue'].includes(a.statut)) return page(409, habillage('<h1>Action impossible</h1>'));
    Object.assign(maj, { statut: 'pourvue' });
  } else if (t.k === 'retirer') {
    if (['refusee', 'retiree', 'expiree'].includes(a.statut)) return page(409, habillage('<h1>Action impossible</h1>'));
    Object.assign(maj, { statut: 'retiree' });
  }
  await sb('PATCH', `petites_annonces?id=eq.${a.id}`, maj);
  await journal(a.id, 'auteur', `lien_${t.k}`);
  const suite = t.k === 'pourvue'
    ? `<p>Facultatif : grâce à qui ?</p><form method="post"><input type="hidden" name="t" value="${esc(C.signer('ANNONCES_TOKEN_SECRET', { a: a.id, k: 'via' }, 3600))}"><button name="v" value="site" type="submit">Grâce au site</button> <button class="sec" name="v" value="ailleurs" type="submit">Ailleurs</button></form>`
    : '';
  return page(200, habillage(`<h1>${esc(act.fait)}</h1>${suite}<p><a href="/annonces.html">Voir les annonces</a></p>`));
};
