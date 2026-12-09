/**
 * Stay Finder (owner, 9 Dec 2026): "use the Google Places API we have in PM,
 * but only the tourist-place property" — finds hotels, resorts, guest houses,
 * homestays, villas, hostels and cottages around Pondicherry with the official
 * Google Places API (New) Text Search, the same key as PM's Places Finder
 * (GOOGLE_PLACES_KEY in .env), and lets the admin import them into
 * "Place To Stay" (WhiteTown) as HIDDEN listings to check, add photos and
 * prices, then show.
 *
 * Only stays: every request asks Google for includedType "lodging" with strict
 * type filtering, inside a box around Pondicherry + Auroville; permanently
 * closed places are dropped.
 *
 * Cost: one request = one page of up to 20 places ("Text Search Enterprise";
 * free 7,000 a month on India billing, shared with PM). A search fetches at
 * most 3 pages; the same type + area is not searched again within 30 days
 * unless forced; requests per month are capped (platformsettings.stayFinderCap).
 * Photos are NOT fetched (dearer + Google's storage terms).
 *
 * Collections: stayfinderplaces (one per Google place), stayfindersearches (log).
 * Routes (admin token, mounted under /PPC):
 *   GET  /stay-finder/options
 *   GET  /stay-finder/status
 *   POST /stay-finder/search            { type, area, force? }
 *   GET  /stay-finder/places            ?status=new|imported|skipped|all&q=&page=
 *   POST /stay-finder/import            { ids: [..], edits: { id: { phone, pincode, area, street, stayType } } }
 *   POST /stay-finder/skip              { ids: [..], undo? }
 *   GET  /stay-finder/export.csv        ?status=
 */
const express = require('express');
const mongoose = require('mongoose');
const { requireAdmin } = require('../utils/adminAuth');
const { getSettings } = require('../PlatformConfig/PlatformConfigRouter');
const WhiteTown = require('../WhiteTown/WhiteTownModel');

const ENDPOINT = 'https://places.googleapis.com/v1/places:searchText';
const FIELDS = [
  'places.id', 'places.displayName', 'places.formattedAddress', 'places.shortFormattedAddress',
  'places.addressComponents', 'places.location', 'places.primaryType', 'places.primaryTypeDisplayName',
  'places.types', 'places.nationalPhoneNumber', 'places.internationalPhoneNumber', 'places.websiteUri',
  'places.googleMapsUri', 'places.rating', 'places.userRatingCount', 'places.businessStatus',
  'places.regularOpeningHours', 'nextPageToken',
].join(',');
const PAGES = 3;          // Google stops at 60 results (3 x 20) per query
const RERUN_DAYS = 30;
// Pondicherry town, Auroville, Kottakuppam, Ariyankuppam and the beaches.
const AREA_BOX = { low: { latitude: 11.80, longitude: 79.65 }, high: { latitude: 12.10, longitude: 79.90 } };

// The kinds of tourist stay the admin can search. `label` doubles as the
// stayType of an imported listing when Google's own type is plain "hotel".
const TYPES = {
  all:      { label: 'All tourist stays', words: 'hotels resorts guest houses homestays' },
  hotel:    { label: 'Hotel', words: 'hotels' },
  resort:   { label: 'Resort', words: 'beach resorts' },
  guest:    { label: 'Guest House', words: 'guest houses' },
  homestay: { label: 'Homestay', words: 'homestays' },
  villa:    { label: 'Villa', words: 'villas and service apartments' },
  boutique: { label: 'Boutique Stay', words: 'heritage boutique hotels' },
  hostel:   { label: 'Hostel', words: 'backpacker hostels' },
  cottage:  { label: 'Cottage', words: 'cottages and farm stays' },
};
const AREAS = [
  'Pondicherry', 'White Town', 'Heritage Town', 'Promenade Beach', 'Auroville', 'Serenity Beach',
  'Kottakuppam', 'Veerampattinam', 'Paradise Beach Chunnambar', 'Ariyankuppam', 'Lawspet',
  'Muthialpet', 'Reddiarpalayam', 'Villianur', 'Bahour', 'Moolakulam',
];

