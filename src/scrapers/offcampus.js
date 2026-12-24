// Off-campus drives and fixed-deadline programs: the two things Indian students hunt for that never show up
// on an ATS. Drives come from the RSS feeds of blogs that announce them (their robots.txt allows it); only the
// headline and link are kept, and the link goes to the blog's own post. Programs come from an open dataset.

import { fetchText, fetchJson, normalizeJobPayload } from './normalize.js';
import { decodeHtmlEntities } from '../nlp.js';

export const OFFCAMPUS_FEEDS = [
  'https://offcampusjobs4u.com/feed/',
  'https://www.freshersrecruitment.co.in/feed/',
  'https://freshersdunia.in/feed/',
  'https://fresherjobinfo.in/feed/',
];

const CITY_RX =
  /\b(bangalore|bengaluru|hyderabad|pune|mumbai|navi mumbai|chennai|gurgaon|gurugram|noida|kolkata|delhi|ahmedabad|gandhinagar|kochi|coimbatore|jaipur|indore|trivandrum|thiruvananthapuram|mysore|nagpur|chandigarh|bhubaneswar|vadodara)\b/gi;
const BOUNDARY_RX =
  /\b(?:off[- ]?campus|on[- ]?campus|recruitment|recruiting|hiring|internships?|careers?|mass|virtual|walk[- ]?in|jobs?|drive|is\s+looking|apprentice(?:ship)?|young\s+graduate|graduate|associate|software|system|platform|genc|elite|nqt|national\s+qualifier|new\s+associate|20\d\d)\b/i;
const NOT_A_JOB_RX =
  /\b(job\s+market|interview\s+(?:questions|experience|tips)|syllabus|previous\s+papers?|resume\s+(?:tips|format)|how\s+to|top\s+\d+|telegram|whatsapp\s+buttons?|admit\s+card|results?|answer\s+key|govt|government|bank\s+po|ssc|upsc|railway)\b/i;
const FILLER_RX =
  /\b(?:apply\s+(?:now|online|here|soon)|jobs?\s+for\s+freshers?|freshers?\s+(?:eligible|hiring|jobs?)|hiring\s+(?:for\s+)?freshers?(?:\s+(?:as|for))?|mass\s+(?:hiring|recruitment)(?:\s+for)?|hiring\s+(?:for|as)|for\s+freshers?(?:\s+as)?|job\s+openings?|any\s+graduates?|fresh\s+graduates?|across\s+india|pan\s+india|apply\s+for|careers?\s+jobs?|(?:20\d\d\s*[-/]\s*)?20\d\d(?:\s+batch)?|salary\b.*|₹.*|\d+\s*[-–]\s*\d+\s*(?:years?|yrs?)|jobs?$|as\s*$)/gi;

/** "Cognizant Off Campus Drive 2027 | Hiring Freshers as Analyst Trainee – Pune" -> company, role, cities. */
export function parseDriveTitle(raw = '') {
  const title = decodeHtmlEntities(decodeHtmlEntities(String(raw))).replace(/\s+/g, ' ').trim();
  if (!title || NOT_A_JOB_RX.test(title)) return null;
  const at = title.search(BOUNDARY_RX);
  const company = at > 0 ? title.slice(0, at).replace(/[\s:|–—-]+$/, '').trim() : '';
  if (!company || company.length > 40 || company.split(' ').length > 5 || /^(?:latest|top|new|urgent|data|the)\b/i.test(company)) return null;

  const cities = [...new Set((title.match(CITY_RX) || []).map((c) => c.replace(/\b\w/g, (x) => x.toUpperCase())))];
  const isIntern = /\binterns?(?:hip)?\b/i.test(title);
  const isDrive = /\b(?:off[- ]?campus|drive|mass\s+(?:hiring|recruitment)|nqt)\b/i.test(title);
  const parts = title
    .slice(at)
    .split(/\s*[|:–—]\s*|\s+-\s+/)
    .map((p) => p.replace(CITY_RX, ' ').replace(FILLER_RX, ' ').replace(/\b(?:off[- ]?campus|recruitment|drive|hiring|interview|virtual|online|careers?|internship)\b/gi, ' ').replace(/[\s,/&]+$/g, '').replace(/^[\s,/&]+/g, '').replace(/\s+/g, ' ').trim())
    .filter((p) => p.length > 3 && /[a-z]{3}/i.test(p));
  // The most job-like piece; "Intern" alone still beats nothing
  const jobish = parts.find((p) => /\b(?:engineer|developer|analyst|trainee|intern|associate|programmer|tester|consultant|scientist|apprentice|specialist|administrator)\b/i.test(p));
  let role = jobish || parts[0] || '';
  role = role.replace(/\bjobs?\b/gi, '').replace(/\s+/g, ' ').trim();
  role = role.replace(/^[^a-z]*(?:\d+\s+)?/i, '').replace(/\s+(?:roles?|in|at|for|as|-)$/i, '').trim();
  if (role.length > 70 || /[.!?]\s*$/.test(role)) role = '';
  if (!role) role = isIntern ? 'Internship' : 'Off-Campus Drive';
  else if (!jobish && isDrive) role = `Off-Campus Drive (${role})`;
  const batch = /\b(20(?:2[5-9]))\s*batch\b/i.exec(title)?.[1] || null;
  return { company, role, cities, isIntern, isDrive, batch, title };
}

