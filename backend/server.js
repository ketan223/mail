const express = require('express');
const multer = require('multer');
const nodemailer = require('nodemailer');
const path = require('path');
const fs = require('fs');
const dns = require('dns').promises;
require('dns').setServers(['8.8.8.8', '1.1.1.1', '8.8.4.4']);
const pdfParse = require('pdf-parse');
require('dotenv').config({ path: path.join(__dirname, '.env') });
const { MASTER_COMPANIES, getFreshCandidates, discoverNextBatchLeads } = require('./data/company_directory');
const { FOREIGN_MASTER_COMPANIES, getFreshForeignCandidates } = require('./data/foreign_company_directory');
const { discoverCompaniesViaMistral, extractHiringListings } = require('./services/aiCompanyDiscovery');
const tavilySearch = require('./services/tavilySearchService');
const { modes: hiringModes, runHiringScan, stillActionable } = require('./services/hiringDriveRadar');
const { boardSeeds, readBoard } = require('./services/publicHiringBoards');
const { syncInboxResponses, getCachedResponses } = require('./services/inboxTracker');
const bouncePurgeService = require('./services/bouncePurgeService');
const { validateRecipient, normalizeEmail, validateSyntax, resolveDomainDns } = require('./services/emailValidator');
const suppressionService = require('./services/suppressionService');
const { recordDeliveryFailures } = require('./services/recordDeliveryFailure');
const { buildFollowUps, indiaDay, listingFreshness, parseDay } = require('./services/workspacePlanning');
const sentLogManager = require('./services/sentLogManager');
const { sanitizeApexDomain } = require('./services/leadDeduplicator');
const outreach = require('./services/outreachDeduplication');
const referralRerouteService = require('./services/referralRerouteService');
const tataTrustWatcher = require('./services/tataTrustWatcher');
const { getAccounts: getSenderAccounts, addAccount, updateLimit, removeAccount, requireActiveSender, requireAvailableSender,
  markGmailLimited, isGmailDailyLimit, campaignLimits, reserveSender,
  dailyLimit: validateSenderLimit, MAX_DAILY_LIMIT, NEW_DAILY_LIMIT } = require('./services/senderAccounts');
const workspaceAuth = require('./services/workspaceAuth');
const {
  classifyLead,
  MUMBAI_INTERNSHIP_SUBJECT_TEMPLATE,
  MUMBAI_INTERNSHIP_MESSAGE_TEMPLATE,
  INDIAN_REMOTE_SUBJECT_TEMPLATE,
  INDIAN_REMOTE_MESSAGE_TEMPLATE,
  FOREIGN_SUBJECT_TEMPLATE,
  FOREIGN_MESSAGE_TEMPLATE,
  RESUME_2027_INTERN,
  RESUME_2026_TECH
} = require('./services/locationRouter');

// Safe HTML entity escaping to prevent token injection / formatting corruption
function escapeHtml(text) {
  if (!text) return '';
  return String(text)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#039;');
}

// In-Memory PDF Buffer Cache (Zero repeated disk reads on hot loop)
const PDF_BUFFER_CACHE = new Map();
function getCachedPdfBuffer(filePath) {
  if (!filePath) return null;
  if (PDF_BUFFER_CACHE.has(filePath)) {
    return PDF_BUFFER_CACHE.get(filePath);
  }
  if (fs.existsSync(filePath)) {
    const buf = fs.readFileSync(filePath);
    PDF_BUFFER_CACHE.set(filePath, buf);
    return buf;
  }
  return null;
}

// In-Memory Catalog Caches (Zero repeated 1.3MB JSON disk reads)
let _cachedHrContacts = null;
function getCachedHrContacts(contactsPath) {
  if (_cachedHrContacts) return _cachedHrContacts;
  try {
    if (fs.existsSync(contactsPath)) {
      _cachedHrContacts = JSON.parse(fs.readFileSync(contactsPath, 'utf8') || '[]');
      return _cachedHrContacts;
    }
  } catch (e) {}
  return [];
}

let _cachedUnverifiedLeads = null;
function getCachedUnverifiedLeads(unvPath) {
  if (_cachedUnverifiedLeads) return _cachedUnverifiedLeads;
  try {
    if (fs.existsSync(unvPath)) {
      _cachedUnverifiedLeads = JSON.parse(fs.readFileSync(unvPath, 'utf8') || '[]');
      return _cachedUnverifiedLeads;
    }
  } catch (e) {}
  return [];
}

const app = express();
const PORT = process.env.PORT || 5000;
const manualStartup = process.env.WORKSPACE_MANUAL_START === 'true';

process.on('uncaughtException', (err) => {
  console.error('[UNCAUGHT EXCEPTION]', err && err.stack ? err.stack : err);
});
process.on('unhandledRejection', (reason) => {
  console.error('[UNHANDLED REJECTION]', reason);
});

// Ensure data directory exists
const DATA_DIR = path.join(__dirname, 'data');
if (!fs.existsSync(DATA_DIR)) {
  fs.mkdirSync(DATA_DIR, { recursive: true });
}

const CONTACTS_FILE = path.join(DATA_DIR, 'hr_contacts.json');
const SENT_LOG_FILE = path.join(DATA_DIR, 'sent_log.json');
const CAMPAIGN_STATE_FILE = path.join(DATA_DIR, 'campaign_state.json');
const VAULT_METADATA_FILE = path.join(DATA_DIR, 'vault_history.json');

// Initialize files if they don't exist
if (!fs.existsSync(CONTACTS_FILE)) {
  fs.writeFileSync(CONTACTS_FILE, JSON.stringify([], null, 2), 'utf8');
}
if (!fs.existsSync(SENT_LOG_FILE)) {
  fs.writeFileSync(SENT_LOG_FILE, JSON.stringify([], null, 2), 'utf8');
}
if (!fs.existsSync(VAULT_METADATA_FILE)) {
  fs.writeFileSync(VAULT_METADATA_FILE, JSON.stringify([], null, 2), 'utf8');
}

// Vault history helper with auto-seeding of initial campaigns
function getVaultHistory() {
  if (!fs.existsSync(VAULT_METADATA_FILE)) {
    fs.writeFileSync(VAULT_METADATA_FILE, JSON.stringify([], null, 2), 'utf8');
  }
  try {
    let list = JSON.parse(fs.readFileSync(VAULT_METADATA_FILE, 'utf8') || '[]');
    if (list.length === 0) {
      let sentHistory = [];
      if (fs.existsSync(SENT_LOG_FILE)) {
        sentHistory = JSON.parse(fs.readFileSync(SENT_LOG_FILE, 'utf8') || '[]');
      }
      const sentCount = sentHistory.filter(s => s.status === 'sent').length;
      if (sentCount > 0) {
        const initialDoc = {
          id: 'pdf-1',
          docNum: 1,
          label: 'PDF 1',
          filename: 'Initial HR Database',
          sourceDoc: 'PDF 1: Initial HR Database',
          uploadedAt: '2026-09-05T10:00:00.000Z',
          totalExtracted: 1528,
          totalSent: sentCount
        };
        list.push(initialDoc);
        fs.writeFileSync(VAULT_METADATA_FILE, JSON.stringify(list, null, 2), 'utf8');
      }
    }
    return list;
  } catch (e) {
    return [];
  }
}

// Middleware
const workspaceAccess = workspaceAuth(DATA_DIR, PORT, { enabled: process.env.WORKSPACE_AUTH_ENABLED === 'true' });
app.use(workspaceAccess.checkOrigin);
app.use('/api/auth', workspaceAccess.auth);
app.use(workspaceAccess.requireSession);
app.use(express.json({ limit: '20mb' }));
app.use(express.urlencoded({ extended: true, limit: '20mb' }));

// Serve frontend statically
app.get('/login', (req, res) => res.sendFile(path.join(__dirname, '../frontend/auth.html'), { cacheControl: false }));
app.use(express.static(path.join(__dirname, '../frontend')));

// Nodemailer Transporter connection pool
const transporterPool = new Map();

// Create Nodemailer transporter with connection pooling for specific account or fallback
function createTransporter(account) {
  requireActiveSender(account);
  const { user, pass } = account;

  const cacheKey = account.id;
  if (transporterPool.has(cacheKey)) {
    return transporterPool.get(cacheKey);
  }

  const transporter = nodemailer.createTransport({
    service: 'gmail',
    pool: true,
    maxConnections: 3,
    maxMessages: 100,
    rateDelta: 1000,
    rateLimit: 5,
    auth: { user, pass },
    connectionTimeout: 10000,
    greetingTimeout: 10000,
    socketTimeout: 30000
  });

  transporterPool.set(cacheKey, transporter);
  return transporter;
}

// Multer storage
const storage = multer.memoryStorage();
const pdfFileFilter = (req, file, cb) => {
  const isPdfMime = file.mimetype === 'application/pdf';
  const isPdfExt = path.extname(file.originalname).toLowerCase() === '.pdf';
  if (isPdfMime || isPdfExt) {
    cb(null, true);
  } else {
    const error = new Error('Invalid file type. Only PDF documents (.pdf) are allowed.');
    error.code = 'INVALID_FILE_TYPE';
    cb(error, false);
  }
};

const upload = multer({
  storage: storage,
  limits: { fileSize: 10 * 1024 * 1024 },
  fileFilter: pdfFileFilter
});

const EMAIL_REGEX = /^[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}$/;

// Clean raw company names (strip colons, categories, prefixes, and parentheses)
function sanitizeCompanyName(company) {
  if (!company || typeof company !== 'string') return 'your team';
  let cleaned = company.trim();

  // If there are colons (e.g., "Mysuru: Startup: Haptik", "Mangalore: Nimbus", "AI-driven logistics: Locata")
  // The actual brand name is the last component
  if (cleaned.includes(':')) {
    const parts = cleaned.split(':').map(p => p.trim()).filter(Boolean);
    if (parts.length > 0) {
      cleaned = parts[parts.length - 1];
    }
  }

  // Remove parenthetical noise like (Alternative), (YC W21), (formerly XYZ), etc.
  cleaned = cleaned.replace(/\s*\([^)]*\)/g, '').trim();

  // Remove common location prefix if any left (e.g. "Mysuru-based ...")
  cleaned = cleaned.replace(/^(mysuru|bangalore|bengaluru|mumbai|pune|delhi|hyderabad|noida|gurgaon|chennai|mangalore|india)[\s\-]+(based\s+)?/i, '').trim();

  return cleaned || company.trim();
}

// Pre-configured Resume Paths
const FOREIGN_RESUME_PATH = RESUME_2026_TECH;

const getDefaultResumePath = () => {
  if (fs.existsSync(RESUME_2026_TECH)) return RESUME_2026_TECH;
  const pActive = path.join(DATA_DIR, 'active_resume.pdf');
  if (fs.existsSync(pActive)) return pActive;
  if (fs.existsSync(RESUME_2027_INTERN)) return RESUME_2027_INTERN;
  const p1 = path.join(__dirname, '../Ketan_Resume.pdf');
  if (fs.existsSync(p1)) return p1;
  const p2 = path.join(__dirname, 'Ketan_Resume.pdf');
  if (fs.existsSync(p2)) return p2;
  return null;
};

// Check Domain MX and deliverability via emailValidator
async function checkDomainMx(email) {
  try {
    const domain = (email || '').split('@')[1];
    if (!domain) return false;
    const res = await resolveDomainDns(domain);
    return res.isDeliverable;
  } catch (err) {
    return false;
  }
}

// Full Recipient Validation wrapper (Syntax, Normalization, Suppression, DNS MX, A/AAAA fallback, Provider)
async function verifyMailboxExists(email) {
  try {
    const res = await validateRecipient(email);
    return {
      valid: res.canSend,
      reason: res.reason,
      status: res.status,
      isSuppressed: res.isSuppressed,
      isInconclusive: res.isInconclusive,
      details: res
    };
  } catch (err) {
    return { valid: false, reason: 'Validation error: ' + err.message, status: 'inconclusive' };
  }
}

// Random delay generator: 4 to 8 seconds (safer spread for 50-email batches)
const getRandomDelay = (minMs = 4000, maxMs = 8000) => {
  return Math.floor(Math.random() * (maxMs - minMs + 1)) + minMs;
};

// -------------------------------------------------------------
// CAMPAIGN ENGINE (Stateful 50-Email Batches + 30-Min Automated Pause)
// -------------------------------------------------------------
class CampaignEngine {
  constructor() {
    this.status = 'idle'; // 'idle', 'running_batch', 'waiting_pause', 'paused', 'completed', 'daily_limit_reached'
    this.isAutonomous = false;
    this.targetLocation = 'all'; // 'mumbai', 'remote', 'all'
    this.batchSize = 60; // 60 emails per batch
    this.pauseDurationMs = 0; // ZERO BREAK by default: continuous non-stop dispatch



    this.isExecutingBatch = false; // Mutex to prevent overlapping/concurrent batch loops
    this.dryRunSender = '';
    this.activePayload = null; // { resume: { filename, buffer }, senderName, subject, message }
    this.queue = [];
    this.currentBatchNumber = 0;
    this.sentInCurrentBatch = 0;
    this.totalBatches = 0;
    this.nextBatchRunTime = null;
    this.timerId = null;
    this.isCancelled = false;
    this.stats = {
      totalQueued: 0,
      sent: 0,
      failed: 0,
      skippedMx: 0
    };
    this.recentLogs = [];
    this.liveLogs = [];
    this.isAiDiscovering = false;
    this.activeDiscoveryPromise = null;
    this.waitingForLeads = false;
    this.waitingForSenders = false;
    this.limitReason = null;
    this.nextSendAt = 0;
    this.deadDomains = new Set();
  }

  // Determine if lead is Indian vs Foreign using high-precision location router
  isIndianLead(lead) {
    if (!lead) return true;
    const classification = classifyLead(lead);
    return classification.region === 'india';
  }

  // Determine if lead should receive Remote/Foreign tech template + Ketan_Tiwari_TECH.pdf
  shouldUseRemoteForeignTemplate(lead) {
    if (!lead) return false;
    const classification = classifyLead(lead);
    return classification.tier === 'foreign';
  }

  get dailyLimit() { return campaignLimits(getSenderAccounts()).total; }
  get dailyLimitIndia() { return campaignLimits(getSenderAccounts()).india; }
  get dailyLimitForeign() { return campaignLimits(getSenderAccounts()).foreign; }

  // Count emails sent today broken down by 🇮🇳 India (250 goal) vs 🌍 Foreign (150 goal)
  getTodaySentCountsByRegion(accountUser = null) {
    return sentLogManager.getTodaySentCountsByRegion(accountUser);
  }

  addLiveLog(tag, message, level = 'info') {
    const now = new Date();
    const timeStr = now.toTimeString().split(' ')[0];
    const logItem = {
      id: Date.now() + Math.random().toString(36).substr(2, 4),
      time: timeStr,
      tag: tag.toUpperCase(),
      message,
      level // 'info', 'success', 'warning', 'danger', 'cooldown'
    };
    this.liveLogs.push(logItem);
    if (this.liveLogs.length > 200) {
      this.liveLogs.shift();
    }
    console.log(`[${timeStr}] [${tag.toUpperCase()}] ${message}`);
  }

  // Count emails sent today (calendar day starting at local midnight 00:00:00), optionally filtered by sender account
  getTodaySentCount(accountUser = null) {
    return sentLogManager.getTodaySentCount(accountUser);
  }

  // Count emails sent in the last 24 hours to enforce Google's 500/day safety ceiling, optionally filtered by sender account
  get24hSentCount(accountUser = null) {
    return sentLogManager.get24hSentCount(accountUser);
  }

  // Get set of contacted companies and domains across ALL accounts to guarantee zero duplicate company outreach
  getContactedCompaniesAndDomains() {
    return sentLogManager.getContactedCompaniesAndDomains();
  }

  // Get set of already processed emails across ALL accounts (including all historical archives)
  getSentEmailsSet() {
    return sentLogManager.getSentEmailsSet();
  }

  // Append a log entry to disk and update sentLogManager in real-time
  logResult(entry) {
    entry.timestamp = new Date().toISOString();
    if (!entry.sourceDoc) {
      entry.sourceDoc = 'PDF 1: Initial HR Database';
    }
    if (!entry.region) {
      entry.region = this.isIndianLead(entry) ? 'india' : 'foreign';
    }
    this.recentLogs.unshift(entry);
    if (this.recentLogs.length > 100) this.recentLogs.pop();

    // Immediately record to sentLogManager for instant cross-account deduplication
    if (entry.status !== 'dry_run_sent' && entry.status !== 'skipped_duplicate') sentLogManager.recordEntry(entry);
  }

  // Start Campaign (Manual Contact List)
  start(payload, recipientsList, batchSize = 60, pauseMinutes = 0, options = {}) {
    if (this.status === 'running_batch' || this.status === 'waiting_pause') {
      throw new Error('A campaign is already actively running. Pause or stop it first.');
    }

    if (!payload.resume || !payload.resume.buffer) {
      throw new Error('Resume PDF attachment is required.');
    }

    this.isAutonomous = false;
    this.dryRun = Boolean(options.dryRun);
    if (!Array.isArray(recipientsList)) throw new Error('Recipients must be an array.');
    const { eligible: unsentList } = getCampaignReview(recipientsList);

    if (unsentList.length === 0) {
      throw new Error('All selected contacts have already been sent emails or are suppressed! No unsent recipients.');
    }

    this.activePayload = payload;
    this.queue = unsentList;
    this.batchSize = parseInt(batchSize, 10) || 60;
    this.pauseDurationMs = (pauseMinutes !== undefined && pauseMinutes !== null) ? (parseInt(pauseMinutes, 10) * 60 * 1000) : 0;
    this.currentBatchNumber = 0;
    this.totalBatches = Math.ceil(this.queue.length / this.batchSize);
    this.isCancelled = false;
    this.stats = {
      totalQueued: this.queue.length,
      sent: 0,
      failed: 0,
      skippedMx: 0,
      suppressed: 0,
      deferred: 0,
      dryRunSent: 0
    };
    this.nextBatchRunTime = null;
    if (this.timerId) clearTimeout(this.timerId);

    this.addLiveLog('START', `Manual campaign started! ${this.dryRun ? '🧪 [DRY-RUN MODE: ZERO EMAILS SENT] ' : ''}Queue: ${this.queue.length}, Batch size: ${this.batchSize}, Total batches: ${this.totalBatches}`, 'success');
    this.runNextBatch();
  }

