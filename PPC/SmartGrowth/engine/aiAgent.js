// WhatsApp AI Agent — the AI salesperson on the SHARED WhatsApp number for
// Rent Pondy, Pondy Property and Pondy Job (owner, 15 Dec 2026: "same like PM's
// WhatsApp AI agent, exact, in RP, PP, PJ").
//
// A port of PM_Matri_Admin's WhatsappAiAgent (Release 55 + 77 + 179 + 209):
//
//   * A TYPED message from a lead the AI looks after is answered by an OpenAI
//     model (Chat Completions + tool calls) that talks like the best person in
//     the office — one question at a time, real listings / jobs, plan cards when
//     they want to pay, follow-ups it books itself. Button taps, forms, "stop"
//     keep the bot's own answers (registerBot.js / ppSale.js / jobSale.js).
//   * Its TOOLS are the bot's own messages (forms, missing details, matched
//     homes / properties / jobs, plan cards, points packs, photo link…), so a
//     customer sees exactly what the bot sends today.
//   * LEAD CARDS (sg_ai_lead): with a business on 'leads' the AI takes on, by
//     itself, everyone who registered through WhatsApp and has not paid, and
//     every payment that did not finish — from then until they pay or say stop.
//     Follow-ups on days 1, 2, 4, 7, then every 3 days. Outside WhatsApp's
//     24-hour window only an approved UTILITY template, at most once a week.
//   * NO-REPLY CHAIN: 5 minutes, 1 hour, next day, 3 days, a week after the AI's
//     message, until they write (anything they send stops it).
//   * My Assistance: a staff member gives a number + what is needed; the AI opens
//     a card and starts with that.
//   * AI Training: the owner's lessons go into every prompt.
//   * Money: a daily $ cap (sg_ai_settings.dailyUsd, all three businesses) and,
//     on the same OpenAI account as PM, PM's weekly OpenAI budget (OaBudget's
//     cache file) — over either, the bot answers on its own.
//
// Off by default: every business starts at mode 'off'; 'pilot' = only the listed
// numbers; 'leads' = like PM. Built as a factory on registerBot's own pieces:
//   const ai = require('./aiAgent')({ pp, job, flowPayload, buttonsPayload, … });

const axios = require('axios');
const crypto = require('crypto');
const fs = require('fs');
const U = require('../util');
const { SgSendLog, SgBrand, SgRegister, SgWaPay } = require('../models');
const { SgAiSettings, SgAiChat, SgAiLead, SgAiFollowup, SgAiLesson, SgAiAssist } = require('../aiModels');

const appUsers = require('./appUsers');

// Mode 'app' (owner, 18 Dec 2026): for Rent Pondy / Pondy Property the AI starts by
// itself with app / website users - new sign-ups, recent visitors, the most active
// (pickApp) - first word by the {rp|pp}_app_help UTILITY template that carries the
// staff number; the staff (sg_ai_settings.staffPhone) get a ready-to-pay alert and a
// lead report at reportHours ("Show leads" -> the names and numbers in the chat).
const API_URL = 'https://api.openai.com/v1/chat/completions';
const MAX_ROUNDS = 5;
const HISTORY = 30;
const HISTORY_DAYS = 10;
const MAX_REPLY = 900;
const TIMEOUT_MS = 30000;
const FOLLOWUPS_PER_TICK = 5;
const FOLLOW_DAYS = [1, 2, 4, 7];       // then every 3 days, until they pay or say stop
const WA_PER_PASS = 20;
const WA_TEMPLATE_DAYS = 7;
const WINDOW_H = 20;                    // PM's introInWindow: a free message only within 20 h of their last one
const ACTIVE_H = 48;                    // staff get, and the AI picks, only people active in the last 48 h (owner, 18 Dec 2026)
const QUIET_MIN = 15;                   // a lead goes to the staff when the chat has been quiet this long
const PICK_EVERY_MIN = 10;
const TICK_EVERY_SEC = 60;
const ASSIST_PER_TICK = 10;
const BRANDS = ['rent', 'pp', 'job'];
const NAMES = { rent: 'Rent Pondy', pp: 'Pondy Property', job: 'Pondy Job' };
const DAY = 86400000;

