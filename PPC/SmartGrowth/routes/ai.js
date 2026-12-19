// WhatsApp AI Agent — the admin API (owner, 15 Dec 2026). The same AI agent
// (engine/aiAgent.js) serves Rent Pondy, Pondy Property and Pondy Job on the
// shared number; this is its "AI Handled" / AI Training / My Assistance /
// Settings API for all three admins:
//
//   Rent Pondy admin      -> here directly, with its signed admin token (requireAdmin)
//   Pondy Property admin  -> PP's backend (its own admin login) -> here, header x-wa-key = WA_SALE_KEY
//   Pondy Job admin       -> PJ's backend (its own admin login) -> here, header x-wa-key = WA_JOB_KEY
// A business key only ever sees and changes ITS business (brand forced).
//
//   GET    /sg/ai/overview?brand=        settings + today's figures
//   GET    /sg/ai/leads?brand=&status=open|won|lost|all&q=&page=
//   GET    /sg/ai/chat?brand=&phone=     the conversation + the lead cards
//   PUT    /sg/ai/settings?brand=        { mode, pilot, statusTemplateId, appTemplateId, appPerDay } (+ global fields incl. staffPhone, reportTemplateId, alertTemplateId, reportHours: Rent Pondy admin only)
//   POST   /sg/ai/start?brand=           { phone }  start an AI chat by hand
//   POST   /sg/ai/close?brand=           { id }     the AI stops for this lead (staff take over)
//   GET    /sg/ai/lessons?brand=         AI Training
//   POST   /sg/ai/lessons?brand=         { id?, kind, situation, reply, active }
//   DELETE /sg/ai/lessons/:id?brand=
//   POST   /sg/ai/preview?brand=         { said, history, phone }  what the AI would answer (nothing sent)
//   GET    /sg/ai/assist?brand=          My Assistance: kinds + requests
//   POST   /sg/ai/assist?brand=          { phone, name, kind, note }
//   POST   /sg/ai/assist/:id/cancel?brand=

const express = require('express');
const U = require('../util');
const { requireAdmin } = require('../../utils/adminAuth');
const { SgAiSettings, SgAiChat, SgAiLead, SgAiLesson, SgAiAssist } = require('../aiModels');

const router = express.Router();
const BRANDS = ['rent', 'pp', 'job'];
const bot = () => require('../engine/registerBot');

/** Who is asking: a business key (brand forced) or the Rent Pondy admin token (any brand). */
function auth(req, res, next) {
  const key = String(req.get('x-wa-key') || '').trim();
  if (key) {
    const pp = String(process.env.WA_SALE_KEY || '').trim();
    const pj = String(process.env.WA_JOB_KEY || '').trim();
    if (pp && key === pp) { req.aiBrand = 'pp'; req.aiGlobal = false; return next(); }
    if (pj && key === pj) { req.aiBrand = 'job'; req.aiGlobal = false; return next(); }
    return res.status(401).json({ success: false, message: 'bad key' });
  }
  return requireAdmin(req, res, () => {
    const b = String(req.query.brand || 'rent');
    req.aiBrand = BRANDS.includes(b) ? b : 'rent';
    req.aiGlobal = true;
    next();
  });
}
const who = (req) => U.adminName(req) || (req.admin && req.admin.name) || 'admin';
const fail = (res, e) => res.status(500).json({ success: false, message: String((e && e.message) || e).slice(0, 300) });

