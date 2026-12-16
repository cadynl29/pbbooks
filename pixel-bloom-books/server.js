'use strict';
/*
 * Pixel Bloom Books — self-hosted server (Pixel Bloom and Ulta Dharma, one sign-in).
 * Needs only Node.js 22.13 or newer: no other packages to install.
 *   - SQLite database file in DATA_DIR (default ./data), one daily backup copy kept for 30 days
 *   - Username + password logins (scrypt-hashed), roles checked on the server
 *   - Live sync: every change is pushed to everyone who has the books open
 *
 * Settings (environment variables):
 *   PORT              port to listen on (default 3000; hosting services set this for you)
 *   DATA_DIR          where the database and backups live (default ./data; use /data with a volume)
 *   CEO_NAME          CEO's full name           } used once, the first time the server starts,
 *   CEO_USERNAME      CEO's sign-in username    } to create the CEO account
 *   CEO_PASSWORD      CEO's first password      }
 *   CEO_RESET_PASSWORD=yes   resets the CEO's password to CEO_PASSWORD at start-up (remove afterwards)
 */
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { DatabaseSync } = require('node:sqlite');

const PORT = +process.env.PORT || 3000;
const DATA = path.resolve(process.env.DATA_DIR || path.join(__dirname, 'data'));
const PUB = path.join(__dirname, 'public');
const PB_BOOKS = ['txns', 'docs', 'projects', 'clients', 'staff', 'salaries', 'batches', 'accounts', 'recon', 'lists'];
const UD_BOOKS = ['artists', 'contracts', 'projects', 'funding', 'recoup', 'txns', 'docs', 'accounts', 'recon', 'staff', 'settings', 'lists'].map(c => 'ud.' + c);
const BOOKS = [...PB_BOOKS, ...UD_BOOKS];
const COMPANIES = ['pb', 'ud'];
const coOf = col => col.startsWith('ud.') ? 'ud' : 'pb';
const ROLES = ['ceo', 'officer', 'viewer'];
const WRITERS = new Set(['ceo', 'officer']);
const SESSION_DAYS = 14;
const MAX_BODY = 512 * 1024;

