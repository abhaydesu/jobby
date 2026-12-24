// Who you are and what you want: drives matching, eligibility checks, message drafts and form autofill.

import { $, $$, esc, api, icon, toast, fail, emit, LEVELS, plural } from './core.js';

const SECTIONS = [['resume', 'Resume'], ['basics', 'Eligibility'], ['wants', 'What you want'], ['kit', 'Application details'], ['companies', 'Companies'], ['tuning', 'Matching and alerts']];
const CONTACT = [
  ['first_name', 'First name'], ['last_name', 'Last name'], ['email', 'Email', 'email'], ['phone', 'Phone', 'tel'], ['city', 'City'], ['college', 'College'], ['branch', 'Branch'],
  ['linkedin', 'LinkedIn', 'url'], ['github', 'GitHub', 'url'], ['portfolio', 'Portfolio', 'url'], ['resume_link', 'Resume link', 'url'], ['notice', 'Available from'],
];
const WEIGHTS = [['title', 'Role'], ['skills', 'Skills'], ['location', 'Location'], ['salary', 'Pay'], ['experience', 'Experience']];

export class Profile {
  constructor(root, params) {
    this.root = root;
    this.dirty = false;
    root.innerHTML = '<div class="page"><p class="muted">Loading…</p></div>';
    root.onclick = (e) => this.click(e);
    root.oninput = (e) => e.target.closest('form') && this.setDirty(true);
    root.onchange = (e) => this.change(e);
    root.onkeydown = (e) => this.keydown(e);
    this.guard = (e) => this.dirty && e.preventDefault();
    addEventListener('beforeunload', this.guard);
    Promise.all([api('/api/profile'), api('/api/alerts')])
      .then(([p, a]) => {
        this.p = structuredClone(p.profile);
        this.alerts = a;
        this.render();
        const s = params.get('s');
        if (s) $(`#s-${CSS.escape(s)}`, root)?.scrollIntoView();
      })
      .catch((err) => (root.innerHTML = `<div class="page"><div class="empty"><p class="empty-title">Couldn't load your profile</p><p>${esc(err.message)}</p></div></div>`));
  }
  destroy() {
    if (this.dirty) this.save({ quiet: true });
    removeEventListener('beforeunload', this.guard);
    this.root.onclick = this.root.oninput = this.root.onchange = this.root.onkeydown = null;
  }

  setDirty(d) {
    this.dirty = d;
    const bar = $('.save-bar', this.root);
    if (bar) bar.hidden = !d;
  }

  tokens(key, label, hint = '', placeholder = 'Type and press Enter') {
    return `<div class="field wide"><span class="label">${label}</span><div class="tokens" data-tokens="${key}">${(this.p[key] || []).map((v, i) => `<span class="chip">${esc(v)}<button type="button" data-rm="${i}" aria-label="Remove ${esc(v)}">${icon('close')}</button></span>`).join('')}<input placeholder="${placeholder}" aria-label="Add to ${label}" /></div>${hint ? `<small>${hint}</small>` : ''}</div>`;
  }
  checks(key, opts) {
    return `<div class="chips">${opts.map(([v, l]) => `<label class="check-chip"><input type="checkbox" data-list="${key}" value="${v}" ${(this.p[key] || []).includes(v) ? 'checked' : ''} />${l}</label>`).join('')}</div>`;
  }

