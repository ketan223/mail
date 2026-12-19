/**
 * Location Router & Candidate Profile Classifier
 * 
 * ============================================================================
 * 🔒 FROZEN - TIED TO backend/config/frozen_templates.js
 * DO NOT MODIFY TEMPLATES, SUBJECTS, OR RESUME MAPPINGS HERE.
 * All outreach content is locked and immutable.
 * ============================================================================
 * 
 * Implements strict 3-tier routing:
 * Tier 1: Mumbai, Pune & Maharashtra (Internship Pitch + Ketan_Resume_2027_Intern.pdf)
 * Tier 2: All remaining Indian companies (Internship Pitch + Ketan_Resume_2027_Intern.pdf)
 * Tier 3: Foreign & Global Remote (Full-Time Remote Pitch with Timezone + Ketan_Resume_2026_Tech.pdf)
 */

const path = require('path');
const {
  FROZEN_TEMPLATES,
  getFrozenTemplate,
  RESUME_2027_INTERN,
  RESUME_2026_TECH
} = require('../config/frozen_templates');

const { profileCompany } = require('./companyProfiler');

const DATA_DIR = path.join(__dirname, '..', 'data');

// Re-export immutable templates
const MUMBAI_INTERNSHIP_SUBJECT_TEMPLATE = FROZEN_TEMPLATES.mumbai_internship.subject;
const MUMBAI_INTERNSHIP_MESSAGE_TEMPLATE = FROZEN_TEMPLATES.mumbai_internship.body;
const INDIAN_REMOTE_SUBJECT_TEMPLATE = FROZEN_TEMPLATES.india_tech.subject;
const INDIAN_REMOTE_MESSAGE_TEMPLATE = FROZEN_TEMPLATES.india_tech.body;
const FOREIGN_SUBJECT_TEMPLATE = FROZEN_TEMPLATES.foreign_remote.subject;
const FOREIGN_MESSAGE_TEMPLATE = FROZEN_TEMPLATES.foreign_remote.body;

// Curated Mumbai & Pune MMR tech companies
const MUMBAI_PUNE_COMPANIES = new Set([
  'zepto', 'zeptonow', 'bookmyshow', 'nykaa', 'pharmeasy', 'upstox', 'angel one',
  'angel broking', 'haptik', 'clevertap', 'browserstack', 'frappe', 'pepperfry',
  'justdial', 'turtlemint', 'billdesk', 'cartrade', 'purplle', 'eruditus',
  'lead school', 'gupshup', 'dream11', 'games24x7', 'nazara', 'nazara technologies',
  'rebel foods', 'curefit mumbai', 'toppr', 'shaadi.com', 'people interactive',
  'tata 1mg mumbai', 'fynd', 'jio', 'jiocinema', 'reliance', 'reliance retail',
  'reliance jio', 'viacom18', 'hotstar mumbai', 'disney star', 'sony liv', 'zee',
  'tata digital', 'tata neu', 'tata consultancy services', 'tcs', 'l&t', 'lti',
  'ltimindtree', 'l&t infotech', 'fractal', 'fractal analytics', 'ugam',
  'quantiphi', 'course5 intelligence', 'general mills mumbai', 'morgan stanley mumbai',
  'jpmorgan chase mumbai', 'nomura', 'nomura mumbai', 'barclays pune', 'credit suisse pune',
  'deutsche bank pune', 'ubs pune', 'citi pune', 'bny mellon pune', 'hsbc pune',
  'kotak mahindra', 'kotak mahindra bank', 'kotak securities', 'axis bank', 'icici bank',
  'icici securities', 'hdfc bank', 'hdfc securities', 'idfc first bank', 'indusind bank',
  'yes bank', 'rbl bank', 'sbi capital', 'motilal oswal', 'edelweiss', 'iifl',
  'bajaj finserv', 'bajaj finance', 'kpit', 'kpit technologies', 'persistent',
  'persistent systems', 'cybage', 'zensar', 'zensar technologies', 'quick heal',
  'mindstix', 'icertis', 'pubmatic', 'veritas', 'druva', 'bmc software',
  'firstcry', 'elasticrun', 'agrostar', 'bharatpe mumbai', 'groww mumbai', 'tata motors',
  'tata cliq', 'tatacliq', 'swym', 'crawly', 'credenc', 'furlenco mumbai', 'krixi',
  'krixi corp', 'krixi information technology'
]);

// Domains known to be Mumbai/Pune/Maharashtra headquarters or primary engineering centers
const MUMBAI_PUNE_DOMAINS = new Set([
  'zeptonow.com', 'zepto.com', 'bookmyshow.com', 'nykaa.com', 'pharmeasy.in',
  'upstox.com', 'haptik.ai', 'clevertap.com', 'browserstack.com', 'frappe.io',
  'frappe.com', 'pepperfry.com', 'justdial.com', 'turtlemint.com', 'billdesk.com',
  'cartrade.com', 'purplle.com', 'eruditus.com', 'gupshup.io', 'dream11.com',
  'games24x7.com', 'nazara.com', 'rebelfoods.com', 'fynd.com', 'jio.com',
  'tatadigital.com', 'fractal.ai', 'quantiphi.com', 'icertis.com', 'druva.com',
  'pubmatic.com', 'firstcry.com', 'elasticrun.com', 'agrostar.in', 'persistent.com',
  'cybage.com', 'zensar.com', 'quickheal.co.in', 'kpit.com', 'krixi.com'
]);

