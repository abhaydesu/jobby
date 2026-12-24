import test from 'node:test';
import assert from 'node:assert/strict';
import { extractEligibility, extractExperience, extractScamSignals, classifyLocationTier, classifyRoleCategory, extractFlags } from '../src/nlp.js';
import { parseResumeText, scoreJobAgainstProfile, defaultGraduationYear } from '../src/matcher.js';
import { initDb, upsertJobsBatch, queryJobs, getProfile, updateProfile, getJobById, dropUnreachableOnce, setSetting, jobLiveness } from '../src/db.js';
import { normalizeJobPayload } from '../src/scrapers/normalize.js';
import { findWorkdayIndiaFacet, detailPriority, planDetailFetches, mapEightfoldPosition, scrapeSmartRecruiters, scrapeOracleHcm, scrapeWorkday } from '../src/scrapers/india-first.js';
import { parseDriveTitle, parseOffcampusFeed, getPrograms, hideProgram } from '../src/scrapers/offcampus.js';
import { DEFAULT_SOURCES, ADAPTER_MAP } from '../src/scrapers/index.js';
import { updateJob, getJobEvents, addManualJob, getToday, getInsights, createSavedSearch, listSavedSearches, touchSavedSearch, deleteSavedSearch, buildCalendar } from '../src/tracker.js';
import { effectiveIntervalMins } from '../src/scheduler.js';
import { createApp } from '../src/server.js';

const mk = (over = {}) =>
  normalizeJobPayload({
    sourceId: 'gh-acme',
    sourceType: 'greenhouse',
    externalId: over.applyUrl || over.title || '1',
    title: 'Software Engineer Intern',
    company: 'Acme',
    location: 'Bengaluru, India',
    descriptionText: 'Work with React and Node.js on our product. Open to final-year students.',
    applyUrl: `https://acme.test/jobs/${encodeURIComponent(over.title || '1')}`,
    postedAt: new Date().toISOString(),
    ...over,
  });

const jsonRes = (data, status = 200) => ({ ok: status < 400, status, statusText: '', headers: new Headers(), text: async () => JSON.stringify(data) });

test('Eligibility: batch ranges include the years between, PhD/MBA-only titles are flagged', () => {
  assert.deepEqual(extractEligibility('Eligible: 2025-2027 batch').batches, ['2025', '2026', '2027']);
  assert.deepEqual(extractEligibility('2025/2027 batch only').batches, ['2025', '2027']);
  assert.equal(extractEligibility('', 'PhD Research Intern').advancedOnly, 'PhD');
  assert.equal(extractEligibility('', 'BS/MS/PhD Intern').advancedOnly, undefined);
  const phd = scoreJobAgainstProfile(mk({ title: 'PhD Software Engineer Intern' }), { preferred_seniority: ['intern'], degree: 'B.Tech' });
  assert.equal(phd.breakdown.eligibility.fit, 'degree_mismatch');
});

test('A 2027 graduate is not penalised on 2027-batch roles; the default year follows the calendar', () => {
  assert.equal(defaultGraduationYear(new Date('2026-12-01')), 2027);
  assert.equal(defaultGraduationYear(new Date('2027-03-01')), 2027);
  const job = mk({ descriptionText: 'Batch of 2027 only. React.' });
  assert.equal(scoreJobAgainstProfile(job, { graduation_year: 2027 }).breakdown.eligibility.fit, 'fit');
  assert.equal(scoreJobAgainstProfile(job, { graduation_year: 2026 }).breakdown.eligibility.fit, 'batch_mismatch');
});

test('Seniority: numbered levels, trainee programmes and "yrs" experience', () => {
  for (const t of ['Software Engineer-1', 'Application Software Engineer 1', 'MTS 1', 'Software Engr I', 'Graduate Engineer Trainee']) {
    assert.equal(extractExperience('', t).seniority, 'junior', t);
  }
  assert.equal(extractExperience('Experience: 3-5 yrs', 'Backend Developer').min, 3);
  assert.equal(extractExperience('', 'Network Test Engineer 8 - 10 years').min, 8);
  assert.notEqual(extractExperience('', 'L2 Support Engineer').seniority, 'junior');
});

