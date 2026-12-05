/**
 * Netlify Background Function - Envoi (par vagues) des e-mails de reprise des anciens adhérents.
 * Déclenchée par reprise-cron.js (x-cron-key) ou par un super-admin (Bearer). Corps JSON facultatif :
 *   { test: ["a@b.fr", …], relance: 0|1|2 }   → envoie le mail (≤ 10 adresses) sans toucher aux compteurs, même si la campagne est inactive.
 * Sinon : ne fait rien tant que reprise_parametres.actif ≠ true, puis envoie le lot du jour :
 *   relances (J+7, J+21) d'abord, puis premiers envois, dans la limite de `par_jour`.
 * Garde-fou : tant que REPRISE_TEXTE_VALIDE ≠ "oui" (le bureau a relu et validé les textes), aucun envoi réel.
 * Ne journalise jamais d'adresses : uniquement des compteurs.
 */
const { sb, enc, SB, srv, siteUrl, utilisateur, estSuperAdmin, normaliserEmail, emailValide } = require('./_commun');
const { isCron } = require('./_security');
const { lienActivation, lienDesinscription, contenuMailReprise } = require('./_activation');

const IDENTIFIANT_LOT = 20;   // vérification du taux de rebond tous les N envois

async function parametres() {
  const rows = await sb('GET', 'reprise_parametres?select=cle,valeur');
  const p = {}; rows.forEach(r => { p[r.cle] = r.valeur; });
  return {
    actif: p.actif === true || p.actif === 'true',
    par_jour: Number(p.par_jour) || 250,
    seuil: Number(p.seuil_rebond_pct) || 5,
    r1: Number(p.relance_1_jours) || 7,
    r2: Number(p.relance_2_jours) || 21,
  };
}

// Compte exact (en-tête content-range)
async function compter(chemin) {
  const r = await fetch(`${SB()}/rest/v1/${chemin}`, { method: 'GET', headers: srv({ Prefer: 'count=exact', Range: '0-0' }) });
  const cr = r.headers.get('content-range') || '';
  return parseInt(cr.split('/')[1] || '0', 10) || 0;
}

// Brevo transactionnel avec le code de retour (pour détecter les adresses invalides)
async function envoyerBrevo({ to, subject, html, headers }) {
  try {
    const r = await fetch('https://api.brevo.com/v3/smtp/email', {
      method: 'POST', headers: { 'api-key': process.env.BREVO_API_KEY, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        sender: { name: process.env.SENDER_NAME || 'Générations Médecins', email: process.env.SENDER_EMAIL },
        to: [{ email: to }], subject, htmlContent: html, ...(headers ? { headers } : {}),
      }),
    });
    const texte = r.ok ? '' : await r.text().catch(() => '');
    return { ok: r.ok, status: r.status, adresseInvalide: r.status === 400 && /invalid|email|recipient/i.test(texte) };
  } catch { return { ok: false, status: 0, adresseInvalide: false }; }
}

// Un seul passage à la fois (verrou de 10 minutes) pour éviter les doubles envois
async function verrou() {
  try {
    const r = await fetch(`${SB()}/rest/v1/rpc/check_rate_limit`, { method: 'POST', headers: srv(), body: JSON.stringify({ p_key: 'reprise-envoi', p_max: 1, p_window_seconds: 600 }) });
    return r.ok && (await r.json()) === true;
  } catch { return false; }
}

const SELECT = 'membre_id,nb_envois,envoyee_le,membres!inner(email,prenom,user_id)';
const FILTRES = 'rebond=eq.false&desinscrit=eq.false&membres.user_id=is.null';

async function candidats(p, restant) {
  const lots = [];
  const maintenant = Date.now();
  const iso = (jours) => new Date(maintenant - jours * 86400000).toISOString();
  // 1) relances (promises aux personnes déjà contactées) puis 2) premiers envois
  const r2 = await sb('GET', `reprise_invitations?nb_envois=eq.2&envoyee_le=lte.${enc(iso(p.r2))}&${FILTRES}&select=${SELECT}&order=envoyee_le.asc&limit=${restant}`);
  lots.push(...r2.map(x => ({ ...x, relance: 2 })));
  let reste = restant - lots.length;
  if (reste > 0) {
    const r1 = await sb('GET', `reprise_invitations?nb_envois=eq.1&envoyee_le=lte.${enc(iso(p.r1))}&${FILTRES}&select=${SELECT}&order=envoyee_le.asc&limit=${reste}`);
    lots.push(...r1.map(x => ({ ...x, relance: 1 })));
    reste = restant - lots.length;
  }
  if (reste > 0) {
    const n0 = await sb('GET', `reprise_invitations?envoyee_le=is.null&nb_envois=eq.0&${FILTRES}&select=${SELECT}&order=created_at.asc&limit=${reste}`);
    lots.push(...n0.map(x => ({ ...x, relance: 0 })));
  }
  return lots;
}

