'use strict';
// Kwordle — a small, self-contained daily word game server.
// No external dependencies: Node.js 18+ standard library only.

const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const PORT = Number(process.env.PORT) || 3000;
const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, 'data');
const DB_FILE = path.join(DATA_DIR, 'db.json');
const PUBLIC_DIR = path.join(__dirname, 'public');
// Puzzle days roll over at midnight in this time zone (IANA name).
const PUZZLE_TZ = process.env.PUZZLE_TZ || 'UTC';
// Used to build invite links. Set to your public address, e.g. https://kwordle.example.com
const BASE_URL = (process.env.BASE_URL || `http://localhost:${PORT}`).replace(/\/+$/, '');
const SECURE_COOKIE = BASE_URL.startsWith('https://');
const SESSION_DAYS = 60;
const EPOCH = Date.UTC(2026, 0, 1); // Puzzle #1 = 2026-01-01

// ---------- words ----------
const readWords = (f) =>
  fs.readFileSync(path.join(__dirname, 'words', f), 'utf8').split(/\r?\n/).map((w) => w.trim().toLowerCase()).filter((w) => /^[a-z]{5}$/.test(w));
const ANSWERS = readWords('answers.txt');
const VALID = new Set([...readWords('valid.txt'), ...ANSWERS]);

// ---------- storage ----------
function emptyDb() {
  return {
    secret: crypto.randomBytes(32).toString('hex'),
    users: {},      // id -> { id, moniker, hint, answerHash, salt, role, createdAt, invitedBy }
    sessions: {},   // sha256(token) -> { userId, expires }
    invites: {},    // token -> { token, role, createdBy, createdAt, usedBy, usedAt, requestId, revoked }
    requests: {},   // id -> { id, userId, note, status, createdAt, decidedAt, inviteToken }
    games: {},      // `${userId}:${day}` -> { userId, day, guesses: [], results: [], status }
  };
}
fs.mkdirSync(DATA_DIR, { recursive: true });
let db = fs.existsSync(DB_FILE) ? JSON.parse(fs.readFileSync(DB_FILE, 'utf8')) : emptyDb();
function save() {
  const tmp = DB_FILE + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(db));
  fs.renameSync(tmp, DB_FILE);
}
save();

// ---------- helpers ----------
const id = (bytes = 12) => crypto.randomBytes(bytes).toString('base64url');
const sha = (s) => crypto.createHash('sha256').update(s).digest('hex');
const normHint = (s) => String(s || '').trim().toLowerCase();
const normAnswer = (s) => String(s || '').trim().toLowerCase().replace(/\s+/g, ' ');
const hashAnswer = (answer, salt) => crypto.scryptSync(normAnswer(answer), salt, 64).toString('hex');
const now = () => Date.now();

function todayKey() {
  // YYYY-MM-DD in PUZZLE_TZ
  return new Intl.DateTimeFormat('en-CA', { timeZone: PUZZLE_TZ, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
}
function dayNumber(day) {
  return Math.round((Date.parse(day + 'T00:00:00Z') - EPOCH) / 86400000) + 1;
}
function prevDay(day) {
  return new Date(Date.parse(day + 'T00:00:00Z') - 86400000).toISOString().slice(0, 10);
}
// Deterministic but secret order of answers: a shuffle seeded by the server secret.
let ORDER = null;
function answerFor(day) {
  if (!ORDER) {
    ORDER = ANSWERS.map((w) => [sha(db.secret + ':' + w), w]).sort((a, b) => (a[0] < b[0] ? -1 : 1)).map((x) => x[1]);
  }
  const n = dayNumber(day);
  return ORDER[(((n - 1) % ORDER.length) + ORDER.length) % ORDER.length];
}

// Standard scoring with correct handling of repeated letters.
function score(guess, answer) {
  const res = Array(5).fill('absent');
  const left = {};
  for (let i = 0; i < 5; i++) {
    if (guess[i] === answer[i]) res[i] = 'correct';
    else left[answer[i]] = (left[answer[i]] || 0) + 1;
  }
  for (let i = 0; i < 5; i++) {
    if (res[i] !== 'correct' && left[guess[i]] > 0) {
      res[i] = 'present';
      left[guess[i]]--;
    }
  }
  return res;
}

// ---------- login throttling ----------
const attempts = new Map(); // key -> { count, until }
function throttled(key) {
  const a = attempts.get(key);
  return a && a.count >= 8 && a.until > now();
}
function fail(key) {
  const a = attempts.get(key);
  if (!a || a.until < now()) attempts.set(key, { count: 1, until: now() + 15 * 60000 });
  else a.count++;
}

// ---------- http plumbing ----------
function send(res, status, body, headers = {}) {
  const data = typeof body === 'string' || Buffer.isBuffer(body) ? body : JSON.stringify(body);
  res.writeHead(status, {
    'Content-Type': typeof body === 'object' && !Buffer.isBuffer(body) ? 'application/json; charset=utf-8' : 'text/plain; charset=utf-8',
    'X-Content-Type-Options': 'nosniff',
    'Cache-Control': 'no-store',
    ...headers,
  });
  res.end(data);
}
const err = (res, status, message) => send(res, status, { error: message });

function readBody(req) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (c) => {
      size += c.length;
      if (size > 16 * 1024) { reject(new Error('too large')); req.destroy(); }
      else chunks.push(c);
    });
    req.on('end', () => {
      try { resolve(chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {}); }
      catch { reject(new Error('bad json')); }
    });
    req.on('error', reject);
  });
}

