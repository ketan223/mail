const { getAccounts: configuredSenders, reserveSender, requireAvailableSender, markGmailLimited, isGmailDailyLimit } = require('./senderAccounts');
const outreach = require('./outreachDeduplication');
/**
 * Autonomous Referral & Reroute Engine (Lead Rescue Service)
 * Automatically scans inbox responses for:
 * 1. "Inbox not checked regularly / mailbox deleted / no longer with company"
 * 2. "Out of office / on leave ... contact xyz@company.com"
 * 3. "Please forward resume to hr@company.com / careers@company.com"
 * 
 * Rules:
 * - Scans full email body (including private gmail / direct inbox provided)
 * - Excludes customer sales/product buy/billing/support emails
 * - Extracts valid hiring/business/private direct mailboxes
 * - Pre-flight DNS MX verification
 * - Dispatches tailored pitch + appropriate resume (Foreign vs Indian)
 */

const fs = require('fs');
const path = require('path');
const dns = require('dns').promises;
require('dns').setServers(['8.8.8.8', '1.1.1.1', '8.8.4.4']);
const nodemailer = require('nodemailer');

const DATA_DIR = path.join(__dirname, '../data');
const INBOX_FILE = path.join(DATA_DIR, 'inbox_responses.json');
const REROUTE_LOG_FILE = path.join(DATA_DIR, 'referral_reroute_log.json');
const SENT_LOG_FILE = path.join(DATA_DIR, 'sent_log.json');
const FOREIGN_RESUME_PATH = path.join(DATA_DIR, 'Ketan_Resume_2026_Tech.pdf');
const DEFAULT_RESUME_PATH = path.join(DATA_DIR, 'Ketan_Resume_2026_Tech.pdf');

try {
  require('dotenv').config({ path: path.join(__dirname, '../.env') });
} catch (e) {}

function getSenderAccounts() {
  return configuredSenders().filter(account => account.active);
}

function getSentEmailsSet() {
  const sent = new Set();
  try {
    if (fs.existsSync(SENT_LOG_FILE)) {
      const data = JSON.parse(fs.readFileSync(SENT_LOG_FILE, 'utf8') || '[]');
      const list = Array.isArray(data) ? data : Object.values(data);
      for (const item of list) {
        if (item.email) sent.add(item.email.toLowerCase().trim());
      }
    }
  } catch (e) {}
  return sent;
}

function getProcessedReroutes() {
  try {
    if (fs.existsSync(REROUTE_LOG_FILE)) {
      return JSON.parse(fs.readFileSync(REROUTE_LOG_FILE, 'utf8') || '[]');
    }
  } catch (e) {}
  return [];
}

function saveRerouteLog(entry) {
  const history = getProcessedReroutes();
  history.push(entry);
  fs.writeFileSync(REROUTE_LOG_FILE, JSON.stringify(history, null, 2), 'utf8');
}

async function verifyMx(domain) {
  try {
    const mx = await dns.resolveMx(domain);
    return mx && mx.length > 0;
  } catch (e) {
    return false;
  }
}

// Ignore customer billing / product buying / sales / generic support enquiry emails
function isCommercialSalesEmail(text, email) {
  const lower = text.toLowerCase();
  const lowerEmail = email.toLowerCase();
  
  if (
    lowerEmail.startsWith('sales@') ||
    lowerEmail.startsWith('billing@') ||
    lowerEmail.startsWith('orders@') ||
    lowerEmail.startsWith('shop@') ||
    lowerEmail.startsWith('store@') ||
    lowerEmail.includes('support') ||
    lowerEmail.startsWith('help@') ||
    lowerEmail.startsWith('info@') ||
    lowerEmail.startsWith('contact@') ||
    lowerEmail.startsWith('privacy@') ||
    lowerEmail.startsWith('legal@') ||
    lowerEmail.startsWith('security@') ||
    lowerEmail.startsWith('abuse@') ||
    lowerEmail.startsWith('press@') ||
    lowerEmail.startsWith('media@') ||
    lowerEmail.includes('monitor@')
  ) {
    return true;
  }
  if (/to buy our product|product inquiry|purchase inquiries|sales team for quote|pricing inquiries|customer service|customer support/i.test(lower)) {
    return true;
  }
  return false;
}

