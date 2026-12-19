const { normalizeMessageId } = require('./deliveryNotices');

const lower = value => String(value || '').trim().toLowerCase();
const time = value => Date.parse(value) || 0;
const isBounce = entry => entry.status === 'bounced' ||
  (entry.status === 'skipped_invalid_domain' && /bounce|address not found/i.test(entry.error || ''));

function acceptanceKey(entry) {
  const id = normalizeMessageId(entry.messageId);
  return id ? `${lower(entry.email)}:${id}`
    : `${lower(entry.email)}:${lower(entry.senderAccount || entry.sender)}:${entry.timestamp || ''}`;
}

function deliveryHistory(entries) {
  const accepted = new Map();
  const attemptsByEmail = new Map();
  const other = [];
  const notices = [];
  for (const entry of entries) {
    if (!entry?.email) continue;
    if (entry.status === 'sent') {
      const key = acceptanceKey(entry);
      const prior = accepted.get(key);
      if (!prior || entry.bounced) {
        accepted.set(key, entry.bounced
          ? { ...entry, status: 'bounced', deliveryStatus: 'bounced' }
          : { ...entry, deliveryStatus: 'accepted' });
      }
      if (!prior) {
        const email = lower(entry.email);
        if (!attemptsByEmail.has(email)) attemptsByEmail.set(email, []);
        attemptsByEmail.get(email).push(key);
      }
    } else if (isBounce(entry)) notices.push(entry);
    else other.push(entry);
  }

  for (const notice of notices) {
    const keys = attemptsByEmail.get(lower(notice.email)) || [];
    const originalId = normalizeMessageId(notice.originalMessageId);
    const noticeAccount = lower(notice.senderAccount);
    const noticeTime = time(notice.bouncedAt || notice.timestamp);
    let matchedKey;
    let newest = -1;
    for (const key of keys) {
      const attempt = accepted.get(key);
      const sentAt = time(attempt.timestamp);
      const sender = lower(attempt.senderAccount || attempt.sender);
      if (originalId ? normalizeMessageId(attempt.messageId) !== originalId
        : (noticeAccount && sender && noticeAccount !== sender) || (noticeTime && sentAt > noticeTime)) continue;
      if (sentAt >= newest) {
        newest = sentAt;
        matchedKey = key;
      }
    }

    if (matchedKey) {
      const attempt = accepted.get(matchedKey);
      if (!attempt.bouncedAt || noticeTime >= time(attempt.bouncedAt)) {
        accepted.set(matchedKey, {
          ...attempt,
          status: 'bounced',
          deliveryStatus: 'bounced',
          bounced: true,
          bouncedAt: notice.bouncedAt || notice.timestamp,
          error: notice.error || attempt.error,
          recipientInvalid: notice.recipientInvalid ?? attempt.recipientInvalid
        });
      }
    } else if (keys.length === 0) {
      other.push({ ...notice, status: 'bounced', deliveryStatus: 'bounced' });
    }
  }

  return {
    attempts: accepted,
    bouncedAttempts: [...accepted.values()].filter(entry => entry.status === 'bounced').length,
    history: [...other, ...accepted.values()].sort((a, b) =>
      time(a.timestamp) - time(b.timestamp) || Number(a.status === 'bounced') - Number(b.status === 'bounced'))
  };
}

module.exports = { acceptanceKey, deliveryHistory };
