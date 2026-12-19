/**
 * ============================================================================
 * 🔒 FROZEN EMAIL TEMPLATES & RESUME MAPPING - PERMANENT SOURCE OF TRUTH
 * ============================================================================
 * 
 * ⚠️ STRICT LOCK MANDATE:
 * DO NOT MODIFY, EDIT, OVERRIDE, OR REMOVE ANY TEMPLATE, SUBJECT, OR RESUME MAPPING.
 * These templates were finalized and verified through live test dispatches to tiwariketan045@gmail.com.
 * 
 * CORE RULES:
 * 1. 0% MONEY / COMPENSATION / SALARY / STIPEND / NEGOTIATION MENTION ANYWHERE.
 * 2. ACTIVE RESUME:
 *    - Ketan_Resume_2026_Tech.pdf (For Mumbai, All India & Foreign Global Remote)
 * 3. IMMUTABLE: Deep-frozen with Object.freeze() at runtime to prevent accidental modification.
 * ============================================================================
 */

const path = require('path');

const DATA_DIR = path.join(__dirname, '..', 'data');
const RESUME_2027_INTERN = path.join(DATA_DIR, 'Ketan_Resume_2027_Intern.pdf');
const RESUME_2026_TECH = path.join(DATA_DIR, 'Ketan_Resume_2026_Tech.pdf');

function deepFreeze(object) {
  const propNames = Reflect.ownKeys(object);
  for (const name of propNames) {
    const value = object[name];
    if ((value && typeof value === 'object') || typeof value === 'function') {
      deepFreeze(value);
    }
  }
  return Object.freeze(object);
}

const FROZEN_TEMPLATES = {
  mumbai_internship: {
    id: 'mumbai_internship',
    name: 'Mumbai MMR AI Role (Full-Time or Internship)',
    tier: 'mumbai',
    targetAudience: 'Mumbai / Navi Mumbai / Thane / Pune MMR tech companies & startups',
    subject: 'Opportunity in AI Role - Ketan Tiwari - {{company}}',
    body: `Dear {{company}} Team,

I hope you are doing well.

I am writing to express my strong interest in joining {{company}} for an AI-based role—either a full-time position or an internship opportunity—with the objective of contributing directly to your AI team.

Having completed my B.Tech in Computer Science in 2026 from Mumbai, I bring hands-on internship experience from Halliburton, Sapphire Infocom, and ONGC, working directly on practical AI and engineering deliverables.

Based in Mumbai, I am available to join immediately for either a full-time AI role or an AI internship.

Please find my updated resume attached. I would welcome a brief 10–15 minute conversation.

Thank you for your time and consideration.

Best regards,
Ketan Tiwari
tiwariketan045@gmail.com`,
    resumePath: RESUME_2026_TECH,
    resumeSourceFile: 'Ketan_Resume_2026_Tech.pdf',
    resumeAttachmentFilename: 'Ketan_Tiwari_Resume.pdf'
  },

  india_tech: {
    id: 'india_tech',
    name: 'All India AI Role (Full-Time or Internship)',
    tier: 'india_tech',
    targetAudience: 'All Indian companies, tech hubs, and Indian Remote',
    subject: 'Opportunity in AI Role - Ketan Tiwari - {{company}}',
    body: `Dear {{company}} Talent Team,

I hope you are doing well.

I am writing to express my strong interest in joining {{company}} for an AI-based role—either a full-time position or an internship opportunity—with the objective of driving immediate impact on your AI initiatives.

Having completed my B.Tech in Computer Science in 2026, I bring hands-on internship experience from Halliburton, Sapphire Infocom, and ONGC, contributing directly to real-world AI and engineering deliverables.

I am available to start immediately for either a full-time AI role or an AI internship.

Please find my updated resume attached. I would welcome 10–15 minutes for a brief introductory conversation.

Thank you for your time and consideration.

Best regards,
Ketan Tiwari
tiwariketan045@gmail.com`,
    resumePath: RESUME_2026_TECH,
    resumeSourceFile: 'Ketan_Resume_2026_Tech.pdf',
    resumeAttachmentFilename: 'Ketan_Tiwari_Resume.pdf'
  },

  foreign_remote: {
    id: 'foreign_remote',
    name: 'Foreign & Global Remote AI Role (Full-Time or Internship)',
    tier: 'foreign',
    targetAudience: 'US, UK, Europe, APAC, Worldwide Remote',
    subject: 'Opportunity in AI Role - Ketan Tiwari - {{company}}',
    body: `Dear {{company}} Talent Team,

I hope you are doing well.

I am writing to express my strong interest in joining {{company}} for an AI-based role—either a full-time position or an internship opportunity—with the objective of driving immediate impact on your AI team.

Having completed my B.Tech in Computer Science in 2026, I bring hands-on internship experience from Halliburton, Sapphire Infocom, and ONGC, contributing directly to production AI and engineering deliverables.

I am available immediately in a remote capacity for either a full-time AI role or an AI internship, with full flexibility to work in your team's time zone.

Please find my updated resume attached. I would welcome 10–15 minutes for a brief introductory conversation.

Thank you for your time and consideration.

Best regards,
Ketan Tiwari
tiwariketan045@gmail.com`,
    resumePath: RESUME_2026_TECH,
    resumeSourceFile: 'Ketan_Resume_2026_Tech.pdf',
    resumeAttachmentFilename: 'Ketan_Tiwari_TECH.pdf'
  }
};

deepFreeze(FROZEN_TEMPLATES);

function getFrozenTemplate(tier) {
  if (tier === 'mumbai') {
    return FROZEN_TEMPLATES.mumbai_internship;
  }
  if (tier === 'foreign') {
    return FROZEN_TEMPLATES.foreign_remote;
  }
  return FROZEN_TEMPLATES.india_tech;
}

module.exports = {
  FROZEN_TEMPLATES,
  getFrozenTemplate,
  RESUME_2027_INTERN,
  RESUME_2026_TECH
};
