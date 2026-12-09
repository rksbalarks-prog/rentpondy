/**
 * Tourist Scrape (owner, 9 Dec 2026): "add an option called tourist scrape with
 * the same condition as PM, in Rent Pondy > Place To Stay". Tourist
 * ATTRACTIONS around Pondicherry (beaches, temples, heritage, museums,
 * Auroville, cafés, water sports, ...) from the official Google Places API
 * (New) Text Search, with the same key as PM's Places Finder
 * (GOOGLE_PLACES_KEY in .env) and PM's rules (PM_Matri_Admin
 * protected/components/PlacesFinder.php):
 *   - categories > subcategories > search words; tick subcategories and areas;
 *   - page by page with memory: every search (subcategory + area + word) has a
 *     cursor (pages fetched + Google's next-page token). "Fetch next page" asks
 *     for exactly ONE page (20 places) — the next one not fetched yet — so a
 *     page is never paid for twice. A search is done when Google has no next
 *     page or after 3 pages (Google's own 60-result limit). "Restart" forgets
 *     the cursors (and costs again);
 *   - a place the admin deletes is never taken again (Deleted list + Restore);
 *   - a place found again keeps the admin's edits (only Google fields refresh);
 *   - every new place is "Pending Review" / "Unverified"; Verified stamps a
 *     verification date;
 *   - monthly cap on Google requests and on Google photos shown;
 *   - photos: only Google's photo names are kept (never the images — Google's
 *     terms); an image link is fetched when the admin asks to see it;
 *   - emails, social links, description and main picture are read from each
 *     place's own website (Google does not give emails);
 *   - Excel (CSV) export.
 * Stays (hotels, guest houses ...) are left out here: they belong to the
 * Stay Finder (StayFinder/StayFinderRouter.js).
 *
 * Collections: touristplaces, touristcursors, touristsearchlogs,
 * touristdeleted, touristcounters.
 * Routes (admin token, mounted under /PPC), all under /tourist-scrape/:
 *   GET  options | status | places | deleted | export.csv
 *   POST fetch { subs[], areas[] } | restart { subs[], areas[] } | emails { limit }
 *   POST set { id, field, value } | save { id, ...fields } | delete { ids[] } | restore { placeIds[] }
 *   GET  photo/:id/:i
 */
const express = require('express');
const mongoose = require('mongoose');
const dns = require('dns').promises;
const net = require('net');
const { requireAdmin } = require('../utils/adminAuth');
const { getSettings } = require('../PlatformConfig/PlatformConfigRouter');

const ENDPOINT = 'https://places.googleapis.com/v1/places:searchText';
// Same Google fields as PM (Release 180, minus the dearest Enterprise+Atmosphere ones, 19 Nov 2026).
const FIELDS = 'places.id,places.displayName,places.formattedAddress,places.addressComponents,places.location,places.primaryType,'
  + 'places.nationalPhoneNumber,places.internationalPhoneNumber,places.websiteUri,places.googleMapsUri,places.rating,'
  + 'places.userRatingCount,places.businessStatus,places.regularOpeningHours,places.shortFormattedAddress,places.types,'
  + 'places.primaryTypeDisplayName,places.addressDescriptor,places.photos,places.priceRange,places.googleMapsLinks,nextPageToken';
const BASE_FIELDS = 'places.id,places.displayName,places.formattedAddress,places.addressComponents,places.location,places.primaryType,'
  + 'places.nationalPhoneNumber,places.internationalPhoneNumber,places.websiteUri,places.googleMapsUri,places.rating,'
  + 'places.userRatingCount,places.businessStatus,places.regularOpeningHours,nextPageToken';
const PAGES = 3;
const PHOTO_MAX = 4;
const DEFAULT_CAP = 500;
const DEFAULT_PHOTO_CAP = 300;
// Pondicherry town, Auroville, Kottakuppam, Ariyankuppam, Chunnambar and the beaches.
const AREA_BOX = { low: { latitude: 11.80, longitude: 79.65 }, high: { latitude: 12.10, longitude: 79.90 } };
const LODGING = ['lodging', 'hotel', 'resort_hotel', 'guest_house', 'bed_and_breakfast', 'hostel', 'motel', 'inn',
  'extended_stay_hotel', 'private_guest_room', 'cottage', 'farmstay', 'campground', 'camping_cabin'];

