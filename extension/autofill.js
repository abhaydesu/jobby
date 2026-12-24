// Fills application forms from your Jobby profile, and reads a single job posting off any page.
// Injected only when you press a button in the popup. It never submits a form, never touches a field
// that already has something in it, and leaves gender, caste, disability and similar questions to you.

/** Which profile detail a form label is asking for, or '' when it isn't clearly one of them. */
function jobbyMatch(label, type = 'text') {
  const t = String(label || '').replace(/[_\-*:]+/g, ' ').replace(/([a-z])([A-Z])/g, '$1 $2').replace(/\s+/g, ' ').trim().toLowerCase();
  if (!t) return '';
  // Someone else's details, or things only you should answer
  if (/\b(father|mother|parent|guardian|spouse|emergency|referr?(?:er|al|ed)|reference|manager|supervisor|recruiter)\b/.test(t)) return '';
  if (/\b(gender|race|ethnic|caste|religion|disab|veteran|pronoun|aadha?ar|pan (?:card|no|number)|passport|date of birth|dob|password|otp|captcha|salary|ctc|stipend|bank)\b/.test(t)) return '';
  if (type === 'email' || /\be ?mail\b/.test(t)) return 'email';
  if (/linked ?in/.test(t)) return 'linkedin';
  if (/git ?hub/.test(t)) return 'github';
  if (/\b(portfolio|personal (?:site|website)|website|blog)\b/.test(t) && !/company/.test(t)) return 'portfolio';
  if (/\b(resume|cv)\b/.test(t) && /\b(link|url|drive)\b/.test(t)) return 'resume_link';
  if (type === 'tel' || /\b(phone|mobile|whats ?app|contact (?:no|number)|telephone)\b/.test(t)) return /country|code|extension|\bext\b/.test(t) ? '' : 'phone';
  if (/\b(first|given) ?name\b/.test(t)) return 'first_name';
  if (/\b(last|family) ?name\b|\bsurname\b/.test(t)) return 'last_name';
  if (/\bmiddle ?name\b/.test(t)) return '';
  if (/\b(cgpa|gpa)\b/.test(t)) return 'cgpa';
  if (/\b(graduation|passing|passout|pass out|completion)\b.*\b(year|date|batch)\b|\byear of (?:graduation|passing|completion)\b|\bbatch\b/.test(t)) return 'graduation_year';
  if (/\b(college|university|institut(?:e|ion)|school)\b/.test(t) && !/\b(city|location|state|country|roll|id|email)\b/.test(t)) return 'college';
  if (/\b(branch|major|speciali[sz]ation|field of study|discipline|stream)\b/.test(t)) return 'branch';
  if (/\b(degree|qualification)\b/.test(t)) return 'degree';
  if (/\b(available from|availability|start date|joining date|notice period|earliest)\b/.test(t)) return 'notice';
  if (/\b(current (?:city|location)|city|location)\b/.test(t) && !/\b(preferred|willing|relocat|office|job)\b/.test(t)) return 'city';
  if (/^(?:your |full |candidate |applicant |legal )*name\b/.test(t) && !/\b(company|organi[sz]ation|user|project)\b/.test(t)) return 'full_name';
  return '';
}

/** Your saved answer to a question worded roughly the same way. */
function jobbyAnswer(label, answers) {
  const stop = new Set('a an the to of for in on at is are do does did you your our us we i me my what why how with and or be this that please describe tell about'.split(' '));
  const words = (s) => new Set(String(s || '').toLowerCase().match(/[a-z0-9]{2,}/g)?.filter((w) => !stop.has(w)).map((w) => w.replace(/(?:ing|ed|es|s)$/, '')) || []);
  const q = words(label);
  let best = null;
  let score = 0;
  for (const a of answers || []) {
    const w = words(a.q);
    if (!w.size || !a.a) continue;
    const shared = [...w].filter((x) => q.has(x)).length;
    const s = shared / w.size;
    if (s > score && (shared >= 2 || w.size === 1)) (score = s), (best = a);
  }
  return score >= 0.6 ? best.a : '';
}

