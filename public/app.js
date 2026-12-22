// Jobby Frontend Application — Monochrome Architectural Edition

const DEFAULT_EXCLUDED_SOURCES = ['internshala', 'internshala_email'];

const state = {
  tab: 'feed',
  filters: {
    q: '',
    minScore: 0,
    workMode: '',
    seniority: 'intern,junior',
    roleCategory: 'tech',
    specialization: '',
    batch: '',
    locationPriority: '',
    city: '',
    sourceMode: 'exclude',
    includedSources: [],
    excludedSources: [...DEFAULT_EXCLUDED_SOURCES],
    minSalary: 0,
    maxAgeDays: 0,
    hasSalaryOnly: false,
    directOnly: false,
    hasContacts: false,
    visaOnly: false,
    savedOnly: false,
    hideDismissed: true,
    skills: [],
    sortBy: 'match',
    limit: 30,
    offset: 0,
  },
  jobs: [],
  total: 0,
  startups: {
    locationPriority: '',
    sourceType: '',
    q: '',
    hasContacts: false,
    untriagedOnly: true,
    jobs: [],
    total: 0,
  },
  fresh: {
    hours: 24,
    locationPriority: '',
    sourceType: '',
    untriagedOnly: true,
    includeInternshala: false,
    jobs: [],
    total: 0,
  },
  internshala: {
    seniority: 'intern,junior',
    locationPriority: '',
    q: '',
    sortBy: 'match',
    hasSalaryOnly: false,
    untriagedOnly: true,
    limit: 30,
    offset: 0,
    jobs: [],
    total: 0,
  },
  stats: {},
  facets: {},
  topSkills: [],
  sources: [],
  profile: null,
  activeJobId: null,
  activeJobData: null,
  focusedIndex: 0,
  seenIds: new Set(
    (() => {
      try {
        return JSON.parse(localStorage.getItem('jobby_seen_ids') || '[]');
      } catch {
        return [];
      }
    })()
  ),
  lastUndo: null,
};

const $ = (sel) => document.querySelector(sel);
const $$ = (sel) => Array.from(document.querySelectorAll(sel));

