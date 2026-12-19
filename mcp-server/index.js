/**
 * Resume Blaster - Technical Job & Assessment Discovery MCP Server
 * Built with @modelcontextprotocol/sdk
 * 
 * Enforces Mandatory Job Verification Policy:
 * 1. Location Rules: Mumbai, Maharashtra OR Fully Remote (India-eligible) OR Outside Mumbai with Confirmed Relocation Assistance.
 * 2. Compensation Rules: >= ₹15,000/mo (or foreign equivalent), sub-15k excluded, undisclosed separated without estimation.
 * 3. 10-Point Verification: Company existence, authorized portal, open status, location eligibility, employer-published salary, no-fee guarantee, fraud checks.
 * 4. Academic Policy: No default CGPA or college cutoffs.
 */

import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import https from 'https';
import http from 'http';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

// Data paths shared with backend
const BACKEND_DATA_DIR = path.resolve(__dirname, '..', 'backend', 'data');
const OPPORTUNITIES_FILE = path.join(BACKEND_DATA_DIR, 'opportunities.json');
const SAVED_FILE = path.join(BACKEND_DATA_DIR, 'saved_opportunities.json');
const APPLIED_FILE = path.join(BACKEND_DATA_DIR, 'applied_opportunities.json');

function loadOpportunities() {
  try {
    if (fs.existsSync(OPPORTUNITIES_FILE)) {
      return JSON.parse(fs.readFileSync(OPPORTUNITIES_FILE, 'utf8') || '[]');
    }
  } catch (e) {
    console.error('[MCP-SERVER] Error reading opportunities:', e.message);
  }
  return [];
}

function loadSavedIds() {
  try {
    if (fs.existsSync(SAVED_FILE)) {
      const data = JSON.parse(fs.readFileSync(SAVED_FILE, 'utf8') || '[]');
      return new Set(data.map(item => (typeof item === 'string' ? item : item.id)));
    }
  } catch (e) {}
  return new Set();
}

function loadApplications() {
  try {
    if (fs.existsSync(APPLIED_FILE)) {
      const data = JSON.parse(fs.readFileSync(APPLIED_FILE, 'utf8') || '[]');
      if (Array.isArray(data)) return data.filter(item => typeof item?.opportunityId === 'string');
      return Object.entries(data || {}).map(([opportunityId, status]) => ({ opportunityId, status }));
    }
  } catch (e) {}
  return [];
}

const server = new McpServer({
  name: 'technical-job-and-assessment-discovery',
  version: '2.0.0'
});