export function parseOffcampusFeed(xml = '', feedUrl = '', source = {}, now = Date.now()) {
  const host = new URL(feedUrl).hostname.replace(/^www\./, '');
  const out = [];
  for (const block of String(xml).match(/<item[\s>][\s\S]*?<\/item>/gi) || []) {
    const tag = (t) => {
      const m = new RegExp(`<${t}[^>]*>([\\s\\S]*?)</${t}>`, 'i').exec(block);
      return m ? m[1].replace(/^\s*<!\[CDATA\[|\]\]>\s*$/g, '').trim() : '';
    };
    const link = decodeHtmlEntities(tag('link'));
    const posted = Date.parse(tag('pubDate'));
    if (!/^https?:\/\//i.test(link) || !Number.isFinite(posted) || now - posted > 30 * 864e5) continue;
    const p = parseDriveTitle(tag('title'));
    if (!p) continue;
    out.push(
      normalizeJobPayload({
        sourceId: source.id || 'india-offcampus',
        sourceType: 'offcampus',
        externalId: link,
        title: p.role,
        company: p.company,
        location: p.cities.length ? `${p.cities.slice(0, 4).join(', ')}, India` : 'India',
        employmentType: p.isIntern ? 'Internship' : 'Full-Time',
        explicitSeniority: p.isIntern ? 'intern' : 'junior',
        descriptionText: `${p.title}\n\nAnnounced on ${host}.${p.batch ? ` For the ${p.batch} batch.` : ''} Eligibility and the official apply link are in the post; apply only on the company's own site and never pay a fee.`,
        applyUrl: link,
        postedAt: posted,
      })
    );
  }
  return out;
}

export async function scrapeOffcampus(source, options = {}) {
  const feeds = options.feeds || source?.config?.feeds || OFFCAMPUS_FEEDS;
  const out = [];
  let lastErr = null;
  let ok = 0;
  for (const url of feeds) {
    try {
      const xml = await fetchText(url, { timeoutMs: 20000, retries: 1, db: source?.db || null, fetchImpl: options.fetchImpl || globalThis.fetch });
      out.push(...parseOffcampusFeed(xml, url, source));
      ok++;
    } catch (err) {
      lastErr = err;
    }
  }
  if (!ok && lastErr) throw lastErr;
  // Several blogs announce the same drive; the first (freshest feed) wins via the usual dedupe
  return out;
}

// ---------------------------------------------------------------- Programs, fellowships and competitions

export const PROGRAMS_URL = 'https://raw.githubusercontent.com/iitian-vibes/India-Tech-Internships/main/data/desk.json';
export const PROGRAMS_CREDIT = {
  text: 'India Tech Internships by AIVOLVIX PRIVATE LIMITED, CC BY 4.0',
  url: 'https://github.com/iitian-vibes/India-Tech-Internships',
  license: 'https://creativecommons.org/licenses/by/4.0/',
};

export function mapProgram(it = {}) {
  const url = String(it.url || '');
  if (!it.role || !/^https?:\/\//i.test(url)) return null;
  if (/school students[^;.]*\bonly\b|^school students\b/i.test(it.who || '') && !/\b(?:college|undergrad|university)[^;.]*\b(?:can|may|welcome|eligible)/i.test(it.who || '')) return null;
  const deadline = /^\d{4}-\d{2}-\d{2}$/.test(String(it.deadline || '')) ? it.deadline : null;
  return {
    id: String(it.hash || url).slice(0, 80),
    kind: String(it.kind || 'Program').slice(0, 40),
    name: String(it.role).slice(0, 200),
    org: String(it.company || '').slice(0, 160),
    place: String(it.where || '').slice(0, 120),
    who: String(it.who || '').slice(0, 400),
    field: String(it.field || '').slice(0, 40),
    deadline,
    url,
  };
}

/** Refreshes the local copy at most once a day. A failed refresh keeps showing the previous copy. */
export async function getPrograms(db, { fetchImpl = globalThis.fetch, now = Date.now(), force = false } = {}) {
  db.exec('CREATE TABLE IF NOT EXISTS programs (id TEXT PRIMARY KEY, data TEXT NOT NULL, deadline TEXT, hidden INTEGER NOT NULL DEFAULT 0, seen_at TEXT NOT NULL)');
  const last = Date.parse(db.prepare("SELECT value FROM settings WHERE key = 'programs_fetched_at'").get()?.value || '');
  let error = '';
  if (force || !Number.isFinite(last) || now - last > 864e5) {
    try {
      const data = await fetchJson(PROGRAMS_URL, { timeoutMs: 15000, retries: 1, fetchImpl });
      const list = (Array.isArray(data) ? data : data?.items || []).map(mapProgram).filter(Boolean);
      if (list.length) {
        const stamp = new Date(now).toISOString();
        const put = db.prepare('INSERT INTO programs (id, data, deadline, seen_at) VALUES (?, ?, ?, ?) ON CONFLICT(id) DO UPDATE SET data = excluded.data, deadline = excluded.deadline, seen_at = excluded.seen_at');
        db.exec('BEGIN IMMEDIATE');
        try {
          for (const p of list) put.run(p.id, JSON.stringify(p), p.deadline, stamp);
          db.prepare('DELETE FROM programs WHERE seen_at < ? AND hidden = 0').run(stamp);
          db.prepare("INSERT INTO settings (key, value) VALUES ('programs_fetched_at', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(stamp);
          db.exec('COMMIT');
        } catch (err) {
          db.exec('ROLLBACK');
          throw err;
        }
      }
    } catch (err) {
      error = err.message;
    }
  }
  const today = new Date(now).toISOString().slice(0, 10);
  const rows = db.prepare('SELECT data FROM programs WHERE hidden = 0 AND (deadline IS NULL OR deadline >= ?) ORDER BY deadline IS NULL, deadline ASC').all(today);
  return { programs: rows.map((r) => JSON.parse(r.data)), credit: PROGRAMS_CREDIT, error };
}

export function hideProgram(db, id) {
  return Number(db.prepare('UPDATE programs SET hidden = 1 WHERE id = ?').run(id).changes) > 0;
}
