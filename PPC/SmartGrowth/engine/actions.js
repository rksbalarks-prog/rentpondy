// Communication > WhatsApp > Action Messages — what an owner or tenant is told
// on WhatsApp when something happens to their own listing or requirement,
// from the website and the app alike (both write the same collections, and
// this watches the collections).
//
// PM_Matri_Admin's actions were matrimony events (interest, shortlist, profile
// view, horoscope request...). Rent Pondy's are in CATALOGUE below. Each one:
// on/off, the template, its own allowance per person per day, the Status
// wording, and which value fills each of the template's blanks.
//
// ONCE PER EVENT. Every send is claimed in sg_send_logs under a unique key
// ('act:<action>:<what happened>') before it goes, so two ticks, a restart or
// a re-scan never tell anybody the same thing twice. A second view by the
// same tenant is the same key — each pair is told once.
//
// NEVER HISTORY. The first time an action is switched on it only records
// where "now" is (and, for the state ones, which listings are already in that
// state) and sends nothing: switching on "Listing approved" must not message
// every owner whose listing was ever approved. Nothing older than
// MAX_AGE_HOURS is sent either way.

const { SgSettings, SgSendLog } = require('../models');
const { sendTemplate } = require('../sender');
const { limit, blocks, health } = require('../guards');
const tpl = require('../templates');
const { runnerAllowed, runnerWhy } = require('./pace');
const sg = require('../client');
const U = require('../util');

const AddModel = require('../../AddModel');
const BuyerAssistance = require('../../BuyerAssistance/BuyerAssistanceModel');
const PhotoRequest = require('../../Photo/PhotoRequestModel');
const AddressRequest = require('../../AddressRequest/AddressRequestModel');
const Offer = require('../../Offer/OfferModel');
// Payment / plan-approval sources (owner + tenant, online PayU + office bill).
const PaymentPayU = require('../../PayU/PayUModel');            // owner online (rentId, phone)
const PaymentPayUBuyer = require('../../PayuBuyer/PayuBuyerModel'); // tenant online (Ra_Id, phone)
const Bill = require('../../CreateBill/BillModel');             // owner, office-billed (ownerPhone, rentId)
const BuyerBill = require('../../CreateBuyerBill/BuyerBillModel'); // tenant, office-billed (ownerPhone, Ra_Id)

const KIND = 'action';
const MAX_PER_RUN = 200;
const MAX_AGE_HOURS = 48;
const UTILITY_ONLY = true;

// Every action fills from these. {by} in a Status line is the other party's
// number, masked — an owner is told a tenant is interested, not who.
const FIELDS = {
  to_name: 'Their name',
  ref: 'Rent ID / RA ID ("Rent ID 1234")',
  rent_id: 'Rent ID (number only)',
  status: 'The Status line below',
  when_date: 'Date it happened (dd-mm-yyyy)',
  by_masked: 'The other person’s number, masked',
  price: 'Offered rent (offers only)',
  area: 'Area of the listing',
  plan: 'Plan name (payment approved)',
  amount: 'Amount paid (payment approved)',
};

// Matches the generic `rent_action_update` template's body order: {{1}} the
// status line, {{2}} the Rent/RA id, {{3}} the date.
const DEFAULT_VARS = { 1: 'status', 2: 'ref', 3: 'when_date' };