fs.mkdirSync(path.join(DATA, 'backups'), { recursive: true });
const db = new DatabaseSync(path.join(DATA, 'books.db'));
db.exec(`
  PRAGMA journal_mode = WAL;
  PRAGMA busy_timeout = 5000;
  CREATE TABLE IF NOT EXISTS docs (col TEXT NOT NULL, id TEXT NOT NULL, data TEXT NOT NULL, updated TEXT NOT NULL, PRIMARY KEY (col, id));
  CREATE TABLE IF NOT EXISTS users (id TEXT PRIMARY KEY, username TEXT NOT NULL UNIQUE COLLATE NOCASE, name TEXT NOT NULL,
    role TEXT NOT NULL, salt TEXT NOT NULL, hash TEXT NOT NULL, active INTEGER NOT NULL DEFAULT 1, must_change INTEGER NOT NULL DEFAULT 0,
    created TEXT NOT NULL, first TEXT, last TEXT);
  CREATE TABLE IF NOT EXISTS sessions (token TEXT PRIMARY KEY, user_id TEXT NOT NULL, expires INTEGER NOT NULL);
  CREATE TABLE IF NOT EXISTS meta (k TEXT PRIMARY KEY, v TEXT);
`);
/* which companies' books each person can open (NULL = both); added when Ulta Dharma joined */
if (!db.prepare('PRAGMA table_info(users)').all().some(c => c.name === 'cos')) db.exec('ALTER TABLE users ADD COLUMN cos TEXT');
const q = {
  colGet: db.prepare('SELECT id, data FROM docs WHERE col = ? ORDER BY id'),
  docGet: db.prepare('SELECT data FROM docs WHERE col = ? AND id = ?'),
  docPut: db.prepare('INSERT INTO docs (col, id, data, updated) VALUES (?, ?, ?, ?) ON CONFLICT (col, id) DO UPDATE SET data = excluded.data, updated = excluded.updated'),
  docDel: db.prepare('DELETE FROM docs WHERE col = ? AND id = ?'),
  docCount: db.prepare('SELECT COUNT(*) AS n FROM docs'),
  userById: db.prepare('SELECT * FROM users WHERE id = ?'),
  userByName: db.prepare('SELECT * FROM users WHERE username = ?'),
  users: db.prepare('SELECT * FROM users ORDER BY created'),
  userCount: db.prepare('SELECT COUNT(*) AS n FROM users'),
  sessGet: db.prepare('SELECT * FROM sessions WHERE token = ?'),
  sessPut: db.prepare('INSERT INTO sessions (token, user_id, expires) VALUES (?, ?, ?)'),
  sessDel: db.prepare('DELETE FROM sessions WHERE token = ?'),
  sessDelUser: db.prepare('DELETE FROM sessions WHERE user_id = ?'),
  sessDelUserExcept: db.prepare('DELETE FROM sessions WHERE user_id = ? AND token != ?'),
  sessPurge: db.prepare('DELETE FROM sessions WHERE expires < ?'),
  metaGet: db.prepare('SELECT v FROM meta WHERE k = ?'),
  metaPut: db.prepare('INSERT INTO meta (k, v) VALUES (?, ?) ON CONFLICT (k) DO UPDATE SET v = excluded.v'),
};
const nowIso = () => new Date().toISOString();
const newId = (n = 16) => crypto.randomBytes(n).toString('base64url');
const sha = s => crypto.createHash('sha256').update(s).digest('hex');
const hashPw = (pw, salt) => crypto.scryptSync(pw, salt, 64, { N: 16384, r: 8, p: 1 }).toString('hex');
const checkPw = (pw, u) => { const a = Buffer.from(hashPw(pw, u.salt), 'hex'), b = Buffer.from(u.hash, 'hex'); return a.length === b.length && crypto.timingSafeEqual(a, b); };
const pwProblem = pw => typeof pw !== 'string' || pw.length < 8 ? 'Use at least 8 characters.' : pw.length > 200 ? 'That password is too long.' : '';

/* ---------- first start: load the books and create the CEO ---------- */
if (!q.metaGet.get('seeded') && q.docCount.get().n === 0) {
  const seedFile = path.join(__dirname, 'seed.json');
  if (fs.existsSync(seedFile)) {
    const seed = JSON.parse(fs.readFileSync(seedFile, 'utf8')); let n = 0;
    db.exec('BEGIN');
    for (const [col, docs] of Object.entries(seed)) if (BOOKS.includes(col)) for (const [id, data] of Object.entries(docs)) { q.docPut.run(col, id, JSON.stringify(data), nowIso()); n++; }
    db.exec('COMMIT');
    console.log(`Loaded ${n} records from seed.json`);
  }
  q.metaPut.run('seeded', nowIso());
}
/* Ulta Dharma's books are loaded once, into their own collections; Pixel Bloom's records are not touched */
if (!q.metaGet.get('seeded_ud')) {
  const udFile = path.join(__dirname, 'ud-seed.json'), have = db.prepare("SELECT COUNT(*) AS n FROM docs WHERE col LIKE 'ud.%'").get().n;
  if (!have && fs.existsSync(udFile)) {
    const seed = JSON.parse(fs.readFileSync(udFile, 'utf8')); let n = 0;
    db.exec('BEGIN');
    for (const [col, docs] of Object.entries(seed)) if (UD_BOOKS.includes('ud.' + col)) for (const [id, data] of Object.entries(docs)) { q.docPut.run('ud.' + col, id, JSON.stringify(data), nowIso()); n++; }
    db.exec('COMMIT');
    console.log(`Loaded ${n} Ulta Dharma records from ud-seed.json`);
  }
  q.metaPut.run('seeded_ud', nowIso());
}
function ensureCeo() {
  const { CEO_NAME, CEO_USERNAME, CEO_PASSWORD, CEO_RESET_PASSWORD } = process.env;
  if (q.userCount.get().n === 0) {
    if (!CEO_USERNAME || !CEO_PASSWORD) { console.log('No accounts yet. Set CEO_NAME, CEO_USERNAME and CEO_PASSWORD, then restart.'); return; }
    if (pwProblem(CEO_PASSWORD)) { console.log('CEO_PASSWORD must be at least 8 characters.'); return; }
    const salt = newId();
    db.prepare('INSERT INTO users (id, username, name, role, salt, hash, active, must_change, created) VALUES (?, ?, ?, ?, ?, ?, 1, 0, ?)')
      .run(newId(9), CEO_USERNAME.trim(), (CEO_NAME || CEO_USERNAME).trim(), 'ceo', salt, hashPw(CEO_PASSWORD, salt), nowIso());
    console.log(`Created the CEO account "${CEO_USERNAME.trim()}".`);
  } else if (/^(yes|true|1)$/i.test(CEO_RESET_PASSWORD || '') && CEO_USERNAME && CEO_PASSWORD && !pwProblem(CEO_PASSWORD)) {
    const u = q.userByName.get(CEO_USERNAME.trim());
    if (u && u.role === 'ceo') { const salt = newId(); db.prepare('UPDATE users SET salt = ?, hash = ?, active = 1 WHERE id = ?').run(salt, hashPw(CEO_PASSWORD, salt), u.id); q.sessDelUser.run(u.id); console.log('CEO password reset. Remove CEO_RESET_PASSWORD now.'); }
  }
}
ensureCeo();

