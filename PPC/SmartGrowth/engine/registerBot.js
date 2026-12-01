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
const { SgSendLog, SgRegister, SgWaPay } = require('../models');
const { blocks } = require('../guards');

// ── Config (env-overridable; live flow ids from 30 Nov 2026) ─────────────────
const OWNER_FLOW_ID  = String(process.env.SG_OWNER_FLOW_ID  || '1601821761747562');
const TENANT_FLOW_ID = String(process.env.SG_TENANT_FLOW_ID || '1020096751154214');
const OWNER_SCREEN   = String(process.env.SG_OWNER_SCREEN   || 'OWNER');
const TENANT_SCREEN  = String(process.env.SG_TENANT_SCREEN  || 'TENANT');
// 'published' (works for everyone) or 'draft' (opens only for Meta test numbers).
const FLOW_MODE      = String(process.env.SG_FLOW_MODE || 'published').toLowerCase();
// Don't answer taps older than this on a cold start (minutes).
const STALE_MINUTES  = Number(process.env.SG_REGISTER_STALE_MIN) || 30;
// Public base of the pay links: https://rentpondy.com/PPC/PPC -> the app's /PPC.
const PAY_BASE       = String(process.env.WA_PAY_BASE || 'https://rentpondy.com/PPC/PPC').replace(/\/+$/, '');
const PAY_BUTTON_ID  = 'rp_pay_now';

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
  const b = String(body || '').trim().toLowerCase();
  if (!b || b.length > 24) return null;      // a long sentence is not a button tap
  if (/(^|[^a-z])pay[\s_]*now([^a-z]|$)/.test(b)) return 'paynow';   // title "Pay now" or id "rp_pay_now"
  if (/(^|[^a-z])photos?([^a-z]|$)/.test(b)) return 'photos';          // "photos", "add photo", "upload photos"
  if (/(^|[^a-z])owner([^a-z]|$)/.test(b))  return 'owner';
  if (/(^|[^a-z])tenant([^a-z]|$)/.test(b)) return 'tenant';
  return null;
}

/** TRUE if this body is a submitted Flow (JSON object) rather than typed text. */
function isFormBody(body) {
  const s = String(body || '');
  if (s.charAt(0) !== '{') return false;
  try { const d = JSON.parse(s); return d && typeof d === 'object' && Object.keys(d).length > 0; }
  catch (_) { return false; }
}

/** The interactive-flow message that opens a registration form. */
function flowPayload(to, intent) {
  const owner = intent === 'owner';
  const params = {
    flow_message_version: '3',
    flow_token: (owner ? 'owner-' : 'tenant-') + U.key10(to),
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
      body: { text: owner ? OWNER_BODY : TENANT_BODY },
      footer: { text: 'rentpondy.com' },
      action: { name: 'flow', parameters: params },
    },
  };
}

/** A text message with one "Pay now" reply button under it. */
function payNowPayload(to, text) {
  return {
    messaging_product: 'whatsapp',
    to,
    type: 'interactive',
    interactive: {
      type: 'button',
      body: { text: String(text).slice(0, 1000) },
      footer: { text: 'rentpondy.com' },
      action: { buttons: [{ type: 'reply', reply: { id: PAY_BUTTON_ID, title: 'Pay now' } }] },
    },
  };
}

