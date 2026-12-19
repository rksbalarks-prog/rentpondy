const express = require('express');
const router = express.Router();
const AdminOtpNumber = require('./AdminOtpNumberModel');
const { getOrCreateDoc, normalize, KEY } = require('../utils/adminOtpNumbers');

/**
 * Admin-panel control for the ADMIN office OTP phone numbers.
 *   GET  /admin-otp-numbers  -> { success, numbers: [...] }
 *   PUT  /admin-otp-numbers  -> body { numbers: [...] } replaces the whole list
 */

// 🔹 GET current admin OTP numbers (seeds from the file map on first access).
router.get('/admin-otp-numbers', async (req, res) => {
  try {
    const doc = await getOrCreateDoc();
    res.status(200).json({ success: true, numbers: doc.numbers || [] });
  } catch (error) {
    console.error('Get admin-otp-numbers error:', error);
    res.status(500).json({
      success: false,
      message: 'Failed to fetch admin OTP numbers',
      error: error.message,
    });
  }
});

// 🔸 PUT replace the whole list. Each entry is normalised to a 10-digit number;
//    invalid/short entries are dropped. At least one valid number is required
//    so admins can never lock themselves out of OTP login.
router.put('/admin-otp-numbers', async (req, res) => {
  try {
    const { numbers } = req.body;

    if (!Array.isArray(numbers)) {
      return res.status(400).json({
        success: false,
        message: 'numbers must be an array of phone numbers',
      });
    }

    const clean = normalize(numbers);
    if (clean.length === 0) {
      return res.status(400).json({
        success: false,
        message: 'Provide at least one valid 10-digit phone number',
      });
    }

    const doc = await AdminOtpNumber.findOneAndUpdate(
      { key: KEY },
      { $set: { numbers: clean } },
      { new: true, upsert: true }
    );

    res.status(200).json({ success: true, numbers: doc.numbers });
  } catch (error) {
    console.error('Update admin-otp-numbers error:', error);
    res.status(500).json({
      success: false,
      message: 'Failed to update admin OTP numbers',
      error: error.message,
    });
  }
});

module.exports = router;