/** Main category => { subcategory key: [label, [search words]] }. */
const TAXONOMY = {
  'Beaches & Waterfront': {
    beaches: ['Beaches', ['beach']],
    backwaters_boating: ['Backwaters & Boating', ['boat house backwaters', 'boating']],
  },
  'Heritage & Culture': {
    heritage_sites: ['Heritage Sites', ['heritage site', 'french colonial heritage building']],
    museums: ['Museums', ['museum']],
    art_galleries: ['Art Galleries', ['art gallery']],
    monuments: ['Monuments & Memorials', ['monument', 'war memorial']],
  },
  Spiritual: {
    temples: ['Temples', ['temple']],
    churches: ['Churches', ['church']],
    mosques: ['Mosques', ['mosque']],
    ashrams: ['Ashrams & Meditation', ['ashram', 'meditation centre']],
  },
  'Auroville & Wellness': {
    auroville_spots: ['Auroville Spots', ['auroville visitor centre', 'auroville community']],
    yoga: ['Yoga Centres', ['yoga centre']],
    spa_ayurveda: ['Spa & Ayurveda', ['spa', 'ayurveda centre']],
  },
  'Nature & Parks': {
    parks_gardens: ['Parks & Gardens', ['park', 'botanical garden']],
    lakes_forests: ['Lakes, Mangroves & Forests', ['lake', 'mangrove forest']],
  },
  'Adventure & Activities': {
    water_sports: ['Water Sports & Diving', ['water sports', 'scuba diving', 'surfing school']],
    tours_walks: ['Tours & Heritage Walks', ['heritage walk tour', 'city tour']],
    amusement: ['Amusement & Kids', ['amusement park', 'kids play area']],
  },
  'Food & Cafés': {
    cafes: ['Cafés', ['cafe']],
    restaurants: ['Restaurants', ['restaurant', 'seafood restaurant']],
    bakeries: ['Bakeries & Desserts', ['french bakery', 'ice cream']],
    bars_pubs: ['Bars & Pubs', ['bar', 'pub']],
  },
  Shopping: {
    markets: ['Markets', ['market']],
    handicrafts: ['Handicrafts & Boutiques', ['handicrafts shop', 'boutique']],
  },
  'Travel Help': {
    tour_operators: ['Tour Operators & Travel Agents', ['tour operator', 'travel agency']],
    vehicle_rental: ['Bike & Car Rental', ['bike rental', 'scooter rental', 'car rental']],
  },
};
const SUBS = {};
Object.entries(TAXONOMY).forEach(([main, subs]) => {
  Object.entries(subs).forEach(([key, [label, words]]) => { SUBS[key] = { main, label, words }; });
});
const AREAS = ['Pondicherry', 'White Town', 'Promenade Beach', 'Auroville', 'Serenity Beach', 'Paradise Beach Chunnambar',
  'Kottakuppam', 'Veerampattinam', 'Ariyankuppam', 'Lawspet', 'Muthialpet', 'Villianur', 'Bahour', 'Kalapet'];
const LISTING_STATUSES = ['Pending Review', 'Approved', 'Rejected', 'Duplicate'];
const VERIFY_STATUSES = ['Unverified', 'Verified'];
// Fields the admin may edit (Google never overwrites them).
const EDIT_FIELDS = ['name', 'phone', 'mobile', 'website', 'area', 'notes', 'ourDescription', 'entryFee', 'bestTime',
  'timeNeeded', 'emails', 'whatsapp'];

const placeSchema = new mongoose.Schema(
  {
    placeId: { type: String, required: true, unique: true },
    name: String,
    mainCategory: String,
    subcategory: String,
    subcats: [String],
    primaryType: String,
    primaryTypeLabel: String,
    types: [String],
    businessStatus: String,
    listingStatus: { type: String, default: 'Pending Review', index: true },
    verificationStatus: { type: String, default: 'Unverified' },
    verifiedAt: Date,
    address: String,
    street: String,
    area: String,
    city: String,
    state: String,
    pincode: String,
    lat: Number,
    lng: Number,
    mapsUri: String,
    phone: String,
    phoneIntl: String,
    mobile: String,
    whatsapp: String,
    website: String,
    rating: Number,
    ratingCount: Number,
    openingHours: String,
    priceRange: String,
    nearby: String,
    photos: [{ name: String, author: String, width: Number, height: Number }],
    emails: String,
    social: { type: Map, of: String },
    siteDescription: String,
    siteImage: String,
    emailCheckedAt: Date,
    ourDescription: String,
    entryFee: String,
    bestTime: String,
    timeNeeded: String,
    notes: String,
    edited: [String],           // fields the admin changed by hand
    searchArea: String,
    lastGoogleSync: Date,
    updatedBy: String,
  },
  { timestamps: true }
);
const TouristPlace = mongoose.models.TouristPlace || mongoose.model('TouristPlace', placeSchema);

const cursorSchema = new mongoose.Schema(
  {
    sub: String,
    area: String,          // lower-case key
    areaLabel: String,
    word: String,
    pages: { type: Number, default: 0 },
    results: { type: Number, default: 0 },
    newPlaces: { type: Number, default: 0 },
    nextToken: String,
    done: { type: Boolean, default: false },
    lastError: { type: String, default: '' },
  },
  { timestamps: true }
);
cursorSchema.index({ sub: 1, area: 1, word: 1 }, { unique: true });
const TouristCursor = mongoose.models.TouristCursor || mongoose.model('TouristCursor', cursorSchema);

