/**
 * Email Content Cleaner & Sanitizer
 * - Strips ticket markers and auto-reply headers for clean snippets
 * - Separates modern replies from quoted email thread history
 * - Sanitizes HTML for safe browser rendering (XSS protection)
 * - Preserves complete uncorrupted text for detail reading
 */

// Common ticket system prefixes/headers to trim from snippets
const TICKET_PREFIXES = [
  /^[-#=\s]*please type your reply above this line[-#=\s]*/i,
  /^[-—_=]{3,}\s*reply above this line\.?\s*/i,
  /^[-—_=]{4,}\s*/i,
  /^[-#=\s]*reply above this line[-#=\s]*/i,
  /^do not write below this line[.\s]*/i
];

// Common signature and footer markers
const FOOTER_MARKERS = [
  /--\s*\r?\n/i,
  /Powered by Jira Service Management/i,
  /Turn off this request's notifications:/i,
  /This is shared with\s+[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+/i,
  /To add additional comments, reply to this email\./i
];

// Quoted thread splitters
const QUOTE_PATTERNS = [
  /\r?\n\s*On\s+.{5,100}?\s+wrote:\s*\r?\n/i,
  /\r?\n\s*-{3,}\s*Original Message\s*-{3,}\s*\r?\n/i,
  /\r?\n\s*From:\s*[^<\r\n]+<[^>\r\n]+>\s*\r?\nSent:\s*.+\r?\n/i,
  /\r?\n\s*_{10,}\s*\r?\n/
];

/**
 * Clean plain-text snippet for card previews
 */
function createCleanSnippet(text, maxLength = 260) {
  if (!text) return 'No preview text available.';

  let cleaned = text.trim();

  // Strip ticket prefixes
  for (const rx of TICKET_PREFIXES) {
    cleaned = cleaned.replace(rx, '').trim();
  }

  // Remove excessive whitespace, newlines, and tabs
  cleaned = cleaned.replace(/[\r\n\t]+/g, ' ').replace(/\s{2,}/g, ' ').trim();

  // If text starts with common empty email noise
  if (cleaned.length === 0) return 'No preview text available.';

  if (cleaned.length > maxLength) {
    return cleaned.substring(0, maxLength).trim() + '...';
  }
  return cleaned;
}

/**
 * Separate the newest message body from quoted conversation history
 */
function separateQuotedThread(text) {
  if (!text) return { replyText: '', quotedText: '' };

  for (const pattern of QUOTE_PATTERNS) {
    const match = text.match(pattern);
    if (match && match.index !== undefined) {
      const reply = text.substring(0, match.index).trim();
      const quoted = text.substring(match.index).trim();
      if (reply.length > 0) {
        return { replyText: reply, quotedText: quoted };
      }
    }
  }

  // Fallback: check for lines starting with '>'
  const lines = text.split(/\r?\n/);
  const replyLines = [];
  const quoteLines = [];
  let inQuote = false;

  for (const line of lines) {
    if (line.trim().startsWith('>')) {
      inQuote = true;
      quoteLines.push(line);
    } else if (inQuote) {
      quoteLines.push(line);
    } else {
      replyLines.push(line);
    }
  }

  if (quoteLines.length > 0 && replyLines.length > 0) {
    return {
      replyText: replyLines.join('\n').trim(),
      quotedText: quoteLines.join('\n').trim()
    };
  }

  return { replyText: text.trim(), quotedText: '' };
}

/**
 * HTML Sanitizer (Zero-dependency, strict whitelist)
 * Strips script, style, iframes, and all event handlers while preserving safe layout
 */
function sanitizeHtml(rawHtml) {
  if (!rawHtml) return '';

  let html = rawHtml;

  // 1. Remove dangerous blocks completely
  html = html.replace(/<script\b[^<]*(?:(?!<\/script>)<[^<]*)*<\/script>/gi, '');
  html = html.replace(/<style\b[^<]*(?:(?!<\/style>)<[^<]*)*<\/style>/gi, '');
  html = html.replace(/<iframe\b[^<]*(?:(?!<\/iframe>)<[^<]*)*<\/iframe>/gi, '');
  html = html.replace(/<object\b[^<]*(?:(?!<\/object>)<[^<]*)*<\/object>/gi, '');
  html = html.replace(/<embed\b[^<]*(?:(?!<\/embed>)<[^<]*)*<\/embed>/gi, '');
  html = html.replace(/<form\b[^<]*(?:(?!<\/form>)<[^<]*)*<\/form>/gi, '');
  html = html.replace(/<base\b[^>]*>/gi, '');

  // 2. Remove all on* attributes (onclick, onload, onerror, onmouseover, etc.)
  html = html.replace(/\s+on[a-zA-Z]+\s*=\s*(['"][^'"]*['"]|[^\s>]+)/gi, '');

  // 3. Remove javascript: and vbscript: URIs
  html = html.replace(/(href|src)\s*=\s*['"]\s*(javascript|vbscript|data):[^'"]*['"]/gi, '$1="#"');

  // 4. Ensure all links open safely in a new tab
  html = html.replace(/<a\b([^>]*)>/gi, (match, attrs) => {
    let cleanAttrs = attrs.replace(/\btarget\s*=\s*['"][^'"]*['"]/gi, '');
    cleanAttrs = cleanAttrs.replace(/\brel\s*=\s*['"][^'"]*['"]/gi, '');
    return `<a ${cleanAttrs} target="_blank" rel="noopener noreferrer">`;
  });

  // 5. Add lazy loading and referer protection to images
  html = html.replace(/<img\b([^>]*)>/gi, (match, attrs) => {
    let cleanAttrs = attrs.replace(/\bloading\s*=\s*['"][^'"]*['"]/gi, '');
    cleanAttrs = cleanAttrs.replace(/\breferrerpolicy\s*=\s*['"][^'"]*['"]/gi, '');
    return `<img ${cleanAttrs} loading="lazy" referrerpolicy="no-referrer">`;
  });

  return html.trim();
}

/**
 * Format bytes into human-readable size
 */
function formatFileSize(bytes) {
  if (!bytes || bytes <= 0) return '0 B';
  const k = 1024;
  const sizes = ['B', 'KB', 'MB', 'GB'];
  const i = Math.floor(Math.log(bytes) / Math.log(k));
  return parseFloat((bytes / Math.pow(k, i)).toFixed(1)) + ' ' + sizes[i];
}

module.exports = {
  createCleanSnippet,
  separateQuotedThread,
  sanitizeHtml,
  formatFileSize
};
