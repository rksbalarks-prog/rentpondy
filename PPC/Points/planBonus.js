// ============================================================
// planBonus.js
// A paid TENANT ASSISTANCE plan also credits points (owner, 7 Dec 2026).
//
// Owner contacts are unlocked with points only (/points-deduct), so a tenant
// who paid for an assistance plan had to pay again for points. Each tenant
// plan (BuyerPlan) now carries `bonusPoints`, set in admin; when the plan is
// paid — PayU (app / website / WhatsApp link) or an offline bill — that many
// points are added to the tenant's wallet, once.
//
//   creditPlanBonus({ phone, planName, amount, key, source, payuTxnid })
//
//   key        what was paid: 'pay:<txnid>' or 'bill:<billId>'. Claimed in
//              points_plan_bonus (unique) BEFORE crediting, so the same
//              payment or bill can never be credited twice.
//   payuTxnid  when given, the payment is first confirmed with PayU itself
//              (verify_payment): the success callback is not signed-checked
//              and also answers GET, so it alone is not proof of payment.
//
// The credit is written like an admin adjustment: balance + totalEarned only
// (totalPaid is money spent on POINTS, untouched here) and a PointsTransaction
// with reason 'plan-bonus', NO txnId (so every ledger shows it as a credit with
// its note, not as a points "Purchase").
//
// Never throws: a bonus problem must not break a payment or a bill.
// ============================================================

const crypto = require('crypto');
const mongoose = require('mongoose');
const { PointsBalance, PointsTransaction } = require('./PointsModel');

const NOTE_PREFIX = 'PLAN-BONUS';

const ClaimSchema = new mongoose.Schema({
  key:         { type: String, required: true, unique: true },   // pay:<txnid> | bill:<billId>
  phoneNumber: { type: String, index: true },                    // 10 digits
  planId:      String,
  planName:    String,
  amount:      Number,                                           // ₹ paid for the plan
  points:      Number,
  source:      String,                                           // payu | bill | whatsapp | backfill
  status:      { type: String, default: 'claimed' },             // claimed | credited | failed
  balanceAfter: Number,
  error:       String,
}, { timestamps: true });

const PlanBonus = mongoose.models.PointsPlanBonus ||
  mongoose.model('PointsPlanBonus', ClaimSchema, 'points_plan_bonus');

const phone10 = (raw) => {
  const d = String(raw === undefined || raw === null ? '' : raw).replace(/\D+/g, '');
  const p = d.length > 10 ? d.slice(-10) : d;
  return /^[6-9]\d{9}$/.test(p) ? p : '';
};
const rupees = (v) => Number(String(v === undefined || v === null ? '' : v).replace(/[^\d.]/g, '')) || 0;

/** The tenant plan a payment / bill names: EXACT name only (no guessing). Of
 *  same-named plans, the one priced at what was paid, else the active one. */
async function planFor(planName, amount) {
  const name = String(planName || '').trim();
  if (!name) return null;
  const BuyerPlan = require('../BuyerPlan/BuyerModel');
  const rows = await BuyerPlan.find({ planName: name }).select('planName planAmount status bonusPoints').lean();
  if (!rows.length) return null;
  const paid = rupees(amount);
  return rows.find((p) => paid > 0 && rupees(p.planAmount) === paid) ||
         rows.find((p) => p.status === 'active') ||
         (rows.length === 1 ? rows[0] : null);
}

/** PayU's own word on a txnid: { ok, amount } — ok only for a captured payment. */
async function payuPaid(txnid) {
  const key = String(process.env.PAYU_KEY || '').trim();
  const salt = String(process.env.PAYU_SALT || '').trim();
  if (!key || !salt || !txnid) return { ok: false, why: 'no PayU credentials / txnid' };
  const axios = require('axios');
  const hash = crypto.createHash('sha512').update(`${key}|verify_payment|${txnid}|${salt}`).digest('hex');
  const body = new URLSearchParams({ key, command: 'verify_payment', var1: String(txnid), hash }).toString();
  const r = await axios.post('https://info.payu.in/merchant/postservice?form=2', body,
    { headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, timeout: 20000 });
  const d = r.data && r.data.transaction_details && r.data.transaction_details[txnid];
  if (!d) return { ok: false, why: 'PayU does not know this txnid' };
  return { ok: String(d.status) === 'success', amount: rupees(d.amt), why: 'PayU status ' + d.status };
}

