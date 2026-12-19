const { getAccounts: getSenderAccounts } = require('./senderAccounts');
const fs = require('fs');
const path = require('path');
const tls = require('tls');
const { exec } = require('child_process');
const { simpleParser } = require('mailparser');
const { extractImapLiterals } = require('./imapLiteralParser');
const { createCleanSnippet, sanitizeHtml, formatFileSize } = require('./emailContentCleaner');

try {
  require('dotenv').config({ path: path.join(__dirname, '../.env') });
} catch (e) {}

const DATA_DIR = path.join(__dirname, '../data');
const TATA_FILE = path.join(DATA_DIR, 'tata_trust_replies.json');

// STRICT CUTOFF: Only watch for new replies since 09 November 2026 (ignore all old Jan/Feb/past emails)
const TATA_CUTOFF_DATE = new Date('2026-11-09T00:00:00.000Z');

function isOwnAccount(email) {
  return getSenderAccounts().some(account => account.user === email);
}

// Initialize storage if not already present
function initStorage() {
  if (!fs.existsSync(DATA_DIR)) {
    fs.mkdirSync(DATA_DIR, { recursive: true });
  }
  if (!fs.existsSync(TATA_FILE)) {
    fs.writeFileSync(TATA_FILE, JSON.stringify({
      watcherActive: true,
      filterCriteria: 'Incoming replies to Tata Trusts Means Grant sent since 09-Nov-2026',
      cutoffDate: TATA_CUTOFF_DATE.toISOString(),
      lastCheckedAt: new Date().toISOString(),
      replies: [],
      unreadCount: 0
    }, null, 2), 'utf8');
  }
}

initStorage();

function loadStorage() {
  try {
    if (fs.existsSync(TATA_FILE)) {
      return JSON.parse(fs.readFileSync(TATA_FILE, 'utf8'));
    }
  } catch (e) {
    console.error('[TATA-WATCHER] Error loading storage:', e.message);
  }
  return { watcherActive: true, replies: [], unreadCount: 0, lastCheckedAt: new Date().toISOString() };
}

function saveStorage(data) {
  try {
    data.unreadCount = (data.replies || []).filter(r => !r.acknowledged).length;
    data.lastCheckedAt = new Date().toISOString();
    fs.writeFileSync(TATA_FILE, JSON.stringify(data, null, 2), 'utf8');
  } catch (e) {
    console.error('[TATA-WATCHER] Error saving storage:', e.message);
  }
}

// Strict check: Must be an INCOMING email from Tata Trusts received on/after 09-Nov-2026
function isTataTrustEmail({ senderEmail = '', senderName = '', subject = '', bodyText = '', date = null } = {}) {
  const emailLower = (senderEmail || '').toLowerCase().trim();
  const nameLower = (senderName || '').toLowerCase().trim();
  const subLower = (subject || '').toLowerCase().trim();

  // 1. NEVER match self-sent or forwarded emails by Ketan
  if (isOwnAccount(emailLower) || emailLower.includes('tiwariketan045') || emailLower.includes('ketan.devil')) {
    return false;
  }

  // 2. Date check: strictly on or after 09-Nov-2026
  if (date) {
    const dObj = new Date(date);
    if (!isNaN(dObj.getTime()) && dObj < TATA_CUTOFF_DATE) {
      return false; // Old historical email, reject!
    }
  }

  const domain = emailLower.split('@')[1] || '';

  // 3. Official Tata Trusts address or Means Grant communication
  const isTataDomain = domain === 'tatatrusts.org' || domain.endsWith('.tatatrusts.org') || emailLower.includes('tatatrust');
  const isMeansGrant = subLower.includes('means grant') || subLower.includes('tata trusts') || subLower.includes('tata trust');

  if (isTataDomain) return true;
  if (isMeansGrant && (domain.includes('tata') || nameLower.includes('tata'))) return true;
  if (emailLower === 'igpedu@tatatrusts.org') return true;

  return false;
}