const CATALOGUE = {
  property_added:   { label: 'Listing added', help: 'The owner, when a property is added on the website, in the app, or keyed in singly by the office (User or Admin). Bulk-uploaded listings are left out so office lead lists are never messaged.', status: 'Your property was added and is waiting for approval', cap: 1 },
  property_approved:{ label: 'Listing approved', help: 'The owner, when their listing goes live (status Approved).', status: 'Your property is approved and now visible to tenants', cap: 1, state: 'active' },
  interest:         { label: 'Interest received', help: 'The owner, when a tenant sends interest in their listing. Once per tenant.', status: 'A tenant ({by}) is interested in your property', cap: 3 },
  contact_view:     { label: 'Contact viewed', help: 'The owner, when a tenant views their contact number. Once per tenant.', status: 'Your contact number was viewed by {by}', cap: 3 },
  shortlist:        { label: 'Shortlisted', help: 'The owner, when a tenant adds the listing to favourites. Once per tenant.', status: 'Your property was shortlisted by {by}', cap: 2 },
  photo_request:    { label: 'Photo request', help: 'The owner, when a tenant asks for photos of the listing.', status: 'A tenant ({by}) asked for photos of your property', cap: 2 },
  address_request:  { label: 'Address request', help: 'The owner, when a tenant asks for the address.', status: 'A tenant ({by}) asked for the address of your property', cap: 2 },
  offer:            { label: 'Offer raised', help: 'The owner, when a tenant offers a rent. {price} is the offer.', status: 'A tenant ({by}) offered Rs. {price} for your property', cap: 2 },
  report_notice:    { label: 'Listing reported', help: 'The owner, when their listing is reported. Never says who reported it — {by} is not filled here.', status: 'A report about your property was received and is under review', cap: 1, anonymous: true },
  property_expired: { label: 'Listing expired', help: 'The owner, when their listing expires.', status: 'Your property listing has expired — renew it to show it to tenants again', cap: 1, state: 'expired' },
  tenant_added:     { label: 'Tenant requirement added', help: 'The tenant, when a requirement is posted on the website, in the app, or by the office (User or Admin).', status: 'Your rental requirement was received — we will send you matching properties', cap: 1 },
  payment_approved: { label: 'Payment approved / plan active', help: 'The owner or tenant, when their plan payment is confirmed — paid online (PayU "paid") or billed/approved by the office. Free plans are left out.', status: 'Your payment is confirmed and your Rent Pondy plan is now active', cap: 1 },
};

const mask = (p) => { const k = U.key10(p); return k.length === 10 ? k.slice(0, 2) + 'XXXXXX' + k.slice(8) : ''; };
const ddmmyyyy = (d) => { const s = U.istToday(d ? new Date(d) : new Date()); const [y, m, dd] = s.split('-'); return dd + '-' + m + '-' + y; };

/** The saved configuration merged over the catalogue defaults, clamped. */
function config(saved) {
  const out = {};
  for (const [key, a] of Object.entries(CATALOGUE)) {
    const s = (saved && saved[key]) || {};
    out[key] = {
      key, label: a.label, help: a.help, anonymous: !!a.anonymous, state: a.state || null,
      on: !!s.on,
      template: String(s.template || '').trim(),
      cap: U.clampInt(s.cap === undefined ? a.cap : s.cap, 0, 20, a.cap),
      status: String(s.status === undefined || s.status === '' ? a.status : s.status).slice(0, 120),
      varMap: s.varMap && typeof s.varMap === 'object' ? s.varMap : { ...DEFAULT_VARS },
    };
  }
  return out;
}

function fill(spec, ev, a) {
  spec = String(spec || '');
  if (spec.startsWith('text:')) return spec.slice(5);
  switch (spec) {
    case 'to_name': return (String(ev.toName || '').trim().split(/\s+/)[0]) || 'there';
    case 'ref': return ev.rentId !== undefined && ev.rentId !== null ? 'Rent ID ' + ev.rentId : (ev.raId !== undefined ? 'RA ' + ev.raId : '');
    case 'rent_id': return ev.rentId !== undefined && ev.rentId !== null ? String(ev.rentId) : '';
    case 'status': return a.status.replace(/\{by\}/g, a.anonymous ? 'someone' : (mask(ev.by) || 'a tenant')).replace(/\{price\}/g, ev.price !== undefined ? String(ev.price) : '').replace(/\{rent_id\}/g, ev.rentId !== undefined ? String(ev.rentId) : '');
    case 'when_date': return ddmmyyyy(ev.at);
    case 'by_masked': return a.anonymous ? '' : mask(ev.by);
    case 'price': return ev.price !== undefined ? String(ev.price) : '';
    case 'area': return String(ev.area || '');
    case 'plan': return String(ev.plan || '');
    case 'amount': return (ev.amount !== undefined && ev.amount !== null && ev.amount !== '') ? String(ev.amount) : '';
    default: return '';
  }
}

