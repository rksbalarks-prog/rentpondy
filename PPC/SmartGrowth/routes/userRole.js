// App > "Owner or Tenant?" after login (owner, 1 Dec 2026).
//
//   GET  /user/role?phone=XXXXXXXXXX            -> { role: 'owner' | 'tenant' | '' }
//   POST /user/select-role { phoneNumber, role }  role = owner | tenant
//
// The website (Rent_Pondy User) and the Play Store app (rentpondy_flutter) ask
// once after login until the user chooses (Skip = ask again next login). The
// choice:
//   * is kept on every login record of the number (UserLogin.userRole) — what
//     decides whether the app asks again;
//   * auto-sets the admin Login Report remark: owner -> "seller" (shown as
//     Owner), tenant -> "buyer" (shown as Tenant);
//   * sends the matching WhatsApp template (Owner-only / Tenant-only button), so
//     the person continues with ONLY that flow on WhatsApp — the register bot
//     answers the tap exactly like a tap on the welcome template.
//
// Abuse guard: only a number that has really logged in (OTP verified / direct
// verified) can choose, and the template goes out at most once a day per number
// and role (engine/registerBot.sendRoleTemplate).

const express = require('express');
const U = require('../util');

const router = express.Router();

const UserLogin = () => require('../../user/UserModel');

router.get('/user/role', async (req, res) => {
  try {
    const phone = U.key10(req.query.phone || req.query.phoneNumber);
    if (!/^\d{10}$/.test(phone)) return res.status(400).json({ message: 'phone is required' });
    const u = await UserLogin().findOne({ phone, userRole: { $in: ['owner', 'tenant'] } })
      .sort({ userRoleAt: -1 }).select('userRole').lean();
    res.json({ role: u ? u.userRole : '' });
  } catch (e) {
    console.error('[user-role] get', e.message);
    res.status(500).json({ message: 'Error reading role' });
  }
});

router.post('/user/select-role', async (req, res) => {
  try {
    const phone = U.key10((req.body && (req.body.phoneNumber || req.body.phone)) || '');
    const role = String((req.body && req.body.role) || '').trim().toLowerCase();
    if (!/^\d{10}$/.test(phone)) return res.status(400).json({ message: 'phoneNumber is required' });
    if (!['owner', 'tenant'].includes(role)) return res.status(400).json({ message: 'role must be owner or tenant' });

    const Login = UserLogin();
    const known = await Login.exists({ phone, $or: [{ otpStatus: 'verified' }, { directVerified: true }] });
    if (!known) return res.status(403).json({ message: 'Please log in first' });

    const now = new Date();
    const remark = role === 'owner' ? 'seller' : 'buyer';
    await Login.updateMany({ phone }, { $set: {
      userRole: role, userRoleAt: now,
      remarks: remark, updatedBy: 'App (user chose ' + (role === 'owner' ? 'Owner' : 'Tenant') + ')', updateDate: now,
    } });

    let wa = { sent: false, reason: '' };
    try { wa = await require('../engine/registerBot').sendRoleTemplate(phone, role); }
    catch (e) { wa = { sent: false, reason: e.message }; }
    if (wa.sent) await Login.updateMany({ phone }, { $set: { userRoleWaAt: now } });

    res.json({ ok: true, role, remark, whatsapp: !!wa.sent, whatsappNote: wa.sent ? '' : (wa.reason || '') });
  } catch (e) {
    console.error('[user-role] select', e.message);
    res.status(500).json({ message: 'Error saving role' });
  }
});

module.exports = router;
