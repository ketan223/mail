const fs = require('node:fs');
const path = require('node:path');
const https = require('node:https');

// Company board identifiers are discovery seeds. Listings are fetched from the
// official public ATS feeds on every scan.
const seeds = [
  ['lever', 'clevertap', 'CleverTap'], ['lever', 'zeta', 'Zeta'],
  ['lever', 'dreamsports', 'Dream Sports'], ['lever', 'upstox', 'Upstox'],
  ['lever', 'nielsen', 'Nielsen'], ['lever', 'gupshup', 'Gupshup'],
  ['lever', 'browserstack', 'BrowserStack'], ['greenhouse', 'browserstack', 'BrowserStack'],
  ['greenhouse', 'razorpay', 'Razorpay'], ['greenhouse', 'databricks', 'Databricks'],
  ['greenhouse', 'stripe', 'Stripe'], ['greenhouse', 'cloudflare', 'Cloudflare'],
  ['greenhouse', 'speechify', 'Speechify'], ['greenhouse', 'rubrik', 'Rubrik'],
  ['greenhouse', 'mongodb', 'MongoDB'], ['greenhouse', 'meesho', 'Meesho'],
  ['greenhouse', 'zeta', 'Zeta'], ['ashby', 'groww', 'Groww'],
  ['smartrecruiters', 'NielsenIQ', 'NielsenIQ'], ['smartrecruiters', 'PublicisGroupe', 'Publicis Groupe'],
  ['smartrecruiters', 'Believe', 'Believe'], ['smartrecruiters', 'Visa', 'Visa'],
  ['smartrecruiters', 'Experian', 'Experian'], ['smartrecruiters', 'Jellyfish', 'Jellyfish'],
  ['smartrecruiters', 'WNSGlobalServices', 'WNS'], ['smartrecruiters', 'AECOM', 'AECOM'],
  ['lever', 'fynd', 'Fynd'], ['lever', 'haptik', 'Haptik'], ['greenhouse', 'clevertap', 'CleverTap'],
  ['lever', 'bookmyshow', 'BookMyShow']
];

function boardSeeds() {
  const boards = new Map(seeds.map(board => [board[0] + ':' + board[1], board]));
  try {
    const catalog = JSON.parse(fs.readFileSync(path.join(__dirname, '../data/opportunities.json'), 'utf8'));
    for (const item of Array.isArray(catalog) ? catalog : []) {
      for (const value of [item.directApplyUrl, item.sourceUrl]) {
        if (!value) continue;
        let url;
        try { url = new URL(value); } catch { continue; }
        const host = url.hostname;
        const provider = host === 'jobs.lever.co' ? 'lever'
          : ['boards.greenhouse.io', 'job-boards.greenhouse.io'].includes(host) ? 'greenhouse'
            : host === 'jobs.ashbyhq.com' ? 'ashby' : '';
        const token = url.pathname.split('/').filter(Boolean)[0];
        if (provider && token && /^[\w-]+$/.test(token)) {
          const key = provider + ':' + token;
          if (!boards.has(key)) boards.set(key, [provider, token, item.company || token]);
        }
      }
    }
  } catch {}
  return [...boards.values()].slice(0, 40);
}

function requestJson(url, signal) {
  return new Promise((resolve, reject) => {
    const request = https.get(url, { signal, headers: { Accept: 'application/json', 'User-Agent': 'MumbaiOpportunityRadar/1.0' } }, response => {
      if (response.statusCode !== 200) {
        response.resume();
        reject(new Error('Board unavailable'));
        return;
      }
      const chunks = [];
      let size = 0;
      response.on('data', chunk => {
        size += chunk.length;
        if (size > 5000000) request.destroy(new Error('Board too large'));
        else chunks.push(chunk);
      });
      response.on('end', () => {
        try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8'))); } catch (error) { reject(error); }
      });
      response.on('error', reject);
    });
    request.setTimeout(8000, () => request.destroy(new Error('Board timeout')));
    request.on('error', reject);
  });
}

async function readBoard([provider, token, company], signal) {
  if (provider === 'smartrecruiters') {
    const base = `https://api.smartrecruiters.com/v1/companies/${token}/postings`;
    const data = await requestJson(base + '?country=in&city=Mumbai&limit=100', signal);
    if (!Array.isArray(data.content)) throw new Error('Invalid company board');
    const candidates = data.content.filter(job => /\b(?:tech|software|developer|engineering|engineer|data|analytics|AI|IT|QA|intern|cloud|security|testing)\b/i.test(job.name || ''))
      .sort((a, b) => Number(/\bintern\b/i.test(b.name)) - Number(/\bintern\b/i.test(a.name))).slice(0, 12);
    const details = await Promise.allSettled(candidates.map(job => requestJson(base + '/' + encodeURIComponent(job.id), signal)));
    return details.flatMap(result => {
      if (result.status !== 'fulfilled') return [];
      const job = result.value;
      if (!job.applyUrl) return [];
      return [{
        company: job.company?.name || company, title: job.name,
        location: [job.location?.city, job.location?.region, job.location?.country].filter(Boolean).join(', '),
        roleEvidence: [job.department?.label, job.function?.label, job.jobAd?.sections?.jobDescription?.text].filter(Boolean).join(' ').slice(0, 1000),
        employmentType: job.typeOfEmployment?.label,
        workMode: job.location?.remote ? 'Remote' : '',
        url: job.postingUrl || job.applyUrl, applyUrl: job.applyUrl
      }];
    });
  }
  const urls = {
    lever: `https://api.lever.co/v0/postings/${token}?mode=json`,
    greenhouse: `https://boards-api.greenhouse.io/v1/boards/${token}/jobs`,
    ashby: `https://api.ashbyhq.com/posting-api/job-board/${token}`
  };
  const data = await requestJson(urls[provider], signal);
  const jobs = provider === 'lever' ? data : data.jobs;
  if (!Array.isArray(jobs)) throw new Error('Invalid job board');
  const items = jobs.flatMap(job => {
    if (job.isListed === false || job.internal_job_id === null) return [];
    if (provider === 'lever') return [{
      company, title: job.text, location: job.categories?.location, workMode: job.workplaceType,
      roleEvidence: [job.categories?.team, job.categories?.department, job.descriptionPlain].filter(Boolean).join(' ').slice(0, 1000),
      employmentType: job.categories?.commitment,
      url: job.hostedUrl, applyUrl: job.applyUrl
    }];
    if (provider === 'ashby') return [{
      company, title: job.title, location: [job.location, ...(job.secondaryLocations || []).map(item => item.location)].filter(Boolean).join(' / '),
      roleEvidence: [job.department, job.team].filter(Boolean).join(' '), employmentType: job.employmentType,
      workMode: job.workplaceType, url: job.jobUrl, applyUrl: job.applyUrl
    }];
    return [{ company, title: job.title, location: job.location?.name, url: job.absolute_url, applyUrl: job.absolute_url }];
  });
  return items;
}

module.exports = { boardSeeds, readBoard };
