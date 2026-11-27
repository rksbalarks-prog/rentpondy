// YouTube Data API v3 client — OAuth sign-in, token refresh, and the read +
// moderate calls the admin page makes.
//
// Credentials live in yt_settings (Google OAuth Client ID + Secret, pasted in
// the YouTube page). The refresh token is minted when the owner signs in and
// never leaves the server. Nothing here posts or uploads — it lists the
// channel, its videos, and comments, and can reply to / hide a comment.
//
// Every call throws on failure with Google's own error message; the routes
// turn that into { status:'error', message }.

const axios = require('axios');
const { YtSettings } = require('./models');

const OAUTH_AUTH   = 'https://accounts.google.com/o/oauth2/v2/auth';
const OAUTH_TOKEN  = 'https://oauth2.googleapis.com/token';
const OAUTH_REVOKE = 'https://oauth2.googleapis.com/revoke';
const API          = 'https://www.googleapis.com/youtube/v3';
const USER_AGENT   = 'RentPondy-Admin-YouTube/1.0';

// readonly = list channel/videos/comments; force-ssl = reply to / moderate
// comments. access_type=offline + prompt=consent so we always get a refresh
// token back.
const SCOPES = [
  'https://www.googleapis.com/auth/youtube.readonly',
  'https://www.googleapis.com/auth/youtube.force-ssl',
];

async function settingsDoc() {
  let doc = await YtSettings.findOne({ key: 'main' });
  if (!doc) {
    try { doc = await YtSettings.create({ key: 'main' }); }
    catch (_) { doc = await YtSettings.findOne({ key: 'main' }); } // two first requests at once
  }
  return doc;
}

const isConfigured = (d) => !!(d && d.clientId && d.clientSecret);
const isConnected  = (d) => !!(d && d.refreshToken);

function authUrl(d, redirectUri, state) {
  const p = new URLSearchParams({
    client_id: d.clientId,
    redirect_uri: redirectUri,
    response_type: 'code',
    scope: SCOPES.join(' '),
    access_type: 'offline',
    include_granted_scopes: 'true',
    prompt: 'consent',
    state: state || '',
  });
  return OAUTH_AUTH + '?' + p.toString();
}

async function exchangeCode(code, redirectUri) {
  const d = await settingsDoc();
  const body = new URLSearchParams({
    code,
    client_id: d.clientId,
    client_secret: d.clientSecret,
    redirect_uri: redirectUri,
    grant_type: 'authorization_code',
  });
  const r = await axios.post(OAUTH_TOKEN, body.toString(), {
    headers: { 'Content-Type': 'application/x-www-form-urlencoded', 'User-Agent': USER_AGENT },
    timeout: 20000,
  });
  const t = r.data || {};
  d.accessToken = t.access_token || '';
  d.accessExpires = new Date(Date.now() + ((Number(t.expires_in) || 3600) - 60) * 1000);
  if (t.refresh_token) d.refreshToken = t.refresh_token; // only comes on first consent
  d.lastError = '';
  await d.save();
  return d;
}

async function refreshAccess(d) {
  if (!d.refreshToken) throw new Error('Not connected to YouTube.');
  const body = new URLSearchParams({
    client_id: d.clientId,
    client_secret: d.clientSecret,
    refresh_token: d.refreshToken,
    grant_type: 'refresh_token',
  });
  const r = await axios.post(OAUTH_TOKEN, body.toString(), {
    headers: { 'Content-Type': 'application/x-www-form-urlencoded', 'User-Agent': USER_AGENT },
    timeout: 20000,
  });
  const t = r.data || {};
  d.accessToken = t.access_token || '';
  d.accessExpires = new Date(Date.now() + ((Number(t.expires_in) || 3600) - 60) * 1000);
  await d.save();
  return d.accessToken;
}

async function accessToken(d) {
  if (d.accessToken && d.accessExpires && new Date(d.accessExpires).getTime() > Date.now()) return d.accessToken;
  return refreshAccess(d);
}

// One wrapper for every Data API call. Retries once on a 401 (token rejected
// despite our expiry check — clock skew, a revoke, a scope change).
async function api(method, path, { params, data } = {}) {
  const d = await settingsDoc();
  let token = await accessToken(d);
  const send = (tok) => axios({
    method, url: API + path, params, data,
    headers: { Authorization: 'Bearer ' + tok, 'User-Agent': USER_AGENT, 'Content-Type': 'application/json' },
    timeout: 30000,
  });
  try {
    const r = await send(token);
    return r.data;
  } catch (e) {
    if (e.response && e.response.status === 401) {
      token = await refreshAccess(d);
      const r2 = await send(token);
      return r2.data;
    }
    const msg = (e.response && e.response.data && e.response.data.error && e.response.data.error.message) || e.message;
    const err = new Error(msg);
    err.status = e.response && e.response.status;
    throw err;
  }
}

