// Autobot > WhatsApp Register — the Owner / Tenant registration + payment bot.
//
// The flow (owner, 30 Nov / 1 Dec 2026):
//   1. A person taps "Owner" or "Tenant" on the Rent Pondy welcome template
//      -> the matching registration FORM (a Meta Flow) opens.
//   2. They submit it
//      -> Owner : a property is created in the admin PreApproved queue (AddModel,
//                 status 'complete', rentId = max + 1 — same as the app)
//      -> Tenant: a requirement is created (BuyerAssistance, Ra_Id = max + 1 —
//                 same as the app's add-buyerAssistance-rent)
//      -> we reply with a "Pay now" button.
//   3. They tap "Pay now"
//      -> one card per ACTIVE plan from the app (owner: pricingplans, tenant:
//         buyerplans), each with its own "Pay now" link.
//   4. That link (/wa-pay/<ref>, routes/waPay.js) opens PayU for that plan, with
//      the app's own success URL — so paying activates the listing exactly as a
//      payment from the app does.
//   5. "Buy points" (More options, or typing "points") -> one card per active
//      points pack (the app's PointsPlan); paid through the app's own points
//      PayU callback, which credits PointsBalance — points are a separate
//      product from the tenant assistance plans (owner, 7 Dec 2026).
//
// WHY A POLLING BOT, not a webhook: SmartGrowth does not reliably push inbound
// to us, so — exactly like PM's WhatsappBot — we POLL the SmartGrowth inbox
// every minute: GET /api/get-my-chats (threads) -> GET /api/user-chats/<n>
// (messages). A tapped button comes back as an ordinary inbound message; a
// SUBMITTED form comes back at /message/get-flow-response. We answer with
// /api/send-raw-message (the raw Meta passthrough that carries Flows/buttons).
//
// SAFETY / IDEMPOTENCY: every tap and every submission is CLAIMED under a
// unique eventKey in sg_send_logs BEFORE it is answered, so the same tap is
// never answered twice however often the minute-poll re-reads it. Blocked
// numbers are never messaged. Every number is normalised to 91XXXXXXXXXX before
// a send — a malformed number burns a WhatsApp credit on a "lame" send, so one
// that will not normalise is skipped, not sent (owner's rule, 30 Nov 2026).
//
// GATING: armed only when SG_REGISTER_BOT=1 (see scheduler.startRegister); like
// SMARTGROWTH_RUNNER, exactly one server should carry it.

const crypto = require('crypto');
const sg = require('../client');
const U = require('../util');
const { SgSendLog, SgRegister, SgWaPay, SgBrand } = require('../models');
const { blocks } = require('../guards');

// ── Config (env-overridable; live flow ids from 30 Nov 2026) ─────────────────
const OWNER_FLOW_ID  = String(process.env.SG_OWNER_FLOW_ID  || '2596274857523705');
const TENANT_FLOW_ID = String(process.env.SG_TENANT_FLOW_ID || '1389976813045136');
const OWNER_SCREEN   = String(process.env.SG_OWNER_SCREEN   || 'OWNER');
const TENANT_SCREEN  = String(process.env.SG_TENANT_SCREEN  || 'TENANT');
// 'published' (works for everyone) or 'draft' (opens only for Meta test numbers).
const FLOW_MODE      = String(process.env.SG_FLOW_MODE || 'published').toLowerCase();
// Don't answer taps older than this on a cold start (minutes).
const STALE_MINUTES  = Number(process.env.SG_REGISTER_STALE_MIN) || 30;
// Public base of the pay links: https://rentpondy.com/PPC/PPC -> the app's /PPC.
const PAY_BASE       = String(process.env.WA_PAY_BASE || 'https://rentpondy.com/PPC/PPC').replace(/\/+$/, '');
const PAY_BUTTON_ID  = 'rp_pay_now';

const APP_URL  = String(process.env.RP_APP_URL || 'https://play.google.com/store/apps/details?id=com.apps.rentpondy');
const SITE_URL = String(process.env.RP_SITE_URL || 'https://rentpondy.com').replace(/\/+$/, '');

const OWNER_CTA  = 'List your property';
const TENANT_CTA = 'Search a property';
const OWNER_BODY  = 'Great! 🏠 Tap below to list your property on Rent Pondy — fill what you can, nothing is compulsory. Our team will call you to finish the rest.';
const TENANT_BODY = 'Great! 🔑 Tap below and tell us what you are looking for — fill what you can. We will call you with matching homes.';

/** The SmartGrowth account this bot talks to: a dedicated token (Pondy Property)
 *  from .env first, the saved panel settings only as a fallback. */
async function activeSettings() {
  const envTok  = String(process.env.SG_REGISTER_TOKEN || '').trim();
  const envCode = String(process.env.SG_REGISTER_API_CODE || 'RP_PPC_PJ').trim();
  const base    = String(process.env.SG_REGISTER_BASE || sg.DEFAULT_BASE_URL).replace(/\/+$/, '');
  if (envTok) return { baseUrl: base, apiToken: envTok, apiCode: envCode };
  return await sg.settings();   // falls back to sg_settings / SMARTGROWTH_PANEL_*
}

