const { createHash } = require('node:crypto');

function messageKey(item) {
  const account = String(item.recipientAccount || '').trim().toLowerCase();
  const id = String(item.id || item.messageId || '').trim();
  // Older messages without a Message-ID used a timestamp and random suffix.
  if (id && !id.startsWith('local:') && !/_\d{13}_[a-z0-9]+$/i.test(id)) return account + ':' + id;
  const messageDate = Object.hasOwn(item, 'messageDate') ? item.messageDate : item.date;
  const fingerprint = createHash('sha256').update(JSON.stringify([
    item.senderEmail, item.subject, Date.parse(messageDate), item.bodyText || item.bodySnippet
  ])).digest('hex');
  return account + ':' + fingerprint;
}

function mergeInboxSnapshot(previous, incoming, accountResults) {
  const messages = new Map();
  for (const batch of [previous, incoming]) {
    for (const kind of ['genuine', 'automated']) {
      for (const item of batch[kind] || []) messages.set(messageKey(item), { item, kind });
    }
  }

  const result = { genuine: [], automated: [] };
  const accounts = Object.create(null);
  for (const [user, details] of Object.entries(accountResults)) {
    accounts[user] = { ...details, genuineCount: 0, automatedCount: 0, totalCount: 0 };
  }
  const byDate = (a, b) => (Date.parse(b.item.date) || 0) - (Date.parse(a.item.date) || 0);
  for (const { item, kind } of [...messages.values()].sort(byDate)) {
    result[kind].push(item);
    const user = String(item.recipientAccount || '').trim().toLowerCase();
    if (!user) continue;
    const account = accounts[user] ||= { user, label: item.recipientLabel || user, genuineCount: 0, automatedCount: 0, totalCount: 0 };
    account[kind + 'Count']++;
    account.totalCount++;
  }
  return { ...result, accounts };
}

module.exports = { messageKey, mergeInboxSnapshot };
