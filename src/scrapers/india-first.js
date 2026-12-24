// Shared helpers for the big multinational career sites (Workday, Oracle HCM, SmartRecruiters, Eightfold).
// These list tens of thousands of openings worldwide. Asking only for the India ones, and only opening the
// job pages worth reading, is what makes covering a hundred of them cheap.

import { classifyRoleCategory } from '../nlp.js';
import { canonicalizeApplyUrl, fetchJson, normalizeJobPayload } from './normalize.js';
import { parseWorkdayListings, parseOracleHcm } from './ats.js';

export const INDIA_PLACE_RX =
  /\b(india|bangalore|bengaluru|hyderabad|secunderabad|pune|mumbai|chennai|gurgaon|gurugram|noida|kolkata|new delhi|delhi|ahmedabad|gandhinagar|kochi|coimbatore|trivandrum|thiruvananthapuram|jaipur|indore|mysore|mysuru|nagpur|vadodara|karnataka|telangana|maharashtra|tamil nadu)\b/i;

const SENIOR_TITLE_RX =
  /\b(senior|sr\.?|staff|principal|distinguished|fellow|architect|director|head|vp|vice\s+president|manager|mgr|lead|chief|partner|executive|ii|iii|iv|v|[2-5])\b/i;
const EARLY_TITLE_RX =
  /\b(interns?|internships?|co-?op|trainee|graduate|grad|new\s+grad|campus|university|fresher|apprentice(?:ship)?|entry|early\s+career|junior|jr\.?|associate|engineer\s*[-,]?\s*(?:1|i)|sde\s*-?\s*(?:1|i)|analyst\s*(?:1|i)|202[678])\b/i;

/** 0 = clearly early-career tech, 1 = tech with no level in the title, 9 = not worth opening the job page. */
export function detailPriority(title = '') {
  const t = String(title).replace(/_/g, ' ');
  if (classifyRoleCategory(t) === 'non_tech') return 9;
  if (EARLY_TITLE_RX.test(t) && !/\b(senior|sr\.?|staff|principal|director|vice\s+president|manager|lead)\b/i.test(t)) return 0;
  if (SENIOR_TITLE_RX.test(t)) return 9;
  return 1;
}

/**
 * The description already stored for a posting, so its page isn't fetched again every run.
 * Postings rarely change after publication; a two-week-old copy is refreshed.
 */
export function storedPosting(db, applyUrl) {
  if (!db || !applyUrl) return null;
  const url = canonicalizeApplyUrl(applyUrl);
  if (!url) return null;
  const row = db
    .prepare("SELECT description_html, posted_at, location, employment_type FROM jobs WHERE canonical_url = ? AND LENGTH(description_html) > 200 LIMIT 1")
    .get(url);
  return row || null;
}

/**
 * Splits postings into the ones whose text we already have and the ones worth fetching now, best first.
 * `limit` caps the new page loads per run; whatever is left over is picked up on the next one.
 */
export function planDetailFetches(items, { db, getUrl, getTitle, limit = 20 }) {
  const stored = new Map();
  const wanted = [];
  for (const item of items) {
    const prio = detailPriority(getTitle(item));
    if (prio === 9) continue;
    const have = storedPosting(db, getUrl(item));
    if (have) stored.set(item, have);
    else wanted.push({ item, prio });
  }
  wanted.sort((a, b) => a.prio - b.prio);
  return { stored, toFetch: wanted.slice(0, limit).map((w) => w.item) };
}

