/*
 * City Settings on the website (9 Dec 2026). Loaded from index.html before the
 * app bundle. When the admin turns the Chennai section OFF
 * (GET /PPC/PPC/platform-config -> chennaiEnabled:false):
 *   - /chennai... pages go to /pondicherry...,
 *   - the stored city is set to Pondicherry,
 *   - the Pondicherry / Chennai switch bar is hidden,
 *   - on the login form Pondicherry is picked by itself and the
 *     "Choose your city" label / error are hidden (no city step).
 * The last answer is remembered (localStorage rpChennaiOff) so this happens
 * before the first paint; the server is asked again on every load.
 * The server stops splitting lists by city by itself, so this is only the look.
 */
(function () {
  var FLAG = 'rpChennaiOff';
  var observer = null;
  var queued = false;

  function hideSwitch() {
    queued = false;
    var buttons = document.querySelectorAll('button[aria-pressed]');
    for (var i = 0; i < buttons.length; i++) {
      var b = buttons[i];
      if (/Chennai/.test(b.textContent || '') && b.parentElement && b.parentElement.style.display !== 'none') {
        b.parentElement.style.display = 'none';
      }
      // Login form city chips (17 Dec 2026): the login still wants a city, so
      // pick Pondicherry for the user - the hidden row must not block LOGIN.
      if (/Pondicherry/.test(b.textContent || '') && b.getAttribute('aria-pressed') !== 'true' &&
          b.closest && b.closest('form')) {
        b.click();
      }
    }
    // ...and hide the "Choose your city *" label and the
    // "Please select a city to continue" line that go with that row.
    var notes = document.querySelectorAll('form p');
    for (var j = 0; j < notes.length; j++) {
      var t = notes[j].textContent || '';
      if ((/^\s*Choose your city/.test(t) || /^\s*Please select a city to continue/.test(t)) &&
          notes[j].style.display !== 'none') {
        notes[j].style.display = 'none';
      }
    }
  }

  function queueHide() {
    if (queued) return;
    queued = true;
    (window.requestAnimationFrame || setTimeout)(hideSwitch);
  }

  function apply(off) {
    if (!off) {
      if (observer) { observer.disconnect(); observer = null; }
      return;
    }
    try { localStorage.setItem('activeBase', 'PY'); } catch (e) { /* private mode */ }
    var p = location.pathname;
    if (/^\/chennai(\/|$)/i.test(p)) {
      location.replace('/pondicherry' + p.slice(8) + location.search + location.hash);
      return;
    }
    queueHide();
    if (!observer && window.MutationObserver) {
      observer = new MutationObserver(queueHide);
      observer.observe(document.documentElement, { childList: true, subtree: true });
    }
  }

  var cached = false;
  try { cached = localStorage.getItem(FLAG) === '1'; } catch (e) { /* ignore */ }
  apply(cached);

  try {
    fetch('/PPC/PPC/platform-config', { cache: 'no-store' })
      .then(function (r) { return r.ok ? r.json() : null; })
      .then(function (d) {
        if (!d || typeof d.chennaiEnabled !== 'boolean') return;
        var off = d.chennaiEnabled === false;
        try { localStorage.setItem(FLAG, off ? '1' : '0'); } catch (e) { /* ignore */ }
        if (off !== cached) {
          if (!off) { location.reload(); return; } // bring the switch back
          apply(true);
        }
      })
      .catch(function () { /* keep the cached choice */ });
  } catch (e) { /* very old browser */ }
})();
