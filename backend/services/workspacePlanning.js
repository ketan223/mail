const DAY = 24 * 60 * 60 * 1000;
const INDIA_OFFSET = 330 * 60 * 1000;
const FOLLOW_UP_AFTER = 7;
const RECENT_DAYS = 30;
const DAY_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

function indiaDay(timestamp) {
  return new Date(timestamp + INDIA_OFFSET).toISOString().slice(0, 10);
}

function parseDay(value) {
  if (typeof value !== 'string' || !DAY_PATTERN.test(value)) return null;
  const timestamp = Date.parse(value + 'T00:00:00Z');
  return Number.isFinite(timestamp) && new Date(timestamp).toISOString().slice(0, 10) === value ? timestamp : null;
}

function listingTimestamp(value) {
  if (typeof value !== 'string') return NaN;
  return DAY_PATTERN.test(value) ? (parseDay(value) ?? NaN) : Date.parse(value);
}

function listingFreshness(listing, now = Date.now()) {
  const today = indiaDay(now);
  const date = listing.verification?.verificationDate || listing.lastCheckedAt;
  const verifiedAt = listingTimestamp(date);
  const checkedOn = Number.isFinite(verifiedAt) && verifiedAt <= now
    ? (parseDay(date) !== null ? date : indiaDay(verifiedAt))
    : null;
  const deadline = typeof listing.deadline === 'string' ? listing.deadline : '';
  const deadlineDay = parseDay(deadline) !== null ? deadline : null;
  const deadlineTime = deadlineDay ? null : listingTimestamp(deadline);
  const closed = (deadlineDay && deadlineDay < today) ||
    (Number.isFinite(deadlineTime) && deadlineTime < now) ||
    ['closed', 'expired', 'filled'].includes(String(listing.listingStatus || listing.status || '').toLowerCase());
  const verification = listing.verification?.status || listing.verificationStatus;
  let state = 'unknown';
  if (closed) state = 'closed';
  else if (checkedOn && verification === 'VERIFIED') {
    state = (parseDay(today) - parseDay(checkedOn)) / DAY >= 7 ? 'stale' : 'checked';
  }
  return { state, checkedOn, deadline: deadlineDay || (Number.isFinite(deadlineTime) ? indiaDay(deadlineTime) : null) };
}

function buildFollowUps({ history, replies, applications, opportunities, saved, state, isSuppressed, now = Date.now() }) {
  const items = [];
  const today = indiaDay(now);
  const latestReplies = new Map();
  const earliest = now - RECENT_DAYS * DAY;
  const opportunitiesById = new Map(opportunities.map(opp => [opp.id, opp]));
  const included = new Set();

  function add(item, timestamp) {
    const prior = Object.hasOwn(state, item.id) ? state[item.id] : null;
    if (included.has(item.id) || (!prior && timestamp < earliest) || prior?.done) return;
    const dueOn = parseDay(prior?.dueOn) !== null ? prior.dueOn : item.dueOn;
    items.push({ ...item, dueOn, due: dueOn <= today });
    included.add(item.id);
  }

  for (const reply of replies) {
    const email = String(reply.senderEmail || '').trim().toLowerCase();
    const timestamp = Date.parse(reply.date);
    if (!email || !Number.isFinite(timestamp) || timestamp > now) continue;
    latestReplies.set(email, Math.max(latestReplies.get(email) || 0, timestamp));
    const identity = reply.id || `${email}:${timestamp}:${reply.subject || ''}`;
    add({
      id: `reply:${reply.recipientAccount || ''}:${identity}`,
      kind: 'reply', title: reply.company || reply.senderName || email,
      description: reply.subject || 'Recruiter reply', dueOn: indiaDay(timestamp)
    }, timestamp);
  }

  const latestOutreach = new Map();
  for (const entry of history) {
    const email = String(entry.email || '').trim().toLowerCase();
    const timestamp = Date.parse(entry.bouncedAt || entry.timestamp);
    if (!email || !Number.isFinite(timestamp) || timestamp > now) continue;
    const bounced = entry.bounced || /bounce|failed|suppressed/i.test(entry.status || '');
    if (entry.status !== 'sent' && !bounced) continue;
    const previous = latestOutreach.get(email);
    if (!previous || timestamp > previous.timestamp || (timestamp === previous.timestamp && bounced)) {
      latestOutreach.set(email, { entry, timestamp, bounced });
    }
  }
  for (const [email, { entry, timestamp, bounced }] of latestOutreach) {
    if (bounced || isSuppressed(email) || (latestReplies.get(email) || 0) >= timestamp) continue;
    add({
      id: `outreach:${email}:${timestamp}`, kind: 'outreach',
      title: entry.company || email, description: `Sent to ${email}`,
      dueOn: indiaDay(timestamp + FOLLOW_UP_AFTER * DAY)
    }, timestamp);
  }

  for (const application of applications) {
    if (!['applied', 'interviewing', 'offer'].includes(application.status)) continue;
    const opportunity = opportunitiesById.get(application.opportunityId);
    const timestamp = Date.parse(application.updatedAt || application.appliedAt);
    if (!opportunity || !Number.isFinite(timestamp) || timestamp > now) continue;
    const contacts = [opportunity.contactEmail, opportunity.recruiterEmail]
      .filter(value => typeof value === 'string')
      .map(value => value.trim().toLowerCase());
    if (application.status === 'applied' && contacts.some(email => (latestReplies.get(email) || 0) >= timestamp)) continue;
    add({
      id: `application:${opportunity.id}:${application.status}:${timestamp}`, kind: 'application',
      title: opportunity.company || 'Application',
      description: `${opportunity.role || opportunity.title || 'Role'} · ${application.status}`,
      dueOn: indiaDay(timestamp + (application.status === 'applied' ? FOLLOW_UP_AFTER * DAY : 0))
    }, timestamp);
  }
  for (const id of saved) {
    const listing = opportunitiesById.get(id);
    if (!listing) continue;
    const freshness = listingFreshness(listing, now);
    if (!freshness.deadline || freshness.state === 'closed') continue;
    const deadline = parseDay(freshness.deadline);
    if (deadline - parseDay(today) > FOLLOW_UP_AFTER * DAY) continue;
    add({
      id: `deadline:${id}:${freshness.deadline}`, kind: 'deadline', title: listing.company || 'Saved listing',
      description: `${listing.role || listing.title || 'Role'} · Application deadline`, dueOn: freshness.deadline
    }, deadline);
  }

  return items.sort((a, b) => a.dueOn.localeCompare(b.dueOn) || a.title.localeCompare(b.title));
}

module.exports = { buildFollowUps, indiaDay, listingFreshness, parseDay };
