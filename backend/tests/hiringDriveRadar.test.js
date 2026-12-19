const assert = require('node:assert/strict');
const { test } = require('node:test');
const { runHiringScan, stillActionable } = require('../services/hiringDriveRadar');

const now = Date.parse('2026-12-16T15:30:00+05:30');
const source = {
  url: 'https://careers.example.test/engineer-drive',
  title: 'Example Tech Software Test Engineer',
  content: "Example Tech is hiring Software Test Engineer. Walk-in recruitment drive in Andheri East, Mumbai. Reporting on 18th December 2026 from 10:00 AM to 4:00 PM. Experience: two years. Register in advance at https://careers.example.test/register."
};
const candidate = {
  source: 0, company: 'Example Tech', title: 'Software Test Engineer', location: 'Andheri East, Mumbai',
  modeEvidence: 'Walk-in recruitment drive', locationEvidence: 'Andheri East, Mumbai',
  roleEvidence: 'Software Test Engineer', dateEvidence: '18th December 2026 from 10:00 AM to 4:00 PM',
  actionEvidence: 'Register in advance at https://careers.example.test/register',
  eligibilityEvidence: 'Experience: two years', eventOn: '2026-12-18', startTime: '10:00', endTime: '16:00',
  applyUrl: 'https://careers.example.test/register'
};

const run = (mode, results, items, when = now) => runHiringScan(mode, {
  now: when, search: async () => results, extract: async () => ({ items })
});

test('Mumbai scan finds the documented date, venue and direct registration link', async () => {
  const result = await run('walkin', [source], [candidate, candidate]);
  assert.equal(result.items.length, 1);
  const row = result.items[0];
  assert.equal(row.location, 'Andheri East, Mumbai');
  assert.equal(row.applyUrl, 'https://careers.example.test/register');
  assert.equal(row.requirements, 'Experience: two years');
  assert.equal(row.endsAt, Date.parse('2026-12-18T16:00:00+05:30'));
  assert.equal(stillActionable(row, Date.parse('2026-12-18T16:01:00+05:30')), false);
});

test('past, undated, made-up and non-Mumbai results are not shown', async () => {
  const bad = [
    { ...candidate, eventOn: '2026-12-15' },
    { ...candidate, eventOn: null, dateEvidence: null },
    { ...candidate, eventOn: '2026-12-19' },
    { ...candidate, location: 'Pune', locationEvidence: 'Pune' },
    { ...candidate, source: 3 },
    { ...candidate, registrationDay: '2026-12-17', registrationEvidence: 'by 17 December 2026' }
  ];
  assert.deepEqual((await run('walkin', [source], bad)).items, []);
  const invented = { ...candidate, applyUrl: 'https://elsewhere.example.test/fabricated' };
  const [row] = (await run('walkin', [source], [invented])).items;
  assert.equal(row.applyUrl, source.url);
  assert.equal(row.directApply, false);
});

test('the online scan takes a remote assessment and keeps it out of Mumbai walk-ins', async () => {
  const page = {
    ...source,
    content: 'Example Tech: Software Test Engineer. Fully online hiring assessment. Round on 19–20 December 2026. Register now at https://careers.example.test/register.'
  };
  const online = { ...candidate, kind: 'assessment', eventOn: '2026-12-19', modeEvidence: 'Fully online hiring assessment',
    dateEvidence: '19–20 December 2026', actionEvidence: 'Register now at https://careers.example.test/register' };
  assert.equal((await run('online', [page], [online])).items[0].kind, 'assessment');
  assert.deepEqual((await run('walkin', [page], [online])).items, []);
});

test('same-day drives with elapsed reporting time or missing hours are hidden', async () => {
  const clock = Date.parse('2026-12-18T17:00:00+05:30');
  assert.deepEqual((await run('walkin', [source], [candidate], clock)).items, []);
  const daytime = Date.parse('2026-12-18T09:00:00+05:30');
  assert.deepEqual((await run('walkin', [source], [{ ...candidate, startTime: null, endTime: null }], daytime)).items, []);
});

test('finished registration hides future drives and provider failure is surfaced', async () => {
  const page = { ...source, content: source.content + ' Registration closes 16 December 2026 at 12:30 PM.' };
  assert.deepEqual((await run('walkin', [page], [{ ...candidate, registrationDay: '2026-12-16', registrationTime: '12:30', registrationEvidence: 'Registration closes 16 December 2026 at 12:30 PM' }])).items, []);
  await assert.rejects(() => runHiringScan('walkin', { now, search: async () => { throw new Error('offline'); }, extract: async () => ({ items: [] }) }), /Tavily could not complete/);
});

