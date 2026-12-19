const sentLogManager = require('./sentLogManager');
const suppressionService = require('./suppressionService');

function recordDeliveryFailures(failures, source) {
  let updated = 0;
  const suppressible = new Map();
  for (const failure of failures) {
    if (!failure.email || failure.email === failure.senderAccount?.toLowerCase().trim()) continue;
    if (sentLogManager.updateBounce(failure.email, failure.reason, failure)) {
      updated++;
      if (failure.recipientInvalid) suppressible.set(failure.email, failure.reason);
    }
  }
  if (failures.length && sentLogManager.failedDirty && !sentLogManager.flushFailedSync()) {
    throw new Error('Could not save Gmail delivery failures.');
  }
  if (suppressible.size === 0) return updated;

  const latest = new Map();
  for (const entry of sentLogManager.getDeliveryHistory()) {
    const email = entry.email?.toLowerCase().trim();
    if (suppressible.has(email) && ['sent', 'bounced'].includes(entry.status)) latest.set(email, entry);
  }
  for (const [email, reason] of suppressible) {
    const current = latest.get(email);
    if (current?.status === 'bounced' && current.recipientInvalid) {
      suppressionService.addSuppressed(email, { reason, bounceType: 'hard', source });
    }
  }
  return updated;
}

module.exports = { recordDeliveryFailures };
