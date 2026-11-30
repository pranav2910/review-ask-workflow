// Generates the importable n8n workflows in workflows/ from the tested rules in src/.
// Usage: node build.mjs
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const src = (file) => readFileSync(join(here, 'src', file), 'utf8').replace(/^module\.exports.*$/m, '').trim();
const eligibility = src('eligibility.js');
const report = src('report.js');
const email = src('email.js');

const HUBSPOT = 'https://api.hubapi.com/crm/v3/objects/companies';
const PROPS = [
  'name', 'renewal_date', 'usage_score', 'last_ticket_csat', 'last_ticket_closed_date', 'open_tickets',
  'review_status', 'last_review_ask_date', 'review_reminder_sent', 'review_contact_email', 'review_contact_first_name',
];

// ---- small helpers -------------------------------------------------------------------------

let col = 0;
const at = (row = 0) => [col++ * 220, row * 180];
// Note: a webhook's webhookId must differ from its path, or n8n's editor replaces the path with a random id on import.
const node = (name, type, typeVersion, position, parameters = {}, extra = {}) => ({
  parameters, name, type, typeVersion, position, id: name.toLowerCase().replace(/[^a-z0-9]+/g, '-'), ...extra,
});
const str = (name, value) => ({ id: `cfg-${name}`, name, value, type: 'string' });

const config = (position, fields) =>
  node('Config', 'n8n-nodes-base.set', 3.4, position, { assignments: { assignments: fields }, options: {} }, {
    notes: 'Edit these values once. Every other node reads them from here.', notesInFlow: true,
  });

const hubspot = (name, position, method, url, body, extra = {}) =>
  node(name, 'n8n-nodes-base.httpRequest', 4.2, position, {
    method, url,
    authentication: 'predefinedCredentialType', nodeCredentialType: 'hubspotAppToken',
    ...(body ? { sendBody: true, specifyBody: 'json', jsonBody: body } : {}),
    options: {},
  }, extra);

const search = (name, position, filter) =>
  hubspot(name, position, 'POST', `${HUBSPOT}/search`,
    JSON.stringify({ filterGroups: [{ filters: [filter] }], properties: PROPS, limit: 100 }, null, 2));

const setProps = (name, position, idExpr, propsExpr, extra) =>
  hubspot(name, position, 'PATCH', `=${HUBSPOT}/{{ ${idExpr} }}`, `={{ JSON.stringify({ properties: ${propsExpr} }) }}`, extra);

const code = (name, position, jsCode, mode = 'runOnceForAllItems') =>
  node(name, 'n8n-nodes-base.code', 2, position, { mode, jsCode });

const condition = (leftValue, operator, rightValue = '') => ({
  conditions: {
    options: { caseSensitive: true, leftValue: '', typeValidation: 'loose', version: 2 },
    conditions: [{ id: 'c1', leftValue, rightValue, operator }],
    combinator: 'and',
  },
  looseTypeValidation: true,
  options: {},
});

const slackChannel = { __rl: true, mode: 'id', value: "={{ $('Config').first().json.slackChannelId }}" };

const gmail = (name, position, from) =>
  node(name, 'n8n-nodes-base.gmail', 2.1, position, {
    sendTo: `={{ ${from}.contactEmail }}`,
    subject: `={{ ${from}.subject }}`,
    emailType: 'html',
    message: `={{ ${from}.emailHtml }}`,
    options: { appendAttribution: false, senderName: "={{ $('Config').first().json.senderName }}" },
  });

// connect('A', 'B') or connect('If node', 'B', 1) for the false branch
const wire = (pairs) => {
  const connections = {};
  for (const [from, to, output = 0] of pairs) {
    connections[from] ??= { main: [] };
    while (connections[from].main.length <= output) connections[from].main.push([]);
    connections[from].main[output].push({ node: to, type: 'main', index: 0 });
  }
  return connections;
};

const workflow = (name, nodes, pairs) => ({ name, nodes, connections: wire(pairs), active: false, settings: { executionOrder: 'v1' }, pinData: {} });

const today = "$now.toFormat('yyyy-MM-dd')";

// ---- 1. Pick and ask -----------------------------------------------------------------------

