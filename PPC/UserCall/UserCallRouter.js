// User call log routes (added 15 Dec 2026; ported from Pondy Property).
//
// Callers:
//   website  Components/MyCalledList.jsx:87   GET   /user-call/property-owner/:phone  (plain array)
//            Components/MyCalledList.jsx:113  PATCH /user-call/soft-delete/:id
//            Components/MyCalledList.jsx:126  PATCH /user-call/undo-delete/:id
//            Components/TabsPage.jsx:214      GET   /user-call/property-owner/:phone/count -> data.count
//   admin    GetUserCalledList.jsx:16         GET   /get-all-user-call  (plain array, reads rentId)
//            GetUserCalledList.jsx:52/60/71   PATCH soft-delete / undo-delete,
//                                             DELETE /user-call/permanent-delete/:id
//
// A call is recorded by the EXISTING POST /contact-send-property
// (Details/DetailRouter.js) as a ContactLog row: rentId = the property,
// userPhone = the tenant / buyer side, postedUserPhone = the owner side.
// /user-call/property-owner/:phone = the properties whose owner the signed-in
// user was in a call with (userPhone = :phone), own listings left out.
// ContactLog is only READ here; remove/undo state is kept in the new
// rp_user_call_flags collection (RpUserCallFlagModel.js).
const express = require('express');
const mongoose = require('mongoose');
const AddModel = require('../AddModel');
const ContactLog = require('../ContactLog');
const RpUserCallFlag = require('./RpUserCallFlagModel');
const { baseFilter } = require('../utils/baseFilter');
const { getScopedBase } = require('../utils/baseScope');
const { verifyAdminTokenString } = require('../utils/adminAuth');

const router = express.Router();

// Property fields the website card (MyCalledList.jsx) and admin table read.
const PROPERTY_FIELDS =
  'rentId phoneNumber ownerName photos rentalAmount rentType propertyMode propertyType postedBy ' +
  'nagar area city district state totalArea areaUnit bedrooms facing ownership ' +
  'bestTimeToCall status views';

// ── helpers ────────────────────────────────────────────────────────────────
function last10(phone) {
  return String(phone == null ? '' : phone).replace(/\D/g, '').slice(-10);
}

// The three stored shapes (+91…, 91…, bare 10 digits).
function phoneVariants(phone) {
  const d = last10(phone);
  return d.length === 10 ? ['+91' + d, '91' + d, d] : [];
}

// Optional admin token: absent = allowed (the user website also calls these);
// present but forged/expired = 401 like requireAdmin. Takes the FIRST Bearer
// token, because the admin app can send "Bearer t, Bearer t" (see
// utils/adminAuth.js requireAdmin).
function optionalAdmin(req, res, next) {
  const header = String(req.headers.authorization || '');
  const m = header.match(/Bearer\s+([^,\s]+)/i);
  if (!m) return next();
  const payload = verifyAdminTokenString(m[1]);
  if (!payload) {
    return res.status(401).json({ success: false, code: 'TOKEN_INVALID', message: 'Please log in again.' });
  }
  req.admin = payload;
  return next();
}

function scopeActive() {
  return Object.keys(baseFilter(getScopedBase())).length > 0;
}

async function loadFlags(ids) {
  if (!ids.length) return new Map();
  const flags = await RpUserCallFlag.find({ sourceId: { $in: ids } }).lean();
  return new Map(flags.map((f) => [f.sourceId, f]));
}

async function loadProperties(rentIds) {
  const ids = [...new Set(rentIds.filter((n) => Number.isFinite(n)))];
  if (!ids.length) return new Map();
  const props = await AddModel.find({ rentId: { $in: ids } }, PROPERTY_FIELDS).lean();
  return new Map(props.map((p) => [Number(p.rentId), p]));
}

// Normalised call entries (one per ContactLog row) for one caller, or for all.
async function loadCallEntries(variants) {
  const filter = variants ? { userPhone: { $in: variants } } : {};
  const logs = await ContactLog.find(filter).lean();

  const entries = logs.map((l) => ({
    id: String(l._id),
    rentId: Number(l.rentId),
    callerPhone: l.userPhone,
    ownerPhone: l.postedUserPhone,
    status: l.status || 'contactSend',
    date: l.contactedAt || l.createdAt,
    createdAt: l.createdAt || l.contactedAt,
    updatedAt: l.updatedAt || l.createdAt || l.contactedAt,
  }));

  const flags = await loadFlags(entries.map((e) => e.id));
  return entries
    .map((e) => {
      const f = flags.get(e.id);
      return { ...e, purged: !!(f && f.purged), isDeleted: !!(f && f.isDeleted) };
    })
    .filter((e) => !e.purged);
}

const ts = (d) => (d ? new Date(d).getTime() || 0 : 0);

