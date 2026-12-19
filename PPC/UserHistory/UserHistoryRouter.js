/**
 * User status history (owner request, 16 Dec 2026).
 *
 *   GET /PPC/PPC/user/status-history/:phone        (admin token required)
 *       ?clicks=1  also return every button click from the live activity log
 *
 * Read-only. Collects everything this backend knows about ONE phone number
 * from many collections and returns it as one timeline, oldest first:
 * first login, OTP logins, role choice, remarks, conversion, ban / report /
 * delete, app opens (per day), pages and actions on the site, properties
 * posted, tenant requirements, follow-ups, bills and payments, points.
 *
 * Used by the "History" button next to each phone on the admin
 * Login(OTP) report (/process/rp-user-history.js).
 */
'use strict';

const express = require('express');
const mongoose = require('mongoose');
const { requireAdmin } = require('../utils/adminAuth');

const router = express.Router();

const variants = (p) => [p, '+91' + p, '91' + p, Number(p)];
const inr = (v) => (v === undefined || v === null || v === '' ? '' : 'Rs ' + v);
const join = (...a) => a.filter((x) => x !== undefined && x !== null && x !== false && String(x).trim() !== '').join(' · ');

router.get('/user/status-history/:phone', requireAdmin, async (req, res) => {
  const phone = String(req.params.phone || '').replace(/\D/g, '').slice(-10);
  if (phone.length !== 10) return res.status(400).json({ success: false, message: 'Invalid phone' });
  const wantClicks = req.query.clicks === '1';
  const db = mongoose.connection.db;
  const V = variants(phone);
  const ev = [];
  const add = (at, type, title, detail, by) => {
    if (!at) return;
    const d = new Date(at);
    if (isNaN(d)) return;
    ev.push({ at: d, type, title, detail: detail || '', by: by || '' });
  };
  const find = (col, q, opt = {}) =>
    db.collection(col).find(q, opt).sort(opt.sort || { _id: 1 }).limit(opt.limit || 2000).toArray().catch(() => []);

  try {
    const [
      logins, opens, acts, views, props, delProps, bills, buyerBills, payBuyer, payPoints, ptx,
      fuOwner, fuBuyer, fuNoResp, fuVisitor, fuNotInt, fuRing, ras, contactsOut, contactsIn,
      offers, photoReq, addrReq, fcm, ai, planSel,
    ] = await Promise.all([
      find('userlogins', { phone: { $in: V } }),
      db.collection('userloginactivities').aggregate([
        { $match: { phone: { $in: V } } },
        { $group: {
          _id: { $dateToString: { format: '%Y-%m-%d', date: '$openedAt', timezone: '+05:30' } },
          n: { $sum: 1 }, first: { $min: '$openedAt' }, last: { $max: '$openedAt' } } },
      ]).toArray().catch(() => []),
      find('live_user_activity', wantClicks ? { phone: { $in: V } } : { phone: { $in: V }, action: { $ne: 'CLICK' } },
        { projection: { action: 1, label: 1, path: 1, device: 1, at: 1 }, sort: { at: -1 }, limit: 1500 }),
      db.collection('userinteractions').aggregate([
        { $match: { phoneNumber: { $in: V } } },
        { $group: {
          _id: { d: { $dateToString: { format: '%Y-%m-%d', date: '$viewTime', timezone: '+05:30' } }, f: '$viewedFile' },
          n: { $sum: 1 }, first: { $min: '$viewTime' } } },
      ]).toArray().catch(() => []),
      find('addmodels', { phoneNumber: { $in: V } }),
      find('deletedaddmodels', { phoneNumber: { $in: V } }),
      find('bills', { ownerPhone: { $in: V } }),
      find('buyerbills', { ownerPhone: { $in: V } }),
      find('paymentpayubuyers', { phone: { $in: V } }),
      find('pointspayus', { phone: { $in: V } }),
      find('pointstransactions', { phoneNumber: { $in: V } }),
      find('followups', { phoneNumber: { $in: V } }),
      find('followupbuyers', { phoneNumber: { $in: V } }),
      find('noresponsefollowups', { phoneNumber: { $in: V } }),
      find('visitorfollowups', { phoneNumber: { $in: V } }),
      find('notinterestedfollowups', { phoneNumber: { $in: V } }),
      find('ringfollowups', { phoneNumber: { $in: V } }),
      find('buyerassistances', { phoneNumber: { $in: V } }),
      find('contactlogs', { userPhone: { $in: V } }),
      find('contactlogs', { postedUserPhone: { $in: V } }),
      find('offers', { phoneNumber: { $in: V } }),
      find('photorequests', { requesterPhoneNumber: { $in: V } }),
      find('addressrequests', { requesterPhoneNumber: { $in: V } }),
      find('fcmtokens', { phoneNumber: { $in: V } }),
      find('ai_conversation', { phone: { $in: V } }),
      find('pointsplanselections', { phoneNumber: { $in: V } }),
    ]);

    // ---- login record (latest values + the dates kept on it) ----
    const u = logins[logins.length - 1] || null;
    logins.forEach((l, i) => {
      add(l.createdAt, 'login', i === 0 ? 'First login (account created)' : 'New OTP login (login #' + (i + 1) + ')', join(l.loginMode && 'via ' + l.loginMode, l.base && 'base ' + l.base, l.version && 'v' + l.version));
      if (l.loginDate && Math.abs(new Date(l.loginDate) - new Date(l.createdAt)) > 60000)
        add(l.loginDate, 'login', 'Latest OTP login', join('OTP ' + (l.otpStatus || ''), l.loginMode && 'via ' + l.loginMode));
      else if (l.otpStatus) add(new Date(new Date(l.createdAt).getTime() + 1), 'login', 'OTP ' + l.otpStatus, '');
      if (l.userRole) add(l.userRoleAt || l.updatedAt, 'role', 'Chose role: ' + (l.userRole === 'owner' ? 'Owner' : 'Tenant'), l.userRoleAt ? '' : '(date not saved)');
      if (l.userRoleWaAt) add(l.userRoleWaAt, 'whatsapp', 'WhatsApp template sent for role choice', '');
      if (l.baseSelectedDate) add(l.baseSelectedDate, 'login', 'City / base selected: ' + (l.base || ''), '');
      if (l.remarks) add(l.updateDate || l.updatedAt, 'remark', 'Remark set: ' + l.remarks, '', l.updatedBy);
      if (l.conversionDate) add(l.conversionDate, 'conversion', 'Conversion: ' + (l.conversion ? 'Yes' : 'No') + ' · ' + (l.conversionStatus || ''), '', l.conversionUpdatedBy);
      if (l.reportDate) add(l.reportDate, 'ban', 'Reported', l.issueDetails, l.reportedBy);
      if (l.unReportedDate) add(l.unReportedDate, 'ban', 'Un-reported', '', l.unReportedBy);
      if (l.bannedDate) add(l.bannedDate, 'ban', 'Banned', l.bannedReason, l.bannedBy);
      if (l.unBannedDate) add(l.unBannedDate, 'ban', 'Un-banned', '', l.unBannedBy);
      if (l.deletedDate) add(l.deletedDate, 'ban', 'Deleted', l.deleteReason, l.deletedBy);
      if (l.unDeletedDate) add(l.unDeletedDate, 'ban', 'Un-deleted', '', l.unDeletedBy);
      if (l.logoutDate) add(l.logoutDate, 'ban', 'Forced logout', '', l.loggedOutBy);
      if (l.revokedDate) add(l.revokedDate, 'ban', 'Forced logout revoked', '', l.unLoggedOutBy);
    });

    // ---- app opens: one line per day ----
    for (const o of opens) add(o.first, 'app', 'Opened the app' + (o.n > 1 ? ' ' + o.n + ' times' : ''), o.n > 1 ? 'last at ' + new Date(o.last).toISOString() : '');

    // ---- site activity ----
    for (const a of acts) add(a.at, a.action === 'CLICK' ? 'click' : 'activity', a.label || a.action, join(a.path, a.device));
    for (const v of views) add(v.first, 'activity', 'Viewed: ' + (v._id.f || '?') + (v.n > 1 ? ' (' + v.n + ' times)' : ''), '');

    // ---- properties ----
    for (const p of props) {
      add(p.createdAt, 'property', 'Property RP' + p.rentId + ' created', join(p.status, p.createdBy && 'by ' + p.createdBy, p.addedBy));
      if (p.planCreatedAt && Math.abs(new Date(p.planCreatedAt) - new Date(p.createdAt)) > 60000)
        add(p.planCreatedAt, 'property', 'Property RP' + p.rentId + ' plan started', '');
      if (p.isDeleted === true) add(p.deletedAt || p.deletionDate || p.updatedAt, 'property', 'Property RP' + p.rentId + ' removed', p.deletionReason || p.reason, p.deletedBy);
    }
    for (const p of delProps) add(p.deletedAt, 'property', 'Property RP' + p.rentId + ' permanently deleted', '', p.permanentDeletedBy);

    // ---- tenant requirements ----
    for (const r of ras) add(r.createdAt, 'property', 'Tenant requirement RA' + r.Ra_Id + ' posted',
      join(r.area, r.propertyType, (r.minPrice || r.maxPrice) && inr(r.minPrice) + ' - ' + inr(r.maxPrice), r.ra_status, r.addedBy));

    // ---- follow-ups ----
    const fu = (rows, kind) => rows.forEach((f) => add(f.createdAt || f.followupDate, 'followup',
      kind + ': ' + (f.followupStatus || '') + (f.followupType ? ' (' + f.followupType + ')' : ''),
      join(f.remarks, f.followupDate && 'next ' + new Date(f.followupDate).toISOString().slice(0, 10), f.rentId && 'RP' + f.rentId, f.Ra_Id && f.Ra_Id !== 'N/A' && 'RA' + f.Ra_Id),
      f.adminName));
    fu(fuOwner, 'Owner follow-up');
    fu(fuBuyer, 'Tenant follow-up');
    fu(fuNoResp, 'No-response follow-up');
    fu(fuVisitor, 'Visitor follow-up');
    fu(fuNotInt, 'Not-interested follow-up');
    fu(fuRing, 'Ring follow-up');

    // ---- bills & payments ----
    for (const b of bills) add(b.createdAt, 'payment', 'Owner bill ' + (b.billNo || '') + ' · ' + (b.planName || '') + ' · ' + inr(b.netAmount),
      join(b.paymentType, b.rentId && 'RP' + b.rentId), b.billCreatedBy || b.adminName);
    for (const b of buyerBills) add(b.createdAt, 'payment', 'Tenant bill ' + (b.billNo || '') + ' · ' + (b.planName || '') + ' · ' + inr(b.netAmount),
      join(b.paymentType, b.Ra_Id && 'RA' + b.Ra_Id), b.billCreatedBy || b.adminName);
    for (const p of payBuyer) add(p.createdAt, 'payment', 'PayU payment ' + inr(p.amount) + ' · ' + (p.status || ''), join(p.planName, p.payustatususer));
    for (const p of payPoints) add(p.createdAt, 'payment', 'Points purchase ' + inr(p.amount) + ' · ' + (p.status || ''), join(p.planName, p.points && p.points + ' points', p.payustatususer));
    for (const s of planSel) add(s.createdAt, 'payment', 'Selected points plan', join(s.planName, s.planId));
    for (const t of ptx) add(t.createdAt, 'points', 'Points ' + (t.type || '') + ' ' + (t.points || 0),
      join(t.reason, t.rentId && 'RP' + t.rentId, t.balanceAfter !== undefined && 'balance ' + t.balanceAfter));

    // ---- interactions with properties ----
    for (const c of contactsOut) add(c.contactedAt || c.createdAt, 'activity', 'Contacted owner of RP' + c.rentId, c.postedUserPhone);
    for (const c of contactsIn) add(c.contactedAt || c.createdAt, 'activity', 'Their property RP' + c.rentId + ' was contacted', 'by ' + c.userPhone);
    for (const o of offers) add(o.createdAt || o.offerDate, 'activity', 'Raised offer on RP' + o.rentId, join(inr(o.offeredPrice), o.status));
    for (const p of photoReq) add(p.createdAt, 'activity', 'Requested photos of RP' + p.rentId, p.status);
    for (const a of addrReq) add(a.createdAt, 'activity', 'Requested address of RP' + a.rentId, a.status);
    for (const f of fcm) add(f.createdAt, 'app', 'App notifications enabled', f.platform || f.device);
    for (const c of ai) add(c.createdAt, 'activity', 'AI assistant chat', c.lastMessageAt && 'last message ' + new Date(c.lastMessageAt).toISOString());

    // Each OTP login is its own record and repeats role/remark: drop exact repeats.
    const seen = new Set();
    const out = ev.sort((a, b) => a.at - b.at).filter((e) => {
      const k = Math.floor(e.at / 1000) + '|' + e.type + '|' + e.title + '|' + e.detail + '|' + e.by;
      if (seen.has(k)) return false;
      seen.add(k);
      return true;
    });
    const user = u && {
      phone: u.phone, otpStatus: u.otpStatus, loginMode: u.loginMode, status: u.status,
      userRole: u.userRole, remarks: u.remarks, conversion: u.conversion, conversionStatus: u.conversionStatus,
      base: u.base, createdAt: u.createdAt, loginDate: u.loginDate,
    };
    res.json({ success: true, phone, user, logins: logins.length, count: out.length, events: out });
  } catch (e) {
    console.error('[status-history]', e && e.message);
    res.status(500).json({ success: false, message: 'Could not load history' });
  }
});

module.exports = router;