test('Scam signals: fees, bonds and WhatsApp applications, but not a company warning against them', () => {
  assert.deepEqual(extractScamSignals('A refundable security deposit of Rs 2000 is required.'), ['Asks for money']);
  assert.deepEqual(extractScamSignals('You must sign a 2 year bond.'), ['Service bond']);
  assert.deepEqual(extractScamSignals('Send your resume on WhatsApp 98765 43210'), ['Applies over WhatsApp/Telegram']);
  assert.deepEqual(extractScamSignals('We never charge a registration fee. Beware of fraud asking for application fees.'), []);
  assert.deepEqual(extractFlags({ sourceType: 'greenhouse' }, 'Benefits include unpaid leave.').redFlags, []);
});

test('Location and role: Karnataka cities, IND codes, back-office roles', () => {
  assert.equal(classifyLocationTier('IND - KA - BANGALORE', 'onsite', ''), 'bangalore');
  assert.equal(classifyLocationTier('Mysuru, Karnataka, India', 'onsite', ''), 'india');
  assert.equal(classifyLocationTier('Hadapsar, Maharashtra, IND, 411013', 'onsite', ''), 'india');
  assert.equal(classifyLocationTier('Indianapolis, IN', 'onsite', ''), 'abroad');
  for (const t of ['Legal Analyst', 'Machinist Trainee', 'CA Internship', 'Associate Buyer, Procurement']) assert.equal(classifyRoleCategory(t), 'non_tech', t);
  for (const t of ['Site Reliability Engineer', 'Member of Technical Staff - Site Reliability Engineering', 'Software Engineer, Billing']) assert.notEqual(classifyRoleCategory(t), 'non_tech', t);
});

test('Resume parsing pulls out name, contact, CGPA and graduation year', () => {
  const r = parseResumeText('PRIYA RAO\npriya.rao@example.com | +91 98765 43210 | linkedin.com/in/priyarao | github.com/priyarao\n\nEducation\nB.Tech Computer Science, Test Institute 2023 – 2027\nCGPA: 8.42\nSkills: React, Node.js, Python');
  assert.equal(r.name, 'Priya Rao');
  assert.equal(r.contact.email, 'priya.rao@example.com');
  assert.equal(r.contact.linkedin, 'https://linkedin.com/in/priyarao');
  assert.equal(r.cgpa, 8.42);
  assert.equal(r.graduation_year, 2027);
  assert.deepEqual(r.preferred_seniority, ['intern', 'junior']);
});

test('Storage: experienced roles abroad are skipped, reachable and tracked ones kept; one-time cleanup spares touched rows', () => {
  const db = initDb(':memory:');
  const jobs = [
    mk({ title: 'Senior Backend Engineer', location: 'Austin, TX' }),
    mk({ title: 'Senior Backend Engineer', location: 'Pune, India', applyUrl: 'https://acme.test/pune' }),
    mk({ title: 'Software Engineer Intern', location: 'London, UK', applyUrl: 'https://acme.test/ldn' }),
  ];
  const res = upsertJobsBatch(db, jobs, null);
  assert.equal(res.newCount, 2);
  assert.equal(res.skippedCount, 1);

  const ins = (id, status, notes) =>
    db.prepare(`INSERT INTO jobs (id, dedupe_hash, external_id, source_id, source_type, title, company, apply_url, first_seen_at, last_seen_at, seniority, match_breakdown, status, user_notes)
      VALUES (?, ?, ?, 's', 'greenhouse', 'Staff Engineer', 'X', 'https://x.test', '2026-01-01', '2026-01-01', 'staff', '{"locationTier":"abroad","roleCategory":"swe"}', ?, ?)`).run(id, id, id, status, notes);
  ins('junk', 'new', '');
  ins('kept', 'applied', '');
  ins('noted', 'new', 'ask Ravi');
  assert.equal(dropUnreachableOnce(db), 1);
  assert.deepEqual(db.prepare("SELECT id FROM jobs WHERE source_id = 's' ORDER BY id").all().map((r) => r.id), ['kept', 'noted']);
  assert.equal(dropUnreachableOnce(db), 0);
  db.close();
});