const logSchema = new mongoose.Schema(
  { sub: String, area: String, query: String, requests: Number, results: Number, newPlaces: Number, error: String, by: String },
  { timestamps: true }
);
const TouristSearchLog = mongoose.models.TouristSearchLog || mongoose.model('TouristSearchLog', logSchema);

const deletedSchema = new mongoose.Schema(
  { placeId: { type: String, unique: true }, name: String, row: Object, deletedBy: String },
  { timestamps: true }
);
const TouristDeleted = mongoose.models.TouristDeleted || mongoose.model('TouristDeleted', deletedSchema);

const counterSchema = new mongoose.Schema({ key: { type: String, unique: true }, n: { type: Number, default: 0 } });
const TouristCounter = mongoose.models.TouristCounter || mongoose.model('TouristCounter', counterSchema);

const adminName = (req) => String((req.admin && req.admin.name) || 'Admin').slice(0, 80);
const monthKey = () => new Date().toISOString().slice(0, 7);
const monthStart = () => { const d = new Date(); return new Date(d.getFullYear(), d.getMonth(), 1); };
const esc = (s) => String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

async function caps() {
  const s = await getSettings();
  return {
    cap: Number.isFinite(s.touristCap) ? s.touristCap : DEFAULT_CAP,
    photoCap: Number.isFinite(s.touristPhotoCap) ? s.touristPhotoCap : DEFAULT_PHOTO_CAP,
  };
}

async function monthUsed() {
  const r = await TouristSearchLog.aggregate([
    { $match: { createdAt: { $gte: monthStart() } } },
    { $group: { _id: null, n: { $sum: '$requests' } } },
  ]);
  return r.length ? r[0].n : 0;
}

async function photoUsed() {
  const c = await TouristCounter.findOne({ key: `photos_${monthKey()}` }).lean();
  return c ? c.n : 0;
}

function phoneDigits(raw) {
  let d = String(raw || '').replace(/\D/g, '');
  if (d.length === 12 && d.startsWith('91')) d = d.slice(2);
  if (d.length === 11 && d.startsWith('0')) d = d.slice(1);
  return d;
}

/** addressComponents -> street / area / city / state / pincode (as PM addressParts). */
function addressParts(comps) {
  const by = {};
  (comps || []).forEach((c) => (c.types || []).forEach((t) => { if (!(t in by)) by[t] = c.longText || ''; }));
  const pick = (types) => {
    for (const t of types) {
      if (by[t]) {
        const s = by[t];
        return /[A-Z]{3}/.test(s) && s === s.toUpperCase() ? s.toLowerCase().replace(/\b\w/g, (m) => m.toUpperCase()) : s;
      }
    }
    return '';
  };
  return {
    street: `${pick(['premise', 'street_number'])} ${pick(['route'])}`.trim(),
    area: pick(['sublocality_level_1', 'sublocality', 'neighborhood', 'sublocality_level_2']),
    city: pick(['locality', 'administrative_area_level_3', 'administrative_area_level_2']),
    state: pick(['administrative_area_level_1']),
    pincode: (pick(['postal_code']).match(/\d{6}/) || [''])[0],
  };
}

function nearbyText(p) {
  const out = [];
  const d = p.addressDescriptor || {};
  (d.landmarks || []).slice(0, 5).forEach((l) => {
    const n = l.displayName && l.displayName.text;
    if (!n) return;
    const m = Math.round(l.straightLineDistanceMeters || 0);
    const rel = l.spatialRelationship && l.spatialRelationship !== 'NEAR'
      ? `${l.spatialRelationship.toLowerCase().replace(/_/g, ' ')} ` : 'near ';
    out.push(`${rel.charAt(0).toUpperCase()}${rel.slice(1)}${n}${m > 0 ? ` (${m >= 1000 ? `${(m / 1000).toFixed(1)} km` : `${m} m`})` : ''}`);
  });
  (d.areas || []).slice(0, 3).forEach((a) => { if (a.displayName && a.displayName.text) out.push(`In ${a.displayName.text}`); });
  return out.join('; ');
}

function priceText(p) {
  const r = p.priceRange;
  if (!r) return '';
  const v = (x) => (x && x.units ? `₹${x.units}` : '');
  const a = v(r.startPrice); const b = v(r.endPrice);
  return a && b ? `${a} - ${b}` : (a || b);
}

let skipped = 0; // places on the last page the admin had deleted

