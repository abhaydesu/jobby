import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import net from 'node:net';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  stripHtmlToText,
  sanitizeHtml,
  extractSkills,
  extractSalary,
  extractExperience,
  extractEligibility,
  extractWorkMode,
  extractVisaSponsorship,
  classifyLocationTier,
  classifyRoleCategory,
  classifySpecialization,
} from '../src/nlp.js';
import { scoreJobAgainstProfile, parseResumeText, generateOutreachKit } from '../src/matcher.js';
import { initDb, getProfile, updateProfile, upsertJobsBatch, queryJobs, deleteJobsFtsWhere, buildConfigForAts, pruneDatabase, maybePruneDatabase, compactDatabaseOnce, getAlertableJobs, recordSourceHealth, getSourcesHealth, getSourceCandidates, expireStaleJobs, blockCompanyInProfile } from '../src/db.js';
import { normalizeJobPayload, fetchWithHardening, computeDedupeHash, normalizeCityAliases, canonicalizeApplyUrl } from '../src/scrapers/normalize.js';
import { detectAtsFromText, detectAllAtsFromText, extractJsonLdJobPostings } from '../src/scrapers/fingerprinter.js';
import { resolveOffsiteAtsUrls, scanJobsForAtsCandidates, verifyPendingCandidates } from '../src/scrapers/autodiscover.js';
import { parseJobAlertEmail } from '../src/importer.js';
import { listManualChecks, markManualCheck, sourceCareersUrl } from '../src/manual-checks.js';
import { ScrapeScheduler } from '../src/scheduler.js';
import { parseHnPost, extractHnRoles } from '../src/scrapers/aggregators.js';
import {
  extractKekaPortalId,
  parseKekaJobs,
  extractZohoRecruitJobs,
  parseZohoRecruitHtml,
  parseFreshteamListing,
  parseFreshteamJobPage,
  scrapeFreshteam,
} from '../src/scrapers/indian-ats.js';
import { parseWorkdayListings, parseOracleHcm, parsePersonioXml, parseTeamtailorRss } from '../src/scrapers/ats.js';
import {
  parseAmazonJobs,
  parseGoogleCareersHtml,
  parseAtlassianListings,
  parseAppleCareersHtml,
  parseInternshalaHtml,
  parseLinkedInGuestCards,
  scrapeLinkedInGuest,
  extractHnContacts,
} from '../src/scrapers/aggregators.js';
import { parseYcPageProps, mapYcPosting, normalizeYcLocation, ycSalaryToText, scrapeYCJobs } from '../src/scrapers/startups.js';
import { parseCutshortSitemap, selectCutshortCandidates, parseCutshortJobPage } from '../src/scrapers/india.js';
import { mapUnstopOpportunity, scrapeUnstop } from '../src/scrapers/unstop.js';
import { saveEmailSyncConfig, scrapeEmailAlerts, getEmailSyncStatus, clearEmailSyncConfig } from '../src/mail-sync.js';
import { createApp } from '../src/server.js';

test('NLP: HTML stripping and XSS sanitization', () => {
  const dirty = '<p>Build <strong>TypeScript</strong> APIs.</p><script>alert(1)</script><img src=x onerror="evil()">';
  const cleanHtml = sanitizeHtml(dirty);
  assert.ok(!cleanHtml.includes('<script>'));
  assert.ok(!cleanHtml.includes('onerror'));
  assert.ok(cleanHtml.includes('<strong>TypeScript</strong>'));

  const encoded = '&lt;p&gt;Hello &amp; welcome&lt;/p&gt;';
  assert.equal(stripHtmlToText(encoded), 'Hello & welcome');
});

test('NLP: skill extraction handles edge cases and avoids Go false positives', () => {
  const prose = 'We are going to build good software with TypeScript, React, PostgreSQL, C++, and Go services on Kubernetes.';
  const skills = extractSkills(prose);
  assert.ok(skills.includes('TypeScript'));
  assert.ok(skills.includes('React'));
  assert.ok(skills.includes('PostgreSQL'));
  assert.ok(skills.includes('C++'));
  assert.ok(skills.includes('Go'));
  assert.ok(skills.includes('Kubernetes'));

  const falseGo = 'You will have a good time going forward with Python and Django.';
  const skillsNoGo = extractSkills(falseGo);
  assert.ok(!skillsNoGo.includes('Go'));
  assert.ok(skillsNoGo.includes('Python'));
  assert.ok(skillsNoGo.includes('Django'));
});

test('NLP: salary extractor parses annual/hourly ranges and ignores funding noise', () => {
  const fundingText = 'We just raised $50M Series B at a $400M valuation! Compensation is $160,000 - $205,000 per year.';
  const sal = extractSalary(fundingText);
  assert.equal(sal.min, 160000);
  assert.equal(sal.max, 205000);
  assert.equal(sal.currency, 'USD');

  const hourly = extractSalary('Contract rate: $75/hr - $95/hr.');
  assert.equal(hourly.min, 75 * 2080);
  assert.equal(hourly.max, 95 * 2080);
  assert.equal(hourly.estimated, false);

  const inrMo = extractSalary('Stipend: ₹50,000 - ₹80,000/month during internship.');
  assert.equal(inrMo.currency, 'INR');
  assert.equal(inrMo.min, 50000 * 12);
  assert.equal(inrMo.max, 80000 * 12);
  assert.equal(inrMo.estimated, false);

  const inrLpa = extractSalary('CTC: 14 - 18 LPA for freshers.');
  assert.equal(inrLpa.currency, 'INR');
  assert.equal(inrLpa.min, 1400000);
  assert.equal(inrLpa.max, 1800000);
});

test('NLP: experience, seniority, work mode, and visa sponsorship', () => {
  const exp = extractExperience('Requires 5-8 years of experience building distributed systems.', 'Senior Backend Engineer');
  assert.equal(exp.min, 5);
  assert.equal(exp.max, 8);
  assert.equal(exp.seniority, 'senior');

  assert.equal(extractWorkMode('This is a 100% remote position', 'Anywhere', 'Software Engineer'), 'remote');
  assert.equal(extractWorkMode('3 days a week in-office', 'San Francisco, CA', 'Hybrid Product Engineer'), 'hybrid');

  assert.equal(extractVisaSponsorship('Visa sponsorship available for qualified candidates.'), true);
  assert.equal(extractVisaSponsorship('We are unable to sponsor visas at this time.'), false);
});

test('Matcher: 100-point scoring, resume parser, and tailoring generator', () => {
  const profile = {
    name: 'Alex',
    target_titles: ['Full-Stack Engineer', 'Senior Software Engineer'],
    primary_skills: ['TypeScript', 'React', 'Node.js', 'PostgreSQL', 'AWS'],
    secondary_skills: ['Docker', 'LLMs'],
    excluded_skills: ['PHP'],
    target_companies: ['Acme AI'],
    excluded_companies: [],
    experience_years: 5,
    preferred_seniority: ['senior'],
    work_modes: ['remote'],
    preferred_locations: ['Remote', 'US'],
    min_salary: 150000,
    weights: { title: 30, skills: 35, location: 15, salary: 10, experience: 10 },
  };

  const strongJob = {
    title: 'Senior Full-Stack Engineer',
    company: 'Acme AI',
    location: 'Remote (Worldwide)',
    work_mode: 'remote',
    seniority: 'senior',
    experience_min: 4,
    salary_min: 165000,
    salary_max: 200000,
    skills: ['TypeScript', 'React', 'Node.js', 'PostgreSQL', 'Docker', 'Kubernetes'],
    description_text: 'Build TypeScript React Node.js PostgreSQL apps with Kubernetes.',
    visa_sponsorship: true,
  };

  const weakJob = {
    title: 'WordPress PHP Intern',
    company: 'Legacy Shop',
    location: 'London, UK',
    work_mode: 'onsite',
    seniority: 'intern',
    experience_min: 0,
    salary_min: 30000,
    salary_max: 40000,
    skills: ['PHP'],
    description_text: 'WordPress PHP maintenance on site.',
    visa_sponsorship: false,
  };

  const strongScore = scoreJobAgainstProfile(strongJob, profile);
  const weakScore = scoreJobAgainstProfile(weakJob, profile);

  assert.ok(strongScore.score >= 85, `Expected strong match >= 85, got ${strongScore.score}`);
  assert.ok(weakScore.score <= 25, `Expected weak match <= 25, got ${weakScore.score}`);
  assert.ok(strongScore.breakdown.matchedPrimary.includes('TypeScript'));
  assert.ok(strongScore.breakdown.missingJobSkills.includes('Kubernetes'));

  const parsed = parseResumeText(
    'Senior Full-Stack Engineer with 6+ years of experience. Built production TypeScript, React, Next.js, Python, FastAPI, PostgreSQL, and AWS microservices.'
  );
  assert.ok(parsed.primary_skills.includes('TypeScript'));
  assert.ok(parsed.primary_skills.includes('Python'));
  assert.ok(parsed.experience_years >= 6);

  // A student resume's education years must not be read as work experience
  const student = parseResumeText('B.Tech Computer Science, 2023 - 2027. Projects in React, Node.js and PostgreSQL.');
  assert.equal(student.experience_years, 0);
  assert.deepEqual(student.preferred_seniority, ['intern', 'junior']);
  assert.ok(!student.target_titles.some((t) => /senior/i.test(t)));
});

test('Fingerprinter: detects Greenhouse, Ashby, Lever, and Schema.org JobPosting JSON-LD', () => {
  assert.deepEqual(detectAtsFromText('https://boards.greenhouse.io/stripe/jobs/123'), {
    type: 'greenhouse',
    slug: 'stripe',
  });
  assert.deepEqual(detectAtsFromText('<iframe src="https://jobs.ashbyhq.com/linear"></iframe>'), {
    type: 'ashby',
    slug: 'linear',
  });
  assert.deepEqual(detectAtsFromText('https://jobs.lever.co/mistral'), {
    type: 'lever',
    slug: 'mistral',
  });

  const htmlWithLd = `
    <html><head>
    <script type="application/ld+json">
    {
      "@context": "https://schema.org/",
      "@type": "JobPosting",
      "title": "Staff Distributed Systems Engineer",
      "hiringOrganization": { "name": "CloudNova" },
      "jobLocationType": "TELECOMMUTE",
      "baseSalary": { "currency": "USD", "value": { "minValue": 190000, "maxValue": 230000, "unitText": "YEAR" } },
      "description": "<p>Work on Rust, Go, and Kubernetes.</p>",
      "url": "https://cloudnova.example/jobs/1"
    }
    </script></head></html>`;
  const ldJobs = extractJsonLdJobPostings(htmlWithLd, 'custom-cloudnova', 'https://cloudnova.example/careers');
  assert.equal(ldJobs.length, 1);
  assert.equal(ldJobs[0].title, 'Staff Distributed Systems Engineer');
  assert.equal(ldJobs[0].work_mode, 'remote');
  assert.equal(ldJobs[0].salary_min, 190000);
});

test('Database: FTS rows are tracked by rowid; updates and deletes keep the contentless index consistent', () => {
  const db = initDb(':memory:');
  const mk = (title, desc) =>
    normalizeJobPayload({
      sourceId: 'gh-fts',
      sourceType: 'greenhouse',
      externalId: '7',
      title,
      company: 'FtsCorp',
      location: 'Bengaluru, India',
      descriptionHtml: `<p>${desc}</p>`,
      applyUrl: 'https://boards.greenhouse.io/ftscorp/jobs/7',
    });
  upsertJobsBatch(db, [mk('Software Engineer', 'React and Node.js')], 'gh-fts');
  upsertJobsBatch(db, [mk('Software Engineer', 'React, Node.js and Kafka streaming pipelines')], 'gh-fts');

  const ftsRows = db.prepare('SELECT rowid FROM jobs_fts').all();
  assert.equal(ftsRows.length, 1, 'an update replaces the FTS row instead of adding a second one');
  const job = db.prepare('SELECT id, fts_rowid FROM jobs').get();
  assert.equal(job.fts_rowid, ftsRows[0].rowid);
  assert.deepEqual(db.prepare("SELECT rowid FROM jobs_fts WHERE jobs_fts MATCH 'kafka'").all().map((r) => r.rowid), [job.fts_rowid]);
  // Contentless index: no second copy of the description is stored
  assert.equal(db.prepare('SELECT description_text FROM jobs_fts').get().description_text, null);
  assert.equal(queryJobs(db, { q: 'kafka', seniority: 'all', roleCategory: 'all' }).jobs.length, 1);


  // Index stays consistent through update ('delete' command with the exact old values) and delete
  db.exec("INSERT INTO jobs_fts (jobs_fts) VALUES ('integrity-check')");
  assert.equal(db.prepare("SELECT COUNT(*) AS c FROM jobs_fts WHERE jobs_fts MATCH 'react'").get().c, 1);
  deleteJobsFtsWhere(db, 'source_id = ?', 'gh-fts');
  assert.equal(db.prepare("SELECT COUNT(*) AS c FROM jobs_fts WHERE jobs_fts MATCH 'react'").get().c, 0);
  db.exec("INSERT INTO jobs_fts (jobs_fts) VALUES ('integrity-check')");
  // contentless_delete=1 leaks internal rowids > 2^53 into last_insert_rowid, which makes node:sqlite's .run() throw
  assert.doesNotMatch(db.prepare("SELECT sql FROM sqlite_master WHERE name = 'jobs_fts'").get().sql, /contentless_delete/);
  db.close();
});

