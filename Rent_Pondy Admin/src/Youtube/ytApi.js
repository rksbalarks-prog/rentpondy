// YouTube panel — one axios instance for every /yt/* call.
//
// Its own instance (like SmartGrowth's sgApi): the global interceptor in
// utils/adminBase.js adds ?base=PY/CH to every request, and the channel is not
// "in" a city. Every call says who is signed in so yt_logs can name them.

import axios from 'axios';

const API_ROOT = process.env.REACT_APP_SG_API_URL || process.env.REACT_APP_API_URL || '';
export const YT_BASE = `${API_ROOT.replace(/\/+$/, '')}/yt`;

const http = axios.create({ baseURL: YT_BASE, timeout: 120000 });

// The panel's own password gives a 12-hour token. It is kept for this browser
// tab only and is checked on the server for every call.
const TOKEN_KEY = 'ytPanelToken';
export const hasToken = () => { try { return !!sessionStorage.getItem(TOKEN_KEY); } catch (_) { return false; } };
export const setToken = (t) => { try { if (t) sessionStorage.setItem(TOKEN_KEY, t); else sessionStorage.removeItem(TOKEN_KEY); } catch (_) { /* storage blocked */ } };
function addToken(cfg) {
  try { const t = sessionStorage.getItem(TOKEN_KEY); if (t) cfg.headers['x-yt-token'] = t; } catch (_) { /* storage blocked */ }
}
function onLocked(d) {
  if (d && d.code === 'YT_LOCKED') { setToken(''); window.dispatchEvent(new Event('yt-locked')); }
}

http.interceptors.request.use((cfg) => {
  try {
    const n = localStorage.getItem('adminName') || '';
    if (n) cfg.headers['x-admin-name'] = n;
  } catch (_) { /* storage blocked — the log just says nobody */ }
  addToken(cfg);
  return cfg;
});

/** The backend answers { status: 'success' | 'error', message, ... }. An error becomes a throw. */
function unwrap(res) {
  const d = res.data;
  if (d && d.status === 'error') {
    const e = new Error(d.message || 'Something went wrong.');
    e.data = d;
    throw e;
  }
  return d;
}

function rethrow(err) {
  if (err.data) throw err;
  const d = err.response && err.response.data;
  onLocked(d);
  const e = new Error((d && (d.message || d.error)) || err.message || 'Request failed.');
  e.data = d;
  throw e;
}

export const ytGet = (path, params) => http.get(path, { params }).then(unwrap, rethrow);
export const ytPost = (path, body) => http.post(path, body).then(unwrap, rethrow);

// ── Auto-publish engine (/auto/*). Same name header and panel token.
export const AUTO_BASE = `${API_ROOT.replace(/\/+$/, '')}/auto`;
const httpAuto = axios.create({ baseURL: AUTO_BASE, timeout: 180000 });
httpAuto.interceptors.request.use((cfg) => {
  try { const n = localStorage.getItem('adminName') || ''; if (n) cfg.headers['x-admin-name'] = n; } catch (_) {}
  addToken(cfg);
  return cfg;
});
export const autoGet = (path, params) => httpAuto.get(path, { params }).then(unwrap, rethrow);
export const autoPost = (path, body) => httpAuto.post(path, body).then(unwrap, rethrow);
// Owner's own-video upload — multipart, with progress. 30-minute timeout.
export const autoUpload = (form, onProgress) =>
  httpAuto.post('/upload', form, { timeout: 30 * 60 * 1000, headers: { 'Content-Type': 'multipart/form-data' }, onUploadProgress: onProgress })
    .then(unwrap, rethrow);

// ── Facebook + Instagram repost (/meta/*) and its queue (/social/*). Same token.
function withHeaders(cfg) {
  try { const n = localStorage.getItem('adminName') || ''; if (n) cfg.headers['x-admin-name'] = n; } catch (_) {}
  addToken(cfg);
  return cfg;
}
export const META_BASE = `${API_ROOT.replace(/\/+$/, '')}/meta`;
const httpMeta = axios.create({ baseURL: META_BASE, timeout: 120000 });
httpMeta.interceptors.request.use(withHeaders);
export const metaGet = (path, params) => httpMeta.get(path, { params }).then(unwrap, rethrow);
export const metaPost = (path, body) => httpMeta.post(path, body).then(unwrap, rethrow);

export const SOCIAL_BASE = `${API_ROOT.replace(/\/+$/, '')}/social`;
const httpSocial = axios.create({ baseURL: SOCIAL_BASE, timeout: 120000 });
httpSocial.interceptors.request.use(withHeaders);
export const socialGet = (path, params) => httpSocial.get(path, { params }).then(unwrap, rethrow);
export const socialPost = (path, body) => httpSocial.post(path, body).then(unwrap, rethrow);

// ── YouTube Live + Facebook Live (/live/*). Same token. Starting builds a clip
// then opens the broadcast, so give it a generous timeout.
export const LIVE_BASE = `${API_ROOT.replace(/\/+$/, '')}/live`;
const httpLive = axios.create({ baseURL: LIVE_BASE, timeout: 180000 });
httpLive.interceptors.request.use(withHeaders);
export const liveGet = (path, params) => httpLive.get(path, { params }).then(unwrap, rethrow);
export const livePost = (path, body) => httpLive.post(path, body).then(unwrap, rethrow);
