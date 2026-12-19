const fs = require('fs');
const { simpleParser } = require('mailparser');

/**
 * Robust IMAP Literal Parser
 * Extracts individual RFC822 raw messages from IMAP FETCH stream using standard RFC 3501 literal lengths.
 */
function extractImapLiterals(buffer) {
  const messages = [];
  let pos = 0;

  while (pos < buffer.length) {
    const fetchIdx = buffer.indexOf('* ', pos);
    if (fetchIdx === -1) break;

    const afterFetch = buffer.indexOf(' FETCH (', fetchIdx);
    if (afterFetch === -1) break;

    // Find literal length {1234}
    const braceStart = buffer.indexOf('{', afterFetch);
    if (braceStart === -1) break;

    const braceEnd = buffer.indexOf('}', braceStart);
    if (braceEnd === -1) break;

    const lenStr = buffer.toString('ascii', braceStart + 1, braceEnd);
    const length = parseInt(lenStr, 10);
    if (isNaN(length)) {
      pos = braceEnd + 1;
      continue;
    }

    let dataStart = braceEnd + 1;
    if (buffer[dataStart] === 13) dataStart++; // \r
    if (buffer[dataStart] === 10) dataStart++; // \n

    const rawMessage = buffer.slice(dataStart, dataStart + length);
    messages.push(rawMessage);

    pos = dataStart + length;
  }

  return messages;
}

module.exports = { extractImapLiterals };