function esc(str = '') {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function toast(msg, type = 'info', undoFn = null) {
  const box = $('#toast-container');
  const el = document.createElement('div');
  el.className = `toast ${type}`;
  const span = document.createElement('span');
  span.textContent = msg;
  el.appendChild(span);

  if (typeof undoFn === 'function') {
    state.lastUndo = undoFn;
    const btn = document.createElement('button');
    btn.className = 'toast-undo-btn';
    btn.type = 'button';
    btn.textContent = 'Undo (Z)';
    btn.addEventListener('click', async () => {
      el.remove();
      const fn = state.lastUndo;
      state.lastUndo = null;
      if (fn) await fn();
    });
    el.appendChild(btn);
  }

  box.appendChild(el);
  setTimeout(() => el.remove(), undoFn ? 5200 : 3400);
}

function markJobSeen(id) {
  if (!id || state.seenIds.has(id)) return;
  state.seenIds.add(id);
  try {
    const arr = Array.from(state.seenIds).slice(-800);
    localStorage.setItem('jobby_seen_ids', JSON.stringify(arr));
  } catch {
    // Ignore quota errors
  }
  const row = document.querySelector(`.job-row[data-job-id="${CSS.escape(id)}"]`);
  if (row) row.classList.add('seen');
}

async function api(url, opts = {}) {
  const res = await fetch(url, {
    ...opts,
    headers: { 'Content-Type': 'application/json', ...(opts.headers || {}) },
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
  return data;
}

function fmtMonthlyAmount(val, currency) {
  if (currency === 'INR') {
    if (val >= 100000) return `₹${(val / 100000).toFixed(val % 100000 === 0 ? 0 : 1)}L`;
    return `₹${Math.round(val / 1000)}k`;
  }
  const sym = currency === 'GBP' ? '£' : currency === 'EUR' ? '€' : '$';
  if (val >= 1000) return `${sym}${(val / 1000).toFixed(1).replace(/\.0$/, '')}k`;
  return `${sym}${Math.round(val)}`;
}

function fmtLpaAmount(val) {
  const lpa = val / 100000;
  return lpa % 1 === 0 ? String(Math.round(lpa)) : lpa.toFixed(1).replace(/\.0$/, '');
}

function fmtAnnualFx(val, currency) {
  const sym = currency === 'GBP' ? '£' : currency === 'EUR' ? '€' : '$';
  if (val >= 1000) return `${sym}${Math.round(val / 1000)}k`;
  return `${sym}${Math.round(val)}`;
}

function fmtStipendPill(job) {
  if (!job.salary_min && !job.salary_max) return '';
  const cur = (job.salary_currency || 'USD').toUpperCase();
  const minVal = job.salary_min || job.salary_max;
  const maxVal = job.salary_max || job.salary_min;
  const basis = job.match_breakdown?.salaryBasis || 'Listed in job post';

  if (cur === 'INR') {
    const looksMonthlyStipend =
      job.seniority === 'intern' ||
      /\/\s*mo|per\s+month|monthly|stipend/i.test(job.salary_raw || '') ||
      maxVal < 250000;
    if (looksMonthlyStipend) {
      const minMo = Math.round(minVal / 12);
      const maxMo = Math.round(maxVal / 12);
      const moRange =
        minMo !== maxMo
          ? `${fmtMonthlyAmount(minMo, cur)}–${fmtMonthlyAmount(maxMo, cur)}/mo`
          : `${fmtMonthlyAmount(maxMo, cur)}/mo`;
      return `<span class="stipend-line accent-pill mono" title="${esc(basis)}"><span class="dot positive"></span>${esc(moRange)}</span>`;
    }
    const lpaRange =
      minVal !== maxVal
        ? `₹${fmtLpaAmount(minVal)}–${fmtLpaAmount(maxVal)} LPA`
        : `₹${fmtLpaAmount(maxVal)} LPA`;
    const estMo = fmtMonthlyAmount(Math.round(((minVal + maxVal) / 2 / 12) * 0.85), 'INR');
    return `<span class="stipend-line accent-pill mono" title="${esc(`${basis} · approx ${estMo}/mo take-home`)}"><span class="dot positive"></span>${esc(lpaRange)}</span>`;
  }

  if (job.seniority === 'intern') {
    const minMo = Math.round(minVal / 12);
    const maxMo = Math.round(maxVal / 12);
    const moRange =
      minMo !== maxMo
        ? `${fmtMonthlyAmount(minMo, cur)}–${fmtMonthlyAmount(maxMo, cur)}/mo`
        : `${fmtMonthlyAmount(maxMo, cur)}/mo`;
    return `<span class="stipend-line accent-pill mono" title="${esc(basis)}"><span class="dot positive"></span>${esc(moRange)}</span>`;
  }

  const yrRange =
    minVal !== maxVal
      ? `${fmtAnnualFx(minVal, cur)}–${fmtAnnualFx(maxVal, cur)}/yr`
      : `${fmtAnnualFx(maxVal, cur)}/yr`;
  return `<span class="stipend-line accent-pill mono" title="${esc(basis)}"><span class="dot positive"></span>${esc(yrRange)}</span>`;
}

function getJobAgeDays(job) {
  const ts = Date.parse(job.posted_at || job.first_seen_at || '');
  if (!Number.isFinite(ts)) return 0;
  return Math.max(0, Math.floor((Date.now() - ts) / 864e5));
}

/** Application deadline, shown only when it's close enough to act on. */
function deadlinePill(job) {
  const ms = Date.parse(job.deadline_at || '') - Date.now();
  if (!Number.isFinite(ms) || ms > 14 * 864e5) return '';
  if (ms <= 0) return '<span class="tag-pill stale-pill">Closed</span>';
  const days = Math.floor(ms / 864e5);
  const label = days === 0 ? 'Closes today' : days === 1 ? 'Closes tomorrow' : `Closes in ${days}d`;
  const when = new Date(job.deadline_at).toLocaleString('en-IN', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' });
  return `<span class="tag-pill ${days <= 2 ? 'stale-pill' : ''}" title="Apply by ${esc(when)}">${label}</span>`;
}

function fitTierMeta(score) {
  const s = Number(score || 0);
  if (s >= 80) return { key: 'strong', label: 'Strong Fit', cls: 'fit-strong' };
  if (s >= 65) return { key: 'good', label: 'Good Fit', cls: 'fit-good' };
  if (s >= 50) return { key: 'stretch', label: 'Stretch', cls: '' };
  return { key: 'low', label: 'Low Fit', cls: '' };
}

async function copyText(text, label = 'Copied to clipboard') {
  try {
    await navigator.clipboard.writeText(text);
    toast(label);
  } catch {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    document.execCommand('copy');
    ta.remove();
    toast(label);
  }
}

function companyInitials(company = '') {
  const words = String(company || '')
    .replace(/[^a-zA-Z0-9\s]/g, ' ')
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  if (words.length === 0) return 'CO';
  if (words.length === 1) return words[0].slice(0, 2).toUpperCase();
  return `${words[0][0]}${words[1][0]}`.toUpperCase();
}

function timeAgo(isoStr) {
  if (!isoStr) return 'recent';
  const ms = Date.now() - new Date(isoStr).getTime();
  if (!Number.isFinite(ms) || ms < 0) return 'now';
  const mins = Math.floor(ms / 60000);
  if (mins < 60) return `${Math.max(1, mins)}m`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return `${hrs}h`;
  const days = Math.floor(hrs / 24);
  if (days < 30) return `${days}d`;
  return `${Math.floor(days / 30)}mo`;
}

function detectJobPriorityTier(job) {
  const bdTier = job.match_breakdown?.locationTier;
  if (bdTier) return bdTier;
  const loc = String(job.location || '');
  if (/\b(bangalore|bengaluru|blr|karnataka)\b/i.test(loc)) return 'bangalore';
  if (job.work_mode === 'remote' || /\b(remote|worldwide|anywhere)\b/i.test(loc)) return 'remote';
  if (/\b(india|hyderabad|pune|mumbai|gurgaon|gurugram|noida|chennai|delhi|kolkata|ahmedabad|kochi)\b/i.test(loc)) return 'india';
  return 'abroad';
}

function renderPriorityPill(tier) {
  if (tier === 'bangalore') return '<span class="tag-pill strong"><span class="dot accent"></span>Bengaluru</span>';
  if (tier === 'remote') return '<span class="tag-pill strong"><span class="dot accent"></span>Remote</span>';
  if (tier === 'india') return '<span class="tag-pill"><span class="dot muted"></span>India</span>';
  if (tier === 'remote_restricted') return '<span class="tag-pill" title="Remote, but restricted to another country">Remote (abroad)</span>';
  if (tier === 'unknown') return '';
  return '<span class="tag-pill">Abroad</span>';
}

function renderRolePill(seniority) {
  if (seniority === 'intern') return '<span class="tag-pill strong">Intern</span>';
  if (seniority === 'junior') return '<span class="tag-pill">Fresher</span>';
  if (seniority && seniority !== 'unknown') return `<span class="tag-pill">${esc(seniority.replace(/\b\w/g, (c) => c.toUpperCase()))}</span>`;
  return '';
}

function switchTab(tabName) {
  state.tab = tabName;
  document.body.dataset.tab = tabName;
  $$('.nav-tab').forEach((btn) => btn.classList.toggle('active', btn.dataset.tab === tabName));
  $$('.tab-panel').forEach((p) => p.classList.toggle('active', p.id === `panel-${tabName}`));

  if (!['feed', 'fresh', 'startups', 'internshala'].includes(tabName) && state.activeJobId) {
    closeDrawer();
  }

  if (tabName === 'feed') loadJobs();
  if (tabName === 'fresh') loadFreshJobs();
  if (tabName === 'startups') loadStartupJobs();
  if (tabName === 'internshala') loadInternshalaJobs();
  if (tabName === 'crm') loadCrmBoard();
  if (tabName === 'scraper') loadScraperConsole();
  if (tabName === 'profile') loadProfile();
}

let jobsAbortCtrl = null;
let jobsReqSeq = 0;
let prefetchTimer = null;
let prefetchAbortCtrl = null;
const pageCache = new Map();
const PAGE_CACHE_TTL_MS = 30 * 1000;

function invalidatePageCache() {
  pageCache.clear();
  clearTimeout(prefetchTimer);
  prefetchTimer = null;
  if (prefetchAbortCtrl) {
    prefetchAbortCtrl.abort();
    prefetchAbortCtrl = null;
  }
}

function buildJobsQueryParams(offsetOverride = state.filters.offset, includeStats = true) {
  const f = state.filters;
  return new URLSearchParams({
    q: f.q,
    minScore: String(f.minScore),
    workMode: f.workMode,
    seniority: f.seniority,
    roleCategory: f.roleCategory,
    specialization: f.specialization || '',
    batch: f.batch || '',
    locationPriority: f.locationPriority,
    city: f.city || '',
    sourceType: f.sourceMode === 'include' ? (f.includedSources.length ? f.includedSources.join(',') : '__none__') : '',
    excludeSourceType: f.sourceMode === 'exclude' ? f.excludedSources.join(',') : '',
    minSalary: String(f.minSalary),
    maxAgeDays: String(f.maxAgeDays),
    hasSalaryOnly: String(f.hasSalaryOnly),
    directOnly: String(f.directOnly),
    hasContacts: String(f.hasContacts),
    visaOnly: String(f.visaOnly),
    status: f.savedOnly ? 'saved' : '',
    hideDismissed: String(f.hideDismissed),
    skills: f.skills.join(','),
    sortBy: f.sortBy,
    limit: String(f.limit),
    offset: String(offsetOverride),
    includeStats: includeStats ? '1' : '0',
  });
}

function getFilterCacheKey() {
  const qs = buildJobsQueryParams(0, false);
  qs.delete('offset');
  qs.delete('includeStats');
  return qs.toString();
}

function cachePage(key, data) {
  if (pageCache.size >= 24) {
    const oldestKey = pageCache.keys().next().value;
    if (oldestKey !== undefined) pageCache.delete(oldestKey);
  }
  pageCache.set(key, {
    jobs: data.jobs || [],
    total: data.total || 0,
    ts: Date.now(),
  });
}

function scrollToFeedTop() {
  const anchor = $('.feed-bar') || $('#jobs-list');
  if (!anchor) return;
  const top = Math.max(0, window.scrollY + anchor.getBoundingClientRect().top - 72);
  window.scrollTo({ top, behavior: 'instant' });
}

function scheduleNextPagePrefetch() {
  clearTimeout(prefetchTimer);
  if (prefetchAbortCtrl) {
    prefetchAbortCtrl.abort();
    prefetchAbortCtrl = null;
  }
  const f = state.filters;
  const nextOffset = f.offset + f.limit;
  if (nextOffset >= state.total) return;
  const key = `${getFilterCacheKey()}::${nextOffset}`;
  const cached = pageCache.get(key);
  if (cached && Date.now() - cached.ts < PAGE_CACHE_TTL_MS) return;

  prefetchTimer = setTimeout(async () => {
    const curFilterKey = getFilterCacheKey();
    const targetOffset = state.filters.offset + state.filters.limit;
    if (targetOffset !== nextOffset || `${curFilterKey}::${nextOffset}` !== key) return;
    prefetchAbortCtrl = new AbortController();
    try {
      const qs = buildJobsQueryParams(nextOffset, false);
      const data = await api(`/api/jobs?${qs.toString()}`, { signal: prefetchAbortCtrl.signal });
      if (getFilterCacheKey() === curFilterKey) {
        cachePage(key, data);
      }
    } catch {
    } finally {
      prefetchAbortCtrl = null;
    }
  }, 80);
}

async function loadJobs({ paginate = false, scrollToTop = false } = {}) {
  const f = state.filters;
  syncQuickIntentAndAdvBadge();
  renderActiveFilterChips();

  clearTimeout(prefetchTimer);
  prefetchTimer = null;
  if (prefetchAbortCtrl) {
    prefetchAbortCtrl.abort();
    prefetchAbortCtrl = null;
  }

  if (!paginate) {
    pageCache.clear();
  }

  const filterKey = getFilterCacheKey();
  const cacheKey = `${filterKey}::${f.offset}`;
  if (paginate) {
    const cached = pageCache.get(cacheKey);
    if (cached && Date.now() - cached.ts < PAGE_CACHE_TTL_MS) {
      if (jobsAbortCtrl) jobsAbortCtrl.abort();
      jobsReqSeq += 1;
      state.jobs = cached.jobs;
      state.total = cached.total;
      state.focusedIndex = 0;
      $('#jobs-list')?.classList.remove('is-loading');
      renderJobsList();
      if (scrollToTop) scrollToFeedTop();
      scheduleNextPagePrefetch();
      return;
    }
  }

  if (jobsAbortCtrl) jobsAbortCtrl.abort();
  jobsAbortCtrl = new AbortController();
  const mySeq = ++jobsReqSeq;

  const listEl = $('#jobs-list');
  const prevBtn = $('#btn-prev-page');
  const nextBtn = $('#btn-next-page');
  if (paginate && listEl) listEl.classList.add('is-loading');
  if (paginate && prevBtn) prevBtn.disabled = true;
  if (paginate && nextBtn) nextBtn.disabled = true;

  const needStats = !paginate || !state.stats || state.stats.totalActive === undefined;
  const qs = buildJobsQueryParams(f.offset, needStats);

  try {
    const data = await api(`/api/jobs?${qs.toString()}`, { signal: jobsAbortCtrl.signal });
    if (mySeq !== jobsReqSeq) return;

    cachePage(cacheKey, data);

    if ((data.jobs || []).length === 0 && (data.total || 0) > 0 && f.offset > 0) {
      f.offset = Math.max(0, Math.floor((data.total - 1) / f.limit) * f.limit);
      return loadJobs({ paginate: false, scrollToTop });
    }

    state.jobs = data.jobs || [];
    state.total = data.total || 0;
    if (data.stats) state.stats = data.stats;
    if (data.facets) state.facets = data.facets;

    if (paginate) {
      state.focusedIndex = 0;
    } else if (state.focusedIndex >= state.jobs.length) {
      state.focusedIndex = Math.max(0, state.jobs.length - 1);
    }

    if (data.stats) renderStatsAndFacets();
    if (listEl) listEl.classList.remove('is-loading');
    renderJobsList();
    if (scrollToTop) scrollToFeedTop();
    scheduleNextPagePrefetch();
  } catch (err) {
    if (err?.name === 'AbortError') return;
    if (mySeq === jobsReqSeq) {
      if (listEl) listEl.classList.remove('is-loading');
      renderJobsList();
      toast(`Failed to load jobs: ${err.message}`, 'error');
    }
  }
}

function goToPage(nextOffset) {
  const f = state.filters;
  const maxOffset = Math.max(0, Math.floor(Math.max(0, state.total - 1) / f.limit) * f.limit);
  const target = Math.min(maxOffset, Math.max(0, nextOffset));
  if (target === f.offset) return;
  f.offset = target;
  loadJobs({ paginate: true, scrollToTop: true });
}

const SPEC_LABELS = {
  fullstack: 'Full-Stack',
  backend: 'Backend',
  frontend: 'Frontend',
  ai_ml: 'AI / ML',
  data: 'Data',
  devops_sec: 'DevOps',
  mobile: 'Mobile',
  qa: 'QA',
  embedded: 'Embedded',
  product_design: 'Product',
  general_swe: 'General',
};

const CITY_LABELS = {
  bengaluru: 'Bengaluru',
  hyderabad: 'Hyderabad',
  pune: 'Pune',
  mumbai: 'Mumbai',
  delhi_ncr: 'Delhi NCR',
  chennai: 'Chennai',
  kolkata: 'Kolkata',
  ahmedabad: 'Ahmedabad',
  kochi: 'Kochi',
};

function isDefaultInternshalaOnlyExclude(f = state.filters) {
  if (f.sourceMode !== 'exclude') return false;
  const ex = f.excludedSources || [];
  return ex.length > 0 && ex.every((s) => DEFAULT_EXCLUDED_SOURCES.includes(s));
}

function syncQuickIntentAndAdvBadge() {
  const f = state.filters;
  $('#qf-direct-ats')?.classList.toggle('active', f.directOnly);
  $('#qf-fresh20')?.classList.toggle('active', f.maxAgeDays > 0 && f.maxAgeDays <= 20);
  $('#qf-high-fit')?.classList.toggle('active', f.minScore >= 80);
  $('#qf-contacts')?.classList.toggle('active', f.hasContacts);
  $('#qf-disclosed')?.classList.toggle('active', f.hasSalaryOnly);
  $('#qf-saved')?.classList.toggle('active', f.savedOnly);
  if ($('#f-has-salary')) $('#f-has-salary').checked = f.hasSalaryOnly;

  let advCount = 0;
  if (f.seniority !== 'intern,junior') advCount++;
  if (f.batch) advCount++;
  if (f.maxAgeDays > 0 && f.maxAgeDays !== 20) advCount++;
  if (f.minSalary > 0) advCount++;
  if (f.minScore > 0 && f.minScore < 80) advCount++;
  if (f.visaOnly) advCount++;
  if (!f.hideDismissed) advCount++;

  const countEl = $('#adv-filters-count');
  if (countEl) countEl.textContent = advCount > 0 ? `(${advCount})` : '';
}

function renderActiveFilterChips() {
  const bar = $('#active-filter-chips');
  if (!bar) return;
  const f = state.filters;
  const chips = [];

  if (f.q.trim()) chips.push({ key: 'q', label: `Search: "${f.q.trim()}"` });
  if (f.seniority !== 'intern,junior') chips.push({ key: 'seniority', label: `Level: ${f.seniority}` });
  if (f.roleCategory && f.roleCategory !== 'tech') chips.push({ key: 'roleCategory', label: `Track: ${f.roleCategory}` });
  if (f.specialization) chips.push({ key: 'specialization', label: `Spec: ${SPEC_LABELS[f.specialization] || f.specialization}` });
  if (f.batch) chips.push({ key: 'batch', label: f.batch === 'eligible_only' ? 'Eligible Only' : `Batch: ${f.batch}` });
  if (f.locationPriority) chips.push({ key: 'locationPriority', label: `Location: ${f.locationPriority}` });
  if (f.city) chips.push({ key: 'city', label: `City: ${CITY_LABELS[f.city] || f.city}` });
  if (f.workMode) chips.push({ key: 'workMode', label: `Mode: ${f.workMode}` });
  if (f.directOnly) chips.push({ key: 'directOnly', label: 'Company site' });
  if (f.hasContacts) chips.push({ key: 'hasContacts', label: 'Direct Contact' });
  if (f.minScore > 0) chips.push({ key: 'minScore', label: `Fit ≥ ${f.minScore}%` });
  if (f.hasSalaryOnly) chips.push({ key: 'hasSalaryOnly', label: 'Disclosed Pay' });
  if (f.savedOnly) chips.push({ key: 'savedOnly', label: 'Saved Only' });
  if (f.sourceMode === 'all') {
    chips.push({ key: 'sourceReset', label: 'Including Internshala' });
  } else if (f.sourceMode === 'include') {
    if (f.includedSources.length === 0) {
      chips.push({ key: 'sourceReset', label: 'Sources: None' });
    } else {
      for (const st of f.includedSources) {
        chips.push({ key: `source_inc:${st}`, label: `Source: ${fmtSourceLabel(st)}` });
      }
    }
  } else if (f.sourceMode === 'exclude' && !isDefaultInternshalaOnlyExclude(f)) {
    for (const st of f.excludedSources) {
      if (st === 'internshala_email') continue;
      chips.push({ key: `source_exc:${st}`, label: `Exclude: ${fmtSourceLabel(st)}` });
    }
  }
  if (f.maxAgeDays > 0) chips.push({ key: 'maxAgeDays', label: f.maxAgeDays === 20 ? 'Fresh ≤20d' : `Last ${f.maxAgeDays}d` });
  if (f.minSalary > 0) chips.push({ key: 'minSalary', label: f.minSalary >= 100000 ? `₹${fmtLpaAmount(f.minSalary)} LPA+` : `$${Math.round(f.minSalary / 1000)}k+ eq.` });
  if (f.visaOnly) chips.push({ key: 'visaOnly', label: 'Visa Sponsor' });
  for (const sk of f.skills) {
    chips.push({ key: `skill:${sk}`, label: sk });
  }

  const countEl = $('#filters-active-count');
  countEl.textContent = String(chips.length);
  countEl.classList.toggle('hidden', chips.length === 0);

  if (chips.length === 0) {
    bar.classList.add('hidden');
    bar.innerHTML = '';
    return;
  }

  bar.classList.remove('hidden');
  bar.innerHTML =
    chips
      .map(
        (c) =>
          `<button class="active-chip" data-chip="${esc(c.key)}">${esc(c.label)} <span class="active-chip-x">×</span></button>`
      )
      .join('') + `<button class="btn-link" id="chips-clear-all" style="margin-left:auto;">Clear all</button>`;

  bar.querySelectorAll('.active-chip').forEach((btn) => {
    btn.addEventListener('click', () => {
      const k = btn.dataset.chip;
      if (k === 'q') {
        state.filters.q = '';
        $('#f-search').value = '';
      } else if (k === 'seniority') {
        state.filters.seniority = 'intern,junior';
        syncRoleScopeUI('intern,junior');
      } else if (k === 'roleCategory') {
        state.filters.roleCategory = 'tech';
        if ($('#f-role-category')) $('#f-role-category').value = 'tech';
      } else if (k === 'specialization') {
        state.filters.specialization = '';
        renderSpecializationBar();
      } else if (k === 'batch') {
        state.filters.batch = '';
        if ($('#f-batch')) $('#f-batch').value = '';
      } else if (k === 'locationPriority') {
        state.filters.locationPriority = '';
        syncLocationPriorityUI('');
      } else if (k === 'city') {
        state.filters.city = '';
        if ($('#f-city')) $('#f-city').value = '';
      } else if (k === 'workMode') {
        state.filters.workMode = '';
        $$('#f-work-mode .pill').forEach((p) => p.classList.toggle('active', p.dataset.value === ''));
      } else if (k === 'directOnly') {
        state.filters.directOnly = false;
      } else if (k === 'hasContacts') {
        state.filters.hasContacts = false;
      } else if (k === 'minScore') {
        state.filters.minScore = 0;
        $('#f-min-score').value = '0';
        $('#f-min-score-val').textContent = '0%';
      } else if (k === 'hasSalaryOnly') {
        state.filters.hasSalaryOnly = false;
      } else if (k === 'savedOnly') {
        state.filters.savedOnly = false;
      } else if (k === 'sourceReset') {
        state.filters.sourceMode = 'exclude';
        state.filters.includedSources = [];
        state.filters.excludedSources = [...DEFAULT_EXCLUDED_SOURCES];
      } else if (k.startsWith('source_inc:')) {
        const st = k.slice(11);
        state.filters.includedSources = state.filters.includedSources.filter((x) => x !== st);
        if (state.filters.includedSources.length === 0) {
          state.filters.sourceMode = 'exclude';
          state.filters.excludedSources = [...DEFAULT_EXCLUDED_SOURCES];
        }
      } else if (k.startsWith('source_exc:')) {
        const st = k.slice(11);
        state.filters.excludedSources = state.filters.excludedSources.filter((x) => x !== st && (st !== 'internshala' || x !== 'internshala_email'));
        if (state.filters.excludedSources.length === 0) state.filters.sourceMode = 'all';
      } else if (k === 'maxAgeDays') {
        state.filters.maxAgeDays = 0;
        $('#f-max-age').value = '0';
      } else if (k === 'minSalary') {
        state.filters.minSalary = 0;
        $('#f-min-salary').value = '0';
      } else if (k === 'visaOnly') {
        state.filters.visaOnly = false;
        $('#f-visa').checked = false;
      } else if (k.startsWith('skill:')) {
        const sk = k.slice(6);
        state.filters.skills = state.filters.skills.filter((s) => s !== sk);
        refreshSkillCloud();
      }
      state.filters.offset = 0;
      renderSourceMultiSelect();
      loadJobs();
    });
  });

  $('#chips-clear-all')?.addEventListener('click', resetFilters);
}

const SOURCE_DISPLAY_NAMES = {
  internshala: 'Internshala',
  instahyre: 'Instahyre',
  cutshort: 'Cutshort',
  linkedin_guest: 'LinkedIn Guest',
  linkedin_ext: 'LinkedIn Extension',
  linkedin_email: 'LinkedIn Email',
  wellfound_ext: 'Wellfound Extension',
  wellfound_email: 'Wellfound Email',
  naukri_ext: 'Naukri Extension',
  naukri_email: 'Naukri Email',
  instahyre_ext: 'Instahyre Extension',
  instahyre_email: 'Instahyre',
  unstop: 'Unstop',
  cutshort_ext: 'Cutshort Extension',
  internshala_email: 'Internshala Email',
  greenhouse: 'Greenhouse',
  ashby: 'Ashby',
  lever: 'Lever',
  workday: 'Workday',
  oracle_hcm: 'Oracle HCM',
  smartrecruiters: 'SmartRecruiters',
  workable: 'Workable',
  recruitee: 'Recruitee',
  rippling: 'Rippling',
  pinpoint: 'Pinpoint',
  personio: 'Personio',
  teamtailor: 'Teamtailor',
  keka: 'Keka',
  zohorecruit: 'Zoho Recruit',
  freshteam: 'Freshteam',
  amazon: 'Amazon',
  google: 'Google',
  atlassian: 'Atlassian',
  apple: 'Apple',
  simplify: 'Simplify',
  remotive: 'Remotive',
  arbeitnow: 'Arbeitnow',
  remoteok: 'RemoteOK',
  himalayas: 'Himalayas',
  jobicy: 'Jobicy',
  wwr: 'WeWorkRemotely',
  hackernews: 'HN Hiring',
  yc: 'YC Jobs',
};

function fmtSourceLabel(rawType = '') {
  if (SOURCE_DISPLAY_NAMES[rawType]) return SOURCE_DISPLAY_NAMES[rawType];
  return String(rawType || '').replace(/_/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());
}

function renderSpecializationBar() {
  const bar = $('#spec-pills-bar');
  if (!bar) return;
  const specs = (state.facets.specializations || []).filter((s) => Number(s.count) > 0 && SPEC_LABELS[s.spec]);
  if (specs.length === 0) {
    bar.innerHTML = '';
    return;
  }
  const activeSpec = state.filters.specialization || '';
  const pills = [
    `<button type="button" class="spec-pill ${activeSpec === '' ? 'active' : ''}" data-spec="">All Roles</button>`,
    ...specs.map(
      (s) =>
        `<button type="button" class="spec-pill ${activeSpec === s.spec ? 'active' : ''}" data-spec="${esc(s.spec)}">${esc(SPEC_LABELS[s.spec])} <span class="spec-pill-count mono">${s.count}</span></button>`
    ),
  ];
  bar.innerHTML = pills.join('');
  bar.querySelectorAll('.spec-pill').forEach((btn) => {
    btn.addEventListener('click', () => {
      const next = btn.dataset.spec || '';
      state.filters.specialization = state.filters.specialization === next ? '' : next;
      state.filters.offset = 0;
      renderSpecializationBar();
      loadJobs();
    });
  });
}

function renderStatsAndFacets() {
  const s = state.stats;
  $('#kpi-total').textContent = (s.totalActive || 0).toLocaleString();
  $('#kpi-blr').textContent = (s.bangaloreCount || 0).toLocaleString();
  $('#kpi-remote').textContent = (s.remoteCount || 0).toLocaleString();
  $('#kpi-high').textContent = (s.highMatchCount || 0).toLocaleString();
  $('#kpi-new').textContent = (s.new24h || 0).toLocaleString();
  $('#kpi-closing').textContent = (s.closingSoonCount || 0).toLocaleString();
  $('#sum-closing').classList.toggle('hidden', !s.closingSoonCount);

  $('#badge-feed').textContent = (s.totalActive || 0).toLocaleString();
  if ($('#badge-fresh')) $('#badge-fresh').textContent = (s.new24h || 0).toLocaleString();
  if ($('#badge-startups') && s.startupsCount !== undefined) {
    $('#badge-startups').textContent = (s.startupsCount || 0).toLocaleString();
  }
  if ($('#badge-internshala') && s.internshalaCount !== undefined) {
    $('#badge-internshala').textContent = (s.internshalaCount || 0).toLocaleString();
  }
  if ($('#qf-direct-count') && s.directAtsCount !== undefined) {
    $('#qf-direct-count').textContent = s.directAtsCount > 0 ? String(s.directAtsCount) : '';
  }
  $('#badge-crm').textContent = (s.trackedCount || 0).toLocaleString();
  $('#badge-sources').textContent = s.enabledSources || 0;

  const options = ['<option value="">All Sources &amp; Platforms</option>'];
  for (const st of state.facets.sourceTypes || []) {
    options.push(`<option value="${esc(st.type)}">${esc(fmtSourceLabel(st.type))} (${st.count})</option>`);
  }

  renderSourceMultiSelect();
  renderSpecializationBar();

  const freshSelect = $('#fresh-source-type');
  if (freshSelect) {
    const freshVal = state.fresh.sourceType;
    freshSelect.innerHTML = options.join('');
    freshSelect.value = freshVal;
  }
}

function isSourceChecked(type) {
  const f = state.filters;
  if (f.sourceMode === 'all') return true;
  if (f.sourceMode === 'include') return f.includedSources.includes(type);
  if (f.sourceMode === 'exclude') return !f.excludedSources.includes(type);
  return true;
}

function updateSourceTriggerLabel() {
  const labelEl = $('#f-source-label');
  if (!labelEl) return;
  const f = state.filters;
  if (f.sourceMode === 'all') {
    labelEl.textContent = 'All Sources & Platforms';
  } else if (f.sourceMode === 'include') {
    if (f.includedSources.length === 0) {
      labelEl.textContent = 'No Sources Selected';
    } else if (f.includedSources.length <= 2) {
      labelEl.textContent = f.includedSources.map(fmtSourceLabel).join(', ');
    } else {
      labelEl.textContent = `${f.includedSources.length} Sources Selected`;
    }
  } else if (f.sourceMode === 'exclude') {
    const visibleEx = f.excludedSources.filter((x) => x !== 'internshala_email');
    if (visibleEx.length === 1) {
      labelEl.textContent = `All except ${fmtSourceLabel(visibleEx[0])}`;
    } else {
      labelEl.textContent = `All except ${visibleEx.length} sources`;
    }
  }
}

function renderSourceMultiSelect() {
  const container = $('#f-source-options');
  if (!container) return;
  updateSourceTriggerLabel();
  const q = ($('#f-source-search')?.value || '').trim().toLowerCase();
  const list = (state.facets.sourceTypes || []).filter((st) => {
    if (!q) return true;
    return st.type.toLowerCase().includes(q) || fmtSourceLabel(st.type).toLowerCase().includes(q);
  });

  if (list.length === 0) {
    container.innerHTML = '<div class="muted small" style="padding:10px 8px;">No matching sources</div>';
    return;
  }

  container.innerHTML = list
    .map((st) => {
      const checked = isSourceChecked(st.type);
      return `
        <div class="multi-opt" data-type="${esc(st.type)}">
          <label class="multi-opt-left">
            <input type="checkbox" class="src-chk" data-type="${esc(st.type)}" ${checked ? 'checked' : ''} />
            <span class="multi-opt-name">${esc(fmtSourceLabel(st.type))}</span>
          </label>
          <span class="multi-opt-right">
            <button type="button" class="multi-only-btn" data-type="${esc(st.type)}">Only</button>
            <span class="muted small mono">${st.count}</span>
          </span>
        </div>`;
    })
    .join('');

  container.querySelectorAll('.src-chk').forEach((chk) => {
    chk.addEventListener('change', () => {
      const t = chk.dataset.type;
      const related = t === 'internshala' ? ['internshala', 'internshala_email'] : [t];
      const f = state.filters;
      if (f.sourceMode === 'all') {
        if (!chk.checked) {
          f.sourceMode = 'exclude';
          f.excludedSources = [...related];
          f.includedSources = [];
        }
      } else if (f.sourceMode === 'exclude') {
        if (chk.checked) {
          f.excludedSources = f.excludedSources.filter((x) => !related.includes(x));
          if (f.excludedSources.length === 0) f.sourceMode = 'all';
        } else {
          for (const r of related) if (!f.excludedSources.includes(r)) f.excludedSources.push(r);
        }
      } else if (f.sourceMode === 'include') {
        if (chk.checked) {
          for (const r of related) if (!f.includedSources.includes(r)) f.includedSources.push(r);
        } else {
          f.includedSources = f.includedSources.filter((x) => !related.includes(x));
        }
      }
      state.filters.offset = 0;
      renderSourceMultiSelect();
      loadJobs();
    });
  });

  container.querySelectorAll('.multi-only-btn').forEach((btn) => {
    btn.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      state.filters.sourceMode = 'include';
      state.filters.includedSources = [btn.dataset.type];
      state.filters.excludedSources = [];
      state.filters.offset = 0;
      renderSourceMultiSelect();
      loadJobs();
    });
  });
}

function syncRoleScopeUI(val) {
  $$('#bento-role-scope .seg-btn').forEach((b) => b.classList.toggle('active', b.dataset.seniority === val));
  const sel = $('#f-seniority');
  if (sel) sel.value = val;
}

function syncLocationPriorityUI(val) {
  $$('#bento-loc-priority .seg-btn').forEach((b) => b.classList.toggle('active', b.dataset.loc === val));
}

function buildMatchReasonLine(job) {
  const bd = job.match_breakdown || {};
  const parts = []; // matched and missing skills already show as filled / outlined chips
  if (bd.eligibility?.note) {
    parts.push(`<span>${esc(bd.eligibility.note)}</span>`);
  } else if (bd.eligibility?.batches?.length || bd.eligibility?.minCgpa) {
    const eligTokens = [];
    if (bd.eligibility.batches?.length) eligTokens.push(`Batch ${bd.eligibility.batches.join('/')}`);
    if (bd.eligibility.minCgpa) eligTokens.push(`${bd.eligibility.minCgpa}+ CGPA`);
    if (eligTokens.length) parts.push(`<span>${esc(eligTokens.join(' · '))}</span>`);
  }
  if (job.green_flags && job.green_flags.length > 0) {
    // Direct ATS, salary and freshness have their own spot in the row
    const priorityFlag = job.green_flags.find((fl) => !/Direct ATS|Transparent Salary|Fresh/.test(fl));
    if (priorityFlag) parts.push(`<span>${esc(priorityFlag)}</span>`);
  }
  return parts.join(' <span class="job-sep">·</span> ');
}

function setFocusedIndex(newIdx, { openIfInspectorOpen = false, scroll = true } = {}) {
  if (state.jobs.length === 0) return;
  const clamped = Math.max(0, Math.min(state.jobs.length - 1, newIdx));
  state.focusedIndex = clamped;

  $$('.job-row').forEach((row, idx) => {
    row.classList.toggle('focused', idx === clamped);
  });

  const activeRow = $(`.job-row[data-idx="${clamped}"]`);
  if (activeRow && scroll) {
    activeRow.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  }

  if (openIfInspectorOpen && state.activeJobId !== null && state.jobs[clamped]) {
    openJobDrawer(state.jobs[clamped].id);
  }
  updateInspectorNavButtons();
}

function updateInspectorNavButtons() {
  const prevBtn = $('#btn-prev-job');
  const nextBtn = $('#btn-next-job');
  if (prevBtn) prevBtn.disabled = state.focusedIndex <= 0;
  if (nextBtn) nextBtn.disabled = state.focusedIndex >= state.jobs.length - 1;
}

async function optimisticToggleSave(jobId) {
  const job =
    state.jobs.find((j) => j.id === jobId) ||
    state.fresh.jobs.find((j) => j.id === jobId) ||
    state.startups.jobs.find((j) => j.id === jobId) ||
    state.internshala.jobs.find((j) => j.id === jobId);
  if (!job) return;
  const prevStatus = job.status || 'new';
  const nextStatus = prevStatus === 'saved' ? 'new' : 'saved';
  job.status = nextStatus;

  document.querySelectorAll(`.act-save[data-id="${CSS.escape(jobId)}"]`).forEach((btn) => {
    btn.textContent = nextStatus === 'saved' ? 'Saved' : 'Save';
  });
  if (state.activeJobId === jobId) $('#d-status-select').value = nextStatus;

  await api(`/api/jobs/${encodeURIComponent(jobId)}`, {
    method: 'PATCH',
    body: JSON.stringify({ status: nextStatus }),
  });
  invalidatePageCache();

  if (state.tab === 'fresh' && state.fresh.untriagedOnly) {
    loadFreshJobs();
  }
  if (state.tab === 'startups' && state.startups.untriagedOnly) {
    loadStartupJobs();
  }
  if (state.tab === 'internshala' && state.internshala.untriagedOnly) {
    loadInternshalaJobs();
  }

  toast(
    nextStatus === 'saved' ? `Saved ${job.title}` : `Unsaved ${job.title}`,
    'info',
    async () => {
      await api(`/api/jobs/${encodeURIComponent(jobId)}`, {
        method: 'PATCH',
        body: JSON.stringify({ status: prevStatus }),
      });
      invalidatePageCache();
      loadJobs();
      if (state.tab === 'fresh') loadFreshJobs();
      if (state.tab === 'startups') loadStartupJobs();
      if (state.tab === 'internshala') loadInternshalaJobs();
    }
  );
}

async function optimisticDismissJob(jobId) {
  const idx = state.jobs.findIndex((j) => j.id === jobId);
  const freshIdx = state.fresh.jobs.findIndex((j) => j.id === jobId);
  const startupIdx = state.startups.jobs.findIndex((j) => j.id === jobId);
  const internshalaIdx = state.internshala.jobs.findIndex((j) => j.id === jobId);
  const job =
    (idx >= 0 ? state.jobs[idx] : null) ||
    (freshIdx >= 0 ? state.fresh.jobs[freshIdx] : null) ||
    (startupIdx >= 0 ? state.startups.jobs[startupIdx] : null) ||
    (internshalaIdx >= 0 ? state.internshala.jobs[internshalaIdx] : null);
  const prevStatus = job?.status || 'new';

  await api(`/api/jobs/${encodeURIComponent(jobId)}`, {
    method: 'PATCH',
    body: JSON.stringify({ status: 'dismissed' }),
  });
  invalidatePageCache();

  if (freshIdx >= 0) {
    state.fresh.jobs.splice(freshIdx, 1);
    state.fresh.total = Math.max(0, state.fresh.total - 1);
    if (state.tab === 'fresh') renderFreshJobsList();
  }
  if (startupIdx >= 0) {
    state.startups.jobs.splice(startupIdx, 1);
    state.startups.total = Math.max(0, state.startups.total - 1);
    if (state.tab === 'startups') renderStartupJobsList();
  }
  if (internshalaIdx >= 0) {
    state.internshala.jobs.splice(internshalaIdx, 1);
    state.internshala.total = Math.max(0, state.internshala.total - 1);
    if (state.tab === 'internshala') renderInternshalaJobsList();
  }

  if (idx >= 0 && state.filters.hideDismissed) {
    state.jobs.splice(idx, 1);
    state.total = Math.max(0, state.total - 1);
    if (state.focusedIndex >= state.jobs.length) {
      state.focusedIndex = Math.max(0, state.jobs.length - 1);
    }
    renderJobsList();
    if (state.activeJobId === jobId) {
      if (state.jobs[state.focusedIndex]) {
        openJobDrawer(state.jobs[state.focusedIndex].id);
      } else {
        closeDrawer();
      }
    }
  } else {
    loadJobs();
  }

  toast(
    job ? `Dismissed ${job.company} · ${job.title}` : 'Role dismissed',
    'info',
    async () => {
      await api(`/api/jobs/${encodeURIComponent(jobId)}`, {
        method: 'PATCH',
        body: JSON.stringify({ status: prevStatus }),
      });
      invalidatePageCache();
      loadJobs();
      if (state.tab === 'fresh') loadFreshJobs();
      if (state.tab === 'startups') loadStartupJobs();
      if (state.tab === 'internshala') loadInternshalaJobs();
    }
  );
}

function renderJobRowHtml(job, idx, { isFocused = false, ageField = 'posted_at' } = {}) {
  const stipendPill = fmtStipendPill(job);
  const bd = job.match_breakdown || {};
  const locTier = detectJobPriorityTier(job);
  const matchedSet = new Set([...(bd.matchedPrimary || []), ...(bd.matchedSecondary || [])].map((x) => x.toLowerCase()));
  const isSeen = state.seenIds.has(job.id);
  const fit = fitTierMeta(job.match_score);
  const ageDays = getJobAgeDays(job);

  const skillsHtml = (job.skills || [])
    .slice(0, 5)
    .map((sk) => {
      const cls = matchedSet.has(sk.toLowerCase()) ? 'matched' : '';
      return `<span class="skill-chip ${cls}">${esc(sk)}</span>`;
    })
    .join('');

  const saveLabel = job.status === 'saved' ? 'Saved' : job.status !== 'new' ? job.status : 'Save';
  const isFreshRow = ageField === 'first_seen_at';
  const ageVal = isFreshRow ? `new ${timeAgo(job.first_seen_at)}` : timeAgo(job.posted_at || job.first_seen_at);
  const roleLabel =
    job.seniority === 'intern'
      ? 'Intern'
      : job.seniority === 'junior'
        ? 'Fresher'
        : job.seniority === 'unknown'
          ? 'Level unstated'
          : job.seniority
            ? job.seniority.replace(/\b\w/g, (c) => c.toUpperCase())
            : '';
  const people = (job.contacts || []).filter((c) => c.kind !== 'web');
  const hasEmail = people.some((c) => c.kind === 'email' || /^mailto:/i.test(c.url || ''));
  const contactHtml = people.length
    ? `<span class="tag-pill ${hasEmail ? 'accent-pill' : ''}" title="${esc(people.map((c) => `${c.name} — ${c.role}`).join('\n'))}">${hasEmail ? 'Email' : `${people.length} contact${people.length > 1 ? 's' : ''}`}</span>`
    : '';
  const directAtsHtml = job.is_direct_ats
    ? '<span class="tag-pill direct-ats" title="Posted on the company careers page">Company site</span>'
    : '';
  const isPriorityLoc = locTier === 'bangalore' || locTier === 'remote';
  const alsoOnHtml =
    Array.isArray(job.also_on) && job.also_on.length
      ? `<span class="tag-pill mono" title="${esc(job.also_on.map((x) => x.label).join(', '))}">+${job.also_on.length}</span>`
      : '';

  return `
    <article class="job-row ${isFocused ? 'focused' : ''} ${isSeen ? 'seen' : ''}" data-job-id="${esc(job.id)}" data-idx="${idx}">
      <div class="row-leading">
        <div class="company-avatar">${esc(companyInitials(job.company))}</div>
        <span class="score-pill ${job.match_score >= 80 ? 'high' : ''} mono" title="${esc(`${fit.label} (${job.match_score}/100)`) }">
          <span class="dot ${job.match_score >= 80 ? 'positive' : 'muted'}"></span>${job.match_score}
        </span>
      </div>

      <div class="job-main">
        <div class="job-head-line">
          <h3 class="job-title">${esc(job.title)}</h3>
          ${stipendPill}
          ${deadlinePill(job)}
        </div>

        <div class="job-meta-line">
          <span class="job-company">${esc(job.company)}</span>
          <span class="job-sep">·</span>
          <span class="loc-chip ${isPriorityLoc ? 'priority' : ''}">
            ${isPriorityLoc ? '<span class="dot accent"></span>' : ''}${esc(job.location || 'Unspecified')}
          </span>
          ${roleLabel ? `<span class="job-sep">·</span><span>${esc(roleLabel)}</span>` : ''}
          <span class="job-sep">·</span>
          <span>${esc(fmtSourceLabel(job.source_type))}</span>
          ${directAtsHtml}
          ${alsoOnHtml}
          ${contactHtml}
        </div>

        <div class="job-foot-line">
          ${skillsHtml ? `<div class="skills-row">${skillsHtml}</div>` : ''}
          <div class="match-reason-line">${buildMatchReasonLine(job)}</div>
        </div>
      </div>

      <div class="job-actions">
        <span class="posted-age mono ${ageDays > 20 ? 'stale' : ''}" title="${ageDays > 20 ? `Posted ${ageDays} days ago — check it's still open` : 'Posted'}">
          ${isFreshRow || ageDays <= 1 ? '<span class="dot accent"></span>' : ''}${esc(ageVal)}
        </span>
        <div class="action-pair">
          <button class="btn btn-secondary btn-sm act-save" data-id="${esc(job.id)}">${esc(saveLabel)}</button>
          <a class="btn btn-ink btn-sm act-apply" href="${esc(job.apply_url)}" target="_blank" rel="noopener noreferrer">Apply ↗</a>
          <button class="btn btn-ghost btn-sm act-dismiss" data-id="${esc(job.id)}" title="Dismiss" aria-label="Dismiss ${esc(job.title)}">✕</button>
        </div>
      </div>
    </article>`;
}

function bindJobListHandlers(container, { focusable = false } = {}) {
  container.querySelectorAll('.job-row').forEach((row) => {
    row.addEventListener('click', (e) => {
      if (e.target.closest('.act-save, .act-apply, .act-dismiss')) return;
      if (focusable) {
        state.focusedIndex = Number(row.dataset.idx || 0);
        setFocusedIndex(state.focusedIndex, { scroll: false });
      }
      openJobDrawer(row.dataset.jobId);
    });
  });

  container.querySelectorAll('.act-save').forEach((btn) => {
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      optimisticToggleSave(btn.dataset.id);
    });
  });

  container.querySelectorAll('.act-dismiss').forEach((btn) => {
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      optimisticDismissJob(btn.dataset.id);
    });
  });
}

function renderJobsList() {
  const list = $('#jobs-list');
  const f = state.filters;
  const start = state.total === 0 ? 0 : f.offset + 1;
  const end = Math.min(state.total, f.offset + state.jobs.length);
  $('#feed-count-text').textContent = `${start}–${end} of ${state.total.toLocaleString()} openings`;

  if (state.jobs.length === 0) {
    list.innerHTML = `
      <div class="panel-box" style="text-align:center; padding: 48px 24px; border-bottom: 1px solid var(--border);">
        <h3>No openings match the active filters</h3>
        <p class="muted small">Reset filters or switch Role Scope / Location Priority to broaden results.</p>
        <div class="btn-row" style="justify-content:center; margin-top: 14px;">
          <button class="btn btn-secondary" id="empty-reset-btn">Reset Filters</button>
          <button class="btn btn-primary" id="empty-scrape-btn">Scrape Now</button>
        </div>
      </div>`;
    $('#empty-reset-btn')?.addEventListener('click', resetFilters);
    $('#empty-scrape-btn')?.addEventListener('click', () => triggerScrape('all'));
    $('#pagination-bar').classList.add('hidden');
    return;
  }

  list.innerHTML = state.jobs
    .map((job, idx) => renderJobRowHtml(job, idx, { isFocused: idx === state.focusedIndex }))
    .join('');

  bindJobListHandlers(list, { focusable: true });

  const totalPages = Math.max(1, Math.ceil(state.total / f.limit));
  const curPage = Math.floor(f.offset / f.limit) + 1;
  const pBar = $('#pagination-bar');
  if (totalPages > 1) {
    pBar.classList.remove('hidden');
    $('#page-indicator').textContent = `Page ${curPage} / ${totalPages}`;
    $('#btn-prev-page').disabled = curPage <= 1;
    $('#btn-next-page').disabled = curPage >= totalPages;
  } else {
    pBar.classList.add('hidden');
  }
}

function renderContactsBox(contacts) {
  if (!contacts.length) return '';
  const label = { linkedin: 'LinkedIn', email: 'Email', hn: 'HN profile', twitter: 'X / Twitter', web: 'Open' };
  return `
    <div class="panel-box" style="margin-bottom:12px; padding: 14px 16px;">
      <div style="display:flex; justify-content:space-between; align-items:center; gap:8px;">
        <strong style="font-size:0.86rem;">Reach out directly</strong>
        <button type="button" class="btn-link" id="btn-jump-outreach">Draft cold email / DM →</button>
      </div>
      <ul style="list-style:none; padding:0; margin:8px 0 0;">
        ${contacts
          .map((c) => {
            const isEmail = c.kind === 'email' || /^mailto:/i.test(c.url || '');
            const rawEmail = isEmail ? String(c.url || c.name || '').replace(/^mailto:/i, '') : '';
            return `
          <li style="display:flex; justify-content:space-between; align-items:center; gap:8px; padding:4px 0; font-size:0.84rem;">
            <span>${esc(c.name)}${c.role ? ` <span class="muted">· ${esc(c.role)}</span>` : ''}</span>
            <span style="display:inline-flex; gap:10px; align-items:center;">
              ${rawEmail ? `<button type="button" class="btn-link copy-email-btn" data-email="${esc(rawEmail)}">Copy</button>` : ''}
              ${c.url ? `<a href="${esc(c.url)}" target="_blank" rel="noopener noreferrer">${esc(label[c.kind] || 'Open')} ↗</a>` : ''}
            </span>
          </li>`;
          })
          .join('')}
      </ul>
    </div>`;
}

async function loadStartupJobs() {
  const st = state.startups;
  const qs = new URLSearchParams({
    lane: 'startups',
    roleCategory: 'tech',
    locationPriority: st.locationPriority || '',
    sourceType: st.sourceType || '',
    q: st.q || '',
    hasContacts: st.hasContacts ? 'true' : 'false',
    status: st.untriagedOnly ? 'new' : '',
    hideDismissed: 'true',
    sortBy: 'match',
    limit: '80',
    offset: '0',
    includeStats: '0',
  });
  const data = await api(`/api/jobs?${qs.toString()}`);
  state.startups.jobs = data.jobs || [];
  state.startups.total = data.total || 0;
  if ($('#badge-startups')) $('#badge-startups').textContent = state.startups.total.toLocaleString();
  renderStartupJobsList();
}

function renderStartupJobsList() {
  const list = $('#startups-jobs-list');
  const countEl = $('#startups-count-text');
  if (!list) return;
  const jobs = state.startups.jobs || [];
  if (countEl) countEl.textContent = `${state.startups.total.toLocaleString()} startup roles · India first, then open-remote, then the rest`;
  if (jobs.length === 0) {
    list.innerHTML = `
      <div class="panel-box" style="text-align:center; padding: 48px 24px; border-bottom: 1px solid var(--border);">
        <h3>No matching startup roles</h3>
        <p class="muted small">Adjust the filters above or run a scrape — YC and HN "Who is hiring" fill this tab.</p>
      </div>`;
    return;
  }
  list.innerHTML = jobs.map((job, idx) => renderJobRowHtml(job, idx)).join('');
  bindJobListHandlers(list, { focusable: false });
}

async function loadInternshalaJobs() {
  const is = state.internshala;
  const qs = new URLSearchParams({
    lane: 'internshala',
    seniority: is.seniority || 'intern,junior',
    roleCategory: 'tech',
    locationPriority: is.locationPriority || '',
    q: is.q || '',
    hasSalaryOnly: String(is.hasSalaryOnly),
    status: is.untriagedOnly ? 'new' : '',
    hideDismissed: 'true',
    sortBy: is.sortBy || 'match',
    limit: String(is.limit || 30),
    offset: String(is.offset || 0),
    includeStats: '0',
  });
  const data = await api(`/api/jobs?${qs.toString()}`);
  state.internshala.jobs = data.jobs || [];
  state.internshala.total = data.total || 0;
  if ($('#badge-internshala') && !is.q && !is.locationPriority && !is.hasSalaryOnly && is.seniority === 'intern,junior') {
    $('#badge-internshala').textContent = state.internshala.total.toLocaleString();
  }
  renderInternshalaJobsList();
}

function renderInternshalaJobsList() {
  const list = $('#internshala-jobs-list');
  const countEl = $('#internshala-count-text');
  if (!list) return;
  const is = state.internshala;
  const jobs = is.jobs || [];
  const start = is.total === 0 ? 0 : is.offset + 1;
  const end = Math.min(is.total, is.offset + jobs.length);
  if (countEl) countEl.textContent = `${start}–${end} of ${is.total.toLocaleString()} Internshala openings`;

  if (jobs.length === 0) {
    list.innerHTML = `
      <div class="panel-box" style="text-align:center; padding: 48px 24px; border-bottom: 1px solid var(--border);">
        <h3>No Internshala openings match these filters</h3>
        <p class="muted small">Try broadening location or unchecking "Untriaged only" / "Disclosed Pay".</p>
      </div>`;
    $('#internshala-pagination-bar')?.classList.add('hidden');
    return;
  }
  list.innerHTML = jobs.map((job, idx) => renderJobRowHtml(job, idx)).join('');
  bindJobListHandlers(list, { focusable: false });

  const totalPages = Math.max(1, Math.ceil(is.total / is.limit));
  const curPage = Math.floor(is.offset / is.limit) + 1;
  const pBar = $('#internshala-pagination-bar');
  if (pBar) {
    if (totalPages > 1) {
      pBar.classList.remove('hidden');
      $('#internshala-page-indicator').textContent = `Page ${curPage} / ${totalPages}`;
      $('#btn-internshala-prev').disabled = curPage <= 1;
      $('#btn-internshala-next').disabled = curPage >= totalPages;
    } else {
      pBar.classList.add('hidden');
    }
  }
}

async function loadFreshJobs() {
  const fr = state.fresh;
  const excludeInternshala = !fr.includeInternshala && fr.sourceType !== 'internshala' && fr.sourceType !== 'internshala_email';
  const qs = new URLSearchParams({
    firstSeenHours: String(fr.hours || 24),
    seniority: 'intern,junior',
    roleCategory: 'tech',
    locationPriority: fr.locationPriority || '',
    sourceType: fr.sourceType || '',
    excludeSourceType: excludeInternshala ? DEFAULT_EXCLUDED_SOURCES.join(',') : '',
    status: fr.untriagedOnly ? 'new' : '',
    hideDismissed: 'true',
    sortBy: 'first_seen',
    limit: '60',
    offset: '0',
  });
  const data = await api(`/api/jobs?${qs.toString()}`);
  state.fresh.jobs = data.jobs || [];
  state.fresh.total = data.total || 0;
  if (data.stats && $('#badge-fresh')) {
    $('#badge-fresh').textContent = (data.stats.new24h || 0).toLocaleString();
  }
  renderFreshJobsList();
}

function renderFreshJobsList() {
  const list = $('#fresh-jobs-list');
  const countEl = $('#fresh-count-text');
  if (!list) return;
  const jobs = state.fresh.jobs || [];
  if (countEl) {
    countEl.textContent = `${state.fresh.total.toLocaleString()} newly discovered in last ${state.fresh.hours}h`;
  }
  if (jobs.length === 0) {
    list.innerHTML = `
      <div class="panel-box" style="text-align:center; padding: 48px 24px; border-bottom: 1px solid var(--border);">
        <h3>No new openings in this window</h3>
        <p class="muted small">Expand the time window (Last 48h / 7d) or trigger a fresh scrape to discover new roles.</p>
        <div class="btn-row" style="justify-content:center; margin-top: 14px;">
          <button class="btn btn-primary" id="fresh-empty-scrape">Scrape Now</button>
        </div>
      </div>`;
    $('#fresh-empty-scrape')?.addEventListener('click', () => triggerScrape('all'));
    return;
  }
  list.innerHTML = jobs
    .map((job, idx) => renderJobRowHtml(job, idx, { ageField: 'first_seen_at' }))
    .join('');
  bindJobListHandlers(list, { focusable: false });
}

async function refreshSkillCloud() {
  try {
    const data = await api('/api/skills');
    state.topSkills = (data.topSkills || []).slice(0, 14);
    const box = $('#f-skill-cloud');
    box.innerHTML = state.topSkills
      .map((item) => {
        const active = state.filters.skills.includes(item.skill) ? 'active' : '';
        return `<button class="skill-filter-chip ${active}" data-skill="${esc(item.skill)}">${esc(item.skill)}</button>`;
      })
      .join('');
    $$('.skill-filter-chip').forEach((chip) => {
      chip.addEventListener('click', () => {
        const sk = chip.dataset.skill;
        if (state.filters.skills.includes(sk)) {
          state.filters.skills = state.filters.skills.filter((s) => s !== sk);
        } else {
          state.filters.skills.push(sk);
        }
        state.filters.offset = 0;
        refreshSkillCloud();
        loadJobs();
      });
    });
  } catch {
    // Non-critical
  }
}

function resetFilters() {
  state.filters = {
    q: '',
    minScore: 0,
    workMode: '',
    seniority: 'intern,junior',
    roleCategory: 'tech',
    specialization: '',
    batch: '',
    locationPriority: '',
    city: '',
    sourceMode: 'exclude',
    includedSources: [],
    excludedSources: [...DEFAULT_EXCLUDED_SOURCES],
    minSalary: 0,
    maxAgeDays: 0,
    hasSalaryOnly: false,
    directOnly: false,
    hasContacts: false,
    visaOnly: false,
    savedOnly: false,
    hideDismissed: true,
    skills: [],
    sortBy: 'match',
    limit: 30,
    offset: 0,
  };
  state.focusedIndex = 0;
  $('#f-search').value = '';
  $('#f-min-score').value = '0';
  $('#f-min-score-val').textContent = '0%';
  $$('#f-work-mode .pill').forEach((p) => p.classList.toggle('active', p.dataset.value === ''));
  syncRoleScopeUI('intern,junior');
  if ($('#f-role-category')) $('#f-role-category').value = 'tech';
  if ($('#f-batch')) $('#f-batch').value = '';
  if ($('#f-city')) $('#f-city').value = '';
  syncLocationPriorityUI('');
  if ($('#f-source-search')) $('#f-source-search').value = '';
  renderSourceMultiSelect();
  renderSpecializationBar();
  $('#f-min-salary').value = '0';
  $('#f-max-age').value = '0';
  $('#f-has-salary').checked = false;
  $('#f-visa').checked = false;
  $('#f-hide-dismissed').checked = true;
  $('#f-sort').value = 'match';
  refreshSkillCloud();
  loadJobs();
}

function switchDrawerTab(tabName) {
  $$('.drawer-tab').forEach((t) => t.classList.toggle('active', t.dataset.dtab === tabName));
  $$('.drawer-subpanel').forEach((p) => p.classList.toggle('active', p.id === `dpanel-${tabName}`));
}

function renderAtsGapBox(outreach) {
  const cov = outreach?.atsCoverage;
  if (!cov || (!cov.totalJobSkills && !cov.missing?.length)) return '';
  const pct = cov.coveragePct;
  const missingList = cov.missing || [];
  return `
    <div class="ats-gap-card">
      <div class="ats-gap-head">
        <strong>Resume ATS Keyword Match</strong>
        <span class="mono" style="font-weight:600;">${pct !== null ? `${pct}% (${cov.matchedCount}/${cov.totalJobSkills} JD skills)` : `${cov.matchedCount} matched`}</span>
      </div>
      ${pct !== null ? `<div class="bar-track" style="margin-bottom:8px;"><div class="bar-fill" style="width:${pct}%"></div></div>` : ''}
      ${
        missingList.length > 0
          ? `<div style="display:flex; justify-content:space-between; align-items:center; gap:8px; flex-wrap:wrap;">
              <span class="muted small">Missing from profile: <strong>${esc(missingList.slice(0, 6).join(', '))}</strong></span>
              <button type="button" class="btn-link" id="btn-copy-missing-kw">Copy missing keywords</button>
            </div>`
          : '<span class="muted small">Your profile covers every detected skill in this job post.</span>'
      }
    </div>`;
}

function renderOutreachPanel(job, outreach, initialDraft = 'coldEmail') {
  const container = $('#d-outreach-content');
  if (!container) return;
  const kit = outreach || {};
  const drafts = kit.drafts || {};
  const contacts = (job.contacts || []).filter((c) => c.kind !== 'web');
  const referralLinks = kit.referralLinks || [];
  const prep = kit.interviewPrep || [];

  container.innerHTML = `
    ${
      kit.jobId
        ? `<div class="outreach-section" style="padding:10px 14px; display:flex; align-items:center; justify-content:space-between; gap:8px;">
            <span class="small muted">Job / Requisition ID: <strong class="mono" style="color:var(--ink-1);">${esc(kit.jobId)}</strong></span>
            <button type="button" class="btn btn-secondary btn-sm" id="btn-copy-job-id">Copy ID</button>
          </div>`
        : ''
    }

    ${
      contacts.length
        ? `<div class="outreach-section">
            <div class="outreach-section-head">
              <h4>Direct Contacts (${contacts.length})</h4>
              ${kit.directEmail ? `<button type="button" class="btn-link" id="btn-copy-direct-email">Copy ${esc(kit.directEmail)}</button>` : ''}
            </div>
            <ul style="list-style:none; padding:0; margin:0;">
              ${contacts
                .map((c) => {
                  const isEmail = c.kind === 'email' || /^mailto:/i.test(c.url || '');
                  const rawEmail = isEmail ? String(c.url || c.name || '').replace(/^mailto:/i, '') : '';
                  return `<li style="display:flex; justify-content:space-between; align-items:center; gap:8px; padding:4px 0; font-size:0.82rem;">
                    <span><strong>${esc(c.name)}</strong>${c.role ? ` <span class="muted">· ${esc(c.role)}</span>` : ''}</span>
                    <span style="display:inline-flex; gap:10px;">
                      ${rawEmail ? `<button type="button" class="btn-link copy-email-btn" data-email="${esc(rawEmail)}">Copy</button>` : ''}
                      ${c.url ? `<a href="${esc(c.url)}" target="_blank" rel="noopener noreferrer">Open ↗</a>` : ''}
                    </span>
                  </li>`;
                })
                .join('')}
            </ul>
          </div>`
        : ''
    }

    <div class="outreach-section">
      <div class="outreach-section-head">
        <h4>Find Referrers &amp; Hiring Team</h4>
        <span class="muted small">LinkedIn People Search</span>
      </div>
      <div class="referral-links-grid">
        ${referralLinks
          .map(
            (l) => `
          <a class="referral-link-card" href="${esc(l.url)}" target="_blank" rel="noopener noreferrer">
            ${esc(l.label)} ↗
            <span>${esc(l.hint)}</span>
          </a>`
          )
          .join('')}
      </div>
    </div>

    <div class="outreach-section">
      <div class="outreach-section-head">
        <h4>Personalized Outreach Drafts</h4>
        <span class="muted small">Tailored from your Profile &amp; Resume</span>
      </div>
      <div class="draft-tabs" id="outreach-draft-tabs">
        <button type="button" class="draft-tab-btn ${initialDraft === 'coldEmail' ? 'active' : ''}" data-draft="coldEmail">Founder / HM Email</button>
        <button type="button" class="draft-tab-btn ${initialDraft === 'referralDm' ? 'active' : ''}" data-draft="referralDm">Referral DM</button>
        <button type="button" class="draft-tab-btn ${initialDraft === 'followUp' ? 'active' : ''}" data-draft="followUp">Follow-Up</button>
      </div>
      <input type="text" id="outreach-subject" class="outreach-subject" placeholder="Subject line" />
      <textarea id="outreach-body" class="outreach-body" rows="8"></textarea>
      <div class="btn-row" style="margin-top:10px;">
        <button type="button" class="btn btn-primary btn-sm" id="btn-copy-draft">Copy Draft</button>
        <a class="btn btn-secondary btn-sm" id="btn-open-mailto" href="#" target="_blank" rel="noopener noreferrer">Open in Email ↗</a>
      </div>
    </div>

    ${
      prep.length
        ? `<div class="outreach-section">
            <div class="outreach-section-head">
              <h4>Role-Specific Interview Prep</h4>
              <span class="muted small">${prep.length} focus areas</span>
            </div>
            <ul class="prep-list">
              ${prep.map((tip) => `<li>${esc(tip)}</li>`).join('')}
            </ul>
          </div>`
        : ''
    }
  `;

  let activeKey = initialDraft;
  const syncDraftFields = (key) => {
    activeKey = key;
    const d = drafts[key] || { subject: '', body: '' };
    const subjEl = $('#outreach-subject');
    const bodyEl = $('#outreach-body');
    const mailtoEl = $('#btn-open-mailto');
    if (subjEl) {
      subjEl.value = d.subject || '';
      subjEl.classList.toggle('hidden', key === 'referralDm');
    }
    if (bodyEl) bodyEl.value = d.body || '';
    const updateMailto = () => {
      if (!mailtoEl) return;
      const to = kit.directEmail || '';
      const subj = subjEl?.value || '';
      const body = bodyEl?.value || '';
      mailtoEl.href = `mailto:${encodeURIComponent(to)}?subject=${encodeURIComponent(subj)}&body=${encodeURIComponent(body)}`;
      mailtoEl.classList.toggle('hidden', key === 'referralDm');
    };
    updateMailto();
    if (subjEl) subjEl.oninput = updateMailto;
    if (bodyEl) bodyEl.oninput = updateMailto;
    container.querySelectorAll('.draft-tab-btn').forEach((b) => b.classList.toggle('active', b.dataset.draft === key));
  };

  syncDraftFields(activeKey);

  container.querySelectorAll('.draft-tab-btn').forEach((btn) => {
    btn.addEventListener('click', () => syncDraftFields(btn.dataset.draft));
  });
  $('#btn-copy-job-id')?.addEventListener('click', () => copyText(kit.jobId, `Copied Job ID: ${kit.jobId}`));
  $('#btn-copy-direct-email')?.addEventListener('click', () => copyText(kit.directEmail, `Copied ${kit.directEmail}`));
  container.querySelectorAll('.copy-email-btn').forEach((btn) => {
    btn.addEventListener('click', () => copyText(btn.dataset.email, `Copied ${btn.dataset.email}`));
  });
  $('#btn-copy-draft')?.addEventListener('click', () => {
    const subj = $('#outreach-subject')?.classList.contains('hidden') ? '' : $('#outreach-subject')?.value || '';
    const body = $('#outreach-body')?.value || '';
    const full = subj ? `Subject: ${subj}\n\n${body}` : body;
    copyText(full, 'Outreach draft copied');
  });
}

async function openJobDrawer(jobId, { tab = 'overview', draft = 'coldEmail' } = {}) {
  state.activeJobId = jobId;
  markJobSeen(jobId);
  const idx = state.jobs.findIndex((j) => j.id === jobId);
  if (idx >= 0) {
    state.focusedIndex = idx;
    $$('.job-row').forEach((r, i) => r.classList.toggle('focused', i === idx));
  }
  updateInspectorNavButtons();

  const data = await api(`/api/jobs/${encodeURIComponent(jobId)}`);
  const { job, outreach } = data;
  state.activeJobData = { job, outreach };
  const locTier = detectJobPriorityTier(job);
  const fit = fitTierMeta(job.match_score);
  const ageDays = getJobAgeDays(job);

  $('#d-source-badge').textContent =
    Array.isArray(job.also_on) && job.also_on.length
      ? `${fmtSourceLabel(job.source_type)} (+${job.also_on.map((x) => x.label).join(', ')})`
      : fmtSourceLabel(job.source_type);
  $('#d-company').textContent = job.company;
  $('#d-title').textContent = job.title;
  $('#d-apply-link').href = job.apply_url;
  $('#d-status-select').value = job.status || 'new';
  $('#d-notes-input').value = job.user_notes || '';
  $('#d-notes-status').textContent = '';

  const markAppliedBtn = $('#btn-mark-applied');
  if (markAppliedBtn) {
    markAppliedBtn.textContent = job.status === 'applied' ? 'Applied ✓' : 'Mark Applied';
  }

  $('#d-contacts').innerHTML = renderContactsBox(job.contacts || []);
  $('#btn-jump-outreach')?.addEventListener('click', () => switchDrawerTab('outreach'));
  $('#d-contacts').querySelectorAll('.copy-email-btn').forEach((btn) => {
    btn.addEventListener('click', () => copyText(btn.dataset.email, `Copied ${btn.dataset.email}`));
  });

  const stipendPill = fmtStipendPill(job);
  const spec = job.match_breakdown?.specialization;
  $('#d-meta-row').innerHTML = `
    <span class="tag-pill ${fit.cls}">${esc(fit.label)} · ${job.match_score}%</span>
    ${job.is_direct_ats ? '<span class="tag-pill direct-ats">Company site</span>' : ''}
    ${renderPriorityPill(locTier)}
    ${renderRolePill(job.seniority)}
    ${spec && SPEC_LABELS[spec] ? `<span class="tag-pill">${esc(SPEC_LABELS[spec])}</span>` : ''}
    <span class="tag-pill">${esc(job.location || 'Unspecified')}</span>
    ${stipendPill}
    ${deadlinePill(job)}
    ${ageDays > 20 ? `<span class="tag-pill stale-pill">${ageDays}d old · Verify open</span>` : `<span class="tag-pill mono">${timeAgo(job.posted_at || job.first_seen_at)}</span>`}
  `;

  const dims = job.match_breakdown?.dimensions || {};
  const dimItems = [
    ['Title & Level', dims.title],
    ['Skills & Stack', dims.skills],
    ['Location Priority', dims.location],
    ['Compensation', dims.salary],
    ['Experience Fit', dims.experience],
  ];

  $('#d-match-panel').innerHTML = `
    <div style="display:flex; justify-content:space-between; align-items:center; margin-bottom:10px;">
      <strong style="font-size:0.86rem;">Match Breakdown</strong>
      <span class="mono" style="font-size:0.86rem; font-weight:600;">${job.match_score} / 100 · ${esc(fit.label)}</span>
    </div>
    ${dimItems
      .map(([label, d]) => {
        const earned = d?.earned ?? 0;
        const max = d?.max ?? 1;
        const pct = Math.min(100, Math.round((earned / Math.max(1, max)) * 100));
        return `
          <div class="match-dim-row">
            <span class="muted">${esc(label)}</span>
            <div class="bar-track"><div class="bar-fill" style="width:${pct}%"></div></div>
            <span class="bar-val mono">${earned}/${max}</span>
          </div>`;
      })
      .join('')}
  `;

  const atsGapEl = $('#d-ats-gap');
  if (atsGapEl) {
    atsGapEl.innerHTML = renderAtsGapBox(outreach);
    $('#btn-copy-missing-kw')?.addEventListener('click', () => {
      const kws = (outreach?.atsCoverage?.missing || []).join(', ');
      if (kws) copyText(kws, 'Missing JD keywords copied');
    });
  }

  const mp = job.match_breakdown?.matchedPrimary || [];
  const ms = job.match_breakdown?.matchedSecondary || [];
  const miss = job.match_breakdown?.missingJobSkills || [];
  $('#d-skills-compare').innerHTML = `
    <div class="skills-row" style="margin-bottom:10px;">
      ${mp.map((s) => `<span class="skill-chip matched">${esc(s)}</span>`).join('')}
      ${ms.map((s) => `<span class="skill-chip matched">${esc(s)}</span>`).join('')}
      ${miss.map((s) => `<span class="skill-chip">${esc(s)}</span>`).join('')}
    </div>
  `;

  const gf = (job.green_flags || []).map((f) => `<span class="tag-pill accent-pill"><span class="dot accent"></span>${esc(f)}</span>`).join('');
  const rf = (job.red_flags || []).map((f) => `<span class="tag-pill"><span class="dot muted"></span>${esc(f)}</span>`).join('');
  $('#d-flags-row').innerHTML = `<div style="display:flex; flex-wrap:wrap; gap:6px;">${gf}${rf}</div>`;

  $('#d-description').innerHTML = job.description_html || `<p>${esc(job.description_text || 'No description provided.')}</p>`;

  renderOutreachPanel(job, outreach, draft);
  switchDrawerTab(tab);

  document.body.classList.toggle('inspector-split', ['feed', 'fresh', 'startups', 'internshala'].includes(state.tab));
  $('#drawer-backdrop').classList.remove('hidden');
  $('#job-drawer').classList.remove('hidden');
}

function closeDrawer() {
  state.activeJobId = null;
  state.activeJobData = null;
  document.body.classList.remove('inspector-split');
  $('#drawer-backdrop').classList.add('hidden');
  $('#job-drawer').classList.add('hidden');
}

const CRM_STAGES = [
  { key: 'saved', label: 'Saved' },
  { key: 'applied', label: 'Applied' },
  { key: 'screen', label: 'Screen' },
  { key: 'interview', label: 'Interview' },
  { key: 'offer', label: 'Offer' },
  { key: 'rejected', label: 'Rejected' },
];

async function loadCrmBoard() {
  const data = await api('/api/jobs?seniority=all&roleCategory=all&locationPriority=all&status=saved,applied,screen,interview,offer,rejected&limit=200&hideDismissed=false');
  const jobs = data.jobs || [];
  const board = $('#kanban-board');

  board.classList.toggle('is-empty', jobs.length === 0);
  if (jobs.length === 0) {
    board.innerHTML = `
      <div class="empty-state">
        <h3>No applications yet</h3>
        <p>Save a role from the Feed, or open one and press Mark Applied. It then moves through Saved, Applied, Screen, Interview and Offer here, and you get a follow-up reminder 5 days after applying.</p>
        <button class="btn btn-primary" type="button" id="crm-empty-feed">Find roles to save</button>
      </div>`;
    $('#crm-empty-feed').addEventListener('click', () => switchTab('feed'));
    return;
  }

  board.innerHTML = CRM_STAGES.map((stage) => {
    const colJobs = jobs.filter((j) => j.status === stage.key);
    return `
      <div class="kanban-col">
        <div class="kanban-col-head">
          <span>${esc(stage.label)}</span>
          <span class="nav-badge mono">${colJobs.length}</span>
        </div>
        <div class="kanban-cards">
          ${
            colJobs.length === 0
              ? '<div class="muted small">Empty</div>'
              : colJobs
                  .map((j) => {
                    const appliedDays =
                      j.status === 'applied' && j.applied_at
                        ? Math.floor((Date.now() - Date.parse(j.applied_at)) / 864e5)
                        : 0;
                    const needsFollowUp = j.status === 'applied' && appliedDays >= 5;
                    return `
                  <div class="kanban-card" data-job-id="${esc(j.id)}">
                    <div class="kanban-card-title">${esc(j.title)}</div>
                    <div class="kanban-card-sub">${esc(j.company)} · <span class="mono">${j.match_score}%</span></div>
                    ${
                      needsFollowUp
                        ? `<div class="kanban-followup mono">Follow up · ${appliedDays}d <button type="button" class="btn-link crm-followup-btn" data-id="${esc(j.id)}" style="margin-left:4px; font-size:0.68rem;">Draft →</button></div>`
                        : ''
                    }
                    <div style="display:flex; justify-content:space-between; align-items:center; gap:6px;">
                      <span class="badge-tag mono">${esc(fmtSourceLabel(j.source_type))}</span>
                      <select class="crm-move-select" data-id="${esc(j.id)}" style="width:auto; padding:3px 6px; font-size:0.73rem;">
                        ${CRM_STAGES.map((st) => `<option value="${st.key}" ${st.key === j.status ? 'selected' : ''}>${esc(st.label)}</option>`).join('')}
                        <option value="new">Back to Feed</option>
                      </select>
                    </div>
                  </div>`;
                  })
                  .join('')
          }
        </div>
      </div>`;
  }).join('');

  $$('.kanban-card').forEach((card) => {
    card.addEventListener('click', (e) => {
      if (e.target.closest('.crm-move-select, .crm-followup-btn')) return;
      openJobDrawer(card.dataset.jobId);
    });
  });

  $$('.crm-followup-btn').forEach((btn) => {
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      openJobDrawer(btn.dataset.id, { tab: 'outreach', draft: 'followUp' });
    });
  });

  $$('.crm-move-select').forEach((sel) => {
    sel.addEventListener('change', async () => {
      await api(`/api/jobs/${encodeURIComponent(sel.dataset.id)}`, {
        method: 'PATCH',
        body: JSON.stringify({ status: sel.value }),
      });
      toast(`Moved to ${sel.value}`);
      loadCrmBoard();
      loadJobs();
    });
  });
}

async function loadScraperConsole() {
  const [srcData, statusData, healthData, candData] = await Promise.all([
    api('/api/sources'),
    api('/api/scrape/status'),
    api('/api/sources/health').catch(() => ({ health: [] })),
    api('/api/sources/candidates').catch(() => ({ candidates: [] })),
  ]);
  const healthMap = new Map((healthData.health || []).map((h) => [h.id, h]));
  state.sources = (srcData.sources || []).map((s) => ({
    ...s,
    health: healthMap.get(s.id) || null,
  }));
  state.candidates = candData.candidates || [];

  $('#sched-enabled').checked = Boolean(statusData.schedulerEnabled);
  $('#sched-interval').value = String(statusData.intervalMins || 30);
  const unhealthyCount = (healthData.health || []).filter((h) => Number(h.error_streak || 0) > 0).length;
  $('#sched-meta').innerHTML = `
    <p class="muted small" style="margin-top:10px;">
      Due: <strong class="mono">${statusData.dueCount}</strong> sources ·
      State: <strong class="mono">${statusData.isRunning ? 'Running' : 'Idle'}</strong> ·
      Unhealthy: <strong class="mono">${unhealthyCount}</strong>
    </p>`;

  loadEmailSync();
  renderSourcesTable();
  renderCandidatesTable();
  renderLogsTable(statusData.recentLogs || []);
}

async function loadEmailSync() {
  const box = $('#email-sync-box');
  if (!box || box.contains(document.activeElement)) return; // don't wipe a half-typed form on refresh
  try {
    renderEmailSync(await api('/api/email-sync'));
  } catch (err) {
    box.textContent = `Couldn't load email settings: ${err.message}`;
  }
}

function renderEmailSync(st) {
  const box = $('#email-sync-box');
  if (st.configured) {
    const last = st.lastRunAt ? `Last checked ${timeAgo(st.lastRunAt)} ago, ${st.lastFound} role${st.lastFound === 1 ? '' : 's'} found.` : 'Not checked yet.';
    box.innerHTML = `
      <p class="small">Connected to <strong>${esc(st.user)}</strong>. <span class="muted">${esc(last)}</span></p>
      ${st.lastError ? `<p class="small form-error">Last check failed: ${esc(st.lastError)}</p>` : ''}
      <div class="btn-row">
        <button class="btn btn-secondary" type="button" id="email-sync-now">Check now</button>
        <button class="btn btn-ghost" type="button" id="email-sync-off">Disconnect</button>
      </div>`;
    $('#email-sync-now').addEventListener('click', () => triggerScrape('source', 'email-import'));
    $('#email-sync-off').addEventListener('click', async () => {
      renderEmailSync(await api('/api/email-sync', { method: 'DELETE' }));
      toast('Email disconnected and password removed');
    });
    return;
  }
  box.innerHTML = `
    <form id="email-sync-form" class="email-form">
      <label for="es-user">Email address</label>
      <input type="text" id="es-user" autocomplete="off" inputmode="email" placeholder="you@gmail.com" required />
      <label for="es-pass">App password</label>
      <input type="password" id="es-pass" autocomplete="off" placeholder="16 letters, not your normal password" required />
      <p class="muted small">Gmail: turn on 2-step verification, then <a href="https://myaccount.google.com/apppasswords" target="_blank" rel="noopener noreferrer">create an app password</a>. It's stored only in Jobby's database on this computer.</p>
      <details>
        <summary class="small">Not Gmail, or using a label?</summary>
        <label for="es-host">Mail server (IMAP)</label>
        <input type="text" id="es-host" value="${esc(st.host)}" />
        <label for="es-folder">Folder or label</label>
        <input type="text" id="es-folder" value="${esc(st.folder)}" />
      </details>
      <p class="small form-error hidden" id="es-error" role="alert"></p>
      <button class="btn btn-secondary" type="submit">Connect</button>
    </form>`;
  $('#email-sync-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const btn = e.target.querySelector('button[type="submit"]');
    const errEl = $('#es-error');
    errEl.classList.add('hidden');
    btn.disabled = true;
    btn.textContent = 'Checking sign-in…';
    try {
      const next = await api('/api/email-sync', {
        method: 'PUT',
        body: JSON.stringify({ user: $('#es-user').value, password: $('#es-pass').value, host: $('#es-host').value, folder: $('#es-folder').value }),
      });
      renderEmailSync(next);
      toast('Email connected. Checking for job alerts…');
      triggerScrape('source', 'email-import');
    } catch (err) {
      errEl.textContent = `Couldn't connect: ${err.message}`;
      errEl.classList.remove('hidden');
      btn.disabled = false;
      btn.textContent = 'Connect';
    }
  });
}