/** Insert or refresh one place (Google fields only — never the admin's edits). true when new. */
async function savePlace(p, sub, area) {
  if (!p.id) return false;
  if (await TouristDeleted.exists({ placeId: p.id })) { skipped++; return false; }
  const ap = addressParts(p.addressComponents);
  const phone = p.nationalPhoneNumber || '';
  const intl = p.internationalPhoneNumber || '';
  const d = phoneDigits(intl || phone);
  const mobile = d.length === 10 && '6789'.includes(d[0]) ? d : '';
  const google = {
    name: (p.displayName && p.displayName.text) || '',
    primaryType: p.primaryType || '',
    primaryTypeLabel: (p.primaryTypeDisplayName && p.primaryTypeDisplayName.text) || '',
    types: p.types || [],
    businessStatus: p.businessStatus || '',
    address: p.formattedAddress || '',
    street: ap.street,
    area: ap.area || area,
    city: ap.city,
    state: ap.state,
    pincode: ap.pincode,
    lat: p.location ? p.location.latitude : undefined,
    lng: p.location ? p.location.longitude : undefined,
    mapsUri: p.googleMapsUri || '',
    phone,
    phoneIntl: intl,
    mobile,
    website: p.websiteUri || '',
    rating: p.rating,
    ratingCount: p.userRatingCount,
    openingHours: p.regularOpeningHours && p.regularOpeningHours.weekdayDescriptions
      ? p.regularOpeningHours.weekdayDescriptions.join('\n') : '',
    priceRange: priceText(p),
    nearby: nearbyText(p),
    photos: (p.photos || []).slice(0, PHOTO_MAX).map((ph) => ({
      name: ph.name,
      author: (ph.authorAttributions && ph.authorAttributions[0] && ph.authorAttributions[0].displayName) || '',
      width: ph.widthPx,
      height: ph.heightPx,
    })),
    lastGoogleSync: new Date(),
  };
  const old = await TouristPlace.findOne({ placeId: p.id });
  if (old) {
    const edited = new Set(old.edited || []);
    Object.entries(google).forEach(([k, v]) => { if (!edited.has(k)) old.set(k, v); });
    if (!(old.subcats || []).includes(sub)) old.subcats = [...(old.subcats || []), sub];
    if (!edited.has('website') && old.isModified('website')) old.emailCheckedAt = undefined; // new website: read again
    await old.save();
    return false;
  }
  await TouristPlace.create({
    ...google,
    placeId: p.id,
    mainCategory: SUBS[sub].main,
    subcategory: sub,
    subcats: [sub],
    listingStatus: 'Pending Review',
    verificationStatus: 'Unverified',
    searchArea: area,
  });
  return true;
}

async function googlePost(key, body, mask) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 25000);
  try {
    const res = await fetch(ENDPOINT, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Goog-Api-Key': key, 'X-Goog-FieldMask': mask },
      body: JSON.stringify(body),
      signal: ctrl.signal,
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error((data.error && data.error.message) || `Google answered ${res.status}`);
    return data;
  } finally {
    clearTimeout(timer);
  }
}

const areaKey = (a) => String(a || '').trim().toLowerCase();
const queryArea = (a) => (/pondicherry|puducherry|auroville/i.test(a) ? a : `${a}, Pondicherry`);

