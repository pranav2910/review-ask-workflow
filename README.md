# Review-ask workflow (n8n + HubSpot + Claude + Slack)

A working demo of one GTM engineering fix: ask happy customers for a review at the right moment, with a human approving every email, and track who responded.

**[Watch the 1-minute walkthrough](https://drive.google.com/file/d/1_MGlW_YhMN_5CrWRAE8d0Xt6MD2BILuZ/view?usp=sharing)** (silent, captioned; plays in the browser). You can also [download the file](https://github.com/pranav2910/review-ask-workflow/raw/main/demo/review-ask-workflow-demo.mp4). It is an edited walkthrough built from screenshots of a real run on real HubSpot, Slack and Gmail accounts.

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
  E --> P[HubSpot: pending]
  P --> F[Slack: one message per customer, a person approves or skips]
  F -- Send it --> G[HubSpot: asked] --> H[Gmail: send]
  F -- Skip --> I[HubSpot: skipped]
  H -.-> J[Customer clicks link] --> K[HubSpot: clicked] --> L[Redirect to review page]
```

Five workflows in `workflows/`:

| File | What it does |
|---|---|
| `1_pick_and_ask.json` | Picks customers, drafts the ask, marks them `pending`, and starts one approval per customer. |
| `1b_approve_and_send.json` | One run per customer: asks in Slack, then sends the email or marks the customer skipped. |
| `2_track_click.json` | Webhook behind the email link. Marks `clicked`, then redirects to the review page. |
| `3_one_reminder.json` | One reminder after 5 days with no click. Never a second one. |
| `4_weekly_report.json` | Monday Slack summary: asked, clicked, reviewed, click rate. |

### Who gets picked

A customer is asked only if all of these are true (`src/eligibility.js`):

- Renewed in the last 30 days, **or** a support ticket closed in the last 7 days with CSAT 4 or 5
- Usage score of 70 or more
- No open tickets
- Never asked before, or last asked more than 180 days ago
- Has a usable contact email

The email is short on purpose: a greeting, one paragraph that mentions the customer's own recent moment, a labelled link, and a signature (`src/email.js`). The approver sees the same text in Slack before it goes out.

Each pick carries its reason (for example "renewed 12 days ago, usage 86"), which the reviewer sees in Slack.

### Guardrails

- **Nothing sends without a person.** Every first ask waits for "Send it" or "Skip" in Slack. The reminder is a fixed template and is not re-approved.
- **Each customer has their own buttons.** Pressing a button twice, or pressing an old one, does nothing. (An earlier version ran all approvals in one loop, and testing showed an old "Send it" button approved the next customer. That is why approval is its own workflow.)
- **No double asks.** Everyone picked is marked `pending` before any Slack message goes out, and `asked` before the email goes out. A second run while approvals are waiting picks nobody twice. If sending fails, they are not asked again.
- **HubSpot can fail safely.** If HubSpot cannot record a step, the email for that customer is not sent, and other customers are not affected.
- **Claude can fail safely.** If the Claude call errors or is declined, a fixed template is used instead.
- **A failed send is reported.** If an approved email fails to send, a warning is posted in Slack.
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
3. **Import** the five files in `workflows/` (n8n menu, Import from file).
4. **Add credentials** in n8n: HubSpot Service Key (called HubSpot App Token in older n8n), Anthropic, Slack (bot with `chat:write`, invited to your channel), Gmail OAuth2. Open each node that shows a warning and pick the credential.
5. **Edit the Config node** in each workflow: Slack channel id, your name and title, vendor name, review page URL.
6. **Connect workflow 1 to 1b.** Publish `1b_approve_and_send` first. Then open `1_pick_and_ask`, open the last node ("Start one approval per customer"), and pick "Review ask 1b: approve and send" from the list.
7. **Publish** `2_track_click` so the email link works. Run the others with "Run manually".

To run the demo again, `python3 reset_demo.py` puts the demo customers back to their starting state.

Everything runs on `localhost:5678`, so approve in Slack and click the email link on the same machine.

## Tests

```bash
node test_eligibility.mjs
```

Checks the rules against the seed data: the four designed-to-qualify customers are picked, each exclusion rule fires for its designed case, and the edge days (30 vs 31, 179 vs 180, reminder day 4 vs 5) fall on the right side.

`node build.mjs` regenerates the workflow files from `src/`, so the code that is tested is the code that runs in n8n.

`test/` holds what was used to test against real accounts:

- `review_test_helper.json` is an n8n workflow that lets a test read and change the seed companies through n8n's saved HubSpot credential. It is not part of the product. It only touches companies whose domain ends in `.example.com`. Publish it only while testing.
- `node test/real_eligibility_edges.mjs` sets 15 seed companies to boundary values in real HubSpot, checks who the rules pick, and puts them back.

### What has been verified on real accounts

Run against a real HubSpot test account, a real Slack workspace, real Gmail, and the real Claude API.

| Area | Checked | Result |
|---|---|---|
| Rules on real HubSpot data | 15 boundary cases: day 30 vs 31, usage 69 vs 70 vs 70.5, CSAT 3 vs 4, ticket day 7 vs 8, cooldown 179 vs 180, open tickets, missing usage, empty open-tickets field, future renewal, renewal today, both triggers at once, malformed email | Pass |
| Other companies in the CRM | 31 companies without review fields sat in the same account | Never picked or emailed |
| Approval | Three messages posted at once; approving one left the others waiting | Pass |
| Skip | Customer marked `skipped`, no email | Pass |
| Repeat and contradictory clicks | "Send it" twice; "Skip" after "Send it"; "Send it" after "Skip" | No second email, status unchanged |
| Old buttons from an earlier run | Pressed after that run had finished | Nothing happened |
| Second run while approvals wait | Ran workflow 1 again before answering Slack | Picked nobody |
| Failed send | Approved an ask to a malformed address (before the rules excluded those) | Slack warning posted, customer stayed `asked` |
| Click link | Asked customer; repeat click; letters, empty, missing, 21-digit, negative, unknown and doubled ids; customers in `none`, `clicked` and `reviewed` | Always redirected; only the asked customer changed to `clicked` |
| Reminder | Asked 5 days ago (due), 4 days ago, already reminded, clicked, no email, malformed email; then a second run | One reminder sent, to the one due; second run sent nothing |
| Weekly report | Slack summary compared with totals computed from HubSpot | Matched (13 asked, 4 clicked, 1 reviewed, 1 rejected) |
| Emails | Checked in the inbox | One per approval, none for skipped or excluded customers |
| Email format | Opened in Gmail | HTML email with greeting, one paragraph, a labelled review link, and a three-line signature; sender shows as the person's name |
| More than 10 eligible | 12 customers made eligible | Exactly 10 asked, highest usage first; the other 2 left for the next run |
| Schedules | Workflows 1, 3 and 4 published with their trigger times moved a few minutes ahead | All three fired by themselves and did the right thing |

Testing on real accounts found five problems that the local stand-in had missed, all fixed: the Slack approval step handles one item per run; a failed send looked like a success; n8n's editor replaced the click link's path on import; a second run could re-ask customers still waiting in Slack; and inside one run every approval message shared the same button link, so an old button approved the next customer.

### Tested against the local stand-in only

These need a failure that cannot be caused on demand on real services, so they run against a local stand-in for the HubSpot and Claude APIs inside a real n8n.

| Case | Result |
|---|---|
| Claude declines to write a draft, or errors | The fixed template is used |
| HubSpot search fails | Run stops, nothing changes |
| HubSpot fails marking one customer `pending` | That customer is not asked and is picked again next run; the others carry on |
| HubSpot fails marking a customer `asked` after approval | No email is sent, a Slack warning is posted, the customer stays `pending` |
| HubSpot fails marking one reminder | That customer gets no email and is retried next run; the other reminders go out |
| HubSpot fails recording a click | The customer is still redirected to the review page |

### What has not been verified

- The schedules at their real times (9am, 10am, Monday 9am) over several days. They were tested with the times moved to a few minutes ahead.
- `reset_demo.py` in its current form against real HubSpot. It passes against the stand-in.

## Limits

- Reads up to 100 companies per run. A real CRM needs pagination.
- An ask that nobody answers in Slack stays `pending`. The weekly report shows how many are waiting.
- The click webhook has no signature. Someone who guesses a company id could mark it `clicked`, nothing more.
- Some email security scanners open links before the person does. That would count as a click here.
- A reminder that fails to send is not retried and not reported. The customer is still marked as reminded, so they never get two.
- Timing asks around good moments is common practice, but review sites have rules about soliciting. The ask offers no reward, and nobody is steered away from leaving a negative review. Check the site's current rules before using this for real.