// Google's primary type -> our stayType (null = use the searched type's label).
const PRIMARY_TO_STAY = {
  resort_hotel: 'Resort',
  guest_house: 'Guest House',
  bed_and_breakfast: 'Homestay',
  private_guest_room: 'Homestay',
  hostel: 'Hostel',
  cottage: 'Cottage',
  farmstay: 'Cottage',
  campground: 'Camp Stay',
  camping_cabin: 'Camp Stay',
};

const placeSchema = new mongoose.Schema(
  {
    placeId: { type: String, required: true, unique: true },
    name: String,
    primaryType: String,
    primaryTypeLabel: String,
    types: [String],
    stayType: String,
    address: String,
    shortAddress: String,
    street: String,
    area: String,
    city: String,
    state: String,
    pincode: String,
    phone: String,          // 10 digits when Google has an Indian mobile/landline we can store
    phoneRaw: String,
    website: String,
    mapsUri: String,
    lat: Number,
    lng: Number,
    rating: Number,
    ratingCount: Number,
    businessStatus: String,
    openingHours: String,
    searchType: String,
    searchArea: String,
    status: { type: String, enum: ['new', 'imported', 'skipped'], default: 'new', index: true },
    importedPropertyId: String,
    importedAt: Date,
    importedBy: String,
    lastSeenAt: Date,
  },
  { timestamps: true }
);
const StayFinderPlace =
  mongoose.models.StayFinderPlace || mongoose.model('StayFinderPlace', placeSchema);

const searchSchema = new mongoose.Schema(
  {
    type: String,
    area: String,
    query: String,
    requests: Number,
    results: Number,
    newPlaces: Number,
    error: String,
    by: String,
  },
  { timestamps: true }
);
const StayFinderSearch =
  mongoose.models.StayFinderSearch || mongoose.model('StayFinderSearch', searchSchema);

const adminName = (req) =>
  String((req.admin && req.admin.name) || req.headers['x-admin-name'] || 'Admin').slice(0, 80);

const monthStart = () => {
  const d = new Date();
  return new Date(d.getFullYear(), d.getMonth(), 1);
};

async function monthUsed() {
  const r = await StayFinderSearch.aggregate([
    { $match: { createdAt: { $gte: monthStart() } } },
    { $group: { _id: null, n: { $sum: '$requests' } } },
  ]);
  return r.length ? r[0].n : 0;
}

/** Indian number -> 10 digits, or '' (toll-free / foreign / too short). */
function phone10(raw) {
  let d = String(raw || '').replace(/\D/g, '');
  if (d.length === 12 && d.startsWith('91')) d = d.slice(2);
  if (d.length === 11 && d.startsWith('0')) d = d.slice(1);
  return d.length === 10 ? d : '';
}

function component(p, type) {
  const c = (p.addressComponents || []).find((x) => (x.types || []).includes(type));
  return c ? (c.longText || c.shortText || '') : '';
}

function mapPlace(p, typeKey, area) {
  const street = [component(p, 'street_number'), component(p, 'route')].filter(Boolean).join(' ')
    || component(p, 'premise')
    || String(p.shortFormattedAddress || p.formattedAddress || '').split(',')[0].trim();
  const locality = component(p, 'sublocality_level_1') || component(p, 'sublocality')
    || component(p, 'neighborhood') || component(p, 'locality');
  const primary = p.primaryType || '';
  const phoneRaw = p.nationalPhoneNumber || p.internationalPhoneNumber || '';
  return {
    placeId: p.id,
    name: (p.displayName && p.displayName.text) || '',
    primaryType: primary,
    primaryTypeLabel: (p.primaryTypeDisplayName && p.primaryTypeDisplayName.text) || '',
    types: p.types || [],
    stayType: PRIMARY_TO_STAY[primary] || (typeKey !== 'all' ? TYPES[typeKey].label : 'Hotel'),
    address: p.formattedAddress || '',
    shortAddress: p.shortFormattedAddress || '',
    street: street.slice(0, 200),
    area: locality || area,
    city: component(p, 'locality') || 'Pondicherry',
    state: component(p, 'administrative_area_level_1'),
    pincode: (component(p, 'postal_code').match(/\d{6}/) || [''])[0],
    phone: phone10(phoneRaw),
    phoneRaw,
    website: p.websiteUri || '',
    mapsUri: p.googleMapsUri || '',
    lat: p.location ? p.location.latitude : undefined,
    lng: p.location ? p.location.longitude : undefined,
    rating: p.rating,
    ratingCount: p.userRatingCount,
    businessStatus: p.businessStatus || '',
    openingHours: p.regularOpeningHours && p.regularOpeningHours.weekdayDescriptions
      ? p.regularOpeningHours.weekdayDescriptions.join(' | ') : '',
  };
}

