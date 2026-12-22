// v6.13 — Cold Emailing : 2 webhooks, n8n pilote l'envoi (cron toutes les 15 min).
//  · Webhook 1 « Lancement » (CRM → n8n, une fois par campagne) : dossier, identifiants des envois et des
//    contacts, contenu de l'email (objet + texte), pièces jointes (URL), expéditeur, plage horaire, taille du lot.
//    n8n range la campagne dans Redis ; son cron (toutes les 15 min) réserve un lot dans la base du CRM,
//    envoie par Brevo, écrit « Envoyé » sur chaque contact et compte dans Redis (verrou + compteur du jour).
//  · Webhook 2 « Compteurs » (CRM → n8n, toutes les 15 min) : n8n répond avec les compteurs Redis.
//
// (historique v6.12 ci-dessous : le CRM découpait lui-même les lots)
// v6.12 — Cold Emailing réécrit : « dossier + modèle + webhook ».
//
// Principe (simple et sans doublon) :
//  1. Dans le CRM, l'utilisateur choisit un DOSSIER de contacts, un MODÈLE (rubrique Modèles) et
//     éventuellement des pièces jointes. Le webhook n8n est réglé une seule fois (Réglages).
//  2. Le CRM prépare la file (cold_sends) : adresses valides seulement, une seule fois par adresse,
//     sans les désinscrits, sans les contacts déjà dans une autre campagne active, et (au choix)
//     sans ceux qui ont déjà reçu ce modèle.
//  3. Le CRM transmet au workflow n8n : nom du dossier, identifiants des envois (send_ids) et
//     des contacts, le modèle (objet + message), la signature, les pièces jointes (URL), le lien
//     de désinscription et l'adresse de rappel. Aucun nom ni email ne circule dans le webhook.
//  4. Le workflow n8n est CONNECTÉ À LA BASE PostgreSQL du CRM : il réserve les envois
//     (transmis → en cours) en lisant nom/prénom/email dans la table contacts, envoie chaque
//     email, écrit « envoyé » dans cold_sends et « Envoyé » dans la colonne Statut du contact.
//     Il tient à jour Redis (crm:cold:<id>:en_cours, :envoyes, :etat) et prévient le CRM à la
//     fin du lot. Le CRM enchaîne alors le lot suivant (plafond quotidien global respecté).
//
// Statuts d'un envoi : en attente → transmis (ids donnés à n8n) → en cours (réservé par n8n)
//                      → envoyé | erreur.
// Anti-doublon : un envoi ne peut être réservé qu'une fois (UPDATE … WHERE status='transmis') et
// marqué « envoyé » qu'une fois (WHERE status='en cours'). Un envoi « en cours » jamais confirmé
// passe en « erreur » (jamais renvoyé automatiquement : on ne risque pas un 2e email).
import crypto from 'node:crypto';

