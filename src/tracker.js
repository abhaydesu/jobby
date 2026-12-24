// Everything about *your* applications: status history, what to do next, interviews, saved searches,
// the Today view and the insights funnel. Scraping and search live in db.js.

import crypto from 'node:crypto';
import { getJobById, getProfile, getSetting, setSetting, hydrateJobRow, queryJobs, upsertJobsBatch, TIER1_SOURCE_TYPES } from './db.js';
import { normalizeJobPayload } from './scrapers/normalize.js';
import { listManualChecks } from './manual-checks.js';

export const JOB_STATUSES = ['new', 'saved', 'applied', 'screen', 'interview', 'offer', 'rejected', 'dismissed'];
const IN_PROCESS = ['applied', 'screen', 'interview'];
const DAY = 864e5;
const FOLLOW_UP_DAYS = 7;
export const FOLLOW_UP_NOTE = 'Follow up on application';

function bad(message) {
  const err = new Error(message);
  err.statusCode = 400;
  return err;
}

/** undefined = leave alone, null/'' = clear, anything else must be a real date. */
function dateOrNull(value, field) {
  if (value === undefined) return undefined;
  if (value === null || value === '') return null;
  const ms = Date.parse(value);
  if (!Number.isFinite(ms)) throw bad(`${field} is not a valid date`);
  return new Date(ms).toISOString();
}

export function logEvent(db, jobId, kind, { from = '', to = '', note = '', at = new Date().toISOString() } = {}) {
  db.prepare('INSERT INTO job_events (job_id, kind, from_status, to_status, note, at) VALUES (?, ?, ?, ?, ?, ?)').run(jobId, kind, from, to, String(note).slice(0, 500), at);
}

export function getJobEvents(db, jobId) {
  return db.prepare('SELECT id, kind, from_status, to_status, note, at FROM job_events WHERE job_id = ? ORDER BY at DESC, id DESC').all(jobId);
}

