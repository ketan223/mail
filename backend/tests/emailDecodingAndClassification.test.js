const assert = require('assert');
const { classifyEmailResponse } = require('../services/emailClassifier');
const { createCleanSnippet, separateQuotedThread, sanitizeHtml } = require('../services/emailContentCleaner');
const { simpleParser } = require('mailparser');

async function runTests() {
  console.log('🧪 Starting Email Decoding, Sanitization & Classification Tests...\n');

  // Test 1: ActiveCampaign (Atlassian Jira Service Management)
  const acClass = classifyEmailResponse({
    fromRaw: 'AC People <jira@activecampaign.atlassian.net>',
    senderEmail: 'jira@activecampaign.atlassian.net',
    subject: 'PEOPLE-7577 Software & AI Intern - Ketan Tiwari - ActiveCampaign',
    bodyText: '—-—-—-—\nReply above this line.\nJust confirming that we got your request. We\'re on it.',
    bodySnippet: 'Just confirming that we got your request.'
  });
  assert.strictEqual(acClass.category, 'automated', 'ActiveCampaign must be classified as automated');
  assert.strictEqual(acClass.classification, 'Automated Acknowledgement');
  console.log('✅ Test 1 Passed: ActiveCampaign accurately classified as Support Ticket Automated Ack');

  // Test 2: ActiveCampaign snippet cleaning
  const rawAcText = '—-—-—-—\n\nReply above this line.\n\n\n\nJust confirming that we got your request. We\'re on it.\n\nView request: https://activecampaign.atlassian.net/...';
  const cleanSnippet = createCleanSnippet(rawAcText);
  assert.ok(!cleanSnippet.includes('Reply above this line'), 'Clean snippet should strip ticket header line');
  assert.ok(cleanSnippet.startsWith('Just confirming that we got your request'), 'Clean snippet starts with meaningful text');
  console.log('✅ Test 2 Passed: Snippet cleaning correctly skips ticket banners');

  // Test 3: Ontraport Zendesk Ticket Ack
  const opClass = classifyEmailResponse({
    fromRaw: 'Ontraport Recruiting Team <recruiting@ontraporthr.zendesk.com>',
    senderEmail: 'recruiting@ontraporthr.zendesk.com',
    subject: '[Request received] Software & AI Intern - Ketan Tiwari - Ontraport',
    bodyText: '##- Please type your reply above this line -## Your request (136871) has been received and is being reviewed by our Recruiting team.',
    bodySnippet: 'Your request has been received.'
  });
  assert.strictEqual(opClass.category, 'automated');
  assert.strictEqual(opClass.classification, 'Automated Acknowledgement');
  console.log('✅ Test 3 Passed: Ontraport Zendesk ticket ack accurately classified');

  // Test 4: Interview Invitation with Google Meet
  const interviewClass = classifyEmailResponse({
    fromRaw: 'Sarah Jenkins <sarah.j@acme.io>',
    senderEmail: 'sarah.j@acme.io',
    subject: 'Interview for Software Engineering Intern - Ketan Tiwari',
    bodyText: 'Hi Ketan, We loved your profile. Could you please schedule a 30-min call using https://meet.google.com/abc-defg-hij?',
    bodySnippet: 'Hi Ketan, We loved your profile.'
  });
  assert.strictEqual(interviewClass.category, 'genuine');
  assert.strictEqual(interviewClass.classification, 'Interview Invitation');
  assert.strictEqual(interviewClass.priority, 'HIGH - Action Needed');
  console.log('✅ Test 4 Passed: Direct interview invitation classified as genuine HIGH priority');

  // Test 5: Assessment Test with HackerRank
  const testClass = classifyEmailResponse({
    fromRaw: 'Tech Hiring <careers@fintech.co>',
    senderEmail: 'careers@fintech.co',
    subject: 'Next Steps: Coding Challenge for Ketan Tiwari',
    bodyText: 'Please complete the coding assessment on HackerRank within 48 hours: https://hackerrank.com/test/12345',
    bodySnippet: 'Please complete the coding assessment'
  });
  assert.strictEqual(testClass.category, 'genuine');
  assert.strictEqual(testClass.classification, 'Assessment / Coding Test');
  console.log('✅ Test 5 Passed: Coding assessment classified with high accuracy');

  // Test 6: HTML Sanitization (strips scripts and event handlers, preserves layout)
  const dirtyHtml = '<div style="color:red"><script>alert("hack")</script><a href="javascript:alert(1)" onclick="steal()">Click me</a><p>Hello World</p><img src="https://example.com/logo.png" onerror="bad()"></div>';
  const clean = sanitizeHtml(dirtyHtml);
  assert.ok(!clean.includes('<script>'), 'Sanitized HTML must strip <script>');
  assert.ok(!clean.includes('alert('), 'Sanitized HTML must strip script contents');
  assert.ok(!clean.includes('onclick='), 'Sanitized HTML must strip onclick');
  assert.ok(!clean.includes('onerror='), 'Sanitized HTML must strip onerror');
  assert.ok(!clean.includes('javascript:'), 'Sanitized HTML must strip javascript: URI');
  assert.ok(clean.includes('Hello World'), 'Sanitized HTML must preserve valid text and paragraph tags');
  assert.ok(clean.includes('target="_blank"'), 'Sanitized HTML links must have target="_blank"');
  console.log('✅ Test 6 Passed: Strict HTML sanitization passes XSS safety checks');

  // Test 7: Quoted thread separation
  const threadText = 'Sounds good, let\'s meet on Monday at 3 PM.\n\nOn Fri, Oct 23, 2026 at 10:00 AM Ketan Tiwari <tiwariketan045@gmail.com> wrote:\n> Hi Sarah, I am available anytime on Monday.';
  const sep = separateQuotedThread(threadText);
  assert.strictEqual(sep.replyText, 'Sounds good, let\'s meet on Monday at 3 PM.');
  assert.ok(sep.quotedText.includes('On Fri, Oct 23, 2026'));
  console.log('✅ Test 7 Passed: Thread separator cleanly separates reply from history');

  // Test 8: Non-English (Slovenian UTF-8 characters: CargoX)
  const slovenianMime = 'From: CargoX <careers@cargox.io>\r\nSubject: =?UTF-8?Q?Va=C5=A1a_prijava?=\r\nContent-Type: text/plain; charset=utf-8\r\nContent-Transfer-Encoding: quoted-printable\r\n\r\nzahvaljujemo se za va=C5=A1 interes in va=C5=A1o prijavo.';
  const parsedSlovenian = await simpleParser(slovenianMime);
  assert.strictEqual(parsedSlovenian.subject, 'Vaša prijava', 'Subject should decode Slovenian č/š/ž correctly');
  assert.ok(parsedSlovenian.text.includes('vaš interes in vašo prijavo'), 'Body should decode Slovenian characters without mojibake');
  console.log('✅ Test 8 Passed: Non-English UTF-8 quoted-printable decodes without mojibake');

  console.log('\n🎉 ALL 8 EMAIL TESTS PASSED SUCCESSFULLY!\n');
}

runTests().catch(err => {
  console.error('❌ Test failed:', err);
  process.exit(1);
});
