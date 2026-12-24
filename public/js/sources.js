// Where roles come from: every site Jobby reads, adding more, email alerts, and the ones to check by hand.

import { $, $$, esc, api, icon, ago, plural, everyLabel, sourceName, toast, fail, on, emit, confirmDialog } from './core.js';

const TABS = [['sites', 'Sites'], ['add', 'Add more'], ['manual', 'Check by hand'], ['activity', 'Activity']];

export class Sources {
  constructor(root, params) {
    this.root = root;
    this.tab = TABS.some(([k]) => k === params.get('s')) ? params.get('s') : 'sites';
    this.q = '';
    this.view = 'useful';
    this.offs = [on('scan-done', () => this.load()), on('scan-progress', () => this.scanBtn())];
    root.onclick = (e) => this.click(e);
    root.onchange = (e) => this.change(e);
    root.onsubmit = (e) => (e.preventDefault(), this.submit(e.target));
    root.innerHTML = `<div class="page"><header class="page-head"><h1>Sources</h1><div class="row" data-scan-slot></div></header>
      <div class="tabs" role="tablist">${TABS.map(([k, l]) => `<button type="button" role="tab" data-s="${k}">${l}<span class="count" data-c="${k}" hidden></span></button>`).join('')}</div><div data-body></div></div>`;
    this.load();
  }
  destroy() {
    this.offs.forEach((f) => f());
    this.root.onclick = this.root.onchange = this.root.onsubmit = null;
  }

  async load() {
    try {
      const [src, st, man, cand] = await Promise.all([api('/api/sources'), api('/api/scrape/status'), api('/api/manual-checks?all=1'), api('/api/sources/candidates')]);
      Object.assign(this, { sources: src.sources, status: st, manual: man.items, cands: cand.candidates.filter((c) => c.status === 'pending') });
      this.render();
    } catch (err) {
      $('[data-body]', this.root).innerHTML = `<div class="empty"><p class="empty-title">Couldn't load sources</p><p>${esc(err.message)}</p></div>`;
    }
  }

  scanBtn() {
    const slot = $('[data-scan-slot]', this.root);
    const busy = window.jobbyScan?.running;
    if (slot) slot.innerHTML = `<button type="button" class="btn btn-primary" data-scan ${busy ? 'disabled' : ''}>${icon('refresh')} ${busy ? `Scanning ${window.jobbyScan.done} of ${window.jobbyScan.total}` : 'Scan everything now'}</button>`;
  }

  render() {
    if (!this.sources) return;
    this.scanBtn();
    $$('[data-s]', this.root).forEach((b) => b.setAttribute('aria-selected', String(b.dataset.s === this.tab)));
    const due = this.manual.filter((m) => m.due && !m.hidden).length;
    for (const [k, n] of [['manual', due]]) {
      const el = $(`[data-c="${k}"]`, this.root);
      el.textContent = n;
      el.hidden = !n;
    }
    $('[data-body]', this.root).innerHTML = { sites: () => this.sitesHtml(), add: () => this.addHtml(), manual: () => this.manualHtml(), activity: () => this.activityHtml() }[this.tab]();
    if (this.tab === 'sites') {
      $('[name="q"]', this.root).oninput = (e) => ((this.q = e.target.value), this.renderRows());
      this.renderRows();
    }
    if (this.tab === 'add') this.loadEmail();
    history.replaceState(null, '', `#/sources${this.tab === 'sites' ? '' : `?s=${this.tab}`}`);
  }

  filtered() {
    const q = this.q.toLowerCase().trim();
    return this.sources.filter((s) => {
      if (q && !`${s.name} ${sourceName(s.type)}`.toLowerCase().includes(q)) return false;
      if (this.view === 'useful') return s.yield_early > 0 && s.enabled;
      if (this.view === 'failing') return s.error_streak > 0;
      if (this.view === 'off') return !s.enabled;
      return true;
    });
  }

  sitesHtml() {
    const s = this.sources;
    const n = { useful: s.filter((x) => x.yield_early > 0 && x.enabled).length, all: s.length, failing: s.filter((x) => x.error_streak > 0).length, off: s.filter((x) => !x.enabled).length };
    if (!n.useful && this.view === 'useful') this.view = 'all';
    return `
      <p class="lede">${plural(n.all, 'site')}, of which ${n.useful} currently list intern or fresher tech roles you can apply to. Company sites with nothing in India are checked once a day; the rest keep a faster pace.</p>
      <div class="toolbar"><label class="search">${icon('search')}<input type="search" name="q" placeholder="Find a company or board" value="${esc(this.q)}" aria-label="Find a source" /></label>
        <div class="seg" role="tablist">${[['useful', 'With roles for you'], ['all', 'All'], ['failing', 'Failing'], ['off', 'Off']].map(([k, l]) => `<button type="button" data-view="${k}" aria-selected="${this.view === k}">${l} <span class="count">${n[k]}</span></button>`).join('')}</div>
        <label class="inline">Auto-scan <input type="checkbox" class="switch" name="enabled" ${this.status.schedulerEnabled ? 'checked' : ''} /></label></div>
      <div class="table-wrap"><table class="table table-sites"><thead><tr><th>Site</th><th class="num">For you</th><th class="num">In India</th><th>Last checked</th><th>Every</th><th>On</th><th></th></tr></thead><tbody></tbody></table></div>`;
  }