  render() {
    const p = this.p;
    const c = p.contact || {};
    this.root.onsubmit = (e) => e.preventDefault();
    const y = new Date().getFullYear();
    const min = p.min_salary || 0;
    this.root.innerHTML = `
      <div class="page profile">
        <header class="page-head"><h1>Profile</h1></header>
        <div class="profile-grid">
          <nav class="toc" aria-label="Profile sections">${SECTIONS.map(([k, l]) => `<a href="#/profile?s=${k}" data-jump="${k}">${l}</a>`).join('')}</nav>
          <form autocomplete="off">
            <section class="panel" id="s-resume"><h2>Resume</h2><p class="muted">Paste the text of your resume. Jobby reads your skills, links, CGPA and graduation year from it. Nothing leaves this computer.</p>
              <textarea name="resume_text" rows="9" aria-label="Resume text" placeholder="Open your resume PDF, select all, copy, and paste here">${esc(p.resume_text)}</textarea>
              <div class="row"><button type="button" class="btn btn-primary" data-parse>Fill my profile from this</button><span class="muted small" data-parse-out aria-live="polite"></span></div></section>

            <section class="panel" id="s-basics"><h2>Eligibility</h2><p class="muted">Used to flag roles that aren't open to your batch, degree or CGPA.</p>
              <div class="form-grid">
                <label>Graduation year<select name="graduation_year">${[y - 1, y, y + 1, y + 2, y + 3, y + 4].map((n) => `<option ${n === p.graduation_year ? 'selected' : ''}>${n}</option>`).join('')}</select></label>
                <label>CGPA out of 10<input name="cgpa" type="number" step="0.01" min="0" max="10" value="${p.cgpa ?? ''}" /></label>
                <label>Degree<select name="degree">${['B.Tech', 'B.E', 'BCA', 'B.Sc', 'M.Tech', 'MCA', 'M.Sc', 'MS', 'MBA', 'PhD'].map((d) => `<option ${d === p.degree ? 'selected' : ''}>${d}</option>`).join('')}</select></label>
                <label>Years of experience<input name="experience_years" type="number" step="0.5" min="0" max="40" value="${p.experience_years}" /></label>
              </div></section>

            <section class="panel" id="s-wants"><h2>What you want</h2>
              <div class="form-grid">
                ${this.tokens('target_titles', 'Job titles')}
                ${this.tokens('primary_skills', 'Main skills', 'What you would be happy to be interviewed on.')}
                ${this.tokens('secondary_skills', 'Other skills')}
                ${this.tokens('excluded_skills', 'Skills to avoid', 'Roles built around these rank lower.')}
                ${this.tokens('preferred_locations', 'Places')}
                <div class="field"><span class="label">Level</span>${this.checks('preferred_seniority', ['intern', 'junior', 'mid', 'senior'].map((v) => [v, LEVELS[v]]))}</div>
                <div class="field"><span class="label">Work mode</span>${this.checks('work_modes', [['remote', 'Remote'], ['hybrid', 'Hybrid'], ['onsite', 'On-site']])}</div>
                <label>Lowest pay a year (₹)<input name="min_salary" type="number" step="10000" min="0" value="${min || ''}" placeholder="No minimum" /></label>
              </div></section>

            <section class="panel" id="s-kit"><h2>Application details</h2><p class="muted">Copied into forms with one click from any job (“My details”), and filled in by the browser extension. Stored only on this computer.</p>
              <div class="form-grid">
                ${CONTACT.map(([k, l, t]) => `<label>${l}<input data-contact="${k}" type="${t || 'text'}" value="${esc(c[k] || '')}" ${t === 'url' ? 'placeholder="https://"' : ''} /></label>`).join('')}
                <label class="wide">How messages introduce you<input name="headline" value="${esc(p.headline)}" /></label>
              </div>
              <h3>Saved answers</h3><p class="muted small">The questions every form repeats: why this company, a project you're proud of, relocation, notice period.</p>
              <div data-answers>${(p.answers || []).map((a, i) => this.answer(a, i)).join('')}</div>
              <button type="button" class="btn" data-add-answer>${icon('plus')} Add an answer</button></section>

            <section class="panel" id="s-companies"><h2>Companies</h2><div class="form-grid">${this.tokens('target_companies', 'Favourites', 'Their roles rank a little higher.')}${this.tokens('excluded_companies', 'Hidden', 'New roles from these never appear.')}</div></section>

            <section class="panel" id="s-tuning"><h2>Matching and alerts</h2>
              <div class="weights">${WEIGHTS.map(([k, l]) => `<label>${l}<input type="range" min="0" max="50" step="5" data-weight="${k}" value="${p.weights?.[k] ?? 20}" /><output>${p.weights?.[k] ?? 20}</output></label>`).join('')}</div>
              <div class="form-grid"><label>Notify me about new roles with a fit of<select data-alert>${[60, 70, 75, 80, 85, 90].map((n) => `<option value="${n}" ${n === this.alerts.minScore ? 'selected' : ''}>${n} or higher</option>`).join('')}</select></label>
              <div class="end"><button type="button" class="btn" data-notify>${icon('bell')} <span>${window.jobbyAlerts?.on() ? 'Turn notifications off' : 'Turn notifications on'}</span></button></div></div></section>
          </form>
        </div>
        <div class="save-bar" hidden><span>Unsaved changes</span><button type="button" class="btn btn-primary" data-save>Save profile</button></div>
      </div>`;
    this.setDirty(this.dirty);
  }