  // Autonomously replenish the queue with Indian (250 quota) and Foreign (150 quota) leads
  async replenishAutonomousQueue(countNeeded = 60) {
    try {
      const alreadySent = this.getSentEmailsSet();
      const inQueueEmails = new Set(this.queue.map(q => (q.email || '').toLowerCase().trim()));
      const combinedContacted = new Set([...alreadySent, ...inQueueEmails]);
      const regionCounts = this.getTodaySentCountsByRegion();

      const { companies: contactedComps, domains: contactedDoms } = this.getContactedCompaniesAndDomains();
      const inQueueDomains = new Set(this.queue.flatMap(lead => outreach.outreachKeys(lead))
        .filter(key => key.startsWith('domain:')).map(key => key.slice(7)));
      const inQueueCompanies = new Set(this.queue.map(q => (q.company || '').toLowerCase().trim()).filter(Boolean));

      const allContactedDomains = new Set([...contactedDoms, ...inQueueDomains]);
      const allContactedCompanies = new Set([...contactedComps, ...inQueueCompanies]);
      const queuedKeys = new Set(this.queue.flatMap(lead => outreach.outreachKeys(lead)));

      const isCandidateFresh = (lead) => {
        if (!lead || !lead.email) return false;
        const em = (lead.email || '').toLowerCase().trim();
        const d = (em.split('@')[1] || '').toLowerCase().trim();
        const comp = sanitizeCompanyName(lead.company || '').toLowerCase().trim();
        const identity = { ...lead, displayCompany: comp };
        if (outreach.duplicate(identity) || outreach.outreachKeys(identity).some(key => queuedKeys.has(key))) return false;
        if (combinedContacted.has(em)) return false;
        const apex = sanitizeApexDomain(d);
        if (d && allContactedDomains.has(d)) return false;
        if (d && this.deadDomains && this.deadDomains.has(d)) return false;
        if (apex && allContactedDomains.has(apex)) return false;
        if (apex && this.deadDomains && this.deadDomains.has(apex)) return false;
        if (comp && comp !== 'your team' && comp !== 'your company' && allContactedCompanies.has(comp)) return false;
        if (suppressionService.isSuppressed(em)) return false;
        return true;
      };

      let newLeads = [];
      const acceptLead = (lead) => {
        newLeads.push(lead);
        outreach.outreachKeys({ ...lead, displayCompany: sanitizeCompanyName(lead.company) })
          .forEach(key => queuedKeys.add(key));
        const em = (lead.email || '').toLowerCase().trim();
        const comp = sanitizeCompanyName(lead.company || '').toLowerCase().trim();
        combinedContacted.add(em);
        for (const key of outreach.outreachKeys(lead)) {
          if (key.startsWith('domain:')) allContactedDomains.add(key.slice(7));
        }
        if (comp && comp !== 'your team' && comp !== 'your company') allContactedCompanies.add(comp);
      };

      const inQueueIndia = this.queue.filter(q => this.isIndianLead(q)).length;
      const inQueueForeign = this.queue.filter(q => !this.isIndianLead(q)).length;

      const remainingIndia = Math.max(0, this.dailyLimitIndia - regionCounts.india);
      const remainingForeign = Math.max(0, this.dailyLimitForeign - regionCounts.foreign);

      let targetIndia = 0;
      let targetForeign = 0;
      const usableInQueue = (remainingForeign <= 0) ? inQueueIndia : ((remainingIndia <= 0) ? inQueueForeign : this.queue.length);
      const countToFill = Math.max(0, countNeeded - usableInQueue);

      if (remainingForeign <= 0) {
        targetIndia = Math.min(remainingIndia - inQueueIndia, countToFill);
        targetForeign = 0;
      } else if (remainingIndia <= 0) {
        targetIndia = 0;
        targetForeign = Math.min(remainingForeign - inQueueForeign, countToFill);
      } else {
        const half = Math.ceil(countToFill / 2);
        targetForeign = Math.min(remainingForeign - inQueueForeign, half);
        targetIndia = Math.min(remainingIndia - inQueueIndia, countToFill - targetForeign);
        if (targetIndia < (countToFill - targetForeign) && remainingForeign > (inQueueForeign + targetForeign)) {
          targetForeign = Math.min(remainingForeign - inQueueForeign, countToFill - targetIndia);
        }
      }

      // 1. Gather Foreign leads from foreign directory
      if (targetForeign > 0) {
        const foreignCandidates = getFreshForeignCandidates(combinedContacted, targetForeign * 2, allContactedCompanies, allContactedDomains);
        for (const f of foreignCandidates) {
          if (newLeads.filter(l => !this.isIndianLead(l)).length >= targetForeign) break;
          if (isCandidateFresh(f)) {
            acceptLead(f);
          }
        }
      }

      // 2a. Gather verified Indian leads from fresh_indian_verified_pool.json (Priority 1: DNS MX Verified, 100% Uncontacted)
      const freshPoolPath = path.join(DATA_DIR, 'fresh_indian_verified_pool.json');
      if (targetIndia > 0 && fs.existsSync(freshPoolPath)) {
        try {
          const freshPool = JSON.parse(fs.readFileSync(freshPoolPath, 'utf8') || '[]');
          for (const item of freshPool) {
            if (newLeads.filter(l => this.isIndianLead(l)).length >= targetIndia) break;
            const comp = sanitizeCompanyName(item.company || '');
            const d = (item.domain || '').toLowerCase().trim();
            const em = (item.email || `careers@${d}`).toLowerCase().trim();
            const cand = {
              company: comp,
              email: em,
              name: `${comp} Talent Team`,
              type: item.location || item.type || 'Bengaluru',
              industry: item.industry || 'AI & Software Engineering',
              region: 'india',
              sourceDoc: 'Fresh Verified Tech Pool (🇮🇳 India)'
            };
            if (isCandidateFresh(cand)) {
              acceptLead(cand);
            }
          }
        } catch (e) {
          console.warn('[REPLENISH] Fresh verified pool error:', e.message);
        }
      }

      // 2a-bis. Gather previously AI-discovered & web-verified leads (India & Foreign)
      const aiPoolPath = path.join(DATA_DIR, 'ai_discovered_verified_pool.json');
      if (fs.existsSync(aiPoolPath)) {
        try {
          const aiPool = JSON.parse(fs.readFileSync(aiPoolPath, 'utf8') || '[]');
          for (const item of aiPool) {
            if (newLeads.length >= countToFill) break;
            const em = (item.email || '').toLowerCase().trim();
            if (!em) continue;
            const comp = sanitizeCompanyName(item.company || em.split('@')[1]?.split('.')[0] || '');
            const cand = {
              company: comp,
              email: em,
              name: item.name || `${comp} Talent Team`,
              type: item.type || (item.region === 'foreign' ? 'Remote' : 'India'),
              region: item.region,
              sourceUrl: item.sourceUrl || '',
              sourceDoc: item.sourceDoc || 'AI Discovered & Verified Pool'
            };
            const isInd = this.isIndianLead(cand);
            if (isInd && (remainingIndia <= 0 || newLeads.filter(l => this.isIndianLead(l)).length >= targetIndia)) continue;
            if (!isInd && (remainingForeign <= 0 || newLeads.filter(l => !this.isIndianLead(l)).length >= targetForeign)) continue;
            if (isCandidateFresh(cand)) {
              acceptLead(cand);
            }
          }
        } catch (e) {
          console.warn('[REPLENISH] AI verified pool error:', e.message);
        }
      }

      // 2b. Gather verified Indian leads from hr_contacts.json (Real Named HR Contacts)
      if (targetIndia > 0 && fs.existsSync(CONTACTS_FILE)) {
        try {
          const verifiedHrList = getCachedHrContacts(CONTACTS_FILE);
          for (const hr of verifiedHrList) {
            if (newLeads.filter(l => this.isIndianLead(l)).length >= targetIndia) break;
            const cand = {
              email: (hr.email || '').toLowerCase().trim(),
              name: hr.name || `${hr.company || 'Tech'} Talent Team`,
              company: hr.company || 'Tech Company',
              sourceDoc: 'Verified HR Database (Individual Contact)',
              region: 'india'
            };
            if (isCandidateFresh(cand)) {
              acceptLead(cand);
            }
          }
        } catch (e) {
          console.warn('[REPLENISH] Error reading hr_contacts.json:', e.message);
        }
      }

      // 2b. Gather Indian leads from company directory as secondary fallback
      let currentIndCount = newLeads.filter(l => this.isIndianLead(l)).length;
      if (currentIndCount < targetIndia) {
        const indianCandidates = getFreshCandidates(this.targetLocation || 'all', combinedContacted, allContactedCompanies, allContactedDomains);
        for (const ind of indianCandidates) {
          if (newLeads.filter(l => this.isIndianLead(l)).length >= targetIndia) break;
          if (isCandidateFresh(ind)) {
            acceptLead(ind);
          }
        }
      }

      // 2c. Gather from verified fresh curated company pools (opportunities.json, fresh_500_curated.json, verified_500_indian_startups.json)
      currentIndCount = newLeads.filter(l => this.isIndianLead(l)).length;
      if (currentIndCount < targetIndia) {
        const HR_ALIASES = ['careers', 'hr', 'jobs', 'talent', 'hiring'];
        
        // 2c.1: Opportunities radar companies
        const oppPath = path.join(DATA_DIR, 'opportunities.json');
        if (fs.existsSync(oppPath)) {
          try {
            const oppList = JSON.parse(fs.readFileSync(oppPath, 'utf8') || '[]');
            for (const o of oppList) {
              if (newLeads.filter(l => this.isIndianLead(l)).length >= targetIndia) break;
              const cleanName = sanitizeCompanyName(o.company || '');
              const host = (o.directApplyUrl || o.sourceUrl || '').split('/')[2]?.replace('www.', '').toLowerCase().trim();
              const domain = (host && !host.includes('linkedin') && !host.includes('greenhouse') && !host.includes('wellfound') && !host.includes('naukri'))
                ? host
                : (cleanName.toLowerCase().replace(/[^a-z0-9]/g, '') + '.com');
              
              for (const alias of HR_ALIASES) {
                const cand = {
                  company: cleanName,
                  email: `${alias}@${domain}`,
                  name: `${cleanName} Talent Team`,
                  type: o.location || 'Mumbai / India',
                  region: 'india',
                  sourceDoc: `Verified Opportunity Radar (${o.platform || 'Direct ATS'})`
                };
                if (isCandidateFresh(cand)) {
                  acceptLead(cand);
                  break;
                }
              }
            }
          } catch (e) {
            console.warn('[REPLENISH] Opportunities replenish error:', e.message);
          }
        }

        // 2c.2: Curated Indian Tech Companies (fresh_500_curated.json)
        currentIndCount = newLeads.filter(l => this.isIndianLead(l)).length;
        if (currentIndCount < targetIndia) {
          const curatedFiles = [
            path.join(DATA_DIR, 'fresh_500_curated.json'),
            path.join(__dirname, 'scripts', 'verified_500_indian_startups.json'),
            path.join(__dirname, 'scripts', 'all_500_new_verified.json')
          ];
          for (const cFile of curatedFiles) {
            if (newLeads.filter(l => this.isIndianLead(l)).length >= targetIndia) break;
            if (!fs.existsSync(cFile)) continue;
            try {
              const cList = JSON.parse(fs.readFileSync(cFile, 'utf8') || '[]');
              for (const item of cList) {
                if (newLeads.filter(l => this.isIndianLead(l)).length >= targetIndia) break;
                const d = (item.domain || '').toLowerCase().trim();
                const comp = sanitizeCompanyName(item.company || '');
                if (!d) continue;

                for (const alias of HR_ALIASES) {
                  const cand = {
                    company: comp,
                    email: `${alias}@${d}`,
                    name: `${comp} Talent Team`,
                    type: item.type || 'Bengaluru',
                    region: 'india',
                    sourceDoc: 'Curated Verified Tech Pool (🇮🇳 India)'
                  };
                  if (isCandidateFresh(cand)) {
                    acceptLead(cand);
                    break;
                  }
                }
              }
            } catch (e) {
              console.warn('[REPLENISH] Curated pool error:', e.message);
            }
          }
        }
      }

      // 2d. Top-up from unverified_leads.json reserve (4,900+ ready candidates)
      if (newLeads.length < countToFill) {
        try {
          const unvPath = path.join(DATA_DIR, 'unverified_leads.json');
          if (fs.existsSync(unvPath)) {
            const unvList = getCachedUnverifiedLeads(unvPath);
            const shuffledUnv = [...unvList].sort(() => 0.5 - Math.random());
            for (const item of shuffledUnv) {
              if (newLeads.length >= countToFill) break;
              const domain = (item.domain || '').toLowerCase().trim();
              const comp = sanitizeCompanyName(item.company || domain.split('.')[0]);
              if (!domain) continue;

              const itemLocation = (item.location || item.type || '').trim();
              const testCand = { company: comp, domain, email: `careers@${domain}`, type: itemLocation, sourceUrl: item.sourceUrl || '' };
              const isInd = this.isIndianLead(testCand);
              
              if (isInd && (remainingIndia <= 0 || newLeads.filter(l => this.isIndianLead(l)).length >= targetIndia)) continue;
              if (!isInd && (remainingForeign <= 0 || newLeads.filter(l => !this.isIndianLead(l)).length >= targetForeign)) continue;

              const aliases = isInd ? ['careers', 'hr', 'jobs'] : ['careers', 'jobs', 'talent'];
              for (const alias of aliases) {
                const em = `${alias}@${domain}`;
                const cand = {
                  company: comp,
                  email: em,
                  name: `${comp} Talent Team`,
                  type: itemLocation || (isInd ? 'India' : 'Remote'),
                  sourceUrl: item.sourceUrl || '',
                  region: isInd ? 'india' : 'foreign',
                  sourceDoc: `Autonomous Reserve (${isInd ? '🇮🇳 India' : '🌍 Foreign'})`
                };
                if (isCandidateFresh(cand)) {
                  acceptLead(cand);
                  break;
                }
              }
            }
          }
        } catch (e) {
          console.warn('[REPLENISH] Reserve replenish error:', e.message);
        }
      }

      // 3. Discovery Integration: Launch/track shared promise so discovered leads flow directly into queue
      const currentIndiaCount = newLeads.filter(l => this.isIndianLead(l)).length;
      const currentForeignCount = newLeads.filter(l => !this.isIndianLead(l)).length;
      const needMoreIndia = Math.max(0, targetIndia - currentIndiaCount);
      const needMoreForeign = Math.max(0, targetForeign - currentForeignCount);

      if (!this.isAiDiscovering && newLeads.length < Math.min(countNeeded, 15) && (needMoreIndia > 0 || needMoreForeign > 0) && (remainingIndia > 0 || remainingForeign > 0)) {
        const regionToDiscover = (needMoreIndia > 0 && needMoreForeign > 0) ? 'all' : (needMoreIndia > 0 ? 'india' : 'foreign');
        this.startAiDiscovery({
          countNeeded: Math.max(50, needMoreIndia + needMoreForeign),
          region: regionToDiscover
        });
      }

      // 4. Interleave Indian & Foreign leads for 50/50 balanced distribution
      const ind = newLeads.filter(l => this.isIndianLead(l));
      const frg = newLeads.filter(l => !this.isIndianLead(l));
      const interleaved = [];
      let i = 0, j = 0;
      while (i < ind.length || j < frg.length) {
        if (j < frg.length) interleaved.push(frg[j++]);
        if (i < ind.length) interleaved.push(ind[i++]);
      }

      this.queue.push(...interleaved);
      const totalAdded = interleaved.length;
      if (totalAdded > 0) {
        this.totalBatches = Math.max(1, Math.ceil(this.queue.length / this.batchSize)) + this.currentBatchNumber;
        this.saveState();
        return totalAdded;
      }
    } catch (err) {
      console.error('Autonomous replenish error:', err.message);
    }
    return 0;
  }

  // Shared AI Discovery runner: streams verified leads straight into queue and exposes awaitable promise
  startAiDiscovery({ countNeeded = 50, region = 'all' } = {}) {
    if (this.activeDiscoveryPromise) {
      return this.activeDiscoveryPromise;
    }

    this.isAiDiscovering = true;
    const enqueueDiscoveredLead = (lead) => {
      if (!lead || !lead.email) return false;
      const em = (lead.email || '').toLowerCase().trim();
      const d = (em.split('@')[1] || '').toLowerCase().trim();
      const apex = sanitizeApexDomain(d);
      const comp = sanitizeCompanyName(lead.company || '').toLowerCase().trim();
      if (this.deadDomains && ((d && this.deadDomains.has(d)) || (apex && this.deadDomains.has(apex)))) return false;

      const alreadySent = this.getSentEmailsSet();
      const { companies: contactedComps, domains: contactedDoms } = this.getContactedCompaniesAndDomains();
      if (alreadySent.has(em) || suppressionService.isSuppressed(em)) return false;
      if ((d && contactedDoms.has(d)) || (apex && contactedDoms.has(apex))) return false;
      if (comp && comp !== 'your team' && comp !== 'your company' && contactedComps.has(comp)) return false;
      if (this.queue.some(q => (q.email || '').toLowerCase().trim() === em)) return false;

      this.queue.push(lead);
      if (this.waitingForLeads && this.status === 'waiting_pause') {
        const sent = this.getTodaySentCountsByRegion();
        const hasCapacity = this.isIndianLead(lead) ? sent.india < this.dailyLimitIndia : sent.foreign < this.dailyLimitForeign;
        if (hasCapacity) {
          clearTimeout(this.timerId);
          this.waitingForLeads = false;
          setImmediate(() => {
            if (this.status === 'waiting_pause') this.runNextBatch();
          });
        }
      }
      return true;
    };

    this.activeDiscoveryPromise = (async () => {
      try {
        const discovered = await discoverCompaniesViaMistral({
          countNeeded,
          region,
          onProgress: (tag, msg, style) => this.addLiveLog(tag, msg, style),
          onLeadFound: (lead) => {
            if (enqueueDiscoveredLead(lead)) {
              this.saveState();
            }
          }
        });
        let addedCount = 0;
        if (Array.isArray(discovered)) {
          for (const lead of discovered) {
            if (enqueueDiscoveredLead(lead)) addedCount++;
          }
        }
        if (addedCount > 0) this.saveState();
        return Array.isArray(discovered) ? discovered.length : 0;
      } catch (aiErr) {
        console.warn('[AI-DISCOVER] Discovery warning:', aiErr.message);
        return 0;
      } finally {
        this.isAiDiscovering = false;
        this.activeDiscoveryPromise = null;
      }
    })();

    return this.activeDiscoveryPromise;
  }

  // Background discovery executed during cooldown breaks: Guarantees fresh verified leads
  async runCooldownDiscovery() {
    try {
      const nextBatchNum = this.currentBatchNumber + 1;
      this.addLiveLog('DISCOVER', `🔍 Cooldown Deep Discovery Active: Preparing verified Indian (250 cap) & Foreign (150 cap) HR mailboxes during break for Batch ${nextBatchNum}...`, 'info');
      const added = await this.replenishAutonomousQueue(60);
      const counts = this.getTodaySentCountsByRegion();
      if (added > 0) {
        this.addLiveLog('DISCOVER', `🎯 Prepared ${added} fresh verified targets! Queue now holds ${this.queue.length} ready contacts (Sent today: 🇮🇳 ${counts.india}/${this.dailyLimitIndia} India, 🌍 ${counts.foreign}/${this.dailyLimitForeign} Foreign).`, 'success');
      } else {
        this.addLiveLog('DISCOVER', `🎯 Queue already has ${this.queue.length} ready contacts. Standing by for cooldown to complete.`, 'info');
      }
    } catch (e) {
      console.warn('Cooldown discovery warning:', e.message);
    }
  }

  // Start Autonomous Outreach (Hands-Free Discovery, Verification & 12-Min Looping)
  async startAutonomous(payload, options = {}) {
    if (this.status === 'running_batch' || this.status === 'waiting_pause') {
      throw new Error('An outreach campaign is already actively running. Pause or stop it first.');
    }

    if (!payload.resume || !payload.resume.buffer) {
      throw new Error('Resume PDF attachment is required.');
    }
    if (!getSenderAccounts().some(account => account.active)) {
      throw new Error('Connect a Gmail sender before starting outreach.');
    }

    this.isAutonomous = true;
    this.dryRun = Boolean(options.dryRun);
    this.targetLocation = options.location || 'all';
    this.batchSize = parseInt(options.batchSize, 10) || 60;
    this.pauseDurationMs = (options.pauseMinutes !== undefined && options.pauseMinutes !== null) ? (parseInt(options.pauseMinutes, 10) * 60 * 1000) : 0;



    this.activePayload = payload;
    const regionCounts = this.getTodaySentCountsByRegion();
    const sentToday = regionCounts.total;
    const isContinuingToday = this.currentBatchNumber > 0 && sentToday > 0;
    if (!isContinuingToday) {
      this.currentBatchNumber = 0;
    }
    this.sentInCurrentBatch = 0;
    this.isCancelled = false;
    this.liveLogs = [];
    if (this.timerId) clearTimeout(this.timerId);

    const alreadySent = this.getSentEmailsSet();
    const { companies: contactedComps, domains: contactedDoms } = this.getContactedCompaniesAndDomains();
    const freshIndian = getFreshCandidates(this.targetLocation, alreadySent, contactedComps, contactedDoms)
      .filter(r => !suppressionService.isSuppressed(r.email))
      .slice(0, 80);

    const freshForeign = getFreshForeignCandidates(alreadySent, 35, contactedComps, contactedDoms)
      .filter(r => !suppressionService.isSuppressed(r.email));

    // Interleave initial queue
    const initialQueue = [];
    let indIdx = 0, frgIdx = 0;
    while (indIdx < freshIndian.length || frgIdx < freshForeign.length) {
      for (let k = 0; k < 5 && indIdx < freshIndian.length; k++) initialQueue.push(freshIndian[indIdx++]);
      for (let k = 0; k < 3 && frgIdx < freshForeign.length; k++) initialQueue.push(freshForeign[frgIdx++]);
    }
    this.queue = initialQueue;

    // If initial queue has fewer than batchSize, proactively discover fresh leads immediately
    if (this.queue.length < this.batchSize) {
      this.addLiveLog('DISCOVER', `🔍 Autonomously preparing Dual-Stream tech HR contacts (🇮🇳 India 250 + 🌍 Foreign 150)...`, 'info');
      await this.replenishAutonomousQueue(this.batchSize * 2);
    }

    this.totalBatches = this.currentBatchNumber + Math.max(1, Math.ceil(this.queue.length / this.batchSize));
    const nextBatchNum = this.currentBatchNumber + 1;
    this.addLiveLog('START', `🚀 Autonomous Dual-Engine outreach started! ${this.dryRun ? '🧪 [DRY-RUN MODE: ZERO EMAILS SENT] ' : ''}Targets: 🇮🇳 ${regionCounts.india}/${this.dailyLimitIndia} India + 🌍 ${regionCounts.foreign}/${this.dailyLimitForeign} Foreign (Total Cap: ${this.dailyLimit}). Batch: ${this.batchSize}, Pause: ${Math.round(this.pauseDurationMs / 60000)}m. Starting Batch ${nextBatchNum} immediately!`, 'success');
    this.runNextBatch();
  }

