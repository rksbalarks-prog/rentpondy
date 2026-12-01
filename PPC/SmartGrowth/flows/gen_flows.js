// Builds the owner (v3, 2 screens) and tenant (v2) WhatsApp Flow JSON from the
// app's own dropdown lists (/fetch) and Pondicherry area->pincode map, so every
// value a WhatsApp user picks is a value the admin forms accept.
const fs = require('fs');
const path = require('path');
const DIR = __dirname;

const fetched = JSON.parse(fs.readFileSync(path.join(DIR, 'fetch.json'), 'utf8'));
const L = fetched.data.reduce((a, x) => { (a[x.field] = a[x.field] || []).push(x.value); return a; }, {});
const AREAS = Object.keys(JSON.parse(fs.readFileSync(path.join(DIR, 'py_area_pin.json'), 'utf8')));

const puduFirst = (arr) => ['Puducherry', ...arr.filter((s) => s !== 'Puducherry')];
const opt = (v) => ({ id: v, title: v.length > 30 ? v.slice(0, 29) + '…' : v });
const opts = (arr) => arr.map(opt);
const dd = (name, label, values) => ({ type: 'Dropdown', name, label, required: false, 'data-source': opts(values) });
const txt = (name, label, inputType, helper) => {
  const o = { type: 'TextInput', name, label, 'input-type': inputType, required: false };
  if (helper) o['helper-text'] = helper;
  return o;
};
const CITIES = ['Pondicherry', 'Villianur', 'Ariyankuppam', 'Bahour', 'Karaikal', 'Mahe', 'Yanam', 'Chennai', 'Other'];
const BUDGET = [
  ['below_5000', 'Below ₹5,000'], ['5000_10000', '₹5,000 - ₹10,000'], ['10000_15000', '₹10,000 - ₹15,000'],
  ['15000_20000', '₹15,000 - ₹20,000'], ['20000_30000', '₹20,000 - ₹30,000'], ['30000_50000', '₹30,000 - ₹50,000'],
  ['above_50000', 'Above ₹50,000'],
];

// ── OWNER v3: two screens ──────────────────────────────────────────────────
const s1 = [
  dd('property_mode', 'Property mode', L.propertyMode),
  dd('property_type', 'Property type', L.propertyType),
  dd('rent_type', 'Rent type', L.rentType),
  txt('rental_amount', 'Rent amount (₹)', 'number'),
  txt('total_area', 'Total area', 'number'),
  dd('area_unit', 'Area unit', L.areaUnit),
  dd('bedrooms', 'Bedrooms', L.bedrooms),
  dd('floor_no', 'Floor', L.floorNo),
  dd('furnished', 'Furnishing', L.furnished),
  dd('available_date', 'Available from', L.availableDate),
];
const s1Names = s1.map((c) => c.name);
const s2 = [
  dd('state', 'State', puduFirst(L.state)),
  dd('district', 'District', L.district),
  dd('city', 'City', CITIES),
  dd('area', 'Area / Locality', [...AREAS, 'Other']),
  txt('pin_code', 'Pin code', 'number', 'Only if your area is not in the list'),
  dd('posted_by', 'Posted by', L.postedBy),
  txt('owner_name', 'Your name', 'text'),
];
const s2Names = s2.map((c) => c.name);

const owner = {
  version: '7.3',
  screens: [
    {
      id: 'OWNER',
      title: 'List your property',
      data: {},
      layout: {
        type: 'SingleColumnLayout',
        children: [
          { type: 'TextHeading', text: 'Property details' },
          { type: 'TextBody', text: 'Fill what you can — nothing is compulsory. Step 1 of 2.' },
          {
            type: 'Form', name: 'owner_details',
            children: [
              ...s1,
              {
                type: 'Footer', label: 'Next',
                'on-click-action': {
                  name: 'navigate',
                  next: { type: 'screen', name: 'OWNER_LOCATION' },
                  payload: Object.fromEntries(s1Names.map((n) => [n, '${form.' + n + '}'])),
                },
              },
            ],
          },
        ],
      },
    },
    {
      id: 'OWNER_LOCATION',
      title: 'Location',
      terminal: true,
      success: true,
      // A number TextInput passes a number: declare it as one (Meta refuses to publish otherwise).
      data: Object.fromEntries(s1.map((c) => [c.name, (c['input-type'] === 'number')
        ? { type: 'number', __example__: 0 } : { type: 'string', __example__: '' }])),
      layout: {
        type: 'SingleColumnLayout',
        children: [
          { type: 'TextHeading', text: 'Location & contact' },
          { type: 'TextBody', text: 'Step 2 of 2. The pin code fills itself from the area. After you submit, we will send you a link to add photos.' },
          {
            type: 'Form', name: 'owner_location',
            children: [
              ...s2,
              {
                type: 'Footer', label: 'Submit',
                'on-click-action': {
                  name: 'complete',
                  payload: Object.assign(
                    Object.fromEntries(s1Names.map((n) => [n, '${data.' + n + '}'])),
                    Object.fromEntries(s2Names.map((n) => [n, '${form.' + n + '}'])),
                  ),
                },
              },
            ],
          },
        ],
      },
    },
  ],
};

// ── TENANT v2: one screen ──────────────────────────────────────────────────
const t = [
  { type: 'Dropdown', name: 'rent_budget', label: 'Rent budget (per month)', required: false,
    'data-source': BUDGET.map(([id, title]) => ({ id, title })) },
  txt('tenant_name', 'Your name', 'text'),
  dd('property_mode', 'Property mode', L.propertyMode),
  dd('property_type', 'Property type', [...L.propertyType, 'Any']),
  dd('rent_type', 'Rent type', L.rentType),
  dd('bedrooms', 'Bedrooms', L.bedrooms),
  dd('floor_no', 'Preferred floor', L.floorNo),
  dd('state', 'State', puduFirst(L.state)),
  dd('area', 'Preferred area', [...AREAS, 'Any']),
  txt('pin_code', 'Pin code', 'number', 'Only if your area is not in the list'),
];
const tenant = {
  version: '7.3',
  screens: [{
    id: 'TENANT',
    title: 'Find a rental',
    terminal: true,
    success: true,
    data: {},
    layout: {
      type: 'SingleColumnLayout',
      children: [
        { type: 'TextHeading', text: 'Find a rental on Rent Pondy' },
        { type: 'TextBody', text: 'Fill what you can — nothing is compulsory. We will call you with matching homes.' },
        {
          type: 'Form', name: 'tenant',
          children: [
            ...t,
            { type: 'Footer', label: 'Submit', 'on-click-action': { name: 'complete',
              payload: Object.fromEntries(t.map((c) => [c.name, '${form.' + c.name + '}'])) } },
          ],
        },
      ],
    },
  }],
};

fs.writeFileSync(path.join(DIR, 'owner_flow_v3.json'), JSON.stringify(owner, null, 1));
fs.writeFileSync(path.join(DIR, 'tenant_flow_v2.json'), JSON.stringify(tenant, null, 1));
console.log('owner v3: screen1', s1Names.length, 'fields, screen2', s2Names.length, 'fields');
console.log('tenant v2:', t.length, 'fields');
for (const [n, f] of [['owner', owner], ['tenant', tenant]]) {
  let max = 0, items = 0;
  JSON.stringify(f, (k, v) => { if (k === 'data-source') { items = Math.max(items, v.length); v.forEach((o) => { max = Math.max(max, o.title.length); }); } return v; });
  console.log(n, '- biggest dropdown:', items, 'items, longest title:', max, 'chars');
}
