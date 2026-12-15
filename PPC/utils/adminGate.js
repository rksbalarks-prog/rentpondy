/**
 * adminGate: closes the Rent Pondy admin data exposure on admin-only routes
 * WITHOUT touching any router.
 *
 * Mount it ONCE in server.js, right after the baseScope middleware and BEFORE
 * the first /PPC route (some /PPC routes are defined inline in server.js):
 *
 *     import adminGate from './utils/adminGate.js';
 *     app.use('/PPC', adminGate);
 *
 * It only looks at an explicit list of admin-only routes (method + exact path,
 * or a path with :param segments). Every other request (website, app, the
 * copies inside Pondy Property / Pondy Job, login/OTP, webhooks ...) goes
 * straight through, untouched.
 *
 * A listed route passes when:
 *   - it carries a valid admin token (the `Authorization: Bearer <token>` that
 *     utils/adminAuth.js signs at admin login; the live admin page attaches it
 *     to every backend call through public/admin-auth-shim.js), or
 *   - it is an INTERNAL call from this server itself (AdminReportMail,
 *     AdminExcelMail, the daily report in messageRoutes.js, AdExpress, the
 *     assistant ...): socket address is loopback, there is NO X-Real-IP and NO
 *     X-Forwarded-For header (nginx sets them on all public traffic), and the
 *     Host header is a loopback name (or missing).
 *
 * Mode (env RP_ADMIN_GATE, read on the first request; reload() re-reads):
 *   off      the gate does nothing at all (emergency switch, also turns off
 *            the ENFORCE subset).
 *   log      (default) the LOG_FIRST routes are never blocked: each request
 *            that WOULD be blocked is console.warn'ed (one line per
 *            method+path+ip per 10 min). The ENFORCE routes ARE blocked.
 *   enforce  every listed route is blocked without a valid token.
 *
 * RP_ADMIN_GATE_LOG_ONLY (optional, comma separated) keeps single routes
 * log-only whatever the mode, e.g. "GET /profiles,/user/all" (no method = all
 * listed methods of that path). For a quick "let this one through" fix.
 *
 * Blocked requests get the same 401 body requireAdmin sends, which the admin
 * shim already understands (it logs the admin out and back to the login page):
 *     { success: false, code: 'TOKEN_INVALID', message: 'Please log in again.' }
 *
 * Paths are relative to the /PPC mount (public URL /PPC/PPC/<path>). Matching
 * mirrors Express routing: case-insensitive, trailing slash ignored, the path
 * is URL-decoded, and a GET route also matches HEAD.
 *
 * Plain CommonJS, no dependencies beyond ./adminAuth (Node built-ins only).
 */

'use strict';

const { verifyAdminTokenString } = require('./adminAuth');

// ---------------------------------------------------------------------------
// Admin-only routes. Every path below was checked (15 Dec 2026) against every
// other caller of this API and none of them uses it:
//   - website Rent_Pondy User/src (files reachable from index.js) + the LIVE
//     bundle rentpondy.com/static/js/main.3897dcda.js
//   - RP Flutter app rentpondy_flutter/lib
//   - the RP copies inside PondyPropertiesFlutter/lib and pondyjob_flutter/lib
//     (whole lib folders searched)
//   - the PUBLIC admin pages (no login): /process/rent-staff-report, /kfm,
//     /add-stay, /dashboard/pm, /dashboard/pm-bulk, /dashboard/rp.wfh(-admin),
//     /dashboard/add-property-marketing, and the login page /process/admin
//   - other servers (Pondy Property PPC, PondyJob api): no calls to RP at all
//   - this backend's own internal HTTP calls (listed per route where used)
// The admin page uses each of them with axios/fetch after login, so the shim
// attaches the token. Admin page names are in the comments.
// ---------------------------------------------------------------------------

