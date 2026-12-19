// One approved template to one number, by template NAME - the only way the older
// screens (queue, admin panel, daily report) send WhatsApp since OneMSG was
// removed (owner, 18 Dec 2026: "only SmartGrowth").
//
//   send(name, to, params, {campaign, max})  -> { ok, error, noRetry }
//   officeText(to, text)                     -> { ok, via: 'chat' | 'template', error }
//
// officeText: what a staff member typed. Inside WhatsApp's 24 hours it goes as
// written; outside, only a template can reach them - rp_office_message carries it.

const sg = require('./client');
const tpl = require('./templates');
const { sendTemplate } = require('./sender');
const { blocks } = require('./guards');
const U = require('./util');

const val = (v, max) => (String(v === undefined || v === null ? '' : v).replace(/\s+/g, ' ').trim() || '-').slice(0, max);
/** 91 + ten digits, '' when it is not an Indian mobile. */
function num91(to) {
  const d = String(to || '').replace(/\D/g, '').replace(/^0+/, '');
  const n = d.length === 10 ? '91' + d : d;
  return /^91[6-9]\d{9}$/.test(n) ? n : '';
}
const bodyError = (r) => {
  const d = r.data && typeof r.data === 'object' ? r.data : null;
  return !!(d && (d.error || d.errors || d.success === false));
};

async function send(name, to, params = [], { campaign = '', max = 200 } = {}) {
  const num = num91(to);
  if (!num) return { ok: false, error: 'not a valid Indian mobile number', noRetry: true };
  if (await blocks.isBlocked(num)) return { ok: false, error: 'this number asked us to stop WhatsApp messages', noRetry: true };
  const lib = await tpl.fetchTemplates();
  if (!lib.ok) return { ok: false, error: lib.message };
  const t = lib.templates.find((x) => x.name === name);
  if (!t || !/^APPROVED/i.test(t.status)) return { ok: false, error: 'template ' + name + ' is ' + (t ? t.status : 'not on the account'), noRetry: true };
  const r = await sendTemplate({ templateId: t.id, campaignName: campaign || name, phones: [num], bodyParams: params.map((p) => val(p, max)) });
  if (r.okSend && !bodyError(r)) return { ok: true, error: '' };
  return { ok: false, error: r.msg || 'HTTP ' + r.code, noRetry: r.code === 0 ? false : r.code < 500 };
}

async function inWindow(num, s) {
  const r = await sg.request('GET', '/api/user-chats/' + num, null, 30, s);
  const msgs = sg.ok(r) && r.data && Array.isArray(r.data.messages) ? r.data.messages : [];
  return msgs.some((m) => m && U.digits(m.from) === num && Date.parse(m.createdOn || '') > Date.now() - 23 * 3600000);
}

async function officeText(to, text) {
  const num = num91(to);
  if (!num) return { ok: false, error: 'not a valid Indian mobile number' };
  if (await blocks.isBlocked(num)) return { ok: false, error: 'this number asked us to stop WhatsApp messages' };
  const s = await sg.settings();
  if (await inWindow(num, s)) {
    const r = await sg.request('POST', '/api/send-raw-message', { messaging_product: 'whatsapp', to: num, type: 'text', text: { body: String(text).slice(0, 4000) } }, 60, s);
    if (sg.ok(r) && !bodyError(r)) return { ok: true, via: 'chat', error: '' };
  }
  if (val(text, 5000).length > 700) return { ok: false, error: 'They have not written to us in 24 hours: keep the message under 700 characters.' };
  return { via: 'template', ...(await send('rp_office_message', num, [text], { campaign: 'RP office message', max: 700 })) };
}

module.exports = { send, officeText, num91 };
