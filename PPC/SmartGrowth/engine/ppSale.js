// Pondy Property (Seller / Buyer) on the SHARED WhatsApp number.
//
// One SmartGrowth number serves Rent Pondy, Pondy Property and Pondy Job
// (owner, 1-2 Dec 2026); registerBot.js is the one bot reading it. A number
// becomes a Pondy Property customer when it taps Seller / Buyer (or Pondy
// Property on the brand welcome, a PP template, the PP app pop-up) — from then
// on everything it gets is Pondy Property only: this file. Rent is untouched.
//
// All Pondy Property WORK happens in PP's own backend (ppcpondy,
// PPC/WhatsAppSale): listings, buyer requests, plans, PayU, photos, matching —
// called here server to server (PP_SALE_API + x-wa-key = WA_SALE_KEY). This file
// only turns that into WhatsApp messages, with the same look as Rent: relevant
// reply buttons + a "More options" menu under every answer.
//
// Built as a factory so it reuses registerBot's payload builders:
//   const pp = require('./ppSale')({ buttonsPayload, planCardPayload, U, sg, blocks });

const axios = require('axios');

module.exports = function makePp(kit) {
  const { buttonsPayload, planCardPayload, U, sg, blocks } = kit;

  const SELLER_FLOW_ID = String(process.env.PP_SELLER_FLOW_ID || '973098312325020');
  const BUYER_FLOW_ID  = String(process.env.PP_BUYER_FLOW_ID  || '1458401019836015');
  const FLOW_MODE      = String(process.env.SG_FLOW_MODE || 'published').toLowerCase();
  const APP_URL  = String(process.env.PP_APP_URL || 'https://play.google.com/store/apps/details?id=com.apps.ppcpondy');
  const SITE_URL = String(process.env.PP_SITE_URL || 'https://pondyproperty.com').replace(/\/+$/, '');

  // Reply buttons (titles ≤ 20 chars, each one classify() understands).
  const BTN = {
    payNow:    { id: 'rp_pay_now',    title: 'Pay now' },
    photos:    { id: 'rp_photos',     title: 'Add photos' },
    fixSeller: { id: 'pp_fix_seller', title: 'Fix seller details' },
    fixBuyer:  { id: 'pp_fix_buyer',  title: 'Fix buyer details' },
    matched:   { id: 'rp_matched',    title: 'Matched properties' },
    seller:    { id: 'pp_seller',     title: 'Seller' },
    buyer:     { id: 'pp_buyer',      title: 'Buyer' },
  };

  // ── Pondy Property backend (server to server) ───────────────────────────
  async function api(path, body) {
    const base = String(process.env.PP_SALE_API || 'http://127.0.0.1:5006/PPC').replace(/\/+$/, '');
    const key = String(process.env.WA_SALE_KEY || '').trim();
    if (!key) throw new Error('WA_SALE_KEY is not set');
    const r = await axios.post(base + path, body || {}, { headers: { 'x-wa-key': key }, timeout: 30000, validateStatus: () => true });
    if (r.status >= 300) throw new Error('PP ' + path + ' HTTP ' + r.status + ' ' + JSON.stringify(r.data).slice(0, 160));
    return r.data || {};
  }

  // ── messages ─────────────────────────────────────────────────────────────
  function welcome(to) {
    return buttonsPayload(to,
      'வணக்கம் 👋 Welcome to *Pondy Property*!\n\nசொத்து வாங்க / விற்க — நீங்கள் யார் என்பதை கீழே தேர்வு செய்யுங்கள் 👇\n\n' +
      '🏡 *Seller* – உங்கள் சொத்தை விற்க\n🔑 *Buyer* – சொத்து வாங்க',
      [BTN.seller, BTN.buyer]);
  }

  function moreMenu(to) {
    const row = (id, title, description) => ({ id, title, description });
    return {
      messaging_product: 'whatsapp', to, type: 'interactive',
      interactive: {
        type: 'list',
        body: { text: '➕ மற்ற விருப்பங்கள் — tap *More options* 👇' },
        action: {
          button: 'More options',
          sections: [{ title: 'Pondy Property', rows: [
            row('pp_fill_seller', 'Seller: missing details', 'Complete your property listing'),
            row('pp_fill_buyer', 'Buyer: missing details', 'Complete your buy request'),
            row('rp_matched', 'Matched properties', 'Properties that match what you want'),
            row('rp_app', 'Download app', 'Get the Pondy Property app'),
            row('rp_web', 'Visit website', 'pondyproperty.com'),
          ] }],
        },
      },
    };
  }

  /** The Seller / Buyer form; token sellerfix-/buyerfix-<id> makes it an update form. */
  function flowMsg(to, kind, token, bodyText) {
    const seller = kind === 'seller';
    const params = {
      flow_message_version: '3',
      flow_token: token || ((seller ? 'seller-' : 'buyer-') + U.key10(to)),
      flow_id: seller ? SELLER_FLOW_ID : BUYER_FLOW_ID,
      flow_cta: seller ? 'Sell your property' : 'Find a property',
      flow_action: 'navigate',
      flow_action_payload: { screen: seller ? 'SELLER' : 'BUYER' },
    };
    if (FLOW_MODE === 'draft') params.mode = 'draft';
    return {
      messaging_product: 'whatsapp', to, type: 'interactive',
      interactive: {
        type: 'flow',
        body: { text: bodyText || (seller
          ? 'Great! 🏡 Tap below to list your property for sale on Pondy Property — fill what you can, nothing is compulsory.'
          : 'Great! 🔑 Tap below and tell us what property you want to buy — fill what you can.') },
        action: { name: 'flow', parameters: params },
      },
    };
  }

  // ── send helpers (Pondy Property menu, never Rent's) ─────────────────────
  async function sendMore(bot, s, phone, key) {
    const k = key + ':more';
    if (await bot.claim(k, phone, 'pp more options menu')) return bot.sendRaw(s, phone, moreMenu(phone), k);
    return false;
  }
  async function reply(bot, s, phone, text, buttons, key) {
    const ok = await bot.sendRaw(s, phone, buttonsPayload(phone, text, buttons), key);
    if (ok) await sendMore(bot, s, phone, key);
    return ok;
  }
  async function card(bot, s, phone, text, url, buttonText, key) {
    const ok = await bot.sendRaw(s, phone, planCardPayload(phone, '', text, url, buttonText), key);
    if (ok) await sendMore(bot, s, phone, key);
    return ok;
  }

  /** The Pondy Property welcome: [Seller] [Buyer] + the PP More options menu. */
  async function sendWelcome(bot, s, phone, key) {
    if (await bot.sendRaw(s, phone, welcome(phone), key)) await sendMore(bot, s, phone, key);
  }

  // ── taps ─────────────────────────────────────────────────────────────────
  async function tap(bot, s, phone, intent, key) {
    switch (intent) {
      case 'brand_pp':
        return sendWelcome(bot, s, phone, key);
      case 'seller':
      case 'buyer':
        return bot.sendRaw(s, phone, flowMsg(phone, intent), key);
      case 'more':
        return bot.sendRaw(s, phone, moreMenu(phone), key);
      case 'fill_seller':
      case 'fill_buyer': {
        const kind = intent === 'fill_seller' ? 'seller' : 'buyer';
        const r = await api('/wa-sale/missing', { phone, kind });
        if (!r.found) {
          return bot.sendRaw(s, phone, flowMsg(phone, kind, null, kind === 'seller'
            ? 'You have no property listed for sale yet. 🏡 Tap below to list it — fill what you can.'
            : 'You have no buy request with us yet. 🔑 Tap below and tell us what you are looking for.'), key);
        }
        const what = kind === 'seller' ? 'property (ID: ' + r.id + ')' : 'buy request (ID: ' + r.id + ')';
        if (!(r.missing || []).length) {
          return reply(bot, s, phone, '✅ Your ' + what + ' has all the required details. — Pondy Property',
            kind === 'seller' ? (r.live ? [BTN.photos] : [BTN.photos, BTN.payNow]) : [BTN.matched, BTN.payNow], key);
        }
        return bot.sendRaw(s, phone, flowMsg(phone, kind, kind + 'fix-' + r.id,
          '📝 Your ' + what + ' is missing:\n• ' + r.missing.join('\n• ') + '\n\nTap below and fill just these — the rest stays as it is.'), key);
      }
      case 'paynow': {
        const r = await api('/wa-sale/plans', { phone });
        if (!r.found) {
          return reply(bot, s, phone, 'Please tap *Seller* or *Buyer* and fill the form first — then you can choose a plan here. — Pondy Property',
            [BTN.seller, BTN.buyer], key);
        }
        if (r.live) {
          return reply(bot, s, phone, '✅ Your property (ID: ' + r.id + ') is already live on Pondy Property. — Pondy Property',
            [BTN.photos, BTN.fixSeller], key);
        }
        if (!(r.plans || []).length) {
          return reply(bot, s, phone, 'Our team will share the plan details with you shortly. — Pondy Property',
            r.kind === 'seller' ? [BTN.photos, BTN.fixSeller] : [BTN.matched, BTN.fixBuyer], key);
        }
        await bot.sendRaw(s, phone, buttonsPayload(phone, r.kind === 'seller'
          ? 'Choose a plan to make your property (ID: ' + r.id + ') live 👇'
          : 'Choose a plan for your property search 👇', []), key);
        let i = 0;
        for (const p of r.plans) {
          const ck = key + ':plan:' + (i++);
          await bot.claim(ck, phone, 'pp plan card ' + p.name);
          await bot.sendRaw(s, phone, planCardPayload(phone, p.name, '*' + p.name + '* — ' + p.money + '\n' + p.line, p.url, 'Pay now'), ck);
        }
        return sendMore(bot, s, phone, key);
      }
      case 'photos': {
        const r = await api('/wa-sale/photo-link', { phone });
        if (!r.found) {
          return reply(bot, s, phone, 'Please tap *Seller* and fill the form first — then you can add photos of your property here. — Pondy Property',
            [BTN.seller], key);
        }
        return card(bot, s, phone, '*📷 Add photos*\n📷 Add photos of your property (ID: ' + r.ppcId + ') so buyers can see it — tap below and pick them from your phone (up to 15).',
          r.url, 'Upload photos', key);
      }
      case 'matched': {
        const r = await api('/wa-sale/matched', { phone });
        if (!r.found) {
          return bot.sendRaw(s, phone, flowMsg(phone, 'buyer', null,
            'To show you matching properties, first tell us what you are looking for 🔑 — tap below.'), key);
        }
        if (!(r.rows || []).length) {
          return reply(bot, s, phone, '🔍 No live properties match your request (ID: ' + r.baId +
            ') right now. We will let you know as soon as one is listed. — Pondy Property', [BTN.fixBuyer, BTN.payNow], key);
        }
        const head = '🔍 Properties matching your request (ID: ' + r.baId + ')' + (r.near ? ' — none in ' + r.area + ' yet, so here are the closest:' : ':');
        const line = (p, n) => (n + 1) + '. *' + p.title + '* — ' + p.price + (p.where ? '\n📍 ' + p.where : '') + '\n' + p.url;
        let body = '';
        for (let n = r.rows.length; n >= 1; n--) {   // a button message holds ≤ 1024 chars
          body = head + '\n\n' + r.rows.slice(0, n).map(line).join('\n\n') + '\n\n— Pondy Property';
          if (body.length <= 1000) break;
        }
        return reply(bot, s, phone, body, [BTN.fixBuyer, BTN.payNow], key);
      }
      case 'app':
        return card(bot, s, phone, '*📲 Pondy Property app*\nBuy and sell property, get owner contacts — all in the app.', APP_URL, 'Download app', key);
      case 'web':
        return card(bot, s, phone, '*🌐 pondyproperty.com*\nBrowse every property for sale in Pondicherry on our website.', SITE_URL, 'Visit website', key);
      default:
        return sendWelcome(bot, s, phone, key);
    }
  }

  // ── form submissions ─────────────────────────────────────────────────────
  /** Is this submitted form a Pondy Property one? (token first, then its fields) */
  function isPpForm(form, token) {
    if (/^(seller|buyer)(fix)?-/.test(String(token || ''))) return true;
    const k = Object.keys(form || {});
    return k.includes('sales_type') || k.includes('buyer_name');
  }

  async function submission(bot, s, phone, form, token, wamid, key) {
    const t = String(token || '');
    const fix = t.match(/^(seller|buyer)fix-(\d+)$/);
    if (fix) {
      const kind = fix[1];
      const r = await api('/wa-sale/fix', { phone, kind, id: Number(fix[2]), form, wamid });
      const what = kind === 'seller' ? 'property (ID: ' + fix[2] + ')' : 'buy request (ID: ' + fix[2] + ')';
      const fixBtn = kind === 'seller' ? BTN.fixSeller : BTN.fixBuyer;
      if (!r.found) return reply(bot, s, phone, 'We could not find that ' + (kind === 'seller' ? 'property' : 'request') + ' on your number. — Pondy Property', [BTN.seller, BTN.buyer], key);
      if (!r.updated) {
        return reply(bot, s, phone, 'No details were filled in, so nothing changed on your ' + what + '.' +
          ((r.missing || []).length ? '\n\nStill missing: ' + r.missing.join(', ') + '.' : '') +
          '\n\nTap *' + fixBtn.title + '* to try again. — Pondy Property', [fixBtn], key);
      }
      const miss = r.missing || [];
      const body = '✅ Updated your ' + what + ' — ' + r.updated + ' detail' + (r.updated === 1 ? '' : 's') + ' saved.' +
        (miss.length ? '\n\nStill missing: ' + miss.join(', ') + '.' : '\n\nAll the required details are complete. 🎉') + ' — Pondy Property';
      return reply(bot, s, phone, body, kind === 'seller'
        ? [miss.length ? BTN.fixSeller : null, BTN.photos, r.live ? null : BTN.payNow]
        : [miss.length ? BTN.fixBuyer : null, BTN.matched, BTN.payNow], key);
    }
    const seller = /^seller-/.test(t) || Object.keys(form || {}).includes('sales_type') || Object.keys(form || {}).includes('owner_name');
    if (seller) {
      const r = await api('/wa-sale/seller', { phone, form, wamid });
      await bot.sendRaw(s, phone, planCardPayload(phone, '',
        '*📷 Add photos*\n✅ Thank you! Your property is now listed on Pondy Property (ID: ' + r.ppcId + ').\n\n📷 Add photos so buyers can see it — tap below and pick them from your phone (up to 15).',
        r.photoUrl, 'Upload photos'), key);
      const payKey = key + ':pay';
      await bot.claim(payKey, phone, 'pp pay now prompt');
      await reply(bot, s, phone, 'To make your property live for buyers, choose a plan — tap *Pay now* 👇', [BTN.payNow, BTN.fixSeller], payKey);
      bot.say('pp seller form from ' + phone + ' -> property #' + r.ppcId);
      return;
    }
    const r = await api('/wa-sale/buyer', { phone, form, wamid });
    await reply(bot, s, phone, '✅ Thank you! We have noted the property you want to buy (Request ID: ' + r.baId + ').\n\nTo get matching properties and our team\'s help, choose a plan — tap *Pay now* 👇',
      [BTN.payNow, BTN.matched, BTN.fixBuyer], key);
    bot.say('pp buyer form from ' + phone + ' -> request #' + r.baId);
  }

  // ── events from PP's backend: payment results, photos finished, app choice ─
  async function sendRoleTemplate(bot, s, phone10, role, key) {
    // 'both' = the app / website pop-up was closed without choosing (owner,
    // 9 Dec 2026): one message with Seller + Buyer buttons (pp_hi_ta_1).
    const tid = String((role === 'seller' ? process.env.PP_ROLE_SELLER_TEMPLATE_ID
      : role === 'buyer' ? process.env.PP_ROLE_BUYER_TEMPLATE_ID
        : (process.env.PP_ROLE_BOTH_TEMPLATE_ID || '1568158561716031')) || '').trim();
    if (!tid) { await bot.mark(key, 'skipped', 'pp ' + role + ' template not configured'); return { sent: false }; }
    const num = U.key91(phone10);
    if (!/^91\d{10}$/.test(num)) { await bot.mark(key, 'failed', 'bad number'); return { sent: false }; }
    if (await blocks.isBlocked(num)) { await bot.mark(key, 'blocked', 'number asked us to stop'); return { sent: false }; }
    const r = await sg.request('POST', '/send/campaign', {
      templateId: tid, apiCode: s.apiCode, campaignName: 'ppapprole' + role + U.istCompact().replace(/\D/g, ''), phoneNumbers: [num],
    }, 60, s);
    const d = (r.data && typeof r.data === 'object') ? r.data : null;
    const ok = sg.ok(r) && !(d && (d.error || d.errors || d.success === false));
    await bot.mark(key, ok ? 'sent' : 'failed', '[pp template ' + role + '] HTTP ' + r.code + ' ' + String(r.body || r.error || '').replace(/\s+/g, ' ').slice(0, 300));
    return { sent: ok };
  }

  async function events(bot, s, setBrand) {
    const r = await api('/wa-sale/events', {});
    const done = [];
    for (const e of (r.events || [])) {
      const key = 'pp:evt:' + e.id;
      const phone = U.key91(e.phone);
      done.push(e.id);
      if (!(await bot.claim(key, phone, 'pp event ' + e.type))) continue;
      try {
        if (setBrand) await setBrand(phone, 'pp');
        const d = e.data || {};
        if (e.type === 'pay') {
          const seller = d.kind === 'seller';
          if (d.status === 'paid') {
            await reply(bot, s, phone, '✅ Payment received — ' + d.planName + ' (' + d.money + ').\n\n' + (seller
              ? 'Your property (ID: ' + d.ppcId + ') is now live on Pondy Property. 🎉'
              : 'Our team will start sending you matching properties (Request ID: ' + d.baId + ').') + ' — Pondy Property',
              seller ? [BTN.photos, BTN.fixSeller] : [BTN.matched, BTN.fixBuyer], key);
            if (kit.hooks && kit.hooks.paid) await kit.hooks.paid(phone, 'pp', d.kind + ' plan ' + d.planName + ' ' + d.money);   // the AI agent: lead won
          } else {
            await reply(bot, s, phone, '❌ Your payment for ' + d.planName + ' (' + d.money + ') did not go through.\n\nNo money was taken. Tap *Pay now* to try again. — Pondy Property', [BTN.payNow], key);
            if (kit.hooks && kit.hooks.payFailed) await kit.hooks.payFailed(phone, 'pp', d.kind + ' plan ' + d.planName + ' ' + d.money);
          }
        } else if (e.type === 'photos_done') {
          const head = d.count > 0
            ? '✅ ' + d.count + ' photo' + (d.count === 1 ? '' : 's') + ' added to your property (ID: ' + d.ppcId + ').'
            : 'No photos added yet for your property (ID: ' + d.ppcId + ').';
          await reply(bot, s, phone, d.live
            ? head + '\n\nYour property is live on Pondy Property. — Pondy Property'
            : head + '\n\nTo make it live for buyers, choose a plan — tap *Pay now* 👇',
            d.live ? [BTN.photos, BTN.fixSeller] : [BTN.payNow, BTN.photos, BTN.fixSeller], key);
        } else if (e.type === 'role') {
          await sendRoleTemplate(bot, s, e.phone, d.role === 'buyer' ? 'buyer' : d.role === 'both' ? 'both' : 'seller', key);
        }
      } catch (err) {
        bot.say('  pp event ' + e.type + ' failed: ' + err.message);
        await bot.mark(key, 'failed', err.message);
      }
    }
    if (done.length) await api('/wa-sale/events/ack', { ids: done });
    return done.length;
  }

  return { BTN, api, welcome, moreMenu, flowMsg, sendWelcome, tap, isPpForm, submission, events };
};