router.get('/sg/ai/overview', auth, async (req, res) => {
  try {
    const ai = bot().ai;
    const brand = req.aiBrand;
    const cfg = await ai.settings(true);
    const day = U.istDayStart();
    const week = new Date(Date.now() - 7 * 86400000);
    const [open, wonWeek, wonToday, msgsToday, costRows, stages, people] = await Promise.all([
      SgAiLead.countDocuments({ brand, closedAt: null }),
      SgAiLead.countDocuments({ brand, outcome: 'paid', closedAt: { $gte: week } }),
      SgAiLead.countDocuments({ brand, outcome: 'paid', closedAt: { $gte: day } }),
      SgAiChat.countDocuments({ brand, role: 'assistant', createdAt: { $gte: day } }),
      SgAiChat.aggregate([{ $match: { brand, createdAt: { $gte: day } } }, { $group: { _id: null, c: { $sum: '$costUsd' } } }]),
      SgAiLead.aggregate([{ $match: { brand, closedAt: null } }, { $group: { _id: '$stage', n: { $sum: 1 } } }]),
      SgAiChat.distinct('phone', { brand, role: 'assistant', createdAt: { $gte: week } }),
    ]);
    const b = cfg[brand] || {};
    res.json({
      success: true, brand, name: ai.NAMES[brand],
      ready: !!ai.apiKey(), canEditGlobal: !!req.aiGlobal,
      settings: { mode: b.mode || 'off', pilot: b.pilot || '', statusTemplateId: b.statusTemplateId || '',
        appTemplateId: b.appTemplateId || '', appPerDay: b.appPerDay === undefined ? 15 : b.appPerDay,
        staffPhone: cfg.staffPhone || '', reportTemplateId: cfg.reportTemplateId || '', alertTemplateId: cfg.alertTemplateId || '', assignTemplateId: cfg.assignTemplateId || '', reportHours: cfg.reportHours || '',
        model: cfg.model, dailyUsd: cfg.dailyUsd, followups: cfg.followups, leadsPerDay: cfg.leadsPerDay, templatesPerDay: cfg.templatesPerDay },
      today: { costUsd: Number(((costRows[0] && costRows[0].c) || 0).toFixed(4)), allBusinessesUsd: Number((await ai.spentToday()).toFixed(4)), messages: msgsToday, won: wonToday },
      week: { won: wonWeek, peopleTalkedTo: people.length },
      openLeads: open, stages: stages.reduce((o, s) => ({ ...o, [s._id || 'new']: s.n }), {}),
      openaiBudgetOk: ai.orgBudgetOk(),
    });
  } catch (e) { fail(res, e); }
});

router.get('/sg/ai/leads', auth, async (req, res) => {
  try {
    const brand = req.aiBrand;
    const st = String(req.query.status || 'open');
    const q = { brand };
    if (st === 'open') q.closedAt = null;
    else if (st === 'won') q.outcome = 'paid';
    else if (st === 'lost') { q.closedAt = { $ne: null }; q.outcome = { $ne: 'paid' }; }
    const term = String(req.query.q || '').replace(/\D+/g, '');
    if (term.length >= 4) q.phone = new RegExp(U.escRe(term) + '$');
    const page = Math.max(1, parseInt(req.query.page, 10) || 1);
    const per = 50;
    const [rows, total] = await Promise.all([
      SgAiLead.find(q).sort({ updatedAt: -1 }).skip((page - 1) * per).limit(per).lean(),
      SgAiLead.countDocuments(q),
    ]);
    const phones = [...new Set(rows.map((r) => r.phone))];
    const last = await SgAiChat.aggregate([
      { $match: { phone: { $in: phones }, role: { $in: ['user', 'assistant'] } } },
      { $sort: { createdAt: -1 } },
      { $group: { _id: '$phone', role: { $first: '$role' }, content: { $first: '$content' }, at: { $first: '$createdAt' }, n: { $sum: 1 } } },
    ]);
    const lastBy = Object.fromEntries(last.map((l) => [l._id, l]));
    res.json({
      success: true, total, page, per,
      rows: rows.map((r) => ({
        id: String(r._id), phone: r.phone, name: r.name, stage: r.stage, source: r.source, outcome: r.outcome, objection: r.objection,
        followN: r.followN, startedAt: r.startedAt, closedAt: r.closedAt, nextFollowAt: r.nextFollowAt, lastContactAt: r.lastContactAt,
        summary: String(r.summary || '').slice(-600),
        last: lastBy[r.phone] ? { who: lastBy[r.phone].role === 'user' ? 'customer' : 'ai', text: String(lastBy[r.phone].content || '').slice(0, 200), at: lastBy[r.phone].at } : null,
        messages: lastBy[r.phone] ? lastBy[r.phone].n : 0,
      })),
    });
  } catch (e) { fail(res, e); }
});

router.get('/sg/ai/chat', auth, async (req, res) => {
  try {
    const phone = U.key91(req.query.phone);
    if (!phone) return res.status(400).json({ success: false, message: 'phone?' });
    const brand = req.aiBrand;
    const [rows, cards] = await Promise.all([
      SgAiChat.find({ phone, brand, role: { $in: ['user', 'assistant', 'event', 'error'] } }).sort({ createdAt: -1 }).limit(300).lean(),
      SgAiLead.find({ phone, brand }).sort({ startedAt: -1 }).limit(10).lean(),
    ]);
    res.json({ success: true, phone, cards, rows: rows.reverse().map((r) => ({ role: r.role, text: r.content, at: r.createdAt, costUsd: r.costUsd })) });
  } catch (e) { fail(res, e); }
});

