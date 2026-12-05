/**
 * Netlify Function - Désinscription des e-mails de reprise (lien du pied de mail, et « one-click » RFC 8058).
 * GET ?t=<jeton> : page de confirmation (aucune modification : les filtres de messagerie ouvrent les liens et désinscriraient à tort).
 * POST (bouton de la page, ou « one-click » RFC 8058 depuis l'en-tête List-Unsubscribe) : marque la fiche comme désinscrite.
 */
const { sb, enc, esc, page } = require('./_commun');
const { rateLimit, TOO_MANY } = require('./_security');
const { verifierJetonDesinscription } = require('./_activation');

const coque = (titre, texte) => `<!DOCTYPE html><html lang="fr"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width, initial-scale=1.0"><meta name="robots" content="noindex"><title>${esc(titre)} - Générations Médecins</title></head>
<body style="margin:0;background:#eef3f8;font-family:Arial,Helvetica,sans-serif"><div style="max-width:480px;margin:48px auto;padding:0 18px"><div style="background:#fff;border-radius:16px;padding:30px 28px">
<div style="font-size:13px;color:#64748b;margin-bottom:14px">Générations Médecins <strong style="color:#1a4a80">Île-de-France</strong></div>
<h1 style="font-size:20px;color:#152033;margin:0 0 14px">${esc(titre)}</h1><p style="font-size:14px;color:#152033;line-height:1.6;margin:0">${esc(texte)}</p></div></div></body></html>`;

exports.handler = async (event) => {
  if (event.httpMethod !== 'GET' && event.httpMethod !== 'POST') return { statusCode: 405, body: 'Method not allowed' };
  if (!(await rateLimit(event, 'reprise-desinscription', 30, 3600))) return TOO_MANY;
  const corps = event.isBase64Encoded ? Buffer.from(event.body || '', 'base64').toString('utf8') : (event.body || '');
  const t = (event.queryStringParameters || {}).t || new URLSearchParams(corps).get('t');
  const jeton = verifierJetonDesinscription(t);
  if (!jeton) return page(200, coque("Ce lien n'est plus valable", "Écrivez-nous si vous ne souhaitez plus recevoir nos messages : nous ferons le nécessaire."));
  if (event.httpMethod === 'GET') {
    return page(200, `<!DOCTYPE html><html lang="fr"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width, initial-scale=1.0"><meta name="robots" content="noindex"><title>Se désinscrire - Générations Médecins</title></head>
<body style="margin:0;background:#eef3f8;font-family:Arial,Helvetica,sans-serif"><div style="max-width:480px;margin:48px auto;padding:0 18px"><div style="background:#fff;border-radius:16px;padding:30px 28px">
<h1 style="font-size:20px;color:#152033;margin:0 0 14px">Ne plus recevoir ces messages ?</h1>
<p style="font-size:14px;color:#152033;line-height:1.6;margin:0 0 16px">Vous ne recevrez plus nos messages d'invitation à activer votre espace adhérent.</p>
<form method="POST" action="/.netlify/functions/reprise-desinscription"><input type="hidden" name="t" value="${esc(t)}"><button type="submit" style="padding:12px 22px;background:#1a4a80;color:#fff;border:0;border-radius:999px;font-size:15px;font-weight:700;cursor:pointer">Me désinscrire</button></form></div></div></body></html>`);
  }
  try {
    await sb('PATCH', `reprise_invitations?membre_id=eq.${enc(jeton.membreId)}`, { desinscrit: true }, { Prefer: 'return=minimal' });
  } catch (e) {
    console.error('reprise-desinscription : échec');
    return page(500, coque('Une erreur est survenue', 'Votre demande n’a pas pu être enregistrée. Réessayez dans quelques minutes.'));
  }
  return page(200, coque('Désinscription enregistrée', "Vous ne recevrez plus nos messages d'invitation à activer votre espace. Votre dossier d'adhérent reste inchangé : vous pouvez toujours demander l'accès, la rectification ou l'effacement de vos données en nous écrivant."));
};