  renderRows() {
    const tb = $('tbody', this.root);
    if (!tb) return;
    const list = this.filtered();
    tb.innerHTML =
      list
        .slice(0, 400)
        .map(
          (s) => `<tr data-id="${esc(s.id)}" class="${s.enabled ? '' : 'is-off'}"><td><strong>${s.careers_url ? `<a href="${esc(s.careers_url)}" target="_blank" rel="noopener noreferrer">${esc(s.name)}</a>` : esc(s.name)}</strong><small>${esc(sourceName(s.type))}</small>${s.error_streak ? `<small class="late">${esc(s.last_error || 'Failed')} (${plural(s.error_streak, 'time')})</small>` : ''}</td>
            <td class="num">${s.yield_early ? `<strong>${s.yield_early}</strong>` : '<span class="muted">0</span>'}</td><td class="num">${s.yield_reachable || '<span class="muted">0</span>'}</td>
            <td>${s.last_scraped_at ? esc(ago(s.last_scraped_at)) : 'Never'}</td><td>${everyLabel(s.effective_interval_mins)}</td>
            <td><input type="checkbox" class="switch" name="src" ${s.enabled ? 'checked' : ''} aria-label="Scan ${esc(s.name)}" /></td>
            <td class="row"><button type="button" class="btn btn-sm" data-run>Check now</button><button type="button" class="icon-btn" data-del aria-label="Remove ${esc(s.name)}" title="Remove">${icon('close')}</button></td></tr>`
        )
        .join('') || '<tr><td colspan="7" class="muted">Nothing here.</td></tr>';
  }

  addHtml() {
    return `
      <div class="cols">
        <section class="panel"><h2>Add a company</h2><p class="muted">Paste its careers page or any job link. Jobby works out which hiring system it uses and starts reading it.</p>
          <form data-form="url" class="row"><input name="url" type="url" required placeholder="https://company.com/careers" aria-label="Careers page link" /><button class="btn btn-primary">Add</button></form><p data-out="url" class="small" aria-live="polite"></p>
          <details><summary>Add by board name instead</summary><form data-form="slug" class="form-grid"><label>Company<input name="name" required /></label><label>System<select name="type">${['greenhouse', 'lever', 'ashby', 'smartrecruiters', 'workable', 'recruitee', 'rippling', 'pinpoint', 'keka', 'freshteam'].map((t) => `<option value="${t}">${sourceName(t)}</option>`).join('')}</select></label><label>Board name in the link<input name="slug" required placeholder="acme" /></label><div class="end"><button class="btn">Add</button></div></form></details></section>
        <section class="panel"><h2>Job alert emails</h2><p class="muted">Turn on alerts at Naukri, LinkedIn, Instahyre or Wellfound, and Jobby reads those emails for roles it can't scrape. Read-only, and only from those senders.</p><div data-email><p class="muted">Loading…</p></div>
          <details><summary>Import a saved email file</summary><form data-form="eml" class="row"><input type="file" name="file" accept=".eml,.mbox,.txt" required aria-label="Email file" /><button class="btn">Import</button></form></details></section>
        <section class="panel"><h2>Browser extension</h2><p class="muted">Fills application forms with your saved details, saves any job page you have open, and captures lists from LinkedIn, Naukri, Wellfound, Instahyre and Cutshort. In Chrome open <code>chrome://extensions</code>, turn on Developer mode, choose “Load unpacked” and pick the <code>extension</code> folder.</p></section>
        <section class="panel"><h2>Found in job posts</h2>${
          this.cands.length
            ? `<p class="muted">Jobby tests these on its own and adds any that list a role you could apply to. Add one now if you know the company.</p><ul class="plain-list">${this.cands.slice(0, 40).map((c) => `<li data-cand="${esc(c.id)}"><span><strong>${esc(c.name)}</strong> <span class="muted small">${esc(sourceName(c.type))}${c.jobs_found ? `, ${plural(c.jobs_found, 'role')}` : ''}</span></span><span class="row"><button type="button" class="btn btn-sm" data-approve>Add</button><button type="button" class="btn btn-sm btn-quiet" data-ignore>Ignore</button></span></li>`).join('')}</ul>`
            : '<p class="muted">New company career pages show up here after a scan. Nothing waiting.</p>'
        }</section>
      </div>`;
  }

