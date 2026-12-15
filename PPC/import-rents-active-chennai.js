// Direct-DB importer: multiple CSVs → ACTIVE (live) Chennai-base properties.
//
// Reuses the existing AddModel (no schema changes, no route changes).
// Status is 'active' so the rows go straight to the live listing — they bypass
// the Pre-Approved review queue. base='CH' scopes them to Chennai.
//
// Each row is tagged with addedBy = <CSV filename without extension> so each
// source can be identified, audited, or rolled back independently.
//
// ─────────────────────────── HOW TO RUN ───────────────────────────
//
//   1. Upload via WinSCP into the backend folder:
//        /home/rentpondy/public_html/PPC/import-rents-active-chennai.js
//        /home/rentpondy/public_html/PPC/MT-Classifieds-May23-2026.csv
//        /home/rentpondy/public_html/PPC/chennai-rentals-for-import.csv
//
//   2. PuTTY in, then preview (no DB writes):
//        cd /home/rentpondy/public_html/PPC
//        node import-rents-active-chennai.js --dry-run
//
//   3. Live import:
//        node import-rents-active-chennai.js
//
//   4. To undo this batch (all CSVs in this run):
//        node import-rents-active-chennai.js --undo
//
//      Or undo just one source:
//        node import-rents-active-chennai.js --undo --csv chennai-rentals-for-import.csv
//
// Flags:
//   --csv <path>     Add a CSV (repeatable). Default: both CSVs above if present.
//   --dry-run        Parse + map but do NOT write to DB
//   --force          Allow re-import even if a source tag already has rows in DB
//   --undo           Delete rows tagged with the source(s) in this run
//
// ─── WARNING ───
// status='active' means properties are LIVE immediately on the public site.
// There is no admin review step. Always --dry-run first.

require('dotenv').config();
const fs = require('fs');
const path = require('path');
const mongoose = require('mongoose');

const AddModel = require('./AddModel');

// ---------- Argument parsing ----------
const argv = process.argv.slice(2);
const DRY_RUN = argv.includes('--dry-run');
const FORCE   = argv.includes('--force');
const UNDO    = argv.includes('--undo');
const csvPaths = [];
for (let i = 0; i < argv.length; i++) {
  if (argv[i] === '--csv' && argv[i + 1]) {
    csvPaths.push(path.resolve(argv[i + 1]));
    i++;
  }
}
if (csvPaths.length === 0) {
  // Defaults: look beside the script for these two filenames.
  const defaults = [
    path.join(__dirname, 'MT-Classifieds-May23-2026.csv'),
    path.join(__dirname, 'chennai-rentals-for-import.csv'),
  ];
  for (const p of defaults) {
    if (fs.existsSync(p)) csvPaths.push(p);
  }
}
if (csvPaths.length === 0) {
  console.error('ERROR: no CSV files found. Pass --csv <path> or drop the default-named CSVs beside this script.');
  process.exit(1);
}

const sourceTagOf = p => path.basename(p, path.extname(p));

// ---------- Normalizers (map raw CSV values to live form dropdown vocabulary) ----------
// Live vocab pulled from GET https://rentpondy.com/PPC/PPC/fetch on 2026-05-29.
// Idempotent: already-normalized values pass through unchanged.

const NA_RE = /^\s*(n\/?a|na|none|null|-)\s*$/i;

const PT_MAP = {
  'apartment':'Apartment','flat':'Apartment','service apartment':'Apartment',
  'house':'House','independent house':'House',
  'villa':'Villa','bungalow':'Villa',
  'plot':'Plot','land':'Land','agricultural land':'Agricultural Land',
  'godown':'Godown','shed':'Shed','industrial building':'Industrial Building',
  'shop':'Shop / Office','office':'Shop / Office','shop / office':'Shop / Office',
  'office space':'Shop / Office','commercial shop':'Shop / Office','showroom':'Shop / Office',
  'pg':'P/G Hostel',
  'commercial':'Commercial Building','commercial building':'Commercial Building',
  'farm house':'Farm House','farmhouse':'Farm House',
  'hotel':'Hotel','resorts':'Resorts','guest house':'Guest House','guesthouse':'Guest House',
  'p/g hostel':'P/G Hostel','pg hostel':'P/G Hostel','hostel':'P/G Hostel',
  'home stay':'Home Stay','homestay':'Home Stay',
  'dormitory':'Dormitory','function hall':'Function Hall',
  'bachelor room':'Bachelor Room','space':'Space','others':'Others',
};
const normType = v => PT_MAP[String(v||'').trim().toLowerCase()] || (v && String(v).trim()) || '';

