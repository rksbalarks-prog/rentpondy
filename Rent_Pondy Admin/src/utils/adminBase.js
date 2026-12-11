/**
 * City-base scope for the admin app.
 *
 * The admin chooses a scope at login:
 *   'ALL' - see properties / tenants of both cities
 *   'PY'  - Pondicherry only
 *   'CH'  - Chennai only
 *
 * The choice is stored in localStorage and attached as `?base=` to every
 * backend call by a global axios interceptor. The backend treats 'ALL'
 * (and any unrecognised value) as "no city restriction".
 */

import axios from 'axios';

export const ADMIN_BASES = ['ALL', 'PY', 'CH'];
const STORAGE_KEY = 'adminBase';
const TOKEN_KEY = 'adminToken';

/** The admin session token (set at login). */
export const getAdminToken = () => {
  try { return localStorage.getItem(TOKEN_KEY) || ''; } catch (e) { return ''; }
};
export const setAdminToken = (t) => {
  try { if (t) localStorage.setItem(TOKEN_KEY, t); else localStorage.removeItem(TOKEN_KEY); } catch (e) { /* ignore */ }
};

/** Read the admin's selected base scope. Defaults to 'ALL'. */
export const getAdminBase = () => {
  try {
    const v = localStorage.getItem(STORAGE_KEY);
    return ADMIN_BASES.includes(v) ? v : 'ALL';
  } catch (e) {
    return 'ALL';
  }
};

/** Persist the admin's base scope ('ALL' | 'PY' | 'CH'). */
export const setAdminBase = (base) => {
  try {
    localStorage.setItem(STORAGE_KEY, ADMIN_BASES.includes(base) ? base : 'ALL');
  } catch (e) {
    /* ignore storage errors */
  }
};

/** Human-readable label for a base scope. */
export const adminBaseLabel = (base) => {
  if (base === 'PY') return 'Pondicherry';
  if (base === 'CH') return 'Chennai';
  return 'All Cities';
};

/**
 * Register a global axios request interceptor that appends `?base=` to every
 * request sent to our backend (REACT_APP_API_URL). Idempotent.
 */
let interceptorRegistered = false;
export const registerAdminBaseInterceptor = () => {
  if (interceptorRegistered) return;
  interceptorRegistered = true;

  const API = process.env.REACT_APP_API_URL || '';

  axios.interceptors.request.use((config) => {
    try {
      const url = config.url || '';
      // Only tag calls to our own backend; leave third-party requests untouched.
      if (API && url.startsWith(API)) {
        config.params = { ...(config.params || {}), base: getAdminBase() };
        // Carry the admin session token so the now-protected admin routes
        // (admin-all, admin/:id, create/update/delete) accept the request.
        const token = getAdminToken();
        if (token) config.headers = { ...(config.headers || {}), Authorization: 'Bearer ' + token };
      }
    } catch (e) {
      /* never let the interceptor break a request */
    }
    return config;
  });

  // If the backend says the token is missing/expired, drop the session and send
  // the admin back to the login screen (rather than showing broken pages).
  axios.interceptors.response.use(
    (r) => r,
    (err) => {
      try {
        const d = err && err.response && err.response.data;
        if (d && d.code === 'TOKEN_INVALID') {
          setAdminToken('');
          localStorage.removeItem('isAuthenticated');
          localStorage.removeItem('otpVerified');
          const path = window.location.pathname;
          if (!/\/admin$/.test(path)) window.location.reload();
        }
      } catch (e) { /* ignore */ }
      return Promise.reject(err);
    }
  );
};