// Blocked even in the default "log" mode: confirmed open on live (15 Dec 2026,
// no token -> 200 with data), high value, no non-admin caller, and NOT used by
// any internal job (so it does not depend on how the live .env sets the
// internal API base URLs).
const ENFORCE = [
  // Admin accounts. /get-all-admins returns every admin's plainPassword, otp,
  // mobile and Aadhaar number. No caller at all (old endpoint).
  'GET /get-all-admins',
  'GET /get-admin-logs',                 // AdminLog.jsx
  'GET /otp-numbers',                    // AdminOtpNumbers.jsx

  // Role / staff-role / office setup (writes: anyone could change who may see what)
  'POST /update-role-permissions',       // UserRolls.jsx
  'POST /roll-create-rent',              // Roll.jsx, UserRolls.jsx
  'PUT /roll-update/:id',                // Roll.jsx
  'DELETE /roll-delete/:id',             // Roll.jsx, UserRolls.jsx
  'POST /office-create-rent',            // OfficeList.jsx
  'PUT /office-update/:id',              // OfficeList.jsx
  'DELETE /office-delete/:id',           // OfficeList.jsx

  // Follow-ups (staff CRM: names, phones, remarks)
  'GET /followups',                                // CarFollowUps.jsx
  'GET /followups-buyer',                          // (no caller)
  'GET /followup-list-today-past',                 // FollowUpGetTable.jsx, TRansferFollowUps.jsx
  'GET /followup-list-today-past-buyer',           // BuyersFollowUps.jsx, FollowUpBuyerGetTable.jsx
  'GET /noresponse-followup-list-today-past',      // NoResponseFollowUps.jsx
  'GET /notinterested-followup-list-today-past',   // NotInterestedFollowUps.jsx
  'GET /ring-followup-list-today-past',            // RingFollowUps.jsx
  'GET /visitor-followup-list-today-past',         // VisitorFollowUps.jsx

  // Bills
  'GET /bills/free',                               // (no caller)
  'GET /bills/non-free',                           // (no caller)
  'GET /bill/:id',                                 // (no caller)
  'GET /get-bill/:rentId',                         // EditBill.jsx
  'GET /bills/free-with-properties',               // FreeBills.jsx
  'GET /bills/non-free-with-properties',           // PaidBills.jsx
  'GET /buyer-bills-rent/free',                    // (no caller)
  'GET /buyer-bills-rent/non-free',                // (no caller)
  'GET /buyer-bill-rent/:id',                      // (no caller)
  'GET /buyer-get-bill/:ba_id',                    // EditBuyerBill.jsx
  'GET /buyer-get-bill-rent/:Ra_Id',               // (no caller)

  // Payments
  'GET /payu-direct/paid',                         // CustomerDirectPaid.jsx, CustomerDirectTable.jsx
  'GET /payu-direct/failed',                       // CustomerDirectFailed.jsx, CustomerDirectTable.jsx
  'GET /payu-removed',                             // RemovedPayu.jsx
  'GET /payu-buyer-removed',                       // RemovedPayuBuyer.jsx
  'GET /payments/summary',                         // (no caller)
  'GET /payments/summary-data',                    // PropertyPaymentDailyReport.jsx
  'GET /payments/paid-buyer',                      // (no caller)
  'GET /payments/pay-now-buyer',                   // (no caller)
  'GET /payments/pay-later-buyer',                 // (no caller)
  'GET /payments/pay-failed-buyer',                // (no caller)
  'GET /payments-with-plan/paid',                  // (no caller; the -buyer variants stay open, see below)
  'GET /payments-with-plan/pay-now',
  'GET /payments-with-plan/pay-later',
  'GET /payments-with-plan/pay-failed',
  'GET /payu/stay-payments/paid',                  // (no caller)
  'GET /payu/stay-payments/pay-now',
  'GET /payu/stay-payments/pay-later',
  'GET /payu/stay-payments/pay-failed',

  // Points (exact paths only; /points-transactions and /points-refund-requests
  // are used by the website/app and are NOT gated)
  'GET /points-users',                             // PointsUsers.jsx, Dashboard.jsx
  'GET /points-paylater',                          // PointsPayLater.jsx, Dashboard.jsx

  // Address requests
  'GET /fetch-address-datas',                      // AddressTable.jsx

  // Users / logins / views
  'GET /user/all',                                 // only old unused admin files (back.js, TableWithScroll.jsx); 16k users with phones
  'GET /user/phones-all',                          // (no caller)
  'GET /user/all-users-with-app-opens',            // (no caller)
  'GET /all-app-opens',                            // (no caller)
  'GET /all-app-opens-rent',                       // LoginUsersDatas.jsx
  'GET /user/unverified-users',                    // (no caller)
  'GET /user/unverified-users-rent',               // LoginDirectVerifyUser.jsx
  'GET /user/force-logout-users',                  // DirectLogoutUsers.jsx
  'GET /user/revoked-logout-users',                // DirectLogoutUsers.jsx
  'GET /user-lead-stats',                          // FreeUserLead.jsx
  'GET /get-record-views-user',                    // UsersLog.jsx
  'GET /get-all-views-admin',                      // AdminViewsTable.jsx
  'GET /get-all-views-grouped',                    // (no caller)
  'GET /get-all-views-detailed',                   // (no caller)

  // Profiles
  'GET /profiles',                                 // GetUserProfile.jsx
  'GET /all-get-profiles',                         // (no caller)
  'GET /all-get-puc-profiles-rent',                // Profile.jsx, Navbar.jsx

  // Owner / tenant contact lists
  'GET /get-all-owners-and-buyers',                // (no caller) every owner + tenant
  'GET /get-all-favorite-removed',                 // ShortListRemovedTable.jsx
  'GET /get-all-notifications-rent',               // AdminNotification.jsx
  'GET /photo-requests',                           // (no caller)

  // Tenant (buyer assistance) admin lists
  'GET /get-buyerAssistance-all',                  // (no caller)
  'GET /fetch-buyerAssistances-rent',              // (no caller)
  'GET /get-buyerAssistance-all-plans-rent',       // (no caller)
  'GET /get-buyer-assist-views-all',               // BuyerListUserViewed.jsx
  'GET /fetch-all-matched-datas-rent',             // MatchedPropertyTable.jsx
  'GET /manually-expired-buyerAssistance-rent',    // ExpiredAssistant.jsx
  'GET /buyer-assistance-summary-rent',            // BuyersStatics.jsx
  'GET /buyer-assistance-count-by-user-rent',      // SearchedData.jsx

  // Usage / statistics lists (phone numbers)
  'GET /get-users-without-posted-properties-plans',  // WithOutPropertyUser.jsx
  'GET /get-users-without-posted-properties-30days', // Without30days.jsx
  'GET /get-users-viewall-contact-data-30days',      // WithAllUser.jsx
  'GET /get-user-no-complete-activity',              // WithOutStatics.jsx
  'GET /get-user-complete-activity',                 // UsageStatics.jsx
  'GET /get-user-activity-counts',                   // CarStatics.jsx, UsageStatics.jsx
  'GET /get-rentId-activity-counts',                 // RentIdStatics.jsx
  'GET /get-all-user-limits',                        // DailyUsage.jsx
  'GET /get-all-contact-limits',                     // ContactUsage.jsx
  'GET /user-viewed-list',                           // AllViewsDatas.jsx
  'GET /all-viewed-properties',                      // ViewedProperty.jsx
  'GET /get-deleted-properties-datas',               // DeletedProperties.jsx

  // Live user activity (POST /track-activity from the website/app is NOT gated)
  'GET /live-activity',                            // LiveUserActivity.jsx
  'GET /live-activity/online',                     // useLiveNow.js, LiveUserActivity.jsx
  'GET /live-activity/stats',                      // LiveUserActivity.jsx
  'GET /live-activity/user-flags',                 // useLiveNow.js, LiveUserActivity.jsx
  'GET /live-activity/user-detail',                // LiveNowPanel.jsx, LiveUserActivity.jsx
  'GET /live-activity/session/:sessionId',         // LiveUserActivity.jsx

  // AI assistant admin (the .txt transcript download is a plain <a href>, it
  // cannot carry the token, so .../transcript is NOT listed)
  'GET /assistant/admin/chat-history',             // AiChatHistory.jsx
  'GET /assistant/admin/chat-history/:phone/messages', // AiChatHistory.jsx
  'GET /assistant/admin/owner-leads',              // AiAssistantLeads.jsx
  'GET /assistant/admin/guardrail-events',         // AiGuardrailLog.jsx

  // Admin Bulk WhatsApp (mounted at /PPC/api/bulk-whatsapp). The CSV export
  // /batch/:batchId/export is a plain <a href>, so it is NOT listed.
  'GET /api/bulk-whatsapp/batches',                // BulkWhatsapp.jsx
  'GET /api/bulk-whatsapp/batch/:batchId/stats',   // BulkWhatsapp.jsx
  'GET /api/bulk-whatsapp/list',                   // BulkWhatsapp.jsx (recipient phones)
];

