// Follow-up and reporting rules. Embedded in n8n Code nodes by build.mjs, tested by test_eligibility.mjs.

const REMINDER_AFTER_DAYS = 5;

// Customers who were asked 5+ days ago, have not clicked, and have not had a reminder yet.
// daysAgoFn is daysAgo from eligibility.js.
function dueForReminder(companies, today, daysAgoFn) {
  const due = [];
  for (const company of companies || []) {
    const p = company.properties || {};
    if (p.review_status !== 'asked') continue;
    if (String(p.review_reminder_sent) === 'true') continue;
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(p.review_contact_email || '').trim())) continue; // no usable address
    const asked = daysAgoFn(p.last_review_ask_date, today);
    if (asked === null || asked < REMINDER_AFTER_DAYS) continue;
    due.push({
      companyId: String(company.id),
      name: p.name || `Company ${company.id}`,
      contactEmail: p.review_contact_email,
      contactFirstName: p.review_contact_first_name || 'there',
      askedDaysAgo: asked,
    });
  }
  return due;
}

// Totals to date. Someone who clicked was also asked; someone who reviewed also clicked.
function summarize(companies) {
  const count = { pending: 0, skipped: 0, asked: 0, clicked: 0, reviewed: 0 };
  for (const company of companies || []) {
    const status = (company.properties || {}).review_status;
    if (status in count) count[status] += 1;
  }
  const asked = count.asked + count.clicked + count.reviewed;
  const clicked = count.clicked + count.reviewed;
  const pct = (n) => (asked ? `${Math.round((n / asked) * 100)}%` : 'n/a');
  const text = [
    '*Review program, totals to date*',
    `Asked: ${asked}`,
    `Clicked the review link: ${clicked} (${pct(clicked)})`,
    `Reviewed: ${count.reviewed} (${pct(count.reviewed)})`,
    `Waiting for approval: ${count.pending}. Rejected by reviewer: ${count.skipped}.`,
  ].join('\n');
  return { asked, clicked, reviewed: count.reviewed, pending: count.pending, skipped: count.skipped, text };
}

module.exports = { dueForReminder, summarize, REMINDER_AFTER_DAYS };
