const { test } = require('node:test');
const assert = require('node:assert/strict');
const { buildFollowUps, listingFreshness, parseDay } = require('../services/workspacePlanning');

const at = value => Date.parse(value);
const now = at('2026-12-16T10:00:00Z');

test('listing freshness distinguishes recent checks, stale audits, unverified links and closed deadlines', () => {
  const verified = verificationDate => ({ verification: { status: 'VERIFIED', verificationDate } });
  assert.equal(listingFreshness(verified('2026-12-15'), now).state, 'checked');
  assert.equal(listingFreshness(verified('2026-12-09'), now).state, 'stale');
  assert.equal(listingFreshness(verified('2026-12-20'), now).state, 'unknown');
  assert.equal(listingFreshness({ ...verified('2026-12-15'), deadline: '2026-12-15' }, now).state, 'closed');
  assert.equal(listingFreshness({ ...verified('2026-12-15'), deadline: '2026-12-16' }, now).state, 'checked');
  assert.equal(listingFreshness({ deadline: '2026-12-16T09:59:59Z' }, now).state, 'closed');
  assert.equal(listingFreshness({ deadline: '2026-02-29' }, now).deadline, null);
  assert.equal(listingFreshness(verified('2026-02-29'), now).state, 'unknown');
  assert.equal(parseDay('2026-02-29'), null);
});

test('a deadline on the current India calendar day remains open', () => {
  const beforeMidnight = at('2026-12-16T18:29:00Z');
  const afterMidnight = at('2026-12-16T18:30:00Z');
  assert.equal(listingFreshness({ deadline: '2026-12-16' }, beforeMidnight).state, 'unknown');
  assert.equal(listingFreshness({ deadline: '2026-12-16' }, afterMidnight).state, 'closed');
});

test('follow-ups suppress contacted addresses that replied or bounced, and respect saved dates', () => {
  const history = [
    { email: 'replied@example.test', status: 'sent', timestamp: '2026-12-05T00:00:00Z' },
    { email: 'bounced@example.test', status: 'sent', timestamp: '2026-12-05T00:00:00Z' },
    { email: 'bounced@example.test', status: 'bounced', timestamp: '2026-12-06T00:00:00Z' },
    { email: 'pending@example.test', status: 'sent', timestamp: '2026-12-05T00:00:00Z' },
    { email: 'old@example.test', status: 'sent', timestamp: '2026-09-01T00:00:00Z' }
  ];
  const replies = [{ id: 'one', senderEmail: 'REPLIED@example.test', date: '2026-12-10T00:00:00Z' }];
  const applications = [{ opportunityId: 'job', status: 'interviewing', updatedAt: '2026-12-15T00:00:00Z' }];
  const opportunities = [{ id: 'job', company: 'Example', role: 'Engineer', deadline: '2026-12-18' }];
  const saved = new Set(['job']);
  const data = { history, replies, applications, opportunities, saved, isSuppressed: () => false, now };
  const items = buildFollowUps({ ...data, state: {} });
  assert.deepEqual(items.map(item => item.kind), ['reply', 'outreach', 'application', 'deadline']);
  const pending = items.find(item => item.kind === 'outreach');
  assert.equal(pending.due, true);
  assert.equal(pending.description, 'Sent to pending@example.test');
  const updated = buildFollowUps({ ...data, state: {
    [items[0].id]: { done: true },
    [pending.id]: { dueOn: '2026-12-19' }
  } });
  assert.equal(updated.some(item => item.kind === 'reply'), false);
  assert.equal(updated.find(item => item.id === pending.id).due, false);
});
