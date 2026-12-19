const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { normalizeCompanyName, normalizeEmail, sanitizeApexDomain } = require('./leadDeduplicator');

const sharedDomains = new Set([
  'gmail.com', 'googlemail.com', 'outlook.com', 'hotmail.com', 'live.com', 'msn.com',
  'yahoo.com', 'ymail.com', 'rocketmail.com', 'aol.com', 'icloud.com', 'me.com', 'mac.com',
  'proton.me', 'protonmail.com', 'pm.me', 'gmx.com', 'gmx.net', 'rediffmail.com', 'fastmail.com',
  'zoho.com', 'zohomail.com', 'tutanota.com', 'mail.com', 'yandex.com', 'qq.com', '163.com',
  'linkedin.com', 'naukri.com', 'indeed.com', 'lever.co', 'greenhouse.io', 'workday.com',
  'myworkdayjobs.com', 'ashbyhq.com', 'smartrecruiters.com', 'workable.com', 'bamboohr.com'
]);

function outreachKeys(contact) {
  const keys = new Set();
  const address = normalizeEmail(contact.email || contact.targetEmail || contact.recipientEmail);
  const at = address.lastIndexOf('@');
  const emailHost = at > 0 ? address.slice(at + 1) : '';
  if (emailHost) {
    const gmail = emailHost === 'gmail.com' || emailHost === 'googlemail.com';
    const local = address.slice(0, at);
    keys.add('email:' + (gmail ? local.split('+')[0].replace(/\./g, '') + '@gmail.com' : address));
  }
  for (const value of [emailHost, contact.companyDomain, contact.domain, contact.companyWebsite, contact.website]) {
    const domain = sanitizeApexDomain(value);
    if (domain.includes('.') && !sharedDomains.has(domain) && !/^(?:yahoo|hotmail|outlook|live)\.(?:[a-z]{2,3}\.)?[a-z]{2,3}$/.test(domain)) {
      keys.add('domain:' + domain);
    }
  }
  for (const name of [contact.company, contact.companyName, contact.displayCompany]) {
    const company = normalizeCompanyName(name);
    if (company.length > 1) keys.add('company:' + company);
  }
  return [...keys];
}

function readHistory(directory, remember) {
  function read(file, referral = false) {
    if (!fs.existsSync(file)) return;
    const data = JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
    const records = Array.isArray(data) ? data : data.entries || data.results || Object.values(data);
    if (!Array.isArray(records)) throw new Error('Unrecognized outreach history format.');
    for (const record of records) {
      if (!record || typeof record !== 'object' || record.dryRun === true ||
          /^DRY-RUN/i.test(String(record.messageId || ''))) continue;
      const status = String(record.status || '').toLowerCase();
      if (['sent', 'accepted', 'smtp_accepted', 'delivered'].includes(status) ||
          (status === 'bounced' && Boolean(record.originalMessageId || record.messageId)) ||
          (referral && record.targetEmail && record.messageId)) remember(record);
    }
  }
  for (const name of ['sent_log.json', 'sent_log.json.bak', 'new_sent_log.json', 'new_sent_log.json.migrated']) {
    read(path.join(directory, name));
  }
  read(path.join(directory, 'referral_reroute_log.json'), true);
  for (const [folder, pattern] of [
    ['success', /^sent_\d+\.json$/],
    ['sent_logs', /^sent_log_archive_.+\.json$/],
    ['backups', /^sent_log.*\.json(?:\.bak)?$/]
  ]) {
    const parent = path.join(directory, folder);
    if (!fs.existsSync(parent)) continue;
    for (const file of fs.readdirSync(parent).filter(file => pattern.test(file))) read(path.join(parent, file));
  }
}

function createOutreachGuard(directory) {
  const claims = path.join(directory, 'outreach-claims');
  let historicalKeys;

  function history() {
    if (historicalKeys) return historicalKeys;
    const loaded = new Set();
    try {
      readHistory(directory, record => outreachKeys(record).forEach(key => loaded.add(key)));
    } catch (error) {
      throw new Error('Outreach paused because its send history could not be read.', { cause: error });
    }
    historicalKeys = loaded;
    return historicalKeys;
  }

  const claimFile = key => path.join(claims, createHash('sha256').update(key).digest('hex'));

  function duplicate(contact) {
    const existing = history();
    return outreachKeys(contact).some(key => existing.has(key) || fs.existsSync(claimFile(key)));
  }

  function duplicateError() {
    return Object.assign(new Error('Outreach already sent or in progress for this company or address.'), { code: 'OUTREACH_DUPLICATE' });
  }

  function assertNew(contact) {
    if (duplicate(contact)) throw duplicateError();
  }

  async function sendOnce(contact, send) {
    assertNew(contact);
    const keys = outreachKeys(contact).sort();
    if (!keys.some(key => key.startsWith('email:'))) throw new Error('An address is required to check outreach history.');
    fs.mkdirSync(claims, { recursive: true, mode: 0o700 });
    const acquired = [];
    const release = () => {
      for (const file of acquired) fs.rmSync(file, { force: true });
    };
    try {
      for (const key of keys) {
        const file = claimFile(key);
        const handle = fs.openSync(file, 'wx', 0o600);
        acquired.push(file);
        try {
          fs.writeFileSync(handle, new Date().toISOString());
          fs.fsyncSync(handle);
        } finally {
          fs.closeSync(handle);
        }
      }
    } catch (error) {
      release();
      if (error.code === 'EEXIST') throw duplicateError();
      throw error;
    }

    let result;
    try {
      result = await send();
    } catch (error) {
      // An explicit SMTP rejection permits a retry. A disconnected session may have accepted DATA.
      if ((error.responseCode >= 400 && error.responseCode < 600) || ['EAUTH', 'SENDER_REMOVED', 'GMAIL_SENDER_LIMITED'].includes(error.code)) release();
      throw error;
    }
    if (!result?.accepted?.length) {
      release();
      throw new Error('The SMTP server did not accept the recipient.');
    }
    for (const key of keys) history().add(key);
    return result;
  }

  return { duplicate, sendOnce, assertNew };
}

module.exports = {
  ...createOutreachGuard(path.join(__dirname, '../data')),
  createOutreachGuard, outreachKeys
};