/** Runs `fn` over items with a small concurrency cap; failures become null. */
export async function mapLimit(items, limit, fn) {
  const out = new Array(items.length).fill(null);
  let i = 0;
  const worker = async () => {
    while (i < items.length) {
      const idx = i++;
      out[idx] = await fn(items[idx], idx).catch(() => null);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return out;
}

const HOME_TERMS = ['intern', 'graduate', 'trainee', 'associate software engineer', 'software engineer', 'developer'];

/** Only what an intern/fresher could apply to: no senior titles, no non-tech functions. */
export function keepForFresher(items, getTitle) {
  return items.filter((it) => detailPriority(getTitle(it)) !== 9);
}

function sourceOpts(source, fallbackMs = 30000) {
  return { timeoutMs: source?.timeoutMs || fallbackMs, db: source?.db || null, ...(source?.fetchOptions || {}) };
}

/** Marks a result as "everything this board lists for India", so postings missing from it can be closed at once. */
function asSnapshot(jobs, complete) {
  if (complete) jobs.fullSnapshot = true;
  return jobs;
}

// ---------------------------------------------------------------- Workday

/** Finds the filter that means "India": the country facet when there is one, else every Indian city/office value. */
export function findWorkdayIndiaFacet(facets = []) {
  let country = null;
  const places = new Map();
  let total = 0;
  const walk = (facet, param) => {
    const p = facet.facetParameter || param;
    for (const v of facet.values || []) {
      if (Array.isArray(v.values)) {
        walk(v, p);
        continue;
      }
      const label = String(v.descriptor || '').trim();
      if (!v.id || !p) continue;
      if (/^india$/i.test(label)) {
        if (!country || (v.count || 0) > country.count) country = { param: p, ids: [v.id], count: v.count || 0 };
      } else if (/location|country|site|city/i.test(p) && INDIA_PLACE_RX.test(label) && !/indiana/i.test(label)) {
        if (!places.has(p)) places.set(p, { param: p, ids: [], count: 0 });
        const entry = places.get(p);
        entry.ids.push(v.id);
        entry.count += v.count || 0;
        total++;
      }
    }
  };
  for (const f of facets) walk(f, f.facetParameter);
  const best = country || Array.from(places.values()).sort((a, b) => b.count - a.count)[0] || null;
  return best ? { appliedFacets: { [best.param]: best.ids.slice(0, 40) }, count: best.count, matched: country ? 1 : total } : null;
}

export async function scrapeWorkday(source) {
  const { tenant, wdNum, site } = source.config;
  const opts = sourceOpts(source, 35000);
  const base = `https://${encodeURIComponent(tenant)}.wd${wdNum}.myworkdayjobs.com/wday/cxs/${encodeURIComponent(tenant)}/${encodeURIComponent(site)}`;
  const search = (appliedFacets, offset = 0, searchText = '') =>
    fetchJson(`${base}/jobs`, { ...opts, method: 'POST', body: { appliedFacets, limit: 20, offset, searchText } });

  const first = await search({});
  const india = findWorkdayIndiaFacet(first?.facets || []);
  if (!india) return asSnapshot([], false);

  const byPath = new Map();
  const add = (data) => {
    for (const p of data?.jobPostings || []) if (p?.externalPath && p.title && !byPath.has(p.externalPath)) byPath.set(p.externalPath, p);
  };
  const page1 = await search(india.appliedFacets);
  add(page1);
  const total = Number(page1?.total) || 0;
  let complete = true;
  const pages = (count, cap) => Array.from({ length: Math.max(0, Math.min(Math.ceil(count / 20), cap) - 1) }, (_, i) => (i + 1) * 20);
  if (total <= 240) {
    const rest = await mapLimit(pages(total, 12), 3, (offset) => search(india.appliedFacets, offset));
    rest.forEach((d) => (d ? add(d) : (complete = false)));
  } else {
    // Too big to list in full: the newest 100, plus the searches that surface early-career roles
    complete = false;
    (await mapLimit(pages(total, 5), 3, (offset) => search(india.appliedFacets, offset))).forEach(add);
    (await mapLimit(HOME_TERMS, 3, async (term) => {
      const d = await search(india.appliedFacets, 0, term);
      add(d);
      if (Number(d?.total) > 20) add(await search(india.appliedFacets, 20, term));
    }));
  }

  const hostBase = `https://${tenant}.wd${wdNum}.myworkdayjobs.com/${encodeURIComponent(site)}`;
  const items = keepForFresher(Array.from(byPath.values()), (p) => p.title).map((p) => ({
    ...p,
    // "3 Locations" says nothing; the India filter already told us where it is
    locationsText: INDIA_PLACE_RX.test(p.locationsText || '') ? p.locationsText : `India${p.locationsText ? ` (${p.locationsText})` : ''}`,
  }));
  const { stored, toFetch } = planDetailFetches(items, {
    db: source.db,
    getUrl: (p) => `${hostBase}${p.externalPath}`,
    getTitle: (p) => p.title,
    limit: source.config.detailLimit || 25,
  });
  const details = new Map();
  for (const [p, row] of stored) details.set(p.externalPath, { jobDescription: row.description_html, location: row.location, startDate: row.posted_at, timeType: row.employment_type });
  const fetched = await mapLimit(toFetch, 4, (p) => fetchJson(`${base}${p.externalPath}`, { ...opts, timeoutMs: 15000, retries: 1 }));
  toFetch.forEach((p, i) => {
    const info = fetched[i]?.jobPostingInfo;
    if (!info) return;
    const all = [info.location, ...(info.additionalLocations || [])].filter(Boolean);
    const here = all.filter((l) => INDIA_PLACE_RX.test(l));
    details.set(p.externalPath, { ...info, location: here.length ? here.slice(0, 3).join(' • ') : p.locationsText });
  });
  return asSnapshot(parseWorkdayListings({ jobPostings: items }, details, source), complete);
}

// ---------------------------------------------------------------- Oracle Recruiting Cloud

export async function scrapeOracleHcm(source) {
  const { host, site } = source.config;
  const opts = sourceOpts(source, 30000);
  const base = `https://${host}/hcmRestApi/resources/latest`;
  const find = (extra) =>
    fetchJson(
      `${base}/recruitingCEJobRequisitions?onlyData=true&expand=requisitionList.secondaryLocations&finder=findReqs;siteNumber=${encodeURIComponent(site)},${extra}`,
      opts
    );
  const listOf = (data) => (data?.items || []).flatMap((g) => g?.requisitionList || []);

  const facets = await find('facetsList=LOCATIONS,limit=1');
  const locs = facets?.items?.[0]?.locationsFacet || [];
  const india = locs.find((l) => /^india$/i.test(String(l.Name || '').trim()));
  const byId = new Map();
  const add = (list) => list.forEach((r) => r?.Id && !byId.has(r.Id) && byId.set(r.Id, r));
  let complete = false;
  if (india) {
    const total = Number(india.TotalCount) || 0;
    add(listOf(await find(`facetsList=LOCATIONS,limit=200,locationId=${india.Id},sortBy=POSTING_DATES_DESC`)));
    const offsets = [];
    for (let o = 200; o < Math.min(total, 1000); o += 200) offsets.push(o);
    const more = await mapLimit(offsets, 2, (o) =>
      find(`facetsList=LOCATIONS,limit=200,offset=${o},locationId=${india.Id},sortBy=POSTING_DATES_DESC`)
    );
    more.forEach((d) => d && add(listOf(d)));
    complete = more.every(Boolean) && total <= 1000 && byId.size >= total * 0.95;
  } else {
    // The country isn't among the facet's top values: search by keyword and keep the Indian offices
    const res = await mapLimit(['India', 'Bengaluru', 'Bangalore', 'Hyderabad', 'intern', 'graduate'], 2, (kw) =>
      find(`keyword=${encodeURIComponent(kw)},limit=100,sortBy=POSTING_DATES_DESC`)
    );
    if (res.every((r) => !r)) throw new Error(`Oracle careers search failed at ${host}`);
    res.forEach((d) => d && add(listOf(d)));
  }

  const inIndia = (r) => r.PrimaryLocationCountry === 'IN' || INDIA_PLACE_RX.test([r.PrimaryLocation, ...(r.secondaryLocations || []).map((l) => l.Name)].join(' | '));
  const items = keepForFresher(Array.from(byId.values()).filter((r) => india || inIndia(r)), (r) => r.Title);
  const { stored, toFetch } = planDetailFetches(items, {
    db: source.db,
    getUrl: (r) => `https://${host}/hcmUI/CandidateExperience/en/sites/${encodeURIComponent(site)}/job/${encodeURIComponent(r.Id)}`,
    getTitle: (r) => r.Title,
    limit: source.config.detailLimit || 25,
  });
  const detail = await mapLimit(toFetch, 4, (r) =>
    fetchJson(
      `${base}/recruitingCEJobRequisitionDetails?expand=all&onlyData=true&finder=ById;Id=%22${encodeURIComponent(r.Id)}%22,siteNumber=${encodeURIComponent(site)}`,
      { ...opts, timeoutMs: 15000, retries: 1 }
    )
  );
  const extra = new Map(toFetch.map((r, i) => [r, detail[i]?.items?.[0]]).filter(([, d]) => d));
  const rows = items.map((r) => {
    if (stored.has(r)) return { ...r, fullHtml: stored.get(r).description_html };
    const d = extra.get(r);
    if (!d) return r;
    return {
      ...r,
      fullHtml: [d.ExternalDescriptionStr, d.ExternalResponsibilitiesStr, d.ExternalQualificationsStr].filter(Boolean).join('\n'),
      WorkplaceType: d.WorkplaceType || r.WorkplaceType,
    };
  });
  return asSnapshot(parseOracleHcm({ items: [{ requisitionList: rows }] }, source), complete);
}

// ---------------------------------------------------------------- SmartRecruiters

export async function scrapeSmartRecruiters(source) {
  const { slug, companyName } = source.config;
  const opts = sourceOpts(source, 20000);
  const api = `https://api.smartrecruiters.com/v1/companies/${encodeURIComponent(slug)}/postings`;
  const page = (offset) => fetchJson(`${api}?country=in&limit=100&offset=${offset}`, opts);
  const first = await page(0);
  const all = [...(first?.content || [])];
  const total = Number(first?.totalFound) || all.length;
  const offsets = [];
  for (let o = 100; o < Math.min(total, 500); o += 100) offsets.push(o);
  const more = await mapLimit(offsets, 2, page);
  more.forEach((d) => d && all.push(...(d.content || [])));

  const items = keepForFresher(all, (i) => i.name);
  const urlOf = (i) => `https://jobs.smartrecruiters.com/${slug}/${i.id}`;
  const { stored, toFetch } = planDetailFetches(items, { db: source.db, getUrl: urlOf, getTitle: (i) => i.name, limit: source.config.detailLimit || 25 });
  const details = await mapLimit(toFetch, 4, (i) => fetchJson(`${api}/${i.id}`, { ...opts, timeoutMs: 12000, retries: 1 }));
  const html = new Map();
  for (const [i, row] of stored) html.set(i, row.description_html);
  toFetch.forEach((i, n) => {
    const s = details[n]?.jobAd?.sections;
    // Role first: the "about the company" boilerplate goes last
    if (s) html.set(i, [s.jobDescription?.text, s.qualifications?.text, s.additionalInformation?.text, s.companyDescription?.text].filter(Boolean).join('\n'));
  });
  const jobs = items.map((item) => {
    const l = item.location || {};
    const place = [l.city, l.region, 'India'].filter(Boolean).join(', ');
    return normalizeJobPayload({
      sourceId: source.id,
      sourceType: 'smartrecruiters',
      externalId: item.id,
      title: item.name,
      company: companyName || item.company?.name || source.name,
      department: item.department?.label || '',
      location: l.remote ? `${place} (Remote)` : place,
      explicitRemote: Boolean(l.remote),
      explicitMode: l.hybrid ? 'hybrid' : null,
      employmentType: item.typeOfEmployment?.label || 'Full-Time',
      descriptionHtml: html.get(item) || '',
      applyUrl: urlOf(item),
      companyUrl: `https://jobs.smartrecruiters.com/${slug}`,
      postedAt: item.releasedDate || null,
    });
  });
  return asSnapshot(jobs, more.every(Boolean) && total <= 500);
}

// ---------------------------------------------------------------- Eightfold (public careers API)

export function mapEightfoldPosition(p, source, descriptionHtml = '') {
  const { host, companyName } = source.config;
  const locs = [...new Set((p.locations || []).map((l) => String(l)))];
  const here = locs.filter((l) => INDIA_PLACE_RX.test(l));
  return normalizeJobPayload({
    sourceId: source.id,
    sourceType: 'eightfold',
    externalId: p.displayJobId || p.id,
    title: p.name,
    company: companyName || source.name,
    department: p.department || '',
    location: (here.length ? here.slice(0, 3) : ['India']).join(' • '),
    explicitMode: { onsite: 'onsite', hybrid: 'hybrid', remote_local: 'remote', remote_global: 'remote' }[p.workLocationOption] || null,
    descriptionHtml,
    applyUrl: `https://${host}/careers/job/${p.id}`,
    companyUrl: `https://${host}/careers`,
    postedAt: p.postedTs || p.creationTs || null,
  });
}

export async function scrapeEightfold(source) {
  const { host, domain } = source.config;
  // These sites rate-limit bursts, so go one request at a time with a pause between
  const opts = { ...sourceOpts(source, 25000), minGapMs: 1200, retries: 2, baseDelayMs: 3000 };
  const search = (query, start) =>
    fetchJson(
      `https://${host}/api/pcsx/search?domain=${encodeURIComponent(domain)}&query=${encodeURIComponent(query)}&location=India&start=${start}&sort_by=timestamp`,
      opts
    );
  const byId = new Map();
  const add = (d) => (d?.data?.positions || []).forEach((p) => p?.id && p.name && byId.set(p.id, p));
  const first = await search('', 0);
  add(first);
  const total = Number(first?.data?.count) || 0;
  let complete = total <= 80;
  try {
    for (let s = 10; s < Math.min(total, 80); s += 10) add(await search('', s));
    if (total > 80) for (const term of ['intern', 'graduate', 'software engineer']) for (const s of [0, 10]) add(await search(term, s));
  } catch {
    complete = false; // rate-limited part-way: keep what we have, the rest comes on the next run
  }
  const items = keepForFresher(Array.from(byId.values()), (p) => p.name);
  const { stored, toFetch } = planDetailFetches(items, {
    db: source.db,
    getUrl: (p) => `https://${host}/careers/job/${p.id}`,
    getTitle: (p) => p.name,
    limit: source.config.detailLimit || 12,
  });
  const html = new Map();
  for (const [p, row] of stored) html.set(p, row.description_html);
  for (const p of toFetch) {
    try {
      const d = await fetchJson(`https://${host}/api/pcsx/position_details?position_id=${p.id}&domain=${encodeURIComponent(domain)}`, { ...opts, retries: 0 });
      if (d?.data?.jobDescription) html.set(p, d.data.jobDescription);
    } catch {
      break;
    }
  }
  return asSnapshot(items.map((p) => mapEightfoldPosition(p, source, html.get(p) || '')), complete);
}
