# Review-ask workflow (n8n + HubSpot + Claude + Slack)

A working demo of one GTM engineering fix: ask happy customers for a review at the right moment, with a human approving every email, and track who responded.

## Why I built this

Adaptive Security says it protects 500+ enterprise customers. On review sites it has roughly 70 to 110 reviews, while KnowBe4 and Hoxhunt each have roughly 2,300 to 3,700. Security buyers shortlist on G2 and Gartner, and a competitor's comparison page already uses the review count against Adaptive.

If even 20% of 500 customers left a review, the count would roughly double.

Check the live numbers before quoting them. The sources I found disagreed (52 to 109 for Adaptive):
- https://www.g2.com/compare/adaptive-security-vs-knowbe4-security-awareness-training
- https://www.g2.com/compare/adaptive-security-vs-hoxhunt
- https://www.gartner.com/reviews/market/security-awareness-computer-based-training/compare/adaptive-security-vs-knowbe4
- https://www.adaptivesecurity.com/blog/adaptive-raises-series-b

## What is real and what is fake

- **Fake:** every customer. I have no access to Adaptive's CRM, so `seed_hubspot.py` fills a HubSpot test account with 40 made-up companies. Their emails are plus-addresses of my own inbox, so no email can reach a real person.
- **Real:** the workflows, the rules, the HubSpot API calls, the Slack approval, the email, and the click tracking.
- **Not possible from outside:** confirming that a review was actually posted. That needs G2's vendor API, which only the vendor has. In the demo, `reviewed` is set by hand in HubSpot.

## How it works

```mermaid
flowchart LR
  A[Daily 9am] --> B[HubSpot: customers not yet asked]
  B --> C[Rules: pick happy customers]
  C --> D[Max 10 per day]
  D --> E[Claude drafts a 3-sentence ask]
  E --> F[Slack: a person approves or skips, one customer at a time]
  F -- Send it --> G[HubSpot: asked] --> H[Gmail: send]
  F -- Skip --> I[HubSpot: skipped]
  H -.-> J[Customer clicks link] --> K[HubSpot: clicked] --> L[Redirect to review page]
```

Four workflows in `workflows/`:

| File | What it does |
|---|---|
| `1_pick_and_ask.json` | Picks customers, drafts the ask, waits for approval in Slack, sends, updates HubSpot. |
| `2_track_click.json` | Webhook behind the email link. Marks `clicked`, then redirects to the review page. |
| `3_one_reminder.json` | One reminder after 5 days with no click. Never a second one. |
| `4_weekly_report.json` | Monday Slack summary: asked, clicked, reviewed, click rate. |

### Who gets picked

A customer is asked only if all of these are true (`src/eligibility.js`):

- Renewed in the last 30 days, **or** a support ticket closed in the last 7 days with CSAT 4 or 5
- Usage score of 70 or more
- No open tickets
- Never asked before, or last asked more than 180 days ago

Each pick carries its reason (for example "renewed 12 days ago, usage 86"), which the reviewer sees in Slack.

### Guardrails

- **Nothing sends without a person.** Every first ask waits for "Send it" or "Skip" in Slack. The reminder is a fixed template and is not re-approved.
- **No double asks.** A customer is marked `pending` before the Slack message and `asked` before the email goes out. If sending fails, they are not asked again.
- **Claude can fail safely.** If the Claude call errors or is declined, a fixed template is used instead.
- **A failed send is reported.** If an approved email fails to send, a warning is posted in Slack and the run carries on with the next customer.
- **Max 10 asks per day.**
- **The click link always redirects**, even if HubSpot is down or the link was tampered with.

## Setup

You need: a free HubSpot developer test account, a Slack workspace you own, a Gmail account, and an Anthropic API key.

1. **Seed HubSpot.** Create a service key (or private app) in the test account with scopes `crm.objects.companies.read`, `crm.objects.companies.write`, `crm.schemas.companies.write`. Then:
   ```bash
   HUBSPOT_TOKEN=your-token DEMO_EMAIL=you@gmail.com python3 seed_hubspot.py
   ```
   Use `--dry-run` first to see the records without calling HubSpot.
2. **Start n8n** with your own timezone, so "12 days ago" matches your calendar:
   ```bash
   GENERIC_TIMEZONE=America/Los_Angeles npx n8n
   ```
3. **Import** the four files in `workflows/` (n8n menu, Import from file).
4. **Add credentials** in n8n: HubSpot Service Key (called HubSpot App Token in older n8n), Anthropic, Slack (bot with `chat:write`, invited to your channel), Gmail OAuth2. Open each node that shows a warning and pick the credential.
5. **Edit the Config node** in each workflow: Slack channel id, your name, vendor name, review page URL.
6. **Publish** `2_track_click` so the email link works. Run the others with "Run manually".

To run the demo again, `HUBSPOT_TOKEN=your-token python3 reset_demo.py` puts the four demo customers back to "not yet asked".

Everything runs on `localhost:5678`, so approve in Slack and click the email link on the same machine.

## Tests

```bash
node test_eligibility.mjs
```

Checks the rules against the seed data: the four designed-to-qualify customers are picked, each exclusion rule fires for its designed case, and the edge days (30 vs 31, 179 vs 180) fall on the right side.

`node build.mjs` regenerates the workflow files from `src/`, so the code that is tested is the code that runs in n8n.

### What has been verified

- All four workflows import into n8n 2.49.8 and run to the end against a local stand-in for the HubSpot and Claude APIs, with the Slack and Gmail nodes swapped for stubs. That run confirmed the picks, the `pending` → `asked` / `skipped` updates, the template fallback, the single reminder, the report numbers, and the click webhook (first click marks `clicked`, a second click changes nothing, a bad id still redirects).

- Against a real HubSpot test account (with a service key): `seed_hubspot.py` created the properties and the 40 companies, and workflow 1 read them, picked the four expected customers, and wrote `pending` and `asked` back.
- A full real run of workflow 1: four Slack approvals, one customer at a time, each with a real Claude draft, `asked` written back to HubSpot, and four real emails delivered through Gmail.

- The click link: clicking it in a real email redirected to the review page and set `clicked` in HubSpot.
- The reminder: one email, only to the customer asked 7 days earlier.
- The weekly report: the Slack summary matched HubSpot (8 asked, 4 clicked, 1 reviewed).

### What has not been verified on real accounts

- The Skip button, a failed send posting its Slack warning, and a second reminder run sending nothing. All three pass against the local stand-in.

## Limits

- Reads up to 100 companies per run. A real CRM needs pagination.
- The click webhook has no signature. Someone who guesses a company id could mark it `clicked`, nothing more.
- Timing asks around good moments is common practice, but review sites have rules about soliciting. The ask offers no reward, and nobody is steered away from leaving a negative review. Check the site's current rules before using this for real.
