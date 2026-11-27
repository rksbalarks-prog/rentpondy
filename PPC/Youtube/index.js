// YouTube admin panel — Communication > YouTube.
//
// Everything under /yt/*, mounted at /PPC like the rest of the admin API:
//
//   GET  /yt/config            connected? configured? channel stats (no secrets)
//   POST /yt/settings          save Google Client ID / Secret (blank secret keeps old)
//   GET  /yt/auth-url          the Google consent URL to send the owner to
//   GET  /yt/oauth/callback    Google returns here -> store tokens -> back to the admin page
//   POST /yt/disconnect        forget the tokens (and revoke with Google)
//   POST /yt/refresh-channel   re-pull subscriber / video / view counts
//   GET  /yt/videos            the channel's uploads (paged)
//   GET  /yt/comments          a video's comments (paged)
//   POST /yt/comment/reply     reply to a comment
//   POST /yt/comment/hide      hide a viewer's comment from the video
//
// Admin identity rides the x-admin-name header (the admin API has no session),
// exactly like the SmartGrowth panel — used only to name who did what in yt_logs.
//
// Wiring, in server.js:
//     import youtube from './Youtube/index.js';
//     app.use('/PPC', youtube);

const express = require('express');
const yt = require('./client');
const { YtLog } = require('./models');

const router = express.Router();

const ok   = (res, data = {}) => res.json({ status: 'success', ...data });
const fail = (res, message, extra = {}) => res.json({ status: 'error', message, ...extra });
const who  = (req) => String(req.headers['x-admin-name'] || '').slice(0, 80);

// The OAuth redirect URI must match EXACTLY what is registered in Google Cloud.
// In production set YT_OAUTH_REDIRECT in PPC/.env; otherwise it is built from
// the request (honours the proxy's x-forwarded-proto so it stays https).
function redirectUri(req) {
  if (process.env.YT_OAUTH_REDIRECT) return process.env.YT_OAUTH_REDIRECT;
  const proto = String(req.headers['x-forwarded-proto'] || req.protocol || 'https').split(',')[0];
  return `${proto}://${req.get('host')}/PPC/yt/oauth/callback`;
}

function channelOut(d) {
  return {
    id: d.channelId, title: d.channelTitle, thumb: d.channelThumb, customUrl: d.customUrl,
    subscriberCount: d.subscriberCount, videoCount: d.videoCount, viewCount: d.viewCount,
    statsAt: d.statsAt, connectedAt: d.connectedAt, connectedBy: d.connectedBy,
  };
}

router.get('/yt/config', async (req, res) => {
  try {
    const d = await yt.settingsDoc();
    ok(res, {
      configured: yt.isConfigured(d),
      connected: yt.isConnected(d),
      clientIdMask: d.clientId ? d.clientId.slice(0, 14) + '…' : '',
      channel: yt.isConnected(d) ? channelOut(d) : null,
      lastError: d.lastError || '',
      redirectUri: redirectUri(req),
    });
  } catch (e) { fail(res, e.message); }
});

router.post('/yt/settings', async (req, res) => {
  try {
    const d = await yt.settingsDoc();
    const { clientId, clientSecret } = req.body || {};
    if (typeof clientId === 'string') d.clientId = clientId.trim();
    if (typeof clientSecret === 'string' && clientSecret.trim()) d.clientSecret = clientSecret.trim(); // blank keeps old
    d.updatedBy = who(req);
    await d.save();
    await YtLog.create({ action: 'save-keys', who: who(req), detail: 'client id/secret updated' });
    ok(res, { configured: yt.isConfigured(d) });
  } catch (e) { fail(res, e.message); }
});

router.get('/yt/auth-url', async (req, res) => {
  try {
    const d = await yt.settingsDoc();
    if (!yt.isConfigured(d)) return fail(res, 'Save your Google Client ID and Secret first.');
    const ret = String(req.query.return || '');
    const state = Buffer.from(JSON.stringify({ r: ret, n: Date.now() })).toString('base64url');
    ok(res, { url: yt.authUrl(d, redirectUri(req), state) });
  } catch (e) { fail(res, e.message); }
});

router.get('/yt/oauth/callback', async (req, res) => {
  const back = (url, q) => {
    const u = url || '/';
    return res.redirect(u + (u.includes('?') ? '&' : '?') + q);
  };
  let ret = '/';
  try {
    const { code, state, error } = req.query;
    if (state) { try { ret = JSON.parse(Buffer.from(String(state), 'base64url').toString()).r || '/'; } catch (_) {} }
    if (error) return back(ret, 'yt=error&msg=' + encodeURIComponent(String(error)));
    if (!code) return back(ret, 'yt=error&msg=no_code');
    await yt.exchangeCode(String(code), redirectUri(req));
    const d = await yt.settingsDoc();
    d.connectedAt = new Date();
    await d.save();
    try { await yt.fetchChannel(); }
    catch (e) { /* tokens are saved; the page will show the channel-fetch error */ }
    await YtLog.create({ action: 'connect', detail: 'OAuth connected' });
    return back(ret, 'yt=connected');
  } catch (e) {
    try { const d = await yt.settingsDoc(); d.lastError = e.message; await d.save(); } catch (_) {}
    return back(ret, 'yt=error&msg=' + encodeURIComponent(e.message || 'failed'));
  }
});

router.post('/yt/disconnect', async (req, res) => {
  try { await yt.disconnect(); await YtLog.create({ action: 'disconnect', who: who(req) }); ok(res); }
  catch (e) { fail(res, e.message); }
});

router.post('/yt/refresh-channel', async (req, res) => {
  try { const d = await yt.fetchChannel(); ok(res, { channel: channelOut(d) }); }
  catch (e) { fail(res, e.message); }
});

router.get('/yt/videos', async (req, res) => {
  try { ok(res, await yt.listVideos(String(req.query.pageToken || ''))); }
  catch (e) { fail(res, e.message); }
});

router.get('/yt/comments', async (req, res) => {
  try {
    const videoId = String(req.query.videoId || '');
    if (!videoId) return fail(res, 'videoId required');
    ok(res, await yt.listComments(videoId, String(req.query.pageToken || '')));
  } catch (e) { fail(res, e.message); }
});

router.post('/yt/comment/reply', async (req, res) => {
  try {
    const { parentId, text } = req.body || {};
    if (!parentId || !String(text || '').trim()) return fail(res, 'parentId and text required');
    await yt.replyComment(parentId, String(text).trim());
    await YtLog.create({ action: 'reply', who: who(req), detail: String(parentId) });
    ok(res);
  } catch (e) { fail(res, e.message); }
});

router.post('/yt/comment/hide', async (req, res) => {
  try {
    const { commentId } = req.body || {};
    if (!commentId) return fail(res, 'commentId required');
    await yt.hideComment(commentId);
    await YtLog.create({ action: 'hide', who: who(req), detail: String(commentId) });
    ok(res);
  } catch (e) { fail(res, e.message); }
});

module.exports = router;