  answer(a, i) {
    return `<div class="answer" data-answer="${i}"><input data-q placeholder="Question" aria-label="Question" value="${esc(a.q)}" /><textarea data-a rows="3" placeholder="Your answer" aria-label="Answer">${esc(a.a)}</textarea><button type="button" class="icon-btn" data-rm-answer aria-label="Remove this answer">${icon('close')}</button></div>`;
  }

  /** Form -> this.p, so a re-render never loses typing. */
  collect() {
    const p = this.p;
    const v = (n) => $(`[name="${n}"]`, this.root)?.value ?? '';
    p.resume_text = v('resume_text');
    p.headline = v('headline');
    p.graduation_year = Number(v('graduation_year'));
    p.cgpa = v('cgpa') === '' ? null : Number(v('cgpa'));
    p.degree = v('degree');
    p.experience_years = Number(v('experience_years')) || 0;
    p.min_salary = Number(v('min_salary')) || 0;
    p.contact = Object.fromEntries($$('[data-contact]', this.root).map((i) => [i.dataset.contact, i.value.trim()]));
    p.answers = $$('[data-answer]', this.root).map((d) => ({ q: $('[data-q]', d).value, a: $('[data-a]', d).value }));
    p.weights = Object.fromEntries($$('[data-weight]', this.root).map((i) => [i.dataset.weight, Number(i.value)]));
    for (const k of ['preferred_seniority', 'work_modes']) p[k] = $$(`[data-list="${k}"]:checked`, this.root).map((i) => i.value);
    const full = [p.contact.first_name, p.contact.last_name].filter(Boolean).join(' ');
    if (full) p.name = full;
    return p;
  }

  async save({ quiet = false } = {}) {
    // A token typed but not confirmed with Enter still counts
    $$('[data-tokens] input', this.root).forEach((i) => i.value.trim() && this.addToken(i, { render: false }));
    const body = this.collect();
    this.dirty = false;
    const btn = $('[data-save]', this.root);
    if (btn) (btn.disabled = true), (btn.textContent = 'Saving…');
    try {
      const { profile } = await api('/api/profile', { method: 'PUT', body });
      this.p = structuredClone(profile);
      emit('profile', profile);
      emit('refresh');
      toast('Profile saved. Fit scores updated');
      if (!quiet && this.root.isConnected) this.render();
    } catch (err) {
      this.dirty = true;
      fail("Couldn't save your profile")(err);
      if (btn) (btn.disabled = false), (btn.textContent = 'Save profile');
    }
  }

  addToken(input, { render = true } = {}) {
    const key = input.closest('[data-tokens]').dataset.tokens;
    const vals = input.value.split(',').map((s) => s.trim()).filter(Boolean);
    this.collect();
    const cur = this.p[key] || [];
    this.p[key] = [...cur, ...vals.filter((v) => !cur.some((c) => c.toLowerCase() === v.toLowerCase()))];
    input.value = '';
    if (!render) return;
    this.dirty = true;
    this.rerenderTokens(key, true);
  }
  rerenderTokens(key, focus) {
    const box = $(`[data-tokens="${key}"]`, this.root);
    $$('.chip', box).forEach((c) => c.remove());
    $('input', box).insertAdjacentHTML('beforebegin', (this.p[key] || []).map((v, i) => `<span class="chip">${esc(v)}<button type="button" data-rm="${i}" aria-label="Remove ${esc(v)}">${icon('close')}</button></span>`).join(''));
    if (focus) $('input', box).focus();
    this.setDirty(true);
  }

