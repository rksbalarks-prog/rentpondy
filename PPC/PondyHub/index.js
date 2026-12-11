// Pondy Pass (shared login across Rent Pondy / Pondy Property / Pondy Job) —
// Rent Pondy wiring. See ./router.js for the routes and ./ticket.js for the
// ticket format (shared byte-for-byte with Pondy Property and Pondy Job).
//
// Wiring, in server.js:
//     import pondyHub from './PondyHub/index.js';
//     app.use('/PPC', pondyHub.router);
//     ...and `hubTicket: pondyHub.ticketFor(phone)` in the Firebase login reply ONLY
//     (never in verify-otp-rent: that OTP can be read by others, see ./otp.js).
//
// Admin routes (/hub/admin/*) follow this backend's admin API: no session, the
// admin's name rides the x-admin-name header (same as the SmartGrowth / YouTube panels).

const axios = require('axios');
const createHubRouter = require('./router');
const ticket = require('./ticket');
const UserLogin = require('../user/UserModel');

const OWN = 'rp';

// Same SMS Idea gateway, wording and DLT template as /send-otp-rent.
async function sendSms(phone, otp) {
  try {
    const { data } = await axios.get(`${process.env.SMS_BASE_URL || 'https://www.smsidea.co.in'}/smsstatuswithid.aspx`, {
      timeout: 20000,
      params: {
        mobile: process.env.SMS_USERNAME,
        pass: process.env.SMS_PASSWORD,
        senderid: process.env.SMS_SENDER_ID,
        to: `91${phone}`,
        msg: `Your OTP is: ${otp}. Thanks for using Rent Pondy`,
        route: 1,
        msgtype: 'text',
        format: 'json',
        tempid: process.env.DLT_TEMPLATE_ID,
      },
    });
    return (typeof data === 'string' && data.includes('Message Id')) ||
      !!(data && data.status && String(data.status).toLowerCase() === 'success');
  } catch (_) {
    return false;
  }
}

const router = createHubRouter({
  own: OWN,
  UserLogin,
  adminGuard: [],
  adminName: (req) => String(req.headers['x-admin-name'] || ''),
  sendSms,
});

module.exports = {
  router,
  ticketFor: (phone) => ticket.ticketFor(phone, OWN),
};