test('Database: deduplication preserves CRM state and FTS5 search + profile rescoring work', () => {
  const db = initDb(':memory:');
  const job1 = normalizeJobPayload({
    sourceId: 'gh-test',
    sourceType: 'greenhouse',
    externalId: '101',
    title: 'Senior Full-Stack Engineer',
    company: 'TestCorp',
    location: 'Remote',
    explicitRemote: true,
    descriptionHtml: '<p>TypeScript, React, Node.js, PostgreSQL, AWS. Salary $160,000 - $190,000.</p>',
    applyUrl: 'https://boards.greenhouse.io/testcorp/jobs/101',
  });

  const firstInsert = upsertJobsBatch(db, [job1], 'gh-test');
  assert.equal(firstInsert.newCount, 1);

  db.prepare("UPDATE jobs SET status = 'saved', user_notes = 'Great team' WHERE id = ?").run(job1.id);

  // Re-ingest duplicate from another board -> should update without creating duplicate or wiping status
  const job1Dup = normalizeJobPayload({
    sourceId: 'agg-remotive',
    sourceType: 'remotive',
    externalId: 'rem-999',
    title: 'Senior Full-Stack Engineer',
    company: 'TestCorp Inc.',
    location: 'Remote',
    explicitRemote: true,
    descriptionHtml: '<p>TypeScript, React, Node.js, PostgreSQL, AWS.</p>',
    applyUrl: 'https://remotive.com/job/999',
  });
  const secondInsert = upsertJobsBatch(db, [job1Dup], 'agg-remotive');
  assert.equal(secondInsert.newCount, 0);
  assert.equal(secondInsert.updatedCount, 1);

  const res = queryJobs(db, { q: 'PostgreSQL', minScore: 40, seniority: 'all' });
  assert.equal(res.total, 1);
  assert.equal(res.jobs[0].status, 'saved');
  assert.equal(res.jobs[0].user_notes, 'Great team');

  updateProfile(db, { target_titles: ['Dentist'], primary_skills: ['Dentistry'], work_modes: ['onsite'] });
  const afterRescore = queryJobs(db, { seniority: 'all' });
  assert.ok(afterRescore.jobs[0].match_score < res.jobs[0].match_score);
  db.close();
});

test('Final-Year Intern/Fresher filter & Bangalore/Remote priority ordering', () => {
  assert.equal(classifyLocationTier('Bengaluru, India', 'onsite'), 'bangalore');
  assert.equal(classifyLocationTier('Hyderabad, India', 'hybrid'), 'india');
  assert.equal(classifyLocationTier('Berlin, Germany', 'onsite'), 'abroad');
  // Remote is only "remote" for an India-based candidate if it isn't locked to another country
  assert.equal(classifyLocationTier('Remote', 'remote'), 'remote');
  assert.equal(classifyLocationTier('Remote (Anywhere in the World)', 'remote'), 'remote');
  assert.equal(classifyLocationTier('Remote - India', 'remote'), 'remote');
  assert.equal(classifyLocationTier('Remote, APAC', 'remote'), 'remote');
  assert.equal(classifyLocationTier('San Francisco, CA', 'remote'), 'remote_restricted');
  assert.equal(classifyLocationTier('Remote (USA)', 'remote'), 'remote_restricted');
  assert.equal(classifyLocationTier('Remote - US', 'remote'), 'remote_restricted');
  assert.equal(classifyLocationTier('Home based - EMEA', 'remote'), 'remote_restricted');
  assert.equal(classifyLocationTier('San Francisco / Remote', 'remote'), 'remote_restricted');
  assert.equal(classifyLocationTier('Anywhere in France', 'remote'), 'remote_restricted');
  assert.equal(classifyLocationTier('Remote', 'remote', 'Candidates must be located in the United States.'), 'remote_restricted');

  const expNewGrad = extractExperience('Ideal for final-year students pursuing a Bachelor degree.', 'Software Engineer (2026)');
  assert.equal(expNewGrad.seniority, 'junior');

  const db = initDb(':memory:');
  const seniorRole = normalizeJobPayload({
    sourceId: 'gh-test',
    sourceType: 'greenhouse',
    externalId: 's1',
    title: 'Staff Distributed Systems Engineer',
    company: 'BigCo',
    location: 'Bengaluru, India',
    descriptionHtml: '<p>8+ years experience in Go and Kubernetes.</p>',
    applyUrl: 'https://example.com/s1',
  });
  const berlinIntern = normalizeJobPayload({
    sourceId: 'gh-test',
    sourceType: 'greenhouse',
    externalId: 'i1',
    title: 'Software Engineer Intern',
    company: 'EuroCo',
    location: 'Berlin, Germany',
    descriptionHtml: '<p>TypeScript, React, Python, PostgreSQL, AWS, Docker.</p>',
    applyUrl: 'https://example.com/i1',
  });
  const remoteFresher = normalizeJobPayload({
    sourceId: 'gh-test',
    sourceType: 'greenhouse',
    externalId: 'f1',
    title: 'Software Engineer - New Grad',
    company: 'RemoteCo',
    location: 'Remote',
    explicitRemote: true,
    descriptionHtml: '<p>TypeScript, React, Node.js.</p>',
    applyUrl: 'https://example.com/f1',
  });
  const blrIntern = normalizeJobPayload({
    sourceId: 'gh-test',
    sourceType: 'greenhouse',
    externalId: 'b1',
    title: 'Backend Engineer Intern',
    company: 'Razorpay',
    location: 'Bengaluru, India',
    descriptionHtml: '<p>Python, Go, PostgreSQL.</p>',
    applyUrl: 'https://example.com/b1',
  });

  upsertJobsBatch(db, [seniorRole, berlinIntern, remoteFresher, blrIntern], 'gh-test');

  // Default queryJobs hides Staff/Senior roles AND roles abroad; orders Bangalore -> Remote
  const defaultFeed = queryJobs(db, {});
  assert.equal(defaultFeed.total, 2);
  assert.equal(defaultFeed.jobs[0].company, 'Razorpay');
  assert.equal(defaultFeed.jobs[1].company, 'RemoteCo');

  // Abroad roles are still reachable explicitly
  const abroad = queryJobs(db, { locationPriority: 'global' });
  assert.equal(abroad.total, 1);
  assert.equal(abroad.jobs[0].company, 'EuroCo');
  assert.equal(abroad.jobs[0].match_breakdown.locationTier, 'abroad');
  const everywhere = queryJobs(db, { locationPriority: 'all' });
  assert.equal(everywhere.total, 3);
  // The Berlin intern must score well below the equivalent Bengaluru intern
  assert.ok(abroad.jobs[0].match_score + 25 <= defaultFeed.jobs[0].match_score);

  // Explicit Bangalore filter works
  const blrOnly = queryJobs(db, { locationPriority: 'bangalore' });
  assert.equal(blrOnly.total, 1);
  assert.equal(blrOnly.jobs[0].company, 'Razorpay');

  // Explicit seniority=all reveals Staff role too (still excluding abroad)
  const allRoles = queryJobs(db, { seniority: 'all' });
  assert.equal(allRoles.total, 3);

  // No synthetic pay: jobs without a stated salary have none
  assert.ok(defaultFeed.jobs.every((j) => j.salary_min === null && !j.is_salary_estimated));

  // hasSalaryOnly filters strictly to explicitly listed pay
  const listedJob = normalizeJobPayload({
    sourceId: 'gh-test',
    sourceType: 'greenhouse',
    externalId: 'listed-1',
    title: 'Frontend Engineer Intern',
    company: 'StartupXYZ',
    location: 'Bengaluru, India',
    descriptionHtml: '<p>Stipend: ₹45,000 - ₹60,000/month. React, TypeScript.</p>',
    applyUrl: 'https://example.com/listed-1',
  });
  upsertJobsBatch(db, [listedJob], 'gh-test');
  const listedOnly = queryJobs(db, { hasSalaryOnly: true });
  assert.equal(listedOnly.total, 1);
  assert.equal(listedOnly.jobs[0].company, 'StartupXYZ');
  assert.equal(listedOnly.jobs[0].is_salary_estimated, false);

  db.close();
});