// Gated, but only blocked when RP_ADMIN_GATE=enforce. Watch the log first.
const LOG_FIRST = [
  // Used by RP's INTERNAL jobs (AdminReportMail/fetchReport.js,
  // AdminExcelMail/fetchDetail.js, messageRoutes.js daily report). They pass
  // as internal ONLY if their base URL is loopback. Before enforcing, check
  // the live PPC/.env: ADMIN_REPORT_API_BASE, ADMIN_EXCEL_API_BASE, API_URL,
  // REACT_APP_API_URL must be unset or http://127.0.0.1:<port>/PPC (or
  // localhost). If one points at https://rentpondy.com/..., those calls go
  // through nginx and would be blocked.
  'GET /buyer-bills-rent',                         // AllBuyerBills.jsx + internal
  'GET /buyer-bills/free-with-assistance-rent',    // BaFreeBills.jsx + internal
  'GET /buyer-bills/non-free-with-assistance-rent',// BaPaidBill.jsx + internal
  'GET /fetch-all-paid-plans',                     // + internal
  'GET /fetch-all-free-plans',                     // + internal
  'GET /get-address-requests-all',                 // AllAddressRequests.jsx + internal
  'GET /get-all-contact-requests',                 // + internal
  'GET /get-all-favorite-requests',                // + internal
  'GET /get-all-sendinterest',                     // + internal
  'GET /get-all-contact-sent-properties',          // + internal
  'GET /user-get-all-last-views',                  // + internal
  'GET /all-photo-requests',                       // + internal
  'GET /all-offers',                               // + internal
  'GET /fetch-buyer-assistance-rent',              // + internal
  'GET /fetch-buyerAssistance-pending-rent',       // + internal
  // assistant/AssistantRouter.js calls this through ASSISTANT_API_BASE when
  // ASSISTANT_REQUIRE_VERIFIED_LOGIN is on (the local .env points that base at
  // the PUBLIC URL; check the live one before enforcing).
  'GET /user-login-history/:phoneNumber',

  // Per-phone / per-id lookups and smaller reports: no caller found, but a
  // per-phone shape is the kind an old app build could use. Watch first.
  'GET /user/data/:phone',
  'GET /buyer-bills-by-owner-rent/:phoneNumber',
  'GET /buyer-bills-by-phone/:phoneNumber',
  'GET /buyer-assistance-by-phone-rent/:phoneNumber', // GetAllBuyerStatics.jsx
  'GET /user-viewed-details/:phoneNumber',
  'GET /get-user-stats/:phoneNumber',
  'GET /get-user-all-data',                        // GetAllPropertyStatics.jsx
  'GET /fetch-user-all-datas',                     // GetAllUsageStatics.jsx
  'GET /get-user-today-viewed-details',            // AllViewsDatas.jsx
  'GET /get-user-viewed-last-10-days-data',        // AllViewsDatas.jsx
  'GET /user-app-opens-per-day',
  'GET /user-app-opens-per-day-rent',              // LoginSeparateUser.jsx
  'GET /user-app-opens-every-day',
  'GET /user-app-opens-every-day-rent',            // LoginSeparateUser.jsx
  'GET /get-views-by-date',
  'GET /get-contactUs/:id',
  'GET /user/login-count',                         // Statistics.jsx
  'GET /user/login-mode-count',
  'GET /user/login-mode-counts',
  'GET /user/login-mode-counts-rent',              // AdminReport.jsx, Statistics.jsx
  'GET /payustatus-by-buyer',
  'GET /all-selected-plans',
  'GET /expiring-soon',
  'GET /get-all-property-views',                   // SalePropertyViewsUser.jsx
  'GET /properties-with-bankloan',                 // BaLoanLead.jsx
  'GET /properties-with-loan-help',                // HelpLoanLead.jsx
  'GET /get-dashboard-detail-data',                // DetailDailyReport.jsx
  'GET /get-dashboard-details-datas',
  'GET /get-rent-stats',                           // Subscriber.jsx
  'GET /get-rent-date',
  'GET /get-rent-dates',                           // Subscriber.jsx
  'GET /buyer-dashboard-data',                     // AssistSubscriber.jsx
  'GET /buyer-dashboard-datas',
  'GET /buyer-plans-all-rent',                     // BuyerPlan.jsx
  'GET /expired-buyer-plan-assitant',              // ExpiredAssistant.jsx
  'GET /data-added/summary',                       // DataAdded.jsx
  'GET /data-added/list',                          // DataAdded.jsx
  'GET /get-all-usernames',                        // TransferAssistant.jsx, TRansferFollowUps.jsx
  'GET /assistant/admin/settings',                 // AiChatbotSettings.jsx
  'POST /admin/ban-user',                          // (server.js inline; no caller found)

  // SmartGrowth WhatsApp panel reads (admin sgApi.js axios instance, so the
  // shim adds the token). Log first: other work on SmartGrowth is in flight.
  // CSV exports / print (/sg/*/export, /sg/templates/print) are plain links
  // and are NOT listed. Webhooks, /wa-pay, /wa-photos, /user/role untouched.
  'GET /sg/chats',
  'GET /sg/chats/thread',
  'GET /sg/chat-alerts',
  'GET /sg/logs',
  'GET /sg/newuser/lists',
  'GET /sg/report/rows',
  'GET /sg/report/data',
  'GET /sg/autobot/audience',
  'GET /sg/delivered-preview',
  'GET /sg/reminder/log',
];

