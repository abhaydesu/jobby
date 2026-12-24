// The job browser: filter bar, list, and a detail pane that stays open beside it. Jobs, Startups and
// Internshala are the same browser with a different starting point.

import {
  $, $$, esc, api, icon, ago, isMobile, plural, payLabel, LEVELS, SPECS, STATUS, sourceName, initials, fitTone, deadlineTag, jobMeta, dayDiff,
  toast, fail, openPopover, closePopover, openMenu, openDialog, setStatus, startApply, isSeen, on, store, emit, pushLayer, popLayer } from './core.js';
import { mountDetail } from './detail.js';

const PAGE = 40;

const LANES = {
  jobs: { title: 'Jobs', base: { excludeSourceType: 'internshala,internshala_email' }, sort: 'match' },
  startups: { title: 'Startups', base: { lane: 'startups' }, sort: 'match', note: 'Early startups from Y Combinator and Hacker News. Many list a founder you can write to directly.' },
  internshala: { title: 'Internshala', base: { lane: 'internshala', seniority: 'intern,junior,unknown' }, sort: 'match', note: 'Kept apart from Jobs because of its volume.' },
};

const LEVEL_OPTS = [['', 'Interns and freshers'], ['intern', 'Internships'], ['junior', 'Fresher jobs'], ['intern,junior,unknown', 'Include unstated level'], ['all', 'Every level']];
const LOC_OPTS = [['', 'Anywhere I can work'], ['bangalore', 'Bengaluru'], ['india', 'All of India'], ['remote', 'Remote'], ['global', 'Abroad'], ['all', 'Everywhere']];
const CITY_OPTS = [['', 'Any city'], ['bengaluru', 'Bengaluru'], ['hyderabad', 'Hyderabad'], ['pune', 'Pune'], ['mumbai', 'Mumbai'], ['delhi_ncr', 'Delhi NCR'], ['chennai', 'Chennai'], ['kolkata', 'Kolkata'], ['ahmedabad', 'Ahmedabad'], ['kochi', 'Kochi']];
const ADDED_OPTS = [['', 'Any time'], ['24', 'Last 24 hours'], ['72', 'Last 3 days'], ['168', 'Last week']];
const AGE_OPTS = [['', 'Any date'], ['7', 'Last 7 days'], ['20', 'Last 20 days'], ['45', 'Last 45 days']];
const MODE_OPTS = [['remote', 'Remote'], ['hybrid', 'Hybrid'], ['onsite', 'On-site']];
const FIT_OPTS = [['', 'Any fit'], ['50', '50+'], ['65', '65+'], ['80', '80+']];
const PAY_OPTS = [['', 'Any pay'], ['240000', '₹20k a month'], ['480000', '₹40k a month'], ['600000', '₹6 LPA'], ['1000000', '₹10 LPA'], ['1500000', '₹15 LPA']];
const SORT_OPTS = [['match', 'Best for you'], ['newest', 'Newest'], ['first_seen', 'Just added'], ['deadline', 'Closing soon'], ['salary', 'Highest pay'], ['score', 'Fit score only'], ['company', 'Company A–Z']];
const TOGGLES = [
  ['directOnly', 'Company site', 'Posted on the employer’s own careers page'],
  ['hasContacts', 'Has a contact', 'Names a founder, recruiter or email'],
  ['hasSalaryOnly', 'Pay listed', ''],
  ['eligible', 'My batch only', 'Hides roles closed to your graduation year, CGPA or degree'],
  ['hideRisky', 'Hide warnings', 'Hides unpaid roles and ones that ask for money or WhatsApp applications'],
  ['nonTech', 'Include non-tech', ''],
  ['showDismissed', 'Show hidden roles', ''],
];
const MULTI = new Set(['specialization', 'sourceType', 'skills', 'workMode']);
const has = (v) => (Array.isArray(v) ? v.length > 0 : v !== '' && v !== undefined && v !== false);