test('HTTP API: end-to-end server routes work properly', async () => {
  const { db, server } = createApp({ dbPath: ':memory:' });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address();
  const baseUrl = `http://127.0.0.1:${addr.port}`;

  try {
    const job = normalizeJobPayload({
      sourceId: 'ashby-linear',
      sourceType: 'ashby',
      externalId: 'lin-1',
      title: 'Product Engineer (New Grad)',
      company: 'Linear',
      location: 'Remote',
      explicitRemote: true,
      descriptionHtml: '<p>TypeScript, React, GraphQL, Node.js. $170k - $210k.</p>',
      applyUrl: 'https://jobs.ashbyhq.com/linear/lin-1',
    });
    upsertJobsBatch(db, [job], 'ashby-linear');

    const health = await fetch(`${baseUrl}/api/health`).then((r) => r.json());
    assert.equal(health.ok, true);

    const list = await fetch(`${baseUrl}/api/jobs?q=Linear`).then((r) => r.json());
    assert.equal(list.total, 1);
    assert.equal(list.jobs[0].company, 'Linear');

    const detail = await fetch(`${baseUrl}/api/jobs/${job.id}`).then((r) => r.json());
    assert.equal(detail.job.id, job.id);

    const patched = await fetch(`${baseUrl}/api/jobs/${job.id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ status: 'applied', user_notes: 'Applied directly' }),
    }).then((r) => r.json());
    assert.equal(patched.job.status, 'applied');

    const skills = await fetch(`${baseUrl}/api/skills`).then((r) => r.json());
    assert.ok(Array.isArray(skills.topSkills));
  } finally {
    await new Promise((resolve) => server.close(resolve));
    db.close();
  }
});

test('Role discipline classification, tightened Associate seniority, Indiana/India guard & ATS patterns', () => {
  assert.equal(classifyRoleCategory('Software Engineer Intern', 'Engineering'), 'swe');
  assert.equal(classifyRoleCategory('Machine Learning Engineer', 'AI Research'), 'ai_data');
  assert.equal(classifyRoleCategory('Associate Product Manager', 'Product'), 'product_design');
  assert.equal(classifyRoleCategory('Cloud Security Engineer', 'Infrastructure'), 'devops_sec');
  assert.equal(classifyRoleCategory('Payroll Industrial Trainee', 'Finance'), 'non_tech');
  assert.equal(classifyRoleCategory('Credit Risk Operations Associate', 'Risk Operations'), 'non_tech');
  assert.equal(classifyRoleCategory('Accountant, Accounts Receivable', 'Finance'), 'non_tech');
  assert.equal(classifyRoleCategory('HR/TA - Associate', 'People'), 'non_tech');

  // Tightened Associate regex prevents non-tech ops/recruiter associates from triggering CS fresher seniority
  const riskOpsExp = extractExperience('1+ years of experience in risk operations.', 'Credit Risk Operations Associate');
  assert.notEqual(riskOpsExp.seniority, 'junior');

  // Indianapolis / Indiana must never classify as India
  assert.equal(classifyLocationTier('Indianapolis, IN', 'onsite'), 'abroad');
  assert.equal(classifyLocationTier('Indiana', 'onsite'), 'abroad');

  // New Rippling & Pinpoint fingerprinter signatures
  assert.deepEqual(detectAtsFromText('https://ats.rippling.com/rippling/jobs/abc-123'), {
    type: 'rippling',
    slug: 'rippling',
  });
  assert.deepEqual(detectAtsFromText('https://acme.pinpointhq.com/postings.json'), {
    type: 'pinpoint',
    slug: 'acme',
  });

  const db = initDb(':memory:');
  const profile = getProfile(db);

  const sweIntern = normalizeJobPayload({
    sourceId: 'gh-test',
    sourceType: 'greenhouse',
    externalId: 'swe-blr',
    title: 'Software Engineer Intern',
    company: 'Stripe',
    location: 'Bengaluru, India',
    descriptionHtml: '<p>TypeScript, React, Node.js, PostgreSQL.</p>',
    applyUrl: 'https://example.com/swe-blr',
  });
  const payrollTrainee = normalizeJobPayload({
    sourceId: 'gh-test',
    sourceType: 'greenhouse',
    externalId: 'payroll-blr',
    title: 'Payroll Industrial Trainee',
    company: 'Rubrik',
    location: 'Bengaluru, India',
    descriptionHtml: '<p>Manage payroll reconciliation and compliance going forward.</p>',
    applyUrl: 'https://example.com/payroll-blr',
  });
  const indianaNewGrad = normalizeJobPayload({
    sourceId: 'simplify-newgrad',
    sourceType: 'simplify',
    externalId: 'indiana-1',
    title: 'Software Engineer - New Grad',
    company: 'US Corp',
    location: 'Indianapolis, IN',
    descriptionHtml: '<p>Java, SQL.</p>',
    applyUrl: 'https://example.com/indiana-1',
  });

  // Non-tech role in Bengaluru should be penalized well below CS fresher SWE role
  const sweScore = scoreJobAgainstProfile(sweIntern, profile);
  const payrollScore = scoreJobAgainstProfile(payrollTrainee, profile);
  assert.ok(sweScore.score >= 85, `Expected SWE intern >= 85, got ${sweScore.score}`);
  assert.ok(payrollScore.score < 55, `Expected Payroll trainee < 55, got ${payrollScore.score}`);

  upsertJobsBatch(db, [sweIntern, payrollTrainee, indianaNewGrad], 'gh-test');

  // Default roleCategory='tech' excludes Payroll Trainee
  const techOnly = queryJobs(db, { roleCategory: 'tech' });
  assert.equal(techOnly.total, 1);
  assert.ok(techOnly.jobs.every((j) => j.title !== 'Payroll Industrial Trainee'));
  assert.equal(queryJobs(db, { roleCategory: 'tech', locationPriority: 'all' }).total, 2);

  // roleCategory='all' includes all functions
  const allFuncs = queryJobs(db, { roleCategory: 'all', locationPriority: 'all' });
  assert.equal(allFuncs.total, 3);

  // locationPriority='india' must include Bengaluru SWE intern and exclude Indianapolis
  const indiaOnly = queryJobs(db, { locationPriority: 'india', roleCategory: 'all' });
  assert.ok(indiaOnly.jobs.every((j) => !j.location.includes('Indianapolis')));
  assert.equal(indiaOnly.total, 2);

  db.close();
});

test('Fetch hardening: retries 429/Retry-After, caches ETag 304, and source_health auto-disables at 5 errors', async () => {
  const db = initDb(':memory:');
  let calls = 0;
  const delays = [];
  const fakeFetch = async (url, init) => {
    calls += 1;
    if (calls === 1) {
      return new Response('rate limit', { status: 429, headers: { 'Retry-After': '1' } });
    }
    if (calls === 2) {
      return new Response(JSON.stringify({ ok: true }), { status: 200, headers: { ETag: '"v1"' } });
    }
    assert.equal(init.headers['If-None-Match'], '"v1"');
    return new Response(null, { status: 304 });
  };

  const first = await fetchWithHardening('https://api.example.com/jobs', {
    db,
    minGapMs: 0,
    baseDelayMs: 10,
    fetchImpl: fakeFetch,
    sleepImpl: async (ms) => delays.push(ms),
  });
  assert.equal(JSON.parse(first.text).ok, true);
  assert.equal(calls, 2);
  assert.equal(delays[0], 1000);

  const second = await fetchWithHardening('https://api.example.com/jobs', {
    db,
    minGapMs: 0,
    fetchImpl: fakeFetch,
    sleepImpl: async () => {},
  });
  assert.equal(second.status, 304);
  assert.equal(second.fromCache, true);
  assert.equal(JSON.parse(second.text).ok, true);

  db.prepare("INSERT INTO sources (id, name, type, tier, config, enabled) VALUES ('src-test', 'Test Source', 'greenhouse', 1, '{}', 1)").run();
  for (let i = 1; i <= 4; i++) {
    const res = recordSourceHealth(db, { sourceId: 'src-test', ok: false, error: 'timeout', durationMs: 500 });
    assert.equal(res.errorStreak, i);
    assert.equal(res.autoDisabled, false);
  }
  const fifth = recordSourceHealth(db, { sourceId: 'src-test', ok: false, error: 'timeout', durationMs: 500 });
  assert.equal(fifth.errorStreak, 5);
  assert.equal(fifth.autoDisabled, true);
  const src = db.prepare("SELECT enabled FROM sources WHERE id = 'src-test'").get();
  assert.equal(src.enabled, 0);

  const healthList = getSourcesHealth(db);
  assert.equal(healthList[0].id, 'src-test');
  assert.equal(healthList[0].error_streak, 5);

  const recovered = recordSourceHealth(db, { sourceId: 'src-test', ok: true, jobsCount: 12, durationMs: 250 });
  assert.equal(recovered.errorStreak, 0);
  db.close();
});

test('Workday parser normalizes real CXS search + detail fixture with Bengaluru detection', () => {
  const fixture = JSON.parse(fs.readFileSync(new URL('./fixtures/workday.json', import.meta.url), 'utf8'));
  const detailMap = new Map([[fixture.jobPostings[0].externalPath, fixture.detail]]);
  const parsed = parseWorkdayListings(fixture, detailMap, {
    id: 'wd-walmart',
    name: 'Walmart Global Tech',
    config: { tenant: 'walmart', wdNum: 504, site: 'WalmartExternal', companyName: 'Walmart' },
  });
  assert.equal(parsed.length, 3);
  assert.equal(parsed[0].source_type, 'workday');
  assert.equal(parsed[0].seniority, 'intern');
  assert.ok(parsed[0].apply_url.includes('WalmartExternal'));
  assert.ok(parsed[0].description_text.includes('Bengaluru'));
  assert.equal(classifyLocationTier(parsed[0].location, parsed[0].work_mode, parsed[0].description_text), 'bangalore');
});

test('Oracle HCM, Personio XML, Teamtailor RSS parsers & extended ATS fingerprinter', () => {
  const oracleFx = JSON.parse(fs.readFileSync(new URL('./fixtures/oracle-hcm.json', import.meta.url), 'utf8'));
  const oracleJobs = parseOracleHcm(oracleFx, {
    id: 'oracle-jpmc',
    name: 'JPMorgan Chase',
    config: { host: 'jpmc.fa.oraclecloud.com', site: 'CX_1001', companyName: 'JPMorgan Chase' },
  });
  assert.equal(oracleJobs.length, 3);
  assert.equal(oracleJobs[0].source_type, 'oracle_hcm');
  assert.ok(oracleJobs[0].apply_url.includes('jpmc.fa.oraclecloud.com'));

  const personioXml = fs.readFileSync(new URL('./fixtures/personio.xml', import.meta.url), 'utf8');
  const personioJobs = parsePersonioXml(personioXml, {
    id: 'personio-main',
    name: 'Personio',
    config: { slug: 'personio', companyName: 'Personio' },
  });
  assert.equal(personioJobs.length, 2);
  assert.equal(personioJobs[0].source_type, 'personio');
  assert.equal(personioJobs[0].location, 'Berlin');

  const ttXml = fs.readFileSync(new URL('./fixtures/teamtailor.xml', import.meta.url), 'utf8');
  const ttJobs = parseTeamtailorRss(ttXml, {
    id: 'teamtailor-main',
    name: 'Teamtailor',
    config: { host: 'career.teamtailor.com', companyName: 'Teamtailor' },
  });
  assert.equal(ttJobs.length, 3);
  assert.equal(ttJobs[0].source_type, 'teamtailor');
  assert.equal(ttJobs[0].work_mode, 'hybrid');

  assert.equal(detectAtsFromText('https://walmart.wd504.myworkdayjobs.com/WalmartExternal')?.type, 'workday');
  assert.equal(detectAtsFromText('https://zepto.keka.com/careers/jobs')?.type, 'keka');
  assert.equal(detectAtsFromText('https://company.darwinbox.in/ms/candidate/careers')?.type, 'darwinbox');
  assert.equal(detectAtsFromText('https://careers.qualcomm.com/careers?domain=qualcomm.com')?.type, 'eightfold');
  assert.equal(detectAtsFromText('https://acmecorp.jobs.personio.de/xml')?.type, 'personio');
  assert.equal(detectAtsFromText('https://acme.teamtailor.com/jobs')?.type, 'teamtailor');
  assert.equal(detectAtsFromText('https://acme.freshteam.com/jobs')?.type, 'freshteam');
  assert.equal(detectAtsFromText('https://acme.bamboohr.com/careers')?.type, 'bamboohr');
  assert.equal(detectAtsFromText('https://acme.breezy.hr/p/123')?.type, 'breezy');
  assert.equal(detectAtsFromText('https://careers-apac-atlassian.icims.com/jobs/123')?.type, 'icims');
});

test('Big Tech parsers normalize real Amazon, Google, Atlassian, and Apple fixtures', () => {
  const amazonFx = JSON.parse(fs.readFileSync(new URL('./fixtures/amazon.json', import.meta.url), 'utf8'));
  const amazonJobs = parseAmazonJobs(amazonFx, { id: 'bigtech-amazon' });
  assert.equal(amazonJobs.length, 3);
  assert.equal(amazonJobs[0].source_type, 'amazon');
  assert.equal(amazonJobs[0].seniority, 'intern');
  assert.ok(amazonJobs[0].skills.includes('Python'));

  const googleHtml = fs.readFileSync(new URL('./fixtures/google.html', import.meta.url), 'utf8');
  const googleJobs = parseGoogleCareersHtml(googleHtml, { id: 'bigtech-google' });
  assert.equal(googleJobs.length, 3);
  assert.equal(googleJobs[0].company, 'Google');
  assert.ok(googleJobs[0].location.includes('Bengaluru'));

  const atlassianFx = JSON.parse(fs.readFileSync(new URL('./fixtures/atlassian.json', import.meta.url), 'utf8'));
  const atlassianJobs = parseAtlassianListings(atlassianFx, { id: 'bigtech-atlassian' });
  assert.equal(atlassianJobs.length, 3);
  assert.equal(atlassianJobs[2].title, 'Data Platform Engineer');
  assert.ok(atlassianJobs[2].location.includes('Bengaluru'));

  const appleHtml = fs.readFileSync(new URL('./fixtures/apple.html', import.meta.url), 'utf8');
  const appleJobs = parseAppleCareersHtml(appleHtml, { id: 'bigtech-apple' });
  assert.equal(appleJobs.length, 3);
  assert.equal(appleJobs[2].title, 'MBA Internships');
  assert.equal(appleJobs[2].seniority, 'intern');
});

test('Internshala parser normalizes a real HTML fixture', () => {
  const isHtml = fs.readFileSync(new URL('./fixtures/internshala.html', import.meta.url), 'utf8');
  const isJobs = parseInternshalaHtml(isHtml, { id: 'india-internshala' });
  assert.ok(isJobs.length >= 2);
  assert.equal(isJobs[0].source_type, 'internshala');
  assert.equal(isJobs[0].company, 'Astrorize');
  assert.equal(isJobs[0].seniority, 'intern');
  assert.equal(isJobs[0].salary_currency, 'INR');
  assert.equal(isJobs[0].is_salary_estimated, false);
  assert.equal(isJobs[0].salary_min, 18000 * 12);
});

test('LinkedIn guest parser & rate/429 backoff caps work properly', async () => {
  const liHtml = fs.readFileSync(new URL('./fixtures/linkedin-guest.html', import.meta.url), 'utf8');
  const jobs = parseLinkedInGuestCards(liHtml, { id: 'agg-linkedin-guest' });
  assert.equal(jobs.length, 3);
  assert.equal(jobs[0].source_type, 'linkedin_guest');
  assert.equal(jobs[0].company, 'Honeywell Technologies');
  assert.equal(jobs[0].seniority, 'intern');
  assert.ok(jobs[0].location.includes('Bengaluru'));

  const db = initDb(':memory:');
  let reqCount = 0;
  const mock429Fetch = async () => {
    reqCount += 1;
    return new Response('Too many requests', { status: 429 });
  };
  await scrapeLinkedInGuest(
    { id: 'agg-linkedin-guest', db },
    { keywords: ['SDE intern', 'ML intern'], locations: ['Bengaluru'], fetchImpl: mock429Fetch, delayMs: 0, sleepImpl: async () => {} }
  );
  assert.equal(reqCount, 1);
  const backoffUntil = Number(db.prepare("SELECT value FROM settings WHERE key = 'linkedin_backoff_until'").get()?.value || 0);
  assert.ok(backoffUntil > Date.now() + 5 * 3600 * 1000);

  db.prepare("DELETE FROM settings WHERE key = 'linkedin_backoff_until'").run();
  db.prepare("INSERT INTO settings (key, value) VALUES ('linkedin_run_timestamps', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value")
    .run(JSON.stringify([Date.now(), Date.now() - 1000, Date.now() - 2000, Date.now() - 3000]));
  let blockedReqs = 0;
  const capped = await scrapeLinkedInGuest(
    { id: 'agg-linkedin-guest', db },
    { keywords: ['SDE intern'], locations: ['Bengaluru'], fetchImpl: async () => { blockedReqs += 1; return new Response(''); }, delayMs: 0 }
  );
  assert.equal(capped.length, 0);
  assert.equal(blockedReqs, 0);
  db.close();
});

test('POST /api/ingest enforces localhost + shared token and ingests extension jobs', async () => {
  const { server, db } = createApp({ dbPath: ':memory:' });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}`;

  try {
    const cfgRes = await fetch(`${baseUrl}/api/ingest/config`);
    assert.equal(cfgRes.status, 200);
    const { ingestToken } = await cfgRes.json();
    assert.ok(ingestToken && ingestToken.length >= 32);

    const payload = {
      sourceTag: 'wellfound_ext',
      pageUrl: 'https://wellfound.com/jobs',
      jobs: [
        {
          externalId: 'wf-9001',
          title: 'Backend Engineering Intern',
          company: 'Razorpay',
          location: 'Bengaluru, India',
          descriptionText: 'Node.js, TypeScript, SQL internship in Bengaluru. Stipend Rs 50,000/month.',
          applyUrl: 'https://wellfound.com/jobs/wf-9001',
        },
      ],
    };

    const unauth = await fetch(`${baseUrl}/api/ingest`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Jobby-Token': 'wrong-token' },
      body: JSON.stringify(payload),
    });
    assert.equal(unauth.status, 401);

    const okRes = await fetch(`${baseUrl}/api/ingest`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Jobby-Token': ingestToken,
        Origin: 'chrome-extension://abcdefghijklmnop',
      },
      body: JSON.stringify(payload),
    });
    assert.equal(okRes.status, 200);
    const body = await okRes.json();
    assert.equal(body.ok, true);
    assert.equal(body.received, 1);
    assert.equal(body.newCount, 1);

    const q = queryJobs(db, { q: 'Razorpay' });
    assert.equal(q.total, 1);
    assert.equal(q.jobs[0].source_type, 'wellfound_ext');
    assert.equal(q.jobs[0].seniority, 'intern');
  } finally {
    await new Promise((resolve) => server.close(resolve));
    db.close();
  }
});