// Record genuine new Tata Trust reply
function recordReply(item) {
  const store = loadStorage();

  // Guard: ensure date is strictly >= 09-Nov-2026
  if (item.date) {
    const d = new Date(item.date);
    if (!isNaN(d.getTime()) && d < TATA_CUTOFF_DATE) {
      return store; // reject past email
    }
  }

  // Guard: reject self-sent
  if (isOwnAccount((item.senderEmail || '').toLowerCase().trim())) {
    return store;
  }

  const existingIdx = store.replies.findIndex(r => 
    (r.id && item.id && r.id === item.id) ||
    (r.senderEmail === item.senderEmail && r.subject === item.subject)
  );

  if (existingIdx >= 0) {
    store.replies[existingIdx] = { ...store.replies[existingIdx], ...item };
  } else {
    const directGmailUrl = `https://mail.google.com/mail/?authuser=${encodeURIComponent(item.recipientAccount || 'tiwariketan045@gmail.com')}#search/from%3A%28tatatrusts.org%29+OR+subject%3A%28Means+Grant%29`;
    const newEntry = {
      ...item,
      gmailSearchUrl: directGmailUrl,
      acknowledged: false,
      detectedAt: new Date().toISOString()
    };
    store.replies.unshift(newEntry);
    console.log(`\n======================================================`);
    console.log(`🚨🚨🚨 [TATA TRUST NEW REPLY DETECTED!] 🚨🚨🚨`);
    console.log(`From: ${item.senderName} <${item.senderEmail}>`);
    console.log(`Subject: "${item.subject}"`);
    console.log(`Received: ${item.date}`);
    console.log(`Account: ${item.recipientAccount}`);
    console.log(`======================================================\n`);
  }

  saveStorage(store);
  return store;
}

function acknowledgeReply(id) {
  const store = loadStorage();
  if (id === 'all') {
    store.replies.forEach(r => { r.acknowledged = true; });
  } else {
    const target = store.replies.find(r => r.id === id);
    if (target) target.acknowledged = true;
  }
  saveStorage(store);
  return store;
}

function getStatus() {
  const store = loadStorage();
  const unacknowledged = (store.replies || []).filter(r => !r.acknowledged);
  return {
    watcherActive: true,
    targetOutreachDate: '09-Nov-2026',
    targetSubject: 'Submission of Tata Trusts Means Grant Application – Academic Year 2026–27',
    targetRecipient: 'igpedu@tatatrusts.org',
    hasNewReply: unacknowledged.length > 0,
    unreadCount: unacknowledged.length,
    latestReply: unacknowledged.length > 0 ? unacknowledged[0] : ((store.replies && store.replies[0]) || null),
    allReplies: store.replies || [],
    lastCheckedAt: store.lastCheckedAt
  };
}

// Open Gmail directly in user's default browser (Chrome/Edge)
function openInEmailClient(account = 'tiwariketan045@gmail.com') {
  const url = `https://mail.google.com/mail/?authuser=${encodeURIComponent(account)}#search/from%3A%28tatatrusts.org%29+OR+subject%3A%28Means+Grant%29`;
  const cmd = process.platform === 'win32'
    ? `start "" "${url}"`
    : (process.platform === 'darwin' ? `open "${url}"` : `xdg-open "${url}"`);

  exec(cmd, (err) => {
    if (err) console.warn('[TATA-WATCHER] Could not launch browser:', err.message);
  });

  return { success: true, url, account };
}

