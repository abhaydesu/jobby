// Router, sidebar, live scan status, notifications, command palette and keyboard shortcuts.

import { $, $$, esc, api, icon, toast, fail, on, emit, store, runUndo, closePopover, askIfApplied, openDialog, openMenu, plural, fitTone, takeLayer } from './core.js';
import { Explorer } from './explorer.js';
import { Today } from './today.js';
import { Tracker, addJobDialog } from './tracker.js';
import { Programs } from './programs.js';
import { Sources } from './sources.js';
import { Profile } from './profile.js';
import { openSheet, closeSheet } from './detail.js';

const VIEWS = {
  today: { title: 'Today', make: (r, p) => new Today(r, p) },
  jobs: { title: 'Jobs', make: (r, p) => new Explorer(r, 'jobs', p) },
  startups: { title: 'Startups', make: (r, p) => new Explorer(r, 'startups', p) },
  internshala: { title: 'Internshala', make: (r, p) => new Explorer(r, 'internshala', p) },
  tracker: { title: 'Applications', make: (r, p) => new Tracker(r, p) },
  programs: { title: 'Programs', make: (r, p) => new Programs(r, p) },
  sources: { title: 'Sources', make: (r, p) => new Sources(r, p) },
  profile: { title: 'Profile', make: (r, p) => new Profile(r, p) },
};
const NAV = [['today', 'jobs', 'startups', 'internshala', 'programs'], ['tracker'], ['sources', 'profile']];

let view = null;
let name = '';
const counts = {};