test('Upsert: a run without the job page keeps the stored description; a new posting id counts as a repost once', () => {
  const db = initDb(':memory:');
  db.prepare("INSERT INTO sources (id, name, type, tier) VALUES ('gh-acme', 'Acme', 'greenhouse', 1)").run();
  const full = mk({ externalId: '100', applyUrl: 'https://acme.test/100' });
  upsertJobsBatch(db, [full], 'gh-acme');
  upsertJobsBatch(db, [mk({ externalId: '100', applyUrl: 'https://acme.test/100', descriptionText: '' })], 'gh-acme');
  assert.match(getJobById(db, full.id).description_text, /React/);

  db.prepare('UPDATE jobs SET first_seen_at = ?').run(new Date(Date.now() - 20 * 864e5).toISOString());
  const again = mk({ externalId: '200', applyUrl: 'https://acme.test/200' });
  upsertJobsBatch(db, [again], 'gh-acme');
  upsertJobsBatch(db, [again], 'gh-acme');
  const row = getJobById(db, full.id);
  assert.equal(row.repost_count, 1);
  assert.equal(row.liveness.level, 'aging');
  db.close();
});

test('Ranking blends score, city and freshness: a strong Hyderabad match beats a weak Bengaluru one', () => {
  const db = initDb(':memory:');
  upsertJobsBatch(db, [mk({ title: 'QA Intern', applyUrl: 'https://a.test/1' }), mk({ title: 'Software Engineer Intern', location: 'Hyderabad, India', applyUrl: 'https://a.test/2' })], null);
  db.prepare("UPDATE jobs SET match_score = 45 WHERE title = 'QA Intern'").run();
  db.prepare("UPDATE jobs SET match_score = 90 WHERE title != 'QA Intern'").run();
  assert.equal(queryJobs(db, {}).jobs[0].location, 'Hyderabad, India');
  assert.equal(jobLiveness({ source_type: 'linkedin_guest', posted_at: new Date(Date.now() - 90 * 864e5).toISOString() }).level, 'doubtful');
  db.close();
});

test('Tracker: applying sets a follow-up, undo clears it, stages are recorded and feed the insights', () => {
  const db = initDb(':memory:');
  const job = mk();
  upsertJobsBatch(db, [job], null);
  let j = updateJob(db, job.id, { status: 'applied', resume_label: 'Backend v2' });
  assert.ok(j.applied_at && j.next_action_at && /follow up/i.test(j.next_action_note));
  j = updateJob(db, job.id, { status: 'new' });
  assert.equal(j.applied_at, null);
  assert.equal(j.next_action_at, null);
  updateJob(db, job.id, { status: 'applied' });
  updateJob(db, job.id, { status: 'interview', interview_at: new Date(Date.now() + 864e5).toISOString() });
  updateJob(db, job.id, { status: 'rejected' });
  const ins = getInsights(db);
  assert.deepEqual(ins.funnel, { applied: 1, screen: 1, interview: 1, offer: 0 });
  assert.equal(ins.byResume[0].name, 'Backend v2');
  assert.equal(getJobEvents(db, job.id).filter((e) => e.kind === 'status').length, 5);
  assert.throws(() => updateJob(db, job.id, { status: 'nope' }), /status must be/);
  assert.throws(() => updateJob(db, job.id, { interview_at: 'soon' }), /valid date/);
  assert.equal(updateJob(db, 'missing', {}), null);
  db.close();
});