router.put('/sg/ai/settings', auth, async (req, res) => {
  try {
    const ai = bot().ai;
    const brand = req.aiBrand;
    const b = req.body || {};
    await ai.settings(true);   // makes the document on first use
    const set = { updatedBy: who(req) };
    if (b.mode !== undefined) {
      if (!['off', 'pilot', 'leads', 'app'].includes(String(b.mode))) return res.status(400).json({ success: false, message: 'mode must be off, pilot, leads or app' });
      set[brand + '.mode'] = String(b.mode);
    }
    if (b.pilot !== undefined) set[brand + '.pilot'] = String(b.pilot).split(/[\s,]+/).map((x) => U.key91(x)).filter((x) => /^91[6-9]\d{9}$/.test(x)).join(', ');
    if (b.statusTemplateId !== undefined) set[brand + '.statusTemplateId'] = String(b.statusTemplateId).replace(/\D+/g, '');
    if (b.appTemplateId !== undefined) set[brand + '.appTemplateId'] = String(b.appTemplateId).replace(/\D+/g, '');
    if (b.appPerDay !== undefined) set[brand + '.appPerDay'] = U.clampInt(b.appPerDay, 0, 200, 15);
    if (req.aiGlobal) {
      if (b.model !== undefined && /^[a-z0-9.\-]{3,40}$/i.test(String(b.model))) set.model = String(b.model);
      if (b.dailyUsd !== undefined) set.dailyUsd = Math.max(0, Math.min(50, Number(b.dailyUsd) || 0));
      if (b.followups !== undefined) set.followups = !!b.followups;
      if (b.leadsPerDay !== undefined) set.leadsPerDay = U.clampInt(b.leadsPerDay, 0, 500, 20);
      if (b.templatesPerDay !== undefined) set.templatesPerDay = U.clampInt(b.templatesPerDay, 0, 1000, 60);
      if (b.staffPhone !== undefined && /^91[6-9]\d{9}$/.test(U.key91(b.staffPhone))) set.staffPhone = U.key91(b.staffPhone);
      if (b.reportTemplateId !== undefined) set.reportTemplateId = String(b.reportTemplateId).replace(/\D+/g, '');
      if (b.assignTemplateId !== undefined) set.assignTemplateId = String(b.assignTemplateId).replace(/\D+/g, '');
      if (b.alertTemplateId !== undefined) set.alertTemplateId = String(b.alertTemplateId).replace(/\D+/g, '');
      if (b.reportHours !== undefined) set.reportHours = String(b.reportHours).split(/[\s,]+/).map(Number).filter((x) => Number.isInteger(x) && x >= 0 && x < 24).join(',');
    }
    await SgAiSettings.updateOne({ key: 'main' }, { $set: set });
    ai.invalidate();   // switched off: open cards just wait (every send path checks the mode first)
    res.json({ success: true });
  } catch (e) { fail(res, e); }
});

router.post('/sg/ai/start', auth, async (req, res) => {
  try {
    const { ai, aiWithBot } = bot();
    const r = await aiWithBot((b, s) => ai.start(b, s, req.body && req.body.phone, req.aiBrand, who(req)));
    res.json({ success: !!r.ok, ...r });
  } catch (e) { fail(res, e); }
});

router.post('/sg/ai/close', auth, async (req, res) => {
  try {
    const c = await SgAiLead.findOne({ _id: String((req.body && req.body.id) || ''), brand: req.aiBrand, closedAt: null }).lean();
    if (!c) return res.status(404).json({ success: false, message: 'no open lead' });
    await SgAiLead.updateOne({ _id: c._id }, { $set: { stage: 'lost', outcome: 'staff', closedAt: new Date(), nextFollowAt: null,
      summary: (String(c.summary || '') + '\n' + U.istToday() + ': stopped by ' + who(req) + ' (staff took over)').trim() } });
    res.json({ success: true });
  } catch (e) { fail(res, e); }
});