// Core Intelligent Extractor: Reads full text, extracts hiring, business, and direct private mailboxes
function extractReferralAddresses(emailItem) {
  const text = ((emailItem.subject || '') + '\n' + (emailItem.bodyText || '') + '\n' + (emailItem.bodySnippet || ''));
  const lower = text.toLowerCase();

  const triggers = [
    'not checked regularly',
    'no longer with',
    'no longer active',
    'no longer be able to access',
    'mailbox will be deleted',
    'mailbox has been decommissioned',
    'out of office',
    'on leave',
    'away from my desk',
    'please contact',
    'please reach out',
    'please email',
    'send your cv',
    'send your resume',
    'send your application',
    'send cv',
    'send resume',
    'forward your resume',
    'forward your application',
    'forward your cv',
    'forward resume',
    'share your resume',
    'share your updated resume',
    'share resume',
    'share your cv',
    'share cv',
    'drop your resume',
    'drop your cv',
    'drop resume',
    'mail your resume',
    'email your resume',
    'connect with',
    'loop in',
    'write to',
    'reach me directly'
  ];

  const matchedTrigger = triggers.find(t => lower.includes(t));
  if (!matchedTrigger) return [];

  const rawEmails = text.match(/[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/g) || [];
  const senderAccounts = getSenderAccounts().map(a => a.user.toLowerCase());

  const validReferrals = [];
  for (const raw of rawEmails) {
    const clean = raw.toLowerCase().trim();
    if (senderAccounts.includes(clean)) continue;
    if (clean.includes('noreply') || clean.includes('no-reply') || clean.includes('postmaster') || clean.includes('mailer-daemon')) continue;
    if (clean.endsWith('google.com') || clean.endsWith('zendesk.com') || clean.endsWith('freshdesk.com') || clean.endsWith('proofpoint.com')) continue;
    if (clean === (emailItem.senderEmail || '').toLowerCase()) continue;

    // Filter out product sales / buy inquiries
    if (isCommercialSalesEmail(text, clean)) continue;

    validReferrals.push(clean);
  }

  return [...new Set(validReferrals)];
}

const FOREIGN_SUBJECT = 'Opportunity in AI Role - Ketan Tiwari - {{company}}';
const FOREIGN_MESSAGE = `Dear {{name}},

I hope you are doing well.

I am writing to express my strong interest in joining {{company}} in an AI or Software Engineering role, with the objective of driving immediate impact on your product engineering and scaling into a core full-time member of your team.

Having completed my B.Tech in Computer Science, I operate as an autonomous, full-lifecycle engineer who takes complex AI & backend architectures from design directly into production. I have hands-on experience building production-ready LLM/RAG pipelines, autonomous agentic workflows, scalable backend APIs, and high-performance web systems, with strong experience across both frontend and backend development.

I am fully set up to collaborate seamlessly across your required time zones, own end-to-end deliverables independently with zero handholding, and I am available to start immediately in a remote capacity. Additionally, I am very flexible and open to negotiating compensation to align with your team's budget.

Please find my updated technical resume attached. I would welcome 10–15 minutes for a brief introductory conversation.

Thank you for your time and consideration.

Best regards,
Ketan Tiwari
{{sender_email}}`;

const INDIAN_SUBJECT = 'Internship in AI Role - Ketan Tiwari - {{company}}';
const INDIAN_MESSAGE = `Dear {{name}},

I hope you are doing well.

I am writing to express my strong interest in an Internship in an AI Role at {{company}}, with the goal of converting into a full-time role.

I am a Full-Stack & Generative AI Engineer with hands-on experience building production-ready LLM/RAG pipelines, autonomous agentic workflows, scalable backend APIs, and modern web applications with React and Node.js. I am eager to contribute directly to impactful projects and learn from your talented engineering team.

Please find my updated resume attached for your review. I would welcome the opportunity for a brief conversation to discuss how I can add immediate value to your team.

Thank you for your time and consideration.

Best regards,
Ketan Tiwari
{{sender_email}}`;

let foreignDomainsSet = null;
function getForeignDomains() {
  if (!foreignDomainsSet) {
    try {
      const { FOREIGN_MASTER_COMPANIES } = require('../data/foreign_company_directory');
      foreignDomainsSet = new Set((FOREIGN_MASTER_COMPANIES || []).map(c => (c.domain || '').toLowerCase().trim()).filter(Boolean));
    } catch (e) {
      foreignDomainsSet = new Set();
    }
  }
  return foreignDomainsSet;
}

function isReferralForeign(referralEmail, company = '', originalSender = '', text = '') {
  const refDomain = (referralEmail.split('@')[1] || '').toLowerCase().trim();
  const origDomain = (originalSender.split('@')[1] || '').toLowerCase().trim();
  const compLower = (company || '').toLowerCase().trim();
  const combinedText = (text + ' ' + compLower).toLowerCase();

  // 1. Explicit Indian TLDs
  if (refDomain.endsWith('.in') || refDomain.endsWith('.co.in') || refDomain.endsWith('.org.in') || refDomain.endsWith('.net.in')) {
    return false;
  }

  // 2. Explicit Indian locations or keywords in text/company
  if (/mumbai|pune|bangalore|bengaluru|delhi|ncr|gurgaon|gurugram|noida|hyderabad|chennai|ahmedabad|kolkata|coimbatore|indore|kochi|india/i.test(combinedText)) {
    return false;
  }

  // 3. Known foreign domains from foreign directory
  const foreignDomains = getForeignDomains();
  if (foreignDomains.has(refDomain) || foreignDomains.has(origDomain)) {
    return true;
  }

  // 4. Foreign company / location keywords
  if (/usa|uk|europe|germany|canada|london|singapore|berlin|san francisco|austin|seattle|boston|nyc|new york|california|amsterdam|tokyo|sydney/i.test(combinedText)) {
    return true;
  }

  // 5. Foreign TLDs (.us, .io, .ai, .co, .tech, .ca, .uk, .de, .fr, .eu, .sg) with non-Indian context
  if (refDomain.endsWith('.us') || refDomain.endsWith('.co.uk') || refDomain.endsWith('.de') || refDomain.endsWith('.ca') || refDomain.endsWith('.eu') || refDomain.endsWith('.sg') || refDomain.endsWith('.io') || refDomain.endsWith('.ai')) {
    return true;
  }

  return true;
}

async function findPendingReferrals() {
  if (!fs.existsSync(INBOX_FILE)) return [];
  const responses = JSON.parse(fs.readFileSync(INBOX_FILE, 'utf8') || '{}');
  const all = [...(responses.genuine || []), ...(responses.automated || [])];

  const sentEmails = getSentEmailsSet();
  const rerouteHistory = getProcessedReroutes();
  const reroutedSet = new Set(rerouteHistory.map(r => r.targetEmail.toLowerCase()));

  const pending = [];

  for (const item of all) {
    const referrals = extractReferralAddresses(item);
    if (!referrals.length) continue;

    const fullItemText = ((item.subject || '') + ' ' + (item.bodyText || '') + ' ' + (item.bodySnippet || ''));

    for (const ref of referrals) {
      if (sentEmails.has(ref) || reroutedSet.has(ref) || outreach.duplicate({ email: ref, company: item.company })) continue;

      const isForeign = isReferralForeign(ref, item.company, item.senderEmail, fullItemText);
      
      pending.push({
        sourceEmailId: item.id,
        originalSender: item.senderEmail,
        company: item.company || 'Engineering Team',
        targetEmail: ref,
        isForeign,
        senderAccount: item.recipientAccount,
        dateDetected: item.dateFormatted || new Date().toISOString()
      });
    }
  }

  return pending;
}

// Clean raw company names (strip colons, categories, prefixes, and parentheses)
function sanitizeCompanyName(company) {
  if (!company || typeof company !== 'string') return 'your team';
  let cleaned = company.trim();
  if (cleaned.includes(':')) {
    const parts = cleaned.split(':').map(p => p.trim()).filter(Boolean);
    if (parts.length > 0) cleaned = parts[parts.length - 1];
  }
  cleaned = cleaned.replace(/\s*\([^)]*\)/g, '').trim();
  cleaned = cleaned.replace(/^(mysuru|bangalore|bengaluru|mumbai|pune|delhi|hyderabad|noida|gurgaon|chennai|mangalore|india)[\s\-]+(based\s+)?/i, '').trim();
  return cleaned || company.trim();
}

