/*
 * Admin session bridge for the Rent Pondy admin panel.
 *
 * The admin account routes (/admin-all, /admin/:id, create/update/delete) used
 * to need no login at all — anyone could read every admin's details, including
 * the plain-text password, and add/change/delete admins. The backend now
 * requires a signed session token on those routes.
 *
 * This tiny script (loaded before the app) teaches the EXISTING built admin app
 * to use that token without a full rebuild:
 *   1. when login succeeds, it grabs the token from the reply and stores it;
 *   2. it attaches that token to every call to our backend;
 *   3. if the backend says the token is missing/expired, it logs the admin out;
 *   4. on the public staff report (no login), it quietly reads the names-only
 *      list instead of the now-protected full admin list.
 *
 * Plain browser JS, no dependencies. Safe to remove (the app still builds the
 * same behaviour into its own source going forward).
 */
(function () {
  var BACKEND = '/PPC/PPC';            // our API lives under this path
  var LOGIN = /\/(adminlogin-rent|verify-otp-login-admin-rent|admin-firebase-login-rent)(\?|$)/;
  // Only OUR backend gets the token: same host as this page, rentpondy.com (any
  // subdomain) or a local dev server. The admin also calls other sites' APIs
  // that live under /PPC/PPC too (e.g. ppcpondy.com/PPC/PPC/get-image-clicks-bride);
  // they must not receive this token, and their 401s must not log us out.
  var OUR_HOST = /(^|\.)rentpondy\.com$|^localhost$|^127\.0\.0\.1$/i;
  var isBackend = function (u) {
    if (typeof u !== 'string' || u.indexOf(BACKEND) < 0) return false;
    try {
      var h = new URL(u, location.href).hostname;
      return h === location.hostname || OUR_HOST.test(h);
    } catch (e) { return false; }
  };
  var token = function () { try { return localStorage.getItem('adminToken') || ''; } catch (e) { return ''; } };
  var signedIn = function () { try { return localStorage.getItem('isAuthenticated') === 'true'; } catch (e) { return false; } };
  var loggedOut = function () {
    try {
      localStorage.removeItem('adminToken');
      localStorage.removeItem('isAuthenticated');
      localStorage.removeItem('otpVerified');
    } catch (e) {}
    if (!/\/admin$/.test(location.pathname)) location.reload();
  };
  // Pull { token } out of a login reply; drop the admin on an expired session.
  function digest(url, status, text, sentToken) {
    try {
      var j = text ? JSON.parse(text) : {};
      if (LOGIN.test(url) && j && j.token) { localStorage.setItem('adminToken', j.token); }
      // Also when NO token was sent but the panel thinks it is signed in: a
      // session from before tokens existed. Log it out once so the admin signs
      // in again and gets a token, instead of seeing empty admin screens.
      if (status === 401 && (sentToken || signedIn()) && j && j.code === 'TOKEN_INVALID') { loggedOut(); }
    } catch (e) {}
  }

  // ── XMLHttpRequest (axios uses this) ──
  var XO = XMLHttpRequest.prototype.open;
  var XS = XMLHttpRequest.prototype.send;
  var XH = XMLHttpRequest.prototype.setRequestHeader;
  XMLHttpRequest.prototype.open = function (method, url) {
    this.__url = url || '';
    // Public staff report page (no token): read names-only, not the full list.
    if (!token() && isBackend(this.__url) && this.__url.indexOf('/admin-all') > -1) {
      this.__url = this.__url.replace('/admin-all', '/admin-names');
      arguments[1] = this.__url;
    }
    return XO.apply(this, arguments);
  };
  XMLHttpRequest.prototype.send = function () {
    var self = this, url = self.__url || '';
    if (isBackend(url)) {
      var t = token();
      if (t) { try { XH.call(self, 'Authorization', 'Bearer ' + t); } catch (e) {} }
      self.addEventListener('load', function () {
        var body = '';
        try { body = self.responseType === '' || self.responseType === 'text' ? self.responseText : ''; } catch (e) {}
        if (!body && self.responseType === 'json') { try { body = JSON.stringify(self.response); } catch (e) {} }
        digest(url, self.status, body, t);
      });
    }
    return XS.apply(this, arguments);
  };

  // ── fetch (in case any call uses it) ──
  if (window.fetch) {
    var F = window.fetch;
    window.fetch = function (input, init) {
      var url = typeof input === 'string' ? input : (input && input.url) || '';
      init = init || {};
      if (isBackend(url)) {
        if (!token() && url.indexOf('/admin-all') > -1) { url = url.replace('/admin-all', '/admin-names'); if (typeof input === 'string') input = url; }
        var t = token();
        if (t) { init.headers = Object.assign({}, init.headers, { Authorization: 'Bearer ' + t }); }
      }
      return F.call(this, input, init).then(function (res) {
        if (isBackend(url)) { res.clone().text().then(function (b) { digest(url, res.status, b, token()); }).catch(function () {}); }
        return res;
      });
    };
  }
})();
