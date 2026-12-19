const fs = require('fs');
const path = require('path');
const { sanitizeApexDomain } = require('./leadDeduplicator');
const { normalizeMessageId } = require('./deliveryNotices');
const { acceptanceKey, deliveryHistory } = require('./deliveryHistory');
const { indiaDay } = require('./workspacePlanning');

const DATA_DIR = path.join(__dirname, '../data');
const SUCCESS_DIR = path.join(DATA_DIR, 'success');
const FAILED_DIR = path.join(DATA_DIR, 'failed');
const SENT_LOG_FILE = path.join(DATA_DIR, 'sent_log.json');
const LOGS_DIR = path.join(DATA_DIR, 'sent_logs');

// 40k lines limit safety: 1 formatted entry in JSON is ~11 lines. 3,500 entries = ~38,500 lines.
const MAX_ENTRIES_PER_FILE = 3500;
const MAX_LINES_PER_FILE = 39000;

class SentLogManager {
  constructor() {
    this.activeHistory = []; // Historical baseline (read-only)
    this.successList = [];   // All successful sends
    this.failedList = [];    // All skipped/failed/bounced leads

    this.activeSuccessIndex = 1;
    this.activeSuccessEntries = [];
    this.successDirty = false;

    this.activeFailedIndex = 1;
    this.activeFailedEntries = [];
    this.failedDirty = false;

    this.contactedEmails = new Set();
    this.contactedDomains = new Set();
    this.contactedCompanies = new Set();

    this.lifetimeSentCount = 0;
    this.lifetimeFilteredCount = 0;

    // High-performance O(1) daily counters (eliminates O(N) scans over 13,000 items in hot loop)
    this.todayCounts = {
      total: 0,
      india: 0,
      foreign: 0,
      byAccount: new Map() // accountEmail (lowercase) -> count
    };

    this.saveTimer = null;
    this.deliveryRevision = 0;
    this.deliverySnapshot = null;
    this.recordedNotices = new Set();

    this.init();
  }

