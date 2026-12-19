const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { createCipheriv, createDecipheriv, randomBytes, randomUUID } = require('node:crypto');
const dotenv = require('dotenv');

const MAX_DAILY_LIMIT = 150;
const NEW_DAILY_LIMIT = 100;
const algorithm = 'aes-256-gcm';

function dailyLimit(value, fallback) {
  const limit = Number(value);
  return Number.isInteger(limit) && limit >= 1 && limit <= MAX_DAILY_LIMIT ? limit : fallback;
}

function protectKey(bytes, open) {
  if (process.platform !== 'win32') return bytes;
  const method = open ? 'Unprotect' : 'Protect';
  const shell = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  const command = `$ErrorActionPreference='Stop'; Add-Type -AssemblyName System.Security; $key = [Convert]::FromBase64String([Console]::In.ReadToEnd()); $result = [Security.Cryptography.ProtectedData]::${method}($key, $null, 'CurrentUser'); [Console]::Write([Convert]::ToBase64String($result))`;
  const output = execFileSync(shell, ['-NoProfile', '-NonInteractive', '-Command', command], {
    input: bytes.toString('base64'), encoding: 'utf8', windowsHide: true, timeout: 10000
  });
  return Buffer.from(output.trim(), 'base64');
}

function credentialKeysForUser(env, user) {
  const keys = new Set();
  for (const [key, value] of Object.entries(env)) {
    if (!/^GMAIL_USER(?:_[1-9]\d*)?$/.test(key) || value.trim().toLowerCase() !== user) continue;
    const suffix = key.slice('GMAIL_USER'.length);
    keys.add(key);
    keys.add('GMAIL_APP_PASSWORD' + suffix);
    if (suffix) {
      keys.add(key + '_DISABLED');
      keys.add('GMAIL_DAILY_LIMIT' + suffix);
    }
    if (suffix === '_1' && !env.GMAIL_USER) keys.add('GMAIL_APP_PASSWORD');
  }
  return keys;
}

function senderStore(directory, env = process.env, envFiles = []) {
  const accountFile = path.join(directory, 'accounts.json');
  const keyFile = path.join(directory, 'credentials.key');
  let cachedKey;

  function loadKey(create = false) {
    if (cachedKey) return cachedKey;
    if (create && !fs.existsSync(keyFile)) {
      fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
      try {
        fs.writeFileSync(keyFile, protectKey(randomBytes(32), false), { flag: 'wx', mode: 0o600 });
      } catch (error) {
        if (error.code !== 'EEXIST') throw error;
      }
    }
    cachedKey = protectKey(fs.readFileSync(keyFile), true);
    return cachedKey;
  }

  function read() {
    const state = fs.existsSync(accountFile) ? JSON.parse(fs.readFileSync(accountFile, 'utf8')) : {};
    return { accounts: [], overrides: {}, removed: [], providerLimits: {}, ...state };
  }

  function save(state) {
    const temporary = accountFile + '.' + randomUUID() + '.tmp';
    fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
    try {
      fs.writeFileSync(temporary, JSON.stringify(state, null, 2), { flag: 'wx', mode: 0o600 });
      fs.renameSync(temporary, accountFile);
    } finally {
      fs.rmSync(temporary, { force: true });
    }
  }

  function environmentAccounts() {
    const slots = new Set([1]);
    for (const key of Object.keys(env)) {
      const match = /^GMAIL_USER_([1-9]\d*)$/.exec(key);
      if (match) slots.add(Number(match[1]));
    }
    return [...slots].sort((a, b) => a - b).flatMap(slot => {
      const user = (env[`GMAIL_USER_${slot}`] || (slot === 1 ? env.GMAIL_USER : '') || '').trim().toLowerCase();
      if (!user) return [];
      const pass = (env[`GMAIL_APP_PASSWORD_${slot}`] || (slot === 1 ? env.GMAIL_APP_PASSWORD : '') || '').replace(/\s+/g, '');
      const disabled = env[`GMAIL_USER_${slot}_DISABLED`] === 'true';
      return [{ id: `account${slot}`, user, pass, disabled, source: 'environment', limit: dailyLimit(env[`GMAIL_DAILY_LIMIT_${slot}`], MAX_DAILY_LIMIT) }];
    });
  }

  function getAccounts() {
    const state = read();
    const accounts = new Map();
    for (const account of environmentAccounts()) {
      if (!state.removed.includes(account.user) && !accounts.has(account.user)) accounts.set(account.user, account);
    }
    for (const record of state.accounts) {
      const { credential, ...account } = record;
      const [iv, tag, value] = credential.split('.').map(part => Buffer.from(part, 'base64'));
      const cipher = createDecipheriv(algorithm, loadKey(), iv);
      cipher.setAAD(Buffer.from(account.user));
      cipher.setAuthTag(tag);
      account.pass = Buffer.concat([cipher.update(value), cipher.final()]).toString('utf8');
      accounts.set(account.user, { ...account, source: 'workspace' });
    }
    return [...accounts.values()].map(account => ({
      ...account,
      limit: state.overrides[account.id]?.limit || account.limit,
      active: Boolean(account.pass && !account.disabled),
      providerLimitedUntil: state.providerLimits[account.user] > Date.now() ? state.providerLimits[account.user] : null,
      label: account.user.split('@')[0]
    }));
  }

  function addAccount({ user, pass, limit }) {
    if (getAccounts().some(account => account.user === user)) return false;
    const state = read();
    const iv = randomBytes(12);
    const cipher = createCipheriv(algorithm, loadKey(true), iv);
    cipher.setAAD(Buffer.from(user));
    const value = Buffer.concat([cipher.update(pass, 'utf8'), cipher.final()]);
    const credential = [iv, cipher.getAuthTag(), value].map(part => part.toString('base64')).join('.');
    state.accounts.push({ id: randomUUID(), user, credential, limit });
    // The new encrypted credential takes precedence over a removed legacy account.
    // Keep the legacy tombstone so an inherited credential cannot take its place.
    save(state);
    return true;
  }

  function updateLimit(id, value) {
    if (!getAccounts().some(account => account.id === id)) return false;
    const state = read();
    Object.defineProperty(state.overrides, id, { value: { limit: value }, enumerable: true, configurable: true });
    save(state);
    return true;
  }

  function removeAccount(id) {
    const account = getAccounts().find(item => item.id === id);
    if (!account) return null;
    const state = read();
    const user = account.user;
    for (const file of envFiles) {
      if (!fs.existsSync(file)) continue;
      const original = fs.readFileSync(file, 'utf8');
      const keys = credentialKeysForUser({ ...env, ...dotenv.parse(original) }, user);
      const next = original.replace(/^[ \t]*(?:export[ \t]+)?([\w]+)[ \t]*=[ \t]*(?:"(?:[^"\\]|\\.)*"|'[^']*'|[^\r\n]*)(?:[ \t]*#[^\r\n]*)?[ \t]*(?:\r?\n|$)/gm,
        (line, key) => keys.has(key) ? '' : line);
      if (next === original) continue;
      const temporary = file + '.' + randomUUID() + '.tmp';
      try {
        fs.writeFileSync(temporary, next, { flag: 'wx', mode: 0o600 });
        fs.renameSync(temporary, file);
      } finally {
        fs.rmSync(temporary, { force: true });
      }
    }
    state.accounts = state.accounts.filter(item => item.user !== user);
    for (const legacy of environmentAccounts().filter(item => item.user === user)) delete state.overrides[legacy.id];
    delete state.overrides[id];
    if (!state.removed.includes(user)) state.removed.push(user);
    save(state);
    for (const key of credentialKeysForUser(env, user)) delete env[key];
    return { id, user };
  }

  function markGmailLimited(user, now = Date.now()) {
    const state = read();
    const until = now + 24 * 60 * 60 * 1000;
    state.providerLimits[user] = until;
    save(state);
    return until;
  }

  return { getAccounts, addAccount, updateLimit, removeAccount, markGmailLimited };
}