/**
 * Credit a paid tenant plan's bonus points, once per `key`.
 * -> { credited, points, balance, reason }   (never throws)
 */
async function creditPlanBonus({ phone, planName, amount, key, source, payuTxnid } = {}) {
  try {
    const ph = phone10(phone);
    if (!ph) return { credited: false, reason: 'no valid phone' };
    if (!key) return { credited: false, reason: 'no key' };

    const plan = await planFor(planName, amount);
    const pts = plan ? Math.floor(Number(plan.bonusPoints) || 0) : 0;
    if (!plan) return { credited: false, reason: 'no tenant plan named "' + planName + '"' };
    if (pts <= 0) return { credited: false, reason: 'plan has no bonus points' };

    const before = await PlanBonus.findOne({ key }).lean();
    if (before && before.status !== 'failed') {
      return { credited: false, already: true, points: before.points, balance: before.balanceAfter, reason: 'already credited' };
    }

    let paidAmount = rupees(amount);
    if (payuTxnid) {
      const v = await payuPaid(payuTxnid);
      if (!v.ok) return { credited: false, reason: 'not confirmed by PayU (' + v.why + ')' };
      paidAmount = v.amount || paidAmount;
    }

    // Claim first — the unique key is what makes this once-only.
    try {
      if (before) {
        const re = await PlanBonus.updateOne({ key, status: 'failed' }, { $set: { status: 'claimed', error: '' } });
        if (!re.modifiedCount) return { credited: false, already: true, reason: 'already credited' };
      } else {
        await PlanBonus.create({
          key, phoneNumber: ph, planId: String(plan._id), planName: plan.planName,
          amount: paidAmount, points: pts, source: source || '',
        });
      }
    } catch (e) {
      if (e && e.code === 11000) return { credited: false, already: true, reason: 'already credited' };
      throw e;
    }

    try {
      const updated = await PointsBalance.findOneAndUpdate(
        { phoneNumber: ph },
        { $inc: { balance: pts, totalEarned: pts }, $set: { lastActivityAt: new Date() }, $setOnInsert: { phoneNumber: ph } },
        { new: true, upsert: true, setDefaultsOnInsert: true }
      );
      await PointsTransaction.create({
        phoneNumber: ph, type: 'credit', points: pts, balanceAfter: updated.balance,
        planId: String(plan._id), planName: plan.planName, reason: 'plan-bonus',
        note: `${NOTE_PREFIX} | ${plan.planName} | ${key}`, amount: paidAmount || null,
      });
      await PlanBonus.updateOne({ key }, { $set: { status: 'credited', balanceAfter: updated.balance } });
      console.log(`[plan-bonus] +${pts} points to ${ph} for ${plan.planName} (${key})`);
      return { credited: true, points: pts, balance: updated.balance, reason: 'credited' };
    } catch (e) {
      await PlanBonus.updateOne({ key }, { $set: { status: 'failed', error: String(e.message || e).slice(0, 300) } }).catch(() => {});
      throw e;
    }
  } catch (e) {
    console.error('[plan-bonus]', key, e.message);
    return { credited: false, reason: 'error: ' + e.message };
  }
}

/** What was credited for a key, if anything: { points, balanceAfter } | null. */
async function bonusOf(key) {
  try {
    const row = await PlanBonus.findOne({ key, status: 'credited' }).select('points balanceAfter').lean();
    return row || null;
  } catch (_) { return null; }
}

module.exports = { creditPlanBonus, bonusOf, planFor, PlanBonus, NOTE_PREFIX };