async function googlePage(key, query, pageToken) {
  const body = {
    textQuery: query,
    pageSize: 20,
    includedType: 'lodging',
    strictTypeFiltering: true,
    languageCode: 'en',
    regionCode: 'in',
    locationRestriction: { rectangle: AREA_BOX },
  };
  if (pageToken) body.pageToken = pageToken;
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 25000);
  try {
    const res = await fetch(ENDPOINT, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Goog-Api-Key': key, 'X-Goog-FieldMask': FIELDS },
      body: JSON.stringify(body),
      signal: ctrl.signal,
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      const msg = (data.error && data.error.message) || `Google answered ${res.status}`;
      throw new Error(msg);
    }
    return data;
  } finally {
    clearTimeout(timer);
  }
}

/** Live listings, to flag places already in Place To Stay. */
async function existingStays() {
  const rows = await WhiteTown.find({}, { stayName: 1, phoneNumber: 1, propertyId: 1 }).lean();
  const norm = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9]/g, '');
  const byName = new Map();
  const byPhone = new Map();
  rows.forEach((r) => {
    if (r.stayName) byName.set(norm(r.stayName), r.propertyId || '');
    if (r.phoneNumber) byPhone.set(String(r.phoneNumber), r.propertyId || '');
  });
  return (p) => {
    const n = norm(p.name);
    if (n && byName.has(n)) return byName.get(n) || 'yes';
    if (p.phone && byPhone.has(p.phone)) return byPhone.get(p.phone) || 'yes';
    return '';
  };
}

async function nextPropertyId() {
  const rows = await WhiteTown.find({ propertyId: { $regex: '^EL' } }).select('propertyId').lean();
  let max = 999;
  rows.forEach((r) => {
    const n = parseInt(String(r.propertyId).replace('EL', ''), 10);
    if (!isNaN(n) && n > max) max = n;
  });
  return `EL${max + 1}`;
}

const router = express.Router();
router.use('/stay-finder', requireAdmin);

router.get('/stay-finder/options', (req, res) => {
  res.json({
    types: Object.entries(TYPES).map(([key, t]) => ({ key, label: t.label })),
    areas: AREAS,
  });
});

router.get('/stay-finder/status', async (req, res) => {
  try {
    const [settings, used, counts, recent] = await Promise.all([
      getSettings(),
      monthUsed(),
      StayFinderPlace.aggregate([{ $group: { _id: '$status', n: { $sum: 1 } } }]),
      StayFinderSearch.find().sort({ createdAt: -1 }).limit(15).lean(),
    ]);
    const byStatus = { new: 0, imported: 0, skipped: 0 };
    counts.forEach((c) => { byStatus[c._id] = c.n; });
    res.json({
      keySet: !!process.env.GOOGLE_PLACES_KEY,
      cap: settings.stayFinderCap,
      used,
      counts: byStatus,
      recent,
    });
  } catch (e) {
    res.status(500).json({ message: 'Could not read the status.' });
  }
});

