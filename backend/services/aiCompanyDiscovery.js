const https = require('https');
const dns = require('dns').promises;
try {
  const dnsSync = require('dns');
  dnsSync.setServers(['8.8.8.8', '1.1.1.1', '8.8.4.4']);
} catch (e) {}

const fs = require('fs');
const path = require('path');
const sentLogManager = require('./sentLogManager');

const SECTORS_INDIAN = [
  // Priority: Mumbai & MMR + Non-Tech Corporates/Agencies Hiring AI
  'Mumbai, Navi Mumbai, Thane & Pune AI, Data & Tech Companies (Andheri, Powai, BKC, Lower Parel, Goregaon, Hinjewadi)',
  'Mumbai & Indian Non-Tech BFSI Companies — Banks, NBFCs, Mutual Funds, Insurance & Stock Brokerages hiring AI & Data teams',
  'Indian Non-Tech Healthcare, Hospitals, Diagnostics, Pharma & MedTech Companies hiring AI & Analytics talent',
  'Indian Non-Tech Logistics, Shipping, Aviation, Automotive & Manufacturing Corporates hiring AI & Automation talent',
  'Indian Non-Tech Retail, FMCG, Consumer Brands, Real Estate, Media & Ad Agencies hiring AI & GenAI talent',
  'Mumbai & Indian Management Consulting, Advisory, LegalTech & Mid-Market Digital Agencies hiring AI developers',
  // Tier-1 & Tier-2 Indian Startups
  'Indian B2B SaaS, CRM, DevTools and Cloud Startups (Bangalore, Pune, Delhi-NCR, Hyderabad)',
  'Indian Generative AI, Computer Vision, Voice AI, RAG, and LLM Startups (Bangalore, Mumbai, Gurgaon)',
  'Top Tech Startups in Bangalore & Koramangala/HSR Layout hiring Software & AI Engineers',
  'Top Tech Startups in Mumbai & Pune hiring Software & Full Stack Engineers',
  'Top Tech Startups in Delhi-NCR, Gurgaon & Noida hiring Tech & AI Engineers',
  'Top Tech Startups in Hyderabad hiring Cloud, Backend & AI Engineers',
  'Indian FinTech, Payments, Neo-Banking and WealthTech Startups',
  'Indian HealthTech, AgriTech, Logistics & SupplyChain Tech Startups',
  'Indian Digital Engineering Studios, Custom Software Development & Cloud Consultancies (Ahmedabad, Pune, Kochi, Indore)',
  'Emerging Indian DeepTech, DroneTech, Robotics & IoT Startups (Chennai, Bangalore, Hyderabad)',
  'Indian EdTech, HRTech, LegalTech, and Workplace Automation Startups',
  'Y Combinator and Peak XV Backed Indian Early-Stage Startups (Seed & Series A)',
  'Indian Web3, Blockchain Infrastructure, and Crypto Tech Startups',
  'Indian E-Commerce Enablers, QuickCommerce Infra, and D2C Tech Platforms',
  // Tier-2 & Tier-3 city tech companies
  'Tech Startups in Jaipur, Indore, Ahmedabad, Coimbatore, Bhubaneswar hiring Software Engineers',
  'Tech Startups in Kochi, Thiruvananthapuram, Mangalore, Mysuru & South India (non-Bangalore)',
  'Tech Startups in Lucknow, Nagpur, Kanpur, Patna, Bhopal — Tier-2 city tech hiring',
  'Indian RegTech, GovTech, Compliance Automation, Tax Tech Startups',
  'Indian InsurTech, MedTech, PharmaTech and Digital Health Startups',
  'Indian SpaceTech, SatTech, CleanTech and GreenTech Startups (ISRO ecosystem)',
  'Indian AutoTech, EV Software, Mobility & SmartCity Tech Startups',
  'Indian CyberSecurity, InfoSec, VPN, Identity & Access Management Startups',
  'Indian Data Engineering, ETL, Analytics, BI and DataOps Startups',
  'Indian Gaming Studios, MetaTech, AR/VR, and Interactive Media Tech Companies',
  'Indian API-first, Open Banking, and Embedded Finance Startups',
  'Indian Rural Tech, FarmTech, ImpactTech, and NGO-adjacent Tech Companies',
  'Indian IT Services SMBs and Mid-size Companies (non-WITCH tier) hiring Engineers',
  'Indian SaaS companies serving international markets (US/EU customers, India-based team)',
  'Bootstrapped & Profitable Indian Startups (no VC funding) hiring Software Developers',
];

