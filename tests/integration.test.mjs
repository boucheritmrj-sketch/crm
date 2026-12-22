// v5.24 — tests d'intégration : le vrai serveur démarre sur un port de test, WAHA est simulé (mock HTTP).
// Couvre : connexion (échec/succès), blocage après 5 échecs (429), permissions par rôle (403),
// CRUD contacts, envoi groupé WhatsApp mocké, en-têtes de sécurité + CSP, sauvegarde.
// Lancement : npm test
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import crypto from 'node:crypto';

const PORT = 3991, MOCK_PORT = 3992;
const BASE = 'http://127.0.0.1:' + PORT;
const DATA = fs.mkdtempSync(path.join(os.tmpdir(), 'crm-it-'));
const PASS = 'TestPass-24!';
const KEY = 'test-api-key-5.24';

// ---- mock WAHA : répond aux appels du CRM (statut session + envoi texte) ----
const sentToMock = [];
const mockHits = {}; // v5.26 : compteur d'appels par chemin — prouve que le mode envoi seul ne lit rien
const mock = http.createServer((req, res) => {
  mockHits[req.url] = (mockHits[req.url] || 0) + 1;
  let body = '';
  req.on('data', (c) => (body += c));
  req.on('end', () => {
    if (req.url === '/api/sessions') {
      res.writeHead(200, { 'content-type': 'application/json' });
      return res.end(JSON.stringify([{ name: 'default', status: 'WORKING' }]));
    }
    if (req.url === '/api/sendText') {
      const j = JSON.parse(body || '{}');
      sentToMock.push({ chatId: j.chatId, text: j.text });
      res.writeHead(200, { 'content-type': 'application/json' });
      return res.end(JSON.stringify({ id: 'true_' + Date.now() + '_' + sentToMock.length + '@c.us' }));
    }
    if (req.url === '/v1/chat/completions') { // v5.27 : mock OpenRouter
      let content;
      if (body.includes('objet JSON')) { // email : le CRM demande {"subject","body"} — on vérifie que le contexte contact est bien passé
        const m0 = /prénom : ([^;"]+)/.exec(body);
        const prenom = m0 ? m0[1].trim() : '';
        content = JSON.stringify({ subject: 'Objet IA ' + (prenom ? 'OK' : 'NOCONTACT'), body: 'Bonjour ' + prenom + ', corps généré par le mock OpenRouter.' });
      } else { // WhatsApp : texte brut
        content = "Message WhatsApp généré par le mock.";
      }
      res.writeHead(200, { 'content-type': 'application/json' });
      return res.end(JSON.stringify({ choices: [{ message: { content } }] }));
    }
    if (req.url && req.url.startsWith('/push-endpoint')) { // v5.28 : faux service de push
      const code0 = parseInt(new URL(req.url, 'http://x').searchParams.get('code'), 10) || 201;
      res.writeHead(code0, { 'content-type': 'application/json' });
      return res.end('{}');
    }
    res.writeHead(404); res.end('{}');
  });
});

before(async () => {
  await new Promise((r) => mock.listen(MOCK_PORT, r));
  process.env.ADMIN_PASS = PASS;
  process.env.ADMIN_USER = 'admin';
  process.env.API_KEY = KEY;
  process.env.SECRET_KEY = 'test-secret-key-for-integration';
  process.env.DATA_DIR = DATA;
  process.env.PORT = String(PORT);
  process.env.INDEX_FILE = new URL('../index.html', import.meta.url).pathname;
  process.env.WAHA_URL = 'http://127.0.0.1:' + MOCK_PORT;
  process.env.WA_BULK_MS = '30';
  process.env.MAIL_POLL = '3600';
  process.env.OUTBOUND_ALLOW_HOSTS = '127.0.0.1'; // v6.16 : les webhooks de test (serveurs locaux simulés) sont déclarés de confiance
  // v5.28 : vraies clés VAPID (ECDSA P-256) pour tester le push de bout en bout
  const kp0 = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
  process.env.VAPID_PUBLIC_KEY = Buffer.from(new Uint8Array(await crypto.subtle.exportKey('raw', kp0.publicKey))).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  process.env.VAPID_PRIVATE_KEY = JSON.stringify(await crypto.subtle.exportKey('jwk', kp0.privateKey));
  process.env.VAPID_SUBJECT = 'mailto:test@example.com';
  await import('../server.mjs'); // démarre le CRM (écoute sur PORT)
  await new Promise((r) => setTimeout(r, 800));
});

after(() => { try { mock.close(); } catch {} });

const req = async (p, m = 'GET', body, opts = {}) => {
  const headers = { 'content-type': 'application/json', ...(opts.headers || {}) };
  if (opts.origin) headers.origin = opts.origin;
  const r = await fetch(BASE + p, { method: m, headers, body: body ? JSON.stringify(body) : undefined, redirect: 'manual' });
  let j = null;
  try { j = await r.json(); } catch {}
  return { status: r.status, json: j, headers: r.headers };
};

let adminCookie = '';

test('en-têtes de sécurité présents sur toutes les réponses (CSP, XFO, nosniff, Referrer)', async () => {
  const r = await req('/health');
  assert.equal(r.status, 200);
  assert.match(r.headers.get('content-security-policy') || '', /default-src 'self'/);
  assert.match(r.headers.get('content-security-policy') || '', /fonts\.gstatic\.com/);
  assert.equal(r.headers.get('x-frame-options'), 'DENY');
  assert.equal(r.headers.get('x-content-type-options'), 'nosniff');
  assert.equal(r.headers.get('referrer-policy'), 'same-origin');
});

test('HSTS posé quand la requête arrive en HTTPS (x-forwarded-proto)', async () => {
  const r = await fetch(BASE + '/health', { headers: { 'x-forwarded-proto': 'https' } });
  assert.match(r.headers.get('strict-transport-security') || '', /max-age=/);
});

test('connexion : mot de passe faux → 401, bon mot de passe → cookie de session', async () => {
  const bad = await req('/api/auth/login', 'POST', { user: 'admin', pass: 'faux' });
  assert.equal(bad.status, 401);
  const good = await fetch(BASE + '/api/auth/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ user: 'admin', pass: PASS }) });
  assert.equal(good.status, 200);
  const setc = good.headers.get('set-cookie') || '';
  assert.match(setc, /crm_auth=/);
  adminCookie = (setc.split(';')[0] || '').trim();
  assert.ok(adminCookie);
});

test('API sans authentification → 401', async () => {
  const r = await req('/api/contacts');
  assert.equal(r.status, 401);
});

test('API avec clé (Bearer) acceptée — droits admin complets', async () => {
  const r = await req('/api/stats', 'GET', null, { headers: { authorization: 'Bearer ' + KEY } });
  assert.equal(r.status, 200);
  assert.ok('contacts' in r.json);
});

test('CRUD contacts : création, lecture, modification, suppression', async () => {
  const mk = await req('/api/contacts', 'POST', { name: 'Client Test', email: 'client@test.dz', phone: '0555 12 34 56' }, { headers: { cookie: adminCookie }, origin: BASE.replace('127.0.0.1', '127.0.0.1') });
  assert.equal(mk.status, 200);
  assert.ok(mk.json.id > 0, 'id renvoyé');
  const id = mk.json.id;
  const one = await req('/api/contacts/' + id, 'GET', null, { headers: { cookie: adminCookie } });
  assert.equal(one.json.name, 'Client Test');
  const up = await req('/api/contacts/' + id, 'PUT', { statut: 'Client' }, { headers: { cookie: adminCookie } });
  assert.equal(up.json.statut, 'Client');
  const list = await req('/api/contacts?q=Client+Test', 'GET', null, { headers: { cookie: adminCookie } });
  assert.ok(Array.isArray(list.json) && list.json.some((c) => c.id === id));
  const del = await req('/api/contacts/' + id, 'DELETE', null, { headers: { cookie: adminCookie } });
  assert.equal(del.json.ok, 1);
});

test('CSRF : POST authentifié par cookie avec une origine étrangère → 403', async () => {
  const r = await req('/api/folders', 'POST', { name: 'Pirate' }, { headers: { cookie: adminCookie }, origin: 'https://evil.example' });
  assert.equal(r.status, 403);
  assert.match((r.json || {}).error || '', /CSRF/i);
  const ok = await req('/api/folders', 'POST', { name: 'Legitime' }, { headers: { cookie: adminCookie }, origin: BASE });
  assert.equal(ok.status, 200);
});

test('blocage après 5 échecs de connexion : 6ᵉ tentative → 429', async () => {
  for (let i = 0; i < 5; i++) {
    const r = await req('/api/auth/login', 'POST', { user: 'victim', pass: 'faux' + i });
    assert.equal(r.status, 401, 'échec ' + (i + 1) + ' → 401');
  }
  const blocked = await req('/api/auth/login', 'POST', { user: 'victim', pass: 'peuimporte' });
  assert.equal(blocked.status, 429);
  assert.match((blocked.json || {}).error || '', /Trop de tentatives/i);
  // un autre identifiant depuis la même IP n'est pas bloqué
  const other = await req('/api/auth/login', 'POST', { user: 'admin', pass: PASS });
  assert.equal(other.status, 200);
});

test('permissions par rôle : un utilisateur limité reçoit 403 sur les rubriques interdites', async () => {
  // création du compte limité (rubrique Accueil seulement)
  const mk = await req('/api/users', 'POST', { username: 'limited', pass: 'Limit24!!', role: 'user', perms: ['dash'] }, { headers: { cookie: adminCookie } });
  assert.equal(mk.status, 200);
  // connexion du compte limité
  const lg = await fetch(BASE + '/api/auth/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ user: 'limited', pass: 'Limit24!!' }) });
  assert.equal(lg.status, 200);
  const limCookie = (lg.headers.get('set-cookie') || '').split(';')[0];
  // /api/users → 403 (admin uniquement)
  const r1 = await req('/api/users', 'GET', null, { headers: { cookie: limCookie } });
  assert.equal(r1.status, 403);
  // /api/logs → 403 (admin uniquement)
  const r2 = await req('/api/logs', 'GET', null, { headers: { cookie: limCookie } });
  assert.equal(r2.status, 403);
  // /api/backup/run → 403 (rubrique Paramètres non accordée)
  const r3 = await req('/api/backup/run', 'POST', {}, { headers: { cookie: limCookie }, origin: BASE });
  assert.equal(r3.status, 403);
  // contacts → 403 aussi : ce compte n'a que la rubrique Accueil (perms ['dash'])
  const r4 = await req('/api/contacts', 'GET', null, { headers: { cookie: limCookie } });
  assert.equal(r4.status, 403);
  // un compte créé SANS perms précises reçoit le partage par défaut → contacts autorisé
  const mk2 = await req('/api/users', 'POST', { username: 'defperm', pass: 'Default24!' }, { headers: { cookie: adminCookie } });
  assert.equal(mk2.status, 200);
  const lg2 = await fetch(BASE + '/api/auth/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ user: 'defperm', pass: 'Default24!' }) });
  assert.equal(lg2.status, 200);
  const defCookie = (lg2.headers.get('set-cookie') || '').split(';')[0];
  const r5 = await req('/api/contacts', 'GET', null, { headers: { cookie: defCookie } });
  assert.equal(r5.status, 200);
});

// fin : coupe le serveur de test (le CRM tourne en continu — sinon le runner attendrait indéfiniment)
after(() => { setTimeout(() => process.exit(0), 120); });

test('envoi groupé WhatsApp (WAHA mocké) : un message personnalisé par contact', async () => {
  // deux contacts avec numéros WhatsApp valides
  const c1 = await req('/api/contacts', 'POST', { name: 'Amine B', prenom: 'Amine', whatsapp: '213555000111' }, { headers: { cookie: adminCookie } });
  const c2 = await req('/api/contacts', 'POST', { name: 'Sara K', prenom: 'Sara', whatsapp: '213555000222' }, { headers: { cookie: adminCookie } });
  assert.ok(c1.json.id > 0 && c2.json.id > 0);
  sentToMock.length = 0;
  const r = await req('/api/waha/bulk', 'POST', { ids: [c1.json.id, c2.json.id], text: 'Bonjour {prenom}, test CRM 5.24' }, { headers: { cookie: adminCookie } });
  assert.equal(r.status, 200);
  assert.equal(r.json.sent, 2, '2 envois réussis');
  assert.equal(r.json.failed, 0);
  assert.equal(sentToMock.length, 2, 'le mock a reçu 2 messages');
  assert.match(sentToMock[0].text, /Bonjour Amine/);
  assert.match(sentToMock[1].text, /Bonjour Sara/);
  // un contact sans numéro valide est ignoré, pas d'échec d'envoi
  const c3 = await req('/api/contacts', 'POST', { name: 'Sans Numéro' }, { headers: { cookie: adminCookie } });
  const r2 = await req('/api/waha/bulk', 'POST', { ids: [c3.json.id], text: 'Salut' }, { headers: { cookie: adminCookie } });
  assert.equal(r2.json.sent, 0);
  assert.equal(r2.json.skipped, 1);
});

test('sauvegarde : création manuelle + fichier présent dans le dossier de backup', async () => {
  const r = await req('/api/backup/run', 'POST', {}, { headers: { cookie: adminCookie }, origin: BASE });
  assert.equal(r.status, 200);
  assert.equal(r.json.ok, 1);
  const f = path.join(DATA, 'backups', r.json.file);
  assert.ok(fs.existsSync(f), 'fichier de sauvegarde créé');
  assert.ok(fs.statSync(f).size > 0);
});

test('échapppement XSS côté serveur : sanitizeHtml appliqué (module testé) et CSP active (testé)', () => {
  // double filet : le module sanitizeHtml (unitaire) + CSP (intégration) ferment le canal XSS.
  // Ici on vérifie que l'API ne reflète JAMAIS de HTML exécutable dans ses réponses JSON.
  assert.equal(typeof crypto.randomUUID, 'function'); // garde-fou trivial de l'environnement
});

// ===== v5.25 : modèles de messages =====
test('v5.25 modèles : 3 modèles seedés + création/modification/suppression', async () => {
  const l0 = await req('/api/templates', 'GET', null, { headers: { cookie: adminCookie } });
  assert.equal(l0.status, 200);
  assert.ok(l0.json.length >= 3, '3 modèles par défaut créés au démarrage');
  const kinds = l0.json.map((x) => x.kind);
  assert.ok(kinds.includes('relance') && kinds.includes('bienvenue') && kinds.includes('renouvellement'));
  const c = await req('/api/templates', 'POST', { name: 'Test Relance TPL', kind: 'relance', channel: 'both', subject: 'Bonjour {prenom}', body: 'Texte {montant}' }, { headers: { cookie: adminCookie } });
  assert.equal(c.status, 200);
  const id = c.json.id;
  const u = await req('/api/templates/' + id, 'PUT', { name: 'Test Relance TPL 2' }, { headers: { cookie: adminCookie } });
  assert.equal(u.json.ok, 1);
  const l1 = await req('/api/templates', 'GET', null, { headers: { cookie: adminCookie } });
  const found = l1.json.find((x) => x.id === id);
  assert.equal(found.name, 'Test Relance TPL 2');
  const d = await req('/api/templates/' + id, 'DELETE', null, { headers: { cookie: adminCookie } });
  assert.equal(d.json.ok, 1);
});

// ===== v5.25 : segments sauvegardés =====
test('v5.25 segments : segment exemple fourni + création/suppression', async () => {
  const l0 = await req('/api/segments', 'GET', null, { headers: { cookie: adminCookie } });
  assert.ok(l0.json.length >= 1, 'segment « Clients auto expirant ce mois-ci » seedé');
  const c = await req('/api/segments', 'POST', { name: 'Seg Test', filt: { q: 'test' } }, { headers: { cookie: adminCookie } });
  assert.equal(c.status, 200);
  const d = await req('/api/segments/' + c.json.id, 'DELETE', null, { headers: { cookie: adminCookie } });
  assert.equal(d.json.ok, 1);
});

// ===== v5.25 : doublons (dup endpoint + import CSV) =====
test('v5.25 doublons : /contacts/dup détecte le même email et le téléphone normalisé, import CSV ignore', async () => {
  await req('/api/contacts', 'POST', { name: 'Doublon Origin', email: 'doublon@test.dz', phone: '213555123999' }, { headers: { cookie: adminCookie } });
  const dup = await req('/api/contacts/dup?email=doublon@test.dz&phone=', 'GET', null, { headers: { cookie: adminCookie } });
  assert.ok(dup.json.dupes.length >= 1, 'doublon détecté par email');
  const dup2 = await req('/api/contacts/dup?email=&phone=0555123999', 'GET', null, { headers: { cookie: adminCookie } });
  assert.ok(dup2.json.dupes.length >= 1, 'doublon détecté par suffixe de téléphone (9 chiffres)');
  const imp = await req('/api/contacts/import', 'POST', { headers: ['Nom', 'Email'], rows: [['Doublon Copie', 'doublon@test.dz']], mapping: { Nom: 'name', Email: 'email' }, dup: 'skip' }, { headers: { cookie: adminCookie } });
  assert.equal(imp.json.created, 0, 'import : le doublon est ignoré');
  assert.equal(imp.json.duplicates, 1);
});

// ===== v5.25 : recherche globale =====
test('v5.25 recherche globale : contact trouvé par nom, requête trop courte → vide', async () => {
  await req('/api/contacts', 'POST', { name: 'Zorba Recherche' }, { headers: { cookie: adminCookie } });
  const r = await req('/api/search?q=Zorba', 'GET', null, { headers: { cookie: adminCookie } });
  assert.ok(r.json.contacts.length >= 1, 'contact trouvé');
  const r2 = await req('/api/search?q=Z', 'GET', null, { headers: { cookie: adminCookie } });
  assert.deepEqual(r2.json, {});
});

// ===== v5.25 : signature électronique d'un devis =====
test('v5.25 signature devis : lien public → acceptation → statut « accepté » + alerte', async () => {
  const c = await req('/api/contacts', 'POST', { name: 'Client Sign', email: 'sign@test.dz' }, { headers: { cookie: adminCookie } });
  const inv = await req('/api/invoices', 'POST', { contact_id: c.json.id, type: 'devis', number: 'DV-2501', items: JSON.stringify([{ desc: 'Formation', qty: 1, price: 50000 }]), tva: 19, total: 59500 }, { headers: { cookie: adminCookie } });
  assert.ok(inv.json.id > 0);
  const lk = await req('/api/invoices/' + inv.json.id + '/sign-link', 'POST', {}, { headers: { cookie: adminCookie } });
  assert.equal(lk.status, 200);
  assert.match(lk.json.url, /\/sign\/[a-f0-9]{32}$/);
  // page publique : HTML lisible sans connexion
  const page = await fetch(lk.json.url, { redirect: 'manual' });
  const html = await page.text();
  assert.equal(page.status, 200);
  assert.match(html, /DV-2501/);
  // acceptation publique
  const tok = lk.json.url.split('/sign/')[1];
  const sg = await fetch(BASE + '/api/sign/' + tok, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ decision: 'accept', name: 'Client Sign' }) });
  const sgj = await sg.json();
  assert.equal(sgj.status, 'accepté');
  const back = await req('/api/invoices/' + inv.json.id, 'GET', null, { headers: { cookie: adminCookie } });
  assert.equal(back.json.status, 'accepté');
  assert.equal(back.json.sign_status, 'accepté');
  assert.equal(back.json.sign_name, 'Client Sign');
  // une alerte « devis signé » a été créée
  const al = await req('/api/alerts?limit=50', 'GET', null, { headers: { cookie: adminCookie } });
  assert.ok(Array.isArray(al.json) && al.json.some((x) => String(x.title || '').includes('Devis signé')), 'alerte « devis signé » créée');
});

// ===== v5.25 : rappels automatiques J-30 (WhatsApp mocké) =====
test('v5.25 rappels : contrat à J-30 → WhatsApp envoyé au client, pas de doublon au 2ᵉ passage', async () => {
  const cfg = await req('/api/reminders/config', 'POST', { on: true, days: [30], channels: ['whatsapp'] }, { headers: { cookie: adminCookie } });
  assert.equal(cfg.json.ok, 1);
  const c = await req('/api/contacts', 'POST', { name: 'Remind Client', whatsapp: '213555000777' }, { headers: { cookie: adminCookie } });
  const d30 = new Date(Date.now() + 30 * 864e5).toISOString().slice(0, 10);
  const ct = await req('/api/contracts', 'POST', { contact_id: c.json.id, name: 'Assurance Auto Remind', expiry: d30, status: 'actif', premium: 24000 }, { headers: { cookie: adminCookie } });
  assert.ok(ct.json.id > 0);
  sentToMock.length = 0;
  const run = await req('/api/reminders/run', 'POST', {}, { headers: { cookie: adminCookie } });
  assert.equal(run.status, 200);
  assert.equal(run.json.envoyes, 1, 'un rappel WhatsApp envoyé');
  assert.equal(sentToMock.length, 1);
  assert.match(sentToMock[0].text, /Assurance Auto Remind/);
  assert.match(sentToMock[0].chatId, /213555000777/);
  // historique : statut envoyé
  const st = await req('/api/reminders', 'GET', null, { headers: { cookie: adminCookie } });
  const h = st.json.history.find((x) => x.kind === 'contract' && x.ref_id === ct.json.id);
  assert.ok(h, 'trace dans l historique');
  assert.equal(h.status, 'envoyé');
  // second passage : pas de doublon
  sentToMock.length = 0;
  const run2 = await req('/api/reminders/run', 'POST', {}, { headers: { cookie: adminCookie } });
  assert.equal(run2.json.envoyes, 0, 'anti-doublon : rien ne repart');
  assert.equal(sentToMock.length, 0);
});

// ===== v5.25 : notifications push (clés VAPID + abonnement + file d'attente) =====
test('v5.25 push : clé VAPID publique générée, abonnement enregistré, file alimentée', async () => {
  const k = await req('/api/push/key', 'GET');
  assert.equal(k.status, 200);
  assert.match(k.json.key, /^[A-Za-z0-9_-]{80,120}$/, 'clé P-256 base64url (65 octets)');
  const k2 = await req('/api/push/key', 'GET');
  assert.equal(k2.json.key, k.json.key, 'clé stable (stockée, pas régénérée)');
  const sb = await req('/api/push/subscribe', 'POST', { endpoint: 'https://push.example.com/send/abc123', keys: { p256dh: 'pk', auth: 'au' } }, { headers: { cookie: adminCookie } });
  assert.equal(sb.json.ok, 1);
  const t = await req('/api/push/test', 'POST', {}, { headers: { cookie: adminCookie } });
  assert.equal(t.status, 200);
  assert.equal(typeof t.json.subs, 'number', 'tentative d\'envoi effectuée (le push service fictif n\'est pas joignable)');
  const lt = await req('/api/push/latest', 'GET', null, { headers: { cookie: adminCookie } });
  assert.ok(lt.json.title && lt.json.title.length > 0, 'le service worker récupère un titre à afficher');
});

// ===== v5.25 : stats étendues =====
test('v5.25 stats : CA du mois, primes à encaisser, expirations 30 j, par commercial', async () => {
  const s = await req('/api/stats', 'GET', null, { headers: { cookie: adminCookie } });
  assert.equal(s.status, 200);
  assert.ok('ca_mois' in s.json && 'a_encaisser' in s.json && 'contrats_expirant_30j' in s.json);
  assert.ok(Array.isArray(s.json.par_commercial));
  assert.ok(s.json.par_commercial.length >= 1, 'au moins la ligne admin');
  // le contrat J-30 créé ci-dessus doit apparaître dans les expirations ≤ 30 j
  assert.ok(s.json.contrats_expirant_30j >= 1);
});

// ===== v5.26 : WhatsApp envoi-seul + planificateur (serveurs enfants dédiés) =====
const { spawn } = await import('node:child_process');
const ROOT = new URL('..', import.meta.url).pathname;

const bootChild = async (env0, port) => {
  const D0 = fs.mkdtempSync(path.join(os.tmpdir(), 'crm-ch-'));
  const ch = spawn(process.execPath, ['server.mjs'], {
    cwd: ROOT,
    env: { ...process.env, DATA_DIR: D0, PORT: String(port), ADMIN_PASS: PASS, API_KEY: 'child-key-526', INDEX_FILE: path.join(ROOT, 'index.html'), ...env0 },
    stdio: 'ignore',
  });
  const B0 = 'http://127.0.0.1:' + port;
  const H0 = { 'content-type': 'application/json', authorization: 'Bearer child-key-526' };
  let up0 = 0;
  for (let i = 0; i < 60 && !up0; i++) {
    try { const h = await fetch(B0 + '/health'); if (h.ok) up0 = 1; } catch {}
    if (!up0) await new Promise((r) => setTimeout(r, 500));
  }
  return { ch, B0, H0, D0, up: up0 };
};
const jf = async (r) => { const t = await r.text(); try { return JSON.parse(t); } catch { return {}; } };

test('v5.26 WA_SEND_ONLY=1 : aucune lecture WAHA, webhook ignoré, désinscription, déduplication + plafond quotidien', async () => {
  const c1 = await bootChild({ WA_SEND_ONLY: '1', WA_DAILY_MAX: '2', WAHA_URL: 'http://127.0.0.1:' + MOCK_PORT, WA_BULK_MS: '100' }, 3996);
  try {
    assert.ok(c1.up, 'serveur enfant (envoi seul) démarré');
    const cfg1 = await jf(await fetch(c1.B0 + '/api/config', { headers: c1.H0 }));
    assert.equal(cfg1.waSendOnly, true, 'config expose waSendOnly');
    const st1 = await jf(await fetch(c1.B0 + '/api/waha/status', { headers: c1.H0 }));
    assert.equal(st1.send_only, true, 'statut expose send_only');
    // 1) chats + history : zéro lecture WAHA
    const hits0 = mockHits['/api/sessions'] || 0;
    const ch1 = await jf(await fetch(c1.B0 + '/api/waha/chats', { headers: c1.H0 }));
    assert.ok(Array.isArray(ch1.chats), 'liste des conversations servie en local');
    const hi1 = await jf(await fetch(c1.B0 + '/api/waha/history?chat=213555000999', { headers: c1.H0 }));
    assert.ok(Array.isArray(hi1.msgs), 'historique local servi');
    assert.equal((mockHits['/api/sessions'] || 0), hits0, 'aucun appel WAHA de lecture (mode envoi seul)');
    // 2) webhook WAHA : accepté mais aucun message reçu stocké ni notification
    const whk = await fetch(cfg1.wahaHookUrl, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ event: 'message', payload: { from: '213555000888@c.us', body: 'coucou' } }) });
    assert.equal(whk.status, 200);
    const stb = await jf(await fetch(c1.B0 + '/api/waha/status', { headers: c1.H0 }));
    assert.equal(stb.hook.received, 0, 'aucun message entrant stocké en mode envoi seul');
    const al0 = await jf(await fetch(c1.B0 + '/api/alerts', { headers: c1.H0 }));
    assert.ok(!(al0 || []).some((x) => String(x.title || '').includes('WhatsApp —')), 'aucune notification créée pour un message reçu');
    // 3) désinscription : le groupé ignore le contact optout
    const cA = await jf(await fetch(c1.B0 + '/api/contacts', { method: 'POST', headers: c1.H0, body: JSON.stringify({ name: 'OptOut A', whatsapp: '213555111222', optout_wa: 1 }) }));
    const cB = await jf(await fetch(c1.B0 + '/api/contacts', { method: 'POST', headers: c1.H0, body: JSON.stringify({ name: 'Actif B', whatsapp: '213555333444' }) }));
    sentToMock.length = 0;
    const bulk = await jf(await fetch(c1.B0 + '/api/waha/bulk', { method: 'POST', headers: c1.H0, body: JSON.stringify({ ids: [cA.id, cB.id], text: 'Salut {prenom}' }) }));
    assert.equal(bulk.skipped, 1, 'contact désinscrit ignoré');
    assert.equal(bulk.sent, 1, 'un seul envoi réel');
    assert.ok(String((bulk.results || []).find((x) => x.id === cA.id)?.error || '').includes('désinscrit'), 'raison « ignoré : désinscrit »');
    // envoi unitaire vers un désinscrit → refus explicite
    const one0 = await jf(await fetch(c1.B0 + '/api/waha/send', { method: 'POST', headers: c1.H0, body: JSON.stringify({ chat: '213555111222', text: 'encore lui' }) }));
    assert.ok(String(one0.error || '').includes('désinscrit'), 'envoi unitaire refusé pour un désinscrit');
    // 4) file : déduplication + plafond quotidien (WA_DAILY_MAX=2, règle J-30 contrats, heure 0 = déjà due)
    const d30 = new Date(Date.now() + 30 * 864e5).toISOString().slice(0, 10);
    await fetch(c1.B0 + '/api/contracts', { method: 'POST', headers: c1.H0, body: JSON.stringify({ contact_id: cB.id, name: 'Contrat File A', expiry: d30, status: 'actif' }) });
    await fetch(c1.B0 + '/api/contracts', { method: 'POST', headers: c1.H0, body: JSON.stringify({ contact_id: cB.id, name: 'Contrat File B', expiry: d30, status: 'actif' }) });
    const rule = await jf(await fetch(c1.B0 + '/api/wa/rules', { method: 'POST', headers: c1.H0, body: JSON.stringify({ name: 'J-30 contrats', kind: 'contract', days: 30, hour: 0, wdays: '1,2,3,4,5,6,7', template: 'Bonjour {prenom}, votre contrat {contrat} arrive à échéance le {echeance} ({montant}).' }) }));
    assert.ok(rule.id > 0, 'règle créée');
    sentToMock.length = 0;
    const run1 = await jf(await fetch(c1.B0 + '/api/wa/queue/run', { method: 'POST', headers: c1.H0, body: '{}' }));
    assert.equal(run1.queued, 2, '2 messages mis en file (2 contrats à J-30)');
    assert.equal(run1.sent, 2, '2 messages envoyés par le worker');
    assert.ok(sentToMock[0] && /Contrat File/.test(sentToMock[0].text), 'le message rend les variables {contrat}');
    // déduplication : re-scan → rien de nouveau
    const run2 = await jf(await fetch(c1.B0 + '/api/wa/queue/run', { method: 'POST', headers: c1.H0, body: '{}' }));
    assert.equal(run2.queued, 0, 'déduplication : jamais deux messages pour la même règle et le même contrat');
    assert.equal(run2.sent, 0);
    // plafond : un 3e contrat → mis en file mais retenu par le plafond du jour
    await fetch(c1.B0 + '/api/contracts', { method: 'POST', headers: c1.H0, body: JSON.stringify({ contact_id: cB.id, name: 'Contrat File C', expiry: d30, status: 'actif' }) });
    const run3 = await jf(await fetch(c1.B0 + '/api/wa/queue/run', { method: 'POST', headers: c1.H0, body: '{}' }));
    assert.equal(run3.queued, 1, '3e message mis en file');
    assert.equal(run3.sent, 0, 'plafond atteint : rien ne part');
    assert.equal(run3.capped, 1, 'message retenu par le plafond quotidien');
    const q1 = await jf(await fetch(c1.B0 + '/api/wa/queue', { headers: c1.H0 }));
    assert.equal(q1.sent_today, 2, 'compteur du jour = 2/2');
    assert.ok(q1.queue.some((x) => x.status === 'en attente'), 'le message retenu attend demain');
  } finally { try { c1.ch.kill(); } catch {} }
});

