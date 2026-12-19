import express from "express";
import axios from "axios";
import cron from "node-cron";
import moment from "moment";
import { createRequire } from "module";

const requireCjs = createRequire(import.meta.url);

const router = express.Router();

// Every WhatsApp here goes by SmartGrowth (SmartGrowth/notify.js). OneMSG was removed on 18 Dec 2026.
const notify = requireCjs("./SmartGrowth/notify.js");
const { requireAdmin } = requireCjs("./utils/adminAuth.js");

const REPORT_RECIPIENT = ["917094422941", "919944244409", "918220437673"];

// ─── Daily Admin Report ──────────────────────────────────────────────────────

const BASE_URL = process.env.REACT_APP_API_URL || process.env.API_URL || "http://localhost:5005/PPC";

// The status lists answer 404 when they are simply empty ("No payments with status ...").
const getList = (url) => axios.get(url).catch((e) => {
  if (e.response && e.response.status === 404) return { data: {} };
  throw e;
});

async function buildDailyReport() {
  const yesterday = moment().subtract(1, "days");
  const yesterdayStart = yesterday.clone().startOf("day");
  const yesterdayEnd = yesterday.clone().endOf("day");
  const dateLabel = yesterday.format("DD-MM-YYYY");

  const isYesterday = (dateStr) => {
    if (!dateStr) return false;
    return moment(dateStr).isBetween(yesterdayStart, yesterdayEnd, undefined, "[]");
  };

  // Parallel fetch
  const [
    loginUsersRes, contactRes, favoriteRes, photoRes, addressRes,
    offersRes, viewedRes, interestRes, calledRes,
    approvedRes, freePlansRes, paidPlansRes,
    baActiveRes, baFreeRes, baPaidRes, allBuyerBillsRes, payuBuyerRes,
    preApprovedRes, allPropsRes, pendingRes, deletedRes, expiredRes,
    pendingBARes, allBARes,
    propPayFailedRes, propPayNowRes, propPayLaterRes,
    tenantPayFailedRes, tenantPayNowRes, tenantPayLaterRes,
    followupPropRes, followupTenantRes,
  ] = await Promise.all([
    getList(`${BASE_URL}/user/alls`),
    getList(`${BASE_URL}/get-all-contact-requests`),
    getList(`${BASE_URL}/get-all-favorite-requests`),
    getList(`${BASE_URL}/all-photo-requests`),
    getList(`${BASE_URL}/get-address-requests-all`),
    getList(`${BASE_URL}/all-offers`),
    getList(`${BASE_URL}/user-get-all-last-views`),
    getList(`${BASE_URL}/get-all-sendinterest`),
    getList(`${BASE_URL}/get-all-contact-sent-properties`),
    getList(`${BASE_URL}/fetch-active-users-datas-all-rent`),
    getList(`${BASE_URL}/fetch-all-free-plans`),
    getList(`${BASE_URL}/fetch-all-paid-plans`),
    getList(`${BASE_URL}/raActive-buyerAssistance-all-plans-rent`),
    getList(`${BASE_URL}/buyer-bills/free-with-assistance-rent`),
    getList(`${BASE_URL}/buyer-bills/non-free-with-assistance-rent`),
    getList(`${BASE_URL}/buyer-bills-rent`),
    getList(`${BASE_URL}/payments-with-plan/paid-buyer`),
    getList(`${BASE_URL}/properties/pre-approved-all-rent`),
    getList(`${BASE_URL}/fetch-alls-datas-all`),
    getList(`${BASE_URL}/properties/pending-rent`),
    getList(`${BASE_URL}/properties/deleted-rent`),
    getList(`${BASE_URL}/all-expired-properties`),
    getList(`${BASE_URL}/fetch-buyerAssistance-pending-rent`),
    getList(`${BASE_URL}/fetch-buyer-assistance-rent`),
    getList(`${BASE_URL}/payments/pay-failed`),
    getList(`${BASE_URL}/payments/pay-now`),
    getList(`${BASE_URL}/payments/pay-later`),
    getList(`${BASE_URL}/payments-with-plan/pay-failed-buyer`),
    getList(`${BASE_URL}/payments-with-plan/pay-now-buyer`),
    getList(`${BASE_URL}/payments-with-plan/pay-later-buyer`),
    getList(`${BASE_URL}/followup-list`),
    getList(`${BASE_URL}/followup-list-buyer`),
  ]);

  // Yesterday's Actions
  const contactData = contactRes.data.contactRequestsData || [];
  const favoriteData = favoriteRes.data.favoriteRequestsData || [];
  const photoData = Array.isArray(photoRes.data) ? photoRes.data : [];
  const addressData = addressRes.data.requests || [];
  const offersData = offersRes.data.offers || [];
  const viewedData = Array.isArray(viewedRes.data) ? viewedRes.data : [];
  const interestData = interestRes.data.interestRequestsData || [];
  const calledData = calledRes.data.success ? (calledRes.data.properties || []) : [];

  const contactCount = contactData.reduce((sum, i) => sum + (i.contactRequestedUserPhoneNumbers || []).filter(r => isYesterday(r.date)).length, 0);
  const favoriteCount = favoriteData.filter(i => isYesterday(i.updatedAt || i.createdAt)).length;
  const photoCount = photoData.filter(i => isYesterday(i.createdAt)).length;
  const addressCount = addressData.filter(i => isYesterday(i.createdAt)).length;
  const offerCount = offersData.filter(i => isYesterday(i.createdAt)).length;
  const viewedCount = viewedData.filter(i => isYesterday(i.createdAt || i.viewedAt)).length;
  const interestCount = interestData.filter(i => isYesterday(i.createdAt)).length;
  const calledCount = calledData.filter(i => isYesterday(i.contactedAt)).length;

  // Login Summary (deduplicated by phone)
  const allUsersRaw = loginUsersRes.data?.data && Array.isArray(loginUsersRes.data.data) ? loginUsersRes.data.data : [];
  const userMap = new Map();
  allUsersRaw.forEach((u) => {
    const phone = u.phone || "";
    if (!phone) return;
    const existing = userMap.get(phone);
    if (!existing) { userMap.set(phone, u); return; }
    const pri = (s) => (s === "verified" ? 2 : s === "pending" ? 1 : 0);
    if (pri(u.otpStatus) > pri(existing.otpStatus)) { userMap.set(phone, u); return; }
    if (pri(u.otpStatus) === pri(existing.otpStatus)) {
      const ed = existing.loginDate ? new Date(existing.loginDate) : null;
      const cd = u.loginDate ? new Date(u.loginDate) : null;
      if ((!ed && cd) || (ed && cd && cd > ed)) userMap.set(phone, u);
    }
  });
  const allUsers = Array.from(userMap.values());
  const totalUnreported = allUsers.filter(u => !["seller", "buyer", "visitor"].includes(u.remarks)).length;
  const totalConvPending = allUsers.filter(u => !u.conversionStatus || u.conversionStatus === "pending").length;
  const yesterdayUsers = allUsers.filter(u => isYesterday(u.loginDate));
  const reportedCount = yesterdayUsers.filter(u => ["seller", "buyer", "visitor"].includes(u.remarks)).length;
  const unreportedCount = yesterdayUsers.length - reportedCount;
  const ownerCount = yesterdayUsers.filter(u => u.remarks === "seller").length;
  const tenantLoginCount = yesterdayUsers.filter(u => u.remarks === "buyer").length;
  const visitorCount = yesterdayUsers.filter(u => u.remarks === "visitor").length;
  const convPaid = yesterdayUsers.filter(u => u.conversionStatus === "paid").length;
  const convFree = yesterdayUsers.filter(u => u.conversionStatus === "free").length;
  const convPending = yesterdayUsers.filter(u => !u.conversionStatus || u.conversionStatus === "pending").length;

  // Property (Approved) yesterday
  const approvedData = Array.isArray(approvedRes.data?.users) ? approvedRes.data.users : [];
  const freePlansData = Array.isArray(freePlansRes.data?.data) ? freePlansRes.data.data : [];
  const paidPlansData = Array.isArray(paidPlansRes.data?.data) ? paidPlansRes.data.data : [];
  const freeRentIds = new Set();
  freePlansData.forEach(item => {
    if (Array.isArray(item.properties)) {
      item.properties.forEach(p => { if (p.rentId) freeRentIds.add(p.rentId); });
    }
  });
  const paidRentIds = new Set();
  paidPlansData.forEach(item => {
    if (Array.isArray(item.properties)) {
      item.properties.forEach(p => { if (p.rentId) paidRentIds.add(p.rentId); });
    }
  });
  const yesterdayApproved = approvedData.filter(i => isYesterday(i.createdAt));
  const freeProps = yesterdayApproved.filter(i => freeRentIds.has(i.rentId) && !paidRentIds.has(i.rentId)).length;
  const paidProps = yesterdayApproved.filter(i => paidRentIds.has(i.rentId)).length;

  // Tenant Assistance yesterday
  const baActiveData = baActiveRes.data?.data || [];
  const baFreeIds = new Set((baFreeRes.data.data || []).map(i => i.buyerAssistance?.Ra_Id).filter(Boolean));
  const baPaidIds = new Set((baPaidRes.data.data || []).map(i => i.buyerAssistance?.Ra_Id).filter(Boolean));
  (payuBuyerRes.data.data || []).forEach(p => { if (p.Ra_Id) baPaidIds.add(p.Ra_Id); });
  (allBuyerBillsRes.data?.data || []).forEach(bill => {
    const raId = bill.Ra_Id;
    if (raId && !baFreeIds.has(raId) && !baPaidIds.has(raId)) {
      if (bill.paymentType?.toLowerCase() === "free") baFreeIds.add(raId);
      else baPaidIds.add(raId);
    }
  });
  const yesterdayBA = baActiveData.filter(i => {
    if (i.isDeleted) return false;
    return isYesterday(i.createdAt) || isYesterday(i.planDetails?.planCreatedAt) || isYesterday(i.updatedAt);
  });
  const baFreeCount = yesterdayBA.filter(i => baFreeIds.has(i.Ra_Id) && !baPaidIds.has(i.Ra_Id)).length;
  const baPaidCount = yesterdayBA.filter(i => baPaidIds.has(i.Ra_Id)).length;

  // Property Status (total counts)
  const preApprovedUsers = preApprovedRes.data.users || [];
  const allPropsData = allPropsRes.data.users || [];
  const expiredFromAll = allPropsData.filter(p => p.status === "expired");
  const mergedPre = new Map();
  preApprovedUsers.forEach(p => mergedPre.set(p.rentId, p));
  expiredFromAll.forEach(p => { if (!mergedPre.has(p.rentId)) mergedPre.set(p.rentId, p); });
  const pendingUsers = (pendingRes.data.users || []);
  const deletedUsers = (deletedRes.data.data || []).filter(p => p.status === "delete");
  const expiredPlans = expiredRes.data.expiredPlans || [];
  const pendingBAActive = (pendingBARes.data?.data || []).filter(i => !i.isDeleted);
  const deletedBA = (allBARes.data?.data || []).filter(i => i.isDeleted === true);

  // Payment Counts
  const propFailed = (propPayFailedRes.data.payments || propPayFailedRes.data.data || []).filter(p => p.payustatususer !== "paid").length;
  const propNow = (propPayNowRes.data.payments || propPayNowRes.data.data || []).filter(p => p.payustatususer !== "paid").length;
  const propLater = (propPayLaterRes.data.payments || propPayLaterRes.data.data || []).filter(p => p.payustatususer !== "paid").length;
  const tPayFailed = (tenantPayFailedRes.data.data || []).length;
  const tPayNow = (tenantPayNowRes.data.data || []).length;
  const tPayLater = (tenantPayLaterRes.data.data || []).length;

  // Follow-up Counts
  const propFollowups = (Array.isArray(followupPropRes.data?.data) ? followupPropRes.data.data : []).length;
  const tenantFollowups = (Array.isArray(followupTenantRes.data?.data) ? followupTenantRes.data.data : []).length;

  // rp_office_daily_summary: {{1}} date, {{2}} logins, {{3}} actions, {{4}} listings + requests, {{5}} payments + follow-ups
  return [
    dateLabel,
    `${yesterdayUsers.length} (reported ${reportedCount}, unreported ${unreportedCount}; owner ${ownerCount}, tenant ${tenantLoginCount}, visitor ${visitorCount}; paid ${convPaid}, free ${convFree}, pending ${convPending})`,
    `contact viewed ${contactCount}, interest ${interestCount}, called ${calledCount}, offers ${offerCount}, favourites ${favoriteCount}, photo requests ${photoCount}, address requests ${addressCount}, properties viewed ${viewedCount}`,
    `properties created ${yesterdayApproved.length} (free ${freeProps}, paid ${paidProps}), tenants created ${yesterdayBA.length} (free ${baFreeCount}, paid ${baPaidCount}). Totals: pre-approved ${mergedPre.size}, pending ${pendingUsers.length}, deleted ${deletedUsers.length}, expired ${expiredPlans.length}; tenant pending ${pendingBAActive.length}, deleted ${deletedBA.length}; logins unreported ${totalUnreported}, conversion pending ${totalConvPending}`,
    `property failed ${propFailed}, pay now ${propNow}, pay later ${propLater}; tenant failed ${tPayFailed}, pay now ${tPayNow}, pay later ${tPayLater}; follow-ups: property ${propFollowups}, tenant ${tenantFollowups}`,
  ];
}