const SECTORS_FOREIGN = [
  'US Tech Hubs (Silicon Valley, SF Bay Area, NYC, Seattle, Austin) - Generative AI, LLMs, Agents & Cloud Startups',
  'Global 100% Remote Tech Startups Hiring Software & AI Engineers Worldwide',
  'UK & European Tech Startups (London, Berlin, Paris, Amsterdam, Stockholm) - B2B SaaS, DevTools & AI',
  'YC-Backed (Y Combinator) Tech Startups Worldwide (Recent Batches 2023-2025 hiring globally)',
  'Canadian Tech Startups (Toronto, Vancouver, Montreal, Waterloo) - AI, Enterprise Software & Cloud',
  'APAC & Singapore Tech Scaleups (Singapore, Tokyo, Sydney, Melbourne) - FinTech, AI & Cloud',
  'US Enterprise SaaS, CyberSecurity, DevSecOps and Cloud Infrastructure Startups',
  'Global AI Infrastructure, Vector DB, RAG, Open Source AI and Autonomous Agent Companies',
  'Global FinTech, WealthTech, InsurTech, Payments & Web3 Infra Startups (Worldwide / Remote)',
  'Global Developer Tooling, Observability, APIs and Engineering Workflow Startups',
  'Nordic & DACH Region Tech Startups (Sweden, Norway, Germany, Switzerland) - AI & Engineering',
  'High-Growth European Tech Scaleups hiring Remote Software Engineers',
  // New niche foreign sectors
  'US Midwest & Southeast Tech Startups (Chicago, Atlanta, Dallas, Denver, Miami) - SaaS & Cloud',
  'Israel, Netherlands, Poland & Eastern European Tech Startups hiring Remote Engineers',
  'Australian & New Zealand Tech Startups & Scaleups (Sydney, Melbourne, Auckland) hiring Engineers',
  'Latin America Tech Startups (Sao Paulo, Mexico City, Buenos Aires, Bogota) hiring Software Engineers',
  'Southeast Asia Tech Startups (Jakarta, Manila, Bangkok, Kuala Lumpur, Ho Chi Minh City)',
  'US Defense Tech, GovTech, Civic Tech, and Dual-Use AI Startups',
  'Global Open-Source Software Companies and Developer Community Platforms',
  'Global Climate Tech, Energy Tech, Carbon Capture, and Sustainability Software Startups',
  'US Healthcare IT, HealthAI, Digital Therapeutics, and MedDevice Software Startups',
  'Global Real Estate Tech (PropTech), Construction Tech, and Smart Building Software Startups',
  'US Legal Tech, Contract Intelligence, and E-Discovery Software Companies',
  'Global Logistics Tech, Supply Chain AI, and Fleet Management Software Startups',
  'Global EdTech, Corporate Learning, and Upskilling Platform Startups',
  'US Marketing Tech, Ad Tech, Growth Analytics, and Revenue Intelligence Startups',
  'Bootstrapped profitable micro-SaaS companies (1-50 employees) anywhere in the world',
  'Global IoT, Edge Computing, Embedded Systems and Semiconductor Software Companies',
  'US & UK Gaming Studios, Game Engine Companies, and Interactive Entertainment Tech',
  'Global Robotic Process Automation (RPA), Intelligent Automation, and Low-Code Platform Startups',
];

const SECTORS = [...SECTORS_INDIAN, ...SECTORS_FOREIGN];

let sectorIndex = 0;
let sectorIndiaIndex = 0;
let sectorForeignIndex = 0;


let isMistralQuotaExhausted = false;

// Multi-Key Gemini Failover Pool (Keys 1, 2, 3)
const geminiExhaustedKeys = new Set();
const geminiKeyCooldowns = new Map(); // key -> cooldown timestamp (for 429 rate-limits)
let activeGeminiIndex = 0;

function getGeminiKeys() {
  return [
    (process.env.GEMINI_API_KEY_1 || '').trim(),
    (process.env.GEMINI_API_KEY_2 || '').trim(),
    (process.env.GEMINI_API_KEY_3 || '').trim()
  ].filter(Boolean);
}