// ---------------------------------------------------------------- Router
function route() {
  const [path, query = ''] = location.hash.replace(/^#\/?/, '').split('?');
  const next = VIEWS[path] ? path : 'today';
  takeLayer();
  closePopover();
  closeSheet();
  view?.destroy?.();
  document.body.classList.remove('detail-open');
  name = next;
  document.title = next === 'today' ? 'Jobby' : `${VIEWS[next].title} · Jobby`;
  const main = $('#main');
  main.scrollTop = 0;
  main.className = ['jobs', 'startups', 'internshala'].includes(next) ? 'main main-fixed' : 'main';
  // Every view gets its own element, so a slow response for a page you've left can't draw over the next one
  const root = document.createElement('div');
  root.className = 'view';
  main.replaceChildren(root);
  view = VIEWS[next].make(root, new URLSearchParams(query));
  $$('[data-nav]').forEach((a) => (a.dataset.nav === next ? a.setAttribute('aria-current', 'page') : a.removeAttribute('aria-current')));
}
export const go = (hash) => (location.hash === hash ? route() : (location.hash = hash));

// ---------------------------------------------------------------- Sidebar
function renderNav() {
  const item = (k) => `<a href="#/${k}" data-nav="${k}">${icon(k)}<span>${VIEWS[k].title}</span><span class="count" data-count="${k}" hidden></span></a>`;
  $('#nav').innerHTML = `
    <a class="brand" href="#/today" aria-label="Jobby, today">jobby</a>
    <button type="button" class="nav-search" data-palette>${icon('search')}<span>Search</span><kbd>${/Mac/.test(navigator.platform) ? '⌘' : 'Ctrl '}K</kbd></button>
    ${NAV.map((g) => `<div class="nav-group">${g.map(item).join('')}</div>`).join('')}
    <div class="nav-group" id="searches"></div>
    <div class="nav-foot"><button type="button" id="scan" data-scan></button>
      <div class="row"><button type="button" class="icon-btn" data-theme-toggle aria-label="Switch light or dark" title="Light or dark">${icon('theme')}</button><button type="button" class="icon-btn" data-help aria-label="Keyboard shortcuts" title="Keyboard shortcuts"><b aria-hidden="true">?</b></button></div></div>`;
  $('#tabbar').innerHTML = ['today', 'jobs', 'startups', 'tracker'].map((k) => `<a href="#/${k}" data-nav="${k}">${icon(k)}<span>${k === 'tracker' ? 'Applied' : VIEWS[k].title}</span></a>`).join('') + `<button type="button" data-more aria-haspopup="menu" aria-expanded="false">${icon('more')}<span>More</span></button>`;
}

function setCounts(s) {
  if (!s) return;
  Object.assign(counts, { jobs: s.feedCount, startups: s.startupsCount, internshala: s.internshalaCount, tracker: s.trackedCount });
  for (const [k, n] of Object.entries(counts)) $$(`[data-count="${k}"]`).forEach((el) => ((el.textContent = n), (el.hidden = !n)));
}
const refreshCounts = () => api('/api/jobs?limit=1&excludeSourceType=internshala,internshala_email').then((d) => setCounts(d.stats)).catch(() => {});

async function renderSearches() {
  const { searches } = await api('/api/searches').catch(() => ({ searches: [] }));
  $('#searches').innerHTML = searches.length
    ? `<p class="nav-label">Saved searches</p>${searches.map((s) => `<div class="nav-saved"><a href="#/${esc(s.params._lane || 'jobs')}?${esc(s.params._query || '')}" data-saved="${esc(s.id)}"><span>${esc(s.name)}</span>${s.newCount ? `<span class="count count-new">${s.newCount} new</span>` : ''}</a><button type="button" class="icon-btn" data-del-search="${esc(s.id)}" aria-label="Delete saved search ${esc(s.name)}">${icon('close')}</button></div>`).join('')}`
    : '';
}

// ---------------------------------------------------------------- Scanning
const scan = (window.jobbyScan = { running: false, done: 0, total: 0, enabled: true, nextLabel: '' });
function renderScan() {
  const b = $('#scan');
  b.innerHTML = scan.running
    ? `<span class="scan-line"><span>Scanning</span><span>${scan.done} of ${scan.total}</span></span><span class="bar"><i style="width:${(scan.done / Math.max(1, scan.total)) * 100}%"></i></span>`
    : `${icon('refresh')}<span>Scan now</span><small>${scan.enabled ? 'Auto-scan on' : 'Auto-scan off'}</small>`;
  b.disabled = scan.running;
  emit('scan-progress');
}
async function startScan(opts = {}) {
  try {
    const r = await api('/api/scrape/run', { method: 'POST', body: opts?.sourceId ? { mode: 'source', sourceId: opts.sourceId } : { mode: 'all' } });
    toast(r.status === 'already_running' ? 'A scan is already running' : opts?.sourceId ? 'Checking that site' : 'Scan started. New roles appear as they are found');
  } catch (err) {
    fail("Couldn't start the scan")(err);
  }
}

function connect() {
  const es = new EventSource('/api/events');
  es.onmessage = ({ data }) => {
    const { type, data: d, ...rest } = JSON.parse(data);
    if (type === 'connected') Object.assign(scan, { running: d.isRunning, enabled: d.schedulerEnabled, done: d.currentRun?.completed || 0, total: d.currentRun?.total || 0 });
    if (type === 'scrape:start') Object.assign(scan, { running: true, done: 0, total: d.total, single: d.total === 1 });
    if (type === 'scrape:source_done') Object.assign(scan, { done: d.progress.completed, total: d.progress.total });
    if (type === 'scheduler:updated') scan.enabled = d.enabled;
    if (type === 'scrape:complete') {
      scan.running = false;
      if (d.newJobs || !String(d.label).startsWith('scheduled')) toast(d.newJobs ? `${plural(d.newJobs, 'new posting')} found` : d.failed && !d.succeeded ? 'That site failed to load' : 'Nothing new this time');
      refreshCounts();
      renderSearches();
      emit('scan-done');
    }
    if (type === 'ingest:complete' || type === 'import:complete') {
      if (rest.newCount) toast(`${plural(rest.newCount, 'role')} added`);
      refreshCounts();
      emit('scan-done');
    }
    if (type === 'jobs:high_match') alertJobs(d);
    renderScan();
  };
}

// ---------------------------------------------------------------- Notifications
window.jobbyAlerts = {
  on: () => store.get('alerts', 0) === 1 && 'Notification' in window && Notification.permission === 'granted',
  async toggle() {
    if (this.on()) return store.set('alerts', 0), toast('Notifications off');
    if (!('Notification' in window)) return toast("This browser doesn't support notifications", { error: true });
    if ((await Notification.requestPermission()) !== 'granted') return toast('Notifications are blocked. Allow them for this page in your browser settings', { error: true });
    store.set('alerts', 1);
    toast('Notifications on, while Jobby is open in a tab');
  },
};
function alertJobs({ total, jobs }) {
  const top = jobs?.[0];
  if (!top || !window.jobbyAlerts.on()) return;
  try {
    const n = new Notification(total === 1 ? top.title : `${total} new strong matches`, { body: jobs.slice(0, 3).map((j) => `${j.match_score} ${j.title}, ${j.company}`).join('\n'), tag: `jobby-${top.id}` });
    n.onclick = () => (window.focus(), openSheet(top.id), n.close());
  } catch {
    // Some browsers only allow notifications from a service worker
  }
}

// ---------------------------------------------------------------- Command palette
function palette() {
  if ($('.palette')) return;
  const cmds = [
    ...Object.entries(VIEWS).map(([k, v]) => ({ label: `Go to ${v.title}`, icon: k, act: () => go(`#/${k}`) })),
    { label: 'Bengaluru roles', icon: 'jobs', act: () => go('#/jobs?locationPriority=bangalore') },
    { label: 'Remote roles', icon: 'jobs', act: () => go('#/jobs?locationPriority=remote') },
    { label: 'Internships only', icon: 'jobs', act: () => go('#/jobs?seniority=intern') },
    { label: 'Closing soon', icon: 'jobs', act: () => go('#/jobs?sort=deadline') },
    { label: 'Posted on company sites', icon: 'jobs', act: () => go('#/jobs?directOnly=1') },
    { label: 'Added in the last 24 hours', icon: 'jobs', act: () => go('#/jobs?added=24') },
    { label: 'Add a job by hand', icon: 'plus', act: addJobDialog },
    { label: 'Add a company to scan', icon: 'sources', act: () => go('#/sources?s=add') },
    { label: 'Scan everything now', icon: 'refresh', act: () => startScan() },
    { label: 'Switch light or dark', icon: 'theme', act: toggleTheme },
    { label: 'Keyboard shortcuts', icon: 'more', act: help },
  ];
  openDialog(`<label class="search">${icon('search')}<input type="text" role="combobox" aria-expanded="true" aria-controls="pal-list" placeholder="Search jobs or type a command" autofocus /></label><ul id="pal-list" role="listbox"></ul>`, {
    className: 'palette',
    onMount: (d) => {
      const input = $('input', d);
      const ul = $('ul', d);
      let items = [];
      let cur = 0;
      let token = 0;
      const paint = () => {
        ul.innerHTML = items.map((it, i) => `<li role="option" id="pal-${i}" aria-selected="${i === cur}" data-i="${i}">${it.job ? `<span class="fit ${fitTone(it.job.match_score)}">${it.job.match_score}</span><span><strong>${esc(it.job.title)}</strong><small>${esc(it.job.company)}</small></span>` : `${icon(it.icon)}<span>${esc(it.label)}</span>`}</li>`).join('') || '<li class="muted pad">No matches</li>';
        input.setAttribute('aria-activedescendant', `pal-${cur}`);
        $('[aria-selected="true"]', ul)?.scrollIntoView({ block: 'nearest' });
      };
      const run = (i) => {
        const it = items[i];
        if (!it) return;
        d.close();
        if (it.job) openSheet(it.job.id);
        else it.act();
      };
      const search = async () => {
        const q = input.value.trim().toLowerCase();
        const mine = ++token;
        const hits = cmds.filter((c) => q.split(/\s+/).every((w) => c.label.toLowerCase().includes(w)));
        items = q ? [{ label: `Search jobs for “${input.value.trim()}”`, icon: 'search', act: () => go(`#/jobs?q=${encodeURIComponent(input.value.trim())}`) }, ...hits.slice(0, 5)] : hits;
        cur = 0;
        paint();
        if (q.length < 2) return;
        const r = await api(`/api/jobs?${new URLSearchParams({ q, limit: 7, includeStats: 'false', seniority: 'all', locationPriority: 'all', roleCategory: 'all' })}`).catch(() => ({ jobs: [] }));
        if (mine !== token) return;
        items = [items[0], ...r.jobs.map((job) => ({ job })), ...items.slice(1)];
        paint();
      };
      let t;
      input.addEventListener('input', () => (clearTimeout(t), (t = setTimeout(search, 120))));
      input.addEventListener('keydown', (e) => {
        if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
          e.preventDefault();
          cur = (cur + (e.key === 'ArrowDown' ? 1 : -1) + items.length) % Math.max(1, items.length);
          paint();
        } else if (e.key === 'Enter') {
          e.preventDefault();
          run(cur);
        }
      });
      ul.addEventListener('click', (e) => run(Number(e.target.closest('[data-i]')?.dataset.i)));
      search();
    },
  });
}