// Active IMAP fetcher checking INBOX for Tata Trust replies SINCE 09-Nov-2026
async function scanAccountForTataTrust(acc) {
  return new Promise((resolve) => {
    let socket;
    try {
      socket = tls.connect(993, 'imap.gmail.com', { servername: 'imap.gmail.com' });
      socket.setEncoding('binary');
      socket.setTimeout(20000);
    } catch (e) {
      return resolve([]);
    }

    let buf = '';
    let step = 'WAIT_GREETING';
    const foundItems = [];
    let isFinished = false;

    function safeClose() {
      if (isFinished) return;
      isFinished = true;
      try { socket.write('X LOGOUT\r\n'); } catch (e) {}
      try { socket.destroy(); } catch (e) {}
      resolve(foundItems);
    }

    const timer = setTimeout(safeClose, 25000);

    socket.on('data', async (chunk) => {
      buf += chunk;

      if (step === 'WAIT_GREETING' && buf.includes('* OK')) {
        buf = ''; step = 'LOGIN';
        socket.write(`A1 LOGIN "${acc.user}" "${acc.pass}"\r\n`);
      } else if (step === 'LOGIN' && buf.includes('A1 ')) {
        if (!buf.includes('A1 OK')) return safeClose();
        buf = ''; step = 'SELECT';
        socket.write('A2 SELECT INBOX\r\n');
      } else if (step === 'SELECT' && buf.includes('A2 ')) {
        if (!buf.includes('A2 OK')) return safeClose();
        buf = ''; step = 'SEARCH';
        // STRICTLY SINCE 09-Nov-2026
        socket.write('A3 SEARCH SINCE "09-Nov-2026" OR (FROM "tatatrusts.org") (OR (FROM "tatatrust") (OR (SUBJECT "Tata Trust") (SUBJECT "Means Grant")))\r\n');
      } else if (step === 'SEARCH' && buf.includes('A3 ')) {
        const match = buf.match(/\* SEARCH ([\d\s]+)/);
        buf = '';
        if (match && match[1].trim()) {
          const allIds = match[1].trim().split(/\s+/).map(Number).filter(Boolean);
          if (allIds.length === 0) return safeClose();
          step = 'FETCH';
          
          let fetchBuf = '';
          const tag = 'A4';

          function onFetchData(d) {
            fetchBuf += d;
            if (fetchBuf.includes(`${tag} OK`)) {
              socket.removeListener('data', onFetchData);
              const extracted = extractImapLiterals(Buffer.from(fetchBuf, 'binary'));
              (async () => {
                for (const rawBuf of extracted) {
                  try {
                    const parsed = await simpleParser(rawBuf);
                    const fromObj = parsed.from?.value?.[0] || {};
                    const senderEmail = (fromObj.address || '').toLowerCase().trim();
                    const senderName = fromObj.name || parsed.from?.text || senderEmail;
                    const subject = (parsed.subject || '(No Subject)').trim();
                    const bodyText = (parsed.text || '').trim();
                    const dateObj = parsed.date ? new Date(parsed.date) : new Date();

                    if (isTataTrustEmail({ senderEmail, senderName, subject, bodyText, date: dateObj })) {
                      const messageId = parsed.messageId || (`tata_${Date.now()}_${Math.random().toString(36).substr(2, 6)}`);

                      foundItems.push({
                        id: messageId,
                        recipientAccount: acc.user,
                        recipientLabel: acc.label,
                        senderName,
                        senderEmail,
                        subject,
                        messageDate: parsed.date && Number.isFinite(dateObj.getTime()) ? dateObj.toISOString() : null,
                        date: dateObj.toUTCString(),
                        bodySnippet: createCleanSnippet(bodyText, 300),
                        bodyText,
                        bodyHtml: sanitizeHtml(parsed.html || ''),
                        attachments: (parsed.attachments || []).map(att => ({
                          filename: att.filename || 'file',
                          contentType: att.contentType || 'application/octet-stream',
                          size: att.size || 0,
                          sizeFormatted: formatFileSize(att.size || 0)
                        })),
                        isTataTrust: true,
                        gmailSearchUrl: `https://mail.google.com/mail/?authuser=${encodeURIComponent(acc.user)}#search/from%3A%28tatatrusts.org%29+OR+subject%3A%28Means+Grant%29`
                      });
                    }
                  } catch (pErr) {}
                }
                clearTimeout(timer);
                safeClose();
              })();
            }
          }

          socket.on('data', onFetchData);
          socket.write(`${tag} FETCH ${allIds.join(',')} (BODY.PEEK[])\r\n`);
        } else {
          clearTimeout(timer);
          safeClose();
        }
      }
    });

    socket.on('error', () => safeClose());
    socket.on('timeout', () => safeClose());
  });
}

// Active synchronizer across all configured inboxes
async function syncTataTrust() {
  const accounts = getSenderAccounts().filter(account => account.active);

  let newItemsCount = 0;
  for (const acc of accounts) {
    try {
      const items = await scanAccountForTataTrust(acc);
      for (const item of items) {
        const store = loadStorage();
        const exists = (store.replies || []).some(r => r.id === item.id || (r.senderEmail === item.senderEmail && r.subject === item.subject));
        if (!exists) {
          recordReply(item);
          newItemsCount++;
        }
      }
    } catch (e) {
      console.warn(`[TATA-SYNC] Error checking ${acc.user}:`, e.message);
    }
  }

  return { success: true, newItemsCount, status: getStatus() };
}

module.exports = {
  isTataTrustEmail,
  recordReply,
  acknowledgeReply,
  getStatus,
  openInEmailClient,
  syncTataTrust,
  TATA_CUTOFF_DATE
};