  init() {
    try {
      if (!fs.existsSync(SUCCESS_DIR)) fs.mkdirSync(SUCCESS_DIR, { recursive: true });
      if (!fs.existsSync(FAILED_DIR)) fs.mkdirSync(FAILED_DIR, { recursive: true });
      if (!fs.existsSync(LOGS_DIR)) fs.mkdirSync(LOGS_DIR, { recursive: true });

      // 1. Ingest historical archives (read-only for dedup & metrics)
      if (fs.existsSync(LOGS_DIR)) {
        const archiveFiles = fs.readdirSync(LOGS_DIR).filter(f => f.startsWith('sent_log_archive_') && f.endsWith('.json'));
        for (const file of archiveFiles) {
          try {
            const raw = fs.readFileSync(path.join(LOGS_DIR, file), 'utf8');
            const list = JSON.parse(raw || '[]');
            this.ingestList(list, false);
          } catch (err) {
            console.warn(`[SENT-LOG] Failed loading archive ${file}:`, err.message);
          }
        }
      }

      // 2. Ingest historical sent_log.json (read-only baseline)
      if (fs.existsSync(SENT_LOG_FILE)) {
        try {
          const raw = fs.readFileSync(SENT_LOG_FILE, 'utf8');
          const list = JSON.parse(raw || '[]');
          this.activeHistory = list;
          this.ingestList(list, true);
        } catch (err) {
          console.error('[SENT-LOG] Failed loading historical sent_log.json:', err.message);
          this.activeHistory = [];
        }
      }

      // 3. Ingest all files from success folder (success/sent_*.json)
      const successFiles = fs.readdirSync(SUCCESS_DIR)
        .filter(f => f.startsWith('sent_') && f.endsWith('.json'))
        .sort((a, b) => {
          const numA = parseInt(a.replace('sent_', '').replace('.json', ''), 10) || 0;
          const numB = parseInt(b.replace('sent_', '').replace('.json', ''), 10) || 0;
          return numA - numB;
        });

      if (successFiles.length === 0) {
        this.activeSuccessIndex = 1;
        this.activeSuccessEntries = [];
        fs.writeFileSync(path.join(SUCCESS_DIR, 'sent_1.json'), JSON.stringify([], null, 2), 'utf8');
      } else {
        const lastFile = successFiles[successFiles.length - 1];
        this.activeSuccessIndex = parseInt(lastFile.replace('sent_', '').replace('.json', ''), 10) || 1;

        for (const f of successFiles) {
          try {
            const raw = fs.readFileSync(path.join(SUCCESS_DIR, f), 'utf8');
            const list = JSON.parse(raw || '[]');
            this.successList.push(...list);
            this.ingestList(list, true);
            if (f === lastFile) {
              this.activeSuccessEntries = list;
              // Check if active file already reached 40k lines or MAX_ENTRIES threshold
              const lines = raw.split('\n').length;
              if (this.activeSuccessEntries.length >= MAX_ENTRIES_PER_FILE || lines >= MAX_LINES_PER_FILE) {
                this.activeSuccessIndex++;
                this.activeSuccessEntries = [];
                fs.writeFileSync(path.join(SUCCESS_DIR, `sent_${this.activeSuccessIndex}.json`), JSON.stringify([], null, 2), 'utf8');
              }
            }
          } catch (e) {
            console.error(`[SENT-LOG] Error reading success file ${f}:`, e.message);
          }
        }
      }

      // 4. Ingest all files from failed folder (failed/failed_*.json)
      const failedFiles = fs.readdirSync(FAILED_DIR)
        .filter(f => f.startsWith('failed_') && f.endsWith('.json'))
        .sort((a, b) => {
          const numA = parseInt(a.replace('failed_', '').replace('.json', ''), 10) || 0;
          const numB = parseInt(b.replace('failed_', '').replace('.json', ''), 10) || 0;
          return numA - numB;
        });

      if (failedFiles.length === 0) {
        this.activeFailedIndex = 1;
        this.activeFailedEntries = [];
        fs.writeFileSync(path.join(FAILED_DIR, 'failed_1.json'), JSON.stringify([], null, 2), 'utf8');
      } else {
        const lastFailFile = failedFiles[failedFiles.length - 1];
        this.activeFailedIndex = parseInt(lastFailFile.replace('failed_', '').replace('.json', ''), 10) || 1;

        for (const f of failedFiles) {
          try {
            const raw = fs.readFileSync(path.join(FAILED_DIR, f), 'utf8');
            const list = JSON.parse(raw || '[]');
            this.failedList.push(...list);
            for (const entry of list) if (entry.noticeKey) this.recordedNotices.add(entry.noticeKey);
            this.ingestList(list, false);
            if (f === lastFailFile) {
              this.activeFailedEntries = list;
              const lines = raw.split('\n').length;
              if (this.activeFailedEntries.length >= MAX_ENTRIES_PER_FILE || lines >= MAX_LINES_PER_FILE) {
                this.activeFailedIndex++;
                this.activeFailedEntries = [];
                fs.writeFileSync(path.join(FAILED_DIR, `failed_${this.activeFailedIndex}.json`), JSON.stringify([], null, 2), 'utf8');
              }
            }
          } catch (e) {
            console.error(`[SENT-LOG] Error reading failed file ${f}:`, e.message);
          }
        }
      }

      // 5. Compute initial today counts for O(1) lookup
      this.recomputeTodayCounts();

      console.log(`[SENT-LOG] Manager initialized. Lifetime Sent: ${this.lifetimeSentCount}, Success Folder: ${this.successList.length} (Active: sent_${this.activeSuccessIndex}.json), Failed Folder: ${this.failedList.length} (Active: failed_${this.activeFailedIndex}.json), Contacted Domains: ${this.contactedDomains.size}, Today Sent: ${this.todayCounts.total} (🇮🇳 ${this.todayCounts.india} India, 🌍 ${this.todayCounts.foreign} Foreign)`);
    } catch (e) {
      console.error('[SENT-LOG] Initialization error:', e.message);
    }
  }

  recomputeTodayCounts() {
    this.countDay = indiaDay(Date.now());
    this.todayCounts = {
      total: 0,
      india: 0,
      foreign: 0,
      byAccount: new Map()
    };

    const startMs = Date.parse(this.countDay + 'T00:00:00+05:30');

    // Only scan successList (new dispatches), not ancient historical archives
    for (const h of this.successList) {
      if (h.status !== 'sent' || !h.timestamp) continue;
      const t = new Date(h.timestamp).getTime();
      if (t >= startMs) {
        this.todayCounts.total++;
        if (h.region === 'india') {
          this.todayCounts.india++;
        } else {
          this.todayCounts.foreign++;
        }
        const acc = (h.senderAccount || '').toLowerCase().trim();
        if (acc) {
          const cur = this.todayCounts.byAccount.get(acc) || 0;
          this.todayCounts.byAccount.set(acc, cur + 1);
        }
      }
    }
  }

  ingestList(list, isSuccess = false) {
    if (!Array.isArray(list)) return;
    for (const item of list) {
      if (!item) continue;
      const em = (item.email || '').toLowerCase().trim();
      if (em && item.status !== 'dry_run_sent' && item.status !== 'skipped_duplicate') {
        this.contactedEmails.add(em);
      }

      if (item.status === 'sent') {
        this.lifetimeSentCount++;
        const parts = em.split('@');
        if (parts[1]) {
          const d = parts[1].toLowerCase().trim();
          if (!['gmail.com', 'yahoo.com', 'outlook.com', 'hotmail.com'].includes(d)) {
            this.contactedDomains.add(d);
            const apex = sanitizeApexDomain(d);
            if (apex) this.contactedDomains.add(apex);
          }
        }

        const comp = (item.company || '').toLowerCase().trim();
        if (comp && comp !== 'your team' && comp !== 'your company' && comp.length > 2) {
          this.contactedCompanies.add(comp);
        }
      } else {
        this.lifetimeFilteredCount++;
      }
    }
  }

