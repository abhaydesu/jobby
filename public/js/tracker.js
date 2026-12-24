// Applications: a drag-and-drop board of everything in play, and how the search is going overall.

import { $, $$, esc, api, icon, ago, plural, dueLabel, dayDiff, shortDate, lastMoment, STATUS, sourceName, setStatus, toast, fail, on, openDialog, isMobile, store, emit } from './core.js';
import { openSheet } from './detail.js';

const COLS = ['saved', 'applied', 'screen', 'interview', 'offer', 'rejected'];

export class Tracker {
  constructor(root) {
    this.root = root;
    this.col = store.get('board_col', 'applied');
    this.offs = [on('job', () => this.soon())];
    root.innerHTML = '<div class="page"><p class="muted">Loading…</p></div>';
    root.onclick = (e) => this.click(e);
    this.load();
  }
  destroy() {
    this.offs.forEach((f) => f());
    clearTimeout(this.timer);
    this.root.onclick = null;
  }
  soon() {
    clearTimeout(this.timer);
    this.timer = setTimeout(() => this.load(), 120);
  }

  async load() {
    try {
      const [jobs, insights] = await Promise.all([
        api(`/api/jobs?${new URLSearchParams({ status: COLS.join(','), seniority: 'all', roleCategory: 'all', locationPriority: 'all', hideDismissed: 'false', sortBy: 'first_seen', limit: 200, includeStats: 'false' })}`),
        api('/api/insights'),
      ]);
      this.jobs = jobs.jobs;
      this.ins = insights;
      this.render();
    } catch (err) {
      this.root.innerHTML = `<div class="page"><div class="empty"><p class="empty-title">Couldn't load applications</p><p>${esc(err.message)}</p></div></div>`;
    }
  }

  render() {
    const by = Object.fromEntries(COLS.map((c) => [c, this.jobs.filter((j) => j.status === c)]));
    // What needs attention first: a due step, then the most recent
    for (const c of COLS) by[c].sort((a, b) => (a.next_action_at || '9').localeCompare(b.next_action_at || '9') || (b.applied_at || b.first_seen_at).localeCompare(a.applied_at || a.first_seen_at));
    const any = this.jobs.length > 0;
    this.root.innerHTML = `
      <div class="page page-wide">
        <header class="page-head"><h1>Applications</h1><div class="row">
          <button type="button" class="btn btn-primary" data-add>${icon('plus')} Add a job</button>
          ${any ? '<a class="btn" href="/api/calendar.ics" download>Calendar file</a><a class="btn" href="/api/export/csv?scope=pipeline" download>Export CSV</a>' : ''}</div></header>
        ${this.ins.funnel.applied ? this.insightsHtml() : ''}
        ${
          any
            ? `<div class="seg m-only board-tabs">${COLS.map((c) => `<button type="button" data-col-tab="${c}" aria-selected="${c === this.col}">${STATUS[c]} <span class="count">${by[c].length}</span></button>`).join('')}</div>
              <div class="board">${COLS.map((c) => `<section class="col ${c === this.col ? 'is-active' : ''}" data-col="${c}" aria-label="${STATUS[c]}"><h2>${STATUS[c]} <span class="count">${by[c].length}</span></h2><ul>${by[c].map((j) => this.card(j)).join('')}</ul></section>`).join('')}</div>`
            : `<div class="empty panel"><p class="empty-title">Nothing tracked yet</p><p>Save a role or mark it applied and it shows up here, with a reminder to follow up after a week. Found something elsewhere? Add it by hand.</p><a class="btn btn-primary" href="#/jobs">Browse jobs</a></div>`
        }
      </div>`;
    this.bindDrag();
  }

  card(j) {
    const due = j.interview_at && dayDiff(j.interview_at) >= 0 ? ['Interview', j.interview_at] : j.next_action_at ? [j.next_action_note || 'Next step', j.next_action_at] : null;
    const late = due && dayDiff(due[1]) < 0;
    const quiet = !due && j.status === 'applied' && j.applied_at && dayDiff(j.applied_at) <= -14;
    return `<li class="card" draggable="true" data-id="${esc(j.id)}"><button type="button" class="card-main" data-open>
      <strong>${esc(j.title)}</strong><span>${esc(j.company)}</span></button>
      ${due ? `<p class="card-due ${late ? 'late' : ''}">${esc(due[0])}, ${esc(dueLabel(due[1]).replace(/^(?:Today|Yesterday|Tomorrow)$/, (w) => w.toLowerCase()))}</p>` : quiet ? `<p class="card-due late">No reply for ${-dayDiff(j.applied_at)} days</p>` : ''}
      <p class="card-foot">${j.applied_at ? `Applied ${esc(shortDate(j.applied_at))}` : `Saved, ${j.deadline_at ? `closes ${esc(shortDate(lastMoment(j.deadline_at)))}` : `posted ${esc(ago(j.posted_at || j.first_seen_at))}`}`}${j.is_active ? '' : ' · <span class="late">no longer listed</span>'}</p></li>`;
  }