async function fetchAndSendDailyReport() {
  const params = await buildDailyReport();
  const out = [];
  for (const number of REPORT_RECIPIENT) {
    const r = await notify.send("rp_office_daily_summary", number, params, { campaign: "RP daily office report", max: 350 });
    console.log(`[${new Date().toISOString()}] Daily report to ${number}: ${r.ok ? "sent" : "NOT sent - " + r.error}`);
    out.push({ to: number, ok: r.ok, error: r.error });
  }
  return out;
}

// Schedule daily at 8:00 AM IST
cron.schedule("0 8 * * *", async () => {
  console.log(`[${new Date().toISOString()}] Cron triggered - sending daily report...`);
  try {
    await fetchAndSendDailyReport();
  } catch (err) {
    console.error(`[${new Date().toISOString()}] Cron report error:`, err.message);
    if (err.response) console.error("Response status:", err.response.status);
    if (err.code) console.error("Error code:", err.code);
  }
}, { timezone: "Asia/Kolkata" });

console.log("Daily Admin Report scheduled at 8:00 AM IST -> " + REPORT_RECIPIENT);
console.log("API BASE_URL =", BASE_URL);

// ─── Routes ──────────────────────────────────────────────────────────────────

// nginx sets these on all public traffic: such a call needs the admin login, a local curl does not.
const adminOrLocal = (req, res, next) =>
  (req.headers["x-real-ip"] || req.headers["x-forwarded-for"]) ? requireAdmin(req, res, next) : next();

