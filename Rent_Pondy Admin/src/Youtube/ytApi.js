// YouTube panel — one axios instance for every /yt/* call.
//
// Its own instance (like SmartGrowth's sgApi): the global interceptor in
// utils/adminBase.js adds ?base=PY/CH to every request, and the channel is not
// "in" a city. Every call says who is signed in so yt_logs can name them.

import axios from 'axios';

const API_ROOT = process.env.REACT_APP_SG_API_URL || process.env.REACT_APP_API_URL || '';
export const YT_BASE = `${API_ROOT.replace(/\/+$/, '')}/yt`;

const http = axios.create({ baseURL: YT_BASE, timeout: 120000 });

http.interceptors.request.use((cfg) => {
  try {
    const n = localStorage.getItem('adminName') || '';
    if (n) cfg.headers['x-admin-name'] = n;
  } catch (_) { /* storage blocked — the log just says nobody */ }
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
  const e = new Error((d && (d.message || d.error)) || err.message || 'Request failed.');
  e.data = d;
  throw e;
}

export const ytGet = (path, params) => http.get(path, { params }).then(unwrap, rethrow);
export const ytPost = (path, body) => http.post(path, body).then(unwrap, rethrow);

// ── Auto-publish engine (/auto/*). Same identity header, plus the admin key
// guard (REACT_APP_YT_ADMIN_KEY) the backend enforces when YT_ADMIN_KEY is set.
export const AUTO_BASE = `${API_ROOT.replace(/\/+$/, '')}/auto`;
const httpAuto = axios.create({ baseURL: AUTO_BASE, timeout: 180000 });
httpAuto.interceptors.request.use((cfg) => {
  try { const n = localStorage.getItem('adminName') || ''; if (n) cfg.headers['x-admin-name'] = n; } catch (_) {}
  const key = process.env.REACT_APP_YT_ADMIN_KEY || '';
  if (key) cfg.headers['x-admin-key'] = key;
  return cfg;
});
export const autoGet = (path, params) => httpAuto.get(path, { params }).then(unwrap, rethrow);
export const autoPost = (path, body) => httpAuto.post(path, body).then(unwrap, rethrow);