/** A card with one link button (a plan's "Pay now", or "Upload photos"). */
function planCardPayload(to, title, text, url, buttonText, footer) {
  return {
    messaging_product: 'whatsapp',
    to,
    type: 'interactive',
    interactive: {
      type: 'cta_url',
      header: { type: 'text', text: String(title).slice(0, 60) },
      body: { text: String(text).slice(0, 1000) },
      footer: { text: footer || 'Secure payment by PayU' },
      action: { name: 'cta_url', parameters: { display_text: buttonText || 'Pay now', url } },
    },
  };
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

/** The tenant form's budget dropdown id -> [min, max] rupees ('' = open-ended). */
function budgetRange(form) {
  const id = String(form.rent_budget || '').trim();
  const map = {
    below_5000: ['0', '5000'], '5000_10000': ['5000', '10000'], '10000_15000': ['10000', '15000'],
    '15000_20000': ['15000', '20000'], '20000_30000': ['20000', '30000'],
    '30000_50000': ['30000', '50000'], above_50000: ['50000', ''],
  };
  if (map[id]) return map[id];
  const n = Number(String(form.budget || '').replace(/[^\d.]/g, ''));   // the older single-number form
  return n ? ['0', String(n)] : ['', ''];
}

const rupees = (n) => '₹' + Number(n || 0).toLocaleString('en-IN');
const anyOr = (v) => (/^any/i.test(String(v || '').trim()) ? '' : String(v || '').trim());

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
    payload.to = num;
    const r = await sg.request('POST', '/api/send-raw-message', payload, 60, s);
    const ok = sg.ok(r);
    await this.mark(eventKey, ok ? 'sent' : 'failed', ok ? '' : ('HTTP ' + r.code + ' ' + String(r.body || r.error).slice(0, 160)));
    this.say('  ' + (ok ? 'sent' : 'FAILED') + ' -> ' + num + (ok ? '' : ' ' + String(r.body || r.error).slice(0, 120)));
    if (ok) this.sent++;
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
        if (intent === 'paynow') await this.sendPlans(s, phone, eventKey);
        else if (intent === 'photos') await this.sendPhotoLink(s, phone, eventKey);
        else await this.sendRaw(s, phone, flowPayload(phone, intent), eventKey);
      } catch (e) {
        this.say('  answer failed: ' + e.message);
        await this.mark(eventKey, 'failed', e.message);
      }
    }
  }

  /** "photos" -> the upload link for the person's latest listing (made on first ask). */
  async sendPhotoLink(s, phone, eventKey) {
    const reg = await SgRegister.findOne({ phone: U.key91(phone), intent: 'owner', rentId: { $ne: '' } })
      .sort({ createdAt: -1 }).lean();
    if (!reg) {
      await this.sendRaw(s, phone, { messaging_product: 'whatsapp', to: phone, type: 'text',
        text: { body: 'Please tap *Owner* and fill the form first — then you can add photos of your property here. — Rent Pondy' } }, eventKey);
      return;
    }
    let ref = reg.photoRef;
    if (!ref) {
      ref = crypto.randomBytes(16).toString('hex');
      await SgRegister.updateOne({ _id: reg._id }, { $set: { photoRef: ref } });
    }
    await this.sendRaw(s, phone, photoCardPayload(phone, reg.rentId, ref, ''), eventKey);
  }

  /** "Pay now" -> one card per active plan of the person's latest registration. */
  async sendPlans(s, phone, eventKey) {
    const reg = await SgRegister.findOne({
      phone: U.key91(phone),
      $or: [{ intent: 'owner', rentId: { $ne: '' } }, { intent: 'tenant', raId: { $ne: null } }],
    }).sort({ createdAt: -1 }).lean();

    if (!reg) {
      await this.sendRaw(s, phone, { messaging_product: 'whatsapp', to: phone, type: 'text',
        text: { body: 'Please tap *Owner* or *Tenant* and fill the form first — then you can choose a plan here. — Rent Pondy' } }, eventKey);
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
        await this.sendRaw(s, phone, { messaging_product: 'whatsapp', to: phone, type: 'text',
          text: { body: '✅ Your property (ID: ' + rentId + ') is already live on Rent Pondy. — Rent Pondy' } }, eventKey);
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
      await this.sendRaw(s, phone, { messaging_product: 'whatsapp', to: phone, type: 'text',
        text: { body: 'Our team will share the plan details with you shortly. — Rent Pondy' } }, eventKey);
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

      const intent = intentOfForm(form, f.flowToken || f.flow_token || form.flow_token);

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

      // Acknowledge inside the open 24h window, with the "Pay now" button.
      let payload;
      if (intent === 'owner' && rentId) {
        // First the photo link (photos picked inside the form cannot be fetched),
        // then the "Pay now" button as its own message.
        await this.sendRaw(s, phone, photoCardPayload(phone, rentId, photoRef,
          '✅ Thank you! Your property is now listed on Rent Pondy (ID: ' + rentId + ').'), eventKey);
        const payKey = eventKey + ':pay';
        await this.claim(payKey, phone, 'pay now prompt');
        await this.sendRaw(s, phone, payNowPayload(phone, 'To make your property live for tenants, choose a plan — tap *Pay now* 👇'), payKey);
        this.say('form from ' + phone + ' (owner) -> listing #' + rentId + ' saved + photo link + pay now');
        continue;
      } else if (intent === 'tenant' && raId) {
        payload = payNowPayload(phone, '✅ Thank you! We have noted what you are looking for (Request ID: ' + raId + ').\n\nTo get matching homes and our team\'s help, choose a plan — tap *Pay now* 👇');
      } else {
        payload = { messaging_product: 'whatsapp', to: phone, type: 'text',
          text: { body: '✅ Thank you! We have received your details. Our team will get in touch. — Rent Pondy' } };
      }
      await this.sendRaw(s, phone, payload, eventKey);
      this.say('form from ' + phone + ' (' + intent + ')' + (rentId ? ' -> listing #' + rentId : '') + (raId ? ' -> requirement #' + raId : '') + ' saved + acked');
    }
  }

  /**
   * Owner form -> a property in the PreApproved queue.
   * PreApproved = AddModel.find({ status: 'complete' }) where all 15 required
   * fields are non-empty (see /properties/pre-approved-all-rent). Blanks are
   * filled with a placeholder so a partial form still lands in PreApproved
   * rather than dropping to Pending. rentId follows the app: max + 1, from 1001.
   * Photos arrive as Meta media ids (no URL) — handled separately later.
   */
  async createOwnerListing(form, phone) {
    const AddModel = require('../../AddModel');
    const g = (k) => { const v = form[k]; return (v === undefined || v === null) ? '' : String(v).trim(); };
    const latest = await AddModel.findOne().sort({ rentId: -1 }).select('rentId').lean();
    const nextRentId = (latest && Number(latest.rentId)) ? Number(latest.rentId) + 1 : 1001;
    const amount = Number(String(form.rental_amount || '').replace(/[^\d.]/g, '')) || 0;
    const doc = {
      rentId: nextRentId,
      phoneNumber: U.key10(phone),
      countryCode: '+91',
      propertyMode: g('property_mode') || '-',
      propertyType: g('property_type') || '-',
      postedBy: 'Owner',
      rentType: g('rent_type') || '-',
      rentalAmount: amount,
      floorNo: '-',
      bedrooms: g('bedrooms') || '-',
      state: 'Puducherry',
      city: g('city') || '-',
      area: g('area') || '-',
      totalArea: 0,
      areaUnit: 'sqft',
      availableDate: 'Immediate',
      ownerName: g('owner_name') || '',
      status: 'complete',   // -> PreApproved queue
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
    const g = (k) => { const v = form[k]; return (v === undefined || v === null) ? '' : String(v).trim(); };
    const last = await BuyerAssistance.findOne({}, { Ra_Id: 1 }).sort({ Ra_Id: -1 }).lean();
    const raId = (last && Number(last.Ra_Id)) ? Number(last.Ra_Id) + 1 : 100;
    const [minPrice, maxPrice] = budgetRange(form);
    const doc = {
      Ra_Id: raId,
      raName: 'Tenant',
      tenantName: g('tenant_name'),
      phoneNumber: U.key10(phone),
      city: 'Puducherry',
      state: 'Puducherry',
      area: anyOr(g('preferred_area')),
      minPrice, maxPrice,
      bedrooms: anyOr(g('looking_for')),
      propertyMode: g('property_mode'),
      propertyType: anyOr(g('property_type')),
      ra_postBy: 'User',
      addedBy: 'WhatsApp Reg',
      base: 'PY',
    };
    await BuyerAssistance.create(doc);
    return raId;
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

    for (const p of links) {
      const owner = p.intent === 'owner';
      const Model = owner ? PaymentPayU : PaymentPayUBuyer;
      const pay = await Model.findOne({ txnid: p.txnid }).lean();
      if (!pay) continue;

      if (!owner && (pay.Ra_Id === null || pay.Ra_Id === undefined || !pay.planName)) {
        await Model.updateOne({ txnid: p.txnid }, { $set: { Ra_Id: p.raId, planName: p.planName } });
        this.say('  restored plan/Ra_Id on tenant payment ' + p.txnid);
      }

      const st = String(pay.payustatususer || '');
      if (st !== 'paid' && st !== 'pay failed') continue;   // still at PayU, or abandoned

      const key = 'reg:pay:' + p.txnid;
      await SgWaPay.updateOne({ _id: p._id }, { $set: { result: st, notified: true } });
      if (!(await this.claim(key, p.phone, 'payment ' + st))) continue;

      const amt = rupees(p.amount);
      let text;
      if (st === 'paid') {
        text = owner
          ? '✅ Payment received — ' + p.planName + ' (' + amt + ').\n\nYour property (ID: ' + p.rentId + ') is now live on Rent Pondy. 🎉 — Rent Pondy'
          : '✅ Payment received — ' + p.planName + ' (' + amt + ').\n\nOur team will start sending you matching homes (Request ID: ' + p.raId + '). — Rent Pondy';
      } else {
        text = '❌ Your payment for ' + p.planName + ' (' + amt + ') did not go through.\n\nNo money was taken. Tap the same *Pay now* link again to retry, or reply *Pay now* for the plans. — Rent Pondy';
      }
      await this.sendRaw(s, p.phone, { messaging_product: 'whatsapp', to: p.phone, type: 'text', text: { body: text } }, key);
      this.say('payment ' + st + ' for ' + p.phone + ' (' + p.intent + ', ' + p.planName + ') -> confirmation sent');
    }
  }

  async run() {
    this.log = []; this.sent = 0;
    const s = await activeSettings();
    if (!s.apiToken) { this.say('no SmartGrowth token for the register bot (set SG_REGISTER_TOKEN).'); return 0; }
    try { await this.handleTaps(s); } catch (e) { this.say('taps failed: ' + e.message); }
    try { await this.handleSubmissions(s); } catch (e) { this.say('submissions failed: ' + e.message); }
    try { await this.handlePayments(s); } catch (e) { this.say('payments failed: ' + e.message); }
    return this.sent;
  }
}

module.exports = { RegisterBot, classify, isFormBody, flowPayload, intentOfForm, budgetRange };
