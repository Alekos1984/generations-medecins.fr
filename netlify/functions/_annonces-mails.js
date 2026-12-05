// Textes des e-mails automatiques des petites annonces. Rédaction : docs/textes-annonces.md §D (à tenir à jour ensemble).
const { siteUrl, esc, gabarit, para } = require('./_commun');
const { CATEGORIES } = require('./_annonces-regles');

const signature = 'Générations Médecins · annonce@generations-medecins.fr';
const dateFr = (d) => new Date(d).toLocaleDateString('fr-FR', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'Europe/Paris' });
const salut = (prenom) => (prenom ? `Bonjour ${prenom},` : 'Bonjour,');
const lienAnnonce = (id) => `${siteUrl()}/annonce.html?id=${encodeURIComponent(id)}`;
const lienMesAnnonces = () => `${siteUrl()}/mes-annonces.html`;
const extraitDe = (t) => String(t || '').replace(/\s+/g, ' ').trim().slice(0, 80);

const mailInconnu = ({ adresse, extrait, dateLimite }) => ({
  subject: 'Votre annonce est en attente : adhérez avec cette adresse',
  html: gabarit({
    titre: 'Adhérez en deux clics pour publier votre annonce',
    corpsHtml: para('Bonjour,') +
      para(`Nous avons bien reçu votre annonce « ${extraitDe(extrait)} ». Les petites annonces de Générations Médecins sont réservées à nos adhérents, et nous n'avons pas de compte pour l'adresse ${adresse}.`) +
      para('Pour que votre annonce soit publiée, créez votre compte avec cette adresse (c\'est gratuit et cela prend deux minutes).') +
      para(`Nous gardons votre message 7 jours (jusqu'au ${dateFr(dateLimite)}). Dès que votre compte est validé, votre annonce est publiée automatiquement, sans que vous ayez à la renvoyer. Passé ce délai, elle est supprimée.`) +
      para('Vous avez déjà un compte avec une autre adresse ? Renvoyez-nous votre annonce depuis cette adresse-là.'),
    boutons: [{ texte: 'Adhérer à Générations Médecins', url: `${siteUrl()}/adherer.html` }], pied: esc(signature),
  }),
});

const mailImporteNonActive = ({ prenom, extrait, dateLimite, lienActivation }) => ({
  subject: 'Activez votre compte pour publier votre annonce',
  html: gabarit({
    titre: 'Activez votre compte pour publier votre annonce',
    corpsHtml: para(salut(prenom)) +
      para(`Nous avons bien reçu votre annonce « ${extraitDe(extrait)} ». Votre dossier d'adhérent existe, mais votre espace n'est pas encore activé.`) +
      para(`Votre annonce sera publiée dès l'activation (nous la gardons jusqu'au ${dateFr(dateLimite)}).`),
    boutons: [{ texte: 'Activer mon compte', url: lienActivation }], pied: esc(signature),
  }),
});

const mailEnAttenteValidation = ({ prenom, extrait, dateLimite }) => ({
  subject: 'Votre annonce sera publiée dès la validation de votre compte',
  html: gabarit({
    titre: 'Votre compte est en cours de validation',
    corpsHtml: para(salut(prenom)) +
      para(`Nous avons bien reçu votre annonce « ${extraitDe(extrait)} ». Votre compte est en cours de validation par le bureau, ce qui prend en général un à deux jours ouvrés. Votre annonce sera publiée dès que ce sera fait ; nous la gardons jusqu'au ${dateFr(dateLimite)}.`),
    pied: esc(signature),
  }),
});

const mailPubliee = ({ prenom, annonce, nbCorrespondances = 0, reformulee = false }) => ({
  subject: `Votre annonce est en ligne : ${annonce.titre}`,
  html: gabarit({
    titre: 'Votre annonce est en ligne',
    corpsHtml: para(salut(prenom)) +
      para('Votre annonce est publiée. Elle figurera aussi dans la lettre des annonces de ce vendredi à 14 h.') +
      `<p style="margin:0 0 4px"><strong>${esc(annonce.titre)}</strong></p>` + para(annonce.resume || '') +
      (reformulee ? para('Nous avons corrigé la rédaction sans changer le sens ; votre texte d\'origine est conservé.') : '') +
      (nbCorrespondances ? para(`${nbCorrespondances} médecin(s) ont une alerte qui correspond à votre annonce.`) : '') +
      para('Quand quelqu\'un vous répond, vous recevez un e-mail avec son adresse pour lui écrire directement.'),
    boutons: [{ texte: 'Voir l\'annonce', url: lienAnnonce(annonce.id) }, { texte: 'La modifier ou la retirer', url: lienMesAnnonces(), secondaire: true }],
    pied: esc(signature),
  }),
});