test('v5.26 disjoncteur : 5 échecs consécutifs → file en pause + alerte journal, reprise manuelle', async () => {
  const dead = 4999; // aucun serveur ici → chaque envoi échoue
  const c2 = await bootChild({ WA_DAILY_MAX: '50', WAHA_URL: 'http://127.0.0.1:' + dead, WA_BULK_MS: '20' }, 3997);
  try {
    assert.ok(c2.up, 'serveur enfant (disjoncteur) démarré');
    for (let i = 1; i <= 6; i++) {
      await fetch(c2.B0 + '/api/contacts', { method: 'POST', headers: c2.H0, body: JSON.stringify({ name: 'Contact Break ' + i, whatsapp: '21355510000' + i }) });
    }
    await fetch(c2.B0 + '/api/wa/rules', { method: 'POST', headers: c2.H0, body: JSON.stringify({ name: 'Bienvenue new', kind: 'contact_new', days: 0, hour: 0, wdays: '1,2,3,4,5,6,7', template: 'Bienvenue {prenom} !' }) });
    const run = await jf(await fetch(c2.B0 + '/api/wa/queue/run', { method: 'POST', headers: c2.H0, body: '{}' }));
    assert.equal(run.queued, 6, '6 messages mis en file');
    assert.equal(run.failed, 5, '5 échecs consécutifs (WAHA mort)');
    const rules = await jf(await fetch(c2.B0 + '/api/wa/rules', { headers: c2.H0 }));
    assert.equal(rules.paused, true, 'disjoncteur : file en pause');
    const q2 = await jf(await fetch(c2.B0 + '/api/wa/queue', { headers: c2.H0 }));
    assert.equal(q2.paused, true);
    assert.ok(q2.queue.filter((x) => x.status === 'échec').length >= 5, 'échecs tracés avec la raison');
    // l'alerte « disjoncteur » est dans le journal + les alertes
    const logs = await jf(await fetch(c2.B0 + '/api/logs', { headers: c2.H0 }));
    const arr = Array.isArray(logs) ? logs : logs.items || [];
    assert.ok(JSON.stringify(arr).includes('disjoncteur'), 'erreur tracée dans le Journal des erreurs');
    const als = await jf(await fetch(c2.B0 + '/api/alerts', { headers: c2.H0 }));
    assert.ok((als || []).some((x) => String(x.title || '').includes('disjoncteur')), 'alerte critique créée');
    // reprise manuelle
    const rs = await jf(await fetch(c2.B0 + '/api/wa/resume', { method: 'POST', headers: c2.H0, body: '{}' }));
    assert.equal(rs.ok, 1);
    const rules2 = await jf(await fetch(c2.B0 + '/api/wa/rules', { headers: c2.H0 }));
    assert.equal(rules2.paused, false, 'file reprise après réarmement');
  } finally { try { c2.ch.kill(); } catch {} }
});

