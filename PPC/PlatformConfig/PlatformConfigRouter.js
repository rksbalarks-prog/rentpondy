/**
 * Platform settings the admin can switch (9 Dec 2026).
 *
 *   chennaiEnabled  — the Pondicherry / Chennai city split. OFF = the app and
 *                     website hide the Chennai pill and every list shows all
 *                     records as one city (utils/baseFilter.js).
 *   stayFinderCap   — Google Places requests the Stay Finder may make a month
 *                     (StayFinder/StayFinderRouter.js).
 *
 * Routes (mounted under /PPC):
 *   GET /platform-config                 public: { chennaiEnabled, bases }
 *   GET /admin/platform-config           admin token
 *   PUT /admin/platform-config           admin token: { chennaiEnabled?, stayFinderCap? }
 */
const express = require('express');
const mongoose = require('mongoose');
const { requireAdmin } = require('../utils/adminAuth');
const { setChennaiEnabled } = require('../utils/cityConfig');

const platformSettingSchema = new mongoose.Schema(
  {
    key: { type: String, required: true, unique: true },
    chennaiEnabled: { type: Boolean, default: true },
    stayFinderCap: { type: Number, default: 300, min: 0 },
    updatedBy: { type: String, default: '' },
  },
  { timestamps: true }
);

const PlatformSetting =
  mongoose.models.PlatformSetting || mongoose.model('PlatformSetting', platformSettingSchema);

const KEY = 'main';

async function getSettings() {
  let doc = await PlatformSetting.findOne({ key: KEY }).lean();
  if (!doc) {
    doc = (await PlatformSetting.findOneAndUpdate(
      { key: KEY },
      { $setOnInsert: { key: KEY } },
      { upsert: true, new: true, setDefaultsOnInsert: true }
    )).toObject();
  }
  return doc;
}

async function refresh() {
  try {
    const s = await getSettings();
    setChennaiEnabled(s.chennaiEnabled !== false);
  } catch (e) {
    // DB not ready yet: keep the last known value
  }
}

// Read once the DB is connected, then every minute (a second server process,
// if any, also picks up a change made through the other one).
if (mongoose.connection.readyState === 1) refresh();
else mongoose.connection.once('open', refresh);
setInterval(refresh, 60 * 1000).unref();

const publicView = (s) => ({
  chennaiEnabled: s.chennaiEnabled !== false,
  bases: s.chennaiEnabled !== false ? ['PY', 'CH'] : ['PY'],
});

const router = express.Router();

router.get('/platform-config', async (req, res) => {
  try {
    res.set('Cache-Control', 'no-store');
    res.json(publicView(await getSettings()));
  } catch (e) {
    res.status(500).json({ message: 'Could not read the settings.' });
  }
});

router.get('/admin/platform-config', requireAdmin, async (req, res) => {
  try {
    res.json(await getSettings());
  } catch (e) {
    res.status(500).json({ message: 'Could not read the settings.' });
  }
});

router.put('/admin/platform-config', requireAdmin, async (req, res) => {
  try {
    const body = req.body || {};
    const set = {
      updatedBy: String((req.admin && (req.admin.name || req.admin.userName)) || req.headers['x-admin-name'] || '').slice(0, 80),
    };
    if (typeof body.chennaiEnabled === 'boolean') set.chennaiEnabled = body.chennaiEnabled;
    if (body.stayFinderCap !== undefined) {
      const cap = parseInt(body.stayFinderCap, 10);
      if (!(cap >= 0 && cap <= 5000)) {
        return res.status(400).json({ message: 'Monthly limit must be between 0 and 5000.' });
      }
      set.stayFinderCap = cap;
    }
    const doc = await PlatformSetting.findOneAndUpdate(
      { key: KEY },
      { $set: set, $setOnInsert: { key: KEY } },
      { upsert: true, new: true, setDefaultsOnInsert: true }
    ).lean();
    setChennaiEnabled(doc.chennaiEnabled !== false);
    res.json(doc);
  } catch (e) {
    res.status(500).json({ message: 'Could not save the settings.' });
  }
});

module.exports = { router, getSettings, PlatformSetting };