function renderCandidatesTable() {
  const tbody = $('#candidates-tbody');
  const countEl = $('#candidates-count');
  if (!tbody) return;
  const list = state.candidates || [];
  if (countEl) countEl.textContent = `${list.length} candidate${list.length === 1 ? '' : 's'}`;
  if (list.length === 0) {
    tbody.innerHTML = '<tr><td colspan="6" class="muted small">No ATS candidates discovered yet.</td></tr>';
    return;
  }
  tbody.innerHTML = list
    .map(
      (c) => `
      <tr>
        <td><strong>${esc(c.name)}</strong></td>
        <td><span class="badge-tag mono">${esc(c.type)} · ${esc(c.board_token)}</span></td>
        <td><span class="status-dot mono"><span class="dot ${c.status === 'approved' ? 'accent' : 'muted'}"></span>${esc(c.status)}</span></td>
        <td class="mono">${c.jobs_found || 0}</td>
        <td class="muted small mono">${esc(c.discovered_from || 'scan')}</td>
        <td>
          <div class="btn-row">
            ${c.status !== 'approved' ? `<button class="btn btn-secondary btn-sm cand-approve" data-id="${esc(c.id)}">Approve</button>` : ''}
            ${c.status !== 'disabled' ? `<button class="btn btn-ghost btn-sm cand-disable" data-id="${esc(c.id)}">Disable</button>` : ''}
          </div>
        </td>
      </tr>`
    )
    .join('');

  $$('.cand-approve').forEach((btn) => {
    btn.addEventListener('click', async () => {
      await api(`/api/sources/candidates/${encodeURIComponent(btn.dataset.id)}`, {
        method: 'PATCH',
        body: JSON.stringify({ action: 'approve', scrapeNow: true }),
      });
      toast('Discovered source approved & scraping');
      loadScraperConsole();
    });
  });

  $$('.cand-disable').forEach((btn) => {
    btn.addEventListener('click', async () => {
      await api(`/api/sources/candidates/${encodeURIComponent(btn.dataset.id)}`, {
        method: 'PATCH',
        body: JSON.stringify({ action: 'disable' }),
      });
      toast('Discovered source disabled');
      loadScraperConsole();
    });
  });
}