test('Manual jobs: added, tracked, never duplicated, link validated', () => {
  const db = initDb(':memory:');
  const a = addManualJob(db, { title: 'SDE Intern', company: 'Campus Co', apply_url: 'https://campus.test/1', status: 'applied', notes: 'via placement cell' });
  assert.equal(a.status, 'applied');
  assert.equal(a.user_notes, 'via placement cell');
  const b = addManualJob(db, { title: 'SDE Intern', company: 'Campus Co', apply_url: 'https://campus.test/1' });
  assert.equal(b.id, a.id);
  assert.throws(() => addManualJob(db, { title: 'x', company: 'y', apply_url: 'javascript:alert(1)' }), /http/);
  assert.throws(() => addManualJob(db, { title: 'x' }), /required/);
  db.close();
});

test('Today, saved searches and calendar', () => {
  const db = initDb(':memory:');
  const soon = mk({ title: 'Backend Intern', applyUrl: 'https://a.test/soon', deadlineAt: new Date(Date.now() + 864e5).toISOString() });
  const other = mk({ applyUrl: 'https://a.test/other' });
  upsertJobsBatch(db, [soon, other], null);
  updateJob(db, soon.id, { status: 'saved' });
  updateJob(db, other.id, { status: 'applied', next_action_at: new Date(Date.now() - 36e5).toISOString(), next_action_note: 'Email the recruiter' });
  const t = getToday(db);
  assert.equal(t.closing[0].id, soon.id);
  assert.equal(t.actions[0].next_action_note, 'Email the recruiter');
  assert.equal(t.week.applied, 1);
  assert.equal(t.setup.find((s) => s.id === 'track').done, true);

  const s = createSavedSearch(db, { name: 'Backend', params: { q: 'backend' } });
  assert.equal(listSavedSearches(db)[0].newCount, 0);
  db.prepare('UPDATE saved_searches SET last_viewed_at = ?').run('2020-01-01T00:00:00.000Z');
  upsertJobsBatch(db, [mk({ title: 'Backend Engineer Intern', applyUrl: 'https://a.test/b2' })], null);
  assert.equal(listSavedSearches(db)[0].newCount, 1);
  assert.ok(touchSavedSearch(db, s.id));
  assert.equal(listSavedSearches(db)[0].newCount, 0);
  assert.ok(deleteSavedSearch(db, s.id));

  const ics = buildCalendar(db);
  assert.match(ics, /SUMMARY:Apply by: Acme\\, Backend Intern/);
  assert.ok(ics.endsWith('END:VCALENDAR\r\n'));
  db.close();
});

test('Profile: graduation year, CGPA, contact and answers persist; unknown contact keys are dropped', () => {
  const db = initDb(':memory:');
  assert.equal(getProfile(db).graduation_year, defaultGraduationYear());
  const p = updateProfile(db, { graduation_year: 2027, cgpa: '8.4', contact: { email: 'a@b.test', evil: 'x' }, answers: [{ q: 'Why us?', a: 'Because.' }, { q: '', a: '' }] });
  assert.equal(p.graduation_year, 2027);
  assert.equal(p.cgpa, 8.4);
  assert.deepEqual(p.contact, { email: 'a@b.test' });
  assert.equal(p.answers.length, 1);
  db.close();
});

test('Polling: sources with nothing for freshers slow to daily, failing ones back off', () => {
  const s = { scrape_interval_mins: 30, tier: 1 };
  assert.equal(effectiveIntervalMins({ ...s, yield_early: null }), 30);
  assert.equal(effectiveIntervalMins({ ...s, yield_early: 3, yield_reachable: 9 }), 30);
  assert.equal(effectiveIntervalMins({ ...s, yield_early: 0, yield_reachable: 9 }), 240);
  assert.equal(effectiveIntervalMins({ ...s, yield_early: 0, yield_reachable: 0 }), 1440);
  assert.equal(effectiveIntervalMins({ ...s, error_streak: 3 }), 240);
  assert.equal(effectiveIntervalMins({ scrape_interval_mins: 180, tier: 2, yield_early: 0, yield_reachable: 0 }), 180);
});