/** URL <-> filters, so back, refresh and saved searches all work off one format. */
export function parseFilters(sp) {
  const f = {};
  for (const [k, v] of sp) if (k !== 'job') f[k] = MULTI.has(k) ? v.split(',').filter(Boolean) : v === '1' && TOGGLES.some(([t]) => t === k) ? true : v;
  return f;
}
export function filtersToQuery(f) {
  const sp = new URLSearchParams();
  for (const [k, v] of Object.entries(f)) if (has(v)) sp.set(k, Array.isArray(v) ? v.join(',') : v === true ? '1' : v);
  return sp;
}
function toApi(lane, f) {
  const p = { ...LANES[lane].base, sortBy: f.sort || LANES[lane].sort };
  for (const k of ['q', 'seniority', 'locationPriority', 'city', 'specialization', 'sourceType', 'skills', 'workMode', 'minSalary', 'minScore', 'company', 'firstSeenAfter']) if (has(f[k])) p[k] = Array.isArray(f[k]) ? f[k].join(',') : f[k];
  if (f.added) p.firstSeenHours = f.added;
  if (f.age) p.maxAgeDays = f.age;
  for (const k of ['directOnly', 'hasContacts', 'hasSalaryOnly', 'hideRisky']) if (f[k]) p[k] = 'true';
  if (f.eligible) p.batch = 'eligible_only';
  if (f.nonTech) p.roleCategory = 'all';
  p.hideDismissed = f.showDismissed ? 'false' : 'true';
  // Untouched roles by default; what you've saved or applied to lives in Applications
  if (!f.showDismissed) p.status = 'new,saved';
  return p;
}

let skillsCache = null;

export class Explorer {
  constructor(root, lane, params) {
    this.root = root;
    this.lane = lane;
    this.cfg = LANES[lane];
    this.filters = parseFilters(params);
    this.jobs = [];
    this.total = 0;
    this.sel = null;
    this.facets = store.get('facets', {});
    this.renderShell();
    this.detail = mountDetail($('.x-detail', root), { onClose: () => this.back() });
    this.offs = [on('job', ({ job }) => this.jobChanged(job)), on('refresh', () => this.load({ keep: true })), on('scan-done', () => this.load({ keep: true }))];
    this.wantId = params.get('job');
    this.load();
  }

  destroy() {
    this.token = null; // a list still loading must not select a role on the next page
    this.offs.forEach((f) => f());
    this.io?.disconnect();
    this.detail.destroy();
    document.body.classList.remove('detail-open');
  }

  renderShell() {
    this.root.innerHTML = `
      <div class="explorer">
        <header class="x-bar">
          <h1 class="sr-only">${this.cfg.title}</h1>
          <label class="search">${icon('search')}<input type="search" id="search" placeholder="Search title, company or skill" aria-label="Search ${this.cfg.title}" value="${esc(this.filters.q || '')}" autocomplete="off" /><kbd>/</kbd></label>
          <div class="x-filters" role="group" aria-label="Filters"></div>
          <button type="button" class="btn m-only" data-act="sheet">${icon('filter')} Filters<span class="count" data-n hidden></span></button>
        </header>
        <div class="x-split">
          <section class="x-list" aria-label="Results">
            <div class="x-count"></div>
            <ul class="jobs"></ul>
            <div class="x-more"></div>
          </section>
          <section class="x-detail" aria-label="Job details" tabindex="-1"></section>
        </div>
      </div>`;
    let t;
    $('#search', this.root).addEventListener('input', (e) => {
      clearTimeout(t);
      t = setTimeout(() => this.set('q', e.target.value.trim()), 220);
    });
    $('.explorer', this.root).addEventListener('click', (e) => this.click(e));
    this.io = new IntersectionObserver((es) => es[0].isIntersecting && !this.loading && this.jobs.length < this.total && this.more(), { root: $('.x-list', this.root), rootMargin: '600px' });
    this.io.observe($('.x-more', this.root));
    this.renderFilters();
  }

  // ---- Filters