// Send yesterday's report: curl http://localhost:5005/PPC/rent-yesterday-report   (?dry=1 = only show it)
router.get("/rent-yesterday-report", adminOrLocal, async (req, res) => {
  try {
    if (req.query.dry) return res.json({ success: true, params: await buildDailyReport() });
    const sent = await fetchAndSendDailyReport();
    res.json({ success: sent.some((x) => x.ok), sent });
  } catch (err) {
    console.error("rent-yesterday-report failed:", err.message);
    res.status(500).json({ error: err.message });
  }
});

// The admin panel's fixed texts -> their approved template; null = something a staff member typed.
function adminTextTemplate(text) {
  const t = String(text || "");
  const g = (re) => { const m = t.match(re); return m ? m[1].replace(/[*⚡]/g, "").trim() : ""; };
  const hello = firstName(g(/Hello ([^!,\n]+)[!,]/));
  if (/YOUR PROPERTY ADDED SUCCESSFULLY/i.test(t)) {
    const id = g(/Rent ID:\*?\s*[^\d\n]*(\d+)/);
    if (id) return ["rent_listing_added", [firstName(g(/Name:\s*([^\n]+)/)), id, tv(g(/City:\s*([^\n]+)/)), tplDate()]];
  }
  if (/successfully listed on Rent Pondy/i.test(t)) return ["rp_ai_update", ["Rent Pondy account", "Your property was added to Rent Pondy.", tplDate()]];
  if (/Tenant Assistance request has been submitted/i.test(t)) {
    const beds = g(/Bedrooms:\s*([^\n]+)/);
    const ref = [/^\d+$/.test(beds) ? beds + " BHK" : "", tv(g(/Property Type:\s*([^\n]+)/), "")].filter(Boolean).join(" ") || "Rental request";
    return ["rent_requirement_added", [hello, ref, tv(g(/Location:\s*([^\n]+)/)), tplDate()]];
  }
  if (/Property Match Alert/i.test(t)) return ["rp_match_owner", [hello, tv(g(/Your property \*?\(([^)]+)\)/)), tv(g(/Tenant Contact:\*?\s*([^\n]+)/))]];
  if (/Property Match Found/i.test(t))
    return ["rp_match_tenant", [hello, tv(g(/Property Details:\*?\s*([^\n]+)/)), tv(g(/Property Owner:\*?\s*([^\n]+)/), "Owner"), tv(g(/Owner Contact:\*?\s*([^\n]+)/))]];
  return null;
}

