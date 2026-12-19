/**
 * Robust Email Classifier for Technical Recruitment Outreach
 * Classifies recruiter responses into clear categories with confidence scores and reasoning.
 */

const CATEGORIES = {
  INTERVIEW: {
    category: 'genuine',
    classification: 'Interview Invitation',
    tag: '🎯 Interview Invitation',
    tagType: 'accent',
    priority: 'HIGH - Action Needed',
    confidence: 0.95
  },
  ASSESSMENT: {
    category: 'genuine',
    classification: 'Assessment / Coding Test',
    tag: '🏆 Assessment / Coding Test',
    tagType: 'accent',
    priority: 'HIGH - Action Needed',
    confidence: 0.92
  },
  CTC_INFO: {
    category: 'genuine',
    classification: 'Request for Information',
    tag: '📋 CTC & Resume Details Requested',
    tagType: 'success',
    priority: 'HIGH - Action Needed',
    confidence: 0.88
  },
  RECRUITER_DIRECT: {
    category: 'genuine',
    classification: 'Recruiter Follow-up',
    tag: '💬 Direct Recruiter Response',
    tagType: 'success',
    priority: 'Medium',
    confidence: 0.85
  },
  OFFER: {
    category: 'genuine',
    classification: 'Offer or Next Round',
    tag: '🎉 Offer / Next Round',
    tagType: 'accent',
    priority: 'HIGH - Action Needed',
    confidence: 0.96
  },
  AUTO_ACK: {
    category: 'automated',
    classification: 'Application Received',
    tag: '🤖 Application Received',
    tagType: 'info',
    priority: 'Low',
    confidence: 0.90
  },
  TICKET_ACK: {
    category: 'automated',
    classification: 'Automated Acknowledgement',
    tag: '🎫 Support Ticket Ack',
    tagType: 'info',
    priority: 'Low',
    confidence: 0.95
  },
  OUT_OF_OFFICE: {
    category: 'automated',
    classification: 'Out of Office',
    tag: '🌴 Out of Office',
    tagType: 'info',
    priority: 'None',
    confidence: 0.98
  },
  REJECTION: {
    category: 'automated',
    classification: 'Rejection / Kept on File',
    tag: '⚠️ No Openings / Kept on File',
    tagType: 'warning',
    priority: 'None',
    confidence: 0.92
  },
  BOUNCE: {
    category: 'bounce',
    classification: 'Bounce or Delivery Failure',
    tag: '🛑 Delivery Failure',
    tagType: 'danger',
    priority: 'None',
    confidence: 0.99
  },
  NEEDS_REVIEW: {
    category: 'genuine',
    classification: 'Other / Needs Review',
    tag: '🔍 Needs Review',
    tagType: 'info',
    priority: 'Low',
    confidence: 0.60
  }
};

/**
 * Classify an email based on headers, sender, subject, and body text
 */