function parseCookies(req) {
  const out = {};
  (req.headers.cookie || '').split(';').forEach((p) => {
    const i = p.indexOf('=');
    if (i > 0) out[p.slice(0, i).trim()] = decodeURIComponent(p.slice(i + 1).trim());
  });
  return out;
}
function currentUser(req) {
  const tok = parseCookies(req).kw_session;
  if (!tok) return null;
  const s = db.sessions[sha(tok)];
  if (!s || s.expires < now()) return null;
  return db.users[s.userId] || null;
}
function startSession(res, userId) {
  const tok = id(32);
  db.sessions[sha(tok)] = { userId, expires: now() + SESSION_DAYS * 86400000 };
  // tidy expired sessions
  for (const [k, s] of Object.entries(db.sessions)) if (s.expires < now()) delete db.sessions[k];
  return `kw_session=${tok}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${SESSION_DAYS * 86400}${SECURE_COOKIE ? '; Secure' : ''}`;
}
const publicUser = (u) => u && { id: u.id, moniker: u.moniker, role: u.role, hint: u.hint, createdAt: u.createdAt };
const inviteUrl = (token) => `${BASE_URL}/join/${token}`;

function inviteStatus(inv) {
  if (!inv) return 'missing';
  if (inv.revoked) return 'revoked';
  if (inv.usedBy) return 'used';
  return 'open';
}

// ---------- stats ----------
function statsFor(userId) {
  const games = Object.values(db.games).filter((g) => g.userId === userId && g.status !== 'playing');
  const today = todayKey();
  const won = games.filter((g) => g.status === 'won');
  const byDay = new Map(games.map((g) => [g.day, g.status]));
  const dist = [0, 0, 0, 0, 0, 0];
  won.forEach((g) => dist[g.guesses.length - 1]++);
  // current streak: consecutive wins ending today (or yesterday if today not finished yet)
  let cur = 0;
  let d = byDay.has(today) ? today : prevDay(today);
  while (byDay.get(d) === 'won') { cur++; d = prevDay(d); }
  // max streak
  let max = 0, run = 0, last = null;
  [...games].sort((a, b) => (a.day < b.day ? -1 : 1)).forEach((g) => {
    if (g.status === 'won' && last && prevDay(g.day) === last) run++;
    else run = g.status === 'won' ? 1 : 0;
    if (g.status !== 'won') run = 0;
    max = Math.max(max, run);
    last = g.day;
  });
  return {
    played: games.length,
    wins: won.length,
    winPct: games.length ? Math.round((won.length / games.length) * 100) : 0,
    currentStreak: cur,
    maxStreak: max,
    avgGuesses: won.length ? +(won.reduce((s, g) => s + g.guesses.length, 0) / won.length).toFixed(2) : null,
    distribution: dist,
  };
}

function gameView(g, day) {
  const done = g && g.status !== 'playing';
  return {
    day,
    number: dayNumber(day),
    guesses: g ? g.guesses : [],
    results: g ? g.results : [],
    status: g ? g.status : 'playing',
    answer: done ? answerFor(day).toUpperCase() : undefined,
  };
}