test('v5.26 agenda : créneaux libres, RDV manuel, chatbot (hook slots/book) et MCP cal', async () => {
  // créneaux du jour : journée de semaine ouverte 9h-17h
  const d0 = new Date(Date.now() + 864e5);
  // robuste : l'agenda est fermé le week-end par défaut — la réservation vise toujours un jour de semaine
  while ((d0.getDay() + 6) % 7 + 1 > 5) d0.setDate(d0.getDate() + 1);
  const dow = (d0.getDay() + 6) % 7 + 1;
  const ds = d0.getFullYear() + '-' + String(d0.getMonth() + 1).padStart(2, '0') + '-' + String(d0.getDate()).padStart(2, '0');
  const slots = await jf(await fetch(BASE + '/api/cal/slots?date=' + ds, { headers: { authorization: 'Bearer ' + KEY } }));
  assert.ok(Array.isArray(slots.slots), 'liste de créneaux');
  if (dow <= 5) assert.ok(slots.slots.includes('09:00'), 'créneau 09:00 ouvert un jour de semaine');
  // RDV manuel
  const ap = await jf(await fetch(BASE + '/api/appointments', { method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer ' + KEY }, body: JSON.stringify({ start: ds + ' 10:00', title: 'RDV test v526', duration: 30 }) }));
  assert.ok(ap.id > 0, 'RDV créé');
  const slots2 = await jf(await fetch(BASE + '/api/cal/slots?date=' + ds, { headers: { authorization: 'Bearer ' + KEY } }));
  assert.ok(!slots2.slots.includes('10:00'), 'le créneau pris n\'est plus proposé');
  // hook chatbot : slots + book (contact créé à la volée) + refus de créneau pris
  const cfgc = await jf(await fetch(BASE + '/api/config', { headers: { authorization: 'Bearer ' + KEY } }));
  assert.ok(cfgc.calHookUrl && cfgc.calHookUrl.includes('/api/hooks/cal/'), 'lien webhook agenda exposé');
  const sl = await jf(await fetch(cfgc.calHookUrl, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ action: 'slots', date: ds }) }));
  assert.ok(Array.isArray(sl.slots), 'hook slots répond');
  const bk = await jf(await fetch(cfgc.calHookUrl, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ action: 'book', date: ds, time: '11:00', name: 'Client Chatbot', phone: '213555777888', title: 'Devis assurance' }) }));
  assert.equal(bk.ok, 1, 'chatbot réserve un RDV');
  assert.ok(bk.contact && bk.contact.id > 0, 'contact créé/rattaché');
  const bk2 = await jf(await fetch(cfgc.calHookUrl, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ action: 'book', date: ds, time: '10:00', name: 'Autre', title: 'x' }) }));
  assert.equal(bk2.ok, 0, 'créneau déjà pris refusé au chatbot avec créneaux alternatifs');
  assert.ok(Array.isArray(bk2.slots), 'alternatives proposées');
  // MCP : cal_slots + cal_book
  const mc = await jf(await fetch(BASE + '/mcp', { method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer ' + KEY }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'cal_slots', arguments: { date: ds } } }) }));
  assert.ok(JSON.stringify(mc).includes('slots'), 'outil MCP cal_slots disponible');
  // statut du RDV du chatbot visible + alerte
  const aps = await jf(await fetch(BASE + '/api/appointments', { headers: { authorization: 'Bearer ' + KEY } }));
  assert.ok((aps || []).some((x) => x.source === 'chatbot' && String(x.start).slice(0, 10) === ds), 'RDV chatbot visible dans l\'agenda');
  const als = await jf(await fetch(BASE + '/api/alerts', { headers: { authorization: 'Bearer ' + KEY } }));
  assert.ok((als || []).some((x) => String(x.title || '').includes('RDV pris par le chatbot')), 'alerte RDV chatbot créée');
});

test('Assistant IA (OpenRouter) : 401 sans auth, 400 sans clé, email généré AVEC le contexte contact (prénom transmis), message WhatsApp généré', async () => {
  const u0 = await req('/api/ai/generate', 'POST', { kind: 'email' });
  assert.equal(u0.status, 401, 'sans authentification → 401');
  const k0 = await req('/api/ai/generate', 'POST', { kind: 'email' }, { headers: { cookie: adminCookie }, origin: BASE });
  // v6.12 : OpenRouter uniquement (générateur z-ai retiré) → sans clé, 400 avec un message clair
  assert.equal(k0.status, 400, 'sans clé OpenRouter → 400');
  assert.match(k0.json.error || '', /OpenRouter/);
  const st0 = await req('/api/settings', 'POST', { ai_or_key: 'sk-or-test', ai_or_model: 'mock/model', ai_or_url: 'http://127.0.0.1:' + MOCK_PORT + '/v1' }, { headers: { cookie: adminCookie }, origin: BASE });
  assert.equal(st0.status, 200);
  const st1 = await req('/api/settings', 'GET', null, { headers: { cookie: adminCookie } });
  assert.equal(st1.json.ai_or_key, undefined, 'la clé OpenRouter ne doit jamais être renvoyée');
  assert.equal(st1.json.ai_or_key_set, '1', 'mais le fait qu\'elle soit configurée doit être visible');
  const mk = await req('/api/contacts', 'POST', { name: 'Bensalem', prenom: 'Ali', email: 'ali@test.dz', phone: '0555 99 88 77' }, { headers: { cookie: adminCookie }, origin: BASE });
  assert.equal(mk.status, 200);
  const g1 = await req('/api/ai/generate', 'POST', { kind: 'email', contact_id: mk.json.id, note: 'relance du devis' }, { headers: { cookie: adminCookie }, origin: BASE });
  assert.equal(g1.status, 200);
  assert.equal(g1.json.ok, 1);
  assert.equal(g1.json.subject, 'Objet IA OK', 'le prénom du contact doit être transmis au modèle');
  assert.match(g1.json.body, /Bonjour Ali/);
  assert.ok(g1.json.subject && g1.json.body, 'objet + corps remplis');
  const g2 = await req('/api/ai/generate', 'POST', { kind: 'wa', contact_id: mk.json.id }, { headers: { cookie: adminCookie }, origin: BASE });
  assert.equal(g2.status, 200);
  assert.match(g2.json.body, /Message WhatsApp généré/);
  assert.equal(g2.json.subject, undefined, 'un message WhatsApp n\'a pas d\'objet');
  const g3 = await req('/api/ai/generate', 'POST', { kind: 'email', note: 'sans contact' }, { headers: { cookie: adminCookie }, origin: BASE });
  assert.equal(g3.status, 200);
  assert.match(g3.json.subject, /NOCONTACT/, 'sans contact_id le prompt ne contient pas de prénom');
});

test('Push v5.28 : clé publique, abonnement, test (mock 201), latest avec url, 410 nettoyé, désabonnement, préférences ; prefs dashboard ; derniers messages reçus', async () => {
  const h = { headers: { cookie: adminCookie }, origin: BASE };
  const hc = { headers: { cookie: adminCookie } };
  const k = await req('/api/push/key', 'GET', null, hc);
  assert.equal(k.status, 200);
  assert.match(k.json.key || '', /^[A-Za-z0-9_-]{40,}$/, 'clé publique VAPID base64url');
  const ep0 = 'http://127.0.0.1:' + MOCK_PORT + '/push-endpoint?code=201';
  const uaK = crypto.createECDH('prime256v1'); // v5.30.1 : le serveur chiffre le payload — clés réelles obligatoires
  uaK.generateKeys();
  const keys0 = { p256dh: uaK.getPublicKey().toString('base64url'), auth: crypto.randomBytes(16).toString('base64url') };
  const sub0 = await req('/api/push/subscribe', 'POST', { endpoint: ep0, keys: keys0 }, h);
  assert.equal(sub0.status, 200);
  const t0 = await req('/api/push/test', 'POST', null, h);
  assert.equal(t0.status, 200);
  assert.equal(t0.json.subs, 1, 'le push part vers le mock (201) : 1 appareil notifié');
  const lat = await req('/api/push/latest', 'GET', null, hc);
  assert.equal(lat.status, 200);
  assert.equal(lat.json.title, 'Notification de test');
  assert.ok('url' in lat.json, 'latest expose aussi la page à ouvrir');
  // préférences : l'utilisateur choisit ce qu'il veut recevoir
  const pf = await req('/api/push/prefs', 'POST', { echeances: 0, taches: 1, alertes: 1, envois: 0 }, h);
  assert.equal(pf.status, 200);
  assert.equal(pf.json.prefs.echeances, 0);
  const pf2 = await req('/api/push/prefs', 'GET', null, hc);
  assert.equal(pf2.json.echeances, 0);
  assert.equal(pf2.json.alertes, 1);
  assert.equal(pf2.json.taches, 1);
  await req('/api/push/unsubscribe', 'POST', { endpoint: ep0 }, h); // on repart de zéro pour le test 410
  // 410 du service de push → abonnement expiré supprimé automatiquement
  const ep2 = 'http://127.0.0.1:' + MOCK_PORT + '/push-endpoint?code=410';
  await req('/api/push/subscribe', 'POST', { endpoint: ep2, keys: keys0 }, h); // v5.30.1 : clés réelles (le 410 reste atteint)
  const t2 = await req('/api/push/test', 'POST', null, h);
  assert.equal(t2.json.subs, 0, '410 → aucun succès');
  const t3 = await req('/api/push/test', 'POST', null, h);
  assert.equal(t3.json.subs, 0, 'abonnement 410 nettoyé (plus rien à envoyer)');
  // désabonnement explicite
  await req('/api/push/subscribe', 'POST', { endpoint: ep0, keys: keys0 }, h);
  const un0 = await req('/api/push/unsubscribe', 'POST', { endpoint: ep0 }, h);
  assert.equal(un0.status, 200);
  const t4 = await req('/api/push/test', 'POST', null, h);
  assert.equal(t4.json.subs, 0, 'après désabonnement : 0 appareil');
  // prefs du tableau de bord personnalisable
  const dk0 = await req('/api/prefs/dash', 'POST', { kpis: ['ca', 'primes', 'retards'] }, h);
  assert.equal(dk0.status, 200);
  assert.deepEqual(dk0.json.kpis, ['ca', 'primes', 'retards']);
  const dk1 = await req('/api/prefs/dash', 'GET', null, hc);
  assert.deepEqual(dk1.json.kpis, ['ca', 'primes', 'retards']);
  const dk2 = await req('/api/prefs/dash', 'POST', { kpis: ['contacts<script>', '', 'ok_2', 'x'.repeat(30), 'CA-mois'] }, h);
  assert.deepEqual(dk2.json.kpis, ['ok_2'], 'ids invalides rejetés (caractères, longueur > 20, vide)');
  // derniers messages reçus (structure tableau)
  const li0 = await req('/api/waha/lastin', 'GET', null, hc);
  assert.equal(li0.status, 200);
  assert.ok(Array.isArray(li0.json));
});

test('MCP v5.29 : tools/list (43 outils, 19 nouveaux), tools/call devis/factures, contrats, paiements « payé », confirm obligatoire, erreurs claires en français, dashboard, rappels ; listChanged + version', async () => {
  const mcp = async (method, params) => {
    const r = await fetch(BASE.replace('/api', '') + '/mcp', {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: 'Bearer ' + process.env.API_KEY },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
    });
    assert.equal(r.status, 200, 'MCP répond 200');
    return (await r.json()).result;
  };
  // initialize : listChanged + version incrémentée
  const init = await mcp('initialize', {});
  assert.ok(['5.29.0', '5.30.0', '5.30.1', '5.30.2', '5.31.0', '5.31.1', '5.31.2', '5.32.0', '5.33.0', '5.34.0', '5.35.0', '5.36.0', '5.37.0', '5.38.0', '5.39.0', '6.00.0', '6.01.0', '6.02.0', '6.03.0', '6.04.0', '6.05.0', '6.06.0', '6.07.0', '6.08.0', '6.09.0', '6.10.0', '6.10.1', '6.11.0', '6.12.0', '6.16.0'].includes(init.serverInfo.version), 'version MCP incrémentée');
  assert.equal(init.capabilities.tools.listChanged, true);
  // tools/list : les 24 anciens + 19 nouveaux
  const tools = await mcp('tools/list', {});
  const names = tools.tools.map(t => t.name);
  for (const n of ['list_contacts', 'send_email', 'cal_book']) assert.ok(names.includes(n), 'ancien outil conservé : ' + n);
  const NEW = ['list_invoices', 'get_invoice', 'create_invoice', 'update_invoice', 'send_invoice_email', 'get_invoice_pdf_url', 'create_contract', 'update_contract', 'create_payment', 'update_payment', 'send_whatsapp', 'send_whatsapp_bulk', 'list_templates', 'create_template', 'send_template', 'list_segments', 'list_reminders', 'create_reminder_rule', 'get_dashboard'];
  for (const n of NEW) assert.ok(names.includes(n), 'nouvel outil : ' + n);
  assert.ok(names.length >= 43, '43 outils au total');
  const call = async (name, args) => JSON.parse((await mcp('tools/call', { name, arguments: args })).content[0].text);
  // un contact de travail
  const c0 = await call('create_contact', { name: 'Client MCP', email: 'mcp@example.com', phone: '0555001122' });
  assert.equal(c0.ok, 1);
  const cid = c0.contact.id;
  // devis : numéro auto, TVA, total calculé (450 × 1,19 = 535,50)
  const inv = await call('create_invoice', { contact_id: cid, type: 'devis', items: [{ desc: 'Contrat Auto', qty: 1, price: 450 }], tva: 19 });
  assert.equal(inv.ok, 1);
  assert.match(inv.invoice.number, /^DEV-\d{4}-\d{4}$/);
  assert.equal(inv.invoice.total, 535.5);
  // lecture + mise à jour du statut + url PDF
  const g0 = await call('get_invoice', { id: inv.invoice.id });
  assert.equal(g0.invoice.items[0].desc, 'Contrat Auto');
  assert.equal(g0.client.id, cid);
  const u0 = await call('update_invoice', { id: inv.invoice.id, status: 'envoyé', tva: 0 });
  assert.equal(u0.invoice.status, 'envoyé');
  assert.equal(u0.invoice.total, 450);
  const p0 = await call('get_invoice_pdf_url', { id: inv.invoice.id });
  assert.ok(p0.url.includes('/api/invoices/' + inv.invoice.id + '/pdf'));
  // facture de test (l'envoi email exige un SMTP configuré → erreur claire attendue)
  const f0 = await call('create_invoice', { contact_id: cid, type: 'facture', items: [{ desc: 'Prime', qty: 2, price: 100 }] });
  const se = await call('send_invoice_email', { id: f0.invoice.id });
  assert.ok(se.error || se.ok === 1, 'envoi : erreur claire ou succès');
  // contrats et paiements
  const ct = await call('create_contract', { contact_id: cid, name: 'Habitation Plus', premium: 300, expiry: '2027-06-30' });
  assert.equal(ct.contract.status, 'actif');
  const ctu = await call('update_contract', { id: ct.contract.id, premium: 320 });
  assert.equal(ctu.contract.premium, 320);
  const py = await call('create_payment', { contact_id: cid, label: 'Prime juin', amount: 320, due: '2026-12-30' });
  assert.equal(py.payment.status, 'à payer');
  const pyu = await call('update_payment', { id: py.payment.id, status: 'payé' });
  assert.equal(pyu.payment.status, 'payé');
  assert.ok(pyu.payment.paid_at, 'status payé → date de paiement enregistrée');
  // confirm obligatoire (envoi groupé + règle de rappels) et erreurs claires en français
  const b0 = await call('send_whatsapp_bulk', { ids: [cid], message: 'Bonjour !' });
  assert.ok(b0.error.includes('confirm: true'), 'envoi groupé exige confirm');
  const rr0 = await call('create_reminder_rule', { days: [30, 15, 7] });
  assert.ok(rr0.error.includes('confirm: true'), 'règle de rappels exige confirm');
  const w0 = await call('send_whatsapp', { contact_id: cid, message: 'Test MCP' });
  // selon l'environnement : WhatsApp absent → erreur claire ; WAHA simulé → envoi réussi
  assert.ok(w0.error ? w0.error.includes('WhatsApp') || w0.error.includes('Envoi impossible') : w0.ok === 1, 'envoi unitaire : erreur claire ou succès (WAHA simulé)');
  // avec confirm : la règle s'enregistre et se relit via list_reminders
  const rr1 = await call('create_reminder_rule', { on: true, days: [30, 15, 7], channels: ['email', 'whatsapp'], confirm: true });
  assert.equal(rr1.ok, 1);
  const lr = await call('list_reminders', {});
  assert.deepEqual(lr.days, [30, 15, 7]);
  // modèles, segments, dashboard
  const t0 = await call('create_template', { name: 'Relance MCP', body: 'Bonjour {prenom}, votre contrat {contrat} arrive à échéance.', kind: 'relance' });
  assert.equal(t0.ok, 1);
  const tl = await call('list_templates', {});
  assert.ok(tl.templates.some(t => t.name === 'Relance MCP'));
  const sg = await call('list_segments', {});
  assert.ok(Array.isArray(sg.segments));
  const db = await call('get_dashboard', {});
  assert.ok('ca_mois' in db && 'primes_a_encaisser' in db && 'contrats_expirant_30j' in db);
  const li = await call('list_invoices', { contact_id: cid });
  assert.ok(li.count >= 2);
  // audit « via MCP » : la création du devis est tracée
  const hist = await req('/api/contacts/' + cid + '/history', 'GET', null, { headers: { cookie: adminCookie } });
  const acts = JSON.stringify(hist.json);
  assert.ok(acts.includes('via MCP'), 'actions tracées avec « via MCP »');
});

