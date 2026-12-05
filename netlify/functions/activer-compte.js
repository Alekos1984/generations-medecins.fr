/**
 * Netlify Function - Activation du compte d'un ancien adhérent (reprise Jeunes Médecins).
 *
 * GET  ?t=<jeton>  : affiche une page de confirmation (aucune modification : les filtres de messagerie ouvrent les liens).
 * POST t=<jeton>   : vérifie le jeton personnel, crée le compte de connexion (adresse confirmée : le lien est arrivé dans cette boîte),
 *                    le rattache à la fiche `membres`, puis redirige vers un lien de connexion (magic link) → /activer.html.
 * POST {email}     : demande d'un nouveau lien. Réponse TOUJOURS identique, que la fiche existe ou non (pas d'énumération).
 *
 * Variables : ACTIVATION_TOKEN_SECRET, SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, BREVO_API_KEY, SENDER_EMAIL.
 * Prérequis Supabase : `${URL}/activer.html` dans Authentication > URL Configuration > Redirect URLs.
 */
const crypto = require('crypto');
const { sb, rpc, enc, SB, srv, siteUrl, esc, page, json, entetes, normaliserEmail, emailValide, gabarit, envoyerMail } = require('./_commun');
const { rateLimit, TOO_MANY } = require('./_security');
const { verifierJetonActivation, lienActivation, lienDesinscription, contenuMailReprise } = require('./_activation');

const MESSAGE_NEUTRE = "Si un dossier existe pour cette adresse, un lien vient de vous être envoyé.";

const coque = (titre, corps) => `<!DOCTYPE html><html lang="fr"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width, initial-scale=1.0"><meta name="robots" content="noindex"><title>${esc(titre)} - Générations Médecins</title></head>
<body style="margin:0;background:#eef3f8;font-family:Arial,Helvetica,sans-serif"><div style="max-width:480px;margin:48px auto;padding:0 18px"><div style="background:#fff;border-radius:16px;padding:30px 28px">
<div style="font-size:13px;color:#64748b;margin-bottom:14px">Générations Médecins <strong style="color:#1a4a80">Île-de-France</strong></div>
<h1 style="font-size:20px;color:#152033;margin:0 0 14px">${esc(titre)}</h1>${corps}</div></div></body></html>`;

const formulaireEmail = () => `<form method="POST" action="/.netlify/functions/activer-compte" style="margin-top:14px">
<label style="display:block;font-size:13px;font-weight:700;color:#152033;margin-bottom:6px">Votre adresse e-mail</label>
<input type="email" name="email" required autocomplete="email" placeholder="vous@exemple.fr" style="width:100%;box-sizing:border-box;padding:11px;border:1.5px solid #d6e0ea;border-radius:10px;font-size:15px;margin-bottom:12px">
<button type="submit" style="width:100%;padding:13px;background:#1a4a80;color:#fff;border:0;border-radius:11px;font-size:15px;font-weight:800;cursor:pointer">Recevoir un nouveau lien</button></form>`;

const pageLienInvalide = () => page(200, coque("Ce lien n'est plus valable",
  `<p style="font-size:14px;color:#152033;line-height:1.6;margin:0">Il a expiré ou a déjà été remplacé. Saisissez votre adresse : si un dossier existe, nous vous envoyons un nouveau lien.</p>${formulaireEmail()}`));
const pageNeutre = () => page(200, coque('Demande enregistrée', `<p style="font-size:14px;color:#152033;line-height:1.6;margin:0">${esc(MESSAGE_NEUTRE)}</p><p style="font-size:12px;color:#64748b;margin:14px 0 0">Pensez à vérifier vos courriers indésirables.</p>`));
const pageErreur = () => page(500, coque('Une erreur est survenue', `<p style="font-size:14px;color:#152033;line-height:1.6;margin:0">Nous n'avons pas pu activer votre compte. Réessayez dans quelques minutes ou écrivez-nous : nous réglerons cela rapidement.</p>`));
const pageSuspendu = () => page(200, coque('Votre dossier est en cours d’examen', `<p style="font-size:14px;color:#152033;line-height:1.6;margin:0">Votre espace ne peut pas être activé automatiquement pour le moment. Le bureau reviendra vers vous.</p>`));