async function dispatchReferralEmail(referral, options = {}) {
  const { dryRun = false } = options;
  const identity = { ...referral, email: referral.targetEmail, displayCompany: sanitizeCompanyName(referral.company) };
  outreach.assertNew(identity);
  const domain = referral.targetEmail.split('@')[1];
  const hasMx = await verifyMx(domain);
  if (!hasMx) {
    throw new Error(`DNS MX verification failed for domain: ${domain}`);
  }

  const reservation = reserveSender({ dryRun, preferredSender: referral.senderAccount });
  if (!reservation) throw new Error('No sender has capacity for this referral.');
  const account = reservation.account;
  try {
    const cleanCompany = sanitizeCompanyName(referral.company);
    const displayName = `${cleanCompany} Talent Team`;
    const subjectTemplate = referral.isForeign ? FOREIGN_SUBJECT : INDIAN_SUBJECT;
    const messageTemplate = referral.isForeign ? FOREIGN_MESSAGE : INDIAN_MESSAGE;
    const resumePath = referral.isForeign ? FOREIGN_RESUME_PATH : DEFAULT_RESUME_PATH;

    const subject = subjectTemplate
      .replace(/{{\s*name\s*}}/gi, displayName)
      .replace(/{{\s*company\s*}}/gi, cleanCompany);

    const message = messageTemplate
      .replace(/{{\s*name\s*}}/gi, displayName)
      .replace(/{{\s*company\s*}}/gi, cleanCompany)
      .replace(/{{\s*(sender_email|email|my_email)\s*}}/gi, account.user);

    if (dryRun) {
      return {
        success: true,
        dryRun: true,
        targetEmail: referral.targetEmail,
        subject,
        message,
        resumeUsed: path.basename(resumePath)
      };
    }

    const transporter = nodemailer.createTransport({
      service: 'gmail',
      auth: { user: account.user, pass: account.pass }
    });

    const mail = {
      from: `"Ketan Tiwari" <${account.user}>`,
      to: referral.targetEmail,
      subject,
      text: message,
      html: message.replace(/\n/g, '<br/>'),
      attachments: [
        {
          filename: referral.isForeign ? 'Ketan_Tiwari_TECH.pdf' : 'Ketan_Resume.pdf',
          content: fs.readFileSync(resumePath),
          contentType: 'application/pdf'
        }
      ]
    };
    const info = await outreach.sendOnce(identity, () => {
      requireAvailableSender(account);
      return transporter.sendMail(mail);
    });

    saveRerouteLog({
      targetEmail: referral.targetEmail,
      company: referral.company,
      originalSender: referral.originalSender,
      senderAccount: account.user,
      messageId: info.messageId,
      timestamp: new Date().toISOString(),
      isForeign: referral.isForeign
    });

    // Also log into sent_log.json
    const sentLogManager = require('./sentLogManager');
    sentLogManager.recordEntry({
      email: referral.targetEmail,
      name: displayName,
      company: referral.company,
      sourceDoc: `Autonomous Referral Reroute (${referral.originalSender || 'Inbound Note'})`,
      senderAccount: account.user,
      status: 'sent',
      region: referral.isForeign ? 'foreign' : 'india',
      messageId: info.messageId,
      timestamp: new Date().toISOString()
    });

    return {
      success: true,
      messageId: info.messageId,
      targetEmail: referral.targetEmail
    };
  } catch (error) {
    if (isGmailDailyLimit(error)) markGmailLimited(account.user);
    throw error;
  } finally {
    reservation.release();
  }
}

module.exports = {
  findPendingReferrals,
  extractReferralAddresses,
  dispatchReferralEmail
};