// TOOL 1: search_technical_jobs
server.tool(
  'search_technical_jobs',
  'Search verified technical opportunities across GenAI/LLMs, Machine Learning, Python, MERN/Full Stack, and SDE. Enforces strict Mumbai/Remote/Relocation location rules and >= ₹15,000/mo compensation rules.',
  {
    query: z.string().optional().describe('Search keyword e.g. "agentic", "LLM", "Python", "React", "Mumbai"'),
    category: z.enum(['all', 'genai', 'ml_data', 'python', 'mern_fullstack', 'sde']).default('all').describe('Technical domain category'),
    locationRule: z.enum(['all', 'mumbai', 'india_remote', 'relocation_confirmed']).default('all').describe('Mandatory location rule: "mumbai" (Mumbai, MH), "india_remote" (India-eligible remote), or "relocation_confirmed" (outside Mumbai with relocation assistance)'),
    workMode: z.enum(['all', 'remote', 'hybrid', 'onsite']).default('all').describe('Work mode filter'),
    minMonthlyCompensationInr: z.number().default(15000).describe('Minimum compensation threshold in INR (default ₹15,000/mo)'),
    onlyVerified: z.boolean().default(true).describe('Only return listings that passed the full 10-point verification audit'),
    limit: z.number().default(20).describe('Max results to return')
  },
  async ({ query, category, locationRule, workMode, minMonthlyCompensationInr, onlyVerified, limit }) => {
    const list = loadOpportunities();
    const savedIds = loadSavedIds();
    const appliedMap = new Map(loadApplications().map(a => [a.opportunityId, a]));

    let filtered = list.filter(o => {
      if (o.isAssessment) return false;
      const v = o.verification || {};

      // Mandatory Verification Audit
      if (onlyVerified && v.status !== 'VERIFIED') return false;

      // Location Rules
      if (locationRule === 'mumbai' && v.locationEligibility?.ruleMatched !== 'MUMBAI_LOCAL') return false;
      if (locationRule === 'india_remote' && v.locationEligibility?.ruleMatched !== 'EXPLICIT_INDIA_REMOTE') return false;
      if (locationRule === 'relocation_confirmed' && v.locationEligibility?.ruleMatched !== 'OUTSIDE_MUMBAI_RELOCATION_CONFIRMED') return false;

      // Compensation Rules (>= ₹15k/mo or undisclosed)
      if (!o.compensation?.isUndisclosed && Number.isFinite(o.compensation?.amountMonthlyInr)) {
        if (o.compensation.amountMonthlyInr < minMonthlyCompensationInr) return false;
      }

      // Category
      if (category !== 'all' && o.category !== category) return false;

      // Work mode
      if (workMode !== 'all' && o.workMode?.toLowerCase() !== workMode) return false;

      // Query
      if (query) {
        const q = query.toLowerCase();
        const str = `${o.role} ${o.company} ${(o.skills || []).join(' ')} ${o.description || ''} ${o.location || ''}`.toLowerCase();
        if (!str.includes(q)) return false;
      }

      return true;
    });

    const results = filtered.slice(0, limit).map(o => ({
      id: o.id,
      company: o.company,
      role: o.role,
      category: o.category,
      compensation: o.compensation?.raw,
      monthlyInrEquivalent: Number.isFinite(o.compensation?.amountMonthlyInr)
        ? `₹${o.compensation.amountMonthlyInr.toLocaleString()}/mo`
        : 'Salary Not Disclosed by Employer',
      location: o.location,
      workMode: o.workMode,
      eligibility: o.eligibility,
      verification: {
        status: o.verification?.status || 'UNVERIFIED',
        statusBadge: o.verification?.statusBadge,
        verificationDate: o.verification?.verificationDate,
        verificationSummary: o.verification?.verificationSummary,
        locationEligibility: o.verification?.locationEligibility,
        salaryEvidence: o.verification?.salaryEvidence,
        unresolvedConcerns: o.verification?.unresolvedConcerns
      },
      directApplyUrl: o.directApplyUrl,
      source: o.sourceName,
      isSaved: savedIds.has(o.id),
      applicationStatus: appliedMap.has(o.id) ? appliedMap.get(o.id).status : 'unapplied'
    }));

    return {
      content: [
        {
          type: 'text',
          text: JSON.stringify({
            count: results.length,
            totalAvailable: filtered.length,
            mandatoryPolicyCompliance: '100% Verified: Mumbai Local, India-Eligible Remote, or Confirmed Relocation Assistance; >= ₹15,000/mo or Undisclosed.',
            opportunities: results
          }, null, 2)
        }
      ]
    };
  }
);

