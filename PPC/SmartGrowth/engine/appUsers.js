// App / website users for the WhatsApp AI agent (owner, 18 Dec 2026: "rentpondy and
// pondyproperty - all new users, recently visited and more active users - start
// with OpenAI ... and report the staff 8122714364 who is willing, more active and
// ready to pay").
//
// Rent Pondy's people live in this server's own database (RentPondyPPC), Pondy
// Property's in AdminMoon on the same MongoDB - read through useDb, nothing is
// written there. Read-only helpers:
//
//   activity(brand, days)   phone10 -> { opens, actions, views, newAt, lastAt }
//   candidates(brand, opt)  who the AI may start with, best first (paid / banned /
//                           deleted / foreign / office numbers left out)
//   paidSet(brand)          every number that ever paid (online or office bill)
//   paidSince(brand, p, d)  did this number pay since d
//   payAttempts(brand, d)   started an online payment and did not finish (last d days)
//   nameOf(brand, p)        a first name from their listing / request, '' if none

const mongoose = require('mongoose');

const DAY = 86400000;
const PP_DB = String(process.env.PP_DB_NAME || 'AdminMoon');

function dbOf(brand) {
  const c = mongoose.connection;
  return brand === 'pp' ? c.useDb(PP_DB, { useCache: true }).db : c.db;
}
function k10(p) {
  const d = String(p === undefined || p === null ? '' : p).replace(/\D/g, '').replace(/^0+/, '');
  const k = d.length >= 10 ? d.slice(-10) : '';
  return /^[6-9]\d{9}$/.test(k) ? k : '';
}
const safe = async (fn, dflt = []) => { try { return await fn(); } catch (_) { return dflt; } };

async function officeSet() {
  const out = new Set();
  for (const f of ['../../utils/officeMobileMap', '/opt/pondy/ppcpondy-api/utils/officeMobileMap']) {
    try {
      const m = require(f);
      for (const v of Object.values(m || {})) if (Array.isArray(v)) v.forEach((p) => { const k = k10(p); if (k) out.add(k); });
    } catch (_) {}
  }
  return out;
}

async function activity(brand, days) {
  const db = dbOf(brand);
  const since = new Date(Date.now() - days * DAY);
  const m = new Map();
  const get = (k) => {
    let o = m.get(k);
    if (!o) { o = { phone: k, opens: 0, actions: 0, views: 0, newAt: null, lastAt: null }; m.set(k, o); }
    return o;
  };
  const seen = (o, at) => { if (at instanceof Date && (!o.lastAt || at > o.lastAt)) o.lastAt = at; };
  for (const r of await safe(() => db.collection('userloginactivities').find({ openedAt: { $gte: since } }).project({ phone: 1, openedAt: 1 }).toArray())) {
    const k = k10(r.phone); if (!k) continue; const o = get(k); o.opens++; seen(o, r.openedAt);
  }
  for (const r of await safe(() => db.collection('live_user_activity').find({ at: { $gte: since } }).project({ phone: 1, at: 1 }).toArray())) {
    const k = k10(r.phone); if (!k) continue; const o = get(k); o.actions++; seen(o, r.at);
  }
  for (const r of await safe(() => db.collection('userinteractions').find({ viewTime: { $gte: since } }).project({ phoneNumber: 1, userName: 1, viewTime: 1 }).toArray())) {
    const k = k10(r.phoneNumber || r.userName); if (!k) continue; const o = get(k); o.views++; seen(o, r.viewTime);
  }
  for (const r of await safe(() => db.collection('userlogins').find({ createdAt: { $gte: since } }).project({ phone: 1, createdAt: 1 }).toArray())) {
    const k = k10(r.phone); if (!k) continue; const o = get(k); o.newAt = r.createdAt; seen(o, r.createdAt);
  }
  return m;
}

const plural = (n, w) => n + ' ' + w + (n === 1 ? '' : 's');
const heavy = (o) => o.opens >= 3 || o.actions >= 10 || o.views >= 5;
const score = (o) => o.opens + o.actions / 5 + o.views / 2 + (o.newAt ? 5 : 0);

/** One line for the AI and the staff report: why this person was picked. */
function why(o) {
  const d = (x) => new Date(+x + 19800000).toISOString().slice(0, 10).split('-').reverse().join('-');
  const bits = [];
  if (o.newAt) bits.push('new sign-up ' + d(o.newAt));
  if (o.opens) bits.push(plural(o.opens, 'app open'));
  if (o.views) bits.push(plural(o.views, 'property view'));
  if (o.actions) bits.push(plural(o.actions, 'action'));
  if (o.lastAt) bits.push('last seen ' + d(o.lastAt));
  return (heavy(o) ? 'active user: ' : o.newAt ? 'new user: ' : 'recent visitor: ') + bits.join(', ');
}