function renderSourcesTable() {
  const filterText = ($('#source-search')?.value || '').toLowerCase().trim();
  const filtered = state.sources.filter(
    (s) => !filterText || s.name.toLowerCase().includes(filterText) || s.type.toLowerCase().includes(filterText)
  );

  $('#sources-tbody').innerHTML = filtered
    .map((s) => {
      const streak = Number(s.health?.error_streak || 0);
      const healthBadge =
        streak >= 5 && !s.enabled
          ? '<span class="muted small mono">auto-disabled (5/5)</span>'
          : streak > 0
            ? `<span class="muted small mono">streak ${streak}/5</span>`
            : '';
      return `
      <tr>
        <td><input type="checkbox" class="src-toggle" data-id="${esc(s.id)}" ${s.enabled ? 'checked' : ''} style="width:auto;" /></td>
        <td><strong>${esc(s.name)}</strong><div class="muted small mono">${esc(s.config?.slug || s.config?.url || s.id)}</div></td>
        <td><span class="badge-tag mono">T${s.tier} · ${esc(s.type)}</span></td>
        <td class="mono">${s.total_active_jobs || 0}</td>
        <td class="muted small mono">${s.last_scraped_at ? timeAgo(s.last_scraped_at) : 'never'}</td>
        <td><span class="status-dot mono"><span class="dot ${s.last_status === 'success' ? 'accent' : 'muted'}"></span>${esc(s.last_status || 'pending')}</span> ${healthBadge}</td>
        <td class="muted small mono">${s.last_duration_ms ? `${s.last_duration_ms}ms` : '—'}</td>
        <td>
          <div class="btn-row">
            <button class="btn btn-secondary btn-sm src-run-one" data-id="${esc(s.id)}">Scrape</button>
            <button class="btn btn-ghost btn-sm src-delete" data-id="${esc(s.id)}">Remove</button>
          </div>
        </td>
      </tr>`;
    })
    .join('');

  $$('.src-toggle').forEach((cb) => {
    cb.addEventListener('change', async () => {
      await api(`/api/sources/${encodeURIComponent(cb.dataset.id)}`, {
        method: 'PATCH',
        body: JSON.stringify({ enabled: cb.checked }),
      });
      toast(`Source ${cb.checked ? 'enabled' : 'paused'}`);
    });
  });

  $$('.src-run-one').forEach((btn) => {
    btn.addEventListener('click', () => triggerScrape('source', btn.dataset.id));
  });

  $$('.src-delete').forEach((btn) => {
    btn.addEventListener('click', async () => {
      await api(`/api/sources/${encodeURIComponent(btn.dataset.id)}`, { method: 'DELETE' });
      toast('Source removed');
      loadScraperConsole();
      loadJobs();
    });
  });
}