async function tauxRebondDepasse(seuil) {
  const envoyees = await compter('reprise_invitations?envoyee_le=not.is.null&select=membre_id');
  if (envoyees < 50) return false;
  const rebonds = await compter('reprise_invitations?rebond=eq.true&select=membre_id');
  return (rebonds / envoyees) * 100 > seuil;
}

async function modeTest(corps) {
  const adresses = [...new Set((Array.isArray(corps.test) ? corps.test : []).map(normaliserEmail).filter(emailValide))].slice(0, 10);
  const relance = [0, 1, 2].includes(corps.relance) ? corps.relance : 0;
  let envoyes = 0;
  for (const a of adresses) {
    const lien = `${siteUrl()}/activer.html?test=1`;
    const c = contenuMailReprise({ prenom: 'Docteur', lien, lienDesinscription: `${siteUrl()}/`, relance });
    const r = await envoyerBrevo({ to: a, subject: `[TEST] ${c.subject}`, html: c.html });
    if (r.ok) envoyes++;
  }
  console.log(`reprise-envoi (test) : ${envoyes}/${adresses.length} envoyés`);
  return envoyes;
}

exports.handler = async (event) => {
  if (event.httpMethod !== 'POST') return { statusCode: 405, body: 'Method not allowed' };
  let autorise = isCron(event.headers || {});
  if (!autorise) { const u = await utilisateur(event); autorise = estSuperAdmin(u); }
  if (!autorise) return { statusCode: 403, body: 'Acces refuse' };
  if (!process.env.BREVO_API_KEY || !process.env.SENDER_EMAIL) { console.error('reprise-envoi : configuration e-mail manquante'); return { statusCode: 500, body: 'Configuration e-mail manquante' }; }

  let corps = {};
  try { corps = JSON.parse(event.body || '{}'); } catch {}
  if (Array.isArray(corps.test)) { await modeTest(corps); return { statusCode: 200, body: 'test envoyé' }; }

  try {
    const p = await parametres();
    if (!p.actif) { console.log('reprise-envoi : campagne inactive'); return { statusCode: 200, body: 'inactive' }; }
    if (process.env.REPRISE_TEXTE_VALIDE !== 'oui') { console.error('reprise-envoi : textes non validés (REPRISE_TEXTE_VALIDE ≠ oui), aucun envoi'); return { statusCode: 200, body: 'textes non validés' }; }
    if (!(await verrou())) { console.log('reprise-envoi : un envoi est déjà en cours'); return { statusCode: 200, body: 'déjà en cours' }; }

    const debutJour = new Date(); debutJour.setUTCHours(0, 0, 0, 0);
    const dejaAujourdhui = await compter(`reprise_invitations?derniere_le=gte.${enc(debutJour.toISOString())}&select=membre_id`);
    const restant = Math.max(0, p.par_jour - dejaAujourdhui);
    if (!restant) { console.log('reprise-envoi : quota du jour atteint'); return { statusCode: 200, body: 'quota atteint' }; }

    const lot = await candidats(p, restant);
    let envoyes = 0, rebonds = 0, echecs = 0, pause = false;
    for (const c of lot) {
      const membre = c.membres;
      const lien = await lienActivation(c.membre_id);
      const desinsc = lienDesinscription(c.membre_id);
      const mail = contenuMailReprise({ prenom: membre.prenom, lien, lienDesinscription: desinsc, relance: c.relance });
      const r = await envoyerBrevo({
        to: membre.email, subject: mail.subject, html: mail.html,
        headers: { 'List-Unsubscribe': `<${desinsc}>`, 'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click' },
      });
      const maj = { derniere_le: new Date().toISOString() };
      if (r.ok) {
        envoyes++; maj.nb_envois = c.nb_envois + 1;
        if (!c.envoyee_le) maj.envoyee_le = maj.derniere_le;
      } else if (r.adresseInvalide) {
        rebonds++; maj.rebond = true;
      } else { echecs++; continue; }   // échec transitoire : on retentera au prochain passage
      await sb('PATCH', `reprise_invitations?membre_id=eq.${enc(c.membre_id)}`, maj, { Prefer: 'return=minimal' });
      if ((envoyes + rebonds) % IDENTIFIANT_LOT === 0 && await tauxRebondDepasse(p.seuil)) { pause = true; break; }
    }
    if (!pause && await tauxRebondDepasse(p.seuil)) pause = true;
    if (pause) {
      await sb('PATCH', 'reprise_parametres?cle=eq.actif', { valeur: false }, { Prefer: 'return=minimal' });
      console.error('reprise-envoi : PAUSE automatique, taux de rebond au-dessus du seuil');
    }
    console.log(`reprise-envoi : ${envoyes} envoyés, ${rebonds} adresses invalides, ${echecs} échecs transitoires${pause ? ', pause automatique' : ''}`);
    return { statusCode: 200, body: JSON.stringify({ envoyes, rebonds, echecs, pause }) };
  } catch (e) {
    console.error('reprise-envoi : échec', String(e.message).slice(0, 200).replace(/[\w.+-]+@[\w-]+\.[\w.-]+/g, '<e-mail>'));
    return { statusCode: 500, body: 'Erreur' };
  }
};

exports.__test = { parametres };
