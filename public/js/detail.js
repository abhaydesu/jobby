// The job detail pane: used beside the list, full-screen on phones, and in a side sheet elsewhere.

import {
  $, $$, esc, api, icon, ago, shortDate, dateTime, lastMoment, dayDiff, toLocalInput, payLabel, LEVELS, STATUS, SPECS, sourceName, initials, fitTone, deadlineTag,
  toast, fail, copy, pushLayer, popLayer, openMenu, openPopover, closePopover, patchJob, setStatus, blockCompany, startApply, markSeen, on, isMobile,
} from './core.js';

let profileCache = null;
export const getProfile = async (force = false) => (profileCache = !force && profileCache ? profileCache : (await api('/api/profile')).profile);
on('profile', (p) => (profileCache = p));

const TRACKED = ['saved', 'applied', 'screen', 'interview', 'offer', 'rejected'];

export class JobDetail {
  constructor(el, { onClose = null } = {}) {
    this.el = el;
    this.onClose = onClose;
    this.job = null;
    this.tab = 'overview';
    this.off = on('job', ({ job, events }) => {
      if (this.job?.id !== job.id) return;
      this.job = { ...this.job, ...job, description_html: this.job.description_html, description_text: this.job.description_text };
      if (events) this.events = events;
      if (!this.el.contains(document.activeElement) || !/^(INPUT|TEXTAREA)$/.test(document.activeElement.tagName)) this.render();
      else this.renderHead();
    });
    el.addEventListener('click', (e) => this.click(e));
    el.addEventListener('change', (e) => this.change(e));
  }

  destroy() {
    this.flushNotes();
    this.off();
  }

  empty(title = 'Pick a role to read it here', hint = '') {
    this.job = null;
    this.el.innerHTML = `<div class="empty"><p class="empty-title">${esc(title)}</p>${hint ? `<p>${esc(hint)}</p>` : ''}</div>`;
  }

  async open(id, { tab } = {}) {
    this.flushNotes();
    if (tab) this.tab = tab;
    const token = (this.token = Symbol('open'));
    try {
      const [data, profile] = await Promise.all([api(`/api/jobs/${encodeURIComponent(id)}`), getProfile()]);
      if (token !== this.token) return; // a newer selection won
      Object.assign(this, { job: data.job, outreach: data.outreach, events: data.events || [], profile });
      markSeen(id);
      this.render();
      this.el.scrollTop = 0;
    } catch (err) {
      if (token === this.token) this.empty("Couldn't open this role", err.message);
    }
  }

  render() {
    const j = this.job;
    if (!j) return;
    const n = { reach: (j.contacts || []).filter((c) => c.kind !== 'web').length };
    this.el.innerHTML = `
      <div class="d-head">${this.headHtml()}</div>
      <div class="tabs" role="tablist">
        ${[['overview', 'Overview'], ['reach', `Reach out${n.reach ? ` <span class="count">${n.reach}</span>` : ''}`], ['track', 'My application']]
          .map(([k, l]) => `<button type="button" role="tab" aria-selected="${this.tab === k}" data-tab="${k}">${l}</button>`)
          .join('')}
      </div>
      <div class="d-body" role="tabpanel">${this.tab === 'reach' ? this.reachHtml() : this.tab === 'track' ? this.trackHtml() : this.overviewHtml()}</div>`;
    if (this.tab === 'overview') this.highlight();
    if (this.tab === 'reach') this.syncDraft('coldEmail');
  }

  renderHead() {
    $('.d-head', this.el).innerHTML = this.headHtml();
  }

