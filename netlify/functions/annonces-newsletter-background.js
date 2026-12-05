const { isCron } = require('./_security');
const C = require('./_commun');
const M = require('./_annonces-mails');
const R = require('./_annonces-regles');
const F = require('./_annonces-flux');
const { sb, enc, siteUrl, envoyerMail } = C;

const lienPublic = (a) => `${siteUrl()}/annonces/${a.id}-${R.slug(a.titre)}`;

// Version publique d'une annonce : titre, catégorie, département, court résumé ; jamais de contact, de nom ni de pièce jointe.
function texteDiffusion(annonces) {
  const lignes = annonces.map(a => `• ${a.sens === 'recherche' ? 'Recherche' : 'Offre'} · ${R.CATEGORIES[a.categorie] || 'Annonce'}${a.departement ? ' (' + a.departement + ')' : ''} : ${a.titre}\n  ${String(a.resume || '').slice(0, 200)}\n  ${lienPublic(a)}`);
  return `Petites annonces de la semaine · Générations Médecins\n\n${lignes.join('\n\n')}\n\nPour lire en entier et répondre (réservé aux adhérents) : ${siteUrl()}/annonces.html`;
}

async function diffuser(annonces) {
  const resultats = [];
  const fb = annonces.filter(a => a.diffusion_facebook), wa = annonces.filter(a => a.diffusion_whatsapp);
  if (fb.length) {
    const texte = texteDiffusion(fb);
    const actif = process.env.FACEBOOK_ENABLED === 'true' && process.env.FACEBOOK_PAGE_ID && process.env.FACEBOOK_PAGE_TOKEN;
    let statut = 'a_faire', mode = 'manuel', erreur = null, url = null;
    if (actif) {
      mode = 'page';
      try {
        const r = await fetch(`https://graph.facebook.com/v21.0/${process.env.FACEBOOK_PAGE_ID}/feed`, {
          method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
          body: new URLSearchParams({ message: texte, link: `${siteUrl()}/annonces.html`, access_token: process.env.FACEBOOK_PAGE_TOKEN }) });
        const d = await r.json().catch(() => ({}));
        if (r.ok && d.id) { statut = 'envoyee'; url = `https://www.facebook.com/${d.id}`; } else { statut = 'erreur'; erreur = JSON.stringify(d.error || d).slice(0, 300); }
      } catch (e) { statut = 'erreur'; erreur = e.message; }
    }
    resultats.push({ canal: 'facebook', mode, statut, annonce_ids: fb.map(a => a.id), texte, url_externe: url, erreur });
  }
  if (wa.length) {
    const texte = texteDiffusion(wa);
    const canal = process.env.WHATSAPP_CANAL || 'manuel';
    let statut = 'a_faire', mode = canal === 'zapier' ? 'zapier' : canal === 'meta' ? 'meta' : 'manuel', erreur = null;
    if (canal === 'zapier' && process.env.ZAPIER_WHATSAPP_WEBHOOK) {
      try {
        const r = await fetch(process.env.ZAPIER_WHATSAPP_WEBHOOK, { method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ texte, annonces: wa.map(a => ({ id: a.id, titre: a.titre, url: lienPublic(a) })) }) });
        if (r.ok) statut = 'envoyee'; else { statut = 'erreur'; erreur = `Zapier HTTP ${r.status}`; }
      } catch (e) { statut = 'erreur'; erreur = e.message; }
    } else if (canal === 'meta') erreur = 'Canal Meta choisi, connecteur d\'envoi pas encore activé (en attente du compte WhatsApp Business vérifié) : récapitulatif à publier à la main';
    resultats.push({ canal: 'whatsapp', mode, statut, annonce_ids: wa.map(a => a.id), texte, url_externe: null, erreur });
  }
  for (const r of resultats) await sb('POST', 'annonces_diffusions', r);
  if (annonces.length) await sb('PATCH', `petites_annonces?id=in.(${annonces.map(a => a.id).join(',')})`, { diffusee_le: new Date().toISOString() });
  return resultats.length;
}

async function digestAlertes() {
  const rows = await sb('GET', 'annonces_alertes_envois?envoye_le=is.null&select=alerte_id,annonce_id,annonces_alertes(membre_id,actif,membres(email,prenom,statut)),petites_annonces(id,titre,resume,categorie,departement,statut)&limit=500');
  const parMembre = new Map();
  for (const r of rows) {
    const m = r.annonces_alertes && r.annonces_alertes.membres, a = r.petites_annonces;
    if (!m || m.statut !== 'actif' || !a || a.statut !== 'publiee' || !r.annonces_alertes.actif) continue;
    const e = parMembre.get(r.annonces_alertes.membre_id) || { m, annonces: new Map() }; e.annonces.set(a.id, a); parMembre.set(r.annonces_alertes.membre_id, e);
  }
  for (const { m, annonces } of parMembre.values()) await envoyerMail({ to: m.email, ...M.mailAlerte({ prenom: m.prenom, annonces: [...annonces.values()] }) });
  if (rows.length) await sb('PATCH', 'annonces_alertes_envois?envoye_le=is.null', { envoye_le: new Date().toISOString() });
  return parMembre.size;
}