async function fetchChannel() {
  const data = await api('GET', '/channels', { params: { part: 'snippet,contentDetails,statistics', mine: 'true' } });
  const ch = (data.items || [])[0];
  if (!ch) throw new Error('No YouTube channel found on this Google account.');
  const d = await settingsDoc();
  d.channelId       = ch.id || '';
  d.channelTitle    = (ch.snippet && ch.snippet.title) || '';
  d.channelThumb    = (ch.snippet && ch.snippet.thumbnails && ch.snippet.thumbnails.default && ch.snippet.thumbnails.default.url) || '';
  d.customUrl       = (ch.snippet && ch.snippet.customUrl) || '';
  d.uploadsPlaylist = (ch.contentDetails && ch.contentDetails.relatedPlaylists && ch.contentDetails.relatedPlaylists.uploads) || '';
  d.subscriberCount = Number((ch.statistics && ch.statistics.subscriberCount) || 0);
  d.videoCount      = Number((ch.statistics && ch.statistics.videoCount) || 0);
  d.viewCount       = Number((ch.statistics && ch.statistics.viewCount) || 0);
  d.statsAt         = new Date();
  d.lastError       = '';
  await d.save();
  return d;
}

async function listVideos(pageToken) {
  let d = await settingsDoc();
  if (!d.uploadsPlaylist) d = await fetchChannel();
  const pl = await api('GET', '/playlistItems', {
    params: { part: 'snippet,contentDetails', playlistId: d.uploadsPlaylist, maxResults: 25, pageToken: pageToken || undefined },
  });
  const ids = (pl.items || []).map((i) => i.contentDetails && i.contentDetails.videoId).filter(Boolean);
  const stats = {};
  if (ids.length) {
    const vs = await api('GET', '/videos', { params: { part: 'statistics,snippet,status', id: ids.join(',') } });
    for (const v of (vs.items || [])) stats[v.id] = v;
  }
  const videos = (pl.items || []).map((i) => {
    const id = i.contentDetails && i.contentDetails.videoId;
    const v = stats[id] || {};
    const sn = v.snippet || i.snippet || {};
    const th = sn.thumbnails || {};
    return {
      id,
      title: sn.title || '(no title)',
      thumb: (th.medium && th.medium.url) || (th.default && th.default.url) || '',
      publishedAt: (i.contentDetails && i.contentDetails.videoPublishedAt) || sn.publishedAt || (i.snippet && i.snippet.publishedAt),
      views: Number((v.statistics && v.statistics.viewCount) || 0),
      likes: Number((v.statistics && v.statistics.likeCount) || 0),
      comments: Number((v.statistics && v.statistics.commentCount) || 0),
      privacy: (v.status && v.status.privacyStatus) || '',
      url: 'https://www.youtube.com/watch?v=' + id,
    };
  });
  return {
    videos,
    nextPageToken: pl.nextPageToken || '',
    total: (pl.pageInfo && pl.pageInfo.totalResults) || videos.length,
  };
}

async function listComments(videoId, pageToken) {
  const data = await api('GET', '/commentThreads', {
    params: { part: 'snippet,replies', videoId, maxResults: 25, order: 'time', textFormat: 'plainText', pageToken: pageToken || undefined },
  });
  const threads = (data.items || []).map((t) => {
    const top = t.snippet && t.snippet.topLevelComment;
    const s = (top && top.snippet) || {};
    return {
      id: top && top.id,
      author: s.authorDisplayName || '',
      authorImg: s.authorProfileImageUrl || '',
      text: s.textDisplay || s.textOriginal || '',
      likes: Number(s.likeCount || 0),
      publishedAt: s.publishedAt,
      totalReplies: (t.snippet && t.snippet.totalReplyCount) || 0,
      canReply: !(t.snippet && t.snippet.canReply === false),
      replies: ((t.replies && t.replies.comments) || []).map((c) => ({
        id: c.id,
        author: (c.snippet && c.snippet.authorDisplayName) || '',
        text: (c.snippet && (c.snippet.textDisplay || c.snippet.textOriginal)) || '',
        publishedAt: c.snippet && c.snippet.publishedAt,
      })),
    };
  });
  return { threads, nextPageToken: data.nextPageToken || '' };
}

function replyComment(parentId, text) {
  return api('POST', '/comments', { params: { part: 'snippet' }, data: { snippet: { parentId, textOriginal: text } } });
}

// Hide a viewer's comment from the channel's videos (reversible in YouTube
// Studio). Deleting is only possible for comments we authored, so moderation
// status is the right tool for everyone else's.
function hideComment(commentId) {
  return api('POST', '/comments/setModerationStatus', { params: { id: commentId, moderationStatus: 'rejected' } });
}

async function disconnect() {
  const d = await settingsDoc();
  const rt = d.refreshToken;
  d.refreshToken = ''; d.accessToken = ''; d.accessExpires = null;
  d.channelId = ''; d.channelTitle = ''; d.channelThumb = ''; d.customUrl = ''; d.uploadsPlaylist = '';
  d.subscriberCount = 0; d.videoCount = 0; d.viewCount = 0; d.statsAt = null;
  d.connectedAt = null; d.connectedBy = ''; d.lastError = '';
  await d.save();
  if (rt) {
    try {
      await axios.post(OAUTH_REVOKE, new URLSearchParams({ token: rt }).toString(),
        { headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, timeout: 10000 });
    } catch (_) { /* best effort — the local tokens are already gone */ }
  }
  return d;
}

module.exports = {
  settingsDoc, isConfigured, isConnected,
  authUrl, exchangeCode, accessToken,
  fetchChannel, listVideos, listComments, replyComment, hideComment, disconnect,
  SCOPES,
};