  async loadEmail() {
    const box = $('[data-email]', this.root);
    const st = await api('/api/email-sync').catch((err) => ({ err }));
    if (!box?.isConnected) return;
    if (st.err) return void (box.textContent = `Couldn't load: ${st.err.message}`);
    box.innerHTML = st.configured
      ? `<p>Connected to <strong>${esc(st.user)}</strong>. <span class="muted">${st.lastRunAt ? `Checked ${esc(ago(st.lastRunAt))}, ${plural(st.lastFound || 0, 'role')} found.` : 'Not checked yet.'}</span></p>${st.lastError ? `<p class="form-error">Last check failed: ${esc(st.lastError)}</p>` : ''}<div class="row"><button type="button" class="btn" data-email-run>Check now</button><button type="button" class="btn btn-quiet" data-email-off>Disconnect</button></div>`
      : `<form data-form="email" class="form-grid"><label>Email address<input name="user" type="email" required autocomplete="off" /></label><label>App password<input name="password" type="password" required autocomplete="off" /></label>
          <p class="muted small wide">Gmail: turn on 2-step verification, then <a href="https://myaccount.google.com/apppasswords" target="_blank" rel="noopener noreferrer">create an app password</a>. It stays in Jobby's database on this computer.</p>
          <details class="wide"><summary>Other mail provider</summary><div class="form-grid"><label>IMAP server<input name="host" value="${esc(st.host || '')}" /></label><label>Folder<input name="folder" value="${esc(st.folder || '')}" /></label></div></details>
          <p class="form-error wide" role="alert" hidden></p><div class="wide"><button class="btn">Connect</button></div></form>`;
  }

  manualHtml() {
    const groups = [['boards', 'Job boards'], ['companies', 'Companies'], ['broken', 'Not loading right now']];
    const shown = this.manual.filter((m) => this.showHidden || !m.hidden);
    const row = (m) => `<li data-man="${esc(m.id)}" class="${m.due ? '' : 'done'}"><div><a href="${esc(m.url)}" target="_blank" rel="noopener noreferrer" data-visit><strong>${esc(m.name)}</strong> ${icon('out')}</a><p class="muted small">${esc(m.why)}</p></div><span class="row"><span class="muted small">${m.checkedAt ? esc(ago(m.checkedAt)) : 'Never checked'}</span><button type="button" class="btn btn-sm" data-checked>Checked</button><button type="button" class="btn btn-sm btn-quiet" data-hide>${m.hidden ? 'Show' : 'Hide'}</button></span></li>`;
    return `<p class="lede">These have real openings but block automated reading. Opening a link marks it checked; boards come due again after 3 days, companies after a week.</p>
      ${groups.map(([g, l]) => { const items = shown.filter((m) => m.group === g).sort((a, b) => Number(b.due) - Number(a.due)); return items.length ? `<section><h2 class="group-title">${l}</h2><ul class="manual panel">${items.map(row).join('')}</ul></section>` : ''; }).join('')}
      <button type="button" class="link" data-show-hidden>${this.showHidden ? 'Leave out hidden ones' : 'Show hidden ones'}</button>`;
  }

  activityHtml() {
    return `<div class="table-wrap"><table class="table"><thead><tr><th>Site</th><th>When</th><th class="num">Listed</th><th class="num">New</th><th class="num">Took</th><th>Result</th></tr></thead><tbody>${
      this.status.recentLogs.map((l) => `<tr><td>${esc(l.source_name)}</td><td>${esc(ago(l.finished_at))}</td><td class="num">${l.fetched_count}</td><td class="num">${l.new_count || '<span class="muted">0</span>'}</td><td class="num">${(l.duration_ms / 1000).toFixed(1)} s</td><td>${l.status === 'success' ? 'OK' : `<span class="late">${esc(l.error_message)}</span>`}</td></tr>`).join('') || '<tr><td colspan="6" class="muted">No scans yet.</td></tr>'
    }</tbody></table></div>`;
  }

