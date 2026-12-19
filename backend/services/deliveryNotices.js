const EMAIL = '[a-z0-9.!#$%&\'*+/=?^_`{|}~-]+@[a-z0-9.-]+\\.[a-z]{2,}';
const recipientPattern = new RegExp(`(?:Final|Original)-Recipient:\\s*rfc822;\\s*<?(${EMAIL})`, 'i');
const describedRecipient = new RegExp(
  `(?:wasn['’]t delivered to|failed to deliver to|message (?:was )?not delivered to|(?:problem )?(?:while )?delivering your message to|your message to|the affected recipients are:|delivery has failed to these recipients or groups:)\\s*<?(${EMAIL})`, 'i'
);
const invalidRecipient = /\b5\.1\.(?:1|2|10)\b|address (?:not found|couldn['’]?t be found)|user unknown|no such (?:user|mailbox|recipient)|recipient (?:address )?does not exist|mailbox (?:does not exist|not found)|email account that you tried to reach does not exist|domain (?:does not exist|couldn['’]?t be found)|wasn['’]?t found at/i;
const temporaryNotice = /\b(?:[45]\d\d[ -])?4\.\d+\.\d+\b|delivery incomplete|temporary (?:problem|failure)|still trying|will retry|\b(?:delay|delayed)\b/i;

function isDeliveryDaemon(from) {
  const address = (String(from || '').match(/<([^>]+)>/)?.[1] || from || '').trim();
  return /^(?:mailer-daemon|postmaster|microsoftexchange[a-z0-9]*)@[^\s@]+$/i.test(address);
}

function normalizeMessageId(value) {
  return String(value || '').trim().replace(/^<|>$/g, '');
}

function extractDeliveryFailures({ from, subject = '', text = '', raw = '', attachments = [], inReplyTo }) {
  if (!isDeliveryDaemon(from)) return [];
  const decodedReports = attachments.filter(attachment => attachment.contentType === 'message/delivery-status')
    .map(attachment => attachment.content.toString('utf8'));
  const wire = raw.replace(/=\r?\n/g, '').replace(/=([a-f0-9]{2})/gi, (_, hex) => String.fromCharCode(parseInt(hex, 16)));
  const originalPart = wire.search(/^Content-Type:\s*(?:message\/rfc822|text\/rfc822-headers)\b/im);
  const report = originalPart >= 0 ? wire.slice(0, originalPart) : wire;
  const embeddedMessage = attachments.find(attachment => /^(?:message\/rfc822|text\/rfc822-headers)$/i.test(attachment.contentType));
  const originalHeaders = embeddedMessage?.content?.toString('utf8') ||
    (originalPart >= 0 ? wire.slice(originalPart) : '');
  const originalMessageId = normalizeMessageId(
    report.match(/^Original-Message-ID:\s*(\S+)/im)?.[1] ||
    originalHeaders.match(/^Message-ID:\s*(\S+)/im)?.[1] || inReplyTo
  );
  const sections = (decodedReports.length ? decodedReports.join('\n\n') : report)
    .split(/(?=^(?:Original|Final)-Recipient:\s*rfc822;)/im);
  const records = new Map();
  let sawRecipient = false;
  for (const section of sections) {
    const email = section.match(recipientPattern)?.[1]?.toLowerCase();
    if (!email) continue;
    sawRecipient = true;
    const action = section.match(/^Action:\s*(\w+)/im)?.[1]?.toLowerCase();
    const status = section.match(/^Status:\s*([245]\.\d+\.\d+)/im)?.[1];
    if (action && action !== 'failed') continue;
    const diagnostic = section.match(/^Diagnostic-Code:\s*([^\r\n]+(?:\r?\n[ \t]+[^\r\n]+)*)/im)?.[1]
      ?.replace(/\s+/g, ' ').trim();
    if (action !== 'failed' && !status?.startsWith('5.') && (status || !/\b5\d\d[ -]5\.\d+\.\d+\b/.test(diagnostic || ''))) continue;
    const recipientInvalid = !status?.startsWith('4.') && invalidRecipient.test(`${status || ''} ${diagnostic || ''}`);
    records.set(email, {
      email, originalMessageId, recipientInvalid,
      reason: diagnostic?.slice(0, 400) || (recipientInvalid ? 'Address not found' : `Delivery failed${status ? ` (${status})` : ''}`)
    });
  }
  if (sawRecipient) return [...records.values()];

  const description = (text || report).split(/\n(?:[- ]*Original Message|[- ]*Forwarded message)[: -]*\r?\n/i)[0];
  const readable = `${subject}\n${description}`.replace(/<\/?(?:a|b|br|div|span|p)\b[^>]*>/gi, ' ').replace(/\s+/g, ' ');
  if (temporaryNotice.test(readable)) return [];
  const splitRecipient = readable.match(/['’]([a-z0-9._%+-]+)['’]\s+wasn['’]?t found at\s+['’]([a-z0-9.-]+\.[a-z]{2,})['’]/i);
  const email = readable.match(describedRecipient)?.[1] || (splitRecipient && `${splitRecipient[1]}@${splitRecipient[2]}`);
  const recipientInvalid = invalidRecipient.test(readable);
  const finalFailure = recipientInvalid || /\b5\d\d[ -]5\.\d+\.\d+\b|delivery (?:has )?failed|undeliverable|delivery status notification\s*\(failure\)|message blocked/i.test(readable);
  return email && finalFailure ? [{
    email: email.toLowerCase(), originalMessageId, recipientInvalid,
    reason: recipientInvalid ? 'Address not found or recipient mailbox unavailable' : 'Recipient server reported a final delivery failure'
  }] : [];
}

module.exports = { extractDeliveryFailures, isDeliveryDaemon, normalizeMessageId };