  getSentEmailsSet() {
    return this.contactedEmails;
  }

  getContactedCompaniesAndDomains() {
    return {
      companies: this.contactedCompanies,
      domains: this.contactedDomains
    };
  }

  // Fast O(1) lookup
  getTodaySentCountsByRegion(accountUser = null) {
    if (this.countDay !== indiaDay(Date.now())) this.recomputeTodayCounts();
    if (accountUser) {
      const acc = accountUser.toLowerCase().trim();
      let accIndia = 0;
      let accForeign = 0;
      let accTotal = 0;
      const startMs = Date.parse(this.countDay + 'T00:00:00+05:30');

      for (const h of this.successList) {
        if (h.status !== 'sent' || !h.timestamp) continue;
        if ((h.senderAccount || '').toLowerCase().trim() !== acc) continue;
        if (new Date(h.timestamp).getTime() >= startMs) {
          accTotal++;
          if (h.region === 'india') accIndia++;
          else accForeign++;
        }
      }
      return { india: accIndia, foreign: accForeign, total: accTotal };
    }

    return {
      india: this.todayCounts.india,
      foreign: this.todayCounts.foreign,
      total: this.todayCounts.total
    };
  }

  getTodaySentCount(accountUser = null) {
    if (this.countDay !== indiaDay(Date.now())) this.recomputeTodayCounts();
    if (!accountUser) return this.todayCounts.total;
    return this.todayCounts.byAccount.get(accountUser.toLowerCase().trim()) || 0;
  }

  get24hSentCount(accountUser = null) {
    const cutoff = Date.now() - 24 * 60 * 60 * 1000;
    let count = 0;
    // Fast scan over recent successList first
    for (const h of this.successList) {
      if (h.status !== 'sent' || !h.timestamp) continue;
      if (accountUser && (h.senderAccount || '').toLowerCase().trim() !== accountUser.toLowerCase().trim()) continue;
      if (new Date(h.timestamp).getTime() >= cutoff) count++;
    }
    // Only check activeHistory if successList doesn't span full 24h
    if (this.successList.length === 0 || new Date(this.successList[0]?.timestamp || 0).getTime() > cutoff) {
      for (let i = this.activeHistory.length - 1; i >= 0; i--) {
        const h = this.activeHistory[i];
        if (h.status !== 'sent' || !h.timestamp) continue;
        const t = new Date(h.timestamp).getTime();
        if (t < cutoff) break; // Chronological cutoff reached
        if (accountUser && (h.senderAccount || '').toLowerCase().trim() !== accountUser.toLowerCase().trim()) continue;
        count++;
      }
    }
    return count;
  }

  getLifetimeStats() {
    return {
      lifetimeSent: this.lifetimeSentCount,
      lifetimeFiltered: this.lifetimeFilteredCount
    };
  }

  getActiveHistory() {
    return [...this.activeHistory, ...this.successList];
  }

  getAllLogs() {
    return [...this.activeHistory, ...this.successList, ...this.failedList];
  }

  getDeliverySnapshot() {
    if (!this.deliverySnapshot) this.deliverySnapshot = deliveryHistory(this.getAllLogs());
    return this.deliverySnapshot;
  }

  getDeliveryHistory() {
    return this.getDeliverySnapshot().history;
  }

  getDeliveryResult(entry) {
    if (entry.status !== 'sent') return entry;
    return this.getDeliverySnapshot().attempts.get(acceptanceKey(entry)) || { ...entry, deliveryStatus: 'accepted' };
  }

  updateBounce(email, reason = 'Delivery failed', details = {}) {
    if (typeof email !== 'string' || !email.trim()) return false;
    const clean = email.toLowerCase().trim();
    const senderAccount = String(details.senderAccount || '').toLowerCase().trim();
    const originalMessageId = normalizeMessageId(details.originalMessageId);
    const parsedDate = Date.parse(details.date);
    const noticeDate = Number.isFinite(parsedDate) ? new Date(parsedDate).toISOString() : '';
    const identity = normalizeMessageId(details.noticeId) || originalMessageId || noticeDate ||
      this.getActiveHistory().findLast(entry => entry.status === 'sent' && entry.email?.toLowerCase().trim() === clean)?.timestamp ||
      'manual';
    const noticeKey = `${clean}:${senderAccount}:${identity}`;
    if (this.recordedNotices.has(noticeKey)) return false;
    const timestamp = noticeDate || new Date().toISOString();
    this.recordedNotices.add(noticeKey);
    this.recordEntry({
      email: clean, senderAccount, originalMessageId, noticeKey, status: 'bounced',
      bounced: true, error: reason, timestamp, bouncedAt: timestamp,
      recipientInvalid: details.recipientInvalid
    });
    return true;
  }

