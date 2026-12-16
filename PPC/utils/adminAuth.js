/**
 * Admin session tokens for the Rent Pondy admin API.
 *
 * Before this, the admin account routes (/admin-all, /admin-lists, /admin/:id,
 * /admin-create(s), /admin-update(s), /admin-delete) had NO auth check, so
 * anyone on the internet could read every admin's details — including the
 * plain-text password column — and create / change / delete admins. This closes
 * that: login hands back a short signed token, the admin app sends it as
 * `Authorization: Bearer <token>`, and requireAdmin rejects anything without a
 * valid one.
 *
 * The token is an HMAC-signed JSON payload (same shape as a JWT) using Node's
 * built-in crypto — no new dependency to install on the live server.
 *
 *   token = base64url(payloadJSON) + "." + base64url(HMAC_SHA256(payloadJSON))
 *   payload = { name, role, base, exp }
 *
 * SECRET: from ADMIN_JWT_SECRET in PPC/.env. If it is not set, a RANDOM secret
 * is generated for this one running process — tokens still work while the server
 * is up, but there is deliberately NO fixed fallback string: the repo is public
 * on GitHub, so a known fallback could be used to forge an admin token. Set
 * ADMIN_JWT_SECRET on the live server so tokens survive restarts.
 */

const crypto = require('crypto');

const SECRET =
  process.env.ADMIN_JWT_SECRET && process.env.ADMIN_JWT_SECRET.length >= 16
    ? process.env.ADMIN_JWT_SECRET
    : (() => {
        console.warn('[adminAuth] ADMIN_JWT_SECRET is not set — using a random per-process secret. ' +
          'Admins will be logged out on every restart until you set ADMIN_JWT_SECRET in PPC/.env.');
        return crypto.randomBytes(48).toString('hex');
      })();

// Days a token stays valid. Default 30 (admins re-login about monthly). Override
// with ADMIN_TOKEN_TTL_DAYS; 0 means never expire.
const rawTtl = process.env.ADMIN_TOKEN_TTL_DAYS;
const TTL_DAYS = rawTtl === undefined || rawTtl === '' ? 30 : Number(rawTtl);

const b64url = (buf) => Buffer.from(buf).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const sign = (data) => b64url(crypto.createHmac('sha256', SECRET).update(data).digest());

// ---- Revoke (16 Dec 2026, owner: "fix the rp pp holes") ----
// Every token now carries iat (issued-at). Tokens made before this change have
// no iat and are refused once, so everyone signs in again a single time - that
// throws away any token that the old open OTP routes may have handed out.
// A token is also refused when its admin account was deleted, renamed or given
// another role: a 30-second cache of (name -> roles) from the admin collection.
// A token signed after the last cache load is let through until the next load,
// so a freshly made account is never refused.
let revokeCache = null;   // Map name -> Set(roles)
let revokeCacheAt = 0;    // when the query behind revokeCache started
let revokeLoading = false;
function refreshRevokeCache() {
  if (revokeLoading) return;
  let M;
  try { M = require('../Admin/AdminModel'); } catch (_) { return; }
  revokeLoading = true;
  const startedAt = Date.now();
  Promise.resolve(M.find({}, { name: 1, role: 1 }).lean())
    .then((rows) => {
      const m = new Map();
      for (const r of rows || []) {
        const k = String(r.name);
        if (!m.has(k)) m.set(k, new Set());
        m.get(k).add(String(r.role || ''));
      }
      revokeCache = m;
      revokeCacheAt = startedAt;
    })
    .catch(() => {})
    .then(() => { revokeLoading = false; });
}
setTimeout(refreshRevokeCache, 3000).unref();
setInterval(refreshRevokeCache, 30000).unref();

function stillValid(payload) {
  if (typeof payload.iat !== 'number') return false;
  if (!revokeCache) return true; // not loaded yet (first seconds after a restart)
  const roles = revokeCache.get(String(payload.name));
  if (roles && roles.has(String(payload.role || ''))) return true;
  return payload.iat >= revokeCacheAt;
}

function signAdminToken({ name, role, base }, ttlDays = TTL_DAYS) {
  const payload = { name, role: role || '', base: base || 'ALL', iat: Date.now() };
  if (Number.isFinite(ttlDays) && ttlDays > 0) payload.exp = Date.now() + ttlDays * 86400000;
  const body = b64url(JSON.stringify(payload));
  return `${body}.${sign(body)}`;
}

function verifyAdminTokenString(token) {
  if (!token || typeof token !== 'string' || !token.includes('.')) return null;
  const [body, providedSig] = token.split('.');
  if (!body || !providedSig) return null;
  const expected = sign(body);
  const a = Buffer.from(providedSig);
  const b = Buffer.from(expected);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
  let payload;
  try { payload = JSON.parse(Buffer.from(body, 'base64').toString('utf8')); } catch (_) { return null; }
  if (!payload) return null;
  if (typeof payload.exp === 'number' && Date.now() > payload.exp) return null;
  if (!stillValid(payload)) return null;
  return payload;
}

/** Express middleware: require a valid admin token, else 401 TOKEN_INVALID. */
function requireAdmin(req, res, next) {
  const header = String(req.headers.authorization || '');
  // The admin page's axios interceptor AND admin-auth-shim.js both set
  // Authorization; the browser then joins them as "Bearer t, Bearer t". That
  // used to fail verification and log the admin out (7 Dec 2026). Take the
  // first Bearer token.
  const m = header.match(/Bearer\s+([^,\s]+)/i);
  const token = m ? m[1] : String(req.headers['x-admin-token'] || '');
  const payload = verifyAdminTokenString(token);
  if (!payload) {
    return res.status(401).json({ success: false, code: 'TOKEN_INVALID', message: 'Please log in again.' });
  }
  req.admin = payload;
  next();
}

const isSuper = (req) => !!(req.admin && /^super/i.test(String(req.admin.role || '')));

/** Remove the password columns from an admin record (or array of them). super
 *  admins keep the plain password, because the Users page shows it to them. */
function stripSecret(doc, keepPlain) {
  if (Array.isArray(doc)) return doc.map((d) => stripSecret(d, keepPlain));
  const o = doc && typeof doc.toObject === 'function' ? doc.toObject() : { ...(doc || {}) };
  delete o.password;
  if (!keepPlain) delete o.plainPassword;
  return o;
}

module.exports = { signAdminToken, verifyAdminTokenString, requireAdmin, isSuper, stripSecret };