function classifyEmailResponse({ fromRaw, senderEmail, subject, bodyText, bodySnippet }) {
  const emailLower = (senderEmail || '').toLowerCase();
  const fromLower = (fromRaw || '').toLowerCase();
  const subjectLower = (subject || '').toLowerCase();
  const textLower = ((bodySnippet || '') + ' ' + (bodyText || '')).toLowerCase();
  const combined = `${subjectLower} ${textLower}`;

  // 1. Delivery Failure / Bounce / NDR
  const isBounce = /mailer-daemon|postmaster|delivery\s*subsystem|mail\s*delivery\s*system|microsoftexchange|failure\s*notice/i.test(fromLower) ||
                   /delivery\s*has\s*failed|failure|undelivered|undeliverable|could\s*not\s*deliver|security\s*alert|couldn['’]?t\s*be\s*delivered/i.test(subjectLower) ||
                   /recipient\s*address\s*rejected|access\s*denied|550\s*5\.[14]\.[10]|user\s*unknown|mailbox\s*unavailable|wasn['’]?t\s*found\s*at/i.test(textLower);

  if (isBounce) {
    return { ...CATEGORIES.BOUNCE, reason: 'Inbound delivery failure or NDR bounce detected' };
  }

  // 2. Out of Office
  if (/out\s+of\s+office|on\s+leave|away\s+from\s+(my\s+)?desk|annual\s+leave|holiday\s+until|vacation\s+until/i.test(combined)) {
    return { ...CATEGORIES.OUT_OF_OFFICE, reason: 'Sender auto-reply indicating absence from office' };
  }

  // 3. Rejection / No Openings
  if (/regret\s+to\s+inform|not\s+moving\s+forward|not\s+considering|pursuing\s+other\s+candidates|keep\s+your\s+(resume|profile|cv)\s+on\s+file|no\s+openings?\s+(at\s+this\s+time|matching|suitable|currently)|position\s+has\s+been\s+filled|not\s+hiring\s+for\s+this\s+role/i.test(combined)) {
    return { ...CATEGORIES.REJECTION, reason: 'Status notification of no active openings or position closed' };
  }

  // 4. Offer Letter or Final Next Round
  if (/we\s+are\s+(pleased|delighted|thrilled)\s+to\s+offer|offer\s+letter|job\s+offer|compensation\s+breakup|congratulations\s+on\s+your\s+offer/i.test(combined)) {
    return { ...CATEGORIES.OFFER, reason: 'Formal offer or final advancement communication' };
  }

  // 5. Explicit Interview Invitation
  if (/schedule\s*a\s*(call|meeting|interview|discussion)|availability\s*for\s*(a\s*)?(call|meeting|interview|chat)|invitation\s*to\s*interview|interview\s*invitation|meet\.google\.com|zoom\.us\/j|calendly\.com|teams\.microsoft\.com\/l\/meetup|technical\s*(interview|round\s*[123])/i.test(combined)) {
    return { ...CATEGORIES.INTERVIEW, reason: 'Recruiter requesting interview scheduling or sharing meeting link' };
  }

  // 6. Assessment / Coding Challenge
  if (/assessment|coding\s*(test|challenge)|technical\s*(test|task|assignment)|hackerrank\.com|leetcode\.com|codility\.com|glider\.ai|testgorilla\.com|take-home\s*task/i.test(combined)) {
    return { ...CATEGORIES.ASSESSMENT, reason: 'Technical coding test, hackathon, or assessment link delivered' };
  }

  // 7. CTC & Resume Details Requested
  if (/share\s*your\s*(updated\s*)?(cv|resume)|current\s*ctc|expected\s*ctc|notice\s*period|current\s*location|years\s*of\s*experience|fill\s*(in\s*)?the\s*form/i.test(combined)) {
    return { ...CATEGORIES.CTC_INFO, reason: 'Recruiter explicitly requesting salary/CTC expectations and updated resume' };
  }

  // 8. Support Ticket System (Jira, Zendesk, Freshdesk, Atlassian)
  const isTicketSystem = /atlassian\.net|zendesk\.com|freshdesk\.com|canned\.response/i.test(emailLower) ||
                         /##-\s*please type your reply above this line\s*-##|—-—-—-—\s*reply above this line/i.test(textLower) ||
                         /powered by jira service management|your request\s*\(\d+\)\s*has been received/i.test(textLower);

  if (isTicketSystem) {
    return { ...CATEGORIES.TICKET_ACK, reason: 'Automated ticket tracking confirmation (Atlassian/Zendesk/Freshdesk)' };
  }

  // 9. Standard ATS / System Auto-Acknowledgment
  const isAtsSystem = /no[-_]?reply|greenhouse\.io|lever\.co|myworkday|bamboohr|smartrecruiters/i.test(emailLower) ||
                      /auto[-_ ]?reply|automatic[-_ ]?reply|auto[-_ ]?response/i.test(subjectLower) ||
                      /thank(s)?\s*(you)?\s*(very\s*much\s*)?for\s*(showing\s*)?(your\s*)?(interest|email|application|applying|reaching\s*out|writing\s*to)/i.test(combined) ||
                      /we\s*(have\s*)?received\s*(your\s*)?(application|email|cv|resume)/i.test(combined) ||
                      /this\s*is\s*an\s*auto(mated)?/i.test(combined);

  if (isAtsSystem) {
    return { ...CATEGORIES.AUTO_ACK, reason: 'Standard automated application submission confirmation' };
  }

  // 10. Direct Recruiter Response (Human mail)
  if (!emailLower.includes('noreply') && !emailLower.includes('no-reply') && !emailLower.includes('notification')) {
    return { ...CATEGORIES.RECRUITER_DIRECT, reason: 'Personal mailbox reply from recruiter or engineering team' };
  }

  // 11. Fallback
  return { ...CATEGORIES.NEEDS_REVIEW, reason: 'Inquiry received, manual review recommended' };
}

module.exports = {
  CATEGORIES,
  classifyEmailResponse
};
