// UserCall flags (added 15 Dec 2026).
//
// The website "My Called List" and the admin "User Call List" rows come from
// the EXISTING ContactLog collection (written by POST /contact-send-property
// on every call tap), which this feature only READS. Soft-delete / undo /
// permanent-delete must not write to ContactLog, so the remove state lives in
// this new collection instead, keyed by the ContactLog row's _id.
// Nothing is ever really deleted: "permanent delete" only hides the row.
const mongoose = require('mongoose');

const RpUserCallFlagSchema = new mongoose.Schema(
  {
    sourceId: { type: String, required: true, unique: true, index: true },
    source: { type: String, default: 'contactLog' },
    isDeleted: { type: Boolean, default: false },
    purged: { type: Boolean, default: false }, // admin "Permanent Delete" (hidden everywhere)
    deletedAt: { type: Date, default: null },
    restoredAt: { type: Date, default: null },
    purgedAt: { type: Date, default: null },
  },
  { timestamps: true, collection: 'rp_user_call_flags' }
);

module.exports =
  mongoose.models.RpUserCallFlag ||
  mongoose.model('RpUserCallFlag', RpUserCallFlagSchema);
