const AdminOtpNumber = require('../Admin/AdminOtpNumberModel');
const officeMobileMap = require('./officeMobileMap');

/**
 * DB-backed source of the ADMIN OTP phone numbers, replacing the static
 * officeMobileMap.ADMIN list. Reads/seeds a singleton document and always
 * falls back to the static file map if the DB is empty or unreachable, so
 * admin login OTP keeps working no matter what.
 */
const KEY = 'adminOtpNumbers';

// Normalise an arbitrary list to clean 10-digit strings: strip non-digits,
// take the last 10 digits, drop anything shorter, and de-duplicate.
function normalize(list) {
  const seen = new Set();
  const out = [];
  for (const raw of list || []) {
    const digits = String(raw).replace(/\D/g, '');
    if (digits.length < 10) continue;
    const ten = digits.slice(-10);
    if (seen.has(ten)) continue;
    seen.add(ten);
    out.push(ten);
  }
  return out;
}

// Read the singleton doc, seeding it from officeMobileMap.ADMIN the first time
// so the existing numbers carry over with zero behaviour change.
async function getOrCreateDoc() {
  let doc = await AdminOtpNumber.findOne({ key: KEY });
  if (!doc) {
    doc = await AdminOtpNumber.create({
      key: KEY,
      numbers: normalize(officeMobileMap.ADMIN || []),
    });
  }
  return doc;
}

// The current admin OTP numbers (10-digit strings). Never throws: on any DB
// problem it returns the static file map so login OTP is never blocked.
async function getAdminOtpNumbers() {
  try {
    const doc = await getOrCreateDoc();
    if (doc.numbers && doc.numbers.length) return doc.numbers;
    return normalize(officeMobileMap.ADMIN || []);
  } catch (e) {
    console.error('getAdminOtpNumbers fallback to file map:', e.message);
    return normalize(officeMobileMap.ADMIN || []);
  }
}

module.exports = { getAdminOtpNumbers, getOrCreateDoc, normalize, KEY };