// ── Création / rattachement du compte de connexion ──────────────────────────
async function authAdmin(chemin, corps) {
  const r = await fetch(`${SB()}/auth/v1/admin/${chemin}`, { method: 'POST', headers: srv(), body: JSON.stringify(corps) });
  let data = null; try { data = await r.json(); } catch {}
  return { ok: r.ok, status: r.status, data };
}

// → { userId, lien } ou lève. Le lien de connexion est un magic link vers /activer.html.
async function ouvrirSession(email) {
  const redirect_to = `${siteUrl()}/activer.html`;
  // compte déjà existant pour cette adresse ? generate_link renvoie l'utilisateur ; sinon on le crée (adresse confirmée, sans métadonnées :
  // le déclencheur handle_new_user ne crée alors aucune fiche, la fiche reprise existe déjà)
  let userId = null;
  const creation = await authAdmin('users', { email, email_confirm: true, user_metadata: {} });
  if (creation.ok && creation.data?.id) userId = creation.data.id;
  else if (creation.status !== 422 && creation.status !== 409) throw new Error(`création du compte : HTTP ${creation.status}`);
  const gen = await authAdmin('generate_link', { type: 'magiclink', email, redirect_to });
  if (!gen.ok || !gen.data?.action_link) throw new Error(`lien de connexion : HTTP ${gen.status}`);
  if (!userId) userId = gen.data.id || gen.data.user?.id || null;
  if (!userId) throw new Error('identifiant du compte introuvable');
  return { userId, lien: gen.data.action_link };
}

// Ouvrir le lien (GET) ne change RIEN : les filtres antivirus des messageries ouvrent les liens et consommeraient le lien de connexion.
// La page demande une confirmation ; seule la soumission du formulaire (POST) crée le compte.
async function confirmer(event) {
  const t = (event.queryStringParameters || {}).t;
  if (!(await rateLimit(event, 'activer-compte', 60, 3600))) return TOO_MANY;
  if (!(await verifierJetonActivation(t))) return pageLienInvalide();
  return page(200, coque('Activez votre espace adhérent',
    `<p style="font-size:14px;color:#152033;line-height:1.6;margin:0 0 16px">Un dernier clic pour accéder à votre espace Générations Médecins.</p>
<form method="POST" action="/.netlify/functions/activer-compte"><input type="hidden" name="t" value="${esc(t)}">
<button type="submit" style="width:100%;padding:13px;background:#1a4a80;color:#fff;border:0;border-radius:11px;font-size:15px;font-weight:800;cursor:pointer">Activer mon compte</button></form>`));
}