const GATED = ENFORCE.concat(LOG_FIRST);

// ---------------------------------------------------------------------------
// Route matching
// ---------------------------------------------------------------------------

function normPath(p) {
  let s = String(p || '/');
  try { s = decodeURIComponent(s); } catch (_) { /* keep raw */ }
  s = s.toLowerCase();
  while (s.length > 1 && s.endsWith('/')) s = s.slice(0, -1);
  return s || '/';
}

/** 'GET /a/:id/b' -> { key, method, path, test(method, path) } */
function compileSpec(spec) {
  const str = String(spec).trim();
  const m = str.match(/^([A-Za-z]+)\s+(\/.*)$/);
  const method = m ? m[1].toUpperCase() : '*';
  const path = normPath(m ? m[2] : str);
  const segs = path.split('/');
  const hasParam = segs.some((s) => s.startsWith(':'));
  const rx = hasParam
    ? new RegExp('^' + segs.map((s) => (s.startsWith(':') ? '[^/]+' : s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))).join('/') + '$')
    : null;
  const methodOk = (reqMethod) =>
    method === '*' || reqMethod === method || (method === 'GET' && reqMethod === 'HEAD');
  return {
    key: `${method} ${path}`,
    method,
    path,
    hasParam,
    test(reqMethod, reqPath) {
      if (!methodOk(reqMethod)) return false;
      return rx ? rx.test(reqPath) : reqPath === path;
    },
  };
}

