// Fellowships, research programs, contests and other things with a fixed deadline that aren't ordinary jobs.

import { $, esc, api, icon, dayDiff, shortDate, fail, toast } from './core.js';

const FIELDS = { 'software-ai': 'Software & AI', research: 'Research', quant: 'Quant', product: 'Product', design: 'Design', hardware: 'Hardware' };
const nice = (s) => FIELDS[s] || s.replace(/[-_]/g, ' ').replace(/^\w/, (c) => c.toUpperCase());

export class Programs {
  constructor(root) {
    this.root = root;
    this.kind = '';
    this.field = '';
    root.innerHTML = '<div class="page"><p class="muted">Loading…</p></div>';
    root.onclick = (e) => this.click(e);
    root.onchange = (e) => {
      if (e.target.name) this[e.target.name] = e.target.value;
      this.render();
    };
    api('/api/programs')
      .then((d) => ((this.data = d), this.render()))
      .catch((err) => (root.innerHTML = `<div class="page"><div class="empty"><p class="empty-title">Couldn't load programs</p><p>${esc(err.message)}</p></div></div>`));
  }
  destroy() {
    this.root.onclick = this.root.onchange = null;
  }

  render() {
    const all = this.data.programs;
    const uniq = (k) => [...new Set(all.map((p) => p[k]).filter(Boolean))].sort();
    const list = all.filter((p) => (!this.kind || p.kind === this.kind) && (!this.field || p.field === this.field));
    const group = (p) => {
      if (!p.deadline) return 'No fixed deadline';
      const d = dayDiff(`${p.deadline}T12:00`);
      return d <= 7 ? 'This week' : d <= 31 ? 'Within a month' : 'Later';
    };
    const groups = {};
    for (const p of list) (groups[group(p)] ||= []).push(p);
    const sel = (name, label, opts) => `<select name="${name}" aria-label="${label}"><option value="">${label}</option>${opts.map((o) => `<option value="${esc(o)}" ${this[name] === o ? 'selected' : ''}>${esc(nice(o))}</option>`).join('')}</select>`;
    const c = this.data.credit;
    this.root.innerHTML = `
      <div class="page">
        <header class="page-head"><div><h1>Programs and contests</h1><p class="muted">Internships, fellowships and competitions with a deadline. Dates come from the list below, so confirm them on the official page.</p></div>
          <div class="row">${sel('kind', 'All types', uniq('kind'))}${sel('field', 'All fields', uniq('field'))}</div></header>
        ${this.data.error && !all.length ? `<div class="empty"><p class="empty-title">Couldn't reach the list</p><p>${esc(this.data.error)}</p></div>` : ''}
        ${['This week', 'Within a month', 'Later', 'No fixed deadline'].filter((g) => groups[g]).map((g) => `<section><h2 class="group-title">${g}</h2><ul class="programs panel">${groups[g].map((p) => this.row(p)).join('')}</ul></section>`).join('') || (all.length ? '<div class="empty"><p>Nothing matches. Try another type or field.</p></div>' : '')}
        <p class="credit">List: <a href="${esc(c.url)}" target="_blank" rel="noopener noreferrer">${esc(c.text.split(',')[0])}</a>, used under <a href="${esc(c.license)}" target="_blank" rel="noopener noreferrer">CC BY 4.0</a>. Filtered and regrouped by Jobby.</p>
      </div>`;
  }

  row(p) {
    const d = p.deadline ? dayDiff(`${p.deadline}T12:00`) : null;
    return `<li data-id="${esc(p.id)}"><span class="task-when ${d !== null && d <= 3 ? 'late' : ''}">${d === null ? 'Open' : d === 0 ? 'Today' : `${esc(shortDate(`${p.deadline}T12:00`))}<small>${d} ${d === 1 ? 'day' : 'days'}</small>`}</span>
      <div><a class="job-title" href="${esc(p.url)}" target="_blank" rel="noopener noreferrer">${esc(p.name)}</a><p class="job-meta">${[p.org, p.place, p.kind].filter(Boolean).map(esc).join(' <span class="sep">·</span> ')}</p>${p.who ? `<p class="small muted">${esc(p.who.replace(/^[a-z]/, (c) => c.toUpperCase()))}</p>` : ''}</div>
      <span class="row"><button type="button" class="btn btn-sm" data-track>Track</button><button type="button" class="icon-btn" data-hide aria-label="Hide ${esc(p.name)}" title="Hide">${icon('close')}</button></span></li>`;
  }

  async click(e) {
    const li = e.target.closest('li[data-id]');
    const p = li && this.data.programs.find((x) => x.id === li.dataset.id);
    if (!p) return;
    try {
      if (e.target.closest('[data-hide]')) {
        await api(`/api/programs/${encodeURIComponent(p.id)}`, { method: 'DELETE' });
        this.data.programs = this.data.programs.filter((x) => x !== p);
        this.render();
      } else if (e.target.closest('[data-track]')) {
        await api('/api/jobs', { method: 'POST', body: { title: p.name, company: p.org || p.kind, apply_url: p.url, location: p.place, description: p.who, deadline_at: p.deadline ? new Date(`${p.deadline}T23:59`).toISOString() : null, status: 'saved' } });
        toast('Added to Applications under Saved');
      }
    } catch (err) {
      fail("That didn't work")(err);
    }
  }
}