// Admin panel: one WhatsApp message to one number (admin login needed - it can carry any text).
router.post("/send-message", adminOrLocal, async (req, res) => {
  try {
    const { to, message } = req.body || {};
    if (!to || !String(message || "").trim()) return res.status(400).json({ success: false, error: "Missing 'to' or 'message'" });
    const t = adminTextTemplate(message);
    const r = t ? { via: "template", ...(await notify.send(t[0], to, t[1], { campaign: "RP admin " + t[0] })) } : await notify.officeText(to, message);
    if (!r.ok) {
      console.error(`[send-message] ${t ? t[0] : "typed text"} not sent: ${r.error}`);
      return res.status(502).json({ success: false, error: r.error, message: r.error });
    }
    res.json({ success: true, message_status: "Success", via: r.via });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// ─── WhatsApp Message Queue System (v2 — Template Based) ────────────────────
//
// Flow: User Action → POST /queue-message { to, category, data }
//       → Store in queue (FIFO, no priority)
//       → Cron drains queue ONE message at a time
//       → Random delay 30-200s between each send
//       → Pick random template for that category
//       → Fill variables → Send as an approved SmartGrowth template
//
// The existing POST /send-message route is NOT changed.
// ─────────────────────────────────────────────────────────────────────────────

// --- Queue Storage ---
const messageQueue = [];  // { id, to, category, data, addedAt, retries }
const sentLog = [];       // { to, category, sentAt }
let isQueueProcessing = false;
let queueTimer = null;

// --- Config ---
const QUEUE_CONFIG = {
  DELAY_MIN: 30000,       // 30 seconds minimum
  DELAY_MAX: 200000,      // 200 seconds maximum
  MAX_PER_HOUR: 30,       // Global hourly cap
  MAX_PER_NUMBER_PER_HOUR: 3,
  MAX_RETRIES: 3,
  DEDUP_WINDOW_MS: 5 * 60 * 1000,  // 5 min
};

function getRandomDelay() {
  return Math.floor(Math.random() * (QUEUE_CONFIG.DELAY_MAX - QUEUE_CONFIG.DELAY_MIN + 1)) + QUEUE_CONFIG.DELAY_MIN;
}

// --- Sent Log Helpers ---

function trimSentLog() {
  const cutoff = Date.now() - 60 * 60 * 1000;
  while (sentLog.length > 0 && sentLog[0].sentAt < cutoff) sentLog.shift();
}

function canSendTo(to) {
  trimSentLog();
  const cutoff = Date.now() - 60 * 60 * 1000;
  const recent = sentLog.filter(e => e.sentAt > cutoff);
  if (recent.length >= QUEUE_CONFIG.MAX_PER_HOUR) return false;
  if (recent.filter(e => e.to === to).length >= QUEUE_CONFIG.MAX_PER_NUMBER_PER_HOUR) return false;
  return true;
}

function isDuplicate(to, category) {
  const cutoff = Date.now() - QUEUE_CONFIG.DEDUP_WINDOW_MS;
  return sentLog.some(e => e.to === to && e.category === category && e.sentAt > cutoff);
}

// ─── Alert categories the website / app may queue ───────────────────────────

const CATEGORIES = new Set([
  "interest-owner", "interest-user", "contact-owner", "contact-user", "address-owner",
  "address-user", "call-owner", "call-user", "photo-request-owner", "photo-request-user",
  "favorite-owner", "favorite-user", "report-owner", "report-user", "share-owner",
  "share-user", "offer-owner", "offer-user", "property-view-owner", "property-view-user",
  "need-help", "add-property-step", "add-property", "edit-property", "property-removal",
  "property-undo-removal", "buyer-assistance", "tenant-assistance", "upgrade-plan", "contact-view-user",
  "contact-view-owner", "buyer-interest-user", "buyer-interest-owner", "tenant-visit-user", "tenant-visit-owner",
]);

// ─── Queue -> approved SmartGrowth templates (18 Dec 2026) ───────────────────
// Free text cannot reach a number that has not written in 24 h, so every alert is a template:
const TPL = {
  listing: "rent_listing_update",            // {{1}} update, {{2}} Rent ID, {{3}} date
  added:   "rent_listing_added",             // {{1}} name, {{2}} Rent ID, {{3}} area, {{4}} date
  contact: "rent_property_contact_shared",   // {{1}} Rent ID, {{2}} location, {{3}} owner, {{4}} phone
  request: "rent_requirement_added",         // {{1}} name, {{2}} reference, {{3}} area, {{4}} date
  status:  "rp_ai_update",                   // {{1}} account, {{2}} status (a plain fact), {{3}} date
  help:    "rp_help_request",                // {{1}} user, {{2}} Rent ID, {{3}} location, {{4}} owner, {{5}} reason, {{6}} comment
};
// Owner of a listing (Rent ID): rent_listing_update with this line.
const OWNER_UPDATE = {
  "property-view-owner": () => "Your property was viewed by a tenant.",
  "offer-owner": (d) => "A tenant offered a rent of Rs " + tv(d.offerAmount, "-") + " per month.",
  "call-owner": () => "A tenant tried to call you about this property.",
  "address-owner": () => "A tenant asked for the address of this property.",
  "interest-owner": () => "A tenant showed interest in this property.",
  "photo-request-owner": () => "A tenant asked for photos of this property.",
  "contact-owner": () => "A tenant viewed your contact for this property.",
  "favorite-owner": () => "A tenant saved this property to favourites.",
  "share-owner": () => "Your property was shared by a user.",
  "edit-property": () => "Your listing details were updated.",
  "property-removal": () => "Your listing was removed.",
  "property-undo-removal": () => "Your listing was restored.",
  "add-property-step": (d) => "Step " + tv(d.stepNum, "") + " " + tv(d.stepName, "") + " of your listing is complete.",
};
// The owner's number goes only to a user who opened the contact or tapped Call: it is what
// points / plans unlock, so a view, interest or offer must never carry it.
const USER_CONTACT = new Set(["call-user", "contact-user"]);
// rp_ai_update: account line + a plain status line (no offer wording - Meta would re-file it as marketing).
const STATUS = {
  "property-view-user": (d) => ["Rent ID " + tv(d.rentId), "You viewed this property."],
  "interest-user": (d) => ["Rent ID " + tv(d.rentId), "Your interest was sent to the owner."],
  "offer-user": (d) => ["Rent ID " + tv(d.rentId), "Your offer of Rs " + tv(d.offerAmount) + " per month was sent to the owner."],
  "address-user": (d) => ["Rent ID " + tv(d.rentId), "Your address request was sent to the owner."],
  "photo-request-user": (d) => ["Rent ID " + tv(d.rentId), "Your photo request was sent to the owner."],
  "call-user": (d) => ["Rent ID " + tv(d.rentId), "You called the owner of this property."],
  "contact-user": (d) => ["Rent ID " + tv(d.rentId), "You viewed the owner contact of this property."],
  "favorite-user": (d) => ["Rent ID " + tv(d.rentId), "The property was saved to your favourites."],
  "share-user": (d) => ["Rent ID " + tv(d.rentId), "You shared this property."],
  "report-user": (d) => ["Rent ID " + tv(d.rentId), "Your report about this property was received."],
  "report-owner": () => ["Rent Pondy account", "A user reported one of your property listings."],
  "upgrade-plan": (d) => ["Request ID " + tv(d.raId), "Your current plan does not include contact access."],
  "contact-view-user": (d) => ["Request ID " + tv(d.raId), "You viewed the contact of this tenant request."],
  "contact-view-owner": (d) => ["Request ID " + tv(d.raId), "A property owner viewed your contact."],
  "buyer-interest-user": (d) => ["Request ID " + tv(d.raId), "Your interest was sent."],
  "buyer-interest-owner": (d) => ["Request ID " + tv(d.raId), "A user is interested in your request."],
  "tenant-visit-user": (d) => ["Request ID " + tv(d.raId), "You viewed this tenant request."],
  "tenant-visit-owner": (d) => ["Request ID " + tv(d.raId), "A property owner viewed your request."],
};

// A template value: one line, no tabs, no runs of spaces, never empty (Meta refuses all four).
function tv(v, fallback = "-") {
  const s = String(v == null ? "" : v).replace(/N\/A,?\s*/g, "").replace(/[\r\n\t]+/g, " ").replace(/\s{2,}/g, " ").trim();
  return (s || fallback).slice(0, 80);
}
const tplDate = () => moment().utcOffset(330).format("DD MMM YYYY");
const firstName = (n) => tv(n, "there").split(" ")[0];

function templateFor(category, d) {
  const rentId = tv(d.rentId, "");
  if (category === "add-property") {
    if (!rentId || /process/i.test(rentId)) return null;
    return { id: TPL.added, params: [firstName(d.ownerName), rentId, tv(d.city || d.address), tplDate()] };
  }
  if (category === "buyer-assistance" || category === "tenant-assistance") {
    const ref = [d.bedrooms ? tv(d.bedrooms) + " BHK" : "", tv(d.propertyType, "")].filter(Boolean).join(" ") || "Rental request";
    return { id: TPL.request, params: ["there", ref, tv(d.location), tplDate()] };
  }
  if (OWNER_UPDATE[category]) {
    if (!rentId) return null;
    return { id: TPL.listing, params: [OWNER_UPDATE[category](d), rentId, tplDate()] };
  }
  if (category === "need-help")
    return { id: TPL.help, params: [tv(d.userPhone), tv(d.rentId), tv(d.location), tv(d.ownerName), tv(d.reason), String(d.comment || "-")] };
  if (USER_CONTACT.has(category) && rentId) {
    const phone = String(d.ownerPhone || "").replace(/\D/g, "").slice(-10);
    if (/^[6-9]\d{9}$/.test(phone)) return { id: TPL.contact, params: [rentId, tv(d.location), tv(d.ownerName, "Owner"), phone] };
  }
  if (STATUS[category]) {
    const [acc, st] = STATUS[category](d);
    return { id: TPL.status, params: [acc, st, tplDate()] };
  }
  return null;
}

/** One queue entry as its approved template. */
async function sendQueued(entry) {
  const t = templateFor(entry.category, entry.data || {});
  const r = t ? await notify.send(t.id, entry.to, t.params, { campaign: "RP alert " + entry.category })
    : { ok: false, error: "no Rent ID in this alert - no template fits", noRetry: true };
  if (r.ok) return;
  const e = new Error(r.error);
  e.noRetry = !!r.noRetry;
  throw e;
}

// ─── Queue Processor ────────────────────────────────────────────────────────

function startQueueProcessing() {
  if (isQueueProcessing) return;
  processNextInQueue();
}

function processNextInQueue() {
  if (messageQueue.length === 0) {
    isQueueProcessing = false;
    console.log(`[Queue] Empty — stopped. Sent last hour: ${sentLog.length}`);
    return;
  }

  isQueueProcessing = true;
  const delay = getRandomDelay();
  const next = messageQueue[0];

  console.log(`[Queue] Next [${next.category}] to ${next.to} in ${Math.round(delay / 1000)}s (${messageQueue.length} pending)`);

  queueTimer = setTimeout(async () => {
    if (messageQueue.length === 0) { isQueueProcessing = false; return; }

    const entry = messageQueue.shift();

    // Rate limit check
    if (!canSendTo(entry.to)) {
      entry.retries = (entry.retries || 0) + 1;
      if (entry.retries < QUEUE_CONFIG.MAX_RETRIES) {
        messageQueue.push(entry);
        console.log(`[Queue] Rate limited — re-queued [${entry.category}] to ${entry.to} (retry ${entry.retries})`);
      } else {
        console.log(`[Queue] Dropped [${entry.category}] to ${entry.to} after ${QUEUE_CONFIG.MAX_RETRIES} retries`);
      }
      processNextInQueue();
      return;
    }

    // Send
    try {
      await sendQueued(entry);
      sentLog.push({ to: entry.to, category: entry.category, sentAt: Date.now() });
      console.log(`[Queue] ✅ Sent [${entry.category}] to ${entry.to} (${messageQueue.length} left)`);
    } catch (err) {
      console.error(`[Queue] ❌ Failed [${entry.category}] to ${entry.to}:`, err.message);
      entry.retries = (entry.retries || 0) + 1;
      if (!err.noRetry && entry.retries < QUEUE_CONFIG.MAX_RETRIES) {
        messageQueue.push(entry);
        console.log(`[Queue] Re-queued (retry ${entry.retries})`);
      }
    }

    processNextInQueue();
  }, delay);
}

// Safety net cron — restart if stuck
cron.schedule("* * * * *", () => {
  if (messageQueue.length > 0 && !isQueueProcessing) {
    console.log(`[Queue Cron] ${messageQueue.length} pending — restarting`);
    startQueueProcessing();
  }
}, { timezone: "Asia/Kolkata" });

console.log("[Queue] Template-based message queue initialized (30-200s random delay, FIFO, no priority)");

// ─── Queue Routes ───────────────────────────────────────────────────────────

// Frontend calls: POST /queue-message { to, category, data: { ... } }
router.post("/queue-message", (req, res) => {
  try {
    const { to, category, data = {} } = req.body;

    if (!to || !category) {
      return res.status(400).json({ error: "Missing 'to' or 'category'" });
    }

    if (!CATEGORIES.has(category)) {
      return res.status(400).json({ error: `Unknown category: ${category}` });
    }

    // Dedup check
    if (isDuplicate(to, category)) {
      console.log(`[Queue] Duplicate skipped [${category}] to ${to}`);
      return res.json({ queued: false, skipped: true, reason: "duplicate" });
    }

    const entry = {
      id: `${Date.now()}-${Math.random().toString(36).substr(2, 9)}`,
      to,
      category,
      data,
      addedAt: Date.now(),
      retries: 0,
    };

    messageQueue.push(entry); // FIFO — always push to end
    console.log(`[Queue] Added [${category}] to ${to} (position: ${messageQueue.length})`);

    startQueueProcessing();

    res.json({
      queued: true,
      id: entry.id,
      position: messageQueue.length,
      pendingCount: messageQueue.length,
    });
  } catch (err) {
    console.error("[Queue] Error:", err.message);
    res.status(500).json({ error: err.message });
  }
});

// Queue status
router.get("/queue-status", (req, res) => {
  trimSentLog();
  const cutoff = Date.now() - 60 * 60 * 1000;
  const recent = sentLog.filter(e => e.sentAt > cutoff);

  res.json({
    pending: messageQueue.length,
    isProcessing: isQueueProcessing,
    sentLastHour: recent.length,
    hourlyLimitRemaining: QUEUE_CONFIG.MAX_PER_HOUR - recent.length,
    config: QUEUE_CONFIG,
    queue: messageQueue.map(e => ({
      id: e.id, to: e.to, category: e.category,
      waitingSec: Math.round((Date.now() - e.addedAt) / 1000),
      retries: e.retries,
    })),
    recentSends: recent.map(e => ({
      to: e.to, category: e.category,
      agoSec: Math.round((Date.now() - e.sentAt) / 1000),
    })),
  });
});

// Emergency clear
router.delete("/queue-clear", (req, res) => {
  const cleared = messageQueue.length;
  messageQueue.length = 0;
  if (queueTimer) clearTimeout(queueTimer);
  isQueueProcessing = false;
  res.json({ success: true, cleared });
});

// Remove by phone
router.delete("/queue-remove/:phone", (req, res) => {
  const phone = req.params.phone;
  const before = messageQueue.length;
  for (let i = messageQueue.length - 1; i >= 0; i--) {
    if (messageQueue[i].to === phone) messageQueue.splice(i, 1);
  }
  res.json({ success: true, removed: before - messageQueue.length, remaining: messageQueue.length });
});

// List available categories (for debugging)
router.get("/queue-categories", (req, res) => {
  res.json({
    categories: [...CATEGORIES],
  });
});

export default router;