  options(key) {
    if (key === 'specialization') return Object.entries(SPECS).map(([k, l]) => [k, l, this.facets.spec?.[k] || 0]).sort((a, b) => b[2] - a[2]);
    if (key === 'sourceType') return (this.facets.src || []).filter((s) => this.lane !== 'jobs' || !s.type.startsWith('internshala')).map((s) => [s.type, sourceName(s.type), s.count]);
    if (key === 'skills') return (skillsCache || []).map((s) => [s.skill, s.skill, s.count]);
    return { seniority: LEVEL_OPTS, locationPriority: LOC_OPTS, city: CITY_OPTS, added: ADDED_OPTS, age: AGE_OPTS, workMode: MODE_OPTS, minScore: FIT_OPTS, minSalary: PAY_OPTS, sort: SORT_OPTS }[key] || [];
  }

  valueLabel(key) {
    const v = this.filters[key];
    const name = (x) => this.options(key).find(([k]) => k === x)?.[1] || (key === 'specialization' ? SPECS[x] : key === 'sourceType' ? sourceName(x) : x);
    return Array.isArray(v) ? (v.length > 1 ? `${name(v[0])} +${v.length - 1}` : name(v[0])) : name(v || '');
  }

  renderFilters() {
    const f = this.filters;
    const main = [['seniority', 'Level'], ['locationPriority', 'Where'], ['specialization', 'Role'], ['added', 'Added']];
    const pill = ([k, l]) => `<button type="button" class="pill ${has(f[k]) ? 'on' : ''}" data-f="${k}" aria-haspopup="dialog" aria-expanded="false">${esc(has(f[k]) ? this.valueLabel(k) : l)}${icon('down')}</button>`;
    const extra = Object.keys(f).filter((k) => has(f[k]) && !['q', 'sort', 'directOnly', ...main.map(([m]) => m)].includes(k));
    const count = Object.keys(f).filter((k) => has(f[k]) && !['q', 'sort'].includes(k)).length;
    const chip = (k) => {
      const t = TOGGLES.find(([x]) => x === k);
      const label = t ? t[1] : k === 'firstSeenAfter' ? 'New since last visit' : k === 'age' ? `Posted: ${this.valueLabel(k).toLowerCase()}` : k === 'minScore' ? `Fit ${f[k]}+` : k === 'company' ? f[k] : this.valueLabel(k);
      return `<button type="button" class="pill on" data-clear="${k}" aria-label="Remove filter ${esc(label)}">${esc(label)}${icon('close')}</button>`;
    };
    $('.x-filters', this.root).innerHTML = `
      ${main.map(pill).join('')}
      <button type="button" class="pill ${f.directOnly ? 'on' : ''}" data-toggle="directOnly" aria-pressed="${Boolean(f.directOnly)}">Company site</button>
      <button type="button" class="pill" data-f="more" aria-haspopup="dialog" aria-expanded="false">${icon('filter')} More</button>
      ${extra.map(chip).join('')}
      ${count || f.q ? '<button type="button" class="link" data-act="reset">Clear all</button><button type="button" class="link" data-act="save-search">Save search</button>' : ''}`;
    const n = $('[data-n]', this.root);
    n.textContent = count;
    n.hidden = !count;
  }

  optionList(key) {
    const f = this.filters;
    const opts = this.options(key);
    if (!opts.length) return '<p class="muted pad">Nothing to choose from yet.</p>';
    const multi = MULTI.has(key);
    return opts
      .map(([v, l, n]) => {
        const checked = multi ? (f[key] || []).includes(v) : (f[key] || '') === v;
        return `<button type="button" class="menu-item" role="${multi ? 'menuitemcheckbox' : 'menuitemradio'}" aria-checked="${checked}" data-opt="${key}" data-v="${esc(v)}"><span>${esc(l)}</span>${n ? `<span class="count">${n}</span>` : ''}${icon('check')}</button>`;
      })
      .join('');
  }

  moreHtml(all = false) {
    const group = (key, label) => `<fieldset data-group="${key}"><legend>${label}</legend><div class="opts">${this.optionList(key)}</div></fieldset>`;
    return `
      ${all ? group('seniority', 'Level') + group('locationPriority', 'Where') + group('specialization', 'Role') + group('added', 'Added to Jobby') : ''}
      <fieldset><legend>Only show</legend><div class="opts">${TOGGLES.filter(([k]) => all || k !== 'directOnly')
        .map(([k, l, hint]) => `<button type="button" class="menu-item" role="menuitemcheckbox" aria-checked="${Boolean(this.filters[k])}" data-toggle="${k}"><span>${l}${hint ? `<small>${esc(hint)}</small>` : ''}</span>${icon('check')}</button>`)
        .join('')}</div></fieldset>
      ${group('city', 'City')}${group('workMode', 'Work mode')}${group('age', 'Posted')}${group('minScore', 'Fit')}${group('minSalary', 'Pay at least')}${group('sourceType', 'Source')}${group('skills', 'Skill')}`;
  }

