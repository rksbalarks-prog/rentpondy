// Pondy Property's alerts on the shared "Pondy Property" WhatsApp account.
// PP's backend calls here server to server (x-wa-key = WA_SALE_KEY, like routes/ai.js),
// so the account's token stays in this backend only (owner, 18 Dec 2026).
//
//   GET  /sg/pp-templates          { templates: [{name,id,status,category,language}] }  (pp_* only)
//   POST /sg/pp-templates/submit   { name, language, components }   to Meta, always UTILITY
//   POST /sg/pp-templates/send     { name, to, params, campaign }

const crypto = require('crypto');
const express = require('express');
const sg = require('../client');
const tpl = require('../templates');
const notify = require('../notify');

const router = express.Router();
function key(req, res, next) {
  const want = Buffer.from(String(process.env.WA_SALE_KEY || '').trim());
  const got = Buffer.from(String(req.get('x-wa-key') || '').trim());
  if (!want.length || want.length !== got.length || !crypto.timingSafeEqual(want, got)) return res.status(401).json({ success: false, message: 'bad key' });
  next();
}
const isPp = (n) => /^pp_[a-z0-9_]{1,100}$/.test(String(n || ''));

router.get('/sg/pp-templates', key, async (req, res) => {
  try {
    const r = await tpl.fetchTemplates(req.query.refresh === '1');
    if (!r.ok) return res.status(502).json({ success: false, message: r.message });
    res.json({ success: true, templates: r.templates.filter((t) => isPp(t.name))
      .map((t) => ({ name: t.name, id: t.id, status: String(t.status || '').toUpperCase(), category: t.category, language: t.language })) });
  } catch (e) { res.status(500).json({ success: false, message: e.message }); }
});

router.post('/sg/pp-templates/submit', key, async (req, res) => {
  try {
    const b = req.body || {};
    if (!isPp(b.name) || !Array.isArray(b.components)) return res.status(400).json({ success: false, message: 'a pp_ name and components are needed' });
    const r = await sg.request('POST', '/api/create-template-for-approval',
      { name: b.name, category: 'UTILITY', language: String(b.language || 'en'), components: b.components, approveForAll: false }, 90);
    tpl.forget();
    if (!sg.ok(r)) return res.status(502).json({ success: false, message: r.error || sg.message(r.data, r.code) });
    res.json({ success: true });
  } catch (e) { res.status(500).json({ success: false, message: e.message }); }
});

router.post('/sg/pp-templates/send', key, async (req, res) => {
  try {
    const b = req.body || {};
    if (!isPp(b.name)) return res.status(400).json({ success: false, message: 'a pp_ template is needed' });
    const r = await notify.send(b.name, b.to, Array.isArray(b.params) ? b.params : [], { campaign: String(b.campaign || '').slice(0, 100) });
    res.status(r.ok ? 200 : 502).json({ success: r.ok, message: r.error });
  } catch (e) { res.status(500).json({ success: false, message: e.message }); }
});

module.exports = router;