router.get('/sg/ai/lessons', auth, async (req, res) => {
  try {
    const rows = await SgAiLesson.find({ brand: { $in: req.aiGlobal ? ['all', req.aiBrand] : [req.aiBrand] } }).sort({ updatedAt: -1 }).lean();
    res.json({ success: true, rows: rows.map((r) => ({ id: String(r._id), brand: r.brand, kind: r.kind, situation: r.situation, reply: r.reply, active: r.active, createdBy: r.createdBy, updatedAt: r.updatedAt })) });
  } catch (e) { fail(res, e); }
});
router.post('/sg/ai/lessons', auth, async (req, res) => {
  try {
    const b = req.body || {};
    const reply = String(b.reply || '').trim().slice(0, 1500);
    if (!reply) return res.status(400).json({ success: false, message: 'Write the lesson (the answer / rule).' });
    const doc = { kind: b.kind === 'example' ? 'example' : 'rule', situation: String(b.situation || '').trim().slice(0, 500), reply,
      active: b.active === undefined ? true : !!b.active,
      brand: req.aiGlobal && b.brand === 'all' ? 'all' : req.aiBrand };
    if (b.id) {
      const r = await SgAiLesson.updateOne({ _id: String(b.id), brand: { $in: req.aiGlobal ? ['all', req.aiBrand] : [req.aiBrand] } }, { $set: doc });
      if (!r.matchedCount) return res.status(404).json({ success: false, message: 'no such lesson' });
    } else await SgAiLesson.create({ ...doc, createdBy: who(req) });
    res.json({ success: true });
  } catch (e) { fail(res, e); }
});
router.delete('/sg/ai/lessons/:id', auth, async (req, res) => {
  try {
    await SgAiLesson.deleteOne({ _id: String(req.params.id), brand: { $in: req.aiGlobal ? ['all', req.aiBrand] : [req.aiBrand] } });
    res.json({ success: true });
  } catch (e) { fail(res, e); }
});

router.post('/sg/ai/preview', auth, async (req, res) => {
  try {
    const b = req.body || {};
    const said = String(b.said || '').trim();
    if (!said) return res.status(400).json({ success: false, message: 'What does the customer say?' });
    const r = await bot().ai.preview(req.aiBrand, said, b.history, b.phone);
    res.json({ success: !!r.ok, ...r });
  } catch (e) { fail(res, e); }
});

router.get('/sg/ai/assist', auth, async (req, res) => {
  try {
    const kinds = bot().ai.assistKinds(req.aiBrand);
    const rows = await SgAiAssist.find({ brand: req.aiBrand }).sort({ _id: -1 }).limit(100).lean();
    res.json({ success: true, kinds: Object.entries(kinds).map(([k, v]) => ({ key: k, label: v[0] })),
      rows: rows.map((r) => ({ id: String(r._id), phone: r.phone, name: r.name, kind: r.kind, note: r.note, status: r.status, result: r.result, by: r.createdByName, at: r.createdAt, leadId: r.leadId })) });
  } catch (e) { fail(res, e); }
});
router.post('/sg/ai/assist', auth, async (req, res) => {
  try {
    const b = req.body || {};
    const phone = U.key91(b.phone);
    if (!/^91[6-9]\d{9}$/.test(phone)) return res.status(400).json({ success: false, message: 'Enter a valid 10-digit mobile number.' });
    const kinds = bot().ai.assistKinds(req.aiBrand);
    if (await SgAiAssist.exists({ phone, brand: req.aiBrand, status: 'queued' })) return res.status(409).json({ success: false, message: 'A request for this number is already waiting.' });
    await SgAiAssist.create({ brand: req.aiBrand, phone, name: String(b.name || '').trim().slice(0, 80), kind: kinds[b.kind] ? b.kind : 'other',
      note: String(b.note || '').trim().slice(0, 1000), status: 'queued', createdByName: who(req) });
    res.json({ success: true, message: 'Queued - the AI starts within a minute.' });
  } catch (e) { fail(res, e); }
});
router.post('/sg/ai/assist/:id/cancel', auth, async (req, res) => {
  try {
    const r = await SgAiAssist.updateOne({ _id: String(req.params.id), brand: req.aiBrand, status: 'queued' }, { $set: { status: 'cancelled', result: 'Cancelled by ' + who(req) } });
    res.json({ success: !!r.modifiedCount });
  } catch (e) { fail(res, e); }
});

module.exports = router;
