// Shared helpers: DOM, API, formatting, toasts, popovers, dialogs and the job actions every view uses.

export const $ = (sel, root = document) => root.querySelector(sel);
export const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));
export const esc = (v = '') => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
export const isMobile = () => matchMedia('(max-width: 860px)').matches;
export const plural = (n, one, many = `${one}s`) => `${Number(n).toLocaleString('en-IN')} ${n === 1 ? one : many}`;
export const bus = new EventTarget();
export const emit = (type, detail) => bus.dispatchEvent(new CustomEvent(type, { detail }));
export const on = (type, fn) => {
  const h = (e) => fn(e.detail);
  bus.addEventListener(type, h);
  return () => bus.removeEventListener(type, h);
};

export const store = {
  get(key, fallback = null) {
    try {
      const v = localStorage.getItem(`jobby_${key}`);
      return v === null ? fallback : JSON.parse(v);
    } catch {
      return fallback;
    }
  },
  set(key, val) {
    try {
      localStorage.setItem(`jobby_${key}`, JSON.stringify(val));
    } catch {}
  },
};

export async function api(url, { body, ...opts } = {}) {
  const res = await fetch(url, {
    ...opts,
    headers: body === undefined ? {} : { 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `Request failed (${res.status})`);
  return data;
}

// ---------------------------------------------------------------- Icons (16px, stroke)
const ICONS = {
  today: '<circle cx="8" cy="8" r="5.5"/><path d="M8 5v3.2l2 1.3"/>',
  jobs: '<rect x="2.5" y="5" width="11" height="8" rx="1.5"/><path d="M6 5V3.8c0-.7.6-1.3 1.3-1.3h1.4c.7 0 1.3.6 1.3 1.3V5M2.5 8.5h11"/>',
  startups: '<path d="M9.5 2.5c2 .2 3.8 2 4 4L9 11 5 7l4.5-4.5zM5 7 2.5 7.5 5 5M9 11l-.5 2.5L11 11M4.5 11.5l-1.5 1.5"/>',
  internshala: '<path d="M8 3 1.8 6 8 9l6.2-3L8 3zM4.5 7.5v3c1 1 2.2 1.4 3.5 1.4s2.5-.4 3.5-1.4v-3"/>',
  tracker: '<rect x="2.5" y="3" width="3" height="10" rx=".8"/><rect x="6.5" y="3" width="3" height="6.5" rx=".8"/><rect x="10.5" y="3" width="3" height="8" rx=".8"/>',
  programs: '<path d="M4 13.5v-11M4 3h8l-1.8 2.7L12 8.5H4"/>',
  sources: '<circle cx="8" cy="8" r="1.4"/><path d="M5.2 10.8a4 4 0 0 1 0-5.6M10.8 5.2a4 4 0 0 1 0 5.6M3.2 12.8a6.8 6.8 0 0 1 0-9.6M12.8 3.2a6.8 6.8 0 0 1 0 9.6"/>',
  profile: '<circle cx="8" cy="5.5" r="2.5"/><path d="M3 13.5c.6-2.6 2.6-4 5-4s4.4 1.4 5 4"/>',
  search: '<circle cx="7" cy="7" r="4.2"/><path d="m10.2 10.2 3.3 3.3"/>',
  close: '<path d="m4 4 8 8M12 4l-8 8"/>',
  back: '<path d="M10 3.5 5.5 8l4.5 4.5"/>',
  down: '<path d="m4.5 6.5 3.5 3.5 3.5-3.5"/>',
  out: '<path d="M6 3.5H3.5v9h9V10M9 3h4v4M13 3 7.5 8.5"/>',
  bookmark: '<path d="M4.5 2.5h7v11L8 10.8l-3.5 2.7v-11z"/>',
  more: '<circle cx="3.5" cy="8" r=".9" fill="currentColor"/><circle cx="8" cy="8" r=".9" fill="currentColor"/><circle cx="12.5" cy="8" r=".9" fill="currentColor"/>',
  filter: '<path d="M2.5 4.5h11M4.5 8h7M6.5 11.5h3"/>',
  check: '<path d="m3.5 8.5 3 3 6-7"/>',
  warn: '<path d="M8 2.5 14 13H2L8 2.5zM8 6.5v3M8 11.3v.2"/>',
  plus: '<path d="M8 3.5v9M3.5 8h9"/>',
  bell: '<path d="M4 11V7a4 4 0 0 1 8 0v4l1 1.2H3L4 11zM6.7 13.8h2.6"/>',
  theme: '<circle cx="8" cy="8" r="5.5"/><path d="M8 2.5v11A5.5 5.5 0 0 0 8 2.5z" fill="currentColor"/>',
  refresh: '<path d="M13 8a5 5 0 1 1-1.5-3.6M13 2.5V5h-2.5"/>',
  copy: '<rect x="5.5" y="5.5" width="8" height="8" rx="1.3"/><path d="M10.5 5.5v-3h-8v8h3"/>',
};
export const icon = (name) => `<svg class="icon" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${ICONS[name] || ''}</svg>`;

// ---------------------------------------------------------------- Formatting
export function ago(iso) {
  const ms = Date.now() - Date.parse(iso || '');
  if (!Number.isFinite(ms)) return '';
  const m = Math.floor(ms / 6e4);
  if (m < 1) return 'just now';
  if (m < 60) return `${m}m ago`;
  if (m < 1440) return `${Math.floor(m / 60)}h ago`;
  const d = Math.floor(m / 1440);
  return d < 31 ? `${d}d ago` : `${Math.floor(d / 30.4)}mo ago`;
}

/** Whole calendar days from today to `iso`; negative = past. */
export function dayDiff(iso) {
  const at = new Date(iso);
  const now = new Date();
  return Math.round((new Date(at.getFullYear(), at.getMonth(), at.getDate()) - new Date(now.getFullYear(), now.getMonth(), now.getDate())) / 864e5);
}
export function dueLabel(iso) {
  const d = dayDiff(iso);
  if (d < -1) return `${-d} days overdue`;
  if (d === -1) return 'Yesterday';
  if (d === 0) return 'Today';
  if (d === 1) return 'Tomorrow';
  if (d < 7) return new Date(iso).toLocaleDateString('en-IN', { weekday: 'long' });
  return shortDate(iso);
}
export const shortDate = (iso) => new Date(iso).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', ...(new Date(iso).getFullYear() === new Date().getFullYear() ? {} : { year: 'numeric' }) });
export const dateTime = (iso) => new Date(iso).toLocaleString('en-IN', { weekday: 'short', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' });
/** ISO -> the local value a date / datetime-local input wants. */
export function toLocalInput(iso, withTime = false) {
  if (!iso) return '';
  const d = new Date(iso);
  const local = new Date(d.getTime() - d.getTimezoneOffset() * 6e4).toISOString();
  return local.slice(0, withTime ? 16 : 10);
}

const money = (v, sym) => (v >= 1000 ? `${sym}${(v / 1000).toFixed(v % 1000 && v < 1e4 ? 1 : 0)}k` : `${sym}${Math.round(v)}`);
const range = (a, b, f) => (f(a) === f(b) ? f(a) : `${f(a)}–${f(b)}`);
export function payLabel(j) {
  const lo = j.salary_min || j.salary_max;
  const hi = j.salary_max || j.salary_min;
  if (!lo) return '';
  const cur = (j.salary_currency || 'USD').toUpperCase();
  if (cur === 'INR') {
    // Stored per year; Indian internships are always quoted per month
    if (j.seniority === 'intern' || /\/\s*mo|per\s+month|monthly|stipend/i.test(j.salary_raw || '') || hi < 250000) return `${range(lo / 12, hi / 12, (v) => money(v, '₹'))}/month`;
    return `₹${range(lo, hi, (v) => String(+(v / 1e5).toFixed(1)))} LPA`;
  }
  const sym = { GBP: '£', EUR: '€' }[cur] || '$';
  return j.seniority === 'intern' ? `${range(lo / 12, hi / 12, (v) => money(v, sym))}/month` : `${range(lo, hi, (v) => money(v, sym))}/year`;
}

export const LEVELS = { intern: 'Internship', junior: 'Fresher', mid: 'Mid-level', senior: 'Senior', staff: 'Staff', lead: 'Lead', executive: 'Executive' };
export const SPECS = {
  general_swe: 'General software', fullstack: 'Full stack', frontend: 'Frontend', backend: 'Backend', ai_ml: 'AI / ML', data: 'Data',
  devops_sec: 'DevOps & security', mobile: 'Mobile', embedded: 'Embedded & hardware', qa: 'QA & testing', product_design: 'Product & design',
};
export const STATUS = { new: 'New', saved: 'Saved', applied: 'Applied', screen: 'Screening', interview: 'Interview', offer: 'Offer', rejected: 'Closed', dismissed: 'Not interested' };
const SOURCE_NAMES = {
  greenhouse: 'Greenhouse', ashby: 'Ashby', lever: 'Lever', smartrecruiters: 'SmartRecruiters', workable: 'Workable', recruitee: 'Recruitee', rippling: 'Rippling',
  pinpoint: 'Pinpoint', workday: 'Workday', oracle_hcm: 'Oracle careers', eightfold: 'Eightfold', keka: 'Keka', zohorecruit: 'Zoho Recruit', freshteam: 'Freshteam', amazon: 'Amazon',
  google: 'Google', atlassian: 'Atlassian', linkedin_guest: 'LinkedIn', linkedin_ext: 'LinkedIn', linkedin_email: 'LinkedIn email', internshala: 'Internshala',
  internshala_email: 'Internshala email', unstop: 'Unstop', cutshort: 'Cutshort', simplify: 'Simplify lists', hackernews: 'HN: Who is hiring', yc: 'Y Combinator', remoteok: 'RemoteOK',
  wwr: 'We Work Remotely', himalayas: 'Himalayas', jobicy: 'Jobicy', remotive: 'Remotive', offcampus: 'Off-campus drives', manual: 'Added by you', custom: 'Careers page',
};
export const sourceName = (t = '') => SOURCE_NAMES[t] || t.replace(/_(ext|email)$/, '').replace(/_/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());
export const initials = (name = '') => name.replace(/[^\p{L}\p{N} ]/gu, '').trim().split(/\s+/).slice(0, 2).map((w) => w[0] || '').join('').toUpperCase() || '?';
export const fitTone = (s) => (s >= 80 ? 'strong' : s >= 65 ? 'good' : s >= 50 ? 'fair' : 'low');
export const everyLabel = (mins) => (mins < 60 ? `${mins} min` : mins < 1440 ? `${Math.round(mins / 60)} h` : 'day');

/** "Closes 1 Jan, 00:00" means the last day to apply is 31 December. */
export function lastMoment(iso) {
  const d = new Date(iso);
  return d.getHours() === 0 && d.getMinutes() === 0 ? new Date(d.getTime() - 6e4) : d;
}
export function deadlineTag(j) {
  if (!j.deadline_at) return '';
  const ms = Date.parse(j.deadline_at) - Date.now();
  if (ms <= 0) return '<span class="tag tag-bad">Closed</span>';
  const d = dayDiff(lastMoment(j.deadline_at));
  if (d > 14) return '';
  return `<span class="tag ${d <= 1 ? 'tag-bad' : d <= 5 ? 'tag-warn' : 'tag-quiet'}">${d === 0 ? 'Closes today' : d === 1 ? 'Closes tomorrow' : `Closes in ${d} days`}</span>`;
}

// ---------------------------------------------------------------- Back button
// Anything opened over a page takes a history step, so Back closes it instead of leaving the page.
let layer = null;
export function pushLayer(close) {
  if (!layer) history.pushState(null, '', location.href);
  layer = close;
}
/** The browser went back, or the page is changing: hands over what was open. */
export function takeLayer() {
  const close = layer;
  layer = null;
  return close;
}
/** Closing from a button walks the history step back. False when nothing was open. */
export function popLayer() {
  if (!layer) return false;
  history.back();
  return true;
}

// ---------------------------------------------------------------- Toasts
let toastTimer = null;
let lastUndo = null;
export function toast(msg, { undo = null, error = false } = {}) {
  const el = $('#toast');
  ($$('dialog[open]').pop() || document.body).append(el); // stays clickable above an open dialog
  clearTimeout(toastTimer);
  lastUndo = undo;
  el.className = `toast${error ? ' toast-error' : ''}`;
  el.innerHTML = `<span>${esc(msg)}</span>${undo ? '<button type="button" class="toast-btn">Undo</button>' : ''}`;
  el.hidden = false;
  if (undo) $('.toast-btn', el).onclick = runUndo;
  toastTimer = setTimeout(() => (el.hidden = true), undo ? 7000 : 4000);
}
document.addEventListener('close', (e) => e.target.contains?.($('#toast')) && document.body.append($('#toast')), true);

export function runUndo() {
  const fn = lastUndo;
  lastUndo = null;
  $('#toast').hidden = true;
  if (fn) fn();
  return Boolean(fn);
}
export const fail = (what) => (err) => toast(`${what}: ${err.message}`, { error: true });

export async function copy(text, label = 'Copied') {
  try {
    await navigator.clipboard.writeText(text);
  } catch {
    const ta = document.createElement('textarea');
    ta.value = text;
    document.body.append(ta);
    ta.select();
    document.execCommand('copy');
    ta.remove();
  }
  toast(label);
}

// ---------------------------------------------------------------- Popover: one at a time, anchored, closes on outside click / Esc
let pop = null;
export function closePopover() {
  if (!pop) return false;
  pop.el.remove();
  pop.anchor.setAttribute('aria-expanded', 'false');
  document.removeEventListener('pointerdown', pop.outside, true);
  const { anchor, onClose } = pop;
  pop = null;
  onClose?.();
  if (anchor.isConnected) anchor.focus({ preventScroll: true });
  return true;
}
export function openPopover(anchor, html, { onMount, onClose, align = 'left', className = '' } = {}) {
  const same = pop?.anchor === anchor;
  closePopover();
  if (same) return null;
  const el = document.createElement('div');
  el.className = `popover ${className}`;
  el.innerHTML = html;
  // Inside an open dialog everything outside it is inert, so the popover has to live in it
  (anchor.closest('dialog') || document.body).append(el);
  const r = anchor.getBoundingClientRect();
  const w = el.offsetWidth;
  const left = Math.max(8, Math.min(innerWidth - w - 8, align === 'right' ? r.right - w : r.left));
  const below = innerHeight - r.bottom - 12;
  el.style.left = `${left}px`;
  if (below < Math.min(el.offsetHeight, 260) && r.top > below) {
    el.style.bottom = `${innerHeight - r.top + 6}px`;
    el.style.maxHeight = `${r.top - 16}px`;
  } else {
    el.style.top = `${r.bottom + 6}px`;
    el.style.maxHeight = `${below}px`;
  }
  anchor.setAttribute('aria-expanded', 'true');
  const outside = (e) => {
    if (!el.contains(e.target) && !anchor.contains(e.target)) closePopover();
  };
  document.addEventListener('pointerdown', outside, true);
  pop = { el, anchor, outside, onClose };
  onMount?.(el);
  (el.querySelector('[autofocus], [aria-checked="true"], button, input') || el).focus?.({ preventScroll: true });
  el.addEventListener('keydown', (e) => {
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
    const items = $$('button:not([disabled]), input', el).filter((x) => x.offsetParent);
    const i = items.indexOf(document.activeElement);
    if (i < 0 || !items.length) return;
    e.preventDefault();
    items[(i + (e.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length].focus();
  });
  return el;
}

/** Menu from [{label, act, icon?, danger?, checked?}] */
export function openMenu(anchor, items, opts = {}) {
  return openPopover(
    anchor,
    items.map((it, i) => `<button type="button" class="menu-item${it.danger ? ' is-danger' : ''}" data-i="${i}" ${it.checked !== undefined ? `aria-checked="${it.checked}" role="menuitemradio"` : ''}>${it.icon ? icon(it.icon) : ''}<span>${esc(it.label)}</span>${it.checked ? icon('check') : ''}</button>`).join(''),
    {
      className: 'menu',
      ...opts,
      onMount: (el) => {
        el.addEventListener('click', (e) => {
          const b = e.target.closest('[data-i]');
          if (!b) return;
          closePopover();
          items[Number(b.dataset.i)].act();
        });
      },
    }
  );
}

// ---------------------------------------------------------------- Dialogs (native <dialog>)
export function openDialog(html, { className = '', onMount } = {}) {
  const d = document.createElement('dialog');
  d.className = `dialog ${className}`;
  d.innerHTML = html;
  document.body.append(d);
  d.addEventListener('close', () => d.remove());
  d.addEventListener('click', (e) => {
    if (e.target === d || e.target.closest('[data-close]')) d.close();
  });
  d.showModal();
  onMount?.(d);
  return d;
}
export function confirmDialog(title, text, action, { danger = true } = {}) {
  return new Promise((resolve) => {
    let ok = false;
    const d = openDialog(
      `<h2>${esc(title)}</h2><p>${esc(text)}</p><div class="dialog-actions"><button class="btn" data-close>Cancel</button><button class="btn ${danger ? 'btn-danger' : 'btn-primary'}" data-ok>${esc(action)}</button></div>`,
      { className: 'dialog-sm', onMount: (el) => ($('[data-ok]', el).onclick = () => ((ok = true), el.close())) }
    );
    d.addEventListener('close', () => resolve(ok));
  });
}

// ---------------------------------------------------------------- Job actions shared by every view
export async function patchJob(id, body) {
  const { job, events } = await api(`/api/jobs/${encodeURIComponent(id)}`, { method: 'PATCH', body });
  emit('job', { job, events });
  return job;
}

export async function setStatus(job, status, { quiet = false } = {}) {
  const prev = { status: job.status, applied_at: job.applied_at, next_action_at: job.next_action_at, next_action_note: job.next_action_note };
  if (prev.status === status) return job;
  try {
    const next = await patchJob(job.id, { status });
    const label = {
      applied: `Marked applied. Follow-up reminder set for ${next.next_action_at ? shortDate(next.next_action_at) : 'later'}`,
      saved: 'Saved',
      dismissed: 'Hidden from your lists',
      new: 'Moved back to new',
    }[status] || `Moved to ${STATUS[status]}`;
    if (!quiet) toast(label, { undo: () => patchJob(job.id, prev).catch(fail("Couldn't undo")) });
    return next;
  } catch (err) {
    fail("Couldn't update")(err);
    return job;
  }
}

export async function blockCompany(job) {
  const ok = await confirmDialog(`Hide everything from ${job.company}?`, 'Current and future roles from this company stop appearing. You can unblock it in Profile.', 'Hide company');
  if (!ok) return;
  try {
    const { dismissedCount } = await api('/api/profile/block-company', { method: 'POST', body: { company: job.company } });
    toast(`Hid ${job.company} (${plural(dismissedCount, 'role')})`);
    emit('refresh');
  } catch (err) {
    fail("Couldn't hide company")(err);
  }
}

// Remember which jobs were opened, so scanning a list twice is quicker
const seen = new Set(store.get('seen', []));
export const isSeen = (id) => seen.has(id);
export function markSeen(id) {
  if (seen.has(id)) return;
  seen.add(id);
  store.set('seen', Array.from(seen).slice(-3000));
}

// After "Apply" opens the site, ask once you're back whether it went through
let pending = null;
export function startApply(job) {
  if (['applied', 'screen', 'interview', 'offer'].includes(job.status)) return;
  pending = job;
}
export function askIfApplied() {
  const job = pending;
  if (!job) return;
  pending = null;
  const bar = $('#ask-bar');
  bar.innerHTML = `<span>Did you apply to <strong>${esc(job.title)}</strong> at ${esc(job.company)}?</span><span class="row"><button class="btn btn-sm" data-no>Not yet</button><button class="btn btn-sm btn-primary" data-yes>Yes, track it</button></span>`;
  bar.hidden = false;
  $('[data-yes]', bar).onclick = () => ((bar.hidden = true), setStatus(job, 'applied'));
  $('[data-no]', bar).onclick = () => {
    bar.hidden = true;
    if (job.status === 'new') setStatus(job, 'saved');
  };
}

export const jobMeta = (j) => [j.location && j.location !== 'Unspecified' ? j.location.replace(/,\s*(Karnataka|Telangana|Maharashtra|Tamil Nadu|Haryana|Uttar Pradesh),?\s*India/i, '').replace(/,\s*India$/i, '') : '', payLabel(j)].filter(Boolean);