// ── The events, per action ─────────────────────────────────────────────────
// Each answers [{ key, to, toName, rentId, raId, by, at, area, price }].

const propSel = 'phoneNumber ownerName rentId area city createdAt updatedAt status createdBy addedBy bulkUploadId';
const ev = (p, extra) => ({ to: p.phoneNumber, toName: p.ownerName, rentId: p.rentId, area: p.area || p.city || '', ...extra });

async function embedded(field, since, key) {
  const rows = await AddModel.find({ isDeleted: { $ne: true }, [field + '.date']: { $gte: since } }).select(propSel + ' ' + field).lean();
  const out = [];
  for (const p of rows) {
    for (const x of p[field] || []) {
      if (!x || !x.date || new Date(x.date) < since) continue;
      if (U.key10(x.phoneNumber) === U.key10(p.phoneNumber)) continue;   // the owner on their own listing
      out.push(ev(p, { key: key + ':' + p._id + ':' + U.key10(x.phoneNumber), by: x.phoneNumber, at: x.date }));
    }
  }
  return out;
}

async function byOwnerRequest(Model, since, key, extra) {
  const rows = await Model.find({ createdAt: { $gte: since }, postedUserPhoneNumber: { $nin: [null, ''] } }).lean();
  return rows.map((r) => ({
    key: key + ':' + r._id, to: r.postedUserPhoneNumber, rentId: r.rentId, area: r.area || r.city || '',
    by: r.requesterPhoneNumber || r.phoneNumber, at: r.createdAt, ...(extra ? extra(r) : {}),
  }));
}

const EVENTS = {
  // User or Admin single adds (createdBy/addedBy no longer restricted); bulk uploads stay excluded (office lead lists must not be messaged).
  property_added: async (since) => (await AddModel.find({ isDeleted: { $ne: true }, createdAt: { $gte: since }, bulkUploadId: { $in: [null, ''] } }).select(propSel).lean())
    .map((p) => ev(p, { key: 'property_added:' + p._id, at: p.createdAt })),
  property_approved: async (since) => (await AddModel.find({ isDeleted: { $ne: true }, status: 'active', updatedAt: { $gte: since } }).select(propSel).lean())
    .map((p) => ev(p, { key: 'property_approved:' + p._id, at: p.updatedAt })),
  property_expired: async (since) => (await AddModel.find({ isDeleted: { $ne: true }, status: 'expired', updatedAt: { $gte: since } }).select(propSel).lean())
    .map((p) => ev(p, { key: 'property_expired:' + p._id, at: p.updatedAt })),
  interest: (since) => embedded('interestRequests', since, 'interest'),
  contact_view: (since) => embedded('contactRequests', since, 'contact_view'),
  shortlist: (since) => embedded('favoriteRequests', since, 'shortlist'),
  report_notice: async (since) => (await embedded('reportProperty', since, 'report_notice')).map((e) => ({ ...e, key: e.key.split(':').slice(0, 2).join(':') + ':' + U.istToday(new Date(e.at)) })),
  photo_request: (since) => byOwnerRequest(PhotoRequest, since, 'photo_request'),
  address_request: (since) => byOwnerRequest(AddressRequest, since, 'address_request'),
  offer: (since) => byOwnerRequest(Offer, since, 'offer', (r) => ({ price: r.offeredPrice })),
  // Any poster (User or Admin); buyerassistances has no bulk-upload field, so nothing to exclude there.
  tenant_added: async (since) => (await BuyerAssistance.find({ isDeleted: { $ne: true }, createdAt: { $gte: since }, phoneNumber: { $nin: [null, ''] } }).lean())
    .map((t) => ({ key: 'tenant_added:' + t._id, to: t.phoneNumber, toName: t.tenantName || t.raName, raId: t.Ra_Id, area: t.area || t.city || '', at: t.createdAt })),
  // Payment approved / plan active — owner + tenant, online (PayU "paid") + office bill. One source per row;
  // the 1/day cap collapses a person who has both an online 'paid' row and a bill the same day.
  payment_approved: async (since) => {
    const out = [];
    for (const p of await PaymentPayU.find({ payustatususer: 'paid', removed: { $ne: true }, updatedAt: { $gte: since } }).lean())
      out.push({ key: 'payment_approved:opay:' + p._id, to: p.phone, toName: p.firstname, rentId: p.rentId, plan: p.planName, amount: p.amount, at: p.updatedAt });
    for (const p of await PaymentPayUBuyer.find({ payustatususer: 'paid', removed: { $ne: true }, updatedAt: { $gte: since } }).lean())
      out.push({ key: 'payment_approved:tpay:' + p._id, to: p.phone, toName: p.firstname, raId: p.Ra_Id, plan: p.planName, amount: p.amount, at: p.updatedAt });
    for (const b of await Bill.find({ createdAt: { $gte: since } }).lean())
      out.push({ key: 'payment_approved:obill:' + b._id, to: b.ownerPhone, rentId: b.rentId, plan: b.planName, amount: b.netAmount, at: b.createdAt });
    for (const b of await BuyerBill.find({ createdAt: { $gte: since } }).lean())
      out.push({ key: 'payment_approved:tbill:' + b._id, to: b.ownerPhone, raId: b.Ra_Id, plan: b.planName, amount: b.netAmount, at: b.createdAt });
    return out;
  },
};