function renderLogsTable(logs) {
  $('#logs-tbody').innerHTML = logs
    .map(
      (l) => `
      <tr>
        <td class="muted small mono">${timeAgo(l.finished_at)}</td>
        <td><strong>${esc(l.source_name)}</strong></td>
        <td><span class="status-dot mono"><span class="dot ${l.status === 'success' ? 'accent' : 'muted'}"></span>${esc(l.status)}</span></td>
        <td class="mono">${l.fetched_count}</td>
        <td class="mono">${l.new_count}</td>
        <td class="mono">${l.updated_count}</td>
        <td class="muted small mono">${l.duration_ms}ms</td>
        <td class="muted small">${esc(l.error_message || 'OK')}</td>
      </tr>`
    )
    .join('');
}

async function triggerScrape(mode = 'all', sourceId = null) {
  try {
    const res = await api('/api/scrape/run', {
      method: 'POST',
      body: JSON.stringify({ mode, sourceId }),
    });
    if (res.status === 'already_running') {
      toast('Scrape cycle already running');
    } else {
      toast('Scrape started');
    }
  } catch (err) {
    toast(err.message);
  }
}

const PROFILE_PRESETS = {
  student_swe: {
    headline: 'Final-Year CS Student · Intern & Fresher SWE / Full-Stack',
    target_titles: ['Software Engineer Intern', 'Software Engineer', 'Software Development Engineer', 'SDE 1', 'New Grad Software Engineer', 'Full-Stack Engineer', 'Product Engineer'],
    primary_skills: ['TypeScript', 'JavaScript', 'Python', 'React', 'Next.js', 'Node.js', 'PostgreSQL', 'Docker', 'AWS'],
    secondary_skills: ['Go', 'Redis', 'GraphQL', 'Tailwind CSS', 'FastAPI', 'LLMs', 'CI/CD'],
    preferred_seniority: ['intern', 'junior'],
    preferred_locations: ['Bangalore', 'Bengaluru', 'Remote', 'India'],
    experience_years: 0.5,
    min_salary: 0,
  },
  student_ai: {
    headline: 'Final-Year CS Student · AI / ML Intern & Applied Research Grad',
    target_titles: ['AI Engineer Intern', 'Machine Learning Intern', 'AI Engineer', 'Machine Learning Engineer', 'Applied AI Engineer', 'Research Intern', 'Software Engineer Intern'],
    primary_skills: ['Python', 'PyTorch', 'LLMs', 'RAG', 'AI Agents', 'OpenAI API', 'LangChain', 'FastAPI', 'PostgreSQL'],
    secondary_skills: ['Docker', 'Kubernetes', 'Hugging Face', 'TypeScript', 'Pandas/NumPy', 'TensorFlow', 'AWS'],
    preferred_seniority: ['intern', 'junior'],
    preferred_locations: ['Bangalore', 'Bengaluru', 'Remote', 'India'],
    experience_years: 0.5,
    min_salary: 0,
  },
  student_backend: {
    headline: 'Final-Year CS Student · Backend & Distributed Systems Intern / SDE-1',
    target_titles: ['Backend Engineer Intern', 'Software Engineer Intern', 'Backend Engineer', 'SDE 1', 'Systems Engineer', 'Platform Engineer'],
    primary_skills: ['Go', 'Python', 'Java', 'PostgreSQL', 'Docker', 'Kubernetes', 'Redis', 'AWS', 'REST APIs'],
    secondary_skills: ['Kafka', 'gRPC', 'Microservices', 'Distributed Systems', 'Terraform', 'Linux', 'TypeScript'],
    preferred_seniority: ['intern', 'junior'],
    preferred_locations: ['Bangalore', 'Bengaluru', 'Remote', 'India'],
    experience_years: 0.5,
    min_salary: 0,
  },
};

