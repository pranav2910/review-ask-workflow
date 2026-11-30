// Runs the eligibility rules against the seed data and checks who is picked and why others are skipped.
// Usage: node test_eligibility.mjs
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const { pickEligible, daysAgo } = createRequire(import.meta.url)('./src/eligibility.js');

// Same shape HubSpot's search API returns: { id, properties } with every value as a string.
const seed = JSON.parse(execFileSync('python3', [join(here, 'seed_hubspot.py'), '--dry-run'], { stdio: ['ignore', 'pipe', 'ignore'] }));
const companies = seed.map((properties, i) => ({
  id: String(1000 + i),
  properties: Object.fromEntries(Object.entries(properties).map(([k, v]) => [k, String(v)])),
}));

// Local calendar date, the same "today" the seed script uses.
const d = new Date();
const now = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const { picked, skipped } = pickEligible(companies, now);
const why = (name) => skipped.find((s) => s.name === name)?.why;

// 1. Exactly the four designed-to-qualify customers are picked, highest usage first.
assert.deepEqual(picked.map((p) => p.name), ['Bluepeak Credit Union', 'Northwind Freight', 'Harborline Insurance', 'Cedar Ridge Health']);
assert.equal(picked[1].reason, 'renewed 12 days ago, usage 86');
assert.equal(picked[2].trigger, 'ticket');
assert.match(picked[2].reason, /CSAT 5\/5/);

// 2. Each exclusion rule fires for its designed case.
assert.match(why('Lumen Payroll'), /open ticket/);
assert.match(why('Atlas Robotics'), /already asked 30 days ago/);
assert.match(why('Fernhill Foods'), /usage 45 is below 70/);
assert.match(why('Quarry Bank'), /no recent renewal or good ticket/);

// 3. Customers already in the program are never asked again.
for (const name of ['Tidewater Logistics', 'Maple Street Media', 'Ironbridge Energy', 'Saffron Retail Group']) {
  assert.match(why(name), /review status is/);
}

// 4. Edge cases.
const base = { review_status: 'none', review_contact_email: 'a@example.com', usage_score: '80', open_tickets: '0' };
const iso = (n) => new Date(Date.parse(now + 'T00:00:00Z') - n * 86400000).toISOString().slice(0, 10);
const one = (props) => pickEligible([{ id: '1', properties: { ...base, ...props } }], now);
assert.equal(one({ renewal_date: iso(30) }).picked.length, 1, 'day 30 is inside the renewal window');
assert.equal(one({ renewal_date: iso(31) }).picked.length, 0, 'day 31 is outside the renewal window');
assert.equal(one({ renewal_date: iso(-5) }).picked.length, 0, 'a future renewal date does not count');
assert.equal(one({ renewal_date: iso(5), last_review_ask_date: iso(180) }).picked.length, 1, 'cooldown ends at 180 days');
assert.equal(one({ renewal_date: iso(5), last_review_ask_date: iso(179) }).picked.length, 0, 'still in cooldown at 179 days');
assert.equal(one({ renewal_date: iso(5), review_contact_email: '' }).picked.length, 0, 'no email, no ask');
assert.equal(one({ renewal_date: iso(5), usage_score: '' }).picked.length, 0, 'unknown usage is not eligible');
assert.equal(one({ last_ticket_closed_date: iso(3), last_ticket_csat: '4' }).picked.length, 1, 'CSAT 4 counts');
assert.equal(one({ last_ticket_closed_date: iso(3), last_ticket_csat: '3' }).picked.length, 0, 'CSAT 3 does not count');
assert.equal(daysAgo(String(Date.parse(iso(4) + 'T00:00:00Z')), now), 4, 'epoch-ms dates work too');
assert.equal(pickEligible(undefined, now).picked.length, 0, 'empty input is safe');
assert.equal(one({ renewal_date: iso(0) }).picked[0].reason, 'renewed today, usage 80', 'a renewal today reads naturally');
assert.equal(one({ renewal_date: iso(1) }).picked[0].reason, 'renewed 1 day ago, usage 80');
assert.match(one({ renewal_date: iso(5), review_contact_email: 'not-an-email' }).skipped[0].why, /no valid contact email/);
assert.equal(one({ renewal_date: iso(5), review_contact_email: ' a@b.co ' }).picked.length, 1, 'spaces around an email are fine');

// 5. Reminders: only the customer asked 7 days ago is due. Asked 2 days ago is too soon.
const { dueForReminder, summarize } = createRequire(import.meta.url)('./src/report.js');
const due = dueForReminder(companies, now, daysAgo);
assert.deepEqual(due.map((c) => c.name), ['Ironbridge Energy']);
assert.equal(due[0].askedDaysAgo, 7);
const reminded = companies.map((c) => ({ ...c, properties: { ...c.properties, review_reminder_sent: 'true' } }));
assert.equal(dueForReminder(reminded, now, daysAgo).length, 0, 'never a second reminder');
const asked = (props) => dueForReminder([{ id: '9', properties: { review_status: 'asked', review_contact_email: 'a@example.com', ...props } }], now, daysAgo).length;
assert.equal(asked({ last_review_ask_date: iso(5) }), 1, 'day 5 is due');
assert.equal(asked({ last_review_ask_date: iso(4) }), 0, 'day 4 is too soon');
assert.equal(asked({ last_review_ask_date: iso(9), review_contact_email: 'not-an-email' }), 0, 'no reminder to an unusable address');
assert.equal(asked({ last_review_ask_date: '' }), 0, 'no ask date, no reminder');
assert.equal(asked({ last_review_ask_date: iso(9), review_status: 'clicked' }), 0, 'someone who clicked is not reminded');

// 6. Report: 2 asked + 1 clicked + 1 reviewed in the seed data.
const totals = summarize(companies);
assert.deepEqual([totals.asked, totals.clicked, totals.reviewed], [4, 2, 1]);
assert.match(totals.text, /Clicked the review link: 2 \(50%\)/);
assert.match(summarize([]).text, /n\/a/, 'no divide by zero when nobody has been asked');

// 7. Email formatting: paragraphs, a labelled link, a three-line signature, and nothing from the draft can inject HTML.
const { formatEmail } = createRequire(import.meta.url)('./src/email.js');
const mail = formatEmail('Hi Jordan,\n\nThanks for renewing <b>with</b> us & staying.', 'http://x.test/c?company=1&a=2', { name: 'Pat Lee', title: 'Customer Success', company: 'Acme Security' });
assert.equal(mail.text, 'Hi Jordan,\n\nThanks for renewing <b>with</b> us & staying.\n\nLeave a review on G2: http://x.test/c?company=1&a=2\n\nThank you,\nPat Lee\nCustomer Success, Acme Security');
assert.match(mail.html, /<p[^>]*>Hi Jordan,<\/p>/);
assert.match(mail.html, /renewing &lt;b&gt;with&lt;\/b&gt; us &amp; staying\./, 'draft text is escaped');
assert.match(mail.html, /<a href="http:\/\/x\.test\/c\?company=1&amp;a=2"[^>]*>Leave a review on G2<\/a>/);
assert.match(mail.html, /Thank you,<br>Pat Lee<br>Customer Success, Acme Security/);
assert.equal((mail.html.match(/<p /g) || []).length, 4, 'greeting, body, link, signature');
assert.match(formatEmail('Hi A,\n\nOne.', 'http://x', { name: 'Pat' }).text, /Thank you,\nPat$/, 'title and company are optional');

console.log(`ok: ${picked.length} picked, ${skipped.length} skipped out of ${companies.length}`);
for (const p of picked) console.log(`  pick  ${p.name}: ${p.reason}`);
