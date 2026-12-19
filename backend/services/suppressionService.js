const fs = require('fs');
const path = require('path');

const DATA_DIR = path.join(__dirname, '../data');
const SUPPRESSION_FILE = path.join(DATA_DIR, 'suppression_list.json');
const AUDIT_LOG_FILE = path.join(DATA_DIR, 'email_audit_log.json');

// Ensure data directory exists
if (!fs.existsSync(DATA_DIR)) {
  try { fs.mkdirSync(DATA_DIR, { recursive: true }); } catch (e) {}
}

class SuppressionService {
  constructor() {
    this.suppressionMap = new Map(); // normalized email -> details
    this.auditLogs = [];
    this.deferredQueue = new Map(); // email -> { email, retryCount, nextRetryAt, error }
    this.maxRetries = 3;

    this.suppressionDirty = false;
    this.auditDirty = false;
    this.saveTimer = null;

    this.loadSuppressionList();
    this.loadAuditLogs();
  }

  loadSuppressionList() {
    try {
      if (fs.existsSync(SUPPRESSION_FILE)) {
        const raw = fs.readFileSync(SUPPRESSION_FILE, 'utf8');
        const list = JSON.parse(raw || '[]');
        this.suppressionMap.clear();
        list.forEach(item => {
          if (item && item.email) {
            this.suppressionMap.set(item.email.toLowerCase().trim(), item);
          }
        });
      } else {
        this.saveSuppressionListSync();
      }
    } catch (err) {
      console.warn('[SUPPRESSION] Error loading suppression list:', err.message);
    }
  }

  loadAuditLogs() {
    try {
      if (fs.existsSync(AUDIT_LOG_FILE)) {
        const raw = fs.readFileSync(AUDIT_LOG_FILE, 'utf8');
        this.auditLogs = JSON.parse(raw || '[]');
      } else {
        this.saveAuditLogsSync();
      }
    } catch (err) {
      console.warn('[AUDIT] Error loading audit logs:', err.message);
      this.auditLogs = [];
    }
  }

  // Debounced non-blocking async disk writer
  scheduleDiskWrite() {
    if (this.saveTimer) return;
    this.saveTimer = setTimeout(() => {
      this.saveTimer = null;
      this.flushPendingWrites();
    }, 800);
  }

  flushPendingWrites() {
    if (this.suppressionDirty) {
      this.suppressionDirty = false;
      const arr = Array.from(this.suppressionMap.values());
      fs.writeFile(SUPPRESSION_FILE, JSON.stringify(arr, null, 2), 'utf8', (err) => {
        if (err) console.warn('[SUPPRESSION] Async save warning:', err.message);
      });
    }

    if (this.auditDirty) {
      this.auditDirty = false;
      if (this.auditLogs.length > 5000) {
        this.auditLogs = this.auditLogs.slice(-5000);
      }
      fs.writeFile(AUDIT_LOG_FILE, JSON.stringify(this.auditLogs, null, 2), 'utf8', (err) => {
        if (err) console.warn('[AUDIT] Async save warning:', err.message);
      });
    }
  }

  saveSuppressionList() {
    this.suppressionDirty = true;
    this.scheduleDiskWrite();
  }

  saveSuppressionListSync() {
    try {
      const arr = Array.from(this.suppressionMap.values());
      fs.writeFileSync(SUPPRESSION_FILE, JSON.stringify(arr, null, 2), 'utf8');
      this.suppressionDirty = false;
    } catch (err) {
      console.warn('[SUPPRESSION] Error saving suppression list sync:', err.message);
    }
  }

  saveAuditLogs() {
    this.auditDirty = true;
    this.scheduleDiskWrite();
  }

  saveAuditLogsSync() {
    try {
      if (this.auditLogs.length > 5000) {
        this.auditLogs = this.auditLogs.slice(-5000);
      }
      fs.writeFileSync(AUDIT_LOG_FILE, JSON.stringify(this.auditLogs, null, 2), 'utf8');
      this.auditDirty = false;
    } catch (err) {
      console.warn('[AUDIT] Error saving audit logs sync:', err.message);
    }
  }

  flushSync() {
    if (this.saveTimer) {
      clearTimeout(this.saveTimer);
      this.saveTimer = null;
    }
    if (this.suppressionDirty) this.saveSuppressionListSync();
    if (this.auditDirty) this.saveAuditLogsSync();
  }

  isSuppressed(email) {
    if (!email) return false;
    const norm = email.toLowerCase().trim();
    return this.suppressionMap.has(norm);
  }

  getSuppressionRecord(email) {
    if (!email) return null;
    return this.suppressionMap.get(email.toLowerCase().trim()) || null;
  }

  addSuppressed(email, { reason = 'Hard bounce', bounceType = 'hard', source = 'system' } = {}) {
    if (!email) return null;
    const norm = email.toLowerCase().trim();
    const record = {
      email: norm,
      reason,
      bounce_type: bounceType,
      source,
      suppressed_at: new Date().toISOString()
    };
    this.suppressionMap.set(norm, record);
    this.saveSuppressionList();
    this.logAudit({
      email: norm,
      validation_status: 'suppressed',
      validation_reason: reason,
      bounce_type: bounceType,
      suppression_status: true,
      details: { source }
    });
    return record;
  }