  async openFilter(btn, key) {
    if ((key === 'more' || key === 'skills') && !skillsCache) skillsCache = (await api('/api/skills').catch(() => ({ topSkills: [] }))).topSkills;
    const html = () => (key === 'more' ? this.moreHtml() : this.optionList(key));
    openPopover(btn, html(), { className: key === 'more' ? 'filters-pop' : 'menu', onMount: (el) => this.bindOptions(el, html, key !== 'more' && !MULTI.has(key)) });
  }

  bindOptions(el, html, closeOnPick) {
    el.addEventListener('click', (e) => {
      const o = e.target.closest('[data-opt]');
      const t = e.target.closest('[data-toggle]');
      if (!o && !t) return;
      e.stopPropagation();
      if (o) {
        const { opt: key, v } = o.dataset;
        if (MULTI.has(key)) {
          const cur = this.filters[key] || [];
          this.set(key, cur.includes(v) ? cur.filter((x) => x !== v) : [...cur, v]);
        } else this.set(key, v);
      } else this.set(t.dataset.toggle, !this.filters[t.dataset.toggle]);
      if (closeOnPick) return void closePopover();
      // Re-render in place, keeping scroll and focus
      const top = el.scrollTop;
      const sel = o ? `[data-opt="${o.dataset.opt}"][data-v="${CSS.escape(o.dataset.v)}"]` : `[data-toggle="${t.dataset.toggle}"]`;
      const target = $('[data-options]', el) || el;
      target.innerHTML = html();
      el.scrollTop = top;
      $(sel, el)?.focus({ preventScroll: true });
    });
  }

  async openFilterSheet() {
    if (!skillsCache) skillsCache = (await api('/api/skills').catch(() => ({ topSkills: [] }))).topSkills;
    openDialog(`<header class="dialog-head"><h2>Filters</h2><button class="icon-btn" data-close aria-label="Close">${icon('close')}</button></header><div class="filters-pop" data-options>${this.moreHtml(true)}</div><footer class="dialog-foot"><button class="btn" data-reset>Clear all</button><button class="btn btn-primary" data-close data-show>Show results</button></footer>`, {
      className: 'dialog-full',
      onMount: (d) => {
        this.bindOptions(d, () => this.moreHtml(true), false);
        $('[data-reset]', d).onclick = () => (this.reset(), ($('[data-options]', d).innerHTML = this.moreHtml(true)));
        this.sheet = d;
      },
    });
  }

  set(key, val) {
    if (has(val)) this.filters[key] = val;
    else delete this.filters[key];
    if (key === 'added') delete this.filters.firstSeenAfter;
    this.sync();
    this.renderFilters();
    this.load();
  }

  reset() {
    this.filters = {};
    $('#search', this.root).value = '';
    this.sync();
    this.renderFilters();
    this.load();
  }

  sync() {
    const sp = filtersToQuery(this.filters);
    if (this.sel) sp.set('job', this.sel);
    const s = sp.toString();
    history.replaceState(null, '', `#/${this.lane}${s ? `?${s}` : ''}`);
  }

  // ---- Data

