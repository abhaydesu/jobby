// ATS platforms popular with Indian startups that Greenhouse/Lever/Ashby coverage misses.
//
// - Keka:        https://{slug}.keka.com/careers/  → public "embed jobs" JSON API (the widget companies put on
//                their own sites). One page fetch for the portal id, one JSON fetch for every open role.
// - Zoho Recruit: https://{host}/jobs/Careers       → the page ships every published opening as JSON in a hidden
//                <input id="jobs">, descriptions included. One fetch.
// - Freshteam:   https://{slug}.freshteam.com/jobs → server-rendered list; each job page has a schema.org
//                JobPosting. Only tech-looking titles we haven't seen are fetched, paced and capped per run.
//
// Not supported: Darwinbox. Its job API sits behind a Cloudflare block (403) and the page uses a Turnstile bot
// challenge; working around that is out of bounds for Jobby.
//
// Unknown tenants answer 200 on Zoho Recruit ("… does not exist") and Freshteam ("We couldn't find …"), so
// existence checks must read the body. Keka redirects (302) for unknown slugs.

import { fetchText, fetchJson, normalizeJobPayload } from './normalize.js';

const TECH_TITLE_RX =
  /\b(software|developer|engineer|engineering|sde|programmer|front[\s-]?end|back[\s-]?end|full[\s-]?stack|react|node|python|java|golang|android|ios|flutter|mobile|web|devops|sre|cloud|data|ml|machine learning|ai|qa|test|automation|security|platform|infrastructure|intern|internship|trainee|graduate|fresher)\b/i;

function decodeEntities(str = '') {
  return String(str)
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&');
}