test('Auto-discovery scans ATS patterns, resolves offsite apply URLs, and promotes verified candidates', async () => {
  const { server, db } = createApp({ dbPath: ':memory:' });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}`;

  try {
    const extJob = normalizeJobPayload({
      sourceId: 'ext-linkedin-ext',
      sourceType: 'linkedin_ext',
      externalId: 'li-ext-1',
      title: 'Software Engineer Intern',
      company: 'AcmeCloud',
      location: 'Bengaluru, India',
      descriptionText: 'Apply directly via https://boards.greenhouse.io/acmecloud/jobs/4421001 and https://zepto.keka.com/careers/jobs',
      applyUrl: 'https://www.linkedin.com/jobs/view/999111',
    });

    resolveOffsiteAtsUrls([extJob]);
    assert.equal(extJob.apply_url, 'https://boards.greenhouse.io/acmecloud/jobs/4421001');

    const discovered = scanJobsForAtsCandidates(db, [extJob], 'ext-linkedin-ext');
    assert.ok(discovered.length >= 2);
    assert.ok(discovered.some((c) => c.type === 'greenhouse' && c.board_token === 'acmecloud'));
    assert.ok(discovered.some((c) => c.type === 'keka' && c.board_token === 'zepto'));

    const mockScrapeFn = async (src) => {
      if (src.type === 'greenhouse') {
        return [
          normalizeJobPayload({
            sourceId: src.id,
            sourceType: 'greenhouse',
            externalId: 'gh-ac-1',
            title: 'Graduate Software Engineer',
            company: 'AcmeCloud',
            location: 'Bengaluru, India',
            descriptionText: 'TypeScript and Python.',
            applyUrl: 'https://boards.greenhouse.io/acmecloud/jobs/4421002',
          }),
        ];
      }
      return [];
    };

    const promoted = await verifyPendingCandidates(db, { scrapeFn: mockScrapeFn, limit: 5 });
    assert.equal(promoted.length, 1);
    assert.equal(promoted[0].id, 'greenhouse-acmecloud');
    const srcRow = db.prepare("SELECT enabled, last_status FROM sources WHERE id = 'greenhouse-acmecloud'").get();
    assert.equal(srcRow.enabled, 1);
    assert.equal(srcRow.last_status, 'success');

    const candRes = await fetch(`${baseUrl}/api/sources/candidates`).then((r) => r.json());
    const kekaCand = candRes.candidates.find((c) => c.type === 'keka');
    assert.ok(kekaCand);

    const disableRes = await fetch(`${baseUrl}/api/sources/candidates/${encodeURIComponent(kekaCand.id)}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'disable' }),
    });
    assert.equal(disableRes.status, 200);
    const updated = getSourceCandidates(db, 'disabled');
    assert.ok(updated.some((c) => c.id === kekaCand.id));
  } finally {
    await new Promise((resolve) => server.close(resolve));
    db.close();
  }
});

test('Manual URL and EML/mbox importers ingest job alert emails and Schema.org JSON-LD pages', async () => {
  const mboxSample = [
    'From alerts@linkedin.com Mon Jan 12 09:00:00 2026',
    'From: LinkedIn Job Alerts <jobs-noreply@linkedin.com>',
    'Subject: "software engineer intern" in Bengaluru',
    'Content-Type: text/html; charset=utf-8',
    'Content-Transfer-Encoding: quoted-printable',
    '',
    '<html><body><table><tr><td>',
    '<a href=3D"https://www.linkedin.com/comm/jobs/view/3988123456?trk=3Demail">Software Engineer Intern</a>',
    '<p>Atlassian - Bengaluru, India</p>',
    '<p>Stipend: Rs 80,000/month</p>',
    '</td></tr></table></body></html>',
    '',
    'From alerts@naukri.com Tue Jan 13 09:00:00 2026',
    'From: Naukri Alerts <alerts@naukri.com>',
    'Subject: New Internships from Internshala & Naukri',
    'Content-Type: text/html; charset=utf-8',
    '',
    '<div><a href="https://internshala.com/internship/detail/backend-node-intern-at-finbox123">Backend Node.js Intern</a><p>FinBox · Bengaluru</p></div>',
    '<div><a href="https://www.naukri.com/job-listings-sde-1-fresher-zepto-bengaluru-12345">SDE 1 (Fresher)</a><p>Zepto · Bengaluru, India</p></div>',
    '<div><a href="https://wellfound.com/jobs/299100-ml-intern">ML Intern</a><p>Sarvam AI · Bengaluru</p></div>',
  ].join('\r\n');

  const emailJobs = parseJobAlertEmail(mboxSample);
  assert.equal(emailJobs.length, 4);
  assert.ok(emailJobs.some((j) => j.source_type === 'linkedin_email' && j.company === 'Atlassian'));
  assert.ok(emailJobs.some((j) => j.source_type === 'internshala_email' && j.title.includes('Backend')));
  assert.ok(emailJobs.some((j) => j.source_type === 'naukri_email' && j.title.includes('SDE 1')));
  assert.ok(emailJobs.some((j) => j.source_type === 'wellfound_email' && j.title === 'ML Intern'));

  const mockCareerServer = http.createServer((_req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end(`<!doctype html><html><body><script type="application/ld+json">${JSON.stringify({
      '@context': 'https://schema.org',
      '@type': 'JobPosting',
      title: 'Associate Software Engineer',
      hiringOrganization: { name: 'Groww' },
      jobLocation: { '@type': 'Place', address: { addressLocality: 'Bengaluru', addressCountry: 'IN' } },
      description: 'Java, Spring Boot, Microservices for 2026 new grads.',
      url: 'https://groww.in/careers/ase-1',
    })}</script></body></html>`);
  });

  const { server, db } = createApp({ dbPath: ':memory:' });
  await Promise.all([
    new Promise((resolve) => server.listen(0, '127.0.0.1', resolve)),
    new Promise((resolve) => mockCareerServer.listen(0, '127.0.0.1', resolve)),
  ]);
  const baseUrl = `http://127.0.0.1:${server.address().port}`;
  const careerUrl = `http://127.0.0.1:${mockCareerServer.address().port}/careers`;

  try {
    const emlRes = await fetch(`${baseUrl}/api/import/eml`, {
      method: 'POST',
      headers: { 'Content-Type': 'text/plain' },
      body: mboxSample,
    });
    assert.equal(emlRes.status, 200);
    const emlData = await emlRes.json();
    assert.equal(emlData.ok, true);
    assert.equal(emlData.parsedCount, 4);
    assert.equal(emlData.newCount, 4);

    const urlRes = await fetch(`${baseUrl}/api/import/url`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ url: careerUrl, name: 'Groww' }),
    });
    assert.equal(urlRes.status, 200);
    const urlData = await urlRes.json();
    assert.equal(urlData.ok, true);
    assert.equal(urlData.outcome, 'json_ld_ingested');
    assert.equal(urlData.jobsFound, 1);

    const q = queryJobs(db, { q: 'Groww' });
    assert.equal(q.total, 1);
    assert.equal(q.jobs[0].seniority, 'junior');
  } finally {
    await Promise.all([
      new Promise((resolve) => server.close(resolve)),
      new Promise((resolve) => mockCareerServer.close(resolve)),
    ]);
    db.close();
  }
});

test('City alias dedup, canonical URL multi-source merge with job_sources, and 14d aggregator expiry', () => {
  assert.equal(normalizeCityAliases('Bangalore, Karnataka, India'), 'bengaluru');
  assert.equal(normalizeCityAliases('BLR Urban'), 'bengaluru');
  assert.equal(normalizeCityAliases('Gurgaon, Haryana'), 'gurugram');

  const h1 = computeDedupeHash('Stripe', 'Software Engineer Intern', 'Bangalore, Karnataka');
  const h2 = computeDedupeHash('Stripe Inc.', 'Software Engineer Intern', 'Bengaluru Urban, IN');
  assert.equal(h1, h2);

  assert.equal(
    canonicalizeApplyUrl('https://boards.greenhouse.io/stripe/jobs/12345/?utm_source=linkedin&ref=abc#top'),
    'https://boards.greenhouse.io/stripe/jobs/12345'
  );

  const db = initDb(':memory:');
  db.prepare("INSERT INTO sources (id, name, type, tier, config, enabled) VALUES ('gh-stripe', 'Stripe', 'greenhouse', 1, '{}', 1)").run();
  db.prepare("INSERT INTO sources (id, name, type, tier, config, enabled) VALUES ('agg-linkedin-guest', 'LinkedIn Guest', 'linkedin_guest', 3, '{}', 1)").run();
  db.prepare("INSERT INTO sources (id, name, type, tier, config, enabled) VALUES ('simplify-internships', 'SimplifyJobs', 'simplify', 2, '{}', 1)").run();

  const linkedinJob = normalizeJobPayload({
    sourceId: 'agg-linkedin-guest',
    sourceType: 'linkedin_guest',
    externalId: 'li-stripe-1',
    title: 'Software Engineer Intern',
    company: 'Stripe',
    location: 'BLR, India',
    descriptionText: 'Backend internship on LinkedIn.',
    applyUrl: 'https://boards.greenhouse.io/stripe/jobs/12345?utm_source=linkedin',
  });
  upsertJobsBatch(db, [linkedinJob], 'agg-linkedin-guest');

  const ghJob = normalizeJobPayload({
    sourceId: 'gh-stripe',
    sourceType: 'greenhouse',
    externalId: '12345',
    title: 'Software Engineer Intern',
    company: 'Stripe',
    location: 'Bengaluru, India',
    descriptionText: 'Direct Greenhouse listing with TypeScript and Go.',
    applyUrl: 'https://boards.greenhouse.io/stripe/jobs/12345?ref=direct',
  });
  upsertJobsBatch(db, [ghJob], 'gh-stripe');

  const simpJob = normalizeJobPayload({
    sourceId: 'simplify-internships',
    sourceType: 'simplify',
    externalId: 'simp-stripe-1',
    title: 'Software Engineer Intern',
    company: 'Stripe',
    location: 'Bangalore',
    descriptionText: 'Listed on Simplify too.',
    applyUrl: 'https://boards.greenhouse.io/stripe/jobs/12345',
  });
  upsertJobsBatch(db, [simpJob], 'simplify-internships');

  const res = queryJobs(db, { q: 'Stripe' });
  assert.equal(res.total, 1);
  assert.equal(res.jobs[0].source_type, 'greenhouse');
  assert.equal(res.jobs[0].source_id, 'gh-stripe');
  const labels = res.jobs[0].also_on.map((x) => x.label).sort();
  assert.deepEqual(labels, ['LinkedIn', 'Simplify']);

  const bySecondarySource = queryJobs(db, { sourceType: 'linkedin_guest' });
  assert.equal(bySecondarySource.total, 1);
  assert.equal(bySecondarySource.jobs[0].id, res.jobs[0].id);

  const byMultiInclude = queryJobs(db, { sourceType: 'greenhouse,internshala' });
  assert.equal(byMultiInclude.total, 1);

  const byExclude = queryJobs(db, { excludeSourceType: 'greenhouse' });
  assert.equal(byExclude.total, 0);

  const oldIso = new Date(Date.now() - 16 * 86400 * 1000).toISOString();
  const savedOld = normalizeJobPayload({
    sourceId: 'simplify-internships',
    sourceType: 'simplify',
    externalId: 'saved-old-1',
    title: 'New Grad Backend Engineer',
    company: 'Vercel',
    location: 'Remote',
    descriptionText: 'Node.js, TypeScript.',
    applyUrl: 'https://vercel.com/careers/old-1',
  });
  upsertJobsBatch(db, [savedOld], 'simplify-internships');
  db.prepare("UPDATE jobs SET last_seen_at = ? WHERE id = ?").run(oldIso, res.jobs[0].id);
  db.prepare("UPDATE jobs SET last_seen_at = ?, status = 'saved' WHERE external_id = 'saved-old-1'").run(oldIso);

  const expiredCount = expireStaleJobs(db, 14);
  assert.equal(expiredCount, 1);
  const afterExpire = queryJobs(db, {});
  assert.equal(afterExpire.total, 1);
  assert.equal(afterExpire.jobs[0].company, 'Vercel');
  db.close();
});

test('NLP additions: SDE-2 mid-level cue, eligibility penalty & batch filter, and salary confidence', () => {
  assert.equal(extractExperience('Building backend distributed systems.', 'Software Engineer 2').seniority, 'mid');
  assert.equal(extractExperience('Backend services', 'SDE 2').seniority, 'mid');
  assert.equal(extractExperience('Systems team', 'SWE II').seniority, 'mid');

  const elig = extractEligibility(
    'Open to 2025/2026 passouts from B.Tech / B.E / M.Tech / MCA in CS/IT/ECE with minimum 7.5 CGPA.',
    'Graduate Software Engineer'
  );
  assert.deepEqual(elig.batches, ['2025', '2026']);
  assert.equal(elig.minCgpa, 7.5);
  assert.ok(elig.degrees.includes('B.Tech'));
  assert.ok(elig.degrees.includes('M.Tech'));
  assert.ok(elig.degrees.includes('MCA'));
  assert.ok(elig.branches.includes('CS'));
  assert.ok(elig.branches.includes('IT'));
  assert.ok(elig.branches.includes('ECE'));

  const highPay = extractSalary('Stipend: ₹60,000/month in Bengaluru.');
  assert.equal(highPay.confidence, 'high');
  // Indian annual CTC in lakh notation
  const ctc = extractSalary('Salary: ₹ 3,50,000 - 5,00,000 per year');
  assert.equal(ctc.min, 350000);
  assert.equal(ctc.max, 500000);
  assert.equal(ctc.currency, 'INR');
  assert.equal(extractSalary('We raised ₹ 50,00,000 in seed funding').min, null);

  // Plus-less experience requirements
  assert.equal(extractExperience('0 years of experience required', 'Full Stack Developer').seniority, 'junior');
  assert.equal(extractExperience('Minimum 2 years of experience required', 'Backend Developer').min, 2);

  const job2026 = normalizeJobPayload({
    sourceId: 'gh-razorpay',
    sourceType: 'greenhouse',
    externalId: 'elig-2026',
    title: 'Software Engineer Intern',
    company: 'Groww',
    location: 'Bengaluru, India',
    descriptionText: 'Eligible for 2026 batch B.Tech CS/IT with 7.0+ CGPA. TypeScript, React, Node.js, PostgreSQL.',
    applyUrl: 'https://boards.greenhouse.io/groww/jobs/1',
  });
  assert.equal(job2026.salary_confidence, 'none');

  const job2025 = normalizeJobPayload({
    sourceId: 'gh-razorpay',
    sourceType: 'greenhouse',
    externalId: 'elig-2025',
    title: 'Software Engineer Intern - Platform',
    company: 'Groww',
    location: 'Bengaluru, India',
    descriptionText: 'Strictly for 2025 passouts B.Tech CS with 8.5 CGPA. TypeScript, React, Node.js, PostgreSQL.',
    applyUrl: 'https://boards.greenhouse.io/groww/jobs/2',
  });

  const profile2026 = {
    name: 'Test Student',
    headline: '2026 CS Student',
    target_titles: ['Software Engineer Intern'],
    primary_skills: ['TypeScript', 'React', 'Go', 'Kubernetes'],
    secondary_skills: [],
    excluded_skills: [],
    excluded_companies: [],
    target_companies: [],
    experience_years: 0.5,
    preferred_seniority: ['intern', 'junior'],
    work_modes: ['remote', 'hybrid', 'onsite'],
    preferred_locations: ['Bengaluru', 'Remote'],
    min_salary: 0,
    require_visa: 0,
    graduation_year: '2026',
    cgpa: 7.8,
    degree: 'B.Tech',
  };

  const fitScore = scoreJobAgainstProfile(job2026, profile2026);
  const mismatchScore = scoreJobAgainstProfile(job2025, profile2026);
  assert.equal(fitScore.breakdown.eligibility.fit, 'fit');
  assert.equal(mismatchScore.breakdown.eligibility.fit, 'batch_mismatch');
  assert.equal(fitScore.breakdown.bonusPts - mismatchScore.breakdown.bonusPts, 25);
  assert.ok(fitScore.score > mismatchScore.score);

  const db = initDb(':memory:');
  upsertJobsBatch(db, [job2026, job2025], 'gh-razorpay');
  const filtered2026 = queryJobs(db, { batch: '2026' });
  assert.equal(filtered2026.total, 1);
  assert.equal(filtered2026.jobs[0].external_id, 'elig-2026');

  const oldFirstSeen = new Date(Date.now() - 48 * 3600 * 1000).toISOString();
  db.prepare('UPDATE jobs SET first_seen_at = ? WHERE external_id = ?').run(oldFirstSeen, 'elig-2025');
  const freshOnly = queryJobs(db, { firstSeenHours: 24, sortBy: 'first_seen' });
  assert.equal(freshOnly.total, 1);
  assert.equal(freshOnly.jobs[0].external_id, 'elig-2026');
  db.close();
});