/** For the state actions: which listings are already in that state, so switching on sends none of them. */
async function seedState(key, state) {
  const rows = await AddModel.find({ isDeleted: { $ne: true }, status: state }).select('phoneNumber').lean();
  const docs = rows.map((p) => ({ phone: U.key91(p.phoneNumber) || 'x', kind: KIND, eventKey: 'act:' + key + ':' + p._id, refId: key, status: 'skipped', detail: 'already ' + state + ' when switched on' }));
  for (let i = 0; i < docs.length; i += 1000) {
    try { await SgSendLog.insertMany(docs.slice(i, i + 1000), { ordered: false }); } catch (_) { /* duplicates are fine */ }
  }
  return docs.length;
}

async function usableTemplate(name) {
  if (!name) return { ok: false, why: 'no template chosen' };
  const t = await tpl.byName(name);
  if (!t) return { ok: false, why: '"' + name + '" is not an APPROVED template' };
  if (UTILITY_ONLY && String(t.category).toUpperCase() !== 'UTILITY') return { ok: false, why: '"' + name + '" is filed ' + t.category + ' — only UTILITY is sent' };
  return { ok: true, t };
}

async function sentTodayFor(phone, key) {
  return SgSendLog.countDocuments({ phone: U.key91(phone), kind: KIND, refId: key, status: 'sent', createdAt: { $gte: U.istDayStart() } });
}