const mailEnVerification = ({ prenom }) => ({
  subject: 'Votre annonce est en cours de relecture',
  html: gabarit({
    titre: 'Votre annonce est en cours de relecture',
    corpsHtml: para(salut(prenom)) +
      para('Nous avons bien reçu votre annonce. Elle est relue par une personne de l\'équipe avant publication, ce qui prend en général moins d\'un jour ouvré. Vous recevrez un e-mail dès qu\'elle est en ligne.'),
    pied: esc(signature),
  }),
});

const mailComplements = ({ prenom, question, issue }) => ({
  subject: 'Une question sur votre annonce',
  html: gabarit({
    titre: 'Une question sur votre annonce',
    corpsHtml: para(salut(prenom)) +
      para(`Pour publier votre annonce, il nous manque une information : ${question}`) +
      para(`Répondez simplement à ce message. Sans réponse sous 72 heures, ${issue}.`),
    pied: esc(signature),
  }),
});

const mailRefus = ({ prenom, motif }) => ({
  subject: 'Votre annonce n\'a pas pu être publiée',
  html: gabarit({
    titre: 'Votre annonce n\'a pas pu être publiée',
    corpsHtml: para(salut(prenom)) +
      para(`Nous n'avons pas pu publier votre annonce : ${motif}.`) +
      para('Rappel des règles : pas de publicité, de clause de non-concurrence ni de cession de patientèle (voir les conditions d\'utilisation). Vous pouvez la modifier et nous la renvoyer, ou nous écrire si vous pensez à une erreur.'),
    boutons: [{ texte: 'Conditions d\'utilisation', url: `${siteUrl()}/cgu.html`, secondaire: true }], pied: esc(signature),
  }),
});

const mailDelaiDepasse = () => ({
  subject: 'Votre annonce a été supprimée',
  html: gabarit({
    titre: 'Votre annonce a été supprimée',
    corpsHtml: para('Bonjour,') +
      para('Votre annonce en attente depuis 7 jours a été supprimée, ainsi que votre message, faute de compte actif. Vous pouvez nous la renvoyer à tout moment une fois votre compte activé.'),
    pied: esc(signature),
  }),
});

const mailRappel = ({ extrait, adresse, activer, lien }) => ({
  subject: 'Plus que 2 jours pour activer votre compte',
  html: gabarit({
    titre: 'Plus que 2 jours',
    corpsHtml: para('Bonjour,') +
      para(`Votre annonce « ${extraitDe(extrait)} » est toujours en attente. Il vous reste 2 jours pour ${activer ? 'activer' : 'créer'} votre compte avec l'adresse ${adresse}.`),
    boutons: [{ texte: activer ? 'Activer mon compte' : 'Adhérer', url: lien }], pied: esc(signature),
  }),
});

const mailRelance = ({ prenom, annonce, jours, nbReponses, liens, derniere }) => ({
  subject: `Votre annonce « ${annonce.titre} » est-elle toujours d'actualité ?`,
  html: gabarit({
    titre: 'Votre annonce est-elle toujours d\'actualité ?',
    corpsHtml: para(salut(prenom)) +
      para(`Votre annonce est en ligne depuis ${jours} jours${nbReponses ? `, ${nbReponses} médecin(s) vous ont écrit` : ''}. Où en êtes-vous ?`) +
      `<p style="margin:0 0 8px"><strong>${esc(annonce.titre)}</strong></p>` +
      para(derniere ? 'Sans réponse de votre part, nous suspendrons l\'annonce. Vous pourrez la remettre en ligne en un clic.' : 'Sans réponse après plusieurs relances, nous suspendrons l\'annonce ; vous pourrez la remettre en ligne en un clic.'),
    boutons: [
      { texte: 'Elle est toujours d\'actualité', url: liens.oui },
      { texte: 'Elle est pourvue', url: liens.pourvue, secondaire: true },
      { texte: 'La retirer', url: liens.retirer, secondaire: true },
    ],
    pied: esc(signature),
  }),
});

const mailSuspendue = ({ prenom, titre, lienReactiver }) => ({
  subject: `Votre annonce « ${titre} » a été suspendue`,
  html: gabarit({
    titre: 'Votre annonce a été suspendue',
    corpsHtml: para(salut(prenom)) +
      para(`Faute de réponse à nos messages, votre annonce « ${titre} » a été suspendue : elle n'est plus visible des adhérents. Vous pouvez la remettre en ligne en un clic.`),
    boutons: [{ texte: 'Remettre l\'annonce en ligne', url: lienReactiver }], pied: esc(signature),
  }),
});