test('Pagination covering index, includeStats=false slice, incremental upsert & HTTP /api/jobs includeStats=0', async () => {
  const { db, server } = createApp({ dbPath: ':memory:' });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address();
  const baseUrl = `http://127.0.0.1:${addr.port}`;

  try {
    const longBody = 'Build distributed TypeScript React Node.js systems across India and remote teams. '.repeat(8);
    const jobs = [1, 2, 3, 4, 5].map((n) =>
      normalizeJobPayload({
        sourceId: 'ashby-linear',
        sourceType: 'ashby',
        externalId: `pag-${n}`,
        title: `Software Engineer Intern ${n}`,
        company: `Company${n}`,
        location: n % 2 === 0 ? 'Bengaluru, India' : 'Remote',
        explicitRemote: n % 2 !== 0,
        descriptionHtml: `<p>${longBody}</p>`,
        applyUrl: `https://jobs.ashbyhq.com/linear/pag-${n}`,
      })
    );
    upsertJobsBatch(db, jobs, 'ashby-linear');

    const p1 = queryJobs(db, { offset: 0, limit: 2, includeStats: true });
    const p2 = queryJobs(db, { offset: 2, limit: 2, includeStats: false });
    const p3 = queryJobs(db, { offset: 4, limit: 2, includeStats: false });

    assert.equal(p1.total, 5);
    assert.equal(p1.jobs.length, 2);
    assert.ok(p1.stats && p1.facets);
    assert.equal(p2.total, 5);
    assert.equal(p2.jobs.length, 2);
    assert.equal(p2.stats, undefined);
    assert.equal(p2.facets, undefined);
    assert.equal(p3.jobs.length, 1);
    const seen = new Set([...p1.jobs, ...p2.jobs, ...p3.jobs].map((j) => j.id));
    assert.equal(seen.size, 5);
    assert.ok(p2.jobs[0].snippet.length <= 223);
    assert.ok(p2.jobs[0].snippet.endsWith('...'));

    const plan = db
      .prepare(
        `EXPLAIN QUERY PLAN
         SELECT j.id FROM jobs j
         WHERE j.is_active = 1
           AND (j.location_tier IN ('bangalore', 'india', 'remote', 'unknown'))
           AND COALESCE(json_extract(j.match_breakdown, '$.roleCategory'), 'tech') != 'non_tech'
           AND j.seniority IN ('intern', 'junior')
           AND j.status != 'dismissed'
         ORDER BY
           CASE j.location_tier WHEN 'bangalore' THEN 1 WHEN 'remote' THEN 2 WHEN 'india' THEN 3 WHEN 'unknown' THEN 4 ELSE 5 END ASC,
           j.match_score DESC,
           COALESCE(j.posted_at, j.first_seen_at) DESC
         LIMIT 30 OFFSET 30`
      )
      .all();
    assert.ok(plan.some((r) => String(r.detail).includes('USING COVERING INDEX idx_jobs_feed')));
    assert.ok(!plan.some((r) => String(r.detail).includes('USE TEMP B-TREE FOR ORDER BY')));

    upsertJobsBatch(db, [jobs[0]], 'ashby-linear');
    const unchangedRow = db.prepare('SELECT title FROM jobs WHERE external_id = ?').get('pag-1');
    assert.equal(unchangedRow.title, 'Software Engineer Intern 1');

    const modifiedJob = normalizeJobPayload({
      sourceId: 'ashby-linear',
      sourceType: 'ashby',
      externalId: 'pag-1',
      title: 'Software Engineer Intern Updated',
      company: 'Company1',
      location: 'Remote',
      explicitRemote: true,
      descriptionHtml: `<p>${longBody} Extra Rust Kubernetes.</p>`,
      applyUrl: 'https://jobs.ashbyhq.com/linear/pag-1',
    });
    upsertJobsBatch(db, [modifiedJob], 'ashby-linear');
    const updatedSearch = queryJobs(db, { q: 'Updated', includeStats: false });
    assert.equal(updatedSearch.total, 1);
    assert.equal(updatedSearch.jobs[0].title, 'Software Engineer Intern Updated');

    const httpPage = await fetch(`${baseUrl}/api/jobs?offset=1&limit=2&includeStats=0`).then((r) => r.json());
    assert.equal(httpPage.total, 5);
    assert.equal(httpPage.jobs.length, 2);
    assert.equal(httpPage.stats, undefined);
    assert.equal(httpPage.facets, undefined);
  } finally {
    await new Promise((resolve) => server.close(resolve));
    db.close();
  }
});

test('YC jobs: Inertia props, IN→India locations, INR salary, new-grad level, founder contacts', async () => {
  const posting = {
    id: 9001,
    title: 'Software Engineer',
    url: '/companies/acme/jobs/abc-software-engineer',
    location: 'Bengaluru, KA, IN / Remote (IN)',
    role: 'eng',
    type: 'Full-time',
    minExperience: 'Any (new grads ok)',
    salaryRange: '₹1.8M - ₹3M INR',
    skills: ['TypeScript', 'React'],
    companyName: 'Acme',
    companyBatchName: 'W24',
    companyOneLiner: 'Payments for India',
    companyUrl: '/companies/acme',
    createdAt: '6 days',
  };
  const company = {
    name: 'Acme',
    location: 'Bengaluru, India',
    founders: [{ full_name: 'Asha Rao', title: 'CEO', linkedin_url: 'https://www.linkedin.com/in/asha', is_active: true }],
  };
  const pageHtml = `<div id="app" data-page="${JSON.stringify({ props: { jobPostings: [posting] } }).replace(/"/g, '&quot;')}"></div>`;
  assert.equal(parseYcPageProps(pageHtml).jobPostings[0].id, 9001);

  assert.equal(normalizeYcLocation('San Francisco, CA, US / IN'), 'San Francisco, CA, US / India');
  assert.equal(ycSalaryToText('₹1.8M - ₹3M INR'), 'Salary: ₹ 18,00,000 - 30,00,000 per year');

  const job = mapYcPosting(posting, { id: 'agg-yc-jobs' }, company);
  assert.equal(job.source_type, 'yc');
  assert.equal(job.seniority, 'junior');
  assert.equal(classifyLocationTier(job.location, job.work_mode, job.description_text), 'bangalore');
  assert.equal(job.salary_min, 1800000);
  assert.equal(job.salary_currency, 'INR');
  assert.equal(job.apply_url, 'https://www.ycombinator.com/companies/acme/jobs/abc-software-engineer');
  assert.ok(job.contacts.some((c) => c.name === 'Asha Rao' && c.kind === 'linkedin'));

  // Non-engineering and years-old postings are dropped
  assert.equal(mapYcPosting({ ...posting, role: 'sales' }, {}, company), null);
  assert.equal(mapYcPosting({ ...posting, createdAt: 'over 2 years' }, {}, company), null);

  // Scraper enriches from the company page (all roles + founders)
  const fetchImpl = async (url) => {
    const props = String(url).includes('/companies/acme')
      ? { company, jobPostings: [posting, { ...posting, id: 9002, title: 'Backend Intern', type: 'Internship' }] }
      : { jobPostings: [posting] };
    const body = `<div data-page="${JSON.stringify({ props }).replace(/"/g, '&quot;')}"></div>`;
    return new Response(body, { status: 200 });
  };
  const jobs = await scrapeYCJobs({ id: 'agg-yc-jobs' }, { fetchImpl, sleepImpl: async () => {} });
  assert.equal(jobs.length, 2);
  assert.equal(jobs.find((j) => j.external_id === '9002').seniority, 'intern');
  assert.ok(jobs.every((j) => j.contacts.some((c) => c.name === 'Asha Rao')));
});

test('HN contacts: poster profile + de-obfuscated hiring emails', () => {
  const contacts = extractHnContacts({ author: 'founder_jane' }, 'Acme | Backend Engineer | Remote. Email jobs [at] acme [dot] io or hi@acme.dev');
  assert.ok(contacts.some((c) => c.url === 'mailto:jobs@acme.io'));
  assert.ok(contacts.some((c) => c.url === 'mailto:hi@acme.dev'));
  assert.ok(contacts.some((c) => c.kind === 'hn' && c.name === 'founder_jane'));
});

test('Cutshort: sitemap recency/slug filter and JobPosting JSON-LD mapping', () => {
  const now = Date.parse('2026-11-22T12:00:00Z');
  const xml = `<urlset>
    <url> <loc>https://cutshort.io/job/React-Developer-Bengaluru-Acme-AbC123</loc> <lastmod>2026-11-21T10:00:00Z</lastmod> </url>
    <url> <loc>https://cutshort.io/job/Senior-Backend-Engineer-Acme-Old111</loc> <lastmod>2026-11-21T10:00:00Z</lastmod> </url>
    <url> <loc>https://cutshort.io/job/Sales-Executive-Acme-Sal999</loc> <lastmod>2026-11-21T10:00:00Z</lastmod> </url>
    <url> <loc>https://cutshort.io/job/Python-Developer-Acme-Stale42</loc> <lastmod>2026-10-01T10:00:00Z</lastmod> </url>
  </urlset>`;
  const entries = parseCutshortSitemap(xml);
  assert.equal(entries.length, 4);
  assert.equal(entries[0].externalId, 'AbC123');
  const picked = selectCutshortCandidates(entries, { maxAgeDays: 3, now });
  assert.deepEqual(picked.map((e) => e.externalId), ['AbC123']);

  const jsonLd = {
    '@context': 'https://schema.org/',
    '@type': 'JobPosting',
    title: 'React Developer',
    description: '<p>Build React apps with TypeScript.</p>',
    datePosted: '2026-11-21T10:00:00Z',
    employmentType: ['FULL_TIME'],
    // Real pages use nested/array shapes here — these must be flattened to strings for SQLite
    hiringOrganization: { '@type': 'Organization', name: 'Acme Labs', logo: { '@type': 'ImageObject', url: 'https://cdn.example/logo.png' }, sameAs: ['https://acme.dev'] },
    jobLocation: { '@type': 'Place', address: { addressLocality: 'Bengaluru', addressCountry: 'IN' } },
    experienceRequirements: { '@type': 'OccupationalExperienceRequirements', monthsOfExperience: 12 },
    baseSalary: { '@type': 'MonetaryAmount', currency: 'INR', value: { '@type': 'QuantitativeValue', minValue: 400000, maxValue: 700000 } },
    skills: 'React, TypeScript',
  };
  const html = `<html><script type="application/ld+json">${JSON.stringify(jsonLd)}</script></html>`;
  const job = parseCutshortJobPage(html, picked[0], { id: 'india-cutshort' });
  assert.equal(job.company, 'Acme Labs');
  assert.equal(job.company_logo, 'https://cdn.example/logo.png');
  assert.equal(job.company_url, 'https://acme.dev');
  assert.equal(job.location, 'Bengaluru, India');
  assert.equal(job.seniority, 'junior');
  assert.equal(job.experience_min, 1);
  assert.equal(job.salary_min, 400000);
  assert.equal(job.salary_max, 700000);
  assert.ok(job.skills.includes('React'));
  assert.equal(parseCutshortJobPage('<html>no data</html>', picked[0]), null);
});