async function paidSet(brand) {
  const db = dbOf(brand);
  const out = new Set();
  const add = (arr) => { for (const p of arr || []) { const k = k10(p); if (k) out.add(k); } };
  add(await safe(() => db.collection('paymentpayubuyers').distinct('phone', { payustatususer: 'paid' })));
  add(await safe(() => db.collection('pointspayus').distinct('phone', { payustatususer: 'paid' })));
  add(await safe(() => db.collection('paymentpayus').distinct('phone', { payustatususer: 'paid' })));
  add(await safe(() => db.collection('bills').distinct('ownerPhone')));
  add(await safe(() => db.collection('buyerbills').distinct('ownerPhone')));
  if (brand === 'rent') {
    const ids = await safe(() => db.collection('paymentpayus').distinct('rentId', { payustatususer: 'paid' }));
    if (ids.length) add(await safe(() => db.collection('addmodels').distinct('phoneNumber', { rentId: { $in: ids } })));
  }
  return out;
}

async function paidSince(brand, phone, since) {
  const k = k10(phone);
  if (!k) return false;
  const db = dbOf(brand);
  const rx = new RegExp(k + '$');
  const when = { $or: [{ updatedAt: { $gte: since } }, { createdAt: { $gte: since } }] };
  for (const c of ['paymentpayubuyers', 'pointspayus', 'paymentpayus']) {
    if (await safe(() => db.collection(c).findOne({ phone: rx, payustatususer: 'paid', ...when }, { projection: { _id: 1 } }), null)) return true;
  }
  for (const c of ['bills', 'buyerbills']) {
    if (await safe(() => db.collection(c).findOne({ ownerPhone: rx, ...when }, { projection: { _id: 1 } }), null)) return true;
  }
  if (brand === 'rent') {
    const ids = await safe(() => db.collection('addmodels').distinct('rentId', { phoneNumber: rx }));
    if (ids.length && await safe(() => db.collection('paymentpayus').findOne({ rentId: { $in: ids }, payustatususer: 'paid', ...when }, { projection: { _id: 1 } }), null)) return true;
  }
  return false;
}

/** phone10 -> { what, amount, at } for online payments started and not finished. */
async function payAttempts(brand, days) {
  const db = dbOf(brand);
  const since = new Date(Date.now() - days * DAY);
  const out = new Map();
  const paid = await paidSet(brand);
  for (const c of ['pointspayus', 'paymentpayubuyers', 'paymentpayus']) {
    const rows = await safe(() => db.collection(c).find({ createdAt: { $gte: since }, payustatususer: { $nin: ['paid', 'free'] } })
      .project({ phone: 1, planName: 1, productinfo: 1, amount: 1, createdAt: 1 }).toArray());
    for (const r of rows) {
      const k = k10(r.phone);
      if (!k || paid.has(k)) continue;
      const o = out.get(k);
      if (!o || r.createdAt > o.at) out.set(k, { what: String(r.planName || r.productinfo || c).slice(0, 40), amount: Number(r.amount) || 0, at: r.createdAt });
    }
  }
  return out;
}

async function nameOf(brand, phone) {
  const k = k10(phone);
  if (!k) return '';
  const db = dbOf(brand);
  const rx = new RegExp(k + '$');
  const pick = (v) => {
    const n = String(v || '').replace(/[^A-Za-z஀-௿ .]/g, ' ').replace(/\s+/g, ' ').trim();
    const first = n && n.length >= 2 ? n.split(' ')[0].slice(0, 20) : '';
    return /^(tenant|owner|user|test|buyer|seller|customer|mr|mrs|ms|sir|madam|na|nil|none|rent|pondy)\.?$/i.test(first) ? '' : first;
  };
  if (brand === 'rent') {
    const a = await safe(() => db.collection('addmodels').find({ phoneNumber: rx, ownerName: { $nin: [null, ''] } }).sort({ createdAt: -1 }).limit(1).next(), null);
    if (a && pick(a.ownerName)) return pick(a.ownerName);
    const t = await safe(() => db.collection('buyerassistances').find({ phoneNumber: rx }).sort({ createdAt: -1 }).limit(1).next(), null);
    if (t && pick(t.tenantName || t.raName)) return pick(t.tenantName || t.raName);
  } else {
    const t = await safe(() => db.collection('buyerassistances').find({ phoneNumber: rx }).sort({ createdAt: -1 }).limit(1).next(), null);
    if (t && pick(t.baName)) return pick(t.baName);
    const a = await safe(() => db.collection('addmodels').find({ phoneNumber: rx }).sort({ createdAt: -1 }).limit(1).next(), null);
    if (a && pick(a.ownerName || a.postedByName)) return pick(a.ownerName || a.postedByName);
  }
  return '';
}

