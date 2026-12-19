const https = require('https');
const http = require('http');

/**
 * Direct Web Crawler for Careers & Contact Pages
 * Acts as high-fidelity fallback when external search APIs (like Tavily) hit monthly quotas.
 * Probes official company websites directly for published recruitment and HR emails.
 */

function fetchWithRedirect(url, maxRedirects = 3) {
  return new Promise((resolve) => {
    if (maxRedirects < 0) return resolve(null);
    try {
      const parsedUrl = new URL(url);
      const client = parsedUrl.protocol === 'https:' ? https : http;
      const req = client.get(parsedUrl, {
        headers: {
          'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
          'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8'
        },
        timeout: 7000
      }, (res) => {
        if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
          let nextUrl = res.headers.location;
          if (!nextUrl.startsWith('http')) {
            nextUrl = new URL(nextUrl, parsedUrl.origin).toString();
          }
          return fetchWithRedirect(nextUrl, maxRedirects - 1).then(resolve);
        }
        if (res.statusCode !== 200) return resolve(null);

        let data = '';
        res.setEncoding('utf8');
        res.on('data', chunk => {
          data += chunk;
          if (data.length > 300000) {
            req.destroy();
            resolve(data);
          }
        });
        res.on('end', () => resolve(data));
      });

      req.on('error', () => resolve(null));
      req.on('timeout', () => { req.destroy(); resolve(null); });
    } catch (e) {
      resolve(null);
    }
  });
}

function cleanHtmlToText(html) {
  if (!html) return '';
  return html
    .replace(/<script\b[^<]*(?:(?!<\/script>)<[^<]*)*<\/script>/gi, ' ')
    .replace(/<style\b[^<]*(?:(?!<\/style>)<[^<]*)*<\/style>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/\s+/g, ' ')
    .trim();
}

async function crawlCompanyCareers(domain, companyName) {
  const endpoints = [
    `https://${domain}/careers`,
    `https://${domain}/jobs`,
    `https://${domain}/contact`,
    `https://${domain}/contact-us`,
    `https://${domain}/about`
  ];

  const results = [];

  for (const ep of endpoints) {
    try {
      const html = await fetchWithRedirect(ep);
      if (html && html.length > 500) {
        // Look for mailto: or email patterns
        const text = cleanHtmlToText(html);
        const emailRegex = /([a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,})/gi;
        const matchedEmails = text.match(emailRegex) || [];
        const domainMatches = matchedEmails.filter(e => {
          const d = e.split('@')[1]?.toLowerCase().trim();
          return d === domain || d.endsWith(`.${domain}`);
        });

        if (domainMatches.length > 0 || /career|hiring|recruitment|talent|job|apply|intern/i.test(text)) {
          results.push({
            url: ep,
            title: `${companyName} Careers & Contact`,
            content: text.slice(0, 2000),
            raw_content: text.slice(0, 4000)
          });
          if (results.length >= 2) break;
        }
      }
    } catch (e) {}
  }

  return results;
}

module.exports = {
  crawlCompanyCareers
};