  // Run next batch of valid deliverable emails
  async runNextBatch() {
    if (this.isExecutingBatch) {
      console.log('[MUTEX] Batch execution already in progress, skipping concurrent invocation.');
      return;
    }
    this.isExecutingBatch = true;
    this.waitingForLeads = false;
    this.waitingForSenders = false;
    this.limitReason = null;

    try {
      // If autonomous and queue has fewer than batchSize candidates, replenish from directory
      if (this.isAutonomous && this.pauseDurationMs > 0 && this.queue.length < this.batchSize) {
        const added = await this.replenishAutonomousQueue(this.batchSize);
        if (added > 0) {
          this.addLiveLog('DISCOVER', `Found and pre-verified ${added} additional fresh startup targets. Added to queue.`, 'info');
        }
      }

      if (this.isCancelled || (!this.isAutonomous && this.queue.length === 0)) {
        this.status = 'completed';
        this.nextBatchRunTime = null;
        this.addLiveLog('FINISH', 'Outreach queue finished.', 'info');
        console.log('[CAMPAIGN FINISHED] All queued recipients processed.');
        return;
      }

      this.status = 'running_batch';
      const liveCounts = this.getTodaySentCountsByRegion();
      this.currentBatchNumber = Math.max(1, Math.floor(liveCounts.total / (this.batchSize || 60)) + 1);
      this.sentInCurrentBatch = 0;
      this.nextBatchRunTime = null;

      let sentInThisBatch = this.sentInCurrentBatch || 0;
      let consecutiveEmptyReplenish = 0;
      this.addLiveLog('BATCH', `Starting Batch ${this.currentBatchNumber}: Targeting ${this.batchSize} verified sends...`, 'info');

      while ((this.queue.length > 0 || this.isAutonomous) && sentInThisBatch < this.batchSize) {
        if (this.status === 'paused') return;
        if (this.isCancelled) {
          this.addLiveLog('STOP', 'Campaign cancelled by user.', 'warning');
          this.status = 'stopped';
          return;
        }

        const activeAccounts = getSenderAccounts().filter(a => a.active);
        if (!activeAccounts.length) {
          this.status = 'paused';
          this.waitingForSenders = true;
          this.addLiveLog('ERROR', 'Connect a Gmail sender before starting outreach.', 'warning');
          this.saveState();
          return;
        }

        // Apply the current sender capacity to the two campaign regions.
        const regCounts = this.getTodaySentCountsByRegion();
        const canSendIndia = regCounts.india < this.dailyLimitIndia;
        const canSendForeign = regCounts.foreign < this.dailyLimitForeign;

        if (!canSendIndia && !canSendForeign) {
          this.status = 'daily_limit_reached';
          this.waitingForSenders = true;
          this.limitReason = 'app_daily_quota';
          this.addLiveLog('LIMIT', `🛑 Today's safe goal of ${this.dailyLimit} emails (🇮🇳 ${regCounts.india}/${this.dailyLimitIndia} India + 🌍 ${regCounts.foreign}/${this.dailyLimitForeign} Foreign) reached. Pausing to preserve Gmail account health.`, 'success');
          this.saveState();
          return;
        }

        if (!activeAccounts.some(account => !account.providerLimitedUntil && this.getTodaySentCount(account.user) < account.limit)) {
          this.status = 'daily_limit_reached';
          this.waitingForSenders = true;
          this.limitReason = activeAccounts.some(account => account.providerLimitedUntil) ? 'gmail_sender_limit' : 'app_sender_quota';
          this.addLiveLog('LIMIT', this.limitReason === 'gmail_sender_limit' ? 'Gmail has temporarily limited the remaining sender capacity.' : 'All senders reached their configured daily limits.', 'warning');
          this.saveState();
          return;
        }

        // Safety guard 2: Hard rolling 24-hour ceiling across multi-account pool (allows 300/day without false choke)
        const sent24h = this.get24hSentCount();
        const ROLLING_24H_HARD_LIMIT = Math.max(600, (activeAccounts.length || 1) * 250);
        if (sent24h >= ROLLING_24H_HARD_LIMIT) {
          this.status = 'daily_limit_reached';
          this.limitReason = 'rolling_quota';
          this.addLiveLog('LIMIT', `🛑 Rolling 24-hour safety ceiling reached (${sent24h}/${ROLLING_24H_HARD_LIMIT} in last 24h). Pausing engine until older sends roll off.`, 'warning');
          this.saveState();
          return;
        }

        // If queue is empty in autonomous mode, attempt to refill dynamically and await active AI discovery
        if (this.queue.length === 0 && this.isAutonomous && this.pauseDurationMs === 0) {
          if (!this.activeDiscoveryPromise) {
            await this.replenishAutonomousQueue(this.batchSize);
            if (this.queue.length === 0) {
              const region = canSendIndia && canSendForeign ? 'all' : canSendIndia ? 'india' : 'foreign';
              this.startAiDiscovery({ countNeeded: Math.max(50, this.batchSize - sentInThisBatch), region });
            }
          }
          if (this.queue.length === 0) break;
        }

        if (this.queue.length === 0 && this.isAutonomous) {
          this.addLiveLog('DISCOVER', `🔍 Queue reached 0. Autonomously discovering next fresh tech startup targets...`, 'info');
          let added = await this.replenishAutonomousQueue(this.batchSize);
          if (added === 0 && this.queue.length === 0) {
            if (this.activeDiscoveryPromise) {
              this.addLiveLog('DISCOVER', `⏳ Waiting for active Tavily + AI web crawler to finish verifying new leads...`, 'info');
              await this.activeDiscoveryPromise;
              added = await this.replenishAutonomousQueue(this.batchSize);
            } else {
              const discRegion = (canSendIndia && canSendForeign) ? 'all' : (canSendIndia ? 'india' : 'foreign');
              await this.startAiDiscovery({ countNeeded: Math.max(50, this.batchSize - sentInThisBatch), region: discRegion });
              added = this.queue.length > 0 ? this.queue.length : await this.replenishAutonomousQueue(this.batchSize);
            }
          }
          if (added === 0 && this.queue.length === 0) {
            consecutiveEmptyReplenish++;
            if (consecutiveEmptyReplenish >= 2) {
              this.addLiveLog('BREAK', 'All currently cached targets checked. Waiting briefly for fresh AI discovery cycle...', 'info');
              break;
            }
            await new Promise(r => setTimeout(r, 1000));
          } else {
            consecutiveEmptyReplenish = 0;
          }
        }

        if (this.queue.length === 0) break;

        // Unblock queue: Drop leads belonging to capped region so queue never freezes active sends
        if (!canSendForeign || !canSendIndia) {
          this.queue = this.queue.filter(q => {
            const isInd = this.isIndianLead(q);
            return (isInd && canSendIndia) || (!isInd && canSendForeign);
          });
        }

        let leadIndex = -1;
        const remainingInd = Math.max(0, this.dailyLimitIndia - regCounts.india);
        const remainingFrg = Math.max(0, this.dailyLimitForeign - regCounts.foreign);

        // Balanced selection: Prioritize region furthest behind on its goal percentage
        const pctInd = remainingInd / Math.max(1, this.dailyLimitIndia);
        const pctFrg = remainingFrg / Math.max(1, this.dailyLimitForeign);
        const preferForeign = canSendForeign && (!canSendIndia || pctFrg >= pctInd);

        if (preferForeign) {
          leadIndex = this.queue.findIndex(item => !this.isIndianLead(item));
          if (leadIndex === -1 && canSendIndia) {
            leadIndex = this.queue.findIndex(item => this.isIndianLead(item));
          }
        } else {
          leadIndex = this.queue.findIndex(item => this.isIndianLead(item));
          if (leadIndex === -1 && canSendForeign) {
            leadIndex = this.queue.findIndex(item => !this.isIndianLead(item));
          }
        }

        if (leadIndex === -1) {
          if (this.isAutonomous) {
            const added = await this.replenishAutonomousQueue(this.batchSize);
            if (added > 0) {
              if (preferForeign) {
                leadIndex = this.queue.findIndex(item => !this.isIndianLead(item));
                if (leadIndex === -1 && canSendIndia) {
                  leadIndex = this.queue.findIndex(item => this.isIndianLead(item));
                }
              } else {
                leadIndex = this.queue.findIndex(item => this.isIndianLead(item));
                if (leadIndex === -1 && canSendForeign) {
                  leadIndex = this.queue.findIndex(item => !this.isIndianLead(item));
                }
              }
            }
          }
          if (leadIndex === -1) {
            this.queue = this.queue.filter(item => this.isIndianLead(item) ? canSendIndia : canSendForeign);
            this.addLiveLog('LIMIT', `🎯 Dual quotas reached or no matching leads available (🇮🇳 India: ${regCounts.india}/${this.dailyLimitIndia}, 🌍 Foreign: ${regCounts.foreign}/${this.dailyLimitForeign}).`, 'info');
            break;
          }
        }

      const r = this.queue.splice(leadIndex, 1)[0]; // Pull selected contact from queue
      const email = (r.email || '').toLowerCase().trim();
      const { displayCompany, displayName } = describeCampaignContact(r);
      const isInd = this.isIndianLead(r);
      const leadRegion = isInd ? 'india' : 'foreign';
      const sourceDoc = r.sourceDoc || (this.isAutonomous ? `Autonomous Engine (${isInd ? '🇮🇳 India' : '🌍 Foreign'})` : 'PDF 1: Initial HR Database');

      // 0. Zero-Overlap Cross-Account Deduplication Guard (No duplicate company outreach)
      const domLower = (email.split('@')[1] || '').toLowerCase().trim();
      const apexLower = sanitizeApexDomain(domLower);
      if (outreach.duplicate({ ...r, email, displayCompany }) || this.getSentEmailsSet().has(email)) {
        this.addLiveLog('DEDUP', `🏢 Zero-overlap skip: ${displayCompany} (${domLower}) was already contacted by an outreach account! Skipping duplicate company.`, 'warning');
        this.logResult({ email, company: displayCompany, status: 'skipped_duplicate' });
        await new Promise(res => setTimeout(res, 50));
        continue;
      }

      // 1. Pre-flight Validation: Syntax, Normalization, Suppression, DNS MX, A/AAAA fallback, Mailbox verification
      this.addLiveLog('VERIFY', `Pre-flight checking: ${email} (${displayCompany})...`, 'info');
      const valRes = await validateRecipient(email);
      if (!valRes.canSend) {
        if (valRes.isSuppressed) {
          this.stats.suppressed = (this.stats.suppressed || 0) + 1;
          this.addLiveLog('SUPPRESS', `🛡️ Suppressed address skipped: ${email} (${valRes.reason}) - Send blocked`, 'warning');
          this.logResult({
            email,
            name: displayName,
            company: displayCompany,
            sourceDoc,
            status: 'skipped_suppressed',
            error: valRes.reason
          });
        } else if (valRes.isInconclusive) {
          this.stats.deferred = (this.stats.deferred || 0) + 1;
          this.addLiveLog('DEFER', `⏳ Inconclusive validation deferred: ${email} (${valRes.reason})`, 'warning');
          this.logResult({
            email,
            name: displayName,
            company: displayCompany,
            sourceDoc,
            status: 'deferred_inconclusive',
            error: valRes.reason
          });
        } else {
          this.stats.skippedMx++;
          if (domLower && this.deadDomains) {
            this.deadDomains.add(domLower);
            if (apexLower) this.deadDomains.add(apexLower);
          }
          this.addLiveLog('SKIP', `❌ Pre-check rejected: ${email} (${valRes.reason}) - Bounce prevented`, 'warning');
          this.logResult({
            email,
            name: displayName,
            company: displayCompany,
            sourceDoc,
            status: 'skipped_invalid_domain',
            error: valRes.reason
          });
        }
        this.saveState();
        // Automatically pull next candidate without counting toward sentInThisBatch
        continue;
      }

      const reservation = reserveSender(this.dryRun ? { dryRun: true, previousSender: this.dryRunSender } : {});
      if (!reservation) {
        this.queue.unshift(r);
        this.status = 'daily_limit_reached';
        this.waitingForSenders = true;
        this.limitReason = activeAccounts.some(account => account.providerLimitedUntil) ? 'gmail_sender_limit' : 'app_sender_quota';
        this.addLiveLog('LIMIT', this.limitReason === 'gmail_sender_limit'
          ? 'No sender is currently available. Gmail has limited at least one account; the unsent contact is still queued.'
          : 'No sender has remaining capacity today. The unsent contact is still queued.', 'warning');
        this.saveState();
        return;
      }
      const selectedAccount = reservation.account;
      if (this.dryRun) this.dryRunSender = selectedAccount.user;

      // 3. Dry-Run Check: Validate and log simulation without sending real emails
      if (this.dryRun) {
        this.stats.dryRunSent = (this.stats.dryRunSent || 0) + 1;
        sentInThisBatch++;
        this.sentInCurrentBatch = sentInThisBatch;
        const dryClassification = classifyLead(r);
        const dryRoleBadge = dryClassification.roleFocus === 'business_analyst' ? '📊 Business Analyst' : '🤖 Tech & AI';
        this.logResult({
          email: valRes.normalizedEmail || email,
          name: displayName,
          company: displayCompany,
          sourceDoc,
          senderAccount: selectedAccount.user,
          status: 'dry_run_sent',
          region: leadRegion,
          roleFocus: dryClassification.roleFocus,
          inferredIndustry: dryClassification.inferredIndustry,
          compensationEstimate: dryClassification.compensationEstimate,
          resumeAttached: dryClassification.resumeFilename,
          messageId: `DRY-RUN-${Date.now()}-${Math.random().toString(36).substr(2, 6)}`
        });
        const regBadge = leadRegion === 'india' ? '🇮🇳 India' : '🌍 Foreign';
        this.addLiveLog('DRY-RUN', `🧪 [Dry-Run ${sentInThisBatch}/${this.batchSize} | ${regBadge} via ${selectedAccount.label}] ${displayCompany} (${dryClassification.inferredIndustry}) -> ${dryRoleBadge} | Est: ${dryClassification.compensationEstimate} | Resume: ${dryClassification.resumeFilename} (Zero emails sent)`, 'info');
        this.saveState();
        if (sentInThisBatch < this.batchSize && (this.queue.length > 0 || this.isAutonomous) && !this.isCancelled) {
          await new Promise(res => setTimeout(res, 500));
        }
        continue;
      }

      try {
        // 4. Personalize subject, message & attach exact matching resume
        // Pre-Dispatch Company Intelligence Profiling:
        // - Business Analyst / BI / FinTech / Analytics -> Ketan_Resume_Business_Analyst.pdf (or 2027_BA_Intern for Mumbai MMR)
        // - AI / SDE / Tech Engineering -> Ketan_Resume_2026_Tech.pdf (or 2027_Intern for Mumbai MMR)
        const { leadClassification, personalizedSubject, personalizedMessage } =
          prepareCampaignMessage(r, this.activePayload, this.isAutonomous, selectedAccount.user);
        // In-memory pre-warmed resume buffer based on Company Intelligence & Role Profile:
        // BA Non-Mumbai/Foreign -> Ketan_Resume_Business_Analyst.pdf
        // BA Mumbai/Pune -> Ketan_Resume_2027_BA_Intern.pdf
        // Tech Mumbai/Pune -> Ketan_Resume_2027_Intern.pdf
        // Tech Non-Mumbai/Foreign -> Ketan_Resume_2026_Tech.pdf
        let resumeBufferToSend = getCachedPdfBuffer(leadClassification.resumePath);
        let resumeAttachmentName = leadClassification.resumeFilename;
        if (!resumeBufferToSend && this.activePayload?.resume?.buffer) {
          resumeBufferToSend = this.activePayload.resume.buffer;
          resumeAttachmentName = this.activePayload.resume.filename || 'Ketan_Resume.pdf';
        }

        // Live Profile Intel Log before dispatch
        const roleIcon = leadClassification.roleFocus === 'business_analyst' ? '📊 Business Analyst' : '🤖 Tech & AI';
        this.addLiveLog('PROFILER', `🏢 [Company Intel] ${displayCompany} (${leadClassification.inferredIndustry}) -> Focus: ${roleIcon} | Pay Benchmark: ${leadClassification.compensationEstimate} | Selected Resume: ${resumeAttachmentName}`, 'info');

        const mailOptions = {
          from: (this.activePayload?.senderName) 
            ? `"${this.activePayload.senderName}" <${selectedAccount.user}>`
            : `"Ketan Tiwari" <${selectedAccount.user}>`,
          replyTo: selectedAccount.user,
          to: email,
          subject: personalizedSubject,
          text: personalizedMessage,
          html: escapeHtml(personalizedMessage).replace(/\n/g, '<br/>'),
          attachments: [
            {
              filename: resumeAttachmentName,
              content: resumeBufferToSend,
              contentType: 'application/pdf'
            }
          ]
        };

        // Send through the account whose quota was reserved.
        const transporter = createTransporter(selectedAccount);
        const waitMs = this.isAutonomous ? this.nextSendAt - Date.now() : 0;
        if (waitMs > 0) await new Promise(resolve => setTimeout(resolve, waitMs));
        if (this.isCancelled || this.status === 'paused') {
          if (!this.isCancelled) this.queue.unshift(r);
          return;
        }
        const info = await outreach.sendOnce({ ...r, email: valRes.normalizedEmail || email, displayCompany }, () => {
          requireAvailableSender(selectedAccount);
          if (this.isAutonomous) this.nextSendAt = Date.now() + 1000;
          return transporter.sendMail(mailOptions);
        });
        this.stats.sent++;
        sentInThisBatch++;
        this.sentInCurrentBatch = sentInThisBatch;
        this.logResult({
          email: email,
          name: displayName,
          company: displayCompany,
          sourceDoc: sourceDoc,
          senderAccount: selectedAccount.user,
          status: 'sent',
          region: leadRegion,
          roleFocus: leadClassification.roleFocus,
          inferredIndustry: leadClassification.inferredIndustry,
          compensationEstimate: leadClassification.compensationEstimate,
          resumeAttached: resumeAttachmentName,
          messageId: info.messageId
        });
        const liveCounts = this.getTodaySentCountsByRegion();
        const regBadge = leadRegion === 'india' ? '🇮🇳 India' : '🌍 Foreign';
        const curRegCount = leadRegion === 'india' ? liveCounts.india : liveCounts.foreign;
        const curRegLimit = leadRegion === 'india' ? this.dailyLimitIndia : this.dailyLimitForeign;
        this.addLiveLog('SENT', `🚀 [Sent ${sentInThisBatch}/${this.batchSize} | ${regBadge} (${curRegCount}/${curRegLimit}) | Total ${liveCounts.total}/${this.dailyLimit} via ${selectedAccount.label}] ${displayCompany} <${email}>`, 'success');
        this.saveState();
      } catch (err) {
        if (['SENDER_REMOVED', 'GMAIL_SENDER_LIMITED'].includes(err.code)) {
          this.queue.unshift(r);
          this.addLiveLog('SENDER', 'Sender disconnected. Selecting another account.', 'info');
          continue;
        }
        if (err.code === 'OUTREACH_DUPLICATE') {
          this.addLiveLog('DEDUP', `Skipped ${displayCompany} because outreach was already sent or in progress.`, 'info');
          this.logResult({ email, company: displayCompany, status: 'skipped_duplicate' });
          continue;
        }
        // Google SMTP Daily Sending Limit Circuit Breaker
        if (isGmailDailyLimit(err)) {
          markGmailLimited(selectedAccount.user);
          this.addLiveLog('LIMIT', `Gmail reported its sending limit for ${selectedAccount.user}. This sender is held for 24 hours.`, 'warning');
          // Re-insert uncontacted lead back to the front of queue so it is not lost
          this.queue.unshift(r);
          this.saveState();
          continue;
        }

        const parseResult = suppressionService.parseSmtpError(err);
        if (parseResult.isHardBounce) {
          suppressionService.addSuppressed(email, {
            reason: parseResult.reason,
            bounceType: 'hard',
            source: 'smtp_response'
          });
          this.stats.failed++;
          this.logResult({
            email: email,
            name: displayName,
            company: displayCompany,
            sourceDoc: sourceDoc,
            status: 'failed_hard_bounce',
            error: parseResult.reason
          });
          this.addLiveLog('HARD-BOUNCE', `🚫 Hard bounce for ${email}: ${parseResult.reason}. Permanently suppressed.`, 'danger');
        } else if (parseResult.isSoftBounce) {
          suppressionService.handleTemporaryFailure(email, parseResult.reason);
          this.stats.failed++;
          this.logResult({
            email: email,
            name: displayName,
            company: displayCompany,
            sourceDoc: sourceDoc,
            status: 'failed_temporary',
            error: parseResult.reason
          });
          this.addLiveLog('SOFT-BOUNCE', `⚠️ Temporary soft bounce for ${email}: ${parseResult.reason}. Queued for retry.`, 'warning');
        } else {
          this.stats.failed++;
          this.logResult({
            email: email,
            name: displayName,
            company: displayCompany,
            sourceDoc: sourceDoc,
            status: 'failed',
            error: err.message
          });
          this.addLiveLog('FAIL', `❌ Failed sending to ${email}: ${err.message}`, 'danger');
        }
      } finally {
        reservation.release();
      }

      if (this.status === 'paused') return;
      if (!this.isAutonomous && this.queue.length && sentInThisBatch < this.batchSize && !this.isCancelled) {
        await new Promise(resolve => setTimeout(resolve, 2000));
      }
    }

    // If no emails were sent and queue is completely empty:
    if (sentInThisBatch === 0 && this.queue.length === 0) {
      if (this.isAutonomous && !this.isCancelled) {
        const regCountsEnd = this.getTodaySentCountsByRegion();
        const quotaRemaining = regCountsEnd.india < this.dailyLimitIndia || regCountsEnd.foreign < this.dailyLimitForeign;
        if (quotaRemaining) {
          if (this.activeDiscoveryPromise && this.pauseDurationMs > 0) {
            await this.activeDiscoveryPromise;
          }
          if (!this.activeDiscoveryPromise && this.pauseDurationMs > 0) {
            await this.replenishAutonomousQueue(this.batchSize);
          }
          if (this.queue.length > 0) {
            setImmediate(() => this.runNextBatch());
            return;
          }
          if (this.pauseDurationMs === 0 && !this.activeDiscoveryPromise) {
            const india = regCountsEnd.india < this.dailyLimitIndia;
            const foreign = regCountsEnd.foreign < this.dailyLimitForeign;
            this.startAiDiscovery({ countNeeded: this.batchSize, region: india && foreign ? 'all' : india ? 'india' : 'foreign' });
          }
          const retryMs = Math.max(60000, this.pauseDurationMs);
          this.status = 'waiting_pause';
          this.nextBatchRunTime = Date.now() + retryMs;
          this.waitingForLeads = this.pauseDurationMs === 0;
          this.addLiveLog('DISCOVER', this.waitingForLeads
            ? 'Waiting for a verified lead. Sending resumes as soon as one is ready.'
            : `Waiting ${Math.round(retryMs / 60000)} minutes for the next discovery pass.`, 'info');
          this.saveState();
          this.timerId = setTimeout(() => this.runNextBatch(), retryMs);
          return;
        }
      }
      this.status = 'idle';
      this.nextBatchRunTime = null;
      this.addLiveLog('IDLE', 'All candidate targets contacted.', 'info');
      this.saveState();
      return;
    }

    // After batch completion:
    if (!this.isCancelled && (this.isAutonomous || this.queue.length > 0)) {
      if (this.pauseDurationMs && this.pauseDurationMs > 0) {
        this.status = 'waiting_pause';
        this.nextBatchRunTime = Date.now() + this.pauseDurationMs;
        const pauseMinutes = Math.round(this.pauseDurationMs / 60000);
        this.addLiveLog('BREAK', `☕ Batch ${this.currentBatchNumber} complete (${sentInThisBatch} sent). Taking a ${pauseMinutes}-minute cooldown break... Next batch starts automatically at ${new Date(this.nextBatchRunTime).toLocaleTimeString()}`, 'cooldown');
        this.saveState();

        if (this.isAutonomous) {
          this.runCooldownDiscovery();
        }

        try {
          bouncePurgeService.autoPurgeAllAccounts({ purgeSent: true }).catch(e => console.warn('Auto-purge warning:', e.message));
        } catch (e) {}

        this.timerId = setTimeout(() => {
          this.runNextBatch();
        }, this.pauseDurationMs);
      } else {
        // ⚡ ZERO-BREAK CONTINUOUS MODE: Seamless continuous dispatch without any pause
        this.status = 'running_batch';
        this.currentBatchNumber++;
        this.sentInCurrentBatch = 0;
        this.nextBatchRunTime = null;
        this.addLiveLog('CONTINUOUS', `⚡ [ZERO-BREAK DISPATCH] Batch ${this.currentBatchNumber - 1} complete (${sentInThisBatch} sent). Seamlessly continuing to Batch ${this.currentBatchNumber} without pause...`, 'success');
        this.saveState();

        try {
          bouncePurgeService.autoPurgeAllAccounts({ purgeSent: true }).catch(e => console.warn('Auto-purge warning:', e.message));
        } catch (e) {}

        setImmediate(() => {
          this.runNextBatch();
        });
        return;
      }
    } else {
      this.status = 'completed';
      this.nextBatchRunTime = null;
      this.addLiveLog('FINISH', 'Campaign run finished.', 'info');
      this.saveState();
    }
  } catch (error) {
    this.status = 'paused';
    this.addLiveLog('ERROR', error.message, 'danger');
    this.saveState();
  } finally {
    this.isExecutingBatch = false;
  }
}