// ---------------------------------------------------------------- Theme, help, keys
function toggleTheme() {
  const next = document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark';
  document.documentElement.dataset.theme = next;
  try {
    localStorage.setItem('jobby_theme', next);
  } catch {}
}
function help() {
  const rows = [['J / K', 'Next or previous role'], ['S', 'Save'], ['X', 'Not interested'], ['A', 'Open the posting to apply'], ['M', 'Mark as applied'], ['Z', 'Undo'], ['1 2 3', 'Overview, Reach out, My application'], ['/', 'Search this list'], ['Ctrl or ⌘ K', 'Search everything'], ['G then T J S I A P', 'Today, Jobs, Startups, Internshala, Applications, Profile']];
  openDialog(`<header class="dialog-head"><h2>Keyboard shortcuts</h2><button class="icon-btn" data-close aria-label="Close">${icon('close')}</button></header><dl class="keys">${rows.map(([k, l]) => `<div><dt><kbd>${k}</kbd></dt><dd>${l}</dd></div>`).join('')}</dl>`);
}

let gAt = 0;
document.addEventListener('keydown', (e) => {
  if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
    e.preventDefault();
    return palette();
  }
  if (e.key === 'Escape') {
    if (closePopover()) return void e.preventDefault();
    if (!$('dialog[open]') && document.activeElement?.id === 'search') return document.activeElement.blur();
    if (!$('dialog[open]')) view?.back?.();
    return;
  }
  if (e.metaKey || e.ctrlKey || e.altKey || /^(INPUT|TEXTAREA|SELECT)$/.test(e.target.tagName) || $('dialog[open]') || $('.popover')) return;
  const k = e.key.toLowerCase();
  if (Date.now() - gAt < 900) {
    gAt = 0;
    const to = { t: 'today', j: 'jobs', s: 'startups', i: 'internshala', a: 'tracker', p: 'profile' }[k];
    if (to) return void (e.preventDefault(), go(`#/${to}`));
  }
  if (k === 'g') return void (gAt = Date.now());
  if (e.key === '?') return help();
  if (k === 'z') return void runUndo();
  if (e.key === '/') {
    e.preventDefault();
    return ($('#search') ? $('#search').focus() : palette());
  }
  if (view?.key?.(e)) e.preventDefault();
});