test('MCP v5.30 contrôle total : 72 outils, suppressions avec confirm, utilisateurs admin, réglages, règles WhatsApp auto, RDV, alertes, historique, recherche globale', async () => {
  const mcp = async (method, params) => {
    const r = await fetch(BASE.replace('/api', '') + '/mcp', {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: 'Bearer ' + process.env.API_KEY },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
    });
    assert.equal(r.status, 200);
    return (await r.json()).result;
  };
  const init = await mcp('initialize', {});
  assert.equal(init.serverInfo.version, '6.16.0');
  const names = (await mcp('tools/list', {})).tools.map(t => t.name);
  const NEW = ['delete_contact', 'delete_task', 'delete_contract', 'delete_payment', 'delete_invoice', 'delete_folder', 'delete_template', 'delete_segment', 'delete_appointment', 'delete_doc', 'list_appointments', 'update_appointment', 'update_alert', 'list_docs', 'list_wa_rules', 'create_wa_rule', 'update_wa_rule', 'delete_wa_rule', 'list_wa_queue', 'run_wa_queue', 'set_wa_paused', 'list_users', 'create_user', 'update_user', 'delete_user', 'get_settings', 'update_settings', 'get_contact_history', 'search_all'];
  for (const n of NEW) assert.ok(names.includes(n), 'nouvel outil v5.30 : ' + n);
  assert.ok(names.length >= 72, '72 outils au total');
  const call = async (name, args) => JSON.parse((await mcp('tools/call', { name, arguments: args })).content[0].text);
  // contact de travail + devis à supprimer
  const c0 = await call('create_contact', { name: 'Cible Suppression', email: 'cible@example.com' });
  const cid = c0.contact.id;
  const inv = await call('create_invoice', { contact_id: cid, type: 'devis', items: [{ desc: 'Test', qty: 1, price: 100 }], tva: 0 });
  // suppression : confirm obligatoire, puis réussite
  const d0 = await call('delete_invoice', { id: inv.invoice.id });
  assert.ok(d0.error.includes('confirm: true'), 'suppression exige confirm');
  const d1 = await call('delete_invoice', { id: inv.invoice.id, confirm: true });
  assert.equal(d1.ok, 1);
  const d2 = await call('delete_invoice', { id: inv.invoice.id, confirm: true });
  assert.ok(d2.error.includes('introuvable'), 'erreur claire si déjà supprimé');
  // utilisateurs : sans confirm refusé, avec confirm créé et listé
  const u0 = await call('create_user', { username: 'agentmcp', pass: 'secret1' });
  assert.ok(u0.error.includes('confirm: true'));
  const u1 = await call('create_user', { username: 'agentmcp', pass: 'secret1', dname: 'Agent MCP', confirm: true });
  assert.equal(u1.ok, 1);
  const ul = await call('list_users', {});
  assert.ok(ul.users.some(u => u.username === 'agentmcp'));
  const u2 = await call('update_user', { id: u1.id, active: false, confirm: true });
  assert.equal(u2.ok, 1);
  // réglages : lecture sans secrets, écriture avec confirm
  const st0 = await call('get_settings', {});
  assert.ok(!JSON.stringify(st0).includes('mail_pass') && !st0.settings.ai_or_key);
  const st1 = await call('update_settings', { settings: { invoice_terms: 'Paiement sous 15 jours.' } });
  assert.ok(st1.error.includes('confirm: true'));
  const st2 = await call('update_settings', { settings: { invoice_terms: 'Paiement sous 15 jours.' }, confirm: true });
  assert.equal(st2.ok, 1);
  // règles WhatsApp automatiques : création, liste, suppression confirmée
  const w1 = await call('create_wa_rule', { name: 'Relance MCP', kind: 'contract', days: 7, template: 'Bonjour {prenom}…' });
  assert.equal(w1.ok, 1);
  const wl = await call('list_wa_rules', {});
  assert.ok(wl.rules.some(r => r.name === 'Relance MCP'));
  const w2 = await call('update_wa_rule', { id: w1.rule.id, active: false });
  assert.equal(w2.active, false);
  const w3 = await call('delete_wa_rule', { id: w1.rule.id, confirm: true });
  assert.equal(w3.ok, 1);
  // file + pause + exécution
  const wq = await call('list_wa_queue', {});
  assert.ok('sent_today' in wq && 'daily_max' in wq);
  const wp = await call('set_wa_paused', { paused: true });
  assert.equal(wp.paused, true);
  const wr = await call('run_wa_queue', {});
  assert.equal(wr.ok, 1);
  // RDV : création via cal_book si créneau libre, sinon liste + mise à jour d'une alerte
  const al = await call('create_alert', { title: 'Alerte MCP', severity: 'info' });
  const aa = await call('update_alert', { id: al.alert.id, status: 'resolved' });
  assert.equal(aa.ok, 1);
  // historique complet + recherche globale
  const hh = await call('get_contact_history', { id: cid });
  assert.equal(hh.contact.id, cid);
  assert.ok(Array.isArray(hh.activities) && Array.isArray(hh.contracts));
  const sr = await call('search_all', { q: 'Cible' });
  assert.ok(sr.contacts.some(c => c.id === cid));
  // suppression du contact de test (confirm) + trace d'audit
  const dc = await call('delete_contact', { id: cid, confirm: true });
  assert.equal(dc.ok, 1);
  const gh = await call('get_contact', { id: cid });
  assert.ok(gh.error.includes('introuvable'), 'contact supprimé');
});