  // Pause
  pause() {
    this.waitingForSenders = false;
    if (this.status === 'waiting_pause') {
      if (this.timerId) clearTimeout(this.timerId);
      this.status = 'paused';
      this.nextBatchRunTime = null;
      this.addLiveLog('PAUSE', 'Campaign paused during break by user.', 'warning');
      this.saveState();
      return true;
    } else if (this.status === 'running_batch') {
      this.status = 'paused';
      this.addLiveLog('PAUSE', 'Campaign paused by user.', 'warning');
      this.saveState();
      return true;
    }
    return false;
  }

  // Resume
  resume(sendImmediately = false) {
    if (this.status !== 'paused' && this.status !== 'waiting_pause' && this.status !== 'idle' && this.status !== 'daily_limit_reached') {
      throw new Error(`Campaign cannot be resumed in current state: ${this.status}`);
    }
    if (this.timerId) clearTimeout(this.timerId);

    if (this.status === 'daily_limit_reached') {
      this.status = 'idle';
    }

    if (sendImmediately || this.status === 'paused' || this.status === 'idle') {
      this.addLiveLog('RESUME', `Resuming outreach immediately at Batch ${this.currentBatchNumber + 1}...`, 'info');
      this.saveState();
      this.runNextBatch();
    } else {
      this.status = 'waiting_pause';
      this.nextBatchRunTime = Date.now() + this.pauseDurationMs;
      this.addLiveLog('RESUME', `Resuming pause timer (${Math.round(this.pauseDurationMs / 60000)}m)...`, 'info');
      this.saveState();
      this.timerId = setTimeout(() => this.runNextBatch(), this.pauseDurationMs);
    }
  }

  // Enter Cooldown Break
  enterCooldown(minutes = null) {
    if (this.timerId) clearTimeout(this.timerId);
    const duration = minutes ? (minutes * 60 * 1000) : (this.pauseDurationMs || 360000);
    this.status = 'waiting_pause';
    this.nextBatchRunTime = Date.now() + duration;
    const pauseMinutes = Math.round(duration / 60000);
    const activeAccCount = getSenderAccounts().filter(a => a.active).length;
    this.addLiveLog('BREAK', `☕ Test batch complete across all ${activeAccCount} sender accounts. Entering ${pauseMinutes}-minute cooldown break... Next batch starts automatically at ${new Date(this.nextBatchRunTime).toLocaleTimeString()}`, 'cooldown');
    this.saveState();
    if (this.isAutonomous) {
      this.runCooldownDiscovery();
    }
    // 🧹 Trigger autonomous multi-inbox cleaner during break (all active inboxes)
    bouncePurgeService.autoPurgeAllAccounts({ purgeSent: true }).then(cleanRes => {
      if (cleanRes && cleanRes.totalPurged > 0) {
        this.addLiveLog('PURGE', `🧹 [BREAK CLEANER] Auto-purged ${cleanRes.totalInboxPurged || 0} inbox bounces and ${cleanRes.totalSentPurged || 0} sent emails across inboxes to Trash! Zero trace in Gmail.`, 'success');
      }
    }).catch(() => {});
    this.timerId = setTimeout(() => this.runNextBatch(), duration);
    return true;
  }

  // Stop
  stop() {
    this.waitingForSenders = false;
    this.isCancelled = true;
    if (this.timerId) clearTimeout(this.timerId);
    this.status = 'stopped';
    this.queue = [];
    this.nextBatchRunTime = null;
    this.addLiveLog('STOP', 'Campaign halted by user.', 'warning');
    this.saveState();
  }

  saveState(immediate = false) {
    if (immediate) {
      if (this._saveTimer) {
        clearTimeout(this._saveTimer);
        this._saveTimer = null;
      }
      this._writeStateSync();
      return;
    }

    if (this._saveTimer) return;
    this._saveTimer = setTimeout(() => {
      this._saveTimer = null;
      this._writeStateAsync();
    }, 800);
  }

  _writeStateAsync() {
    try {
      const stateData = this._buildStateData();
      fs.writeFile(CAMPAIGN_STATE_FILE, JSON.stringify(stateData, null, 2), 'utf8', (err) => {
        if (err) console.warn('[STATE] Async save error:', err.message);
      });
    } catch (e) {
      console.warn('[STATE] State build error:', e.message);
    }
  }

  _writeStateSync() {
    try {
      const stateData = this._buildStateData();
      fs.writeFileSync(CAMPAIGN_STATE_FILE, JSON.stringify(stateData, null, 2), 'utf8');
    } catch (e) {
      console.error('[STATE] Sync save error:', e.message);
    }
  }

  _buildStateData() {
    return {
      status: this.status,
      isAutonomous: this.isAutonomous,
      dryRun: this.dryRun,
      targetLocation: this.targetLocation,
      batchSize: this.batchSize,
      pauseDurationMs: this.pauseDurationMs,
      dailyLimitIndia: this.dailyLimitIndia,
      dailyLimitForeign: this.dailyLimitForeign,
      dailyLimit: this.dailyLimit,
      limitReason: this.limitReason,
      currentBatchNumber: this.currentBatchNumber,
      sentInCurrentBatch: this.sentInCurrentBatch,
      totalBatches: this.totalBatches,
      nextBatchRunTime: this.nextBatchRunTime,
      stats: this.stats,
      senderName: this.activePayload ? this.activePayload.senderName : '',
      subject: this.activePayload ? this.activePayload.subject : '',
      message: this.activePayload ? this.activePayload.message : ''
    };
  }

  loadState() {
    try {
      if (fs.existsSync(CAMPAIGN_STATE_FILE)) {
        const raw = fs.readFileSync(CAMPAIGN_STATE_FILE, 'utf8').replace(/^\uFEFF/, '').trim();
        const saved = JSON.parse(raw || '{}');
        if (saved.status === 'waiting_pause' || saved.status === 'running_batch' || saved.status === 'paused' || saved.status === 'daily_limit_reached') {
          const defaultResume = getDefaultResumePath();
          if (defaultResume && fs.existsSync(defaultResume)) {
            this.activePayload = {
              resume: { filename: 'Ketan_Resume.pdf', buffer: fs.readFileSync(defaultResume) },
              senderName: saved.senderName || 'Ketan Tiwari',
              subject: saved.isAutonomous ? '' : (saved.subject || ''),
              message: saved.isAutonomous ? '' : (saved.message || '')
            };
            this.isAutonomous = saved.isAutonomous !== undefined ? saved.isAutonomous : true;
            this.dryRun = Boolean(saved.dryRun);
            this.limitReason = saved.limitReason || null;
            this.targetLocation = saved.targetLocation || 'all';
            this.batchSize = saved.batchSize || 60;
            this.pauseDurationMs = (saved.pauseDurationMs !== undefined) ? saved.pauseDurationMs : 0;



            this.currentBatchNumber = saved.currentBatchNumber || 0;
            this.stats = saved.stats || this.stats;
            this.sentInCurrentBatch = saved.sentInCurrentBatch || 0;

            const sentToday = this.getTodaySentCount();
            if (sentToday === 0) {
              this.currentBatchNumber = 0;
              this.sentInCurrentBatch = 0;
            }

            const alreadySent = this.getSentEmailsSet();
            const { companies: contactedComps, domains: contactedDoms } = this.getContactedCompaniesAndDomains();
            if (this.isAutonomous) {
              const poolPath = path.join(DATA_DIR, 'fresh_indian_verified_pool.json');
              let freshPool = [];
              if (fs.existsSync(poolPath)) {
                try {
                  const rawPool = JSON.parse(fs.readFileSync(poolPath, 'utf8') || '[]');
                  freshPool = rawPool.filter(p => !alreadySent.has((p.email || '').toLowerCase().trim()) && !contactedDoms.has((p.domain || '').toLowerCase().trim()));
                } catch (e) {}
              }
              const freshInd = [...freshPool, ...getFreshCandidates(this.targetLocation, alreadySent, contactedComps, contactedDoms)];
              const freshFrg = getFreshForeignCandidates(alreadySent, 60, contactedComps, contactedDoms);
              const queueMerged = [];
              let idxI = 0, idxF = 0;
              while (idxI < freshInd.length || idxF < freshFrg.length) {
                for (let k = 0; k < 5 && idxI < freshInd.length; k++) queueMerged.push(freshInd[idxI++]);
                for (let k = 0; k < 3 && idxF < freshFrg.length; k++) queueMerged.push(freshFrg[idxF++]);
              }
              this.queue = queueMerged;
              this.totalBatches = this.currentBatchNumber + Math.max(1, Math.ceil(this.queue.length / this.batchSize));
            } else {
              const allContacts = JSON.parse(fs.readFileSync(CONTACTS_FILE, 'utf8') || '[]');
              this.queue = allContacts.filter(c => c.email && EMAIL_REGEX.test(c.email) && !alreadySent.has(c.email.toLowerCase().trim()));
              this.totalBatches = this.currentBatchNumber + Math.ceil(this.queue.length / this.batchSize);
            }

            if (manualStartup) {
              this.status = 'paused';
              this.nextBatchRunTime = null;
              this.addLiveLog('PAUSE', 'Loaded the saved campaign. Select Resume when you want to send.', 'warning');
              return;
            }
            const remainingMs = (saved.nextBatchRunTime || 0) - Date.now();
            if (saved.status === 'waiting_pause') {
              if (remainingMs > 1000) {
                this.status = 'waiting_pause';
                this.nextBatchRunTime = saved.nextBatchRunTime;
                this.addLiveLog('RESUME', `Resuming cooldown break (${Math.round(remainingMs / 60000)}m remaining). Batch ${this.currentBatchNumber + 1} will start automatically.`, 'info');
                this.timerId = setTimeout(() => this.runNextBatch(), remainingMs);
              } else {
                // Cooldown break already completed while offline! Resume next batch automatically
                this.status = 'waiting_pause';
                this.nextBatchRunTime = Date.now() + 2000;
                this.addLiveLog('RESUME', `Cooldown break finished while offline. Starting Batch ${this.currentBatchNumber + 1} automatically...`, 'info');
                this.timerId = setTimeout(() => this.runNextBatch(), 2000);
              }
            } else if (saved.status === 'paused') {
              this.status = 'paused';
              this.addLiveLog('PAUSE', `Loaded paused campaign state at Batch ${this.currentBatchNumber}. Ready to resume where it stopped.`, 'warning');
            } else if (saved.status === 'running_batch') {
              // Interrupted mid-batch: seamlessly continue with next batch
              this.status = 'waiting_pause';
              this.nextBatchRunTime = Date.now() + 2000;
              this.addLiveLog('RESUME', `Resuming interrupted campaign at Batch ${this.currentBatchNumber + 1}...`, 'info');
              this.timerId = setTimeout(() => this.runNextBatch(), 2000);
            } else if (saved.status === 'daily_limit_reached') {
              const sentToday = this.getTodaySentCount();
              const limit = this.dailyLimit;
              if (sentToday < limit) {
                this.currentBatchNumber = 0;
                this.sentInCurrentBatch = 0;
                this.status = 'waiting_pause';
                this.nextBatchRunTime = Date.now() + 2000;
                this.addLiveLog('RESUME', `🌞 New day detected! Daily quota reset (${sentToday}/${limit} sent today). Starting today's Batch 1 automatically...`, 'info');
                this.timerId = setTimeout(() => this.runNextBatch(), 2000);
              } else {
                this.status = 'daily_limit_reached';
                this.waitingForSenders = true;
                this.addLiveLog('PAUSE', `Daily safe quota reached (${sentToday}/${limit}). Standing by for tomorrow or new sender.`, 'warning');
              }
            }
          }
        }
      }
    } catch (e) {
      console.error('Failed to load campaign_state.json:', e);
    }
  }

  // Status for Frontend Polling
  getStatus() {
    let secondsUntilNext = 0;
    if (this.nextBatchRunTime && this.status === 'waiting_pause') {
      secondsUntilNext = Math.max(0, Math.round((this.nextBatchRunTime - Date.now()) / 1000));
    }

    const { lifetimeSent, lifetimeFiltered } = sentLogManager.getLifetimeStats();
    const { bouncedAttempts } = sentLogManager.getDeliverySnapshot();

    const regionCounts = this.getTodaySentCountsByRegion();
    const senders = senderSummaries();
    const limits = campaignLimits(senders);

    return {
      status: this.status,
      limitReason: this.limitReason,
      isAutonomous: this.isAutonomous,
      targetLocation: this.targetLocation,
      currentBatch: this.currentBatchNumber,
      totalBatches: this.totalBatches,
      batchSize: this.batchSize,
      pauseMinutes: Math.round(this.pauseDurationMs / 60000),
      waitingForLeads: this.status === 'waiting_pause' && this.waitingForLeads,
      sendIntervalMs: this.isAutonomous ? 1000 : 2000,
      sentInCurrentBatch: this.sentInCurrentBatch,
      remainingInQueue: this.queue.length,
      nextBatchRunTime: this.nextBatchRunTime,
      secondsUntilNext: secondsUntilNext,
      sentToday: this.getTodaySentCount(),
      sentTodayIndia: regionCounts.india,
      sentTodayForeign: regionCounts.foreign,
      dailyLimitIndia: limits.india,
      dailyLimitForeign: limits.foreign,
      sent24h: this.get24hSentCount(),
      dailyLimit: limits.total,
      senderAccounts: senders,
      activeAccounts: senders.filter(account => account.active),
      lifetimeSent,
      lifetimeFiltered,
      bouncedAttempts,
      stats: this.stats,
      liveLogs: this.liveLogs.slice(-60),
      deliveryRevision: sentLogManager.deliveryRevision,
      recentLogs: this.recentLogs.slice(0, 30).map(entry => sentLogManager.getDeliveryResult(entry))
    };
  }

  // Reset engine to clean idle state
  reset() {
    if (this.timerId) {
      clearTimeout(this.timerId);
      this.timerId = null;
    }
    this.status = 'idle';
    this.queue = [];
    this.currentBatchNumber = 0;
    this.sentInCurrentBatch = 0;
    this.totalBatches = 0;
    this.nextBatchRunTime = null;
    this.isCancelled = false;
    this.activePayload = null;
    this.stats = {
      totalQueued: 0,
      sent: 0,
      failed: 0,
      skippedMx: 0
    };
    this.saveState();
  }

  // Automatically wake up and dispatch whenever new sender capacity or a new calendar day becomes available
  autoWakeOnNewCapacity(reason = 'New sender capacity available') {
    const activeSenders = getSenderAccounts().filter(a => a.active);
    if (!activeSenders.length) return false;

    const sentToday = this.getTodaySentCount();
    const limit = this.dailyLimit;
    if (sentToday >= limit) return false;
    const regionCounts = this.getTodaySentCountsByRegion();
    if (regionCounts.india >= this.dailyLimitIndia && regionCounts.foreign >= this.dailyLimitForeign) return false;
    if (!activeSenders.some(account => !(account.providerLimitedUntil > Date.now()) &&
        this.getTodaySentCount(account.user) < account.limit)) return false;
    if (this.get24hSentCount() >= Math.max(600, activeSenders.length * 250)) return false;

    const canWakeStatus =
      this.status === 'daily_limit_reached' ||
      this.status === 'idle' ||
      (this.status === 'paused' && this.waitingForSenders);

    if (!canWakeStatus || this.isExecutingBatch) return false;

    if (!this.activePayload || !this.activePayload.resume || !this.activePayload.resume.buffer) {
      const defaultResume = getDefaultResumePath();
      if (!defaultResume || !fs.existsSync(defaultResume)) return false;
      this.activePayload = {
        resume: { filename: 'Ketan_Tiwari_Resume.pdf', buffer: fs.readFileSync(defaultResume) },
        senderName: 'Ketan Tiwari',
        subject: '',
        message: ''
      };
    }

    if (sentToday === 0) {
      this.currentBatchNumber = 0;
      this.sentInCurrentBatch = 0;
    }

    this.waitingForSenders = false;
    this.isCancelled = false;
    this.addLiveLog('AUTO-WAKE', `⚡ ${reason} (${sentToday}/${limit} sent today). Resuming autonomous outreach automatically!`, 'success');

    if (this.status === 'idle' && !this.isAutonomous) {
      this.startAutonomous(this.activePayload, {
        batchSize: this.batchSize || 60,
        pauseMinutes: Math.round((this.pauseDurationMs || 0) / 60000),
        location: this.targetLocation || 'all'
      }).catch(err => this.addLiveLog('ERROR', `Auto-wake start error: ${err.message}`, 'danger'));
    } else {
      this.isAutonomous = true;
      this.resume(true);
    }
    return true;
  }
}