document.addEventListener('click', async (e) => {
  const t = e.target;
  if (t.closest('[data-palette]')) return palette();
  if (t.closest('[data-theme-toggle]')) return toggleTheme();
  if (t.closest('[data-help]')) return help();
  if (t.closest('#scan')) return startScan();
  const more = t.closest('[data-more]');
  if (more)
    return openMenu(more, [...['internshala', 'programs', 'sources', 'profile'].map((k) => ({ label: VIEWS[k].title, icon: k, act: () => go(`#/${k}`) })), { label: 'Search', icon: 'search', act: palette }, { label: scan.running ? `Scanning ${scan.done} of ${scan.total}` : 'Scan now', icon: 'refresh', act: () => !scan.running && startScan() }, { label: 'Light or dark', icon: 'theme', act: toggleTheme }], { align: 'right' });
  const del = t.closest('[data-del-search]');
  if (del) return api(`/api/searches/${del.dataset.delSearch}`, { method: 'DELETE' }).then(renderSearches).catch(fail("Couldn't delete"));
  const saved = t.closest('[data-saved]');
  if (saved) {
    api(`/api/searches/${saved.dataset.saved}/viewed`, { method: 'POST' }).then(renderSearches).catch(() => {});
    if (location.hash === saved.getAttribute('href')) route();
  }
});

on('stats', setCounts);
on('job', () => {
  clearTimeout(window.jobbyCountT);
  window.jobbyCountT = setTimeout(refreshCounts, 400);
});
on('scan', startScan);
on('searches', renderSearches);
let skipRoute = false;
addEventListener('popstate', () => {
  const close = takeLayer();
  if (!close) return;
  skipRoute = true; // the address goes back to the page still on screen
  setTimeout(() => (skipRoute = false), 50);
  close();
});
addEventListener('hashchange', () => skipRoute || route());
addEventListener('focus', askIfApplied);

renderNav();
renderScan();
route();
connect();
if (!['jobs', 'startups', 'internshala'].includes(name)) refreshCounts();
renderSearches();
$('.skip').addEventListener('click', (e) => (e.preventDefault(), $('#main').focus()));
