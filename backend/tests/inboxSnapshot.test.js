const assert = require('node:assert/strict');
const { test } = require('node:test');
const { mergeInboxSnapshot } = require('../services/inboxSnapshot');

test('sync preserves cached messages through partial and total mailbox failure', () => {
  const cached = { id: '<old@example.test>', subject: 'Application', recipientAccount: 'a@example.test', date: '2026-01-01T12:00:00Z' };
  const stored = { genuine: [cached], automated: [] };
  const newer = { ...cached, id: '<new@example.test>', date: '2026-02-01T12:00:00Z' };
  const partial = mergeInboxSnapshot(stored, { genuine: [newer] }, { 'b@example.test': { error: 'Gmail unavailable' } });
  assert.deepEqual(partial.genuine.map(item => item.id), [newer.id, cached.id]);
  assert.equal(partial.accounts['a@example.test'].genuineCount, 2);
  assert.equal(partial.accounts['b@example.test'].error, 'Gmail unavailable');
  const offline = mergeInboxSnapshot(stored, {}, { 'a@example.test': { error: 'Gmail unavailable' } });
  assert.deepEqual(offline.genuine, [cached]);
  assert.equal(offline.accounts['a@example.test'].totalCount, 1);
});

test('sync keeps copies across mailboxes and updates the classification of the same message', () => {
  const first = { id: '<same@example.test>', recipientAccount: 'a@example.test', date: '2026-02-01' };
  const second = { ...first, recipientAccount: 'b@example.test' };
  const result = mergeInboxSnapshot({ automated: [first, second] }, { genuine: [second, second] }, {});
  assert.deepEqual(result.genuine, [second]);
  assert.deepEqual(result.automated, [first]);
});
