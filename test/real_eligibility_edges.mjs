// Edge-case test of the eligibility rules against a REAL HubSpot test account, through the n8n test helper.
// It checks that the rules behave the same on data as HubSpot actually stores and returns it.
// Needs: n8n running, the test helper workflow published, and the seed data in HubSpot.
// It changes 15 unused demo companies, checks the result, and puts them back.
// Usage: node test/real_eligibility_edges.mjs
import assert from 'node:assert/strict';

const URL = process.env.REVIEW_TEST_URL || 'http://localhost:5678/webhook/review-test';
const call = async (body) => {
  const res = await fetch(URL, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  if (!res.ok) throw new Error(`helper returned ${res.status}: ${await res.text()}`);
  return res.json();
};

const { companies } = await call({ action: 'status' });
const d = new Date();
const today = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const iso = (n) => new Date(Date.parse(today + 'T00:00:00Z') - n * 86400000).toISOString().slice(0, 10);

// A customer that fails every trigger; each case then changes only what it is testing.
const dull = { review_status: 'none', usage_score: '90', open_tickets: '0', renewal_date: iso(200), last_ticket_closed_date: iso(100), last_ticket_csat: '5', last_review_ask_date: '', review_reminder_sent: 'false' };
const renewed = { ...dull, renewal_date: iso(5) };

// name -> [properties, expected]. expected is a reason regex if picked, or { skip: regex }.
const cases = {
  'Kestrel Aerospace': [{ ...dull, renewal_date: iso(30), usage_score: '70' }, /^renewed 30 days ago, usage 70$/],
  'Pinecrest Schools': [{ ...dull, renewal_date: iso(31) }, { skip: /no recent renewal or good ticket/ }],
  'Marlow Biotech': [{ ...renewed, usage_score: '69' }, { skip: /usage 69 is below 70/ }],
  'Granite Mutual': [{ ...dull, last_ticket_closed_date: iso(7), last_ticket_csat: '4', usage_score: '80' }, /^support ticket closed 7 days ago with CSAT 4\/5, usage 80$/],
  'Driftwood Travel': [{ ...dull, last_ticket_closed_date: iso(8), last_ticket_csat: '5' }, { skip: /no recent renewal or good ticket/ }],
  'Orchard Telecom': [{ ...dull, last_ticket_closed_date: iso(2), last_ticket_csat: '3' }, { skip: /no recent renewal or good ticket/ }],
  'Summit Legal Partners': [{ ...renewed, open_tickets: '2' }, { skip: /2 open ticket/ }],
  'Copperfield Hotels': [{ ...renewed, last_review_ask_date: iso(179) }, { skip: /already asked 179 days ago/ }],
  'Redwood Analytics': [{ ...renewed, last_review_ask_date: iso(180), usage_score: '88' }, /^renewed 5 days ago, usage 88$/],
  'Juniper Pharma': [{ ...renewed, usage_score: '' }, { skip: /usage unknown/ }],
  'Stonegate Realty': [{ ...dull, renewal_date: iso(-5) }, { skip: /no recent renewal or good ticket/ }],
  'Larkspur Software': [{ ...dull, renewal_date: iso(0), usage_score: '100' }, /^renewed today, usage 100$/],
  'Meridian Staffing': [{ ...dull, renewal_date: iso(2), last_ticket_closed_date: iso(1), usage_score: '71' }, /^renewed 2 days ago, usage 71$/],
  'Foxglove Apparel': [{ ...renewed, open_tickets: '', usage_score: '70.5' }, /^renewed 5 days ago, usage 70.5$/],
  'Halcyon Gaming': [{ ...renewed, review_contact_email: 'not-an-email' }, { skip: /no valid contact email/ }],
};

const original = new Map(companies.map((c) => [c.name, c]));
const restoreProps = ['review_status', 'usage_score', 'open_tickets', 'renewal_date', 'last_ticket_closed_date', 'last_ticket_csat', 'last_review_ask_date', 'review_reminder_sent', 'review_contact_email'];
const restore = Object.keys(cases).map((name) => ({ name, properties: Object.fromEntries(restoreProps.map((k) => [k, original.get(name)?.[k] ?? ''])) }));
for (const name of Object.keys(cases)) assert.ok(original.has(name), `seed company missing in HubSpot: ${name}`);

let failed = 0;
try {
  const set = await call({ action: 'set', updates: Object.entries(cases).map(([name, [properties]]) => ({ name, properties })) });
  assert.equal(set.updated, Object.keys(cases).length, JSON.stringify(set));

  // HubSpot's search index can lag a few seconds behind a write, so retry until the picks settle.
  let result;
  for (let attempt = 0; attempt < 10; attempt++) {
    await new Promise((r) => setTimeout(r, 3000));
    result = await call({ action: 'pick' });
    const names = new Set([...result.picked, ...result.skipped].map((x) => x.name));
    const want = Object.entries(cases).filter(([, [, exp]]) => exp instanceof RegExp).length;
    if (Object.keys(cases).every((n) => names.has(n)) && result.picked.filter((p) => cases[p.name]).length === want) break;
  }

  for (const [name, [, expected]] of Object.entries(cases)) {
    const pick = result.picked.find((p) => p.name === name);
    const skip = result.skipped.find((s) => s.name === name);
    let ok;
    let got;
    if (expected instanceof RegExp) { ok = !!pick && expected.test(pick.reason); got = pick ? `picked: ${pick.reason}` : `skipped: ${skip?.why}`; }
    else { ok = !!skip && expected.skip.test(skip.why); got = skip ? `skipped: ${skip.why}` : `picked: ${pick?.reason}`; }
    if (!ok) failed += 1;
    console.log(`${ok ? 'PASS' : 'FAIL'}  ${name.padEnd(22)} ${got}`);
  }

  const usages = result.picked.map((p) => p.usage);
  const sorted = usages.every((u, i) => i === 0 || usages[i - 1] >= u);
  if (!sorted) failed += 1;
  console.log(`${sorted ? 'PASS' : 'FAIL'}  picks are ordered by usage, highest first: ${usages.join(', ')}`);
} finally {
  const back = await call({ action: 'set', updates: restore });
  console.log(`restored ${back.updated} companies to how they were`);
}
if (failed) { console.error(`${failed} check(s) failed`); process.exit(1); }
console.log('all real-HubSpot eligibility checks passed');