/** One pass over every action that is switched on. */
async function run({ manual = false } = {}) {
  const log = [];
  const s = await sg.settings();
  if (!s.apiToken || !s.apiCode) return { sent: 0, log: ['No SmartGrowth credentials saved.'] };
  if (!manual && !runnerAllowed()) return { sent: 0, log: [runnerWhy()] };
  const doc = await sg.settingsDoc();
  if (!doc.actionEnabled) return { sent: 0, log: ['Action messages are switched off.'] };
  if (await health.isDown()) return { sent: 0, log: ['WhatsApp sending is stopped — action messages wait.'] };

  const cfg = config(doc.actionConfig);
  const marks = { ...(doc.actionMarks || {}) };
  const scanStart = new Date();
  const oldest = new Date(Date.now() - MAX_AGE_HOURS * 3600000);
  let sent = 0;
  let budget = MAX_PER_RUN;

  for (const a of Object.values(cfg)) {
    if (!a.on) continue;
    if (!marks[a.key]) {
      // First time on: note where now is, send nothing.
      if (a.state) log.push(a.label + ': ' + (await seedState(a.key, a.state)) + ' listing(s) already ' + a.state + ' — not messaged.');
      marks[a.key] = scanStart.toISOString();
      log.push(a.label + ': switched on — events from now on will be sent.');
      continue;
    }
    const use = await usableTemplate(a.template);
    if (!use.ok) { log.push(a.label + ': ' + use.why + ' — nothing sent.'); continue; }
    const since = new Date(Math.max(new Date(marks[a.key]).getTime() - 5 * 60000, oldest.getTime()));
    let events = [];
    try { events = await EVENTS[a.key](since); } catch (e) { log.push(a.label + ': ' + e.message); continue; }
    events = events.filter((e) => U.isMobile10(U.key10(e.to)) && (!e.at || new Date(e.at) >= oldest))
      .sort((x, y) => new Date(x.at || 0) - new Date(y.at || 0));
    let done = 0; let all = true;
    for (const e of events) {
      if (budget <= 0) { all = false; break; }
      const key = 'act:' + e.key;
      if (await SgSendLog.exists({ eventKey: key })) continue;
      const phone = U.key10(e.to);
      if (await blocks.isBlocked(phone)) { await limit.record(phone, KIND, { eventKey: key, refId: a.key, status: 'blocked', detail: 'asked us to stop', templateName: use.t.name }); continue; }
      const gate = await limit.check(phone, KIND);
      if (!gate.ok) { await limit.recordBlocked(phone, KIND, { eventKey: key, refId: a.key, templateName: use.t.name, campaignName: 'Action: ' + a.label, detail: 'daily action cap reached (' + gate.sent + ' of ' + gate.cap + ')' }); continue; }
      if (a.cap > 0 && (await sentTodayFor(phone, a.key)) >= a.cap) { await limit.recordBlocked(phone, KIND, { eventKey: key, refId: a.key, templateName: use.t.name, campaignName: 'Action: ' + a.label, detail: a.label + ' allowance of ' + a.cap + ' a day reached' }); continue; }
      const claimed = await limit.record(phone, KIND, { eventKey: key, refId: a.key, templateName: use.t.name, campaignName: 'Action: ' + a.label, status: 'sending' });
      if (!claimed) continue;
      const want = Number(use.t.variableCount) || 0;
      const vars = [];
      for (let i = 1; i <= want; i++) vars.push(fill(a.varMap[String(i)], e, a));
      const r = await sendTemplate({ templateId: use.t.id, campaignName: 'Action: ' + a.label, phones: ['91' + phone], bodyParams: vars });
      const msg = r.okSend ? r.msg : sg.message(r.data, r.code);
      await health.report(r.okSend, r.code, msg, r.error);
      if (!r.okSend && health.isAccountProblem(r.code, msg, r.error)) {
        // Not this event's fault: forget the claim so it goes when WhatsApp works again.
        await SgSendLog.deleteOne({ eventKey: key });
        log.push('WhatsApp is not working (' + msg + ') — stopped.');
        all = false;
        budget = 0;
        break;
      }
      await limit.finish(key, r.okSend ? 'sent' : 'failed', r.code, msg);
      if (r.okSend) { sent++; done++; }
      budget--;
    }
    if (all) marks[a.key] = scanStart.toISOString();
    if (done) log.push(a.label + ': ' + done + ' sent.');
  }
  await SgSettings.updateOne({ key: 'main' }, { $set: { actionMarks: marks, actionCheckedAt: new Date() } });
  return { sent, log };
}

async function todayByAction() {
  const rows = await SgSendLog.aggregate([
    { $match: { kind: KIND, createdAt: { $gte: U.istDayStart() }, status: { $ne: 'skipped' } } },
    { $group: { _id: { a: '$refId', s: '$status' }, n: { $sum: 1 } } },
  ]);
  const out = {};
  for (const r of rows) { (out[r._id.a] = out[r._id.a] || { sent: 0, blocked: 0, failed: 0 }); out[r._id.a][r._id.s] = (out[r._id.a][r._id.s] || 0) + r.n; }
  return out;
}

module.exports = { CATALOGUE, FIELDS, config, run, todayByAction, KIND, UTILITY_ONLY };