export const COLD_VARS = ['prenom', 'nom', 'entreprise', 'email'];
const VAR_ALIASES = { prenom: 'prenom', nom: 'nom', name: 'nom', entreprise: 'entreprise', societe: 'entreprise', company: 'entreprise', email: 'email' };
const EMAIL_RE = /^[A-Za-z0-9.!#$%&'*+/=?^_`{|}~-]+@[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?)*\.[A-Za-z]{2,}$/;
export const coldEmailOk = s => { const v = String(s || '').trim(); return v.length <= 254 && EMAIL_RE.test(v); };
const normKey = k => String(k || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');

// Variables inconnues d'un texte (ex. {echeance} dans un modèle de cold emailing) → refusées :
// elles resteraient telles quelles dans l'email reçu.
export const coldUnknownVars = (...txts) => {
  const out = new Set();
  for (const t of txts) for (const m of String(t || '').matchAll(/\{\{?\s*([^{}\s]+)\s*\}?\}/g)) if (!VAR_ALIASES[normKey(m[1])]) out.add('{' + m[1] + '}');
  return [...out];
};

// Remplissage des variables — fonction AUTONOME : son code source est recopié tel quel dans le
// workflow n8n (nœud « Préparer les emails »), pour que l'aperçu du CRM et l'email envoyé soient
// strictement identiques.
export function coldFill(text, c) {
  const nk = k => String(k || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
  const nom = String((c && c.nom) || '').trim();
  const v = {
    prenom: String((c && c.prenom) || '').trim() || nom.split(/\s+/)[0] || '',
    nom,
    entreprise: String((c && c.entreprise) || '').trim(),
    email: String((c && c.email) || '').trim(),
  };
  const alias = { prenom: 'prenom', nom: 'nom', name: 'nom', entreprise: 'entreprise', societe: 'entreprise', company: 'entreprise', email: 'email' };
  return String(text || '')
    .replace(/\{\{?\s*([^{}\s]+)\s*\}?\}/g, (m, k) => (alias[nk(k)] ? v[alias[nk(k)]] : m))
    .replace(/[ \t]+([,.])/g, '$1') // « Bonjour , » → « Bonjour, » quand le prénom manque
    .replace(/[ \t]{2,}/g, ' ');
}

// Message texte → HTML (paragraphes, échappement) + signature + lien de désinscription.
// Également AUTONOME (recopiée dans le workflow n8n).
export function coldHtml(text, sigHtml, unsubUrl) {
  const esc = s => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  const body = String(text || '').trim().split(/\n{2,}/).map(p => '<p style="margin:0 0 12px 0;line-height:1.55">' + esc(p).replace(/\n/g, '<br>') + '</p>').join('\n');
  const sig = sigHtml ? '\n<div style="margin-top:20px">' + sigHtml + '</div>' : '';
  const un = unsubUrl ? '\n<p style="margin:28px 0 0 0;font-size:11px;color:#94a3b8">Vous ne souhaitez plus recevoir nos emails ? <a href="' + esc(unsubUrl) + '" style="color:#94a3b8">Se désinscrire</a></p>' : '';
  return '<div style="font-family:Arial,Helvetica,sans-serif;font-size:14px;color:#1f2937">' + body + sig + un + '</div>';
}

const numIn = (v, def, min, max) => { const n = parseInt(v, 10); return Math.max(min, Math.min(max, Number.isFinite(n) ? n : def)); };
const N = x => Number(x) || 0; // COUNT(*) PostgreSQL = chaîne (bigint) → toujours convertir
const hhmm = (v, def) => { const m = /^(\d{1,2}):(\d{2})$/.exec(String(v || '').trim()); return m && +m[1] < 24 && +m[2] < 60 ? m[1].padStart(2, '0') + ':' + m[2] : def; };
// jours d'envoi : 0 = dimanche … 6 = samedi (par défaut dimanche → jeudi)
const daysOf = v => { const a = [...new Set(String(v ?? '0,1,2,3,4').split(',').map(x => parseInt(x, 10)).filter(x => x >= 0 && x <= 6))].sort(); return a.length ? a : [0, 1, 2, 3, 4]; };

export function createCold(ctx) {
  const foldDesc = ctx.foldDesc || (id => [id]);
  const { run, all, one, insert, update, tsStr, getSetting, setSetting, notify, emit, logSys, sanitizeHtml, smtpCfg, htmlText, coldToken, origin, redis, DISPATCH, docRead, audit } = ctx;
  const LOCK = new Set(); // campagnes en cours de transmission (anti double-lot)
  const FAILS = new Map(); // échecs consécutifs du webhook par campagne

  // ---------- réglages globaux (une seule fois, page Réglages de la rubrique) ----------
  const cfg = async () => ({
    webhook_url: String((await getSetting('cold_webhook_url')) || '').trim(),
    daily_quota: numIn(await getSetting('cold_daily_quota'), 300, 1, 5000),
    stats_url: String((await getSetting('cold_stats_url')) || '').trim(),
    batch_size: numIn(await getSetting('cold_batch_size'), 12, 1, 500),
    pause_s: numIn(await getSetting('cold_pause_s'), 15, 0, 300),
    hours_from: hhmm(await getSetting('cold_hours_from'), '08:30'),
    hours_to: hhmm(await getSetting('cold_hours_to'), '15:45'),
    days: daysOf(await getSetting('cold_days')),
    unsub: (await getSetting('cold_unsub')) !== '0',
    from_email: String((await getSetting('cold_from_email')) || '').trim(),
    from_name: String((await getSetting('cold_from_name')) || '').trim(),
  });
  const saveCfg = async b => {
    if (b.webhook_url !== undefined) {
      const w = String(b.webhook_url || '').trim();
      if (w && !/^https?:\/\/[^\s]+$/i.test(w)) return { error: 'Adresse du webhook invalide — elle doit commencer par https://' };
      await setSetting('cold_webhook_url', w);
    }
    if (b.stats_url !== undefined) {
      const w = String(b.stats_url || '').trim();
      if (w && !/^https?:\/\/[^\s]+$/i.test(w)) return { error: 'Adresse du webhook Compteurs invalide — elle doit commencer par https://' };
      await setSetting('cold_stats_url', w);
    }
    if (b.daily_quota !== undefined) await setSetting('cold_daily_quota', numIn(b.daily_quota, 300, 1, 5000));
    if (b.batch_size !== undefined) await setSetting('cold_batch_size', numIn(b.batch_size, 12, 1, 500));
    if (b.pause_s !== undefined) await setSetting('cold_pause_s', numIn(b.pause_s, 15, 0, 300));
    if (b.hours_from !== undefined) await setSetting('cold_hours_from', hhmm(b.hours_from, '08:30'));
    if (b.hours_to !== undefined) await setSetting('cold_hours_to', hhmm(b.hours_to, '15:45'));
    if (b.days !== undefined) await setSetting('cold_days', daysOf(b.days).join(','));
    if (b.unsub !== undefined) await setSetting('cold_unsub', b.unsub ? '1' : '0');
    if (b.from_email !== undefined) {
      const fe = String(b.from_email || '').trim();
      if (fe && !coldEmailOk(fe)) return { error: 'Adresse d\'expéditeur invalide.' };
      await setSetting('cold_from_email', fe);
    }
    if (b.from_name !== undefined) await setSetting('cold_from_name', String(b.from_name || '').replace(/["<>\r\n]/g, '').trim().slice(0, 80));
    return { ok: 1, ...(await cfg()) };
  };

  // début de la journée (fuseau du serveur : variable TZ, ex. Africa/Algiers) au format de la base (UTC)
  const dayStart = () => { const d = new Date(); d.setHours(0, 0, 0, 0); return tsStr(d); };
  const sentToday = async () => N((await one("SELECT COUNT(*) n FROM cold_sends WHERE sent_at >= ? AND status IN ('en cours','envoyé')", dayStart())).n);
  const EMAILABLE = "c.email IS NOT NULL AND trim(c.email) != '' AND COALESCE(c.optout_email,0)=0";

  const folderWhere = fv => {
    const s = String(fv ?? '');
    const id = parseInt(s, 10);
    if (s === '' || s === 'all') return { w: '', p: [], name: 'Tous les contacts', folder_id: null };
    if (id > 0) { const fl = foldDesc(id); return { w: ' AND c.folder_id IN (' + fl.map(() => '?').join(',') + ')', p: fl, folder_id: id }; } // v6.15 : sous-dossiers compris
    return { w: ' AND (c.folder_id IS NULL OR c.folder_id=0)', p: [], name: 'Sans dossier', folder_id: 0 };
  };
  const templateOf = async tid => {
    const t = tid ? await one('SELECT * FROM templates WHERE id=?', parseInt(tid, 10) || 0) : null;
    if (!t) return { error: 'Choisissez un modèle de message.' };
    if (t.channel === 'whatsapp') return { error: 'Le modèle « ' + t.name + ' » est réservé à WhatsApp — choisissez un modèle Email.' };
    if (!String(t.subject || '').trim()) return { error: 'Le modèle « ' + t.name + ' » n\'a pas d\'objet d\'email — ajoutez-en un dans la rubrique Modèles.' };
    if (!String(t.body || '').trim()) return { error: 'Le modèle « ' + t.name + ' » est vide.' };
    const bad = coldUnknownVars(t.subject, t.body);
    if (bad.length) return { error: 'Le modèle « ' + t.name + ' » contient ' + (bad.length > 1 ? 'des variables inconnues' : 'une variable inconnue') + ' pour le cold emailing : ' + bad.join(', ') + '. Variables possibles : {prenom} {nom} {entreprise} {email}.', template: t };
    return { template: t };
  };

  // Liste des destinataires réellement envoyables + compteurs (aperçu ET création : même calcul)
  const prepare = async (folderSel, templateId, excludeSent) => {
    const fw = folderWhere(folderSel);
    if (fw.folder_id > 0) { const f = await one('SELECT name FROM folders WHERE id=?', fw.folder_id); if (!f) return { error: 'Dossier introuvable — actualisez la page.' }; fw.name = f.name; if (ctx.foldTree) { const t = (await ctx.foldTree('contacts')).find(x => x.id === Number(fw.folder_id)); if (t) fw.name = t.path; } }
    const rows = await all('SELECT c.id, c.name, c.prenom, c.email, c.company FROM contacts c WHERE ' + EMAILABLE + fw.w + ' ORDER BY c.id', ...fw.p);
    const busy = new Set((await all("SELECT DISTINCT lower(trim(s.email)) e FROM cold_sends s JOIN cold_campaigns k ON k.id=s.campaign_id WHERE s.status IN ('en attente','transmis','en cours') AND k.status IN ('en cours','en pause','brouillon')")).map(x => x.e));
    const already = new Set();
    const tid = parseInt(templateId, 10) || 0;
    if (excludeSent && tid) for (const x of await all("SELECT DISTINCT lower(trim(s.email)) e FROM cold_sends s JOIN cold_campaigns k ON k.id=s.campaign_id WHERE s.status='envoyé' AND k.template_id=?", tid)) already.add(x.e);
    const seen = new Set(), list = [];
    const st = { total: rows.length, valid: 0, invalid: 0, duplicates: 0, busy: 0, already: 0, no_prenom: 0, no_entreprise: 0 };
    for (const r of rows) {
      const em = String(r.email || '').trim().toLowerCase();
      if (!coldEmailOk(em)) { st.invalid++; continue; }
      if (seen.has(em)) { st.duplicates++; continue; }
      seen.add(em);
      if (busy.has(em)) { st.busy++; continue; }
      if (already.has(em)) { st.already++; continue; }
      if (!String(r.prenom || '').trim() && !String(r.name || '').trim()) st.no_prenom++;
      if (!String(r.company || '').trim()) st.no_entreprise++;
      list.push({ ...r, email: em });
    }
    st.valid = list.length;
    return { list, stats: st, folder: fw };
  };

  const attsOf = async ids0 => {
    const ids = [...new Set((Array.isArray(ids0) ? ids0 : []).map(x => parseInt(x && x.id !== undefined ? x.id : x, 10)).filter(x => x > 0))].slice(0, 10);
    const d = ids.length ? await all('SELECT id,name,mime,size FROM docs WHERE id IN (' + ids.map(() => '?').join(',') + ')', ...ids) : [];
    if (d.reduce((t, x) => t + N(x.size), 0) > 20 * 1048576) return { error: 'Pièces jointes trop lourdes — 20 Mo maximum au total.' };
    return { atts: d.map(x => ({ id: x.id, name: x.name, size: N(x.size) })) };
  };

  // ---------- aperçu : compteurs + rendu du modèle pour un vrai contact du dossier ----------
  const preview = async q => {
    const p = await prepare(q.folder_id, q.template_id, q.exclude_sent !== '0');
    if (p.error) return p;
    const out = { ...p.stats, folder_name: p.folder.name };
    if (q.template_id) {
      const t = await templateOf(q.template_id);
      if (t.error) out.template_error = t.error;
      if (t.template) {
        const s = p.list[0] || { prenom: 'Karim', name: 'Benali', company: 'Votre entreprise', email: 'karim@exemple.com' };
        const c = { prenom: s.prenom, nom: s.name, entreprise: s.company, email: s.email };
        out.sample = { name: [s.prenom, s.name].filter(Boolean).join(' ') || s.email, email: s.email, real: !!p.list[0] };
        out.subject = coldFill(t.template.subject, c);
        out.body = coldFill(t.template.body, c);
      }
    }
    return out;
  };

  const stuckMinutes = k => Math.max(120, Math.ceil((k.batch_size * (k.pause_s + 20)) / 60) + 30);

  // ---------- création (+ démarrage immédiat) ----------
  const create = async (b, who) => {
    const k = await cfg();
    if (!k.webhook_url) return { error: 'Le webhook n8n n\'est pas encore réglé — ouvrez « Réglages » de la rubrique Cold Emailing.', code: 'no_webhook' };
    const t = await templateOf(b.template_id);
    if (t.error) return { error: t.error };
    const a0 = await attsOf(b.attachments);
    if (a0.error) return a0;
    if (!fromOf(k, await smtpCfg()).from_email) return { error: 'Renseignez l\'email expéditeur (adresse validée dans Brevo) dans Réglages.', code: 'no_from' };
    const p = await prepare(b.folder_id, b.template_id, b.exclude_sent !== false && b.exclude_sent !== 0 && b.exclude_sent !== '0');
    if (p.error) return p;
    if (!p.list.length) {
      const s = p.stats;
      return { error: !s.total ? 'Aucun contact avec une adresse email dans « ' + p.folder.name + ' ».' : 'Aucun destinataire à envoyer : ' + [s.invalid && s.invalid + ' adresse(s) invalide(s)', s.duplicates && s.duplicates + ' doublon(s)', s.busy && s.busy + ' déjà dans une campagne en cours', s.already && s.already + ' ont déjà reçu ce modèle'].filter(Boolean).join(', ') + '.' };
    }
    const tpl = t.template;
    const nm = String(b.name || '').trim().slice(0, 120) || (tpl.name + ' — ' + p.folder.name).slice(0, 120);
    const now = tsStr(new Date());
    const start = b.start !== false && b.start !== 0;
    const ins = await insert('cold_campaigns', {
      name: nm, folder_id: p.folder.folder_id || null, folder_name: p.folder.name, template_id: tpl.id, template_name: tpl.name,
      subject: String(tpl.subject).slice(0, 300), body: String(tpl.body).slice(0, 20000),
      daily_quota: k.daily_quota, batch_size: k.batch_size, webhook_url: k.webhook_url, mode: 'workflow',
      attachments: JSON.stringify(a0.atts), signature: b.signature === undefined ? 1 : (b.signature ? 1 : 0),
      status: start ? 'en cours' : 'brouillon', created: now, started_at: start ? now : null,
    });
    for (let i = 0; i < p.list.length; i += 300) {
      const ch = p.list.slice(i, i + 300);
      await run('INSERT INTO cold_sends (campaign_id, contact_id, email, name, prenom, company, status, unsub, created) VALUES ' + ch.map(() => '(?,?,?,?,?,?,?,?,?)').join(','),
        ...ch.flatMap(c => [ins.id, c.id, c.email, c.name || '', c.prenom || '', c.company || '', 'en attente', crypto.randomBytes(12).toString('hex'), now]));
    }
    try { await audit(null, 'cold_campaigns', ins.id, 'création', nm + ' — ' + p.list.length + ' destinataire(s) — ' + (who || '')); } catch {}
    emit('cold.created', { campaign_id: ins.id, contacts: p.list.length });
    // webhook 1 : la campagne entière est remise à n8n (on attend au plus 4 s sa réponse)
    // v6.13 : réponse immédiate — le webhook part en arrière-plan (le clic « Envoyer » ne fait plus attendre)
    if (start) setTimeout(() => dispatchNow(ins.id).catch(e => console.error('cold dispatch #' + ins.id + ' : ' + e.message)), 50);
    return { ok: 1, id: ins.id, queued: p.list.length, stats: p.stats, dispatch: start ? { pending: 1 } : null };
  };

  // ---------- transmission d'un lot au workflow n8n ----------
  // expéditeur : réglage Cold Emailing, sinon identifiant SMTP du CRM (s'il s'agit d'une adresse)
  const fromOf = (k, sm) => {
    const em = k.from_email || (coldEmailOk(sm.user) ? String(sm.user).trim() : '');
    const nm = (k.from_name || sm.fromName || '').replace(/["<>\r\n]/g, '').trim();
    return { from_email: em, from_name: nm, from: em ? (nm ? '"' + nm + '" <' + em + '>' : em) : '' };
  };
  // Webhook 1 : seulement le dossier, les ids et le message (le reste, n8n le lit dans la base du CRM)
  const payloadOf = async (c, rows) => {
    const org = origin();
    const tok = await coldToken();
    let atts = []; try { atts = JSON.parse(c.attachments || '[]'); } catch {}
    return {
      event: 'campagne',
      campaign_id: c.id,
      dossier: c.folder_name || '',
      ids: rows.map(r => r.id),
      contacts: rows.map(r => r.contact_id),
      message: { modele: c.template_name || '', objet: c.subject || '', texte: c.body || '' },
      pieces_jointes: atts.map(a => ({ nom: a.name, url: org + '/api/hooks/cold-file/' + tok + '/' + a.id })),
    };
  };
  // Ce que le workflow lit dans la table settings du CRM (expéditeur, signature, liens) — tenu à jour à chaque envoi
  const syncForN8n = async (k, c) => {
    const sm = await smtpCfg();
    const f = fromOf(k, sm);
    const sig = (c.signature === null || c.signature === undefined || N(c.signature)) ? sanitizeHtml(sm.sig || '') : '';
    await setSetting('cold_n8n_from_email', f.from_email);
    await setSetting('cold_n8n_from_name', f.from_name);
    await setSetting('cold_n8n_sig_html', sig);
    await setSetting('cold_n8n_unsub_base', k.unsub ? origin() + '/d/' : '');
    await setSetting('cold_n8n_file_base', origin() + '/api/hooks/cold-file/' + (await coldToken()) + '/');
  };

  const maybeFinish = async cid => {
    const c = await one('SELECT id,name,status FROM cold_campaigns WHERE id=?', cid);
    if (!c || c.status !== 'en cours') return false;
    const left = N((await one("SELECT COUNT(*) n FROM cold_sends WHERE campaign_id=? AND status IN ('en attente','transmis','en cours')", cid)).n);
    if (left) return false;
    const st = await statsOf([cid]);
    const s = st[cid] || {};
    await run("UPDATE cold_campaigns SET status='terminée', finished_at=? WHERE id=? AND status='en cours'", tsStr(new Date()), cid);
    await notify({ source: 'n8n', type: 'workflow', severity: s.error ? 'warning' : 'info', title: 'Cold emailing terminé : ' + c.name, message: N(s.sent) + ' email(s) envoyé(s)' + (s.error ? ', ' + s.error + ' en erreur' : '') + '.', meta: { campaign_id: cid }, dedupe: 'cold_done:' + cid });
    emit('cold.done', { campaign_id: cid, ...s });
    return true;
  };

  // Webhook 1 : envoie à n8n le dossier, les ids « en attente » et le message. n8n les passe « transmis »
  // dans la base du CRM ; son cron (toutes les 15 min) les envoie ensuite par lots.
  const dispatchNow = async (cid) => {
    if (LOCK.has(cid)) return { skip: 'Transmission déjà en cours.' };
    LOCK.add(cid);
    try {
      const c = await one('SELECT * FROM cold_campaigns WHERE id=?', cid);
      if (!c) return { error: 'Campagne introuvable.' };
      if (c.status !== 'en cours') return { skip: 'La campagne n\'est pas en cours.' };
      const k = await cfg();
      const hook = k.webhook_url || c.webhook_url;
      if (!hook) { await run('UPDATE cold_campaigns SET last_error=? WHERE id=?', 'Webhook n8n non réglé — ouvrez les Réglages du Cold Emailing.', cid); return { error: 'Webhook n8n non réglé.' }; }
      await run("UPDATE cold_sends SET status='erreur', error='Contact désinscrit' WHERE campaign_id=? AND status='en attente' AND contact_id IN (SELECT id FROM contacts WHERE COALESCE(optout_email,0)=1)", cid);
      const rows = await all("SELECT id, contact_id FROM cold_sends WHERE campaign_id=? AND status='en attente' ORDER BY id", cid);
      if (!rows.length) { await maybeFinish(cid); return { skip: 'Campagne déjà remise à n8n.' }; }
      await syncForN8n(k, c);
      const now = tsStr(new Date());
      let errMsg = '';
      try {
        const res = await fetch(hook, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(await payloadOf(c, rows)), signal: AbortSignal.timeout(20000), ...DISPATCH });
        if (!res.ok) {
          const tx = (await res.text().catch(() => '')).slice(0, 120);
          errMsg = 'HTTP ' + res.status + (tx ? ' ' + tx : '') + (res.status === 404 ? ' — le workflow n8n n\'est pas activé (bouton « Active ») ou l\'adresse est fausse' : res.status === 401 || res.status === 403 ? ' — le nœud Webhook n8n exige une authentification : mettez « None »' : '');
        }
      } catch (e) {
        errMsg = (e && e.name === 'TimeoutError') ? 'n8n ne répond pas (20 s) — le nœud Webhook doit répondre « Immediately »' : 'n8n injoignable (' + String((e && e.cause && e.cause.code) || (e && e.message) || e).slice(0, 80) + ')';
      }
      if (errMsg) {
        const f = (FAILS.get(cid) || 0) + 1;
        FAILS.set(cid, f);
        await run('UPDATE cold_campaigns SET last_error=? WHERE id=?', 'Webhook n8n : ' + errMsg, cid);
        if (f >= 5) {
          await run("UPDATE cold_campaigns SET status='en pause' WHERE id=?", cid);
          FAILS.delete(cid);
          await notify({ source: 'n8n', type: 'workflow', severity: 'critical', title: 'Cold emailing en pause : ' + c.name, message: '5 échecs de suite du webhook n8n — ' + errMsg + '. Corrigez puis cliquez « Reprendre ».', meta: { campaign_id: cid }, dedupe: 'cold_fail:' + cid + ':' + now });
        }
        logSys('warn', 'cold', 'Webhook Cold Emailing en échec (campagne #' + cid + ')', errMsg, 'cold dispatch', '');
        return { error: errMsg };
      }
      FAILS.delete(cid);
      await run('UPDATE cold_campaigns SET last_dispatch=?, last_error=NULL WHERE id=?', now, cid);
      return { ok: 1, handed: rows.length };
    } finally { LOCK.delete(cid); }
  };

  // ---------- Webhook 2 : compteurs Redis de n8n, lus toutes les 15 min ----------
  let STATS = null, lastPoll = 0;
  const statsGet = async () => { if (STATS) return STATS; try { STATS = JSON.parse((await getSetting('cold_stats_last')) || 'null'); } catch {} return STATS; };
  const pollStats = async force => {
    const k = await cfg();
    if (!k.stats_url) return null;
    if (!force && Date.now() - lastPoll < 15 * 60000) return statsGet();
    lastPoll = Date.now();
    const ids = (await all("SELECT id FROM cold_campaigns WHERE status IN ('en cours','en pause') OR finished_at >= ? ORDER BY id DESC LIMIT 100", tsStr(new Date(Date.now() - 3 * 86400000)))).map(r => r.id);
    let out;
    try {
      const res = await fetch(k.stats_url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ event: 'compteurs', campaign_ids: ids }), signal: AbortSignal.timeout(15000), ...DISPATCH });
      const j = res.ok ? await res.json().catch(() => null) : null;
      out = j && typeof j === 'object'
        ? { at: tsStr(new Date()), today: N(j.today ?? j.sent), lock: !!j.lock, campaigns: j.campaigns && typeof j.campaigns === 'object' ? j.campaigns : {} }
        : { at: tsStr(new Date()), error: res.ok ? 'Réponse illisible — le webhook Compteurs doit répondre en JSON (nœud « Respond to Webhook »).' : 'HTTP ' + res.status + (res.status === 404 ? ' — workflow non activé ou adresse fausse' : '') };
    } catch (e) {
      out = { at: tsStr(new Date()), error: e && e.name === 'TimeoutError' ? 'n8n ne répond pas (15 s)' : 'n8n injoignable' };
    }
    if (out.error && STATS && !STATS.error) out = { ...STATS, error: out.error, error_at: out.at }; // on garde les derniers chiffres connus
    STATS = out;
    try { await setSetting('cold_stats_last', JSON.stringify(out)); } catch {}
    return out;
  };

  // ---------- autopilote (60 s) : réparations sûres + lot suivant + clôture ----------
  let busy = false;
  const autopilot = async () => {
    if (busy) return;
    busy = true;
    try {
      const k = await cfg();
      // v6.13 : « transmis » = remis à n8n, en attente de son cron (peut durer des jours) → on n'y touche plus
      // réservé par n8n mais jamais confirmé → « erreur » (on ne sait pas si l'email est parti : pas de renvoi automatique)
      await run("UPDATE cold_sends SET status='erreur', error=? WHERE status='en cours' AND sent_at < ?", 'Envoi non confirmé par n8n — vérifiez l\'exécution dans n8n avant de relancer', tsStr(new Date(Date.now() - stuckMinutes(k) * 60000)));
      for (const c of await all("SELECT id FROM cold_campaigns WHERE status='en cours' ORDER BY id")) {
        try {
          if (await maybeFinish(c.id)) continue;
          const k2 = await one('SELECT last_dispatch FROM cold_campaigns WHERE id=?', c.id);
          if (!k2.last_dispatch || k2.last_dispatch < tsStr(new Date(Date.now() - 10 * 60000))) await dispatchNow(c.id);
        } catch (e) { console.error('cold autopilot #' + c.id + ' : ' + e.message); }
      }
      try { await pollStats(false); } catch (e) { console.error('cold compteurs : ' + e.message); }
    } finally { busy = false; }
  };

  // ---------- compteurs ----------
  const statsOf = async ids => {
    const out = {};
    for (const id of ids) out[id] = { pending: 0, queued: 0, running: 0, sent: 0, error: 0 };
    if (!ids.length) return out;
    const key = { 'en attente': 'pending', 'transmis': 'queued', 'en cours': 'running', 'envoyé': 'sent', 'erreur': 'error' };
    for (let i = 0; i < ids.length; i += 200) {
      const ch = ids.slice(i, i + 200);
      for (const r of await all('SELECT campaign_id, status, COUNT(*) n FROM cold_sends WHERE campaign_id IN (' + ch.map(() => '?').join(',') + ') GROUP BY campaign_id, status', ...ch)) {
        if (out[r.campaign_id] && key[r.status]) out[r.campaign_id][key[r.status]] = N(r.n);
      }
    }
    return out;
  };
  // compteur Redis « en cours » écrit par le workflow (lu directement, sans appel HTTP à n8n)
  const redisLive = async ids => {
    if (!redis || !ids.length) return null;
    try {
      const keys = ids.map(id => 'crm:cold:' + id + ':en_cours');
      const vals = await Promise.race([redis.mGet(keys), new Promise((_, rej) => setTimeout(() => rej(new Error('timeout')), 800))]);
      const o = {};
      ids.forEach((id, i) => { o[id] = vals[i] === null || vals[i] === undefined ? null : N(vals[i]); });
      return o;
    } catch { return null; }
  };

  const overview = async () => {
    const k = await cfg();
    const [folders, counts, templates, camps, today, docs] = await Promise.all([
      ctx.foldTree ? ctx.foldTree('contacts') : all('SELECT id, name FROM folders ORDER BY lower(name)'),
      all('SELECT c.folder_id, COUNT(*) n FROM contacts c WHERE ' + EMAILABLE + ' GROUP BY c.folder_id'),
      all("SELECT id, name, subject, body, channel FROM templates WHERE COALESCE(channel,'both') != 'whatsapp' ORDER BY lower(name)"),
      all('SELECT id, name, folder_name, template_name, status, created, started_at, finished_at, last_dispatch, last_error, attachments FROM cold_campaigns ORDER BY id DESC LIMIT 60'),
      sentToday(),
      all('SELECT id, name, size FROM docs ORDER BY id DESC LIMIT 200'),
    ]);
    const cmap = {}; let noFolder = 0, all0 = 0;
    for (const r of counts) { const n = N(r.n); all0 += n; if (r.folder_id) cmap[r.folder_id] = n; else noFolder += n; }
    const ids = camps.map(c => c.id);
    const stats = await statsOf(ids);
    const live = await redisLive(camps.filter(c => c.status === 'en cours').map(c => c.id));
    const sm = await smtpCfg();
    const tok = await coldToken();
    const n8n = await statsGet();
    return {
      settings: k, redis: !!redis, today, all: all0, noFolder, n8n,
      docs: docs.map(d => ({ id: d.id, name: d.name, size: N(d.size) })),
      folders: folders.map(f => ({ id: f.id, name: f.path || f.name, depth: f.depth || 0, n: foldDesc(f.id).reduce((s, d) => s + (cmap[d] || 0), 0) })),
      templates: templates.map(t => ({ id: t.id, name: t.name, subject: t.subject || '', excerpt: String(t.body || '').slice(0, 160), unknown: coldUnknownVars(t.subject, t.body) })),
      campaigns: camps.map(c => ({ ...c, stats: stats[c.id], live: live ? live[c.id] : null, n8n: n8n && n8n.campaigns ? n8n.campaigns[c.id] || null : null })),
      sig_preview: htmlText(sm.sig || '').replace(/\s+/g, ' ').trim().slice(0, 120),
      workflow_url: origin() + '/api/hooks/cold-workflow/' + tok,
    };
  };
  // suivi léger (sondé toutes les 5 s quand une campagne tourne)
  const live = async () => {
    const camps = await all("SELECT id, status, last_error FROM cold_campaigns WHERE status IN ('en cours','en pause') OR finished_at >= ? ORDER BY id DESC LIMIT 30", dayStart());
    const ids = camps.map(c => c.id);
    const [stats, rl, today] = await Promise.all([statsOf(ids), redisLive(camps.filter(c => c.status === 'en cours').map(c => c.id)), sentToday()]);
    return { today, campaigns: camps.map(c => ({ ...c, stats: stats[c.id], live: rl ? rl[c.id] : null })) };
  };

  // ---------- routes /api/cold/... (droit « cold » vérifié par le serveur) ----------
  const api = async ({ method, id, sub, b, q, who, send }) => {
    if (id === 'overview' && method === 'GET') return send(200, await overview());
    if (id === 'live' && method === 'GET') return send(200, await live());
    if (id === 'preview' && method === 'GET') { const r = await preview(Object.fromEntries(q)); return send(r.error ? 400 : 200, r); }
    if (id === 'settings' && method === 'GET') return send(200, await cfg());
    if (id === 'settings' && method === 'POST') { const r = await saveCfg(b || {}); return send(r.error ? 400 : 200, r); }
    if (id === 'stats' && method === 'POST') { const r = await pollStats(true); return send(r ? 200 : 400, r || { error: 'Webhook Compteurs non réglé (Réglages).' }); }
    if (id === 'test-webhook' && method === 'POST' && b && b.which === 'stats') {
      const tgt = String(b.webhook_url || (await cfg()).stats_url || '').trim();
      if (!tgt) return send(400, { error: 'Renseignez d\'abord l\'adresse du webhook Compteurs.' });
      const t0 = Date.now();
      try {
        const res = await fetch(tgt, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ event: 'compteurs', campaign_ids: [] }), signal: AbortSignal.timeout(15000), ...DISPATCH });
        const j = res.ok ? await res.json().catch(() => null) : null;
        const ok = !!(j && typeof j === 'object' && !Array.isArray(j));
        return send(200, { ok, http: res.status, ms: Date.now() - t0, hint: ok ? 'Compteurs reçus.' : res.ok ? 'n8n répond mais pas en JSON — le nœud Webhook doit répondre « Using Respond to Webhook Node ».' : res.status === 404 ? 'Workflow non activé ou adresse incorrecte (URL de PRODUCTION).' : 'Ouvrez les Exécutions dans n8n.' });
      } catch (e) { return send(200, { ok: false, http: 0, ms: Date.now() - t0, hint: 'Connexion impossible — vérifiez l\'adresse.' }); }
    }
    if (id === 'test-webhook' && method === 'POST') {
      const tgt = String((b && b.webhook_url) || (await cfg()).webhook_url || '').trim();
      if (!tgt) return send(400, { error: 'Renseignez d\'abord l\'adresse du webhook.' });
      const t0 = Date.now();
      try {
        const res = await fetch(tgt, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ event: 'test', campaign_id: 0, message: 'Test de connexion depuis le CRM — aucun email n\'est envoyé.' }), signal: AbortSignal.timeout(15000), ...DISPATCH });
        const ms = Date.now() - t0;
        const hint = res.ok ? 'Le workflow a bien reçu le test (aucun email envoyé).' : res.status === 404 ? 'Workflow non activé (bouton « Active » dans n8n) ou adresse incorrecte — utilisez l\'URL de PRODUCTION du nœud Webhook.' : res.status === 401 || res.status === 403 ? 'Le nœud Webhook exige une authentification — mettez « None ».' : 'Ouvrez les Exécutions dans n8n pour voir l\'erreur.';
        return send(200, { ok: res.ok, http: res.status, ms, hint });
      } catch (e) {
        return send(200, { ok: false, http: 0, ms: Date.now() - t0, hint: e && e.name === 'TimeoutError' ? 'n8n ne répond pas — vérifiez que le nœud Webhook répond « Immediately ».' : 'Connexion impossible — vérifiez l\'adresse.' });
      }
    }
    if (!id && method === 'POST') { const r = await create(b || {}, who); return send(r.error ? 400 : 200, r); }
    if (!id && method === 'GET') return send(200, await overview());
    const cid = parseInt(id, 10);
    if (!cid) return send(404, { error: 'introuvable' });
    const c = await one('SELECT * FROM cold_campaigns WHERE id=?', cid);
    if (!c) return send(404, { error: 'Campagne introuvable.' });
    if (sub === 'pause' && method === 'POST') { await run("UPDATE cold_campaigns SET status='en pause' WHERE id=? AND status IN ('en cours','brouillon')", cid); return send(200, { ok: 1, status: 'en pause' }); }
    if ((sub === 'start' || sub === 'resume') && method === 'POST') {
      const s = (await statsOf([cid]))[cid];
      if (!s.pending && !s.queued && !s.running) return send(400, { error: s.error ? 'Il ne reste que des envois en erreur — cliquez « Relancer les erreurs ».' : 'Tous les contacts ont déjà été traités.' });
      FAILS.delete(cid);
      await run("UPDATE cold_campaigns SET status='en cours', started_at=COALESCE(started_at,?), finished_at=NULL, last_error=NULL WHERE id=?", tsStr(new Date()), cid);
      return send(200, { ok: 1, status: 'en cours', dispatch: await dispatchNow(cid) });
    }
    // renvoyer la campagne à n8n (ex. Redis vidé) — sans doublon possible
    if (sub === 'resend' && method === 'POST') {
      if (c.status !== 'en cours') await run("UPDATE cold_campaigns SET status='en cours', finished_at=NULL WHERE id=?", cid);
      await run('UPDATE cold_campaigns SET last_dispatch=NULL WHERE id=?', cid);
      const r = await dispatchNow(cid);
      return send(r.error ? 400 : 200, r.error ? r : { ok: 1, dispatch: r });
    }
    if (sub === 'retry' && method === 'POST') {
      const r = await run("UPDATE cold_sends SET status='en attente', error=NULL, sent_at=NULL WHERE campaign_id=? AND status='erreur' AND COALESCE(error,'') != 'Contact désinscrit' AND contact_id NOT IN (SELECT id FROM contacts WHERE COALESCE(optout_email,0)=1)", cid);
      const n = N(r.changes);
      if (!n) return send(400, { error: 'Aucun envoi à relancer.' });
      await run("UPDATE cold_campaigns SET status='en cours', finished_at=NULL, last_error=NULL WHERE id=?", cid);
      return send(200, { ok: 1, retried: n, dispatch: await dispatchNow(cid) });
    }
    if (sub === 'status' && method === 'GET') { const s = (await statsOf([cid]))[cid]; const rl = await redisLive([cid]); return send(200, { campaign: { id: c.id, name: c.name, status: c.status, last_error: c.last_error }, ...s, live: rl ? rl[cid] : null, today: await sentToday() }); }
    if (sub === 'log' && method === 'GET') {
      const st = String(q.get('status') || '');
      const ok = ['en attente', 'transmis', 'en cours', 'envoyé', 'erreur'].includes(st);
      return send(200, await all('SELECT id, contact_id, email, name, prenom, status, error, sent_at FROM cold_sends WHERE campaign_id=?' + (ok ? ' AND status=?' : '') + ' ORDER BY id DESC LIMIT 300', ...(ok ? [cid, st] : [cid])));
    }
    if (method === 'PUT' && !sub) {
      if (b.name !== undefined) await update('cold_campaigns', cid, { name: String(b.name || '').trim().slice(0, 120) || c.name });
      return send(200, { ok: 1 });
    }
    if (method === 'DELETE' && !sub) {
      // v6.12 : suppression toujours possible (une campagne bloquée « transmis » — n8n muet — ne pouvait plus être supprimée).
      // On met d'abord en pause, puis on efface la file : n8n ne trouve plus rien à réserver et s'arrête de lui-même.
      await update('cold_campaigns', cid, { status: 'en pause' });
      await run('DELETE FROM cold_sends WHERE campaign_id=?', cid);
      await run('DELETE FROM cold_campaigns WHERE id=?', cid);
      return send(200, { ok: 1 });
    }
    return send(404, { error: 'introuvable' });
  };

  // ---------- webhooks publics (token) ----------
  // POST /api/hooks/cold/<token> — rappel du workflow : { campaign_id, event:'batch_done' }
  // (compatibilité : send_ids:[…] → envoyé, failed_ids:[…] → erreur, si le workflow n'écrit pas en base)
  const hook = async d2 => {
    const cid = parseInt(d2.campaign_id || d2.campaign || d2.id, 10) || 0;
    if (!cid) return [400, { error: 'campaign_id requis.' }];
    const c = await one('SELECT id, status FROM cold_campaigns WHERE id=?', cid);
    if (!c) return [404, { error: 'Campagne introuvable.' }];
    const ids = a => (Array.isArray(a) ? a : String(a || '').split(/[,|]/)).map(x => parseInt(x, 10)).filter(x => x > 0).slice(0, 2000);
    const ok = ids(d2.send_ids), ko = ids(d2.failed_ids);
    const now = tsStr(new Date());
    for (let i = 0; i < ok.length; i += 400) {
      const ch = ok.slice(i, i + 400), ph = ch.map(() => '?').join(',');
      await run("UPDATE contacts SET envoye='Envoyé', dernier_envoi=?, envois=COALESCE(envois,0)+1 WHERE id IN (SELECT contact_id FROM cold_sends WHERE campaign_id=? AND status IN ('en attente','transmis','en cours') AND id IN (" + ph + '))', now, cid, ...ch);
      await run("UPDATE cold_sends SET status='envoyé', sent_at=?, error=NULL WHERE campaign_id=? AND status IN ('en attente','transmis','en cours') AND id IN (" + ph + ')', now, cid, ...ch);
    }
    for (let i = 0; i < ko.length; i += 400) {
      const ch = ko.slice(i, i + 400);
      await run("UPDATE contacts SET envoye='Erreur', dernier_envoi=? WHERE id IN (SELECT contact_id FROM cold_sends WHERE campaign_id=? AND status IN ('transmis','en cours') AND id IN (" + ch.map(() => '?').join(',') + '))', now, cid, ...ch);
      await run("UPDATE cold_sends SET status='erreur', error=? WHERE campaign_id=? AND status IN ('transmis','en cours') AND id IN (" + ch.map(() => '?').join(',') + ')', String(d2.error || 'Erreur signalée par n8n').slice(0, 300), cid, ...ch);
    }
    const ev = String(d2.event || '').toLowerCase();
    if (['batch_done', 'done', 'finish', 'finished', 'terminée', 'lot_termine'].includes(ev)) {
      // fin d'un LOT : la campagne n'est clôturée que si la file est vraiment vide, sinon lot suivant
      setTimeout(() => { maybeFinish(cid).catch(e => console.error('cold fin #' + cid + ' : ' + e.message)); }, 1500);
    }
    return [200, { ok: 1, campaign: cid, ...((await statsOf([cid]))[cid]) }];
  };
  // pièce jointe : seuls les documents joints à une campagne sont téléchargeables avec ce lien
  const fileAllowed = async docId => {
    for (const r of await all("SELECT attachments FROM cold_campaigns WHERE attachments IS NOT NULL AND attachments != '' AND attachments != '[]'")) {
      try { if (JSON.parse(r.attachments || '[]').some(x => parseInt(x.id, 10) === docId)) return true; } catch {}
    }
    return false;
  };

  // ---------- désinscription publique /d/<code> (GET = page de confirmation, POST = désinscrit) ----------
  const page = (t, m, form) => '<!doctype html><html lang="fr"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>' + t + '</title><style>body{font-family:system-ui,-apple-system,Segoe UI,Roboto,sans-serif;background:#f7f8fa;color:#0f172a;display:grid;place-items:center;min-height:100vh;margin:0;padding:20px}.c{background:#fff;border:1px solid #eceef3;border-radius:16px;padding:32px;max-width:440px;text-align:center;box-shadow:0 4px 12px rgba(15,23,42,.06)}h1{font-size:19px;margin:0 0 10px}p{color:#64748b;line-height:1.5;margin:0 0 18px}button{background:#4f46e5;color:#fff;border:0;border-radius:10px;padding:12px 22px;font-size:15px;cursor:pointer}</style></head><body><div class="c"><h1>' + t + '</h1><p>' + m + '</p>' + (form || '') + '</div></body></html>';
  const unsubscribe = async (code, method) => {
    if (!/^[a-f0-9]{24}$/.test(code)) return [404, page('Lien invalide', 'Ce lien de désinscription est invalide.')];
    const s = await one('SELECT id, contact_id, email FROM cold_sends WHERE unsub=?', code);
    if (!s) return [404, page('Lien invalide', 'Ce lien de désinscription est invalide ou a expiré.')];
    if (method !== 'POST') return [200, page('Se désinscrire', 'Vous ne recevrez plus nos emails de prospection à l\'adresse <b>' + String(s.email).replace(/[<>&"]/g, '') + '</b>.', '<form method="post"><button type="submit">Confirmer la désinscription</button></form>')];
    if (s.contact_id) await run('UPDATE contacts SET optout_email=1 WHERE id=?', s.contact_id);
    await run('UPDATE contacts SET optout_email=1 WHERE lower(trim(email))=?', String(s.email || '').toLowerCase());
    await run("UPDATE cold_sends SET status='erreur', error='Contact désinscrit' WHERE lower(trim(email))=? AND status='en attente'", String(s.email || '').toLowerCase());
    try { await audit(s.contact_id || null, 'contacts', s.contact_id || 0, 'désinscription', 'Désinscription des emails de prospection (lien dans l\'email)'); } catch {}
    return [200, page('C\'est fait', 'Vous êtes désinscrit : vous ne recevrez plus nos emails de prospection.')];
  };

  // migration unique v6.12 : les campagnes d'avant (sans modèle) ne repartent jamais toutes seules —
  // elles passent en pause ; l'utilisateur vérifie puis clique « Reprendre » s'il le souhaite.
  setTimeout(async () => {
    try {
      if ((await getSetting('cold_v612_migrated')) === '1') return;
      if (!(await getSetting('cold_webhook_url'))) {
        const w0 = await one("SELECT webhook_url FROM cold_campaigns WHERE webhook_url IS NOT NULL AND webhook_url != '' ORDER BY id DESC LIMIT 1");
        if (w0 && w0.webhook_url) await setSetting('cold_webhook_url', w0.webhook_url); // ancien webhook repris dans les Réglages
      }
      await run("UPDATE cold_sends SET status='en attente', sent_at=NULL WHERE status='transmis'");
      await run("UPDATE cold_campaigns SET status='en pause', last_error=? WHERE status='en cours' AND template_id IS NULL", 'Campagne créée avant la v6.12 — importez le nouveau workflow n8n puis cliquez « Reprendre ».');
      await setSetting('cold_v612_migrated', '1');
    } catch (e) { console.error('migration cold v6.12 : ' + e.message); }
  }, 3000);
  // migration unique v6.13 : les campagnes en cours sont remises à n8n avec le webhook 1 (nouveau workflow à cron)
  setTimeout(async () => {
    try {
      if ((await getSetting('cold_v613_migrated')) === '1') return;
      await setSetting('cold_v613_migrated', '1');
    } catch (e) { console.error('migration cold v6.13 : ' + e.message); }
  }, 4000);
  // v6.14 : rattrapage unique — les emails Cold Emailing envoyés AVANT la traçabilité remplissent
  // « envoye », « dernier_envoi » et le compteur « envois » (jamais diminué) des contacts concernés.
  setTimeout(async () => {
    try {
      if ((await getSetting('cold_v614_backfill')) === '1') return;
      const rows = await all("SELECT contact_id, COUNT(*) n, MAX(sent_at) last FROM cold_sends WHERE status='envoyé' AND contact_id IS NOT NULL GROUP BY contact_id");
      for (const r of rows) {
        const c = await one('SELECT envois, dernier_envoi FROM contacts WHERE id=?', r.contact_id);
        if (!c) continue;
        const last = c.dernier_envoi && c.dernier_envoi > (r.last || '') ? c.dernier_envoi : (r.last || c.dernier_envoi || null);
        await run('UPDATE contacts SET envois=?, dernier_envoi=?, envoye=COALESCE(envoye, ?) WHERE id=?', Math.max(N(c.envois), N(r.n)), last, 'Envoyé', r.contact_id);
      }
      await setSetting('cold_v614_backfill', '1');
    } catch (e) { console.error('rattrapage envois v6.14 : ' + e.message); }
  }, 6000);
  return { api, hook, fileAllowed, unsubscribe, autopilot, workflowJson, cfg };
}

// =====================================================================================
// Workflow n8n prêt à importer — « CRM — Cold Emailing » — MÊME STRUCTURE que le workflow Google Sheets +
// Brevo du client, la feuille Google étant remplacée par la base PostgreSQL du CRM :
//  Webhook CRM → Mettre en file (le CRM envoie dossier + ids + message)
//  Schedule Trigger → Redis lock → Quota → Redis poser lock → Get rows (CRM) → Préparer les emails
//    → Loop Over Items → Send Email (Brevo) → Envoi réussi ? → Marquer envoyé / Marquer erreur
//    → Redis +1 → Wait 15 secondes → Loop … → Redis liberer lock
//  Webhook compteurs → Redis compteur → Respond to Webhook
// =====================================================================================
const uid = n => '6e1c0000-0000-4000-8000-' + String(n).padStart(12, '0');
const LOOP = "$('Loop Over Items').item.json";
const ifNode = (id, left, op) => ({
  conditions: {
    options: { caseSensitive: true, leftValue: '', typeValidation: 'loose', version: 2 },
    conditions: [{ id: uid(id), leftValue: left, rightValue: '', operator: op }],
    combinator: 'and',
  },
  options: {},
});
const QUOTA_JS = `// fenetre 8h30 -> 15h45 (dernier lancement) — le nombre par lancement et le maximum par jour
// se reglent dans le CRM (Cold Emailing → Réglages) et sont appliques par « Get rows (CRM) ».
const now = $now;
const minutes = now.hour * 60 + now.minute;
if (minutes < 510 || minutes > 945) { return []; }

const lock = $('Redis lock').first().json.lock;
if (lock) { return []; }

return [{ json: { ok: true } }];`;
const PREPARE_JS = `// Un email par contact : variables {prenom} {nom} {entreprise} {email} remplacees, signature,
// lien de desinscription et pieces jointes du CRM.
${coldFill.toString()}
${coldHtml.toString()}
return $input.all().map(i => i.json).filter(r => r && r.send_id).map(r => {
  const c = { prenom: r.prenom, nom: r.nom, entreprise: r.entreprise, email: r.email };
  const texte = coldFill(r.texte, c);
  const unsub = r.unsub_base && r.unsub ? r.unsub_base + r.unsub : '';
  let pj = [];
  try { pj = JSON.parse(r.pieces_jointes || '[]').map(a => ({ url: r.file_base + a.id, name: a.name })); } catch (e) {}
  const brevo = {
    sender: r.from_name ? { name: r.from_name, email: r.from_email } : { email: r.from_email },
    to: [{ email: r.email }],
    subject: coldFill(r.objet, c).replace(/[\\r\\n]+/g, ' ').trim(),
    htmlContent: coldHtml(texte, r.sig_html, unsub),
  };
  if (pj.length) brevo.attachment = pj;
  return { json: { send_id: r.send_id, email: r.email, brevo } };
});`;
const SQL_QUEUE = `-- Le CRM envoie : dossier, ids, message. On met ces ids en file d'envoi (une seule fois).
WITH f AS (
  UPDATE cold_sends SET status = 'transmis'
   WHERE campaign_id = $1 AND status = 'en attente'
     AND id = ANY (string_to_array($2, '|')::int[])
  RETURNING id
)
SELECT count(*)::int AS en_file FROM f;`;
const SQL_ROWS = `-- Comme « Get rows in sheet » + « Filtrer et limiter » : prend les contacts a envoyer dans le CRM
-- (la campagne la plus ancienne d'abord), limite au nombre par lancement et au maximum du jour,
-- et les reserve pour qu'ils ne partent jamais deux fois.
WITH reglages AS (
  SELECT COALESCE(NULLIF((SELECT value FROM settings WHERE key = 'cold_batch_size'), ''), '12')::int AS par_run,
         COALESCE(NULLIF((SELECT value FROM settings WHERE key = 'cold_daily_quota'), ''), '300')::int AS limite,
         to_char(date_trunc('day', now() AT TIME ZONE 'Africa/Algiers') AT TIME ZONE 'Africa/Algiers' AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI:SS') AS debut_jour
), deja AS (
  SELECT count(*)::int AS n FROM cold_sends, reglages
   WHERE cold_sends.status IN ('en cours', 'envoyé') AND cold_sends.sent_at >= reglages.debut_jour
), k AS (
  SELECT c.id FROM cold_campaigns c
   WHERE c.status = 'en cours'
     AND EXISTS (SELECT 1 FROM cold_sends s WHERE s.campaign_id = c.id AND s.status = 'transmis')
   ORDER BY c.id LIMIT 1
), pick AS (
  SELECT s.id FROM cold_sends s JOIN k ON k.id = s.campaign_id
   WHERE s.status = 'transmis'
   ORDER BY s.id
   LIMIT (SELECT GREATEST(0, LEAST(par_run, limite - (SELECT n FROM deja))) FROM reglages)
   FOR UPDATE OF s SKIP LOCKED
), r AS (
  UPDATE cold_sends
     SET status = 'en cours', error = NULL,
         sent_at = to_char(now() AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI:SS')
   WHERE id IN (SELECT id FROM pick) AND status = 'transmis'
  RETURNING id, campaign_id, contact_id, email, name, prenom, company, unsub
)
SELECT r.id AS send_id, r.campaign_id, r.contact_id,
       lower(trim(COALESCE(NULLIF(trim(c.email), ''), r.email))) AS email,
       COALESCE(NULLIF(trim(c.prenom), ''), r.prenom, '') AS prenom,
       COALESCE(NULLIF(trim(c.name), ''), r.name, '') AS nom,
       COALESCE(NULLIF(trim(c.company), ''), r.company, '') AS entreprise,
       r.unsub, m.subject AS objet, m.body AS texte, m.attachments AS pieces_jointes,
       (SELECT value FROM settings WHERE key = 'cold_n8n_from_email') AS from_email,
       (SELECT value FROM settings WHERE key = 'cold_n8n_from_name') AS from_name,
       (SELECT value FROM settings WHERE key = 'cold_n8n_sig_html') AS sig_html,
       (SELECT value FROM settings WHERE key = 'cold_n8n_unsub_base') AS unsub_base,
       (SELECT value FROM settings WHERE key = 'cold_n8n_file_base') AS file_base
  FROM r
  JOIN cold_campaigns m ON m.id = r.campaign_id
  LEFT JOIN contacts c ON c.id = r.contact_id
 ORDER BY r.id;`;
const SQL_SENT = `-- Comme « Marquer envoyé » dans la feuille : colonne « envoye » = Envoyé sur le contact (+1 au compteur « envois »)
WITH s AS (
  UPDATE cold_sends
     SET status = 'envoyé', error = NULL,
         sent_at = to_char(now() AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI:SS')
   WHERE id = $1 AND status = 'en cours'
  RETURNING contact_id
), c AS (
  UPDATE contacts SET envoye = 'Envoyé', envois = COALESCE(envois, 0) + 1,
         dernier_envoi = to_char(now() AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI:SS')
   WHERE id IN (SELECT contact_id FROM s) RETURNING id
)
SELECT (SELECT count(*) FROM s)::int AS envoi_marque, (SELECT count(*) FROM c)::int AS contact_marque;`;
const SQL_ERR = `-- Comme « Marquer erreur » dans la feuille : envoi en erreur + colonne « envoye » = Erreur sur le contact
WITH s AS (
  UPDATE cold_sends SET status = 'erreur', error = 'Échec de l''envoi Brevo',
         sent_at = to_char(now() AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI:SS')
   WHERE id = $1 AND status = 'en cours'
  RETURNING contact_id
), c AS (
  UPDATE contacts SET envoye = 'Erreur', dernier_envoi = to_char(now() AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI:SS')
   WHERE id IN (SELECT contact_id FROM s) RETURNING id
)
SELECT (SELECT count(*) FROM s)::int AS erreur_marquee;`;

export function workflowJson() {
  const pg = (n, name, pos, query, repl, extra = {}) => ({ id: uid(n), name, type: 'n8n-nodes-base.postgres', typeVersion: 2.5, position: pos, parameters: { operation: 'executeQuery', query, options: repl ? { queryReplacement: repl } : {} }, credentials: { postgres: { id: '', name: 'Postgres CRM' } }, ...extra });
  const rd = (n, name, pos, params, extra = {}) => ({ id: uid(n), name, type: 'n8n-nodes-base.redis', typeVersion: 1, position: pos, parameters: params, credentials: { redis: { id: '', name: 'Redis account' } }, ...extra });
  const DAY = "={{ 'crm:cold:sent:' + $now.toFormat('yyyy-MM-dd') }}";
  const nodes = [
    { id: uid(1), name: 'Note', type: 'n8n-nodes-base.stickyNote', typeVersion: 1, position: [-4040, 1960], parameters: { width: 600, height: 300, content: "## CRM — Cold Emailing\nMême fonctionnement que le workflow Google Sheets, avec le CRM à la place de la feuille.\n\n1. Nœuds **Postgres** : identifiant de la base du CRM (POSTGRES_URL).\n2. Nœuds **Redis** : votre Redis. Nœud **Send Email (Brevo)** : votre compte Brevo.\n3. **Active**, puis dans le CRM → Cold Emailing → Réglages :\n   - Webhook 1 = URL Production de « Webhook CRM »\n   - Webhook 2 = URL Production de « Webhook compteurs »" } },
    // ---- le CRM envoie : dossier + ids + message ----
    { id: uid(2), name: 'Webhook CRM', type: 'n8n-nodes-base.webhook', typeVersion: 2, position: [-4016, 2304], webhookId: '6e1c0000-0000-4000-8000-000000000613', parameters: { httpMethod: 'POST', path: 'crm-cold-lancement', responseMode: 'onReceived', options: {} } },
    pg(3, 'Mettre en file', [-3776, 2304], SQL_QUEUE, "={{ $json.body.campaign_id || 0 }},{{ ($json.body.ids || []).join('|') }}"),
    // ---- même boucle que le workflow Google Sheets ----
    { id: uid(10), name: 'Schedule Trigger', type: 'n8n-nodes-base.scheduleTrigger', typeVersion: 1.2, position: [-4016, 2464], parameters: { rule: { interval: [{ field: 'cronExpression', expression: '*/15 8-15 * * 0-4' }] } } },
    rd(11, 'Redis lock', [-3776, 2464], { operation: 'get', propertyName: 'lock', key: 'crm:cold:lock', options: {} }, { alwaysOutputData: true }),
    { id: uid(12), name: 'Quota', type: 'n8n-nodes-base.code', typeVersion: 2, position: [-3568, 2464], parameters: { jsCode: QUOTA_JS } },
    rd(13, 'Redis poser lock', [-3328, 2464], { operation: 'set', key: 'crm:cold:lock', value: 'running', keyType: 'string', expire: true, ttl: 720 }),
    pg(14, 'Get rows (CRM)', [-3072, 2464], SQL_ROWS, '', { retryOnFail: true, maxTries: 3, waitBetweenTries: 3000 }),
    { id: uid(15), name: 'Préparer les emails', type: 'n8n-nodes-base.code', typeVersion: 2, position: [-2592, 2464], parameters: { jsCode: PREPARE_JS } },
    { id: uid(16), name: 'Loop Over Items', type: 'n8n-nodes-base.splitInBatches', typeVersion: 3, position: [-2208, 2464], parameters: { options: {} } },
    rd(17, 'Redis liberer lock', [-1824, 2272], { operation: 'delete', key: 'crm:cold:lock' }),
    { id: uid(18), name: 'Send Email (Brevo)', type: 'n8n-nodes-base.httpRequest', typeVersion: 4.2, position: [-1824, 2496], onError: 'continueRegularOutput', credentials: { sendInBlueApi: { id: '', name: 'Brevo account' } }, parameters: { method: 'POST', url: 'https://api.brevo.com/v3/smtp/email', authentication: 'predefinedCredentialType', nodeCredentialType: 'sendInBlueApi', sendBody: true, specifyBody: 'json', jsonBody: '={{ JSON.stringify($json.brevo) }}', options: {} } },
    { id: uid(19), name: 'Envoi réussi ?', type: 'n8n-nodes-base.if', typeVersion: 2.2, position: [-1584, 2496], parameters: ifNode(901, '={{ $json.messageId }}', { type: 'string', operation: 'exists', singleValue: true }) },
    pg(20, 'Marquer envoyé', [-1344, 2336], SQL_SENT, '={{ ' + LOOP + '.send_id }}', { retryOnFail: true, maxTries: 3, waitBetweenTries: 2000, onError: 'continueRegularOutput' }),
    rd(21, 'Redis +1', [-1104, 2336], { operation: 'incr', key: DAY, expire: true, ttl: 172800 }),
    pg(22, 'Marquer erreur', [-1344, 2656], SQL_ERR, '={{ ' + LOOP + '.send_id }}', { retryOnFail: true, maxTries: 3, waitBetweenTries: 2000, onError: 'continueRegularOutput' }),
    { id: uid(23), name: 'Wait 15 secondes', type: 'n8n-nodes-base.wait', typeVersion: 1.1, position: [-864, 2496], webhookId: '6e1c0000-0000-4000-8000-0000000000b0', parameters: { amount: 15 } },
    // ---- le CRM lit le compteur du jour toutes les 15 min ----
    { id: uid(30), name: 'Webhook compteurs', type: 'n8n-nodes-base.webhook', typeVersion: 2, position: [-4016, 2800], webhookId: '6e1c0000-0000-4000-8000-000000000614', parameters: { httpMethod: 'POST', path: 'crm-cold-compteurs', responseMode: 'responseNode', options: {} } },
    rd(31, 'Redis compteur', [-3776, 2800], { operation: 'get', propertyName: 'sent', key: DAY, options: {} }, { alwaysOutputData: true }),
    { id: uid(32), name: 'Respond to Webhook', type: 'n8n-nodes-base.respondToWebhook', typeVersion: 1.1, position: [-3568, 2800], parameters: { respondWith: 'json', responseBody: '={{ JSON.stringify({ sent: Number($json.sent || 0) }) }}', options: {} } },
  ];
  const L = (...targets) => ({ main: targets.map(t => (t ? [{ node: t, type: 'main', index: 0 }] : [])) });
  const connections = {
    'Webhook CRM': L('Mettre en file'),
    'Schedule Trigger': L('Redis lock'),
    'Redis lock': L('Quota'),
    'Quota': L('Redis poser lock'),
    'Redis poser lock': L('Get rows (CRM)'),
    'Get rows (CRM)': L('Préparer les emails'),
    'Préparer les emails': L('Loop Over Items'),
    'Loop Over Items': L('Redis liberer lock', 'Send Email (Brevo)'),
    'Send Email (Brevo)': L('Envoi réussi ?'),
    'Envoi réussi ?': L('Marquer envoyé', 'Marquer erreur'),
    'Marquer envoyé': L('Redis +1'),
    'Redis +1': L('Wait 15 secondes'),
    'Marquer erreur': L('Wait 15 secondes'),
    'Wait 15 secondes': L('Loop Over Items'),
    'Webhook compteurs': L('Redis compteur'),
    'Redis compteur': L('Respond to Webhook'),
  };
  return { name: 'CRM — Cold Emailing', nodes, connections, settings: { executionOrder: 'v1', timezone: 'Africa/Algiers' }, pinData: {}, meta: { templateCredsSetupCompleted: false } };
}