function pickAndAsk() {
  col = 0;
  const draftPrompt = [
    'You write short review requests for a B2B software company, sent by a customer success manager to one customer.',
    'Write the email body only: a greeting line with the first name, then exactly three plain sentences.',
    'Mention the customer\'s own recent moment (their renewal, or their resolved support ticket) once, naturally.',
    'Ask for an honest review on G2 and say it takes about five minutes. Do not offer any reward or incentive.',
    'No link, no sign-off, no subject line, no placeholders, no markdown. The link and signature are added afterwards.',
  ].join(' ');

  const nodes = [
    node('Every day at 9am', 'n8n-nodes-base.scheduleTrigger', 1.2, [0, 0], { rule: { interval: [{ field: 'days', triggerAtHour: 9 }] } }),
    node('Run manually', 'n8n-nodes-base.manualTrigger', 1, [0, 180]),
    (col = 1, config(at(), [
      str('slackChannelId', 'C0123456789'),
      str('trackingBaseUrl', 'http://localhost:5678/webhook/review-click'),
      str('senderName', 'Your Name'),
      str('senderTitle', 'Customer Success'),
      str('vendorName', 'Acme Security'),
    ])),
    search('Get customers not yet asked', at(), { propertyName: 'review_status', operator: 'EQ', value: 'none' }),
    code('Pick happy customers', at(), `${eligibility}

// HubSpot search results in, one item per picked customer out. Skipped customers are logged with the reason.
const results = $input.first().json.results || [];
const { picked, skipped } = pickEligible(results, ${today});
console.log(\`picked \${picked.length}, skipped \${skipped.length}\`, skipped);
return picked.map((p) => ({ json: p }));`),
    node('Max 10 per day', 'n8n-nodes-base.limit', 1, at(), { maxItems: 10 }),
    node('Draft ask with Claude', 'n8n-nodes-base.httpRequest', 4.2, at(), {
      method: 'POST',
      url: 'https://api.anthropic.com/v1/messages',
      authentication: 'predefinedCredentialType', nodeCredentialType: 'anthropicApi',
      sendHeaders: true,
      headerParameters: { parameters: [
        { name: 'anthropic-version', value: '2026-10-21' },
        { name: 'anthropic-beta', value: 'server-side-fallback-2026-07-01' },
      ] },
      sendBody: true, specifyBody: 'json',
      jsonBody: `={{ JSON.stringify({
  model: 'claude-opus-5-5',
  max_tokens: 4000,
  output_config: { effort: 'low' },
  fallbacks: 'default',
  system: ${JSON.stringify(draftPrompt)},
  messages: [{ role: 'user', content: 'Vendor: ' + $('Config').first().json.vendorName + '\\nCustomer company: ' + $json.name + '\\nFirst name: ' + $json.contactFirstName + '\\nRecent moment: ' + $json.reason }]
}) }}`,
      options: {},
    }, { onError: 'continueRegularOutput', notes: 'If this call fails or is declined, the next node uses a fixed template instead.', notesInFlow: true }),
    code('Build email', at(), `${email}

// Pair Claude's draft with the customer it was written for, then add the tracked link and signature.
const cfg = $('Config').first().json;
const customer = $('Max 10 per day').item.json;

const blocks = Array.isArray($json.content) ? $json.content : [];
const drafted = $json.stop_reason === 'refusal' ? '' : blocks.filter((b) => b.type === 'text').map((b) => b.text).join('').trim();
const template = \`Hi \${customer.contactFirstName},\\n\\nThank you for being a customer of \${cfg.vendorName}. If you have five minutes, an honest review on G2 would help other security teams decide whether we are right for them. We read every one.\`;

const link = \`\${cfg.trackingBaseUrl}?company=\${encodeURIComponent(customer.companyId)}\`;
const formatted = formatEmail(drafted || template, link, { name: cfg.senderName, title: cfg.senderTitle, company: cfg.vendorName });
return {
  json: {
    ...customer,
    draftedBy: drafted ? 'claude' : 'template',
    subject: \`Would you share your experience with \${cfg.vendorName}?\`,
    emailText: formatted.text,
    emailHtml: formatted.html,
  },
};`, 'runOnceForEachItem'),
    // Everyone picked is marked pending up front, before anyone waits in Slack, so a second run cannot pick them again.
    setProps('Mark pending approval', at(), "$json.companyId", "{ review_status: 'pending' }",
      { notes: 'Stops another run from proposing the same customers while these wait in Slack.', notesInFlow: true, onError: 'continueErrorOutput' }),
    code('Keep email data', at(), `// The HubSpot step returns HubSpot records. Hand on the drafted emails instead, with the settings workflow 1b needs.
// Only customers HubSpot confirmed as pending go on. If HubSpot failed for one, they stay "not yet asked" and are picked again next run.
const cfg = $('Config').first().json;
const marked = new Set($input.all().map((item) => String(item.json.id)));
return $('Build email').all()
  .filter((item) => marked.has(String(item.json.companyId)))
  .map((item) => ({ json: { ...item.json, slackChannelId: cfg.slackChannelId, senderName: cfg.senderName } }));`),
    // Each customer gets their own run of workflow 1b, so each Slack message has its own buttons.
    // Inside one run, n8n gives every approval message the same button link, and an old button would approve the next customer.
    node('Start one approval per customer', 'n8n-nodes-base.executeWorkflow', 1.2, at(), {
      source: 'database',
      workflowId: { __rl: true, mode: 'id', value: 'PICK_WORKFLOW_1B_HERE' },
      workflowInputs: { mappingMode: 'defineBelow', value: {}, matchingColumns: [], schema: [], attemptToConvertTypes: false, convertFieldsToString: true },
      mode: 'each',
      options: { waitForSubWorkflow: false },
    }, { notes: 'Pick "Review ask 1b: approve and send" here after importing it.', notesInFlow: true }),
  ];

  return workflow('Review ask 1: pick and ask', nodes, [
    ['Every day at 9am', 'Config'], ['Run manually', 'Config'],
    ['Config', 'Get customers not yet asked'],
    ['Get customers not yet asked', 'Pick happy customers'],
    ['Pick happy customers', 'Max 10 per day'],
    ['Max 10 per day', 'Draft ask with Claude'],
    ['Draft ask with Claude', 'Build email'],
    ['Build email', 'Mark pending approval'],
    ['Mark pending approval', 'Keep email data'],
    ['Keep email data', 'Start one approval per customer'],
  ]);
}

