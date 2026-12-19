const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const { createOutreachGuard } = require('../services/outreachDeduplication');

function fixture(t) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'hr-outreach-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  return {
    directory,
    write(file, entries) {
      const target = path.join(directory, file);
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.writeFileSync(target, JSON.stringify(entries));
    }
  };
}

const accepted = async () => ({ accepted: ['example'], messageId: 'fixture-id' });
const duplicate = { code: 'OUTREACH_DUPLICATE' };

test('indexes old accepted sends, archived bounces with message IDs, backups and referrals', t => {
  const state = fixture(t);
  state.write('sent_logs/sent_log_archive_2020.json', [
    { email: 'old@careers.acme.co.in', company: 'Mumbai: Acme Pvt. Ltd.', status: 'sent', timestamp: '2020-01-01' },
    { email: 'wrong@failed.example', company: 'Retry Partners', status: 'failed' },
    { email: 'old@bounced.example', company: 'Prior Contact', status: 'bounced', originalMessageId: 'fixture' }
  ]);
  state.write('sent_log.json.bak', [{ email: 'old@gmail.com', company: 'Lumen Systems LLC', status: 'sent' }]);
  state.write('new_sent_log.json.migrated', [{ email: 'hr@legacy.example', status: 'sent' }]);
  state.write('referral_reroute_log.json', [{ targetEmail: 'team@referral.example', messageId: 'fixture' }]);
  const guard = createOutreachGuard(state.directory);
  assert.equal(guard.duplicate({ email: 'new@jobs.acme.co.in' }), true);
  assert.equal(guard.duplicate({ email: 'another@gmail.com', company: 'Acme Private Limited' }), true);
  assert.equal(guard.duplicate({ email: 'another@gmail.com', company: 'Lumen Systems' }), true);
  assert.equal(guard.duplicate({ email: 'another@legacy.example' }), true);
  assert.equal(guard.duplicate({ email: 'another@referral.example' }), true);
  assert.equal(guard.duplicate({ email: 'another@bounced.example' }), true);
  assert.equal(guard.duplicate({ email: 'new@failed.example', company: 'Retry Partners' }), false);
  assert.equal(guard.duplicate({ email: 'another@gmail.com', company: 'Unrelated Company' }), false);
});

test('blocks concurrent attempts and retains a successful claim across restarts', async t => {
  const { directory } = fixture(t);
  const first = createOutreachGuard(directory);
  const second = createOutreachGuard(directory);
  let finish;
  const dispatch = first.sendOnce({ email: 'old@careers.example', company: 'Night Owl, Inc.' },
    () => new Promise(resolve => { finish = resolve; }));
  await assert.rejects(() => second.sendOnce({ email: 'hr@other.example', company: 'Night Owl' },
    () => assert.fail('Duplicate reached the transport')), duplicate);
  finish(await accepted());
  await dispatch;
  const restarted = createOutreachGuard(directory);
  await assert.rejects(() => restarted.sendOnce({ email: 'another@careers.example' }, accepted), duplicate);
  assert.equal(restarted.duplicate({ email: 'new@other.example', company: 'Different Company' }), false);
});

test('releases rejected attempts and holds SMTP outcomes that could have been accepted', async t => {
  const { directory } = fixture(t);
  const guard = createOutreachGuard(directory);
  const rejected = { email: 'a@retry.example' };
  await assert.rejects(() => guard.sendOnce(rejected, async () => { throw Object.assign(new Error('Rejected'), { responseCode: 451 }); }), /Rejected/);
  await guard.sendOnce(rejected, accepted);
  const uncertain = { email: 'in.box+tag@gmail.com' };
  await assert.rejects(() => guard.sendOnce(uncertain, async () => { throw new Error('Socket closed after DATA'); }), /Socket closed/);
  const restarted = createOutreachGuard(directory);
  assert.equal(restarted.duplicate({ email: 'inbox@googlemail.com' }), true);
  assert.equal(restarted.duplicate({ email: 'unrelated@gmail.com' }), false);
});

test('unreadable history stops dispatch before contacting the transport', async t => {
  const { directory } = fixture(t);
  fs.writeFileSync(path.join(directory, 'sent_log.json'), '{partial');
  const guard = createOutreachGuard(directory);
  await assert.rejects(() => guard.sendOnce({ email: 'new@example.test' },
    () => assert.fail('Transport should not run without readable history')), /send history could not be read/);
});
