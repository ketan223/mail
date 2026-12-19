/**
 * Company Intelligence & Tech Profiler Service
 * 
 * ============================================================================
 * 🔒 FROZEN - TIED TO backend/config/frozen_templates.js
 * DO NOT MODIFY TEMPLATES, SUBJECTS, OR RESUME MAPPINGS HERE.
 * All outreach content is locked and immutable.
 * ============================================================================
 */

const path = require('path');
const fs = require('fs');
const {
  FROZEN_TEMPLATES,
  getFrozenTemplate,
  RESUME_2027_INTERN,
  RESUME_2026_TECH
} = require('../config/frozen_templates');

const DATA_DIR = path.join(__dirname, '..', 'data');

// Load known opportunities for direct verified compensation & role matching
let opportunitiesCache = [];
try {
  const oppPath = path.join(DATA_DIR, 'opportunities.json');
  if (fs.existsSync(oppPath)) {
    opportunitiesCache = JSON.parse(fs.readFileSync(oppPath, 'utf8'));
  }
} catch (e) {
  opportunitiesCache = [];
}

// Engineering domain detection regexes
const AI_ML_REGEX = /\b(ai|artificial intelligence|machine learning|ml|deep learning|llm|rag|nlp|computer vision|agentic|genai|voice ai)\b/i;
const FINTECH_REGEX = /\b(fintech|brokerage|trading|payments|banking|lending|wealth|crypto|defi|capital)\b/i;
const SAAS_CLOUD_REGEX = /\b(saas|cloud|devops|infrastructure|platform|api|microservices|distributed|database|backend)\b/i;
const CONSUMER_ECOMM_REGEX = /\b(ecommerce|retail|delivery|consumer|marketplace|logistics|quick commerce)\b/i;

// Re-export immutable templates from frozen config
const TECH_MUMBAI_INTERN_SUBJECT = FROZEN_TEMPLATES.mumbai_internship.subject;
const TECH_MUMBAI_INTERN_MESSAGE = FROZEN_TEMPLATES.mumbai_internship.body;
const TECH_INDIAN_REMOTE_SUBJECT = FROZEN_TEMPLATES.india_tech.subject;
const TECH_INDIAN_REMOTE_MESSAGE = FROZEN_TEMPLATES.india_tech.body;
const TECH_FOREIGN_SUBJECT = FROZEN_TEMPLATES.foreign_remote.subject;
const TECH_FOREIGN_MESSAGE = FROZEN_TEMPLATES.foreign_remote.body;

/**
 * Discovers detailed company tech intelligence and attaches the matching Tech resume.
 * 
 * @param {Object} lead - Recipient candidate / lead object
 * @param {string} tier - Geographic tier: 'mumbai' | 'india_tech' | 'foreign'
 * @returns {Object} Full profiling intelligence strictly for Tech
 */
function profileCompany(lead, tier = 'india_tech') {
  if (!lead) lead = {};

  const company = (lead.company || '').trim();
  const lowerCompany = company.toLowerCase();
  const domain = (lead.domain || (lead.email ? lead.email.split('@')[1] : '') || '').toLowerCase().trim();
  const title = (lead.title || lead.role || '').toLowerCase().trim();
  const type = (lead.type || '').toLowerCase().trim();
  const sourceDoc = (lead.sourceDoc || '').toLowerCase().trim();
  const notes = (lead.notes || lead.description || '').toLowerCase().trim();

  const combinedSearch = `${lowerCompany} ${domain} ${title} ${type} ${sourceDoc} ${notes}`;

  // 1. Identify Company Tech & Engineering Domain
  let inferredIndustry = 'AI & Software Engineering';
  if (AI_ML_REGEX.test(combinedSearch)) {
    inferredIndustry = 'Artificial Intelligence & Machine Learning';
  } else if (FINTECH_REGEX.test(combinedSearch)) {
    inferredIndustry = 'FinTech Engineering & Distributed Systems';
  } else if (SAAS_CLOUD_REGEX.test(combinedSearch)) {
    inferredIndustry = 'Cloud Infrastructure & SaaS Platform';
  } else if (CONSUMER_ECOMM_REGEX.test(combinedSearch)) {
    inferredIndustry = 'High-Scale Consumer & Digital Platforms';
  }

  // 2. Select strictly from frozen master templates
  const frozen = getFrozenTemplate(tier);
  let pitchRoleTitle;
  if (tier === 'mumbai') {
    pitchRoleTitle = 'AI / Software Engineering Intern';
  } else if (tier === 'foreign') {
    pitchRoleTitle = 'AI / Software Engineer (Remote)';
  } else {
    pitchRoleTitle = 'AI / Software Engineer';
  }

  return {
    company: company || 'Your Company',
    domain,
    roleFocus: 'tech',
    pitchRoleTitle,
    inferredIndustry,
    compensationEstimate: '',
    compensationSource: 'market_aligned',
    resumePath: frozen.resumePath,
    resumeFilename: frozen.resumeAttachmentFilename,
    subjectTemplate: frozen.subject,
    messageTemplate: frozen.body,
    summary: `Profiled: ${company || 'Unknown'} | Domain: ${inferredIndustry} | Role: 🤖 Tech & AI (${pitchRoleTitle}) | Resume: ${frozen.resumeAttachmentFilename}`
  };
}

module.exports = {
  profileCompany,
  RESUME_2026_TECH,
  RESUME_2027_INTERN,
  TECH_MUMBAI_INTERN_SUBJECT,
  TECH_MUMBAI_INTERN_MESSAGE,
  TECH_INDIAN_REMOTE_SUBJECT,
  TECH_INDIAN_REMOTE_MESSAGE,
  TECH_FOREIGN_SUBJECT,
  TECH_FOREIGN_MESSAGE
};