  recordEntry(entry) {
    if (!entry) return;
    const cleanEmail = (entry.email || '').toLowerCase().trim();
    if (!cleanEmail) return;

    this.contactedEmails.add(cleanEmail);
    this.deliveryRevision++;
    this.deliverySnapshot = null;

    if (entry.status === 'sent') {
      const parts = cleanEmail.split('@');
      if (parts[1]) {
        const d = parts[1].toLowerCase().trim();
        if (!['gmail.com', 'yahoo.com', 'outlook.com', 'hotmail.com'].includes(d)) {
          this.contactedDomains.add(d);
          const apex = sanitizeApexDomain(d);
          if (apex) this.contactedDomains.add(apex);
        }
      }

      const comp = (entry.company || '').toLowerCase().trim();
      if (comp && comp !== 'your team' && comp !== 'your company' && comp.length > 2) {
        this.contactedCompanies.add(comp);
      }

      this.lifetimeSentCount++;

      if (this.countDay !== indiaDay(Date.now())) this.recomputeTodayCounts();
      const sentAt = Date.parse(entry.timestamp);
      if (Number.isFinite(sentAt) && indiaDay(sentAt) === this.countDay) {
        this.todayCounts.total++;
        if (entry.region === 'india') this.todayCounts.india++;
        else this.todayCounts.foreign++;
        const acc = (entry.senderAccount || '').toLowerCase().trim();
        if (acc) this.todayCounts.byAccount.set(acc, (this.todayCounts.byAccount.get(acc) || 0) + 1);
      }

      // Check if active file reached 40,000 lines or 3,500 entries limit
      if (this.activeSuccessEntries.length >= MAX_ENTRIES_PER_FILE && this.flushSuccessSync()) {
        this.activeSuccessIndex++;
        this.activeSuccessEntries = [];
      }

      this.activeSuccessEntries.push(entry);
      this.successList.push(entry);
      this.successDirty = true;
    } else {
      // Failed / skipped / bounced
      this.lifetimeFilteredCount++;

      if (this.activeFailedEntries.length >= MAX_ENTRIES_PER_FILE) {
        this.flushFailedSync();
        this.activeFailedIndex++;
        this.activeFailedEntries = [];
      }

      this.activeFailedEntries.push(entry);
      this.failedList.push(entry);
      this.failedDirty = true;
    }

    this.scheduleDiskWrite();
  }

  scheduleDiskWrite() {
    if (this.saveTimer) return;
    this.saveTimer = setTimeout(() => {
      this.saveTimer = null;
      this.flushPendingWrites();
    }, 400);
  }

  flushPendingWrites() {
    if (this.successDirty) {
      this.flushSuccessSync();
    }
    if (this.failedDirty) {
      this.flushFailedSync();
    }
  }

  flushSuccessSync() {
    if (!this.successDirty) return true;
    try {
      const targetPath = path.join(SUCCESS_DIR, `sent_${this.activeSuccessIndex}.json`);
      const temporaryPath = targetPath + '.tmp';
      fs.writeFileSync(temporaryPath, JSON.stringify(this.activeSuccessEntries, null, 2), 'utf8');
      fs.renameSync(temporaryPath, targetPath);
      this.successDirty = false;
      return true;
    } catch (err) {
      console.error(`[SENT-LOG] Flush success file sent_${this.activeSuccessIndex}.json failed:`, err.message);
      return false;
    }
  }

  flushFailedSync() {
    try {
      const targetPath = path.join(FAILED_DIR, `failed_${this.activeFailedIndex}.json`);
      const temporaryPath = targetPath + '.tmp';
      fs.writeFileSync(temporaryPath, JSON.stringify(this.activeFailedEntries, null, 2), 'utf8');
      fs.renameSync(temporaryPath, targetPath);
      this.failedDirty = false;
      return true;
    } catch (err) {
      console.error(`[SENT-LOG] Flush failed file failed_${this.activeFailedIndex}.json failed:`, err.message);
      return false;
    }
  }

  flushSync() {
    if (this.saveTimer) {
      clearTimeout(this.saveTimer);
      this.saveTimer = null;
    }
    this.flushSuccessSync();
    this.flushFailedSync();
  }
}

const sentLogManager = new SentLogManager();
sentLogManager.MAX_ENTRIES_PER_FILE = MAX_ENTRIES_PER_FILE;
sentLogManager.MAX_LINES_PER_FILE = MAX_LINES_PER_FILE;
module.exports = sentLogManager;