const campaignEngine = new CampaignEngine();
campaignEngine.loadState();

// Watch every 60s for midnight date rollover so daily_limit_reached auto-starts at 12:00 AM without restart
setInterval(() => {
  if (campaignEngine.status === 'daily_limit_reached') {
    campaignEngine.autoWakeOnNewCapacity('New day quota reset detected');
  }
}, 60000);

// ---------------- API ROUTES ----------------

function senderSummaries() {
  return getSenderAccounts().map(({ id, user, label, active, limit, source, providerLimitedUntil }) => {
    const sentToday = sentLogManager.getTodaySentCount(user);
    return { id, user, label, active, limit, source, sentToday, providerLimitedUntil,
      status: !active ? 'inactive' : providerLimitedUntil ? 'gmail-limited' : sentToday >= limit ? 'capped' : 'active' };
  });
}

function senderOverview() {
  const accounts = senderSummaries();
  return { accounts, capacity: campaignLimits(accounts).total, defaultLimit: NEW_DAILY_LIMIT, maxLimit: MAX_DAILY_LIMIT };
}

app.get('/api/senders', (req, res) => {
  res.set('Cache-Control', 'no-store').json(senderOverview());
});

app.post('/api/senders', async (req, res) => {
  const user = typeof req.body?.email === 'string' ? req.body.email.trim().toLowerCase() : '';
  const pass = typeof req.body?.appPassword === 'string' ? req.body.appPassword.replace(/\s/g, '') : '';
  const limit = validateSenderLimit(req.body?.dailyLimit ?? NEW_DAILY_LIMIT, null);
  if (!validateSyntax(user).valid || !/^[a-z0-9]{16}$/i.test(pass) || !limit) {
    return res.status(400).json({ error: `Enter a valid email, a 16-character Google app password, and a daily limit of 1–${MAX_DAILY_LIMIT}.` });
  }
  if (getSenderAccounts().some(account => account.user === user)) {
    return res.status(409).json({ error: 'This email is already configured as a sender.' });
  }

  const verifier = nodemailer.createTransport({
    service: 'gmail', auth: { user, pass }, connectionTimeout: 10000, greetingTimeout: 10000, socketTimeout: 15000
  });
  try {
    await verifier.verify();
  } catch (error) {
    const rejected = error.code === 'EAUTH' || error.responseCode === 535 || error.responseCode === 534;
    return res.status(rejected ? 422 : 502).json({
      error: rejected ? 'Gmail rejected the email or app password. Check both and try again.'
        : 'Could not verify the Gmail connection. Try again shortly.'
    });
  } finally {
    verifier.close();
  }

  try {
    if (!addAccount({ user, pass, limit })) return res.status(409).json({ error: 'This email is already configured as a sender.' });
    setImmediate(() => {
      campaignEngine.autoWakeOnNewCapacity(`New sender ${user} connected (+${limit}/day capacity)`);
    });
    return res.status(201).json(senderOverview());
  } catch (error) {
    console.error('[SENDER ACCOUNTS] Could not save account:', error.code || error.name);
    return res.status(500).json({ error: 'Could not save the sender credentials on this computer.' });
  }
});

app.patch('/api/senders/:id', (req, res) => {
  const limit = validateSenderLimit(req.body?.dailyLimit, null);
  if (!limit) return res.status(400).json({ error: `Enter a daily limit of 1–${MAX_DAILY_LIMIT}.` });
  if (!updateLimit(req.params.id, limit)) return res.status(404).json({ error: 'Sender account not found.' });
  setImmediate(() => {
    campaignEngine.autoWakeOnNewCapacity(`Sender limit updated to ${limit}/day`);
  });
  return res.json(senderOverview());
});

app.delete('/api/senders/:id', (req, res) => {
  try {
    const removed = removeAccount(req.params.id);
    if (!removed) return res.status(404).json({ error: 'Sender account not found.' });
    const transporter = transporterPool.get(removed.id);
    transporterPool.delete(removed.id);
    if (transporter) transporter.close();
    return res.json(senderOverview());
  } catch (error) {
    console.error('[SENDER ACCOUNTS] Could not remove account:', error.code || error.name);
    return res.status(500).json({ error: 'Could not remove the sender credentials. Try again.' });
  }
});

// Health check
app.get('/api/health', (req, res) => {
  res.json({
    status: 'online',
    timestamp: new Date().toISOString(),
    configuredUser: process.env.GMAIL_USER || null
  });
});

// Verify All Active Gmail SMTP Accounts
app.get('/api/verify-smtp', async (req, res) => {
  try {
    const allAccounts = getSenderAccounts();
    const activeAccounts = allAccounts.filter(a => a.active);
    const verifiedList = [];

    for (const acc of activeAccounts) {
      try {
        const tr = createTransporter(acc);
        await tr.verify();
        verifiedList.push({ user: acc.user, label: acc.label, status: 'online' });
      } catch (err) {
        verifiedList.push({ user: acc.user, label: acc.label, status: 'error', error: err.message });
      }
    }

    const onlineCount = verifiedList.filter(a => a.status === 'online').length;
    res.json({
      success: onlineCount > 0,
      activeCount: onlineCount,
      totalCount: activeAccounts.length,
      accounts: verifiedList,
      summary: `${onlineCount}/${activeAccounts.length} Senders Active`,
      user: verifiedList.map(a => a.label).join(', ')
    });
  } catch (err) {
    res.status(500).json({
      success: false,
      error: err.message
    });
  }
});

// Get HR contacts
app.get('/api/contacts', (req, res) => {
  try {
    const data = JSON.parse(fs.readFileSync(CONTACTS_FILE, 'utf8') || '[]');
    const { search, limit, page } = req.query;

    let filtered = data;
    if (search) {
      const q = search.toLowerCase();
      filtered = filtered.filter(c => 
        (c.name && c.name.toLowerCase().includes(q)) ||
        (c.email && c.email.toLowerCase().includes(q)) ||
        (c.company && c.company.toLowerCase().includes(q)) ||
        (c.title && c.title.toLowerCase().includes(q))
      );
    }

    if (limit) {
      const pageNum = parseInt(page, 10) || 1;
      const limitNum = parseInt(limit, 10) || 50;
      const startIndex = (pageNum - 1) * limitNum;
      const paginated = filtered.slice(startIndex, startIndex + limitNum);

      return res.json({
        total: filtered.length,
        page: pageNum,
        totalPages: Math.ceil(filtered.length / limitNum),
        contacts: paginated
      });
    }

    res.json({
      total: filtered.length,
      contacts: filtered
    });
  } catch (err) {
    res.status(500).json({ error: 'Failed to read contacts: ' + err.message });
  }
});

// Save or update contacts
app.post('/api/contacts', (req, res) => {
  try {
    const { contacts, overwrite } = req.body;
    if (!Array.isArray(contacts)) {
      return res.status(400).json({ error: 'Contacts must be an array.' });
    }

    let existing = [];
    if (!overwrite && fs.existsSync(CONTACTS_FILE)) {
      existing = JSON.parse(fs.readFileSync(CONTACTS_FILE, 'utf8') || '[]');
    }

    const emailMap = new Map();
    existing.forEach(c => emailMap.set(c.email.toLowerCase(), c));
    contacts.forEach(c => {
      if (c.email && EMAIL_REGEX.test(c.email)) {
        emailMap.set(c.email.toLowerCase(), c);
      }
    });

    const merged = Array.from(emailMap.values());
    fs.writeFileSync(CONTACTS_FILE, JSON.stringify(merged, null, 2), 'utf8');

    res.json({
      success: true,
      message: `Saved ${merged.length} contacts.`,
      total: merged.length
    });
  } catch (err) {
    res.status(500).json({ error: 'Failed to save contacts: ' + err.message });
  }
});

// Sent history log
app.get('/api/history', (req, res) => {
  const history = sentLogManager.getDeliveryHistory();
  res.json({ total: history.length, history });
});