function slugifyTitle(title = '') {
  return String(title)
    .replace(/[^a-zA-Z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 80) || 'job';
}

function experienceSentence(raw) {
  const s = String(raw || '').trim();
  if (!s) return '';
  // "5-6 Years", "0-1 year", "5+ years", "Fresher"
  if (/fresher/i.test(s)) return '<p>Freshers welcome. 0 years of experience required.</p>';
  return /\d/.test(s) ? `<p>${s.replace(/years?/i, '').trim()} years of experience required.</p>` : '';
}

/** "Jobs at Leegality" → "Leegality"; null for generic or marketing titles ("Jobs at Careers", "X is hiring…"). */
function companyFromTitle(html = '', rx) {
  const t = decodeEntities((/<title>([^<]*)<\/title>/i.exec(String(html || '')) || [])[1] || '').trim();
  const m = rx.exec(t);
  const name = m ? m[1].trim() : '';
  return name && !/^careers?$/i.test(name) && name.length <= 60 ? name : null;
}

function isInternTitle(title = '', jobType = '') {
  return /\bintern(ship)?\b/i.test(title) || /intern/i.test(String(jobType || ''));
}

// ---------------------------------------------------------------------------------------------------------
// Keka

/** The portal GUID the embed API is keyed by, read from the careers page. */
export function extractKekaPortalId(html = '') {
  const m =
    /embedjobs\/js\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/i.exec(html) ||
    /\/ats\/documents\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\//i.exec(html);
  return m ? m[1] : null;
}

export function parseKekaJobs(items, source = {}) {
  const { slug, companyName } = source.config || {};
  const list = Array.isArray(items) ? items : [];
  return list
    .filter((j) => j && j.id && j.title)
    .map((j) => {
      const locs = Array.isArray(j.jobLocations) ? j.jobLocations : [];
      const places = [...new Set(locs.map((l) => [l.city, l.countryName].filter(Boolean).join(', ')).filter(Boolean))];
      const title = decodeEntities(j.title);
      const isRemote = /\bremote\b/i.test(`${title} ${locs.map((l) => l.name).join(' ')}`);
      const sr = j.salaryRange || {};
      const structuredSalary =
        Number(sr.min) > 0 || Number(sr.max) > 0
          ? { min: Number(sr.min) || null, max: Number(sr.max) || null, currency: sr.currency || 'INR', period: 'year' }
          : null;
      const intern = isInternTitle(title);
      return normalizeJobPayload({
        sourceId: source.id,
        sourceType: 'keka',
        externalId: String(j.id),
        title,
        company: companyName || source.name || slug,
        department: decodeEntities(j.departmentName || ''),
        location: isRemote ? `Remote${places.length ? ` (${places.join('; ')})` : ''}` : places.join('; '),
        explicitRemote: isRemote || null,
        employmentType: intern ? 'Internship' : 'Full-Time',
        explicitSeniority: intern ? 'intern' : null,
        descriptionHtml: `${experienceSentence(j.experience)}\n${j.description || j.excerpt || ''}`,
        tags: Array.isArray(j.skillNames) ? j.skillNames : [],
        structuredSalary,
        applyUrl: `https://${slug}.keka.com/careers/jobdetails/${j.id}`,
        companyUrl: `https://${slug}.keka.com/careers/`,
        postedAt: j.publishedOn || null,
      });
    });
}

export async function scrapeKeka(source, options = {}) {
  const { slug } = source.config || {};
  if (!slug) throw new Error('Keka source needs config.slug');
  const opts = { fetchImpl: options.fetchImpl, db: source.db || null, timeoutMs: 25000 };
  const portal = source.config.portal || 'default';
  // db: null — the careers page is tiny; no point caching its body
  const html = await fetchText(`https://${slug}.keka.com/careers/`, { ...opts, db: null });
  const portalId = source.config.portalId || extractKekaPortalId(html);
  if (!portalId) throw new Error(`Keka: no careers portal found for "${slug}"`);
  let companyName = source.config.companyName || companyFromTitle(html, /^Careers at\s+(.+)$/i);
  if (!companyName) {
    // Many portals have an empty <title>; the portal info endpoint always has the display name
    const info = await fetchJson(`https://${slug}.keka.com/careers/api/organization/${portal}/careerportalinfo`, { ...opts, db: null }).catch(() => null);
    companyName = info?.name || slug;
  }
  const items = await fetchJson(`https://${slug}.keka.com/careers/api/embedjobs/${portal}/active/${portalId}`, opts);
  return parseKekaJobs(items, { ...source, config: { ...source.config, companyName } });
}

// ---------------------------------------------------------------------------------------------------------
// Zoho Recruit

export function zohoRecruitHost(config = {}) {
  if (config.host) return String(config.host).replace(/^https?:\/\//, '').replace(/\/.*$/, '');
  return `${config.slug}.zohorecruit.in`;
}

/** Pull the openings array out of the careers page's hidden <input id="jobs" value="[…]">. */
export function extractZohoRecruitJobs(html = '') {
  const tag = /<input\b[^>]*\bid=["']jobs["'][^>]*>/i.exec(String(html || ''));
  if (!tag) return [];
  const val = /\bvalue=(["'])([\s\S]*?)\1/i.exec(tag[0]);
  if (!val) return [];
  try {
    const arr = JSON.parse(decodeEntities(val[2]));
    return Array.isArray(arr) ? arr : [];
  } catch {
    return [];
  }
}

export function parseZohoRecruitHtml(html = '', source = {}) {
  const cfg = source.config || {};
  const host = zohoRecruitHost(cfg);
  const company = cfg.companyName || companyFromTitle(html, /^Jobs at\s+(.+)$/i) || source.name || host.split('.')[0];

  return extractZohoRecruitJobs(html)
    .filter((j) => j && j.id && (j.Posting_Title || j.Job_Opening_Name) && j.Publish !== false)
    .map((j) => {
      const title = j.Posting_Title || j.Job_Opening_Name;
      const place = [j.City, j.State, j.Country].filter(Boolean).join(', ');
      const isRemote = Boolean(j.Remote_Job);
      const intern = isInternTitle(title, j.Job_Type);
      return normalizeJobPayload({
        sourceId: source.id,
        sourceType: 'zohorecruit',
        externalId: String(j.id),
        title,
        company,
        department: j.Industry || '',
        location: isRemote ? `Remote${place ? ` (${place})` : ''}` : place,
        explicitRemote: isRemote || null,
        employmentType: intern ? 'Internship' : j.Job_Type || 'Full-Time',
        explicitSeniority: intern ? 'intern' : null,
        descriptionHtml: `${experienceSentence(j.Work_Experience)}\n${j.Job_Description || ''}`,
        applyUrl: `https://${host}/jobs/Careers/${j.id}/${slugifyTitle(title)}?source=CareerSite`,
        companyUrl: `https://${host}/jobs/Careers`,
        postedAt: j.Date_Opened || null,
      });
    });
}

export async function scrapeZohoRecruit(source, options = {}) {
  const host = zohoRecruitHost(source.config || {});
  // The page is ~1.7 MB of mostly widget code; don't keep it in http_cache
  const html = await fetchText(`https://${host}/jobs/Careers`, { fetchImpl: options.fetchImpl, db: null, timeoutMs: 30000 });
  if (/does not exist/i.test(html) && !/id=["']jobs["']/i.test(html)) {
    throw new Error(`Zoho Recruit: ${host} does not exist`);
  }
  return parseZohoRecruitHtml(html, source);
}

// ---------------------------------------------------------------------------------------------------------
// Freshteam

/** List page → [{ id, path, title, location, remote }]. */
export function parseFreshteamListing(html = '') {
  const out = [];
  const seen = new Set();
  const rx = /<a\s+href="(\/jobs\/([A-Za-z0-9_-]+)\/[^"]*)"([^>]*)>([\s\S]*?)<\/a>/g;
  let m;
  while ((m = rx.exec(String(html || ''))) !== null) {
    const [, path, id, attrs, inner] = m;
    if (seen.has(id)) continue;
    const titleM = /class="job-title"[^>]*>([\s\S]*?)<\/div>/i.exec(inner);
    if (!titleM) continue;
    seen.add(id);
    const loc = (/data-portal-location="([^"]*)"/i.exec(attrs) || [])[1] || '';
    out.push({
      id,
      path,
      title: decodeEntities(titleM[1].replace(/<[^>]*>/g, '')).replace(/\s+/g, ' ').trim(),
      location: decodeEntities(loc),
      remote: /data-portal-remote-location=["']?true/i.test(attrs),
    });
  }
  return out;
}

function findJobPosting(html = '') {
  for (const [, raw] of String(html || '').matchAll(/<script[^>]+type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi)) {
    try {
      const data = JSON.parse(raw.trim());
      for (const node of Array.isArray(data) ? data : data?.['@graph'] || [data]) {
        const t = node?.['@type'];
        if (t === 'JobPosting' || (Array.isArray(t) && t.includes('JobPosting'))) return node;
      }
    } catch {
      // ignore malformed blocks
    }
  }
  return null;
}

export function parseFreshteamJobPage(html = '', entry = {}, source = {}) {
  const { slug, companyName } = source.config || {};
  const jp = findJobPosting(html);
  const title = jp?.title || entry.title;
  if (!title) return null;
  const locObj = Array.isArray(jp?.jobLocation) ? jp.jobLocation[0] : jp?.jobLocation;
  const addr = locObj?.address || {};
  const ldLoc = [addr.addressLocality, addr.addressRegion, addr.addressCountry].filter(Boolean).join(', ');
  const isRemote = entry.remote || jp?.jobLocationType === 'TELECOMMUTE';
  const place = entry.location || ldLoc;
  const employment = [].concat(jp?.employmentType || []).join(' ');
  const intern = isInternTitle(title, employment);
  const sal = jp?.baseSalary?.value;
  const structuredSalary = sal && (sal.minValue || sal.value)
    ? { min: sal.minValue || sal.value, max: sal.maxValue || sal.value, currency: jp.baseSalary.currency || 'INR', period: String(sal.unitText || 'YEAR').toLowerCase() }
    : null;
  const url = `https://${slug}.freshteam.com${entry.path || `/jobs/${entry.id}`}`;
  return normalizeJobPayload({
    sourceId: source.id,
    sourceType: 'freshteam',
    externalId: entry.id,
    title,
    company: companyName || jp?.hiringOrganization?.name || source.name || slug,
    location: isRemote ? `Remote${place ? ` (${place})` : ''}` : place,
    explicitRemote: isRemote || null,
    employmentType: intern ? 'Internship' : 'Full-Time',
    explicitSeniority: intern ? 'intern' : null,
    descriptionHtml: jp?.description || '',
    structuredSalary,
    applyUrl: url,
    companyUrl: `https://${slug}.freshteam.com/jobs`,
    postedAt: jp?.datePosted || null,
  });
}

export async function scrapeFreshteam(source, options = {}) {
  const { slug } = source.config || {};
  if (!slug) throw new Error('Freshteam source needs config.slug');
  const db = source.db || options.db || null;
  const fetchImpl = options.fetchImpl;
  const maxPages = options.maxPages ?? source.config.maxPages ?? 25;

  const listHtml = await fetchText(`https://${slug}.freshteam.com/jobs`, { fetchImpl, db: null, timeoutMs: 25000 });
  if (/couldn't find/i.test(listHtml) && !/href="\/jobs\//.test(listHtml)) {
    throw new Error(`Freshteam: ${slug}.freshteam.com does not exist`);
  }
  const entries = parseFreshteamListing(listHtml);

  // Keep known jobs alive while they're still listed; only fetch pages for new tech-looking roles
  const known = new Set();
  if (db && source.id) {
    for (const r of db.prepare('SELECT external_id FROM jobs WHERE source_id = ?').all(source.id)) known.add(r.external_id);
    const now = new Date().toISOString();
    const touch = db.prepare('UPDATE jobs SET last_seen_at = ? WHERE source_id = ? AND external_id = ? AND is_active = 1');
    for (const e of entries) if (known.has(e.id)) touch.run(now, source.id, e.id);
  }

  const out = [];
  const fresh = entries.filter((e) => !known.has(e.id) && TECH_TITLE_RX.test(e.title)).slice(0, maxPages);
  for (const e of fresh) {
    try {
      const html = await fetchText(`https://${slug}.freshteam.com${e.path}`, {
        fetchImpl,
        db: null,
        timeoutMs: 20000,
        minGapMs: 1200,
        sleepImpl: options.sleepImpl,
      });
      const job = parseFreshteamJobPage(html, e, source);
      if (job) out.push(job);
    } catch {
      // skip individual page failures
    }
  }
  return out;
}