export function updateJob(db, id, input = {}) {
  const cur = db.prepare('SELECT * FROM jobs WHERE id = ?').get(id);
  if (!cur) return null;
  if (input.status !== undefined && !JOB_STATUSES.includes(input.status)) throw bad(`status must be one of ${JOB_STATUSES.join(', ')}`);

  const next = {
    status: input.status ?? cur.status,
    user_notes: input.user_notes === undefined ? cur.user_notes : String(input.user_notes ?? '').slice(0, 20000),
    applied_at: dateOrNull(input.applied_at, 'applied_at') ?? (input.applied_at === null ? null : cur.applied_at),
    next_action_at: cur.next_action_at,
    next_action_note: cur.next_action_note || '',
    interview_at: cur.interview_at,
    resume_label: input.resume_label === undefined ? cur.resume_label || '' : String(input.resume_label || '').slice(0, 80),
  };
  const now = new Date();

  if (next.status !== cur.status) {
    if (next.status === 'applied') {
      next.applied_at ??= now.toISOString();
      // A nudge after a week is the standard advice; the date can be moved or cleared
      if (!next.next_action_at) {
        next.next_action_at = new Date(now.getTime() + FOLLOW_UP_DAYS * DAY).toISOString();
        next.next_action_note = FOLLOW_UP_NOTE;
      }
    } else if (['new', 'saved'].includes(next.status) && IN_PROCESS.includes(cur.status)) {
      // Undoing "applied": it no longer counts as an application
      next.applied_at = null;
      if (next.next_action_note === FOLLOW_UP_NOTE) next.next_action_at = null;
    } else if (['rejected', 'dismissed', 'offer'].includes(next.status)) {
      next.next_action_at = null;
      next.next_action_note = '';
    } else if (['screen', 'interview'].includes(next.status)) {
      next.applied_at ??= now.toISOString();
      if (next.next_action_note === FOLLOW_UP_NOTE) next.next_action_at = null; // they replied
    }
    if (!next.next_action_at) next.next_action_note = '';
  }

  const nextAt = dateOrNull(input.next_action_at, 'next_action_at');
  if (nextAt !== undefined) next.next_action_at = nextAt;
  if (input.next_action_note !== undefined) next.next_action_note = String(input.next_action_note || '').slice(0, 200);
  const interviewAt = dateOrNull(input.interview_at, 'interview_at');
  if (interviewAt !== undefined) next.interview_at = interviewAt;

  db.exec('BEGIN IMMEDIATE');
  try {
    db.prepare(`
      UPDATE jobs SET status = ?, user_notes = ?, applied_at = ?, next_action_at = ?, next_action_note = ?, interview_at = ?, resume_label = ?
      WHERE id = ?
    `).run(next.status, next.user_notes, next.applied_at, next.next_action_at, next.next_action_note, next.interview_at, next.resume_label, id);
    if (next.status !== cur.status) logEvent(db, id, 'status', { from: cur.status, to: next.status });
    if (interviewAt && interviewAt !== cur.interview_at) logEvent(db, id, 'interview', { note: interviewAt });
    if (input.log) logEvent(db, id, 'note', { note: input.log });
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
  return getJobById(db, id);
}

/** A job found somewhere Jobby doesn't scrape: a referral, a campus drive, a careers page. */
export function addManualJob(db, input = {}) {
  const title = String(input.title || '').trim();
  const company = String(input.company || '').trim();
  if (!title || !company) throw bad('title and company are required');
  const applyUrl = String(input.apply_url || '').trim();
  if (applyUrl && !/^https?:\/\//i.test(applyUrl)) throw bad('The link must start with http:// or https://');
  const status = input.status || 'saved';
  if (!JOB_STATUSES.includes(status)) throw bad(`status must be one of ${JOB_STATUSES.join(', ')}`);

  const job = normalizeJobPayload({
    sourceId: 'manual',
    sourceType: 'manual',
    externalId: applyUrl || `${company}-${title}-${crypto.randomUUID()}`,
    title,
    company,
    location: input.location || 'India',
    descriptionText: String(input.description || ''),
    applyUrl,
    deadlineAt: input.deadline_at || null,
  });
  upsertJobsBatch(db, [job], null);
  // It may have matched a posting that was already stored; track that one instead of a duplicate
  const row =
    db.prepare('SELECT id FROM jobs WHERE id = ? OR dedupe_hash = ?').get(job.id, job.dedupe_hash) ||
    db.prepare("SELECT id FROM jobs WHERE canonical_url = ? AND canonical_url != ''").get(job.canonical_url);
  if (!row) throw new Error('Could not save the job');
  return updateJob(db, row.id, { status, user_notes: input.notes || undefined, next_action_at: input.next_action_at, interview_at: input.interview_at });
}

const LIST_COLS = `id, dedupe_hash, external_id, source_id, source_type, title, company, company_logo, department, location, work_mode,
  seniority, employment_type, experience_min, experience_max, salary_min, salary_max, salary_currency, salary_period, salary_raw,
  is_salary_estimated, substr(description_text, 1, 240) AS description_text, skills, green_flags, red_flags, visa_sponsorship, apply_url,
  canonical_url, company_url, posted_at, first_seen_at, last_seen_at, is_active, match_score, match_breakdown, status, user_notes,
  applied_at, contacts, deadline_at, next_action_at, next_action_note, interview_at, resume_label, repost_count`;

function selectJobs(db, whereSql, order, limit, ...args) {
  return db.prepare(`SELECT ${LIST_COLS} FROM jobs WHERE ${whereSql} ORDER BY ${order} LIMIT ${limit}`).all(...args).map((r) => hydrateJobRow(r));
}

function startOfWeek(now) {
  const d = new Date(now);
  d.setHours(0, 0, 0, 0);
  d.setDate(d.getDate() - ((d.getDay() + 6) % 7)); // Monday
  return d;
}

export function getToday(db, { now = new Date() } = {}) {
  const nowIso = now.toISOString();
  const endOfToday = new Date(now);
  endOfToday.setHours(23, 59, 59, 999);
  const profile = getProfile(db);
  const goal = Math.max(1, Number(getSetting(db, 'weekly_goal', '10')) || 10);

  // "New since you last looked": the marker only moves after a real gap, so a page refresh doesn't zero it
  const lastVisit = getSetting(db, 'last_visit_at', '');
  const prevVisit = getSetting(db, 'prev_visit_at', '');
  let since = prevVisit || new Date(now.getTime() - DAY).toISOString();
  if (!lastVisit || now.getTime() - Date.parse(lastVisit) > 2 * 36e5) {
    since = lastVisit || since;
    setSetting(db, 'prev_visit_at', since);
  }
  setSetting(db, 'last_visit_at', nowIso);

  const base = { excludeSourceType: 'internshala,internshala_email', hideRisky: true, status: 'new', includeStats: false, sortBy: 'match' };
  const fresh = queryJobs(db, { ...base, firstSeenAfter: since, limit: 6 });
  const picks = fresh.total >= 4 ? fresh : queryJobs(db, { ...base, limit: 6 });

  const checks = listManualChecks(db).filter((c) => c.due);
  const contact = profile?.contact || {};
  const setup = [
    { id: 'resume', done: Boolean(profile?.resume_text?.trim()), label: 'Paste your resume', hint: 'Sets your skills so matches mean something' },
    { id: 'batch', done: Boolean(db.prepare('SELECT graduation_year AS y FROM profile WHERE id = 1').get()?.y), label: 'Confirm graduation year and CGPA', hint: 'Hides roles closed to your batch' },
    { id: 'contact', done: Boolean(contact.email && contact.phone), label: 'Fill in your application details', hint: 'One-click copy and form autofill' },
    { id: 'track', done: Boolean(db.prepare("SELECT 1 FROM jobs WHERE status IN ('saved','applied','screen','interview','offer','rejected') LIMIT 1").get()), label: 'Save or apply to your first role', hint: 'Starts your follow-up reminders' },
  ];

  const stale = new Date(now.getTime() - 14 * DAY).toISOString();
  return {
    since,
    newCount: fresh.total,
    picksAreNew: picks === fresh,
    picks: picks.jobs,
    interviews: selectJobs(db, "interview_at >= ? AND status NOT IN ('rejected', 'dismissed')", 'interview_at ASC', 5, new Date(now.getTime() - 2 * 36e5).toISOString()),
    actions: selectJobs(db, "next_action_at IS NOT NULL AND next_action_at <= ? AND status NOT IN ('rejected', 'dismissed')", 'next_action_at ASC', 12, endOfToday.toISOString()),
    closing: selectJobs(
      db,
      `is_active = 1 AND deadline_at >= ? AND deadline_at < ? AND (status = 'saved' OR (status = 'new' AND match_score >= 60
        AND seniority IN ('intern', 'junior') AND location_tier IN ('bangalore', 'india', 'remote')
        AND COALESCE(json_extract(match_breakdown, '$.roleCategory'), 'tech') NOT IN ('non_tech', 'other')))`,
      "status = 'saved' DESC, deadline_at ASC, match_score DESC",
      6,
      nowIso,
      new Date(now.getTime() + 5 * DAY).toISOString()
    ),
    quiet: selectJobs(db, "status = 'applied' AND applied_at < ? AND next_action_at IS NULL", 'applied_at ASC', 5, stale),
    week: {
      goal,
      applied: Number(db.prepare("SELECT COUNT(*) AS c FROM jobs WHERE applied_at >= ?").get(startOfWeek(now).toISOString()).c),
    },
    manualChecks: { due: checks.length, items: checks.slice(0, 5) },
    setup,
  };
}

export function setWeeklyGoal(db, goal) {
  const n = Math.max(1, Math.min(200, Math.round(Number(goal) || 10)));
  setSetting(db, 'weekly_goal', String(n));
  return n;
}

export function getInsights(db, { now = new Date() } = {}) {
  const counts = Object.fromEntries(JOB_STATUSES.map((s) => [s, 0]));
  for (const r of db.prepare("SELECT status, COUNT(*) AS c FROM jobs WHERE status != 'new' GROUP BY status").all()) counts[r.status] = Number(r.c);

  // Furthest stage each application ever reached, from its history plus where it stands now
  const rank = { applied: 1, screen: 2, interview: 3, offer: 4 };
  const reached = new Map();
  const bump = (id, status) => rank[status] && reached.set(id, Math.max(reached.get(id) || 0, rank[status]));
  const apps = db.prepare('SELECT id, status, source_type, applied_at, resume_label FROM jobs WHERE applied_at IS NOT NULL').all();
  const appIds = new Set(apps.map((a) => a.id));
  for (const a of apps) {
    bump(a.id, 'applied');
    bump(a.id, a.status);
  }
  for (const e of db.prepare("SELECT job_id, to_status FROM job_events WHERE kind = 'status'").all()) if (appIds.has(e.job_id)) bump(e.job_id, e.to_status);
  const atLeast = (n) => Array.from(reached.values()).filter((v) => v >= n).length;
  const funnel = { applied: atLeast(1), screen: atLeast(2), interview: atLeast(3), offer: atLeast(4) };

  const group = (keyOf) => {
    const out = new Map();
    for (const a of apps) {
      const k = keyOf(a);
      if (!k) continue;
      const g = out.get(k) || { name: k, applied: 0, replies: 0 };
      g.applied++;
      if ((reached.get(a.id) || 0) >= 2) g.replies++;
      out.set(k, g);
    }
    return Array.from(out.values()).sort((a, b) => b.applied - a.applied);
  };

  const monday = startOfWeek(now);
  const weeks = [];
  for (let i = 7; i >= 0; i--) {
    const from = new Date(monday);
    from.setDate(from.getDate() - i * 7);
    const to = new Date(from);
    to.setDate(to.getDate() + 7);
    weeks.push({ start: from.toISOString(), applied: apps.filter((a) => a.applied_at >= from.toISOString() && a.applied_at < to.toISOString()).length });
  }
  return {
    counts,
    funnel,
    replyRate: funnel.applied ? Math.round((funnel.screen / funnel.applied) * 100) : null,
    weeks,
    bySource: group((a) => (TIER1_SOURCE_TYPES.has(a.source_type) ? 'Company sites' : a.source_type)),
    byResume: group((a) => a.resume_label),
    goal: Math.max(1, Number(getSetting(db, 'weekly_goal', '10')) || 10),
  };
}

// ---------------------------------------------------------------- Saved searches

export function listSavedSearches(db) {
  return db
    .prepare('SELECT * FROM saved_searches ORDER BY created_at ASC')
    .all()
    .map((r) => {
      let params = {};
      try {
        params = JSON.parse(r.params);
      } catch {}
      const { total } = queryJobs(db, { ...params, status: params.status || 'new', firstSeenAfter: r.last_viewed_at, includeStats: false, limit: 1 });
      return { id: r.id, name: r.name, params, last_viewed_at: r.last_viewed_at, newCount: total };
    });
}

export function createSavedSearch(db, { name, params }) {
  const clean = String(name || '').trim().slice(0, 60);
  if (!clean) throw bad('name is required');
  if (!params || typeof params !== 'object' || Array.isArray(params)) throw bad('params must be an object');
  const now = new Date().toISOString();
  const same = db.prepare('SELECT id FROM saved_searches WHERE params = ?').get(JSON.stringify(params).slice(0, 4000));
  if (same) db.prepare('DELETE FROM saved_searches WHERE id = ?').run(same.id); // saving it again renames it
  const id = crypto.randomUUID().slice(0, 8);
  db.prepare('INSERT INTO saved_searches (id, name, params, last_viewed_at, created_at) VALUES (?, ?, ?, ?, ?)').run(id, clean, JSON.stringify(params).slice(0, 4000), now, now);
  return { id, name: clean, params, last_viewed_at: now, newCount: 0 };
}

export function touchSavedSearch(db, id) {
  return Number(db.prepare('UPDATE saved_searches SET last_viewed_at = ? WHERE id = ?').run(new Date().toISOString(), id).changes) > 0;
}

export function deleteSavedSearch(db, id) {
  return Number(db.prepare('DELETE FROM saved_searches WHERE id = ?').run(id).changes) > 0;
}

// ---------------------------------------------------------------- Calendar (.ics)

const icsText = (s) => String(s || '').replace(/\\/g, '\\\\').replace(/\r?\n/g, '\\n').replace(/([,;])/g, '\\$1');
const icsStamp = (iso) => new Date(iso).toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '');

/** Interviews, follow-ups and saved deadlines as a calendar file any calendar app can import. */
export function buildCalendar(db, { now = new Date() } = {}) {
  const rows = db
    .prepare(`
      SELECT id, title, company, apply_url, interview_at, next_action_at, next_action_note, deadline_at, status FROM jobs
      WHERE status NOT IN ('new', 'rejected', 'dismissed') AND (interview_at >= ? OR next_action_at >= ? OR deadline_at >= ?)
    `)
    .all(...Array(3).fill(new Date(now.getTime() - DAY).toISOString()));
  const lines = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Jobby//EN', 'CALSCALE:GREGORIAN'];
  const add = (uid, at, minutes, summary, url) => {
    lines.push(
      'BEGIN:VEVENT',
      `UID:${uid}@jobby.local`,
      `DTSTAMP:${icsStamp(now)}`,
      `DTSTART:${icsStamp(at)}`,
      `DTEND:${icsStamp(new Date(Date.parse(at) + minutes * 6e4))}`,
      `SUMMARY:${icsText(summary)}`,
      ...(url ? [`DESCRIPTION:${icsText(url)}`] : []),
      'END:VEVENT'
    );
  };
  for (const r of rows) {
    if (r.interview_at) add(`${r.id}-interview`, r.interview_at, 60, `Interview: ${r.company}, ${r.title}`, r.apply_url);
    if (r.next_action_at) add(`${r.id}-action`, r.next_action_at, 15, `${r.next_action_note || 'Next step'}: ${r.company}`, r.apply_url);
    if (r.deadline_at && r.status === 'saved') add(`${r.id}-deadline`, r.deadline_at, 15, `Apply by: ${r.company}, ${r.title}`, r.apply_url);
  }
  lines.push('END:VCALENDAR');
  return `${lines.join('\r\n')}\r\n`;
}
