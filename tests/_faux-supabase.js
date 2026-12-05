// Fausse API Supabase REST + Brevo + Anthropic + OpenAI, en mémoire, pour tester le flux des annonces sans réseau.
const crypto = require('crypto');

function creer({ extraction, controle } = {}) {
  const tables = { petites_annonces: [], membres: [], annonces_courriers: [], annonces_journal: [], annonces_pieces: [], annonces_parametres: [],
    annonces_reponses: [], annonces_alertes_envois: [], reprise_invitations: [], admins: [], annonces_newsletters: [], annonces_diffusions: [], annonces_apercu: [] };
  const mails = [], appelsIA = [];
  const rate = new Map();
  const seq = () => crypto.randomUUID();
  const defaut = {
    petites_annonces: (r) => ({ id: seq(), statut: 'recue', details: {}, drapeaux: [], bidon: false, rappel_envoye: false, nb_relances: 0, nb_vues: 0, reformule: false,
      jeton: crypto.randomBytes(16).toString('hex'), created_at: new Date().toISOString(), diffusion_facebook: false, diffusion_whatsapp: false, source: 'site', ...r }),
    membres: (r) => ({ id: seq(), statut: 'en_attente', user_id: null, ...r }),
  };
  const hook = (t, r) => {
    if (t === 'petites_annonces') {
      if (r.statut === 'publiee' && !r.publiee_le) { r.publiee_le = new Date().toISOString(); r.derniere_relance_le = r.derniere_relance_le || r.publiee_le; }
      r.actif = r.statut === 'publiee';
      if (!r.departement && /^\d{5}$/.test(r.code_postal || '')) r.departement = r.code_postal.slice(0, 2);
    }
    return r;
  };
  const filtres = (qs) => [...qs.entries()].filter(([k]) => !['select', 'order', 'limit', 'on_conflict'].includes(k)).map(([k, v]) => {
    const i = v.indexOf('.'); return { k, op: v.slice(0, i), val: v.slice(i + 1) };
  });
  const ok = (row, f) => {
    const v = row[f.k];
    switch (f.op) {
      case 'eq': return String(v) === f.val;
      case 'neq': return String(v) !== f.val;
      case 'is': return f.val === 'null' ? v == null : v != null;
      case 'in': return f.val.replace(/^\(|\)$/g, '').split(',').includes(String(v));
      case 'lt': return v != null && String(v) < f.val; case 'lte': return v != null && String(v) <= f.val;
      case 'gt': return v != null && String(v) > f.val; case 'gte': return v != null && String(v) >= f.val;
      default: return true;
    }
  };
  const reponse = (obj, status = 200) => ({ ok: status < 400, status, json: async () => obj, text: async () => JSON.stringify(obj) });

  async function fetchFaux(url, opts = {}) {
    const u = new URL(url); const method = (opts.method || 'GET').toUpperCase();
    const corps = typeof opts.body === 'string' && opts.body.startsWith('{') || typeof opts.body === 'string' && opts.body.startsWith('[') ? JSON.parse(opts.body) : opts.body;
    if (u.hostname === 'api.brevo.com') {
      if (u.pathname.endsWith('/smtp/email')) { mails.push({ to: corps.to.map(x => x.email), subject: corps.subject, html: corps.htmlContent, replyTo: corps.replyTo && corps.replyTo.email }); return reponse({ messageId: 'x' }, 201); }
      return reponse({ id: 1 }, 201);
    }
    if (u.hostname === 'api.anthropic.com') { appelsIA.push({ fournisseur: 'claude', corps }); const t = corps.messages[0].content; const sortie = extraction(t); if (sortie instanceof Error) return reponse({ error: 'boom' }, 500); return reponse({ content: [{ type: 'tool_use', input: sortie }] }); }
    if (u.hostname === 'api.openai.com') { appelsIA.push({ fournisseur: 'openai', corps }); const t = corps.messages[1].content; const sortie = controle ? controle(t) : { drapeaux: [] }; if (sortie instanceof Error) return reponse({ error: 'boom' }, 500); return reponse({ choices: [{ message: { content: JSON.stringify(sortie) } }] }); }
    if (u.pathname === '/auth/v1/user') { const jwt = String((opts.headers || {}).Authorization || '').replace(/^Bearer\s+/i, ''); return jwt.startsWith('u-') ? reponse({ id: jwt }) : reponse({}, 401); }
    if (u.pathname.startsWith('/storage/v1/')) return reponse({ Key: 'ok' });
    if (u.pathname.startsWith('/rest/v1/rpc/')) {
      const nom = u.pathname.split('/').pop();
      if (nom === 'check_rate_limit') { const n = (rate.get(corps.p_key) || 0) + 1; rate.set(corps.p_key, n); return reponse(n <= corps.p_max); }
      return reponse([]);
    }
    if (u.pathname.startsWith('/rest/v1/')) {
      const t = u.pathname.split('/').pop();
      if (!tables[t]) return reponse([], 200);
      const f = filtres(u.searchParams);
      if (method === 'GET') {
        let rows = tables[t].filter(r => f.every(x => ok(r, x)));
        const ord = u.searchParams.get('order'); if (ord) { const [c, d] = ord.split('.'); rows = [...rows].sort((a, b) => (String(a[c]) < String(b[c]) ? -1 : 1) * (d === 'desc' ? -1 : 1)); }
        const lim = Number(u.searchParams.get('limit')); if (lim) rows = rows.slice(0, lim);
        return reponse(JSON.parse(JSON.stringify(rows)));
      }
      if (method === 'POST') {
        const lignes = (Array.isArray(corps) ? corps : [corps]).map(r => hook(t, defaut[t] ? defaut[t](r) : { ...r }));
        const conflit = u.searchParams.get('on_conflict'); const prefer = (opts.headers || {}).Prefer || '';
        const sortie = [];
        for (const r of lignes) {
          const dup = conflit && tables[t].find(x => conflit.split(',').every(c => x[c] === r[c]));
          const dupIdx = t === 'petites_annonces' && r.message_id && tables[t].some(x => x.message_id === r.message_id);
          if (dup || dupIdx) { if (/ignore-duplicates/.test(prefer)) continue; return reponse({ message: 'duplicate key' }, 409); }
          tables[t].push(r); sortie.push(r);
        }
        return reponse(JSON.parse(JSON.stringify(sortie)), 201);
      }
      if (method === 'PATCH') {
        const rows = tables[t].filter(r => f.every(x => ok(r, x))); rows.forEach(r => { Object.assign(r, corps); hook(t, r); });
        return reponse(JSON.parse(JSON.stringify(rows)));
      }
      if (method === 'DELETE') { tables[t] = tables[t].filter(r => !f.every(x => ok(r, x))); return reponse([]); }
    }
    return reponse({ erreur: 'URL non simulée : ' + url }, 404);
  }
  return { tables, mails, appelsIA, fetch: fetchFaux, rate };
}
module.exports = { creer };