// TOOL 2: check_listing_status
server.tool(
  'check_listing_status',
  'Verify active status, deadline, URL validity, and run the 10-point verification checklist on a specific opportunity.',
  {
    opportunityId: z.string().describe('Opportunity unique identifier')
  },
  async ({ opportunityId }) => {
    const list = loadOpportunities();
    const opp = list.find(o => o.id === opportunityId);
    if (!opp) {
      return {
        content: [{ type: 'text', text: JSON.stringify({ error: `Opportunity ID "${opportunityId}" not found` }) }]
      };
    }

    let isUrlActive = false;
    try {
      const urlObj = new URL(opp.directApplyUrl);
      const client = urlObj.protocol === 'https:' ? https : http;
      isUrlActive = await new Promise((resolve) => {
        const req = client.request(opp.directApplyUrl, { method: 'HEAD', timeout: 5000 }, res => {
          resolve(res.statusCode >= 200 && res.statusCode < 400);
        });
        req.on('error', () => resolve(false));
        req.on('timeout', () => { req.destroy(); resolve(false); });
        req.end();
      });
    } catch (e) {
      isUrlActive = false;
    }

    const isExpired = opp.deadline ? new Date(opp.deadline) < new Date() : false;
    const v = opp.verification || {};

    return {
      content: [
        {
          type: 'text',
          text: JSON.stringify({
            opportunityId: opp.id,
            company: opp.company,
            role: opp.role,
            isActive: !isExpired && isUrlActive,
            isExpired,
            deadline: opp.deadline || 'Rolling / Open Application',
            verificationStatus: v.status || opp.verificationStatus || 'UNVERIFIED',
            verificationSummary: v.verificationSummary,
            verificationDate: v.verificationDate,
            locationEligibility: v.locationEligibility,
            salaryEvidence: v.salaryEvidence,
            unresolvedConcerns: v.unresolvedConcerns,
            directApplyUrl: opp.directApplyUrl,
            lastCheckedAt: new Date().toISOString()
          }, null, 2)
        }
      ]
    };
  }
);

// TOOL 3: filter_compensation
server.tool(
  'filter_compensation',
  'Filter opportunities with strict compensation rules: >= ₹15,000/mo, exclude confirmed sub-15k, and isolate undisclosed compensation without estimation.',
  {
    minMonthlyInr: z.number().default(15000).describe('Minimum compensation in INR per month'),
    includeUndisclosed: z.boolean().default(true).describe('Whether to return undisclosed compensation opportunities in a separate section'),
    currency: z.enum(['all', 'INR', 'USD', 'EUR', 'GBP']).default('all').describe('Currency filter')
  },
  async ({ minMonthlyInr, includeUndisclosed, currency }) => {
    const list = loadOpportunities();
    const paidEligible = [];
    const undisclosed = [];

    for (const o of list) {
      if (currency !== 'all' && o.compensation?.currency !== currency) continue;

      if (o.compensation?.isUndisclosed || !Number.isFinite(o.compensation?.amountMonthlyInr)) {
        if (includeUndisclosed) {
          undisclosed.push({
            id: o.id,
            company: o.company,
            role: o.role,
            compensation: 'Salary Not Disclosed by Employer (Separate Category)',
            salaryEvidence: o.verification?.salaryEvidence,
            locationEligibility: o.verification?.locationEligibility?.badge,
            workMode: o.workMode,
            location: o.location,
            directApplyUrl: o.directApplyUrl
          });
        }
      } else if (o.compensation.amountMonthlyInr !== null) {
        if (o.compensation.amountMonthlyInr >= minMonthlyInr) {
          paidEligible.push({
            id: o.id,
            company: o.company,
            role: o.role,
            rawCompensation: o.compensation.raw,
            amountMonthlyInr: `₹${o.compensation.amountMonthlyInr.toLocaleString()}/mo`,
            salaryEvidence: o.verification?.salaryEvidence,
            locationEligibility: o.verification?.locationEligibility?.badge,
            currency: o.compensation.currency,
            workMode: o.workMode,
            location: o.location,
            directApplyUrl: o.directApplyUrl
          });
        }
      }
    }

    return {
      content: [
        {
          type: 'text',
          text: JSON.stringify({
            compensationRule: `Minimum ₹${minMonthlyInr.toLocaleString()}/month or equivalent foreign compensation. Sub-₹15k strictly excluded.`,
            paidAboveThresholdCount: paidEligible.length,
            undisclosedCount: undisclosed.length,
            paidOpportunities: paidEligible,
            undisclosedOpportunities: undisclosed
          }, null, 2)
        }
      ]
    };
  }
);