// Register addresses explicitly reported as bounced by the user.
app.post('/api/clean-bounces', (req, res) => {
  const rawText = req.body.text || req.body.bouncedEmails || '';
  const matches = typeof rawText === 'string'
    ? rawText.match(/[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/g) || []
    : [];
  const ownAddresses = new Set(getSenderAccounts().map(account => account.user.toLowerCase()));
  const cleanList = [...new Set(matches.map(email => email.toLowerCase()))]
    .filter(email => !ownAddresses.has(email) && !/^(?:mailer-daemon|postmaster)@/i.test(email));
  if (cleanList.length === 0) {
    return res.status(400).json({ error: 'No recipient email addresses found in the provided text.' });
  }
  try {
    const cleanedCount = recordDeliveryFailures(cleanList.map(email => ({
      email, reason: 'Address reported as bounced', recipientInvalid: true
    })), 'clean_bounces_api');
    res.json({ success: true, message: `Updated ${cleanedCount} bounced recipient(s).`, cleanedEmails: cleanList });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// =============================================================
// EMAIL VALIDATION, SUPPRESSION LIST & AUDIT LOG API ENDPOINTS
// =============================================================

// Validate a single recipient with full RFC 5321 breakdown
app.post('/api/validate-recipient', async (req, res) => {
  try {
    const email = (req.body.email || '').trim();
    if (!email) {
      return res.status(400).json({ error: 'Email address is required.' });
    }
    const result = await validateRecipient(email);
    res.json({
      success: true,
      result
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Validation dashboard stats (counts for valid, invalid, suppressed, pendingVerification, temporaryFailures)
app.get('/api/validation/stats', (req, res) => {
  try {
    const stats = suppressionService.getDashboardStats();
    res.json({
      success: true,
      stats
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Get all suppressed email addresses
app.get('/api/suppression-list', (req, res) => {
  try {
    const list = suppressionService.getSuppressedList();
    res.json({
      success: true,
      count: list.length,
      items: list
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Manually add an email to the suppression list
app.post('/api/suppression-list', (req, res) => {
  try {
    const email = (req.body.email || '').trim();
    const reason = (req.body.reason || 'Manual administrative suppression').trim();
    const bounceType = req.body.bounceType || 'hard';
    if (!email) {
      return res.status(400).json({ error: 'Email address is required.' });
    }
    const record = suppressionService.addSuppressed(email, {
      reason,
      bounceType,
      source: 'manual_api'
    });
    res.json({
      success: true,
      message: `Suppressed ${email}`,
      record
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Remove an email from the suppression list
app.delete('/api/suppression-list/:email', (req, res) => {
  try {
    const email = decodeURIComponent(req.params.email || '').trim();
    const deleted = suppressionService.removeSuppressed(email);
    res.json({
      success: true,
      deleted,
      message: deleted ? `Removed ${email} from suppression list` : `Email not found in suppression list`
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Get recent email validation audit logs
app.get('/api/validation/audit-logs', (req, res) => {
  try {
    const limit = parseInt(req.query.limit, 10) || 100;
    const logs = suppressionService.getAuditLogs(limit);
    res.json({
      success: true,
      count: logs.length,
      logs
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Automatic IMAP Scanner to detect and clean all bounces from Gmail Inbox directly
app.post('/api/auto-sync-gmail-bounces', async (req, res) => {
  try {
    const data = await syncInboxResponses({ maxMessages: 150 });
    const updatedCount = data.deliveryUpdates || 0;
    res.json({
      success: true,
      message: `Updated ${updatedCount} delivery failure(s) from Gmail.`,
      result: { totalFound: data.bouncesFiltered, updatedCount }
    });
  } catch (err) {
    res.status(500).json({ error: 'Auto-sync failed: ' + err.message });
  }
});

// Extract candidate details from uploaded Resume PDF
app.post('/api/extract-resume', upload.single('resume'), async (req, res) => {
  try {
    let buffer = null;
    let originalName = 'Resume.pdf';

    if (req.file) {
      buffer = req.file.buffer;
      originalName = req.file.originalname;
    } else {
      const defaultPath = getDefaultResumePath();
      if (defaultPath && fs.existsSync(defaultPath)) {
        buffer = fs.readFileSync(defaultPath);
        originalName = path.basename(defaultPath);
      }
    }

    if (!buffer) {
      return res.status(400).json({ error: 'No resume PDF provided.' });
    }

    let parsedData;
    try {
      parsedData = await pdfParse(Uint8Array.from(buffer));
    } catch (err) {
      return res.status(400).json({ error: 'Unable to read the resume PDF: ' + err.message });
    }
    if (req.file) {
      const activeResumePath = path.join(DATA_DIR, 'active_resume.pdf');
      fs.writeFileSync(activeResumePath, buffer);
      PDF_BUFFER_CACHE.delete(activeResumePath);
    }
    const text = parsedData.text || '';
    const lines = text.split('\n').map(l => l.trim()).filter(Boolean);

    let candidateName = 'Ketan Tiwari';
    for (let i = 0; i < Math.min(15, lines.length); i++) {
      const l = lines[i];
      if (/resume|curriculum|vitae|education|profile|portfolio|linkedin|github/i.test(l)) continue;
      if (l.includes('@') || /^\+?\d/.test(l) || l.length > 35) continue;
      if (/^[A-Za-z\s.]{3,30}$/.test(l)) {
        candidateName = l.trim();
        break;
      }
    }

    const emailMatch = text.match(/[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/i);
    const candidateEmail = emailMatch ? emailMatch[0].trim() : (process.env.GMAIL_USER || (getSenderAccounts().find(a => a.active) || {}).user || '');
    const phoneMatch = text.match(/(?:\+?91[\s-]?)?[6-9]\d{9}|(?:\+?\d{1,3}[\s-]?)?\(?\d{3,4}\)?[\s-]?\d{3,4}[\s-]?\d{3,4}/);
    const candidatePhone = phoneMatch ? phoneMatch[0].trim() : '';

    const skillKeywords = [
      'Generative AI', 'Full-Stack', 'Large Language', 'LLM', 'RAG', 'Python', 'Node.js', 'React', 'Next.js',
      'FastAPI', 'Express', 'TypeScript', 'JavaScript', 'Docker', 'Kubernetes', 'AWS',
      'PostgreSQL', 'NoSQL', 'MongoDB', 'LangChain', 'LlamaIndex', 'Machine Learning', 'Deep Learning',
      'PyTorch', 'TensorFlow', 'REST APIs', 'GraphQL', 'Java', 'Git'
    ];
    const detectedSkills = [];
    for (const skill of skillKeywords) {
      if (new RegExp('\\b' + skill.toLowerCase() + '\\b', 'i').test(text.toLowerCase())) {
        detectedSkills.push(skill === 'Large Language' ? 'LLMs' : skill);
      }
    }

    const primarySkills = detectedSkills.length > 0 ? detectedSkills.slice(0, 5) : ['Full-Stack', 'Generative AI', 'LLM/RAG', 'Python', 'Node.js'];
    const skillsString = primarySkills.join(', ');

    const suggestedSubject = `Application: Software Engineering & AI Intern - ${candidateName} - {{company}}`;
    const suggestedMessage = `Dear {{name}},

I hope you are doing well.

I am writing to inquire about Software Engineering and AI/ML Internship opportunities at {{company}}.

I am a passionate developer with hands-on experience in ${skillsString}. I have built production-ready full-stack applications, autonomous agentic workflows, scalable backend APIs, and modern AI/LLM pipelines. I am keen to join {{company}} as an engineering intern to contribute directly to impactful projects and learn from your talented engineering team.

Please find my resume attached for your review. I would welcome the opportunity for a brief conversation to discuss how I can add value to your team.

Thank you for your time and consideration.

Best regards,
${candidateName}
${candidateEmail}
${candidatePhone}`.trim();

    res.json({
      success: true,
      filename: originalName,
      candidate: {
        name: candidateName,
        email: candidateEmail,
        phone: candidatePhone,
        skills: detectedSkills
      },
      suggested: {
        senderName: candidateName,
        subject: suggestedSubject,
        message: suggestedMessage
      }
    });
  } catch (err) {
    res.status(500).json({ error: 'Failed to extract resume details: ' + err.message });
  }
});

// Extract contacts from uploaded HR PDF & auto-save to queue with source tracking
app.post('/api/extract-contacts', upload.single('pdf'), async (req, res) => {
  try {
    if (!req.file) {
      return res.status(400).json({ error: 'No PDF file uploaded.' });
    }

    let parsedData;
    try {
      parsedData = await pdfParse(Uint8Array.from(req.file.buffer));
    } catch (err) {
      return res.status(400).json({ error: 'Unable to read the contacts PDF: ' + err.message });
    }
    const text = parsedData.text || '';
    
    // Vault tracking
    const vaultList = getVaultHistory();
    const nextDocNum = vaultList.length + 1;
    const docLabel = `PDF ${nextDocNum}`;
    const sourceDoc = `${docLabel}: ${req.file.originalname}`;

    // Parse contacts from text
    const lines = text.split('\n');
    const contacts = [];
    const seenEmails = new Set();
    const inlineEmailRegex = /([a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,})/i;

    const knownCorps = {
      'tcs': 'TCS',
      'ibm': 'IBM',
      'hcl': 'HCL Technologies',
      'wipro': 'Wipro',
      'infosys': 'Infosys',
      'cognizant': 'Cognizant',
      'capgemini': 'Capgemini',
      'accenture': 'Accenture',
      'amazon': 'Amazon',
      'google': 'Google',
      'microsoft': 'Microsoft',
      'oracle': 'Oracle'
    };

    for (let rawLine of lines) {
      const line = rawLine.trim();
      if (!line) continue;
      const match = line.match(inlineEmailRegex);
      if (!match) continue;

      const email = match[1].toLowerCase().trim();
      if (seenEmails.has(email)) continue;

      const emailIdx = line.indexOf(match[0]);
      const beforeEmail = line.substring(0, emailIdx).trim();
      const afterEmail = line.substring(emailIdx + match[0].length).trim();

      let name = beforeEmail.replace(/^\d+[\s.-]+/, '').trim();
      if (!name) {
        name = email.split('@')[0].replace(/[._]/g, ' ');
      }

      let company = '';
      const domainParts = email.split('@')[1].split('.');
      if (domainParts.length >= 2) {
        const mainDomain = domainParts[0].toLowerCase();
        if (knownCorps[mainDomain]) {
          company = knownCorps[mainDomain];
        } else if (!['gmail', 'yahoo', 'outlook', 'hotmail', 'rediffmail', 'protonmail', 'icloud'].includes(mainDomain)) {
          company = mainDomain.charAt(0).toUpperCase() + mainDomain.slice(1);
        }
      }

      contacts.push({
        email,
        name,
        title: afterEmail || 'HR / Talent Partner',
        company: company || 'your team',
        sourceDoc: sourceDoc
      });
      seenEmails.add(email);
    }

    // Auto-save & merge to CONTACTS_FILE (Zero-manual step)
    let existingContacts = [];
    if (fs.existsSync(CONTACTS_FILE)) {
      try {
        existingContacts = JSON.parse(fs.readFileSync(CONTACTS_FILE, 'utf8') || '[]');
      } catch (e) {
        existingContacts = [];
      }
    }
    const existingEmails = new Set(existingContacts.map(c => (c.email || '').toLowerCase().trim()));
    let addedCount = 0;

    for (const c of contacts) {
      if (!existingEmails.has(c.email)) {
        existingContacts.push({
          id: existingContacts.length + 1,
          name: c.name,
          email: c.email,
          title: c.title,
          company: c.company,
          sourceDoc: c.sourceDoc
        });
        existingEmails.add(c.email);
        addedCount++;
      }
    }

    fs.writeFileSync(CONTACTS_FILE, JSON.stringify(existingContacts, null, 2), 'utf8');

    // Record document in vault metadata
    vaultList.push({
      id: `pdf-${nextDocNum}`,
      docNum: nextDocNum,
      label: docLabel,
      filename: req.file.originalname,
      sourceDoc: sourceDoc,
      uploadedAt: new Date().toISOString(),
      totalExtracted: contacts.length,
      totalSent: 0
    });
    fs.writeFileSync(VAULT_METADATA_FILE, JSON.stringify(vaultList, null, 2), 'utf8');

    res.json({
      success: true,
      pages: parsedData.numpages,
      sourceDoc: sourceDoc,
      docLabel: docLabel,
      count: contacts.length,
      addedCount: addedCount,
      totalInDb: existingContacts.length,
      contacts: contacts
    });
  } catch (err) {
    res.status(500).json({ error: 'Failed to extract contacts from PDF: ' + err.message });
  }
});

// Check for preloaded default resume
app.get('/api/default-resume', (req, res) => {
  const defaultPath = getDefaultResumePath();
  if (defaultPath && fs.existsSync(defaultPath)) {
    const stat = fs.statSync(defaultPath);
    return res.json({
      exists: true,
      filename: path.basename(defaultPath),
      size: stat.size
    });
  }
  res.json({ exists: false });
});

// ---------------- AUTONOMOUS 100% HANDS-FREE OUTREACH ENDPOINTS ----------------

// Start Autonomous Outreach (Auto-Find HRs, SMTP pre-check, 30 emails/batch, 5-min cooldown)
app.post('/api/autonomous/start', upload.single('resume'), async (req, res) => {
  try {
    let resumeFileBuffer = req.file ? req.file.buffer : null;
    let resumeFileName = req.file ? req.file.originalname : 'Ketan_Resume.pdf';

    if (!resumeFileBuffer) {
      const defaultPdfPath = getDefaultResumePath();
      if (defaultPdfPath && fs.existsSync(defaultPdfPath)) {
        resumeFileBuffer = fs.readFileSync(defaultPdfPath);
        resumeFileName = 'Ketan_Resume.pdf';
      } else {
        return res.status(400).json({ error: 'Resume PDF is required to start autonomous outreach.' });
      }
    }

    const senderName = (req.body.senderName || req.body.name || 'Ketan Tiwari').trim();
    const subject = (req.body.subject || '').trim();
    const message = (req.body.message || '').trim();

    const batchSize = parseInt(req.body.batchSize, 10) || 60;
    const pauseMinutes = req.body.pauseMinutes !== undefined ? parseInt(req.body.pauseMinutes, 10) : 0;
    const dailyLimit = req.body.dailyLimit ? parseInt(req.body.dailyLimit, 10) : 300;

    const payload = {
      resume: {
        filename: resumeFileName,
        buffer: resumeFileBuffer
      },
      senderName,
      subject,
      message
    };

    const location = req.body.location || 'all';
    const dryRun = req.body.dryRun === 'true' || req.body.dryRun === true;
    await campaignEngine.startAutonomous(payload, { batchSize, pauseMinutes, location, dailyLimit, dryRun });

    res.json({
      success: true,
      dryRun,
      message: `Autonomous Dual-Engine started! ${dryRun ? '🧪 [DRY-RUN MODE: ZERO EMAILS SENT] ' : ''}Targeting 250 Indian Startups + 50 Foreign HRs in safe batches of ${batchSize} with ${pauseMinutes}-min cooldown breaks.`,
      status: campaignEngine.getStatus()
    });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

// Pause Autonomous Outreach
app.post('/api/autonomous/pause', (req, res) => {
  try {
    campaignEngine.pause();
    res.json({ success: true, status: campaignEngine.getStatus() });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

// Resume Autonomous Outreach (optional immediate send)
app.post('/api/autonomous/resume', (req, res) => {
  try {
    const immediate = req.body.immediate === true;
    campaignEngine.resume(immediate);
    res.json({ success: true, status: campaignEngine.getStatus() });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

// Explicit Cooldown Break Trigger
app.post('/api/autonomous/cooldown', (req, res) => {
  try {
    const minutes = req.body.minutes ? parseInt(req.body.minutes, 10) : null;
    campaignEngine.enterCooldown(minutes);
    res.json({ success: true, status: campaignEngine.getStatus() });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

// Stop Autonomous Outreach
app.post('/api/autonomous/stop', (req, res) => {
  try {
    campaignEngine.stop();
    res.json({ success: true, status: campaignEngine.getStatus() });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

// Get Autonomous Outreach status (polled by frontend)
app.get('/api/autonomous/status', (req, res) => {
  res.json(campaignEngine.getStatus());
});

// Trigger Mistral AI dynamic startup discovery on demand
app.post('/api/autonomous/ai-discover', async (req, res) => {
  try {
    const count = parseInt(req.body.count, 10) || 50;
    const leads = await discoverCompaniesViaMistral({
      countNeeded: count,
      onProgress: (tag, msg, style) => campaignEngine.addLiveLog(tag, msg, style)
    });
    if (leads && leads.length > 0) {
      const existingInQueue = new Set(campaignEngine.queue.map(q => (q.email || '').toLowerCase().trim()));
      const newLeads = leads.filter(l => !existingInQueue.has((l.email || '').toLowerCase().trim()));
      campaignEngine.queue.push(...newLeads);
      campaignEngine.totalBatches = Math.max(1, Math.ceil(campaignEngine.queue.length / campaignEngine.batchSize)) + campaignEngine.currentBatchNumber;
      campaignEngine.saveState();
    }
    res.json({
      success: true,
      count: leads.length,
      queueLength: campaignEngine.queue.length,
      leads: leads
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ---------------- INBOX RESPONSE RADAR ENDPOINTS ----------------
// Get cached classified responses

// ---------------- FOREIGN COMPANIES DIRECTORY & STATS ENDPOINT ----------------
app.get('/api/foreign-companies', (req, res) => {
  try {
    const domainToSentMap = new Map();
    for (const entry of sentLogManager.getDeliveryHistory()) {
      const domain = sanitizeApexDomain(entry.email?.split('@')[1]);
      if (!domain) continue;
      const previous = domainToSentMap.get(domain);
      const timestamp = Date.parse(entry.timestamp || entry.bouncedAt) || 0;
      if (!previous || timestamp >= previous.timestamp) {
        domainToSentMap.set(domain, { entry, timestamp });
      }
    }

    let sentCount = 0;
    let failedCount = 0;
    let pendingCount = 0;
    let replyCount = 0;
    const byRegion = Object.create(null);
    const repliesByDomain = new Map();
    const replies = getCachedResponses().genuine;
    for (const reply of Array.isArray(replies) ? replies : []) {
      const domain = sanitizeApexDomain(reply.senderEmail?.split('@')[1]);
      if (domain && !repliesByDomain.has(domain)) repliesByDomain.set(domain, reply);
    }

    const enrichedList = FOREIGN_MASTER_COMPANIES.map(item => {
      const domain = sanitizeApexDomain(item.domain);
      const sentEntry = domainToSentMap.get(domain)?.entry;
      const reply = repliesByDomain.get(domain);
      if (reply) replyCount++;
      
      let status = 'not_sent';
      let sentAt = null;
      let senderAccount = null;

      if (sentEntry) {
        status = sentEntry.bounced ? 'bounced' : (sentEntry.status || 'sent');
        sentAt = sentEntry.timestamp;
        senderAccount = sentEntry.senderAccount || sentEntry.sender;
        if (status === 'sent') {
          sentCount++;
        } else {
          failedCount++;
        }
      } else {
        pendingCount++;
      }

      const reg = item.type || 'Foreign';
      if (!byRegion[reg]) byRegion[reg] = [];
      byRegion[reg].push(item.company);

      return {
        company: item.company,
        domain: item.domain,
        type: reg,
        email: sentEntry ? sentEntry.email : (item.email || `jobs@${item.domain}`),
        status,
        sentAt,
        senderAccount,
        hasReply: Boolean(reply),
        gmailSearchUrl: reply?.gmailSearchUrl || null
      };
    });

    res.json({
      total: FOREIGN_MASTER_COMPANIES.length,
      sentCount,
      failedCount,
      pendingCount,
      replyCount,
      byRegion,
      companies: enrichedList
    });
  } catch (err) {
    console.error('Error fetching foreign companies:', err);
    res.status(500).json({ error: err.message });
  }
});


// ---------------- TECHNICAL OPPORTUNITIES RADAR ENDPOINTS ----------------
const OPP_FILE = path.join(DATA_DIR, 'opportunities.json');
const SAVED_OPP_FILE = path.join(DATA_DIR, 'saved_opportunities.json');
const APPLIED_OPP_FILE = path.join(DATA_DIR, 'applied_opportunities.json');

const multiFileCompanyStorage = require('./services/multiFileCompanyStorage');

function loadOpportunitiesData() {
  try {
    return multiFileCompanyStorage.loadOpportunitiesWithFallback();
  } catch (e) {
    try {
      if (fs.existsSync(OPP_FILE)) {
        return JSON.parse(fs.readFileSync(OPP_FILE, 'utf8') || '[]');
      }
    } catch (e2) {}
    return [];
  }
}

function saveOpportunitiesData(opps) {
  try {
    return multiFileCompanyStorage.saveAcrossMultipleFiles(opps);
  } catch (e) {
    try {
      fs.writeFileSync(OPP_FILE, JSON.stringify(opps, null, 2), 'utf8');
    } catch (e2) {}
  }
}

function loadSavedOppRecords() {
  try {
    if (fs.existsSync(SAVED_OPP_FILE)) {
      const data = JSON.parse(fs.readFileSync(SAVED_OPP_FILE, 'utf8') || '[]');
      return Array.isArray(data) ? data.filter(item => typeof savedOppId(item) === 'string') : [];
    }
  } catch (e) {}
  return [];
}

function savedOppId(item) {
  return typeof item === 'string' ? item : item?.id;
}

function loadAppliedOppRecords() {
  try {
    if (fs.existsSync(APPLIED_OPP_FILE)) {
      const data = JSON.parse(fs.readFileSync(APPLIED_OPP_FILE, 'utf8') || '{}');
      if (Array.isArray(data)) return data.filter(item => typeof item?.opportunityId === 'string');
      return Object.entries(data || {}).map(([opportunityId, status]) => ({ opportunityId, status }));
    }
  } catch (e) {}
  return [];
}

function loadAppliedOppMap() {
  return Object.fromEntries(loadAppliedOppRecords().map(({ opportunityId, status }) => [opportunityId, status]));
}

// Helper to guarantee platform details
function ensurePlatformDetails(opp) {
  if (opp.platform && opp.platformKey) {
    return opp;
  }
  const u = (opp.directApplyUrl || opp.sourceUrl || '').toLowerCase();
  const s = (opp.sourceName || '').toLowerCase();
  let platform = 'Direct ATS';
  let platformBadge = '🏢 Direct ATS';
  let platformColor = '#10b981';
  let platformKey = 'ats';
  let platformActionText = '🏢 Open ATS Portal ↗';

  if (u.includes('linkedin.com') || s.includes('linkedin')) {
    platform = 'LinkedIn';
    platformBadge = '🔵 LinkedIn Jobs';
    platformColor = '#0a66c2';
    platformKey = 'linkedin';
    platformActionText = '🔵 View on LinkedIn ↗';
  } else if (u.includes('naukri.com') || s.includes('naukri')) {
    platform = 'Naukri';
    platformBadge = '🟡 Naukri.com';
    platformColor = '#ff7555';
    platformKey = 'naukri';
    platformActionText = '🟡 View on Naukri ↗';
  } else if (u.includes('wellfound.com') || u.includes('angel.co') || s.includes('wellfound')) {
    platform = 'Wellfound';
    platformBadge = '🔴 Wellfound';
    platformColor = '#ea4c89';
    platformKey = 'wellfound';
    platformActionText = '🔴 View on Wellfound ↗';
  } else if (u.includes('indeed.com') || s.includes('indeed')) {
    platform = 'Indeed';
    platformBadge = '🟢 Indeed';
    platformColor = '#2164f3';
    platformKey = 'indeed';
    platformActionText = '🟢 View on Indeed ↗';
  } else if (u.includes('hackerearth.com') || u.includes('unstop.com') || s.includes('hackerearth') || s.includes('unstop') || s.includes('assessment') || s.includes('challenge')) {
    platform = 'Assessment';
    platformBadge = '🏆 Assessments';
    platformColor = '#8b5cf6';
    platformKey = 'assessment';
    platformActionText = '🏆 Start Assessment ↗';
  }

  return {
    ...opp,
    platform,
    platformBadge,
    platformColor,
    platformKey,
    platformActionText: opp.platformActionText || platformActionText
  };
}

// 1. Stats endpoint
app.get('/api/opportunities/stats', (req, res) => {
  try {
    const opps = loadOpportunitiesData();
    const savedIds = new Set(loadSavedOppRecords().map(savedOppId));
    const appliedMap = loadAppliedOppMap();

    let verifiedCount = 0;
    let mumbaiCount = 0;
    let remoteIndiaCount = 0;
    let relocationConfirmedCount = 0;
    let assessmentCount = 0;
    let undisclosedCount = 0;

    let linkedinCount = 0;
    let naukriCount = 0;
    let wellfoundCount = 0;
    let indeedCount = 0;
    let atsCount = 0;

    for (const rawOpp of opps) {
      const opp = ensurePlatformDetails(rawOpp);
      if ((opp.verification?.status || opp.verificationStatus) === 'VERIFIED') verifiedCount++;
      const locationRule = opp.verification?.locationEligibility?.ruleMatched;
      const location = `${opp.location || ''} ${opp.workMode || ''}`;
      if (locationRule === 'MUMBAI_LOCAL' || /mumbai|thane|powai|andheri|goregaon/i.test(location)) mumbaiCount++;
      if (locationRule === 'EXPLICIT_INDIA_REMOTE' || /\bremote\b/i.test(location)) remoteIndiaCount++;
      if (opp.relocationAssistance) relocationConfirmedCount++;
      if (opp.isAssessment) assessmentCount++;
      if (opp.compensation && opp.compensation.isUndisclosed) undisclosedCount++;

      if (opp.platformKey === 'linkedin') linkedinCount++;
      else if (opp.platformKey === 'naukri') naukriCount++;
      else if (opp.platformKey === 'wellfound') wellfoundCount++;
      else if (opp.platformKey === 'indeed') indeedCount++;
      else if (opp.platformKey === 'ats') atsCount++;
    }

    res.json({
      totalActive: opps.length,
      verifiedCount,
      mumbaiCount,
      remoteIndiaCount,
      relocationConfirmedCount,
      assessmentCount,
      undisclosedCount,
      linkedinCount,
      naukriCount,
      wellfoundCount,
      indeedCount,
      atsCount,
      savedCount: savedIds.size,
      appliedCount: Object.keys(appliedMap).length
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// 2. List opportunities endpoint
app.get('/api/opportunities', (req, res) => {
  try {
    const opps = loadOpportunitiesData();
    const savedIds = new Set(loadSavedOppRecords().map(savedOppId));
    const appliedMap = loadAppliedOppMap();

    const limit = Math.max(1, Math.min(1000, parseInt(req.query.limit, 10) || 1000));
    const platformFilter = typeof req.query.platform === 'string' ? req.query.platform.toLowerCase() : 'all';

    let processed = opps.map(ensurePlatformDetails);

    if (platformFilter !== 'all') {
      processed = processed.filter(opp => {
        const pKey = (opp.platformKey || opp.platform || '').toLowerCase();
        return pKey.includes(platformFilter);
      });
    }

    const enriched = processed.slice(0, limit).map(opp => {
      const isSaved = savedIds.has(opp.id);
      const applicationStatus = Object.hasOwn(appliedMap, opp.id)
        ? appliedMap[opp.id]
        : (opp.applicationStatus || 'unapplied');
      return {
        ...opp,
        isSaved,
        applicationStatus,
        freshness: listingFreshness(opp)
      };
    });

    res.json({
      total: enriched.length,
      opportunities: enriched
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

const FOLLOW_UP_FILE = path.join(DATA_DIR, 'follow_ups.json');

function loadFollowUpState() {
  if (!fs.existsSync(FOLLOW_UP_FILE)) return {};
  const state = JSON.parse(fs.readFileSync(FOLLOW_UP_FILE, 'utf8'));
  return state && typeof state === 'object' && !Array.isArray(state) ? state : {};
}

function getFollowUpQueue(state) {
  const replies = getCachedResponses().genuine;
  return buildFollowUps({
    history: sentLogManager.getDeliveryHistory(),
    replies: Array.isArray(replies) ? replies : [],
    applications: loadAppliedOppRecords(),
    opportunities: loadOpportunitiesData(),
    saved: new Set(loadSavedOppRecords().map(savedOppId)),
    state,
    isSuppressed: email => suppressionService.isSuppressed(email)
  });
}

app.get('/api/follow-ups', (req, res) => {
  try {
    res.json({ today: indiaDay(Date.now()), items: getFollowUpQueue(loadFollowUpState()) });
  } catch {
    res.status(500).json({ error: 'Could not load follow-ups.' });
  }
});

app.patch('/api/follow-ups', (req, res) => {
  try {
    const { id, action, dueOn } = req.body;
    if (typeof id !== 'string' || !['done', 'reschedule'].includes(action)) {
      return res.status(400).json({ error: 'Choose a follow-up and an action.' });
    }
    if (action === 'reschedule' && (parseDay(dueOn) === null || dueOn < indiaDay(Date.now()))) {
      return res.status(400).json({ error: 'Choose today or a future date.' });
    }
    const state = loadFollowUpState();
    if (!getFollowUpQueue(state).some(item => item.id === id)) {
      return res.status(404).json({ error: 'This follow-up is no longer in the queue.' });
    }
    state[id] = action === 'done' ? { done: true } : { dueOn };
    const temporaryFile = FOLLOW_UP_FILE + '.tmp';
    fs.writeFileSync(temporaryFile, JSON.stringify(state, null, 2), 'utf8');
    fs.renameSync(temporaryFile, FOLLOW_UP_FILE);
    res.json({ today: indiaDay(Date.now()), items: getFollowUpQueue(state) });
  } catch {
    res.status(500).json({ error: 'Could not update this follow-up.' });
  }
});

// 3. Save / Bookmark toggle endpoint
app.post('/api/opportunities/save', (req, res) => {
  try {
    const { opportunityId } = req.body;
    if (typeof opportunityId !== 'string' || !opportunityId.trim()) {
      return res.status(400).json({ error: 'Opportunity ID is required.' });
    }
    const saved = loadSavedOppRecords();
    const remaining = saved.filter(item => savedOppId(item) !== opportunityId);
    const isSaved = remaining.length === saved.length;
    if (isSaved) remaining.push(opportunityId);
    fs.writeFileSync(SAVED_OPP_FILE, JSON.stringify(remaining, null, 2), 'utf8');
    res.json({ success: true, isSaved });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// 4. Update status endpoint
app.post('/api/opportunities/status', (req, res) => {
  try {
    const { opportunityId, status } = req.body;
    if (typeof opportunityId !== 'string' || !opportunityId.trim() ||
        !['applied', 'interviewing', 'offer', 'rejected', 'saved', 'unapplied'].includes(status)) {
      return res.status(400).json({ error: 'Opportunity ID and a valid application status are required.' });
    }
    const applied = loadAppliedOppRecords();
    const prior = applied.find(item => item.opportunityId === opportunityId);
    const remaining = applied.filter(item => item.opportunityId !== opportunityId);
    if (status !== 'unapplied') {
      remaining.push({ ...prior, opportunityId, status, updatedAt: new Date().toISOString() });
    }
    fs.writeFileSync(APPLIED_OPP_FILE, JSON.stringify(remaining, null, 2), 'utf8');
    res.json({ success: true, opportunityId, status });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// 5. Draft email pitch endpoint
app.post('/api/opportunities/draft-email', (req, res) => {
  try {
    const { opportunityId } = req.body;
    const opps = loadOpportunitiesData();
    const opp = opps.find(o => o.id === opportunityId);
    if (!opp) return res.status(404).json({ error: 'This listing is no longer in the catalog.' });
    const company = opp.company || 'Engineering Team';
    const role = opp.role || opp.title || 'Software Engineering / AI Opportunity';
    const sender = getSenderAccounts().find(a => a.active)?.user || '';

    const subject = `Application: ${role} - Ketan Tiwari - ${company}`;
    const body = `Dear ${company} Hiring Team,

I hope you are doing well.

I am writing to express my strong interest in the ${role} opening at ${company}.

Having completed my B.Tech in Computer Science, I operate as an autonomous, full-lifecycle engineer who takes complex AI & backend architectures from design directly into production. I have hands-on experience building production-ready LLM/RAG pipelines, autonomous agentic workflows, scalable backend APIs, and modern web applications with React and Node.js, with strong experience across both frontend and backend development.

Please find my updated resume attached for your review. I would welcome the opportunity for a brief introductory conversation.

Thank you for your time and consideration.

Best regards,
Ketan Tiwari
${sender}`.trimEnd();

    res.json({
      success: true,
      company,
      role,
      draft: {
        subject,
        body
      }
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

const hiringScansInProgress = new Set();

function hiringScanFile(mode) {
  return path.join(DATA_DIR, `hiring_radar_${mode}.json`);
}

app.get('/api/opportunities/hiring-drives', (req, res) => {
  const mode = req.query.mode;
  if (!hiringModes.includes(mode)) return res.status(400).json({ error: 'Invalid scan mode.' });
  try {
    const file = hiringScanFile(mode);
    if (!fs.existsSync(file)) return res.json({ mode, scannedAt: null, items: [] });
    const cached = JSON.parse(fs.readFileSync(file, 'utf8'));
    return res.json({ ...cached, items: cached.items.filter(item => stillActionable(item)) });
  } catch {
    return res.status(500).json({ error: 'Could not load previous scan results.' });
  }
});

app.post('/api/opportunities/hiring-drives/scan', async (req, res) => {
  const { mode } = req.body;
  if (!hiringModes.includes(mode)) return res.status(400).json({ error: 'Invalid scan mode.' });
  if (hiringScansInProgress.has(mode)) return res.status(409).json({ error: 'This scan is already running.' });
  if (mode !== 'mumbai' && !tavilySearch.hasActiveKeys()) return res.status(503).json({ error: 'Tavily has no active search key. Check the backend API configuration.' });
  hiringScansInProgress.add(mode);
  try {
    const data = await runHiringScan(mode, {
      search: (query, options) => tavilySearch.search(query, options),
      readPages: (urls, options) => tavilySearch.extractPages(urls, options),
      extract: extractHiringListings,
      boards: mode === 'mumbai' ? boardSeeds() : [],
      readBoard
    });
    data.items = data.items.filter(item => stillActionable(item));
    const file = hiringScanFile(mode);
    fs.writeFileSync(file + '.tmp', JSON.stringify(data, null, 2), 'utf8');
    fs.renameSync(file + '.tmp', file);
    return res.json(data);
  } catch (err) {
    return res.status(502).json({ error: err.message });
  } finally {
    hiringScansInProgress.delete(mode);
  }
});

// 6. Live Verification Scan endpoint (Live Gemini & Direct ATS Enrichment)
let opportunityScanRunning = false;
app.post('/api/opportunities/discover', (req, res) => {
  if (opportunityScanRunning) {
    return res.status(409).json({ error: 'A discovery scan is already running.' });
  }
  const scriptPath = path.join(__dirname, 'scripts', 'enrich_with_gemini_and_direct_ats.js');
  if (!fs.existsSync(scriptPath)) {
    return res.status(503).json({ error: 'Live discovery is unavailable in this preview.' });
  }
  const { execFile } = require('child_process');
  opportunityScanRunning = true;
  execFile(process.execPath, [scriptPath], { timeout: 5 * 60 * 1000, windowsHide: true }, error => {
    opportunityScanRunning = false;
    if (error) {
      console.error('Opportunity discovery failed:', error.message);
      return res.status(502).json({ error: 'Discovery could not finish. Previously saved listings are still available.' });
    }
    const total = loadOpportunitiesData().length;
    res.json({ success: true, total });
  });
});

app.get('/api/inbox/responses', (req, res) => {
  try {
    const data = getCachedResponses();
    res.json(data);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Trigger live IMAP inbox synchronization
app.post('/api/inbox/sync', async (req, res) => {
  try {
    const maxMessages = Math.max(1, Math.min(150, parseInt(req.body?.maxMessages, 10) || 150));
    const result = await syncInboxResponses({ maxMessages });
    res.json({
      success: true,
      message: `Synced ${result.sync.completed} of ${result.sync.attempted} mailboxes.`,
      data: result
    });
  } catch (err) {
    res.status(500).json({ error: 'Failed to sync inbox: ' + err.message });
  }
});

// ---------------- AUTONOMOUS REFERRAL & REROUTE ENDPOINTS ----------------
app.get('/api/referrals/pending', async (req, res) => {
  try {
    const pending = await referralRerouteService.findPendingReferrals();
    res.json({ success: true, count: pending.length, referrals: pending });
  } catch (err) {
    res.status(500).json({ error: 'Failed to find referrals: ' + err.message });
  }
});

app.post('/api/referrals/dispatch', async (req, res) => {
  try {
    const { referral, dryRun = false } = req.body;
    if (!referral || !referral.targetEmail) {
      return res.status(400).json({ error: 'Referral with targetEmail is required' });
    }
    const result = await referralRerouteService.dispatchReferralEmail(referral, { dryRun });
    res.json({ success: true, result });
  } catch (err) {
    if (err.code === 'OUTREACH_DUPLICATE') return res.status(409).json({ error: err.message });
    res.status(500).json({ error: 'Failed to dispatch referral: ' + err.message });
  }
});

// ---------------- TATA TRUST WATCHER ENDPOINTS ----------------
app.get('/api/tata-trust/status', (req, res) => {
  try {
    const status = tataTrustWatcher.getStatus();
    res.json(status);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/tata-trust/ack', (req, res) => {
  try {
    const { id = 'all' } = req.body;
    const result = tataTrustWatcher.acknowledgeReply(id);
    res.json({ success: true, status: result });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/tata-trust/sync', async (req, res) => {
  try {
    const result = await tataTrustWatcher.syncTataTrust();
    res.json(result);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/tata-trust/open', (req, res) => {
  try {
    const account = req.body.account || 'tiwariketan045@gmail.com';
    const result = tataTrustWatcher.openInEmailClient(account);
    res.json(result);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ---------------- GMAIL INBOX BOUNCE & GHOST PURGE ENDPOINTS ----------------
// Helper to get active default account
const getDefaultSenderAccount = () => (getSenderAccounts().find(a => a.active) || {}).user || '';

// Preview bounces in INBOX (strict classification: clear_to_delete vs doubt_review)
app.get('/api/bounces/preview', async (req, res) => {
  try {
    const targetAccount = req.query.account || getDefaultSenderAccount();
    const previewLimit = parseInt(req.query.previewLimit, 10) || 60;
    const result = await bouncePurgeService.scanBouncesInInbox(targetAccount, { previewLimit });
    res.json({
      success: true,
      ...result
    });
  } catch (err) {
    res.status(500).json({ error: 'Failed to scan inbox bounces: ' + err.message });
  }
});

// Purge confirmed bounces from INBOX and Sent Mail (Bidirectional: moves to [Gmail]/Bin / Trash)
app.post('/api/bounces/purge', async (req, res) => {
  try {
    const targetAccount = req.body.account || getDefaultSenderAccount();
    const uids = Array.isArray(req.body.uids) ? req.body.uids : [];
    const deleteAllConfirmed = Boolean(req.body.deleteAllConfirmed);
    const purgeSentMail = req.body.purgeSentMail !== false;
    const failedRecipients = Array.isArray(req.body.failedRecipients) ? req.body.failedRecipients : [];

    const result = await bouncePurgeService.purgeBouncesFromInbox(targetAccount, {
      uids,
      deleteAllConfirmed,
      purgeSentMail,
      failedRecipients
    });

    // Also notify live campaign logger if available
    try {
      campaignEngine.addLiveLog(
        'PURGE',
        `🧹 Moved ${result.purgedCount || 0} inbox bounces and ${result.purgedSentCount || 0} sent emails to Trash in ${targetAccount}! Zero trace in Gmail.`,
        'success'
      );
    } catch (e) {}

    res.json(result);
  } catch (err) {
    res.status(500).json({ error: 'Failed to purge bounces: ' + err.message });
  }
});

// Purge failed outgoing emails from Gmail "Sent Mail" folder on demand
app.post('/api/bounces/purge-sent', async (req, res) => {
  try {
    const targetAccount = req.body.account || getDefaultSenderAccount();
    const recipientEmails = Array.isArray(req.body.recipientEmails) ? req.body.recipientEmails : [];
    const sweepAllHistorical = Boolean(req.body.sweepAllHistorical);

    const result = await bouncePurgeService.purgeSentMailsForRecipients(targetAccount, {
      recipientEmails,
      sweepAllHistorical
    });

    try {
      campaignEngine.addLiveLog(
        'PURGE',
        `🧹 Moved ${result.purgedSentCount || 0} failed sent emails from Sent Mail to Trash in ${targetAccount}!`,
        'success'
      );
    } catch (e) {}

    res.json(result);
  } catch (err) {
    res.status(500).json({ error: 'Failed to purge sent emails: ' + err.message });
  }
});

// Trigger full autonomous multi-inbox sweep across ALL sender accounts (Inbox + Sent Mail)
app.post('/api/bounces/auto-sweep', async (req, res) => {
  if (manualStartup) return res.json({ totalPurged: 0 });
  try {
    const sweepHistorical = req.body.sweepHistorical !== false;
    const result = await bouncePurgeService.autoPurgeAllAccounts({
      purgeSent: true,
      sweepHistorical
    });
    try {
      if (result && result.totalPurged > 0) {
        campaignEngine.addLiveLog(
          'PURGE',
          `🧹 [AUTONOMOUS SWEEP] Auto-purged ${result.totalInboxPurged || 0} inbox bounces and ${result.totalSentPurged || 0} sent emails across inboxes to Trash!`,
          'success'
        );
      }
    } catch (e) {}
    res.json({ success: true, ...result });
  } catch (err) {
    res.status(500).json({ error: 'Failed to run auto-sweep: ' + err.message });
  }
});

// Purge single bounce UID (e.g. for doubtful item review)
app.post('/api/bounces/purge-single', async (req, res) => {
  try {
    const targetAccount = req.body.account || getDefaultSenderAccount();
    const uid = parseInt(req.body.uid, 10);
    if (!uid) {
      return res.status(400).json({ error: 'Invalid UID specified' });
    }

    const result = await bouncePurgeService.purgeBouncesFromInbox(targetAccount, {
      uids: [uid]
    });

    res.json(result);
  } catch (err) {
    res.status(500).json({ error: 'Failed to purge email: ' + err.message });
  }
});

// Get bounce purge audit log history
app.get('/api/bounces/history', (req, res) => {
  try {
    const history = bouncePurgeService.getPurgeHistory();
    res.json({ success: true, history });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Clear bounce purge audit history
app.delete('/api/bounces/history', (req, res) => {
  try {
    bouncePurgeService.clearPurgeHistory();
    res.json({ success: true, message: 'Purge audit history cleared successfully.' });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Permanently empty Gmail Trash folder via IMAP EXPUNGE
app.post('/api/bounces/empty-trash', async (req, res) => {
  try {
    const account = req.body.account;
    if (account) {
      const result = await bouncePurgeService.emptyTrashPermanently(account);
      return res.json(result);
    }
    // All active accounts
    const accounts = getSenderAccounts().filter(a => a.active);
    const results = [];
    for (const acc of accounts) {
      try {
        const r = await bouncePurgeService.emptyTrashPermanently(acc.user);
        results.push(r);
      } catch (e) {
        results.push({ account: acc.user, error: e.message });
      }
    }
    res.json({ success: true, results });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Autonomous 30-Second Ghost Sweeper Status & Interval
const AUTO_SYNC_INTERVAL_MS = 30 * 1000; // 30 seconds
let lastAutoPurgeAt = null;
let nextAutoPurgeAt = Date.now() + 10 * 1000;
let lastAutoPurgeSummary = null;

// Get autonomous 30-sec sweeper status & countdown
app.get('/api/bounces/auto-status', (req, res) => {
  const remainingMs = Math.max(0, nextAutoPurgeAt - Date.now());
  res.json({
    active: true,
    intervalMs: AUTO_SYNC_INTERVAL_MS,
    remainingSeconds: Math.ceil(remainingMs / 1000),
    lastAutoPurgeAt,
    nextAutoPurgeAt: new Date(nextAutoPurgeAt).toISOString(),
    lastSummary: lastAutoPurgeSummary
  });
});

function describeCampaignContact(r) {
  const rawCompany = r.company || 'your team';
  const displayCompany = sanitizeCompanyName(rawCompany);
  let displayName = r.name || 'Hiring Manager';
  if (!displayName || displayName === 'Hiring Manager' || displayName.includes(':') || displayName.toLowerCase().includes('talent team') || displayName.toLowerCase().includes('hiring team')) {
    displayName = `${displayCompany} Talent Team`;
  }
  return { displayCompany, displayName };
}

function prepareCampaignMessage(r, payload, isAutonomous, senderEmail) {
  const { displayCompany, displayName } = describeCampaignContact(r);
  const leadClassification = classifyLead(r);
  const rawSubject = (!isAutonomous && payload?.subject && payload.subject.trim())
    ? payload.subject
    : leadClassification.subjectTemplate;
  const rawMessage = (!isAutonomous && payload?.message && payload.message.trim())
    ? payload.message
    : leadClassification.messageTemplate;

  // Safe replace using function replacer to prevent $1, $2, $& corruption
  let personalizedSubject = rawSubject
    .replace(/{{\s*name\s*}}/gi, () => displayName)
    .replace(/{{\s*company\s*}}/gi, () => displayCompany)
    .replace(/{{\s*title\s*}}/gi, () => (r.title || 'Role'))
    .replace(/{{\s*role_focus\s*}}/gi, () => (leadClassification.pitchRoleTitle || 'Role'))
    .replace(/{{\s*compensation_benchmark\s*}}/gi, () => (leadClassification.compensationEstimate || 'standard market rates'));

  let personalizedMessage = rawMessage
    .replace(/{{\s*name\s*}}/gi, () => displayName)
    .replace(/{{\s*company\s*}}/gi, () => displayCompany)
    .replace(/{{\s*title\s*}}/gi, () => (r.title || 'the open role'))
    .replace(/{{\s*role_focus\s*}}/gi, () => (leadClassification.pitchRoleTitle || 'open role'))
    .replace(/{{\s*compensation_benchmark\s*}}/gi, () => (leadClassification.compensationEstimate || 'standard market rates'));

  const allKnownSenders = getSenderAccounts().map(a => a.user).filter(Boolean);
  allKnownSenders.forEach(u => {
    personalizedMessage = personalizedMessage.split(u).join(senderEmail);
  });
  personalizedMessage = personalizedMessage
    .replace(/{{\s*(sender_email|email|my_email)\s*}}/gi, () => senderEmail)
    .replace(
      /(Ketan Tiwari\s*\n\s*)([a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,})/i,
      (match, p1) => `${p1}${senderEmail}`
    );

  if (displayName && displayName !== 'Hiring Manager') {
    personalizedMessage = personalizedMessage.replace(/^Dear\s+Hiring\s+Manager,/i, () => `Dear ${displayName},`);
  }
  if (displayCompany && displayCompany !== 'your team' && displayCompany !== 'your company') {
    personalizedMessage = personalizedMessage.replace(/at\s+your\s+company/gi, () => `at ${displayCompany}`);
    if (!personalizedSubject.toLowerCase().includes(displayCompany.toLowerCase()) && !personalizedSubject.includes('{{')) {
      personalizedSubject = `${personalizedSubject} - ${displayCompany}`;
    }
  }

  return { leadClassification, personalizedSubject, personalizedMessage };
}

function getCampaignReview(recipients) {
  const processed = sentLogManager.getSentEmailsSet();
  const seen = new Set();
  const acceptedKeys = new Set();
  const eligible = [];
  const skipped = { invalid: 0, duplicate: 0, suppressed: 0, contacted: 0 };
  for (const recipient of recipients) {
    const email = normalizeEmail(typeof recipient === 'string' ? recipient : recipient?.email).toLowerCase();
    if (!validateSyntax(email).valid) {
      skipped.invalid++;
      continue;
    }
    if (seen.has(email)) {
      skipped.duplicate++;
      continue;
    }
    seen.add(email);
    if (suppressionService.isSuppressed(email)) {
      skipped.suppressed++;
      continue;
    }
    const contact = {
      ...(typeof recipient === 'object' ? recipient : {}),
      email,
      name: typeof recipient?.name === 'string' ? recipient.name : '',
      company: typeof recipient?.company === 'string' ? recipient.company : '',
      title: typeof recipient?.title === 'string' ? recipient.title : ''
    };
    const { displayCompany } = describeCampaignContact(contact);
    const identity = { ...contact, displayCompany };
    if (processed.has(email) || outreach.duplicate(identity)) {
      skipped.contacted++;
      continue;
    }
    const keys = outreach.outreachKeys(identity);
    if (keys.some(key => acceptedKeys.has(key))) {
      skipped.duplicate++;
      continue;
    }
    keys.forEach(key => acceptedKeys.add(key));
    eligible.push(contact);
  }
  return { eligible, skipped };
}

app.post('/api/campaign/review', (req, res) => {
  const { recipients, subject, message, resumeName, sampleEmail } = req.body;
  if (!Array.isArray(recipients) || typeof subject !== 'string' || !subject.trim() ||
      typeof message !== 'string' || !message.trim()) {
    return res.status(400).json({ error: 'Provide recipients, a subject, and a message.' });
  }
  const { eligible, skipped } = getCampaignReview(recipients);
  const lead = eligible.find(contact => contact.email === sampleEmail) || eligible[0];
  let sample = null;
  if (lead) {
    const sender = getSenderAccounts().find(account => account.active)?.user || '{{sender_email}}';
    const { leadClassification, personalizedSubject, personalizedMessage } =
      prepareCampaignMessage(lead, { subject, message }, false, sender);
    const defaultResume = getDefaultResumePath();
    sample = {
      email: lead.email,
      subject: personalizedSubject,
      message: personalizedMessage,
      attachment: leadClassification.resumePath && fs.existsSync(leadClassification.resumePath)
        ? leadClassification.resumeFilename
        : typeof resumeName === 'string' && resumeName
          ? path.basename(resumeName)
          : defaultResume ? path.basename(defaultResume) : null
    };
  }
  return res.json({
    total: recipients.length,
    eligible: eligible.map(({ email }) => email),
    skipped,
    sample
  });
});

// ---------------- AUTOPILOT CAMPAIGN ENDPOINTS ----------------

// Start automated campaign (13 emails per batch, 30-min pause, 2-5s random intra-batch delay)
app.post('/api/campaign/start', upload.single('resume'), (req, res) => {
  try {
    let resumeFileBuffer = req.file ? req.file.buffer : null;
    let resumeFileName = req.file ? req.file.originalname : 'Ketan_Resume.pdf';

    if (!resumeFileBuffer) {
      const defaultPdfPath = getDefaultResumePath();
      if (defaultPdfPath && fs.existsSync(defaultPdfPath)) {
        resumeFileBuffer = fs.readFileSync(defaultPdfPath);
        resumeFileName = path.basename(defaultPdfPath);
      } else {
        return res.status(400).json({ error: 'Resume PDF is required to start a campaign.' });
      }
    }

    const senderName = (req.body.senderName || req.body.name || '').trim();
    const subject = (req.body.subject || '').trim();
    const message = (req.body.message || '').trim();
    const batchSize = parseInt(req.body.batchSize, 10) || 60;
    const pauseMinutes = req.body.pauseMinutes !== undefined ? parseInt(req.body.pauseMinutes, 10) : 0;

    if (!subject) return res.status(400).json({ error: 'Subject line is required.' });
    if (!message) return res.status(400).json({ error: 'Cover message body is required.' });

    let recipients = [];
    if (req.body.recipients) {
      try {
        recipients = typeof req.body.recipients === 'string' 
          ? JSON.parse(req.body.recipients) 
          : req.body.recipients;
      } catch (e) {
        // comma or newline separated
        recipients = req.body.recipients.split(/[\r\n,;]+/)
          .map(e => ({ email: e.trim() }))
          .filter(r => r.email);
      }
    } else {
      // Default to all saved contacts in hr_contacts.json
      recipients = JSON.parse(fs.readFileSync(CONTACTS_FILE, 'utf8') || '[]');
    }

    const payload = {
      resume: {
        filename: resumeFileName,
        buffer: resumeFileBuffer
      },
      senderName,
      subject,
      message
    };

    const dryRun = req.body.dryRun === 'true' || req.body.dryRun === true;
    campaignEngine.start(payload, recipients, batchSize, pauseMinutes, { dryRun });

    res.json({
      success: true,
      dryRun,
      message: `Autopilot campaign started! ${dryRun ? '🧪 [DRY-RUN MODE: ZERO EMAILS SENT] ' : ''}Batch size: ${batchSize}, Pause: ${pauseMinutes}m.`,
      status: campaignEngine.getStatus()
    });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

// Pause campaign
app.post('/api/campaign/pause', (req, res) => {
  try {
    campaignEngine.pause();
    res.json({ success: true, status: campaignEngine.getStatus() });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

// Resume campaign (optional immediate)
app.post('/api/campaign/resume', (req, res) => {
  try {
    const immediate = req.body.immediate === true;
    campaignEngine.resume(immediate);
    res.json({ success: true, status: campaignEngine.getStatus() });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

// Stop campaign
app.post('/api/campaign/stop', (req, res) => {
  try {
    campaignEngine.stop();
    res.json({ success: true, status: campaignEngine.getStatus() });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

// Update campaign config dynamically (batchSize, pauseMinutes, subject, message, senderName)
app.post('/api/campaign/update-config', (req, res) => {
  try {
    const { batchSize, pauseMinutes, subject, message, senderName } = req.body;
    if (batchSize && parseInt(batchSize, 10) > 0) {
      campaignEngine.batchSize = parseInt(batchSize, 10);
      campaignEngine.totalBatches = Math.ceil(campaignEngine.queue.length / campaignEngine.batchSize) + campaignEngine.currentBatchNumber;
    }
    if (pauseMinutes !== undefined && /^\d+$/.test(String(pauseMinutes))) {
      campaignEngine.pauseDurationMs = parseInt(pauseMinutes, 10) * 60 * 1000;
    }
    if (subject && subject.trim()) {
      if (!campaignEngine.activePayload) campaignEngine.activePayload = {};
      campaignEngine.activePayload.subject = subject.trim();
    }
    if (message && message.trim()) {
      if (!campaignEngine.activePayload) campaignEngine.activePayload = {};
      campaignEngine.activePayload.message = message.trim();
    }
    if (senderName && senderName.trim()) {
      if (!campaignEngine.activePayload) campaignEngine.activePayload = {};
      campaignEngine.activePayload.senderName = senderName.trim();
    }
    campaignEngine.saveState();
    res.json({
      success: true,
      message: 'Campaign configuration updated successfully.',
      status: campaignEngine.getStatus()
    });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

// Get campaign status (polled by frontend)
app.get('/api/campaign/status', (req, res) => {
  res.json(campaignEngine.getStatus());
});

// Retrieve Source History Vault (All delivered HRs grouped by original PDF document)
app.get('/api/campaign/vault', (req, res) => {
  try {
    const vaultDocs = getVaultHistory();
    const sentOnly = sentLogManager.getDeliveryHistory().filter(entry => entry.status === 'sent');
    const docMap = new Map();

    // Initialize map from known vault documents
    for (const doc of vaultDocs) {
      docMap.set(doc.sourceDoc, {
        id: doc.id,
        label: doc.label,
        filename: doc.filename,
        sourceDoc: doc.sourceDoc,
        uploadedAt: doc.uploadedAt,
        totalSent: 0,
        companies: new Set(),
        contacts: []
      });
    }

    // Default group for initial campaign
    const defaultSourceDoc = 'PDF 1: Initial HR Database';
    if (!docMap.has(defaultSourceDoc)) {
      docMap.set(defaultSourceDoc, {
        id: 'pdf-1',
        label: 'PDF 1',
        filename: 'Initial HR Database',
        sourceDoc: defaultSourceDoc,
        uploadedAt: '2026-09-05T10:00:00.000Z',
        totalSent: 0,
        companies: new Set(),
        contacts: []
      });
    }

    // Group sent contacts by sourceDoc
    for (const item of sentOnly) {
      const src = item.sourceDoc || defaultSourceDoc;
      if (!docMap.has(src)) {
        docMap.set(src, {
          id: `pdf-custom-${docMap.size + 1}`,
          label: src.split(':')[0] || 'PDF',
          filename: src.split(':')[1] ? src.split(':')[1].trim() : src,
          sourceDoc: src,
          uploadedAt: item.timestamp || new Date().toISOString(),
          totalSent: 0,
          companies: new Set(),
          contacts: []
        });
      }

      const group = docMap.get(src);
      group.totalSent++;
      if (item.company) group.companies.add(item.company);
      group.contacts.push({
        email: item.email,
        name: item.name || '',
        company: item.company || '',
        status: item.status,
        timestamp: item.timestamp,
        messageId: item.messageId
      });
    }

    const vaultGroups = Array.from(docMap.values()).map(g => ({
      id: g.id,
      label: g.label,
      filename: g.filename,
      sourceDoc: g.sourceDoc,
      uploadedAt: g.uploadedAt,
      totalSent: g.totalSent,
      uniqueCompaniesCount: g.companies.size,
      contacts: g.contacts
    }));

    res.json({
      success: true,
      totalDelivered: sentOnly.length,
      totalDocuments: vaultGroups.length,
      vault: vaultGroups
    });
  } catch (err) {
    res.status(500).json({ error: 'Failed to retrieve vault: ' + err.message });
  }
});

// Modular Post-Campaign Cleanup Endpoint
app.post('/api/campaign/cleanup', (req, res) => {
  try {
    const { clearContacts, clearResume, resetCampaignState } = req.body;
    const actionsDone = [];

    // 1. Modular option: Clear active HR contacts queue
    if (clearContacts) {
      fs.writeFileSync(CONTACTS_FILE, JSON.stringify([], null, 2), 'utf8');
      actionsDone.push('Active HR contacts queue cleared');
    }

    // 2. Modular option: Clear uploaded resume
    if (clearResume) {
      const activeResumePath = path.join(DATA_DIR, 'active_resume.pdf');
      if (fs.existsSync(activeResumePath)) {
        fs.unlinkSync(activeResumePath);
        actionsDone.push('Uploaded active resume removed');
      }
      if (campaignEngine.activePayload) {
        campaignEngine.activePayload.resume = null;
      }
    }

    // 3. Reset Campaign State to idle
    if (resetCampaignState || clearContacts) {
      campaignEngine.reset();
      actionsDone.push('Campaign state reset to idle');
    }

    res.json({
      success: true,
      message: actionsDone.join(', ') || 'No actions performed.'
    });
  } catch (err) {
    res.status(500).json({ error: 'Cleanup failed: ' + err.message });
  }
});

// Legacy POST /api/send (with DNS MX pre-check)
app.post('/api/send', upload.single('resume'), async (req, res) => {
  try {
    let resumeFileBuffer = req.file ? req.file.buffer : null;
    let resumeFileName = req.file ? req.file.originalname : 'Ketan_Resume.pdf';

    if (!resumeFileBuffer) {
      const defaultPdfPath = getDefaultResumePath();
      if (defaultPdfPath && fs.existsSync(defaultPdfPath)) {
        resumeFileBuffer = fs.readFileSync(defaultPdfPath);
        resumeFileName = 'Ketan_Resume.pdf';
      } else {
        return res.status(400).json({ error: 'Resume PDF is required.' });
      }
    }

    const senderName = (req.body.senderName || req.body.name || '').trim();
    const subjectTemplate = (req.body.subject || '').trim();
    const messageTemplate = (req.body.message || '').trim();
    const rawRecipients = req.body.recipients || req.body.emails || req.body.to;
    const delayMs = parseInt(req.body.delayMs, 10) || 1500;

    let recipients = [];
    if (rawRecipients) {
      if (Array.isArray(rawRecipients)) {
        recipients = rawRecipients;
      } else if (typeof rawRecipients === 'string') {
        try {
          const parsed = JSON.parse(rawRecipients);
          recipients = Array.isArray(parsed) ? parsed : [parsed];
        } catch (e) {
          recipients = rawRecipients.split(/[\r\n,;]+/).map(e => ({ email: e.trim() }));
        }
      } else if (typeof rawRecipients === 'object') {
        recipients = [rawRecipients];
      }
    }

    const validRecipients = (recipients || [])
      .map(r => typeof r === 'string' ? { email: r } : r)
      .filter(r => r && r.email && EMAIL_REGEX.test(r.email.trim()));

    if (validRecipients.length === 0) {
      return res.status(400).json({ error: 'No valid recipient email addresses found.' });
    }

    const isDryRun = req.body.dryRun === 'true' || req.body.dryRun === true;
    if (!isDryRun && !getSenderAccounts().some(account => account.active)) {
      return res.status(400).json({ error: 'Connect a Gmail sender before sending emails.' });
    }
    const results = [];
    let sentCount = 0;
    let failedCount = 0;
    let suppressedCount = 0;
    let deferredCount = 0;
    let duplicateCount = 0;
    const simulatedKeys = new Set();

    for (let i = 0; i < validRecipients.length; i++) {
      const recipient = validRecipients[i];
      const rawEmail = recipient.email;
      const displayCompany = sanitizeCompanyName(recipient.company || 'your team');
      const identity = { ...recipient, email: rawEmail, displayCompany };
      let displayName = recipient.name || 'Hiring Manager';
      if (!displayName || displayName === 'Hiring Manager' || displayName.includes(':') || displayName.toLowerCase().includes('talent team') || displayName.toLowerCase().includes('hiring team')) {
        displayName = `${displayCompany} Talent Team`;
      }

      function skipDuplicate() {
        duplicateCount++;
        results.push({
          email: rawEmail, name: displayName, company: displayCompany, status: 'skipped_duplicate',
          reason: 'Outreach already sent or in progress for this company or address.', timestamp: new Date().toISOString()
        });
      }
      if (outreach.duplicate(identity)) {
        skipDuplicate();
        continue;
      }

      // 1. Full Recipient Validation Pipeline (Syntax, Suppression, DNS MX, A/AAAA fallback, Provider)
      const valRes = await validateRecipient(rawEmail);
      if (!valRes.canSend) {
        if (valRes.isSuppressed) {
          suppressedCount++;
          results.push({
            email: rawEmail,
            name: displayName,
            company: displayCompany,
            status: 'skipped_suppressed',
            error: valRes.reason,
            timestamp: new Date().toISOString()
          });
        } else if (valRes.isInconclusive) {
          deferredCount++;
          results.push({
            email: rawEmail,
            name: displayName,
            company: displayCompany,
            status: 'deferred_inconclusive',
            error: valRes.reason,
            timestamp: new Date().toISOString()
          });
        } else {
          failedCount++;
          results.push({
            email: rawEmail,
            name: displayName,
            company: displayCompany,
            status: 'failed',
            error: valRes.reason,
            timestamp: new Date().toISOString()
          });
        }
        continue;
      }

      const email = valRes.normalizedEmail;

      // 2. Dry-Run Check
      if (isDryRun) {
        const keys = outreach.outreachKeys(identity);
        if (keys.some(key => simulatedKeys.has(key))) {
          skipDuplicate();
          continue;
        }
        keys.forEach(key => simulatedKeys.add(key));
        sentCount++;
        results.push({
          email,
          name: displayName,
          company: displayCompany,
          status: 'dry_run_sent',
          messageId: `DRY-RUN-${Date.now()}-${i}`,
          reason: 'Validation passed. Simulated send in dry-run mode (Zero real emails dispatched).',
          timestamp: new Date().toISOString()
        });
        continue;
      }

      const reservation = reserveSender();
      if (!reservation) {
        deferredCount++;
        results.push({ email, name: displayName, company: displayCompany, status: 'deferred_sender_limit',
          error: 'All senders have reached their daily limit.', timestamp: new Date().toISOString() });
        continue;
      }
      const currentSenderUser = reservation.account.user;
      try {
        // 3. Real Send Dispatch
        const personalizedSubject = subjectTemplate
          .replace(/{{\s*name\s*}}/gi, displayName)
          .replace(/{{\s*company\s*}}/gi, displayCompany);

        let personalizedMessage = messageTemplate
          .replace(/{{\s*name\s*}}/gi, displayName)
          .replace(/{{\s*company\s*}}/gi, displayCompany);

        const allKnownSenders = getSenderAccounts().map(a => a.user).filter(Boolean);
        allKnownSenders.forEach(u => {
          personalizedMessage = personalizedMessage.split(u).join(currentSenderUser);
        });
        personalizedMessage = personalizedMessage
          .replace(/{{\s*(sender_email|email|my_email)\s*}}/gi, currentSenderUser)
          .replace(
            /(Ketan Tiwari\s*\n\s*)([a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,})/i,
            `$1${currentSenderUser}`
          );

        const mailOptions = {
          from: senderName ? { name: senderName, address: currentSenderUser } : currentSenderUser,
          replyTo: currentSenderUser,
          to: email,
          subject: personalizedSubject,
          text: personalizedMessage,
          html: personalizedMessage.replace(/\n/g, '<br/>'),
          attachments: [
            {
              filename: resumeFileName || 'Resume.pdf',
              content: resumeFileBuffer,
              contentType: 'application/pdf'
            }
          ]
        };

        const transporter = createTransporter(reservation.account);
        const info = await outreach.sendOnce({ ...identity, email }, () => {
          requireAvailableSender(reservation.account);
          return transporter.sendMail(mailOptions);
        });
        sentCount++;
        const entry = {
          email,
          name: displayName,
          company: displayCompany,
          senderAccount: currentSenderUser,
          status: 'sent',
          messageId: info.messageId,
          timestamp: new Date().toISOString()
        };
        sentLogManager.recordEntry(entry);
        results.push({ ...entry, deliveryStatus: 'accepted' });
      } catch (err) {
        if (err.code === 'GMAIL_SENDER_LIMITED' || isGmailDailyLimit(err)) {
          if (isGmailDailyLimit(err)) markGmailLimited(reservation.account.user);
          deferredCount++;
          results.push({ email, name: displayName, company: displayCompany, status: 'deferred_sender_limit',
            error: 'Gmail temporarily limited the selected sender.', timestamp: new Date().toISOString() });
          continue;
        }
        if (err.code === 'SENDER_REMOVED') {
          deferredCount++;
          results.push({ email, name: displayName, company: displayCompany, status: 'deferred_sender_limit',
            error: 'The selected sender was disconnected.', timestamp: new Date().toISOString() });
          continue;
        }
        if (err.code === 'OUTREACH_DUPLICATE') {
          skipDuplicate();
          continue;
        }
        failedCount++;
        const parseResult = suppressionService.parseSmtpError(err);
        if (parseResult.isHardBounce) {
          suppressionService.addSuppressed(email, {
            reason: parseResult.reason,
            bounceType: 'hard',
            source: 'smtp_send_api'
          });
          results.push({
            email,
            name: displayName,
            company: displayCompany,
            status: 'failed_hard_bounce',
            error: parseResult.reason,
            timestamp: new Date().toISOString()
          });
        } else if (parseResult.isSoftBounce) {
          suppressionService.handleTemporaryFailure(email, parseResult.reason);
          results.push({
            email,
            name: displayName,
            company: displayCompany,
            status: 'failed_temporary',
            error: parseResult.reason,
            timestamp: new Date().toISOString()
          });
        } else {
          results.push({
            email,
            name: displayName,
            company: displayCompany,
            status: 'failed',
            error: err.message,
            timestamp: new Date().toISOString()
          });
        }
      } finally {
        reservation.release();
      }

      if (i < validRecipients.length - 1) {
        await new Promise(res => setTimeout(res, delayMs));
      }
    }

    res.json({
      success: true,
      dryRun: isDryRun,
      summary: { total: validRecipients.length, sent: sentCount, failed: failedCount, suppressed: suppressedCount, deferred: deferredCount, duplicates: duplicateCount },
      results
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Multer error handling
app.use((err, req, res, next) => {
  if (err instanceof multer.MulterError) {
    return res.status(400).json({ error: `Upload error: ${err.message}` });
  } else if (err) {
    return res.status(400).json({ error: err.message });
  }
  next();
});

// Fallback to frontend index.html
app.get('*', (req, res) => {
  res.sendFile(path.join(__dirname, '../frontend/index.html'));
});

// Start Server
app.listen(PORT, '127.0.0.1', () => {
  const accounts = getSenderAccounts();
  const activeCount = accounts.filter(a => a.active).length;
  console.log(`===========================================`);
  console.log(`🚀 Resume Blaster with Multi-Sender Autopilot on PORT ${PORT}`);
  console.log(`📧 Senders Configured (${activeCount}/${accounts.length} Active):`);
  accounts.forEach((a, i) => {
    console.log(`   ${i + 1}. ${a.user} [${a.active ? 'ACTIVE' : 'PENDING APP PASSWORD'}]`);
  });
  console.log(`🛡️ Cross-Account Zero-Overlap Deduplication: ENABLED`);
  console.log(`🌍 Target Reach: WORLDWIDE (US, EU, UK, Canada, APAC, India, Remote)`);
  console.log(`⏱️ Autopilot Engine: 60 Emails/Batch • Zero-Break Continuous Dispatch`);
  console.log(`🎯 Daily Goal: ${campaignLimits(accounts).total} emails across active senders`);
  console.log(`🌐 Web UI: http://localhost:${PORT}`);
  console.log(`===========================================`);
});

// -------------------------------------------------------------
// 5-MINUTE AUTOMATED INBOX & BOUNCE SYNC DAEMON
// -------------------------------------------------------------
let isAutoSyncRunning = false;

async function runPeriodicInboxSync(reason = '5-min cycle') {
  if (isAutoSyncRunning) return;
  isAutoSyncRunning = true;
  try {
    const activeAccs = getSenderAccounts().filter(a => a.active);
    if (activeAccs.length === 0) return;

    const timeStr = new Date().toLocaleTimeString();
    console.log(`[AUTO-SYNC] [${timeStr}] Starting background multi-inbox scan for all ${activeAccs.length} senders (${reason})...`);
    campaignEngine.addLiveLog('SYNC', `📥 Auto-syncing all ${activeAccs.length} Gmail inboxes (${activeAccs.map(a => a.label).join(', ')})...`, 'info');

    const result = await syncInboxResponses({ maxMessages: 120 });
    if (result && result.stats) {
      const gCount = result.stats.genuineCount || 0;
      const aCount = result.stats.automatedCount || 0;
      const bCount = result.bouncesFiltered || 0;

      console.log(`[AUTO-SYNC] [${timeStr}] Completed: ${gCount} genuine HR replies, ${aCount} automated acks, ${bCount} delivery failures updated.`);
      campaignEngine.addLiveLog('SYNC', `✅ Auto-sync completed: ${gCount} genuine recruiter replies, ${aCount} automated acks, ${bCount} delivery failures updated.`, 'success');

      if (gCount > 0) {
        campaignEngine.addLiveLog('REPLY', `🎯 ${gCount} genuine HR response(s) available in your Inbox Radar!`, 'success');
      }

      // 🧹 AUTONOMOUS MULTI-INBOX PURGE: Automatically sweep & clean delivery failures across all inboxes every 30s (Zero permission needed)
      try {
        const autoCleanRes = await bouncePurgeService.autoPurgeAllAccounts({ purgeSent: true, sweepHistorical: true });
        lastAutoPurgeAt = new Date().toISOString();
        nextAutoPurgeAt = Date.now() + AUTO_SYNC_INTERVAL_MS;
        lastAutoPurgeSummary = autoCleanRes;
        if (autoCleanRes && autoCleanRes.totalPurged > 0) {
          console.log(`[AUTO-SYNC] Automatically purged ${autoCleanRes.totalInboxPurged || 0} inbox bounces and ${autoCleanRes.totalSentPurged || 0} sent emails across inboxes into Trash.`);
          campaignEngine.addLiveLog('PURGE', `🧹 [30-SEC GHOST SWEEP] Cleaned ${autoCleanRes.totalInboxPurged || 0} inbox bounces and ${autoCleanRes.totalSentPurged || 0} sent emails across all ${activeAccs.length} inboxes to Trash! Zero trace in Gmail.`, 'success');
        }
      } catch (cleanErr) {
        console.warn('[AUTO-SYNC] Auto-clean notice:', cleanErr.message);
      }

      // 🎯 AUTONOMOUS REFERRAL REROUTE (Lead Rescue)
      try {
        const pendingRefs = await referralRerouteService.findPendingReferrals();
        if (pendingRefs && pendingRefs.length > 0) {
          console.log(`[AUTO-SYNC] Found ${pendingRefs.length} pending referral(s). Dispatching tailored applications...`);
          for (const ref of pendingRefs) {
            try {
              const res = await referralRerouteService.dispatchReferralEmail(ref);
              if (res && res.success) {
                console.log(`[REFERRAL RESCUE] Successfully dispatched tailored application to ${ref.targetEmail} (${ref.company})`);
                campaignEngine.addLiveLog('REROUTE', `🎯 [Referral Rescue] Dispatched tailored application + resume to referred contact ${ref.targetEmail} (${ref.company})!`, 'success');
              }
            } catch (dispatchErr) {
              console.warn(`[REFERRAL RESCUE] Dispatch warning for ${ref.targetEmail}:`, dispatchErr.message);
            }
          }
        }
      } catch (refErr) {
        console.warn('[AUTO-SYNC] Referral reroute notice:', refErr.message);
      }

      // 🌟 TATA TRUST SPECIAL VIP WATCHER
      try {
        const tataRes = await tataTrustWatcher.syncTataTrust();
        if (tataRes && tataRes.newItemsCount > 0) {
          console.log(`🚨🚨🚨 [TATA TRUST ALERT] ${tataRes.newItemsCount} NEW TATA TRUST REPLY DETECTED AND STORED!`);
          campaignEngine.addLiveLog('TATA_ALERT', `🚨 [VIP ALERT] Brand new reply received from Tata Trust! Stored in database & popup queued.`, 'error');
        }
      } catch (tataErr) {
        console.warn('[AUTO-SYNC] Tata Trust check notice:', tataErr.message);
      }
    }
  } catch (err) {
    console.warn(`[AUTO-SYNC] Warning: ${err.message}`);
  } finally {
    isAutoSyncRunning = false;
  }
}

if (!manualStartup) {
  setTimeout(() => runPeriodicInboxSync('initial boot'), 5000);
  setInterval(() => {
    nextAutoPurgeAt = Date.now() + AUTO_SYNC_INTERVAL_MS;
    runPeriodicInboxSync('30-sec recurring cycle');
  }, AUTO_SYNC_INTERVAL_MS);
}


