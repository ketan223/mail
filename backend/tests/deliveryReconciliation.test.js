const { test } = require('node:test');
const assert = require('node:assert/strict');
const { simpleParser } = require('mailparser');
const { extractDeliveryFailures } = require('../services/deliveryNotices');
const { acceptanceKey, deliveryHistory } = require('../services/deliveryHistory');

const daemon = 'mailer-daemon@googlemail.com';

test('Gmail Address not found identifies the failed destination', () => {
  const [failure] = extractDeliveryFailures({
    from: daemon, subject: 'Delivery Status Notification (Failure)',
    text: "Address not found\nYour message wasn't delivered to jobs@example.test because the address couldn't be found."
  });
  assert.equal(failure.email, 'jobs@example.test');
  assert.equal(failure.recipientInvalid, true);
});

test('decodes multipart delivery status, matches the original message and keeps other recipients separate', async () => {
  const raw = [
    'From: Mail Delivery Subsystem <mailer-daemon@googlemail.com>',
    'Subject: Delivery Status Notification (Failure)',
    'Message-ID: <notice@googlemail.com>',
    'MIME-Version: 1.0', 'Content-Type: multipart/report; report-type=delivery-status; boundary=report', '',
    '--report', 'Content-Type: text/plain', '', 'Address not found',
    '--report', 'Content-Type: message/delivery-status', '',
    'Reporting-MTA: dns; gmail.com', '',
    'Final-Recipient: rfc822; bad@example.test', 'Action: failed', 'Status: 5.1.1',
    'Diagnostic-Code: smtp; 550 5.1.1 User unknown', '',
    'Final-Recipient: rfc822; slow@example.test', 'Action: delayed', 'Status: 4.4.1', '',
    'Final-Recipient: rfc822; blocked@example.test', 'Action: failed', 'Status: 5.7.1', '',
    '--report', 'Content-Type: text/rfc822-headers', '',
    'Message-ID: <sent@example.test>', 'To: bad@example.test', '', '--report--'
  ].join('\r\n');
  const parsed = await simpleParser(raw);
  const results = extractDeliveryFailures({
    from: parsed.from.value[0].address, subject: parsed.subject, text: parsed.text, raw, attachments: parsed.attachments
  });
  assert.deepEqual(results.map(({ email, recipientInvalid }) => [email, recipientInvalid]),
    [['bad@example.test', true], ['blocked@example.test', false]]);
  assert.ok(results.every(result => result.originalMessageId === 'sent@example.test'));
});

test('temporary retry notices and human messages do not become hard failures', () => {
  const text = 'There was a temporary problem delivering your message to jobs@example.test. Gmail will retry.';
  assert.deepEqual(extractDeliveryFailures({ from: daemon, subject: 'Delivery incomplete', text }), []);
  assert.deepEqual(extractDeliveryFailures({
    from: 'recruiter@example.test', subject: 'Address not found', text
  }), []);
  assert.deepEqual(extractDeliveryFailures({
    from: daemon, subject: 'Delivery failure', text: 'Please contact mailto:helpdesk@example.test'
  }), []);
});

test('the same delayed bounce replaces the accepted result without counting multiple failures', () => {
  const attempt = { email: 'jobs@example.test', status: 'sent', messageId: '<attempt@local>', timestamp: '2026-12-15T10:30:00Z' };
  const notice = {
    email: attempt.email, status: 'bounced', originalMessageId: 'attempt@local',
    timestamp: '2026-12-15T11:00:00Z', recipientInvalid: true, error: 'Address not found'
  };
  const result = deliveryHistory([attempt, notice, notice]);
  assert.equal(result.history.length, 1);
  assert.equal(result.bouncedAttempts, 1);
  const reconciled = result.attempts.get(acceptanceKey(attempt));
  assert.equal(reconciled.status, 'bounced');
  assert.equal(reconciled.error, notice.error);
  assert.equal(reconciled.timestamp, attempt.timestamp);
  assert.equal(attempt.status, 'sent');
});

test('old and cross-account notices cannot change a newer accepted attempt', () => {
  const email = 'jobs@example.test';
  const first = { email, status: 'sent', senderAccount: 'a@example.test', timestamp: '2026-12-15T10:30:00Z', messageId: '<old@local>' };
  const second = { email, status: 'sent', senderAccount: 'b@example.test', timestamp: '2026-12-15T11:00:00Z', messageId: '<new@local>' };
  const notice = { email, status: 'bounced', senderAccount: first.senderAccount, timestamp: '2026-12-15T11:30:00Z' };
  const result = deliveryHistory([first, second, notice]);
  assert.equal(result.attempts.get(acceptanceKey(first)).status, 'bounced');
  assert.equal(result.attempts.get(acceptanceKey(second)).deliveryStatus, 'accepted');
  assert.equal(result.history.at(-1).status, 'sent');
  assert.ok(deliveryHistory([second, { ...notice, originalMessageId: 'old@local' }]).history.every(entry => entry.status === 'sent'));
});