router.post('/stay-finder/search', async (req, res) => {
  const key = String(process.env.GOOGLE_PLACES_KEY || '').trim();
  if (!key) return res.status(400).json({ message: 'The Google key is not set on the server.' });
  const typeKey = TYPES[req.body && req.body.type] ? req.body.type : 'all';
  const area = String((req.body && req.body.area) || 'Pondicherry').trim().slice(0, 80) || 'Pondicherry';
  const force = !!(req.body && req.body.force);
  try {
    if (!force) {
      const since = new Date(Date.now() - RERUN_DAYS * 86400000);
      const prev = await StayFinderSearch.findOne({
        type: typeKey, area: new RegExp(`^${area.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, 'i'),
        createdAt: { $gte: since }, results: { $gt: 0 },
      }).sort({ createdAt: -1 }).lean();
      if (prev) {
        return res.status(409).json({
          code: 'RECENT',
          message: `"${TYPES[typeKey].label}" in ${area} was already searched on ${prev.createdAt.toISOString().slice(0, 10)} (${prev.results} places). Search again anyway?`,
        });
      }
    }
    const settings = await getSettings();
    const cap = settings.stayFinderCap;
    let used = await monthUsed();
    const where = /pondicherry|puducherry|auroville/i.test(area) ? area : `${area}, Pondicherry`;
    const query = `${TYPES[typeKey].words} in ${where}`;
    let requests = 0; let found = 0; let fresh = 0; let token = ''; let error = ''; let stopped = '';
    for (let page = 0; page < PAGES; page++) {
      if (used + requests >= cap) { stopped = `Monthly limit of ${cap} Google requests reached.`; break; }
      let data;
      try {
        data = await googlePage(key, query, token);
      } catch (e) {
        requests++;
        error = String(e.message || e).slice(0, 250);
        break;
      }
      requests++;
      for (const p of data.places || []) {
        if (!p.id || p.businessStatus === 'CLOSED_PERMANENTLY') continue;
        found++;
        const m = mapPlace(p, typeKey, area);
        const r = await StayFinderPlace.updateOne(
          { placeId: m.placeId },
          {
            $set: { ...m, lastSeenAt: new Date() },
            $setOnInsert: { searchType: typeKey, searchArea: area, status: 'new' },
          },
          { upsert: true }
        );
        if (r.upsertedCount) fresh++;
      }
      token = data.nextPageToken || '';
      if (!token) break;
    }
    await StayFinderSearch.create({
      type: typeKey, area, query, requests, results: found, newPlaces: fresh, error, by: adminName(req),
    });
    used += requests;
    if (error && !found) return res.status(502).json({ message: `Google: ${error}` });
    res.json({ found, newPlaces: fresh, requests, used, cap, stopped, error });
  } catch (e) {
    res.status(500).json({ message: 'Search failed. Please try again.' });
  }
});

router.get('/stay-finder/places', async (req, res) => {
  try {
    const status = String(req.query.status || 'new');
    const q = String(req.query.q || '').trim();
    const page = Math.max(1, parseInt(req.query.page, 10) || 1);
    const limit = 50;
    const filter = {};
    if (['new', 'imported', 'skipped'].includes(status)) filter.status = status;
    if (q) {
      const rx = new RegExp(q.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i');
      filter.$or = [{ name: rx }, { address: rx }, { area: rx }, { phone: rx }, { stayType: rx }];
    }
    const [total, rows, exists] = await Promise.all([
      StayFinderPlace.countDocuments(filter),
      StayFinderPlace.find(filter).sort({ ratingCount: -1, name: 1 }).skip((page - 1) * limit).limit(limit).lean(),
      existingStays(),
    ]);
    res.json({
      total, page, pages: Math.max(1, Math.ceil(total / limit)),
      places: rows.map((p) => ({ ...p, alreadyListed: p.status === 'imported' ? '' : exists(p) })),
    });
  } catch (e) {
    res.status(500).json({ message: 'Could not load the places.' });
  }
});

router.post('/stay-finder/skip', async (req, res) => {
  try {
    const ids = (Array.isArray(req.body && req.body.ids) ? req.body.ids : []).filter((x) => mongoose.isValidObjectId(x));
    const undo = !!(req.body && req.body.undo);
    const r = await StayFinderPlace.updateMany(
      { _id: { $in: ids }, status: undo ? 'skipped' : 'new' },
      { $set: { status: undo ? 'new' : 'skipped' } }
    );
    res.json({ updated: r.modifiedCount });
  } catch (e) {
    res.status(500).json({ message: 'Could not update.' });
  }
});

let importing = false;
router.post('/stay-finder/import', async (req, res) => {
  if (importing) return res.status(429).json({ message: 'Another import is running. Try again in a moment.' });
  importing = true;
  try {
    const ids = (Array.isArray(req.body && req.body.ids) ? req.body.ids : []).filter((x) => mongoose.isValidObjectId(x)).slice(0, 100);
    const edits = (req.body && req.body.edits) || {};
    const by = adminName(req);
    const results = [];
    for (const id of ids) {
      const p = await StayFinderPlace.findById(id);
      if (!p) { results.push({ id, ok: false, message: 'Not found' }); continue; }
      if (p.status === 'imported') { results.push({ id, ok: false, name: p.name, message: `Already imported (${p.importedPropertyId})` }); continue; }
      const e = edits[id] || {};
      const phone = phone10(e.phone || p.phone);
      const pincode = String(e.pincode || p.pincode || '').trim();
      const street = String(e.street || p.street || '').trim();
      const area = String(e.area || p.area || '').trim();
      const stayType = String(e.stayType || p.stayType || 'Hotel').trim();
      const missing = [];
      if (!phone) missing.push('10-digit phone');
      if (!/^[0-9]{6}$/.test(pincode)) missing.push('6-digit pincode');
      if (!street) missing.push('street');
      if (!area) missing.push('area');
      if (missing.length) { results.push({ id, ok: false, name: p.name, message: `Needs ${missing.join(', ')}` }); continue; }
      try {
        const propertyId = await nextPropertyId();
        const ratingLine = p.rating ? `Google rating ${p.rating} (${p.ratingCount || 0} reviews).` : '';
        const stay = await WhiteTown.create({
          propertyId,
          createdBy: `Google Places (${by})`,
          stayName: p.name,
          websiteLink: p.website || undefined,
          stayType,
          description: ratingLine || undefined,
          streetName: street,
          location: area,
          city: 'Pondicherry',
          pincode,
          url: p.mapsUri || undefined,
          phoneNumber: phone,
          maskedPhoneNumber: `${phone.substring(0, 5)}*****`,
          images: [],
          videos: [],
          isHidden: true, // admin checks it, adds photos + prices, then shows it
          remarks: [{ text: `Imported from Google Places (${p.address}). Add photos and tariff, then unhide.`, adminName: by }],
        });
        p.status = 'imported';
        p.importedPropertyId = stay.propertyId;
        p.importedAt = new Date();
        p.importedBy = by;
        if (e.phone) p.phone = phone;
        if (e.pincode) p.pincode = pincode;
        await p.save();
        results.push({ id, ok: true, name: p.name, propertyId: stay.propertyId });
      } catch (err) {
        results.push({ id, ok: false, name: p.name, message: String(err.message || err).slice(0, 200) });
      }
    }
    res.json({ imported: results.filter((r) => r.ok).length, results });
  } catch (e) {
    res.status(500).json({ message: 'Import failed.' });
  } finally {
    importing = false;
  }
});

router.get('/stay-finder/export.csv', async (req, res) => {
  try {
    const status = String(req.query.status || 'all');
    const filter = ['new', 'imported', 'skipped'].includes(status) ? { status } : {};
    const rows = await StayFinderPlace.find(filter).sort({ name: 1 }).lean();
    const cols = ['name', 'stayType', 'primaryTypeLabel', 'phone', 'phoneRaw', 'website', 'address', 'street', 'area',
      'pincode', 'rating', 'ratingCount', 'mapsUri', 'lat', 'lng', 'openingHours', 'status', 'importedPropertyId'];
    const esc = (v) => {
      const s = v === undefined || v === null ? '' : String(v);
      return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
    };
    const csv = [cols.join(',')].concat(rows.map((r) => cols.map((c) => esc(r[c])).join(','))).join('\r\n');
    res.set('Content-Type', 'text/csv; charset=utf-8');
    res.set('Content-Disposition', `attachment; filename="stay-finder-${status}-${new Date().toISOString().slice(0, 10)}.csv"`);
    res.send(`﻿${csv}`);
  } catch (e) {
    res.status(500).json({ message: 'Export failed.' });
  }
});

module.exports = router;
