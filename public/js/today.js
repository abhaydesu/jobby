// The start page: what needs doing today, what's new since the last visit, and this week's pace.

import { $, esc, api, icon, ago, plural, dueLabel, dateTime, dayDiff, fitTone, jobMeta, deadlineTag, lastMoment, patchJob, setStatus, toast, fail, on, emit, openMenu } from './core.js';
import { openSheet } from './detail.js';

export class Today {
  constructor(root) {
    this.root = root;
    this.offs = [on('job', () => this.soon()), on('scan-done', () => this.load()), on('refresh', () => this.load())];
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
    this.timer = setTimeout(() => this.load(), 150);
  }

  async load() {
    try {
      this.data = await api('/api/today');
      this.render();
    } catch (err) {
      this.root.innerHTML = `<div class="page"><div class="empty"><p class="empty-title">Couldn't load today</p><p>${esc(err.message)}</p></div></div>`;
    }
  }

  render() {
    const d = this.data;
    const row = (j, when, note, acts = '') => `<li class="task" data-id="${esc(j.id)}"><span class="task-when ${dayDiff(when) < 0 ? 'late' : ''}">${esc(dueLabel(when))}</span><button type="button" class="task-main" data-open><strong>${esc(j.title)}</strong><span>${esc(j.company)} <span class="sep">·</span> ${esc(note)}</span></button><span class="task-acts">${acts}</span></li>`;
    const used = new Set();
    const once = (list) => list.filter((j) => !used.has(j.id) && used.add(j.id));
    const tasks = [
      ...once(d.interviews).map((j) => row(j, j.interview_at, `Interview, ${new Date(j.interview_at).toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit' })}`, '<button type="button" class="btn btn-sm" data-open="reach">Prepare</button>')),
      ...once(d.actions).map((j) => row(j, j.next_action_at, j.next_action_note || 'Next step', '<button type="button" class="btn btn-sm" data-done>Done</button><button type="button" class="btn btn-sm" data-snooze aria-haspopup="menu" aria-expanded="false">Later</button>')),
      ...once(d.closing).map((j) => row(j, lastMoment(j.deadline_at), j.status === 'saved' ? 'you saved this, applications close' : 'applications close', '<button type="button" class="btn btn-sm" data-open>View</button>')),
      ...once(d.quiet).map((j) => row(j, j.applied_at, `No reply since you applied ${ago(j.applied_at)}`, '<button type="button" class="btn btn-sm" data-open="reach">Follow up</button><button type="button" class="btn btn-sm" data-closejob>Close it</button>')),
    ];
    const setup = d.setup.filter((s) => !s.done);
    const link = { resume: '#/profile?s=resume', batch: '#/profile?s=basics', contact: '#/profile?s=kit', track: '#/jobs' };
    const pct = Math.min(100, Math.round((d.week.applied / d.week.goal) * 100));
    this.root.innerHTML = `
      <div class="page today">
        <header class="page-head"><h1>${new Date().toLocaleDateString('en-IN', { weekday: 'long', day: 'numeric', month: 'long' })}</h1></header>
        <div class="today-grid">
          <div class="stack">
            ${tasks.length ? `<section class="panel"><h2>To do</h2><ul class="tasks">${tasks.join('')}</ul></section>` : ''}
            <section class="panel">
              <div class="panel-head"><h2>${d.picksAreNew ? 'New since your last visit' : 'Best matches you haven’t opened'}</h2>
                <a class="link" href="${d.newCount ? `#/jobs?firstSeenAfter=${encodeURIComponent(d.since)}` : '#/jobs'}">${d.newCount ? `See all ${d.newCount} new` : 'See all jobs'}</a></div>
              ${
                d.picks.length
                  ? `<ul class="picks">${d.picks.map((j) => `<li data-id="${esc(j.id)}"><span class="fit ${fitTone(j.match_score)}">${j.match_score}</span><button type="button" class="pick-main" data-open><strong>${esc(j.title)}</strong><span>${[j.company, ...jobMeta(j)].map(esc).join(' <span class="sep">·</span> ')}</span></button>${deadlineTag(j)}<span class="pick-acts"><button type="button" class="icon-btn" data-save aria-label="Save ${esc(j.title)}" title="Save">${icon('bookmark')}</button><button type="button" class="icon-btn" data-hide aria-label="Not interested in ${esc(j.title)}" title="Not interested">${icon('close')}</button></span></li>`).join('')}</ul>`
                  : '<div class="empty"><p>No roles yet. Scan the career sites to find some.</p><button type="button" class="btn btn-primary" data-scan>Scan now</button></div>'
              }
            </section>
          </div>
          <aside class="stack">
            <section class="panel">
              <div class="panel-head"><h2>This week</h2><button type="button" class="link" data-goal aria-haspopup="menu" aria-expanded="false">Goal: ${d.week.goal}</button></div>
              <p class="big"><strong>${d.week.applied}</strong> ${d.week.applied === 1 ? 'application' : 'applications'}</p>
              <span class="bar bar-lg" role="img" aria-label="${d.week.applied} of ${d.week.goal}"><i style="width:${pct}%"></i></span>
              <p class="muted small">${d.week.applied >= d.week.goal ? 'Goal reached.' : `${d.week.goal - d.week.applied} to go by Sunday.`} Applying within a few days of posting helps more than anything else.</p>
            </section>
            ${setup.length ? `<section class="panel"><h2>Finish setting up</h2><ul class="setup">${d.setup.map((s) => (s.done ? `<li class="done">${icon('check')}<span>${esc(s.label)}</span></li>` : `<li><a href="${link[s.id]}"><strong>${esc(s.label)}</strong><span>${esc(s.hint)}</span></a></li>`)).join('')}</ul></section>` : ''}
            ${
              d.manualChecks.due
                ? `<section class="panel"><div class="panel-head"><h2>Check by hand</h2><a class="link" href="#/sources?s=manual">All ${d.manualChecks.due}</a></div><p class="muted small">Sites Jobby can't read. Open one, look, move on.</p><ul class="plain-list">${d.manualChecks.items.map((m) => `<li><a class="link" href="${esc(m.url)}" target="_blank" rel="noopener noreferrer" data-check="${esc(m.id)}">${esc(m.name)} ${icon('out')}</a><span class="muted small">${m.checkedAt ? esc(ago(m.checkedAt)) : 'never'}</span></li>`).join('')}</ul></section>`
                : ''
            }
          </aside>
        </div>
      </div>`;
  }

  find(id) {
    const d = this.data;
    return [...d.interviews, ...d.actions, ...d.closing, ...d.quiet, ...d.picks].find((j) => j.id === id);
  }

  click(e) {
    const t = e.target;
    if (t.closest('[data-scan]')) return emit('scan');
    const goal = t.closest('[data-goal]');
    if (goal)
      return openMenu(goal, [5, 10, 15, 20, 30].map((n) => ({ label: `${plural(n, 'application')} a week`, checked: n === this.data.week.goal, act: () => api('/api/goal', { method: 'PUT', body: { goal: n } }).then(() => this.load()).catch(fail("Couldn't save")) })), { align: 'right' });
    const chk = t.closest('[data-check]');
    if (chk) return void api('/api/manual-checks/mark', { method: 'POST', body: { id: chk.dataset.check } }).then(() => this.load());
    const li = t.closest('[data-id]');
    const j = li && this.find(li.dataset.id);
    if (!j) return;
    if (t.closest('[data-save]')) return void setStatus(j, 'saved');
    if (t.closest('[data-hide]')) return void setStatus(j, 'dismissed');
    if (t.closest('[data-closejob]')) return void setStatus(j, 'rejected');
    if (t.closest('[data-done]')) {
      const prev = { next_action_at: j.next_action_at, next_action_note: j.next_action_note };
      return void patchJob(j.id, { next_action_at: null, next_action_note: '', log: `Done: ${j.next_action_note || 'next step'}` })
        .then(() => toast('Done', { undo: () => patchJob(j.id, prev) }))
        .catch(fail("Couldn't save"));
    }
    const sn = t.closest('[data-snooze]');
    if (sn)
      return openMenu(sn, [['Tomorrow', 1], ['In 3 days', 3], ['Next week', 7]].map(([label, n]) => ({
        label,
        act: () => {
          const at = new Date();
          at.setDate(at.getDate() + n);
          at.setHours(9, 0, 0, 0);
          patchJob(j.id, { next_action_at: at.toISOString() }).then(() => toast(`Moved to ${dateTime(at)}`)).catch(fail("Couldn't move it"));
        },
      })), { align: 'right' });
    const op = t.closest('[data-open]');
    if (op) openSheet(j.id, { tab: op.dataset.open || 'overview' });
  }
}
