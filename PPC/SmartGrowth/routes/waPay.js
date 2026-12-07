// WhatsApp > Register — the "Pay now" page for one plan.
//
//   GET /wa-pay/<ref>     (public: https://rentpondy.com/PPC/PPC/wa-pay/<ref>)
//
// The WhatsApp register bot (engine/registerBot.js) sends one card per plan;
// each card's "Pay now" opens this page. It does exactly what the app's own
// "Pay now" does — create the PayU payment row, hash it, post to PayU — and
// uses the APP'S success / failure URLs, so a successful payment activates the
// listing (owner, by rentId) or records the plan (tenant, by Ra_Id) through the
// very same code as a payment made in the app. A points pack (intent 'points')
// goes through the app's points payment instead, which credits the wallet.
//
// The ref is random and the plan, amount and listing come from sg_wa_pay, never
// from the URL — a link cannot be edited into a cheaper plan or someone else's
// listing. Each open makes a fresh txnid (PayU refuses a reused one), so a
// person who backs out can tap the same link again.
//
// PayU credentials: PAYU_KEY / PAYU_SALT in PPC/.env — the same names the
// Points and StayPlan payments read, same values as PayU/payu.controller.js.

const express = require('express');
const crypto = require('crypto');
const { SgWaPay } = require('../models');

const router = express.Router();

const PAYU_URL = 'https://secure.payu.in/_payment';
const LINK_DAYS = 3;
const SITE = 'https://rentpondy.com/PPC/PPC';
const URLS = {
  owner:  { surl: SITE + '/payu/success',       furl: SITE + '/payu/failure' },
  tenant: { surl: SITE + '/payu/success-buyer', furl: SITE + '/payu/failure-buyer' },
  // Points packs (owner, 7 Dec 2026: assistance plans and points are separate
  // products): the app's own points callbacks, which credit the wallet.
  points: { surl: SITE + '/payu/points-success', furl: SITE + '/payu/points-failure' },
};

const esc = (v) => String(v === undefined || v === null ? '' : v)
  .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');

function shell(title, inner) {
  return '<!doctype html><html lang="en"><head><meta charset="utf-8">' +
    '<meta name="viewport" content="width=device-width,initial-scale=1">' +
    '<title>' + esc(title) + ' — Rent Pondy</title>' +
    '<style>body{margin:0;font-family:system-ui,-apple-system,Segoe UI,Roboto,sans-serif;background:#f4f6f8;color:#1d2733;' +
    'display:flex;min-height:100vh;align-items:center;justify-content:center;padding:24px;box-sizing:border-box}' +
    '.c{background:#fff;border-radius:16px;box-shadow:0 6px 24px rgba(0,0,0,.08);padding:28px 24px;max-width:380px;width:100%;text-align:center}' +
    'h1{font-size:20px;margin:0 0 8px}p{margin:6px 0;color:#4a5866;line-height:1.45}.amt{font-size:28px;font-weight:700;color:#1d2733;margin:12px 0}' +
    'button{margin-top:16px;background:#2e7d32;color:#fff;border:0;border-radius:10px;padding:13px 22px;font-size:16px;font-weight:600;width:100%;cursor:pointer}' +
    '.s{font-size:12px;color:#8593a0;margin-top:14px}</style></head><body><div class="c">' + inner + '</div></body></html>';
}

function message(res, code, title, text) {
  res.status(code).type('html').send(shell(title, '<h1>' + esc(title) + '</h1><p>' + esc(text) + '</p><p class="s">Rent Pondy</p>'));
}