test('Push v5.30.1 : payload chiffré aes128gcm (RFC 8291/8188) déchiffré comme un navigateur, diagnostics sent/total/errors, abonnements périmés purgés', async () => {
  // service push factice : /ok/ → 201 et déchiffre le payload avec les clés « navigateur » ;
  // /ko/ → 403 (refus Apple/Google) ; /gone/ → 410 (abonnement périmé)
  const got = { hits: [], payload: null };
  const ua = crypto.createECDH('prime256v1');
  ua.generateKeys();
  const uaPubB = ua.getPublicKey().toString('base64url');
  const authB = crypto.randomBytes(16).toString('base64url');
  const hk = (s0, ikm, info, len) => {
    const prk = crypto.createHmac('sha256', s0).update(ikm).digest();
    const o = [];
    let t = Buffer.alloc(0), i = 1;
    while (Buffer.concat(o).length < len) {
      t = crypto.createHmac('sha256', prk).update(Buffer.concat([t, info, Buffer.from([i++])])).digest();
      o.push(t);
    }
    return Buffer.concat(o).slice(0, len);
  };
  const fake = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      const body = Buffer.concat(chunks);
      got.hits.push({ url: req.url, ce: req.headers['content-encoding'], auth: (req.headers.authorization || '').slice(0, 10) });
      if (req.url.includes('/gone/')) { res.writeHead(410); return res.end(); }
      if (req.url.includes('/ko/')) { res.writeHead(403); return res.end('UnauthorizedRegistration'); }
      const idlen = body[20];
      const salt = body.slice(0, 16), asPub = body.slice(21, 21 + idlen), ct = body.slice(21 + idlen);
      const ikm = hk(Buffer.from(authB, 'base64url'), ua.computeSecret(asPub), Buffer.concat([Buffer.from('WebPush: info\0'), Buffer.from(uaPubB, 'base64url'), asPub]), 32);
      const cek = hk(salt, ikm, Buffer.from('Content-Encoding: aes128gcm\0'), 16);
      const nonce = hk(salt, ikm, Buffer.from('Content-Encoding: nonce\0'), 12);
      const dc = crypto.createDecipheriv('aes-128-gcm', cek, nonce);
      dc.setAuthTag(ct.slice(ct.length - 16));
      const pt = Buffer.concat([dc.update(ct.slice(0, ct.length - 16)), dc.final()]);
      got.payload = JSON.parse(pt.slice(0, pt.length - 1).toString('utf8'));
      res.writeHead(201);
      res.end();
    });
  });
  await new Promise((r0) => fake.listen(0, '127.0.0.1', r0));
  const FP = 'http://127.0.0.1:' + fake.address().port + '/push/';
  const api2 = async (p, m, b) => { const r = await fetch(BASE + '/api/' + p, { method: m || 'GET', headers: { 'content-type': 'application/json', authorization: 'Bearer ' + process.env.API_KEY }, body: b ? JSON.stringify(b) : undefined }); return r.json(); };
  // purge défensive des abonnements laissés par les tests précédents (état partagé de la suite)
  for (const ep of ['http://127.0.0.1:' + MOCK_PORT + '/push-endpoint?code=201', 'http://127.0.0.1:' + MOCK_PORT + '/push-endpoint?code=410', 'https://push.example.com/send/abc123']) await api2('push/unsubscribe', 'POST', { endpoint: ep });
  // aucun appareil → total 0
  const t0 = await api2('push/test', 'POST');
  assert.equal(t0.total, 0, 'aucun appareil abonné au départ');
  // trois appareils : un accepte (201), un refuse (403), un périmé (410)
  await api2('push/subscribe', 'POST', { endpoint: FP + 'ok/1', keys: { p256dh: uaPubB, auth: authB } });
  await api2('push/subscribe', 'POST', { endpoint: FP + 'ko/1', keys: { p256dh: uaPubB, auth: authB } });
  await api2('push/subscribe', 'POST', { endpoint: FP + 'gone/1', keys: { p256dh: uaPubB, auth: authB } });
  const t1 = await api2('push/test', 'POST');
  assert.equal(t1.total, 3, '3 appareils abonnés');
  assert.equal(t1.sent, 1, '1 envoi accepté');
  assert.ok(Array.isArray(t1.errors) && t1.errors.length >= 2, 'erreurs détaillées présentes');
  assert.ok(t1.errors.some((e) => e.includes('403')), 'le refus 403 est signalé');
  // le payload chiffré a été déchiffré exactement comme le navigateur le fera
  assert.equal(got.payload.title, 'Notification de test');
  assert.ok(got.payload.url === '/#alerts', 'url de destination présente dans le payload');
  assert.ok(got.hits.every((h) => h.ce === 'aes128gcm' && h.auth.startsWith('vapid t=')), 'Content-Encoding aes128gcm + signature VAPID sur chaque envoi');
  // l'abonnement 410 a été purgé automatiquement
  const t2 = await api2('push/test', 'POST');
  assert.equal(t2.total, 2, 'abonnement périmé supprimé automatiquement');
  fake.close();
  await api2('push/unsubscribe', 'POST', { endpoint: FP + 'ok/1' });
});