/* ---------- daily backups (kept 30 days) ---------- */
function backupFile() { return path.join(DATA, 'backups', `books-${new Date().toISOString().slice(0, 10)}.db`); }
function dailyBackup() {
  try {
    const f = backupFile();
    if (!fs.existsSync(f)) { db.exec(`VACUUM INTO '${f.replace(/'/g, "''")}'`); console.log('Backup saved:', path.basename(f)); }
    const old = fs.readdirSync(path.join(DATA, 'backups')).filter(x => /^books-\d{4}-\d{2}-\d{2}\.db$/.test(x)).sort().slice(0, -30);
    for (const x of old) fs.unlinkSync(path.join(DATA, 'backups', x));
    q.sessPurge.run(Date.now());
  } catch (e) { console.error('Backup failed:', e.message); }
}
dailyBackup(); setInterval(dailyBackup, 60 * 60 * 1000).unref();

/* ---------- helpers ---------- */
const SEG = /^[A-Za-z0-9_\-.~:@+]{1,200}$/;
function parsePath(p, wantDoc) {
  if (typeof p !== 'string' || p.length > 1000) return null;
  const s = p.split('/');
  if (s.length > 16 || s.some(x => !SEG.test(x) || x === '.' || x === '..')) return null;
  if (wantDoc ? s.length % 2 !== 0 : s.length % 2 !== 1) return null;
  const col = wantDoc ? s.slice(0, -1).join('/') : s.join('/'), id = wantDoc ? s[s.length - 1] : null;
  return { col, id, seg: s };
}
const hasCo = (user, co) => user.role === 'ceo' || !user.cos || user.cos.split(',').includes(co);
function parseCos(v) { if (!Array.isArray(v)) return null; const c = [...new Set(v.map(String))]; return c.length && c.every(x => COMPANIES.includes(x)) ? COMPANIES.filter(x => c.includes(x)).join(',') : null; }
function access(user, col) {
  const s = col.split('/');
  if (s.length === 1 && BOOKS.includes(s[0])) return hasCo(user, coOf(s[0])) ? { read: true, write: WRITERS.has(user.role) } : { read: false, write: false };
  if (s.length === 3 && s[0] === 'data' && s[1] === 'users' && s[2] === user.id) return { read: true, write: true, private: user.id };
  return { read: false, write: false };
}
function merge(base, patch) {
  const out = { ...base };
  for (const [k, v] of Object.entries(patch)) out[k] = v && typeof v === 'object' && !Array.isArray(v) && base[k] && typeof base[k] === 'object' && !Array.isArray(base[k]) ? merge(base[k], v) : v;
  return out;
}
const publicUser = (u, full) => ({ id: u.id, name: u.name, role: u.role, active: !!u.active, first: u.first, last: u.last, ...(full ? { username: u.username, cos: u.cos ? u.cos.split(',') : null } : {}) });
function cookies(req) { const o = {}; for (const part of (req.headers.cookie || '').split(';')) { const i = part.indexOf('='); if (i > 0) o[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim()); } return o; }
const isHttps = req => req.headers['x-forwarded-proto'] === 'https' || !!req.socket.encrypted;
function setCookie(req, res, val, maxAge) { res.setHeader('Set-Cookie', `pb_sid=${val}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${maxAge}${isHttps(req) ? '; Secure' : ''}`); }
const SEC_HEADERS = {
  'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'same-origin', 'X-Frame-Options': 'DENY',
  'Content-Security-Policy': "default-src 'self'; script-src 'self' 'unsafe-inline' https://cdnjs.cloudflare.com; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src https://fonts.gstatic.com; img-src 'self' data: blob:; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
};
function send(res, code, body, headers = {}) {
  const isJson = typeof body !== 'string' && !Buffer.isBuffer(body);
  res.writeHead(code, { ...SEC_HEADERS, 'Cache-Control': 'no-store', ...(isJson ? { 'Content-Type': 'application/json; charset=utf-8' } : {}), ...headers });
  res.end(isJson ? JSON.stringify(body) : body);
}
const fail = (res, code, error) => send(res, code, { error });
function readBody(req) {
  return new Promise((resolve, reject) => {
    let size = 0; const chunks = [];
    req.on('data', c => { size += c.length; if (size > MAX_BODY) { reject(Object.assign(new Error('Too large'), { code: 413 })); req.destroy(); } else chunks.push(c); });
    req.on('end', () => { try { resolve(chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {}); } catch (e) { reject(Object.assign(new Error('Bad JSON'), { code: 400 })); } });
    req.on('error', reject);
  });
}
function currentUser(req) {
  const tok = cookies(req).pb_sid; if (!tok) return null;
  const s = q.sessGet.get(sha(tok)); if (!s || s.expires < Date.now()) return null;
  const u = q.userById.get(s.user_id); if (!u || !u.active) return null;
  if (!u.last || Date.now() - Date.parse(u.last) > 5 * 60 * 1000) { const t = nowIso(); db.prepare('UPDATE users SET last = ? WHERE id = ?').run(t, u.id); u.last = t; }
  u._tok = sha(tok); return u;
}