  removeSuppressed(email) {
    if (!email) return false;
    const norm = email.toLowerCase().trim();
    const deleted = this.suppressionMap.delete(norm);
    if (deleted) {
      this.saveSuppressionList();
      this.logAudit({
        email: norm,
        validation_status: 'unsuppressed',
        validation_reason: 'Manual removal from suppression list',
        suppression_status: false
      });
    }
    return deleted;
  }

  handleTemporaryFailure(email, errorReason = 'Temporary connection error') {
    if (!email) return { queued: false, reason: 'Invalid email' };
    const norm = email.toLowerCase().trim();
    if (this.isSuppressed(norm)) {
      return { queued: false, reason: 'Already permanently suppressed' };
    }

    const current = this.deferredQueue.get(norm) || {
      email: norm,
      retryCount: 0,
      nextRetryAt: null,
      error: errorReason
    };

    current.retryCount++;
    current.error = errorReason;

    if (current.retryCount >= this.maxRetries) {
      this.deferredQueue.delete(norm);
      this.addSuppressed(norm, {
        reason: `Exceeded max retry attempts (${this.maxRetries}). Last error: ${errorReason}`,
        bounceType: 'repeated_soft_fail',
        source: 'retry_exhaustion'
      });
      return {
        queued: false,
        suppressed: true,
        reason: `Exceeded ${this.maxRetries} retries - marked for suppression`
      };
    } else {
      const backoffHours = Math.pow(2, current.retryCount);
      current.nextRetryAt = new Date(Date.now() + backoffHours * 3600000).toISOString();
      this.deferredQueue.set(norm, current);
      this.logAudit({
        email: norm,
        validation_status: 'deferred',
        validation_reason: `Soft failure: ${errorReason}. Scheduled retry #${current.retryCount} after ${backoffHours}h`,
        suppression_status: false,
        details: { retryCount: current.retryCount, nextRetryAt: current.nextRetryAt }
      });
      return {
        queued: true,
        retryCount: current.retryCount,
        nextRetryAt: current.nextRetryAt
      };
    }
  }

  isDeferred(email) {
    if (!email) return false;
    const norm = email.toLowerCase().trim();
    const item = this.deferredQueue.get(norm);
    if (!item) return false;
    if (new Date(item.nextRetryAt).getTime() > Date.now()) {
      return true;
    }
    return false;
  }

  logAudit({
    email,
    validation_status,
    validation_reason = '',
    bounce_type = null,
    suppression_status = false,
    details = {}
  }) {
    if (!email) return;
    const entry = {
      email: email.toLowerCase().trim(),
      validation_status,
      validation_reason,
      checked_at: new Date().toISOString(),
      bounce_type,
      suppression_status,
      details
    };
    this.auditLogs.push(entry);
    this.saveAuditLogs();
  }

  getSuppressedList() {
    return Array.from(this.suppressionMap.values());
  }

  parseSmtpError(error) {
    const reason = error?.response || error?.message || 'Unknown SMTP error';
    const code = Number(error?.responseCode || reason.match(/^([45]\d{2})(?:[ -]|$)/)?.[1]);
    const isSoftBounce = (code >= 400 && code < 500) ||
      (!code && /\b(?:greylist\w*|timeout|etimedout|econnreset)\b/i.test(reason));
    const isHardBounce = !isSoftBounce &&
      (/\b5\.1\.(?:0|1|2|3)\b/.test(reason) ||
        /mailbox (?:not found|does not exist)|user unknown|no such (?:user|recipient|mailbox)|invalid recipient/i.test(reason));
    return {
      isHardBounce,
      isSoftBounce,
      retryable: isSoftBounce,
      bounceType: isHardBounce ? 'hard' : isSoftBounce ? 'soft' : null,
      reason
    };
  }

  getDashboardStats() {
    const stats = {
      valid: 0,
      invalid: 0,
      suppressed: this.suppressionMap.size,
      pendingVerification: 0,
      temporaryFailures: 0
    };
    const latest = new Map(this.auditLogs.map(entry => [entry.email, entry]));
    for (const entry of latest.values()) {
      const status = entry.validation_status;
      if (status === 'valid' || status === 'invalid') stats[status]++;
      if (status === 'inconclusive' || status === 'pending_verification') stats.pendingVerification++;
      if (status === 'deferred' || entry.bounce_type === 'soft') stats.temporaryFailures++;
    }
    return stats;
  }

  getAuditLogs(limit = 100) {
    return this.auditLogs.slice(-limit).reverse();
  }

  getDeferredQueue() {
    return Array.from(this.deferredQueue.values());
  }

  getMetrics() {
    return {
      totalSuppressed: this.suppressionMap.size,
      totalAudited: this.auditLogs.length,
      totalDeferred: this.deferredQueue.size
    };
  }
}

const suppressionService = new SuppressionService();
module.exports = suppressionService;