async function activer(t, event) {
  if (!(await rateLimit(event, 'activer-compte', 30, 3600))) return TOO_MANY;
  const jeton = await verifierJetonActivation(t);
  if (!jeton) return pageLienInvalide();

  try {
    const [m] = await sb('GET', `membres?id=eq.${enc(jeton.membreId)}&select=id,email,user_id,statut&limit=1`);
    if (!m) return pageLienInvalide();
    if (m.statut === 'suspendu') return pageSuspendu();
    const email = normaliserEmail(m.email);

    const { userId, lien } = await ouvrirSession(email);
    if (!m.user_id) {
      // rattachement atomique : seulement si la fiche n'a pas encore de compte
      const maj = await sb('PATCH', `membres?id=eq.${enc(m.id)}&user_id=is.null`, { user_id: userId }, { Prefer: 'return=representation' });
      if (!maj.length) {   // quelqu'un l'a rattachée entre-temps : on vérifie que c'est bien ce compte
        const [verif] = await sb('GET', `membres?id=eq.${enc(m.id)}&select=user_id&limit=1`);
        if (!verif || verif.user_id !== userId) return pageErreur();
      }
    } else if (m.user_id !== userId) {
      console.error('activer-compte : le compte de connexion ne correspond pas à la fiche (fiche ignorée)');
      return pageErreur();
    }
    const maintenant = new Date().toISOString();
    const [l] = await sb('GET', `reprise_invitations?membre_id=eq.${enc(m.id)}&select=clique_le,active_le&limit=1`);
    await sb('PATCH', `reprise_invitations?membre_id=eq.${enc(m.id)}`, { clique_le: l?.clique_le || maintenant, active_le: l?.active_le || maintenant }, { Prefer: 'return=minimal' });

    return { statusCode: 302, headers: { Location: lien, 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer' }, body: '' };
  } catch (e) {
    console.error('activer-compte : échec', String(e.message).slice(0, 160).replace(/[\w.+-]+@[\w-]+\.[\w.-]+/g, '<e-mail>'));
    return pageErreur();
  }
}

// ── Demande d'un nouveau lien ───────────────────────────────────────────────
function lireEmail(event) {
  const brut = event.body || '';
  const ct = String((event.headers || {})['content-type'] || '');
  try {
    if (ct.includes('application/json')) return normaliserEmail(JSON.parse(brut).email);
    const donnees = new URLSearchParams(event.isBase64Encoded ? Buffer.from(brut, 'base64').toString('utf8') : brut);
    return normaliserEmail(donnees.get('email'));
  } catch { return ''; }
}

// Limite par adresse (3 / jour), indépendante de l'IP : empreinte HMAC de l'adresse
async function limiteParAdresse(email) {
  const secret = process.env.ACTIVATION_TOKEN_SECRET || '';
  const id = crypto.createHmac('sha256', secret).update(email).digest('hex').slice(0, 32);
  try { return (await rpc('check_rate_limit', { p_key: `activer-email:${id}`, p_max: 3, p_window_seconds: 86400 })) !== false; } catch { return false; }
}

async function demanderLien(event) {
  const reponseJson = String((event.headers || {}).accept || '').includes('application/json') || String((event.headers || {})['content-type'] || '').includes('application/json');
  const repondre = () => reponseJson ? json(200, { ok: true, message: MESSAGE_NEUTRE }) : pageNeutre();
  if (!(await rateLimit(event, 'activer-demande', 5, 3600))) return TOO_MANY;
  const email = lireEmail(event);
  if (!emailValide(email)) return repondre();
  if (!(await limiteParAdresse(email))) return repondre();

  try {
    const [m] = await sb('GET', `membres?email=eq.${enc(email)}&origine=eq.reprise_jm&select=id,prenom&limit=1`);
    if (m) {
      const [inv] = await sb('GET', `reprise_invitations?membre_id=eq.${enc(m.id)}&select=desinscrit&limit=1`);
      if (!inv || !inv.desinscrit) {
        const mail = contenuMailReprise({ prenom: m.prenom, lien: await lienActivation(m.id), lienDesinscription: lienDesinscription(m.id), relance: 0 });
        await envoyerMail({ to: email, subject: mail.subject, html: mail.html });
      }
    }
  } catch (e) { console.error('activer-compte (demande) : échec', String(e.message).slice(0, 120).replace(/[\w.+-]+@[\w-]+\.[\w.-]+/g, '<e-mail>')); }
  return repondre();
}

exports.handler = async (event) => {
  if (event.httpMethod === 'OPTIONS') return { statusCode: 204, headers: entetes() };
  if (event.httpMethod === 'GET') return confirmer(event);
  if (event.httpMethod === 'POST') {
    const brut = event.isBase64Encoded ? Buffer.from(event.body || '', 'base64').toString('utf8') : (event.body || '');
    const t = String(brut).startsWith('{') ? null : new URLSearchParams(brut).get('t');
    return t ? activer(t, event) : demanderLien(event);
  }
  return json(405, { error: 'Method not allowed' });
};

exports.__test = { lireEmail, MESSAGE_NEUTRE, demanderLien };
