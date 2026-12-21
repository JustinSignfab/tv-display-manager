// Admin password. The TVs never need it: they only use the /ws player connection,
// the page files and /uploads. Only the admin API and the admin live connection are locked.
//
// - The password is stored as a salted scrypt hash in db.json (settings.adminAuth), never as text.
// - Signing in sets a cookie that lasts 30 days. Changing or removing the password logs
//   everyone out (the cookie signing secret is replaced).
// - The PC running the server (localhost) never asks for the password. That is the way back
//   in if the password is forgotten: open http://localhost:8090/admin/ on that PC.
const crypto = require('crypto');
const store = require('./store');

const COOKIE = 'tvdm_admin';
const SESSION_DAYS = 30;
const MIN_LENGTH = 6;
const LOCAL_ADDRS = new Set(['127.0.0.1', '::1', '::ffff:127.0.0.1']);

// Slows down password guessing: 5 wrong tries from one address locks it out for 10 minutes.
const failures = new Map(); // ip -> { count, until }
const MAX_FAILURES = 5;
const LOCKOUT_MS = 10 * 60 * 1000;

function settings() {
  return store.get().settings.adminAuth || null;
}

function isLocal(req) {
  return LOCAL_ADDRS.has(req.socket.remoteAddress);
}

function passwordSet() {
  const a = settings();
  return !!(a && a.hash);
}

function hashPassword(password, salt) {
  return crypto.scryptSync(String(password), salt, 32).toString('hex');
}

function sign(secret, value) {
  return crypto.createHmac('sha256', secret).update(value).digest('hex');
}

function readCookie(req) {
  const header = req.headers.cookie || '';
  for (const part of header.split(';')) {
    const i = part.indexOf('=');
    if (i > 0 && part.slice(0, i).trim() === COOKIE) return decodeURIComponent(part.slice(i + 1).trim());
  }
  return null;
}

function validSession(req) {
  const a = settings();
  if (!a || !a.secret) return false;
  const v = readCookie(req);
  if (!v) return false;
  const [exp, sig] = v.split('.');
  if (!exp || !sig || !(Number(exp) > Date.now())) return false;
  const good = sign(a.secret, exp);
  return sig.length === good.length && crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(good));
}

/** True when this request may use the admin console. */
function allowed(req) {
  return !passwordSet() || isLocal(req) || validSession(req);
}

function setSessionCookie(res) {
  const a = settings();
  const exp = String(Date.now() + SESSION_DAYS * 24 * 3600 * 1000);
  const value = `${exp}.${sign(a.secret, exp)}`;
  res.setHeader('Set-Cookie', `${COOKIE}=${encodeURIComponent(value)}; Path=/; Max-Age=${SESSION_DAYS * 24 * 3600}; HttpOnly; SameSite=Strict`);
}

function clearSessionCookie(res) {
  res.setHeader('Set-Cookie', `${COOKIE}=; Path=/; Max-Age=0; HttpOnly; SameSite=Strict`);
}

function checkPassword(password) {
  const a = settings();
  if (!a || !a.hash) return false;
  const got = Buffer.from(hashPassword(password, a.salt), 'hex');
  const want = Buffer.from(a.hash, 'hex');
  return got.length === want.length && crypto.timingSafeEqual(got, want);
}

function lockedOut(ip) {
  const f = failures.get(ip);
  return f && f.until > Date.now() ? Math.ceil((f.until - Date.now()) / 60000) : 0;
}

function noteFailure(ip) {
  const f = failures.get(ip) || { count: 0, until: 0 };
  f.count++;
  if (f.count >= MAX_FAILURES) { f.until = Date.now() + LOCKOUT_MS; f.count = 0; }
  failures.set(ip, f);
}

// Routes that work without signing in: the login itself, the status check the admin
// page makes on load, and the version check the Windows launcher uses.
const OPEN_ROUTES = new Set(['GET /api/auth', 'POST /api/auth/login', 'POST /api/auth/logout', 'GET /api/version', 'POST /api/server/stop']);

/** Express middleware for /api: answers 401 when a password is set and the browser isn't signed in. */
function requireAdmin(req, res, next) {
  if (OPEN_ROUTES.has(`${req.method} ${req.baseUrl}${req.path}`.replace(/\/$/, ''))) return next();
  if (allowed(req)) return next();
  res.status(401).json({ error: 'Please sign in to the admin console.', signIn: true });
}

function routes(app) {
  // What the admin page needs to know before it shows anything.
  app.get('/api/auth', (req, res) => {
    res.json({ passwordSet: passwordSet(), signedIn: allowed(req), local: isLocal(req) });
  });

  app.post('/api/auth/login', (req, res) => {
    const ip = req.socket.remoteAddress;
    const wait = lockedOut(ip);
    if (wait) return res.status(429).json({ error: `Too many wrong passwords. Try again in ${wait} minute${wait === 1 ? '' : 's'}.` });
    if (!passwordSet()) return res.json({ ok: true });
    if (!checkPassword(req.body?.password || '')) {
      noteFailure(ip);
      return res.status(401).json({ error: 'That password is not right.' });
    }
    failures.delete(ip);
    setSessionCookie(res);
    res.json({ ok: true });
  });

  app.post('/api/auth/logout', (_req, res) => {
    clearSessionCookie(res);
    res.json({ ok: true });
  });

  // Set, change or remove the password. Needs a signed-in admin (or the server PC); away from
  // the server PC, the current password is asked for again so an unattended browser can't change it.
  app.put('/api/auth/password', (req, res) => {
    if (!allowed(req)) return res.status(401).json({ error: 'Please sign in to the admin console.', signIn: true });
    const d = store.get();
    const b = req.body || {};
    if (passwordSet() && !isLocal(req) && !checkPassword(b.currentPassword || '')) {
      return res.status(403).json({ error: 'The current password is not right.' });
    }
    if (b.remove) {
      d.settings.adminAuth = null;
      store.saveNow();
      clearSessionCookie(res);
      return res.json({ ok: true, passwordSet: false });
    }
    const pw = String(b.newPassword || '');
    if (pw.length < MIN_LENGTH) return res.status(400).json({ error: `Use at least ${MIN_LENGTH} characters.` });
    if (pw.length > 200) return res.status(400).json({ error: 'That password is too long.' });
    const salt = crypto.randomBytes(16).toString('hex');
    d.settings.adminAuth = { salt, hash: hashPassword(pw, salt), secret: crypto.randomBytes(32).toString('hex'), changedAt: new Date().toISOString() };
    store.saveNow();
    setSessionCookie(res); // keep the person who set it signed in; everyone else signs in again
    res.json({ ok: true, passwordSet: true });
  });
}

module.exports = { requireAdmin, routes, allowed, passwordSet };