/* ---------- live sync (server-sent events) ---------- */
const streams = new Set();
function broadcast(col, id, data, privateTo) {
  const msg = `data: ${JSON.stringify({ type: 'doc', col, id, data })}\n\n`;
  for (const c of streams) if (privateTo ? c.user.id === privateTo : hasCo(c.user, coOf(col))) c.res.write(msg);
}
function broadcastUsers() { for (const c of streams) c.res.write(`data: ${JSON.stringify({ type: 'users' })}\n\n`); }
function kick(userId) { for (const c of [...streams]) if (c.user.id === userId) { c.res.write(`data: ${JSON.stringify({ type: 'signout' })}\n\n`); c.res.end(); streams.delete(c); } }
setInterval(() => { for (const c of streams) c.res.write(': keep-alive\n\n'); }, 20000).unref();

/* ---------- login throttling ---------- */
const attempts = new Map();
function throttled(key) { const now = Date.now(), a = (attempts.get(key) || []).filter(t => now - t < 15 * 60 * 1000); attempts.set(key, a); return a.length >= 8; }
function noteFail(key) { const a = attempts.get(key) || []; a.push(Date.now()); attempts.set(key, a); }

/* ---------- routes ---------- */
async function api(req, res, url) {
  const p = url.pathname, m = req.method;
  if (m !== 'GET') {
    if (req.headers['x-requested-with'] !== 'pb') return fail(res, 403, 'Request refused.');
    const origin = req.headers.origin; let oh = null; try { oh = origin ? new URL(origin).host : null; } catch (e) { oh = '?'; } if (origin && oh !== req.headers.host) return fail(res, 403, 'Request refused.');
  }
  if (p === '/api/session' && m === 'GET') {
    const u = currentUser(req);
    if (u && !u.first) db.prepare('UPDATE users SET first = ? WHERE id = ?').run(nowIso(), u.id);
    return send(res, 200, { user: u ? { ...publicUser(u, true), mustChange: !!u.must_change } : null, setup: q.userCount.get().n === 0 });
  }
  if (p === '/api/login' && m === 'POST') {
    const b = await readBody(req), name = String(b.username || '').trim(), key = (req.headers['x-forwarded-for'] || req.socket.remoteAddress || '').split(',')[0].trim() + '|' + name.toLowerCase();
    if (throttled(key)) return fail(res, 429, 'Too many attempts. Wait 15 minutes and try again.');
    const u = name && q.userByName.get(name);
    if (!u || !checkPw(String(b.password || ''), u)) { noteFail(key); return fail(res, 401, 'Wrong username or password.'); }
    if (!u.active) return fail(res, 401, 'This account has been switched off. Speak to the CEO.');
    attempts.delete(key);
    const tok = newId(32); q.sessPut.run(sha(tok), u.id, Date.now() + SESSION_DAYS * 864e5);
    const t = nowIso(); db.prepare('UPDATE users SET last = ?, first = COALESCE(first, ?) WHERE id = ?').run(t, t, u.id);
    setCookie(req, res, tok, SESSION_DAYS * 86400);
    broadcastUsers();
    return send(res, 200, { ok: true });
  }
  if (p === '/api/logout' && m === 'POST') {
    const tok = cookies(req).pb_sid; if (tok) q.sessDel.run(sha(tok));
    setCookie(req, res, '', 0); return send(res, 200, { ok: true });
  }

  const user = currentUser(req);
  if (!user) return fail(res, 401, 'Please sign in.');

  if (p === '/api/password' && m === 'POST') {
    const b = await readBody(req);
    if (!checkPw(String(b.current || ''), user)) return fail(res, 400, 'Your current password is wrong.');
    const pr = pwProblem(b.next); if (pr) return fail(res, 400, pr);
    const salt = newId(); db.prepare('UPDATE users SET salt = ?, hash = ?, must_change = 0 WHERE id = ?').run(salt, hashPw(b.next, salt), user.id);
    q.sessDelUserExcept.run(user.id, user._tok);
    return send(res, 200, { ok: true });
  }
  if (p === '/api/users' && m === 'GET') return send(res, 200, { users: q.users.all().map(u => publicUser(u, user.role === 'ceo')) });
  if (p === '/api/users' && m === 'POST') {
    if (user.role !== 'ceo') return fail(res, 403, 'Only the CEO can add people.');
    const b = await readBody(req), name = String(b.name || '').trim(), username = String(b.username || '').trim(), role = String(b.role || '');
    if (!name || name.length > 100) return fail(res, 400, 'Enter their full name.');
    if (!/^[A-Za-z0-9._-]{3,40}$/.test(username)) return fail(res, 400, 'Usernames use 3–40 letters, numbers, dots, dashes or underscores.');
    if (!['officer', 'viewer'].includes(role)) return fail(res, 400, 'Choose their access.');
    const pr = pwProblem(b.password); if (pr) return fail(res, 400, 'Temporary password: ' + pr.toLowerCase());
    if (q.userByName.get(username)) return fail(res, 400, 'That username is already taken.');
    const cos = b.cos === undefined ? COMPANIES.join(',') : parseCos(b.cos); if (!cos) return fail(res, 400, 'Tick at least one company.');
    const salt = newId(), id = newId(9);
    db.prepare('INSERT INTO users (id, username, name, role, salt, hash, active, must_change, created, cos) VALUES (?, ?, ?, ?, ?, ?, 1, 1, ?, ?)').run(id, username, name, role, salt, hashPw(b.password, salt), nowIso(), cos);
    broadcastUsers(); return send(res, 200, { ok: true, id });
  }
  const um = p.match(/^\/api\/users\/([A-Za-z0-9_-]{1,40})$/);
  if (um && m === 'PATCH') {
    if (user.role !== 'ceo') return fail(res, 403, 'Only the CEO can change access.');
    const t = q.userById.get(um[1]); if (!t) return fail(res, 404, 'Person not found.');
    const b = await readBody(req);
    if (t.id === user.id && (b.role !== undefined || b.active !== undefined)) return fail(res, 400, 'You can’t change your own access.');
    if (b.role !== undefined) { if (!ROLES.includes(b.role) || b.role === 'ceo') return fail(res, 400, 'Choose accounts officer or view only.'); db.prepare('UPDATE users SET role = ? WHERE id = ?').run(b.role, t.id); }
    if (b.cos !== undefined) {
      if (t.role === 'ceo') return fail(res, 400, 'The CEO always sees both companies.');
      const cos = parseCos(b.cos); if (!cos) return fail(res, 400, 'Tick at least one company.');
      db.prepare('UPDATE users SET cos = ? WHERE id = ?').run(cos, t.id);
      for (const c of streams) if (c.user.id === t.id) c.user = q.userById.get(t.id);
    }
    if (b.name !== undefined) { const n = String(b.name).trim(); if (!n || n.length > 100) return fail(res, 400, 'Enter their full name.'); db.prepare('UPDATE users SET name = ? WHERE id = ?').run(n, t.id); }
    if (b.password !== undefined) { const pr = pwProblem(b.password); if (pr) return fail(res, 400, 'Temporary password: ' + pr.toLowerCase()); const salt = newId(); db.prepare('UPDATE users SET salt = ?, hash = ?, must_change = 1 WHERE id = ?').run(salt, hashPw(b.password, salt), t.id); q.sessDelUser.run(t.id); kick(t.id); }
    if (b.active !== undefined) { db.prepare('UPDATE users SET active = ? WHERE id = ?').run(b.active ? 1 : 0, t.id); if (!b.active) { q.sessDelUser.run(t.id); kick(t.id); } }
    broadcastUsers(); return send(res, 200, { ok: true });
  }
  if (p === '/api/backup' && m === 'GET') {
    if (user.role !== 'ceo') return fail(res, 403, 'Only the CEO can download backups.');
    const tmp = path.join(DATA, `download-${newId(6)}.db`);
    db.exec(`VACUUM INTO '${tmp.replace(/'/g, "''")}'`);
    const buf = fs.readFileSync(tmp); fs.unlinkSync(tmp);
    return send(res, 200, buf, { 'Content-Type': 'application/octet-stream', 'Content-Disposition': `attachment; filename="pixel-bloom-books-${new Date().toISOString().slice(0, 10)}.db"` });
  }
  if (p === '/api/template' && m === 'GET') {
    /* the company's original Excel workbook, used by Download Excel as the template it fills in */
    const co = url.searchParams.get('co'); if (!COMPANIES.includes(co)) return fail(res, 400, 'Unknown company.');
    if (!hasCo(user, co)) return fail(res, 403, 'Not allowed.');
    const f = path.join(__dirname, 'templates', co + '.xlsx'); if (!fs.existsSync(f)) return fail(res, 404, 'No workbook template.');
    return send(res, 200, fs.readFileSync(f), { 'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
  }
  if (p === '/api/events' && m === 'GET') {
    res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store', Connection: 'keep-alive', 'X-Accel-Buffering': 'no' });
    res.write(': connected\n\n');
    const c = { res, user }; streams.add(c); req.on('close', () => streams.delete(c));
    return;
  }
  if (p === '/api/col' && m === 'GET') {
    const pp = parsePath(url.searchParams.get('path'), false); if (!pp) return fail(res, 400, 'Bad path.');
    if (!access(user, pp.col).read) return fail(res, 403, 'Not allowed.');
    return send(res, 200, { docs: q.colGet.all(pp.col).map(r => ({ id: r.id, data: JSON.parse(r.data) })) });
  }
  if (p === '/api/doc') {
    const pp = parsePath(url.searchParams.get('path'), true); if (!pp) return fail(res, 400, 'Bad path.');
    const ac = access(user, pp.col);
    if (m === 'GET') { if (!ac.read) return fail(res, 403, 'Not allowed.'); const r = q.docGet.get(pp.col, pp.id); return send(res, 200, r ? { exists: true, data: JSON.parse(r.data) } : { exists: false }); }
    if (!ac.write) return fail(res, 403, user.role === 'viewer' ? 'You have view-only access.' : 'Not allowed.');
    if (m === 'PUT' || m === 'PATCH') {
      const b = await readBody(req); if (!b.data || typeof b.data !== 'object' || Array.isArray(b.data)) return fail(res, 400, 'Bad data.');
      let data = b.data;
      if (m === 'PATCH') { const r = q.docGet.get(pp.col, pp.id); if (!r) return fail(res, 404, 'Record not found.'); data = merge(JSON.parse(r.data), b.data); }
      const json = JSON.stringify(data); if (json.length > 256 * 1024) return fail(res, 413, 'Record too large.');
      q.docPut.run(pp.col, pp.id, json, nowIso()); broadcast(pp.col, pp.id, data, ac.private);
      return send(res, 200, { ok: true, data });
    }
    if (m === 'DELETE') { q.docDel.run(pp.col, pp.id); broadcast(pp.col, pp.id, null, ac.private); return send(res, 200, { ok: true }); }
  }
  return fail(res, 404, 'Not found.');
}

const STATIC = {
  '/': ['index.html', 'text/html; charset=utf-8'], '/index.html': ['index.html', 'text/html; charset=utf-8'],
  '/ud': ['ud.html', 'text/html; charset=utf-8'], '/ud.html': ['ud.html', 'text/html; charset=utf-8'],
  '/pb-client.js': ['pb-client.js', 'text/javascript; charset=utf-8'],
  '/jszip.min.js': ['jszip.min.js', 'text/javascript; charset=utf-8', 1],
  '/ud-logo.webp': ['ud-logo.webp', 'image/webp', 1], '/ud-emblem.webp': ['ud-emblem.webp', 'image/webp', 1], '/ud-fav.png': ['ud-fav.png', 'image/png', 1] };
const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, 'http://localhost');
    if (url.pathname === '/healthz') return send(res, 200, 'ok', { 'Content-Type': 'text/plain' });
    if (url.pathname.startsWith('/api/')) return await api(req, res, url);
    const s = STATIC[url.pathname];
    if (s && req.method === 'GET') return send(res, 200, fs.readFileSync(path.join(PUB, s[0])), { 'Content-Type': s[1], ...(s[2] ? { 'Cache-Control': 'public, max-age=86400' } : {}) });
    return fail(res, 404, 'Not found.');
  } catch (e) {
    if (e && (e.code === 413 || e.code === 400)) return fail(res, e.code, e.code === 413 ? 'Too large.' : 'Bad request.');
    console.error(e); if (!res.headersSent) fail(res, 500, 'Something went wrong on the server.');
  }
});
server.listen(PORT, '0.0.0.0', () => console.log(`Pixel Bloom Books is running on port ${PORT} (data in ${DATA})`));
const stop = () => { server.close(); try { db.close(); } catch (e) {} process.exit(0); };
process.on('SIGTERM', stop); process.on('SIGINT', stop);
