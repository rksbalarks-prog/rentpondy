// WhatsApp AI Agent (owner, 15 Dec 2026: "same like PM, exact, in RP, PP, PJ").
// Collections of the AI sales agent that talks on the SHARED WhatsApp number for
// Rent Pondy, Pondy Property and Pondy Job (engine/aiAgent.js). Own sg_ai_*
// collections only — nothing existing is changed.

const mongoose = require('mongoose');
const { Schema } = mongoose;
const model = (name, schema, coll) => mongoose.models[name] || mongoose.model(name, schema, coll);

// The settings: one document { key: 'main' }. Per business a mode:
//   off    the AI never talks for this business (the bot answers as before)
//   pilot  only the numbers in `pilot` (testing)
//   leads  every lead it picks itself (WhatsApp registrations, payments that did
//          not finish, staff requests) until they pay or say stop — like PM
const BrandCfg = {
  mode:  { type: String, default: 'off' },      // off | pilot | leads
  pilot: { type: String, default: '' },         // comma / space separated numbers
  statusTemplateId: { type: String, default: '' }, // approved UTILITY template: {{1}} account, {{2}} status, {{3}} date
  // mode 'app' (owner, 18 Dec 2026): the AI starts with app / website users - new sign-ups,
  // recent visitors, the most active (engine/appUsers.js) - and talks to nobody else.
  appTemplateId: { type: String, default: '' },  // {rp|pp}_app_help: {{1}} first name, staff number in the text
  appPerDay:     { type: Number, default: 15 },  // app users the AI starts with per day
};
const SettingsSchema = new Schema({
  key:        { type: String, unique: true, default: 'main' },
  model:      { type: String, default: 'gpt-5.4-mini' },
  priceIn:    { type: Number, default: 0.75 },   // USD per 1M input tokens
  priceOut:   { type: Number, default: 4.5 },    // USD per 1M output tokens
  reasoning:  { type: String, default: 'low' },
  dailyUsd:   { type: Number, default: 1 },      // all three businesses together
  followups:  { type: Boolean, default: true },
  leadsPerDay:     { type: Number, default: 20 },  // per business
  templatesPerDay: { type: Number, default: 60 },  // all three together
  // Rent Pondy / Pondy Property staff (owner, 18 Dec 2026): the number customers are told to call
  // or WhatsApp, and who gets the lead report + ready-to-pay alerts.
  staffPhone:       { type: String, default: '918122714364' },
  reportTemplateId: { type: String, default: '' },     // staff_lead_report
  leadCopyPhones:   { type: String, default: '' },     // also get every assigned lead (comma separated); the AI never gives these to customers
  assignTemplateId: { type: String, default: '' },     // staff_lead_assigned (6 values)
  alertTemplateId:  { type: String, default: '' },     // staff_hot_lead
  reportHours:      { type: String, default: '10,18' }, // India time
  rent: BrandCfg,
  pp:   BrandCfg,
  job:  BrandCfg,
  updatedBy:  { type: String, default: '' },
}, { timestamps: true });

// Every line of the AI's conversations (and its cost).
const ChatSchema = new Schema({
  phone:     { type: String, index: true },   // 91XXXXXXXXXX
  brand:     { type: String, default: '' },   // rent | pp | job
  role:      { type: String },                // user | assistant | tool | event | error | draft
  content:   { type: String, default: '' },
  wamid:     { type: String, default: '' },   // an inbound line's message id (never saved twice)
  model:     { type: String, default: '' },
  inTokens:  { type: Number, default: 0 },
  outTokens: { type: Number, default: 0 },
  costUsd:   { type: Number, default: 0 },
}, { timestamps: true });
ChatSchema.index({ phone: 1, createdAt: -1 });
ChatSchema.index({ createdAt: -1 });
ChatSchema.index({ wamid: 1 }, { unique: true, partialFilterExpression: { wamid: { $type: 'string', $gt: '' } } });

// One card per lead the AI works, until won (paid) or lost (stop / not interested).
const LeadSchema = new Schema({
  phone:     { type: String, index: true },
  brand:     { type: String, index: true },
  name:      { type: String, default: '' },
  refId:     { type: String, default: '' },     // listing / request / job id it is about
  stage:     { type: String, default: 'new' },  // new | template | waiting | contacted | talking | interested | will_pay | pay_sent | won | lost
  source:    { type: String, default: '' },     // wa_reg: … | pay_failed: … | assist <kind> #<id> | manual start | pilot
  summary:   { type: String, default: '' },     // the AI's notes (record_outcome) + staff request
  objection: { type: String, default: '' },
  followN:   { type: Number, default: 0 },
  nextFollowAt:  { type: Date, default: null },
  lastContactAt: { type: Date, default: null },
  startedAt: { type: Date, default: Date.now },
  closedAt:  { type: Date, default: null },
  outcome:   { type: String, default: '' },     // paid | not_interested | stopped | gone | brand_switch | assist | no_template
  lastOptions: { type: [String], default: [] }, // the tap answers of the AI's last ask_with_options
  // given to the staff (owner, 18 Dec 2026): 'int' = likely to convert, 'pay' = said they will pay
  assignedAt: { type: Date, default: null },
  assignedTo: { type: String, default: '' },
  assignedAs: { type: String, default: '' },
}, { timestamps: true });
LeadSchema.index({ phone: 1, closedAt: 1 });
LeadSchema.index({ closedAt: 1, nextFollowAt: 1 });
LeadSchema.index({ brand: 1, startedAt: -1 });

// Follow-ups the AI booked (schedule_followup) and the no-reply chain ([chainN]).
const FollowupSchema = new Schema({
  phone:  { type: String, index: true },
  brand:  { type: String, default: '' },
  dueAt:  { type: Date, index: true },
  note:   { type: String, default: '' },
  status: { type: String, default: 'due', index: true },  // due | sent | failed | skipped | cancelled | replied | window | stopped
  doneAt: { type: Date, default: null },
}, { timestamps: true });

// AI Training: what the owner teaches it ("when they say X, answer like Y").
const LessonSchema = new Schema({
  brand:     { type: String, default: 'all' },   // all | rent | pp | job
  kind:      { type: String, default: 'rule' },  // rule | example
  situation: { type: String, default: '' },
  reply:     { type: String, default: '' },
  active:    { type: Boolean, default: true },
  createdBy: { type: String, default: '' },
}, { timestamps: true });

// My Assistance: a staff member asks the AI to help one customer.
const AssistSchema = new Schema({
  brand:  { type: String, index: true },
  phone:  { type: String, default: '' },
  name:   { type: String, default: '' },
  kind:   { type: String, default: 'other' },
  note:   { type: String, default: '' },
  status: { type: String, default: 'queued', index: true },   // queued | started | failed | cancelled
  result: { type: String, default: '' },
  leadId: { type: String, default: '' },
  createdByName: { type: String, default: '' },
  startedAt: { type: Date, default: null },
}, { timestamps: true });

module.exports = {
  SgAiSettings: model('SgAiSettings', SettingsSchema, 'sg_ai_settings'),
  SgAiChat:     model('SgAiChat', ChatSchema, 'sg_ai_chat'),
  SgAiLead:     model('SgAiLead', LeadSchema, 'sg_ai_lead'),
  SgAiFollowup: model('SgAiFollowup', FollowupSchema, 'sg_ai_followup'),
  SgAiLesson:   model('SgAiLesson', LessonSchema, 'sg_ai_lesson'),
  SgAiAssist:   model('SgAiAssist', AssistSchema, 'sg_ai_assist'),
};