// One row per property (latest call), merged with the property's details.
async function buildUserRows(phone) {
  const entries = await loadCallEntries(phoneVariants(phone));

  const latest = new Map(); // rentId -> { entry, count }
  entries.forEach((e) => {
    if (!Number.isFinite(e.rentId)) return;
    const cur = latest.get(e.rentId);
    if (!cur) latest.set(e.rentId, { entry: e, count: 1 });
    else {
      cur.count += 1;
      if (ts(e.createdAt) > ts(cur.entry.createdAt)) cur.entry = e;
    }
  });

  const props = await loadProperties([...latest.keys()]);
  const me = last10(phone);
  const rows = [];
  latest.forEach(({ entry, count }, rentId) => {
    const p = props.get(rentId);
    if (!p) return; // property gone (or outside the active city base)
    const ownerPhone = p.phoneNumber || entry.ownerPhone || '';
    if (last10(ownerPhone) === me) return; // own listing, not a call with an owner
    rows.push({
      ...p,
      propertyId: p._id,
      _id: entry.id, // the id soft-delete / undo-delete take
      rentId: p.rentId,
      ppcId: p.rentId, // the card prints "PUC- {property.ppcId}"
      phoneNumber: ownerPhone, // card shows the owner's number
      ownerPhoneNumber: ownerPhone,
      interestedUser: ownerPhone, // MyCalledList builds tel: from this
      callerPhoneNumber: entry.callerPhone,
      status: entry.status,
      date: entry.date,
      createdAt: entry.createdAt,
      updatedAt: entry.updatedAt,
      isDeleted: entry.isDeleted,
      callCount: count,
      source: 'contactLog',
    });
  });
  rows.sort((a, b) => ts(b.createdAt) - ts(a.createdAt));
  return rows;
}

// ── user routes ────────────────────────────────────────────────────────────
router.get('/user-call/property-owner/:phone/count', async (req, res) => {
  try {
    if (last10(req.params.phone).length !== 10) {
      return res.status(400).json({ message: 'A valid phone number is required', count: 0 });
    }
    const rows = await buildUserRows(req.params.phone);
    const count = rows.filter((r) => !r.isDeleted).length;
    return res.status(200).json({ message: 'Call count fetched', count });
  } catch (err) {
    return res.status(500).json({ message: 'Error fetching call count', error: err.message });
  }
});

router.get('/user-call/property-owner/:phone', async (req, res) => {
  try {
    if (last10(req.params.phone).length !== 10) {
      return res.status(400).json({ message: 'A valid phone number is required' });
    }
    // Plain array: MyCalledList.jsx does response.data.sort(...). Removed rows
    // are included (isDeleted: true) because its "Removed" tab lists them.
    return res.status(200).json(await buildUserRows(req.params.phone));
  } catch (err) {
    return res.status(500).json({ message: 'Error fetching called properties', error: err.message });
  }
});

function flagRoute(update, message) {
  return async (req, res) => {
    try {
      const { id } = req.params;
      if (!mongoose.Types.ObjectId.isValid(id) || !/^[0-9a-fA-F]{24}$/.test(id)) {
        return res.status(400).json({ message: 'Invalid call id' });
      }
      if (!(await ContactLog.exists({ _id: id }))) {
        return res.status(404).json({ message: 'Call entry not found' });
      }
      const flag = await RpUserCallFlag.findOneAndUpdate(
        { sourceId: String(id) },
        { $set: { source: 'contactLog', ...update() } },
        { new: true, upsert: true, setDefaultsOnInsert: true }
      ).lean();
      return res.status(200).json({
        message,
        data: { _id: String(id), isDeleted: !!flag.isDeleted, purged: !!flag.purged },
      });
    } catch (err) {
      return res.status(500).json({ message: 'Error updating call entry', error: err.message });
    }
  };
}

router.patch(
  '/user-call/soft-delete/:id',
  optionalAdmin,
  flagRoute(() => ({ isDeleted: true, deletedAt: new Date() }), 'Call entry removed')
);
router.patch(
  '/user-call/undo-delete/:id',
  optionalAdmin,
  flagRoute(() => ({ isDeleted: false, restoredAt: new Date() }), 'Call entry restored')
);
// Admin "Permanent Delete": hides the row everywhere; the ContactLog row is kept.
router.delete(
  '/user-call/permanent-delete/:id',
  optionalAdmin,
  flagRoute(() => ({ purged: true, isDeleted: true, purgedAt: new Date() }), 'Call entry deleted')
);

// ── admin list ─────────────────────────────────────────────────────────────
// Plain array (GetUserCalledList.jsx: setCalls(data)), one row per call, with
// the column names the table reads (rentId, phoneNumber = caller, status,
// propertyPhoneNumber, propertyMode … date, createdAt, updatedAt, isDeleted).
router.get('/get-all-user-call', optionalAdmin, async (req, res) => {
  try {
    const entries = await loadCallEntries(null);
    const props = await loadProperties(entries.map((e) => e.rentId));
    const scoped = scopeActive();
    const rows = [];
    entries.forEach((e) => {
      const p = props.get(e.rentId);
      if (scoped && !p) return; // outside the admin's active city base
      const pr = p || {};
      rows.push({
        _id: e.id,
        rentId: Number.isFinite(e.rentId) ? e.rentId : null,
        ppcId: Number.isFinite(e.rentId) ? e.rentId : null,
        phoneNumber: e.callerPhone,
        status: e.status,
        propertyPhoneNumber: pr.phoneNumber || e.ownerPhone || '',
        propertyMode: pr.propertyMode,
        propertyType: pr.propertyType,
        postedBy: pr.postedBy,
        area: pr.area,
        city: pr.city,
        district: pr.district,
        state: pr.state,
        bestTimeToCall: pr.bestTimeToCall,
        areaUnit: pr.areaUnit,
        totalArea: pr.totalArea,
        bedrooms: pr.bedrooms,
        facing: pr.facing,
        ownership: pr.ownership,
        date: e.date,
        createdAt: e.createdAt,
        updatedAt: e.updatedAt,
        isDeleted: e.isDeleted,
        source: 'contactLog',
      });
    });
    rows.sort((a, b) => ts(b.createdAt) - ts(a.createdAt));
    return res.status(200).json(rows);
  } catch (err) {
    return res.status(500).json({ message: 'Error fetching call entries', error: err.message });
  }
});

module.exports = router;