  keydown(e) {
    const input = e.target.closest('[data-tokens] input');
    if (!input) return;
    if ((e.key === 'Enter' || e.key === ',') && input.value.trim()) {
      e.preventDefault();
      this.addToken(input);
    } else if (e.key === 'Backspace' && !input.value) {
      const key = input.closest('[data-tokens]').dataset.tokens;
      if (!this.p[key]?.length) return;
      this.p[key].pop();
      this.rerenderTokens(key, true);
    }
  }

  async change(e) {
    if (e.target.dataset.weight) $('output', e.target.parentElement).textContent = e.target.value;
    if (e.target.dataset.alert !== undefined) {
      e.stopPropagation();
      try {
        const { minScore } = await api('/api/alerts', { method: 'PUT', body: { minScore: Number(e.target.value) } });
        this.alerts.minScore = minScore;
        toast(`You'll hear about new roles with a fit of ${minScore} or higher`);
      } catch (err) {
        fail("Couldn't save")(err);
      }
    }
  }

  async click(e) {
    const t = e.target;
    const jump = t.closest('[data-jump]');
    if (jump) {
      e.preventDefault();
      history.replaceState(null, '', jump.getAttribute('href'));
      return $(`#s-${jump.dataset.jump}`, this.root).scrollIntoView({ behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
    }
    const rm = t.closest('[data-rm]');
    if (rm) {
      const key = rm.closest('[data-tokens]').dataset.tokens;
      this.p[key].splice(Number(rm.dataset.rm), 1);
      return this.rerenderTokens(key, true);
    }
    if (t.closest('[data-save]')) return this.save();
    if (t.closest('[data-add-answer]')) {
      $('[data-answers]', this.root).insertAdjacentHTML('beforeend', this.answer({ q: '', a: '' }, Date.now()));
      return $('[data-answers] .answer:last-child input', this.root).focus();
    }
    if (t.closest('[data-rm-answer]')) return t.closest('.answer').remove(), this.setDirty(true);
    const n = t.closest('[data-notify]');
    if (n) {
      await window.jobbyAlerts.toggle();
      $('span', n).textContent = window.jobbyAlerts.on() ? 'Turn notifications off' : 'Turn notifications on';
      return;
    }
    if (t.closest('[data-parse]')) return this.parse();
  }

  async parse() {
    const text = $('[name="resume_text"]', this.root).value;
    const out = $('[data-parse-out]', this.root);
    if (text.trim().length < 60) return void (out.textContent = 'Paste the full text of your resume first.');
    try {
      const { extracted: x } = await api('/api/profile/parse-resume', { method: 'POST', body: { resume_text: text } });
      const p = this.collect();
      const got = [];
      if (x.primary_skills?.length) {
        p.primary_skills = x.primary_skills;
        p.secondary_skills = x.secondary_skills || [];
        got.push(plural(x.primary_skills.length + p.secondary_skills.length, 'skill'));
      }
      for (const [k, v] of Object.entries(x.contact || {})) if (v) p.contact[k] = v;
      if (Object.keys(x.contact || {}).length) got.push('contact details');
      if (x.cgpa) (p.cgpa = x.cgpa), got.push(`CGPA ${x.cgpa}`);
      if (x.graduation_year) (p.graduation_year = x.graduation_year), got.push(`graduation in ${x.graduation_year}`);
      if (x.experience_years !== undefined) p.experience_years = x.experience_years;
      if (x.preferred_seniority?.length) p.preferred_seniority = x.preferred_seniority;
      p.target_titles = [...new Set([...(x.target_titles || []), ...(p.target_titles || [])])];
      this.dirty = true;
      this.render();
      $('[data-parse-out]', this.root).textContent = got.length ? `Found ${got.join(', ')}. Check them below, then save.` : "Couldn't find much. Fill in the sections below by hand.";
    } catch (err) {
      out.textContent = `Couldn't read it: ${err.message}`;
    }
  }
}