  headHtml() {
    const j = this.job;
    const applied = ['applied', 'screen', 'interview', 'offer'].includes(j.status);
    const facts = [j.location !== 'Unspecified' ? j.location : '', { remote: /remote/i.test(j.location) ? '' : 'Remote', hybrid: 'Hybrid', onsite: 'On-site' }[j.work_mode], LEVELS[j.seniority]].filter(Boolean);
    return `
      ${this.onClose ? `<button type="button" class="icon-btn d-back" data-act="close" aria-label="Back">${icon(isMobile() ? 'back' : 'close')}</button>` : ''}
      <div class="d-title">
        <span class="avatar" aria-hidden="true">${esc(initials(j.company))}</span>
        <div>
          <h2>${esc(j.title)}</h2>
          <p class="d-company">${esc(j.company)}</p>
          <p class="d-facts">${[...new Set(facts)].map(esc).join(' <span class="sep">·</span> ')}</p>
        </div>
      </div>
      <div class="d-tags">${payLabel(j) ? `<span class="pay">${esc(payLabel(j))}</span>` : ''}${deadlineTag(j)}${!j.is_active ? '<span class="tag tag-bad">No longer listed</span>' : ''}</div>
      <div class="d-actions">
        ${j.apply_url ? `<a class="btn ${applied ? '' : 'btn-primary'}" href="${esc(j.apply_url)}" target="_blank" rel="noopener noreferrer" data-act="apply">${applied ? 'Open posting' : 'Apply'} ${icon('out')}</a>` : ''}
        ${
          j.status === 'new' || j.status === 'dismissed'
            ? `<button type="button" class="btn" data-act="save">${icon('bookmark')} Save</button><button type="button" class="btn" data-act="applied">${icon('check')} I applied</button>`
            : `<button type="button" class="btn status-btn s-${j.status}" data-act="status" aria-haspopup="menu" aria-expanded="false">${esc(STATUS[j.status])} ${icon('down')}</button>`
        }
        <button type="button" class="btn" data-act="kit" aria-haspopup="dialog" aria-expanded="false">${icon('copy')} My details</button>
        <button type="button" class="icon-btn" data-act="more" aria-label="More actions" aria-haspopup="menu" aria-expanded="false">${icon('more')}</button>
      </div>`;
  }

  overviewHtml() {
    const j = this.job;
    const b = j.match_breakdown || {};
    const el = b.eligibility || {};
    const live = j.liveness || { level: 'ok', reasons: [] };
    const warnings = [
      ...(el.note ? [`${el.note}. ${el.fit === 'batch_mismatch' ? `Your profile says ${this.profile.graduation_year}.` : 'You may not be eligible.'}`] : []),
      ...(j.red_flags || []).map(
        (f) =>
          ({
            'Asks for money': 'The posting mentions a fee or deposit. Real employers never charge you to apply, train or join.',
            'Applies over WhatsApp/Telegram': 'Applications go through WhatsApp or Telegram. Check that the company is real before sharing documents.',
            'Service bond': 'Mentions a service bond. Read the terms before accepting.',
            'Unpaid or equity-only': 'Looks unpaid or paid only in equity.',
          })[f] || f
      ),
      ...(live.level !== 'ok' ? [`May not be a live opening: ${live.reasons.join(', ').toLowerCase()}.`] : []),
    ];
    const cov = this.outreach?.atsCoverage || {};
    const have = cov.matched?.length ? cov.matched : (j.skills || []).filter((s) => !(cov.missing || []).includes(s));
    const dims = Object.entries({ title: 'Role', skills: 'Skills', location: 'Location', experience: 'Experience', salary: 'Pay' })
      .map(([k, l]) => ({ l, ...(b.dimensions?.[k] || {}) }))
      .filter((d) => d.max);
    const posted = j.posted_at ? `${ago(j.posted_at)} (${shortDate(j.posted_at)})` : `Not stated. First seen ${ago(j.first_seen_at)}`;
    const rows = [
      ['Posted', posted],
      ['Apply by', j.deadline_at ? dateTime(lastMoment(j.deadline_at)) : ''],
      ['Experience', j.experience_min !== null && j.experience_min !== undefined ? `${j.experience_min}${j.experience_max ? `–${j.experience_max}` : '+'} years` : ''],
      ['Batch', el.batches?.length ? el.batches.join(', ') : ''],
      ['Minimum CGPA', el.minCgpa ? `${el.minCgpa}` : ''],
      ['Role type', SPECS[b.specialization] || ''],
      ['Found on', [sourceName(j.source_type), ...(j.also_on || []).map((a) => (typeof a === 'string' ? a : a.label || a.name))].filter(Boolean).join(', ')],
    ].filter(([, v]) => v);
    const hasMarkup = /<(p|li|br|div|h\d)\b/i.test(j.description_html || '');
    return `
      ${warnings.length ? `<div class="notice notice-warn">${icon('warn')}<ul>${warnings.map((w) => `<li>${esc(w)}</li>`).join('')}</ul></div>` : ''}
      <section class="fit-box">
        <div class="fit-score ${fitTone(j.match_score)}"><strong>${j.match_score}</strong><span>fit</span></div>
        <div class="fit-bars">${dims.map((d) => `<div class="fit-row"><span>${d.l}</span><span class="bar"><i style="width:${Math.round((d.earned / d.max) * 100)}%"></i></span></div>`).join('')}</div>
      </section>
      ${
        have.length || cov.missing?.length
          ? `<section><h3>Skills${cov.coveragePct !== null && cov.coveragePct !== undefined ? ` <span class="muted">${cov.matchedCount} of ${cov.totalJobSkills} on your profile</span>` : ''}</h3>
              <div class="chips">${have.map((s) => `<span class="chip chip-have">${icon('check')}${esc(s)}</span>`).join('')}${(cov.missing || []).slice(0, 14).map((s) => `<span class="chip">${esc(s)}</span>`).join('')}</div>
              ${cov.missing?.length ? '<button type="button" class="link" data-act="copy-missing">Copy missing keywords for your resume</button>' : ''}</section>`
          : ''
      }
      <dl class="facts">${rows.map(([k, v]) => `<div><dt>${k}</dt><dd>${esc(v)}</dd></div>`).join('')}</dl>
      <section><h3>Description</h3>
        <div class="prose ${hasMarkup ? '' : 'prose-plain'}">${hasMarkup ? j.description_html : esc(j.description_text || '') || `<p class="muted">Only the headline was available. ${j.apply_url ? 'Open the posting for the full text.' : ''}</p>`}</div>
      </section>`;
  }