test('Workday: India filter from a nested facet or from city values, and only fresher titles are opened', async () => {
  const nested = [{ facetParameter: 'locationMainGroup', values: [{ facetParameter: 'locationHierarchy1', values: [{ descriptor: 'India', id: 'in1', count: 40 }, { descriptor: 'Ireland', id: 'ie', count: 5 }] }] }];
  assert.deepEqual(findWorkdayIndiaFacet(nested).appliedFacets, { locationHierarchy1: ['in1'] });
  const cities = [{ facetParameter: 'locations', values: [{ descriptor: 'Pune, India', id: 'p', count: 3 }, { descriptor: 'Bengaluru', id: 'b', count: 4 }, { descriptor: 'Indianapolis, Indiana', id: 'x', count: 9 }] }];
  assert.deepEqual(findWorkdayIndiaFacet(cities).appliedFacets, { locations: ['p', 'b'] });
  assert.equal(findWorkdayIndiaFacet([]), null);
  assert.equal(detailPriority('Software Engineer Intern'), 0);
  assert.equal(detailPriority('Software Engineer'), 1);
  assert.equal(detailPriority('Senior Software Engineer'), 9);
  assert.equal(detailPriority('Legal Analyst'), 9);

  const opened = [];
  const fetchImpl = async (url, opts) => {
    if (opts.method === 'POST') {
      const body = JSON.parse(opts.body);
      if (!body.appliedFacets.locationHierarchy1) return jsonRes({ total: 900, facets: nested, jobPostings: [{ title: 'US Intern', externalPath: '/job/us', locationsText: 'Austin' }] });
      return jsonRes({ total: 2, jobPostings: [{ title: 'Software Intern', externalPath: '/job/a_R1', locationsText: '2 Locations', bulletFields: ['R1'] }, { title: 'Senior Manager', externalPath: '/job/b_R2', locationsText: 'Pune' }] });
    }
    opened.push(url);
    return jsonRes({ jobPostingInfo: { title: 'Software Intern', jobReqId: 'R1', location: 'Dublin', additionalLocations: ['Bengaluru, India'], jobDescription: '<p>Java</p>', startDate: '2026-12-20' } });
  };
  const jobs = await scrapeWorkday({ id: 'wd-t', config: { tenant: 't', wdNum: 1, site: 'S', companyName: 'T' }, fetchOptions: { fetchImpl, minGapMs: 0 } });
  assert.equal(jobs.length, 1);
  assert.equal(jobs[0].location, 'Bengaluru, India');
  assert.equal(opened.length, 1);
  assert.equal(jobs.fullSnapshot, true);
});

test('Details already stored are not fetched again', () => {
  const db = initDb(':memory:');
  const j = mk({ applyUrl: 'https://t.test/a', descriptionHtml: `<p>${'React '.repeat(80)}</p>`, descriptionText: '' });
  upsertJobsBatch(db, [j], null);
  const items = [{ u: 'https://t.test/a', t: 'Software Intern' }, { u: 'https://t.test/b', t: 'Software Engineer' }, { u: 'https://t.test/c', t: 'Graduate Developer' }];
  const plan = planDetailFetches(items, { db, getUrl: (i) => i.u, getTitle: (i) => i.t, limit: 1 });
  assert.equal(plan.stored.size, 1);
  assert.deepEqual(plan.toFetch.map((i) => i.u), ['https://t.test/c']);
  db.close();
});

