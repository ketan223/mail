const { domainToASCII } = require('node:url');

/**
 * Lead Deduplicator & Domain Canonicalization Service
 * Anchors lead identity on canonical apex domains & normalized emails to eliminate
 * both false-positives (similar names) and false-negatives (subdomains).
 */

class DomainReservationRegistry {
  constructor() {
    this.reserved = new Set();
  }

  tryReserve(domain) {
    if (!domain) return false;
    const clean = sanitizeApexDomain(domain);
    if (!clean || this.reserved.has(clean)) return false;
    this.reserved.add(clean);
    return true;
  }

  release(domain) {
    if (!domain) return;
    this.reserved.delete(sanitizeApexDomain(domain));
  }

  clear() {
    this.reserved.clear();
  }
}

// Memoization cache for apex domain normalization (up to 15,000 domains)
const apexDomainCache = new Map();

/**
 * Extracts the canonical apex domain from any URL or subdomain.
 * Handles common multi-part ccTLDs (.co.jp, .co.in, .com.au, .co.uk, etc.)
 */
function sanitizeApexDomain(input) {
  if (!input || typeof input !== 'string') return '';
  const cached = apexDomainCache.get(input);
  if (cached !== undefined) return cached;

  let d = input.toLowerCase().trim();
  try {
    const url = new URL(/^https?:\/\//i.test(d) ? d : `https://${d}`);
    if (url.username || url.password) return '';
    d = domainToASCII(url.hostname).replace(/^www\./, '').replace(/\.$/, '');
  } catch {
    return '';
  }

  const parts = d.split('.').filter(Boolean);
  let result;
  if (parts.length <= 1) {
    result = d;
  } else {
    // Multi-part ccTLDs
    const doubleTlds = [
      'co.jp', 'co.in', 'com.au', 'co.uk', 'co.nz', 'co.za', 'com.br', 'com.sg',
      'net.in', 'org.in', 'or.jp', 'ne.jp', 'gov.in', 'ac.in', 'edu.au',
      'co.kr', 'co.id', 'co.th', 'co.il', 'com.mx', 'com.tr', 'com.cn', 'com.hk',
      'github.io', 'vercel.app', 'netlify.app', 'pages.dev', 'webflow.io'
    ];

    const lastTwo = parts.slice(-2).join('.');
    if (doubleTlds.includes(lastTwo) && parts.length >= 3) {
      result = parts.slice(-3).join('.');
    } else {
      // Standard apex domain (e.g. careers.mercari.com -> mercari.com)
      result = parts.slice(-2).join('.');
    }
  }

  if (apexDomainCache.size >= 15000) {
    const oldestKey = apexDomainCache.keys().next().value;
    if (oldestKey) apexDomainCache.delete(oldestKey);
  }
  apexDomainCache.set(input, result);
  return result;
}

/**
 * Normalizes email by trimming and lowercasing
 */
function normalizeEmail(email) {
  if (!email || typeof email !== 'string') return '';
  return email.toLowerCase().trim();
}

/**
 * Normalizes company name by stripping common corporate suffixes
 */
function normalizeCompanyName(name) {
  if (!name || typeof name !== 'string') return '';
  const words = name.toLowerCase().normalize('NFKD').replace(/\p{M}/gu, '')
    .split(':').at(-1).replace(/\([^)]*\)/g, ' ')
    .replace(/&/g, ' and ').replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
  const company = words
    .replace(/^(?:mysuru|mangalore|bangalore|bengaluru|mumbai|pune|delhi|hyderabad|noida|gurgaon|chennai|india) based\s+/, '')
    .replace(/(?:\s+(?:pvt|private|ltd|limited|llc|llp|inc|incorporated|gmbh|corp|corporation|plc|pte|p l|l l p|p v t|l t d))+$/, '');
  if (/^(?:your team|your company|engineering team|talent team|hr team|hiring team|recruitment team|company|unknown|n a|not available|none|confidential)$/.test(company)) return '';
  return company;
}

const reservationRegistry = new DomainReservationRegistry();

module.exports = {
  sanitizeApexDomain,
  normalizeEmail,
  normalizeCompanyName,
  reservationRegistry
};