router.get('/wa-pay/:ref', async (req, res) => {
  res.set('Cache-Control', 'no-store');
  try {
    const ref = String(req.params.ref || '').toLowerCase().replace(/[^a-f0-9]/g, '');
    if (ref.length !== 32) return message(res, 404, 'Link not found', 'Please tap “Pay now” again in WhatsApp to get a fresh link.');

    const p = await SgWaPay.findOne({ ref });
    if (!p) return message(res, 404, 'Link not found', 'Please tap “Pay now” again in WhatsApp to get a fresh link.');
    if (Date.now() - new Date(p.createdAt).getTime() > LINK_DAYS * 86400000)
      return message(res, 410, 'Link expired', 'This payment link has expired. Please tap “Pay now” again in WhatsApp.');

    const key = String(process.env.PAYU_KEY || process.env.PAYU_MERCHANT_KEY || '').trim();
    const salt = String(process.env.PAYU_SALT || '').trim();
    if (!key || !salt) return message(res, 503, 'Payment unavailable', 'Online payment is not available right now. Our team will contact you.');

    const owner = p.intent === 'owner';
    const points = p.intent === 'points';
    if (points ? !(Number(p.points) > 0) : (owner ? !p.rentId : !p.raId))
      return message(res, 400, 'Cannot start payment', 'This link is missing its registration. Please contact Rent Pondy.');

    // PayU txnid: unique, ≤ 25 chars.
    const txnid = ('WA' + Date.now().toString(36) + crypto.randomBytes(4).toString('hex')).toUpperCase().slice(0, 25);
    const amount = String(p.amount);
    const productinfo = String(p.planName || 'Rent Pondy Plan').replace(/[|]/g, ' ');
    const firstname = (String(p.name || '').replace(/[^A-Za-z ]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 40)) || 'Customer';
    const email = String(process.env.WA_PAY_EMAIL || 'noreply@rentpondy.com').trim();
    const phone = String(p.phone || '').replace(/\D+/g, '').slice(-10);
    const hash = crypto.createHash('sha512')
      .update(`${key}|${txnid}|${amount}|${productinfo}|${firstname}|${email}|||||||||||${salt}`)
      .digest('hex');

    // The same payment row the app's "Pay now" writes, so the admin payment
    // pages and the app's success handler see it exactly as an app payment.
    if (points) {
      // The row the app's POST /payu/points-payment writes; /payu/points-success
      // reads planId + points from it and credits PointsBalance (by 10-digit phone).
      const { PointsPayU } = require('../../Points/PointsModel');
      await PointsPayU.create({
        txnid, status: 'process', amount, productinfo, firstname, email, phone,
        payustatususer: 'pay now', planName: p.planName, planId: p.planId,
        points: Number(p.points) || 0, payUdate: new Date().toISOString(),
      });
    } else if (owner) {
      const PaymentPayU = require('../../PayU/PayUModel');
      await PaymentPayU.create({
        txnid, status: 'process', amount, productinfo, firstname, email, phone,
        payustatususer: 'pay now', planName: p.planName, rentId: p.rentId, payUdate: new Date(),
      });
    } else {
      const PaymentPayUBuyer = require('../../PayuBuyer/PayuBuyerModel');
      await PaymentPayUBuyer.create({
        txnid, status: 'process', amount, productinfo, firstname, email, phone,
        payustatususer: 'pay now', planName: p.planName, payUdate: new Date().toISOString(), Ra_Id: p.raId,
      });
    }
    await SgWaPay.updateOne({ _id: p._id }, { $set: { status: 'opened', txnid, openedAt: new Date() } });

    const u = points ? URLS.points : (owner ? URLS.owner : URLS.tenant);
    const fields = { key, txnid, amount, productinfo, firstname, email, phone, surl: u.surl, furl: u.furl, service_provider: 'payu_paisa', hash };
    const inputs = Object.entries(fields).map(([k, v]) => '<input type="hidden" name="' + esc(k) + '" value="' + esc(v) + '">').join('');
    const what = points ? Number(p.points).toLocaleString('en-IN') + ' points' : (owner ? 'Property ID ' + p.rentId : 'Request ID ' + p.raId);

    res.type('html').send(shell('Pay ' + p.planName,
      '<h1>' + esc(p.planName) + '</h1><p>' + esc(what) + '</p>' +
      '<div class="amt">₹' + esc(Number(amount).toLocaleString('en-IN')) + '</div>' +
      '<p>Taking you to the secure PayU payment page…</p>' +
      '<form id="f" method="post" action="' + PAYU_URL + '">' + inputs +
      '<button type="submit">Continue to pay</button></form>' +
      '<p class="s">Secure payment by PayU · Rent Pondy</p>' +
      '<script>setTimeout(function(){document.getElementById("f").submit();},600);</script>'));
  } catch (e) {
    console.error('[wa-pay]', e.message);
    message(res, 500, 'Something went wrong', 'Please tap “Pay now” again in WhatsApp, or contact Rent Pondy.');
  }
});

module.exports = router;