test('Oracle and SmartRecruiters ask for India only', async () => {
  const urls = [];
  const oracleFetch = async (url) => {
    urls.push(url);
    if (url.includes('limit=1')  && !url.includes('limit=1,') && !url.includes('locationId')) return jsonRes({ items: [{ locationsFacet: [{ Id: 9, Name: 'India', TotalCount: 1 }] }] });
    if (url.includes('Details')) return jsonRes({ items: [{ ExternalDescriptionStr: '<p>Python</p>' }] });
    return jsonRes({ items: [{ requisitionList: [{ Id: '77', Title: 'Software Engineer Intern', PrimaryLocation: 'Pune, India', PostedDate: '2026-12-20' }] }] });
  };
  const o = await scrapeOracleHcm({ id: 'o', config: { host: 'h.test', site: 'CX', companyName: 'H' }, fetchOptions: { fetchImpl: oracleFetch, minGapMs: 0 } });
  assert.equal(o.length, 1);
  assert.match(o[0].description_text, /Python/);
  assert.ok(urls.some((u) => u.includes('locationId=9')));

  const srUrls = [];
  const s = await scrapeSmartRecruiters({
    id: 's',
    config: { slug: 'Co', companyName: 'Co' },
    fetchOptions: { minGapMs: 0, fetchImpl: async (u) => (srUrls.push(u), u.includes('country=in') ? jsonRes({ totalFound: 1, content: [{ id: '5', name: 'Junior Developer', location: { city: 'Pune', country: 'in' } }] }) : jsonRes({ jobAd: { sections: { jobDescription: { text: 'Go' } } } })) },
  });
  assert.equal(s[0].location, 'Pune, India');
  assert.ok(srUrls[0].includes('country=in'));
});

test('Eightfold positions map to India locations and epoch dates', () => {
  const j = mapEightfoldPosition({ id: 1, name: 'SWE Intern', locations: ['Austin, TX', 'Bangalore, Karnataka, India'], postedTs: 1766102400, workLocationOption: 'hybrid' }, { id: '8f-x', config: { host: 'c.test', companyName: 'X' } });
  assert.equal(j.location, 'Bangalore, Karnataka, India');
  assert.equal(j.work_mode, 'hybrid');
  assert.equal(j.posted_at.slice(0, 10), '2025-12-19');
});

test('Off-campus feeds: headlines become company, role and city; news and old posts are skipped', () => {
  assert.deepEqual(
    (({ company, role, cities }) => ({ company, role, cities }))(parseDriveTitle('Qualys Software Engineer Hiring 2026 &#124; Software Engineer &#124; Pune — Apply Now')),
    { company: 'Qualys', role: 'Software Engineer', cities: ['Pune'] }
  );
  assert.equal(parseDriveTitle('NTT DATA Hiring 2026-2027 | Mass Recruitment for Data Engineer | Apply Now').company, 'NTT DATA');
  assert.equal(parseDriveTitle('India Job Market Today: 1.38 Crore Jobs'), null);
  const item = (t, d) => `<item><title>${t}</title><link>https://blog.test/x</link><pubDate>${d.toUTCString()}</pubDate></item>`;
  const xml = `<rss>${item('Infosys Off Campus Drive 2027 | Systems Engineer | 2027 Batch', new Date())}${item('Wipro Off Campus Drive 2026 | Engineer', new Date(Date.now() - 60 * 864e5))}</rss>`;
  const jobs = parseOffcampusFeed(xml, 'https://blog.test/feed/', { id: 'x' });
  assert.equal(jobs.length, 1);
  assert.deepEqual(jobs[0].eligibility.batches, ['2027']);
});

test('Programs: cached for a day, past deadlines hidden, a failed refresh keeps the old copy', async () => {
  const db = initDb(':memory:');
  let calls = 0;
  const fetchImpl = async () => (calls++, jsonRes([{ hash: 'a', role: 'Summer Program', url: 'https://p.test', deadline: '2099-01-01' }, { hash: 'b', role: 'Old', url: 'https://p.test/2', deadline: '2020-01-01' }, { role: 'bad', url: 'javascript:1' }]));
  assert.equal((await getPrograms(db, { fetchImpl })).programs.length, 1);
  await getPrograms(db, { fetchImpl });
  assert.equal(calls, 1);
  const failed = await getPrograms(db, { force: true, fetchImpl: async () => jsonRes({}, 404) });
  assert.equal(failed.programs.length, 1);
  assert.ok(failed.error);
  assert.ok(hideProgram(db, 'a'));
  assert.equal((await getPrograms(db, { fetchImpl })).programs.length, 0);
  db.close();
});