  async load({ keep = false } = {}) {
    const token = (this.token = Symbol('load'));
    this.loading = true;
    if (!keep) $('.jobs', this.root).classList.add('is-loading');
    const limit = keep ? Math.min(200, Math.max(PAGE, this.jobs.length)) : PAGE;
    try {
      const data = await api(`/api/jobs?${new URLSearchParams({ ...toApi(this.lane, this.filters), limit, offset: 0 })}`);
      if (token !== this.token) return;
      this.jobs = data.jobs;
      this.total = data.total;
      this.stats = data.stats;
      if (data.facets) {
        this.facets = { spec: Object.fromEntries(data.facets.specializations.map((s) => [s.spec, s.count])), src: data.facets.sourceTypes };
        store.set('facets', this.facets);
      }
      emit('stats', data.stats);
      this.renderList();
      if (!keep) $('.x-list', this.root).scrollTop = 0;
      this.afterLoad(keep);
    } catch (err) {
      if (token !== this.token) return;
      $('.jobs', this.root).innerHTML = `<li class="empty"><p class="empty-title">Couldn't load jobs</p><p>${esc(err.message)}</p><button class="btn" data-act="retry">Try again</button></li>`;
    } finally {
      if (token === this.token) {
        this.loading = false;
        $('.jobs', this.root)?.classList.remove('is-loading');
      }
    }
  }

  afterLoad(keep) {
    if (this.sheet?.isConnected) $('[data-show]', this.sheet).textContent = this.total ? `Show ${plural(this.total, 'role')}` : 'No matches';
    if (this.wantId) {
      const id = this.wantId;
      this.wantId = null;
      return this.select(id, { focus: false });
    }
    if (keep && this.sel) return this.paintSel();
    if (isMobile()) return;
    if (this.jobs.length) this.select(this.jobs[0].id, { focus: false, quiet: true });
    else {
      this.sel = null;
      this.detail.empty('Nothing selected');
    }
  }

  async more() {
    this.loading = true;
    try {
      // Hidden roles leave the server's list too, so the next page starts at what's still showing
      const data = await api(`/api/jobs?${new URLSearchParams({ ...toApi(this.lane, this.filters), limit: PAGE, offset: this.jobs.length, includeStats: 'false' })}`);
      const known = new Set(this.jobs.map((j) => j.id));
      const add = data.jobs.filter((j) => !known.has(j.id));
      this.jobs.push(...add);
      this.total = add.length ? data.total : this.jobs.length;
      $('.jobs', this.root).insertAdjacentHTML('beforeend', add.map((j) => this.rowHtml(j)).join(''));
      this.renderCount();
    } catch (err) {
      fail("Couldn't load more")(err);
    } finally {
      this.loading = false;
    }
  }

  renderCount() {
    const f = this.filters;
    $('.x-count', this.root).innerHTML = `<span><strong>${this.total.toLocaleString('en-IN')}</strong> ${this.total === 1 ? 'role' : 'roles'}${this.cfg.note && !Object.keys(f).length ? `<small>${esc(this.cfg.note)}</small>` : ''}</span><button type="button" class="link" data-f="sort" aria-haspopup="menu" aria-expanded="false">${esc(this.valueLabel('sort') || SORT_OPTS[0][1])}${icon('down')}</button>`;
  }

  renderList() {
    this.renderCount();
    const ul = $('.jobs', this.root);
    if (this.jobs.length) {
      ul.innerHTML = this.jobs.map((j) => this.rowHtml(j)).join('');
      return;
    }
    const filtered = Object.keys(this.filters).some((k) => k !== 'sort');
    ul.innerHTML = `<li class="empty"><p class="empty-title">${filtered ? 'No roles match these filters' : 'No roles yet'}</p><p>${filtered ? 'Remove a filter, or include roles that don’t state a level.' : 'Scan the career sites to fill this list.'}</p>${filtered ? '<button class="btn" data-act="reset">Clear filters</button>' : '<button class="btn btn-primary" data-act="scan">Scan now</button>'}</li>`;
  }