  async submit(form) {
    const data = Object.fromEntries(new FormData(form));
    const btn = $('button:not([type="button"])', form);
    btn.disabled = true;
    try {
      if (form.dataset.form === 'url') {
        const out = $('[data-out="url"]', this.root);
        out.textContent = 'Looking at the page…';
        const r = await api('/api/import/url', { method: 'POST', body: data });
        const found = r.scrapeResult?.results?.[0]?.fetched ?? r.jobsFound;
        out.textContent = r.ok ? `Added${r.source ? ` ${r.source.name}` : ''}${r.detectedAts ? ` (${sourceName(r.detectedAts.type)})` : ''}. ${found !== undefined ? `${plural(found, 'role')} read.` : 'It will be read on the next scan.'}` : "Couldn't recognise a hiring system there. Try the link of a single job on that site.";
        if (r.ok) form.reset();
      } else if (form.dataset.form === 'slug') {
        await api('/api/sources', { method: 'POST', body: data });
        toast(`Added ${data.name}. Reading it now`);
        form.reset();
      } else if (form.dataset.form === 'eml') {
        const res = await fetch('/api/import/eml', { method: 'POST', headers: { 'Content-Type': 'message/rfc822' }, body: await data.file.text() });
        const r = await res.json();
        if (!res.ok) throw new Error(r.error);
        toast(`${plural(r.parsedCount, 'role')} read, ${r.newCount} new`);
      } else if (form.dataset.form === 'email') {
        btn.textContent = 'Signing in…';
        await api('/api/email-sync', { method: 'PUT', body: data });
        toast('Email connected');
        emit('scan', { sourceId: 'email-import' });
        this.loadEmail();
      }
    } catch (err) {
      const p = $('.form-error', form);
      if (p) {
        p.textContent = err.message;
        p.hidden = false;
        btn.textContent = 'Connect';
      } else {
        const out = $('[data-out="url"]', this.root);
        if (form.dataset.form === 'url' && out) out.textContent = `Couldn't open that page: ${err.message}`;
        else fail("That didn't work")(err);
      }
    } finally {
      btn.disabled = false;
    }
  }

  async change(e) {
    const { name, checked } = e.target;
    try {
      if (name === 'enabled') {
        await api('/api/scrape/schedule', { method: 'PUT', body: { enabled: checked } });
        this.status.schedulerEnabled = checked;
        toast(checked ? 'Auto-scan on' : 'Auto-scan off. Use “Scan everything now” when you want new roles');
      } else if (name === 'src') {
        const id = e.target.closest('tr').dataset.id;
        await api(`/api/sources/${encodeURIComponent(id)}`, { method: 'PATCH', body: { enabled: checked } });
        this.sources.find((s) => s.id === id).enabled = checked;
        e.target.closest('tr').classList.toggle('is-off', !checked);
      }
    } catch (err) {
      e.target.checked = !checked;
      fail("Couldn't save")(err);
    }
  }

  async click(e) {
    const t = e.target;
    const s = t.closest('[data-s]');
    if (s) return (this.tab = s.dataset.s), this.render();
    const v = t.closest('[data-view]');
    if (v) return (this.view = v.dataset.view), this.render();
    if (t.closest('[data-scan]')) return emit('scan');
    if (t.closest('[data-show-hidden]')) return (this.showHidden = !this.showHidden), this.render();
    try {
      const tr = t.closest('tr[data-id]');
      if (tr && t.closest('[data-run]')) return emit('scan', { sourceId: tr.dataset.id });
      if (tr && t.closest('[data-del]')) {
        const src = this.sources.find((x) => x.id === tr.dataset.id);
        if (!(await confirmDialog(`Remove ${src.name}?`, 'Its untracked roles are deleted too; anything you saved or applied to stays. Built-in sites come back on restart, so switch those off instead.', 'Remove'))) return;
        await api(`/api/sources/${encodeURIComponent(src.id)}`, { method: 'DELETE' });
        toast(`Removed ${src.name}`);
        return this.load();
      }
      const c = t.closest('[data-cand]');
      if (c && (t.closest('[data-approve]') || t.closest('[data-ignore]'))) {
        const ok = Boolean(t.closest('[data-approve]'));
        await api(`/api/sources/candidates/${encodeURIComponent(c.dataset.cand)}`, { method: 'PATCH', body: { action: ok ? 'approve' : 'disable' } });
        c.remove();
        if (ok) toast('Added. Reading it now');
        return;
      }
      const m = t.closest('[data-man]');
      if (m) {
        const item = this.manual.find((x) => x.id === m.dataset.man);
        const body = t.closest('[data-hide]') ? { checked: false, hidden: !item.hidden } : t.closest('[data-checked]') || t.closest('[data-visit]') ? {} : null;
        if (!body) return;
        await api('/api/manual-checks/mark', { method: 'POST', body: { id: item.id, ...body } });
        return this.load();
      }
      if (t.closest('[data-email-run]')) return emit('scan', { sourceId: 'email-import' });
      if (t.closest('[data-email-off]')) {
        await api('/api/email-sync', { method: 'DELETE' });
        toast('Disconnected and password removed');
        this.loadEmail();
      }
    } catch (err) {
      fail("That didn't work")(err);
    }
  }
}