const normAreaUnit = v => {
  if (!v) return '';
  const s = String(v).toLowerCase().replace(/[\s.]+/g, '');
  if (/sq?(ft|feet)/.test(s))  return 'Sq.ft';
  if (/sq?m/.test(s))          return 'Sq.Meter';
  if (/cent/.test(s))          return 'Cent';
  if (/acre/.test(s))          return 'Acre';
  if (/hect/.test(s))          return 'Hectare';
  return 'Sq.ft';
};

const normFurnished = v => {
  if (!v) return '';
  const s = String(v).toLowerCase();
  if (s.includes('fully'))                       return 'Fully Furnished';
  if (s.includes('semi') || /woodwork|modular/.test(s)) return 'Semi Furnished';
  if (s.includes('un') || s.startsWith('not'))   return 'Un Furnished';
  if (s.includes('furnished'))                   return 'Fully Furnished';
  return '';
};

const normPostedBy = v => {
  if (!v) return 'Agent';
  const s = String(v).toLowerCase();
  if (s.includes('owner'))                       return 'Owner';
  if (s.includes('agent') || s.includes('broker')) return 'Agent';
  if (s.includes('dev'))                         return 'Developer';
  if (s.includes('prom'))                        return 'Promoter';
  return 'Agent';
};

const AVAIL_BUCKETS = ['Immediately','in a week','in 15 days','in a Month','in 3 month','in 6 month','in a Year'];
const normAvailable = raw => {
  if (!raw) return 'Immediately';
  const s = String(raw).trim();
  if (AVAIL_BUCKETS.includes(s)) return s;
  const d = new Date(s);
  if (isNaN(d.getTime())) return 'Immediately';
  const days = Math.round((d - new Date()) / 86400000);
  if (days <= 7)   return 'Immediately';
  if (days <= 15)  return 'in a week';
  if (days <= 30)  return 'in 15 days';
  if (days <= 90)  return 'in a Month';
  if (days <= 180) return 'in 3 month';
  if (days <= 365) return 'in 6 month';
  return 'in a Year';
};

const normRentType = v => {
  if (!v) return '';
  const s = String(v).trim();
  const valid = ['Monthly','Weekly','Fortnightly','Daily','Lease'];
  if (valid.includes(s)) return s;
  // Anything else (Family, Bachelor, etc.) is tenant preference, not period → drop here
  return '';
};

// Resolve the live propertyMode (Rent/Sale) from whichever column the CSV uses.
// New-style CSV uses `heading`. Old-style CSV uses `propertyMode`.
const resolveMode = row => {
  const h = String(row.heading || '').trim();
  if (h === 'Rent' || h === 'Sale') return h;
  const m = String(row.propertyMode || '').trim();
  if (m === 'Rent' || m === 'Sale') return m;
  return 'Rent';
};

// ---------- CSV parser ----------
function parseCsv(content) {
  if (content.charCodeAt(0) === 0xFEFF) content = content.slice(1);
  const lines = [];
  let cur = [], val = '', inQ = false;
  for (let i = 0; i < content.length; i++) {
    const c = content[i];
    if (inQ) {
      if (c === '"' && content[i + 1] === '"') { val += '"'; i++; }
      else if (c === '"') inQ = false;
      else val += c;
    } else {
      if (c === '"') inQ = true;
      else if (c === ',') { cur.push(val); val = ''; }
      else if (c === '\r') { /* skip */ }
      else if (c === '\n') { cur.push(val); lines.push(cur); cur = []; val = ''; }
      else val += c;
    }
  }
  if (val !== '' || cur.length) { cur.push(val); lines.push(cur); }
  const headers = lines.shift();
  return lines
    .filter(l => l.some(v => v !== ''))
    .map(l => Object.fromEntries(headers.map((h, i) => [h, l[i] == null ? '' : l[i]])));
}

// ---------- Row → AddModel doc ----------
// Same shape the marketing endpoint produces, but status='active' instead of 'complete'.
// Treats "N/A" / "NA" / "-" / "none" / "null" as empty.
// Normalizers (above) coerce raw values to live form dropdown vocabulary.
const FILL_PLACEHOLDERS = {
  phoneNumber: '-', propertyMode: '-', propertyType: '-', postedBy: '-',
  rentType: '-', floorNo: '-', bedrooms: '-', state: '-', city: '-',
  area: '-', areaUnit: '-', availableDate: '-',
  totalArea: 1, // 1 not 0 — Approved page filter rejects 0
};