const COMPILED = GATED.map(compileSpec);
const ENFORCE_KEYS = new Set(ENFORCE.map((s) => compileSpec(s).key));
const EXACT = new Map(); // path -> [spec]
const PARAM = [];
for (const c of COMPILED) {
  if (c.hasParam) PARAM.push(c);
  else {
    if (!EXACT.has(c.path)) EXACT.set(c.path, []);
    EXACT.get(c.path).push(c);
  }
}

function findGated(method, rawPath) {
  const p = normPath(rawPath);
  const list = EXACT.get(p);
  if (list) for (const c of list) if (c.test(method, p)) return c;
  for (const c of PARAM) if (c.test(method, p)) return c;
  return null;
}

// ---------------------------------------------------------------------------
// Config (read lazily so dotenv has loaded; reload() is for tests)
// ---------------------------------------------------------------------------

let cfg = null;

function loadConfig() {
  const raw = String(process.env.RP_ADMIN_GATE || 'log').trim().toLowerCase();
  const mode = ['off', 'log', 'enforce'].includes(raw) ? raw : 'log';
  const logOnly = String(process.env.RP_ADMIN_GATE_LOG_ONLY || '')
    .split(',').map((s) => s.trim()).filter(Boolean).map(compileSpec);
  const enforced = new Set();
  for (const c of COMPILED) {
    let on = mode === 'enforce' || (mode === 'log' && ENFORCE_KEYS.has(c.key));
    if (logOnly.some((e) => (e.method === '*' ? e.path === c.path : e.key === c.key))) on = false;
    if (on) enforced.add(c.key);
  }
  cfg = { mode, enforced };
  console.log(
    `[adminGate] mode=${mode}; ${COMPILED.length} admin routes gated, ` +
    `${mode === 'off' ? 0 : enforced.size} enforced, ` +
    `${mode === 'off' ? 0 : COMPILED.length - enforced.size} log-only`
  );
  return cfg;
}

