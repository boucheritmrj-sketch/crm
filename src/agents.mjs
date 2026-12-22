// =====================================================================================
// v6.14 — Agents IA : tâches planifiées (cron) pour les agents LibreChat, via n8n.
//
//  CRM (planificateur, chaque minute) ──POST──▶ webhook n8n (le même que le chatbot du CRM)
//        { event:'tache_agent', agent, message, task_id, run_id, callback_url, … }
//  n8n ──▶ agent LibreChat (scraping, CRM…) ──▶ réponse
//     · réponse directe du webhook : { reply, contacts, items }           → exécution terminée
//     · ou plus tard (tâche longue) : POST callback_url { run_id, reply,  → exécution terminée
//                                       contacts, items, status }
//  Un agent peut aussi écrire à tout moment : POST callback_url { agent, message } → « Messages des agents »
// =====================================================================================
const N = x => Number(x) || 0;
const TZ = process.env.TZ_CRM || process.env.TZ || 'Africa/Algiers';

// Heure locale (fuseau du CRM) : { date:'YYYY-MM-DD', hhmm:'HH:MM', wd:0..6 (0 = dimanche) }
export const localNow = (d = new Date(), tz = TZ) => {
  let p;
  try { p = Object.fromEntries(new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', weekday: 'short', hourCycle: 'h23' }).formatToParts(d).map(x => [x.type, x.value])); }
  catch { return localNow(d, 'UTC'); }
  const wd = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].indexOf(p.weekday);
  return { date: p.year + '-' + p.month + '-' + p.day, hhmm: p.hour + ':' + p.minute, wd };
};
// Minuit local d'aujourd'hui, exprimé en UTC « YYYY-MM-DD HH:MM:SS » (format des dates stockées par le CRM)
export const dayStartUtc = (d = new Date(), tz = TZ) => {
  const { date } = localNow(d, tz);
  const [y, m, dd] = date.split('-').map(Number);
  let guess = Date.UTC(y, m - 1, dd);
  for (let i = 0; i < 2; i++) {
    const l = localNow(new Date(guess), tz);
    const [ly, lm, ld] = l.date.split('-').map(Number);
    const [hh, mi] = l.hhmm.split(':').map(Number);
    const asUtc = Date.UTC(ly, lm - 1, ld, hh, mi);
    guess -= asUtc - Date.UTC(y, m - 1, dd);
  }
  return new Date(guess).toISOString().slice(0, 19).replace('T', ' ');
};

export function createAgents(deps) {
  const { env, run, all, one, tsStr, getSetting, setSetting, notify, logSys, origin, DISPATCH } = deps;
  const token = async () => { let t = await getSetting('agents_hook_token'); if (!t) { t = deps.randomHex(16); await setSetting('agents_hook_token', t); } return t; };
  const callbackUrl = async () => origin() + '/api/hooks/agent/' + (await token());
  const hookUrl = async () => (await getSetting('agents_webhook_url')) || env.CHAT_WEBHOOK_URL || (await getSetting('bot_webhook_url')) || '';
  const agentNames = () => (env.AGENTS || '').split(';').map(x => x.trim()).filter(Boolean).map(x => { const i = x.indexOf('='); return i < 0 ? x : x.slice(0, i).trim() || x.slice(i + 1).trim(); });
  // « Nom=identifiant » (variable AGENTS, comme pour le chatbot) → l'identifiant LibreChat de l'agent
  const agentId = name => { for (const x of (env.AGENTS || '').split(';')) { const i = x.indexOf('='); if (i > 0 && x.slice(0, i).trim() === name) return x.slice(i + 1).trim(); } return name; };
  const days = v => { const a = String(v ?? '0,1,2,3,4').split(',').map(x => parseInt(x, 10)).filter(x => x >= 0 && x <= 6); return [...new Set(a)].sort(); };
  const hhmm = v => (/^([01]\d|2[0-3]):[0-5]\d$/.test(String(v || '')) ? String(v) : /^\d:[0-5]\d$/.test(String(v || '')) ? '0' + v : '08:00');
  // v6.14 : fréquences façon LibreChat « Scheduled chats » + fuseau horaire par planning
  const FREQS = ['hourly', 'daily', 'weekdays', 'weekly', 'custom'];
  const freqOf = t => (FREQS.includes(t.freq) ? t.freq : days(t.days).length === 7 ? 'daily' : days(t.days).join(',') === '0,1,2,3,4' ? 'weekdays' : 'custom');
  const tzOk = z => { try { if (!z) return false; new Intl.DateTimeFormat('en', { timeZone: z }); return true; } catch { return false; } };
  const tzOf = t => (tzOk(t.tz) ? t.tz : TZ);
  const daysFor = t => { const f = freqOf(t); return f === 'hourly' || f === 'daily' ? [0, 1, 2, 3, 4, 5, 6] : f === 'weekdays' ? [0, 1, 2, 3, 4] : f === 'weekly' ? days(t.days).slice(0, 1) : days(t.days); };
  const slotOf = (t, L) => (freqOf(t) === 'hourly' ? L.date + 'T' + L.hhmm.slice(0, 2) : L.date);
  const isDue = (t, L) => {
    if (t.last_run_date === slotOf(t, L) || !daysFor(t).includes(L.wd)) return false;
    const h = hhmm(t.hour);
    return freqOf(t) === 'hourly' ? L.hhmm.slice(3) >= h.slice(3) : h <= L.hhmm;
  };
  // prochaine exécution (heure locale du planning) — affichée dans la liste
  const nextRun = t => {
    const tz = tzOf(t), h = hhmm(t.hour), L = localNow(new Date(), tz);
    if (freqOf(t) === 'hourly') {
      const thisSlotDone = t.last_run_date === slotOf(t, L) || L.hhmm.slice(3) > h.slice(3);
      const d = thisSlotDone ? localNow(new Date(Date.now() + 3600000), tz) : L;
      return d.date + ' ' + d.hhmm.slice(0, 2) + ':' + h.slice(3);
    }
    for (let i = 0; i < 9; i++) {
      const D = i ? localNow(new Date(Date.now() + i * 86400000), tz) : L;
      if (!daysFor(t).includes(D.wd)) continue;
      if (i === 0 && (t.last_run_date === L.date || h <= L.hhmm)) continue;
      return D.date + ' ' + h;
    }
    return null;
  };
  const pub = t => ({ ...t, freq: freqOf(t), tz: tzOf(t), days: days(t.days), next: t.active ? nextRun(t) : null });
  const clean = (s, n) => String(s ?? '').trim().slice(0, n);
  const now = () => tsStr(new Date());
  const RUNNING = new Set();

  const addMsg = async (agent, title, message, level, runId) => {
    const m = clean(message, 4000);
    if (!m) return;
    await run('INSERT INTO agent_msgs(agent,title,message,level,run_id,seen,created) VALUES(?,?,?,?,?,0,?)', clean(agent, 80) || 'Agent', clean(title, 160), m, ['info', 'succès', 'alerte'].includes(level) ? level : 'info', runId || null, now());
    const mx = await one('SELECT MAX(id) m FROM agent_msgs');
    if (mx && N(mx.m) > 2000) await run('DELETE FROM agent_msgs WHERE id <= ?', N(mx.m) - 2000);
  };
  // fin d'une exécution (réponse directe du webhook ou rappel n8n)
  const finish = async (runId, d) => {
    const r = await one('SELECT * FROM agent_runs WHERE id=?', runId);
    if (!r) return null;
    const err = d.status === 'erreur' || d.status === 'error' || d.error ? clean(d.error || d.reply || d.message || 'Erreur signalée par l\'agent', 1000) : '';
    const reply = clean(d.reply ?? d.output ?? d.text ?? d.message ?? '', 20000);
    await run('UPDATE agent_runs SET status=?, finished=?, reply=?, error=?, contacts=?, items=? WHERE id=?', err ? 'erreur' : 'terminé', now(), reply || null, err || null, d.contacts != null ? N(d.contacts) : r.contacts, d.items != null ? N(d.items) : r.items, runId);
    await addMsg(r.agent, r.task_name + (err ? ' — erreur' : ' — terminé'), err || reply || 'Tâche terminée.', err ? 'alerte' : 'succès', runId);
    // v6.14 : la réponse arrive dans la conversation de l'Agent IA (réflexion + outils MCP compris) — on peut la continuer
    if (r.session && r.chat_agent && deps.addMsg) {
      try {
        const meta = await deps.withMcp({ ...deps.aiMeta(d), source: 'planning', run_id: runId }, r.started);
        await deps.addMsg(r.chat_agent, r.session, 'assistant', err ? '⚠️ ' + err : (reply || 'Tâche terminée.'), meta);
      } catch (e) { console.error('agent chat #' + runId + ' : ' + e.message); }
    }
    if (err) {
      try { await notify({ source: 'agents', type: 'agent', severity: 'warning', title: 'Agent « ' + r.agent + ' » : tâche en échec', message: r.task_name + ' — ' + err.slice(0, 200), meta: { run_id: runId }, dedupe: 'agent_run:' + runId }); } catch {}
    }
    return one('SELECT * FROM agent_runs WHERE id=?', runId);
  };

  // Lance une tâche maintenant : l'exécution est notée, puis le webhook part en arrière-plan.
  const launch = async (taskId, manual) => {
    const t = await one('SELECT * FROM agent_tasks WHERE id=?', taskId);
    if (!t) return { error: 'Tâche introuvable.' };
    const url = await hookUrl();
    if (!url) return { error: 'Aucun webhook n8n : renseignez-le dans Agents IA → Réglages (ou la variable CHAT_WEBHOOK_URL).' };
    if (RUNNING.has(taskId)) return { error: 'Cette tâche est déjà en train de partir.' };
    RUNNING.add(taskId);
    try {
      const startedAt = now();
      await run('UPDATE agent_tasks SET last_run_date=? WHERE id=?', slotOf(t, localNow(new Date(), tzOf(t))), taskId);
      // v6.14 : chaque exécution = une nouvelle conversation, visible (et continuable) dans l'Agent IA
      const session = 'planning-' + t.id + '-' + Date.now();
      const ids = (env.AGENTS || '').split(';').map(x => { const i = x.indexOf('='); return (i < 0 ? x : x.slice(i + 1)).trim(); }).filter(Boolean);
      const chatAgent = ids.includes(agentId(t.agent)) ? agentId(t.agent) : (ids[0] || 'default');
      const ins = await run('INSERT INTO agent_runs(task_id,task_name,agent,status,started,manual,session,chat_agent) VALUES(?,?,?,?,?,?,?,?)', taskId, t.name, t.agent, 'en cours', startedAt, manual ? 1 : 0, session, chatAgent);
      if (deps.addMsg) {
        try {
          await run('INSERT INTO chat_threads(agent,session,title,source,task_id,created) VALUES(?,?,?,?,?,?)', chatAgent, session, t.name, 'planning', t.id, startedAt);
          await deps.addMsg(chatAgent, session, 'user', t.prompt, { source: 'planning', task: t.name });
        } catch (e) { console.error('agent chat : ' + e.message); }
      }
      let runId = ins && ins.lastInsertRowid != null ? N(ins.lastInsertRowid) : 0;
      if (!runId) runId = N((await one('SELECT MAX(id) m FROM agent_runs WHERE task_id=?', taskId)).m);
      const body = {
        event: 'tache_agent',
        agent: agentId(t.agent), agent_name: t.agent, session, // chaque exécution démarre une nouvelle conversation avec l'agent (la même que dans l'Agent IA)
        message: t.prompt, messages: [{ role: 'user', content: t.prompt }],
        consignes: (await getSetting('bot_consignes')) || '',
        task_id: t.id, task: t.name, run_id: runId,
        callback_url: await callbackUrl(),
      };
      (async () => {
        try {
          const res = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body), signal: AbortSignal.timeout(15 * 60000), ...DISPATCH });
          const tx = await res.text();
          if (!res.ok) return finish(runId, { status: 'erreur', error: 'n8n HTTP ' + res.status + (res.status === 404 ? ' — workflow non activé ou adresse fausse' : '') + ' ' + tx.slice(0, 160) });
          let j = null; try { j = JSON.parse(tx); } catch { j = tx.trim() ? { reply: tx } : null; }
          if (Array.isArray(j)) j = j[0] || null;
          // « Workflow was started » (réponse immédiate) → on attend le rappel de n8n
          const reply = j && (j.reply ?? j.output ?? j.text);
          if (j && (reply != null || j.status || j.contacts != null)) return finish(runId, j);
        } catch (e) {
          if (e && e.name === 'TimeoutError') return; // tâche longue : n8n rappellera callback_url
          return finish(runId, { status: 'erreur', error: 'n8n injoignable (' + String((e && e.cause && e.cause.code) || (e && e.message) || e).slice(0, 80) + ')' });
        }
      })().catch(e => console.error('agent run #' + runId + ' : ' + e.message));
      return { ok: 1, run_id: runId };
    } finally { RUNNING.delete(taskId); }
  };

  // Planificateur : appelé chaque minute
  const tick = async () => {
    for (const t of await all('SELECT * FROM agent_tasks WHERE active=1')) {
      const L = localNow(new Date(), tzOf(t));
      if (!isDue(t, L)) continue;
      try { const r = await launch(t.id, false); if (r.error) { await run('UPDATE agent_tasks SET last_run_date=? WHERE id=?', slotOf(t, L), t.id); logSys('warn', 'agents', 'Tâche « ' + t.name + ' » non lancée', r.error, 'agents cron', ''); } }
      catch (e) { console.error('agents cron #' + t.id + ' : ' + e.message); }
    }
    // exécutions sans nouvelles depuis 6 h → erreur
    for (const r of await all("SELECT id FROM agent_runs WHERE status='en cours' AND started < ?", tsStr(new Date(Date.now() - 6 * 3600000)))) {
      await finish(r.id, { status: 'erreur', error: 'Aucune réponse de l\'agent après 6 h (n8n doit répondre au webhook ou appeler callback_url).' });
    }
  };

  const today = async () => {
    const d0 = dayStartUtc();
    const runs = await all('SELECT id,task_id,task_name,agent,status,started,finished,contacts,items,error,reply FROM agent_runs WHERE started >= ? ORDER BY id DESC LIMIT 50', d0);
    const msgs = await all('SELECT id,agent,title,message,level,seen,created FROM agent_msgs ORDER BY id DESC LIMIT 8');
    const unread = N((await one('SELECT COUNT(*) n FROM agent_msgs WHERE seen=0')).n);
    const planned = (await all('SELECT * FROM agent_tasks WHERE active=1 ORDER BY hour')).filter(t => daysFor(t).includes(localNow(new Date(), tzOf(t)).wd));
    return {
      runs: runs.map(r => ({ ...r, reply: r.reply ? String(r.reply).slice(0, 240) : null })),
      planned: planned.map(t => ({ id: t.id, name: t.name, agent: t.agent, hour: freqOf(t) === 'hourly' ? 'h:' + hhmm(t.hour).slice(3) : hhmm(t.hour), freq: freqOf(t), done: freqOf(t) !== 'hourly' && t.last_run_date === localNow(new Date(), tzOf(t)).date })),
      msgs, unread,
      ok: runs.filter(r => r.status === 'terminé').length, err: runs.filter(r => r.status === 'erreur').length, running: runs.filter(r => r.status === 'en cours').length,
      contacts: runs.reduce((s, r) => s + N(r.contacts), 0),
    };
  };

  const api = async ({ method, id, sub, b, send }) => {
    if (!id && method === 'GET') {
      const [tasks, runs, msgs] = await Promise.all([
        all('SELECT * FROM agent_tasks ORDER BY active DESC, hour, id'),
        all('SELECT id,task_id,task_name,agent,status,started,finished,contacts,items,error,manual,session,chat_agent, substr(reply,1,400) reply FROM agent_runs ORDER BY id DESC LIMIT 60'),
        all('SELECT * FROM agent_msgs ORDER BY id DESC LIMIT 60'),
      ]);
      const last = {};
      for (const r of runs) if (!last[r.task_id]) last[r.task_id] = r;
      return send(200, {
        tasks: tasks.map(t => ({ ...pub(t), last: last[t.id] || null })),
        runs, msgs,
        agents: [...new Set(agentNames().concat(tasks.map(t => t.agent)).filter(Boolean))],
        webhook_url: (await getSetting('agents_webhook_url')) || '', webhook_effective: await hookUrl(),
        callback_url: await callbackUrl(), tz: TZ, now: localNow(),
      });
    }
    if (id === 'today' && method === 'GET') return send(200, await today());
    if (id === 'settings' && method === 'POST') {
      const u = clean(b.webhook_url, 500);
      if (u && !/^https?:\/\//i.test(u)) return send(400, { error: 'Adresse du webhook invalide (http:// ou https://).' });
      await setSetting('agents_webhook_url', u);
      return send(200, { ok: 1 });
    }
    if (id === 'msgs' && sub === 'read' && method === 'POST') { await run('UPDATE agent_msgs SET seen=1 WHERE seen=0'); return send(200, { ok: 1 }); }
    if (id === 'msgs' && method === 'DELETE') { await run('DELETE FROM agent_msgs'); return send(200, { ok: 1 }); }
    if (id === 'runs' && sub && method === 'GET') {
      const r = await one('SELECT * FROM agent_runs WHERE id=?', parseInt(sub, 10) || 0);
      return r ? send(200, r) : send(404, { error: 'Exécution introuvable.' });
    }
    if (id === 'tasks') {
      const tid = parseInt(sub, 10) || 0;
      const fields = () => {
        const name = clean(b.name, 120), agent = clean(b.agent, 80), prompt = clean(b.prompt, 8000);
        if (!name) return { error: 'Donnez un nom à la tâche.' };
        if (!agent) return { error: 'Choisissez l\'agent qui exécute la tâche.' };
        if (!prompt) return { error: 'Écrivez la consigne de l\'agent.' };
        const freq = FREQS.includes(b.freq) ? b.freq : 'daily';
        const dd = days(Array.isArray(b.days) ? b.days.join(',') : b.days);
        if (freq === 'custom' && !dd.length) return { error: 'Choisissez au moins un jour.' };
        if (freq === 'weekly' && !dd.length) return { error: 'Choisissez le jour de la semaine.' };
        const tz = clean(b.tz, 60) || TZ;
        if (!tzOk(tz)) return { error: 'Fuseau horaire inconnu.' };
        const first = String(Array.isArray(b.days) ? b.days.join(',') : b.days ?? '').split(',').map(x => parseInt(x, 10)).find(x => x >= 0 && x <= 6);
        return { name, agent, prompt, freq, tz, hour: hhmm(b.hour), days: (freq === 'weekly' ? [first ?? 0] : freq === 'custom' ? dd : daysFor({ freq, days: '' })).join(','), active: b.active === false || b.active === 0 || b.active === '0' ? 0 : 1 };
      };
      if (!tid && method === 'POST') {
        const f = fields(); if (f.error) return send(400, f);
        // pas de lancement immédiat si l'heure du jour est déjà passée : première exécution au prochain créneau
        const L = localNow(new Date(), f.tz);
        const passed = f.freq === 'hourly' ? L.hhmm.slice(3) >= f.hour.slice(3) : f.hour <= L.hhmm;
        await run('INSERT INTO agent_tasks(name,agent,prompt,hour,days,active,last_run_date,created,freq,tz) VALUES(?,?,?,?,?,?,?,?,?,?)', f.name, f.agent, f.prompt, f.hour, f.days, f.active, passed ? slotOf(f, L) : null, now(), f.freq, f.tz);
        return send(200, { ok: 1 });
      }
      if (tid && method === 'PUT') {
        const t = await one('SELECT id FROM agent_tasks WHERE id=?', tid); if (!t) return send(404, { error: 'Tâche introuvable.' });
        if (b.active !== undefined && Object.keys(b).length === 1) { await run('UPDATE agent_tasks SET active=? WHERE id=?', b.active ? 1 : 0, tid); return send(200, { ok: 1 }); }
        const f = fields(); if (f.error) return send(400, f);
        await run('UPDATE agent_tasks SET name=?, agent=?, prompt=?, hour=?, days=?, active=?, freq=?, tz=? WHERE id=?', f.name, f.agent, f.prompt, f.hour, f.days, f.active, f.freq, f.tz, tid);
        return send(200, { ok: 1 });
      }
      if (tid && method === 'DELETE') { await run('DELETE FROM agent_tasks WHERE id=?', tid); return send(200, { ok: 1 }); }
    }
    if (id === 'run' && sub && method === 'POST') {
      const r = await launch(parseInt(sub, 10) || 0, true);
      return send(r.error ? 400 : 200, r);
    }
    return send(404, { error: 'introuvable' });
  };

  // POST /api/hooks/agent/<token> — rappel de n8n : fin d'exécution OU message libre d'un agent
  const hook = async d => {
    const runId = parseInt(d.run_id, 10) || 0;
    if (runId) {
      const r = await finish(runId, d);
      return r ? [200, { ok: 1, run: { id: r.id, status: r.status } }] : [404, { error: 'run_id inconnu.' }];
    }
    const msg = d.message ?? d.reply ?? d.text;
    if (!msg) return [400, { error: 'Envoyez { run_id, reply } pour terminer une tâche, ou { agent, message } pour un message.' }];
    await addMsg(d.agent || 'Agent', d.title || '', msg, d.level, null);
    return [200, { ok: 1 }];
  };

  return { api, hook, tick, today, token };
}
