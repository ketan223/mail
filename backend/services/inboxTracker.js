const { getAccounts: getSenderAccounts } = require('./senderAccounts');
const tls = require('tls');
const fs = require('fs');
const path = require('path');
const { createHash } = require('node:crypto');
const { simpleParser } = require('mailparser');
const { extractImapLiterals } = require('./imapLiteralParser');
const { classifyEmailResponse } = require('./emailClassifier');
const { createCleanSnippet, separateQuotedThread, sanitizeHtml, formatFileSize } = require('./emailContentCleaner');

try {
  require('dotenv').config({ path: path.join(__dirname, '../.env') });
} catch (e) {}

const DATA_DIR = path.join(__dirname, '../data');
const RESPONSES_FILE = path.join(DATA_DIR, 'inbox_responses.json');
const { extractDeliveryFailures, isDeliveryDaemon } = require('./deliveryNotices');
const { recordDeliveryFailures } = require('./recordDeliveryFailure');
const sentLogManager = require('./sentLogManager');
const tataTrustWatcher = require('./tataTrustWatcher');
const { mergeInboxSnapshot } = require('./inboxSnapshot');

function getInboxAccounts() {
  return getSenderAccounts().filter(account => account.active);
}

// Fetch RFC822 full message buffers for a single Gmail account via IMAP
function fetchSingleAccountChunks(acc, maxMessages = 150) {
  return new Promise((resolve) => {
    let socket;
    try {
      socket = tls.connect(993, 'imap.gmail.com', { servername: 'imap.gmail.com' });
      socket.setEncoding('binary');
      socket.setTimeout(25000);
    } catch (e) {
      return resolve({ user: acc.user, label: acc.label, error: e.message, rawMessages: [] });
    }

    let buf = '';
    let step = 'WAIT_GREETING';
    const rawMessages = [];
    let isFinished = false;

    function safeClose(error) {
      if (isFinished) return;
      isFinished = true;
      if (timeoutTimer) clearTimeout(timeoutTimer);
      try { socket.write('X LOGOUT\r\n'); } catch (e) {}
      try { socket.destroy(); } catch (e) {}
      resolve({ user: acc.user, label: acc.label, rawMessages, error });
    }

    const timeoutTimer = setTimeout(() => {
      safeClose('Gmail did not finish syncing in time.');
    }, 30000);

    const status = tag => new RegExp(`(?:^|\\r\\n)${tag} (OK|NO|BAD)\\b[^\\r\\n]*\\r\\n`).exec(buf)?.[1];
    socket.on('data', (chunk) => {
      if (step === 'FETCH') return;
      buf += chunk;

      if (step === 'WAIT_GREETING' && /^\* OK\b[^\r\n]*\r\n/.test(buf)) {
        buf = '';
        step = 'LOGIN';
        const quote = value => '"' + value.replace(/["\\]/g, '\\$&') + '"';
        socket.write(`A1 LOGIN ${quote(acc.user)} ${quote(acc.pass)}\r\n`);
      } else if (step === 'LOGIN' && status('A1')) {
        if (status('A1') !== 'OK') {
          return safeClose('Gmail rejected the sign-in. Check the account and app password.');
        }
        buf = '';
        step = 'SELECT';
        socket.write('A2 SELECT INBOX\r\n');
      } else if (step === 'SELECT' && status('A2')) {
        if (status('A2') !== 'OK') {
          return safeClose('Gmail did not let the app open this inbox.');
        }
        buf = '';
        step = 'SEARCH';
        const matches = ['SUBJECT "Application"', 'SUBJECT "Intern"', 'SUBJECT "Re:"',
          'SUBJECT "Interview"', 'SUBJECT "Assessment"', 'SUBJECT "Recruitment"', 'SUBJECT "Next Steps"',
          'FROM "mailer-daemon"', 'FROM "postmaster"', 'FROM "MicrosoftExchange"',
          'SUBJECT "Delivery Status Notification"', 'SUBJECT "Undeliverable"'];
        const query = matches.reduceRight((rest, term) => `OR (${term}) (${rest})`);
        socket.write(`A3 SEARCH SINCE "01-Sep-2026" ${query}\r\n`);
      } else if (step === 'SEARCH' && status('A3')) {
        if (status('A3') !== 'OK') return safeClose('Gmail did not complete the message search.');
        const match = buf.match(/\* SEARCH ([\d\s]+)/);
        buf = '';
        if (match && match[1].trim()) {
          const allIds = match[1].trim().split(/\s+/).map(Number).filter(Boolean);
          const recentIds = allIds.slice(-maxMessages);
          if (recentIds.length === 0) {
            return safeClose();
          }
          step = 'FETCH';
          batchFetchFullMessages(socket, recentIds, rawMessages, safeClose);
        } else {
          safeClose();
        }
      }
    });

    socket.on('error', () => safeClose('Could not connect to Gmail.'));
    socket.on('timeout', () => safeClose('Gmail did not finish syncing in time.'));
    socket.on('close', () => safeClose('Gmail closed the connection before sync finished.'));
  });
}

// Fetch in safe batches of 25 full RFC822 messages
function batchFetchFullMessages(socket, allIds, rawMessages, onDone) {
  const BATCH_SIZE = 25;
  let batchIndex = 0;
  let currentBuf = '';

  function sendNextBatch() {
    if (batchIndex * BATCH_SIZE >= allIds.length) {
      return onDone();
    }

    const slice = allIds.slice(batchIndex * BATCH_SIZE, (batchIndex + 1) * BATCH_SIZE);
    currentBuf = '';
    const tag = `B${batchIndex}`;

    function dataHandler(d) {
      currentBuf += d;
      const response = new RegExp(`(?:^|\\r\\n)${tag} (OK|NO|BAD)\\b[^\\r\\n]*\\r\\n`).exec(currentBuf);
      if (response) {
        socket.removeListener('data', dataHandler);
        if (response[1] !== 'OK') return onDone('Gmail could not retrieve the messages.');
        // Use robust IMAP literal extractor
        const extracted = extractImapLiterals(Buffer.from(currentBuf, 'binary'));
        extracted.forEach(item => rawMessages.push(item));
        batchIndex++;
        sendNextBatch();
      }
    }

    socket.on('data', dataHandler);
    socket.write(`${tag} FETCH ${slice.join(',')} (BODY.PEEK[])\r\n`);
  }

  sendNextBatch();
}

// Process raw RFC822 message buffers with mailparser
async function processAccountRawMessages(rawMessages, domainToCompanyMap, emailToCompanyMap, sentHistory, acc) {
  const genuineList = [];
  const automatedList = [];
  let bouncesDetected = 0;
  const deliveryFailures = [];

  const myAccounts = new Set(getSenderAccounts().map(account => account.user));

  const marketingDomains = new Set([
    'linkedin.com', 'jobleads.com', 'unstop.news', 'unstop.com', 'devpost.com',
    'coursera.org', 'glassdoor.com', 'internshala.com', 'naukri.com', 'foundit.in',
    'indeed.com', 'medium.com', 'hackerrank.com', 'leetcode.com', 'github.com',
    'google.com', 'youtube.com', 'twitter.com', 'x.com'
  ]);

  for (const rawBuf of rawMessages) {
    let parsed;
    try {
      parsed = await simpleParser(rawBuf);
    } catch (parseErr) {
      console.warn(`[INBOX-PARSE] Could not parse message: ${parseErr.message}`);
      continue;
    }

    const fromObj = parsed.from?.value?.[0] || {};
    const senderEmail = (fromObj.address || '').toLowerCase().trim();
    let senderName = fromObj.name || parsed.from?.text || senderEmail;
    senderName = senderName.replace(/<[^>]+>/g, '').replace(/["']/g, '').trim() || senderEmail;

    const senderDomain = senderEmail.split('@')[1] || '';

    // Ignore self-sent emails
    if (myAccounts.has(senderEmail)) {
      continue;
    }

    const subject = (parsed.subject || '(No Subject)').trim();
    const dateObj = parsed.date ? new Date(parsed.date) : new Date();
    const dateStr = dateObj.toUTCString();
    const messageId = parsed.messageId || `local:${createHash('sha256').update(rawBuf).digest('hex')}`;
    const inReplyTo = parsed.inReplyTo || '';

    const bodyText = (parsed.text || '').trim();
    const bodyHtml = sanitizeHtml(parsed.html || '');

    // Thread separation
    const { replyText, quotedText } = separateQuotedThread(bodyText);
    const bodySnippet = createCleanSnippet(replyText || bodyText, 260);

    // Classification
    const classificationResult = classifyEmailResponse({
      fromRaw: `${senderName} <${senderEmail}>`,
      senderEmail,
      subject,
      bodyText,
      bodySnippet
    });

    // CRITICAL: TATA TRUST SPECIAL WATCHER & INTERCEPTOR
    const isTataTrust = tataTrustWatcher.isTataTrustEmail({
      senderEmail,
      senderName,
      subject,
      bodyText
    });

    if (isTataTrust) {
      classificationResult.category = 'genuine';
      classificationResult.classification = 'INTERVIEW_SHORTLIST';
      classificationResult.tag = '🚨 TATA TRUST OFFICIAL';
      classificationResult.tagType = 'interview';
      classificationResult.priority = 'CRITICAL';
      classificationResult.reason = 'Tata Trust official communication / grant / scholarship reply';
    }

    if (!isTataTrust && (classificationResult.category === 'bounce' || isDeliveryDaemon(senderEmail))) {
      bouncesDetected++;
      const failures = extractDeliveryFailures({
        from: senderEmail, subject, text: bodyText, raw: rawBuf.toString('utf8'),
        attachments: parsed.attachments, inReplyTo
      });
      for (const failure of failures) {
        deliveryFailures.push({
          ...failure, senderAccount: acc.user, noticeId: parsed.messageId,
          date: parsed.date?.toISOString()
        });
      }
      continue;
    }

    // Ignore marketing newsletters (NEVER ignore Tata Trust)
    if (!isTataTrust && (marketingDomains.has(senderDomain) || /jobleads|linkedin|unstop|devpost/i.test(senderDomain) || /jobleads/i.test(senderName) || senderEmail.includes('noreply@linkedin.com') || senderEmail.includes('jobalerts-noreply'))) {
      continue;
    }

    // Match company name
    let matchedCompany = domainToCompanyMap.get(senderDomain) || emailToCompanyMap.get(senderEmail) || '';
    if (!matchedCompany) {
      // Check subject for company name patterns
      const subCompM = subject.match(/-\s*Ketan(?:\s*Tiwari)?\s*-\s*([^-]+)$/i) ||
                       subject.match(/at\s+([A-Za-z0-9\s.]+)(?:!|\.|$)/i) ||
                       subject.match(/Application:\s*([^-]+)/i);
      if (subCompM && subCompM[1].trim()) {
        matchedCompany = subCompM[1].replace(/Application|Software|Intern|AI|Engineering/gi, '').trim();
      }
    }
    if (isTataTrust) {
      matchedCompany = 'Tata Trusts';
    } else if (!matchedCompany) {
      const domainBase = senderDomain.split('.')[0];
      if (domainBase) {
        matchedCompany = domainBase.charAt(0).toUpperCase() + domainBase.slice(1);
      }
    }

    // Application relatedness check
    const isApplicationRelated = isTataTrust ||
                                 /Application|Intern|Software|Developer|Full\s*Stack|AI|Candidate|Interview|Hiring|Opportunity|Next\s*step|Assessment|Job\s*Application/i.test(subject) ||
                                 /Application|Intern|Software|Developer|Full\s*Stack|AI|Candidate|Interview|Hiring|Opportunity|Assessment|CTC|Notice\s*Period/i.test(bodySnippet) ||
                                 domainToCompanyMap.has(senderDomain) ||
                                 emailToCompanyMap.has(senderEmail);

    if (!isApplicationRelated) {
      continue;
    }

    // Attachments metadata
    const attachments = (parsed.attachments || []).map(att => ({
      filename: att.filename || 'attachment',
      contentType: att.contentType || 'application/octet-stream',
      size: att.size || 0,
      sizeFormatted: formatFileSize(att.size || 0)
    }));

    const item = {
      id: messageId,
      recipientAccount: acc.user,
      recipientLabel: acc.label,
      senderName,
      senderEmail,
      company: matchedCompany,
      subject,
      messageDate: parsed.date && Number.isFinite(dateObj.getTime()) ? dateObj.toISOString() : null,
      date: dateStr,
      dateFormatted: formatDate(dateStr),
      bodySnippet: bodySnippet || 'No preview text available.',
      bodyText: replyText || bodyText,
      bodyHtml: bodyHtml || '',
      quotedThread: quotedText || '',
      attachments,
      category: classificationResult.category,
      classification: classificationResult.classification,
      tag: classificationResult.tag,
      tagType: classificationResult.tagType,
      actionPriority: classificationResult.priority,
      confidence: classificationResult.confidence,
      reason: classificationResult.reason,
      inReplyTo,
      gmailSearchUrl: `https://mail.google.com/mail/?authuser=${encodeURIComponent(acc.user)}#search/${encodeURIComponent(senderEmail)}`
    };

    if (isTataTrust) {
      item.isTataTrust = true;
      tataTrustWatcher.recordReply(item);
    }

    if (item.category === 'genuine') {
      genuineList.push(item);
    } else {
      automatedList.push(item);
    }
  }

  return {
    genuine: genuineList,
    automated: automatedList,
    bouncesDetected,
    deliveryFailures
  };
}

// Master Multi-Inbox IMAP Synchronizer
let pendingSync;

function syncInboxResponses(options) {
  pendingSync ||= syncMailboxes(options).finally(() => { pendingSync = null; });
  return pendingSync;
}

async function syncMailboxes({ maxMessages = 150 } = {}) {
  const accounts = getInboxAccounts();
  if (accounts.length === 0) {
    throw new Error('Connect a Gmail sender before syncing mailboxes.');
  }

  // Load sent history to match company and domain
  const sentHistory = sentLogManager.getActiveHistory();

  const domainToCompanyMap = new Map();
  const emailToCompanyMap = new Map();
  sentHistory.forEach(s => {
    if (s.email) {
      const e = s.email.toLowerCase().trim();
      const comp = s.company || '';
      emailToCompanyMap.set(e, comp);
      const d = e.split('@')[1];
      if (d) domainToCompanyMap.set(d.toLowerCase().trim(), comp);
    }
  });

  const allGenuine = [];
  const allAutomated = [];
  let totalBouncesDetected = 0;
  let totalScanned = 0;
  const allDeliveryFailures = [];
  const byAccountStats = {};

  const previous = getCachedResponses();
  let completed = 0;

  const fetches = new Map();
  for (let start = 0; start < accounts.length; start += 3) {
    await Promise.all(accounts.slice(start, start + 3).map(async account => {
      fetches.set(account.user, await fetchSingleAccountChunks(account, maxMessages));
    }));
  }
  for (const acc of accounts) {
    try {
      const res = fetches.get(acc.user);
      if (res.error) throw new Error(res.error);
      totalScanned += (res.rawMessages || []).length;
      const parsed = await processAccountRawMessages(res.rawMessages || [], domainToCompanyMap, emailToCompanyMap, sentHistory, acc);

      totalBouncesDetected += parsed.bouncesDetected;
      allDeliveryFailures.push(...parsed.deliveryFailures);

      allGenuine.push(...parsed.genuine);
      allAutomated.push(...parsed.automated);
      byAccountStats[acc.user] = { user: acc.user, label: acc.label };
      completed++;
    } catch (err) {
      console.warn(`IMAP sync error for account ${acc.user}:`, err.message);
      byAccountStats[acc.user] = {
        user: acc.user,
        label: acc.label,
        genuineCount: 0,
        automatedCount: 0,
        totalCount: 0,
        error: err.message
      };
    }
  }

  const deliveryUpdates = recordDeliveryFailures(allDeliveryFailures, 'gmail_inbox_sync');

  const snapshot = mergeInboxSnapshot(previous, { genuine: allGenuine, automated: allAutomated }, byAccountStats);
  const resultData = {
    lastSyncedAt: completed ? new Date().toISOString() : previous.lastSyncedAt,
    totalScanned,
    bouncesFiltered: completed ? totalBouncesDetected : (previous.bouncesFiltered || 0),
    deliveryUpdates,
    sync: { completed, attempted: accounts.length },
    stats: {
      genuineCount: snapshot.genuine.length,
      automatedCount: snapshot.automated.length,
      bouncesCount: completed ? totalBouncesDetected : (previous.stats?.bouncesCount || 0),
      accounts: snapshot.accounts
    },
    accounts: accounts.map(account => account.user),
    genuine: snapshot.genuine,
    automated: snapshot.automated
  };

  const temporary = RESPONSES_FILE + '.tmp';
  fs.writeFileSync(temporary, JSON.stringify(resultData, null, 2), 'utf8');
  fs.renameSync(temporary, RESPONSES_FILE);
  return resultData;
}

function formatDate(dateStr) {
  try {
    const d = new Date(dateStr);
    if (isNaN(d.getTime())) return dateStr;
    return d.toLocaleString('en-IN', {
      month: 'short',
      day: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
      hour12: true
    });
  } catch (e) {
    return dateStr;
  }
}

// Get cached responses without hitting IMAP
function getCachedResponses() {
  try {
    if (fs.existsSync(RESPONSES_FILE)) {
      return JSON.parse(fs.readFileSync(RESPONSES_FILE, 'utf8') || '{}');
    }
  } catch (e) {}
  return {
    lastSyncedAt: null,
    totalScanned: 0,
    bouncesFiltered: 0,
    stats: { genuineCount: 0, automatedCount: 0, bouncesCount: 0, accounts: {} },
    accounts: [],
    genuine: [],
    automated: []
  };
}

module.exports = {
  syncInboxResponses,
  getCachedResponses
};
