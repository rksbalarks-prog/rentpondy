const mongoose = require('mongoose');

/**
 * Singleton document holding the ADMIN office OTP phone numbers used at admin
 * panel login (SMS OTP recipients + the Firebase-allowed numbers) and for the
 * "new admin created" WhatsApp alert.
 *
 * Previously these lived hard-coded in utils/officeMobileMap.js. This document
 * makes them editable from the admin panel. It is seeded from that file on
 * first access (see utils/adminOtpNumbers.js) so behaviour is unchanged until
 * an admin edits the list. A fixed `key` keeps it to a single record.
 */
const adminOtpNumberSchema = new mongoose.Schema(
  {
    key: { type: String, default: 'adminOtpNumbers', unique: true },
    // 10-digit phone numbers (strings).
    numbers: { type: [String], default: [] },
  },
  { timestamps: true }
);

module.exports = mongoose.model('AdminOtpNumber', adminOtpNumberSchema);