function populateProfileForm(p) {
  state.profile = p;
  $('#prof-name').value = p.name || '';
  $('#prof-yoe').value = p.experience_years ?? 0.5;
  $('#prof-headline').value = p.headline || '';
  $('#prof-resume').value = p.resume_text || '';
  $('#prof-titles').value = (p.target_titles || []).join(', ');
  $('#prof-primary-skills').value = (p.primary_skills || []).join(', ');
  $('#prof-secondary-skills').value = (p.secondary_skills || []).join(', ');
  $('#prof-min-salary').value = p.min_salary ?? 0;
  $('#prof-locations').value = (p.preferred_locations || []).join(', ');
  $('#prof-target-companies').value = (p.target_companies || []).join(', ');
  $('#prof-excluded-skills').value = (p.excluded_skills || []).join(', ');
  $('#prof-visa').checked = Boolean(p.require_visa);

  $$('#prof-work-modes input').forEach((cb) => {
    cb.checked = (p.work_modes || []).includes(cb.value);
  });
  $$('#prof-seniority input').forEach((cb) => {
    cb.checked = (p.preferred_seniority || []).includes(cb.value);
  });

  const w = p.weights || { title: 30, skills: 35, location: 15, salary: 10, experience: 10 };
  $('#w-title').value = w.title;
  $('#w-title-v').textContent = w.title;
  $('#w-skills').value = w.skills;
  $('#w-skills-v').textContent = w.skills;
  $('#w-location').value = w.location;
  $('#w-location-v').textContent = w.location;
  $('#w-salary').value = w.salary;
  $('#w-salary-v').textContent = w.salary;
  $('#w-exp').value = w.experience;
  $('#w-exp-v').textContent = w.experience;
}

async function loadProfile() {
  const data = await api('/api/profile');
  populateProfileForm(data.profile);
}