async function envoyerCampagne(sujet, html) {
  const nom = `Annonces ${new Date().toISOString().slice(0, 10)}`;
  const c = await fetch('https://api.brevo.com/v3/emailCampaigns', { method: 'POST', headers: { 'api-key': process.env.BREVO_API_KEY, 'Content-Type': 'application/json' },
    body: JSON.stringify({ name: nom, subject: sujet, sender: { name: process.env.SENDER_NAME || 'Générations Médecins', email: process.env.SENDER_EMAIL }, htmlContent: html, recipients: { listIds: [parseInt(process.env.NEWSLETTER_LIST_ID, 10)] } }) });
  const camp = await c.json().catch(() => ({}));
  if (!c.ok || !camp.id) throw new Error(`Brevo création HTTP ${c.status} : ${JSON.stringify(camp).slice(0, 200)}`);
  const s = await fetch(`https://api.brevo.com/v3/emailCampaigns/${camp.id}/sendNow`, { method: 'POST', headers: { 'api-key': process.env.BREVO_API_KEY } });
  if (!s.ok) throw new Error(`Brevo envoi HTTP ${s.status}`);
  return String(camp.id);
}

/** Lettre hebdomadaire des annonces. Appel : planificateur (x-cron-key) ou super-admin ({force:true}). */
exports.handler = async (event) => {
  const u = isCron(event.headers || {}) ? { cron: true } : await C.utilisateur(event);
  if (!u || (!u.cron && !C.estSuperAdmin(u))) return { statusCode: 403, body: 'Acces refuse' };
  const maintenant = new Date();
  try {
    const params = await F.parametres();
    const [derniere] = await sb('GET', 'annonces_newsletters?statut=eq.envoyee&select=periode_fin&order=periode_fin.desc&limit=1');
    const debut = derniere ? derniere.periode_fin : new Date(maintenant.getTime() - 7 * 86400000).toISOString();
    const jourUtc = maintenant.toISOString().slice(0, 10);
    const [dejaEnvoyee] = await sb('GET', `annonces_newsletters?statut=eq.envoyee&periode_fin=gte.${jourUtc}T00:00:00Z&select=id&limit=1`);
    if (dejaEnvoyee) { console.log('annonces-newsletter : déjà envoyée aujourd\'hui'); return { statusCode: 202 }; }
    await sb('DELETE', `annonces_newsletters?statut=eq.ignoree&periode_fin=gte.${jourUtc}T00:00:00Z`).catch(() => {});

    const nouvelles = (await sb('GET', `petites_annonces?statut=eq.publiee&bidon=eq.false&publiee_le=gt.${enc(debut)}&publiee_le=lte.${enc(maintenant.toISOString())}&select=*&order=publiee_le.asc&limit=200`))
      .filter(a => params.regions_actives.includes(F.regionDe(a.departement)) || !a.departement);
    if (!nouvelles.length) {
      await sb('POST', 'annonces_newsletters', { periode_debut: debut, periode_fin: maintenant.toISOString(), nb_annonces: 0, statut: 'ignoree', raison: 'aucune_nouvelle_annonce' });
      await digestAlertes().catch(e => console.error('Digest :', e.message));
      return { statusCode: 202 };
    }
    const anciennes = await sb('GET', `petites_annonces?statut=eq.publiee&bidon=eq.false&publiee_le=lte.${enc(debut)}&select=id,departement&limit=1000`);
    const nbAnciennes = anciennes.filter(a => params.regions_actives.includes(F.regionDe(a.departement)) || !a.departement).length;
    const { subject, html } = M.newsletterHtml({ annonces: nouvelles, nbAnciennes });
    let campagne = null, statut = 'envoyee', raison = null;
    try { campagne = await envoyerCampagne(subject, html); } catch (e) { statut = 'erreur'; raison = e.message.slice(0, 300); console.error('annonces-newsletter :', e.message); }
    await sb('POST', 'annonces_newsletters', { periode_debut: debut, periode_fin: maintenant.toISOString(), nb_annonces: nouvelles.length, brevo_campagne_id: campagne, statut, raison });
    if (statut === 'envoyee') {
      await digestAlertes().catch(e => console.error('Digest :', e.message));
      await diffuser(nouvelles).catch(e => console.error('Diffusion :', e.message));
    }
  } catch (e) { console.error('annonces-newsletter :', e.message); }
  return { statusCode: 202 };
};
exports.texteDiffusion = texteDiffusion;