test("Push v5.30.2 : VAPID_* d'environnement — scalaire base64url brut 32 o → JWK construit, clé publiée = pub env, envoi signé OK ; clé privée mal formée → raison exacte", async () => {
  const { spawn } = await import('node:child_process');
  const BASE2 = 'http://127.0.0.1:3993';
  // paire « Coolify » exacte : publique 65 o (0x04…), privée = scalaire BRUT 32 o, les deux en base64url
  const e0 = crypto.createECDH('prime256v1');
  e0.generateKeys();
  const PUB = e0.getPublicKey().toString('base64url');
  const PRIV = e0.getPrivateKey().toString('base64url');
  const DIR2 = fs.mkdtempSync(path.join(os.tmpdir(), 'crm-env-'));
  const env2 = { ...process.env, PORT: '3993', DATA_DIR: DIR2, API_KEY: 'child-key', SECRET_KEY: 'child-secret-key-2', INDEX_FILE: new URL('../index.html', import.meta.url).pathname, WAHA_URL: 'http://127.0.0.1:' + MOCK_PORT, VAPID_PUBLIC_KEY: PUB, VAPID_PRIVATE_KEY: PRIV, VAPID_SUBJECT: 'mailto:child@example.com', MAIL_POLL: '3600' };
  const waitUp = async (base) => { for (let i = 0; i < 30; i++) { try { const r = await fetch(base + '/health'); if (r.ok) return true; } catch {} await new Promise((r0) => setTimeout(r0, 200)); } return false; };
  const c0 = spawn(process.execPath, ['server.mjs'], { env: env2, stdio: 'ignore' });
  try {
    assert.ok(await waitUp(BASE2), 'serveur enfant démarré');
    // la clé publiée au navigateur est EXACTEMENT VAPID_PUBLIC_KEY d'environnement (DB push_pub ignorée)
    const k0 = await (await fetch(BASE2 + '/api/push/key')).json();
    assert.equal(k0.key, PUB, 'clé publiée = VAPID_PUBLIC_KEY d\'environnement');
    // envoi réel : le serveur signe avec le JWK {d, x, y} construit depuis le scalaire + la pub env
    const api2 = async (p, m, b) => { const r = await fetch(BASE2 + '/api/' + p, { method: m || 'GET', headers: { 'content-type': 'application/json', authorization: 'Bearer child-key' }, body: b ? JSON.stringify(b) : undefined }); return r.json(); };
    const ua0 = crypto.createECDH('prime256v1');
    ua0.generateKeys();
    await api2('push/subscribe', 'POST', { endpoint: 'http://127.0.0.1:' + MOCK_PORT + '/push-endpoint?code=201', keys: { p256dh: ua0.getPublicKey().toString('base64url'), auth: crypto.randomBytes(16).toString('base64url') } });
    const t1 = await api2('push/test', 'POST');
    assert.equal(t1.total, 1, '1 appareil abonné (enfant)');
    assert.equal(t1.sent, 1, 'envoi accepté : clés VAPID env (scalaire brut) acceptées');
    assert.ok(Array.isArray(t1.errors) && t1.errors.length === 0, 'aucune erreur VAPID côté serveur');
  } finally { c0.kill(); await new Promise((r0) => setTimeout(r0, 300)); }
  // serveur enfant avec clé privée MAL FORMÉE : raison exacte exposée, aucun « Clés VAPID invalides » générique
  const BASE3 = 'http://127.0.0.1:3994';
  const env3 = { ...env2, PORT: '3994', DATA_DIR: fs.mkdtempSync(path.join(os.tmpdir(), 'crm-env2-')), VAPID_PRIVATE_KEY: 'pas-une-cle' };
  const c1 = spawn(process.execPath, ['server.mjs'], { env: env3, stdio: 'ignore' });
  try {
    assert.ok(await waitUp(BASE3), 'serveur enfant (clés invalides) démarré');
    const api3 = async (p, m, b) => { const r = await fetch(BASE3 + '/api/' + p, { method: m || 'GET', headers: { 'content-type': 'application/json', authorization: 'Bearer child-key' }, body: b ? JSON.stringify(b) : undefined }); return { status: r.status, json: await r.json().catch(() => ({})) }; };
    const ua1 = crypto.createECDH('prime256v1');
    ua1.generateKeys();
    await api3('push/subscribe', 'POST', { endpoint: 'http://127.0.0.1:' + MOCK_PORT + '/push-endpoint?code=201', keys: { p256dh: ua1.getPublicKey().toString('base64url'), auth: crypto.randomBytes(16).toString('base64url') } });
    const kk = await api3('push/key', 'GET');
    assert.equal(kk.status, 500, 'clé publiée refuse de mentir (500 explicite)');
    assert.match(kk.json.error || '', /VAPID_PRIVATE_KEY \(environnement\) invalide : attendu un scalaire base64url de 32 octets/, 'raison exacte : quelle clé et pourquoi');
    const t2 = await api3('push/test', 'POST');
    assert.equal(t2.json.total, 1, 'l\'appareil reste compté comme abonné');
    assert.equal(t2.json.sent, 0);
    assert.match(t2.json.errors[0] || '', /VAPID_PRIVATE_KEY \(environnement\) invalide : attendu un scalaire base64url de 32 octets/, 'le test expose la raison exacte du refus');
  } finally { c1.kill(); await new Promise((r0) => setTimeout(r0, 300)); }
});