function campaignLimits(accounts) {
  const total = accounts.reduce((sum, account) => sum + (account.active ? account.limit : 0), 0);
  const foreign = Math.round(total / 6);
  return { total, india: total - foreign, foreign };
}

function senderRotation(getAccounts, sentToday) {
  const pending = new Map();
  let lastSender = '';
  return function select({ dryRun = false, previousSender = lastSender, preferredSender } = {}) {
    const accounts = getAccounts().filter(account => account.active && !(account.providerLimitedUntil > Date.now()));
    const preferred = accounts.findIndex(account => account.user === preferredSender);
    const start = preferred >= 0 ? preferred : accounts.findIndex(account => account.user === previousSender) + 1;
    for (let offset = 0; offset < accounts.length; offset++) {
      const account = accounts[(start + offset) % accounts.length];
      const reserved = pending.get(account.user) || 0;
      if (sentToday(account.user) + reserved >= account.limit) continue;
      if (dryRun) return { account, release() {} };
      lastSender = account.user;
      pending.set(account.user, reserved + 1);
      let released = false;
      return {
        account,
        release() {
          if (released) return;
          released = true;
          const amount = pending.get(account.user);
          if (amount === 1) pending.delete(account.user);
          else if (amount > 1) pending.set(account.user, amount - 1);
        }
      };
    }
    return null;
  };
}

const localStore = senderStore(path.join(__dirname, '../data/sender-accounts'), process.env, [
  path.join(__dirname, '../.env'), path.join(__dirname, '../../.env')
]);
const reserveSender = senderRotation(localStore.getAccounts, user => require('./sentLogManager').getTodaySentCount(user));

function requireActiveSender(account, getAccounts = localStore.getAccounts) {
  if (!getAccounts().some(current => current.active && current.id === account.id && current.user === account.user && current.pass === account.pass)) {
    throw Object.assign(new Error('Sender account has been removed or disabled.'), { code: 'SENDER_REMOVED' });
  }
}

function isGmailDailyLimit(error) {
  return /550[- ]5\.4\.5|daily user sending limit exceeded|you have reached a limit for sending mail/i
    .test([error?.response, error?.message].join(' '));
}

function requireAvailableSender(account, getAccounts = localStore.getAccounts) {
  const current = getAccounts().find(candidate => candidate.id === account.id && candidate.user === account.user);
  if (current?.providerLimitedUntil > Date.now()) {
    throw Object.assign(new Error('Gmail has temporarily limited this sender.'), { code: 'GMAIL_SENDER_LIMITED' });
  }
  requireActiveSender(account, getAccounts);
}

module.exports = {
  ...localStore, reserveSender, requireActiveSender, requireAvailableSender, isGmailDailyLimit,
  senderStore, campaignLimits, senderRotation, dailyLimit, MAX_DAILY_LIMIT, NEW_DAILY_LIMIT
};