// ---------- routes ----------
const routes = [];
const route = (method, pattern, handler, opts = {}) => routes.push({ method, pattern, handler, ...opts });

route('GET', '/api/me', (req, res, { user }) => send(res, 200, { user: publicUser(user), baseUrl: BASE_URL }));

route('GET', /^\/api\/invite\/([\w-]+)$/, (req, res, { params }) => {
  const inv = db.invites[params[0]];
  const status = inviteStatus(inv);
  send(res, 200, { status, role: status === 'open' ? inv.role : undefined });
});

route('POST', '/api/join', async (req, res, { body, ip }) => {
  if (throttled('join:' + ip)) return err(res, 429, 'Too many attempts. Try again in 15 minutes.');
  const inv = db.invites[String(body.token || '')];
  if (inviteStatus(inv) !== 'open') { fail('join:' + ip); return err(res, 400, 'This invite link is not valid or has already been used.'); }
  const moniker = String(body.moniker || '').trim();
  const hint = normHint(body.hint);
  const answer = normAnswer(body.answer);
  if (!/^[A-Za-z0-9_]{2,20}$/.test(moniker)) return err(res, 400, 'Moniker must be 2–20 characters: letters, numbers or underscore.');
  if (!/^[a-z0-9'-]{2,30}$/i.test(hint)) return err(res, 400, 'Your hint must be a single word (2–30 letters or numbers, no spaces).');
  if (answer.length < 2 || answer.length > 60) return err(res, 400, 'Your answer must be 2–60 characters.');
  if (answer === hint) return err(res, 400, 'Your answer cannot be the same as your hint.');
  const users = Object.values(db.users);
  if (users.some((u) => u.moniker.toLowerCase() === moniker.toLowerCase())) return err(res, 409, 'That moniker is taken. Please choose another.');
  if (users.some((u) => u.hint === hint)) return err(res, 409, 'That hint is already used by someone else. Please choose another word.');
  const salt = id(16);
  const user = { id: id(9), moniker, hint, salt, answerHash: hashAnswer(answer, salt), role: inv.role === 'admin' ? 'admin' : 'member', createdAt: now(), invitedBy: inv.createdBy || null };
  db.users[user.id] = user;
  inv.usedBy = user.id;
  inv.usedAt = now();
  const cookie = startSession(res, user.id);
  save();
  send(res, 200, { user: publicUser(user) }, { 'Set-Cookie': cookie });
});

route('POST', '/api/login', async (req, res, { body, ip }) => {
  const hint = normHint(body.hint);
  if (throttled('login:' + ip) || throttled('hint:' + hint)) return err(res, 429, 'Too many attempts. Try again in 15 minutes.');
  const user = Object.values(db.users).find((u) => u.hint === hint);
  const ok = user && crypto.timingSafeEqual(Buffer.from(hashAnswer(body.answer, user.salt), 'hex'), Buffer.from(user.answerHash, 'hex'));
  if (!ok) {
    fail('login:' + ip); fail('hint:' + hint);
    return err(res, 401, 'That hint and answer do not match an account.');
  }
  const cookie = startSession(res, user.id);
  save();
  send(res, 200, { user: publicUser(user) }, { 'Set-Cookie': cookie });
});

route('POST', '/api/logout', (req, res) => {
  const tok = parseCookies(req).kw_session;
  if (tok) { delete db.sessions[sha(tok)]; save(); }
  send(res, 200, { ok: true }, { 'Set-Cookie': `kw_session=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0` });
});

// --- game ---
route('GET', '/api/game', (req, res, { user }) => {
  const day = todayKey();
  send(res, 200, { game: gameView(db.games[`${user.id}:${day}`], day), stats: statsFor(user.id) });
}, { auth: true });

route('POST', '/api/guess', (req, res, { user, body }) => {
  const day = todayKey();
  const key = `${user.id}:${day}`;
  const g = db.games[key] || { userId: user.id, day, guesses: [], results: [], status: 'playing' };
  if (g.status !== 'playing') return err(res, 400, 'You have already finished today’s puzzle.');
  const guess = String(body.guess || '').toLowerCase();
  if (!/^[a-z]{5}$/.test(guess)) return send(res, 200, { invalid: true, message: 'Not enough letters' });
  if (!VALID.has(guess)) return send(res, 200, { invalid: true, message: 'Not in word list' });
  const answer = answerFor(day);
  const result = score(guess, answer);
  g.guesses.push(guess.toUpperCase());
  g.results.push(result);
  if (guess === answer) g.status = 'won';
  else if (g.guesses.length >= 6) g.status = 'lost';
  db.games[key] = g;
  save();
  send(res, 200, { result, game: gameView(g, day), stats: statsFor(user.id) });
}, { auth: true });

route('GET', '/api/leaderboard', (req, res) => {
  const day = todayKey();
  const rows = Object.values(db.users).map((u) => {
    const s = statsFor(u.id);
    const g = db.games[`${u.id}:${day}`];
    return {
      moniker: u.moniker,
      ...s,
      today: g ? { status: g.status, tries: g.guesses.length } : null,
    };
  });
  rows.sort((a, b) => b.wins - a.wins || (a.avgGuesses ?? 99) - (b.avgGuesses ?? 99) || b.maxStreak - a.maxStreak || a.moniker.localeCompare(b.moniker));
  send(res, 200, { day, number: dayNumber(day), rows });
}, { auth: true });

// --- invite requests (any member) ---
route('GET', '/api/requests/mine', (req, res, { user }) => {
  const list = Object.values(db.requests).filter((r) => r.userId === user.id).sort((a, b) => b.createdAt - a.createdAt).map((r) => {
    const inv = r.inviteToken && db.invites[r.inviteToken];
    return { id: r.id, note: r.note, status: r.status, createdAt: r.createdAt, link: r.inviteToken ? inviteUrl(r.inviteToken) : null, linkStatus: inv ? inviteStatus(inv) : null };
  });
  send(res, 200, { requests: list });
}, { auth: true });

route('POST', '/api/requests', (req, res, { user, body }) => {
  const note = String(body.note || '').trim().slice(0, 140);
  const pending = Object.values(db.requests).filter((r) => r.userId === user.id && r.status === 'pending').length;
  if (pending >= 5) return err(res, 400, 'You already have 5 pending requests. Please wait for the admin.');
  const r = { id: id(9), userId: user.id, note, status: 'pending', createdAt: now() };
  db.requests[r.id] = r;
  save();
  send(res, 200, { ok: true });
}, { auth: true });

// --- admin ---
route('GET', '/api/admin/overview', (req, res) => {
  const name = (uid) => (db.users[uid] ? db.users[uid].moniker : '(removed)');
  const members = Object.values(db.users).sort((a, b) => a.createdAt - b.createdAt).map((u) => ({ ...publicUser(u), invitedBy: u.invitedBy ? name(u.invitedBy) : null, hint: undefined }));
  const requests = Object.values(db.requests).sort((a, b) => b.createdAt - a.createdAt).map((r) => ({
    id: r.id, by: name(r.userId), note: r.note, status: r.status, createdAt: r.createdAt,
    link: r.inviteToken ? inviteUrl(r.inviteToken) : null, linkStatus: r.inviteToken ? inviteStatus(db.invites[r.inviteToken]) : null,
  }));
  const invites = Object.values(db.invites).filter((i) => i.role !== 'admin').sort((a, b) => b.createdAt - a.createdAt).map((i) => ({
    token: i.token, link: inviteUrl(i.token), status: inviteStatus(i), createdAt: i.createdAt,
    forRequestBy: i.requestId && db.requests[i.requestId] ? name(db.requests[i.requestId].userId) : null,
    usedBy: i.usedBy ? name(i.usedBy) : null,
  }));
  send(res, 200, { members, requests, invites });
}, { admin: true });

function newInvite(createdBy, requestId) {
  const inv = { token: id(18), role: 'member', createdBy, createdAt: now(), usedBy: null, usedAt: null, requestId: requestId || null, revoked: false };
  db.invites[inv.token] = inv;
  return inv;
}

route('POST', '/api/admin/invites', (req, res, { user }) => {
  const inv = newInvite(user.id);
  save();
  send(res, 200, { link: inviteUrl(inv.token) });
}, { admin: true });

route('POST', /^\/api\/admin\/invites\/([\w-]+)\/revoke$/, (req, res, { params }) => {
  const inv = db.invites[params[0]];
  if (inviteStatus(inv) !== 'open') return err(res, 400, 'Only unused links can be revoked.');
  inv.revoked = true;
  save();
  send(res, 200, { ok: true });
}, { admin: true });

route('POST', /^\/api\/admin\/requests\/([\w-]+)\/(approve|decline)$/, (req, res, { user, params }) => {
  const r = db.requests[params[0]];
  if (!r || r.status !== 'pending') return err(res, 400, 'That request is no longer pending.');
  r.decidedAt = now();
  if (params[1] === 'approve') {
    const inv = newInvite(user.id, r.id);
    r.status = 'approved';
    r.inviteToken = inv.token;
  } else r.status = 'declined';
  save();
  send(res, 200, { ok: true });
}, { admin: true });

route('POST', /^\/api\/admin\/members\/([\w-]+)\/remove$/, (req, res, { user, params }) => {
  const target = db.users[params[0]];
  if (!target) return err(res, 404, 'No such member.');
  if (target.role === 'admin') return err(res, 400, 'The admin account cannot be removed.');
  delete db.users[target.id];
  for (const [k, s] of Object.entries(db.sessions)) if (s.userId === target.id) delete db.sessions[k];
  for (const [k, g] of Object.entries(db.games)) if (g.userId === target.id) delete db.games[k];
  for (const r of Object.values(db.requests)) if (r.userId === target.id && r.status === 'pending') r.status = 'declined';
  save();
  send(res, 200, { ok: true });
}, { admin: true });

// ---------- static files ----------
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon', '.webmanifest': 'application/manifest+json' };
function serveStatic(req, res, pathname) {
  let file = path.normalize(path.join(PUBLIC_DIR, decodeURIComponent(pathname)));
  if (!file.startsWith(PUBLIC_DIR)) return err(res, 403, 'Forbidden');
  if (!fs.existsSync(file) || fs.statSync(file).isDirectory()) file = path.join(PUBLIC_DIR, 'index.html'); // client-side routes
  const ext = path.extname(file);
  res.writeHead(200, {
    'Content-Type': MIME[ext] || 'application/octet-stream',
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'no-referrer', // keeps invite tokens out of Referer headers
    'Content-Security-Policy': "default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:",
    'Cache-Control': ext === '.html' ? 'no-cache' : 'public, max-age=300',
  });
  fs.createReadStream(file).pipe(res);
}

// ---------- server ----------
const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, 'http://x');
    const pathname = url.pathname;
    if (!pathname.startsWith('/api/')) {
      if (req.method !== 'GET' && req.method !== 'HEAD') return err(res, 405, 'Method not allowed');
      return serveStatic(req, res, pathname);
    }
    const r = routes.find((rt) => rt.method === req.method && (typeof rt.pattern === 'string' ? rt.pattern === pathname : rt.pattern.test(pathname)));
    if (!r) return err(res, 404, 'Not found');
    let body = {};
    if (req.method === 'POST') {
      // Requiring JSON blocks cross-site form posts (CSRF) without extra tokens.
      if (!(req.headers['content-type'] || '').startsWith('application/json')) return err(res, 415, 'Expected JSON');
      try { body = await readBody(req); } catch { return err(res, 400, 'Bad request body'); }
    }
    const user = currentUser(req);
    if ((r.auth || r.admin) && !user) return err(res, 401, 'Please log in.');
    if (r.admin && user.role !== 'admin') return err(res, 403, 'Admins only.');
    const params = typeof r.pattern === 'string' ? [] : pathname.match(r.pattern).slice(1);
    const ip = (process.env.TRUST_PROXY ? (req.headers['x-forwarded-for'] || '').split(',')[0].trim() : '') || req.socket.remoteAddress;
    await r.handler(req, res, { user, body, params, ip });
  } catch (e) {
    console.error(e);
    if (!res.headersSent) err(res, 500, 'Server error');
  }
});

// First run: create a one-time admin setup link.
if (!Object.values(db.users).some((u) => u.role === 'admin')) {
  let inv = Object.values(db.invites).find((i) => i.role === 'admin' && inviteStatus(i) === 'open');
  if (!inv) {
    inv = { token: id(18), role: 'admin', createdBy: null, createdAt: now(), usedBy: null, usedAt: null, revoked: false };
    db.invites[inv.token] = inv;
    save();
  }
  console.log('\n  No admin account yet. Open this one-time link to create yours:\n\n    ' + inviteUrl(inv.token) + '\n');
}

server.listen(PORT, () => console.log(`Kwordle running on port ${PORT} (puzzle time zone: ${PUZZLE_TZ})`));