  /** Marks your skills and the lines that decide eligibility, so a long posting can be skimmed. */
  highlight() {
    const root = $('.prose', this.el);
    if (!root) return;
    const skills = [...(this.profile.primary_skills || []), ...(this.profile.secondary_skills || [])].filter((s) => s.length > 1).map((s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
    const parts = [String.raw`(?<!\d)(?<!(?:last|past|for(?: more than| over)?|than|over|next|our)\s)(?:1[0-5]|\d)\s*(?:(?:\+|-|–|to)\s*(?:1[0-5]|\d))?\s*\+?\s*(?:years?|yrs?)\b(?!\s+(?:ago|old|contract|bond|program))(?:\s+of)?(?:\s+experience)?`, String.raw`\b(?:20(?:2[4-9])(?:\s*(?:/|,|&|-|and|or)\s*20(?:2[4-9]))*\s+(?:batch|pass\W?outs?|graduates?))`, String.raw`\bCGPA\b[^.\n]{0,20}`];
    const rx = new RegExp(`(${parts.join('|')})${skills.length ? `|(?<![\\w])(${skills.join('|')})(?![\\w])` : ''}`, 'gi');
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    const nodes = [];
    while (walker.nextNode()) nodes.push(walker.currentNode);
    let left = 80;
    for (const node of nodes) {
      if (left <= 0) break;
      const text = node.data;
      rx.lastIndex = 0;
      let m;
      let at = 0;
      const frag = document.createDocumentFragment();
      while (left > 0 && (m = rx.exec(text))) {
        if (!m[0]) break;
        frag.append(text.slice(at, m.index));
        const mark = document.createElement('mark');
        mark.className = m[1] ? 'mark-rule' : 'mark-skill';
        mark.textContent = m[0];
        frag.append(mark);
        at = m.index + m[0].length;
        left--;
      }
      if (at) {
        frag.append(text.slice(at));
        node.replaceWith(frag);
      }
    }
  }

  reachHtml() {
    const j = this.job;
    const kit = this.outreach || {};
    const contacts = (j.contacts || []).filter((c) => c.kind !== 'web');
    return `
      ${
        contacts.length
          ? `<section><h3>People on this posting</h3><ul class="plain-list">${contacts
              .map((c) => {
                const mail = c.kind === 'email' || /^mailto:/i.test(c.url || '') ? String(c.url || c.name).replace(/^mailto:/i, '') : '';
                return `<li><span><strong>${esc(c.name || mail)}</strong>${c.role ? `<span class="muted"> ${esc(c.role)}</span>` : ''}</span><span class="row">${mail ? `<button type="button" class="link" data-copy="${esc(mail)}">Copy email</button>` : ''}${c.url ? `<a class="link" href="${esc(c.url)}" target="_blank" rel="noopener noreferrer">Open ${icon('out')}</a>` : ''}</span></li>`;
              })
              .join('')}</ul></section>`
          : ''
      }
      <section><h3>Find someone to ask</h3><div class="link-grid">${(kit.referralLinks || []).map((l) => `<a href="${esc(l.url)}" target="_blank" rel="noopener noreferrer"><strong>${esc(l.label)}</strong><span>${esc(l.hint)}</span></a>`).join('')}</div>
        <p class="muted small">Opens a LinkedIn people search.${kit.jobId ? ` Mention job ID <button type="button" class="link" data-copy="${esc(kit.jobId)}">${esc(kit.jobId)}</button>` : ''}</p></section>
      <section><h3>Message</h3>
        <div class="seg" role="tablist">${[['coldEmail', 'Email the team'], ['referralDm', 'Ask for a referral'], ['followUp', 'Follow up']].map(([k, l]) => `<button type="button" role="tab" data-draft="${k}">${l}</button>`).join('')}</div>
        <input type="text" class="draft-subject" aria-label="Subject" />
        <textarea class="draft-body" rows="10" aria-label="Message"></textarea>
        <div class="row"><button type="button" class="btn btn-primary" data-act="copy-draft">${icon('copy')} Copy</button><a class="btn draft-mail" target="_blank" rel="noopener noreferrer">Open in email</a></div>
        ${this.profile.resume_text ? '' : '<p class="muted small">Paste your resume in Profile and these pick up your best project line.</p>'}
      </section>
      ${kit.interviewPrep?.length ? `<section><h3>Prepare for the interview</h3><ul class="tips">${kit.interviewPrep.map((t) => `<li>${esc(t)}</li>`).join('')}</ul></section>` : ''}`;
  }

  syncDraft(key) {
    this.draft = key;
    const d = this.outreach?.drafts?.[key] || {};
    const [subj, body, mail] = ['.draft-subject', '.draft-body', '.draft-mail'].map((s) => $(s, this.el));
    if (!subj) return;
    subj.value = d.subject || '';
    subj.hidden = key === 'referralDm';
    mail.hidden = key === 'referralDm';
    body.value = d.body || '';
    const link = () => (mail.href = `mailto:${encodeURIComponent(this.outreach?.directEmail || '')}?subject=${encodeURIComponent(subj.value)}&body=${encodeURIComponent(body.value)}`);
    subj.oninput = body.oninput = link;
    link();
    $$('[data-draft]', this.el).forEach((b) => b.setAttribute('aria-selected', String(b.dataset.draft === key)));
  }

  trackHtml() {
    const j = this.job;
    const opts = [...TRACKED.map((s) => [s, STATUS[s]]), ['dismissed', STATUS.dismissed], ['new', 'Not tracked']];
    const line = (e) =>
      e.kind === 'status' ? `${STATUS[e.from_status] || 'New'} → <strong>${esc(STATUS[e.to_status] || e.to_status)}</strong>` : e.kind === 'interview' ? `Interview set for <strong>${esc(dateTime(e.note))}</strong>` : esc(e.note);
    return `
      <div class="form-grid">
        <label>Stage<select data-field="status">${opts.map(([v, l]) => `<option value="${v}" ${j.status === v ? 'selected' : ''}>${l}</option>`).join('')}</select></label>
        <label>Applied on<input type="date" data-field="applied_at" value="${toLocalInput(j.applied_at)}" /></label>
        <label>Next step<input type="text" data-field="next_action_note" value="${esc(j.next_action_note)}" placeholder="Email the recruiter" list="next-steps" /></label>
        <label>Do it on<input type="date" data-field="next_action_at" value="${toLocalInput(j.next_action_at)}" /></label>
        <label>Interview<input type="datetime-local" data-field="interview_at" value="${toLocalInput(j.interview_at, true)}" /></label>
        <label>Resume sent<input type="text" data-field="resume_label" value="${esc(j.resume_label)}" placeholder="Backend v2" /></label>
      </div>
      <datalist id="next-steps"><option>Follow up on application</option><option>Email the recruiter</option><option>Ask for a referral</option><option>Finish the online test</option><option>Send thank-you note</option></datalist>
      <label class="block">Notes<textarea data-notes rows="6" placeholder="Who you spoke to, what they asked, salary discussed">${esc(j.user_notes)}</textarea></label>
      <p class="muted small" data-notes-state aria-live="polite">Notes save as you type.</p>
      <section><h3>History</h3>${this.events?.length ? `<ol class="history">${this.events.map((e) => `<li><time title="${esc(dateTime(e.at))}">${esc(shortDate(e.at))}</time><span>${line(e)}</span></li>`).join('')}</ol>` : '<p class="muted">Nothing yet. Stage changes are logged here.</p>'}</section>`;
  }

  flushNotes() {
    clearTimeout(this.notesTimer);
    if (!this.pendingNotes) return Promise.resolve();
    const { id, text } = this.pendingNotes;
    this.pendingNotes = null;
    return api(`/api/jobs/${encodeURIComponent(id)}`, { method: 'PATCH', body: { user_notes: text } })
      .then(() => {
        if (this.job?.id === id) this.job.user_notes = text;
        const st = $('[data-notes-state]', this.el);
        if (st) st.textContent = 'Saved.';
      })
      .catch(fail("Couldn't save notes"));
  }

  input(e) {
    const t = e.target.closest('[data-notes]');
    if (!t || !this.job) return;
    this.pendingNotes = { id: this.job.id, text: t.value };
    clearTimeout(this.notesTimer);
    this.notesTimer = setTimeout(() => this.flushNotes(), 600);
  }

  async change(e) {
    const f = e.target.dataset.field;
    if (!f || !this.job) return;
    let v = e.target.value;
    if (f === 'status') return void setStatus(this.job, v);
    // A date with no time means "that day": 9 in the morning local time
    if (f === 'next_action_at' || f === 'applied_at') v = v ? new Date(`${v}T09:00`).toISOString() : null;
    if (f === 'interview_at') v = v ? new Date(v).toISOString() : null;
    try {
      await patchJob(this.job.id, { [f]: v });
      toast('Saved');
    } catch (err) {
      fail("Couldn't save")(err);
    }
  }

  click(e) {
    const j = this.job;
    const tab = e.target.closest('[data-tab]');
    if (tab) return this.setTab(tab.dataset.tab);
    const draft = e.target.closest('[data-draft]');
    if (draft) return this.syncDraft(draft.dataset.draft);
    const cp = e.target.closest('[data-copy]');
    if (cp) return copy(cp.dataset.copy, `Copied ${cp.dataset.copy}`);
    const b = e.target.closest('[data-act]');
    if (!b || !j) return;
    const act = b.dataset.act;
    if (act === 'apply') return startApply(j);
    if (act === 'close') return this.onClose?.();
    if (act === 'save') return void setStatus(j, 'saved');
    if (act === 'applied') return void setStatus(j, 'applied');
    if (act === 'status') return openMenu(b, [...TRACKED, 'dismissed'].map((s) => ({ label: STATUS[s], checked: s === j.status, act: () => setStatus(j, s) })));
    if (act === 'kit') return openKit(b);
    if (act === 'copy-missing') return copy((this.outreach?.atsCoverage?.missing || []).join(', '), 'Copied missing keywords');
    if (act === 'copy-draft') {
      const s = $('.draft-subject', this.el);
      return copy(`${s.hidden || !s.value ? '' : `Subject: ${s.value}\n\n`}${$('.draft-body', this.el).value}`, 'Message copied');
    }
    if (act === 'more')
      return openMenu(
        b,
        [
          { label: 'Copy link', icon: 'copy', act: () => copy(j.apply_url, 'Link copied') },
          ...(j.status !== 'dismissed' ? [{ label: 'Not interested', icon: 'close', act: () => setStatus(j, 'dismissed') }] : [{ label: 'Bring back', icon: 'refresh', act: () => setStatus(j, 'new') }]),
          { label: `Hide all from ${j.company}`, danger: true, icon: 'close', act: () => blockCompany(j) },
        ],
        { align: 'right' }
      );
  }

  setTab(tab) {
    this.flushNotes();
    this.tab = tab;
    this.render();
    $(`[data-tab="${tab}"]`, this.el)?.focus({ preventScroll: true });
  }
}

// `input` bubbles; one listener covers every notes box
document.addEventListener('input', (e) => {
  const host = e.target.closest?.('[data-notes]') && e.target.closest('.detail');
  host?.jobDetail?.input(e);
});

export function mountDetail(el, opts) {
  el.classList.add('detail');
  el.jobDetail?.destroy();
  return (el.jobDetail = new JobDetail(el, opts));
}

/** Quick-copy list of the things every application form asks for. */
async function openKit(anchor) {
  const p = await getProfile();
  const c = p.contact || {};
  const rows = [
    ['Name', [c.first_name, c.last_name].filter(Boolean).join(' ')], ['Email', c.email], ['Phone', c.phone], ['City', c.city], ['College', c.college], ['Degree', [p.degree, c.branch].filter(Boolean).join(', ')],
    ['Graduation year', c.email || c.phone ? p.graduation_year : ''], ['CGPA', p.cgpa], ['LinkedIn', c.linkedin], ['GitHub', c.github], ['Portfolio', c.portfolio], ['Resume link', c.resume_link], ['Available from', c.notice],
  ].filter(([, v]) => v);
  const answers = p.answers || [];
  openPopover(
    anchor,
    rows.length > 1
      ? `<p class="pop-title">Click to copy</p>${rows.map(([k, v]) => `<button type="button" class="kit-row" data-v="${esc(v)}"><span>${k}</span><strong>${esc(v)}</strong></button>`).join('')}
         ${answers.length ? `<p class="pop-title">Saved answers</p>${answers.map((a) => `<button type="button" class="kit-row" data-v="${esc(a.a)}"><strong>${esc(a.q || a.a.slice(0, 60))}</strong></button>`).join('')}` : ''}
         <a class="link pad" href="#/profile?s=kit">Edit</a>`
      : `<div class="pad"><p>Save your name, email, phone, links and common answers once, then copy them into any application form from here.</p><a class="btn btn-primary" href="#/profile?s=kit">Fill in my details</a></div>`,
    {
      className: 'kit',
      onMount: (el) =>
        el.addEventListener('click', (e) => {
          if (e.target.closest('a')) return closePopover();
          const r = e.target.closest('[data-v]');
          if (!r) return;
          copy(r.dataset.v, 'Copied');
          r.classList.add('is-copied');
        }),
    }
  );
}

/** Opens a job in a side sheet, for views without their own detail pane. */
let sheet = null;
export function openSheet(id, opts = {}) {
  if (!sheet) {
    const el = document.createElement('dialog');
    el.className = 'sheet';
    el.innerHTML = '<div class="sheet-body"></div>';
    document.body.append(el);
    el.addEventListener('click', (e) => e.target === el && el.close());
    el.addEventListener('close', () => {
      sheet.detail.flushNotes();
      popLayer();
    });
    sheet = { el, detail: mountDetail($('.sheet-body', el), { onClose: () => el.close() }) };
  }
  sheet.detail.tab = opts.tab || 'overview';
  sheet.detail.el.innerHTML = '';
  if (!sheet.el.open) {
    pushLayer(() => sheet.el.close());
    sheet.el.showModal();
  }
  return sheet.detail.open(id, opts);
}
export const closeSheet = () => sheet?.el.open && sheet.el.close();
