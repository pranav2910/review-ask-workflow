// Generates test/review_test_helper.json: an n8n workflow used ONLY for testing against a real HubSpot test account.
// It lets a test script read and change the demo companies through n8n's saved HubSpot credential,
// so the test never handles the HubSpot key itself. Unpublish or delete it when testing is done.
//
// POST http://localhost:5678/webhook/review-test
//   { "action": "status" }                                  -> every demo company with its review fields
//   { "action": "pick" }                                    -> who the eligibility rules would pick right now, and why not the others
//   { "action": "set", "updates": [{ "name": "...", "properties": { ... } }] }  -> change demo companies by name
//
// Safety: it only ever touches companies whose domain ends in .example.com (the seed data).
// Usage: node test/build_test_helper.mjs
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const eligibility = readFileSync(join(here, '..', 'src', 'eligibility.js'), 'utf8').replace(/^module\.exports.*$/m, '').trim();

const HUBSPOT = 'https://api.hubapi.com/crm/v3/objects/companies';
const PROPS = [
  'name', 'domain', 'renewal_date', 'usage_score', 'last_ticket_csat', 'last_ticket_closed_date', 'open_tickets',
  'review_status', 'last_review_ask_date', 'review_reminder_sent', 'review_contact_email', 'review_contact_first_name',
];
const hubspot = (extra) => ({ authentication: 'predefinedCredentialType', nodeCredentialType: 'hubspotAppToken', options: {}, ...extra });
const node = (name, type, typeVersion, x, y, parameters, extra = {}) => ({
  parameters, name, type, typeVersion, position: [x * 220, y * 180], id: name.toLowerCase().replace(/[^a-z0-9]+/g, '-'), ...extra,
});

const nodes = [
  node('Test request', 'n8n-nodes-base.webhook', 2, 0, 0, { httpMethod: 'POST', path: 'review-test', responseMode: 'responseNode', options: {} },
    { webhookId: '0b0e7c52-3f1d-4d5e-8a43-9c2f6e1d7b20' }),
  node('Get demo companies', 'n8n-nodes-base.httpRequest', 4.2, 1, 0, hubspot({
    method: 'POST', url: `${HUBSPOT}/search`, sendBody: true, specifyBody: 'json',
    jsonBody: JSON.stringify({ filterGroups: [{ filters: [{ propertyName: 'review_status', operator: 'HAS_PROPERTY' }] }], properties: PROPS, limit: 100 }, null, 2),
  })),
  node('Route', 'n8n-nodes-base.code', 2, 2, 0, { mode: 'runOnceForAllItems', jsCode: `${eligibility}

const body = $('Test request').first().json.body || {};
// Only the seed data: every seeded company has a .example.com domain.
const demo = ($input.first().json.results || []).filter((c) => String(c.properties.domain || '').endsWith('.example.com'));

if (body.action === 'set') {
  const byName = new Map(demo.map((c) => [c.properties.name, c]));
  const items = [];
  const unknown = [];
  for (const u of body.updates || []) {
    const c = byName.get(u.name);
    if (c) items.push({ json: { action: 'set', id: c.id, name: u.name, properties: u.properties || {} } });
    else unknown.push(u.name);
  }
  if (unknown.length || !items.length) return [{ json: { action: 'reply', reply: { updated: 0, error: 'unknown or missing company names', unknown } } }];
  return items;
}

if (body.action === 'pick') {
  const today = body.today || $now.toFormat('yyyy-MM-dd');
  const { picked, skipped } = pickEligible(demo.filter((c) => c.properties.review_status === 'none'), today);
  return [{ json: { action: 'reply', reply: { today, picked, skipped } } }];
}

return [{ json: { action: 'reply', reply: { companies: demo.map((c) => ({ id: c.id, ...c.properties })) } } }];` }),
  node('Is a change?', 'n8n-nodes-base.if', 2.2, 3, 0, {
    conditions: {
      options: { caseSensitive: true, leftValue: '', typeValidation: 'loose', version: 2 },
      conditions: [{ id: 'c1', leftValue: '={{ $json.action }}', rightValue: 'set', operator: { type: 'string', operation: 'equals' } }],
      combinator: 'and',
    },
    looseTypeValidation: true, options: {},
  }),
  node('Change company', 'n8n-nodes-base.httpRequest', 4.2, 4, 0, hubspot({
    method: 'PATCH', url: `=${HUBSPOT}/{{ $json.id }}`, sendBody: true, specifyBody: 'json',
    jsonBody: '={{ JSON.stringify({ properties: $json.properties }) }}',
  })),
  node('Summarize changes', 'n8n-nodes-base.code', 2, 5, 0, { mode: 'runOnceForAllItems',
    jsCode: "return [{ json: { reply: { updated: $input.all().length, names: $('Route').all().map((i) => i.json.name) } } }];" }),
  node('Reply', 'n8n-nodes-base.respondToWebhook', 1.1, 6, 0, { respondWith: 'json', responseBody: '={{ JSON.stringify($json.reply) }}', options: {} }),
];

const link = (from, to, output = 0) => [from, to, output];
const connections = {};
for (const [from, to, output] of [
  link('Test request', 'Get demo companies'), link('Get demo companies', 'Route'), link('Route', 'Is a change?'),
  link('Is a change?', 'Change company', 0), link('Change company', 'Summarize changes'), link('Summarize changes', 'Reply'),
  link('Is a change?', 'Reply', 1),
]) {
  connections[from] ??= { main: [] };
  while (connections[from].main.length <= output) connections[from].main.push([]);
  connections[from].main[output].push({ node: to, type: 'main', index: 0 });
}

const workflow = { name: 'Review ask TEST helper (not part of the product)', nodes, connections, active: false, settings: { executionOrder: 'v1' }, pinData: {} };
writeFileSync(join(here, 'review_test_helper.json'), JSON.stringify(workflow, null, 2) + '\n');
console.log(`wrote test/review_test_helper.json (${nodes.length} nodes)`);