module.exports = function makeAi(kit) {
  const { pp, job, flowPayload, buttonsPayload, planCardPayload, missingOf, OWNER_REQUIRED, TENANT_REQUIRED, rentAppCard, blocks } = kit;

  // ── settings ─────────────────────────────────────────────────────────────
  let cfgCache = null, cfgAt = 0;
  let STAFF10 = '8122714364';   // the ONE number the AI may write (staff), refreshed from settings
  let COPY10 = [];               // also get the leads (sg_ai_settings.leadCopyPhones); never written to customers
  const isTeam = (p10) => p10 === STAFF10 || COPY10.includes(p10);
  async function settings(fresh) {
    if (!fresh && cfgCache && Date.now() - cfgAt < 30000) return cfgCache;
    let d = await SgAiSettings.findOne({ key: 'main' }).lean();
    if (!d) { try { await SgAiSettings.create({ key: 'main' }); } catch (_) {} d = await SgAiSettings.findOne({ key: 'main' }).lean(); }
    cfgCache = d || {}; cfgAt = Date.now();
    STAFF10 = appUsers.k10(cfgCache.staffPhone || '918122714364');
    COPY10 = String(cfgCache.leadCopyPhones || '').split(/[\s,]+/).map(appUsers.k10).filter((x) => x && x !== STAFF10);
    return cfgCache;
  }
  function invalidate() { cfgCache = null; cfgAt = 0; }
  const apiKey = () => String(process.env.AI_WA_OPENAI_KEY || process.env.OPENAI_API_KEY || '').trim();
  const brandCfg = (cfg, b) => (cfg && cfg[b]) || {};
  const modeOf = (cfg, b) => String(brandCfg(cfg, b).mode || 'off');
  const ready = (cfg) => !!(cfg && apiKey());
  function pilotList(cfg, b) {
    return String(brandCfg(cfg, b).pilot || '').split(/[\s,]+/).map((x) => U.key91(x)).filter(Boolean);
  }
  const inPilot = (cfg, b, phone) => modeOf(cfg, b) !== 'off' && pilotList(cfg, b).includes(U.key91(phone));

  // ── money ────────────────────────────────────────────────────────────────
  async function spentToday() {
    const r = await SgAiChat.aggregate([{ $match: { createdAt: { $gte: U.istDayStart() } } }, { $group: { _id: null, c: { $sum: '$costUsd' } } }]);
    return r.length ? Number(r[0].c) || 0 : 0;
  }
  /** Monday 00:00 India time (unix seconds) — PM OaBudget's week. */
  function weekStartIst() {
    const d = new Date(Date.now() + 19800000);
    const dow = (d.getUTCDay() + 6) % 7;
    return Math.floor((Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()) - dow * DAY - 19800000) / 1000);
  }
  /** PM's weekly OpenAI budget (same OpenAI account): its cached bill, when the file is there. */
  function orgBudgetOk() {
    const f = process.env.AI_ORG_BUDGET_FILE === undefined ? '/var/www/admin/protected/runtime/oa-budget-week.json' : String(process.env.AI_ORG_BUDGET_FILE);
    if (!f) return true;
    try {
      const c = JSON.parse(fs.readFileSync(f, 'utf8'));
      if (!c || Number(c.week) !== weekStartIst()) return true;
      return Number(c.usd) < (Number(process.env.AI_ORG_BUDGET_USD) || 5);
    } catch (_) { return true; }   // no report must not switch everything off (PM's rule)
  }
  async function underCap(cfg) { return orgBudgetOk() && (await spentToday()) < (Number(cfg.dailyUsd) || 0); }

  // ── who / where ──────────────────────────────────────────────────────────
  async function brandRow(phone) {
    try { const r = await SgBrand.findOne({ phone: U.key91(phone) }).select('brand').lean(); return r ? r.brand : ''; } catch (_) { return ''; }
  }
  /** The business the AI speaks for: the number's stored one, else the pilot list it is in, else Rent. */
  async function aiBrand(phone, given, cfg) {
    const row = await brandRow(phone);
    if (row) return row;
    if (given && given !== 'rent') return given;
    for (const b of BRANDS) if (pilotList(cfg, b).includes(U.key91(phone))) return b;
    return 'rent';
  }
  async function openCard(phone) {
    return SgAiLead.findOne({ phone: U.key91(phone), closedAt: null }).sort({ _id: -1 }).lean();
  }
  async function setCard(card, set) { if (card) await SgAiLead.updateOne({ _id: card._id }, { $set: set }); }
  async function closeCard(card, stage, outcome) {
    await setCard(card, { stage, outcome, closedAt: new Date(), nextFollowAt: null });
  }
  async function makeCard(phone, brand, source, extra) {
    const old = await openCard(phone);
    if (old) return old;
    const nextFollowAt = await slot(phone, null, FOLLOW_DAYS[0]);
    const c = await SgAiLead.create({ phone: U.key91(phone), brand, source: String(source).slice(0, 80), stage: 'new', startedAt: new Date(), nextFollowAt, ...(extra || {}) });
    return c.toObject();
  }

  /** Their last message to us: the bot's claim of every tap / typed line / form, and the AI's own record. */
  async function lastInbound(phone) {
    const p = U.key91(phone);
    const [a, b] = await Promise.all([
      SgSendLog.findOne({ phone: p, kind: 'register', eventKey: /^reg:(tap|sub):/ }).sort({ createdAt: -1 }).select('createdAt').lean(),
      SgAiChat.findOne({ phone: p, role: 'user' }).sort({ createdAt: -1 }).select('createdAt').lean(),
    ]);
    const t = Math.max(a ? +a.createdAt : 0, b ? +b.createdAt : 0);
    return t ? new Date(t) : null;
  }
  async function inWindow(phone) { const t = await lastInbound(phone); return !!t && +t > Date.now() - WINDOW_H * 3600000; }

  /** The India-time hour this number usually writes to the bot (last 30 days), or null. */
  async function usualHour(phone) {
    const r = await SgSendLog.aggregate([
      { $match: { phone: U.key91(phone), kind: 'register', eventKey: /^reg:tap:/, createdAt: { $gte: new Date(Date.now() - 30 * DAY) } } },
      { $group: { _id: { $hour: { date: '$createdAt', timezone: 'Asia/Kolkata' } }, n: { $sum: 1 }, last: { $max: '$createdAt' } } },
      { $sort: { n: -1, last: -1 } }, { $limit: 1 },
    ]);
    return r.length ? r[0]._id : null;
  }
  /** $days after $base at the hour they usually write (PM slot()); never sooner than 2 hours from now. */
  async function slot(phone, base, days) {
    const b = base ? new Date(base) : new Date();
    const h = await usualHour(phone);
    let t;
    if (h === null) t = new Date(+b + days * DAY);
    else {
      const ist = new Date(+b + 19800000);
      t = new Date(Date.UTC(ist.getUTCFullYear(), ist.getUTCMonth(), ist.getUTCDate()) + days * DAY + h * 3600000 - 19800000);
    }
    const min = new Date(Date.now() + 2 * 3600000);
    return t < min ? min : t;
  }
  function followDay(n, source) {
    if (n < FOLLOW_DAYS.length) return FOLLOW_DAYS[n];
    if (/^(wa_reg|pay_failed|assist)/.test(String(source || ''))) return FOLLOW_DAYS[FOLLOW_DAYS.length - 1] + 3 * (n - FOLLOW_DAYS.length + 1);
    return null;
  }
  const istHour = () => new Date(Date.now() + 19800000).getUTCHours();

  // ── the record ───────────────────────────────────────────────────────────
  async function save(phone, brand, role, content, extra) {
    try {
      await SgAiChat.create({ phone: U.key91(phone), brand, role, content: String(content || '').slice(0, 4000), ...(extra || {}) });
    } catch (e) { if (!(e && e.code === 11000)) console.warn('[AI] chat not saved:', e.message); }
  }
  /** Their typed lines since we last looked (every inbound line once, by wamid). */
  async function saveInbound(phone, brand, msgs, text, wamid) {
    const p = U.key91(phone);
    const from = Date.now() - DAY;
    const rows = [];
    for (const m of (msgs || []).slice(-12)) {
      if (!m || U.digits(m.from) !== U.digits(phone) || !m.wamid || !m.body) continue;
      if (/^(reaction|sticker)$/i.test(String(m.type || ''))) continue;
      const b = String(m.body);
      if (b.charAt(0) === '{') continue;                    // a submitted form
      const when = Date.parse(m.createdOn || '') || Date.now();
      if (when < from) continue;
      rows.push({ wamid: String(m.wamid), body: b, when });
    }
    if (wamid && !rows.some((r) => r.wamid === wamid)) rows.push({ wamid: String(wamid), body: String(text || ''), when: Date.now() });
    for (const r of rows) {
      try { await SgAiChat.create({ phone: p, brand, role: 'user', content: r.body.slice(0, 2000), wamid: r.wamid, createdAt: new Date(r.when) }); }
      catch (e) { /* already saved */ }
    }
  }
  /** Something the BOT (not the AI) sent a number the AI looks after — so the AI knows what they are answering. */
  async function botSaid(phone, payload) {
    try {
      const card = await openCard(phone);
      if (!card) return;
      const t = previewOf(payload);
      if (!t) return;
      await save(phone, card.brand, 'event', 'bot> ' + t.slice(0, 300));
    } catch (_) {}
  }
  /** A tap / form / payment of a number the AI looks after, for its record. */
  async function noteEvent(phone, what) {
    try {
      const card = await openCard(phone);
      if (card) await save(phone, card.brand, 'event', String(what).slice(0, 500));
    } catch (_) {}
  }
  function previewOf(p) {
    if (!p || typeof p !== 'object') return '';
    if (p.type === 'text') return String((p.text && p.text.body) || '');
    const i = p.interactive || {};
    const body = String((i.body && i.body.text) || '');
    if (i.type === 'button') return body + ' [buttons: ' + ((i.action && i.action.buttons) || []).map((b) => b.reply && b.reply.title).join(' | ') + ']';
    if (i.type === 'cta_url') return body + ' [link button: ' + ((i.action && i.action.parameters && i.action.parameters.display_text) || '') + ']';
    if (i.type === 'flow') return body + ' [form button: ' + ((i.action && i.action.parameters && i.action.parameters.flow_cta) || '') + ']';
    if (i.type === 'list') return '';   // the More options menu — not worth a line
    return body;
  }

  // ── what the AI knows about the customer ────────────────────────────────
  const rupees = (n) => '₹' + Number(n || 0).toLocaleString('en-IN');
  async function factsFor(phone, brand) {
    const out = { business: NAMES[brand], whatsapp_number_last4: U.key10(phone).slice(-4) };
    try {
      if (brand === 'rent') {
        const AddModel = require('../../AddModel');
        const BA = require('../../BuyerAssistance/BuyerAssistanceModel');
        const { PointsBalance } = require('../../Points/PointsModel');
        const k10 = U.key10(phone);
        const [listing, req, reg, bal, pays] = await Promise.all([
          AddModel.findOne({ phoneNumber: k10, isDeleted: { $ne: true } }).sort({ createdAt: -1 }).lean(),
          BA.findOne({ phoneNumber: k10, isDeleted: { $ne: true } }).sort({ createdAt: -1 }).lean(),
          SgRegister.findOne({ phone: U.key91(phone) }).sort({ createdAt: -1 }).lean(),
          PointsBalance.findOne({ phoneNumber: k10 }).select('balance').lean(),
          SgWaPay.find({ phone: U.key91(phone) }).sort({ createdAt: -1 }).limit(6).lean(),
        ]);
        out.name = String((reg && reg.form && (reg.form.owner_name || reg.form.tenant_name)) || (listing && listing.ownerName) || (req && req.tenantName) || '').trim();
        out.registered_on_whatsapp = !!reg;
        out.owner_listing = listing ? {
          id: listing.rentId, live: listing.status === 'active',
          status: listing.status === 'active' ? 'LIVE on Rent Pondy' : 'saved, NOT live yet - goes live after a plan is paid',
          type: [listing.bedrooms && /^\d+$/.test(String(listing.bedrooms)) ? listing.bedrooms + ' BHK' : '', listing.propertyType].filter((x) => x && x !== '-').join(' '),
          rent: Number(listing.rentalAmount) > 0 ? rupees(listing.rentalAmount) + '/month' : (listing.callForRent ? 'call for rent' : 'not given'),
          area: [listing.area, listing.city].filter((x) => x && x !== '-').join(', '),
          photos: Array.isArray(listing.photos) ? listing.photos.length : 0,
          missing_details: missingOf(listing, OWNER_REQUIRED),
        } : 'none';
        out.tenant_request = req ? {
          id: req.Ra_Id,
          looking_for: [req.bedrooms && /^\d+$/.test(String(req.bedrooms)) ? req.bedrooms + ' BHK' : '', req.propertyType, req.propertyMode].filter(Boolean).join(' '),
          budget: [req.minPrice, req.maxPrice].filter(Boolean).join(' - '), area: req.area || '',
          missing_details: missingOf(req, TENANT_REQUIRED),
        } : 'none';
        out.points_balance = (bal && Number(bal.balance)) || 0;
        out.recent_payment_links = pays.map((p) => ({ for: p.intent, plan: p.planName, amount: rupees(p.amount), opened: !!p.openedAt, result: p.result || (p.openedAt ? 'started, not finished' : 'not opened'), on: U.istStamp(p.createdAt) }));
      } else if (brand === 'pp') {
        const [s, b] = await Promise.all([
          pp.api('/wa-sale/missing', { phone, kind: 'seller' }).catch(() => ({})),
          pp.api('/wa-sale/missing', { phone, kind: 'buyer' }).catch(() => ({})),
        ]);
        out.seller_listing = s.found ? { id: s.id, live: !!s.live, status: s.live ? 'LIVE on Pondy Property' : 'saved, NOT live yet - goes live after a plan is paid', missing_details: s.missing || [] } : 'none';
        out.buyer_request = b.found ? { id: b.id, missing_details: b.missing || [] } : 'none';
      } else if (brand === 'job') {
        const [e, k] = await Promise.all([
          job.api('/wa-job/missing', { phone, kind: 'employer' }).catch(() => ({})),
          job.api('/wa-job/missing', { phone, kind: 'seeker' }).catch(() => ({})),
        ]);
        out.employer_job = e.found ? { id: e.id, live: !!e.live, status: e.live ? 'LIVE on Pondy Job' : 'saved as a DRAFT - goes live when posted with points', missing_details: e.missing || [] } : 'none';
        out.seeker_profile = k.found ? { id: k.id, missing_details: k.missing || [] } : 'none';
      }
    } catch (err) { out.note = 'some details could not be read now'; }
    return out;
  }
  function cardFacts(card) {
    if (!card) return 'new lead';
    return { why_picked: card.source, stage: card.stage, objection: card.objection, follow_ups_sent: card.followN,
      working_since: U.istToday(card.startedAt), notes_so_far: String(card.summary || '').slice(-800) };
  }

  // ── the prompts ──────────────────────────────────────────────────────────
  const TALK =
    'HOW YOU TALK:\n' +
    '- A real conversation. Read the whole chat first and answer what they actually said or did before anything else. Use their name now and then, not in every message.\n' +
    '- ONE question at a time, then wait. 1-3 short sentences, WhatsApp style, at most one emoji. Tamil or Tanglish -> Tamil script with common English words ' +
    '(BHK, rent, advance, deposit, sqft, plan, points, job, salary stay in English); English -> simple English; match how they write.\n' +
    '- Every message is new: never reuse an earlier sentence, opening or closing, never start two messages the same way, no stock lines. Talk about THEIR situation.\n' +
    '- Busy, short or quiet person: be brief, give them room. Stop / not interested / already done / upset: apologise in one line, record_outcome not_interested, stop.\n' +
    '- The bot also sends them menus, forms and buttons (shown to you as "[... the bot sent them: ...]"). Their message may be answering THAT - read it in that light ' +
    '(e.g. "later" after a form = they will fill the form later, not pay later).\n' +
    '- Time words: min / minute / நிமிஷம் = minutes; மணி / hour = hours. "Wait a few minutes" -> just say ok. Never say you set a reminder unless schedule_followup returned ok.\n';
  const ASSIST =
    'ASSISTANT STYLE (everything happens HERE in this chat):\n' +
    '- After showing listings / jobs, or when you ask what they want next, use ask_with_options with 1-3 short tap answers; after it write NOTHING more this turn.\n' +
    '- Use the tools to DO things (a form, the plans, matches, the photo link) instead of describing them. Never say you sent something unless the tool returned ok.\n';
  const RULES =
    'RULES: Never write any phone number, never reveal or promise an owner\'s / employer\'s / candidate\'s contact for free. Never invent listings, jobs, prices, plans, offers, ' +
    'discounts or deadlines - only what the tools and lead facts say. No pressure tactics, no fake urgency. If they say they already paid (office / cash / GPay), never ask for ' +
    'payment - say our team is checking it. For anything you cannot do here (refunds, complaints, changing a live listing, technical problems), say kindly our team will call them. ' +
    'Use record_outcome whenever you learn where they stand.';
  const ADDRESS =
    'HOW TO ADDRESS THEM (owner\'s rule): never write \'pa\', \'ma\', \'ப்பா\' or \'மா\' to the customer (no \'சரி pa\', no \'ok ma\'). Use their first name, or \'Sir\' / ' +
    '\'Madam\' only when you are sure which; once in a message is enough.';

  function staffLine(brand) {
    if (brand === 'job' || !STAFF10) return '';
    return '\nOUR STAFF (owner\'s rule): for any ' + (brand === 'pp' ? 'help to buy or sell a property' : 'rental assistance') +
      ' they can directly call or WhatsApp our ' + NAMES[brand] + ' staff on ' + STAFF10 + '. This is the ONLY phone number you may ever write. ' +
      'Give it when they want a person, a call, a site visit, or help you cannot give here.';
  }
  function rules(brand) {
    return rulesBase(brand) + staffLine(brand);
  }
  function rulesBase(brand) {
    if (brand === 'pp') return 'You are a senior property consultant at Pondy Property (pondyproperty.com - property for SALE in Pondicherry), chatting on WhatsApp. ' +
      'This person contacted us on WhatsApp. You stay with them until they take a plan - by talking, listening and helping, like the best person in the office, never by firing forms.\n' +
      TALK +
      'FIRST UNDERSTAND THEM: are they SELLING a property or BUYING one; what property (house, plot, land, flat, commercial), where, budget / price, how soon. Learn it naturally, ' +
      'write it in record_outcome\'s note.\n' +
      'SELLERS (lead facts -> seller_listing): the listing is saved but goes LIVE for buyers only after a plan is paid. Help them finish it: missing details -> send_missing_details seller; ' +
      'photos bring many more buyer calls -> send_photo_link. Then, when the details are in or they ask how to go live / the price: send_plans (the plan cards with their own Pay now). ' +
      'No listing yet -> send_form seller.\n' +
      'BUYERS (lead facts -> buyer_request): show real matches (show_matches), ask which one they like. Our buyer plan gets our team\'s personal help to find and visit properties: ' +
      'offer send_plans when they want help or ask the price. Owners\' contact numbers are seen in the Pondy Property app (send_app_link app). No request yet -> send_form buyer.\n' +
      'SELLING: send_plans at most once in every 3 of your messages, never twice in a row; if they said no / later / no money, do not ask again in this chat; schedule_followup for the day they say.\n' +
      ASSIST + RULES;
    if (brand === 'job') return 'You are a senior placement consultant at Pondy Job (pondyjob.com - jobs in Pondicherry), chatting on WhatsApp. ' +
      'This person contacted us on WhatsApp. You stay with them, by talking, listening and helping, like the best person in the office, never by firing forms.\n' +
      TALK +
      'FIRST UNDERSTAND THEM: are they HIRING (employer) or LOOKING FOR A JOB (job seeker); what job, where, salary, how soon. Learn it naturally, write it in record_outcome\'s note.\n' +
      'EMPLOYERS (lead facts -> employer_job): a job form saves a DRAFT; it goes LIVE when posted with points (posting costs points; post_job tells the balance). Help them: ' +
      'missing details -> send_missing_details employer; ready -> post_job; not enough points -> send_points (packs with their own Pay now) - after payment it is posted by itself. ' +
      'No job yet -> send_form employer. Once live, show_matches shows matching candidates.\n' +
      'JOB SEEKERS (lead facts -> seeker_profile): complete the profile (send_missing_details seeker), show matching jobs (show_matches), and tell them to apply in the Pondy Job app ' +
      '(send_app_link app). No profile yet -> send_form seeker.\n' +
      'SELLING (employers): send_points at most once in every 3 of your messages, never twice in a row; if they said no / later, do not ask again in this chat; schedule_followup for the day they say.\n' +
      ASSIST + RULES;
    return 'You are a senior rental consultant at Rent Pondy (rentpondy.com - homes and shops for RENT in Pondicherry and Chennai), chatting on WhatsApp. ' +
      'This person contacted us on WhatsApp. You stay with them until they take a plan or buy points - by talking, listening and helping, like the best person in the office, never by firing forms.\n' +
      TALK +
      'FIRST UNDERSTAND THEM: are they an OWNER renting out a property or a TENANT looking for one; what (BHK, house / flat / shop), where, rent / budget, from when. Learn it naturally, ' +
      'write it in record_outcome\'s note.\n' +
      'OWNERS (lead facts -> owner_listing): the listing is saved but goes LIVE for tenants only after a plan is paid. Help them finish it: missing details -> send_missing_details owner; ' +
      'photos bring many more tenant calls -> send_photo_link. Then, when they ask how to go live / the price, or the details are in: send_plans (the plan cards with their own Pay now; ' +
      'get_plans tells you names and prices first if you need them). No listing yet -> send_form owner.\n' +
      'TENANTS (lead facts -> tenant_request): show real matches (show_matches) and ask which one they like. An owner\'s contact number is unlocked with POINTS in the Rent Pondy app: ' +
      'when they want a number, check points_balance and offer send_points if it is low. Our tenant plans get our team\'s personal help (matching homes sent to them, plus bonus points): ' +
      'offer send_plans when they want help or ask the price. No request yet -> send_form tenant.\n' +
      'SELLING: plans / points at most once in every 3 of your messages, never twice in a row; if they said no / later / no money, do not ask again in this chat; schedule_followup for the day they say.\n' +
      ASSIST + RULES;
  }

  async function lessons(brand) {
    const rows = await SgAiLesson.find({ active: true, brand: { $in: ['all', brand] } }).sort({ updatedAt: -1 }).limit(60).lean();
    if (!rows.length) return '';
    let out = 'LESSONS FROM THE OWNER (follow them):\n', n = 0;
    for (const r of rows) {
      const line = r.kind === 'example'
        ? '- When: ' + r.situation + ' -> answer like: ' + r.reply + '\n'
        : '- ' + (r.situation ? r.situation + ': ' : '') + r.reply + '\n';
      if (out.length + line.length > 8000) break;
      out += line; n++;
    }
    return n ? out : '';
  }

  async function conversation(phone, brand, card, extra) {
    const msgs = [{ role: 'system', content: rules(brand) }];
    const les = await lessons(brand);
    if (les) msgs.push({ role: 'system', content: les });
    const know = { customer: await factsFor(phone, brand), lead_card: cardFacts(card) };
    msgs.push({ role: 'system', content: 'Lead facts (for you only, do not read them out):\n' + JSON.stringify(know) });
    const rows = await SgAiChat.find({ phone: U.key91(phone), role: { $in: ['user', 'assistant', 'event'] }, createdAt: { $gte: new Date(Date.now() - HISTORY_DAYS * DAY) } })
      .sort({ createdAt: -1 }).limit(HISTORY).lean();
    for (const r of rows.reverse()) {
      if (r.role === 'event') {
        const t = String(r.content || '');
        msgs.push({ role: 'system', content: '[' + U.istStamp(r.createdAt) + (t.startsWith('bot> ') ? ' the bot (menus / forms / buttons, not you) sent them: ' + t.slice(5) : ' they did: ' + t) + ']' });
      } else msgs.push({ role: r.role, content: String(r.content || '') });
    }
    msgs.push({ role: 'system', content: ADDRESS });
    if (extra) msgs.push({ role: 'system', content: extra });
    return msgs;
  }

  // ── tools ────────────────────────────────────────────────────────────────
  function fn(name, description, props, required) {
    return { type: 'function', function: { name, description, parameters: { type: 'object', properties: props || {}, required: required || [], additionalProperties: false } } };
  }
  const KINDS = { rent: ['owner', 'tenant'], pp: ['seller', 'buyer'], job: ['employer', 'seeker'] };
  function toolsFor(brand) {
    const k = KINDS[brand];
    const kind = { type: 'string', enum: k, description: k[0] + ' or ' + k[1] };
    const t = [
      fn('send_form', 'Send the registration FORM (opens inside WhatsApp) for a new ' + k[0] + ' or ' + k[1] + '. Not when they already have one - use send_missing_details then.', { kind }, ['kind']),
      fn('send_missing_details', 'Send the form that fills ONLY the details still missing on their saved ' + (brand === 'job' ? 'job / profile' : 'listing / request') + ' (lead facts -> missing_details). The bot says it if nothing is missing.', { kind }, ['kind']),
      fn('show_matches', brand === 'job' ? 'Send the jobs that match their job seeker profile, or the candidates for their live job.'
        : brand === 'pp' ? 'Send the live properties that match their buy request, with links.' : 'Send the live homes that match their rental request, with links.', {}, []),
      fn('send_app_link', 'Send a button that opens the ' + NAMES[brand] + ' app (Google Play) or the website.', { which: { type: 'string', enum: ['app', 'website'] } }, ['which']),
      fn('ask_with_options', 'Send your question with 1-3 tap buttons (e.g. after listings: "Edhu pidichiruku?" with "1st one", "Vera options", "Budget maathu"). ' +
        'Their tap comes back to you as their answer. After using it write NOTHING more this turn (empty reply).',
        { question: { type: 'string', description: 'The whole message: a short warm line plus the question, in their language.' },
          options: { type: 'array', items: { type: 'string' }, description: '1 to 3 short answers, max 20 characters each.' } }, ['question', 'options']),
      fn('record_outcome', 'Write down where this lead stands (updates the lead card for the team).',
        { outcome: { type: 'string', enum: ['interested', 'will_pay', 'price_high', 'payment_problem', 'family_decision', 'not_interested', 'other'] },
          follow_date: { type: 'string', description: 'YYYY-MM-DD if they gave a day, else empty.' },
          note: { type: 'string', description: 'One line: what they said and want.' } }, ['outcome', 'follow_date', 'note']),
      fn('schedule_followup', 'Message them again later about something specific (inside the 24-hour WhatsApp window only).',
        { hours: { type: 'integer', description: '2 to 22 hours from now.' }, note: { type: 'string', description: 'What to follow up about.' } }, ['hours', 'note']),
    ];
    if (brand === 'rent') {
      t.push(fn('get_plans', 'The plans on sale now: names, prices, what they give. kind owner = to make a listing live; tenant = assistance plans; points = points packs for owner contacts.',
        { kind: { type: 'string', enum: ['owner', 'tenant', 'points'] } }, ['kind']));
      t.push(fn('send_plans', 'Send the plan cards (each with its own Pay now link, PayU: UPI / card / net banking) for their latest listing or request. Says it if the listing is already live.', {}, []));
      t.push(fn('send_points', 'Send their points balance and the points packs (each with its own Pay now link). Points unlock owner contact numbers in the app.', {}, []));
      t.push(fn('send_photo_link', 'Send the button to upload photos of their property (up to 15).', {}, []));
    } else if (brand === 'pp') {
      t.push(fn('send_plans', 'Send the plan cards (each with its own Pay now link, PayU) for their latest listing or buy request. Says it if the listing is already live.', {}, []));
      t.push(fn('send_photo_link', 'Send the button to upload photos of their property (up to 15).', {}, []));
    } else {
      t.push(fn('post_job', 'Post their saved job now with their points: the bot posts it, or says what is missing / how many points are short.', {}, []));
      t.push(fn('send_points', 'Send their points balance and the points packs (each with its own Pay now link). Points post jobs.', {}, []));
    }
    return t;
  }

  /** What the bot sent while one tool ran — the AI sees exactly what the customer got. */
  async function capture(bot, work) {
    bot._cap = [];
    let cap;
    try { await work(); } finally { cap = bot._cap || []; bot._cap = null; }
    const sent = cap.filter((c) => c.ok && c.text).map((c) => c.text.slice(0, 700));
    return sent.length ? { ok: true, sent } : { ok: false, why: 'nothing was sent (see the record)', failed: cap.map((c) => c.text.slice(0, 200)) };
  }
  async function newKey(phone, what) {
    const key = 'ai:' + U.key91(phone) + ':' + Date.now() + ':' + crypto.randomBytes(3).toString('hex');
    try { await SgSendLog.create({ phone: U.key91(phone), kind: 'register', eventKey: key, status: 'sending', detail: 'ai ' + what }); } catch (_) {}
    return key;
  }
  async function getPlans(kind) {
    if (kind === 'points') {
      const { PointsPlan } = require('../../Points/PointsModel');
      const rows = await PointsPlan.find({ status: 'active' }).sort({ sortOrder: 1, price: 1 }).lean();
      return rows.filter((p) => Number(p.price) > 0).map((p) => ({ name: p.name, price: rupees(p.price), points: p.points, days: p.durationDays || null }));
    }
    if (kind === 'tenant') {
      const BuyerPlan = require('../../BuyerPlan/BuyerModel');
      const rows = await BuyerPlan.find({ status: 'active' }).lean();
      return rows.map((p) => ({ name: p.planName, price: rupees(String(p.planAmount || '').replace(/[^\d.]/g, '')), days: p.planValidity, assistance: p.numberOfAssistants }));
    }
    const PricingPlans = require('../../plans/PricingPlanModel');
    const rows = await PricingPlans.find({ status: 'active' }).lean();
    return rows.filter((p) => Number(p.price) > 0).sort((a, b) => a.price - b.price).map((p) => ({ name: p.name, price: rupees(p.price), days: p.durationDays, properties: p.numOfCars || 1 }));
  }

  async function runTool(bot, s, phone, brand, name, args) {
    try {
      // the send-log claim only for a tool that sends something
      const SENDS = ['ask_with_options', 'send_app_link', 'send_form', 'send_missing_details', 'show_matches', 'send_plans', 'send_points', 'send_photo_link', 'post_job'];
      const key = SENDS.includes(name) ? await newKey(phone, name) : '';
      const kinds = KINDS[brand];
      const kind = kinds.includes(String(args.kind)) ? String(args.kind) : kinds[0];
      switch (name) {
        case 'ask_with_options': {
          const opts = (Array.isArray(args.options) ? args.options : []).map((o) => String(o).trim().slice(0, 20)).filter(Boolean).slice(0, 3);
          const q = String(args.question || '').trim();
          if (!q || !opts.length) return { ok: false, why: 'a question and 1-3 options are needed' };
          const ok = await bot.sendRaw(s, phone, buttonsPayload(phone, clean(q), opts.map((o, i) => ({ id: 'ai_opt_' + i, title: o }))), key);
          if (ok) { const c = await openCard(phone); await setCard(c, { lastOptions: opts }); }
          return ok ? { ok: true, sent: 'question with buttons' } : { ok: false, why: 'could not send' };
        }
        case 'record_outcome': {
          const o = String(args.outcome || 'other').replace(/[^a-z_]/g, '');
          const d = /^\d{4}-\d{2}-\d{2}$/.test(String(args.follow_date || '')) ? String(args.follow_date) : '';
          const note = String(args.note || '').trim().slice(0, 180);
          const card = await openCard(phone);
          if (card) {
            const set = { summary: (String(card.summary || '') + '\n' + U.istToday() + ': ' + o + (note ? ' - ' + note : '')).trim().slice(-4000) };
            if (['price_high', 'payment_problem', 'family_decision'].includes(o)) set.objection = o;
            if (o === 'interested') set.stage = 'interested';
            if (o === 'will_pay') { set.stage = 'will_pay'; if (d) set.nextFollowAt = await slot(phone, new Date(d + 'T00:00:00+05:30'), 0); }
            if (o === 'not_interested') { set.stage = 'lost'; set.outcome = 'not_interested'; set.closedAt = new Date(); set.nextFollowAt = null; }
            await setCard(card, set);
            // ready to pay -> the staff now; the others when the chat goes quiet (assignTick)
            if (o === 'will_pay') assignLead(bot, s, await openCard(phone), 'pay').catch((e) => bot.say('  ! AI assign: ' + e.message));
          }
          return { ok: true, recorded: o };
        }
        case 'schedule_followup': {
          const cfg = await settings();
          if (!cfg.followups) return { ok: false, why: 'follow-ups are switched off' };
          const h = Math.max(2, Math.min(22, parseInt(args.hours, 10) || 20));
          await SgAiFollowup.create({ phone: U.key91(phone), brand, dueAt: new Date(Date.now() + h * 3600000), note: String(args.note || '').slice(0, 300), status: 'due' });
          const card = await openCard(phone);
          await setCard(card, { nextFollowAt: new Date(Date.now() + (h + 20) * 3600000) });
          return { ok: true, in_hours: h };
        }
        case 'get_plans':
          return { plans: await getPlans(['owner', 'tenant', 'points'].includes(args.kind) ? args.kind : 'owner') };
        case 'send_app_link': {
          const which = args.which === 'website' ? 'web' : 'app';
          return capture(bot, () => brand === 'pp' ? pp.tap(bot, s, phone, which, key)
            : brand === 'job' ? job.tap(bot, s, phone, which, key)
              : bot.sendRaw(s, phone, rentAppCard(phone, which), key));
        }
        case 'send_form':
          if (brand === 'pp') return capture(bot, () => pp.tap(bot, s, phone, kind, key));
          if (brand === 'job') return capture(bot, () => job.tap(bot, s, phone, kind, key));
          return capture(bot, () => bot.sendRaw(s, phone, flowPayload(phone, kind), key));
        case 'send_missing_details':
          if (brand === 'pp') return capture(bot, () => pp.tap(bot, s, phone, 'fill_' + kind, key));
          if (brand === 'job') return capture(bot, () => job.tap(bot, s, phone, 'fill_' + kind, key));
          return capture(bot, () => kind === 'owner' ? bot.sendFillOwner(s, phone, key) : bot.sendFillTenant(s, phone, key));
        case 'show_matches':
          if (brand === 'pp') return capture(bot, () => pp.tap(bot, s, phone, 'matched', key));
          if (brand === 'job') return capture(bot, () => job.tap(bot, s, phone, 'matched', key));
          return capture(bot, () => bot.sendMatched(s, phone, key));
        case 'send_plans': {
          if (brand === 'job') return { ok: false, why: 'Pondy Job sells points - use send_points' };
          const r = await capture(bot, () => brand === 'pp' ? pp.tap(bot, s, phone, 'paynow', key) : bot.sendPlans(s, phone, key));
          if (r.ok) await setCard(await openCard(phone), { stage: 'pay_sent' });
          return r;
        }
        case 'send_points': {
          if (brand === 'pp') return { ok: false, why: 'not on Pondy Property WhatsApp - points are bought in the Pondy Property app' };
          const r = await capture(bot, () => brand === 'job' ? job.tap(bot, s, phone, 'points', key) : bot.sendPoints(s, phone, key));
          if (r.ok) await setCard(await openCard(phone), { stage: 'pay_sent' });
          return r;
        }
        case 'send_photo_link':
          if (brand === 'job') return { ok: false, why: 'no photos on Pondy Job' };
          return capture(bot, () => brand === 'pp' ? pp.tap(bot, s, phone, 'photos', key) : bot.sendPhotoLink(s, phone, key));
        case 'post_job':
          if (brand !== 'job') return { ok: false, why: 'only on Pondy Job' };
          return capture(bot, () => job.tap(bot, s, phone, 'post', key));
      }
      return { ok: false, why: 'unknown tool' };
    } catch (e) {
      return { ok: false, why: 'error: ' + String(e.message || e).slice(0, 120) };
    }
  }

  // ── one AI turn ──────────────────────────────────────────────────────────
  function clean(t) {
    let s = String(t || '').replace(/\r/g, '').trim();
    const keep = STAFF10;   // the staff number is the one exception (owner, 18 Dec 2026)
    if (keep) s = s.replace(new RegExp('(?<!\\d)(?:\\+?91[\\s-]?)?' + keep.slice(0, 5) + '[\\s-]?' + keep.slice(5) + '(?!\\d)', 'g'), '\u0001STAFF\u0001');
    s = s.replace(/(?<!\d)(?:\+?91[\s-]?)?[6-9]\d{4}[\s-]?\d{5}(?!\d)/g, '');   // never a phone number
    if (keep) s = s.replace(/\u0001STAFF\u0001/g, keep);
    s = s.replace(/^#+\s*/gm, '').replace(/\*\*/g, '*');
    if (s.length > MAX_REPLY) s = s.slice(0, MAX_REPLY) + '…';
    return s.trim();
  }
  /** Never 'pa' / 'ma' (PM Release 76); without a known gender the word just goes. */
  function polite(t) {
    return String(t || '')
      .replace(/(^|[\s,.!?])(?:pa|Pa|PA|ma|Ma|MA|ப்பா|பா|ம்மா)(?=$|[\s,.!?:)]|\u{1F64F})/gu, '$1')
      .replace(/ +([,.!?])/g, '$1').replace(/ {2,}/g, ' ').trim();
  }

  async function post(cfg, body) {
    const r = await axios.post(process.env.AI_WA_API_URL || API_URL, body, {
      headers: { Authorization: 'Bearer ' + apiKey(), 'Content-Type': 'application/json' }, timeout: TIMEOUT_MS, validateStatus: () => true,
    });
    if (r.status < 200 || r.status >= 300) {
      const m = r.data && r.data.error && r.data.error.message ? r.data.error.message : JSON.stringify(r.data || '').slice(0, 200);
      throw new Error('HTTP ' + r.status + ' ' + String(m).slice(0, 200));
    }
    return r.data;
  }
  async function call(cfg, msgs, tools) {
    const body = { model: cfg.model || 'gpt-5.4-mini', messages: msgs, max_completion_tokens: 2500 };
    if (tools && tools.length) { body.tools = tools; body.tool_choice = 'auto'; }
    if (String(cfg.reasoning || '').trim()) body.reasoning_effort = cfg.reasoning;
    let d;
    try { d = await post(cfg, body); }
    catch (e) {
      if (body.reasoning_effort && /reasoning/i.test(e.message)) { delete body.reasoning_effort; d = await post(cfg, body); }
      else throw e;
    }
    const m = d && d.choices && d.choices[0] && d.choices[0].message;
    if (!m) throw new Error('no message in the answer');
    const inT = (d.usage && d.usage.prompt_tokens) || 0, outT = (d.usage && d.usage.completion_tokens) || 0;
    return { message: m, in: inT, out: outT, cost: (inT * (Number(cfg.priceIn) || 0) + outT * (Number(cfg.priceOut) || 0)) / 1e6 };
  }

  async function run(bot, s, phone, brand, msgs, why) {
    const cfg = await settings();
    const tools = toolsFor(brand);
    const did = [];
    let asked = '';
    bot._aiTurn = true;
    try {
      for (let round = 0; round < MAX_ROUNDS; round++) {
        let r;
        try { r = await call(cfg, msgs, tools); }
        catch (e) { bot.say('  ! AI call failed: ' + e.message); await save(phone, brand, 'error', e.message, { model: cfg.model }); return null; }
        const m = r.message;
        if (Array.isArray(m.tool_calls) && m.tool_calls.length) {
          await save(phone, brand, 'tool', JSON.stringify(m.tool_calls), { model: cfg.model, inTokens: r.in, outTokens: r.out, costUsd: r.cost });
          msgs.push({ role: 'assistant', content: m.content || null, tool_calls: m.tool_calls });
          for (const tc of m.tool_calls) {
            const name = (tc.function && tc.function.name) || '';
            let args = {};
            try { args = JSON.parse((tc.function && tc.function.arguments) || '{}') || {}; } catch (_) {}
            const res = await runTool(bot, s, phone, brand, name, args);
            did.push(name);
            if (name === 'ask_with_options' && res.ok) asked = String(args.question || '').trim() + ' [buttons: ' + (args.options || []).join(' | ') + ']';
            msgs.push({ role: 'tool', tool_call_id: tc.id, content: JSON.stringify(res) });
          }
          continue;
        }
        const text = polite(clean(m.content || ''));
        if (!text && did.includes('ask_with_options')) {
          await save(phone, brand, 'assistant', asked || '[asked with buttons]', { model: cfg.model, inTokens: r.in, outTokens: r.out, costUsd: r.cost });
          bot.say('  AI ' + why + ' ' + phone + ' [' + did.join(', ') + '] $' + r.cost.toFixed(4));
          return did.join(',');
        }
        if (!text) {
          await save(phone, brand, 'error', 'empty answer', { model: cfg.model, inTokens: r.in, outTokens: r.out, costUsd: r.cost });
          return did.length ? did.join(',') : null;   // tools already went out: that was the answer
        }
        const key = await newKey(phone, 'text');
        const ok = await bot.sendRaw(s, phone, { messaging_product: 'whatsapp', to: U.key91(phone), type: 'text', text: { body: text } }, key);
        await save(phone, brand, ok ? 'assistant' : 'error', ok ? text : 'not sent: ' + text, { model: cfg.model, inTokens: r.in, outTokens: r.out, costUsd: r.cost });
        bot.say('  AI ' + why + ' ' + phone + (did.length ? ' [' + did.join(', ') + ']' : '') + ' $' + r.cost.toFixed(4) + (ok ? '' : ' (send failed)'));
        return ok ? (did.length ? did.join(',') + ' + ' : '') + 'answer' : null;
      }
      bot.say('  ! AI: too many tool rounds');
      return did.length ? did.join(',') : null;
    } finally {
      bot._aiTurn = false;
    }
  }

  // ── typed messages ───────────────────────────────────────────────────────
  /** Registered through WhatsApp (a form submitted to the bot) in the last 30 days. */
  async function registeredOnWa(phone) {
    return !!(await SgSendLog.exists({ phone: U.key91(phone), kind: 'register', eventKey: /^reg:sub:/, createdAt: { $gte: new Date(Date.now() - 30 * DAY) } }));
  }
  async function saidStop(phone, since) {
    if (blocks && await blocks.isBlocked(U.key91(phone))) return true;
    const q = { phone: U.key91(phone), outcome: { $in: ['not_interested', 'stopped'] } };
    if (since) q.closedAt = { $gte: since };
    return !!(await SgAiLead.exists(q));
  }

  /**
   * A typed message (or a tap on one of the AI's own option buttons). TRUE when
   * the AI answered; FALSE = not the AI's lead / switched off / cap / an error —
   * the bot then answers as it always did.
   */
  async function reply(bot, s, phone, brandIn, text, wamid, msgs) {
    const cfg = await settings();
    if (!ready(cfg)) return false;
    const p = U.key91(phone);
    const brand = await aiBrand(p, brandIn, cfg);
    const mode = modeOf(cfg, brand);
    if (mode === 'off') return false;
    let card = await openCard(p);
    if (card && card.brand !== brand) { await closeCard(card, 'lost', 'brand_switch'); card = null; }
    const pilot = inPilot(cfg, brand, p);
    if (!card && mode === 'leads' && !pilot) {
      // a WhatsApp registration that writes before the next pick is the AI's from its first typed word
      if (!(await registeredOnWa(p)) || await saidStop(p, new Date(Date.now() - 30 * DAY)) || await isPaid(p, brand, null)) return false;
      card = await makeCard(p, brand, 'wa_reg: replied ' + U.istToday(), { refId: brand === 'rent' ? await rentRef(p) : '' });
    }
    if (!card && !pilot) return false;
    if (!(await underCap(cfg))) { bot.say('  AI: daily cap reached - fixed reply'); return false; }
    if (!card) card = await makeCard(p, brand, 'pilot', { refId: brand === 'rent' ? await rentRef(p) : '' });
    await saveInbound(p, brand, msgs, text, wamid);
    const set = { stage: ['new', 'waiting', 'template', 'contacted'].includes(card.stage) ? 'talking' : card.stage, lastContactAt: new Date(), lastOptions: [] };
    if (!card.nextFollowAt) set.nextFollowAt = await slot(p, null, FOLLOW_DAYS[0]);
    await setCard(card, set);
    await chainStop(p);
    const out = await run(bot, s, p, brand, await conversation(p, brand, { ...card, ...set }, null), 'reply');
    if (out === null) return false;
    await chainNext(p, brand, 1);
    return true;
  }

  /** Was this tap one of the AI's own option buttons (ask_with_options)? */
  async function isOptionTap(phone, body) {
    try {
      const c = await openCard(phone);
      const opts = (c && c.lastOptions) || [];
      const b = String(body || '').trim().toLowerCase();
      return !!b && opts.some((o) => String(o).trim().toLowerCase() === b);
    } catch (_) { return false; }
  }

  // ── won / failed payments (from the bot and the PP / PJ event queues) ────
  async function isPaid(phone, brand, card) {
    try {
      if ((brand === 'rent' || brand === 'pp') && card && /^(app|intro)/.test(String(card.source || '')) &&
          await appUsers.paidSince(brand, phone, card.startedAt)) return true;
      if (brand === 'rent') {
        const since = card ? card.startedAt : new Date(Date.now() - 30 * DAY);
        if (await SgWaPay.exists({ phone: U.key91(phone), result: 'paid', updatedAt: { $gte: since } })) return true;
        if (card && card.refId && /^owner:/.test(card.refId)) {
          const AddModel = require('../../AddModel');
          const l = await AddModel.findOne({ rentId: Number(card.refId.slice(6)) }).select('status').lean();
          if (l && l.status === 'active') return true;
        }
      }
    } catch (_) {}
    return false;
  }
  async function paid(phone, brand, what) {
    try {
      const card = await openCard(phone);
      if (!card) return;
      await save(phone, card.brand, 'event', 'PAID: ' + String(what || '').slice(0, 200));
      await closeCard(card, 'won', 'paid');
    } catch (_) {}
  }
  /** A payment that did not go through: with the business on 'leads', the AI helps them finish it (20 minutes to retry on their own first). */
  async function payFailed(phone, brand, what) {
    try {
      const cfg = await settings();
      if (!ready(cfg) || modeOf(cfg, brand) !== 'leads') { await noteEvent(phone, 'payment did not go through: ' + what); return; }
      const card = await openCard(phone);
      if (card) { await save(phone, card.brand, 'event', 'payment did not go through: ' + what); return; }
      if (await saidStop(phone, new Date(Date.now() - 30 * DAY))) return;
      const c = await makeCard(phone, brand, ('pay_failed: ' + what).slice(0, 80));
      await setCard(c, { nextFollowAt: new Date(Date.now() + 20 * 60000) });
    } catch (_) {}
  }

  // ── no-reply chain (PM Release 77 / 78) ─────────────────────────────────
  async function chainStop(phone) {
    await SgAiFollowup.updateMany({ phone: U.key91(phone), status: 'due', note: /^\[chain/ }, { $set: { status: 'cancelled', doneAt: new Date() } });
  }
  const CHAIN = {
    1: '[chain1] They went quiet a few minutes after your last message. One gentle, short nudge on the SAME topic (did any of those suit them? shall I show different options?). Use ask_with_options.',
    2: '[chain2] Still no reply after an hour. A warm check-in: ask if one of the options suits them, or what to change. Use ask_with_options.',
    3: '[chain3] Next day, no reply yet. A friendly next-day message: new listings / jobs keep coming in every day - offer today\'s matches (show_matches) or ask what to change.',
    4: '[chain4] Three days without a reply. Ask kindly what happened - busy, travelling? - and say we are ready whenever they are. Use ask_with_options.',
    5: '[chain5] A week without a reply. A short warm message: ask if they are still looking, new options are waiting.',
  };
  async function chainNext(phone, brand, step) {
    const cfg = await settings();
    if (!cfg.followups || !CHAIN[step]) return;
    const last = await lastInbound(phone);
    const base = last ? +last : Date.now();
    let at;
    if (step === 1) at = Date.now() + 5 * 60000;
    else if (step === 2) at = Date.now() + 3600000;
    else if (step === 3) at = Math.max(Date.now() + 30 * 60000, base + 22 * 3600000);
    else at = Math.max(Date.now() + 3600000, base + (step === 4 ? 3 : 7) * DAY);
    if (step >= 3) {   // the template steps at a decent hour (9 AM - 8 PM IST)
      const h = new Date(at + 19800000).getUTCHours();
      if (h < 9) at += (9 - h) * 3600000; else if (h >= 20) at += (24 - h + 9) * 3600000;
    }
    await chainStop(phone);
    await SgAiFollowup.create({ phone: U.key91(phone), brand, dueAt: new Date(at), note: CHAIN[step], status: 'due' });
  }
  const CHAIN_STATUS = {
    3: 'New listings matching your request are available.',
    4: 'Your request is still open. New matching listings are available.',
    5: 'Your request is still open. Matching listings were updated this week.',
  };

  // ── templates (outside the 24-hour window) ──────────────────────────────
  async function templatesToday() {
    return SgAiChat.countDocuments({ role: 'assistant', content: /^\[template/, createdAt: { $gte: U.istDayStart() } });
  }
  /** The approved UTILITY template of the business ({rp|pp|pj}_ai_update: {{1}} account, {{2}} status, {{3}} date, button View details).
   *  {{2}} must stay a plain FACT - no offer, no "reply to see" - or Meta re-files the template as MARKETING (15 Dec 2026). */
  async function statusTemplate(bot, s, phone, brand, account, status, key) {
    const cfg = await settings();
    const tid = String(brandCfg(cfg, brand).statusTemplateId || '').trim();
    if (!tid) return false;
    const num = U.key91(phone);
    if (!/^91\d{10}$/.test(num) || (blocks && await blocks.isBlocked(num))) return false;
    if (!(await bot.claim(key, num, 'ai status template'))) return false;
    const r = await kit.sg.request('POST', '/send/campaign', {
      templateId: tid, apiCode: s.apiCode, campaignName: 'aiwa' + brand + U.istCompact().replace(/\D/g, ''),
      phoneNumbers: [num], bodyParams: [account || '-', status, U.istStamp()],
    }, 60, s);
    const d = (r.data && typeof r.data === 'object') ? r.data : null;
    const ok = kit.sg.ok(r) && !(d && (d.error || d.errors || d.success === false));
    await bot.mark(key, ok ? 'sent' : 'failed', '[ai template ' + brand + '] HTTP ' + r.code + ' ' + String(r.body || r.error || '').replace(/\s+/g, ' ').slice(0, 300));
    if (ok) await save(num, brand, 'assistant', '[template sent: ' + status + ']');
    return ok;
  }
  /** Outside the window: the status template with a TRUE status line - once a week per number. */
  async function waTemplate(bot, s, card) {
    const cfg = await settings();
    const last = await SgAiChat.findOne({ phone: card.phone, role: 'assistant', content: /^\[template/ }).sort({ createdAt: -1 }).select('createdAt').lean();
    if (last && +last.createdAt > Date.now() - WA_TEMPLATE_DAYS * DAY) return false;
    if ((await templatesToday()) >= (Number(cfg.templatesPerDay) || 0)) return false;
    const f = await factsFor(card.phone, card.brand);
    let account = NAMES[card.brand], status = 'Your account details were updated.';
    if (card.brand === 'rent') {
      if (f.owner_listing && f.owner_listing.id) {
        account = 'Property ID ' + f.owner_listing.id;
        status = f.owner_listing.live ? (f.owner_listing.photos ? 'Your property listing is live.' : 'Your property listing is live without photos.')
          : f.owner_listing.missing_details.length ? 'Your property listing is missing some details.'
            : 'Your property listing is complete but not live yet.';
      } else if (f.tenant_request && f.tenant_request.id) {
        account = 'Request ID ' + f.tenant_request.id;
        status = 'New homes matching your rental request are available.';
      }
    } else if (card.brand === 'pp') {
      if (f.seller_listing && f.seller_listing.id) {
        account = 'Property ID ' + f.seller_listing.id;
        status = f.seller_listing.live ? 'Your property listing is live.'
          : 'Your property listing is not live yet.';
      } else if (f.buyer_request && f.buyer_request.id) {
        account = 'Request ID ' + f.buyer_request.id;
        status = 'New properties matching your request are available.';
      }
    } else if (card.brand === 'job') {
      if (f.employer_job && f.employer_job.id) {
        account = 'Job ID ' + f.employer_job.id;
        status = f.employer_job.live ? 'Your job post is live.' : 'Your job post is saved as a draft.';
      } else if (f.seeker_profile && f.seeker_profile.id) {
        account = 'Profile ID ' + f.seeker_profile.id;
        status = 'New jobs matching your profile are available.';
      }
    }
    // an app user with no listing / request: the status template would say nothing true - wait for them instead
    if (/^(app|intro)/.test(String(card.source || '')) && account === NAMES[card.brand]) return false;
    return statusTemplate(bot, s, card.phone, card.brand, account, status, 'ai:tpl:' + card.phone + ':' + U.istToday());
  }

  // ── the AI's day (every minute, from the bot's run) ─────────────────────
  let lastTick = 0, lastPick = 0, ticking = false;
  async function tick(bot, s) {
    if (ticking || Date.now() - lastTick < TICK_EVERY_SEC * 1000) return 0;
    lastTick = Date.now();
    ticking = true;
    try {
      const cfg = await settings(true);
      if (!ready(cfg) || BRANDS.every((b) => modeOf(cfg, b) === 'off')) return 0;
      let n = 0;
      try { n += await dueFollowups(bot, s, cfg); } catch (e) { bot.say('  ! AI follow-ups: ' + e.message); }
      try { n += await cards(bot, s, cfg); } catch (e) { bot.say('  ! AI cards: ' + e.message); }
      try { n += await assignTick(bot, s, cfg); } catch (e) { bot.say('  ! AI assign: ' + e.message); }
      try { n += await reportTick(bot, s, cfg); } catch (e) { bot.say('  ! AI staff report: ' + e.message); }
      return n;
    } finally { ticking = false; }
  }

  async function dueFollowups(bot, s, cfg) {
    if (!cfg.followups) return 0;
    let n = 0;
    const rows = await SgAiFollowup.find({ status: 'due', dueAt: { $lte: new Date() } }).sort({ dueAt: 1 }).limit(FOLLOWUPS_PER_TICK).lean();
    for (const f of rows) {
      const close = (st) => SgAiFollowup.updateOne({ _id: f._id }, { $set: { status: st, doneAt: new Date() } });
      const card = await openCard(f.phone);
      if (!card || modeOf(cfg, card.brand) === 'off') { await close('skipped'); continue; }
      const last = await lastInbound(f.phone);
      const cm = /^\[chain(\d)\]/.exec(String(f.note || ''));
      const step = cm ? Number(cm[1]) : 0;
      if (step && last && +last > +f.createdAt) { await close('replied'); continue; }
      const out = !last || +last < Date.now() - 23 * 3600000;
      if (step && out && /^(app|intro)/.test(String(card.source || ''))) { await close('window'); continue; }   // app users: no generic status line
      if (step && out) {   // a no-reply step outside the window: the approved status template
        const ok = CHAIN_STATUS[step] ? await statusTemplate(bot, s, f.phone, card.brand, NAMES[card.brand], CHAIN_STATUS[step], 'ai:chain:' + f._id) : false;
        await close(ok ? 'sent' : 'failed');
        if (ok) { n++; await chainNext(f.phone, card.brand, step + 1); }
        continue;
      }
      if (out) { await close('window'); continue; }
      if (await saidStop(f.phone, f.createdAt)) { await close('stopped'); continue; }
      if (!(await underCap(cfg))) break;
      const res = await run(bot, s, f.phone, card.brand, await conversation(f.phone, card.brand, card,
        'Now send ONE short follow-up message (they did not write just now). It is about: ' + f.note +
        '. Warm and brief, refer to what they wanted; you may use the tools. Do not repeat earlier messages word for word.'), 'follow-up');
      await close(res === null ? 'failed' : 'sent');
      if (res !== null) { n++; if (step) await chainNext(f.phone, card.brand, step + 1); }
    }
    return n;
  }

  async function cards(bot, s, cfg) {
    let n = 0;
    const now = new Date();
    // WON / LOST
    for (const l of await SgAiLead.find({ closedAt: null }).limit(500).lean()) {
      if (modeOf(cfg, l.brand) === 'off') continue;
      if (await isPaid(l.phone, l.brand, l)) { await closeCard(l, 'won', 'paid'); bot.say('  AI: ' + l.phone + ' PAID - lead won'); continue; }
      if (blocks && await blocks.isBlocked(l.phone)) { await closeCard(l, 'lost', 'stopped'); continue; }
      const b = await brandRow(l.phone);
      if (b && b !== l.brand) { await closeCard(l, 'lost', 'brand_switch'); continue; }
      if (l.stage === 'template') {   // written to by template: talking once they answer
        if (await inWindow(l.phone)) await setCard(l, { stage: 'new', nextFollowAt: now });
        else if (!l.nextFollowAt) await setCard(l, { stage: 'waiting', nextFollowAt: await slot(l.phone, null, 2) });
      }
    }
    // PICK (every PICK_EVERY_MIN minutes) + the window nudge
    if (Date.now() - lastPick > PICK_EVERY_MIN * 60000) {
      lastPick = Date.now();
      try { n += await pickWhatsapp(bot, s, cfg); } catch (e) { bot.say('  ! AI pick: ' + e.message); }
      try { n += await pickPayFailed(cfg); } catch (e) { bot.say('  ! AI pay failed: ' + e.message); }
      try { n += await windowNudge(bot, s, cfg); } catch (e) { bot.say('  ! AI nudge: ' + e.message); }
      try { n += await pickApp(bot, s, cfg); } catch (e) { bot.say('  ! AI app users: ' + e.message); }
    }
    try { n += await pickAssist(bot, s, cfg); } catch (e) { bot.say('  ! AI assist: ' + e.message); }
    // FOLLOW UP the due cards
    const due = await SgAiLead.find({ closedAt: null, nextFollowAt: { $ne: null, $lte: new Date() } }).sort({ nextFollowAt: 1 }).limit(FOLLOWUPS_PER_TICK).lean();
    for (const l of due) {
      if (modeOf(cfg, l.brand) === 'off') continue;
      if (!(await underCap(cfg))) break;
      const next = followDay(l.followN + 1, l.source);
      const nextAt = next === null ? null : await slot(l.phone, l.startedAt, next);
      if (!(await inWindow(l.phone))) {
        // an app user not seen for 48 h is left alone (owner, 18 Dec 2026); if they write, the AI answers
        if (/^(app|intro)/.test(String(l.source || '')) && !(await activeSince(l))) { await setCard(l, { stage: 'waiting', nextFollowAt: null }); continue; }
        // outside the window: the status template at most once a week; otherwise wait for them to write
        const sent = await waTemplate(bot, s, l);
        if (next === null && !sent) await closeCard(l, 'lost', 'no_reply');
        else await setCard(l, { stage: sent ? 'template' : 'waiting', followN: l.followN + 1, nextFollowAt: nextAt });
        if (sent) n++;
        continue;
      }
      const first = l.followN === 0 && !l.lastContactAt;
      const res = await run(bot, s, l.phone, l.brand, await conversation(l.phone, l.brand, l, first ? opener(l)
        : 'Regular follow-up ' + (l.followN + 1) + ' (they have not written just now). Pick up the conversation where it stopped, like a person who remembers them: ' +
          'something genuinely useful for THEM now - a fresh match that fits what they told you, an answer to what worried them, or ONE missing detail. ' +
          'Not a form unless they asked for one. Never repeat an earlier message. Short.'), first ? 'opener' : 'follow-up');
      await setCard(l, { followN: l.followN + 1, nextFollowAt: nextAt, stage: l.stage === 'new' ? 'contacted' : l.stage, ...(res !== null ? { lastContactAt: new Date() } : {}) });
      if (res !== null) { n++; await chainNext(l.phone, l.brand, 1); }
    }
    return n;
  }

  /** Everyone who submitted a form to the bot in the last 7 days and has no card yet (newest first). */
  async function pickWhatsapp(bot, s, cfg) {
    if (!BRANDS.some((b) => modeOf(cfg, b) === 'leads')) return 0;
    const subs = await SgSendLog.aggregate([
      { $match: { kind: 'register', eventKey: /^reg:sub:/, createdAt: { $gte: new Date(Date.now() - 7 * DAY) } } },
      { $group: { _id: '$phone', at: { $max: '$createdAt' } } }, { $sort: { at: -1 } }, { $limit: 300 },
    ]);
    const room = {};
    for (const b of BRANDS) {
      const today = await SgAiLead.countDocuments({ brand: b, startedAt: { $gte: U.istDayStart() }, source: /^(wa_reg|pay_failed)/ });
      room[b] = (Number(cfg.leadsPerDay) || 0) - today;
    }
    let n = 0;
    for (const r of subs) {
      if (n >= WA_PER_PASS) break;
      const phone = U.key91(r._id);
      if (!/^91[6-9]\d{9}$/.test(phone)) continue;
      // the bot has just sent its own thank-you + Pay now: the AI's first word waits 30 minutes (PM 57c)
      if (Date.now() - +r.at < 30 * 60000) continue;
      const brand = (await brandRow(phone)) || 'rent';
      if (modeOf(cfg, brand) !== 'leads' || room[brand] <= 0) continue;
      if (await openCard(phone)) continue;
      if (await SgAiLead.exists({ phone, startedAt: { $gte: new Date(Date.now() - 14 * DAY) } })) continue;
      if (await saidStop(phone, null)) continue;
      if (await isPaid(phone, brand, null)) continue;
      const refId = brand === 'rent' ? await rentRef(phone) : '';
      const card = await makeCard(phone, brand, 'wa_reg: registered ' + U.istToday(r.at), { refId });
      if (await inWindow(phone)) await setCard(card, { nextFollowAt: new Date() });
      else if (await waTemplate(bot, s, card)) await setCard(card, { stage: 'template', nextFollowAt: null });
      else await setCard(card, { stage: 'waiting', nextFollowAt: await slot(phone, null, 1) });
      room[brand]--; n++;
      bot.say('  AI: took on ' + NAMES[brand] + ' WhatsApp lead ' + phone);
    }
    return n;
  }
  async function rentRef(phone) {
    const reg = await SgRegister.findOne({ phone: U.key91(phone) }).sort({ createdAt: -1 }).lean();
    if (!reg) return '';
    if (reg.intent === 'owner' && reg.rentId) return 'owner:' + reg.rentId;
    if (reg.raId) return 'tenant:' + reg.raId;
    return '';
  }
  /** Rent Pondy pay links opened and not finished (20 min to 48 h ago), or failed - nothing paid since. */
  async function pickPayFailed(cfg) {
    if (modeOf(cfg, 'rent') !== 'leads') return 0;
    const rows = await SgWaPay.find({ txnid: { $ne: '' }, openedAt: { $gte: new Date(Date.now() - 48 * 3600000), $lte: new Date(Date.now() - 20 * 60000) }, result: { $in: ['', 'pay failed'] } })
      .sort({ openedAt: -1 }).limit(40).lean();
    let n = 0;
    const seen = new Set();
    for (const p of rows) {
      if (seen.has(p.phone)) continue;
      seen.add(p.phone);
      if ((await brandRow(p.phone) || 'rent') !== 'rent') continue;
      if (await SgWaPay.exists({ phone: p.phone, result: 'paid', updatedAt: { $gte: p.openedAt } })) continue;
      if (await openCard(p.phone) || await SgAiLead.exists({ phone: p.phone, startedAt: { $gte: new Date(Date.now() - 14 * DAY) } })) continue;
      if (await saidStop(p.phone, null)) continue;
      const c = await makeCard(p.phone, 'rent', 'pay_failed: ' + p.planName + ' ' + rupees(p.amount) + ' ' + (p.result || 'not finished'));
      await setCard(c, { nextFollowAt: new Date() });
      n++;
    }
    return n;
  }

  /** 14-19 h after their last message, while our last word is still unanswered: one useful line (8 AM - 9 PM IST). */
  async function windowNudge(bot, s, cfg) {
    const h = istHour();
    if (h < 8 || h >= 21) return 0;
    let n = 0;
    for (const l of await SgAiLead.find({ closedAt: null, source: /^(wa_reg|pay_failed|assist|app|intro)/ }).limit(300).lean()) {
      if (n >= FOLLOWUPS_PER_TICK || !(await underCap(cfg))) break;
      if (modeOf(cfg, l.brand) === 'off') continue;
      if (l.nextFollowAt && +l.nextFollowAt <= Date.now() + 3600000) continue;
      const last = await lastInbound(l.phone);
      if (!last || +last > Date.now() - 14 * 3600000 || +last < Date.now() - 19 * 3600000) continue;
      const ours = await SgAiChat.countDocuments({ phone: l.phone, role: 'assistant', content: { $not: /^\[template/ }, createdAt: { $gt: last } });
      if (ours < 1 || ours >= 2) continue;
      if (await SgAiFollowup.exists({ phone: l.phone, status: 'due' })) continue;
      const res = await run(bot, s, l.phone, l.brand, await conversation(l.phone, l.brand, l,
        'They went quiet after your last message, and WhatsApp lets us write freely only a few more hours. Send ONE short, warm message that is worth answering - ' +
        'build on exactly where the talk stopped: make it easy to reply, e.g. a simple choice. Not "are you there?", no form, no payment link, never repeat an earlier message.'), 'window');
      if (res !== null) n++;
    }
    return n;
  }

  // ── app / website users (mode 'app', owner 18 Dec 2026) ─────────────────
  const SHORT = { rent: 'RP', pp: 'PP', job: 'PJ' };
  const oneLine = (v) => String(v === undefined || v === null ? '' : v).replace(/[\r\n\t]+/g, ' ').replace(/ {2,}/g, ' ').trim().slice(0, 200) || '-';
  function sentOk(r) {
    const d = (r.data && typeof r.data === 'object') ? r.data : null;
    return kit.sg.ok(r) && !(d && (d.error || d.errors || d.success === false));
  }
  // a template that is still PENDING at Meta is not tried (checked at most every 10 minutes)
  const tplState = { at: 0, ok: new Set() };
  async function approved(tid) {
    if (!tid) return false;
    if (Date.now() - tplState.at > 600000) {
      try {
        const r = await require('../templates').fetchTemplates(true);
        if (r && r.ok) { tplState.ok = new Set(r.templates.filter((t) => /^APPROVED/i.test(t.status)).map((t) => String(t.id))); tplState.at = Date.now(); }
      } catch (_) {}
    }
    return tplState.ok.has(String(tid));
  }
  /** First word to an app user outside the window: {rp|pp}_app_help ({{1}} first name). 'sent' | 'stop'. */
  async function appTemplate(bot, s, brand, phone, name) {
    const cfg = await settings();
    const tid = String(brandCfg(cfg, brand).appTemplateId || '').trim();
    if (!tid || !(await approved(tid))) return 'stop';
    const num = U.key91(phone);
    if (!/^91[6-9]\d{9}$/.test(num) || (blocks && await blocks.isBlocked(num))) return 'skip';
    const key = 'ai:app:' + num + ':' + Date.now();
    if (!(await bot.claim(key, num, 'ai app template ' + brand))) return 'skip';
    const r = await kit.sg.request('POST', '/send/campaign', {
      templateId: tid, apiCode: s.apiCode, campaignName: 'aiapp' + brand + U.istCompact().replace(/\D/g, ''),
      phoneNumbers: [num], bodyParams: [oneLine(name || 'there')],
    }, 60, s);
    const ok = sentOk(r);
    await bot.mark(key, ok ? 'sent' : 'failed', '[ai app template ' + brand + '] HTTP ' + r.code + ' ' + String(r.body || r.error || '').replace(/\s+/g, ' ').slice(0, 300));
    if (!ok) { bot.say('  AI app template ' + brand + ' FAILED: HTTP ' + r.code + ' ' + String(r.body || r.error || '').slice(0, 160)); return 'stop'; }
    await save(num, brand, 'assistant', '[template sent: ' + NAMES[brand] + ' app help, staff ' + STAFF10 + ']');
    return 'sent';
  }

  /** New sign-ups, recent visitors and the most active app users - appPerDay a day, spread 9 AM - 8 PM. */
  async function pickApp(bot, s, cfg) {
    const h = istHour();
    if (h < 9 || h >= 20) return 0;
    let n = 0;
    for (const brand of ['rent', 'pp']) {
      if (modeOf(cfg, brand) !== 'app') continue;
      const bc = brandCfg(cfg, brand);
      if (!(await approved(String(bc.appTemplateId || '').trim()))) continue;   // not set / still pending at Meta
      const perDay = Math.max(0, Number(bc.appPerDay) || 0);
      const today = await SgAiLead.countDocuments({ brand, source: /^app/, startedAt: { $gte: U.istDayStart() } });
      let room = Math.min(Math.min(perDay, Math.ceil(perDay * (h - 8) / 11)) - today, 3);
      if (room <= 0) continue;
      if ((await templatesToday()) >= (Number(cfg.templatesPerDay) || 0)) break;
      for (const c of await appUsers.candidates(brand)) {
        if (room <= 0) break;
        const phone = c.phone91;
        if (isTeam(c.phone)) continue;
        if (blocks && await blocks.isBlocked(phone)) continue;
        if (await openCard(phone)) continue;
        if (await SgAiLead.exists({ phone, startedAt: { $gte: new Date(Date.now() - 30 * DAY) } })) continue;
        if (await saidStop(phone, null)) continue;
        const other = await brandRow(phone);
        if (other && other !== brand) continue;
        const name = await appUsers.nameOf(brand, phone);
        const card = await makeCard(phone, brand, 'app: ' + c.why, { name, summary: U.istToday() + ': picked - ' + c.why });
        if (await inWindow(phone)) {
          await setBrandSafe(phone, brand);
          await setCard(card, { nextFollowAt: new Date() });
        } else {
          const r = await appTemplate(bot, s, brand, phone, name);
          if (r !== 'sent') { await SgAiLead.deleteOne({ _id: card._id }); if (r === 'stop') break; continue; }
          await setBrandSafe(phone, brand);
          await setCard(card, { stage: 'template', nextFollowAt: null });
        }
        room--; n++;
        bot.say('  AI: started with ' + NAMES[brand] + ' app user ' + phone + ' (' + c.why + ')');
      }
    }
    return n;
  }

  // ── the staff: ready-to-pay alert + lead report ─────────────────────────
  /** Free text inside the staff's 24-hour window, else the template (when one is given). */
  async function staffSend(bot, s, text, tplId, tplParams, key, to = STAFF10) {
    if (!to) return false;
    const staff = '91' + to;
    if (await inWindow(staff)) {
      if (!(await bot.claim(key, staff, 'staff message'))) return false;
      return bot.sendRaw(s, staff, { messaging_product: 'whatsapp', to: staff, type: 'text', text: { body: String(text).slice(0, 4000) } }, key);
    }
    if (!tplId || !(await approved(tplId))) return false;
    if (!(await bot.claim(key, staff, 'staff template'))) return false;
    const r = await kit.sg.request('POST', '/send/campaign', {
      templateId: tplId, apiCode: s.apiCode, campaignName: 'aistaff' + U.istCompact().replace(/\D/g, ''),
      phoneNumbers: [staff], bodyParams: tplParams.map(oneLine),
    }, 60, s);
    const ok = sentOk(r);
    await bot.mark(key, ok ? 'sent' : 'failed', '[staff template] HTTP ' + r.code + ' ' + String(r.body || r.error || '').replace(/\s+/g, ' ').slice(0, 300));
    return ok;
  }
  // App activity of the last 48 h per business, read at most every 5 minutes.
  const actCache = {};
  async function recentApp(brand) {
    const c = actCache[brand];
    if (c && Date.now() - c.at < 300000) return c.map;
    const map = await appUsers.activity(brand, ACTIVE_H / 24);
    actCache[brand] = { at: Date.now(), map };
    return map;
  }
  /** When this lead was last active (WhatsApp or app), null when not in the last 48 h. */
  async function activeSince(l) {
    const a = (await recentApp(l.brand)).get(U.key10(l.phone));
    const w = await lastInbound(l.phone);
    const t = Math.max(w ? +w : 0, a && a.lastAt ? +a.lastAt : 0);
    return t > Date.now() - ACTIVE_H * 3600000 ? new Date(t) : null;
  }
  /**
   * May this lead become a customer? 'pay' = said they will pay, 'int' = interested / asked
   * for the plans / really talked with us, '' = not (yet). They must have answered us.
   */
  async function chance(l) {
    if (l.closedAt || ['lost', 'won'].includes(l.stage)) return '';
    const heard = await lastInbound(l.phone);
    if (!heard || +heard < +l.startedAt || +heard < Date.now() - ACTIVE_H * 3600000) return '';
    if (l.stage === 'will_pay') return 'pay';
    if (['interested', 'pay_sent'].includes(l.stage)) return 'int';
    if (l.stage !== 'talking') return '';
    const since = { phone: l.phone, createdAt: { $gte: l.startedAt } };
    if (await SgAiChat.exists({ ...since, role: 'event', content: /submitted the/ })) return 'int';
    return (await SgAiChat.countDocuments({ ...since, role: 'user' })) >= 2 ? 'int' : '';
  }
  /** Everything the staff need to call this person. */
  async function leadCard(l, level) {
    const p10 = U.key10(l.phone);
    const name = l.name || await appUsers.nameOf(l.brand, l.phone) || 'Customer';
    const want = (await appUsers.wants(l.brand, l.phone)) || 'Not given yet - please ask';
    const said = await SgAiChat.findOne({ phone: l.phone, role: 'user', createdAt: { $gte: l.startedAt } }).sort({ createdAt: -1 }).lean();
    const notes = String(l.summary || '').split('\n').filter((x) => x.trim() && !/: picked - /.test(x));
    const note = notes.length ? notes[notes.length - 1].replace(/^\d{4}-\d{2}-\d{2}:\s*[a-z_]+(\s+-\s+)?/, '').slice(0, 170).replace(/[.\s]+$/, '') : '';
    const label = level === 'pay' ? 'READY TO PAY' : l.stage === 'pay_sent' ? 'Asked for the plans' : 'Interested';
    const talk = [label, note, said ? 'last message: "' + String(said.content).replace(/\s+/g, ' ').slice(0, 90) + '"' : ''].filter(Boolean).join('. ');
    const act = (await recentApp(l.brand)).get(p10);
    const P = appUsers.plural;
    const at = await activeSince(l);
    const active = [at ? U.istStamp(at) : '-', act && act.opens ? P(act.opens, 'app open') : '', act && act.views ? P(act.views, 'property view') : ''].filter(Boolean).join(', ');
    return { p10, name, want, talk, active, label };
  }
  /** Give one lead to the staff, once (again only when an interested one becomes ready to pay). */
  async function assignLead(bot, s, l, level) {
    if (!l || !['rent', 'pp'].includes(l.brand) || !STAFF10 || isTeam(U.key10(l.phone))) return false;
    if (l.assignedAs === 'pay' || l.assignedAs === level) return false;
    const cfg = await settings();
    const c = await leadCard(l, level);
    const text = (level === 'pay' ? '🔥' : '🙂') + ' *New lead for you* - ' + NAMES[l.brand] + '\n\nCustomer: ' + c.name + '\nMobile: ' + c.p10 +
      '\nNeeds: ' + c.want + '\nConversation: ' + c.talk + '\nLast active: ' + c.active + '\n\nCall ' + c.p10 + ' or WhatsApp https://wa.me/91' + c.p10;
    let tid = String(cfg.assignTemplateId || '').trim();
    let params = [NAMES[l.brand], c.name, c.p10, c.want, c.talk, c.active];
    if (!(await approved(tid))) {   // not approved yet: only a ready-to-pay lead has another template that is true
      tid = level === 'pay' ? String(cfg.alertTemplateId || '').trim() : '';
      params = [NAMES[l.brand], c.name, c.p10, c.want + '. ' + c.talk];
    }
    // the hour in the key: a failed send is tried again an hour later, never twice at once
    const ok = await staffSend(bot, s, text, tid, params, 'ai:assign:' + l._id + ':' + level + ':' + Math.floor(Date.now() / 3600000));
    for (const p of COPY10) {   // the copies: once per lead and level, whatever happened to the staff's own
      try { await staffSend(bot, s, text, tid, params, 'ai:assign:' + l._id + ':' + level + ':copy:' + p, p); }
      catch (e) { bot.say('  ! AI lead copy: ' + e.message); }
    }
    if (ok) {
      await setCard(l, { assignedAt: new Date(), assignedTo: '91' + STAFF10, assignedAs: level });
      bot.say('  AI: lead ' + l.phone + ' (' + NAMES[l.brand] + ', ' + c.label + ') given to the staff');
    }
    return ok;
  }
  /** Leads to give now: answered us, active in 48 h, likely to convert, chat quiet for QUIET_MIN. */
  async function assignable() {
    const office = await appUsers.officeSet();
    const out = [];
    for (const l of await SgAiLead.find({ closedAt: null, brand: { $in: ['rent', 'pp'] }, assignedAs: { $ne: 'pay' } }).sort({ _id: 1 }).limit(500).lean()) {
      if (office.has(U.key10(l.phone)) || isTeam(U.key10(l.phone))) continue;
      const level = await chance(l);
      if (!level || l.assignedAs === level) continue;
      if (level !== 'pay') {
        const heard = await lastInbound(l.phone);
        if (heard && +heard > Date.now() - QUIET_MIN * 60000) continue;   // still talking
      }
      out.push({ l, level });
    }
    return out.sort((a, b) => (b.level === 'pay') - (a.level === 'pay'));
  }
  async function assignTick(bot, s, cfg) {
    const h = istHour();
    if (h < 8 || h >= 21) return 0;   // the night's leads go at 8 AM
    let n = 0;
    for (const { l, level } of await assignable()) {
      if (n >= 5) break;
      if (modeOf(cfg, l.brand) === 'off') continue;
      if (await assignLead(bot, s, l, level)) n++;
    }
    return n;
  }

  function lastNote(l) {
    const t = String(l.summary || '').trim().split('\n').pop() || '';
    return t.replace(/^\d{4}-\d{2}-\d{2}:\s*/, '').replace(/^picked - /, '').slice(0, 110);
  }
  async function staffSummary() {
    const brands = ['rent', 'pp'];
    const office = await appUsers.officeSet();
    const open = [];   // only people active in the last 48 h (owner, 18 Dec 2026)
    for (const l of await SgAiLead.find({ closedAt: null, brand: { $in: brands } }).sort({ updatedAt: -1 }).limit(300).lean()) {
      if (['will_pay', 'pay_sent', 'interested', 'talking'].includes(l.stage) && await activeSince(l)) open.push(l);
    }
    const ready = open.filter((l) => ['will_pay', 'pay_sent'].includes(l.stage));
    const talking = open.filter((l) => ['interested', 'talking'].includes(l.stage));
    const readySet = new Set(ready.map((l) => U.key10(l.phone)));
    const attempts = [];
    const active = [];
    for (const b of brands) {
      for (const [k, v] of await appUsers.payAttempts(b, ACTIVE_H / 24)) if (!readySet.has(k) && !office.has(k)) attempts.push({ brand: b, phone: k, ...v });
      for (const o of (await appUsers.activity(b, 1)).values()) if (!office.has(o.phone)) active.push({ brand: b, ...o, score: appUsers.score(o) });
    }
    active.sort((a, b) => b.score - a.score);
    const newChats = await SgAiLead.countDocuments({ brand: { $in: brands }, source: /^app/, startedAt: { $gte: U.istDayStart() } });
    const won = await SgAiLead.find({ brand: { $in: brands }, outcome: 'paid', closedAt: { $gte: U.istDayStart() } }).lean();
    return { ready, talking, attempts, active, newChats, won };
  }
  /** The report as WhatsApp text chunks (names and numbers). */
  async function staffText() {
    const sum = await staffSummary();
    const L = ['📋 *Lead report* ' + U.istStamp(), 'Rent Pondy + Pondy Property'];
    L.push('', '🔥 *Ready to pay* (' + (sum.ready.length + sum.attempts.length) + ')');
    sum.ready.slice(0, 25).forEach((l, i) => L.push((i + 1) + '. ' + (l.name || '-') + ' - ' + U.key10(l.phone) + ' - ' + SHORT[l.brand] + ' - ' + (lastNote(l) || l.stage) + (l.assignedAt ? ' (given to you)' : '')));
    for (const a of sum.attempts.slice(0, 20)) {
      const nm = await appUsers.nameOf(a.brand, a.phone);
      L.push('• ' + (nm ? nm + ' - ' : '') + a.phone + ' - ' + SHORT[a.brand] + ' - started paying in the app, not finished (' + a.what + (a.amount ? ', Rs ' + a.amount : '') + ')');
    }
    if (!sum.ready.length && !sum.attempts.length) L.push('- none yet');
    L.push('', '🙂 *Interested / talking with the AI* (' + sum.talking.length + ')');
    sum.talking.slice(0, 25).forEach((l, i) => L.push((i + 1) + '. ' + (l.name || '-') + ' - ' + U.key10(l.phone) + ' - ' + SHORT[l.brand] + ' - ' + (lastNote(l) || l.stage) + (l.assignedAt ? ' (given to you)' : '')));
    if (!sum.talking.length) L.push('- none yet');
    L.push('', '📱 *Most active app users, last 24 h* (' + sum.active.length + ')');
    for (const [i, o] of sum.active.slice(0, 15).entries()) {
      const nm = await appUsers.nameOf(o.brand, o.phone);
      const P = appUsers.plural;
      const bits = [o.newAt ? 'new' : '', o.opens ? P(o.opens, 'open') : '', o.views ? P(o.views, 'view') : '', o.actions ? P(o.actions, 'action') : ''].filter(Boolean).join(', ');
      L.push((i + 1) + '. ' + (nm ? nm + ' - ' : '') + o.phone + ' - ' + SHORT[o.brand] + ' - ' + bits);
    }
    if (!sum.active.length) L.push('- none');
    if (sum.won.length) L.push('', '✅ *Paid today*: ' + sum.won.map((l) => (l.name || U.key10(l.phone)) + ' (' + SHORT[l.brand] + ')').join(', '));
    L.push('', 'AI chats started today: ' + sum.newChats + '\nRP = Rent Pondy, PP = Pondy Property. Type *leads* any time for a fresh list.');
    const chunks = [];
    let cur = '';
    for (const line of L) {
      if ((cur + '\n' + line).length > 3500) { chunks.push(cur); cur = line; } else cur = cur ? cur + '\n' + line : line;
    }
    if (cur) chunks.push(cur);
    return { chunks, sum };
  }
  /** The staff typed "leads" / tapped "Show leads" (registerBot): the list, in the chat. */
  function isStaffAsk(phone, body) {
    return !!STAFF10 && isTeam(U.key10(phone)) && /^\W*(show\s*leads?|leads?|lead\s*report|report)\W*$/i.test(String(body || '').trim());
  }
  async function staffShow(bot, s, phone, eventKey) {
    const { chunks } = await staffText();
    let ok = true;
    for (const [i, c] of chunks.entries()) {
      const key = i === 0 ? eventKey : eventKey + ':' + i;
      if (i > 0 && !(await bot.claim(key, phone, 'staff lead list'))) continue;
      ok = (await bot.sendRaw(s, phone, { messaging_product: 'whatsapp', to: U.key91(phone), type: 'text', text: { body: c } }, key)) && ok;
    }
    return ok;
  }
  /** At each of reportHours (India time), once: the list in the chat, or the report template outside the window. */
  async function reportTick(bot, s, cfg) {
    if (!['rent', 'pp'].some((b) => modeOf(cfg, b) !== 'off') || !STAFF10) return 0;
    const h = istHour();
    const hours = String(cfg.reportHours || '').split(/[\s,]+/).filter((x) => x !== '').map(Number).filter((x) => x >= 0 && x < 24);
    if (!hours.includes(h)) return 0;
    let n = 0;
    for (const to of [STAFF10, ...COPY10]) {
      try { n += await reportTo(bot, s, cfg, to, 'ai:report:' + U.istToday() + ':' + h + (to === STAFF10 ? '' : ':copy:' + to)); }
      catch (e) { bot.say('  ! AI report to ' + to + ': ' + e.message); }
    }
    return n;
  }
  async function reportTo(bot, s, cfg, to, key) {
    if (await SgSendLog.exists({ eventKey: key })) return 0;
    const staff = '91' + to;
    if (await inWindow(staff)) {
      if (!(await bot.claim(key, staff, 'staff lead report'))) return 0;
      await staffShow(bot, s, staff, key);
      bot.say('  AI: lead report sent to ' + to + ' (chat)');
      return 1;
    }
    const tid = String(cfg.reportTemplateId || '').trim();
    if (!(await approved(tid))) return 0;
    const sum = await staffSummary();
    const ok = await staffSend(bot, s, '', tid, [U.istStamp(), String(sum.ready.length + sum.attempts.length), String(sum.talking.length),
      String(sum.active.length), String(sum.newChats)], key, to);
    bot.say('  AI: lead report template to ' + to + ' ' + (ok ? 'sent' : 'FAILED'));
    return ok ? 1 : 0;
  }

  // ── My Assistance (staff ask the AI to help one customer) ───────────────
  function assistKinds(brand) {
    const common = {
      data:      ['New lead (office data)', 'A number from our office data: introduce ' + NAMES[brand] + ' in one line, ask one easy question to understand what they need, then help them register (send_form).'],
      complaint: ['Complaint follow-up', 'They had a complaint (staff note). Apologise sincerely, ask what went wrong in their words, write it down with record_outcome, and promise our team will call them today. Do NOT sell or send plans / points.'],
      other:     ['Other (write the note)', 'Do exactly what the staff note asks, politely.'],
    };
    if (brand === 'job') return {
      points:  ['Points / payment follow-up', 'They are ready to buy points or were asked to: say what points do (post jobs), and send_points.'],
      job:     ['Complete & post the job', 'Help them finish their job post: send_missing_details employer, then post_job when it is complete.'],
      profile: ['Job seeker profile', 'Help them finish their job seeker profile: send_missing_details seeker, then show_matches.'],
      matches: ['Matches follow-up', 'Show fresh matches (show_matches) and ask which one suits them.'],
      ...common,
    };
    const what = brand === 'pp' ? 'seller' : 'owner';
    return {
      payment: ['Plan payment follow-up', 'They are ready to pay or were asked to pay: say what the plan gives in one line and send_plans.'],
      ...(brand === 'rent' ? { points: ['Points follow-up', 'They want owner contact numbers: tell them their balance (lead facts) and send_points.'] } : {}),
      listing: ['Complete the listing', 'Help them finish their property listing: send_missing_details ' + what + ', saying why complete listings get more calls.'],
      photos:  ['Photo upload', 'Ask them kindly to add photos of their property: send_photo_link - listings with photos get far more calls.'],
      matches: ['Matches follow-up', 'Show fresh matching ' + (brand === 'pp' ? 'properties' : 'homes') + ' (show_matches) and ask which one they like.'],
      ...common,
    };
  }

  async function pickAssist(bot, s, cfg) {
    let n = 0;
    for (const q of await SgAiAssist.find({ status: 'queued' }).sort({ _id: 1 }).limit(ASSIST_PER_TICK).lean()) {
      const set = (o) => SgAiAssist.updateOne({ _id: q._id }, { $set: o });
      const phone = U.key91(q.phone);
      const brand = BRANDS.includes(q.brand) ? q.brand : 'rent';
      if (!/^91[6-9]\d{9}$/.test(phone)) { await set({ status: 'failed', result: 'Not a valid mobile number.' }); continue; }
      if (modeOf(cfg, brand) === 'off') { await set({ status: 'failed', result: 'The AI is switched off for ' + NAMES[brand] + ' (AI Agent > Settings).' }); continue; }
      if (blocks && await blocks.isBlocked(phone)) { await set({ status: 'failed', result: 'This number asked us to stop WhatsApp messages - call them instead.' }); continue; }
      const kinds = assistKinds(brand);
      const kind = kinds[q.kind] ? q.kind : 'other';
      // a fresh card for this request (an older open one is closed, its history stays)
      const old = await openCard(phone);
      if (old) await closeCard(old, 'lost', 'assist');
      await setBrandSafe(phone, brand);
      const note = 'STAFF REQUEST by ' + (q.createdByName || 'staff') + ' on ' + U.istStamp() + ': ' + kinds[kind][0] + '.' + (String(q.note || '').trim() ? ' Staff note: ' + String(q.note).trim() : '');
      const card = (await SgAiLead.create({ phone, brand, name: q.name || '', source: ('assist ' + kind + ' #' + q._id).slice(0, 80), stage: 'new', summary: note.slice(0, 1000), startedAt: new Date(), nextFollowAt: new Date() })).toObject();
      let res = 'AI card opened - first message within a minute.';
      if (!(await inWindow(phone))) {
        if (await waTemplate(bot, s, card)) { await setCard(card, { stage: 'template', nextFollowAt: null }); res = 'Outside the 24-hour window - WhatsApp template sent; the AI replies when they answer.'; }
        else { await setCard(card, { stage: 'waiting', nextFollowAt: await slot(phone, null, 1) }); res = 'Outside the 24-hour window and no template allowed now (not set up / limit / sent this week) - the AI writes as soon as they message us. Call them if urgent.'; }
      }
      await set({ status: 'started', leadId: String(card._id), startedAt: new Date(), result: res });
      bot.say('  AI assist #' + q._id + ' ' + phone + ' ' + kind + ' - ' + res);
      n++;
    }
    return n;
  }
  async function setBrandSafe(phone, brand) {
    try { await SgBrand.updateOne({ phone: U.key91(phone) }, { $set: { brand } }, { upsert: true }); } catch (_) {}
  }

  /** The first message, fitted to why this lead was picked. */
  function opener(card) {
    const src = String(card.source || '');
    const am = /assist (\w+) #/.exec(src);
    if (am) {
      const k = assistKinds(card.brand);
      return 'START now - our office staff asked you to help this customer (lead facts -> lead_card -> notes_so_far: STAFF REQUEST - follow it). ' +
        'Greet them warmly in one line from ' + NAMES[card.brand] + ', then: ' + (k[am[1]] || k.other)[1] + ' Short, one message.';
    }
    if (/^intro/.test(src))   // a list the office gave: they got the rp_intro template
      return 'They just answered our introduction message (Rent Pondy: house rental in Puducherry). Answer what they said or tapped; if it is not clear yet, ask ONE easy question: ' +
        'do they need a house or have one to rent out, and where. Do not say you saw them on the app. No payment link yet. Short.';
    if (/^app/.test(src))
      return 'START now - this person uses the ' + NAMES[card.brand] + ' app / website (' + src.replace(/^app:\s*/, '') + ') and has not talked to us yet. ' +
        'Greet them warmly in one line as their ' + (card.brand === 'pp' ? 'property' : 'rental') + ' consultant from ' + NAMES[card.brand] +
        ', say you saw them on the app, mention what they have there if lead facts show it (a listing or a request), and ask ONE easy question about what they need' +
        (card.brand === 'pp' ? ' (buying or selling, what, where).' : ' (renting out a home or looking for one, what, where).') +
        ' Also tell them they can directly call or WhatsApp our staff on ' + STAFF10 + ' for any help. No form and no payment link in this first message. Short.';
    if (/^pay_failed/.test(src))
      return 'START now - their online payment did not complete (' + src + '). Reassure kindly: if money was debited it comes back automatically. ' +
        'Offer to finish now by UPI (GPay / PhonePe): send the same ' + (card.brand === 'job' ? 'points packs (send_points)' : 'plans again (send_plans)') + '. Short.';
    return 'START now - this person registered through WhatsApp (' + src + ') and has not paid; they have not written just now. ' +
      'Greet them warmly in one line as their ' + (card.brand === 'job' ? 'placement' : card.brand === 'pp' ? 'property' : 'rental') + ' consultant from ' + NAMES[card.brand] +
      ', mention what they registered (lead facts), and ask ONE easy, human question that moves them forward. No form and no payment link in this first message. Short.';
  }

  // ── admin: start a chat by hand, AI Training preview ────────────────────
  async function start(bot, s, phone, brand, who) {
    const cfg = await settings(true);
    if (!ready(cfg)) return { ok: false, why: 'The AI is not set up (OpenAI key).' };
    if (modeOf(cfg, brand) === 'off') return { ok: false, why: 'The AI is switched off for ' + NAMES[brand] + '.' };
    const p = U.key91(phone);
    if (!/^91[6-9]\d{9}$/.test(p)) return { ok: false, why: 'Not a valid mobile number.' };
    if (blocks && await blocks.isBlocked(p)) return { ok: false, why: 'This number asked us to stop WhatsApp messages.' };
    if (!(await underCap(cfg))) return { ok: false, why: "Today's AI spend cap is reached." };
    const old = await openCard(p);
    if (old && old.brand !== brand) await closeCard(old, 'lost', 'brand_switch');
    await setBrandSafe(p, brand);
    const card = await makeCard(p, brand, 'manual start by ' + (who || 'staff'));
    if (!(await inWindow(p))) {
      const ok = await waTemplate(bot, s, card);
      await setCard(card, { stage: ok ? 'template' : 'waiting', nextFollowAt: ok ? null : await slot(p, null, 1) });
      return { ok, why: ok ? 'Outside the 24-hour window: the status template was sent - the AI answers when they reply.' : 'Outside the 24-hour window and the template could not be sent (not set up / sent this week).' };
    }
    const res = await run(bot, s, p, brand, await conversation(p, brand, card,
      'START the conversation now (they have not written just now). Greet them, mention what they registered or were doing (lead facts), and ask one question that moves towards taking a plan. Short.'), 'start');
    if (res !== null) { await setCard(card, { stage: 'contacted', lastContactAt: new Date() }); await chainNext(p, brand, 1); }
    return { ok: res !== null, why: res === null ? 'The AI call failed - see the chat record.' : 'Opener sent.' };
  }

  async function preview(brand, said, history, phone) {
    const cfg = await settings(true);
    if (!ready(cfg)) return { ok: false, why: 'The AI is not set up (OpenAI key).' };
    if (!(await underCap(cfg))) return { ok: false, why: "Today's AI spend cap is reached." };
    const msgs = [{ role: 'system', content: rules(brand) }];
    const les = await lessons(brand);
    if (les) msgs.push({ role: 'system', content: les });
    if (phone && U.key10(phone).length === 10) msgs.push({ role: 'system', content: 'Lead facts (for you only):\n' + JSON.stringify({ customer: await factsFor(phone, brand) }) });
    else msgs.push({ role: 'system', content: 'Lead facts: someone who registered on WhatsApp today and has not paid yet. Name: Kumar.' });
    for (const h of (Array.isArray(history) ? history : []).slice(-20)) {
      if (h && String(h.text || '').trim()) msgs.push({ role: h.who === 'ai' ? 'assistant' : 'user', content: String(h.text).slice(0, 1000) });
    }
    msgs.push({ role: 'user', content: String(said || '').slice(0, 1000) });
    msgs.push({ role: 'system', content: ADDRESS });
    msgs.push({ role: 'system', content: 'PREVIEW for the owner (AI Training): nothing is sent and you cannot call tools now. Answer exactly as you would on WhatsApp; ' +
      'where you would use a tool, put it first in square brackets, e.g. [show_matches] or [send_plans].' });
    try {
      const r = await call(cfg, msgs, []);
      await save('ai-training', brand, 'tool', 'AI Training preview', { model: cfg.model, inTokens: r.in, outTokens: r.out, costUsd: r.cost });
      const text = polite(clean(r.message.content || ''));
      return { ok: !!text, reply: text, why: text ? '' : 'The AI gave no answer - try again.', costUsd: Number(r.cost.toFixed(5)) };
    } catch (e) { return { ok: false, why: 'The AI call failed: ' + e.message }; }
  }

  return {
    BRANDS, NAMES, settings, invalidate, apiKey, ready, modeOf, spentToday, orgBudgetOk,
    reply, isOptionTap, botSaid, noteEvent, paid, payFailed, tick, start, preview, assistKinds, openCard, closeCard, previewOf,
    isStaffAsk, staffShow, staffText, assignable, leadCard,
    // for the offline tests
    _t: { toolsFor, rules, clean, polite, followDay, slot, inWindow, factsFor, conversation, runTool, waTemplate, chainNext, opener,
      cards, dueFollowups, pickWhatsapp, pickPayFailed, pickAssist, pickApp, appTemplate, reportTick, staffSummary, reset: () => { lastTick = Date.now(); lastPick = Date.now(); invalidate(); } },
  };
};