// Call Google Gemini API with automatic key failover across all 3 keys
async function callGemini(prompt, onProgress = null, { usePromptOnly = false } = {}) {
  const keys = getGeminiKeys();
  if (keys.length === 0) {
    throw new Error('No Gemini API keys configured.');
  }

  // gemini-3.1-flash-lite & gemini-3.5-flash-lite (<1s, ultra reliable, avoids demand spikes)
  const models = ['gemini-3.1-flash-lite', 'gemini-3.5-flash-lite', 'gemini-flash-lite-latest'];
  let now = Date.now();

  // If all keys are in cooldown, wait up to 5s for the earliest cooldown to expire instead of failing
  const activeCooldowns = keys.map(k => geminiKeyCooldowns.get(k) || 0).filter(t => t > now);
  if (activeCooldowns.length >= keys.length) {
    const minWait = Math.min(6000, Math.max(1000, Math.min(...activeCooldowns) - now));
    await new Promise(r => setTimeout(r, minWait));
    now = Date.now();
  }

  for (let kAttempts = 0; kAttempts < keys.length; kAttempts++) {
    const keyIdx = (activeGeminiIndex + kAttempts) % keys.length;
    const currentKey = keys[keyIdx];

    if (geminiExhaustedKeys.has(currentKey)) {
      continue;
    }
    const cooldownUntil = geminiKeyCooldowns.get(currentKey) || 0;
    if (cooldownUntil > now) {
      continue;
    }

    for (const model of models) {
      try {
        const result = await new Promise((resolve, reject) => {
          const payload = JSON.stringify({
            contents: [
              {
                parts: [
                  {
                    text: usePromptOnly ? prompt : `You are an elite Indian & global talent researcher. Output a raw JSON array of 40 to 50 REAL, OPERATING companies (both tech companies AND non-tech businesses/enterprises in finance, healthcare, retail, logistics, manufacturing, media, consulting that hire AI or data talent). Each object in the array must strictly have: "company" (company name), "domain" (their official internet website domain name like company.com or company.in without https or www), and "type" ("Mumbai", "Pune", "Remote", "India", "US", "Europe", or "Global"). Respond with ONLY a valid JSON array.\n\n${prompt}`
                  }
                ]
              }
            ],
            generationConfig: {
              temperature: 0.4,
              responseMimeType: 'application/json'
            }
          });

          const req = https.request({
            hostname: 'generativelanguage.googleapis.com',
            path: `/v1beta/models/${model}:generateContent?key=${currentKey}`,
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              'Content-Length': Buffer.byteLength(payload)
            },
            timeout: 5000
          }, (res) => {
            let data = '';
            res.on('data', chunk => data += chunk);
            res.on('end', () => {
              if (res.statusCode >= 200 && res.statusCode < 300) {
                try {
                  const parsed = JSON.parse(data);
                  const content = parsed.candidates && parsed.candidates[0] && parsed.candidates[0].content && parsed.candidates[0].content.parts && parsed.candidates[0].content.parts[0] ? parsed.candidates[0].content.parts[0].text : '';
                  resolve(content);
                } catch (e) {
                  reject(new Error('Invalid JSON from Gemini: ' + e.message));
                }
              } else {
                if (res.statusCode === 429) {
                  geminiKeyCooldowns.set(currentKey, Date.now() + 30000); // 30s cooldown for RPM
                } else if (res.statusCode === 402 || res.statusCode === 403 || data.includes('API_KEY_INVALID')) {
                  geminiExhaustedKeys.add(currentKey);
                }
                reject(new Error(`Gemini HTTP ${res.statusCode}: ${data.substring(0, 150)}`));
              }
            });
          });

          req.on('error', reject);
          req.on('timeout', () => {
            req.destroy();
            reject(new Error('Gemini request timed out'));
          });

          req.write(payload);
          req.end();
        });

        if (result) {
          activeGeminiIndex = keyIdx;
          return { content: result, provider: `Gemini Key ${keyIdx + 1} (${model})` };
        }
      } catch (modelErr) {
        if (geminiExhaustedKeys.has(currentKey)) {
          if (onProgress) {
            onProgress('AI-DISCOVER', `⚠️ Gemini Key ${keyIdx + 1} quota exhausted or rate-limited. Switching to next key...`, 'warning');
          }
          break;
        }
        console.warn(`Gemini model ${model} on Key ${keyIdx + 1} notice: ${modelErr.message}`);
      }
    }
  }

  throw new Error('All configured Gemini API keys exhausted or failed.');
}