test('Startups lane ignores location but keeps a 3+ yrs bar; unstated level is a "maybe", not "mid"', () => {
  // Generic title, no stated experience → unknown (not an assumed mid)
  assert.equal(extractExperience('Build our product end to end.', 'Software Engineer').seniority, 'unknown');

  const db = initDb(':memory:');
  const mk = (id, title, location, desc, sourceType = 'yc') =>
    normalizeJobPayload({ sourceId: 'agg-yc-jobs', sourceType, externalId: id, title, company: `Co-${id}`, location, descriptionText: desc, applyUrl: `https://example.com/${id}` });
  upsertJobsBatch(
    db,
    [
      mk('sf', 'Software Engineer', 'San Francisco, CA', 'Open to new grads. 0 years of experience required. React.'),
      mk('blr', 'Backend Engineer', 'Bengaluru, India', 'Python, PostgreSQL.'),
      mk('sr', 'Platform Engineer', 'Bengaluru, India', '5+ years of experience required.'),
      mk('gh', 'Software Engineer', 'Bengaluru, India', 'TypeScript.', 'greenhouse'),
    ],
    'agg-yc-jobs'
  );

  const lane = queryJobs(db, { lane: 'startups', includeStats: false });
  const ids = lane.jobs.map((j) => j.external_id);
  assert.deepEqual(ids.sort(), ['blr', 'sf']);
  // Bengaluru ranks ahead of the San Francisco role
  assert.equal(lane.jobs[0].external_id, 'blr');

  // Default feed: unstated level hidden; the "maybe" scope reveals it
  assert.equal(queryJobs(db, { includeStats: false }).total, 0);
  const maybe = queryJobs(db, { seniority: 'intern,junior,unknown', includeStats: false });
  assert.deepEqual(maybe.jobs.map((j) => j.external_id).sort(), ['blr', 'gh']);
  db.close();
});

test('Keka: portal id from careers page; embed API rows → jobs with INR stipend, intern level, decoded titles', () => {
  const html = '<script src="https://acme.keka.com/careers/api/embedjobs/js/b5279857-cf81-4dde-a215-fc48957ee2b5"></script>';
  assert.equal(extractKekaPortalId(html), 'b5279857-cf81-4dde-a215-fc48957ee2b5');
  assert.equal(extractKekaPortalId('<html>nothing</html>'), null);

  const items = JSON.parse(fs.readFileSync(new URL('./fixtures/keka.json', import.meta.url), 'utf8'));
  const jobs = parseKekaJobs(items, { id: 'keka-jupiter', config: { slug: 'jupiter', companyName: 'Jupiter Money' } });
  assert.equal(jobs.length, items.length);
  const intern = jobs.find((j) => j.external_id === '999001');
  assert.equal(intern.title, 'Software Engineer Intern & Trainee');
  assert.equal(intern.seniority, 'intern');
  assert.equal(intern.source_type, 'keka');
  assert.equal(intern.company, 'Jupiter Money');
  assert.equal(intern.apply_url, 'https://jupiter.keka.com/careers/jobdetails/999001');
  assert.match(intern.location, /Bengaluru, India/);
  assert.equal(intern.salary_currency, 'INR');
  const sec = jobs.find((j) => /Security Engineer/.test(j.title));
  assert.equal(sec.experience_min, 5, '"5-6 Years" experience string is used');
  assert.match(sec.location, /Bengaluru/);
});

test('Zoho Recruit: hidden #jobs JSON → published openings with remote flag, experience and job URL', () => {
  const html = fs.readFileSync(new URL('./fixtures/zohorecruit.html', import.meta.url), 'utf8');
  assert.equal(extractZohoRecruitJobs(html).length, 3);
  const jobs = parseZohoRecruitHtml(html, { id: 'zoho-leegality', config: { host: 'leegality.zohorecruit.in' } });
  assert.equal(jobs.length, 2, 'unpublished openings are skipped');
  assert.equal(jobs[0].company, 'Leegality', 'company falls back to the "Jobs at X" page title');
  assert.equal(jobs[0].title, 'Platform Engineer – Trainee');
  assert.equal(jobs[0].location, 'Gurugram, India');
  assert.equal(jobs[0].experience_min, 0);
  assert.equal(jobs[0].apply_url, 'https://leegality.zohorecruit.in/jobs/Careers/10926000065640817/Platform-Engineer-Trainee?source=CareerSite');
  assert.equal(jobs[1].work_mode, 'remote');
  assert.equal(jobs[1].experience_min, 2);
  assert.equal(parseZohoRecruitHtml('<title>Jobs at Careers</title>', { id: 'x', name: 'Acme', config: { host: 'acme.zohorecruit.in' } }).length, 0);

  // Discovery keeps the TLD (tenants live on .in or .com) and dedupes by host
  const found = detectAllAtsFromText('Apply: https://dhan.zohorecruit.com/jobs/Careers/846092000002118001/Lead');
  assert.equal(found.find((m) => m.type === 'zohorecruit')?.slug, 'dhan.zohorecruit.com');
  assert.equal(buildConfigForAts('zohorecruit', 'dhan.zohorecruit.com').host, 'dhan.zohorecruit.com');
  assert.equal(buildConfigForAts('zohorecruit', 'scripbox').host, 'scripbox.zohorecruit.in');
});

test('Freshteam: listing parse, JSON-LD job page, and only new tech roles are fetched', async () => {
  const listHtml = fs.readFileSync(new URL('./fixtures/freshteam-list.html', import.meta.url), 'utf8');
  const jobHtml = fs.readFileSync(new URL('./fixtures/freshteam-job.html', import.meta.url), 'utf8');
  const entries = parseFreshteamListing(listHtml);
  assert.deepEqual(entries.map((e) => e.id), ['8RrzHwmKvc5h', 'AbCd123', 'RmT0001']);
  assert.equal(entries[0].title, 'Software Engineer - Backend');
  assert.equal(entries[2].remote, true);

  const src = { id: 'freshteam-haptik', config: { slug: 'haptik', companyName: 'Haptik' } };
  const job = parseFreshteamJobPage(jobHtml, entries[0], src);
  assert.equal(job.title, 'Software Engineer - Backend');
  assert.equal(job.company, 'Haptik');
  assert.equal(job.external_id, '8RrzHwmKvc5h');
  assert.equal(job.apply_url, 'https://haptik.freshteam.com/jobs/8RrzHwmKvc5h/software-engineer-backend');
  assert.equal(job.experience_min, 2);
  assert.ok(job.posted_at);

  const db = initDb(':memory:');
  upsertJobsBatch(db, [job], 'freshteam-haptik');
  const requested = [];
  const fetchImpl = async (url) => {
    requested.push(url);
    return new Response(url.endsWith('/jobs') ? listHtml : jobHtml, { status: 200 });
  };
  const jobs = await scrapeFreshteam({ ...src, db }, { fetchImpl, sleepImpl: async () => {} });
  assert.deepEqual(requested, ['https://haptik.freshteam.com/jobs', 'https://haptik.freshteam.com/jobs/RmT0001/frontend-engineer'],
    'list page + the one new tech role; the known job and the sales role are not fetched');
  assert.equal(jobs.length, 1);
  assert.match(jobs[0].location, /^Remote/);
  db.close();
});

test('DB housekeeping: prune drops only expired untriaged jobs (and their index rows); compaction switches to incremental vacuum', () => {
  const db = initDb(':memory:');
  const mk = (id, title) =>
    normalizeJobPayload({
      sourceId: 'gh-prune', sourceType: 'greenhouse', externalId: id, title, company: 'PruneCorp',
      location: 'Bengaluru, India', descriptionHtml: '<p>React Node.js</p>', applyUrl: `https://boards.greenhouse.io/prunecorp/jobs/${id}`,
    });
  upsertJobsBatch(db, [mk('1', 'Dead Untriaged Engineer'), mk('2', 'Dead Saved Engineer'), mk('3', 'Live Engineer'), mk('4', 'Recently Expired Engineer')], 'gh-prune');
  const old = new Date(Date.now() - 45 * 864e5).toISOString();
  const recent = new Date(Date.now() - 5 * 864e5).toISOString();
  db.prepare("UPDATE jobs SET is_active = 0, last_seen_at = ? WHERE external_id IN ('1', '2')").run(old);
  db.prepare("UPDATE jobs SET status = 'saved' WHERE external_id = '2'").run();
  db.prepare("UPDATE jobs SET is_active = 0, last_seen_at = ? WHERE external_id = '4'").run(recent);

  const res = pruneDatabase(db, { days: 30 });
  assert.equal(res.jobsDeleted, 1);
  assert.deepEqual(db.prepare('SELECT external_id FROM jobs ORDER BY external_id').all().map((r) => r.external_id), ['2', '3', '4']);
  assert.equal(db.prepare('SELECT COUNT(*) AS c FROM jobs_fts').get().c, 3, 'the index row goes with the job');
  assert.equal(db.prepare('SELECT COUNT(*) AS c FROM job_sources WHERE job_id NOT IN (SELECT id FROM jobs)').get().c, 0);
  assert.deepEqual(maybePruneDatabase(db), { jobsDeleted: 0 });
  assert.equal(maybePruneDatabase(db), null, 'already pruned once today');
  db.close();

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'jobby-compact-'));
  const fileDb = initDb(path.join(tmp, 'j.db'));
  assert.equal(fileDb.prepare('PRAGMA auto_vacuum').get().auto_vacuum, 2, 'new files start with incremental auto-vacuum');
  assert.equal(compactDatabaseOnce(fileDb), false);
  fileDb.close();
  fs.rmSync(tmp, { recursive: true, force: true });
});

test('Search index: legacy content-ful jobs_fts is rebuilt contentless with every job linked', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'jobby-fts-'));
  const file = path.join(tmp, 'legacy.db');
  const db = initDb(file);
  upsertJobsBatch(db, [normalizeJobPayload({
    sourceId: 'gh-legacy', sourceType: 'greenhouse', externalId: '1', title: 'Rust Engineer', company: 'LegacyCorp',
    location: 'Bengaluru, India', descriptionHtml: '<p>Tokio and Axum</p>', applyUrl: 'https://boards.greenhouse.io/legacycorp/jobs/1',
  })], 'gh-legacy');
  // Simulate a DB from before this change: content-ful FTS keyed by job_id, no fts_rowid links
  db.exec(`DROP TABLE jobs_fts;
    CREATE VIRTUAL TABLE jobs_fts USING fts5(job_id UNINDEXED, title, company, location, skills_text, description_text);
    INSERT INTO jobs_fts (job_id, title, company, location, skills_text, description_text) SELECT id, title, company, location, '', description_text FROM jobs;
    UPDATE jobs SET fts_rowid = NULL;`);
  db.close();

  const db2 = initDb(file);
  assert.match(db2.prepare("SELECT sql FROM sqlite_master WHERE name = 'jobs_fts'").get().sql, /content=''/);
  assert.equal(db2.prepare('SELECT COUNT(*) AS c FROM jobs WHERE fts_rowid IS NULL').get().c, 0);
  assert.equal(queryJobs(db2, { q: 'axum', seniority: 'all', roleCategory: 'all' }).jobs.length, 1);
  db2.close();
  fs.rmSync(tmp, { recursive: true, force: true });
});

test('Check manually: curated sites + failing sources + unreadable discovered portals; checked/hidden state persists', () => {
  const db = initDb(':memory:');
  db.prepare("INSERT INTO sources (id, name, type, tier, config) VALUES ('keka-broken', 'BrokenCo', 'keka', 1, ?)").run(JSON.stringify({ slug: 'brokenco' }));
  for (let i = 0; i < 3; i++) recordSourceHealth(db, { sourceId: 'keka-broken', ok: false, error: 'HTTP 500 from upstream' });
  db.prepare("INSERT INTO source_candidates (id, name, type, board_token, url, created_at) VALUES ('darwinbox-scripbox', 'Scripbox', 'darwinbox', 'scripbox', '', ?)").run(new Date().toISOString());

  let items = listManualChecks(db);
  const ids = items.map((i) => i.id);
  assert.ok(ids.includes('naukri') && ids.includes('microsoft') && ids.includes('xai'));
  const broken = items.find((i) => i.id === 'source:keka-broken');
  assert.equal(broken.url, 'https://brokenco.keka.com/careers/');
  assert.equal(broken.group, 'broken');
  assert.match(broken.why, /3 runs/);
  assert.equal(items.find((i) => i.id === 'candidate:darwinbox-scripbox').url, 'https://scripbox.darwinbox.in/ms/candidatev2/main/careers/allJobs');
  assert.equal(items.find((i) => i.id === 'naukri').checkedAt, null);

  markManualCheck(db, 'naukri');
  markManualCheck(db, 'hirist', { checked: false, hidden: true });
  items = listManualChecks(db);
  assert.ok(items.find((i) => i.id === 'naukri').checkedAt);
  assert.ok(!items.some((i) => i.id === 'hirist'), 'hidden entries are left out');
  assert.ok(listManualChecks(db, { includeHidden: true }).some((i) => i.id === 'hirist'));
  // Hiding doesn't wipe an earlier check, and checking doesn't unhide
  markManualCheck(db, 'naukri', { checked: false, hidden: true });
  assert.ok(listManualChecks(db, { includeHidden: true }).find((i) => i.id === 'naukri').checkedAt);

  assert.equal(sourceCareersUrl('workday', { tenant: 'browserstack', wdNum: 3, site: 'External' }), 'https://browserstack.wd3.myworkdayjobs.com/External');
  assert.equal(sourceCareersUrl('zohorecruit', { host: 'careers.zohocorp.com' }), 'https://careers.zohocorp.com/jobs/Careers');
  db.close();
});