/** "Owner" / "Tenant" / "Pay now" out of a tapped button body (emoji and case tolerated). */
function classify(body) {
  const full = String(body || '').trim().toLowerCase();
  if (!full) return null;
  // A tapped menu row comes back as "Title, Description" (SmartGrowth's format,
  // seen 1 Dec 2026 — e.g. "Owner: missing details, Complete your property
  // listing"; a line break is guarded too): the keyword is the part before the
  // first comma / line break, so a menu tap is never mistaken for free text.
  const first = full.split(/\r?\n|,/)[0].trim();
  const b = first.length <= 24 ? first : full;
  // Opt-out words (a short message): never answered with a menu — the number is blocked.
  if ((b.length <= 20 && /^\W*(stop|unsubscribe|block|opt\s*out)\W*$/.test(b)) ||
      /unsubscribe|(stop|don'?t|do not)\s+(sending|send|messag)/.test(b)) return 'stop';
  // Anything longer than a button title is free text: the welcome menu (owner,
  // 1 Dec 2026: "if they type anything then this would appear").
  if (b.length > 24) return 'other';
  // The shared number (owner, 2 Dec 2026): the business buttons of the brand
  // welcome, and Pondy Property's Seller / Buyer. Seller / buyer "missing
  // details" / "Fix … details" are checked before Rent's owner/tenant ones.
  if (/^\W*rent\s*pondy\W*$|brand_rent/.test(b)) return 'brand_rent';
  if (/^\W*pondy\s*propert(y|ies)\W*$|brand_pp/.test(b)) return 'brand_pp';
  if (/^\W*pondy\s*jobs?\W*$|brand_job/.test(b)) return 'brand_job';
  // "Buy points" / "points" (owner, 7 Dec 2026) — before seller/buyer, as "buy points" contains "buy".
  if (/(^|[^a-z])points?([^a-z]|$)|rp_points|pj_points/.test(b)) return 'points';
  // Pondy Job (owner, 14 Dec 2026): Employer / Job seeker, their "missing info" /
  // "Fix job details" / "Fix my profile", "Post my job", "Matched jobs" /
  // "Matched candidates" — before Rent's owner/tenant ones, as "Employer: missing
  // info" also contains "missing". Generic words (points, app, web, more, pay now,
  // a plain "matched") stay generic and are answered by the number's business.
  if (/missing|fill|fix/.test(b) && /employer|seeker|(^|[^a-z])job|profile/.test(b)) return /seeker|profile/.test(b) ? 'fill_seeker' : 'fill_employer';
  if (/(^|[^a-z])seekers?([^a-z]|$)|pj_seeker/.test(b)) return 'seeker';
  if (/(^|[^a-z])employers?([^a-z]|$)|pj_employer/.test(b)) return 'employer';
  if (/^\W*post\s*(my\s*|a\s*)?jobs?\W*$|pj_post/.test(b)) return 'post';
  if (/match/.test(b) && /(^|[^a-z])jobs?([^a-z]|$)|candidate|pj_matched/.test(b)) return 'job_matched';
  if (/missing|fill|fix/.test(b) && /seller|buyer/.test(b)) return /buyer/.test(b) ? 'fill_buyer' : 'fill_seller';
  if (/(^|[^a-z])sell(er)?([^a-z]|$)|pp_seller/.test(b)) return 'seller';
  if (/(^|[^a-z])buy(er)?([^a-z]|$)|pp_buyer/.test(b)) return 'buyer';
  if (/(^|[^a-z])pay[\s_]*now([^a-z]|$)/.test(b)) return 'paynow';   // title "Pay now" or id "rp_pay_now"
  if (/(^|[^a-z])photos?([^a-z]|$)/.test(b)) return 'photos';          // "photos", "add photo", "upload photos"
  // The "More" menu (owner, 1 Dec 2026). Checked BEFORE owner/tenant because
  // "Owner: missing details" also contains "owner". Title or row id both match.
  // "Fix owner details" / "Fix tenant details" are the reply-button titles (≤ 20 chars).
  if (/missing|fill[\s_]*(owner|tenant)|fix[\s_]*(owner|tenant)/.test(b)) return /tenant/.test(b) ? 'fill_tenant' : 'fill_owner';
  if (/match/.test(b)) return 'matched';
  if (/download|(^|[^a-z])app([^a-z]|$)|rp_app|pj_app/.test(b)) return 'app';
  if (/website|rp_web|pj_web|^web$/.test(b)) return 'web';
  if (/^\W*more\W*$|rp_more|more options/.test(b)) return 'more';
  if (/(^|[^a-z])owner([^a-z]|$)/.test(b))  return 'owner';
  if (/(^|[^a-z])tenant([^a-z]|$)/.test(b)) return 'tenant';
  // A greeting on its own (owner, 1 Dec 2026): "hi", "hii", "hello", "hey", "hai",
  // "vanakkam", "வணக்கம்", "good morning", "start", "menu" — answered with the
  // Owner / Tenant buttons. Only a short message that STARTS with one of these.
  if (/^(h+i+|h+a+i+|hello+|helo+|hlo+|hey+|hy|vanakk?am|வணக்கம்|good\s*(morning|afternoon|evening|night)|gm|start|menu)([^a-z]|$)/.test(b)) return 'greet';
  return 'other';   // any other typed text -> the welcome menu, on a longer cooldown
}
// Free text gets the menu at most once per this many minutes (a burst of "ok" "ok" "thanks" = one menu).
// Was 30: owner (1 Dec 2026) — someone who did not answer and wrote again got nothing.
const OTHER_COOLDOWN_MIN = Number(process.env.SG_OTHER_COOLDOWN_MIN || 2);

/**
 * The welcome (owner, 1 Dec 2026: "owner, tenant, more option — that's it", with
 * More options being a MENU itself). WhatsApp cannot put reply buttons and a list
 * in ONE message, so the welcome is two messages sent back to back:
 *   1. welcomePayload  — text + [Owner] [Tenant] reply buttons
 *   2. moreMenuPayload — a list whose button "More options" opens the other choices
 * A row tap comes back as its title ("Matched properties"…), read by classify().
 * List limits: button ≤ 20, titles ≤ 24, descriptions ≤ 72, at most 10 rows.
 */
function welcomePayload(to) {
  return {
    messaging_product: 'whatsapp',
    to,
    type: 'interactive',
    interactive: {
      type: 'button',
      body: { text: 'வணக்கம் 👋 Welcome to *Rent Pondy*!\n\nஉங்களுக்கு விரைவாக உதவ, நீங்கள் யார் என்பதை கீழே தேர்வு செய்யுங்கள் 👇\n\n🏠 *Owner* – உங்கள் வீட்டை வாடகைக்கு விட\n🔑 *Tenant* – வாடகைக்கு வீடு தேட' },
      action: { buttons: [
        { type: 'reply', reply: { id: 'rp_owner', title: 'Owner' } },
        { type: 'reply', reply: { id: 'rp_tenant', title: 'Tenant' } },
      ] },
    },
  };
}
// An explicit greeting ("hi") is ALWAYS answered (0 = no cooldown). Was 10: owner (1 Dec 2026) —
// "if hi is sent and user not reply, again they send hi, the message not receiving".
const GREET_COOLDOWN_MIN = Number(process.env.SG_GREET_COOLDOWN_MIN || 0);

/** The "More options" menu: sent right after the welcome, and on "more" / a template's More. */
function moreMenuPayload(to) {
  const row = (id, title, description) => ({ id, title, description });
  return {
    messaging_product: 'whatsapp',
    to,
    type: 'interactive',
    interactive: {
      type: 'list',
      body: { text: '➕ மற்ற விருப்பங்கள் — tap *More options* 👇' },
      action: {
        button: 'More options',
        sections: [{
          title: 'More options',
          rows: [
            row('rp_fill_owner', 'Owner: missing details', 'Complete your property listing'),
            row('rp_fill_tenant', 'Tenant: missing details', 'Complete your rental request'),
            row('rp_matched', 'Matched properties', 'Homes that match what you are looking for'),
            row('rp_points', 'Buy points', 'Points to see owner contact numbers'),
            row('rp_app', 'Download app', 'Get the Rent Pondy app'),
            row('rp_web', 'Visit website', 'rentpondy.com'),
          ],
        }],
      },
    },
  };
}

// The mandatory fields of the app's Edit Property / Edit Tenant pages, with
// their labels — what "missing details" checks a record against.
const OWNER_REQUIRED = [
  ['propertyMode', 'Property mode'], ['propertyType', 'Property type'], ['rentType', 'Rent type'],
  ['rentalAmount', 'Rent amount'], ['totalArea', 'Total area'], ['areaUnit', 'Area unit'],
  ['bedrooms', 'Bedrooms'], ['floorNo', 'Floor'], ['postedBy', 'Posted by'], ['availableDate', 'Available from'],
  ['state', 'State'], ['district', 'District'], ['city', 'City'], ['area', 'Area'], ['pinCode', 'Pin code'],
];
const TENANT_REQUIRED = [
  ['propertyMode', 'Property mode'], ['propertyType', 'Property type'], ['rentType', 'Rent type'],
  ['minPrice', 'Budget from'], ['maxPrice', 'Budget to'], ['bedrooms', 'Bedrooms'], ['floorNo', 'Floor'],
  ['state', 'State'], ['area', 'Area'], ['pinCode', 'Pin code'],
];
function missingOf(rec, required) {
  return required.filter(([k]) => {
    const v = rec ? rec[k] : undefined;
    if (v === undefined || v === null) return true;
    if (k === 'rentalAmount') return !(Number(v) > 0) && !rec.callForRent;
    if (k === 'totalArea') return !(Number(v) > 0);
    const s = String(v).trim();
    return s === '' || s === '-';
  }).map(([, label]) => label);
}

/** TRUE if this body is a submitted Flow (JSON object) rather than typed text. */
function isFormBody(body) {
  const s = String(body || '');
  if (s.charAt(0) !== '{') return false;
  try { const d = JSON.parse(s); return d && typeof d === 'object' && Object.keys(d).length > 0; }
  catch (_) { return false; }
}

/** The interactive-flow message that opens a registration form. */
function flowPayload(to, intent, token, bodyText) {   // token/bodyText: optional, e.g. a 'fill missing details' form
  const owner = intent === 'owner';
  const params = {
    flow_message_version: '3',
    flow_token: token || ((owner ? 'owner-' : 'tenant-') + U.key10(to)),
    flow_id: owner ? OWNER_FLOW_ID : TENANT_FLOW_ID,
    flow_cta: owner ? OWNER_CTA : TENANT_CTA,
    flow_action: 'navigate',
    flow_action_payload: { screen: owner ? OWNER_SCREEN : TENANT_SCREEN },
  };
  if (FLOW_MODE === 'draft') params.mode = 'draft';
  return {
    messaging_product: 'whatsapp',
    to,
    type: 'interactive',
    interactive: {
      type: 'flow',
      body: { text: bodyText || (owner ? OWNER_BODY : TENANT_BODY) },
      footer: { text: 'rentpondy.com' },
      action: { name: 'flow', parameters: params },
    },
  };
}

// Button / link messages use EXACTLY the shape PM's WhatsappBot sends through the
// same /api/send-raw-message every day (body + action only — no text header, no
// footer): on 1 Dec 2026 SmartGrowth answered 2xx to our header+footer versions
// yet nothing reached the phone.

// The reply buttons the bot puts under its messages (owner, 1 Dec 2026: "add
// relevant buttons and the More options menu for all messages"). Titles ≤ 20
// chars, and every title is one classify() already understands, so a tap on
// any of them is answered.
const BTN = {
  payNow:    { id: PAY_BUTTON_ID,   title: 'Pay now' },
  photos:    { id: 'rp_photos',     title: 'Add photos' },
  fixOwner:  { id: 'rp_fix_owner',  title: 'Fix owner details' },
  fixTenant: { id: 'rp_fix_tenant', title: 'Fix tenant details' },
  matched:   { id: 'rp_matched',    title: 'Matched properties' },
  points:    { id: 'rp_points',     title: 'Buy points' },
  owner:     { id: 'rp_owner',      title: 'Owner' },
  tenant:    { id: 'rp_tenant',     title: 'Tenant' },
};

/** Text with up to 3 reply buttons (plain text when there are none). */
function buttonsPayload(to, text, buttons) {
  const btns = (buttons || []).filter(Boolean).slice(0, 3);
  if (!btns.length) return { messaging_product: 'whatsapp', to, type: 'text', text: { body: String(text) } };
  return {
    messaging_product: 'whatsapp',
    to,
    type: 'interactive',
    interactive: {
      type: 'button',
      body: { text: String(text).slice(0, 1000) },
      action: { buttons: btns.map((b) => ({ type: 'reply', reply: { id: b.id, title: b.title } })) },
    },
  };
}

/** A text message with a "Pay now" reply button (plus up to 2 more). */
function payNowPayload(to, text, extra) {
  return buttonsPayload(to, text, [BTN.payNow, ...(extra || [])]);
}

/** A card with one link button (a plan's "Pay now", or "Upload photos"). The
 *  title goes on the body's first line instead of a header. */
function planCardPayload(to, title, text, url, buttonText) {
  const body = String(text).startsWith('*') ? String(text) : '*' + String(title) + '*\n' + String(text);
  return {
    messaging_product: 'whatsapp',
    to,
    type: 'interactive',
    interactive: {
      type: 'cta_url',
      body: { text: body.slice(0, 1000) },
      action: { name: 'cta_url', parameters: { display_text: String(buttonText || 'Pay now').slice(0, 20), url } },
    },
  };
}

// ── The shared number: Rent Pondy + Pondy Property + Pondy Job (owner, 2 Dec 2026) ──
// Pondy Property (Seller / Buyer) lives in its own file; Rent's code paths here
// are unchanged. A number's business (sg_brand) decides who answers a generic
// tap ("Pay now", "More options", "hi"…); no row = Rent Pondy.
// aiHooks: filled below once the AI agent exists — PP / PJ payment results reach it.
const aiHooks = {};
const pp = require('./ppSale')({ buttonsPayload, planCardPayload, U, sg, blocks, hooks: aiHooks });
// Pondy Job (Employer / Job seeker), same pattern, its own file (owner, 14 Dec 2026).
const job = require('./jobSale')({ buttonsPayload, planCardPayload, U, sg, blocks, hooks: aiHooks });

// The WhatsApp AI Agent (owner, 15 Dec 2026: "same like PM, in RP, PP, PJ"): a
// TYPED message from a lead it looks after is answered by the AI, which uses the
// bot's own messages (forms, matches, plan cards…) as its tools. Off until a
// business is switched to pilot / leads in AI Agent > Settings.
function rentAppCard(to, which) {
  return which === 'web'
    ? planCardPayload(to, '🌐 rentpondy.com', '*🌐 rentpondy.com*\nBrowse every rental home in Pondicherry on our website.', SITE_URL, 'Visit website')
    : planCardPayload(to, '📲 Rent Pondy app', '*📲 Rent Pondy app*\nSearch homes, list your property and get owner contacts — all in the app.', APP_URL, 'Download app');
}
const ai = require('./aiAgent')({ pp, job, sg, blocks, flowPayload, buttonsPayload, planCardPayload, missingOf, OWNER_REQUIRED, TENANT_REQUIRED, rentAppCard });
aiHooks.paid = ai.paid;
aiHooks.payFailed = ai.payFailed;
let aiTickBusy = false;
/** The "More options" list — not sent in the middle of an AI answer. */
const isMoreMenu = (p) => !!(p && p.interactive && p.interactive.type === 'list' && p.interactive.action && p.interactive.action.button === 'More options');

async function brandOf(phone) {
  try {
    const row = await SgBrand.findOne({ phone: U.key91(phone) }).select('brand').lean();
    return (row && row.brand) || 'rent';
  } catch (_) { return 'rent'; }
}
async function setBrand(phone, brand) {
  try { await SgBrand.updateOne({ phone: U.key91(phone) }, { $set: { brand } }, { upsert: true }); } catch (_) {}
}

// SG_BRAND_CHOOSER=1 turns on the 3-business welcome for "hi" — switched on only
// when Pondy Property AND Pondy Job are both ready (owner's go-live order).
const BRAND_CHOOSER = String(process.env.SG_BRAND_CHOOSER || '') === '1';
const PP_INTENTS   = new Set(['brand_pp', 'seller', 'buyer', 'fill_seller', 'fill_buyer']);
const JOB_INTENTS  = new Set(['brand_job', 'employer', 'seeker', 'fill_employer', 'fill_seeker', 'post', 'job_matched']);
const RENT_INTENTS = new Set(['brand_rent', 'owner', 'tenant', 'fill_owner', 'fill_tenant']);
function brandChooserPayload(to) {
  return buttonsPayload(to,
    'வணக்கம் 👋 Welcome!\n\nஎந்த சேவை வேண்டும்? கீழே தேர்வு செய்யுங்கள் 👇\n\n' +
    '🏠 *Rent Pondy* – வீடு வாடகைக்கு விட / தேட\n' +
    '🏡 *Pondy Property* – சொத்து வாங்க / விற்க\n' +
    '💼 *Pondy Job* – வேலை போட / தேட',
    [{ id: 'brand_rent', title: 'Rent Pondy' }, { id: 'brand_pp', title: 'Pondy Property' }, { id: 'brand_job', title: 'Pondy Job' }]);
}

/** The "Upload photos" card for one listing. */
function photoCardPayload(to, rentId, ref, lead) {
  return planCardPayload(to, '📷 Add photos',
    (lead ? lead + '\n\n' : '') + '📷 Add photos of your property (ID: ' + rentId + ') so tenants can see it — tap below and pick them from your phone (up to 15).',
    PAY_BASE + '/wa-photos/' + ref, 'Upload photos', 'rentpondy.com');
}

/** Which registration a submitted form is, from its fields (then the token). */
function intentOfForm(form, token) {
  const keys = Object.keys(form || {});
  if (keys.includes('owner_name') || keys.includes('rental_amount') || keys.includes('photos')) return 'owner';
  if (keys.includes('tenant_name') || keys.includes('rent_budget') || keys.includes('looking_for')) return 'tenant';
  const t = String(token || '').toLowerCase();
  if (t.startsWith('owner')) return 'owner';
  if (t.startsWith('tenant')) return 'tenant';
  return 'owner';
}

/** The tenant form's budget dropdown id -> [minPrice, maxPrice], as values the
 *  app's own Min/Max Price dropdowns hold ("1000"…"10000000", max also "Any"). */
function budgetRange(form) {
  const id = String(form.rent_budget || '').trim();
  const map = {
    below_5000: ['1000', '5000'], '5000_10000': ['5000', '10000'], '10000_15000': ['10000', '15000'],
    '15000_20000': ['15000', '20000'], '20000_30000': ['20000', '30000'],
    '30000_50000': ['30000', '50000'], above_50000: ['50000', 'Any'],
  };
  if (map[id]) return map[id];
  const n = Number(String(form.budget || '').replace(/[^\d.]/g, ''));   // the older single-number form
  return n ? ['1000', String(n)] : ['', ''];
}

const rupees = (n) => '₹' + Number(n || 0).toLocaleString('en-IN');
const anyOr = (v) => (/^any/i.test(String(v || '').trim()) ? '' : String(v || '').trim());

// The app's Pondicherry area -> pincode map (Rent_Pondy Admin AddProperty /
// AddBuyerAssistance PONDY_AREA_PINCODE_MAP, 77 areas): the form's area picks the
// pin code, so nobody has to type one unless their area is not in the list.
const PY_AREA_PIN = require('./pyAreaPincode.json');
function pinFor(area, typed) {
  const a = String(area || '').trim();
  if (PY_AREA_PIN[a]) return PY_AREA_PIN[a];
  const d = String(typed || '').replace(/\D+/g, '');
  return /^\d{6}$/.test(d) ? d : '';
}

// Answers from the earlier form versions, in the app's own values.
const OLD_RENT_TYPE = { rent: 'Monthly', lease: 'Lease' };
const OLD_FURNISHED = { furnished: 'Fully Furnished', 'semi-furnished': 'Semi Furnished', unfurnished: 'Un Furnished' };
function appBedrooms(v) {                       // "2 BHK" -> "2", "1 RK" -> "1"
  const s = String(v || '').trim();
  const m = s.match(/^(\d+)\+?\s*(bhk|rk)?$/i);
  return m ? m[1] : s;
}

/** Owner form answers -> AddModel fields, ONLY the ones actually filled in
 *  (a new listing adds defaults on top; a "missing details" form writes just these). */
function ownerProvided(form) {
  const g = (k) => { const v = form[k]; return (v === undefined || v === null) ? '' : String(v).trim(); };
  const num = (k) => Number(String(form[k] === undefined || form[k] === null ? '' : form[k]).replace(/[^\d.]/g, '')) || 0;
  const out = {};
  const put = (k, v) => { if (v !== '' && v !== undefined && v !== null) out[k] = v; };
  put('propertyMode', g('property_mode'));
  put('propertyType', g('property_type'));
  put('postedBy', g('posted_by'));
  put('rentType', OLD_RENT_TYPE[g('rent_type').toLowerCase()] || g('rent_type'));
  if (num('rental_amount') > 0) out.rentalAmount = num('rental_amount');
  if (num('total_area') > 0) out.totalArea = num('total_area');
  put('areaUnit', g('area_unit'));
  put('bedrooms', appBedrooms(g('bedrooms')));
  put('floorNo', g('floor_no'));
  put('availableDate', g('available_date'));
  put('state', g('state'));
  put('district', g('district'));
  if (g('city') && g('city') !== 'Other') out.city = g('city');
  const area = g('area') === 'Other' ? '' : g('area');
  put('area', area);
  put('pinCode', pinFor(area, form.pin_code));
  const fu = g('furnished') || g('furnishing');
  put('furnished', OLD_FURNISHED[fu.toLowerCase()] || fu);
  put('ownerName', g('owner_name'));
  return out;
}

/** Tenant form answers -> BuyerAssistance fields, only the ones filled in
 *  ("Any" is not an app value, so it is left out). */
function tenantProvided(form) {
  const g = (k) => { const v = form[k]; return (v === undefined || v === null) ? '' : String(v).trim(); };
  const out = {};
  const put = (k, v) => { if (v !== '' && v !== undefined && v !== null) out[k] = v; };
  put('tenantName', g('tenant_name'));
  put('propertyMode', g('property_mode'));
  put('propertyType', anyOr(g('property_type')));
  put('rentType', OLD_RENT_TYPE[g('rent_type').toLowerCase()] || g('rent_type'));
  put('bedrooms', appBedrooms(anyOr(g('bedrooms') || g('looking_for'))));
  put('floorNo', g('floor_no'));
  put('state', g('state'));
  const area = anyOr(g('area') || g('preferred_area'));       // v2 'area', v1 'preferred_area'
  put('area', area);
  put('pinCode', pinFor(area, form.pin_code));
  const [minPrice, maxPrice] = budgetRange(form);
  put('minPrice', minPrice);
  put('maxPrice', maxPrice);
  return out;
}

class RegisterBot {
  constructor() { this.log = []; this.sent = 0; }
  say(m) { this.log.push(m); }

  /** Claim a wamid for one kind of work; TRUE only for the first caller. */
  async claim(eventKey, phone, detail) {
    try {
      await SgSendLog.create({ phone: U.key91(phone) || 'x', kind: 'register', eventKey, status: 'sending', detail });
      return true;
    } catch (e) {
      if (e && (e.code === 11000 || e.writeErrors)) return false;   // already claimed
      throw e;
    }
  }
  async mark(eventKey, status, detail) {
    try { await SgSendLog.updateOne({ eventKey }, { $set: { status, detail: String(detail || '').slice(0, 500) } }); } catch (_) {}
  }

  /** Normalise + guard a number, send a raw message. Returns true on 2xx. */
  async sendRaw(s, to, payload, eventKey) {
    const num = U.key91(to);
    if (!/^\d{11,15}$/.test(num)) { this.say('  skip ' + to + ' (bad number)'); await this.mark(eventKey, 'failed', 'number did not normalise'); return false; }
    if (await blocks.isBlocked(num)) { this.say('  skip ' + num + ' (blocked)'); await this.mark(eventKey, 'blocked', 'number asked us to stop'); return false; }
    if (this._aiTurn && isMoreMenu(payload)) { await this.mark(eventKey, 'skipped', 'more options menu not sent during an AI answer'); return true; }
    payload.to = num;
    const r = await sg.request('POST', '/api/send-raw-message', payload, 60, s);
    // HTTP 2xx is NOT enough: SmartGrowth can answer 200 with Meta's refusal in
    // the body. A send counts only without an error in the body, and the body
    // itself (wamid or Meta's reason) is kept on the send-log row.
    const d = (r.data && typeof r.data === 'object') ? r.data : null;
    const bodyErr = !!(d && (d.error || d.errors || d.success === false ||
      (typeof d.message === 'string' && /error|invalid|fail|not allowed|parameter/i.test(d.message))));
    const ok = sg.ok(r) && !bodyErr;
    const kind = (payload.interactive && payload.interactive.type) || payload.type;
    const said = String(r.body || r.error || '').replace(/\s+/g, ' ').slice(0, 400);
    await this.mark(eventKey, ok ? 'sent' : 'failed', '[' + kind + '] HTTP ' + r.code + ' ' + said);
    this.say('  ' + (ok ? 'sent' : 'FAILED') + ' [' + kind + '] -> ' + num + (ok ? '' : ' ' + said.slice(0, 160)));
    if (ok) this.sent++;
    // The AI agent: what a tool sent (it sees exactly what the customer got), and
    // what the bot itself sent a number the AI looks after (its record).
    if (this._cap) this._cap.push({ ok, text: ai.previewOf(payload) });
    else if (ok && !this._aiTurn) ai.botSaid(num, payload).catch(() => {});
    return ok;
  }

  // 1) Button taps: Owner / Tenant -> open the form; Pay now -> the plan cards.
  async handleTaps(s) {
    const r = await sg.request('GET', '/api/get-my-chats?from=&tn=', null, 60, s);
    if (!sg.ok(r)) { this.say('get-my-chats: ' + (r.error || ('HTTP ' + r.code))); return; }
    const threads = sg.listOf(r.data);
    const freshBefore = Date.now() - STALE_MINUTES * 60 * 1000;

    for (const t of threads) {
      if (!t || typeof t !== 'object') continue;
      const phone = U.digits(t.from);
      if (!phone) continue;
      // Cheap pre-filter: only open a thread whose newest line could be a tap.
      const prev = String(t.lastMessageBody || '');
      const whenT = Date.parse(t.lastUpdated || '') || 0;
      if (!classify(prev)) continue;              // newest message is not one of our buttons
      if (whenT && whenT < freshBefore) continue; // too old to answer now

      const tr = await sg.request('GET', '/api/user-chats/' + encodeURIComponent(phone), null, 60, s);
      if (!sg.ok(tr)) continue;
      const msgs = (tr.data && Array.isArray(tr.data.messages)) ? tr.data.messages : [];

      // The newest INBOUND message (messages are oldest-first).
      let last = null;
      for (let i = msgs.length - 1; i >= 0; i--) {
        const m = msgs[i];
        // A reaction or sticker is not something typed — never answered with the menu.
        if (m && /^(reaction|sticker)$/i.test(String(m.type || ''))) continue;
        if (m && U.digits(m.from) === phone && m.wamid && m.body) { last = m; break; }
      }
      if (!last) continue;
      const body = String(last.body || '');
      if (isFormBody(body)) continue;             // a submitted form has its own path
      const intent = classify(body);
      if (!intent) continue;
      const when = Date.parse(last.createdOn || '') || whenT;
      if (when && when < freshBefore) continue;

      const eventKey = 'reg:tap:' + last.wamid;
      if (!(await this.claim(eventKey, phone, intent + ' tap'))) continue;
      this.say('tap "' + body + '" from ' + phone + ' -> ' + intent);
      try {
        // Rent Pondy / Pondy Property staff (owner, 18 Dec 2026): "Show leads" / "leads" -> the AI's lead list.
        if (ai.isStaffAsk(phone, body)) {
          await ai.staffShow(this, s, phone, eventKey);
          continue;
        }
        // Which business answers: an explicit Rent / Pondy Property choice sets it;
        // anything generic goes to the business the number last chose.
        let brand;
        if (PP_INTENTS.has(intent)) { brand = 'pp'; await setBrand(phone, 'pp'); }
        else if (JOB_INTENTS.has(intent)) { brand = 'job'; await setBrand(phone, 'job'); }
        else if (RENT_INTENTS.has(intent)) { brand = 'rent'; await setBrand(phone, 'rent'); }
        else brand = await brandOf(phone);

        // The AI agent first, for TYPED text and taps on the AI's own option
        // buttons — only for a lead it looks after; otherwise (or when it cannot
        // answer now) the bot answers below as it always did.
        if (intent !== 'stop' && (intent === 'other' || await ai.isOptionTap(phone, body)) &&
            await ai.reply(this, s, phone, brand, body, last.wamid, msgs)) {
          await this.mark(eventKey, 'sent', 'answered by the AI agent');
          continue;
        }
        if (intent !== 'other') ai.noteEvent(phone, 'tapped / typed "' + body.slice(0, 80) + '" (the bot answers it)').catch(() => {});

        if (intent === 'stop') await this.doStop(s, phone, eventKey, brand);
        else if (BRAND_CHOOSER && (intent === 'greet' || (intent === 'other' && !(await SgBrand.exists({ phone: U.key91(phone) })))))
          await this.sendWelcome(s, phone, eventKey, intent === 'greet' ? GREET_COOLDOWN_MIN : OTHER_COOLDOWN_MIN, intent === 'greet', 'chooser');
        else if (intent === 'greet' || intent === 'other')
          await this.sendWelcome(s, phone, eventKey, intent === 'greet' ? GREET_COOLDOWN_MIN : OTHER_COOLDOWN_MIN, intent === 'greet', brand);
        else if (brand === 'pp') await pp.tap(this, s, phone, intent, eventKey);
        // Pondy Job answers its own taps AND the generic ones (points / pay now /
        // matched / app / web / more) of a number whose business is Pondy Job.
        else if (brand === 'job') await job.tap(this, s, phone, intent === 'job_matched' ? 'matched' : intent, eventKey);
        else if (intent === 'brand_rent') await this.sendWelcome(s, phone, eventKey, 0, true, 'rent');
        else if (intent === 'paynow') await this.sendPlans(s, phone, eventKey);
        else if (intent === 'points') await this.sendPoints(s, phone, eventKey);
        else if (intent === 'photos') await this.sendPhotoLink(s, phone, eventKey);
        else if (intent === 'more') await this.sendRaw(s, phone, moreMenuPayload(phone), eventKey);
        else if (intent === 'fill_owner') await this.sendFillOwner(s, phone, eventKey);
        else if (intent === 'fill_tenant') await this.sendFillTenant(s, phone, eventKey);
        else if (intent === 'matched') await this.sendMatched(s, phone, eventKey);
        else if (intent === 'app') {
          if (await this.sendRaw(s, phone, planCardPayload(phone, '📲 Rent Pondy app',
            '*📲 Rent Pondy app*\nSearch homes, list your property and get owner contacts — all in the app.', APP_URL, 'Download app'), eventKey))
            await this.sendMore(s, phone, eventKey);
        }
        else if (intent === 'web') {
          if (await this.sendRaw(s, phone, planCardPayload(phone, '🌐 rentpondy.com',
            '*🌐 rentpondy.com*\nBrowse every rental home in Pondicherry on our website.', SITE_URL, 'Visit website'), eventKey))
            await this.sendMore(s, phone, eventKey);
        }
        else await this.sendRaw(s, phone, flowPayload(phone, intent), eventKey);
      } catch (e) {
        this.say('  answer failed: ' + e.message);
        await this.mark(eventKey, 'failed', e.message);
      }
    }
  }

  /** A plain text reply. */
  text(phone, body) { return { messaging_product: 'whatsapp', to: phone, type: 'text', text: { body } }; }

  /** Every bot answer: the text with up to 3 relevant reply buttons, then the
   *  "More options" menu (owner, 1 Dec 2026). opts.more === false skips the menu. */
  async reply(s, phone, text, buttons, eventKey, opts) {
    const ok = await this.sendRaw(s, phone, buttonsPayload(phone, text, buttons), eventKey);
    if (ok && !(opts && opts.more === false)) await this.sendMore(s, phone, eventKey);
    return ok;
  }

  /** The "More options" menu as its own message, once per answered event. */
  async sendMore(s, phone, eventKey) {
    const key = eventKey + ':more';
    if (await this.claim(key, phone, 'more options menu')) return this.sendRaw(s, phone, moreMenuPayload(phone), key);
    return false;
  }

  /** "Owner: missing details" -> the owner form again; the answers UPDATE their
   *  latest WhatsApp listing (flow_token ownerfix-<rentId>) instead of adding one. */
  async sendFillOwner(s, phone, eventKey) {
    const AddModel = require('../../AddModel');
    const listing = await AddModel.findOne({ phoneNumber: U.key10(phone), isDeleted: { $ne: true } })
      .sort({ createdAt: -1 }).lean();
    if (!listing) {
      await this.sendRaw(s, phone, flowPayload(phone, 'owner', null,
        'You have no property listed with us yet. 🏠 Tap below to list it — fill what you can.'), eventKey);
      return;
    }
    const miss = missingOf(listing, OWNER_REQUIRED);
    if (!miss.length) {
      await this.reply(s, phone, '✅ Your property (ID: ' + listing.rentId + ') has all the required details. — Rent Pondy',
        listing.status === 'active' ? [BTN.photos] : [BTN.photos, BTN.payNow], eventKey);
      return;
    }
    await this.sendRaw(s, phone, flowPayload(phone, 'owner', 'ownerfix-' + listing.rentId,
      '📝 Your property (ID: ' + listing.rentId + ') is missing:\n• ' + miss.join('\n• ') +
      '\n\nTap below and fill just these — the rest stays as it is.'), eventKey);
  }

  /** "Tenant: missing details" -> the tenant form; answers UPDATE their latest request. */
  async sendFillTenant(s, phone, eventKey) {
    const BuyerAssistance = require('../../BuyerAssistance/BuyerAssistanceModel');
    const req = await BuyerAssistance.findOne({ phoneNumber: U.key10(phone), isDeleted: { $ne: true } })
      .sort({ createdAt: -1 }).lean();
    if (!req) {
      await this.sendRaw(s, phone, flowPayload(phone, 'tenant', null,
        'You have no rental request with us yet. 🔑 Tap below and tell us what you are looking for.'), eventKey);
      return;
    }
    const miss = missingOf(req, TENANT_REQUIRED);
    if (!miss.length) {
      await this.reply(s, phone, '✅ Your rental request (ID: ' + req.Ra_Id + ') has all the required details. — Rent Pondy',
        [BTN.matched, BTN.payNow], eventKey);
      return;
    }
    await this.sendRaw(s, phone, flowPayload(phone, 'tenant', 'tenantfix-' + req.Ra_Id,
      '📝 Your rental request (ID: ' + req.Ra_Id + ') is missing:\n• ' + miss.join('\n• ') +
      '\n\nTap below and fill just these — the rest stays as it is.'), eventKey);
  }

  /** "Matched properties" -> up to 5 LIVE listings that fit their latest request. */
  async sendMatched(s, phone, eventKey) {
    const BuyerAssistance = require('../../BuyerAssistance/BuyerAssistanceModel');
    const AddModel = require('../../AddModel');
    const req = await BuyerAssistance.findOne({ phoneNumber: U.key10(phone), isDeleted: { $ne: true } })
      .sort({ createdAt: -1 }).lean();
    if (!req) {
      await this.sendRaw(s, phone, flowPayload(phone, 'tenant', null,
        'To show you matching homes, first tell us what you are looking for 🔑 — tap below.'), eventKey);
      return;
    }
    const q = { status: 'active', isDeleted: { $ne: true } };
    if (req.propertyMode) q.propertyMode = req.propertyMode;
    if (req.propertyType) q.propertyType = req.propertyType;
    const min = Number(req.minPrice) || 0;
    const max = Number(req.maxPrice) || 0;          // "Any" -> 0 -> no upper limit
    if (min || max) {
      const range = {}; if (min) range.$gte = min; if (max) range.$lte = max;
      q.$or = [{ rentalAmount: range }, { callForRent: true }];
    }
    const pick = (extra) => AddModel.find({ ...q, ...extra }).sort({ createdAt: -1 }).limit(5)
      .select('rentId propertyType bedrooms rentalAmount callForRent area city').lean();
    let rows = req.area ? await pick({ area: req.area }) : [];
    let near = false;
    if (!rows.length) { rows = await pick({}); near = !!req.area; }

    if (!rows.length) {
      await this.reply(s, phone, '🔍 No live homes match your request (ID: ' + req.Ra_Id +
        ') right now. We will let you know as soon as one is listed. — Rent Pondy', [BTN.fixTenant, BTN.payNow], eventKey);
      return;
    }
    const line = (p, i) => {
      const bhk = /^\d+$/.test(String(p.bedrooms || '')) ? p.bedrooms + ' BHK ' : '';
      const rent = p.callForRent || !(Number(p.rentalAmount) > 0) ? 'Call for rent' : rupees(p.rentalAmount) + '/month';
      const where = [p.area, p.city].filter((x) => x && x !== '-').join(', ');
      return (i + 1) + '. *' + bhk + (p.propertyType || 'Home') + '* — ' + rent + (where ? '\n📍 ' + where : '') +
        '\n' + SITE_URL + '/property/' + p.rentId;
    };
    // A button message's text holds at most 1024 characters: drop homes from the
    // end until it fits.
    const head = '🔍 Homes matching your request (ID: ' + req.Ra_Id + ')' + (near ? ' — none in ' + req.area + ' yet, so here are the closest:' : ':');
    let body = '';
    for (let n = rows.length; n >= 1; n--) {
      body = head + '\n\n' + rows.slice(0, n).map(line).join('\n\n') + '\n\n— Rent Pondy';
      if (body.length <= 1000) break;
    }
    await this.reply(s, phone, body, [BTN.fixTenant, BTN.payNow, BTN.points], eventKey);
  }

  /** "Hi" / any text -> the Owner / Tenant / More buttons. cooldownMin 0 = always
   *  answer (explicit greetings); free text waits OTHER_COOLDOWN_MIN between menus. */
  async sendWelcome(s, phone, eventKey, cooldownMin, explicit, brand) {
    // A greeting from a number that opted out means they want us back.
    if (explicit && await blocks.isBlocked(phone)) { await blocks.unblock(phone); this.say('  ' + phone + ' unblocked (said hi)'); }
    const wait = Number(cooldownMin) || 0;
    if (wait > 0) {
      const recent = await SgSendLog.exists({
        phone: U.key91(phone), kind: 'register', refId: 'greet', status: 'sent',
        createdAt: { $gte: new Date(Date.now() - wait * 60000) },
      });
      if (recent) { await this.mark(eventKey, 'skipped', 'welcome already sent within ' + wait + ' min'); this.say('  (menu sent < ' + wait + ' min ago to ' + phone + ', skipped)'); return; }
    }
    // refId 'greet' marks a welcome that went out — what the cooldown above counts.
    // (detail keeps SmartGrowth's reply, written by sendRaw.)
    try { await SgSendLog.updateOne({ eventKey }, { $set: { refId: 'greet' } }); } catch (_) {}
    // The shared number: the 3-business chooser, or Pondy Property's own welcome.
    if (brand === 'chooser') { await this.sendRaw(s, phone, brandChooserPayload(phone), eventKey); return; }
    if (brand === 'pp') { await pp.sendWelcome(this, s, phone, eventKey); return; }
    if (brand === 'job') { await job.sendWelcome(this, s, phone, eventKey); return; }
    // Two messages, back to back: [Owner] [Tenant] buttons, then the More options menu.
    if (await this.sendRaw(s, phone, welcomePayload(phone), eventKey)) {
      const moreKey = eventKey + ':more';
      if (await this.claim(moreKey, phone, 'more options menu')) await this.sendRaw(s, phone, moreMenuPayload(phone), moreKey);
    }
  }

  /** "stop" / "unsubscribe" / "block": confirm once, then block the number for
   *  every SmartGrowth sender (sg_blocks). Saying "hi" later unblocks it. */
  async doStop(s, phone, eventKey, brand) {
    const name = brand === 'pp' ? 'Pondy Property' : brand === 'job' ? 'Pondy Job' : 'Rent Pondy';
    await this.sendRaw(s, phone, this.text(phone,
      'சரி 🙏 இனி உங்களுக்கு ' + name + ' messages அனுப்ப மாட்டோம்.\n\nமீண்டும் வேண்டுமென்றால் *hi* என்று அனுப்புங்கள். — ' + name), eventKey);
    await blocks.block(phone, 'whatsapp', 'typed stop (register bot)', 'WhatsApp');
    this.say('  ' + phone + ' blocked (asked to stop)');
  }

  /** "photos" -> the upload link for the person's latest listing (made on first ask). */
  async sendPhotoLink(s, phone, eventKey) {
    const reg = await SgRegister.findOne({ phone: U.key91(phone), intent: 'owner', rentId: { $ne: '' } })
      .sort({ createdAt: -1 }).lean();
    if (!reg) {
      await this.reply(s, phone, 'Please tap *Owner* and fill the form first — then you can add photos of your property here. — Rent Pondy',
        [BTN.owner], eventKey);
      return;
    }
    let ref = reg.photoRef;
    if (!ref) {
      ref = crypto.randomBytes(16).toString('hex');
      await SgRegister.updateOne({ _id: reg._id }, { $set: { photoRef: ref } });
    }
    if (await this.sendRaw(s, phone, photoCardPayload(phone, reg.rentId, ref, ''), eventKey)) await this.sendMore(s, phone, eventKey);
  }

  /** "Buy points" -> one card per ACTIVE points pack, as the app's Points page
   *  lists them. No registration needed: points belong to the phone number. */
  async sendPoints(s, phone, eventKey) {
    const { PointsPlan, PointsBalance } = require('../../Points/PointsModel');
    const rows = await PointsPlan.find({ status: 'active' }).sort({ sortOrder: 1, price: 1, createdAt: -1 }).lean();
    const packs = rows.filter((p) => Number(p.price) > 0 && Number(p.points) > 0);
    if (!packs.length) {
      await this.reply(s, phone, 'Points packs are not available right now. Please try again later. — Rent Pondy',
        [BTN.matched], eventKey);
      return;
    }
    let balance = 0;
    try {
      const bal = await PointsBalance.findOne({ phoneNumber: U.key10(phone) }).select('balance').lean();
      balance = (bal && Number(bal.balance)) || 0;
    } catch (_) {}
    const reg = await SgRegister.findOne({ phone: U.key91(phone) }).sort({ createdAt: -1 }).lean();
    const name = String((reg && reg.form && (reg.form.tenant_name || reg.form.owner_name)) || '').trim();

    await this.sendRaw(s, phone, this.text(phone,
      '🪙 *Rent Pondy points* — use them in the Rent Pondy app to see owner contact numbers.\n\n' +
      'Your balance: *' + balance.toLocaleString('en-IN') + ' points*\n\nChoose a pack 👇'), eventKey);
    for (const p of packs) {
      const ref = crypto.randomBytes(16).toString('hex');
      await SgWaPay.create({
        ref, phone: U.key91(phone), intent: 'points', planId: String(p._id), planName: String(p.name || 'Points'),
        amount: String(Number(p.price)), points: Number(p.points), name,
      });
      const cardKey = eventKey + ':points:' + p._id;
      await this.claim(cardKey, phone, 'points card ' + p.name);
      const line = '🪙 ' + Number(p.points).toLocaleString('en-IN') + ' points' +
        (Number(p.durationDays) > 0 ? '  ·  🗓 ' + p.durationDays + ' days' : '') +
        (p.description ? '\n' + String(p.description).slice(0, 200) : '');
      await this.sendRaw(s, phone,
        planCardPayload(phone, p.name, '*' + p.name + '* — ' + rupees(p.price) + '\n' + line, PAY_BASE + '/wa-pay/' + ref),
        cardKey);
    }
    await this.sendMore(s, phone, eventKey);
    this.say('  points packs sent to ' + phone + ': ' + packs.map((p) => p.name).join(', '));
  }

  /** "Pay now" -> one card per active plan of the person's latest registration. */
  async sendPlans(s, phone, eventKey) {
    const reg = await SgRegister.findOne({
      phone: U.key91(phone),
      $or: [{ intent: 'owner', rentId: { $ne: '' } }, { intent: 'tenant', raId: { $ne: null } }],
    }).sort({ createdAt: -1 }).lean();

    if (!reg) {
      await this.reply(s, phone, 'Please tap *Owner* or *Tenant* and fill the form first — then you can choose a plan here. — Rent Pondy',
        [BTN.owner, BTN.tenant], eventKey);
      return;
    }

    const owner = reg.intent === 'owner';
    const rentId = owner ? Number(reg.rentId) || null : null;
    const raId = owner ? null : (Number(reg.raId) || null);

    // Already live? Say so instead of selling a plan twice.
    if (owner && rentId) {
      const AddModel = require('../../AddModel');
      const listing = await AddModel.findOne({ rentId }).select('status').lean();
      if (listing && listing.status === 'active') {
        await this.reply(s, phone, '✅ Your property (ID: ' + rentId + ') is already live on Rent Pondy. — Rent Pondy',
          [BTN.photos, BTN.fixOwner], eventKey);
        return;
      }
    }

    // The plans the app sells right now.
    let plans = [];
    if (owner) {
      const PricingPlans = require('../../plans/PricingPlanModel');
      const rows = await PricingPlans.find({ status: 'active' }).lean();
      plans = rows.map((p) => ({
        id: String(p._id), name: String(p.name || 'Plan'), amount: Number(p.price) || 0,
        line: '🗓 ' + (p.durationDays || 0) + ' days  ·  🏠 ' + (p.numOfCars || 1) + ' propert' + ((p.numOfCars || 1) > 1 ? 'ies' : 'y'),
      }));
    } else {
      const BuyerPlan = require('../../BuyerPlan/BuyerModel');
      const rows = await BuyerPlan.find({ status: 'active' }).lean();
      plans = rows.map((p) => ({
        id: String(p._id), name: String(p.planName || 'Plan'), amount: Number(String(p.planAmount || '').replace(/[^\d.]/g, '')) || 0,
        line: '🗓 ' + (p.planValidity || 0) + ' days  ·  👥 ' + (p.numberOfAssistants || 1) + ' assistance',
      }));
    }
    plans = plans.filter((p) => p.amount > 0).sort((a, b) => a.amount - b.amount);

    if (!plans.length) {
      await this.reply(s, phone, 'Our team will share the plan details with you shortly. — Rent Pondy',
        owner ? [BTN.photos, BTN.fixOwner] : [BTN.matched, BTN.fixTenant], eventKey);
      return;
    }

    const name = String((reg.form && (reg.form.owner_name || reg.form.tenant_name)) || '').trim();
    const intro = owner
      ? 'Choose a plan to make your property (ID: ' + rentId + ') live 👇'
      : 'Choose a plan for your rental search 👇';
    await this.sendRaw(s, phone, { messaging_product: 'whatsapp', to: phone, type: 'text', text: { body: intro } }, eventKey);

    // Each card has its own follow-up key so every card's outcome is logged.
    for (const p of plans) {
      const ref = crypto.randomBytes(16).toString('hex');
      await SgWaPay.create({
        ref, phone: U.key91(phone), intent: reg.intent, planId: p.id, planName: p.name,
        amount: String(p.amount), rentId, raId, name,
      });
      const cardKey = eventKey + ':plan:' + p.id;
      await this.claim(cardKey, phone, 'plan card ' + p.name);
      await this.sendRaw(s, phone,
        planCardPayload(phone, p.name + ' — ' + rupees(p.amount), '*' + p.name + '* — ' + rupees(p.amount) + '\n' + p.line,
          PAY_BASE + '/wa-pay/' + ref),
        cardKey);
    }
    await this.sendMore(s, phone, eventKey);
    this.say('  plans sent to ' + phone + ' (' + reg.intent + '): ' + plans.map((p) => p.name).join(', '));
  }

  // 2) Submitted forms -> owner: PreApproved listing; tenant: requirement; then "Pay now".
  async handleSubmissions(s) {
    const r = await sg.request('GET', '/message/get-flow-response?page=1&campaign=&limit=50', null, 60, s);
    if (!sg.ok(r)) { this.say('get-flow-response: ' + (r.error || ('HTTP ' + r.code))); return; }
    const rows = (r.data && Array.isArray(r.data.data)) ? r.data.data
               : (Array.isArray(r.data) ? r.data : []);

    const freshBefore = Date.now() - 24 * 60 * 60 * 1000;   // a day, forms live longer than taps
    for (const f of rows) {
      if (!f || typeof f !== 'object') continue;
      const phone = U.digits(f.from);
      const wamid = String(f.wamid || '').trim();
      const form  = (f.data && typeof f.data === 'object') ? f.data : null;
      if (!phone || !wamid || !form) continue;
      const when = Date.parse(f.createdOn || f.updatedOn || '') || 0;
      if (when && when < freshBefore) continue;

      const eventKey = 'reg:sub:' + wamid;
      if (!(await this.claim(eventKey, phone, 'form submission'))) continue;

      const token = String(f.flowToken || f.flow_token || form.flow_token || '');

      // A Pondy Property Seller / Buyer form (checked first: the seller form also
      // has owner_name) — handled entirely by Pondy Property's backend.
      if (pp.isPpForm(form, token)) {
        await setBrand(phone, 'pp');
        try { await pp.submission(this, s, phone, form, token, wamid, eventKey); }
        catch (e) { this.say('  pp form failed: ' + e.message); await this.mark(eventKey, 'failed', e.message); }
        ai.noteEvent(phone, 'submitted a Pondy Property ' + (/^buyer/.test(token) || Object.keys(form).includes('buyer_name') ? 'buyer' : 'seller') + ' form' + (/fix-/.test(token) ? ' (missing details)' : '')).catch(() => {});
        continue;
      }

      // A Pondy Job Employer / Job seeker form — handled by Pondy Job's backend.
      if (job.isJobForm(form, token)) {
        await setBrand(phone, 'job');
        try { await job.submission(this, s, phone, form, token, wamid, eventKey); }
        catch (e) { this.say('  pj form failed: ' + e.message); await this.mark(eventKey, 'failed', e.message); }
        ai.noteEvent(phone, 'submitted a Pondy Job ' + (/^seeker/.test(token) || Object.keys(form).includes('seeker_name') ? 'job seeker' : 'employer (job)') + ' form' + (/fix-/.test(token) ? ' (missing details)' : '')).catch(() => {});
        continue;
      }

      const intent = intentOfForm(form, token);

      // A "missing details" form (More menu) UPDATES the record it was sent for.
      const fix = token.match(/^(owner|tenant)fix-(\d+)$/);
      if (fix) {
        try { await this.applyFix(s, phone, form, fix[1], Number(fix[2]), wamid, eventKey); }
        catch (e) { this.say('  update failed: ' + e.message); await this.mark(eventKey, 'failed', e.message); }
        ai.noteEvent(phone, 'filled the ' + fix[1] + ' missing-details form (ID ' + fix[2] + ')').catch(() => {});
        continue;
      }

      let rentId = null, raId = null, err = '';
      try {
        if (intent === 'owner') rentId = await this.createOwnerListing(form, phone);
        else raId = await this.createTenantRequirement(form, phone);
      } catch (e) { err = e.message; this.say('  create failed: ' + e.message); }

      const photoRef = (intent === 'owner' && rentId) ? crypto.randomBytes(16).toString('hex') : '';
      try {
        await SgRegister.create({
          phone: U.key91(phone), intent, wamid, form,
          status: intent === 'owner' ? (rentId ? 'listed' : 'listing_failed') : (raId ? 'lead' : 'lead_failed'),
          rentId: rentId ? String(rentId) : '',
          raId: raId || null,
          note: err,
          photoRef,
        });
      } catch (e) { this.say('  save failed: ' + e.message); }
      ai.noteEvent(phone, 'submitted the Rent Pondy ' + intent + ' form' + (rentId ? ' -> listing ID ' + rentId + ' (not live until a plan is paid)' : '') + (raId ? ' -> rental request ID ' + raId : '')).catch(() => {});

      // Acknowledge inside the open 24h window, with the "Pay now" button.
      if (intent === 'owner' && rentId) {
        // First the photo link (photos picked inside the form cannot be fetched),
        // then the "Pay now" button as its own message.
        await this.sendRaw(s, phone, photoCardPayload(phone, rentId, photoRef,
          '✅ Thank you! Your property is now listed on Rent Pondy (ID: ' + rentId + ').'), eventKey);
        const payKey = eventKey + ':pay';
        await this.claim(payKey, phone, 'pay now prompt');
        await this.reply(s, phone, 'To make your property live for tenants, choose a plan — tap *Pay now* 👇',
          [BTN.payNow, BTN.fixOwner], payKey);
        this.say('form from ' + phone + ' (owner) -> listing #' + rentId + ' saved + photo link + pay now');
        continue;
      } else if (intent === 'tenant' && raId) {
        await this.reply(s, phone, '✅ Thank you! We have noted what you are looking for (Request ID: ' + raId + ').\n\nTo get matching homes and our team\'s help, choose a plan — tap *Pay now* 👇',
          [BTN.payNow, BTN.matched, BTN.fixTenant], eventKey);
      } else {
        await this.reply(s, phone, '✅ Thank you! We have received your details. Our team will get in touch. — Rent Pondy',
          [BTN.owner, BTN.tenant], eventKey);
      }
      this.say('form from ' + phone + ' (' + intent + ')' + (rentId ? ' -> listing #' + rentId : '') + (raId ? ' -> requirement #' + raId : '') + ' saved + acked');
    }
  }

  /**
   * Owner form -> a property in the PreApproved queue.
   * PreApproved = AddModel.find({ status: 'complete' }) where all 15 required
   * fields are non-empty (see /properties/pre-approved-all-rent). Every field
   * Add/Edit Property marks mandatory is asked (owner form v3, the app's own
   * dropdown values). Left blank: a sensible default where one exists (state/
   * district Puducherry, city Pondicherry, posted by Owner, Sq.ft, Immediately);
   * otherwise '-' so the listing still reaches PreApproved and staff complete
   * it there — the same placeholder approach as the app's marketing form.
   * rentId follows the app: max + 1, from 1001.
   */
  async createOwnerListing(form, phone) {
    const AddModel = require('../../AddModel');
    const latest = await AddModel.findOne().sort({ rentId: -1 }).select('rentId').lean();
    const nextRentId = (latest && Number(latest.rentId)) ? Number(latest.rentId) + 1 : 1001;
    const doc = {
      propertyMode: '-', propertyType: '-', postedBy: 'Owner', rentType: '-', rentalAmount: 0,
      totalArea: 0, areaUnit: 'Sq.ft', bedrooms: '-', floorNo: '-', availableDate: 'Immediately',
      state: 'Puducherry', district: 'Puducherry', city: 'Pondicherry', area: '-', pinCode: '', ownerName: '',
      ...ownerProvided(form),
      rentId: nextRentId,
      phoneNumber: U.key10(phone),
      countryCode: '+91',
      status: 'complete',          // -> PreApproved queue
      createdBy: 'WhatsApp Reg',   // admin lists show this as CreatedBy
      base: 'PY',
      views: 0,
    };
    const created = await AddModel.create(doc);
    return created.rentId;
  }

  /**
   * Tenant form -> a rent-assistance requirement, the same record the app's
   * /add-buyerAssistance-rent makes (Ra_Id = max + 1, from 100). Buyer-plan
   * payments are keyed on this Ra_Id.
   */
  async createTenantRequirement(form, phone) {
    const BuyerAssistance = require('../../BuyerAssistance/BuyerAssistanceModel');
    const last = await BuyerAssistance.findOne({}, { Ra_Id: 1 }).sort({ Ra_Id: -1 }).lean();
    const raId = (last && Number(last.Ra_Id)) ? Number(last.Ra_Id) + 1 : 100;
    const doc = {
      city: 'Pondicherry', state: 'Puducherry', area: '', pinCode: '', minPrice: '', maxPrice: '',
      rentType: '', bedrooms: '', floorNo: '', propertyMode: '', propertyType: '', tenantName: '',
      ...tenantProvided(form),
      Ra_Id: raId,
      raName: 'Tenant',
      phoneNumber: U.key10(phone),
      ra_postBy: 'User',
      addedBy: 'WhatsApp Reg',
      base: 'PY',
    };
    await BuyerAssistance.create(doc);
    return raId;
  }

  /**
   * A "missing details" form came back (token ownerfix-<rentId> / tenantfix-<Ra_Id>):
   * write ONLY the fields the person filled onto THEIR record — never a record
   * of another number — and say what is still missing.
   */
  async applyFix(s, phone, form, kind, id, wamid, eventKey) {
    const owner = kind === 'owner';
    const Model = owner ? require('../../AddModel') : require('../../BuyerAssistance/BuyerAssistanceModel');
    const key = owner ? { rentId: id } : { Ra_Id: id };
    const rec = await Model.findOne(key).lean();
    const what = owner ? 'property (ID: ' + id + ')' : 'rental request (ID: ' + id + ')';
    if (!rec || U.key10(rec.phoneNumber) !== U.key10(phone)) {
      await this.reply(s, phone, 'We could not find that ' + (owner ? 'property' : 'request') + ' on your number. — Rent Pondy',
        [BTN.owner, BTN.tenant], eventKey);
      return;
    }
    const set = owner ? ownerProvided(form) : tenantProvided(form);
    delete set.phoneNumber;
    if (Object.keys(set).length) await Model.updateOne(key, { $set: set });
    const after = await Model.findOne(key).lean();
    const miss = missingOf(after, owner ? OWNER_REQUIRED : TENANT_REQUIRED);
    try {
      await SgRegister.create({
        phone: U.key91(phone), intent: kind, wamid, form, status: 'updated',
        rentId: owner ? String(id) : '', raId: owner ? null : id,
        note: 'filled: ' + Object.keys(set).join(', '),
      });
    } catch (e) { this.say('  save failed: ' + e.message); }
    const n = Object.keys(set).length;
    const fix = owner ? BTN.fixOwner : BTN.fixTenant;
    // Nothing filled in (the form came back empty, e.g. 5085 on 1 Dec): say so
    // plainly instead of "0 details saved", and offer the form again.
    if (!n) {
      await this.reply(s, phone, 'No details were filled in, so nothing changed on your ' + what + '.' +
        (miss.length ? '\n\nStill missing: ' + miss.join(', ') + '.' : '') +
        '\n\nTap *' + fix.title + '* to try again. — Rent Pondy', [fix], eventKey);
      this.say('fix form from ' + phone + ' -> ' + what + ' came back empty');
      return;
    }
    const live = owner && after && after.status === 'active';
    const body = '✅ Updated your ' + what + ' — ' + n + ' detail' + (n === 1 ? '' : 's') + ' saved.' +
      (miss.length ? '\n\nStill missing: ' + miss.join(', ') + '.' : '\n\nAll the required details are complete. 🎉') +
      ' — Rent Pondy';
    const buttons = owner
      ? [miss.length ? BTN.fixOwner : null, BTN.photos, live ? null : BTN.payNow]
      : [miss.length ? BTN.fixTenant : null, BTN.matched, BTN.payNow];
    await this.reply(s, phone, body, buttons, eventKey);
    this.say('fix form from ' + phone + ' -> ' + what + ' updated (' + n + ' fields), still missing ' + miss.length);
  }

  // 3) Payments started from a WhatsApp pay link -> admin lists + a confirmation.
  //
  // PayU calls the APP's success / failure handlers, which already move the row
  // to "paid" or "pay failed" (so it shows in the admin Paid / Pay Failed lists)
  // and, for an owner, make the listing live. Two things are added here:
  //  * the tenant success / failure handler overwrites planName and Ra_Id with
  //    fields PayU never posts back, blanking them in the admin list — they are
  //    put back from sg_wa_pay for payments that started on WhatsApp;
  //  * the person gets one WhatsApp message saying it worked (or did not).
  async handlePayments(s) {
    const since = new Date(Date.now() - 3 * 86400000);
    const links = await SgWaPay.find({ txnid: { $ne: '' }, notified: { $ne: true }, openedAt: { $gte: since } }).lean();
    if (!links.length) return;
    const PaymentPayU = require('../../PayU/PayUModel');
    const PaymentPayUBuyer = require('../../PayuBuyer/PayuBuyerModel');
    const { PointsPayU } = require('../../Points/PointsModel');

    for (const p of links) {
      const owner = p.intent === 'owner';
      const isPoints = p.intent === 'points';
      const Model = isPoints ? PointsPayU : (owner ? PaymentPayU : PaymentPayUBuyer);
      const pay = await Model.findOne({ txnid: p.txnid }).lean();
      if (!pay) continue;

      if (isPoints) {
        const st = String(pay.payustatususer || '');
        if (st !== 'paid' && st !== 'pay failed') continue;
        let balance = null;
        if (st === 'paid') {
          // PayU's callback credits the points; give it a minute, then make sure
          // it happened (same idempotency key as the app: phone + mihpayid/txnid).
          if (Date.now() - new Date(pay.updatedAt || 0).getTime() < 60000) continue;
          balance = await this.ensurePointsCredited(pay);
        }
        const key = 'reg:pay:' + p.txnid;
        await SgWaPay.updateOne({ _id: p._id }, { $set: { result: st, notified: true } });
        if (!(await this.claim(key, p.phone, 'points payment ' + st))) continue;
        const amt = rupees(p.amount);
        const text = st === 'paid'
          ? '✅ Payment received — ' + p.planName + ' (' + amt + ').\n\n🪙 ' + Number(p.points || pay.points || 0).toLocaleString('en-IN') +
            ' points added to your Rent Pondy account' + (balance !== null ? ' — balance now *' + balance.toLocaleString('en-IN') + ' points*' : '') +
            '.\n\nUse them in the Rent Pondy app to see owner contact numbers. — Rent Pondy'
          : '❌ Your payment for ' + p.planName + ' (' + amt + ') did not go through.\n\nNo money was taken. Tap *Buy points* to try again. — Rent Pondy';
        await this.reply(s, p.phone, text, st === 'paid' ? [BTN.matched] : [BTN.points], key);
        this.say('points payment ' + st + ' for ' + p.phone + ' (' + p.planName + ') -> confirmation sent');
        if (st === 'paid') await ai.paid(p.phone, 'rent', 'points ' + p.planName + ' ' + amt);
        else await ai.payFailed(p.phone, 'rent', 'points ' + p.planName + ' ' + amt);
        continue;
      }

      if (!owner && (pay.Ra_Id === null || pay.Ra_Id === undefined || !pay.planName)) {
        await Model.updateOne({ txnid: p.txnid }, { $set: { Ra_Id: p.raId, planName: p.planName } });
        this.say('  restored plan/Ra_Id on tenant payment ' + p.txnid);
      }

      const st = String(pay.payustatususer || '');
      if (st !== 'paid' && st !== 'pay failed') continue;   // still at PayU, or abandoned

      // A paid tenant plan's bonus points (owner, 7 Dec 2026). PayU's callback
      // credits them; this is the same once-only credit again in case it did not.
      let bonus = null;
      if (!owner && st === 'paid') {
        const PB = require('../../Points/planBonus');
        const r = await PB.creditPlanBonus({ phone: p.phone, planName: p.planName, amount: p.amount,
          key: 'pay:' + p.txnid, source: 'whatsapp', payuTxnid: p.txnid });
        bonus = await PB.bonusOf('pay:' + p.txnid);
        // Being credited by the callback this very moment: confirm on the next poll.
        if (!bonus && r.already && Date.now() - new Date(pay.updatedAt || 0).getTime() < 10 * 60000) continue;
      }

      const key = 'reg:pay:' + p.txnid;
      await SgWaPay.updateOne({ _id: p._id }, { $set: { result: st, notified: true } });
      if (!(await this.claim(key, p.phone, 'payment ' + st))) continue;

      const amt = rupees(p.amount);
      let text;
      if (st === 'paid') {
        text = owner
          ? '✅ Payment received — ' + p.planName + ' (' + amt + ').\n\nYour property (ID: ' + p.rentId + ') is now live on Rent Pondy. 🎉 — Rent Pondy'
          : '✅ Payment received — ' + p.planName + ' (' + amt + ').\n\nOur team will start sending you matching homes (Request ID: ' + p.raId + ').' +
            (bonus ? '\n\n🪙 ' + Number(bonus.points).toLocaleString('en-IN') + ' points added to your account — use them in the Rent Pondy app to see owner contact numbers' +
              (bonus.balanceAfter !== undefined && bonus.balanceAfter !== null ? ' (balance: ' + Number(bonus.balanceAfter).toLocaleString('en-IN') + ' points)' : '') + '.' : '') +
            ' — Rent Pondy';
      } else {
        text = '❌ Your payment for ' + p.planName + ' (' + amt + ') did not go through.\n\nNo money was taken. Tap *Pay now* to try again. — Rent Pondy';
      }
      const buttons = st === 'paid'
        ? (owner ? [BTN.photos, BTN.fixOwner] : [BTN.matched, BTN.fixTenant])
        : [BTN.payNow];
      await this.reply(s, p.phone, text, buttons, key);
      this.say('payment ' + st + ' for ' + p.phone + ' (' + p.intent + ', ' + p.planName + ') -> confirmation sent');
      if (st === 'paid') await ai.paid(p.phone, 'rent', p.intent + ' plan ' + p.planName + ' ' + amt);
      else await ai.payFailed(p.phone, 'rent', p.intent + ' plan ' + p.planName + ' ' + amt);
    }
  }

  /** A paid points row -> the person's balance, crediting it if PayU's callback
   *  did not (crashed / never arrived). Same rules as the app's creditPointsOnce:
   *  10-digit phone, one 'credit' transaction per txnId (mihpayid || txnid). */
  async ensurePointsCredited(pay) {
    const { PointsBalance, PointsTransaction } = require('../../Points/PointsModel');
    const phone = U.key10(pay.phone);
    const pts = Number(pay.points) || 0;
    if (!phone) return null;
    const txnId = pay.mihpayid || pay.txnid;
    const done = await PointsTransaction.findOne({ phoneNumber: phone, type: 'credit', txnId: { $in: [pay.mihpayid, pay.txnid].filter(Boolean) } }).lean();
    if (!done && pts > 0) {
      const updated = await PointsBalance.findOneAndUpdate(
        { phoneNumber: phone },
        { $inc: { balance: pts, totalEarned: pts, totalPaid: Number(pay.amount) || 0 },
          $set: { lastActivityAt: new Date() }, $setOnInsert: { phoneNumber: phone } },
        { new: true, upsert: true, setDefaultsOnInsert: true });
      await PointsTransaction.create({
        phoneNumber: phone, type: 'credit', points: pts, balanceAfter: updated.balance,
        planId: pay.planId || null, planName: pay.planName || null, reason: 'purchase',
        note: 'WhatsApp points payment (credited by the register bot)', txnId, amount: Number(pay.amount) || null,
      });
      this.say('  credited ' + pts + ' points to ' + phone + ' (' + txnId + ') — the PayU callback had not');
      return updated.balance;
    }
    const bal = await PointsBalance.findOne({ phoneNumber: phone }).select('balance').lean();
    return bal ? Number(bal.balance) || 0 : null;
  }

  async run() {
    this.log = []; this.sent = 0;
    const s = await activeSettings();
    if (!s.apiToken) { this.say('no SmartGrowth token for the register bot (set SG_REGISTER_TOKEN).'); return 0; }
    try { await this.handleTaps(s); } catch (e) { this.say('taps failed: ' + e.message); }
    try { await this.handleSubmissions(s); } catch (e) { this.say('submissions failed: ' + e.message); }
    try { await this.handlePayments(s); } catch (e) { this.say('payments failed: ' + e.message); }
    // Pondy Property: payment results, "Finished" on the photo page, the app's Seller/Buyer choice.
    if (String(process.env.WA_SALE_KEY || '').trim()) {
      try { await pp.events(this, s, setBrand); } catch (e) { this.say('pp events failed: ' + e.message); }
    }
    // Pondy Job: points payment results, a draft job posted, the app's Employer/Job seeker choice.
    if (String(process.env.WA_JOB_KEY || '').trim()) {
      try { await job.events(this, s, setBrand); } catch (e) { this.say('pj events failed: ' + e.message); }
    }
    // The AI agent's day (follow-ups, new leads, staff requests) — detached, at most
    // once a minute, so its OpenAI calls never hold up the 10-second reply poll.
    if (!aiTickBusy) {
      aiTickBusy = true;
      const tb = new RegisterBot();
      ai.tick(tb, s)
        .then((n) => { if (n || tb.log.some((l) => /!/.test(l))) console.log('[SmartGrowth AI] ' + tb.log.join(' | ').slice(0, 3000)); })
        .catch((e) => console.warn('[SmartGrowth AI] tick failed:', e.message))
        .finally(() => { aiTickBusy = false; });
    }
    return this.sent;
  }
}

/**
 * The owner pressed "Finished" on the photo page (routes/waPhotos.js): tell them
 * on WhatsApp how many photos the listing now has — with the "Pay now" button
 * when the listing is not live yet, so the chat carries on to the next step.
 * Claimed per link + photo count, so a double tap sends one message.
 */
async function notifyPhotosDone(phone, rentId, count, ref) {
  const bot = new RegisterBot();
  const s = await activeSettings();
  if (!s.apiToken) return false;
  const key = 'reg:photosdone:' + ref + ':' + count;
  if (!(await bot.claim(key, phone, 'photos finished (' + count + ')'))) return true;   // already told
  const AddModel = require('../../AddModel');
  const listing = await AddModel.findOne({ rentId: Number(rentId) }).select('status').lean();
  const live = !!(listing && listing.status === 'active');
  const head = count > 0
    ? '✅ ' + count + ' photo' + (count === 1 ? '' : 's') + ' added to your property (ID: ' + rentId + ').'
    : 'No photos added yet for your property (ID: ' + rentId + ').';
  return live
    ? bot.reply(s, phone, head + '\n\nYour property is live on Rent Pondy. — Rent Pondy', [BTN.photos, BTN.fixOwner], key)
    : bot.reply(s, phone, head + '\n\nTo make it live for tenants, choose a plan — tap *Pay now* 👇', [BTN.payNow, BTN.photos, BTN.fixOwner], key);
}

/**
 * The app's "Owner or Tenant?" choice (routes/userRole.js): send the matching
 * approved template — its only button is "Owner" (or "Tenant"), and a tap on it
 * runs that one flow here, like a tap on the welcome. The person has not written
 * to us, so it MUST be a template. Template ids: SG_ROLE_OWNER_TEMPLATE_ID /
 * SG_ROLE_TENANT_TEMPLATE_ID. At most once a day per number and role; a failed
 * send (e.g. template still in review) releases its claim so a later choice retries.
 */
async function sendRoleTemplate(phone10, role) {
  // role 'both' = the user closed the app's Owner/Tenant pop-up without choosing
  // (owner, 9 Dec 2026): ONE message with BOTH buttons, default rent_hi_ta_1
  // (Tamil, UTILITY, Owner + Tenant quick replies -> the usual bot flows).
  const tid = String((role === 'owner' ? process.env.SG_ROLE_OWNER_TEMPLATE_ID
    : role === 'tenant' ? process.env.SG_ROLE_TENANT_TEMPLATE_ID
      : (process.env.SG_ROLE_BOTH_TEMPLATE_ID || '1179585758369816')) || '').trim();
  if (!tid) return { sent: false, reason: 'template not configured' };
  const num = U.key91(phone10);
  if (!/^91\d{10}$/.test(num)) return { sent: false, reason: 'bad number' };
  if (await blocks.isBlocked(num)) return { sent: false, reason: 'number opted out' };
  const s = await activeSettings();
  if (!s.apiToken) return { sent: false, reason: 'no SmartGrowth token' };

  const bot = new RegisterBot();
  const key = 'reg:role:' + num + ':' + role + ':' + U.istToday();
  if (!(await bot.claim(key, num, role === 'both' ? 'app pop-up closed' : 'app chose ' + role))) return { sent: false, reason: 'already sent today' };
  const r = await sg.request('POST', '/send/campaign', {
    templateId: tid, apiCode: s.apiCode,
    campaignName: 'approle' + role + U.istCompact().replace(/\D/g, ''),
    phoneNumbers: [num],
  }, 60, s);
  const d = (r.data && typeof r.data === 'object') ? r.data : null;
  const ok = sg.ok(r) && !(d && (d.error || d.errors || d.success === false));
  const said = String(r.body || r.error || '').replace(/\s+/g, ' ').slice(0, 300);
  if (ok) {
    await bot.mark(key, 'sent', '[template ' + role + '] HTTP ' + r.code + ' ' + said);
  } else {
    try { await SgSendLog.deleteOne({ eventKey: key }); } catch (_) {}   // let a later choice retry
    console.warn('[SmartGrowth] role template failed for ' + num + ': HTTP ' + r.code + ' ' + said);
  }
  return { sent: ok, reason: ok ? '' : ('HTTP ' + r.code + ' ' + said.slice(0, 120)) };
}

/** The AI agent's admin actions (routes/ai.js) need a bot and the SmartGrowth account. */
async function aiWithBot(work) {
  const s = await activeSettings();
  if (!s.apiToken) return { ok: false, why: 'no SmartGrowth token (SG_REGISTER_TOKEN)' };
  return work(new RegisterBot(), s);
}

module.exports = { RegisterBot, classify, isFormBody, flowPayload, intentOfForm, budgetRange, notifyPhotosDone, sendRoleTemplate, ai, aiWithBot };
