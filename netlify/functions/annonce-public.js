const C = require('./_commun');
const R = require('./_annonces-regles');
const { sb, enc, esc, siteUrl } = C;

/**
 * Pages publiques « teaser » (indexables) et plan du site des annonces. Aucune donnée de l'auteur, aucun extrait du
 * contenu : titre, catégorie, département, date. Le contenu reste réservé aux adhérents connectés.
 *   /annonces/<id>-<slug>   → ?p=<id>-<slug>
 *   /sitemap-annonces.xml   → ?sitemap=1
 */
const REG_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;
const NS = { 'Cache-Control': 'public, max-age=900' };

exports.handler = async (event) => {
  const q = event.queryStringParameters || {};
  const site = siteUrl();
  if (q.sitemap) {
    const rows = await sb('GET', 'annonces_apercu?select=id,titre,date_publication&order=date_publication.desc&limit=500').catch(() => []);
    const urls = rows.map(r => `<url><loc>${esc(`${site}/annonces/${r.id}-${R.slug(r.titre)}`)}</loc><lastmod>${esc(r.date_publication)}</lastmod></url>`).join('');
    return { statusCode: 200, headers: { 'Content-Type': 'application/xml; charset=utf-8', ...NS }, body: `<?xml version="1.0" encoding="UTF-8"?><urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">${urls}</urlset>` };
  }
  const m = REG_UUID.exec(String(q.p || ''));
  if (!m) return { statusCode: 302, headers: { Location: `${site}/annonces.html` }, body: '' };
  const [a] = await sb('GET', `annonces_apercu?id=eq.${enc(m[0])}&select=*&limit=1`).catch(() => []);
  if (!a) return { statusCode: 404, headers: { 'Content-Type': 'text/html; charset=utf-8', 'X-Robots-Tag': 'noindex' }, body: '<!DOCTYPE html><meta charset="utf-8"><title>Annonce introuvable</title><p>Cette annonce n\'est plus en ligne. <a href="/annonces.html">Voir les annonces</a></p>' };
  const canonique = `${site}/annonces/${a.id}-${R.slug(a.titre)}`;
  const cat = R.CATEGORIES[a.categorie] || 'Annonce';
  const lieu = a.departement ? ` · département ${esc(a.departement)}` : '';
  const ld = { '@context': 'https://schema.org', '@type': 'WebPage', name: a.titre, isAccessibleForFree: false, hasPart: { '@type': 'WebPageElement', isAccessibleForFree: false, cssSelector: '.contenu-reserve' } };
  const html = `<!DOCTYPE html><html lang="fr"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(a.titre)} - Petites annonces - Générations Médecins</title>
<meta name="description" content="${esc(`${a.sens === 'recherche' ? 'Recherche' : 'Offre'} · ${cat}${a.departement ? ' · ' + a.departement : ''}. Petite annonce entre médecins, réservée aux adhérents de Générations Médecins.`)}">
<link rel="canonical" href="${esc(canonique)}"><meta name="robots" content="index,follow">
<script type="application/ld+json">${JSON.stringify(ld).replace(/</g, '\\u003c')}</script>
<style>body{margin:0;background:#eef3f8;font-family:Arial,Helvetica,sans-serif;color:#152033}main{max-width:640px;margin:40px auto;background:#fff;border-radius:16px;padding:28px}h1{font-size:22px}.b{display:inline-block;font-size:12px;font-weight:700;border-radius:999px;padding:3px 10px;background:#e6f3ea;color:#1f6b3a}.flou{filter:blur(6px);user-select:none;color:#475569;margin:18px 0}a.bt{display:inline-block;background:#1a4a80;color:#fff;border-radius:999px;padding:12px 22px;font-weight:700;text-decoration:none;margin:6px 6px 0 0}a.bt.s{background:#eef3f8;color:#1a4a80}</style></head>
<body><main><p><span class="b">${a.sens === 'recherche' ? 'Recherche' : 'Offre'}</span> ${esc(cat)}${lieu}</p>
<h1>${esc(a.titre)}</h1>
<div class="contenu-reserve flou" aria-hidden="true">Le détail de cette annonce, les photos et le moyen de répondre sont réservés aux médecins adhérents de Générations Médecins. Rejoignez le syndicat gratuitement pour les consulter.</div>
<p><strong>Réservé aux adhérents.</strong> Connectez-vous ou adhérez gratuitement pour lire l'annonce complète et répondre à son auteur.</p>
<a class="bt" href="${esc(site)}/connexion.html">Se connecter</a><a class="bt s" href="${esc(site)}/adherer.html">Adhérer</a></main></body></html>`;
  return { statusCode: 200, headers: { 'Content-Type': 'text/html; charset=utf-8', ...NS }, body: html };
};