// Unified AI Candidate Generator with Gemini Key 1 -> Key 2 -> Key 3 -> Mistral Cascade
async function queryAICandidates(prompt, onProgress = null) {
  // Priority 1: Google Gemini (High Speed, 3 Active API Keys, ~800ms)
  try {
    const geminiResult = await callGemini(prompt, onProgress);
    if (geminiResult) return geminiResult;
  } catch (geminiErr) {
    if (onProgress) {
      onProgress('AI-DISCOVER', `Gemini notice: ${geminiErr.message}. Trying Mistral fallback...`, 'warning');
    }
  }

  // Priority 2: Mistral AI (if active & not exhausted)
  const mistralKey = (process.env.MISTRAL_API_KEY || '').trim();
  if (mistralKey && !isMistralQuotaExhausted) {
    try {
      const output = await callMistral(prompt, mistralKey);
      if (output) return { content: output, provider: 'Mistral AI' };
    } catch (mistralErr) {
      if (onProgress) {
        onProgress('AI-DISCOVER', `Mistral notice: ${mistralErr.message}.`, 'warning');
      }
    }
  }

  throw new Error('All AI providers (Gemini & Mistral) failed or rate-limited.');
}

// Call Mistral Chat Completion with multi-model fallback
async function callMistral(prompt, apiKey) {
  if (isMistralQuotaExhausted) {
    throw new Error('Mistral API budget exhausted (HTTP 402).');
  }

  const models = ['codestral-latest', 'ministral-8b-latest', 'open-mistral-7b'];

  for (const model of models) {
    try {
      const result = await new Promise((resolve, reject) => {
        const payload = JSON.stringify({
          model: model,
          messages: [
            {
              role: 'system',
              content: 'You are an elite Indian & global talent researcher. Output a raw JSON array of 40 to 50 REAL, OPERATING companies (including Mumbai/Indian tech startups AND non-tech enterprises in banking, pharma, logistics, retail, media, consulting that hire AI/analytics talent). Each object in the array must strictly have: "company" (company name), "domain" (their official internet website domain name without https or www), "email" (their actual recruiting/HR email if known, e.g. careers@company.com or hr@company.in), and "type" ("Mumbai", "Pune", "India", "Remote", "US", "Europe", or "Global"). Respond with ONLY the raw JSON array, with no markdown code fences and no preamble.'
            },
            {
              role: 'user',
              content: prompt
            }
          ],
          temperature: 0.5
        });

        const req = https.request({
          hostname: 'api.mistral.ai',
          path: '/v1/chat/completions',
          method: 'POST',
          headers: {
            'Authorization': `Bearer ${apiKey}`,
            'Content-Type': 'application/json',
            'Content-Length': Buffer.byteLength(payload)
          },
          timeout: 25000
        }, (res) => {
          let data = '';
          res.on('data', chunk => data += chunk);
          res.on('end', () => {
            if (res.statusCode >= 200 && res.statusCode < 300) {
              try {
                const parsed = JSON.parse(data);
                const content = parsed.choices && parsed.choices[0] && parsed.choices[0].message ? parsed.choices[0].message.content : '';
                resolve(content);
              } catch (e) {
                reject(new Error('Invalid JSON from Mistral: ' + e.message));
              }
            } else {
              if (res.statusCode === 402 || data.includes('budget_exhausted')) {
                isMistralQuotaExhausted = true;
              }
              reject(new Error(`Mistral HTTP ${res.statusCode}: ${data}`));
            }
          });
        });

        req.on('error', reject);
        req.on('timeout', () => {
          req.destroy();
          reject(new Error('Mistral request timed out'));
        });

        req.write(payload);
        req.end();
      });

      if (result) return result;
    } catch (err) {
      if (isMistralQuotaExhausted) {
        console.warn(`[AI-DISCOVER] Mistral API budget exhausted (HTTP 402). Disabling Mistral API calls.`);
        throw new Error('Mistral API budget exhausted (HTTP 402).');
      }
      console.warn(`Mistral model ${model} warning: ${err.message}. Trying next fallback...`);
    }
  }

  throw new Error('All Mistral models failed or rate-limited.');
}

// Clean and extract valid domain string
function sanitizeDomain(domainStr) {
  if (!domainStr) return null;
  let d = domainStr.toLowerCase().trim();
  d = d.replace(/^(https?:\/\/)?(www\.)?/, '').split('/')[0].split('?')[0].split('#')[0];
  d = d.replace(/[^a-z0-9.-]/g, '');
  if (!d.includes('.') || d.endsWith('.') || d.startsWith('.')) return null;
  return d;
}

