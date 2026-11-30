// Turns a drafted message into the email that is sent: a plain-text version (shown to the approver in Slack)
// and an HTML version (what the customer receives). Embedded in n8n Code nodes by build.mjs, tested by test_eligibility.mjs.

function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

// body: the greeting and message, paragraphs separated by blank lines. No link, no sign-off.
// sender: { name, title, company }
function formatEmail(body, link, sender, linkLabel = 'Leave a review on G2') {
  const paragraphs = String(body ?? '')
    .replace(/\r\n/g, '\n')
    .split(/\n\s*\n/)
    .map((p) => p.trim())
    .filter(Boolean);
  const role = [sender.title, sender.company].filter(Boolean).join(', ');
  const signature = ['Thank you,', sender.name, role].filter(Boolean);

  const text = [...paragraphs, `${linkLabel}: ${link}`, signature.join('\n')].join('\n\n');

  const p = (inner) => `<p style="margin:0 0 16px 0;">${inner}</p>`;
  const html = [
    '<div style="font-family:Arial,Helvetica,sans-serif;font-size:15px;line-height:1.6;color:#1f2933;max-width:560px;">',
    ...paragraphs.map((para) => p(escapeHtml(para).replace(/\n/g, '<br>'))),
    p(`<a href="${escapeHtml(link)}" style="color:#1a56db;font-weight:bold;">${escapeHtml(linkLabel)}</a>`),
    `<p style="margin:24px 0 0 0;">${signature.map(escapeHtml).join('<br>')}</p>`,
    '</div>',
  ].join('\n');

  return { text, html };
}

module.exports = { formatEmail, escapeHtml };
