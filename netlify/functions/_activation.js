// Liens d'activation des anciens adhérents (reprise Jeunes Médecins) et contenu des e-mails de reprise.
// Utilisé par reprise-envoyer-background, activer-compte, reprise-desinscription et (pour les annonces) par l'ingestion e-mail.
const crypto = require('crypto');
const { sb, enc, signer, verifier, gabarit, para, esc, siteUrl } = require('./_commun');

const SECRET = 'ACTIVATION_TOKEN_SECRET';
const VALIDITE_ACTIVATION = 60 * 24 * 3600;   // 60 jours
const VALIDITE_DESINSCRIPTION = 365 * 24 * 3600;

// Ligne de suivi d'un membre (créée à la demande, avec son nonce)
async function ligneInvitation(membreId) {
  let [l] = await sb('GET', `reprise_invitations?membre_id=eq.${enc(membreId)}&select=membre_id,nonce,envoyee_le,nb_envois,desinscrit,rebond,clique_le,active_le&limit=1`);
  if (!l) {
    [l] = await sb('POST', 'reprise_invitations?on_conflict=membre_id', { membre_id: membreId }, { Prefer: 'resolution=merge-duplicates,return=representation' });
  }
  return l;
}

// Lien personnel d'activation (valable 60 jours à partir de maintenant)
async function lienActivation(membreId) {
  const l = await ligneInvitation(membreId);
  const jeton = signer(SECRET, { m: membreId, n: l.nonce }, VALIDITE_ACTIVATION);
  return `${siteUrl()}/.netlify/functions/activer-compte?t=${enc(jeton)}`;
}

// → { membreId, nonce } si le jeton est authentique, non expiré et que le nonce est encore le nonce courant
async function verifierJetonActivation(jeton) {
  const c = verifier(SECRET, jeton);
  if (!c || !c.m || !c.n || c.u) return null;
  let l;
  try { [l] = await sb('GET', `reprise_invitations?membre_id=eq.${enc(c.m)}&select=nonce&limit=1`); } catch { return null; }
  if (!l) return null;
  const a = Buffer.from(String(l.nonce)), b = Buffer.from(String(c.n));
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
  return { membreId: c.m, nonce: c.n };
}

function lienDesinscription(membreId) {
  const jeton = signer(SECRET, { m: membreId, u: 1 }, VALIDITE_DESINSCRIPTION);
  return `${siteUrl()}/.netlify/functions/reprise-desinscription?t=${enc(jeton)}`;
}
function verifierJetonDesinscription(jeton) {
  const c = verifier(SECRET, jeton);
  return c && c.u === 1 && c.m ? { membreId: c.m } : null;
}

// ── Contenu des e-mails (docs/textes-annonces.md §C) ────────────────────────
// Éléments que le bureau doit confirmer (cf. [[crochets]] du document) : valeurs par défaut surchargeables par variables d'environnement.
const textes = () => ({
  orga: process.env.REPRISE_NOM_ANCIENNE_ORGA || 'Jeunes Médecins',
  origine: process.env.REPRISE_ORIGINE_FICHIER || 'de Jeunes Médecins, repris par Générations Médecins',
  contact: process.env.REPRISE_CONTACT_EMAIL || 'contact@generations-medecins.fr',
});

const dateFr = (d) => d.toLocaleDateString('fr-FR', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'Europe/Paris' });