const tavilySearchService = require('./tavilySearchService');
const { extractHREmailFromWebResults } = require('./leadExtractor');
const { crawlCompanyCareers } = require('./directWebCrawler');
const { sanitizeApexDomain, reservationRegistry } = require('./leadDeduplicator');
const { validateRecipient } = require('./emailValidator');

const UNVERIFIED_LEADS_FILE = path.join(__dirname, '../data/unverified_leads.json');
const AI_VERIFIED_POOL_FILE = path.join(__dirname, '../data/ai_discovered_verified_pool.json');

function saveVerifiedDiscoveredLead(lead) {
  try {
    let list = [];
    if (fs.existsSync(AI_VERIFIED_POOL_FILE)) {
      list = JSON.parse(fs.readFileSync(AI_VERIFIED_POOL_FILE, 'utf8') || '[]');
    }
    const em = (lead.email || '').toLowerCase().trim();
    const dom = (lead.domain || em.split('@')[1] || '').toLowerCase().trim();
    if (!em || list.some(x => (x.email || '').toLowerCase().trim() === em || (dom && (x.domain || '').toLowerCase().trim() === dom))) {
      return;
    }
    list.push({
      company: lead.company,
      domain: dom,
      email: em,
      name: lead.name,
      type: lead.type,
      region: lead.region,
      sourceDoc: lead.sourceDoc,
      sourceUrl: lead.sourceUrl,
      discoveredAt: lead.discoveredAt || new Date().toISOString()
    });
    fs.writeFileSync(AI_VERIFIED_POOL_FILE, JSON.stringify(list, null, 2), 'utf8');
  } catch (e) {
    // Non-fatal persistence warning
  }
}

function logUnverifiedLead(lead) {
  try {
    let unverified = [];
    if (fs.existsSync(UNVERIFIED_LEADS_FILE)) {
      unverified = JSON.parse(fs.readFileSync(UNVERIFIED_LEADS_FILE, 'utf8') || '[]');
    }
    const exists = unverified.some(u => u.domain === lead.domain);
    if (!exists) {
      unverified.push({
        company: lead.company,
        domain: lead.domain,
        location: lead.location || null,
        sourceUrl: lead.sourceUrl || null,
        discoveredAt: new Date().toISOString(),
        status: 'pending_verification',
        reason: 'No raw email publicly printed on career/contact web pages'
      });
      fs.writeFileSync(UNVERIFIED_LEADS_FILE, JSON.stringify(unverified, null, 2), 'utf8');
    }
  } catch (e) {}
}