// Localities, Suburbs & Cities across Mumbai, Pune & all of Maharashtra
const MUMBAI_PUNE_GEO_REGEX = /\b(mumbai|bombay|navi mumbai|thane|maharashtra|maharastra|mh|konkan|vidarbha|marathwada|mmr|andheri|bandra|bkc|powai|worli|malad|goregaon|dadar|kurla|lower parel|parel|prabhadevi|nariman point|colaba|fort|churchgate|chembur|ghatkopar|vikhroli|kanjurmarg|bhandup|mulund|borivali|kandivali|dahisar|jogeshwari|santacruz|vile parle|juhu|chandivali|marol|seepz|wadala|sion|matunga|byculla|kalamboli|kharghar|kamothe|nerul|sanpada|vashi|turbhe|koparkhairane|ghansoli|airoli|rabale|mahape|belapur|panvel|taloja|ulwe|mira road|bhayandar|vasai|virar|nalasopara|palghar|boisar|dombivli|kalyan|ulhasnagar|ambernath|badlapur|bhiwandi|karjat|alibag|raigad|pune|poona|hinjewadi|hinjawadi|wakad|baner|balewadi|kharadi|viman nagar|magarpatta|hadapsar|kothrud|pimpri|chinchwad|pcmc|shivajinagar|shivaji nagar|aundh|bavdhan|pashan|yerwada|kalyani nagar|koregaon park|sinhgad|anand nagar|hingne|katraj|kondhwa|undri|wagholi|lohegaon|chakan|talegaon|lonavala|baramati|narhe|warje|mundhwa|bhosari|nigdi|akurdi|ravet|tathawade|punawale|nagpur|mihan|nashik|nasik|aurangabad|chhatrapati sambhajinagar|sambhajinagar|kolhapur|solapur|satara|sangli|amravati|akola|latur|jalgaon|ahmednagar|ahilyanagar|nanded|dhule|wardha|yavatmal|chandrapur|beed|parbhani|jalna|osmanabad|dharashiv|ratnagiri|sindhudurg|gondia|bhandara|gadchiroli|washim|buldhana|hingoli|nandurbar)\b/i;

// Foreign TLDs and Indicators
const FOREIGN_TLD_REGEX = /\.(uk|co\.uk|org\.uk|de|fr|ca|au|com\.au|sg|com\.sg|nl|se|ch|ie|nz|jp|kr|il|es|it|no|dk|fi|pl|cz|at|be|ru|br|za|ae)$/i;

const FOREIGN_GEO_REGEX = /\b(usa|united states|uk|united kingdom|great britain|london|europe|germany|berlin|munich|frankfurt|france|paris|canada|toronto|vancouver|montreal|singapore|australia|sydney|melbourne|san francisco|sf bay|bay area|silicon valley|new york|nyc|seattle|austin|boston|chicago|los angeles|denver|atlanta|amsterdam|dublin|zurich|stockholm|tel aviv|tokyo|seoul|remote us|us tech|emea|latam|apac)\b/i;

const FOREIGN_COMPANIES = new Set([
  'stripe', 'openai', 'anthropic', 'vercel', 'supabase', 'linear', 'notion', 'figma',
  'retool', 'datadog', 'snowflake', 'databricks', 'cloudflare', 'github', 'gitlab',
  'docker', 'hashicorp', 'twilio', 'palantir', 'scale ai', 'cohere', 'perplexity',
  'mistral', 'hugging face', 'weights & biases', 'wandb', 'pinecone', 'weaviate',
  'qdrant', 'chroma', 'langchain', 'llamaindex', 'midjourney', 'stability ai',
  'replicate', 'modal', 'together ai', 'anyscale', 'runpod', 'lambda labs', 'cursor',
  'anysphere', 'replit', 'railway', 'render', 'fly.io', 'neon', 'planetscale',
  'turso', 'prisma', 'temporal', 'inngest', 'posthog', 'mixpanel', 'segment',
  'amplitude', 'launchdarkly', 'sentry', 'grafana', 'dynatrace', 'new relic',
  'airtable', 'coda', 'asana', 'clickup', 'loom', 'miro', 'canva'
]);

// Non-Mumbai Indian tech hubs & states
const INDIAN_TECH_HUBS_REGEX = /\b(bangalore|bengaluru|hyderabad|delhi|new delhi|ncr|gurgaon|gurugram|noida|greater noida|faridabad|ghaziabad|chennai|madras|kolkata|calcutta|ahmedabad|jaipur|indore|chandigarh|mohali|kochi|cochin|trivandrum|thiruvananthapuram|coimbatore|bhubaneswar|lucknow|mangalore|mysore|surat|vadodara|karnataka|telangana|tamil nadu|haryana|uttar pradesh|gujarat|kerala|india)\b/i;

