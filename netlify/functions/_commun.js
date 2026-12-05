// Socle commun des fonctions « petites annonces » et « reprise des adhérents ».
// Aucune dépendance : fetch + crypto uniquement (le dépôt n'a pas de package.json).
const crypto = require('crypto');
const { bearer } = require('./_security');

const SB  = () => process.env.SUPABASE_URL;
const SRK = () => process.env.SUPABASE_SERVICE_ROLE_KEY;
const siteUrl = () => (process.env.URL || 'https://generations-medecins.fr').replace(/\/$/, '');

const srv = (extra = {}) => ({ apikey: SRK(), Authorization: `Bearer ${SRK()}`, 'Content-Type': 'application/json', ...extra });

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

// ── Supabase REST (clé de service) ───────────────────────────────────────────
// sb('GET','petites_annonces?statut=eq.publiee&select=id') → tableau ; lève une erreur si HTTP ≥ 400.
async function sb(method, path, body, extraHeaders = {}) {
  const r = await fetch(`${SB()}/rest/v1/${path}`, {
    method, headers: srv({ Prefer: method === 'GET' ? '' : 'return=representation', ...extraHeaders }),
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const txt = await r.text();
  if (!r.ok) throw new Error(`Supabase ${method} ${path.split('?')[0]} HTTP ${r.status} : ${txt.slice(0, 300)}`);
  return txt ? JSON.parse(txt) : [];
}
async function rpc(nom, args = {}) {
  const r = await fetch(`${SB()}/rest/v1/rpc/${nom}`, { method: 'POST', headers: srv(), body: JSON.stringify(args) });
  const txt = await r.text();
  if (!r.ok) throw new Error(`Supabase rpc ${nom} HTTP ${r.status} : ${txt.slice(0, 300)}`);
  return txt ? JSON.parse(txt) : null;
}
const enc = encodeURIComponent;

// ── Authentification des appels navigateur ──────────────────────────────────
// Renvoie { user, membre?, admin? } ou null. membre = ligne `membres` ; admin = { role }.
async function utilisateur(event) {
  const jwt = bearer(event.headers);
  if (!jwt) return null;
  const r = await fetch(`${SB()}/auth/v1/user`, { headers: { Authorization: `Bearer ${jwt}`, apikey: process.env.SUPABASE_ANON_KEY } });
  if (!r.ok) return null;
  const user = await r.json();
  if (!user?.id) return null;
  const [membre] = await sb('GET', `membres?user_id=eq.${user.id}&select=id,email,prenom,nom,statut,specialite,code_postal&limit=1`).catch(() => []);
  const [admin] = await sb('GET', `admins?user_id=eq.${user.id}&select=role&limit=1`).catch(() => []);
  return { user, membre: membre || null, admin: admin || null };
}
const estMembreActif = (u) => !!(u && u.membre && u.membre.statut === 'actif');
const estAdmin = (u) => !!(u && u.admin);
const estSuperAdmin = (u) => !!(u && u.admin && u.admin.role === 'super_admin');

function entetes(extra = {}) {
  return {
    'Content-Type': 'application/json',
    'Access-Control-Allow-Origin': siteUrl(),
    'Access-Control-Allow-Headers': 'Content-Type, Authorization',
    ...extra,
  };
}
const json = (statusCode, obj, extra) => ({ statusCode, headers: entetes(extra), body: JSON.stringify(obj) });
const page = (statusCode, html) => ({ statusCode, headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', 'X-Robots-Tag': 'noindex' }, body: html });

// ── Jetons signés (liens à usage sans connexion) ────────────────────────────
// jeton = base64url(JSON) + '.' + HMAC-SHA256 ; le secret dépend de l'usage (variable d'environnement).
const b64 = (b) => Buffer.from(b).toString('base64url');
function signer(secretEnv, charge, validiteSecondes) {
  const secret = process.env[secretEnv];
  if (!secret) throw new Error(`${secretEnv} manquant`);
  const corps = b64(JSON.stringify({ ...charge, exp: Math.floor(Date.now() / 1000) + validiteSecondes }));
  const sig = crypto.createHmac('sha256', secret).update(corps).digest('base64url');
  return `${corps}.${sig}`;
}
function verifier(secretEnv, jeton) {
  const secret = process.env[secretEnv];
  if (!secret || typeof jeton !== 'string' || !jeton.includes('.')) return null;
  const [corps, sig] = jeton.split('.');
  const attendu = crypto.createHmac('sha256', secret).update(corps).digest('base64url');
  const a = Buffer.from(sig || ''), b = Buffer.from(attendu);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
  try {
    const c = JSON.parse(Buffer.from(corps, 'base64url').toString('utf8'));
    return c.exp && c.exp > Math.floor(Date.now() / 1000) ? c : null;
  } catch { return null; }
}

// ── E-mail (Brevo transactionnel) ───────────────────────────────────────────
// Gabarit : carte blanche, logo GM, titre, paragraphes (HTML déjà échappé par l'appelant), boutons, pied.
function gabarit({ titre, corpsHtml, boutons = [], pied = '', apercu = '' }) {
  const site = siteUrl();
  const btn = boutons.map(b => `<a href="${esc(b.url)}" style="display:inline-block;background:${b.secondaire ? '#eef3f8' : '#1a4a80'};color:${b.secondaire ? '#1a4a80' : '#fff'};padding:12px 22px;border-radius:999px;font-weight:700;font-size:14px;text-decoration:none;margin:4px 4px 4px 0">${esc(b.texte)}</a>`).join('');
  return `<!DOCTYPE html><html><body style="margin:0;background:#eef3f8;font-family:Arial,Helvetica,sans-serif">
${apercu ? `<div style="display:none;max-height:0;overflow:hidden;opacity:0">${esc(apercu)}</div>` : ''}
<div style="max-width:560px;margin:0 auto;padding:28px 18px">
  <div style="background:#fff;border-radius:16px;padding:30px 28px">
    <table role="presentation" cellpadding="0" cellspacing="0" style="margin:0 0 18px"><tr>
      <td style="padding-right:12px"><img src="${site}/logoGM.jpeg" width="52" height="52" alt="GM" style="display:block;border-radius:12px;border:0"></td>
      <td style="font-size:13px;color:#64748b;line-height:1.3">Générations Médecins<br><strong style="color:#1a4a80">Île-de-France</strong></td>
    </tr></table>
    <h1 style="font-size:20px;color:#152033;margin:0 0 16px">${esc(titre)}</h1>
    <div style="font-size:14px;color:#152033;line-height:1.6">${corpsHtml}</div>
    ${btn ? `<div style="margin:22px 0 4px">${btn}</div>` : ''}
    ${pied ? `<p style="font-size:12px;color:#94a3b8;line-height:1.5;margin:18px 0 0">${pied}</p>` : ''}
  </div>
</div></body></html>`;
}
// Paragraphes depuis du texte brut (échappé, retours à la ligne conservés)
const para = (t) => `<p style="margin:0 0 12px">${esc(t).replace(/\n/g, '<br>')}</p>`;

// envoyerMail({ to, subject, html, replyTo?, nom?, headers? }) → true | false (ne lève pas : un échec d'e-mail ne doit pas bloquer le traitement)
async function envoyerMail({ to, subject, html, replyTo, expediteur, nom, headers }) {
  if (!process.env.BREVO_API_KEY || !process.env.SENDER_EMAIL) { console.error('E-mail : configuration Brevo manquante'); return false; }
  try {
    const r = await fetch('https://api.brevo.com/v3/smtp/email', {
      method: 'POST', headers: { 'api-key': process.env.BREVO_API_KEY, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        sender: { name: nom || process.env.SENDER_NAME || 'Générations Médecins', email: expediteur || process.env.ANNONCES_SENDER_EMAIL || process.env.SENDER_EMAIL },
        to: (Array.isArray(to) ? to : [to]).map(email => ({ email })),
        subject, htmlContent: html,
        ...(replyTo ? { replyTo: { email: replyTo } } : {}),
        ...(headers ? { headers } : {}),
      }),
    });
    if (!r.ok) console.error('Brevo HTTP', r.status, (await r.text().catch(() => '')).slice(0, 200));
    return r.ok;
  } catch (e) { console.error('Brevo échec :', e.message); return false; }
}

const normaliserEmail = (e) => String(e || '').trim().toLowerCase();
const emailValide = (e) => /^[^\s@<>()]+@[^\s@<>()]+\.[^\s@<>()]{2,}$/.test(e) && e.length <= 254;

// Journal d'audit des annonces (ne lève pas)
async function journal(annonceId, acteur, action, detail = {}) {
  try { await sb('POST', 'annonces_journal', { annonce_id: annonceId, acteur, action, detail }); } catch (e) { console.error('journal :', e.message); }
}

module.exports = {
  SB, SRK, siteUrl, srv, esc, sb, rpc, enc, utilisateur, estMembreActif, estAdmin, estSuperAdmin,
  entetes, json, page, signer, verifier, gabarit, para, envoyerMail, normaliserEmail, emailValide, journal,
};