test('Alerts: only new, India-reachable intern/fresher tech roles above the threshold; never on a source\'s first scrape', async () => {
  const db = initDb(':memory:');
  const mk = (id, title, location, desc = 'React, Node.js, TypeScript, Python, AWS') =>
    normalizeJobPayload({
      sourceId: 'gh-alert', sourceType: 'greenhouse', externalId: id, title, company: 'AlertCorp', location,
      descriptionHtml: `<p>${desc}. 0-1 years of experience.</p>`, applyUrl: `https://boards.greenhouse.io/alertcorp/jobs/${id}`,
    });
  const { newIds } = upsertJobsBatch(db, [
    mk('1', 'Software Engineer Intern', 'Bengaluru, India'),
    mk('2', 'Software Engineer Intern', 'Berlin, Germany'),
    mk('3', 'Senior Staff Engineer', 'Bengaluru, India', '10+ years of experience'),
    mk('4', 'Sales Intern', 'Bengaluru, India', 'Cold calling and lead generation'),
  ], 'gh-alert');
  assert.equal(newIds.length, 4);
  const hits = getAlertableJobs(db, newIds, 0);
  assert.deepEqual(hits.map((h) => h.title), ['Software Engineer Intern']);
  assert.equal(getAlertableJobs(db, newIds, 101).length, 0, 'threshold applies');

  // Scheduler: emits jobs:high_match for a source with a baseline, stays quiet on its first scrape
  db.prepare("INSERT OR REPLACE INTO settings (key, value) VALUES ('notify_min_score', '1')").run();
  const sched = new ScrapeScheduler(db);
  const events = [];
  sched.on('event', (e) => events.push(e));
  const idx = await import('../src/scrapers/index.js');
  let n = 10;
  const fake = async () => { n += 1; return [mk(String(n), `Backend Engineer Intern ${n}`, 'Bengaluru, India')]; };
  const orig = idx.ADAPTER_MAP?.greenhouse;
  assert.ok(orig, 'ADAPTER_MAP is exported for tests');
  idx.ADAPTER_MAP.greenhouse = fake;
  try {
    db.prepare("INSERT INTO sources (id, name, type, tier, config) VALUES ('gh-alert', 'AlertCorp', 'greenhouse', 1, ?)").run(JSON.stringify({ slug: 'alertcorp' }));
    const row = () => db.prepare("SELECT * FROM sources WHERE id = 'gh-alert'").get();
    await sched._executeRun([row()], 'test');
    assert.equal(events.filter((e) => e.type === 'jobs:high_match').length, 0, 'first scrape: no alert');
    await sched._executeRun([row()], 'test');
    const alerts = events.filter((e) => e.type === 'jobs:high_match');
    assert.equal(alerts.length, 1);
    assert.match(alerts[0].data.jobs[0].title, /^Backend Engineer Intern \d+$/);
    const done = events.filter((e) => e.type === 'scrape:source_done');
    assert.ok(done.every((e) => !('newIds' in e.data.result)), 'new ids are not sent over SSE');
  } finally {
    idx.ADAPTER_MAP.greenhouse = orig;
  }
  db.close();
});

test('Role categories: Internshala/Instahyre-style titles land in the right bucket', () => {
  const cat = (t, text = '') => classifyRoleCategory(t, '', text);
  for (const t of ['Python Development Intern', 'Web Development Intern', '.NET Development Intern', 'Manual Testing Intern', 'Intern - Java', 'PHP', 'Apprentice IT Development Program'])
    assert.equal(cat(t), 'swe', t);
  assert.equal(cat('Cyber Security Intern'), 'devops_sec');
  assert.equal(cat('Product Management Intern'), 'product_design');
  for (const t of ['Digital Marketing Executive', 'Electrical BIM Modeller (AutoCAD)', 'Mechanical Design Engineer', 'Search Engine Optimization (SEO) Intern', 'Course Developer(Wordpress 7.1) Intern', 'IT Help Desk Executive', 'Data Science Tutor', 'Quality Assurance Rater - Hindi Speakers Intern', 'Back Office Executive (WFH/Part Time Job)'])
    assert.equal(cat(t), 'non_tech', t);
  // Explicit engineering titles still win over a non-tech word
  assert.equal(cat('Teaching & Software Engineering Intern'), 'swe');
  assert.equal(cat('Embedded Firmware Engineer (Electrical)'), 'swe');
  // Vague titles: decided by the stack the posting asks for
  assert.equal(cat('Trainee', 'Skills: JavaScript, algorithms'), 'swe');
  assert.equal(cat('Executive Dispatch', 'Coordinate daily dispatch of goods across warehouses and handle vendor calls.'.repeat(8)), 'other');
  assert.equal(cat('Intern II', ''), 'swe');

  // The default "Tech & Product" feed hides 'other'; "All Functions" shows it
  const db = initDb(':memory:');
  const mk = (id, title, desc) =>
    normalizeJobPayload({ sourceId: 'is', sourceType: 'internshala', externalId: id, title, company: 'Co', location: 'Bengaluru', descriptionHtml: `<p>${desc}</p>`, applyUrl: `https://x.test/${id}` });
  upsertJobsBatch(db, [mk('1', 'Executive Dispatch', 'Coordinate daily dispatch of goods across warehouses and handle vendor calls. '.repeat(8)), mk('2', 'Python Development Intern', 'Build APIs in Python and SQL.')], 'is');
  const titles = (roleCategory) => queryJobs(db, { roleCategory, seniority: 'all', limit: 10 }).jobs.map((j) => j.title).sort();
  assert.deepEqual(titles('tech'), ['Python Development Intern']);
  assert.deepEqual(titles('all'), ['Executive Dispatch', 'Python Development Intern']);
  db.close();
});

test('HN Who is hiring: header in <p>, roles named in the body, non-posts skipped', () => {
  const post = (text, author = 'someone') => parseHnPost({ id: 1, author, text });
  // Header ends at <p>; the description must not leak into location or title
  let p = post('Checkly | <a href="https:&#x2F;&#x2F;www.checklyhq.com">https:&#x2F;&#x2F;www.checklyhq.com</a> | REMOTE | Full-time<p>We build monitoring for developers.<p>Open roles:<p>- Senior Product Engineer (Incident Response) - remote<p>- Software Engineer Intern - remote India');
  assert.equal(p.company, 'Checkly');
  assert.equal(p.location, 'REMOTE');
  assert.equal(p.title, 'Software Engineer Intern, Senior Product Engineer', 'entry-level roles listed first');
  // Vague header role → roles from the body
  p = post('Acme | NYC | Multiple roles<p>We&#x27;re hiring across: Staff Software Engineer, Forward Deployed Engineer.');
  assert.equal(p.title, 'Staff Software Engineer, Forward Deployed Engineer');
  // "City, Country" without a known city name is still a location
  assert.equal(post('46elks | Linux coder&#x2F;sysadmin | ONSITE | Uppsala, Sweden<p>We build APIs.').location, 'ONSITE • Uppsala, Sweden');
  // Role first, pipe header in the second paragraph
  p = post('Technical Sales Manager<p>Klara Systems | https://klarasystems.com | Remote (EST) | Full-time<p>We do FreeBSD.');
  assert.deepEqual([p.title, p.company, p.location], ['Technical Sales Manager', 'Klara Systems', 'Remote (EST)']);
  // Dash-separated header
  p = post('Runway – Remote (see below) – Full-time – https://runway.com/<p>Roles: Research Engineer');
  assert.equal(p.company, 'Runway');
  // Nothing names a role → neutral title, not a claim that it's engineering
  assert.equal(post('Baton | San Francisco, CA | Full-Time<p>We ship logistics software.').title, 'Open roles (see post)');
  // Not job posts
  assert.equal(post('Hi all: sorry this didn&#x27;t hit the frontpage on the usual day.', 'dang'), null);
  assert.equal(post('I am website developer , pls hire me, pls check my website'), null);
  assert.equal(post('Interesting to see that two-thirds of the companies have some AI angle'), null);
  assert.deepEqual(extractHnRoles('We are hiring a Senior Backend Engineer and two Junior Developers. NYC. Engineers welcome.'), ['Junior Developer', 'Senior Backend Engineer']);
});

test('Internshala separation, specialization/city/directATS/contact filters, outreach kit, block company & CSV export', async () => {
  // 1. Specialization classifier
  assert.equal(classifySpecialization('Frontend Engineer Intern', 'Engineering', 'React TypeScript'), 'frontend');
  assert.equal(classifySpecialization('Backend Engineer (New Grad)', 'Engineering', 'Go PostgreSQL'), 'backend');
  assert.equal(classifySpecialization('Full-Stack Software Engineer', '', 'React Node.js'), 'fullstack');
  assert.equal(classifySpecialization('AI / Machine Learning Intern', 'AI', 'PyTorch LLMs'), 'ai_ml');
  assert.equal(classifySpecialization('Data Engineer Intern', '', 'Airflow Spark SQL'), 'data');
  assert.equal(classifySpecialization('QA Automation Intern', '', 'Playwright Cypress'), 'qa');
  assert.equal(classifySpecialization('Flutter Mobile Developer Intern', '', 'Flutter Dart'), 'mobile');
  assert.equal(classifySpecialization('DevOps Engineer Intern', '', 'Docker Kubernetes AWS'), 'devops_sec');

  const { db, server } = createApp({ dbPath: ':memory:' });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const baseUrl = `http://127.0.0.1:${server.address().port}`;

  try {
    const isJob = normalizeJobPayload({
      sourceId: 'india-internshala',
      sourceType: 'internshala',
      externalId: 'is-101',
      title: 'Web Development Intern',
      company: 'SmallShop',
      location: 'Bengaluru, India',
      descriptionText: 'React, Node.js, HTML/CSS. Stipend ₹10,000/month.',
      applyUrl: 'https://internshala.com/internship/detail/is-101',
    });
    const atsJob = normalizeJobPayload({
      sourceId: 'gh-razorpay',
      sourceType: 'greenhouse',
      externalId: 'REQ-4242',
      title: 'Backend Engineer Intern',
      company: 'Razorpay',
      location: 'Hyderabad, India',
      descriptionText: 'Build Go, PostgreSQL, Redis, Kubernetes APIs. 0-1 years experience. CTC: 14-18 LPA.',
      applyUrl: 'https://boards.greenhouse.io/razorpay/jobs/4242',
    });
    const ycJob = normalizeJobPayload({
      sourceId: 'agg-yc-jobs',
      sourceType: 'yc',
      externalId: 'yc-77',
      title: 'Full-Stack Software Engineer',
      company: 'AcmeAI',
      location: 'Gurugram, India',
      explicitSeniority: 'junior',
      descriptionText: 'TypeScript, React, Node.js, LLMs. Open to new grads.',
      applyUrl: 'https://www.ycombinator.com/companies/acmeai/jobs/77',
      contacts: [
        { name: 'Priya Nair', role: 'Co-Founder & CTO', url: 'https://linkedin.com/in/priya', kind: 'linkedin' },
        { name: 'founders@acmeai.dev', role: 'Hiring email', url: 'mailto:founders@acmeai.dev', kind: 'email' },
      ],
    });

    const { newIds } = upsertJobsBatch(db, [isJob, atsJob, ycJob], 'gh-razorpay');

    // Alerts must skip Internshala
    const alertable = getAlertableJobs(db, newIds, 0);
    assert.ok(!alertable.some((j) => j.company === 'SmallShop'), 'Internshala roles never fire desktop alerts');
    assert.ok(alertable.some((j) => j.company === 'Razorpay'));

    // Main feed with Internshala excluded: stats reflect non-Internshala feed AND expose internshalaCount
    const feedRes = queryJobs(db, { excludeSourceType: 'internshala,internshala_email' });
    assert.equal(feedRes.total, 2);
    assert.ok(feedRes.jobs.every((j) => j.source_type !== 'internshala'));
    assert.equal(feedRes.stats.totalActive, 2);
    assert.equal(feedRes.stats.internshalaCount, 1);
    assert.equal(feedRes.stats.directAtsCount, 1);
    assert.ok(feedRes.facets.specializations.some((s) => s.spec === 'backend' && s.count === 1));

    // Dedicated Internshala lane returns only Internshala jobs
    const isLane = queryJobs(db, { lane: 'internshala' });
    assert.equal(isLane.total, 1);
    assert.equal(isLane.jobs[0].source_type, 'internshala');

    // Direct Careers (ATS), City Hub, Specialization, and Direct Contact filters
    const directRes = queryJobs(db, { directOnly: true });
    assert.equal(directRes.total, 1);
    assert.equal(directRes.jobs[0].company, 'Razorpay');
    assert.equal(directRes.jobs[0].is_direct_ats, true);

    assert.equal(queryJobs(db, { city: 'hyderabad' }).total, 1);
    assert.equal(queryJobs(db, { city: 'delhi_ncr' }).jobs[0].company, 'AcmeAI');
    assert.equal(queryJobs(db, { specialization: 'backend', excludeSourceType: 'internshala,internshala_email' }).jobs[0].company, 'Razorpay');
    assert.equal(queryJobs(db, { hasContacts: true }).jobs[0].company, 'AcmeAI');

    // Outreach & Prep kit via function & HTTP GET /api/jobs/:id
    const detail = await fetch(`${baseUrl}/api/jobs/${encodeURIComponent(ycJob.id)}`).then((r) => r.json());
    assert.ok(detail.outreach);
    assert.equal(detail.outreach.directEmail, 'founders@acmeai.dev');
    assert.match(detail.outreach.drafts.coldEmail.body, /Hi Priya,/);
    assert.match(detail.outreach.drafts.coldEmail.mailtoUrl, /^mailto:founders%40acmeai\.dev/);
    assert.equal(detail.outreach.referralLinks.length, 3);
    assert.ok(detail.outreach.interviewPrep.length >= 2);
    assert.ok(detail.outreach.atsCoverage.coveragePct > 0);

    const atsDetail = generateOutreachKit(detail.job.company === 'Razorpay' ? detail.job : atsJob, getProfile(db));
    assert.equal(atsDetail.jobId, 'REQ-4242');

    // CSV export (Startups & Pipeline)
    await fetch(`${baseUrl}/api/jobs/${encodeURIComponent(atsJob.id)}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ status: 'applied' }),
    });
    const csvRes = await fetch(`${baseUrl}/api/export/csv?scope=pipeline`);
    assert.equal(csvRes.status, 200);
    assert.match(csvRes.headers.get('content-type') || '', /text\/csv/);
    const csvText = await csvRes.text();
    assert.match(csvText, /"Company","Title"/);
    assert.match(csvText, /"Razorpay","Backend Engineer Intern"/);

    // Block company adds to excluded_companies and dismisses active 'new' roles
    const blockRes = await fetch(`${baseUrl}/api/profile/block-company`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ company: 'SmallShop' }),
    }).then((r) => r.json());
    assert.equal(blockRes.dismissedCount, 1);
    assert.ok(blockRes.profile.excluded_companies.includes('SmallShop'));
    assert.equal(queryJobs(db, { lane: 'internshala' }).total, 0);

    // Scraping one source must not expire jobs belonging to other sources not yet scraped
    const oldIso = new Date(Date.now() - 20 * 86400 * 1000).toISOString();
    db.prepare('UPDATE jobs SET last_seen_at = ? WHERE external_id = ?').run(oldIso, 'yc-77');
    upsertJobsBatch(db, [atsJob], 'gh-razorpay');
    const ycStillActive = db.prepare("SELECT is_active FROM jobs WHERE external_id = 'yc-77'").get();
    assert.equal(ycStillActive.is_active, 1, 'other sources stay active until they are scraped');
  } finally {
    await new Promise((resolve) => server.close(resolve));
    db.close();
  }
});

test('Expiry is per source (even on an empty scrape) with a daily 30-day sweep; blocked companies stay dismissed', () => {
  const db = initDb(':memory:');
  const mk = (sourceId, externalId, company) =>
    normalizeJobPayload({
      sourceId,
      sourceType: 'greenhouse',
      externalId,
      title: 'Software Engineer Intern',
      company,
      location: 'Bengaluru, India',
      descriptionText: 'React, Node.js. 0-1 years.',
      applyUrl: `https://boards.greenhouse.io/${company.toLowerCase()}/jobs/${externalId}`,
    });
  const a = mk('src-a', 'a1', 'Alpha');
  const b = mk('src-b', 'b1', 'Beta');
  upsertJobsBatch(db, [a], 'src-a');
  upsertJobsBatch(db, [b], 'src-b');
  const daysAgo = (d) => new Date(Date.now() - d * 86400e3).toISOString();
  db.prepare('UPDATE jobs SET last_seen_at = ? WHERE id = ?').run(daysAgo(20), a.id);
  db.prepare('UPDATE jobs SET last_seen_at = ? WHERE id = ?').run(daysAgo(40), b.id);
  // 0 once expired; a row the prune then deleted (expired + untriaged + unseen > 30 d) counts as inactive too
  const active = (id) => db.prepare('SELECT is_active FROM jobs WHERE id = ?').get(id)?.is_active ?? 0;

  // A board that now lists nothing still expires its own unseen postings, but not another source's
  upsertJobsBatch(db, [], 'src-a');
  assert.equal(active(a.id), 0);
  assert.equal(active(b.id), 1);

  // src-b is never scraped again: the daily sweep catches it
  db.prepare("DELETE FROM settings WHERE key = 'last_pruned_at'").run();
  maybePruneDatabase(db);
  assert.equal(active(b.id), 0);

  // Blocking a company also dismisses its future postings and keeps them out of alerts
  blockCompanyInProfile(db, 'gamma');
  const g = mk('src-c', 'c1', 'Gamma ');
  const { newIds } = upsertJobsBatch(db, [g], 'src-c');
  assert.deepEqual(newIds, []);
  assert.equal(db.prepare('SELECT status FROM jobs WHERE id = ?').get(g.id).status, 'dismissed');
});