function splitCsv(str) {
  return String(str || '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
}

async function saveProfile() {
  const payload = {
    name: $('#prof-name').value.trim(),
    experience_years: Number($('#prof-yoe').value || 0),
    headline: $('#prof-headline').value.trim(),
    resume_text: $('#prof-resume').value,
    target_titles: splitCsv($('#prof-titles').value),
    primary_skills: splitCsv($('#prof-primary-skills').value),
    secondary_skills: splitCsv($('#prof-secondary-skills').value),
    min_salary: Number($('#prof-min-salary').value || 0),
    preferred_locations: splitCsv($('#prof-locations').value),
    target_companies: splitCsv($('#prof-target-companies').value),
    excluded_skills: splitCsv($('#prof-excluded-skills').value),
    require_visa: $('#prof-visa').checked,
    work_modes: $$('#prof-work-modes input:checked').map((c) => c.value),
    preferred_seniority: $$('#prof-seniority input:checked').map((c) => c.value),
    weights: {
      title: Number($('#w-title').value),
      skills: Number($('#w-skills').value),
      location: Number($('#w-location').value),
      salary: Number($('#w-salary').value),
      experience: Number($('#w-exp').value),
    },
  };

  const data = await api('/api/profile', {
    method: 'PUT',
    body: JSON.stringify(payload),
  });
  populateProfileForm(data.profile);
  toast('Profile saved & re-scored');
  invalidatePageCache();
  loadJobs();
}

function connectSse() {
  const evtSource = new EventSource('/api/events');
  evtSource.onmessage = (event) => {
    try {
      const payload = JSON.parse(event.data);
      handleSseEvent(payload);
    } catch {
      // Ignore malformed SSE
    }
  };
}

function handleSseEvent(evt) {
  const banner = $('#live-banner');
  const dot = $('#daemon-dot');
  const label = $('#daemon-label');

  if (evt.type === 'connected') {
    const st = evt.data;
    dot.className = `status-led ${st.isRunning ? 'running' : st.schedulerEnabled ? '' : 'off'}`;
    label.textContent = st.isRunning
      ? 'Syncing...'
      : st.schedulerEnabled
        ? `Auto · ${st.intervalMins}m`
        : 'Paused';
  }

  if (evt.type === 'scrape:start') {
    banner.classList.remove('hidden');
    dot.className = 'status-led running';
    label.textContent = 'Syncing...';
    $('#live-banner-text').textContent = `Scraping ${evt.data.total} sources...`;
    $('#live-banner-stats').textContent = `0 / ${evt.data.total}`;
    $('#live-progress-fill').style.width = '2%';
  }

  if (evt.type === 'scrape:source_done') {
    const { result, progress } = evt.data;
    const pct = Math.round((progress.completed / Math.max(1, progress.total)) * 100);
    banner.classList.remove('hidden');
    $('#live-banner-text').textContent = `${result.name}: ${result.fetched} fetched, ${result.newCount} new`;
    $('#live-banner-stats').textContent = `${progress.completed} / ${progress.total}`;
    $('#live-progress-fill').style.width = `${pct}%`;
  }

  if (evt.type === 'scrape:complete') {
    loadManualChecks();
    banner.classList.add('hidden');
    dot.className = 'status-led';
    label.textContent = 'Synced';
    toast(`Scrape finished: ${evt.data.newJobs} new, ${evt.data.updatedJobs} updated`);
    invalidatePageCache();
    loadJobs();
    refreshSkillCloud();
    if (state.tab === 'fresh') loadFreshJobs();
    if (state.tab === 'startups') loadStartupJobs();
    if (state.tab === 'internshala') loadInternshalaJobs();
    if (state.tab === 'scraper') loadScraperConsole();
  }

  if (evt.type === 'ingest:complete' || evt.type === 'import:complete') {
    if (evt.newCount > 0) {
      toast(`+${evt.newCount} new job${evt.newCount === 1 ? '' : 's'} added — check Fresh Drops`);
    }
    invalidatePageCache();
    loadJobs();
    if (state.tab === 'fresh') loadFreshJobs();
    if (state.tab === 'internshala') loadInternshalaJobs();
  }

  if (evt.type === 'jobs:high_match') {
    showJobAlert(evt.data);
    invalidatePageCache();
  }

  if (evt.type === 'scheduler:updated') {
    dot.className = `status-led ${evt.data.enabled ? '' : 'off'}`;
    label.textContent = evt.data.enabled ? `Auto · ${evt.data.intervalMins}m` : 'Paused';
  }
}

function bindEvents() {
  $$('.nav-tab').forEach((btn) => {
    btn.addEventListener('click', () => switchTab(btn.dataset.tab));
  });

  $('#btn-theme-toggle').addEventListener('click', () => {
    const html = document.documentElement;
    const nextTheme = html.dataset.theme === 'dark' ? 'light' : 'dark';
    html.dataset.theme = nextTheme;
    try {
      localStorage.setItem('jobby_theme', nextTheme);
    } catch {}
  });

  $('#btn-global-scrape').addEventListener('click', () => triggerScrape('all'));
  $('#btn-scrape-all-2').addEventListener('click', () => triggerScrape('all'));
  $('#btn-scrape-ats').addEventListener('click', () => triggerScrape('ats'));
  $('#btn-scrape-aggs').addEventListener('click', () => triggerScrape('aggregators'));

  $$('#bento-role-scope .seg-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.filters.seniority = btn.dataset.seniority;
      state.filters.offset = 0;
      syncRoleScopeUI(btn.dataset.seniority);
      loadJobs();
    });
  });

  $$('#bento-loc-priority .seg-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.filters.locationPriority = btn.dataset.loc;
      if (btn.dataset.loc === 'global' || btn.dataset.loc === 'remote') {
        state.filters.city = '';
        if ($('#f-city')) $('#f-city').value = '';
      }
      state.filters.offset = 0;
      syncLocationPriorityUI(btn.dataset.loc);
      loadJobs();
    });
  });

  $('#f-city')?.addEventListener('change', (e) => {
    state.filters.city = e.target.value;
    if (state.filters.city && state.filters.locationPriority === 'global') {
      state.filters.locationPriority = '';
      syncLocationPriorityUI('');
    }
    state.filters.offset = 0;
    loadJobs();
  });

  let searchTimer = null;
  $('#f-search').addEventListener('input', (e) => {
    clearTimeout(searchTimer);
    searchTimer = setTimeout(() => {
      state.filters.q = e.target.value;
      state.filters.offset = 0;
      loadJobs();
    }, 250);
  });

  // Quick Intent Toggle Pills
  $('#qf-direct-ats')?.addEventListener('click', () => {
    state.filters.directOnly = !state.filters.directOnly;
    state.filters.offset = 0;
    loadJobs();
  });

  $('#qf-fresh20')?.addEventListener('click', () => {
    state.filters.maxAgeDays = state.filters.maxAgeDays === 20 ? 0 : 20;
    if ($('#f-max-age')) $('#f-max-age').value = String(state.filters.maxAgeDays);
    state.filters.offset = 0;
    loadJobs();
  });

  $('#sum-high').addEventListener('click', () => $('#qf-high-fit').click());
  $('#sum-new').addEventListener('click', () => switchTab('fresh'));
  $('#sum-closing').addEventListener('click', () => {
    $('#f-sort').value = 'deadline';
    $('#f-sort').dispatchEvent(new Event('change'));
  });
  $('#btn-filters-toggle').addEventListener('click', (e) => {
    const open = document.body.classList.toggle('filters-open');
    e.currentTarget.setAttribute('aria-expanded', String(open));
  });

  $('#qf-high-fit').addEventListener('click', () => {
    state.filters.minScore = state.filters.minScore >= 80 ? 0 : 80;
    $('#f-min-score').value = String(state.filters.minScore);
    $('#f-min-score-val').textContent = `${state.filters.minScore}%`;
    state.filters.offset = 0;
    loadJobs();
  });

  $('#qf-contacts')?.addEventListener('click', () => {
    state.filters.hasContacts = !state.filters.hasContacts;
    state.filters.offset = 0;
    loadJobs();
  });

  $('#qf-disclosed').addEventListener('click', () => {
    state.filters.hasSalaryOnly = !state.filters.hasSalaryOnly;
    state.filters.offset = 0;
    loadJobs();
  });

  $('#qf-saved').addEventListener('click', () => {
    state.filters.savedOnly = !state.filters.savedOnly;
    state.filters.offset = 0;
    loadJobs();
  });

  $('#btn-jump-internshala')?.addEventListener('click', () => switchTab('internshala'));

  // Power-User Home-Row Keyboard Triage (Superhuman / Linear style)
  document.addEventListener('keydown', async (e) => {
    const tag = (document.activeElement?.tagName || '').toUpperCase();
    const isTyping = tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT';

    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
      e.preventDefault();
      if (state.tab !== 'feed') switchTab('feed');
      $('#f-search')?.focus();
      return;
    }

    if (e.key === 'Escape') {
      if (isTyping) {
        document.activeElement.blur();
      } else if (state.activeJobId) {
        closeDrawer();
      }
      return;
    }

    if (isTyping) return;

    if (e.key === '/') {
      e.preventDefault();
      if (state.tab !== 'feed') switchTab('feed');
      $('#f-search')?.focus();
      return;
    }

    if (state.tab !== 'feed') return;

    const k = e.key.toLowerCase();
    if (k === 'j' || e.key === 'ArrowDown') {
      e.preventDefault();
      setFocusedIndex(state.focusedIndex + 1, { openIfInspectorOpen: true });
    } else if (k === 'k' || e.key === 'ArrowUp') {
      e.preventDefault();
      setFocusedIndex(state.focusedIndex - 1, { openIfInspectorOpen: true });
    } else if (e.key === 'Enter' || e.key === ' ') {
      const focusedJob = state.jobs[state.focusedIndex];
      if (!focusedJob) return;
      e.preventDefault();
      if (state.activeJobId === focusedJob.id) {
        closeDrawer();
      } else {
        openJobDrawer(focusedJob.id);
      }
    } else if (k === 's') {
      const focusedJob = state.jobs[state.focusedIndex];
      if (focusedJob) {
        e.preventDefault();
        await optimisticToggleSave(focusedJob.id);
      }
    } else if (k === 'x' || e.key === 'Backspace') {
      const focusedJob = state.jobs[state.focusedIndex];
      if (focusedJob) {
        e.preventDefault();
        await optimisticDismissJob(focusedJob.id);
      }
    } else if (k === 'a') {
      const focusedJob = state.jobs[state.focusedIndex];
      if (focusedJob?.apply_url) {
        e.preventDefault();
        window.open(focusedJob.apply_url, '_blank', 'noopener,noreferrer');
      }
    } else if (k === 'z' && state.lastUndo) {
      e.preventDefault();
      const fn = state.lastUndo;
      state.lastUndo = null;
      await fn();
    } else if (state.activeJobId && ['1', '2', '3'].includes(e.key)) {
      const map = { '1': 'overview', '2': 'outreach', '3': 'notes' };
      switchDrawerTab(map[e.key]);
    }
  });

  $('#f-min-score').addEventListener('input', (e) => {
    $('#f-min-score-val').textContent = `${e.target.value}%`;
  });
  $('#f-min-score').addEventListener('change', (e) => {
    state.filters.minScore = Number(e.target.value);
    state.filters.offset = 0;
    loadJobs();
  });

  $$('#f-work-mode .pill').forEach((pill) => {
    pill.addEventListener('click', () => {
      $$('#f-work-mode .pill').forEach((p) => p.classList.remove('active'));
      pill.classList.add('active');
      state.filters.workMode = pill.dataset.value;
      state.filters.offset = 0;
      loadJobs();
    });
  });

  $('#f-seniority').addEventListener('change', (e) => {
    state.filters.seniority = e.target.value;
    state.filters.offset = 0;
    syncRoleScopeUI(e.target.value);
    loadJobs();
  });
  $('#f-role-category')?.addEventListener('change', (e) => {
    state.filters.roleCategory = e.target.value;
    state.filters.offset = 0;
    loadJobs();
  });
  $('#f-batch')?.addEventListener('change', (e) => {
    state.filters.batch = e.target.value;
    state.filters.offset = 0;
    loadJobs();
  });
  $('#f-source-trigger')?.addEventListener('click', (e) => {
    e.stopPropagation();
    const menu = $('#f-source-menu');
    const trigger = $('#f-source-trigger');
    const open = menu.classList.toggle('hidden');
    trigger.setAttribute('aria-expanded', String(!open));
    if (!open) $('#f-source-search')?.focus();
  });
  $('#f-source-menu')?.addEventListener('click', (e) => e.stopPropagation());
  document.addEventListener('click', () => {
    const menu = $('#f-source-menu');
    const trigger = $('#f-source-trigger');
    if (menu && !menu.classList.contains('hidden')) {
      menu.classList.add('hidden');
      trigger?.setAttribute('aria-expanded', 'false');
    }
  });
  $('#f-source-search')?.addEventListener('input', renderSourceMultiSelect);
  $('#f-source-all')?.addEventListener('click', () => {
    state.filters.sourceMode = 'all';
    state.filters.includedSources = [];
    state.filters.excludedSources = [];
    state.filters.offset = 0;
    renderSourceMultiSelect();
    loadJobs();
  });
  $('#f-source-clear')?.addEventListener('click', () => {
    state.filters.sourceMode = 'include';
    state.filters.includedSources = [];
    state.filters.excludedSources = [];
    state.filters.offset = 0;
    renderSourceMultiSelect();
    loadJobs();
  });
  $('#f-min-salary').addEventListener('change', (e) => {
    state.filters.minSalary = Number(e.target.value);
    state.filters.offset = 0;
    loadJobs();
  });
  $('#f-max-age').addEventListener('change', (e) => {
    state.filters.maxAgeDays = Number(e.target.value);
    state.filters.offset = 0;
    loadJobs();
  });
  $('#f-has-salary').addEventListener('change', (e) => {
    state.filters.hasSalaryOnly = e.target.checked;
    state.filters.offset = 0;
    loadJobs();
  });
  $('#f-visa').addEventListener('change', (e) => {
    state.filters.visaOnly = e.target.checked;
    state.filters.offset = 0;
    loadJobs();
  });
  $('#f-hide-dismissed').addEventListener('change', (e) => {
    state.filters.hideDismissed = e.target.checked;
    state.filters.offset = 0;
    loadJobs();
  });
  $('#f-sort').addEventListener('change', (e) => {
    state.filters.sortBy = e.target.value;
    state.filters.offset = 0;
    loadJobs();
  });
  $('#btn-reset-filters').addEventListener('click', resetFilters);

  $('#btn-prev-page').addEventListener('click', () => {
    goToPage(state.filters.offset - state.filters.limit);
  });
  $('#btn-next-page').addEventListener('click', () => {
    goToPage(state.filters.offset + state.filters.limit);
  });

  $('#btn-close-drawer').addEventListener('click', closeDrawer);
  $('#drawer-backdrop').addEventListener('click', closeDrawer);
  $('#btn-prev-job').addEventListener('click', () => {
    setFocusedIndex(state.focusedIndex - 1, { openIfInspectorOpen: true });
  });
  $('#btn-next-job').addEventListener('click', () => {
    setFocusedIndex(state.focusedIndex + 1, { openIfInspectorOpen: true });
  });

  $$('.drawer-tab').forEach((tab) => {
    tab.addEventListener('click', () => {
      $$('.drawer-tab').forEach((t) => t.classList.toggle('active', t === tab));
      $$('.drawer-subpanel').forEach((p) => p.classList.toggle('active', p.id === `dpanel-${tab.dataset.dtab}`));
    });
  });

  $('#d-status-select').addEventListener('change', async (e) => {
    if (!state.activeJobId) return;
    await api(`/api/jobs/${encodeURIComponent(state.activeJobId)}`, {
      method: 'PATCH',
      body: JSON.stringify({ status: e.target.value }),
    });
    if ($('#btn-mark-applied')) {
      $('#btn-mark-applied').textContent = e.target.value === 'applied' ? 'Applied ✓' : 'Mark Applied';
    }
    invalidatePageCache();
    toast(`Status: ${e.target.value}`);
    loadJobs();
    if (state.tab === 'crm') loadCrmBoard();
    if (state.tab === 'internshala') loadInternshalaJobs();
    if (state.tab === 'startups') loadStartupJobs();
  });

  $('#btn-mark-applied')?.addEventListener('click', async () => {
    if (!state.activeJobId) return;
    await api(`/api/jobs/${encodeURIComponent(state.activeJobId)}`, {
      method: 'PATCH',
      body: JSON.stringify({ status: 'applied' }),
    });
    $('#d-status-select').value = 'applied';
    $('#btn-mark-applied').textContent = 'Applied ✓';
    invalidatePageCache();
    toast('Marked as Applied — tracked in Pipeline');
    loadJobs();
    if (state.tab === 'crm') loadCrmBoard();
    if (state.tab === 'internshala') loadInternshalaJobs();
    if (state.tab === 'startups') loadStartupJobs();
  });

  $('#btn-block-company')?.addEventListener('click', async () => {
    const company = state.activeJobData?.job?.company;
    if (!company) return;
    try {
      const res = await api('/api/profile/block-company', {
        method: 'POST',
        body: JSON.stringify({ company }),
      });
      invalidatePageCache();
      closeDrawer();
      toast(`Blocked ${company} (${res.dismissedCount || 0} open roles hidden)`);
      loadJobs();
      if (state.tab === 'internshala') loadInternshalaJobs();
      if (state.tab === 'startups') loadStartupJobs();
      if (state.tab === 'fresh') loadFreshJobs();
    } catch (err) {
      toast(`Could not block company: ${err.message}`, 'error');
    }
  });

  $('#btn-save-notes').addEventListener('click', async () => {
    if (!state.activeJobId) return;
    await api(`/api/jobs/${encodeURIComponent(state.activeJobId)}`, {
      method: 'PATCH',
      body: JSON.stringify({ user_notes: $('#d-notes-input').value }),
    });
    $('#d-notes-status').textContent = 'Saved';
    toast('Notes saved');
  });

  $('#btn-refresh-crm').addEventListener('click', loadCrmBoard);
  $('#btn-export-crm-csv')?.addEventListener('click', () => {
    window.location.href = '/api/export/csv?scope=pipeline';
  });

  $('#btn-refresh-fresh')?.addEventListener('click', loadFreshJobs);
  $('#btn-refresh-startups')?.addEventListener('click', loadStartupJobs);
  $('#btn-export-startups-csv')?.addEventListener('click', () => {
    const st = state.startups;
    const qs = new URLSearchParams({
      scope: 'startups',
      locationPriority: st.locationPriority || '',
      sourceType: st.sourceType || '',
      q: st.q || '',
      hasContacts: st.hasContacts ? 'true' : 'false',
      status: st.untriagedOnly ? 'new' : '',
    });
    window.location.href = `/api/export/csv?${qs.toString()}`;
  });
  $$('#startups-loc-seg .seg-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      $$('#startups-loc-seg .seg-btn').forEach((b) => b.classList.toggle('active', b === btn));
      state.startups.locationPriority = btn.dataset.loc || '';
      loadStartupJobs();
    });
  });
  $$('#startups-source-seg .seg-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      $$('#startups-source-seg .seg-btn').forEach((b) => b.classList.toggle('active', b === btn));
      state.startups.sourceType = btn.dataset.src || '';
      loadStartupJobs();
    });
  });
  let startupSearchTimer = null;
  $('#startups-search')?.addEventListener('input', (e) => {
    clearTimeout(startupSearchTimer);
    startupSearchTimer = setTimeout(() => {
      state.startups.q = e.target.value;
      loadStartupJobs();
    }, 250);
  });
  $('#startups-contacts-only')?.addEventListener('change', (e) => {
    state.startups.hasContacts = e.target.checked;
    loadStartupJobs();
  });
  $('#startups-untriaged-only')?.addEventListener('change', (e) => {
    state.startups.untriagedOnly = e.target.checked;
    loadStartupJobs();
  });

  // Dedicated Internshala Tab Controls
  $('#btn-refresh-internshala')?.addEventListener('click', loadInternshalaJobs);
  $$('#internshala-scope-seg .seg-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      $$('#internshala-scope-seg .seg-btn').forEach((b) => b.classList.toggle('active', b === btn));
      state.internshala.seniority = btn.dataset.seniority || 'intern,junior';
      state.internshala.offset = 0;
      loadInternshalaJobs();
    });
  });
  $$('#internshala-loc-seg .seg-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      $$('#internshala-loc-seg .seg-btn').forEach((b) => b.classList.toggle('active', b === btn));
      state.internshala.locationPriority = btn.dataset.loc || '';
      state.internshala.offset = 0;
      loadInternshalaJobs();
    });
  });
  let internshalaSearchTimer = null;
  $('#internshala-search')?.addEventListener('input', (e) => {
    clearTimeout(internshalaSearchTimer);
    internshalaSearchTimer = setTimeout(() => {
      state.internshala.q = e.target.value;
      state.internshala.offset = 0;
      loadInternshalaJobs();
    }, 250);
  });
  $('#internshala-sort')?.addEventListener('change', (e) => {
    state.internshala.sortBy = e.target.value;
    state.internshala.offset = 0;
    loadInternshalaJobs();
  });
  $('#internshala-has-salary')?.addEventListener('change', (e) => {
    state.internshala.hasSalaryOnly = e.target.checked;
    state.internshala.offset = 0;
    loadInternshalaJobs();
  });
  $('#internshala-untriaged-only')?.addEventListener('change', (e) => {
    state.internshala.untriagedOnly = e.target.checked;
    state.internshala.offset = 0;
    loadInternshalaJobs();
  });
  $('#btn-internshala-prev')?.addEventListener('click', () => {
    state.internshala.offset = Math.max(0, state.internshala.offset - state.internshala.limit);
    loadInternshalaJobs();
  });
  $('#btn-internshala-next')?.addEventListener('click', () => {
    state.internshala.offset += state.internshala.limit;
    loadInternshalaJobs();
  });

  $('#btn-fresh-scrape')?.addEventListener('click', () => triggerScrape('all'));
  $$('#fresh-window-seg .seg-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      $$('#fresh-window-seg .seg-btn').forEach((b) => b.classList.toggle('active', b === btn));
      state.fresh.hours = Number(btn.dataset.hours || 24);
      loadFreshJobs();
    });
  });
  $$('#fresh-loc-seg .seg-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      $$('#fresh-loc-seg .seg-btn').forEach((b) => b.classList.toggle('active', b === btn));
      state.fresh.locationPriority = btn.dataset.loc || '';
      loadFreshJobs();
    });
  });
  $('#fresh-source-type')?.addEventListener('change', (e) => {
    state.fresh.sourceType = e.target.value;
    loadFreshJobs();
  });
  $('#fresh-untriaged-only')?.addEventListener('change', (e) => {
    state.fresh.untriagedOnly = e.target.checked;
    loadFreshJobs();
  });
  $('#fresh-include-internshala')?.addEventListener('change', (e) => {
    state.fresh.includeInternshala = e.target.checked;
    loadFreshJobs();
  });

  $('#btn-save-sched').addEventListener('click', async () => {
    await api('/api/scrape/schedule', {
      method: 'PUT',
      body: JSON.stringify({
        enabled: $('#sched-enabled').checked,
        intervalMins: Number($('#sched-interval').value),
      }),
    });
    toast('Schedule saved');
    loadScraperConsole();
  });

  $('#source-search').addEventListener('input', renderSourcesTable);

  $('#btn-add-source').addEventListener('click', async () => {
    const name = $('#add-src-name').value.trim();
    const type = $('#add-src-type').value;
    const slug = $('#add-src-slug').value.trim();
    if (!name || !slug) return toast('Enter company name and slug');
    try {
      await api('/api/sources', {
        method: 'POST',
        body: JSON.stringify({ name, type, slug, scrapeNow: true }),
      });
      $('#add-src-name').value = '';
      $('#add-src-slug').value = '';
      toast(`Added ${name} (${type})`);
      loadScraperConsole();
    } catch (err) {
      toast(err.message);
    }
  });

  $('#btn-discover-url').addEventListener('click', async () => {
    const url = $('#discover-url').value.trim();
    const resBox = $('#discover-result');
    if (!url) return toast('Enter a career URL');
    resBox.classList.remove('hidden');
    resBox.textContent = 'Scanning page for ATS endpoints & Schema.org JSON-LD...';
    try {
      const res = await api('/api/sources/discover', {
        method: 'POST',
        body: JSON.stringify({ url }),
      });
      if (res.outcome === 'ats_detected') {
        resBox.innerHTML = `<strong>Detected ${esc(res.detectedAts.type.toUpperCase())}:</strong> slug <code class="mono">${esc(res.detectedAts.slug)}</code> (${res.scrapeResult?.fetchedTotal ?? 0} jobs fetched)`;
        loadScraperConsole();
        loadJobs();
      } else if (res.outcome === 'json_ld_detected') {
        resBox.innerHTML = `<strong>Detected Schema.org JSON-LD:</strong> ${res.jobsFound} jobs at <code class="mono">${esc(res.targetUrl)}</code>`;
        loadScraperConsole();
        loadJobs();
      } else {
        resBox.textContent = res.message || 'No ATS signature detected.';
      }
    } catch (err) {
      resBox.textContent = `Error: ${err.message}`;
    }
  });

  $('#btn-import-url')?.addEventListener('click', async () => {
    const url = $('#import-url').value.trim();
    const resBox = $('#import-result');
    if (!url) return toast('Enter a URL to import');
    resBox.classList.remove('hidden');
    resBox.textContent = 'Running career discovery & JSON-LD ingestion...';
    try {
      const res = await api('/api/import/url', {
        method: 'POST',
        body: JSON.stringify({ url }),
      });
      if (res.outcome === 'ats_detected') {
        resBox.innerHTML = `<strong>ATS source added (${esc(res.detectedAts.type)}):</strong> ${res.scrapeResult?.fetchedTotal ?? 0} jobs fetched`;
        loadScraperConsole();
        loadJobs();
      } else if (res.outcome === 'json_ld_ingested') {
        resBox.innerHTML = `<strong>Ingested JSON-LD:</strong> ${res.jobsFound} parsed (${res.newCount} new, ${res.updatedCount} updated)`;
        loadScraperConsole();
        loadJobs();
      } else {
        resBox.textContent = res.message || 'No ATS or JSON-LD job postings found.';
      }
    } catch (err) {
      resBox.textContent = `Error: ${err.message}`;
    }
  });

  $('#btn-import-eml')?.addEventListener('click', async () => {
    const fileInput = $('#import-eml-file');
    const file = fileInput?.files?.[0];
    const resBox = $('#import-result');
    if (!file) return toast('Choose a .eml or .mbox file first');
    resBox.classList.remove('hidden');
    resBox.textContent = `Parsing ${file.name}...`;
    try {
      const content = await file.text();
      const res = await api('/api/import/eml', {
        method: 'POST',
        body: JSON.stringify({ filename: file.name, content }),
      });
      resBox.innerHTML = `<strong>Imported ${esc(file.name)}:</strong> ${res.parsedCount} postings (${res.newCount} new, ${res.updatedCount} updated)`;
      loadScraperConsole();
      loadJobs();
    } catch (err) {
      resBox.textContent = `Error: ${err.message}`;
    }
  });

  $('#btn-save-profile').addEventListener('click', saveProfile);

  $('#btn-parse-resume').addEventListener('click', async () => {
    const text = $('#prof-resume').value.trim();
    if (!text) return toast('Paste resume text first');
    const res = await api('/api/profile/parse-resume', {
      method: 'POST',
      body: JSON.stringify({ resume_text: text }),
    });
    const ex = res.extracted;
    $('#prof-primary-skills').value = (ex.primary_skills || []).join(', ');
    $('#prof-secondary-skills').value = (ex.secondary_skills || []).join(', ');
    $('#prof-yoe').value = ex.experience_years ?? 0.5;
    $('#prof-titles').value = (ex.target_titles || []).join(', ');
    $$('#prof-seniority input').forEach((cb) => {
      cb.checked = (ex.preferred_seniority || []).includes(cb.value);
    });
    $('#parse-status').textContent = `Extracted ${ex.primary_skills.length + ex.secondary_skills.length} skills. Click Save & Re-Score.`;
    toast('Resume parsed');
  });

  $$('[data-preset]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const preset = PROFILE_PRESETS[btn.dataset.preset];
      if (!preset) return;
      $('#prof-headline').value = preset.headline;
      $('#prof-titles').value = preset.target_titles.join(', ');
      $('#prof-primary-skills').value = preset.primary_skills.join(', ');
      $('#prof-secondary-skills').value = preset.secondary_skills.join(', ');
      $('#prof-locations').value = preset.preferred_locations.join(', ');
      $('#prof-yoe').value = preset.experience_years;
      $('#prof-min-salary').value = preset.min_salary;
      $$('#prof-seniority input').forEach((cb) => {
        cb.checked = preset.preferred_seniority.includes(cb.value);
      });
      toast('Preset loaded — click Save & Re-Score');
    });
  });

  [
    ['#w-title', '#w-title-v'],
    ['#w-skills', '#w-skills-v'],
    ['#w-location', '#w-location-v'],
    ['#w-salary', '#w-salary-v'],
    ['#w-exp', '#w-exp-v'],
  ].forEach(([inp, lbl]) => {
    $(inp).addEventListener('input', (e) => {
      $(lbl).textContent = e.target.value;
    });
  });
}