function jobbyFill({ values = {}, answers = [] } = {}) {
  const text = (el) => (el?.innerText || el?.textContent || '').replace(/\s+/g, ' ').trim();
  const visible = (el) => el.getClientRects().length > 0 && getComputedStyle(el).visibility !== 'hidden';
  const roots = [document];
  for (const el of document.querySelectorAll('*')) if (el.shadowRoot) roots.push(el.shadowRoot);
  const fields = roots.flatMap((r) => [...r.querySelectorAll('input, textarea, select')]).filter((el) => {
    if (el.disabled || el.readOnly || !visible(el)) return false;
    if (el.tagName === 'INPUT' && !['text', 'email', 'tel', 'url', 'number', 'search', 'month'].includes(el.type)) return false;
    if (el.type === 'search' || el.getAttribute('role') === 'combobox' || el.closest('header, nav, [role="search"]')) return false;
    return true;
  });

  const labelOf = (el) => {
    const root = el.getRootNode();
    const own = [
      ...[...(el.labels || [])].map((l) => {
        const copy = l.cloneNode(true); // a wrapped <select> would add its options to the label
        copy.querySelectorAll('select, textarea, input').forEach((x) => x.remove());
        return copy.textContent.replace(/\s+/g, ' ').trim();
      }),
      ...(el.getAttribute('aria-labelledby') || '').split(/\s+/).filter(Boolean).map((id) => text(root.getElementById?.(id))),
      el.getAttribute('aria-label') || '',
    ].filter(Boolean);
    if (own.length) return own[0].slice(0, 300);
    // Google Forms, Zoho and home-made forms: the question sits in the block around the field
    for (let box = el.parentElement, up = 0; box && up < 6; box = box.parentElement, up++) {
      if (box.querySelectorAll('input:not([type="hidden"]), textarea, select').length > 1) break;
      const t = text(box);
      if (t && t.length > 1) return t.slice(0, 300);
    }
    return el.placeholder || el.name || el.id || '';
  };

  const put = (el, value) => {
    if (el.tagName === 'SELECT') {
      const norm = (s) => String(s).toLowerCase().replace(/[^a-z0-9]/g, '');
      const want = norm(value);
      const opts = [...el.options].filter((o) => o.value && !o.disabled);
      const hit = opts.find((o) => norm(o.text) === want || norm(o.value) === want) || (want.length > 3 && opts.find((o) => norm(o.text).includes(want)));
      if (!hit) return false;
      el.value = hit.value;
    } else {
      // React and friends track the value through the native setter
      const proto = el.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
      Object.getOwnPropertyDescriptor(proto, 'value').set.call(el, value);
      if (el.value !== value) return false; // the field refused it (a number box given text, say)
    }
    for (const type of ['input', 'change']) el.dispatchEvent(new Event(type, { bubbles: true }));
    el.dispatchEvent(new FocusEvent('blur'));
    el.style.outline = '2px solid #0a6b4b';
    el.style.outlineOffset = '1px';
    return true;
  };

  const filled = [];
  let left = 0;
  for (const el of fields) {
    const has = el.tagName === 'SELECT' ? el.selectedIndex > 0 || Boolean(el.value && el.options[0]?.value) : el.value.trim();
    if (has) continue;
    const label = labelOf(el);
    const key = jobbyMatch(label, el.type) || jobbyMatch(el.name || el.id, el.type) || ({ 'given-name': 'first_name', 'family-name': 'last_name', name: 'full_name', email: 'email', tel: 'phone' }[el.autocomplete] ?? '');
    let value = el.tagName === 'TEXTAREA' && key !== 'email' ? jobbyAnswer(label, answers) || (label.length < 40 ? values[key] : '') : values[key] || jobbyAnswer(label, answers);
    if (el.maxLength > 0 && String(value || '').length > el.maxLength) value = '';
    if (value && put(el, String(value))) filled.push(label.replace(/\s*\*.*$/, '').slice(0, 60));
    else left++;
  }
  return { filled, left };
}

/** One posting off the page you're looking at: structured data when the site has it, headings when it doesn't. */
function jobbyReadPosting() {
  const clean = (s) => String(s || '').replace(/<[^>]+>/g, ' ').replace(/&nbsp;|&#160;/g, ' ').replace(/&amp;/g, '&').replace(/\s+/g, ' ').trim();
  const meta = (n) => document.querySelector(`meta[property="${n}"], meta[name="${n}"]`)?.content || '';
  for (const s of document.querySelectorAll('script[type="application/ld+json"]')) {
    try {
      const all = [JSON.parse(s.textContent)].flat().flatMap((x) => x?.['@graph'] || x);
      const j = all.find((x) => [x?.['@type']].flat().includes('JobPosting'));
      if (!j) continue;
      const a = [j.jobLocation].flat()[0]?.address || {};
      const until = Date.parse(j.validThrough || '');
      return {
        title: clean(j.title),
        company: clean(j.hiringOrganization?.name || j.hiringOrganization),
        location: [a.addressLocality, a.addressRegion, a.addressCountry?.name || a.addressCountry].filter((x) => typeof x === 'string' && x).join(', ') || (j.jobLocationType === 'TELECOMMUTE' ? 'Remote' : ''),
        description: clean(j.description).slice(0, 20000),
        deadline_at: until > Date.now() ? new Date(until).toISOString() : null,
        apply_url: location.href,
      };
    } catch {}
  }
  const heading = clean(document.querySelector('h1')?.innerText) || clean(meta('og:title')) || document.title;
  const split = clean(meta('og:title') || document.title).match(/^(.+?)\s+(?:at|@|[-–|])\s+([^|–]+)/);
  const board = location.href.match(/(?:greenhouse\.io|lever\.co|ashbyhq\.com|workable\.com)\/([\w-]+)/)?.[1];
  const nice = (s) => s.replace(/[-_]/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());
  return {
    title: heading.slice(0, 200),
    company: board ? nice(board) : clean(meta('og:site_name')) || split?.[2]?.trim() || nice(location.hostname.replace(/^(?:www|jobs|careers|apply)\./, '').split('.')[0]),
    location: '',
    description: clean(document.querySelector('main, article, [class*="description"]')?.innerText).slice(0, 20000),
    deadline_at: null,
    apply_url: location.href,
  };
}