/**
 * Classifies a lead into one of three distinct outreach tiers.
 * 
 * @param {Object} lead - The lead candidate object
 * @returns {Object} Full routing specification including templates, resume file, and region quota
 */
function classifyLead(lead) {
  if (!lead) {
    const frozen = FROZEN_TEMPLATES.india_tech;
    return {
      tier: 'india_tech',
      region: 'india',
      resumePath: frozen.resumePath,
      resumeFilename: frozen.resumeAttachmentFilename,
      subjectTemplate: frozen.subject,
      messageTemplate: frozen.body,
      pitchDescription: frozen.name
    };
  }

  // Fast-path: Return memoized classification if already computed
  if (lead._classification) {
    return lead._classification;
  }

  const email = (lead.email || '').toLowerCase().trim();
  const emailDomain = (email.split('@')[1] || '').toLowerCase().trim();
  const leadDomain = (lead.domain || '').toLowerCase().trim();
  const domain = leadDomain || emailDomain;
  const company = (lead.company || '').toLowerCase().trim();
  const type = (lead.type || '').toLowerCase().trim();
  const sourceDoc = (lead.sourceDoc || '').toLowerCase().trim();
  const location = (lead.location || lead.city || '').toLowerCase().trim();
  const state = (lead.state || lead.address || lead.headquarters || lead.hq || '').toLowerCase().trim();
  const extraMeta = (lead.sourceUrl || lead.url || lead.notes || lead.description || '').toLowerCase().trim();

  const combinedMeta = `${company} ${type} ${sourceDoc} ${location} ${state} ${extraMeta}`;

  let geoTier = 'india_tech';
  let geoRegion = 'india';

  // STEP 1: Foreign Identification
  let isForeign = false;
  if (lead.region === 'foreign') {
    isForeign = true;
  } else if (FOREIGN_TLD_REGEX.test(emailDomain) || FOREIGN_TLD_REGEX.test(leadDomain)) {
    isForeign = true;
  } else if (FOREIGN_COMPANIES.has(company)) {
    isForeign = true;
  } else if (FOREIGN_GEO_REGEX.test(combinedMeta)) {
    isForeign = true;
  } else if (sourceDoc.includes('foreign') || type.includes('foreign') || sourceDoc.includes('global')) {
    isForeign = true;
  }

  if (isForeign) {
    geoTier = 'foreign';
    geoRegion = 'foreign';
  } else {
    // STEP 2: Mumbai & Pune MMR Identification
    let isMumbaiPune = false;
    if (lead.region === 'mumbai') {
      isMumbaiPune = true;
    } else if (MUMBAI_PUNE_COMPANIES.has(company)) {
      isMumbaiPune = true;
    } else if (MUMBAI_PUNE_DOMAINS.has(domain)) {
      isMumbaiPune = true;
    } else if (MUMBAI_PUNE_GEO_REGEX.test(combinedMeta)) {
      isMumbaiPune = true;
    }

    if (isMumbaiPune) {
      geoTier = 'mumbai';
      geoRegion = 'india';
    } else {
      // STEP 3: Non-Mumbai Indian Tech Hubs & General Indian Companies
      geoTier = 'india_tech';
      geoRegion = 'india';
    }
  }

  // STEP 4: Lock into Frozen Master Template & Resume
  const frozen = getFrozenTemplate(geoTier);

  const result = {
    tier: geoTier,
    region: geoRegion,
    roleFocus: 'tech',
    pitchRoleTitle: geoTier === 'mumbai' ? 'AI / Software Engineering Intern' : (geoTier === 'foreign' ? 'AI / Software Engineer (Remote)' : 'AI / Software Engineer'),
    inferredIndustry: 'AI & Software Engineering',
    compensationEstimate: '',
    compensationSource: 'market_aligned',
    resumePath: frozen.resumePath,
    resumeFilename: frozen.resumeAttachmentFilename,
    subjectTemplate: frozen.subject,
    messageTemplate: frozen.body,
    pitchDescription: frozen.name,
    intelSummary: `Lead: ${company || domain} | Tier: ${frozen.name} | Resume: ${frozen.resumeAttachmentFilename}`
  };

  // Memoize classification for zero-cost subsequent checks
  lead._classification = result;
  return result;
}

module.exports = {
  classifyLead,
  profileCompany,
  MUMBAI_PUNE_COMPANIES,
  MUMBAI_PUNE_DOMAINS,
  MUMBAI_INTERNSHIP_SUBJECT_TEMPLATE,
  MUMBAI_INTERNSHIP_MESSAGE_TEMPLATE,
  INDIAN_REMOTE_SUBJECT_TEMPLATE,
  INDIAN_REMOTE_MESSAGE_TEMPLATE,
  FOREIGN_SUBJECT_TEMPLATE,
  FOREIGN_MESSAGE_TEMPLATE,
  RESUME_2027_INTERN,
  RESUME_2026_TECH
};