// ── Check manually ─────────────────────────────────────────────────────
const MANUAL_DUE_DAYS = 3;
const MANUAL_GROUPS = [
  ['boards', 'Job boards'],
  ['companies', 'Company careers sites'],
  ['broken', 'Detected: not readable right now'],
];
const manualState = { items: [], showHidden: false };

function manualIsDue(item) {
  if (!item.checkedAt) return true;
  return Date.now() - new Date(item.checkedAt).getTime() > MANUAL_DUE_DAYS * 864e5;
}

async function loadManualChecks() {
  try {
    const data = await api(`/api/manual-checks${manualState.showHidden ? '?all=1' : ''}`);
    manualState.items = data.items || [];
  } catch {
    manualState.items = [];
  }
  renderManualChecks();
}

function renderManualChecks() {
  const list = $('#manual-list');
  if (!list) return;
  const due = manualState.items.filter((it) => !it.hidden && manualIsDue(it)).length;
  const badge = $('#manual-due-badge');
  badge.textContent = String(due);
  badge.classList.toggle('hidden', due === 0);
  badge.title = `${due} not checked in the last ${MANUAL_DUE_DAYS} days`;

  list.innerHTML = MANUAL_GROUPS.map(([key, label]) => {
    const items = manualState.items
      .filter((it) => it.group === key)
      .sort((a, b) => Number(manualIsDue(b)) - Number(manualIsDue(a)));
    if (!items.length) return '';
    return `<span class="manual-group-label">${esc(label)}</span>${items
      .map((it) => {
        const isDue = manualIsDue(it);
        const checked = it.checkedAt ? `checked ${timeAgo(it.checkedAt)} ago` : 'never checked';
        return `<div class="manual-item ${isDue ? '' : 'is-checked'}" data-manual-id="${esc(it.id)}">
          <div class="manual-name-row">
            <a class="manual-name" href="${esc(it.url)}" target="_blank" rel="noopener noreferrer" data-manual-open>${esc(it.name)}</a>
            ${isDue ? '<span class="manual-due-dot" title="Due for a check"></span>' : ''}
          </div>
          <p class="manual-why">${esc(it.why)}</p>
          <div class="manual-meta">
            <span class="mono">${checked}</span>
            <span class="spacer"></span>
            <button class="btn-link" type="button" data-manual-check>Checked</button>
            <button class="btn-link muted-link" type="button" data-manual-hide>${it.hidden ? 'Unhide' : 'Hide'}</button>
          </div>
        </div>`;
      })
      .join('')}`;
  }).join('') || '<p class="manual-why">Nothing to check right now.</p>';
  $('#btn-manual-show-hidden').textContent = manualState.showHidden ? 'Hide hidden' : 'Show hidden';
}

async function markManual(id, payload) {
  try {
    const { item } = await api('/api/manual-checks/mark', { method: 'POST', body: JSON.stringify({ id, ...payload }) });
    const it = manualState.items.find((x) => x.id === id);
    if (it && item) {
      it.checkedAt = item.checked_at;
      it.hidden = Boolean(item.hidden);
    }
    if (it?.hidden && !manualState.showHidden) manualState.items = manualState.items.filter((x) => x.id !== id);
    renderManualChecks();
  } catch (err) {
    toast(`Couldn't save: ${err.message}`, 'error');
  }
}

function setManualOpen(open, { remember = true } = {}) {
  document.body.classList.toggle('manual-collapsed', !open);
  $('#btn-manual-toggle').setAttribute('aria-expanded', String(open));
  if (!remember) return;
  try {
    localStorage.setItem('jobby_manual_panel', open ? '1' : '0');
  } catch {}
}

function bindManualChecks() {
  let stored = null;
  try {
    stored = localStorage.getItem('jobby_manual_panel');
  } catch {}
  // Closed until asked for (the top-bar badge shows what's due), so listings get the width
  setManualOpen(stored === '1' && window.innerWidth >= 1280, { remember: false });

  $('#btn-manual-toggle').addEventListener('click', () => {
    const opening = document.body.classList.contains('manual-collapsed');
    if (opening && state.tab !== 'feed') switchTab('feed');
    setManualOpen(opening);
  });
  $('#btn-manual-close').addEventListener('click', () => setManualOpen(false));
  $('#btn-manual-show-hidden').addEventListener('click', () => {
    manualState.showHidden = !manualState.showHidden;
    loadManualChecks();
  });
  $('#manual-list').addEventListener('click', (e) => {
    const row = e.target.closest('[data-manual-id]');
    if (!row) return;
    const id = row.dataset.manualId;
    if (e.target.closest('[data-manual-check]')) markManual(id, { checked: true });
    else if (e.target.closest('[data-manual-hide]')) {
      const it = manualState.items.find((x) => x.id === id);
      markManual(id, { checked: false, hidden: !it?.hidden });
    }
  });
}

// ── Desktop alerts ─────────────────────────────────────────────────────
function alertsEnabled() {
  try {
    return localStorage.getItem('jobby_alerts') === '1' && 'Notification' in window && Notification.permission === 'granted';
  } catch {
    return false;
  }
}

function syncAlertToggle() {
  const on = alertsEnabled();
  const btn = $('#btn-alerts-toggle');
  btn.setAttribute('aria-pressed', String(on));
  btn.title = on
    ? 'Desktop alerts for new high-match roles: on'
    : 'Desktop alerts for new high-match roles: off';
}

async function toggleAlerts() {
  if (!('Notification' in window)) {
    toast('This browser does not support desktop notifications', 'error');
    return;
  }
  if (alertsEnabled()) {
    localStorage.setItem('jobby_alerts', '0');
    syncAlertToggle();
    toast('Desktop alerts off');
    return;
  }
  const perm = Notification.permission === 'granted' ? 'granted' : await Notification.requestPermission();
  if (perm !== 'granted') {
    toast('Notifications are blocked for this site. Allow them in the browser’s site settings.', 'error');
    return;
  }
  localStorage.setItem('jobby_alerts', '1');
  syncAlertToggle();
  toast('Desktop alerts on — keep a Jobby tab open (it can be in the background)');
}

function showJobAlert({ source, total, jobs }) {
  if (!jobs?.length) return;
  const top = jobs[0];
  const title = total === 1 ? `New ${top.match_score}% match: ${top.title}` : `${total} new high-match roles`;
  const body =
    total === 1
      ? `${top.company} · ${top.location || ''}`
      : jobs.slice(0, 3).map((j) => `${j.match_score}% ${j.title} · ${j.company}`).join('\n');
  toast(total === 1 ? `${title} — ${top.company}` : `${title} from ${source}`);
  if (!alertsEnabled()) return;
  try {
    const n = new Notification(title, { body, tag: `jobby-${top.id}` });
    n.onclick = () => {
      window.focus();
      if (!top.id) return;
      if (state.tab !== 'feed') switchTab('feed');
      openJobDrawer(top.id);
      n.close();
    };
  } catch {
    // Some browsers only allow notifications from a service worker; the toast above still shows
  }
}

async function bindAlerts() {
  syncAlertToggle();
  $('#btn-alerts-toggle').addEventListener('click', toggleAlerts);
  try {
    const { minScore } = await api('/api/alerts');
    $('#alert-min-score').value = String(minScore);
  } catch {}
  $('#alert-min-score').addEventListener('change', async (e) => {
    try {
      const { minScore } = await api('/api/alerts', { method: 'PUT', body: JSON.stringify({ minScore: Number(e.target.value) }) });
      toast(`Alerts for new roles with fit ≥ ${minScore}%`);
    } catch (err) {
      toast(`Couldn't save: ${err.message}`, 'error');
    }
  });
  $('#btn-test-alert').addEventListener('click', () => {
    if (!alertsEnabled()) {
      toast('Turn alerts on with the bell in the top bar first');
      return;
    }
    showJobAlert({ source: 'Test', total: 1, jobs: [{ id: '', title: 'Software Engineer Intern', company: 'Jobby test', location: 'Bengaluru', match_score: 92 }] });
  });
}

async function init() {
  bindEvents();
  bindManualChecks();
  bindAlerts();
  loadManualChecks();
  connectSse();
  await Promise.all([loadJobs(), refreshSkillCloud()]);
}

init().catch((err) => {
  console.error(err);
  toast(`Initialization error: ${err.message}`);
});