function toDoc(row, rentId, sourceTag) {
  // s() treats N/A markers as truly empty.
  const s = k => {
    const v = row[k];
    if (v == null) return '';
    const t = String(v).trim();
    return NA_RE.test(t) ? '' : t;
  };
  // n() strips commas/units and parses numeric, undefined if blank.
  const n = k => {
    const v = s(k);
    if (v === '') return undefined;
    const cleaned = v.replace(/[^\d.-]/g, '');
    if (cleaned === '' || cleaned === '-' || cleaned === '.') return undefined;
    const num = Number(cleaned);
    return Number.isFinite(num) ? num : undefined;
  };

  const mode = resolveMode(row);

  // streetName may live in either column name.
  const street = s('streetName') || s('streetName / nagar / doorNumber') || '';

  // "Call Owner" trigger: rentalAmount missing (N/A in CSV) or equal to 1.
  // We still write rentalAmount=1 (passes Approved-page truthy filter); the UI shows
  // "Call Owner" because callForRent=true takes priority over the number.
  const rawRent = n('rentalAmount');
  const isCallOwner = rawRent === undefined || rawRent === 1;

  // Description: original ad text only. No source URL, no source tag, no review markers.
  const description = s('description') || undefined;

  const doc = {
    rentId,
    base: 'CH',
    status: 'active',                  // ← live immediately
    createdBy: 'Admin',
    addedBy: sourceTag,                 // ← per-CSV tag for audit + undo

    propertyMode:  mode,                                       // Rent / Sale (live schema)
    propertyType:  normType(s('propertyType')) || '-',
    rentType:      normRentType(s('rentType')) || (mode === 'Rent' ? 'Monthly' : ''),
    // rentalAmount: 1 placeholder keeps the row visible on the Approved page
    // (its filter rejects 0). UI shows "Call Owner" when callForRent === true.
    rentalAmount:  isCallOwner ? 1 : rawRent,
    callForRent:   isCallOwner,
    totalArea:     n('totalArea')    ?? 1,
    areaUnit:      normAreaUnit(s('areaUnit')) || 'Sq.ft',
    bedrooms:      s('bedrooms')     || '-',
    postedBy:      normPostedBy(s('postedBy')),
    availableDate: normAvailable(s('availableDate')),

    country:  'India',
    state:    s('state')    || 'Tamil Nadu',
    district: s('district') || 'Chennai',
    city:     s('city')     || 'Chennai',
    area:     s('area')     || '-',
    pinCode:  n('pinCode'),

    phoneNumber:          s('phoneNumber')    || '-',
    alternatePhone:       s('alternatePhone'),
    countryCode:          '+91',
    alternateCountryCode: '+91',

    ownerName:       s('ownerName'),
    securityDeposit: n('securityDeposit'),
    propertyAge:     s('propertyAge'),
    floorNo:         s('floorNo')    || '-',
    carParking:      s('carParking'),
    lift:            s('lift'),
    furnished:       normFurnished(s('furnished')),
    facing:          s('facing'),
    foodHabit:       s('foodHabit'),
    negotiation:     s('negotiation'),
    streetName:      street,
    description,

    photos: [],
    video: [],
  };

  for (const [k, ph] of Object.entries(FILL_PLACEHOLDERS)) {
    const cur = doc[k];
    if (cur === undefined || cur === null || String(cur).trim() === '') doc[k] = ph;
  }
  return doc;
}