// Autonomous Lead Discovery via Grounded Tavily Web Search + Mistral Extraction
async function discoverCompaniesViaMistral({ countNeeded = 50, region = 'all', onProgress = null, onLeadFound = null } = {}) {
  const apiKey = (process.env.MISTRAL_API_KEY || '').trim();
  const geminiKeys = getGeminiKeys();
  if (!apiKey && geminiKeys.length === 0) {
    if (onProgress) onProgress('AI-DISCOVER', 'Neither Mistral nor Gemini API keys are configured in backend/.env', 'warning');
    return [];
  }

  const keysAvailable = tavilySearchService.hasActiveKeys();
  const verificationMode = (process.env.TAVILY_VERIFICATION_MODE || 'strict').toLowerCase();

  // Load contacted companies and domains from sentLogManager (shallow clone so in-progress leads are not prematurely flagged as sent)
  const logData = sentLogManager.getContactedCompaniesAndDomains();
  const contactedCompanies = new Set(logData.companies);
  const contactedDomains = new Set(logData.domains);

  const directory = require('../data/company_directory');
  const existingDomains = new Set(directory.MASTER_COMPANIES.map(c => sanitizeApexDomain(c.domain)));

  const allVerifiedLeads = [];
  const seenInRun = new Set();
  let attempts = 0;
  const maxAttempts = 15;

  if (onProgress) {
    const activeAiName = (!isMistralQuotaExhausted && apiKey) ? 'Mistral' : `Gemini (Key ${activeGeminiIndex + 1}/3)`;
    const engineTag = keysAvailable ? `Tavily Live Web Search + ${activeAiName}` : `${activeAiName} Deep Engine (DNS MX Pre-flight)`;
    onProgress('AI-DISCOVER', `🎯 ${engineTag}: Commencing search to prepare ${countNeeded} verified ${region.toUpperCase()} tech HR leads...`, 'info');
  }

  while (allVerifiedLeads.length < countNeeded && attempts < maxAttempts) {
    await new Promise(r => setTimeout(r, 1200));
    attempts++;
    let sector = '';
    let isIndianSector = false;

    if (region === 'india') {
      sector = SECTORS_INDIAN[sectorIndiaIndex % SECTORS_INDIAN.length];
      sectorIndiaIndex++;
      isIndianSector = true;
    } else if (region === 'foreign') {
      sector = SECTORS_FOREIGN[sectorForeignIndex % SECTORS_FOREIGN.length];
      sectorForeignIndex++;
      isIndianSector = false;
    } else {
      sector = SECTORS[sectorIndex % SECTORS.length];
      sectorIndex++;
      isIndianSector = SECTORS_INDIAN.includes(sector);
    }

    if (onProgress) {
      onProgress('AI-DISCOVER', `🤖 Candidate query [Pass ${attempts}/${maxAttempts}] (${isIndianSector ? '🇮🇳 India' : '🌍 Foreign'}) sector: ${sector} (Progress: ${allVerifiedLeads.length}/${countNeeded})...`, 'info');
    }

    const uniqueSeed = `[Session-${Date.now()}-${Math.random().toString(36).substr(2, 8)}]`;
    const prompt = `${uniqueSeed} Identify 45 to 50 REAL, OPERATING companies in the following sector: "${sector}".

CRITICAL RULES:
- Include BOTH tech/AI companies AND non-tech businesses (banking, finance, pharma, healthcare, logistics, manufacturing, retail, real estate, media, consulting, agencies) that hire AI, ML, analytics, or automation talent
- Prioritize lesser-known, mid-market, SME, or Mumbai/Maharashtra/Indian companies (avoid mega-unicorns like Google, Amazon, TCS, Infosys, Wipro, Zomato, Swiggy, Flipkart, Paytm)
- Provide their REAL internet domain name (e.g. company.com or company.in) and optionally their real HR/careers email if known
- Output ONLY a valid JSON array of objects with keys: "company", "domain", "email", "type" (e.g. "Mumbai", "Pune", "India", "Remote")
- Ensure ALL domains are 100% real, operational internet domains (no http, no www prefix)`;

    let rawOutput = '';
    try {
      const aiRes = await queryAICandidates(prompt, onProgress);
      rawOutput = aiRes.content;
    } catch (e) {
      if (onProgress) onProgress('AI-DISCOVER', `AI query warning: ${e.message}`, 'warning');
      const allGeminiExhausted = geminiExhaustedKeys.size >= getGeminiKeys().length;
      if (isMistralQuotaExhausted && allGeminiExhausted) {
        if (onProgress) onProgress('AI-DISCOVER', '🛑 All AI discovery budgets exhausted (Mistral + 3 Gemini keys). Switching to verified company directory.', 'warning');
        break;
      }
      continue;
    }

    // Parse JSON
    let parsed = [];
    try {
      const cleaned = rawOutput.replace(/```json/gi, '').replace(/```/g, '').trim();
      const startIdx = cleaned.indexOf('[');
      const endIdx = cleaned.lastIndexOf(']');
      if (startIdx >= 0 && endIdx >= 0) {
        parsed = JSON.parse(cleaned.substring(startIdx, endIdx + 1));
      } else {
        parsed = JSON.parse(cleaned);
      }
    } catch (err) {
      continue;
    }

    if (!Array.isArray(parsed) || parsed.length === 0) continue;

    // Filter uncontacted & unvisited domains
    const candidatesToVerify = [];
    for (const item of parsed) {
      const rawDomain = sanitizeDomain(item.domain);
      const apexDomain = sanitizeApexDomain(rawDomain);
      const compName = (item.company || apexDomain?.split('.')[0] || '').toLowerCase().trim();

      if (!apexDomain || existingDomains.has(apexDomain) || contactedDomains.has(apexDomain) || seenInRun.has(apexDomain)) continue;
      if (compName && compName !== 'your team' && compName !== 'your company' && contactedCompanies.has(compName)) continue;

      // Acquire atomic reservation lock
      if (!reservationRegistry.tryReserve(apexDomain)) continue;

      let cleanComp = (item.company || apexDomain.split('.')[0]).replace(/[\*\_\"\'\`]/g, '').trim();
      if (cleanComp.includes(':')) {
        const parts = cleanComp.split(':').map(p => p.trim()).filter(Boolean);
        cleanComp = parts[parts.length - 1];
      }
      if (cleanComp.toLowerCase().includes('not applicable') || cleanComp.toLowerCase().includes('replaced with') || cleanComp.length > 40) {
        continue;
      }

      seenInRun.add(apexDomain);
      const suggestedEmail = (item.email && typeof item.email === 'string' && item.email.includes('@'))
        ? item.email.toLowerCase().trim()
        : null;
      candidatesToVerify.push({
        company: cleanComp,
        domain: apexDomain,
        suggestedEmail: (suggestedEmail && suggestedEmail.endsWith(`@${apexDomain}`)) ? suggestedEmail : null,
        type: item.type || (isIndianSector ? 'India' : 'Remote')
      });
    }

    if (candidatesToVerify.length === 0) continue;

    // Process candidates concurrently (8 workers) to collect up to countNeeded (e.g. 50) per sweep fast
    let cursor = 0;
    const CONCURRENCY = 8;

    const processCandidate = async (c) => {
      if (allVerifiedLeads.length >= countNeeded) return;

      let verifiedLead = null;

      // 1. Live Web Search & Crawl (Tavily first, direct website crawl fallback)
      let searchResults = null;
      let usedEngine = 'Tavily';

      if (tavilySearchService.hasActiveKeys()) {
        try {
          const searchQuery = `site:${c.domain} (careers OR jobs OR "contact us" OR email OR "work with us")`;
          searchResults = await tavilySearchService.search(searchQuery, { maxResults: 4 });
        } catch (tavilyErr) {
          // Fallback to direct crawl
        }
      }

      if (!searchResults || searchResults.length === 0) {
        try {
          const crawled = await crawlCompanyCareers(c.domain, c.company);
          if (crawled && crawled.length > 0) {
            searchResults = crawled;
            usedEngine = 'Direct Web Crawl';
          }
        } catch (crawlErr) {}
      }

      if (searchResults && searchResults.length > 0) {
        try {
          const extracted = await extractHREmailFromWebResults(c.company, c.domain, searchResults, apiKey);

          if (extracted.found && extracted.email) {
            verifiedLead = {
              company: c.company,
              email: extracted.email,
              name: extracted.recruiterName || `${c.company} Talent Team`,
              type: c.type,
              sourceDoc: `${usedEngine} Grounded (${isIndianSector ? '🇮🇳 India' : '🌍 Foreign'})`,
              sourceUrl: extracted.sourceUrl,
              discoveredAt: new Date().toISOString(),
              verificationStatus: 'verified'
            };
            if (onProgress) {
              onProgress('WEB-CRAWL', `🌐 Grounded Match: ${c.company} <${extracted.email}> verified via ${extracted.sourceUrl}`, 'success');
            }
          }
        } catch (extractErr) {}
      }

      // 2. Balanced mode fallback: if domain is real/live and MX-verified, try careers@/hr@ when HTML hid raw email
      if (!verifiedLead && verificationMode !== 'strict') {
        const candidateEmails = [];
        if (c.suggestedEmail) candidateEmails.push(c.suggestedEmail);
        candidateEmails.push(`careers@${c.domain}`, `hr@${c.domain}`);

        for (const candEmail of [...new Set(candidateEmails)]) {
          if (sentLogManager.getSentEmailsSet().has(candEmail)) continue;
          try {
            const val = await validateRecipient(candEmail);
            if (val && val.canSend) {
              verifiedLead = {
                company: c.company,
                email: candEmail,
                name: `${c.company} Talent Team`,
                type: c.type,
                sourceDoc: `${searchResults?.length ? usedEngine : 'AI Batch'} MX-Verified (${isIndianSector ? '🇮🇳 India' : '🌍 Foreign'})`,
                sourceUrl: searchResults?.[0]?.url || `https://${c.domain}`,
                discoveredAt: new Date().toISOString(),
                verificationStatus: 'mx_verified'
              };
              break;
            }
          } catch (e) {}
        }
      }

      if (!verifiedLead) {
        logUnverifiedLead({
          company: c.company,
          domain: c.domain,
          location: c.type || (isIndianSector ? 'India' : 'Remote'),
          sourceUrl: searchResults?.[0]?.url || `https://${c.domain}`
        });
        reservationRegistry.release(c.domain);
        return;
      }

      // 3. Final deliverability & deduplication guard before queueing
      try {
        const val = await validateRecipient(verifiedLead.email);
        if (val && val.canSend && allVerifiedLeads.length < countNeeded) {
          const isInd = (region === 'india') || (region !== 'foreign' && (isIndianSector || (c.type && /india|mumbai|pune|maharashtra|thane|navi mumbai|bangalore|bengaluru|delhi|hyderabad|chennai|noida|gurgaon|ahmedabad|kolkata/i.test(c.type)) || c.domain.endsWith('.in')));
          const detectedRegion = (region === 'foreign' || (!isInd && !isIndianSector)) ? 'foreign' : 'india';

          verifiedLead.region = detectedRegion;
          verifiedLead.domain = c.domain;
          allVerifiedLeads.push(verifiedLead);
          saveVerifiedDiscoveredLead(verifiedLead);
          if (typeof onLeadFound === 'function') {
            try { onLeadFound(verifiedLead); } catch (cbErr) {}
          }
          existingDomains.add(c.domain);
          contactedDomains.add(c.domain);
          if (c.company) contactedCompanies.add(c.company.toLowerCase().trim());

          directory.MASTER_COMPANIES.push({
            company: c.company,
            domain: c.domain,
            type: c.type,
            region: detectedRegion
          });

          if (onProgress) {
            onProgress('AI-DISCOVER', `📊 Progress: ${allVerifiedLeads.length}/${countNeeded} verified leads collected (${c.company} <${verifiedLead.email}>)!`, 'info');
          }
        } else {
          reservationRegistry.release(c.domain);
        }
      } catch (valErr) {
        reservationRegistry.release(c.domain);
      }
    };

    const workers = Array.from({ length: Math.min(CONCURRENCY, candidatesToVerify.length) }, async () => {
      while (cursor < candidatesToVerify.length && allVerifiedLeads.length < countNeeded) {
        const idx = cursor++;
        await processCandidate(candidatesToVerify[idx]);
      }
    });
    await Promise.all(workers);

    // Brief breather between sector passes
    await new Promise(r => setTimeout(r, 300));
  }

  if (onProgress) {
    onProgress('AI-DISCOVER', `🎯 Lead Engine completed: Prepared ${allVerifiedLeads.length} genuine, verified tech targets!`, 'success');
  }

  return allVerifiedLeads;
}

async function extractHiringListings(prompt, { signal, fast = false } = {}) {
  const key = (process.env.MISTRAL_API_KEY || '').trim();
  if (fast) {
    const gemini = getGeminiKeys()[0] || (process.env.GEMINI_API_KEY || '').trim();
    if (gemini) {
      try {
        const response = await fetch('https://generativelanguage.googleapis.com/v1beta/models/gemini-flash-lite-latest:generateContent', {
          method: 'POST',
          headers: { 'x-goog-api-key': gemini, 'Content-Type': 'application/json' },
          body: JSON.stringify({ contents: [{ parts: [{ text: prompt }] }], generationConfig: { responseMimeType: 'application/json', maxOutputTokens: 3000 } }),
          signal
        });
        if (response.ok) {
          const data = await response.json();
          const result = JSON.parse(data.candidates?.[0]?.content?.parts?.[0]?.text || '{}');
          if (Array.isArray(result.items)) return result;
        }
      } catch {}
    }
    if (signal?.aborted) throw new Error('Optional AI extraction timed out.');
  }
  if (key) {
    try {
      const response = await fetch('https://api.mistral.ai/v1/chat/completions', {
        method: 'POST',
        headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          model: 'mistral-small-latest',
          messages: [{ role: 'user', content: prompt }],
          response_format: { type: 'json_object' },
          temperature: 0.1,
          max_tokens: 6500
        }),
        signal: signal || AbortSignal.timeout(40000)
      });
      if (!response.ok) throw new Error(`Mistral returned HTTP ${response.status}`);
      const data = await response.json();
      const result = JSON.parse(data.choices[0].message.content);
      if (!Array.isArray(result?.items)) throw new Error('Invalid hiring listing response.');
      return result;
    } catch (err) {
      console.warn('[HIRING RADAR] Mistral extraction unavailable:', err.message);
    }
  }
  if (!fast && getGeminiKeys().length > 0) {
    try {
      const { content } = await callGemini(prompt, null, { usePromptOnly: true });
      const result = JSON.parse(content);
      if (Array.isArray(result?.items)) return result;
    } catch (err) {
      console.warn('[HIRING RADAR] Gemini extraction unavailable:', err.message);
    }
  }
  throw new Error('The listing extraction service is unavailable. Check the Mistral or Gemini key and quota.');
}

module.exports = {
  discoverCompaniesViaMistral,
  extractHiringListings
};