test('Outreach kit: job IDs need a digit; ATS coverage uses every JD skill; article fits the headline', () => {
  const base = { title: 'SDE Intern', company: 'Acme', apply_url: 'https://acme.com/careers/software-engineer' };
  assert.equal(generateOutreachKit({ ...base, description_text: 'Job identification is mandatory.' }).jobId, '');
  assert.equal(generateOutreachKit({ ...base, description_text: 'Job ID will be shared later.' }).jobId, '');
  assert.equal(generateOutreachKit({ ...base, description_text: 'Requisition ID: R-12345' }).jobId, 'R-12345');
  assert.equal(generateOutreachKit({ ...base, apply_url: 'https://x.com/jobs/48213' }).jobId, '48213');

  const skills = [...Array.from({ length: 19 }, (_, i) => `Skill${i}`), 'React'];
  const kit = generateOutreachKit({ ...base, skills }, { primary_skills: ['React'], headline: 'SDE aspirant' });
  assert.equal(kit.atsCoverage.coveragePct, 5);
  assert.equal(kit.atsCoverage.missing.length, 19);
  assert.match(kit.drafts.coldEmail.body, /I'm an SDE aspirant/);
});

const unstopItem = (over = {}) => ({
  id: 1, title: 'Software Engineer', type: 'jobs', status: 'LIVE', details: '<p>Build React and Node.js apps.</p>',
  seo_url: 'https://unstop.com/jobs/software-engineer-acme-1', organisation: { name: 'Acme', public_url: 'c/acme-9' },
  locations: [{ city: 'Pune' }], workfunction: [{ name: 'Software Development' }], required_skills: [{ skill: 'React' }],
  jobDetail: { type: 'in_office', show_salary: 1, min_salary: 600000, max_salary: 900000, pay_in: 'annually', currency: 'fa-rupee', paid_unpaid: 'paid' },
  approved_date: '2026-12-15 17:02:32 GMT+0530', end_date: new Date(Date.now() + 5 * 864e5).toISOString(),
  regnRequirements: { eligibility: JSON.stringify({ sector: ['fresher', 'corporates'], experience: ['1 year'] }) },
  ...over,
});

test('Unstop: level, pay, location and deadline map; closed, non-tech and experienced roles are handled', async () => {
  const job = mapUnstopOpportunity(unstopItem());
  assert.equal(job.seniority, 'junior');
  assert.equal(job.salary_min, 600000);
  assert.equal(job.salary_max, 900000);
  assert.equal(job.salary_currency, 'INR');
  assert.equal(job.location, 'Pune, India');
  assert.equal(job.posted_at, '2026-12-15T11:32:32.000Z');
  assert.ok(Date.parse(job.deadline_at) > Date.now());

  const intern = mapUnstopOpportunity(unstopItem({
    type: 'internships', title: 'Web Development Internship', locations: [],
    jobDetail: { type: 'wfh', show_salary: 1, min_salary: 8000, max_salary: 10000, pay_in: 'monthly', currency: 'fa-rupee' },
  }));
  assert.equal(intern.seniority, 'intern');
  assert.equal(intern.work_mode, 'remote');
  assert.equal(intern.salary_min, 96000);

  const elig = (e) => ({ regnRequirements: { eligibility: JSON.stringify(e) } });
  const experienced = mapUnstopOpportunity(unstopItem(elig({ sector: ['corporates'], experience: ['3 years', '5 years'] })));
  assert.equal(experienced.experience_min, 3);
  assert.notEqual(experienced.seniority, 'junior');
  // "Fresher" ticked, but the text asks for 3+ years
  assert.notEqual(mapUnstopOpportunity(unstopItem({ details: '<p>Minimum 3 years of experience required.</p>' })).seniority, 'junior');
  assert.equal(mapUnstopOpportunity(unstopItem({ end_date: '2020-01-01T00:00:00Z' })), null);
  assert.equal(mapUnstopOpportunity(unstopItem({ title: 'Inside Sales Executive', workfunction: [{ name: 'Sales' }] })), null);

  // Duplicates across searches collapse; a 429 keeps what was already read
  let calls = 0;
  const jobs = await scrapeUnstop({ id: 'india-unstop' }, {
    delayMs: 0, sleepImpl: async () => {}, internshipTerms: [], jobTerms: ['a', 'b', 'c', 'd'],
    fetchImpl: async () => (++calls <= 2 ? new Response(JSON.stringify({ data: { last_page: 1, data: [unstopItem()] } })) : new Response('', { status: 429 })),
  });
  assert.equal(jobs.length, 1);
});

test('Deadlines: a passed one expires the job; "Closing soon" sorts by it; old postings rank below recent ones', () => {
  const db = initDb(':memory:');
  const a = mapUnstopOpportunity(unstopItem(), { id: 'india-unstop' });
  const b = mapUnstopOpportunity(unstopItem({ id: 2, title: 'Frontend Developer', seo_url: 'https://unstop.com/jobs/frontend-developer-acme-2', end_date: new Date(Date.now() + 864e5).toISOString() }), { id: 'india-unstop' });
  upsertJobsBatch(db, [a, b], 'india-unstop');
  assert.deepEqual(queryJobs(db, { sortBy: 'deadline' }).jobs.map((j) => j.title), ['Frontend Developer', 'Software Engineer']);

  db.prepare('UPDATE jobs SET match_score = 90, posted_at = ? WHERE id = ?').run(new Date(Date.now() - 90 * 864e5).toISOString(), a.id);
  db.prepare('UPDATE jobs SET match_score = 75, posted_at = ? WHERE id = ?').run(new Date().toISOString(), b.id);
  assert.equal(queryJobs(db, { sortBy: 'match' }).jobs[0].id, b.id);

  db.prepare('UPDATE jobs SET deadline_at = ? WHERE id = ?').run(new Date(Date.now() - 1000).toISOString(), b.id);
  assert.deepEqual(queryJobs(db, {}).jobs.map((j) => j.id), [a.id]); // hidden before any scrape runs
  db.prepare("UPDATE jobs SET status = 'saved' WHERE id = ?").run(b.id);
  assert.equal(queryJobs(db, { status: 'saved' }).total, 1); // but a saved role stays
  db.prepare("UPDATE jobs SET status = 'new' WHERE id = ?").run(b.id);
  expireStaleJobs(db, 14, 'india-unstop');
  assert.deepEqual(queryJobs(db, {}).jobs.map((j) => j.id), [a.id]);
  db.close();
});

test('Email sync: read-only IMAP import from known senders, resumes by UID, never exposes the password', async () => {
  const mail = (id, title) => [
    'From: Naukri <alerts@naukri.com>', 'Subject: New jobs for you', 'Content-Type: text/html; charset=utf-8', '',
    `<a href="https://www.naukri.com/job-listings-x-${id}?src=mail${id}">Apply now</a>`,
    `<a href="https://www.naukri.com/job-listings-x-${id}?src=t${id}">${title}</a><p>Acmé Labs</p><p>Pune</p>`,
  ].join('\r\n');
  const inbox = new Map([[5, mail(5, 'Software Engineer Fresher')], [9, mail(9, 'React Developer Intern')]]);
  const seen = [];
  const server = net.createServer((sock) => {
    sock.on('error', () => {});
    sock.write('* OK ready\r\n');
    sock.on('data', (d) => {
      for (const line of d.toString().split('\r\n').filter(Boolean)) {
        seen.push(line);
        const [tag, ...rest] = line.split(' ');
        const cmd = rest.join(' ');
        if (cmd.startsWith('LOGIN')) sock.write(cmd.includes('"goodpass"') ? `${tag} OK\r\n` : `${tag} NO [AUTHENTICATIONFAILED] Invalid credentials\r\n`);
        else if (cmd.startsWith('EXAMINE')) sock.write(`* OK [UIDVALIDITY 77] ok\r\n${tag} OK [READ-ONLY]\r\n`);
        else if (cmd.startsWith('UID SEARCH')) sock.write(`* SEARCH ${[...inbox.keys()].join(' ')}\r\n${tag} OK\r\n`);
        else if (cmd.startsWith('UID FETCH')) {
          const body = Buffer.from(inbox.get(Number(rest[2])));
          const out = Buffer.concat([Buffer.from(`* 1 FETCH (UID ${rest[2]} BODY[] {${body.length}}\r\n`), body, Buffer.from(`)\r\n${tag} OK\r\n`)]);
          sock.write(out.subarray(0, 70)); // split mid-literal
          setImmediate(() => sock.write(out.subarray(70)));
        }
      }
    });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const connectImpl = () => net.connect(server.address().port, '127.0.0.1');
  const db = initDb(':memory:');
  try {
    assert.deepEqual(await scrapeEmailAlerts({ id: 'email-import', db }, { connectImpl }), []);
    await assert.rejects(saveEmailSyncConfig(db, { user: 'me@example.com', password: 'nope' }, { connectImpl }), /Invalid credentials/);
    await assert.rejects(saveEmailSyncConfig(db, { user: 'me\r\nJ9 DELETE x', password: 'goodpass' }, { connectImpl }), /Invalid character/);
    assert.equal(getEmailSyncStatus(db).configured, false);

    const status = await saveEmailSyncConfig(db, { user: 'me@example.com', password: 'good pass' }, { connectImpl });
    assert.equal(status.configured, true);
    assert.ok(!JSON.stringify(status).includes('goodpass'));

    const jobs = await scrapeEmailAlerts({ id: 'email-import', db }, { connectImpl });
    assert.deepEqual(jobs.map((j) => j.title), ['Software Engineer Fresher', 'React Developer Intern']);
    assert.equal(jobs[0].company, 'Acmé Labs');
    assert.equal(jobs[0].apply_url, 'https://www.naukri.com/job-listings-x-5');
    assert.deepEqual(await scrapeEmailAlerts({ id: 'email-import', db }, { connectImpl }), []); // nothing newer
    assert.match(seen.filter((l) => l.includes('UID SEARCH')).at(-1), /UID 10:\* SINCE .*FROM "naukri\.com"/);
    assert.ok(!seen.some((l) => /\b(SELECT|STORE|DELETE|EXPUNGE)\b/.test(l)));
    assert.equal(clearEmailSyncConfig(db).configured, false);
  } finally {
    db.close();
    server.close();
  }
});

test('LinkedIn: each run adds two rotating cities after the core searches', async () => {
  const db = initDb(':memory:');
  const run = async () => {
    const locs = [];
    await scrapeLinkedInGuest({ id: 'agg-linkedin-guest', db }, {
      keywords: ['SDE 1'], delayMs: 0, sleepImpl: async () => {},
      fetchImpl: async (url) => { locs.push(new URL(url).searchParams.get('location')); return new Response('<ul></ul>'); },
    });
    return locs;
  };
  assert.deepEqual(await run(), ['Bengaluru', 'India', 'Hyderabad', 'Pune']);
  assert.deepEqual(await run(), ['Bengaluru', 'India', 'Gurugram', 'Chennai']);
  assert.deepEqual(await run(), ['Bengaluru', 'India', 'Mumbai', 'Noida']);
  assert.deepEqual(await run(), ['Bengaluru', 'India', 'Hyderabad', 'Pune']);
  db.close();
});
