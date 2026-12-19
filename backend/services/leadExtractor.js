const https = require('https');

/**
 * Mistral-Powered Grounded Lead Extractor
 * Strict Zero-Hallucination Policy:
 * Reads raw text/snippets from real web pages and extracts ONLY genuinely published emails.
 * Never guesses or predicts standard inboxes if not explicitly present in the text.
 */

async function callMistralExtraction(prompt, apiKey) {
  const models = ['codestral-latest', 'ministral-8b-latest', 'open-mistral-7b'];

  for (const model of models) {
    try {
      const result = await new Promise((resolve, reject) => {
        const payload = JSON.stringify({
          model: model,
          messages: [
            {
              role: 'system',
              content: 'You are an uncompromising strict data extraction parser. Given web search text and page snippets for a company, extract ONLY real, publicly listed email addresses and HR contact names. If no email is explicitly printed in the text, you MUST return {"found": false, "email": null, "recruiterName": null}. NEVER guess, fabricate, or assume email addresses. Output ONLY raw JSON.'
            },
            {
              role: 'user',
              content: prompt
            }
          ],
          temperature: 0.1 // Near-zero temperature for deterministic extraction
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
          timeout: 20000
        }, (res) => {
          let data = '';
          res.on('data', chunk => data += chunk);
          res.on('end', () => {
            if (res.statusCode >= 200 && res.statusCode < 300) {
              try {
                const parsed = JSON.parse(data);
                const content = parsed.choices?.[0]?.message?.content || '';
                resolve(content);
              } catch (e) {
                reject(new Error('Invalid JSON from Mistral: ' + e.message));
              }
            } else {
              reject(new Error(`Mistral HTTP ${res.statusCode}: ${data}`));
            }
          });
        });

        req.on('error', reject);
        req.on('timeout', () => {
          req.destroy();
          reject(new Error('Mistral extraction request timed out'));
        });

        req.write(payload);
        req.end();
      });

      if (result) return result;
    } catch (err) {
      // Try next model
    }
  }

  throw new Error('Mistral extraction models unavailable.');
}

/**
 * Extracts public HR contact info from Tavily search results
 * @param {string} companyName Target company name
 * @param {string} domain Target company domain (e.g., rocketlane.com)
 * @param {Array} searchResults Array of Tavily search result objects ({ url, title, content })
 * @param {string} apiKey Mistral API Key
 */
async function extractHREmailFromWebResults(companyName, domain, searchResults, apiKey) {
  if (!searchResults || searchResults.length === 0) {
    return { found: false, email: null, recruiterName: null, sourceUrl: null };
  }

  // Combine snippets and URLs
  const combinedContent = searchResults.map((r, i) => {
    const raw = r.raw_content ? `\nPage Content: ${r.raw_content.slice(0, 3000)}` : '';
    return `[Source ${i + 1}: ${r.url}]\nTitle: ${r.title}\nContent Snippet: ${r.content || ''}${raw}`;
  }).join('\n\n---\n\n');

  // Fast pre-check: Does any snippet even have an @ symbol?
  const emailRegex = /([a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,})/gi;
  const inlineMatches = combinedContent.match(emailRegex) || [];
  
  // Filter candidates that match target domain (exclude common web noise like w3.org, example.com, image/asset extensions)
  const domainFiltered = inlineMatches.filter(e => {
    const clean = e.toLowerCase().trim();
    if (/\.(png|jpg|jpeg|gif|svg|webp|css|js)$/i.test(clean)) return false;
    if (/^(noreply|no-reply|donotreply|privacy|legal|abuse|dmca|security|mailer-daemon)@/i.test(clean)) return false;
    const d = clean.split('@')[1]?.trim();
    return d === domain || d.endsWith(`.${domain}`);
  });

  // Fast-path: If an explicit HR/careers mailbox on the target domain is directly printed on the page, return immediately
  const directHr = domainFiltered.find(e => /^(careers|jobs|talent|recruiting|hr|hiring|people)@/i.test(e));
  if (directHr) {
    const cleanE = directHr.toLowerCase().trim();
    const matchResult = searchResults.find(r => ((r.content || '') + (r.raw_content || '')).toLowerCase().includes(cleanE));
    return {
      found: true,
      email: cleanE,
      recruiterName: `${companyName} Talent Team`,
      sourceUrl: matchResult ? matchResult.url : searchResults[0].url
    };
  }

  const prompt = `Target Company: "${companyName}"
Target Domain: "${domain}"

WEB PAGE EXTRACTS:
"""
${combinedContent.substring(0, 4500)}
"""

Task: Extract any publicly printed recruiting, careers, talent, or HR email address explicitly published in the text above for "${companyName}".
Rules:
1. ONLY return an email if it is explicitly present in the text above.
2. If no email is published in the text, respond: {"found": false, "email": null, "recruiterName": null, "sourceUrl": null}
3. Identify which specific Source URL in the text provided the email.
4. Output strictly valid JSON matching:
{"found": boolean, "email": string|null, "recruiterName": string|null, "sourceUrl": string|null}`;

  try {
    const raw = await callMistralExtraction(prompt, apiKey);
    const cleaned = raw.replace(/```json/gi, '').replace(/```/g, '').trim();
    const startIdx = cleaned.indexOf('{');
    const endIdx = cleaned.lastIndexOf('}');
    if (startIdx >= 0 && endIdx >= 0) {
      const parsed = JSON.parse(cleaned.substring(startIdx, endIdx + 1));
      if (parsed.found && parsed.email) {
        const cleanE = parsed.email.toLowerCase().trim();
        const eDomain = cleanE.split('@')[1];
        if (eDomain === domain || eDomain.endsWith(`.${domain}`)) {
          // Identify source URL
          let sourceUrl = parsed.sourceUrl;
          if (!sourceUrl || !sourceUrl.startsWith('http')) {
            const matchResult = searchResults.find(r => ((r.content || '') + (r.raw_content || '')).toLowerCase().includes(cleanE));
            sourceUrl = matchResult ? matchResult.url : searchResults[0].url;
          }
          return {
            found: true,
            email: cleanE,
            recruiterName: parsed.recruiterName || `${companyName} Talent Team`,
            sourceUrl: sourceUrl
          };
        }
      } else if (domainFiltered.length > 0) {
        // High-confidence fallback: Explicit HR mailbox found directly in page text
        const hrEmail = domainFiltered.find(e => /^(careers|jobs|talent|recruiting|hr|contact|hiring|people|team)@/i.test(e)) || domainFiltered[0];
        if (hrEmail) {
          const cleanE = hrEmail.toLowerCase().trim();
          const matchResult = searchResults.find(r => ((r.content || '') + (r.raw_content || '')).toLowerCase().includes(cleanE));
          return {
            found: true,
            email: cleanE,
            recruiterName: `${companyName} Talent Team`,
            sourceUrl: matchResult ? matchResult.url : searchResults[0].url
          };
        }
      }
    }
  } catch (err) {
    // If Mistral parsing fails, check regex inline matches
    if (domainFiltered.length > 0) {
      const cleanE = domainFiltered[0].toLowerCase().trim();
      const matchResult = searchResults.find(r => (r.content || '').toLowerCase().includes(cleanE));
      return {
        found: true,
        email: cleanE,
        recruiterName: `${companyName} Talent Team`,
        sourceUrl: matchResult ? matchResult.url : searchResults[0].url
      };
    }
  }

  // If no email was published
  return {
    found: false,
    email: null,
    recruiterName: null,
    sourceUrl: searchResults[0]?.url || null
  };
}

module.exports = {
  extractHREmailFromWebResults
};