  insightsHtml() {
    const i = this.ins;
    const f = i.funnel;
    const max = Math.max(i.goal, ...i.weeks.map((w) => w.applied), 1);
    const best = i.bySource.filter((s) => s.applied >= 5).sort((a, b) => b.replies / b.applied - a.replies / a.applied)[0];
    return `<section class="panel insights" aria-label="Progress">
      <div class="funnel">${[['Applied', f.applied], ['Heard back', f.screen], ['Interviewed', f.interview], ['Offers', f.offer]].map(([l, n]) => `<div><strong>${n}</strong><span>${l}</span></div>`).join('')}</div>
      <div class="weeks" role="img" aria-label="Applications per week: ${i.weeks.map((w) => w.applied).join(', ')}">${i.weeks.map((w, n) => `<span title="Week of ${esc(shortDate(w.start))}: ${plural(w.applied, 'application')}"><i style="height:${Math.max(3, (w.applied / max) * 100)}%" class="${n === 7 ? 'now' : ''}"></i></span>`).join('')}</div>
      <p class="muted small">Applications a week, over the last eight weeks. ${i.replyRate === null || f.applied < 5 ? '' : `${i.replyRate}% got a reply.`} ${best ? `${esc(best.name === 'Company sites' ? best.name : sourceName(best.name))} do best at ${Math.round((best.replies / best.applied) * 100)}%.` : ''}</p>
    </section>`;
  }

  bindDrag() {
    let id = null;
    const cols = $$('.col', this.root);
    $$('.card', this.root).forEach((c) => {
      c.addEventListener('dragstart', (e) => {
        id = c.dataset.id;
        e.dataTransfer.effectAllowed = 'move';
        e.dataTransfer.setData('text/plain', id);
        requestAnimationFrame(() => c.classList.add('dragging'));
      });
      c.addEventListener('dragend', () => {
        c.classList.remove('dragging');
        cols.forEach((x) => x.classList.remove('over'));
      });
    });
    cols.forEach((col) => {
      col.addEventListener('dragover', (e) => {
        if (!id) return;
        e.preventDefault();
        cols.forEach((x) => x.classList.toggle('over', x === col));
      });
      col.addEventListener('drop', (e) => {
        e.preventDefault();
        const j = this.jobs.find((x) => x.id === id);
        id = null;
        if (j && j.status !== col.dataset.col) setStatus(j, col.dataset.col);
      });
    });
  }

  click(e) {
    const tab = e.target.closest('[data-col-tab]');
    if (tab) {
      this.col = tab.dataset.colTab;
      store.set('board_col', this.col);
      return this.render();
    }
    if (e.target.closest('[data-add]')) return addJobDialog();
    const card = e.target.closest('.card');
    if (card && e.target.closest('[data-open]')) openSheet(card.dataset.id, { tab: 'track' });
  }
}

export function addJobDialog() {
  openDialog(
    `<form><header class="dialog-head"><h2>Add a job</h2><button type="button" class="icon-btn" data-close aria-label="Close">${icon('close')}</button></header>
      <p class="muted">For anything Jobby didn't find: a referral, a campus drive, a link from a friend.</p>
      <div class="form-grid">
        <label>Job title<input name="title" required autofocus /></label>
        <label>Company<input name="company" required /></label>
        <label class="wide">Link<input name="apply_url" type="url" placeholder="https://" /></label>
        <label>Location<input name="location" placeholder="Bengaluru" /></label>
        <label>Stage<select name="status">${COLS.map((c) => `<option value="${c}">${STATUS[c]}</option>`).join('')}</select></label>
        <label>Apply by<input name="deadline_at" type="date" /></label>
        <label class="wide">Notes<textarea name="notes" rows="3"></textarea></label>
      </div>
      <p class="form-error" role="alert" hidden></p>
      <div class="dialog-actions"><button type="button" class="btn" data-close>Cancel</button><button class="btn btn-primary">Add job</button></div></form>`,
    {
      onMount: (d) =>
        $('form', d).addEventListener('submit', async (e) => {
          e.preventDefault();
          const body = Object.fromEntries(new FormData(e.target));
          if (body.deadline_at) body.deadline_at = new Date(`${body.deadline_at}T23:59`).toISOString();
          try {
            const { job } = await api('/api/jobs', { method: 'POST', body });
            d.close();
            emit('job', { job });
            toast(`Added ${job.title}`);
          } catch (err) {
            const p = $('.form-error', d);
            p.textContent = err.message;
            p.hidden = false;
          }
        }),
    }
  );
}
