const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const { senderStore, campaignLimits, senderRotation, dailyLimit, requireActiveSender, requireAvailableSender, isGmailDailyLimit } = require('../services/senderAccounts');

test('Gmail limits persist across restart and prevent stale reservations from sending', t => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'hr-sender-limit-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const environment = {
    GMAIL_USER_1: 'limited@example.test', GMAIL_APP_PASSWORD_1: 'test-password',
    GMAIL_USER_2: 'other@example.test', GMAIL_APP_PASSWORD_2: 'test-password'
  };
  const store = senderStore(directory, environment);
  const limited = store.getAccounts()[0];
  const until = store.markGmailLimited(limited.user);
  const restarted = senderStore(directory, environment);
  assert.equal(restarted.getAccounts()[0].providerLimitedUntil, until);
  assert.equal(senderRotation(restarted.getAccounts, () => 0)().account.user, 'other@example.test');
  assert.throws(() => requireAvailableSender(limited, restarted.getAccounts), { code: 'GMAIL_SENDER_LIMITED' });
  assert.equal(isGmailDailyLimit({ response: '550 5.4.5 Daily user sending limit exceeded' }), true);
  assert.equal(isGmailDailyLimit({ response: '450 Recipient receiving too much mail' }), false);
});

test('configured senders stay first and new credentials can be reloaded without plaintext storage', t => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'hr-senders-test-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const environment = {
    GMAIL_USER_1: 'owner@example.test', GMAIL_APP_PASSWORD_1: 'configured-credential',
    GMAIL_DAILY_LIMIT_1: '100',
    GMAIL_USER_2: 'paused@example.test', GMAIL_APP_PASSWORD_2: 'disabled', GMAIL_USER_2_DISABLED: 'true',
    GMAIL_USER_6: 'sixth@example.test', GMAIL_APP_PASSWORD_6: 'sixth'
  };
  const store = senderStore(directory, environment);
  const pass = 'fixtureonlyabcde';
  assert.equal(store.addAccount({ user: 'new@example.test', pass, limit: 80 }), true);
  assert.equal(store.addAccount({ user: 'new@example.test', pass, limit: 100 }), false);
  assert.equal(store.addAccount({ user: 'owner@example.test', pass, limit: 100 }), false);
  const disk = fs.readFileSync(path.join(directory, 'accounts.json'), 'utf8');
  assert.ok(!disk.includes(pass));
  const reloaded = senderStore(directory, environment);
  assert.deepEqual(reloaded.getAccounts().map(({ user, active }) => [user, active]), [
    ['owner@example.test', true], ['paused@example.test', false], ['sixth@example.test', true], ['new@example.test', true]
  ]);
  assert.equal(reloaded.getAccounts().at(-1).pass, pass);
  assert.equal(reloaded.updateLimit('account1', 125), true);
  assert.equal(reloaded.updateLimit('missing', 125), false);
  assert.equal(campaignLimits(reloaded.getAccounts()).total, 355);
  assert.equal(dailyLimit(151, null), null);
});

test('rotation picks up added senders, reserves remaining slots, and skips capped or disabled accounts', () => {
  const senders = [
    { user: 'a', active: true, limit: 1 },
    { user: 'b', active: true, limit: 2 },
    { user: 'disabled', active: false, limit: 150 }
  ];
  const sent = new Map();
  const reserve = senderRotation(() => senders, user => sent.get(user) || 0);
  const first = reserve();
  assert.equal(first.account.user, 'a');
  const second = reserve();
  assert.equal(second.account.user, 'b');
  const third = reserve();
  assert.equal(third.account.user, 'b');
  assert.equal(reserve(), null);
  sent.set('a', 1);
  first.release();
  first.release();
  senders.push({ user: 'c', active: true, limit: 2 });
  const added = reserve();
  assert.equal(added.account.user, 'c');
  assert.equal(reserve({ dryRun: true, preferredSender: 'a' }).account.user, 'c');
  second.release();
  third.release();
  added.release();
  assert.equal(reserve().account.user, 'b');
});

test('removing a sender deletes its encrypted credential and legacy password, and blocks stale reservations', t => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'hr-sender-remove-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const envFile = path.join(directory, '.env');
  const env = {
    GMAIL_USER_1: 'owner@example.test', GMAIL_APP_PASSWORD_1: 'keep-me',
    GMAIL_USER_2: 'removed@example.test', GMAIL_APP_PASSWORD_2: 'remove-me', GMAIL_USER_2_DISABLED: 'true'
  };
  fs.writeFileSync(envFile, Object.entries(env).map(([key, value]) => key + '=' + value).join('\r\n') + '\r\n');
  const originalEnv = { ...env };
  const store = senderStore(directory, env, [envFile]);
  assert.equal(store.removeAccount('account2').user, 'removed@example.test');
  const config = fs.readFileSync(envFile, 'utf8');
  assert.doesNotMatch(config, /remove-me|removed@example\.test|GMAIL_USER_2_DISABLED/);
  assert.match(config, /keep-me/);
  assert.equal(env.GMAIL_APP_PASSWORD_2, undefined);
  assert.equal(store.getAccounts().length, 1);
  const restarted = senderStore(directory, originalEnv, [envFile]);
  assert.equal(restarted.getAccounts().length, 1);

  assert.equal(restarted.addAccount({ user: 'removed@example.test', pass: 'fresh-password', limit: 100 }), true);
  const added = restarted.getAccounts().find(account => account.user === 'removed@example.test');
  const reservation = senderRotation(restarted.getAccounts, () => 0)({ preferredSender: added.user });
  assert.equal(reservation.account.id, added.id);
  requireActiveSender(reservation.account, restarted.getAccounts);
  assert.equal(restarted.removeAccount(added.id).user, added.user);
  assert.throws(() => requireActiveSender(reservation.account, restarted.getAccounts), { code: 'SENDER_REMOVED' });
  assert.equal(JSON.parse(fs.readFileSync(path.join(directory, 'accounts.json'), 'utf8')).accounts.length, 0);
  assert.equal(restarted.getAccounts().length, 1);
  assert.equal(restarted.removeAccount('missing'), null);
});