/**
 * Who the AI may start with, best first: only people seen in the last visitDays
 * (owner, 18 Dec 2026: "only active last 48 hours, other leave it"); their last
 * activeDays only count for the score.
 */
async function candidates(brand, opt = {}) {
  const visitDays = opt.visitDays || 2, activeDays = opt.activeDays || 7;
  const act = await activity(brand, activeDays);
  if (!act.size) return [];
  const db = dbOf(brand);
  const keys = [...act.keys()];
  const bad = new Set();
  for (const r of await safe(() => db.collection('userlogins').find({ phone: { $in: keys.concat(keys.map((x) => '+91' + x)) } })
    .project({ phone: 1, status: 1, deletedDate: 1, bannedDate: 1, countryCode: 1 }).toArray())) {
    const k = k10(r.phone);
    const foreign = r.countryCode && !['+91', 'IN', '91'].includes(String(r.countryCode));
    if (k && (foreign || ['banned', 'deleted', 'reported'].includes(String(r.status)) || r.deletedDate || r.bannedDate)) bad.add(k);
  }
  const paid = await paidSet(brand);
  const office = await officeSet();
  const now = Date.now();
  const out = [];
  for (const o of act.values()) {
    if (bad.has(o.phone) || paid.has(o.phone) || office.has(o.phone)) continue;
    const isRecent = o.lastAt && +o.lastAt >= now - visitDays * DAY;
    if (!isRecent) continue;
    out.push({ ...o, phone91: '91' + o.phone, score: score(o), why: why(o), heavy: heavy(o) });
  }
  out.sort((a, b) => b.score - a.score || (+b.lastAt || 0) - (+a.lastAt || 0));
  return out;
}

/** What they have with us, in one line each: their listing and / or what they look for. */
async function wants(brand, phone) {
  const k = k10(phone);
  if (!k) return '';
  const db = dbOf(brand);
  const inr = (n) => 'Rs ' + Number(n).toLocaleString('en-IN');
  const num = (v) => Number(String(v === undefined || v === null ? '' : v).replace(/[^\d.]/g, '')) || 0;
  const who = { $in: [k, '91' + k, '+91' + k] };
  const bhk = (x) => (/^\d+$/.test(String(x.bedrooms || '')) && +x.bedrooms > 0 ? x.bedrooms + ' BHK' : '');
  const join = (a, sep) => a.map((x) => String(x || '').trim()).filter((x) => x && x !== '-').join(sep);
  const last = (c) => safe(() => db.collection(c).find({ phoneNumber: who, isDeleted: { $ne: true } }).sort({ createdAt: -1 }).limit(1).next(), null);
  const [a, t] = await Promise.all([last('addmodels'), last('buyerassistances')]);
  const out = [];
  if (t) {
    const lo = num(t.minPrice), hi = num(t.maxPrice);
    out.push((brand === 'pp' ? 'Buyer' : 'Tenant') + ' wants ' + join([
      join([bhk(t), t.propertyType], ' ') || 'property', join([t.area, t.city], ', '),
      lo || hi ? 'budget ' + (lo && hi ? inr(lo) + ' - ' + inr(hi) : inr(lo || hi)) : '', 'ID ' + (t.Ra_Id || t.ba_id || '-')], ', '));
  }
  if (a) {
    const price = num(brand === 'pp' ? a.price : a.rentalAmount);
    out.push((brand === 'pp' ? 'Seller' : 'Owner') + ' of ' + join([
      join([bhk(a), a.propertyType], ' ') || 'property', join([a.area, a.city], ', '),
      price ? (brand === 'pp' ? 'price ' : 'rent ') + inr(price) : '', 'ID ' + (a.rentId || a.ppcId || '-'), a.status === 'active' ? 'live' : 'not live yet'], ', '));
  }
  return out.join(' | ');
}

module.exports = { wants, plural, dbOf, k10, activity, candidates, paidSet, paidSince, payAttempts, nameOf, why, heavy, score, officeSet };