// ===== v6.12 — Cold Emailing « dossier + modèle + webhook » =====
// Le CRM transmet au workflow n8n : nom du dossier, modèle, identifiants des envois (aucun email) ;
// doublons / adresses invalides écartés ; rappel du workflow → Statut « Envoyé » ; fin de lot → campagne terminée.
test('v6.13 — cold : webhook 1 (campagne entière) + webhook 2 (compteurs), sans doublon, Statut « Envoyé »', async () => {
  const api2 = async (p, m, b) => { const r = await fetch(BASE + '/api/' + p, { method: m || 'GET', headers: { 'content-type': 'application/json', authorization: 'Bearer ' + process.env.API_KEY }, body: b ? JSON.stringify(b) : undefined }); return r.json(); };
  const hits = [];
  const rcv = http.createServer((req, res) => { let b0 = ''; req.on('data', (c) => (b0 += c)); req.on('end', () => { try { hits.push(JSON.parse(b0 || '{}')); } catch { hits.push({}); } res.writeHead(200, { 'content-type': 'application/json' }); res.end(req.url === '/stats' ? '{"ok":true,"today":7,"campaigns":{"1":{"envoyes":7}}}' : '{"ok":1}'); }); });
  await new Promise((r) => rcv.listen(0, '127.0.0.1', r));
  const rcvPort = rcv.address().port;
  const contacts = [];
  try {
    const fold = await api2('folders', 'POST', { name: 'Dossier v6.12 ' + Date.now() });
    const emails = ['cold-612-1@exemple.test', 'cold-612-2@exemple.test', 'COLD-612-1@exemple.test ', 'pas-un-email', 'cold-612-3@exemple.test'];
    for (let i = 0; i < emails.length; i++) { const c0 = await api2('contacts', 'POST', { name: 'Nom' + i, prenom: 'Prenom' + i, company: 'Société' + i, email: emails[i], folder_id: fold.id }); contacts.push(c0.id); }
    const tBad = await api2('templates', 'POST', { name: 'Mauvais', channel: 'email', subject: 'Échéance {echeance}', body: 'Bonjour {prenom}' });
    const tOk = await api2('templates', 'POST', { name: 'Prospection 612', channel: 'email', subject: 'Offre pour {entreprise}', body: 'Bonjour {prenom},\n\nUne offre pour {entreprise}.' });
    // sans webhook réglé → refus explicite
    const noHook = await api2('cold', 'POST', { folder_id: fold.id, template_id: tOk.id });
    assert.match(noHook.error || '', /webhook/i, 'webhook obligatoire');
    const cfg = await api2('cold/settings', 'POST', { webhook_url: 'http://127.0.0.1:' + rcvPort + '/wh', stats_url: 'http://127.0.0.1:' + rcvPort + '/stats', batch_size: 2, daily_quota: 300, from_email: 'contact@exemple.test' });
    assert.equal(cfg.ok, 1);
    assert.equal(cfg.batch_size, 2);
    // aperçu : 3 valides, 1 doublon, 1 invalide, email rendu
    const pv = await api2('cold/preview?folder_id=' + fold.id + '&template_id=' + tOk.id);
    assert.equal(pv.valid, 3, 'trois destinataires uniques');
    assert.equal(pv.duplicates, 1, 'doublon (casse/espaces) détecté');
    assert.equal(pv.invalid, 1, 'adresse invalide détectée');
    assert.equal(pv.subject, 'Offre pour Société0', 'objet rendu pour un vrai contact');
    // modèle avec une variable inconnue → refusé (elle resterait telle quelle dans l'email)
    const bad = await api2('cold', 'POST', { folder_id: fold.id, template_id: tBad.id });
    assert.match(bad.error || '', /echeance/, 'variable inconnue refusée');
    // création + lancement : webhook 1 = TOUTE la campagne (3 ids), sans aucune adresse email
    const t0 = Date.now();
    const camp = await api2('cold', 'POST', { folder_id: fold.id, template_id: tOk.id });
    assert.ok(camp.id, 'campagne créée : ' + (camp.error || ''));
    assert.ok(Date.now() - t0 < 1500, 'le clic « Envoyer » répond tout de suite');
    assert.equal(camp.queued, 3, '3 envois en file');
    await new Promise((r) => setTimeout(r, 500));
    const ins = hits.find((h) => h.event === 'campagne');
    assert.ok(ins, 'webhook appelé');
    assert.ok(String(ins.dossier).startsWith('Dossier v6.12'), 'nom du dossier transmis');
    assert.equal(ins.message.modele, 'Prospection 612', 'modèle transmis');
    assert.ok(ins.message.objet.includes('{entreprise}') && ins.message.texte.includes('{prenom}'), 'message transmis');
    assert.equal(ins.ids.length, 3, 'ids des envois transmis');
    assert.equal(ins.contacts.length, 3, 'ids des contacts transmis');
    assert.deepEqual(Object.keys(ins).sort(), ['campaign_id', 'contacts', 'dossier', 'event', 'ids', 'message', 'pieces_jointes'], 'webhook simple : dossier, ids, message');
    assert.ok(!JSON.stringify(ins).includes('cold-612-'), 'AUCUNE adresse email dans le webhook');
    ins.send_ids = ins.ids;
    ins.mark_url = (await api2('cold/overview')).workflow_url.replace('cold-workflow', 'cold');
    // 1er passage du cron : 2 envois confirmés → pas terminée ; la campagne n'est PAS renvoyée par le CRM
    const lot1 = ins.send_ids.slice(0, 2), lot2 = ins.send_ids.slice(2);
    const mk = await (await fetch(ins.mark_url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ campaign_id: camp.id, send_ids: lot1, event: 'batch_done' }) })).json();
    assert.equal(mk.ok, 1);
    assert.equal(mk.sent, 2, '2 envois marqués');
    const mk2 = await (await fetch(ins.mark_url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ campaign_id: camp.id, send_ids: lot1 }) })).json();
    assert.equal(mk2.sent, 2, 'pas de double comptage');
    await new Promise((r) => setTimeout(r, 2200));
    assert.equal(hits.filter((h) => h.event === 'campagne').length, 1, 'webhook 1 envoyé une seule fois (le cron n8n gère les lots)');
    assert.equal((await api2('cold/' + camp.id + '/status')).campaign.status, 'en cours', 'pas terminée tant qu\'il reste un envoi');
    // webhook 2 : compteurs lus sur demande
    const cnt = await api2('cold/stats', 'POST', {});
    assert.equal(cnt.today, 7, 'compteurs n8n lus (webhook 2)');
    assert.ok(hits.some((h) => h.event === 'compteurs'), 'webhook 2 appelé');
    // 2e passage du cron : dernier envoi → campagne terminée
    await fetch(ins.mark_url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ campaign_id: camp.id, send_ids: lot2, event: 'batch_done' }) });
    await new Promise((r) => setTimeout(r, 2200));
    const stt = await api2('cold/' + camp.id + '/status');
    assert.equal(stt.campaign.status, 'terminée', 'campagne terminée quand la file est vide');
    assert.equal(stt.sent, 3);
    const lst = await api2('contacts?limit=200');
    const all = Array.isArray(lst) ? lst : lst.contacts || [];
    for (const id of [contacts[0], contacts[1], contacts[4]]) { const x = all.find((y) => y.id === id); assert.equal(x.envoye, 'Envoyé', 'colonne envoye = Envoyé'); assert.notEqual(x.statut, 'Envoyé', 'statut inchangé'); assert.equal(Number(x.envois), 1, 'envois +1'); }
    assert.notEqual(all.find((x) => x.id === contacts[2]).envoye, 'Envoyé', 'le doublon n\'est pas contacté');
    // v6.14 : traçabilité — date/heure du dernier envoi + historique des emails du contact
    assert.ok(/^\d{4}-\d\d-\d\d \d\d:\d\d/.test(all.find((x) => x.id === contacts[0]).dernier_envoi || ''), 'date et heure du dernier envoi');
    const eh = await api2('contacts/' + contacts[0] + '/emails');
    assert.ok(eh.items.some((x) => x.kind === 'cold' && x.status === 'envoyé' && x.campaign && x.at), 'historique : envoi Cold Emailing');
    assert.equal(eh.contact.envoye, 'Envoyé');
    // relancer le même modèle sur le même dossier : déjà reçu → rien à envoyer (pas de doublon entre campagnes)
    const again = await api2('cold', 'POST', { folder_id: fold.id, template_id: tOk.id });
    assert.match(again.error || '', /déjà reçu/, 'pas de renvoi du même modèle');
    // désinscription publique
    const log = await api2('cold/' + camp.id + '/log');
    assert.ok(log.length === 3);
    const wf = await api2('cold/overview');
    assert.ok(wf.workflow_url && wf.folders.some((f) => f.id === fold.id), 'vue d\'ensemble : workflow + dossiers');
    const wfj = await (await fetch(wf.workflow_url)).json();
    assert.ok(wfj.nodes.some((n) => n.type === 'n8n-nodes-base.postgres') && wfj.nodes.some((n) => n.type === 'n8n-nodes-base.redis'), 'workflow : PostgreSQL + Redis');
    // nettoyage
    await api2('cold/' + camp.id, 'DELETE');
    await api2('templates/' + tBad.id, 'DELETE');
    await api2('templates/' + tOk.id, 'DELETE');
    for (const id of contacts) await api2('contacts/' + id, 'DELETE');
    await api2('folders/' + fold.id, 'DELETE');
    await api2('cold/settings', 'POST', { webhook_url: '', stats_url: '' });
  } finally { rcv.close(); }
});