// ---- 1b. Approve and send (one run per customer) --------------------------------------------

function approveAndSend() {
  col = 0;
  const one = "$('One customer from workflow 1').first().json";
  const channel = { __rl: true, mode: 'id', value: `={{ ${one}.slackChannelId }}` };
  const nodes = [
    node('One customer from workflow 1', 'n8n-nodes-base.executeWorkflowTrigger', 1.1, at(), { inputSource: 'passthrough' }),
    node('Ask a human in Slack', 'n8n-nodes-base.slack', 2.3, at(), {
      operation: 'sendAndWait',
      select: 'channel',
      channelId: channel,
      message: `=Review ask for *{{ ${one}.name }}*\nWhy now: {{ ${one}.reason }}\nTo: {{ ${one}.contactEmail }} (drafted by {{ ${one}.draftedBy }})\n\n{{ ${one}.emailText }}`,
      responseType: 'approval',
      approvalOptions: { values: { approvalType: 'double', approveLabel: 'Send it', disapproveLabel: 'Skip' } },
      options: { appendAttribution: false },
    }, { webhookId: '7d3b1f08-52c4-4c1e-b6a9-1e5f0a9c3d42' }),
    node('Approved?', 'n8n-nodes-base.if', 2.2, at(), condition('={{ $json.data.approved }}', { type: 'boolean', operation: 'true', singleValue: true })),
  ];
  const branch = col;
  nodes.push(
    setProps('Mark asked', [branch * 220, 0], `${one}.companyId`,
      `{ review_status: 'asked', last_review_ask_date: ${today}, review_reminder_sent: 'false' }`,
      { notes: 'Written before the email goes out. If sending fails, the customer is never asked twice.', notesInFlow: true, onError: 'continueErrorOutput' }),
    node('Report failed update', 'n8n-nodes-base.slack', 2.3, [(branch + 1) * 220, 360], {
      select: 'channel', channelId: channel,
      text: `={{ ':warning: The review ask to *' + ${one}.name + '* was approved, but HubSpot could not be updated, so the email was NOT sent: ' + ($json.error?.message ?? $json.error ?? 'unknown error') + '. They are still marked pending.' }}`,
      otherOptions: { includeLinkToWorkflow: false },
    }),
    // If the send fails, say so in Slack. The customer stays 'asked', so they are never asked twice.
    {
      ...node('Send review ask', 'n8n-nodes-base.gmail', 2.1, [(branch + 1) * 220, 0], {
        sendTo: `={{ ${one}.contactEmail }}`,
        subject: `={{ ${one}.subject }}`,
        emailType: 'html',
        message: `={{ ${one}.emailHtml }}`,
        options: { appendAttribution: false, senderName: `={{ ${one}.senderName }}` },
      }),
      onError: 'continueErrorOutput',
    },
    node('Report failed send', 'n8n-nodes-base.slack', 2.3, [(branch + 2) * 220, 180], {
      select: 'channel', channelId: channel,
      text: `={{ ':warning: The review ask to *' + ${one}.name + '* was approved but the email did NOT send: ' + ($json.error?.message ?? $json.error ?? 'unknown error') + '. They are marked asked and will not be asked again automatically.' }}`,
      otherOptions: { includeLinkToWorkflow: false },
    }),
    setProps('Mark skipped', [branch * 220, 180], `${one}.companyId`, "{ review_status: 'skipped' }"),
  );

  return workflow('Review ask 1b: approve and send', nodes, [
    ['One customer from workflow 1', 'Ask a human in Slack'],
    ['Ask a human in Slack', 'Approved?'],
    ['Approved?', 'Mark asked', 0], ['Mark asked', 'Send review ask'],
    ['Approved?', 'Mark skipped', 1],
    ['Mark asked', 'Report failed update', 1],
    ['Send review ask', 'Report failed send', 1],
  ]);
}

