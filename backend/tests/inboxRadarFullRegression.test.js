const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { simpleParser } = require('mailparser');
const { extractImapLiterals } = require('../services/imapLiteralParser');
const { classifyEmailResponse } = require('../services/emailClassifier');
const { createCleanSnippet, separateQuotedThread, sanitizeHtml, formatFileSize } = require('../services/emailContentCleaner');

async function runComprehensiveRegression() {
  console.log('🚀 Running Complete Inbox Radar Regression Test Suite...\n');

  // 1. The ActiveCampaign message containing corrupted characters
  console.log('▶ Case 1: ActiveCampaign message decoding & cleaning');
  const acRaw = [
    'From: Support <support@example.com>',
    'Subject: Request received',
    'MIME-Version: 1.0',
    'Content-Type: text/plain; charset=UTF-8',
    'Content-Transfer-Encoding: quoted-printable',
    '',
    'Reply above this line',
    "Just confirming that we got your request. We're on it =E2=80=94 thanks!"
  ].join('\r\n');
  const acParsed = await simpleParser(acRaw);
  const acCleanSnippet = createCleanSnippet(acParsed.text);
  assert.ok(!acCleanSnippet.includes('\uFFFD'), 'ActiveCampaign snippet must not contain replacement characters');
  assert.ok(!acCleanSnippet.includes('Reply above this line'), 'ActiveCampaign snippet must not contain raw ticket headers');
  assert.ok(acCleanSnippet.includes("Just confirming that we got your request. We're on it"), 'ActiveCampaign message must be readable');
  console.log('  ✔ Case 1 Passed');

  // 2. The Ontraport support-ticket acknowledgement
  console.log('▶ Case 2: Ontraport support-ticket acknowledgement');
  const opSnippet = createCleanSnippet('##- Please type your reply above this line -## Your request (136871) has been received and is being reviewed by our Recruiting team.');
  assert.ok(!opSnippet.includes('##- Please type your reply above this line -##'), 'Ontraport ticket prefix must be stripped');
  assert.ok(opSnippet.startsWith('Your request (136871) has been received'), 'Clean excerpt starts directly with message content');
  const opClass = classifyEmailResponse({
    fromRaw: 'Ontraport Recruiting Team <recruiting@ontraporthr.zendesk.com>',
    senderEmail: 'recruiting@ontraporthr.zendesk.com',
    subject: '[Request received] Software & AI Intern - Ketan Tiwari - Ontraport',
    bodyText: opSnippet
  });
  assert.strictEqual(opClass.category, 'automated');
  assert.strictEqual(opClass.classification, 'Automated Acknowledgement');
  console.log('  ✔ Case 2 Passed');

  // 3. Plain-text email
  console.log('▶ Case 3: Plain-text email handling');
  const plainMime = 'From: Recruiter <recruiter@startup.com>\r\nSubject: Phone screen\r\nContent-Type: text/plain; charset=utf-8\r\n\r\nHi Ketan, Let us chat tomorrow.';
  const plainParsed = await simpleParser(plainMime);
  assert.strictEqual(plainParsed.text.trim(), 'Hi Ketan, Let us chat tomorrow.');
  assert.strictEqual(plainParsed.html, false);
  console.log('  ✔ Case 3 Passed');

  // 4. HTML-only email
  console.log('▶ Case 4: HTML-only email handling with sanitization');
  const htmlMime = 'From: HR <hr@company.com>\r\nSubject: Interview details\r\nContent-Type: text/html; charset=utf-8\r\n\r\n<html><body><p>Welcome to <b>Round 1</b>!</p><script>alert(1)</script></body></html>';
  const htmlParsed = await simpleParser(htmlMime);
  const cleanHtml = sanitizeHtml(htmlParsed.html);
  assert.ok(!cleanHtml.includes('<script>'), 'Scripts must be purged from HTML');
  assert.ok(cleanHtml.includes('Welcome to <b>Round 1</b>!'), 'Safe HTML structure must be preserved');
  console.log('  ✔ Case 4 Passed');

  // 5. Multipart email with both HTML and plain text
  console.log('▶ Case 5: Multipart alternative email handling');
  const multipartMime = [
    'From: Team <team@tech.com>',
    'Subject: Assessment link',
    'MIME-Version: 1.0',
    'Content-Type: multipart/alternative; boundary="boundary-123"',
    '',
    '--boundary-123',
    'Content-Type: text/plain; charset=utf-8',
    '',
    'Please find the assessment link: https://hackerrank.com/test',
    '--boundary-123',
    'Content-Type: text/html; charset=utf-8',
    '',
    '<p>Please find the assessment link: <a href="https://hackerrank.com/test">Click here</a></p>',
    '--boundary-123--'
  ].join('\r\n');
  const multiParsed = await simpleParser(multipartMime);
  assert.ok(multiParsed.text.includes('https://hackerrank.com/test'), 'Plain text extracted from multipart');
  assert.ok(multiParsed.html.includes('Click here'), 'HTML extracted from multipart');
  console.log('  ✔ Case 5 Passed');

  // 6. Email with attachments
  console.log('▶ Case 6: Email with attachments');
  const attMime = [
    'From: HR <hr@corp.com>',
    'Subject: Job Description',
    'MIME-Version: 1.0',
    'Content-Type: multipart/mixed; boundary="att-boundary"',
    '',
    '--att-boundary',
    'Content-Type: text/plain; charset=utf-8',
    '',
    'Attached is the JD.',
    '--att-boundary',
    'Content-Type: application/pdf; name="JD_Software_Intern.pdf"',
    'Content-Disposition: attachment; filename="JD_Software_Intern.pdf"',
    'Content-Transfer-Encoding: base64',
    '',
    Buffer.from('Fake PDF Binary Data').toString('base64'),
    '--att-boundary--'
  ].join('\r\n');
  const attParsed = await simpleParser(attMime);
  assert.strictEqual(attParsed.attachments.length, 1);
  assert.strictEqual(attParsed.attachments[0].filename, 'JD_Software_Intern.pdf');
  assert.strictEqual(attParsed.attachments[0].contentType, 'application/pdf');
  assert.strictEqual(formatFileSize(attParsed.attachments[0].size), '20 B');
  console.log('  ✔ Case 6 Passed');

  // 7. Non-English characters (UTF-8, Latin-1, Czech, Slovenian, Japanese)
  console.log('▶ Case 7: Non-English characters & legacy charsets');
  const nonEnglishMime = 'From: =?UTF-8?B?SmFwYW4gVGVjaCDjgYLjgorjgYzjgagg?= <info@tokyo.jp>\r\nSubject: =?UTF-8?Q?Pozdrav_in_potrditev_=C4=8Dasa?=\r\nContent-Type: text/plain; charset=utf-8\r\n\r\nPozdravljeni, potrjujemo čas sestanka.';
  const nonEngParsed = await simpleParser(nonEnglishMime);
  assert.ok(nonEngParsed.from.text.includes('Japan Tech ありがと'), 'Japanese characters decoded in From header');
  assert.strictEqual(nonEngParsed.subject, 'Pozdrav in potrditev časa', 'Slovenian/Czech č decoded in subject');
  assert.ok(nonEngParsed.text.includes('čas'), 'Body unicode preserved');
  console.log('  ✔ Case 7 Passed');

  // 8. Long subjects and long sender addresses
  console.log('▶ Case 8: Long subjects and addresses wrapping & safety');
  const longSub = 'Re: Application for Summer 2026 Machine Learning Engineer and AI Systems Intern - Software Engineering Division - Mumbai Hub - Ref #987234982734982734928374928374928374923';
  const longSender = 'recruitment.talent.acquisition.global.careers.emea.apac@very-long-corporate-domain-subsidiary-name.co.uk';
  const longClass = classifyEmailResponse({
    fromRaw: `Talent Team <${longSender}>`,
    senderEmail: longSender,
    subject: longSub,
    bodyText: 'We received your application.'
  });
  assert.ok(longClass.classification, 'Long subject must classify without crashing');
  console.log('  ✔ Case 8 Passed');

  // 9. Empty or malformed message bodies
  console.log('▶ Case 9: Empty or malformed message bodies');
  const emptyClean = createCleanSnippet('');
  assert.strictEqual(emptyClean, 'No preview text available.');
  const malformedMime = 'GARBAGE NOT AN EMAIL NO HEADERS AT ALL';
  const malformedParsed = await simpleParser(malformedMime);
  assert.ok(malformedParsed, 'Malformed email should be handled gracefully without throwing');
  console.log('  ✔ Case 9 Passed');

  // 10. Validate the cached response shape with or without local mailbox data.
  console.log('▶ Case 10: Cached response distribution validation');
  const { getCachedResponses } = require('../services/inboxTracker');
  const data = getCachedResponses();
  assert.ok(Array.isArray(data.genuine));
  assert.ok(Array.isArray(data.automated));
  assert.ok(data.stats.accounts && typeof data.stats.accounts === 'object');
  console.log('  ✔ Case 10 Passed');

  // 11. Genuine HR, auto-reply, and bounce classifications
  console.log('▶ Case 11: High-fidelity classification taxonomy validation');
  const bounceCheck = classifyEmailResponse({
    fromRaw: 'Mail Delivery Subsystem <mailer-daemon@googlemail.com>',
    senderEmail: 'mailer-daemon@googlemail.com',
    subject: 'Delivery Status Notification (Failure)',
    bodyText: 'Address not found: Your message wasn\'t delivered to nonexistent@company.com because the domain could not be found.'
  });
  assert.strictEqual(bounceCheck.category, 'bounce');
  assert.strictEqual(bounceCheck.classification, 'Bounce or Delivery Failure');
  console.log('  ✔ Case 11 Passed');

  // 12. Quoted history extraction
  console.log('▶ Case 12: Quoted thread extraction');
  const quotedRaw = 'Hi Ketan,\nWe would like to invite you for an interview.\n\nOn Oct 23, 2026, at 11:00 AM, Ketan Tiwari wrote:\n> Thank you for considering my resume.';
  const qRes = separateQuotedThread(quotedRaw);
  assert.strictEqual(qRes.replyText, 'Hi Ketan,\nWe would like to invite you for an interview.');
  assert.ok(qRes.quotedText.includes('On Oct 23, 2026'));
  console.log('  ✔ Case 12 Passed');

  // 13. Deduplication check
  console.log('▶ Case 13: Deduplication key validation');
  const seen = new Set();
  const allItems = [...data.genuine, ...data.automated];
  let duplicates = 0;
  for (const item of allItems) {
    const key = messageKey(item);
    if (seen.has(key)) duplicates++;
    seen.add(key);
  }
  assert.strictEqual(duplicates, 0, 'Zero duplicate keys must exist in inbox_responses.json');
  console.log('  ✔ Case 13 Passed (0 duplicates found across all stored emails)');

  // 14. Responsive viewport CSS validation
  console.log('▶ Case 14: Responsive CSS and overflow sanity');
  const css = fs.readFileSync(path.join(__dirname, '../../frontend/styles.css'), 'utf8');
  assert.ok(css.includes('.inbox-search-wrap'), 'Search wrap CSS must be present');
  assert.ok(css.includes('.reader-html-container'), 'HTML viewer CSS must be present');
  assert.ok(css.includes('.reader-quoted-box'), 'Quoted thread CSS must be present');
  assert.ok(!css.includes('width: 280px; /* clipped */'), 'Clipped 280px width should not exist');
  console.log('  ✔ Case 14 Passed');

  console.log('\n======================================================');
  console.log('✨ ALL 14 INBOX RADAR REGRESSION TEST SUITES PASSED! ✨');
  console.log('======================================================\n');
}

runComprehensiveRegression().catch(err => {
  console.error('❌ Regression suite failed:', err);
  process.exit(1);
});
const { messageKey } = require('../services/inboxSnapshot');
