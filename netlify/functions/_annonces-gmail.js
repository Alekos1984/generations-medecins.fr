// Lecture de la boîte annonce@ par l'API Gmail (OAuth2, jeton de rafraîchissement). Aucune dépendance.
// Portée OAuth requise : https://www.googleapis.com/auth/gmail.modify (lecture + pose d'un libellé « annonces-traite »).
const { htmlVersTexte } = require('./_annonces-regles');

const LIBELLE = 'annonces-traite';
const API = 'https://gmail.googleapis.com/gmail/v1/users/me';

async function jetonAcces() {
  const { GMAIL_CLIENT_ID, GMAIL_CLIENT_SECRET, GMAIL_REFRESH_TOKEN } = process.env;
  if (!GMAIL_CLIENT_ID || !GMAIL_CLIENT_SECRET || !GMAIL_REFRESH_TOKEN) throw new Error('Identifiants Gmail manquants');
  const r = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ client_id: GMAIL_CLIENT_ID, client_secret: GMAIL_CLIENT_SECRET, refresh_token: GMAIL_REFRESH_TOKEN, grant_type: 'refresh_token' }),
  });
  if (!r.ok) throw new Error(`Gmail OAuth HTTP ${r.status}`);
  return (await r.json()).access_token;
}

async function gmail(token, chemin, options = {}) {
  const r = await fetch(`${API}/${chemin}`, { ...options, headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', ...(options.headers || {}) } });
  if (!r.ok) throw new Error(`Gmail ${chemin.split('?')[0]} HTTP ${r.status} : ${(await r.text()).slice(0, 200)}`);
  return r.status === 204 ? null : r.json();
}

async function listerNonTraites(token, max = 25) {
  const q = encodeURIComponent(`in:inbox -label:${LIBELLE} newer_than:3d`);
  const d = await gmail(token, `messages?q=${q}&maxResults=${max}`);
  return (d.messages || []).map(m => m.id);
}

const decode = (b64) => Buffer.from(String(b64 || ''), 'base64url');
const entete = (headers, nom) => (headers.find(h => h.name.toLowerCase() === nom) || {}).value || '';

function parcourir(part, sortie) {
  if (!part) return;
  const h = part.headers || [];
  const mime = (part.mimeType || '').toLowerCase();
  if (part.filename && part.body && (part.body.attachmentId || part.body.data)) {
    const dispo = entete(h, 'content-disposition');
    sortie.pieces.push({
      nom: part.filename, mime, taille: part.body.size || 0, attachmentId: part.body.attachmentId || null,
      data: part.body.data ? decode(part.body.data) : null,
      inline: /inline/i.test(dispo) || !!entete(h, 'content-id'),
    });
  } else if (mime === 'text/plain' && part.body && part.body.data) sortie.texte += decode(part.body.data).toString('utf8') + '\n';
  else if (mime === 'text/html' && part.body && part.body.data) sortie.html += decode(part.body.data).toString('utf8') + '\n';
  for (const p of part.parts || []) parcourir(p, sortie);
}

async function lireMessage(token, id) {
  const m = await gmail(token, `messages/${id}?format=full`);
  const headers = m.payload?.headers || [];
  const s = { texte: '', html: '', pieces: [] };
  parcourir(m.payload, s);
  return {
    id: m.id, threadId: m.threadId, headers,
    messageIdRfc: entete(headers, 'message-id').replace(/[<>\s]/g, ''),
    from: entete(headers, 'from'), to: `${entete(headers, 'to')} ${entete(headers, 'delivered-to')} ${entete(headers, 'cc')}`,
    sujet: entete(headers, 'subject'), date: entete(headers, 'date'),
    texte: (s.texte.trim() || htmlVersTexte(s.html)).trim(),
    pieces: s.pieces, tailleEstimee: Number(m.sizeEstimate || 0),
  };
}

async function telechargerPiece(token, messageId, piece) {
  if (piece.data) return piece.data;
  const d = await gmail(token, `messages/${messageId}/attachments/${piece.attachmentId}`);
  return decode(d.data);
}

let idLibelle = null;
async function marquerTraite(token, id) {
  if (!idLibelle) {
    const d = await gmail(token, 'labels');
    idLibelle = (d.labels || []).find(l => l.name === LIBELLE)?.id;
    if (!idLibelle) idLibelle = (await gmail(token, 'labels', { method: 'POST', body: JSON.stringify({ name: LIBELLE, labelListVisibility: 'labelShow', messageListVisibility: 'show' }) })).id;
  }
  await gmail(token, `messages/${id}/modify`, { method: 'POST', body: JSON.stringify({ addLabelIds: [idLibelle], removeLabelIds: ['UNREAD'] }) });
}

module.exports = { jetonAcces, listerNonTraites, lireMessage, telechargerPiece, marquerTraite };