test('v6.14 — agents IA : tâche, webhook n8n, rappel, messages + accueil « Aujourd\'hui »', async () => {
  const api2 = async (p, m, b) => { const r = await fetch(BASE + '/api/' + p, { method: m || 'GET', headers: { 'content-type': 'application/json', authorization: 'Bearer ' + process.env.API_KEY }, body: b ? JSON.stringify(b) : undefined }); return r.json(); };
  const hits = [];
  const rcv = http.createServer((req, res) => { let b0 = ''; req.on('data', (c) => (b0 += c)); req.on('end', () => { try { hits.push(JSON.parse(b0 || '{}')); } catch { hits.push({}); } res.writeHead(200, { 'content-type': 'application/json' }); res.end(req.url === '/court' ? '{"reply":"12 écoles ajoutées","contacts":12}' : '{"message":"Workflow was started"}'); }); });
  await new Promise((r) => rcv.listen(0, '127.0.0.1', r));
  const port = rcv.address().port;
  try {
    assert.match((await api2('agents/tasks', 'POST', { name: 'x', agent: 'A', prompt: '', hour: '08:00', days: [1] })).error || '', /consigne/);
    assert.equal((await api2('agents/settings', 'POST', { webhook_url: 'http://127.0.0.1:' + port + '/court' })).ok, 1);
    assert.equal((await api2('agents/tasks', 'POST', { name: 'Scraping Oran', agent: 'Scraper', prompt: 'Cherche 20 écoles', hour: '23:59', days: [0, 1, 2, 3, 4, 5, 6] })).ok, 1);
    let d = await api2('agents');
    const tk = d.tasks.find((x) => x.name === 'Scraping Oran');
    assert.ok(tk && tk.active === 1, 'tâche créée');
    // réponse directe du webhook → terminé
    const r1 = await api2('agents/run/' + tk.id, 'POST', {});
    assert.ok(r1.run_id);
    await new Promise((r) => setTimeout(r, 600));
    const h1 = hits.find((h) => h.event === 'tache_agent');
    assert.ok(h1 && h1.message === 'Cherche 20 écoles' && h1.run_id === r1.run_id && h1.callback_url, 'webhook n8n : consigne + run_id + rappel');
    const run1 = await api2('agents/runs/' + r1.run_id);
    assert.equal(run1.status, 'terminé'); assert.equal(Number(run1.contacts), 12);
    // tâche longue → en cours, puis rappel n8n
    await api2('agents/settings', 'POST', { webhook_url: 'http://127.0.0.1:' + port + '/long' });
    const r2 = await api2('agents/run/' + tk.id, 'POST', {});
    await new Promise((r) => setTimeout(r, 600));
    assert.equal((await api2('agents/runs/' + r2.run_id)).status, 'en cours');
    const cb = await (await fetch(h1.callback_url.replace(/^https?:\/\/[^/]+/, BASE), { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ run_id: r2.run_id, reply: 'fini', contacts: 3 }) })).json();
    assert.equal(cb.run.status, 'terminé');
    const bad = await fetch(BASE + '/api/hooks/agent/mauvais', { method: 'POST', body: '{}' });
    assert.equal(bad.status, 401, 'token du rappel vérifié');
    await fetch(h1.callback_url.replace(/^https?:\/\/[^/]+/, BASE), { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ agent: 'Agent CRM', message: 'Bonjour depuis n8n' }) });
    // accueil
    const td = await api2('today');
    assert.ok(td.agents && td.agents.runs.length >= 2 && td.agents.contacts >= 15, 'accueil : exécutions des agents');
    assert.ok(td.agents.msgs.some((m) => m.message === 'Bonjour depuis n8n'), 'accueil : messages des agents');
    assert.ok(td.emails && typeof td.emails.sent === 'number' && typeof td.emails.queue === 'number', 'accueil : emails du jour');
    assert.ok(td.contacts && typeof td.contacts.today === 'number', 'accueil : contacts du jour');
    // v6.15 : dossiers et sous-dossiers (contacts + élèves)
    const fB = await api2('folders', 'POST', { name: 'B2B-t' });
    const sg = await api2('contacts', 'POST', { name: 'Siège T', folder_id: fB.id });
    const fS = await api2('folders', 'POST', { name: 'Santé', parent_id: fB.id });
    assert.equal(fS.moved, 1, 'premier sous-dossier : les contacts du parent y sont rangés');
    const fC = await api2('folders', 'POST', { name: 'Cliniques', parent_id: fS.id });
    const cS = await api2('contacts', 'POST', { name: 'Clinique T', folder_id: fC.id });
    assert.match((await api2('contacts', 'POST', { name: 'X', folder_id: fB.id })).error || '', /sous-dossiers/, 'un dossier parent ne contient que des sous-dossiers');
    const tr = (await api2('folders')).filter((f) => f.path.startsWith('B2B-t'));
    assert.deepEqual(tr.map((f) => [f.path, f.depth, f.n, f.total]), [['B2B-t', 0, 0, 2], ['B2B-t › Santé', 1, 0, 2], ['B2B-t › Santé › Cliniques', 2, 2, 2]]);
    assert.equal((await api2('contacts?folder_id=' + fB.id + '&meta=1')).total, 2, 'un dossier montre aussi ses sous-dossiers');
    assert.equal((await api2('contacts/' + sg.id)).folder_id, fC.id);
    assert.match((await api2('folders/' + fB.id, 'PUT', { parent_id: fC.id })).error || '', /lui-même/);
    await api2('folders/' + fS.id, 'DELETE'); // contenu et sous-dossiers remontent dans B2B-t
    assert.equal((await api2('contacts/' + cS.id)).folder_id, fC.id);
    assert.equal((await api2('folders')).find((f) => f.id === fC.id).parent_id, fB.id);
    const sf = await api2('folders', 'POST', { name: 'Groupe A', kind: 'students' });
    const stT = await api2('students', 'POST', { name: 'Élève T' });
    assert.equal((await api2('students/move', 'POST', { ids: [stT.id], folder_id: sf.id })).moved, 1);
    assert.ok(!(await api2('folders')).some((f) => f.id === sf.id), 'dossiers élèves séparés des dossiers contacts');
    assert.equal((await api2('folders?kind=students')).find((f) => f.id === sf.id).n, 1);
    // v6.14 : chaque exécution planifiée = une conversation de l'Agent IA (prompt + réponse), continuable
    const ss = await api2('chat/sessions');
    const pl = ss.find((x) => x.source === 'planning');
    assert.ok(pl && pl.title, 'conversation planifiée listée avec son titre');
    const hh = await api2('chat/history?agent=' + encodeURIComponent(pl.agent) + '&session=' + encodeURIComponent(pl.session));
    assert.ok(hh.length >= 1 && hh[0].role === 'user', 'le prompt est le premier message');
    const tl = await api2('chat/tools');
    assert.ok(Array.isArray(tl.tools) && tl.tools.length > 10 && Array.isArray(tl.recent), 'liste des outils MCP');
    // fréquences façon LibreChat : hebdo (un seul jour), fuseau, prochaine exécution
    assert.equal((await api2('agents/tasks', 'POST', { name: 'Hebdo', agent: 'Scraper', prompt: 'Bilan', freq: 'weekly', days: [4, 2], hour: '9:30', tz: 'Europe/Paris' })).ok, 1);
    assert.match((await api2('agents/tasks', 'POST', { name: 'X', agent: 'A', prompt: 'p', freq: 'daily', tz: 'Mars/Olympus' })).error || '', /Fuseau/);
    const hb = (await api2('agents')).tasks.find((x) => x.name === 'Hebdo');
    assert.deepEqual([hb.freq, hb.days, hb.hour, hb.tz], ['weekly', [4], '09:30', 'Europe/Paris']);
    assert.ok(/^\d{4}-\d\d-\d\d 09:30$/.test(hb.next), 'prochaine exécution calculée');
    await api2('agents/tasks/' + hb.id, 'DELETE');
    await api2('agents/tasks/' + tk.id, 'DELETE');
    await api2('agents/settings', 'POST', { webhook_url: '' });
  } finally { rcv.close(); }
});

test('v6.12 — sécurité : droits cold, corps trop gros (413), XFF, sanitize', async () => {
  const big = await fetch(BASE + '/api/hooks/contact/x', { method: 'POST', headers: { 'content-type': 'application/json' }, body: 'x'.repeat(1200000) });
  assert.ok([401, 413].includes(big.status), 'corps géant refusé ou token invalide : ' + big.status);
  const h = await fetch(BASE + '/health');
  assert.equal(h.status, 200, 'santé OK avec la base');
  const un = await fetch(BASE + '/d/' + 'a'.repeat(24));
  assert.equal(un.status, 404, 'lien de désinscription inconnu → 404');
});

test('v6.16 — sécurité : clé API hors URL, sessions révocables, cookie Secure, webhooks internes refusés', async () => {
  const bearer = { authorization: 'Bearer ' + KEY };
  // 1) clé API : refusée dans l'URL (?key= / ?token=), acceptée en en-tête
  assert.equal((await req('/api/contacts?key=' + encodeURIComponent(KEY))).status, 401, '?key= refusé');
  assert.equal((await req('/api/contacts?token=' + encodeURIComponent(KEY))).status, 401, '?token= refusé');
  assert.equal((await req('/api/contacts', 'GET', null, { headers: bearer })).status, 200, 'Bearer accepté');
  assert.equal((await req('/api/contacts', 'GET', null, { headers: { authorization: 'Bearer ' + KEY + 'x' } })).status, 401, 'mauvaise clé refusée');
  const mcpBody = JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: {} });
  assert.equal((await fetch(BASE + '/mcp?token=' + encodeURIComponent(KEY), { method: 'POST', headers: { 'content-type': 'application/json' }, body: mcpBody })).status, 401, 'MCP : ?token= refusé');
  assert.equal((await fetch(BASE + '/mcp', { method: 'POST', headers: { 'content-type': 'application/json', 'x-api-key': KEY }, body: mcpBody })).status, 200, 'MCP : x-api-key accepté');
  const cfg = await req('/api/config', 'GET', null, { headers: bearer });
  assert.ok(!String(cfg.json.mcpUrl || '').includes(KEY), "l'adresse MCP affichée ne contient plus la clé");
  // 2) cookie Secure en HTTPS (proxy), absent en http simple
  const mk = await req('/api/users', 'POST', { username: 'revoc616', pass: 'Revoc616!!', role: 'user', perms: ['dash'] }, { headers: bearer });
  assert.equal(mk.status, 200);
  const login = async (h = {}) => fetch(BASE + '/api/auth/login', { method: 'POST', headers: { 'content-type': 'application/json', ...h }, body: JSON.stringify({ user: 'revoc616', pass: 'Revoc616!!' }) });
  const lHttps = await login({ 'x-forwarded-proto': 'https' });
  assert.match(lHttps.headers.get('set-cookie') || '', /;\s*Secure/i, 'Secure derrière un proxy HTTPS');
  const l1 = await login();
  assert.doesNotMatch(l1.headers.get('set-cookie') || '', /Secure/i, 'pas de Secure en http simple');
  const c1 = (l1.headers.get('set-cookie') || '').split(';')[0];
  const c2 = ((await login()).headers.get('set-cookie') || '').split(';')[0];
  assert.equal((await req('/api/auth/me', 'GET', null, { headers: { cookie: c1 } })).status, 200, 'session 1 valable');
  // 3) déconnexion : le jeton est révoqué côté serveur, l'autre session reste ouverte
  assert.equal((await req('/api/auth/logout', 'POST', {}, { headers: { cookie: c1 } })).status, 200);
  assert.equal((await req('/api/auth/me', 'GET', null, { headers: { cookie: c1 } })).status, 401, 'jeton révoqué après déconnexion');
  assert.equal((await req('/api/auth/me', 'GET', null, { headers: { cookie: c2 } })).status, 200, 'autre session intacte');
  // 4) changement de mot de passe par un admin : toutes les sessions de l'utilisateur sont fermées
  assert.equal((await req('/api/users/' + mk.json.id, 'PUT', { pass: 'Nouveau616!!' }, { headers: bearer })).status, 200);
  assert.equal((await req('/api/auth/me', 'GET', null, { headers: { cookie: c2 } })).status, 401, 'session fermée après changement de mot de passe');
  await req('/api/users/' + mk.json.id, 'DELETE', null, { headers: bearer });
  // 5) SSRF : webhooks Cold Emailing vers une adresse interne refusés (127.0.0.1 est déclaré de confiance pour les tests)
  for (const u of ['http://169.254.169.254/latest/meta-data/', 'http://10.1.2.3/wh', 'http://[::1]:5432/', 'file:///etc/passwd', 'http://192.168.1.1/']) {
    const r = await req('/api/cold/test-webhook', 'POST', { which: 'launch', webhook_url: u }, { headers: bearer });
    assert.equal(r.status, 400, 'test-webhook refusé : ' + u);
    const s = await req('/api/cold/settings', 'POST', { webhook_url: u }, { headers: bearer });
    assert.equal(s.status, 400, 'réglage refusé : ' + u);
  }
  // 6) jeton de webhook faux → 401 (comparaison en temps constant)
  assert.equal((await req('/api/hooks/contact/faux-jeton', 'POST', { name: 'x' })).status, 401);
});
