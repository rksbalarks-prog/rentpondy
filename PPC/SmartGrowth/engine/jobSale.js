// Pondy Job (Employer / Job seeker) on the SHARED WhatsApp number.
//
// One SmartGrowth number serves Rent Pondy, Pondy Property and Pondy Job
// (owner, 1-2 Dec 2026); registerBot.js is the one bot reading it. A number
// becomes a Pondy Job customer when it taps Employer / Job seeker (or Pondy Job
// on the brand welcome, a PJ template, the PJ app pop-up) — from then on
// everything it gets is Pondy Job only: this file. Rent and Pondy Property are
// untouched.
//
// All Pondy Job WORK happens in Pondy Job's own backend (jobs, seeker profiles,
// points, PayU, matching) — called here server to server (PJ_JOB_API + x-wa-key
// = WA_JOB_KEY). Its answers come wrapped as { success, data }: api() unwraps
// data. This file only turns them into WhatsApp messages, with the same look as
// Rent / Pondy Property: relevant reply buttons + a "More options" menu under
// every answer.
//
// Built as a factory so it reuses registerBot's payload builders:
//   const job = require('./jobSale')({ buttonsPayload, planCardPayload, U, sg, blocks });

const axios = require('axios');

module.exports = function makeJob(kit) {
  const { buttonsPayload, planCardPayload, U, sg, blocks } = kit;

  // The Flow ids are read on every use, so they can be set in .env without a code change.
  const flowId = (kind) => String((kind === 'employer' ? process.env.PJ_EMPLOYER_FLOW_ID : process.env.PJ_SEEKER_FLOW_ID) || '').trim();
  const FLOW_MODE = String(process.env.SG_FLOW_MODE || 'published').toLowerCase();
  const APP_URL  = String(process.env.PJ_APP_URL || 'https://play.google.com/store/apps/details?id=com.apps.pondyjob');
  const SITE_URL = String(process.env.PJ_SITE_URL || 'https://pondyjob.com').replace(/\/+$/, '');
  const SIGN = ' — Pondy Job';

  // Reply buttons (titles ≤ 20 chars, each one classify() understands).
  const BTN = {
    employer:     { id: 'pj_employer',     title: 'Employer' },
    seeker:       { id: 'pj_seeker',       title: 'Job seeker' },
    fixJob:       { id: 'pj_fix_employer', title: 'Fix job details' },
    fixProfile:   { id: 'pj_fix_seeker',   title: 'Fix my profile' },
    post:         { id: 'pj_post',         title: 'Post my job' },
    points:       { id: 'pj_points',       title: 'Buy points' },
    matchedJobs:  { id: 'pj_matched',      title: 'Matched jobs' },
    matchedCands: { id: 'pj_matched',      title: 'Matched candidates' },
  };

  // ── Pondy Job backend (server to server) ────────────────────────────────
  async function api(path, body) {
    const base = String(process.env.PJ_JOB_API || 'https://pondyjob.com/api').replace(/\/+$/, '');
    const key = String(process.env.WA_JOB_KEY || '').trim();
    if (!key) throw new Error('WA_JOB_KEY is not set');
    const r = await axios.post(base + path, body || {}, { headers: { 'x-wa-key': key }, timeout: 30000, validateStatus: () => true });
    if (r.status >= 300) throw new Error('PJ ' + path + ' HTTP ' + r.status + ' ' + JSON.stringify(r.data).slice(0, 160));
    const d = r.data || {};
    if (d && typeof d === 'object' && d.success === false) throw new Error('PJ ' + path + ' refused: ' + JSON.stringify(d).slice(0, 160));
    return (d && typeof d === 'object' && d.data && typeof d.data === 'object') ? d.data : d;
  }

  const num = (n) => Number(n || 0).toLocaleString('en-IN');
  const idOf = (v) => (/^\d+$/.test(String(v)) ? Number(v) : String(v));

  // ── messages ─────────────────────────────────────────────────────────────
  function welcome(to) {
    return buttonsPayload(to,
      'வணக்கம் 👋 Welcome to *Pondy Job*!\n\nவேலை தேட / வேலைக்கு ஆள் தேட — நீங்கள் யார் என்பதை கீழே தேர்வு செய்யுங்கள் 👇\n\n' +
      '🏢 *Employer* – வேலைக்கு ஆள் தேட / post a job\n👤 *Job seeker* – வேலை தேட',
      [BTN.employer, BTN.seeker]);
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
          sections: [{ title: 'Pondy Job', rows: [
            row('pj_fill_employer', 'Employer: missing info', 'Complete your job post'),
            row('pj_fill_seeker', 'Job seeker: missing info', 'Complete your job seeker profile'),
            row('pj_post', 'Post my job', 'Make your saved job live with points'),
            row('pj_points', 'Buy points', 'Points to post jobs on Pondy Job'),
            row('pj_matched', 'Matched jobs', 'Jobs that fit you, or candidates for your job'),
            row('pj_app', 'Download app', 'Get the Pondy Job app'),
            row('pj_web', 'Visit website', 'pondyjob.com'),
          ] }],
        },
      },
    };
  }

  /** The Employer / Job seeker form; token employerfix-/seekerfix-<id> makes it an
   *  update form. null when that form's Flow id is not configured yet. */
  function flowMsg(to, kind, token, bodyText) {
    const employer = kind === 'employer';
    const id = flowId(kind);
    if (!id) return null;
    const params = {
      flow_message_version: '3',
      flow_token: token || ((employer ? 'employer-' : 'seeker-') + U.key10(to)),
      flow_id: id,
      flow_cta: employer ? 'Post a job' : 'Find a job',
      flow_action: 'navigate',
      flow_action_payload: { screen: employer ? 'JOB' : 'SEEKER' },
    };
    if (FLOW_MODE === 'draft') params.mode = 'draft';
    return {
      messaging_product: 'whatsapp', to, type: 'interactive',
      interactive: {
        type: 'flow',
        body: { text: bodyText || (employer
          ? 'Great! 🏢 Tap below to post your job on Pondy Job — fill what you can.'
          : 'Great! 👤 Tap below and tell us about yourself and the job you want — fill what you can.') },
        action: { name: 'flow', parameters: params },
      },
    };
  }

  // ── send helpers (Pondy Job menu, never Rent's / Pondy Property's) ─────────
  async function sendMore(bot, s, phone, key) {
    const k = key + ':more';
    if (await bot.claim(k, phone, 'pj more options menu')) return bot.sendRaw(s, phone, moreMenu(phone), k);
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
  /** Open a form — or, while its Flow id is not set, say it is coming (never crash). */
  async function openForm(bot, s, phone, kind, token, bodyText, key) {
    const m = flowMsg(phone, kind, token, bodyText);
    if (m) return bot.sendRaw(s, phone, m, key);
    return reply(bot, s, phone, (kind === 'employer'
      ? '🏢 The Pondy Job *Employer* form on WhatsApp is coming soon 🙏\n\nMeanwhile you can post your job in the Pondy Job app or on pondyjob.com.'
      : '👤 The Pondy Job *Job seeker* form on WhatsApp is coming soon 🙏\n\nMeanwhile you can find jobs in the Pondy Job app or on pondyjob.com.') + SIGN, [], key);
  }

  /** The Pondy Job welcome: [Employer] [Job seeker] + the PJ More options menu. */
  async function sendWelcome(bot, s, phone, key) {
    if (await bot.sendRaw(s, phone, welcome(phone), key)) await sendMore(bot, s, phone, key);
  }

  function liveText(title, jobId, cost, balance) {
    return '✅ Your job *' + (title || 'job') + '* (ID ' + jobId + ') is live on Pondy Job — ' +
      num(cost) + ' points used, balance ' + num(balance) + '.' + SIGN;
  }
  // The server posts a job only when the app's mandatory Post Job fields are all
  // filled (14 Dec 2026): say what is still needed, plus the points note if short.
  function missingText(lead, missing, needPoints, cost, balance) {
    return lead + '\n\n📝 Before it can go live, please add:\n• ' + missing.join('\n• ') +
      (Number(needPoints) > 0 ? '\n\nPosting costs ' + cost + ' points; you have ' + balance + '.' : '') +
      '\n\nTap *Fix job details* 👇' + SIGN;
  }

  function needPointsText(lead, cost, balance) {
    return lead + ' Posting costs ' + num(cost) + ' points; you have ' + num(balance) +
      '. Buy points and we will post it automatically 👇';
  }

  // ── taps ─────────────────────────────────────────────────────────────────
  async function tap(bot, s, phone, intent, key) {
    switch (intent) {
      case 'brand_job':
        return sendWelcome(bot, s, phone, key);
      case 'employer':
      case 'seeker':
        return openForm(bot, s, phone, intent, null, null, key);
      case 'more':
        return bot.sendRaw(s, phone, moreMenu(phone), key);
      case 'fill_employer':
      case 'fill_seeker': {
        const kind = intent === 'fill_employer' ? 'employer' : 'seeker';
        const r = await api('/wa-job/missing', { phone, kind });
        if (!r.found) {
          return openForm(bot, s, phone, kind, null, kind === 'employer'
            ? 'You have no job posted with us yet. 🏢 Tap below to post one — fill what you can.'
            : 'You have no job seeker profile with us yet. 👤 Tap below and tell us about yourself.', key);
        }
        const what = kind === 'employer' ? 'job (ID: ' + r.id + ')' : 'profile (ID: ' + r.id + ')';
        if (!(r.missing || []).length) {
          return reply(bot, s, phone, '✅ Your ' + what + ' has all the required details.' + SIGN,
            kind === 'employer' ? (r.live ? [BTN.matchedCands] : [BTN.post, BTN.points]) : [BTN.matchedJobs], key);
        }
        return openForm(bot, s, phone, kind, kind + 'fix-' + r.id,
          '📝 Your ' + what + ' is missing:\n• ' + r.missing.join('\n• ') + '\n\nTap below and fill just these — the rest stays as it is.', key);
      }
      case 'post': {
        const r = await api('/wa-job/post', { phone });
        if (!r.found) {
          return reply(bot, s, phone, 'You have no job saved with us yet. Tap *Employer* and fill the form first — then you can post it here.' + SIGN,
            [BTN.employer], key);
        }
        if (r.posted) return reply(bot, s, phone, liveText(r.title, r.jobId, r.cost, r.balance), [BTN.matchedCands, BTN.fixJob], key);
        if (r.live) {
          return reply(bot, s, phone, '✅ Your job *' + (r.title || 'job') + '* (ID ' + r.jobId + ') is already live on Pondy Job.' + SIGN,
            [BTN.matchedCands, BTN.fixJob], key);
        }
        if ((r.missing || []).length) {
          return reply(bot, s, phone, missingText('Your job *' + (r.title || 'job') + '* (ID ' + r.jobId + ') is saved as a draft.', r.missing, r.needPoints, r.cost, r.balance),
            Number(r.needPoints) > 0 ? [BTN.fixJob, BTN.points] : [BTN.fixJob], key);
        }
        if (Number(r.needPoints) > 0) {
          return reply(bot, s, phone, needPointsText('Your job *' + (r.title || 'job') + '* (ID ' + r.jobId + ') is saved as a draft.', r.cost, r.balance),
            [BTN.points, BTN.fixJob], key);
        }
        return reply(bot, s, phone, 'Your job (ID ' + r.jobId + ') could not be posted right now. Our team will check it and get back to you.' + SIGN,
          [BTN.fixJob], key);
      }
      case 'paynow':     // Pondy Job sells points, so "Pay now" shows the packs
      case 'points': {
        const r = await api('/wa-job/points', { phone, kind: 'auto' });
        const packs = (r.packs || []).filter((p) => p && p.url);
        if (!packs.length) {
          return reply(bot, s, phone, 'Points packs are not available right now. Please try again later.' + SIGN, [BTN.matchedJobs], key);
        }
        await bot.sendRaw(s, phone, buttonsPayload(phone,
          '🪙 *Pondy Job points* — use them to post your jobs on Pondy Job.\n\nYour balance: *' + num(r.balance) + ' points*\n\nChoose a pack 👇', []), key);
        let i = 0;
        for (const p of packs) {
          const ck = key + ':points:' + (i++);
          await bot.claim(ck, phone, 'pj points card ' + p.name);
          await bot.sendRaw(s, phone, planCardPayload(phone, p.name, '*' + p.name + '* — ' + p.money + (p.line ? '\n' + p.line : ''), p.url, 'Pay now'), ck);
        }
        return sendMore(bot, s, phone, key);
      }
      case 'matched': {
        const r = await api('/wa-job/matched', { phone });
        if (!r.found) {
          return reply(bot, s, phone, 'To see matching jobs, first tell us about yourself — tap *Job seeker*. Hiring? Tap *Employer* to post your job.' + SIGN,
            [BTN.seeker, BTN.employer], key);
        }
        const employer = r.kind === 'employer';
        const fixBtn = employer ? BTN.fixJob : BTN.fixProfile;
        if (!(r.rows || []).length) {
          return reply(bot, s, phone, employer
            ? '🔍 No candidates match your job right now. We will let you know as soon as one fits.' + SIGN
            : '🔍 No live jobs match your profile right now. We will let you know as soon as one is posted.' + SIGN,
          [fixBtn, BTN.points], key);
        }
        const head = (employer ? '👤 Candidates matching your job' : '🔍 Jobs matching your profile') +
          (r.near ? ' — no exact match yet, so here are the closest:' : ':');
        const line = (p, n) => (n + 1) + '. *' + p.title + '*' + (p.line ? '\n' + p.line : '') + (p.url ? '\n' + p.url : '');
        let body = '';
        for (let n = r.rows.length; n >= 1; n--) {   // a button message holds ≤ 1024 chars
          body = head + '\n\n' + r.rows.slice(0, n).map(line).join('\n\n') + '\n\n— Pondy Job';
          if (body.length <= 1000) break;
        }
        return reply(bot, s, phone, body, [fixBtn, BTN.points], key);
      }
      case 'app':
        return card(bot, s, phone, '*📲 Pondy Job app*\nFind jobs or hire staff in Pondicherry — all in the app.', APP_URL, 'Download app', key);
      case 'web':
        return card(bot, s, phone, '*🌐 pondyjob.com*\nBrowse every job in Pondicherry on our website.', SITE_URL, 'Visit website', key);
      default:
        return sendWelcome(bot, s, phone, key);
    }
  }

  // ── form submissions ─────────────────────────────────────────────────────
  /** Is this submitted form a Pondy Job one? (token first, then its fields) */
  function isJobForm(form, token) {
    if (/^(employer|seeker)(fix)?-/.test(String(token || ''))) return true;
    const k = Object.keys(form || {});
    return k.includes('job_title') || k.includes('seeker_name');
  }

  async function submission(bot, s, phone, form, token, wamid, key) {
    const t = String(token || '');
    const fix = t.match(/^(employer|seeker)fix-(.+)$/);
    if (fix) {
      const kind = fix[1];
      const r = await api('/wa-job/fix', { phone, kind, id: idOf(fix[2]), form, wamid });
      const employer = kind === 'employer';
      const what = employer ? 'job (ID: ' + fix[2] + ')' : 'profile (ID: ' + fix[2] + ')';
      const fixBtn = employer ? BTN.fixJob : BTN.fixProfile;
      if (!r.found) return reply(bot, s, phone, 'We could not find that ' + (employer ? 'job' : 'profile') + ' on your number.' + SIGN, [BTN.employer, BTN.seeker], key);
      if (!r.updated) {
        return reply(bot, s, phone, 'No details were filled in, so nothing changed on your ' + what + '.' +
          ((r.missing || []).length ? '\n\nStill missing: ' + r.missing.join(', ') + '.' : '') +
          '\n\nTap *' + fixBtn.title + '* to try again.' + SIGN, [fixBtn], key);
      }
      const miss = r.missing || [];
      const n = Number(r.updated) || 0;
      const body = '✅ Updated your ' + what + ' — ' + n + ' detail' + (n === 1 ? '' : 's') + ' saved.' +
        (miss.length ? '\n\nStill missing: ' + miss.join(', ') + '.' : '\n\nAll the required details are complete. 🎉') + SIGN;
      return reply(bot, s, phone, body, employer
        ? [miss.length ? BTN.fixJob : null, r.live ? BTN.matchedCands : BTN.post]
        : [miss.length ? BTN.fixProfile : null, BTN.matchedJobs], key);
    }
    const keys = Object.keys(form || {});
    const employer = /^employer-/.test(t) || (!/^seeker-/.test(t) && keys.includes('job_title') && !keys.includes('seeker_name'));
    if (employer) {
      const r = await api('/wa-job/employer', { phone, form, wamid });
      if (r.posted) {
        await reply(bot, s, phone, liveText(r.title, r.jobId, r.cost, r.balance), [BTN.matchedCands, BTN.fixJob], key);
      } else if ((r.missing || []).length) {
        await reply(bot, s, phone, missingText('✅ Saved your job (ID ' + r.jobId + ') as a draft.', r.missing, r.needPoints, r.cost, r.balance),
          Number(r.needPoints) > 0 ? [BTN.fixJob, BTN.points] : [BTN.fixJob], key);
      } else if (Number(r.needPoints) > 0) {
        await reply(bot, s, phone, needPointsText('✅ Saved your job (ID ' + r.jobId + ') as a draft.', r.cost, r.balance), [BTN.points, BTN.fixJob], key);
      } else {
        await reply(bot, s, phone, '✅ Saved your job (ID ' + r.jobId + ') as a draft. Tap *Post my job* to make it live.' + SIGN, [BTN.post, BTN.fixJob], key);
      }
      bot.say('pj employer form from ' + phone + ' -> job #' + r.jobId + (r.posted ? ' (posted)' : ' (draft)'));
      return;
    }
    const r = await api('/wa-job/seeker', { phone, form, wamid });
    const miss = r.missing || [];
    await reply(bot, s, phone, '✅ Thank you! Your job seeker profile is saved on Pondy Job (Profile ID: ' + r.userId + ').' +
      (miss.length ? '\n\nStill needed: ' + miss.join(', ') + ' — tap *Fix my profile* to add them.' : '\n\nWe will send you matching jobs. 🎉') + SIGN,
      [BTN.matchedJobs, BTN.fixProfile], key);
    bot.say('pj seeker form from ' + phone + ' -> profile #' + r.userId);
  }

  // ── events from Pondy Job's backend: points paid, job posted, app choice ───
  async function sendRoleTemplate(bot, s, phone10, role, key) {
    // 'both' = the app / website pop-up was closed without choosing: one message
    // with Employer + Job seeker buttons. No default ids: set them in .env.
    const tid = String((role === 'employer' ? process.env.PJ_ROLE_EMPLOYER_TEMPLATE_ID
      : role === 'seeker' ? process.env.PJ_ROLE_SEEKER_TEMPLATE_ID
        : process.env.PJ_ROLE_BOTH_TEMPLATE_ID) || '').trim();
    if (!tid) { await bot.mark(key, 'skipped', 'pj ' + role + ' template not configured'); return { sent: false }; }
    const n91 = U.key91(phone10);
    if (!/^91\d{10}$/.test(n91)) { await bot.mark(key, 'failed', 'bad number'); return { sent: false }; }
    if (await blocks.isBlocked(n91)) { await bot.mark(key, 'blocked', 'number asked us to stop'); return { sent: false }; }
    const r = await sg.request('POST', '/send/campaign', {
      templateId: tid, apiCode: s.apiCode, campaignName: 'pjapprole' + role + U.istCompact().replace(/\D/g, ''), phoneNumbers: [n91],
    }, 60, s);
    const d = (r.data && typeof r.data === 'object') ? r.data : null;
    const ok = sg.ok(r) && !(d && (d.error || d.errors || d.success === false));
    await bot.mark(key, ok ? 'sent' : 'failed', '[pj template ' + role + '] HTTP ' + r.code + ' ' + String(r.body || r.error || '').replace(/\s+/g, ' ').slice(0, 300));
    return { sent: ok };
  }

  async function events(bot, s, setBrand) {
    const r = await api('/wa-job/events', {});
    const done = [];
    for (const e of (r.events || [])) {
      const key = 'pj:evt:' + e.id;
      const phone = U.key91(e.phone);
      done.push(e.id);
      if (!(await bot.claim(key, phone, 'pj event ' + e.type))) continue;
      try {
        if (setBrand) await setBrand(phone, 'job');
        const d = e.data || {};
        if (e.type === 'points') {
          if (d.status === 'paid') {
            await reply(bot, s, phone, '✅ Payment received — ' + d.planName + ' (' + d.money + ').\n\n🪙 ' + num(d.points) +
              ' points added — balance ' + num(d.balance) + ' points.' + SIGN,
            d.kind === 'employer' ? [BTN.post] : d.kind === 'seeker' ? [BTN.matchedJobs] : [BTN.post, BTN.matchedJobs], key);
            if (kit.hooks && kit.hooks.paid) await kit.hooks.paid(phone, 'job', 'points ' + d.planName + ' ' + d.money);   // the AI agent: lead won
          } else {
            await reply(bot, s, phone, '❌ Your payment for ' + d.planName + ' (' + d.money + ') did not go through.\n\nNo money was taken. Tap *Buy points* to try again.' + SIGN,
              [BTN.points], key);
            if (kit.hooks && kit.hooks.payFailed) await kit.hooks.payFailed(phone, 'job', 'points ' + d.planName + ' ' + d.money);
          }
        } else if (e.type === 'job_posted') {
          await reply(bot, s, phone, '✅ Your job *' + (d.title || 'job') + '* (ID ' + d.jobId + ') is now live on Pondy Job 🎉 — balance ' + num(d.balance) + ' points.' + SIGN,
            [BTN.matchedCands, BTN.fixJob], key);
        } else if (e.type === 'role') {
          await sendRoleTemplate(bot, s, e.phone, d.role === 'seeker' ? 'seeker' : d.role === 'both' ? 'both' : 'employer', key);
        } else {
          await bot.mark(key, 'skipped', 'unknown pj event ' + e.type);
        }
      } catch (err) {
        bot.say('  pj event ' + e.type + ' failed: ' + err.message);
        await bot.mark(key, 'failed', err.message);
      }
    }
    if (done.length) await api('/wa-job/events/ack', { ids: done });
    return done.length;
  }

  return { BTN, api, welcome, moreMenu, flowMsg, sendWelcome, tap, isJobForm, submission, events };
};