// ---- 2. Track clicks -----------------------------------------------------------------------

function trackClick() {
  col = 0;
  const id = "$('Review link clicked').first().json.query.company";
  const nodes = [
    node('Review link clicked', 'n8n-nodes-base.webhook', 2, at(), { path: 'review-click', responseMode: 'responseNode', options: {} }, { webhookId: '5f0c2c1e-7a56-4d0b-9f0e-2b1c7d1a9e11' }),
    config(at(), [str('reviewPageUrl', 'https://www.g2.com/')]),
    node('Looks like a company id?', 'n8n-nodes-base.if', 2.2, at(), condition(`={{ String(${id} ?? '') }}`, { type: 'string', operation: 'regex' }, '^[0-9]{1,20}$')),
    hubspot('Get review status', at(), 'GET', `=${HUBSPOT}/{{ ${id} }}?properties=review_status`, null, { onError: 'continueRegularOutput' }),
    node('Was asked, not yet clicked?', 'n8n-nodes-base.if', 2.2, at(), condition("={{ $json.properties?.review_status ?? '' }}", { type: 'string', operation: 'equals' }, 'asked')),
    setProps('Mark clicked', at(), id, "{ review_status: 'clicked' }", { onError: 'continueRegularOutput' }),
    node('Send them to the review page', 'n8n-nodes-base.respondToWebhook', 1.1, at(), {
      respondWith: 'redirect', redirectURL: "={{ $('Config').first().json.reviewPageUrl }}", options: {},
    }, { notes: 'Always redirects, even if HubSpot is down or the id is wrong.', notesInFlow: true }),
  ];
  return workflow('Review ask 2: track clicks', nodes, [
    ['Review link clicked', 'Config'],
    ['Config', 'Looks like a company id?'],
    ['Looks like a company id?', 'Get review status', 0],
    ['Looks like a company id?', 'Send them to the review page', 1],
    ['Get review status', 'Was asked, not yet clicked?'],
    ['Was asked, not yet clicked?', 'Mark clicked', 0],
    ['Was asked, not yet clicked?', 'Send them to the review page', 1],
    ['Mark clicked', 'Send them to the review page'],
  ]);
}

// ---- 3. One reminder -----------------------------------------------------------------------