const getConfig = () => cfg || loadConfig();
function reload() { cfg = null; lastLogged.clear(); return getConfig(); }

// ---------------------------------------------------------------------------
// Request helpers
// ---------------------------------------------------------------------------

const LOOPBACK = new Set(['127.0.0.1', '::1', '::ffff:127.0.0.1']);
const LOOPBACK_HOST = /^(127\.0\.0\.1|localhost|\[::1\])(:\d+)?$/i;

/** A call from this server itself, not through nginx. */
function isInternal(req) {
  const ra = (req.socket && req.socket.remoteAddress) || '';
  if (!LOOPBACK.has(ra)) return false;
  if (req.headers['x-real-ip'] || req.headers['x-forwarded-for']) return false;
  const host = String(req.headers.host || '');
  return host === '' || LOOPBACK_HOST.test(host);
}

function clientIp(req) {
  return (
    req.headers['x-real-ip'] ||
    String(req.headers['x-forwarded-for'] || '').split(',')[0].trim() ||
    (req.socket && req.socket.remoteAddress) ||
    '?'
  );
}

/** Same token reading as requireAdmin: first Bearer token (the admin page can
 *  send "Bearer t, Bearer t"), else the x-admin-token header. */
function readToken(req) {
  const header = String(req.headers.authorization || '');
  const m = header.match(/Bearer\s+([^,\s]+)/i);
  return m ? m[1] : String(req.headers['x-admin-token'] || '');
}

// One log line per verdict+route+ip per 10 minutes.
const LOG_WINDOW_MS = 10 * 60 * 1000;
const lastLogged = new Map();
function logOnce(verdict, req, spec, reason) {
  const ip = clientIp(req);
  const key = `${verdict}|${spec.key}|${ip}`;
  const now = Date.now();
  const prev = lastLogged.get(key);
  if (prev && now - prev < LOG_WINDOW_MS) return;
  lastLogged.set(key, now);
  if (lastLogged.size > 5000) {
    for (const [k, t] of lastLogged) if (now - t >= LOG_WINDOW_MS) lastLogged.delete(k);
    if (lastLogged.size > 5000) lastLogged.clear();
  }
  const ua = String(req.headers['user-agent'] || '').slice(0, 80);
  const ref = String(req.headers.referer || req.headers.origin || '').slice(0, 80);
  console.warn(
    `[adminGate] ${verdict} ${req.method} ${String(req.originalUrl || req.url).split('?')[0]} ` +
    `ip=${ip} reason=${reason} ref=${ref || '-'} ua=${ua || '-'}`
  );
}

// ---------------------------------------------------------------------------
// The middleware
// ---------------------------------------------------------------------------

function adminGate(req, res, next) {
  let enforce = false;
  try {
    const { mode, enforced } = getConfig();
    if (mode === 'off' || req.method === 'OPTIONS') return next();
    const spec = findGated(req.method, req.path);
    if (!spec) return next();                 // not an admin-only route: untouched
    if (isInternal(req)) return next();       // this server calling itself
    const token = readToken(req);
    if (token && verifyAdminTokenString(token)) return next();
    enforce = enforced.has(spec.key);
    logOnce(enforce ? 'BLOCKED' : 'WOULD-BLOCK', req, spec, token ? 'bad-token' : 'no-token');
  } catch (err) {
    // A bug in the gate must never take the API down.
    console.error('[adminGate] error, letting the request through:', err && err.message);
    return next();
  }
  if (!enforce) return next();
  return res.status(401).json({ success: false, code: 'TOKEN_INVALID', message: 'Please log in again.' });
}

module.exports = adminGate;
module.exports.adminGate = adminGate;
module.exports.ENFORCE = ENFORCE;
module.exports.LOG_FIRST = LOG_FIRST;
module.exports.GATED = GATED;
module.exports.findGated = findGated;
module.exports.isInternal = isInternal;
module.exports.reload = reload;
