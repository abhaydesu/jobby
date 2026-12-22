// Unstop (unstop.com) — India's biggest campus / fresher board.
//
// Its site reads a public JSON search API, and robots.txt explicitly allows it ("Allow: /api/public/*").
// One request returns up to 100 full postings (HTML description, skills, pay, work type, eligibility and the
// application deadline), so a run is a few dozen paced requests and no per-job page fetches.
// The search is fuzzy across title AND company name, so results are filtered to tech roles afterwards.

import { fetchJson, normalizeJobPayload } from './normalize.js';
import { classifyRoleCategory } from '../nlp.js';

const UNSTOP_SEARCH = 'https://unstop.com/api/public/opportunity/search-result';

const JOB_TERMS = [
  'software developer', 'software', 'web developer', 'full stack', 'frontend', 'backend', 'java developer', 'python',
  'data', 'machine learning', 'android', 'devops', 'QA', 'graduate engineer trainee',
];
const INTERNSHIP_TERMS = [
  'software development', 'web development', 'full stack', 'frontend', 'backend', 'python', 'data science',
  'machine learning', 'app development', 'devops', 'AI',
];

function safeParse(raw) {
  try {
    return JSON.parse(raw || '{}') || {};
  } catch {
    return {};
  }
}

/** ["2 years","3 years"] → { min: 2, max: 3 }; ["all"] or nothing → null */
function parseExperienceYears(list) {
  const years = (Array.isArray(list) ? list : [])
    .map((v) => /(\d+)\s*\+?\s*year/i.exec(String(v))?.[1])
    .filter(Boolean)
    .map(Number);
  return years.length ? { min: Math.min(...years), max: Math.max(...years) } : null;
}

/** Map one search-result object to a normalized job; null when closed, unlisted or clearly not a tech role. */
export function mapUnstopOpportunity(o, source = {}, now = Date.now()) {
  if (!o || !o.title || !o.id) return null;
  if (o.status && o.status !== 'LIVE') return null;
  const deadline = o.end_date || o.regnRequirements?.end_regn_dt || null;
  const deadlineMs = deadline ? Date.parse(deadline) : NaN;
  if (Number.isFinite(deadlineMs) && deadlineMs < now) return null;

  const isIntern = o.type === 'internships';
  const detail = o.jobDetail || {};
  const elig = safeParse(o.regnRequirements?.eligibility);
  const sectors = Array.isArray(elig.sector) ? elig.sector : [];
  const forFreshers = sectors.includes('fresher') || sectors.includes('students');
  const exp = parseExperienceYears(elig.experience);
  const functions = (o.workfunction || []).map((w) => w?.name).filter(Boolean);
  const tags = (o.required_skills || []).map((s) => s?.skill_name || s?.skill).filter(Boolean);

  if (classifyRoleCategory(o.title, functions.join(', '), String(o.details || '').replace(/<[^>]+>/g, ' ')) === 'non_tech') return null;

  const cities = [...new Set([...(o.locations || []).map((l) => l?.city), ...(detail.locations || [])].filter(Boolean))];
  const isRemote = detail.type === 'wfh';
  const location = isRemote ? 'Remote (India)' : cities.length ? `${cities.slice(0, 5).join(', ')}, India` : 'India';

  const rupees = detail.currency === 'fa-rupee' && detail.show_salary && Number(detail.max_salary || detail.min_salary) > 0;
  const fmt = (v) => Math.round(Number(v)).toLocaleString('en-IN');
  const lo = Number(detail.min_salary || detail.max_salary);
  const hi = Number(detail.max_salary || detail.min_salary);
  const payText = rupees
    ? `${isIntern ? 'Stipend' : 'Salary'}: ₹ ${fmt(lo)}${hi > lo ? ` - ${fmt(hi)}` : ''} ${detail.pay_in === 'monthly' ? '/month' : 'per year'}`
    : '';

  // Experience limits only apply to the "corporates" (experienced) audience when freshers are welcome too
  const facts = [
    payText,
    isIntern && detail.paid_unpaid === 'unpaid' ? 'Unpaid internship.' : '',
    exp && !forFreshers ? `${exp.min}${exp.max > exp.min ? ` - ${exp.max}` : ''} years of experience required.` : '',
    forFreshers && !isIntern ? 'Open to freshers.' : '',
  ].filter(Boolean);

  const build = (explicitSeniority) =>
    normalizeJobPayload({
      sourceId: source.id || 'india-unstop',
      sourceType: 'unstop',
      externalId: String(o.id),
      title: o.title,
      company: o.organisation?.name || 'Unstop company',
      companyLogo: o.organisation?.logoUrl2 || '',
      department: functions.slice(0, 3).join(', '),
      location,
      explicitRemote: isRemote,
      explicitMode: detail.type === 'hybrid' ? 'hybrid' : detail.type === 'in_office' ? 'onsite' : null,
      employmentType: isIntern ? 'Internship' : 'Full-Time',
      explicitSeniority,
      descriptionHtml: `${facts.map((f) => `<p>${f}</p>`).join('\n')}\n${o.details || ''}`,
      tags,
      applyUrl: o.seo_url || `https://unstop.com/${o.public_url || `o/${o.short_id}`}`,
      companyUrl: o.organisation?.public_url ? `https://unstop.com/${o.organisation.public_url}` : '',
      postedAt: String(o.approved_date || '').replace(/ GMT([+-]\d{4})$/, '$1').replace(' ', 'T') || null,
      deadlineAt: Number.isFinite(deadlineMs) ? new Date(deadlineMs).toISOString() : null,
    });

  if (isIntern) return build('intern');
  const job = build(null);
  // Posters often tick "Fresher" on roles whose text asks for 2+ years; the text wins
  if (forFreshers && !(job.experience_min >= 2)) return build('junior');
  return job;
}

export async function scrapeUnstop(source, options = {}) {
  const maxPages = options.maxPages ?? source?.config?.maxPages ?? 2;
  const searches = [
    ...(options.internshipTerms || INTERNSHIP_TERMS).map((term) => ({ kind: 'internships', term })),
    ...(options.jobTerms || JOB_TERMS).map((term) => ({ kind: 'jobs', term })),
  ];
  const byId = new Map();
  let anyOk = false;
  let firstErr = null;
  for (const { kind, term } of searches) {
    for (let page = 1; page <= maxPages; page++) {
      const url = `${UNSTOP_SEARCH}?opportunity=${kind}&oppstatus=open&per_page=100&page=${page}&searchTerm=${encodeURIComponent(term)}`;
      try {
        const res = await fetchJson(url, {
          timeoutMs: 20000,
          minGapMs: options.delayMs ?? 700,
          fetchImpl: options.fetchImpl || globalThis.fetch,
          sleepImpl: options.sleepImpl,
          db: null, // large, always-changing responses: not worth caching
        });
        anyOk = true;
        for (const o of res?.data?.data || []) {
          if (byId.has(o.id)) continue;
          byId.set(o.id, mapUnstopOpportunity(o, source));
        }
        if (page >= Number(res?.data?.last_page || 1)) break;
      } catch (err) {
        firstErr ??= err;
        if (/HTTP (?:403|429)\b/.test(err?.message || '')) {
          if (!anyOk) throw err;
          return [...byId.values()].filter(Boolean); // asked to slow down: keep what we have
        }
        break;
      }
    }
  }
  if (!anyOk && firstErr) throw firstErr;
  return [...byId.values()].filter(Boolean);
}