/** One page of the first unfinished search, in the order ticked (PM fetchPage). */
async function fetchPage(subList, areaList, by) {
  const key = String(process.env.GOOGLE_PLACES_KEY || '').trim();
  if (!key) throw new Error('The Google key is not set on the server.');
  const { cap } = await caps();
  const used = await monthUsed();
  if (used >= cap) return { left: true, stopped: `Monthly limit of ${cap} Google requests reached.` };
  const have = new Map();
  (await TouristCursor.find({ sub: { $in: subList } }).lean())
    .forEach((c) => have.set(`${c.sub}|${c.area}|${c.word}`, c));
  for (const sub of subList) {
    if (!SUBS[sub]) continue;
    for (const area of areaList) {
      for (const word of SUBS[sub].words) {
        const k = `${sub}|${areaKey(area)}|${word}`;
        let c = have.get(k);
        if (c && c.done) continue;
        const page = c ? c.pages + 1 : 1;
        const token = c ? (c.nextToken || '') : '';
        const query = `${word} in ${queryArea(area)}`;
        const body = { textQuery: query, pageSize: 20, languageCode: 'en', regionCode: 'in', locationRestriction: { rectangle: AREA_BOX } };
        if (token) body.pageToken = token;
        if (!c) {
          c = (await TouristCursor.findOneAndUpdate(
            { sub, area: areaKey(area), word },
            { $setOnInsert: { sub, area: areaKey(area), areaLabel: area.trim(), word } },
            { upsert: true, new: true }
          )).toObject();
        }
        let r = null; let err = '';
        try {
          r = await googlePost(key, body, FIELDS);
        } catch (e) {
          err = String(e.message || e);
          if (/field/i.test(err)) {
            try { r = await googlePost(key, body, BASE_FIELDS); err = ''; } catch (e2) { err = String(e2.message || e2); }
          }
        }
        const log = await TouristSearchLog.create({ sub, area: area.trim(), query: `${query} (page ${page})`, requests: 1, results: 0, newPlaces: 0, error: err.slice(0, 250), by });
        if (err) {
          // an old next-page token Google no longer takes: closed rather than paid for again from page 1
          if (token) {
            await TouristCursor.updateOne({ _id: c._id }, { $set: { done: true, nextToken: null, lastError: err.slice(0, 250) } });
            return { left: true, sub, area, query, page, found: 0, new: 0, note: 'Google no longer gives the next page of this search - closed, not started again (no repeat).' };
          }
          throw new Error(err);
        }
        let found = 0; let fresh = 0; let lodging = 0; skipped = 0;
        for (const p of r.places || []) {
          if (p.businessStatus === 'CLOSED_PERMANENTLY') continue;
          if ((p.types || []).some((t) => LODGING.includes(t))) { lodging++; continue; } // stays: Stay Finder's job
          found++;
          if (await savePlace(p, sub, area.trim())) fresh++;
        }
        const next = r.nextPageToken || '';
        const done = !next || page >= PAGES;
        await TouristCursor.updateOne({ _id: c._id }, {
          $set: { pages: page, nextToken: done ? null : next, done, lastError: '' },
          $inc: { results: found, newPlaces: fresh },
        });
        await TouristSearchLog.updateOne({ _id: log._id }, { $set: { results: found, newPlaces: fresh } });
        return {
          left: true, sub, area, query, page, found, new: fresh, already: found - fresh - skipped, deleted: skipped,
          stays: lodging, searchDone: done, used: used + 1, cap,
        };
      }
    }
  }
  return { left: false };
}

/* ---------- website reading: emails, social links, description, picture (PM fetchEmails) ---------- */

async function safeUrl(u) {
  let url;
  try { url = new URL(u); } catch (e) { return null; }
  if (!/^https?:$/.test(url.protocol)) return null;
  const host = url.hostname;
  if (/^localhost$/i.test(host)) return null;
  let ips = [];
  if (net.isIP(host)) ips = [host];
  else { try { ips = (await dns.lookup(host, { all: true })).map((a) => a.address); } catch (e) { return null; } }
  const priv = (ip) => /^(10\.|127\.|0\.|169\.254\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|::1$|fc|fd|fe80)/i.test(ip);
  if (!ips.length || ips.some(priv)) return null;
  return url;
}

async function getPage(u) {
  const url = await safeUrl(u);
  if (!url) return '';
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 9000);
  try {
    const res = await fetch(url, { signal: ctrl.signal, redirect: 'follow', headers: { 'User-Agent': 'Mozilla/5.0 (compatible; RentPondyBot/1.0)' } });
    if (!res.ok || !/html/i.test(res.headers.get('content-type') || '')) return '';
    const text = await res.text();
    return text.slice(0, 400000);
  } catch (e) {
    return '';
  } finally {
    clearTimeout(timer);
  }
}