function contenuMailReprise({ prenom, lien, lienDesinscription: lienDesinsc, relance = 0 }) {
  const t = textes();
  const p = prenom && prenom !== 'À compléter' ? ` ${prenom}` : '';
  const site = siteUrl();
  const piedDesinscription = lienDesinsc ? `<a href="${esc(lienDesinsc)}" style="color:#94a3b8">Se désinscrire</a>` : '';

  if (relance === 1) {
    return {
      subject: "Votre espace Générations Médecins n'attend plus que vous",
      html: gabarit({
        titre: "Votre espace Générations Médecins n'attend plus que vous",
        corpsHtml: para(`Bonjour${p},`)
          + para("Il y a une semaine, nous vous avons écrit pour vous proposer d'activer votre espace adhérent. Cela prend moins d'une minute :")
          + para("Les petites annonces entre médecins viennent d'ouvrir : pour passer une annonce, un simple e-mail suffit. Si vous n'êtes plus intéressé, ne faites rien, nous ne vous relancerons qu'une dernière fois.")
          + para('Le bureau de Générations Médecins'),
        boutons: [{ texte: 'Activer mon compte', url: lien }],
        pied: piedDesinscription,
      }),
    };
  }
  if (relance === 2) {
    const exp = dateFr(new Date(Date.now() + VALIDITE_ACTIVATION * 1000));
    return {
      subject: 'Dernier rappel : activez votre compte Générations Médecins',
      html: gabarit({
        titre: 'Dernier rappel : activez votre compte Générations Médecins',
        corpsHtml: para(`Bonjour${p},`)
          + para(`C'est notre dernier message à ce sujet. Votre espace adhérent est prêt, et votre lien reste valable jusqu'au ${exp} :`)
          + para("Après cette date, il suffira de demander un nouveau lien sur la page d'activation. Merci de votre confiance.")
          + para('Le bureau de Générations Médecins'),
        boutons: [{ texte: 'Activer mon compte', url: lien }],
        pied: piedDesinscription,
      }),
    };
  }
  // Mail initial
  const corps = para(`Bonjour${p},`)
    + `<p style="margin:0 0 12px">Vous étiez adhérent de ${esc(t.orga)}. Cette association est devenue Générations Médecins, un syndicat de médecins indépendant, démocratique et opérationnel, qui prolonge ce travail avec les mêmes personnes et les mêmes convictions.</p>`
    + `<p style="margin:0 0 12px">Nous avons préparé votre espace adhérent avec les informations que vous nous aviez confiées. <strong>Il vous suffit d'un clic pour l'activer</strong> :</p>`
    + `<div style="margin:6px 0 18px"><a href="${esc(lien)}" style="display:inline-block;background:#1a4a80;color:#fff;padding:12px 22px;border-radius:999px;font-weight:700;font-size:14px;text-decoration:none">Activer mon compte</a></div>`
    + `<p style="margin:16px 0 4px">Vous y retrouverez, gratuitement :</p>`
    + `<ul style="margin:0 0 12px 18px;padding:0">
        <li style="margin-bottom:4px">les <strong>petites annonces</strong> entre médecins (cabinets, remplacements, collaborations, matériel, personnel) : pour en publier une, il suffit d'envoyer un e-mail ;</li>
        <li style="margin-bottom:4px"><strong>SOS Juridique</strong> et une bibliothèque de courriers prêts à l'emploi ;</li>
        <li style="margin-bottom:4px">les <strong>consultations des adhérents</strong> et notre veille réglementaire.</li></ul>`
    + para("Rien n'est facturé : Générations Médecins est gratuit pour ses adhérents.")
    + `<p style="margin:0 0 12px">Ce lien est personnel et valable 60 jours. Si le bouton ne fonctionne pas, copiez cette adresse dans votre navigateur : <span style="word-break:break-all;color:#1a4a80">${esc(lien)}</span></p>`
    + `<p style="margin:0 0 12px;font-size:12px;color:#64748b;line-height:1.5"><em>Pourquoi ce message ?</em> Vos coordonnées figurent dans le fichier des adhérents ${esc(t.origine)}. Elles servent uniquement à vous donner accès à votre espace et à vous informer de la vie du syndicat. Vous pouvez vous opposer à ce traitement, demander l'accès, la rectification ou l'effacement de vos données en écrivant à ${esc(t.contact)} ; notre politique de confidentialité est disponible ici : <a href="${site}/politique-confidentialite.html" style="color:#1a4a80">${site}/politique-confidentialite.html</a>. Si vous ne souhaitez plus recevoir de message, ${lienDesinsc ? `<a href="${esc(lienDesinsc)}" style="color:#1a4a80">cliquez ici</a>` : 'répondez-nous'}.</p>`
    + para('Excellente journée,\nLe bureau de Générations Médecins Île-de-France');
  return {
    subject: 'Notre site fait peau neuve : votre espace adhérent vous attend',
    html: gabarit({
      titre: 'Notre site fait peau neuve',
      apercu: 'Un clic pour activer votre compte Générations Médecins.',
      corpsHtml: corps,
    }),
  };
}

module.exports = {
  lienActivation, verifierJetonActivation, lienDesinscription, verifierJetonDesinscription, contenuMailReprise,
  __test: { textes, VALIDITE_ACTIVATION },
};