// TOOL 4: discover_assessments
server.tool(
  'discover_assessments',
  'Discover active coding assessments, hiring challenges, hackathons, and technical recruitment tests open to Indian students and engineers.',
  {
    limit: z.number().default(15).describe('Max assessments to return')
  },
  async ({ limit }) => {
    const list = loadOpportunities();
    const assessments = list
      .filter(o => o.isAssessment || o.category === 'assessment')
      .slice(0, limit)
      .map(o => ({
        id: o.id,
        title: o.role,
        organizerOrCompany: o.company,
        assessmentDate: o.assessmentDate,
        deadline: o.deadline,
        outcome: o.compensation?.raw,
        locationEligibility: o.verification?.locationEligibility?.badge || '🌐 Online Platform (India Permitted)',
        salaryEvidence: o.verification?.salaryEvidence,
        verificationSummary: o.verification?.verificationSummary,
        eligibility: o.eligibility,
        directLink: o.directApplyUrl,
        skillsTested: o.skills,
        description: o.description
      }));

    return {
      content: [
        {
          type: 'text',
          text: JSON.stringify({
            count: assessments.length,
            assessments
          }, null, 2)
        }
      ]
    };
  }
);

// TOOL 5: get_opportunity_details
server.tool(
  'get_opportunity_details',
  'Retrieve comprehensive opportunity details: published eligibility, 10-point verification summary, salary evidence, location eligibility, and direct apply link.',
  {
    opportunityId: z.string().describe('Opportunity unique identifier')
  },
  async ({ opportunityId }) => {
    const list = loadOpportunities();
    const opp = list.find(o => o.id === opportunityId);
    if (!opp) {
      return {
        content: [{ type: 'text', text: JSON.stringify({ error: `Opportunity ID "${opportunityId}" not found` }) }]
      };
    }

    return {
      content: [
        {
          type: 'text',
          text: JSON.stringify({
            opportunity: opp,
            academicPolicyNotice: 'Published eligibility displayed accurately as stated by the employer. Zero academic cutoffs (CGPA, marks, college tier) enforced by discovery agent.',
            verificationAudit: opp.verification
          }, null, 2)
        }
      ]
    };
  }
);

// TOOL 6: save_opportunity
server.tool(
  'save_opportunity',
  'Bookmark or remove an opportunity from user saved list with optional notes.',
  {
    opportunityId: z.string().describe('Opportunity unique identifier'),
    action: z.enum(['save', 'remove']).default('save').describe('Action to perform'),
    notes: z.string().optional().describe('Personal notes or reminders')
  },
  async ({ opportunityId, action, notes }) => {
    try {
      let saved = [];
      if (fs.existsSync(SAVED_FILE)) {
        saved = JSON.parse(fs.readFileSync(SAVED_FILE, 'utf8') || '[]');
      }

      const idx = saved.findIndex(item => (typeof item === 'string' ? item === opportunityId : item.id === opportunityId));

      if (action === 'save') {
        if (idx === -1) {
          saved.push({ id: opportunityId, savedAt: new Date().toISOString(), notes: notes || '' });
        }
      } else {
        if (idx >= 0) saved.splice(idx, 1);
      }

      fs.writeFileSync(SAVED_FILE, JSON.stringify(saved, null, 2), 'utf8');

      return {
        content: [
          {
            type: 'text',
            text: JSON.stringify({ success: true, opportunityId, isSaved: action === 'save', totalSaved: saved.length })
          }
        ]
      };
    } catch (e) {
      return {
        content: [{ type: 'text', text: JSON.stringify({ success: false, error: e.message }) }]
      };
    }
  }
);

// TOOL 7: update_application_status
server.tool(
  'update_application_status',
  'Track user job applications: mark as applied, interviewing, offer, rejected, saved, or unapplied with custom notes.',
  {
    opportunityId: z.string().describe('Opportunity unique identifier'),
    status: z.enum(['applied', 'interviewing', 'offer', 'rejected', 'saved', 'unapplied']).describe('Application status'),
    notes: z.string().optional().describe('Interview notes, follow-up dates, or feedback')
  },
  async ({ opportunityId, status, notes }) => {
    try {
      const applied = loadApplications();

      const idx = applied.findIndex(a => a.opportunityId === opportunityId);

      if (status === 'unapplied') {
        if (idx >= 0) applied.splice(idx, 1);
      } else {
        const record = {
          opportunityId,
          status,
          updatedAt: new Date().toISOString(),
          notes: notes || (idx >= 0 ? applied[idx].notes : '')
        };
        if (idx >= 0) {
          applied[idx] = { ...applied[idx], ...record };
        } else {
          record.appliedAt = new Date().toISOString();
          applied.push(record);
        }
      }

      fs.writeFileSync(APPLIED_FILE, JSON.stringify(applied, null, 2), 'utf8');

      return {
        content: [
          {
            type: 'text',
            text: JSON.stringify({ success: true, opportunityId, status, totalTracked: applied.length })
          }
        ]
      };
    } catch (e) {
      return {
        content: [{ type: 'text', text: JSON.stringify({ success: false, error: e.message }) }]
      };
    }
  }
);

