const DEFAULT_SERVER = 'http://127.0.0.1:3456';
const LIST_SITES = /^https:\/\/(?:www\.linkedin\.com\/jobs|wellfound\.com|www\.naukri\.com|www\.instahyre\.com|cutshort\.io)/;
const $ = (id) => document.getElementById(id);

function say(msg, bad = false) {
  $('status').textContent = msg;
  $('status').className = bad ? 'bad' : '';
}

async function resolveConfig() {
  const stored = await chrome.storage.local.get(['serverUrl', 'ingestToken']);
  return { serverUrl: (stored.serverUrl || DEFAULT_SERVER).replace(/\/$/, ''), ingestToken: stored.ingestToken || '' };
}

async function jobby(path, options) {
  const { serverUrl } = await resolveConfig();
  let res;
  try {
    res = await fetch(`${serverUrl}${path}`, options);
  } catch {
    throw new Error("Jobby isn't running. Start it with npm start, then try again.");
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `Jobby answered with an error (${res.status})`);
  return data;
}

async function activeTab() {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (!tab?.id || !/^https?:/.test(tab.url || '')) throw new Error('Open a job or an application form first.');
  return tab;
}

/** Runs one function from autofill.js in the page and returns what each frame answered. */
async function inPage(tab, func, args = [], allFrames = false) {
  const target = { tabId: tab.id, allFrames };
  await chrome.scripting.executeScript({ target, files: ['autofill.js'] });
  return (await chrome.scripting.executeScript({ target, func, args })).map((r) => r.result).filter(Boolean);
}

/** Wraps a button: busy while it works, and every failure ends up as a sentence. */
function action(id, fn) {
  $(id).addEventListener('click', async () => {
    $(id).disabled = true;
    try {
      await fn();
    } catch (err) {
      say(err.message, true);
    } finally {
      $(id).disabled = false;
    }
  });
}

action('fill', async () => {
  const tab = await activeTab();
  const { profile: p } = await jobby('/api/profile');
  const c = p.contact || {};
  if (!Object.keys(c).length) throw new Error('Your application details are empty. Fill them in under Profile in Jobby first.');
  const data = {
    values: { ...c, full_name: [c.first_name, c.last_name].filter(Boolean).join(' '), cgpa: p.cgpa ? String(p.cgpa) : '', graduation_year: p.graduation_year ? String(p.graduation_year) : '', degree: p.degree || '' },
    answers: p.answers || [],
  };
  // eslint-disable-next-line no-undef
  const frames = await inPage(tab, (d) => jobbyFill(d), [data], true);
  const filled = frames.flatMap((f) => f.filled);
  const left = frames.reduce((n, f) => n + f.left, 0);
  if (!filled.length) return say(left ? `Nothing here matched your details. ${left} empty fields are left for you.` : 'No empty form fields found on this page.');
  say(`Filled ${filled.length}: ${filled.join(', ')}.${left ? `\n${left} left for you.` : ''} Check them, attach your resume and submit.`);
});

async function track(status) {
  const tab = await activeTab();
  // eslint-disable-next-line no-undef
  const [job] = await inPage(tab, () => jobbyReadPosting());
  if (!job?.title || !job.company) throw new Error("Couldn't read a job title on this page. Add it by hand in Jobby.");
  const saved = await jobby('/api/jobs', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ...job, status }) });
  const j = saved.job || saved;
  say(`${status === 'applied' ? 'Tracked as applied' : 'Saved'}: ${j.title}, ${j.company}.${status === 'applied' ? ' Follow-up reminder set.' : ''}`);
}
action('save', () => track('saved'));
action('applied', () => track('applied'));

action('capture', async () => {
  const tab = await activeTab();
  const extracted = await chrome.tabs.sendMessage(tab.id, { action: 'CAPTURE_PAGE' }).catch(() => null);
  if (!extracted) throw new Error('Reload this page, then try again.');
  if (!extracted.ok) throw new Error(extracted.error || "Couldn't read this page.");
  if (!extracted.jobs?.length) return say('No job cards here yet. Scroll the list so they load, then try again.');
  let { ingestToken } = await resolveConfig();
  if (!ingestToken) {
    ({ ingestToken } = await jobby('/api/ingest/config'));
    await chrome.storage.local.set({ ingestToken });
  }
  const r = await jobby('/api/ingest', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Jobby-Token': ingestToken },
    body: JSON.stringify({ sourceTag: extracted.sourceTag, pageUrl: extracted.pageUrl, jobs: extracted.jobs }),
  });
  say(`Captured ${r.received} jobs, ${r.newCount} of them new.`);
});

$('options').addEventListener('click', () => chrome.runtime.openOptionsPage());
chrome.tabs.query({ active: true, currentWindow: true }).then(([tab]) => ($('capture').hidden = !LIST_SITES.test(tab?.url || '')));
