// Lock for every /yt/* and /auto/* admin route.
//
// The admin API has no login session, and a key baked into the React bundle is
// public, so neither can protect posting. This panel has its OWN password:
//   YT_PANEL_HASH      scrypt hash of it, "salt:hash" in hex (PPC/.env)
//   YT_SESSION_SECRET  signs the short session token (PPC/.env)
// It deliberately does NOT use the admins' own passwords.
// FAILS CLOSED: if either value is missing, every guarded route answers 403.
//
// Make a hash:  node Youtube/auth.js hash   (type the password on stdin)

const crypto = require('crypto');

const TTL_MS = 12 * 3600 * 1000;
const MAX_TRIES = 5;
const WINDOW_MS = 15 * 60 * 1000;
const tries = new Map(); // ip -> { n, until }

const secret = () => process.env.YT_SESSION_SECRET || '';
const ready = () => secret().length >= 32 && /^[0-9a-f]{32}:[0-9a-f]{128}$/i.test(process.env.YT_PANEL_HASH || '');

const hmac = (s) => crypto.createHmac('sha256', secret()).update(s).digest('base64url');
function same(a, b) {
  const x = Buffer.from(String(a)); const y = Buffer.from(String(b));
  return x.length === y.length && crypto.timingSafeEqual(x, y);
}

function seal(kind, data, ttl) {
  const body = Buffer.from(JSON.stringify({ ...data, kind, exp: Date.now() + ttl })).toString('base64url');
  return body + '.' + hmac(body);
}
function open(kind, token) {
  if (!ready() || typeof token !== 'string') return null;
  const [body, sig] = token.split('.');
  if (!body || !sig || !same(sig, hmac(body))) return null;
  try {
    const p = JSON.parse(Buffer.from(body, 'base64url').toString());
    return p.kind === kind && p.exp > Date.now() ? p : null;
  } catch (_) { return null; }
}

function hashPassword(pw) {
  const salt = crypto.randomBytes(16);
  return salt.toString('hex') + ':' + crypto.scryptSync(pw, salt, 64).toString('hex');
}
function passwordOk(pw) {
  const [salt, want] = process.env.YT_PANEL_HASH.split(':');
  return same(crypto.scryptSync(String(pw), Buffer.from(salt, 'hex'), 64).toString('hex'), want.toLowerCase());
}

const ipOf = (req) => String(req.headers['x-real-ip'] || req.ip || '');

function unlock(req, res) {
  if (!ready()) return res.status(403).json({ status: 'error', message: 'The YouTube panel password is not set on the server yet.' });
  const ip = ipOf(req);
  const now = Date.now();
  for (const [k, v] of tries) if (v.until < now) tries.delete(k);
  const t = tries.get(ip) || { n: 0, until: now + WINDOW_MS };
  if (t.n >= MAX_TRIES) return res.status(429).json({ status: 'error', message: 'Too many tries. Wait 15 minutes.' });
  const pw = req.body && req.body.password;
  if (typeof pw !== 'string' || pw.length > 200 || !passwordOk(pw)) {
    t.n += 1; tries.set(ip, t);
    return res.status(401).json({ status: 'error', message: 'Wrong password.' });
  }
  tries.delete(ip);
  return res.json({ status: 'success', token: seal('panel', {}, TTL_MS), hours: TTL_MS / 3600000 });
}

// Owner (8 Dec 2026): no separate panel password — the admin's normal login
// token (Authorization: Bearer, attached by admin-auth-shim.js) opens the panel.
// The old panel token is still accepted. No valid token = still locked.
let adminAuth = null;
try { adminAuth = require('../utils/adminAuth'); } catch (_) { adminAuth = null; }
function adminLoggedIn(req) {
  if (!adminAuth || typeof adminAuth.verifyAdminTokenString !== 'function') return false;
  const h = String(req.headers.authorization || '');
  const m = /^Bearer\s+(.+)$/i.exec(h);
  return !!(m && adminAuth.verifyAdminTokenString(m[1].trim()));
}

function requirePanel(req, res, next) {
  if (adminLoggedIn(req)) return next();
  if (open('panel', String(req.headers['x-yt-token'] || ''))) return next();
  return res.status(403).json({ status: 'error', code: 'YT_LOCKED', message: 'Your admin login has expired. Log out and log in again.' });
}

// OAuth "state": signed, short-lived, and only ever sends the owner back to the
// same site (an unsigned one let anyone attach their own channel or redirect).
const sealState = (ret) => seal('oauth', { r: String(ret || '') }, 15 * 60 * 1000);
function openState(token, host) {
  const p = open('oauth', String(token || ''));
  if (!p) return null;
  try {
    const u = new URL(p.r);
    return u.host === host && /^https?:$/.test(u.protocol) ? u.toString() : '/';
  } catch (_) { return '/'; }
}

module.exports = { unlock, requirePanel, sealState, openState, hashPassword, ready };

if (require.main === module && process.argv[2] === 'hash') {
  let s = '';
  process.stdin.on('data', (d) => { s += d; }).on('end', () => {
    const pw = s.replace(/\r?\n$/, '');
    if (pw.length < 12) { console.error('Use at least 12 characters.'); process.exit(1); }
    console.log(hashPassword(pw));
  });
}