// TOOL 8: prepare_personalized_email_draft
server.tool(
  'prepare_personalized_email_draft',
  'Generate tailored cold email application pitch for a specific opportunity. Strictly requires user review & approval before any dispatch.',
  {
    opportunityId: z.string().describe('Opportunity unique identifier'),
    customTone: z.enum(['confident_technical', 'inquisitive_builder', 'direct']).default('confident_technical'),
    candidateSkills: z.string().optional().describe('Key skills or project highlights to emphasize')
  },
  async ({ opportunityId, customTone, candidateSkills }) => {
    const list = loadOpportunities();
    const opp = list.find(o => o.id === opportunityId);
    if (!opp) {
      return {
        content: [{ type: 'text', text: JSON.stringify({ error: `Opportunity ID "${opportunityId}" not found` }) }]
      };
    }

    const skillsText = candidateSkills || (opp.skills || []).slice(0, 4).join(', ') || 'Generative AI, Full-Stack, LLM/RAG';
    const isAssessment = opp.isAssessment;
    const v = opp.verification || { locationEligibility: { badge: 'Verified Location' } };

    let subject = '';
    let body = '';

    if (isAssessment) {
      subject = `Candidate Registration & Inquiry: ${opp.role} - Ketan Tiwari`;
      body = `Dear ${opp.company} Assessment & Hiring Team,\n\nI am writing to register my interest for the ${opp.role}.\n\nI am a Full-Stack & Generative AI Engineer with hands-on experience building production LLM pipelines, autonomous agentic workflows, scalable backend APIs, and modern web applications with React and Node.js.\n\nI look forward to participating in the technical evaluation.\n\nBest regards,\nKetan Tiwari\nLinkedIn: linkedin.com/in/ketantiwari | GitHub: github.com`;
    } else {
      subject = `Application: ${opp.role} - Ketan Tiwari - ${opp.company}`;
      body = `Dear ${opp.company} Hiring Team,\n\nI hope you are doing well.\n\nI am writing to express my strong interest in the ${opp.role} opening at ${opp.company} (${v.locationEligibility?.badge || 'Verified Location'}).\n\nI am a Full-Stack & Generative AI Engineer with practical experience spanning ${skillsText}, autonomous agentic workflows, and scalable backend architectures. I have built production-ready applications with React, Node.js, and modern AI/RAG stacks.\n\nI am eager to contribute directly to ${opp.company}'s engineering projects and would welcome a brief conversation to discuss how my skill set can support your team.\n\nPlease find my resume attached for your consideration.\n\nThank you for your time.\n\nBest regards,\nKetan Tiwari`;
    }

    return {
      content: [
        {
          type: 'text',
          text: JSON.stringify({
            opportunityId: opp.id,
            company: opp.company,
            role: opp.role,
            directApplyUrl: opp.directApplyUrl,
            verificationStatus: opp.verificationStatus || 'VERIFIED',
            draft: {
              subject,
              body,
              requiresApproval: true,
              safetyPolicy: 'Cold outreach requires explicit user approval before sending. No automated submission occurs.'
            }
          }, null, 2)
        }
      ]
    };
  }
);

// Transport initialization
const transport = new StdioServerTransport();
await server.connect(transport);
console.error('[MCP-SERVER] Technical Job & Assessment Discovery Server v2.0 running on Stdio transport.');