// ---------- Main ----------
async function main() {
  if (!process.env.MONGO_URI) {
    console.error('ERROR: MONGO_URI missing. Run from the PPC folder so .env loads.');
    process.exit(1);
  }

  console.log(`Sources for this run:`);
  csvPaths.forEach(p => console.log(`   ${sourceTagOf(p).padEnd(35)} ← ${p}`));
  console.log();

  console.log('Connecting to MongoDB ...');
  await mongoose.connect(process.env.MONGO_URI);
  console.log('Connected.\n');

  try {
    // -------- UNDO mode --------
    if (UNDO) {
      const tags = csvPaths.map(sourceTagOf);
      const target = { addedBy: { $in: tags } };
      const existing = await AddModel.countDocuments(target);
      console.log(`Found ${existing} doc(s) tagged with: ${tags.join(', ')}`);
      if (DRY_RUN) {
        console.log(`-- DRY RUN: would delete ${existing}. No changes made. --`);
        return;
      }
      if (existing === 0) { console.log('Nothing to undo. Done.'); return; }
      const res = await AddModel.deleteMany(target);
      console.log(`Deleted ${res.deletedCount} document(s). Done.`);
      return;
    }

    // -------- Idempotency guard (per source) --------
    if (!FORCE) {
      const conflicts = [];
      for (const p of csvPaths) {
        const tag = sourceTagOf(p);
        const n = await AddModel.countDocuments({ addedBy: tag });
        if (n > 0) conflicts.push({ tag, n });
      }
      if (conflicts.length > 0) {
        console.error('STOPPING: these source tags already have rows in the DB:');
        conflicts.forEach(c => console.error(`   ${c.tag}: ${c.n} doc(s)`));
        console.error('\nOptions:');
        console.error('   --undo               delete the existing batch first');
        console.error('   --force              import anyway (will create duplicates)');
        process.exit(2);
      }
    }

    // -------- Parse all CSVs and collect rent rows --------
    const allRows = [];   // { sourceTag, row }
    for (const p of csvPaths) {
      if (!fs.existsSync(p)) {
        console.error(`Skipping (not found): ${p}`);
        continue;
      }
      const sourceTag = sourceTagOf(p);
      const csv = fs.readFileSync(p, 'utf8');
      const rows = parseCsv(csv);
      const rentRows = rows.filter(r => resolveMode(r) === 'Rent');
      console.log(`${sourceTag}: ${rows.length} total, ${rentRows.length} rent`);
      rentRows.forEach(row => allRows.push({ sourceTag, row }));
    }
    console.log(`\nTotal to import: ${allRows.length} rows`);
    if (DRY_RUN) console.log(`-- DRY RUN: no DB writes will happen --`);

    // -------- Reserve sequential rentIds (global max + 1 across all bases) --------
    const latest = await AddModel.findOne().sort({ rentId: -1 }).lean();
    let nextId = (latest && latest.rentId) ? latest.rentId + 1 : 1001;
    console.log(`First rentId: ${nextId} (last existing: ${latest?.rentId ?? 'none'})\n`);

    // -------- Insert one by one --------
    const report = { startedAt: new Date().toISOString(), sources: csvPaths.map(sourceTagOf), base: 'CH', status: 'active', ok: [], fail: [] };
    for (let i = 0; i < allRows.length; i++) {
      const { sourceTag, row } = allRows[i];
      const doc = toDoc(row, nextId, sourceTag);
      try {
        if (!DRY_RUN) await AddModel.create(doc);
        console.log(`[${String(i + 1).padStart(3)}/${allRows.length}] OK  rentId=${nextId}  ${sourceTag.padEnd(32)}  ${doc.propertyType.padEnd(20)} ${doc.area.padEnd(20)} ph=${doc.phoneNumber}`);
        report.ok.push({ rentId: nextId, source: sourceTag, area: doc.area, propertyType: doc.propertyType, rentalAmount: doc.rentalAmount, phoneNumber: doc.phoneNumber });
        nextId++;
      } catch (err) {
        console.error(`[${i + 1}] FAIL ${sourceTag} ${doc.area} ${doc.propertyType} -- ${err.message}`);
        report.fail.push({ source: sourceTag, csvRow: i + 1, area: doc.area, propertyType: doc.propertyType, error: err.message });
      }
    }
    report.finishedAt = new Date().toISOString();
    report.summary = { inserted: report.ok.length, failed: report.fail.length, dryRun: DRY_RUN };

    console.log(`\nDONE. inserted=${report.ok.length} failed=${report.fail.length}${DRY_RUN ? ' (DRY RUN)' : ''}`);
    const reportPath = path.join(__dirname, `import-active-report-${Date.now()}.json`);
    fs.writeFileSync(reportPath, JSON.stringify(report, null, 2));
    console.log(`Report: ${reportPath}`);
    if (!DRY_RUN) {
      console.log(`\nThese are LIVE now — visible on the Chennai-scoped public site.`);
      console.log(`To remove this batch later:  node import-rents-active-chennai.js --undo`);
    }
  } finally {
    await mongoose.disconnect();
  }
}

main().catch(err => { console.error('Fatal:', err); process.exit(1); });