  rowHtml(j) {
    const old = j.posted_at && dayDiff(j.posted_at) < -30;
    const risky = (j.red_flags || []).find((f) => /money|WhatsApp|Unpaid/i.test(f));
    const note = j.match_breakdown?.eligibility?.note;
    const tags = [
      j.status !== 'new' ? `<span class="tag tag-on">${esc(STATUS[j.status])}</span>` : '',
      deadlineTag(j),
      risky ? `<span class="tag tag-bad">${esc(risky)}</span>` : '',
      note ? `<span class="tag tag-warn">${esc(note)}</span>` : '',
      j.liveness?.level === 'doubtful' ? '<span class="tag tag-warn">May be closed</span>' : '',
      (j.contacts || []).some((c) => c.kind !== 'web') ? '<span class="tag">Has a contact</span>' : '',
      j.is_direct_ats ? '<span class="tag">Company site</span>' : `<span class="tag tag-quiet">${esc(sourceName(j.source_type))}</span>`,
    ].filter(Boolean);
    return `<li class="job ${isSeen(j.id) ? 'seen' : ''} ${j.id === this.sel ? 'sel' : ''}" data-id="${esc(j.id)}">
      <span class="fit ${fitTone(j.match_score)}" title="${j.match_score} out of 100 fit with your profile">${j.match_score}</span>
      <div class="job-main">
        <a class="job-title" href="#/${this.lane}?job=${esc(j.id)}">${esc(j.title)}</a>
        <p class="job-co">${esc(j.company)}</p>
        <p class="job-meta">${[j.seniority === 'unknown' ? '' : LEVELS[j.seniority], ...jobMeta(j)].filter(Boolean).map((m, i, a) => (i === a.length - 1 && payLabel(j) ? `<span class="pay">${esc(m)}</span>` : esc(m))).join(' <span class="sep">·</span> ')}</p>
        <p class="job-tags">${tags.slice(0, 3).join('')}</p>
      </div>
      <div class="job-side">
        <time class="${old ? 'old' : ''}" title="${j.posted_at ? 'Posted' : 'Posting date not stated; first seen'} ${esc(ago(j.posted_at || j.first_seen_at))}">${esc(ago(j.posted_at || j.first_seen_at).replace(' ago', ''))}</time>
        <span class="job-acts"><button type="button" class="icon-btn" data-act="save" aria-pressed="${j.status === 'saved'}" aria-label="${j.status === 'saved' ? 'Unsave' : 'Save'} ${esc(j.title)}" title="Save (S)">${icon('bookmark')}</button><button type="button" class="icon-btn" data-act="hide" aria-label="Not interested in ${esc(j.title)}" title="Not interested (X)">${icon('close')}</button></span>
      </div>
    </li>`;
  }

  jobChanged(job) {
    const i = this.jobs.findIndex((x) => x.id === job.id);
    const stays = ['new', 'saved'].includes(job.status) || this.filters.showDismissed;
    if (i < 0) {
      if (stays && this.lastRemoved?.job.id === job.id) {
        this.jobs.splice(Math.min(this.lastRemoved.i, this.jobs.length), 0, { ...this.lastRemoved.job, ...job });
        this.total++;
        this.renderList();
        this.select(job.id, { focus: false });
      }
      return;
    }
    this.jobs[i] = { ...this.jobs[i], ...job };
    const li = $(`.job[data-id="${CSS.escape(job.id)}"]`, this.root);
    if (stays) {
      if (li) li.outerHTML = this.rowHtml(this.jobs[i]);
      return;
    }
    this.lastRemoved = { job: this.jobs[i], i };
    this.jobs.splice(i, 1);
    this.total--;
    li?.remove();
    this.renderCount();
    if (!this.jobs.length) return this.load();
    if (this.sel === job.id) {
      if (isMobile()) return this.back();
      this.select(this.jobs[Math.min(i, this.jobs.length - 1)].id, { focus: false });
    }
    if (this.jobs.length < 12 && this.jobs.length < this.total && !this.loading) this.more();
  }

  // ---- Selection

  select(id, { focus = true, quiet = false, scroll = true } = {}) {
    if (isMobile() && !document.body.classList.contains('detail-open')) pushLayer(() => this.closeDetail());
    this.sel = id;
    if (!quiet) this.sync();
    this.paintSel(scroll);
    this.detail.tab = 'overview';
    this.detail.open(id);
    if (isMobile()) {
      document.body.classList.add('detail-open');
      if (focus) $('.x-detail', this.root).focus({ preventScroll: true });
    }
  }

  paintSel(scroll = false) {
    $$('.job.sel', this.root).forEach((x) => x.classList.remove('sel'));
    const li = $(`.job[data-id="${CSS.escape(this.sel || '')}"]`, this.root);
    li?.classList.add('sel');
    li?.classList.add('seen');
    if (scroll) li?.scrollIntoView({ block: 'nearest' });
  }