const mailReponse = ({ prenom, nom, titre, message, adresseRepondant }) => ({
  subject: `${prenom} ${nom} répond à votre annonce « ${titre} »`,
  html: gabarit({
    titre: `Réponse à votre annonce « ${titre} »`,
    corpsHtml: `<div style="background:#f6f8fb;border-radius:10px;padding:14px 16px;margin:0 0 14px">${para(message)}</div>` +
      para(`Pour répondre, écrivez directement à ${adresseRepondant}. Ce message vous a été transmis via Générations Médecins.`),
    pied: esc(signature),
  }),
});

const mailAlerte = ({ prenom, annonces }) => ({
  subject: annonces.length === 1 ? `Nouvelle annonce qui correspond à votre alerte : ${annonces[0].titre}` : `${annonces.length} annonces correspondent à vos alertes`,
  html: gabarit({
    titre: annonces.length === 1 ? 'Une annonce correspond à votre alerte' : `${annonces.length} annonces correspondent à vos alertes`,
    corpsHtml: para(salut(prenom)) +
      annonces.map(a => `<p style="margin:0 0 12px"><strong>${esc(a.titre)}</strong><br><span style="color:#64748b">${esc(CATEGORIES[a.categorie] || '')}${a.departement ? ' · ' + esc(a.departement) : ''}</span><br>${esc(a.resume || '')}<br><a href="${esc(lienAnnonce(a.id))}" style="color:#1a4a80;font-weight:700">Voir l'annonce</a></p>`).join(''),
    boutons: [{ texte: 'Gérer mes alertes', url: lienMesAnnonces(), secondaire: true }], pied: esc(signature),
  }),
});

// Lettre hebdomadaire (campagne Brevo) : cartes par catégorie, aucune coordonnée.
function newsletterHtml({ annonces, nbAnciennes }) {
  const parCat = {};
  for (const a of annonces) (parCat[a.categorie || 'autre'] ||= []).push(a);
  const blocs = Object.entries(parCat).map(([cat, liste]) => `
    <h2 style="font-size:15px;color:#1a4a80;margin:22px 0 8px;text-transform:uppercase;letter-spacing:.04em">${esc(CATEGORIES[cat] || 'Autre')}</h2>
    ${liste.map(a => `<div style="border:1px solid #e2e8f0;border-radius:12px;padding:14px 16px;margin:0 0 10px">
      <span style="display:inline-block;font-size:11px;font-weight:700;border-radius:999px;padding:2px 9px;background:${a.sens === 'recherche' ? '#fff3e0' : '#e6f3ea'};color:${a.sens === 'recherche' ? '#a15c00' : '#1f6b3a'}">${a.sens === 'recherche' ? 'Recherche' : 'Offre'}</span>
      <span style="font-size:12px;color:#64748b"> ${esc([a.ville, a.departement].filter(Boolean).join(' · '))}</span>
      <p style="margin:6px 0 4px;font-size:15px;font-weight:700;color:#152033">${esc(a.titre)}</p>
      <p style="margin:0 0 8px;font-size:13px;color:#334155;line-height:1.5">${esc(a.resume || '')}</p>
      <a href="${esc(lienAnnonce(a.id))}" style="font-size:13px;font-weight:700;color:#1a4a80">Voir l'annonce →</a></div>`).join('')}`).join('');
  const corps = `<p style="margin:0 0 12px">Bonjour,</p>
    <p style="margin:0 0 12px">Voici les nouvelles annonces entre médecins de la semaine, regroupées par catégorie. Pour les lire en entier et répondre, connectez-vous.</p>
    ${blocs}
    ${nbAnciennes > 0 ? `<p style="margin:18px 0 0">Et ${nbAnciennes} autre${nbAnciennes > 1 ? 's' : ''} annonce${nbAnciennes > 1 ? 's' : ''} restent disponibles.</p>` : ''}`;
  const html = gabarit({
    titre: `Petites annonces de la semaine : ${annonces.length} nouvelle${annonces.length > 1 ? 's' : ''} annonce${annonces.length > 1 ? 's' : ''}`,
    corpsHtml: corps,
    boutons: [{ texte: 'Voir toutes les annonces', url: `${siteUrl()}/annonces.html` }],
    pied: `Publier une annonce : écrivez à annonce@generations-medecins.fr depuis l'adresse de votre compte.<br><a href="{{ unsubscribe }}" style="color:#94a3b8">Se désinscrire</a>`,
  });
  return { subject: `Petites annonces de la semaine : ${annonces.length} nouvelle${annonces.length > 1 ? 's' : ''} annonce${annonces.length > 1 ? 's' : ''}`, html };
}

module.exports = {
  mailInconnu, mailImporteNonActive, mailEnAttenteValidation, mailPubliee, mailEnVerification, mailComplements, mailRefus,
  mailDelaiDepasse, mailRappel, mailRelance, mailSuspendue, mailReponse, mailAlerte, newsletterHtml, lienAnnonce, extraitDe, dateFr,
};