function reminder() {
  col = 0;
  const nodes = [
    node('Every day at 10am', 'n8n-nodes-base.scheduleTrigger', 1.2, [0, 0], { rule: { interval: [{ field: 'days', triggerAtHour: 10 }] } }),
    node('Run manually', 'n8n-nodes-base.manualTrigger', 1, [0, 180]),
    (col = 1, config(at(), [
      str('trackingBaseUrl', 'http://localhost:5678/webhook/review-click'),
      str('senderName', 'Your Name'),
      str('senderTitle', 'Customer Success'),
      str('vendorName', 'Acme Security'),
    ])),
    search('Get customers already asked', at(), { propertyName: 'review_status', operator: 'EQ', value: 'asked' }),
    code('Who is due one reminder?', at(), `${eligibility}

${report}

${email}

// Asked 5+ days ago, no click, no reminder yet. Each customer gets at most one reminder, ever.
const cfg = $('Config').first().json;
const due = dueForReminder($input.first().json.results || [], ${today}, daysAgo);
return due.map((c) => {
  const body = \`Hi \${c.contactFirstName},\\n\\nA short reminder in case my last note got buried: if you have five minutes, an honest review on G2 would mean a lot to us. This is the only reminder I will send.\`;
  const link = \`\${cfg.trackingBaseUrl}?company=\${encodeURIComponent(c.companyId)}\`;
  const formatted = formatEmail(body, link, { name: cfg.senderName, title: cfg.senderTitle, company: cfg.vendorName });
  return { json: { ...c, subject: \`A quick reminder from \${cfg.vendorName}\`, emailText: formatted.text, emailHtml: formatted.html } };
});`),
    // Only customers HubSpot confirmed as marked get the email. One HubSpot failure does not stop the others,
    // and that customer is simply picked up again on the next run.
    setProps('Mark reminder sent', at(), '$json.companyId', "{ review_reminder_sent: 'true' }", { onError: 'continueErrorOutput' }),
    // One address that fails must not stop the other reminders. That customer is still marked, so they never get two.
    { ...gmail('Send reminder', at(), "$('Who is due one reminder?').item.json"), onError: 'continueRegularOutput' },
  ];
  return workflow('Review ask 3: one reminder', nodes, [
    ['Every day at 10am', 'Config'], ['Run manually', 'Config'],
    ['Config', 'Get customers already asked'],
    ['Get customers already asked', 'Who is due one reminder?'],
    ['Who is due one reminder?', 'Mark reminder sent'],
    ['Mark reminder sent', 'Send reminder'],
  ]);
}

// ---- 4. Weekly report ----------------------------------------------------------------------

function weeklyReport() {
  col = 0;
  const nodes = [
    node('Every Monday at 9am', 'n8n-nodes-base.scheduleTrigger', 1.2, [0, 0], { rule: { interval: [{ field: 'weeks', triggerAtDay: [1], triggerAtHour: 9 }] } }),
    node('Run manually', 'n8n-nodes-base.manualTrigger', 1, [0, 180]),
    (col = 1, config(at(), [str('slackChannelId', 'C0123456789')])),
    search('Get everyone in the program', at(), { propertyName: 'review_status', operator: 'IN', values: ['pending', 'skipped', 'asked', 'clicked', 'reviewed'] }),
    code('Count results', at(), `${report}

return [{ json: summarize($input.first().json.results || []) }];`),
    node('Post summary to Slack', 'n8n-nodes-base.slack', 2.3, at(), {
      select: 'channel', channelId: slackChannel, text: '={{ $json.text }}', otherOptions: { includeLinkToWorkflow: false },
    }),
  ];
  return workflow('Review ask 4: weekly report', nodes, [
    ['Every Monday at 9am', 'Config'], ['Run manually', 'Config'],
    ['Config', 'Get everyone in the program'],
    ['Get everyone in the program', 'Count results'],
    ['Count results', 'Post summary to Slack'],
  ]);
}

// ---- write files ---------------------------------------------------------------------------

mkdirSync(join(here, 'workflows'), { recursive: true });
const files = {
  '1_pick_and_ask.json': pickAndAsk(),
  '1b_approve_and_send.json': approveAndSend(),
  '2_track_click.json': trackClick(),
  '3_one_reminder.json': reminder(),
  '4_weekly_report.json': weeklyReport(),
};
for (const [file, wf] of Object.entries(files)) {
  // Every connection must point at a node that exists.
  const names = new Set(wf.nodes.map((n) => n.name));
  for (const [from, { main }] of Object.entries(wf.connections)) {
    if (!names.has(from)) throw new Error(`${file}: unknown node "${from}"`);
    for (const out of main) for (const c of out) if (!names.has(c.node)) throw new Error(`${file}: unknown node "${c.node}"`);
  }
  writeFileSync(join(here, 'workflows', file), JSON.stringify(wf, null, 2) + '\n');
  console.log(`wrote workflows/${file} (${wf.nodes.length} nodes)`);
}