function readSite(html, base) {
  const emails = new Set();
  (html.match(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi) || []).forEach((e) => {
    const x = e.toLowerCase();
    if (!/\.(png|jpe?g|gif|webp|svg|css|js)$/.test(x) && !/(sentry|wixpress|example\.|domain\.com|email\.com)/.test(x)) emails.add(x);
  });
  const social = {};
  const rx = /https?:\/\/(?:www\.|m\.)?(facebook|instagram|youtube|twitter|x|linkedin|tripadvisor)\.com\/[^\s"'<>)]+/gi;
  let m;
  while ((m = rx.exec(html))) {
    const k = m[1].toLowerCase() === 'x' ? 'twitter' : m[1].toLowerCase();
    if (!social[k] && !/sharer|share\?|intent\/|plugins|dialog/i.test(m[0])) social[k] = m[0].slice(0, 300);
  }
  const meta = (name) => {
    const r = new RegExp(`<meta[^>]+(?:name|property)=["']${name}["'][^>]*content=["']([^"']+)`, 'i').exec(html)
      || new RegExp(`<meta[^>]+content=["']([^"']+)["'][^>]*(?:name|property)=["']${name}["']`, 'i').exec(html);
    return r ? r[1].trim() : '';
  };
  let image = meta('og:image');
  if (image) { try { image = new URL(image, base).href; } catch (e) { image = ''; } }
  return {
    emails: [...emails].slice(0, 5),
    social,
    description: (meta('og:description') || meta('description')).slice(0, 600),
    image: image.slice(0, 500),
  };
}

async function readWebsite(site) {
  const home = await getPage(site);
  if (!home) return null;
  const out = readSite(home, site);
  if (!out.emails.length) {
    const link = /href=["']([^"']*(contact|about)[^"']*)["']/i.exec(home);
    if (link) {
      try {
        const more = await getPage(new URL(link[1], site).href);
        if (more) {
          const o2 = readSite(more, site);
          out.emails = o2.emails;
          Object.entries(o2.social).forEach(([k, v]) => { if (!out.social[k]) out.social[k] = v; });
        }
      } catch (e) { /* bad link */ }
    }
  }
  return out;
}

/* ------------------------------------------------ routes ------------------------------------------------ */

const router = express.Router();
router.use('/tourist-scrape', requireAdmin);

router.get('/tourist-scrape/options', (req, res) => {
  res.json({
    taxonomy: Object.entries(TAXONOMY).map(([main, subs]) => ({
      main,
      subs: Object.entries(subs).map(([key, [label, words]]) => ({ key, label, words })),
    })),
    areas: AREAS,
    listingStatuses: LISTING_STATUSES,
    verifyStatuses: VERIFY_STATUSES,
  });
});

router.get('/tourist-scrape/status', async (req, res) => {
  try {
    const [{ cap, photoCap }, used, pUsed, byStatus, deleted, cursors, recent, noEmailYet] = await Promise.all([
      caps(), monthUsed(), photoUsed(),
      TouristPlace.aggregate([{ $group: { _id: '$listingStatus', n: { $sum: 1 } } }]),
      TouristDeleted.countDocuments(),
      TouristCursor.aggregate([{ $group: {
        _id: { sub: '$sub', area: '$area' }, areaLabel: { $max: '$areaLabel' }, started: { $sum: 1 },
        done: { $sum: { $cond: ['$done', 1, 0] } }, pages: { $sum: '$pages' }, found: { $sum: '$results' },
        fresh: { $sum: '$newPlaces' }, at: { $max: '$updatedAt' },
      } }]),
      TouristSearchLog.find().sort({ createdAt: -1 }).limit(15).lean(),
      TouristPlace.countDocuments({ website: { $nin: ['', null] }, emailCheckedAt: null }),
    ]);
    const counts = {};
    byStatus.forEach((s) => { counts[s._id || 'Pending Review'] = s.n; });
    const plan = {};
    cursors.forEach((c) => {
      plan[`${c._id.sub}|${c._id.area}`] = {
        words: SUBS[c._id.sub] ? SUBS[c._id.sub].words.length : c.started, started: c.started, done: c.done,
        pages: c.pages, found: c.found, new: c.fresh, at: c.at, area: c.areaLabel,
      };
    });
    res.json({ keySet: !!process.env.GOOGLE_PLACES_KEY, cap, used, photoCap, photoUsed: pUsed, counts, deleted, plan, recent, noEmailYet });
  } catch (e) {
    res.status(500).json({ message: 'Could not read the status.' });
  }
});

router.post('/tourist-scrape/fetch', async (req, res) => {
  const subs = (Array.isArray(req.body && req.body.subs) ? req.body.subs : []).filter((s) => SUBS[s]);
  const areas = (Array.isArray(req.body && req.body.areas) ? req.body.areas : [])
    .map((a) => String(a || '').trim().slice(0, 80)).filter(Boolean);
  if (!subs.length || !areas.length) return res.status(400).json({ message: 'Tick at least one subcategory and one area.' });
  try {
    res.json(await fetchPage(subs, areas, adminName(req)));
  } catch (e) {
    res.status(502).json({ message: `Google: ${String(e.message || e).slice(0, 250)}` });
  }
});

router.post('/tourist-scrape/restart', async (req, res) => {
  const subs = (Array.isArray(req.body && req.body.subs) ? req.body.subs : []).filter((s) => SUBS[s]);
  const areas = (Array.isArray(req.body && req.body.areas) ? req.body.areas : []).map(areaKey).filter(Boolean);
  try {
    const r = await TouristCursor.deleteMany({ sub: { $in: subs }, area: { $in: areas } });
    res.json({ restarted: r.deletedCount });
  } catch (e) {
    res.status(500).json({ message: 'Could not restart.' });
  }
});

router.get('/tourist-scrape/places', async (req, res) => {
  try {
    const { status = 'Pending Review', main = '', sub = '', q = '', verified = '' } = req.query;
    const page = Math.max(1, parseInt(req.query.page, 10) || 1);
    const limit = 50;
    const f = {};
    if (LISTING_STATUSES.includes(status)) f.listingStatus = status;
    if (main) f.mainCategory = String(main);
    if (sub) f.subcats = String(sub);
    if (VERIFY_STATUSES.includes(verified)) f.verificationStatus = verified;
    if (String(q).trim()) {
      const rx = new RegExp(esc(String(q).trim()), 'i');
      f.$or = [{ name: rx }, { address: rx }, { area: rx }, { phone: rx }, { mobile: rx }, { emails: rx }];
    }
    const [total, places] = await Promise.all([
      TouristPlace.countDocuments(f),
      TouristPlace.find(f).sort({ ratingCount: -1, name: 1 }).skip((page - 1) * limit).limit(limit).lean(),
    ]);
    res.json({
      total, page, pages: Math.max(1, Math.ceil(total / limit)),
      places: places.map((p) => ({ ...p, photoCount: (p.photos || []).length, photos: undefined, subLabel: SUBS[p.subcategory] ? SUBS[p.subcategory].label : p.subcategory })),
    });
  } catch (e) {
    res.status(500).json({ message: 'Could not load the places.' });
  }
});

router.post('/tourist-scrape/set', async (req, res) => {
  try {
    const { id, field, value } = req.body || {};
    if (!mongoose.isValidObjectId(id)) return res.status(400).json({ message: 'Bad id.' });
    const set = { updatedBy: adminName(req) };
    if (field === 'listingStatus' && LISTING_STATUSES.includes(value)) set.listingStatus = value;
    else if (field === 'verificationStatus' && VERIFY_STATUSES.includes(value)) {
      set.verificationStatus = value;
      set.verifiedAt = value === 'Verified' ? new Date() : null; // Verified needs a verification date (PM rule)
    } else return res.status(400).json({ message: 'Unknown field or value.' });
    const doc = await TouristPlace.findByIdAndUpdate(id, { $set: set }, { new: true }).lean();
    if (!doc) return res.status(404).json({ message: 'Not found.' });
    res.json({ ok: true, place: { ...doc, photos: undefined, photoCount: (doc.photos || []).length } });
  } catch (e) {
    res.status(500).json({ message: 'Could not save.' });
  }
});

router.post('/tourist-scrape/save', async (req, res) => {
  try {
    const b = req.body || {};
    if (!mongoose.isValidObjectId(b.id)) return res.status(400).json({ message: 'Bad id.' });
    const doc = await TouristPlace.findById(b.id);
    if (!doc) return res.status(404).json({ message: 'Not found.' });
    const edited = new Set(doc.edited || []);
    EDIT_FIELDS.forEach((k) => {
      if (b[k] === undefined) return;
      const v = String(b[k] || '').slice(0, k === 'ourDescription' || k === 'notes' ? 3000 : 300).trim();
      if (v !== String(doc[k] || '')) { doc.set(k, v); edited.add(k); }
    });
    doc.edited = [...edited];
    doc.updatedBy = adminName(req);
    await doc.save();
    const o = doc.toObject();
    res.json({ ok: true, place: { ...o, photos: undefined, photoCount: (o.photos || []).length } });
  } catch (e) {
    res.status(500).json({ message: 'Could not save.' });
  }
});

router.post('/tourist-scrape/delete', async (req, res) => {
  try {
    const ids = (Array.isArray(req.body && req.body.ids) ? req.body.ids : []).filter((x) => mongoose.isValidObjectId(x)).slice(0, 500);
    const rows = await TouristPlace.find({ _id: { $in: ids } }).lean();
    const by = adminName(req);
    for (const r of rows) {
      await TouristDeleted.updateOne({ placeId: r.placeId }, { $set: { name: r.name, row: r, deletedBy: by } }, { upsert: true });
    }
    await TouristPlace.deleteMany({ _id: { $in: rows.map((r) => r._id) } });
    res.json({ deleted: rows.length });
  } catch (e) {
    res.status(500).json({ message: 'Could not delete.' });
  }
});

router.get('/tourist-scrape/deleted', async (req, res) => {
  try {
    const rows = await TouristDeleted.find({}, { placeId: 1, name: 1, deletedBy: 1, createdAt: 1, 'row.address': 1, 'row.subcategory': 1 })
      .sort({ createdAt: -1 }).limit(500).lean();
    res.json({ places: rows });
  } catch (e) {
    res.status(500).json({ message: 'Could not load.' });
  }
});

router.post('/tourist-scrape/restore', async (req, res) => {
  try {
    const ids = (Array.isArray(req.body && req.body.placeIds) ? req.body.placeIds : []).map(String).slice(0, 500);
    let n = 0;
    for (const pid of ids) {
      const d = await TouristDeleted.findOne({ placeId: pid }).lean();
      if (!d) continue;
      if (d.row && !(await TouristPlace.exists({ placeId: pid }))) {
        const { _id, __v, ...row } = d.row; // eslint-disable-line no-unused-vars
        await TouristPlace.create(row);
      }
      await TouristDeleted.deleteOne({ placeId: pid });
      n++;
    }
    res.json({ restored: n });
  } catch (e) {
    res.status(500).json({ message: 'Could not restore.' });
  }
});

let reading = false;
router.post('/tourist-scrape/emails', async (req, res) => {
  if (reading) return res.status(429).json({ message: 'Websites are being read already. Try again in a minute.' });
  reading = true;
  try {
    const limit = Math.min(10, Math.max(1, parseInt(req.body && req.body.limit, 10) || 5));
    const rows = await TouristPlace.find({ website: { $nin: ['', null] }, emailCheckedAt: null }).sort({ ratingCount: -1 }).limit(limit);
    let withEmail = 0;
    const done = [];
    for (const p of rows) {
      const r = await readWebsite(p.website);
      p.emailCheckedAt = new Date();
      if (r) {
        if (!(p.edited || []).includes('emails') && r.emails.length) p.emails = r.emails.join(', ');
        if (Object.keys(r.social).length) p.social = r.social;
        if (r.description) p.siteDescription = r.description;
        if (r.image) p.siteImage = r.image;
      }
      if (p.emails) withEmail++;
      await p.save();
      done.push({ name: p.name, emails: p.emails || '', social: r ? Object.keys(r.social) : [], read: !!r });
    }
    const left = await TouristPlace.countDocuments({ website: { $nin: ['', null] }, emailCheckedAt: null });
    res.json({ checked: rows.length, withEmail, left, done });
  } catch (e) {
    res.status(500).json({ message: 'Could not read the websites.' });
  } finally {
    reading = false;
  }
});

/** A short-lived Google image link for photo i (Google's terms: images are not stored). Counts 1 photo. */
router.get('/tourist-scrape/photo/:id/:i', async (req, res) => {
  try {
    const key = String(process.env.GOOGLE_PLACES_KEY || '').trim();
    if (!mongoose.isValidObjectId(req.params.id)) return res.status(400).json({ message: 'Bad id.' });
    const p = await TouristPlace.findById(req.params.id, { photos: 1 }).lean();
    const ph = p && p.photos && p.photos[parseInt(req.params.i, 10) || 0];
    if (!ph || !ph.name) return res.status(404).json({ message: 'No photo.' });
    const { photoCap } = await caps();
    if ((await photoUsed()) >= photoCap) return res.status(429).json({ message: `Monthly limit of ${photoCap} Google photos reached.` });
    const w = Math.min(1200, Math.max(200, parseInt(req.query.w, 10) || 480));
    const r = await fetch(`https://places.googleapis.com/v1/${ph.name}/media?maxWidthPx=${w}&skipHttpRedirect=true`, {
      headers: { 'X-Goog-Api-Key': key },
    });
    const d = await r.json().catch(() => ({}));
    await TouristCounter.updateOne({ key: `photos_${monthKey()}` }, { $inc: { n: 1 } }, { upsert: true });
    if (!r.ok || !d.photoUri) return res.status(502).json({ message: (d.error && d.error.message) || 'Google gave no photo.' });
    res.json({ url: d.photoUri, author: ph.author || '' });
  } catch (e) {
    res.status(500).json({ message: 'Could not get the photo.' });
  }
});

router.get('/tourist-scrape/export.csv', async (req, res) => {
  try {
    const { status = 'all' } = req.query;
    const f = LISTING_STATUSES.includes(status) ? { listingStatus: status } : {};
    const rows = await TouristPlace.find(f).sort({ mainCategory: 1, name: 1 }).lean();
    const cols = ['placeId', 'name', 'mainCategory', 'subcategory', 'primaryTypeLabel', 'address', 'area', 'city', 'pincode',
      'lat', 'lng', 'phone', 'mobile', 'whatsapp', 'website', 'emails', 'social', 'mapsUri', 'rating', 'ratingCount',
      'businessStatus', 'openingHours', 'priceRange', 'nearby', 'entryFee', 'bestTime', 'timeNeeded', 'ourDescription',
      'siteDescription', 'listingStatus', 'verificationStatus', 'verifiedAt', 'notes', 'lastGoogleSync'];
    const cell = (v) => {
      let s = v === undefined || v === null ? '' : (typeof v === 'object' && !(v instanceof Date) ? Object.entries(v).map(([k, x]) => `${k}: ${x}`).join(' | ') : String(v instanceof Date ? v.toISOString() : v));
      s = s.replace(/\r?\n/g, ' / ');
      return /[",]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
    };
    const csv = [cols.join(',')].concat(rows.map((r) => cols.map((c) => cell(r[c])).join(','))).join('\r\n');
    res.set('Content-Type', 'text/csv; charset=utf-8');
    res.set('Content-Disposition', `attachment; filename="tourist-scrape-${new Date().toISOString().slice(0, 10)}.csv"`);
    res.send(`﻿${csv}`);
  } catch (e) {
    res.status(500).json({ message: 'Export failed.' });
  }
});

module.exports = router;
