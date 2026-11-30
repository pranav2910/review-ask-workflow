// Eligibility rules for the review ask.
// This exact code is embedded in the n8n Code node by build.mjs, and tested by test_eligibility.mjs.

const RULES = {
  renewalWindowDays: 30, // renewed within the last 30 days
  ticketWindowDays: 7, // good ticket closed within the last 7 days
  minCsat: 4, // CSAT 4 or 5 counts as a good ticket outcome
  minUsage: 70, // usage score out of 100
  cooldownDays: 180, // never ask the same customer twice within 180 days
};

// Whole days between a "YYYY-MM-DD" date (or epoch ms) and today ("YYYY-MM-DD", in the
// workflow's own timezone, so "12 days ago" means 12 calendar days for the person running it).
// Null if missing or unparseable.
function daysAgo(value, today) {
  if (value === null || value === undefined || value === '') return null;
  const t = /^\d+$/.test(String(value)) ? Number(value) : Date.parse(String(value).slice(0, 10) + 'T00:00:00Z');
  if (Number.isNaN(t)) return null;
  const todayMs = Date.parse(String(today).slice(0, 10) + 'T00:00:00Z');
  return Math.floor((todayMs - t) / 86400000);
}

function num(value) {
  if (value === null || value === undefined || value === '') return null;
  const n = Number(value);
  return Number.isNaN(n) ? null : n;
}

// "today", "1 day ago", "12 days ago"
function when(days) {
  return days === 0 ? 'today' : `${days} day${days === 1 ? '' : 's'} ago`;
}

// companies: HubSpot search results, each { id, properties: {...} }
function pickEligible(companies, today) {
  const picked = [];
  const skipped = [];

  for (const company of companies || []) {
    const p = company.properties || {};
    const name = p.name || `Company ${company.id}`;
    const skip = (why) => skipped.push({ companyId: company.id, name, why });

    const status = p.review_status || 'none';
    if (status !== 'none') { skip(`review status is "${status}"`); continue; }
    if (!p.review_contact_email) { skip('no contact email'); continue; }
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(p.review_contact_email).trim())) { skip('no valid contact email'); continue; }

    const openTickets = num(p.open_tickets) || 0;
    if (openTickets > 0) { skip(`${openTickets} open ticket(s)`); continue; }

    const usage = num(p.usage_score);
    if (usage === null || usage < RULES.minUsage) { skip(`usage ${usage === null ? 'unknown' : usage} is below ${RULES.minUsage}`); continue; }

    const lastAsk = daysAgo(p.last_review_ask_date, today);
    if (lastAsk !== null && lastAsk < RULES.cooldownDays) { skip(`already asked ${lastAsk} days ago`); continue; }

    const renewed = daysAgo(p.renewal_date, today);
    const ticketClosed = daysAgo(p.last_ticket_closed_date, today);
    const csat = num(p.last_ticket_csat);

    const renewalTrigger = renewed !== null && renewed >= 0 && renewed <= RULES.renewalWindowDays;
    const ticketTrigger =
      ticketClosed !== null && ticketClosed >= 0 && ticketClosed <= RULES.ticketWindowDays &&
      csat !== null && csat >= RULES.minCsat;

    if (!renewalTrigger && !ticketTrigger) { skip('no recent renewal or good ticket'); continue; }

    const trigger = renewalTrigger ? 'renewal' : 'ticket';
    const triggerText = renewalTrigger
      ? `renewed ${when(renewed)}`
      : `support ticket closed ${when(ticketClosed)} with CSAT ${csat}/5`;

    picked.push({
      companyId: String(company.id),
      name,
      contactEmail: p.review_contact_email,
      contactFirstName: p.review_contact_first_name || 'there',
      usage,
      trigger,
      reason: `${triggerText}, usage ${usage}`,
    });
  }

  picked.sort((a, b) => b.usage - a.usage);
  return { picked, skipped };
}

module.exports = { pickEligible, daysAgo, RULES };