test('a rate-limited extractor falls back to a dated source listing, without inventing links', async () => {
  const direct = { ...source, content: 'Example Tech Company: Example Tech. Position: Software Test Engineer. Walk-in at Andheri East, Mumbai. Walk-in Date: 18 December 2026, 10:00 AM to 4:00 PM. Register in advance.' };
  const results = await runHiringScan('walkin', {
    now, search: async () => [direct], extract: async () => { throw new Error('429'); }
  });
  assert.equal(results.sourceOnly, true);
  assert.equal(results.items.length, 1);
  assert.equal(results.items[0].title, 'Software Test Engineer');
  assert.equal(results.items[0].applyUrl, direct.url);
  assert.equal(results.items[0].directApply, false);
});

test('source-only scan uses a registration URL published with a current listing', async () => {
  const expired = {
    ...source,
    url: 'https://careers.example.test/old-drive',
    content: source.content.replace('18th December', '14th December')
  };
  const result = await runHiringScan('walkin', {
    now, search: async () => [source, expired],
    extract: async () => { throw new Error('429'); }
  });
  assert.equal(result.items.length, 1);
  assert.equal(result.items[0].applyUrl, candidate.applyUrl);
  assert.equal(result.items[0].directApply, true);
});

test('the scanner reads an incomplete notice and separates the walk-in from its application deadline', async () => {
  const notice = {
    url: 'https://careers.example.test/notice.pdf',
    title: 'Walk- in – Interview Programmer (On contract)',
    content: 'Walk in for interview on Monday 21st December 2026, by 5.30 pm on or before 17th December, 2026.'
  };
  const result = await runHiringScan('walkin', {
    now,
    search: async () => [notice],
    readPages: async urls => {
      assert.deepEqual(urls, [notice.url]);
      return [{ url: notice.url, raw_content: 'Walk in for interview on Monday 21st December 2026, Ground Floor, Kharghar, Navi Mumbai, with your records. Candidates must email their application by 5.30 pm on or before 17th December, 2026. Reporting Time: 10.00 a.m. to 10.30 a.m.' }];
    },
    extract: async () => { throw new Error('429'); }
  });
  const [drive] = result.items;
  assert.equal(drive.title, 'Programmer');
  assert.equal(drive.location, 'Kharghar, Navi Mumbai');
  assert.equal(drive.eventOn, '2026-12-21');
  assert.equal(drive.registrationCutoff, Date.parse('2026-12-17T17:30:00+05:30'));
  assert.equal(drive.startsAt, Date.parse('2026-12-21T10:00:00+05:30'));
});

test('one Mumbai scan returns official internships, jobs and dated walk-ins, and excludes Pune and third-party listings', async () => {
  const offers = [
    { url: 'https://jobs.lever.co/example/position-1', title: 'Software Engineering Internship - Example', content: 'Location: Mumbai, Maharashtra. Apply now. Hybrid.' },
    { url: 'https://jobs.lever.co/example/position-2', title: 'Data Analyst - Example', content: 'Location: Navi Mumbai, Maharashtra. Apply for this job.' },
    { url: 'https://jobs.lever.co/example/position-3', title: 'Software Intern - Example', content: 'Location: Pune, Maharashtra. Apply now.' },
    { url: 'https://www.indeed.com/viewjob/12345', title: 'Mumbai Software Intern', content: 'Location: Mumbai. Apply now.' },
    { url: 'https://jobs.lever.co/example/position-4', title: 'AI Engineer - Mumbai', content: 'Location: Mumbai. Applications are closed. Apply now.' },
    source
  ];
  const result = await runHiringScan('mumbai', { now, search: async () => offers });
  assert.deepEqual(result.items.map(item => item.kind).sort(), ['internship', 'job', 'walk-in']);
  assert.equal(result.items.find(item => item.kind === 'internship').applyUrl, offers[0].url);
  assert.equal(result.items.find(item => item.kind === 'job').location.toLowerCase(), 'navi mumbai');
  assert.equal(stillActionable(result.items.find(item => item.kind === 'internship'), now + 86400001), false);
});

test('public company boards continue to provide Mumbai application URLs when search quota is exhausted', async () => {
  const entries = [
    { company: 'Example', title: 'AI Engineering Internship', location: 'Mumbai, India', url: 'https://jobs.lever.co/example/123', applyUrl: 'https://jobs.lever.co/example/123/apply' },
    { company: 'Example', title: 'AI Engineering Internship', location: 'Pune, India', url: 'https://jobs.lever.co/example/456', applyUrl: 'https://jobs.lever.co/example/456/apply' }
  ];
  const result = await runHiringScan('mumbai', {
    now, search: async () => { throw new Error('Quota exhausted'); },
    boards: ['fixture'], readBoard: async () => entries
  });
  assert.equal(result.searched, 0);
  assert.equal(result.boardsChecked, 1);
  assert.equal(result.items.length, 1);
  assert.equal(result.items[0].applyUrl, entries[0].applyUrl);
});