test('Every default source has a unique id and an adapter', () => {
  const ids = DEFAULT_SOURCES.map((s) => s.id);
  assert.equal(new Set(ids).size, ids.length);
  for (const s of DEFAULT_SOURCES) assert.ok(ADAPTER_MAP[s.type], s.id);
});

test('Server: new endpoints work and other sites or rebound hosts are refused', async () => {
  const { db, server } = createApp({ dbPath: ':memory:' });
  setSetting(db, 'programs_fetched_at', new Date().toISOString());
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const post = (path, body, headers = {}) => fetch(base + path, { method: 'POST', body: JSON.stringify(body), headers });
  try {
    const created = await post('/api/jobs', { title: 'SDE Intern', company: 'Z' });
    assert.equal(created.status, 201);
    const { job } = await created.json();
    const patched = await fetch(`${base}/api/jobs/${job.id}`, { method: 'PATCH', body: JSON.stringify({ status: 'bogus' }) });
    assert.equal(patched.status, 400);
    for (const p of ['/api/today', '/api/insights', '/api/programs', '/api/searches', '/api/sources']) assert.equal((await fetch(base + p)).status, 200, p);
    assert.match(await (await fetch(`${base}/api/calendar.ics`)).text(), /BEGIN:VCALENDAR/);
    assert.equal((await post('/api/jobs', { title: 'a', company: 'b' }, { Origin: 'https://evil.test' })).status, 403);
    const http = await import('node:http');
    const status = await new Promise((resolve) => http.get({ host: '127.0.0.1', port: server.address().port, path: '/api/profile', headers: { Host: 'evil.test' } }, (r) => (r.resume(), resolve(r.statusCode))));
    assert.equal(status, 403);
  } finally {
    server.closeAllConnections?.();
    await new Promise((r) => server.close(r));
    db.close();
  }
});

test('Extension autofill: labels map to the right detail, and personal questions are left alone', async () => {
  const vm = await import('node:vm');
  const fs = await import('node:fs');
  const ctx = vm.createContext({});
  vm.runInContext(fs.readFileSync(new URL('../extension/autofill.js', import.meta.url), 'utf8'), ctx);
  const cases = {
    'First Name *': 'first_name', 'Full name': 'full_name', 'Email ID': 'email', 'LinkedIn Profile URL': 'linkedin', 'Github': 'github',
    'Mobile Number': 'phone', 'College / University name': 'college', 'Year of Graduation': 'graduation_year', 'Graduation year': 'graduation_year',
    'Current CGPA (out of 10)': 'cgpa', 'Current city': 'city', 'Resume link (Google Drive)': 'resume_link', 'Notice period': 'notice', job_application_last_name: 'last_name',
    "Father's name": '', 'Company name': '', 'Referrer email': '', 'Emergency contact number': '', Gender: '', 'Date of birth': '', 'Expected salary': '', 'Aadhaar number': '', 'Country code': '', 'Are you willing to relocate to this city?': '', 'Username': '',
  };
  for (const [label, want] of Object.entries(cases)) assert.equal(ctx.jobbyMatch(label), want, label);
  const answers = [{ q: 'Why do you want to join this company?', a: 'Because.' }, { q: 'Tell us about a project you are proud of', a: 'Jobby.' }];
  assert.equal(ctx.jobbyAnswer('Why do you want to join us at our company?', answers), 'Because.');
  assert.equal(ctx.jobbyAnswer('Describe a project you are most proud of.', answers), 'Jobby.');
  assert.equal(ctx.jobbyAnswer('Do you have a valid driving licence?', answers), '');
});