  closeDetail() {
    this.detail.flushNotes();
    document.body.classList.remove('detail-open');
    this.sel = null;
    this.sync();
  }

  current() {
    return this.jobs.find((j) => j.id === this.sel) || this.detail.job;
  }

  step(d) {
    const i = this.jobs.findIndex((j) => j.id === this.sel);
    const next = this.jobs[Math.max(0, Math.min(this.jobs.length - 1, i + d))];
    if (next && next.id !== this.sel) this.select(next.id, { focus: false });
  }

  key(e) {
    const j = this.current();
    const k = e.key.toLowerCase();
    if (k === 'j' || e.key === 'ArrowDown') this.step(1);
    else if (k === 'k' || e.key === 'ArrowUp') this.step(-1);
    else if (k === 's' && j) setStatus(j, j.status === 'saved' ? 'new' : 'saved');
    else if (k === 'x' && j) setStatus(j, 'dismissed');
    else if (k === 'a' && j?.apply_url) {
      startApply(j);
      open(j.apply_url, '_blank', 'noopener');
    } else if (k === 'm' && j) setStatus(j, 'applied');
    else if (['1', '2', '3'].includes(k) && this.detail.job) this.detail.setTab(['overview', 'reach', 'track'][k - 1]);
    else return false;
    return true;
  }

  back() {
    if (!document.body.classList.contains('detail-open')) return false;
    if (!popLayer()) this.closeDetail();
    return true;
  }

  click(e) {
    const f = e.target.closest('[data-f]');
    if (f) {
      if (f.dataset.f === 'sort') return openMenu(f, SORT_OPTS.map(([v, l]) => ({ label: l, checked: v === (this.filters.sort || this.cfg.sort), act: () => this.set('sort', v === this.cfg.sort ? '' : v) })), { align: 'right' });
      return this.openFilter(f, f.dataset.f);
    }
    const clear = e.target.closest('[data-clear]');
    if (clear) return this.set(clear.dataset.clear, '');
    const tg = e.target.closest('.x-filters [data-toggle]');
    if (tg) return this.set(tg.dataset.toggle, !this.filters[tg.dataset.toggle]);

    const li = e.target.closest('.job');
    const act = e.target.closest('[data-act]')?.dataset.act;
    if (act === 'reset') return this.reset();
    if (act === 'retry') return this.load();
    if (act === 'scan') return emit('scan');
    if (act === 'sheet') return this.openFilterSheet();
    if (act === 'save-search') return this.saveSearch();
    if (!li) return;
    const job = this.jobs.find((x) => x.id === li.dataset.id);
    if (act === 'save') return void setStatus(job, job.status === 'saved' ? 'new' : 'saved');
    if (act === 'hide') return void setStatus(job, 'dismissed');
    if (e.metaKey || e.ctrlKey) return;
    e.preventDefault();
    this.select(job.id, { scroll: false });
  }

  saveSearch() {
    const guess = [this.filters.q, ...['specialization', 'seniority', 'locationPriority', 'city'].filter((k) => has(this.filters[k])).map((k) => this.valueLabel(k))].filter(Boolean).join(', ') || this.cfg.title;
    openDialog(
      `<form method="dialog"><h2>Save this search</h2><p>It appears in the sidebar with a count of roles added since you last opened it.</p><label class="block">Name<input name="name" maxlength="60" required value="${esc(guess)}" /></label><div class="dialog-actions"><button type="button" class="btn" data-close>Cancel</button><button class="btn btn-primary">Save</button></div></form>`,
      {
        className: 'dialog-sm',
        onMount: (d) => {
          const input = $('input', d);
          input.select();
          $('form', d).addEventListener('submit', async () => {
            const query = filtersToQuery(this.filters);
            try {
              await api('/api/searches', { method: 'POST', body: { name: input.value, params: { ...toApi(this.lane, this.filters), _lane: this.lane, _query: query.toString() } } });
              emit('searches');
              toast('Search saved');
            } catch (err) {
              fail("Couldn't save")(err);
            }
          });
        },
      }
    );
  }
}
