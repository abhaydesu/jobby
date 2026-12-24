import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { scoreJobAgainstProfile, defaultGraduationYear } from './matcher.js';
import { extractExperience, extractWorkMode, extractSalary, extractFlags } from './nlp.js';
import { canonicalizeApplyUrl } from './scrapers/normalize.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_DB_PATH = path.resolve(__dirname, '..', 'data', 'jobby.db');

const BLR_COND_SQL = "(location_tier = 'bangalore')";
const REMOTE_COND_SQL = "(location_tier = 'remote')";
const INDIA_COND_SQL = "(location_tier = 'india')";
const ELIGIBLE_COND_SQL = "(location_tier IN ('bangalore', 'india', 'remote', 'unknown'))";
const PRIORITY_ORDER_SQL = "CASE location_tier WHEN 'bangalore' THEN 1 WHEN 'remote' THEN 2 WHEN 'india' THEN 3 WHEN 'unknown' THEN 4 ELSE 5 END";
// Bump whenever NLP/scoring logic changes so stored rows are re-derived on next startup.
export const CLASSIFIER_VERSION = '2026-12-roles-v5';
// Early-stage startup feeds: founders are often reachable directly and flexible on location/experience
export const STARTUP_SOURCE_TYPES = ['yc', 'hackernews'];
// Internshala is separated from the default main feed into its own dedicated view
export const INTERNSHALA_SOURCE_TYPES = ['internshala', 'internshala_email'];
// Contentless FTS5 index: no second copy of every description. Rows are removed with the classic 'delete'
// command, which needs the exact values that were indexed (see ftsWriter). Not contentless_delete=1: its
// tombstone writes leave sqlite3_last_insert_rowid() at internal ids above 2^53, and node:sqlite then throws
// "Value is too large to be represented as a JavaScript number" on the connection's next .run().
const FTS_OPTIONS = "content=''";
const ROLE_CATEGORY_SQL = "COALESCE(json_extract(match_breakdown, '$.roleCategory'), 'tech')";
const OPEN_DEADLINE_SQL = "(deadline_at IS NULL OR status != 'new' OR deadline_at >= strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))";
const SPECIALIZATION_SQL = "COALESCE(json_extract(match_breakdown, '$.specialization'), 'general_swe')";

const INDIAN_CITY_PATTERNS = {
  bengaluru: ['%bangalore%', '%bengaluru%', '%blr%'],
  hyderabad: ['%hyderabad%', '%secunderabad%'],
  pune: ['%pune%'],
  mumbai: ['%mumbai%', '%navi mumbai%', '%thane%'],
  delhi_ncr: ['%delhi%', '%ncr%', '%gurgaon%', '%gurugram%', '%noida%', '%faridabad%', '%ghaziabad%'],
  chennai: ['%chennai%'],
  kolkata: ['%kolkata%'],
  ahmedabad: ['%ahmedabad%', '%gandhinagar%'],
  kochi: ['%kochi%', '%cochin%', '%ernakulam%'],
};

function aliasJobsSql(expr) {
  return expr.replace(/\b(location_tier|location|work_mode|match_breakdown)\b/g, 'j.$1');
}

function safeJsonParse(str, fallback) {
  if (!str) return fallback;
  if (typeof str !== 'string') return str;
  try {
    return JSON.parse(str);
  } catch {
    return fallback;
  }
}

export function initDb(dbPath = process.env.JOBBY_DB_PATH || DEFAULT_DB_PATH) {
  if (dbPath !== ':memory:') {
    fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  }

  const db = new DatabaseSync(dbPath);
  // Only takes effect on a brand-new file (before any table exists); existing files switch in compactDatabaseOnce
  db.exec('PRAGMA auto_vacuum = INCREMENTAL;');
  db.exec('PRAGMA journal_mode = WAL;');
  db.exec('PRAGMA synchronous = NORMAL;');
  db.exec('PRAGMA foreign_keys = ON;');
  // Wait instead of failing with "database is locked" when another process (antivirus, sync client, a
  // second Jobby) briefly holds the file — common on Windows. Cap the WAL left on disk after checkpoints.
  db.exec('PRAGMA busy_timeout = 10000;');
  db.exec('PRAGMA journal_size_limit = 67108864;');

  db.exec(`
    CREATE TABLE IF NOT EXISTS profile (
      id INTEGER PRIMARY KEY CHECK (id = 1),
      name TEXT NOT NULL DEFAULT 'Abhay',
      headline TEXT NOT NULL DEFAULT 'Full-Stack & AI Systems Engineer',
      resume_text TEXT NOT NULL DEFAULT '',
      target_titles TEXT NOT NULL DEFAULT '[]',
      primary_skills TEXT NOT NULL DEFAULT '[]',
      secondary_skills TEXT NOT NULL DEFAULT '[]',
      excluded_skills TEXT NOT NULL DEFAULT '[]',
      excluded_companies TEXT NOT NULL DEFAULT '[]',
      target_companies TEXT NOT NULL DEFAULT '[]',
      experience_years REAL NOT NULL DEFAULT 4,
      preferred_seniority TEXT NOT NULL DEFAULT '[]',
      work_modes TEXT NOT NULL DEFAULT '[]',
      preferred_locations TEXT NOT NULL DEFAULT '[]',
      min_salary INTEGER NOT NULL DEFAULT 120000,
      require_visa INTEGER NOT NULL DEFAULT 0,
      weights TEXT NOT NULL DEFAULT '{}',
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS sources (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      type TEXT NOT NULL,
      tier INTEGER NOT NULL DEFAULT 1,
      config TEXT NOT NULL DEFAULT '{}',
      enabled INTEGER NOT NULL DEFAULT 1,
      scrape_interval_mins INTEGER NOT NULL DEFAULT 30,
      last_scraped_at TEXT,
      last_status TEXT DEFAULT 'pending',
      last_error TEXT DEFAULT '',
      last_duration_ms INTEGER DEFAULT 0,
      jobs_found_last INTEGER DEFAULT 0,
      total_active_jobs INTEGER DEFAULT 0
    );

    CREATE TABLE IF NOT EXISTS jobs (
      id TEXT PRIMARY KEY,
      dedupe_hash TEXT UNIQUE NOT NULL,
      external_id TEXT NOT NULL,
      source_id TEXT NOT NULL,
      source_type TEXT NOT NULL,
      title TEXT NOT NULL,
      company TEXT NOT NULL,
      company_logo TEXT DEFAULT '',
      department TEXT DEFAULT '',
      location TEXT DEFAULT '',
      work_mode TEXT DEFAULT 'unknown',
      seniority TEXT DEFAULT 'unknown',
      employment_type TEXT DEFAULT 'Full-Time',
      experience_min INTEGER,
      experience_max INTEGER,
      salary_min INTEGER,
      salary_max INTEGER,
      salary_currency TEXT DEFAULT 'USD',
      salary_period TEXT DEFAULT 'year',
      salary_raw TEXT DEFAULT '',
      is_salary_estimated INTEGER DEFAULT 0,
      description_html TEXT DEFAULT '',
      description_text TEXT DEFAULT '',
      skills TEXT NOT NULL DEFAULT '[]',
      green_flags TEXT NOT NULL DEFAULT '[]',
      red_flags TEXT NOT NULL DEFAULT '[]',
      visa_sponsorship INTEGER DEFAULT 0,
      apply_url TEXT NOT NULL,
      canonical_url TEXT DEFAULT '',
      company_url TEXT DEFAULT '',
      posted_at TEXT,
      first_seen_at TEXT NOT NULL,
      last_seen_at TEXT NOT NULL,
      is_active INTEGER NOT NULL DEFAULT 1,
      match_score INTEGER NOT NULL DEFAULT 0,
      match_breakdown TEXT NOT NULL DEFAULT '{}',
      status TEXT NOT NULL DEFAULT 'new',
      user_notes TEXT NOT NULL DEFAULT '',
      applied_at TEXT
    );

    CREATE INDEX IF NOT EXISTS idx_jobs_score ON jobs(match_score DESC, posted_at DESC);
    CREATE INDEX IF NOT EXISTS idx_jobs_source ON jobs(source_id, is_active);
    CREATE INDEX IF NOT EXISTS idx_jobs_status ON jobs(status, is_active);
    CREATE INDEX IF NOT EXISTS idx_jobs_work_mode ON jobs(work_mode);
    CREATE INDEX IF NOT EXISTS idx_jobs_seniority ON jobs(seniority);
    CREATE INDEX IF NOT EXISTS idx_jobs_posted_at ON jobs(posted_at DESC);

    CREATE VIRTUAL TABLE IF NOT EXISTS jobs_fts USING fts5(
      job_id UNINDEXED,
      title,
      company,
      location,
      skills_text,
      description_text,
      ${FTS_OPTIONS}
    );

    CREATE TABLE IF NOT EXISTS scrape_logs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      run_id TEXT NOT NULL,
      source_id TEXT NOT NULL,
      source_name TEXT NOT NULL,
      started_at TEXT NOT NULL,
      finished_at TEXT NOT NULL,
      duration_ms INTEGER NOT NULL DEFAULT 0,
      status TEXT NOT NULL,
      fetched_count INTEGER NOT NULL DEFAULT 0,
      new_count INTEGER NOT NULL DEFAULT 0,
      updated_count INTEGER NOT NULL DEFAULT 0,
      error_message TEXT DEFAULT ''
    );

    CREATE TABLE IF NOT EXISTS settings (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS http_cache (
      url TEXT PRIMARY KEY,
      etag TEXT DEFAULT '',
      last_modified TEXT DEFAULT '',
      body TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      body_gz BLOB
    );

    CREATE TABLE IF NOT EXISTS source_health (
      source_id TEXT PRIMARY KEY,
      last_ok_at TEXT,
      last_error TEXT DEFAULT '',
      error_streak INTEGER NOT NULL DEFAULT 0,
      jobs_last_run INTEGER NOT NULL DEFAULT 0,
      duration_ms INTEGER NOT NULL DEFAULT 0,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS source_candidates (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      type TEXT NOT NULL,
      board_token TEXT NOT NULL,
      url TEXT NOT NULL,
      tier INTEGER NOT NULL DEFAULT 1,
      status TEXT NOT NULL DEFAULT 'pending',
      discovered_from TEXT DEFAULT '',
      jobs_found INTEGER NOT NULL DEFAULT 0,
      last_checked_at TEXT,
      created_at TEXT NOT NULL
    );
    CREATE UNIQUE INDEX IF NOT EXISTS idx_candidates_type_token ON source_candidates(type, board_token);

    CREATE TABLE IF NOT EXISTS job_sources (
      job_id TEXT NOT NULL,
      source_id TEXT NOT NULL,
      source_type TEXT NOT NULL DEFAULT '',
      apply_url TEXT NOT NULL DEFAULT '',
      seen_at TEXT NOT NULL,
      PRIMARY KEY (job_id, source_id)
    );
    CREATE INDEX IF NOT EXISTS idx_job_sources_job ON job_sources(job_id);
  `);

  const jobCols = db.prepare('PRAGMA table_info(jobs)').all().map((c) => c.name);
  if (!jobCols.includes('canonical_url')) {
    db.exec("ALTER TABLE jobs ADD COLUMN canonical_url TEXT DEFAULT ''");
  }
  db.exec('CREATE INDEX IF NOT EXISTS idx_jobs_canonical_url ON jobs(canonical_url)');
  if (!jobCols.includes('deadline_at')) {
    db.exec('ALTER TABLE jobs ADD COLUMN deadline_at TEXT');
  }
  if (!jobCols.includes('contacts')) {
    db.exec("ALTER TABLE jobs ADD COLUMN contacts TEXT NOT NULL DEFAULT '[]'");
  }
  // Application tracking: what to do next, when the interview is, which resume went out, and how often the
  // same role has been re-posted (a sign it may not be a live opening)
  for (const [col, ddl] of [
    ['next_action_at', 'TEXT'],
    ['next_action_note', "TEXT NOT NULL DEFAULT ''"],
    ['interview_at', 'TEXT'],
    ['resume_label', "TEXT NOT NULL DEFAULT ''"],
    ['repost_count', 'INTEGER NOT NULL DEFAULT 0'],
  ]) {
    if (!jobCols.includes(col)) db.exec(`ALTER TABLE jobs ADD COLUMN ${col} ${ddl}`);
  }
  db.exec(`
    CREATE TABLE IF NOT EXISTS job_events (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      job_id TEXT NOT NULL,
      kind TEXT NOT NULL,
      from_status TEXT DEFAULT '',
      to_status TEXT DEFAULT '',
      note TEXT DEFAULT '',
      at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_job_events_job ON job_events(job_id, at);
    CREATE INDEX IF NOT EXISTS idx_job_events_kind ON job_events(kind, at);
    CREATE TABLE IF NOT EXISTS saved_searches (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      params TEXT NOT NULL DEFAULT '{}',
      last_viewed_at TEXT NOT NULL,
      created_at TEXT NOT NULL
    );
  `);
  const profileCols = db.prepare('PRAGMA table_info(profile)').all().map((c) => c.name);
  for (const [col, ddl] of [
    ['graduation_year', 'INTEGER'],
    ['cgpa', 'REAL'],
    ['degree', "TEXT NOT NULL DEFAULT 'B.Tech'"],
    ['contact', "TEXT NOT NULL DEFAULT '{}'"],
    ['answers', "TEXT NOT NULL DEFAULT '[]'"],
  ]) {
    if (!profileCols.includes(col)) db.exec(`ALTER TABLE profile ADD COLUMN ${col} ${ddl}`);
  }
  // What each source is worth, measured after every scrape; decides how often it is polled (see scheduler)
  const sourceCols = db.prepare('PRAGMA table_info(sources)').all().map((c) => c.name);
  if (!sourceCols.includes('yield_early')) db.exec('ALTER TABLE sources ADD COLUMN yield_early INTEGER');
  if (!sourceCols.includes('yield_reachable')) db.exec('ALTER TABLE sources ADD COLUMN yield_reachable INTEGER');
  // Each job stores its FTS rowid: jobs_fts.job_id is UNINDEXED, so matching on it scanned the whole index
  // (~1.5 s per call on a 35k-job DB) and froze the server during scrapes.
  if (!jobCols.includes('fts_rowid')) {
    db.exec('ALTER TABLE jobs ADD COLUMN fts_rowid INTEGER');
  }
  db.exec('CREATE INDEX IF NOT EXISTS idx_jobs_fts_rowid ON jobs(fts_rowid)');
  // The index is contentless: it doesn't keep a second copy of every description (~190 MB on a 35k-job DB)
  const ftsSql = db.prepare("SELECT sql FROM sqlite_master WHERE name = 'jobs_fts'").get()?.sql || '';
  if (!/content\s*=\s*''/i.test(ftsSql) || /contentless_delete/i.test(ftsSql)) {
    rebuildFtsIndex(db);
  }
  const cacheCols = db.prepare('PRAGMA table_info(http_cache)').all().map((c) => c.name);
  if (!cacheCols.includes('body_gz')) {
    // Bodies are now stored gzipped; the old uncompressed rows are just a cache, so drop them
    db.exec('ALTER TABLE http_cache ADD COLUMN body_gz BLOB');
    db.exec('DELETE FROM http_cache');
  }
  // Geographic eligibility tier, mirrored out of match_breakdown by triggers so every write path
  // stays consistent. A real (not generated) column so the feed index can be fully covering.
  if (!jobCols.includes('location_tier')) {
    db.exec("ALTER TABLE jobs ADD COLUMN location_tier TEXT NOT NULL DEFAULT 'unknown'");
    db.exec("UPDATE jobs SET location_tier = COALESCE(json_extract(match_breakdown, '$.locationTier'), 'unknown')");
  }
  db.exec(`
    CREATE TRIGGER IF NOT EXISTS trg_jobs_location_tier_ins AFTER INSERT ON jobs BEGIN
      UPDATE jobs SET location_tier = COALESCE(json_extract(NEW.match_breakdown, '$.locationTier'), 'unknown') WHERE id = NEW.id;
    END;
    CREATE TRIGGER IF NOT EXISTS trg_jobs_location_tier_upd AFTER UPDATE OF match_breakdown ON jobs BEGIN
      UPDATE jobs SET location_tier = COALESCE(json_extract(NEW.match_breakdown, '$.locationTier'), 'unknown') WHERE id = NEW.id;
    END;
  `);
  db.exec(`
    DROP INDEX IF EXISTS idx_jobs_active_ranked;
    CREATE INDEX IF NOT EXISTS idx_jobs_feed ON jobs(
      is_active,
      ${PRIORITY_ORDER_SQL} ASC,
      match_score DESC,
      COALESCE(posted_at, first_seen_at) DESC,
      location_tier,
      seniority,
      status,
      ${ROLE_CATEGORY_SQL},
      source_type,
      first_seen_at,
      work_mode,
      source_id,
      id
    ) WHERE is_active = 1;
    CREATE INDEX IF NOT EXISTS idx_jobs_stale ON jobs(is_active, status, last_seen_at)
    WHERE is_active = 1 AND status = 'new';
  `);

  // Seed default profile if empty
  const existingProfile = db.prepare('SELECT id FROM profile WHERE id = 1').get();
  if (!existingProfile) {
    const now = new Date().toISOString();
    db.prepare(`
      INSERT INTO profile (
        id, name, headline, resume_text, target_titles, primary_skills, secondary_skills,
        excluded_skills, excluded_companies, target_companies, experience_years,
        preferred_seniority, work_modes, preferred_locations, min_salary, require_visa,
        weights, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      1,
      'Final-Year Student Profile',
      'Final-Year CS Student • Intern & Fresher SWE / AI Engineer',
      '',
      JSON.stringify([
        'Software Engineer Intern',
        'Software Engineer',
        'Software Development Engineer',
        'SDE 1',
        'New Grad Software Engineer',
        'Full-Stack Engineer',
        'Backend Engineer',
        'AI Engineer',
      ]),
      JSON.stringify([
        'TypeScript',
        'JavaScript',
        'Python',
        'React',
        'Node.js',
        'Next.js',
        'PostgreSQL',
        'AWS',
        'Docker',
        'LLMs',
      ]),
      JSON.stringify([
        'Go',
        'Kubernetes',
        'Redis',
        'GraphQL',
        'FastAPI',
        'RAG',
        'Distributed Systems',
        'Tailwind CSS',
        'Terraform',
        'Kafka',
      ]),
      JSON.stringify(['PHP', 'WordPress', 'Drupal']),
      JSON.stringify([]),
      JSON.stringify(['Stripe', 'Anthropic', 'OpenAI', 'Linear', 'Vercel', 'Databricks', 'Figma', 'Supabase', 'Razorpay', 'Postman', 'HackerRank', 'Enterpret', 'SingleStore', 'CynLr']),
      0.5,
      JSON.stringify(['intern', 'junior']),
      JSON.stringify(['remote', 'hybrid', 'onsite']),
      JSON.stringify(['Bangalore', 'Bengaluru', 'Remote', 'India']),
      0,
      0,
      JSON.stringify({ title: 30, skills: 35, location: 15, salary: 10, experience: 10 }),
      now
    );
  }

  // Seed default scheduler settings
  const defaultSettings = {
    scheduler_enabled: 'true',
    scrape_interval_mins: '30',
    ingest_token: crypto.randomBytes(24).toString('hex'),
  };
  const insertSetting = db.prepare('INSERT OR IGNORE INTO settings (key, value) VALUES (?, ?)');
  for (const [k, v] of Object.entries(defaultSettings)) {
    insertSetting.run(k, v);
  }

  return db;
}

const SKILLS_TEXT_SQL = "COALESCE((SELECT group_concat(value, ' ') FROM json_each(jobs.skills)), '')";

// One-time: recreate jobs_fts as a contentless index and re-index every job, linking jobs.fts_rowid.
function rebuildFtsIndex(db) {
  const n = db.prepare('SELECT COUNT(*) AS c FROM jobs').get().c;
  if (n > 1000) console.log(`🔧 Rebuilding the search index for ${n} jobs (one-time, ~10-30 s)...`);
  db.exec('BEGIN IMMEDIATE');
  try {
    db.exec(`
      DROP TABLE IF EXISTS jobs_fts;
      CREATE VIRTUAL TABLE jobs_fts USING fts5(
        job_id UNINDEXED, title, company, location, skills_text, description_text, ${FTS_OPTIONS}
      );
      UPDATE jobs SET fts_rowid = rowid;
      INSERT INTO jobs_fts (rowid, title, company, location, skills_text, description_text)
        SELECT fts_rowid, title, company, COALESCE(location, ''), ${SKILLS_TEXT_SQL}, COALESCE(description_text, '') FROM jobs;
    `);
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
}

/**
 * Housekeeping that keeps the DB from growing without bound. Deletes jobs that are inactive, were never
 * triaged (status 'new': nothing saved, applied, dismissed or noted) and haven't been seen for `days`, plus
 * scrape logs older than that. Then hands freed pages back to the OS (incremental auto-vacuum).
 */
export function pruneDatabase(db, { days = 30 } = {}) {
  const cutoff = new Date(Date.now() - days * 864e5).toISOString();
  const dead = "is_active = 0 AND status = 'new' AND user_notes = '' AND last_seen_at < ?";
  db.exec('BEGIN IMMEDIATE');
  let jobsDeleted = 0;
  try {
    deleteJobsFtsWhere(db, dead, cutoff);
    db.prepare(`DELETE FROM job_sources WHERE job_id IN (SELECT id FROM jobs WHERE ${dead})`).run(cutoff);
    jobsDeleted = Number(db.prepare(`DELETE FROM jobs WHERE ${dead}`).run(cutoff).changes || 0);
    db.prepare('DELETE FROM scrape_logs WHERE started_at < ?').run(cutoff);
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
  db.exec('PRAGMA incremental_vacuum;');
  return { jobsDeleted };
}

/** pruneDatabase at most once a day (it reads every inactive row, so not on every boot). */
export function maybePruneDatabase(db, { days = 30, everyHours = 24 } = {}) {
  const last = Date.parse(getSetting(db, 'last_pruned_at', '') || '');
  if (Number.isFinite(last) && Date.now() - last < everyHours * 36e5) return null;
  // Listings from sources no longer scraped (disabled, deleted, failing) are never touched per source
  const expired = expireStaleJobs(db, 30);
  if (expired > 0) console.log(`⌛ Expired ${expired} listings not seen by any scrape in 30 days`);
  const res = pruneDatabase(db, { days });
  setSetting(db, 'last_pruned_at', new Date().toISOString());
  if (res.jobsDeleted > 0) console.log(`🧹 Pruned ${res.jobsDeleted} expired, untriaged jobs older than ${days} days`);
  return res;
}

/**
 * One-time: apply the "worth storing" rule to postings saved before it existed. Only untouched rows go
 * (status 'new', no notes); anything saved, applied to, dismissed or annotated stays.
 */
export function dropUnreachableOnce(db) {
  if (getSetting(db, 'lean_store_v1')) return 0;
  const junk = `status = 'new' AND user_notes = '' AND source_type NOT IN ('manual', 'custom', 'yc', 'hackernews')
    AND source_type NOT LIKE '%\\_ext' ESCAPE '\\' AND source_type NOT LIKE '%\\_email' ESCAPE '\\'
    AND (
      (location_tier IN ('abroad', 'remote_restricted')
        AND (seniority NOT IN ('intern', 'junior') OR ${ROLE_CATEGORY_SQL} IN ('non_tech', 'other')))
      OR (location_tier NOT IN ('abroad', 'remote_restricted')
        AND seniority NOT IN ('intern', 'junior', 'unknown') AND ${ROLE_CATEGORY_SQL} IN ('non_tech', 'other'))
    )`;
  const n = db.prepare(`SELECT COUNT(*) AS c FROM jobs WHERE ${junk}`).get().c;
  if (n > 0) {
    if (n > 1000) console.log(`🧹 Removing ${n} postings you can't apply to (experienced roles outside India)...`);
    const bulk = n > 2000; // re-indexing what's left is far cheaper than un-indexing tens of thousands of rows
    db.exec('BEGIN IMMEDIATE');
    try {
      if (!bulk) deleteJobsFtsWhere(db, junk);
      db.exec(`DELETE FROM job_sources WHERE job_id IN (SELECT id FROM jobs WHERE ${junk})`);
      db.exec(`DELETE FROM jobs WHERE ${junk}`);
      setSetting(db, 'lean_store_v1', new Date().toISOString());
      db.exec('COMMIT');
    } catch (err) {
      db.exec('ROLLBACK');
      throw err;
    }
    if (bulk) {
      rebuildFtsIndex(db);
      db.exec('PRAGMA auto_vacuum = INCREMENTAL;');
      db.exec('VACUUM;');
      db.exec('PRAGMA wal_checkpoint(TRUNCATE);');
    }
  }
  setSetting(db, 'lean_store_v1', new Date().toISOString());
  return n;
}

/** One-time full VACUUM that also switches the file to incremental auto-vacuum (needs a VACUUM to take effect). */
export function compactDatabaseOnce(db) {
  if (db.prepare('PRAGMA auto_vacuum').get()?.auto_vacuum === 2) return false;
  const pages = db.prepare('PRAGMA page_count').get()?.page_count || 0;
  if (pages > 25000) console.log(`🗜️  Compacting the database (one-time, ${Math.round((pages * 4096) / 1048576)} MB)...`);
  db.exec('PRAGMA auto_vacuum = INCREMENTAL;');
  db.exec('VACUUM;');
  db.exec('PRAGMA wal_checkpoint(TRUNCATE);');
  return true;
}

// What a job contributes to the search index, computed the same way everywhere (insert, delete, rebuild)
const FTS_SOURCE_SQL = `SELECT id, fts_rowid, title, company, COALESCE(location, '') AS location, ${SKILLS_TEXT_SQL} AS skills_text, COALESCE(description_text, '') AS description_text FROM jobs`;

/**
 * All writes to jobs_fts go through here. Typical use: `const old = w.read(id)` before changing a job's
 * indexed columns, then `w.replace(old)` after; `w.remove(row)` before deleting a job.
 */
export function ftsWriter(db) {
  const readStmt = db.prepare(`${FTS_SOURCE_SQL} WHERE id = ?`);
  const delStmt = db.prepare(
    "INSERT INTO jobs_fts (jobs_fts, rowid, title, company, location, skills_text, description_text) VALUES ('delete', ?, ?, ?, ?, ?, ?)"
  );
  const insWithRowid = db.prepare(
    'INSERT INTO jobs_fts (rowid, title, company, location, skills_text, description_text) VALUES (?, ?, ?, ?, ?, ?)'
  );
  const insNew = db.prepare('INSERT INTO jobs_fts (title, company, location, skills_text, description_text) VALUES (?, ?, ?, ?, ?)');
  const link = db.prepare('UPDATE jobs SET fts_rowid = ? WHERE id = ?');
  const remove = (row) => {
    if (row && row.fts_rowid != null) {
      delStmt.run(row.fts_rowid, row.title, row.company, row.location, row.skills_text, row.description_text);
    }
  };
  const add = (jobId, rowid = null) => {
    const cur = readStmt.get(jobId);
    if (!cur) return;
    const vals = [cur.title, cur.company, cur.location, cur.skills_text, cur.description_text];
    if (rowid != null) {
      insWithRowid.run(rowid, ...vals);
      if (cur.fts_rowid !== rowid) link.run(rowid, jobId);
    } else {
      link.run(insNew.run(...vals).lastInsertRowid, jobId);
    }
  };
  return {
    read: (jobId) => readStmt.get(jobId) || null,
    remove,
    add,
    /** Re-index a job whose indexed columns changed; `old` is read() from before the change. */
    replace(old, jobId = old?.id) {
      remove(old);
      add(jobId, old?.fts_rowid ?? null);
    },
  };
}

// Removes FTS rows for jobs matching a WHERE clause on `jobs`; call before deleting those jobs.
export function deleteJobsFtsWhere(db, whereSql, ...params) {
  const w = ftsWriter(db);
  for (const row of db.prepare(`${FTS_SOURCE_SQL} WHERE fts_rowid IS NOT NULL AND (${whereSql})`).all(...params)) w.remove(row);
}

export function getSetting(db, key, fallback = null) {
  const row = db.prepare('SELECT value FROM settings WHERE key = ?').get(key);
  return row ? row.value : fallback;
}

export function setSetting(db, key, value) {
  db.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(
    key,
    String(value)
  );
}

export function getHttpCache(db, url) {
  return db.prepare('SELECT url, etag, last_modified, body, updated_at FROM http_cache WHERE url = ?').get(url) || null;
}

export function setHttpCache(db, { url, etag = '', lastModified = '', body = '' }) {
  const now = new Date().toISOString();
  db.prepare(
    'INSERT INTO http_cache (url, etag, last_modified, body, updated_at) VALUES (?, ?, ?, ?, ?) ON CONFLICT(url) DO UPDATE SET etag = excluded.etag, last_modified = excluded.last_modified, body = excluded.body, updated_at = excluded.updated_at'
  ).run(url, etag, lastModified, body, now);
}

export function recordSourceHealth(db, { sourceId, ok, error = '', jobsCount = 0, durationMs = 0 }) {
  const now = new Date().toISOString();
  if (ok) {
    db.prepare(`
      INSERT INTO source_health (source_id, last_ok_at, last_error, error_streak, jobs_last_run, duration_ms, updated_at)
      VALUES (?, ?, '', 0, ?, ?, ?)
      ON CONFLICT(source_id) DO UPDATE SET
        last_ok_at = excluded.last_ok_at,
        last_error = '',
        error_streak = 0,
        jobs_last_run = excluded.jobs_last_run,
        duration_ms = excluded.duration_ms,
        updated_at = excluded.updated_at
    `).run(sourceId, now, Number(jobsCount) || 0, Number(durationMs) || 0, now);
    return { sourceId, errorStreak: 0, autoDisabled: false };
  }

  db.prepare(`
    INSERT INTO source_health (source_id, last_ok_at, last_error, error_streak, jobs_last_run, duration_ms, updated_at)
    VALUES (?, NULL, ?, 1, 0, ?, ?)
    ON CONFLICT(source_id) DO UPDATE SET
      last_error = excluded.last_error,
      error_streak = source_health.error_streak + 1,
      duration_ms = excluded.duration_ms,
      updated_at = excluded.updated_at
  `).run(sourceId, String(error || '').slice(0, 300), Number(durationMs) || 0, now);

  const row = db.prepare('SELECT error_streak FROM source_health WHERE source_id = ?').get(sourceId);
  const errorStreak = Number(row?.error_streak ?? 1);
  let autoDisabled = false;
  if (errorStreak >= 5) {
    const upd = db.prepare('UPDATE sources SET enabled = 0 WHERE id = ? AND enabled = 1').run(sourceId);
    autoDisabled = Number(upd?.changes ?? 0) > 0;
  }
  return { sourceId, errorStreak, autoDisabled };
}

export function getSourcesHealth(db) {
  return db
    .prepare(`
      SELECT
        s.id,
        s.name,
        s.type,
        s.tier,
        s.enabled,
        COALESCE(h.last_ok_at, CASE WHEN s.last_status = 'success' THEN s.last_scraped_at ELSE NULL END) AS last_ok_at,
        COALESCE(NULLIF(h.last_error, ''), s.last_error, '') AS last_error,
        COALESCE(h.error_streak, 0) AS error_streak,
        COALESCE(h.jobs_last_run, s.jobs_found_last, 0) AS jobs_last_run,
        COALESCE(h.duration_ms, s.last_duration_ms, 0) AS duration_ms,
        COALESCE(h.updated_at, s.last_scraped_at) AS updated_at
      FROM sources s
      LEFT JOIN source_health h ON h.source_id = s.id
      ORDER BY COALESCE(h.error_streak, 0) DESC, s.enabled ASC, s.tier ASC, s.name ASC
    `)
    .all();
}

export function buildConfigForAts(type, boardToken, url = '', name = '') {
  const token = String(boardToken || '').trim();
  if (type === 'workday') {
    const m = /^([a-zA-Z0-9_-]+)\.wd(\d+)\.myworkdayjobs\.com\/(.+)$/i.exec(token);
    if (m) {
      const parts = m[3].split('/').filter(Boolean);
      const site = parts.length > 1 && /^[a-z]{2}(?:-[A-Z]{2})?$/i.test(parts[0]) ? parts[1] : parts[0];
      return { tenant: m[1], wdNum: Number(m[2]), site, companyName: name || m[1] };
    }
  }
  if (type === 'oracle_hcm' && token.includes('::')) {
    const [host, site] = token.split('::');
    return { host, site, companyName: name || host.split('.')[0] };
  }
  if (type === 'teamtailor') {
    return { host: token, companyName: name || token.split('.')[0] };
  }
  if (type === 'zohorecruit') {
    // token is the full host (acme.zohorecruit.in / .com); older candidates stored just the subdomain
    const host = token.includes('.') ? token.toLowerCase() : `${token.toLowerCase()}.zohorecruit.in`;
    return { host, companyName: name || host.split('.')[0] };
  }
  if (type === 'keka' || type === 'freshteam') {
    return { slug: token.toLowerCase(), companyName: name || token };
  }
  if (
    ['greenhouse', 'ashby', 'lever', 'smartrecruiters', 'workable', 'recruitee', 'rippling', 'pinpoint', 'personio'].includes(type)
  ) {
    return { slug: token, companyName: name || token };
  }
  return { slug: token, url, companyName: name || token };
}

export function upsertSourceCandidate(db, { name, type, boardToken, url = '', tier = 1, discoveredFrom = '' }) {
  const cleanType = String(type || '').trim().toLowerCase();
  const cleanToken = String(boardToken || '').trim();
  if (!cleanType || !cleanToken) return { inserted: false, candidate: null };

  const cleanName = String(name || cleanToken.replace(/[-_]+/g, ' ')).trim().slice(0, 80);
  const candidateId = `${cleanType}-${cleanToken.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 48)}`;
  const cfg = buildConfigForAts(cleanType, cleanToken, url, cleanName);

  const existingSources = db.prepare('SELECT id, config FROM sources WHERE type = ? OR id = ?').all(cleanType, candidateId);
  const tokenLower = cleanToken.toLowerCase();
  for (const s of existingSources) {
    if (s.id === candidateId) return { inserted: false, alreadyActive: true, candidate: null };
    const sc = safeJsonParse(s.config, {});
    if (sc.slug && sc.slug.toLowerCase() === tokenLower) return { inserted: false, alreadyActive: true, candidate: null };
    if (cleanType === 'zohorecruit' && sc.host && cfg.host && sc.host.toLowerCase() === cfg.host.toLowerCase()) {
      return { inserted: false, alreadyActive: true, candidate: null };
    }
    if (
      cleanType === 'workday' &&
      sc.tenant &&
      cfg.tenant &&
      sc.tenant.toLowerCase() === cfg.tenant.toLowerCase() &&
      sc.site?.toLowerCase() === cfg.site?.toLowerCase()
    ) {
      return { inserted: false, alreadyActive: true, candidate: null };
    }
    if (
      cleanType === 'oracle_hcm' &&
      sc.host?.toLowerCase() === cfg.host?.toLowerCase() &&
      sc.site?.toLowerCase() === cfg.site?.toLowerCase()
    ) {
      return { inserted: false, alreadyActive: true, candidate: null };
    }
    if (cleanType === 'teamtailor' && sc.host?.toLowerCase() === cfg.host?.toLowerCase()) {
      return { inserted: false, alreadyActive: true, candidate: null };
    }
  }

  const now = new Date().toISOString();
  const res = db
    .prepare(`
      INSERT OR IGNORE INTO source_candidates (id, name, type, board_token, url, tier, status, discovered_from, jobs_found, created_at)
      VALUES (?, ?, ?, ?, ?, ?, 'pending', ?, 0, ?)
    `)
    .run(candidateId, cleanName, cleanType, cleanToken, url || '', tier, discoveredFrom || '', now);

  const row = db.prepare('SELECT * FROM source_candidates WHERE id = ?').get(candidateId);
  return { inserted: Number(res?.changes ?? 0) > 0, alreadyActive: false, candidate: row };
}

export function getSourceCandidates(db, status = null) {
  if (status) {
    return db
      .prepare('SELECT * FROM source_candidates WHERE status = ? ORDER BY jobs_found DESC, created_at DESC')
      .all(status);
  }
  return db
    .prepare(`
      SELECT * FROM source_candidates
      ORDER BY CASE status WHEN 'pending' THEN 0 WHEN 'approved' THEN 1 ELSE 2 END,
               jobs_found DESC,
               created_at DESC
    `)
    .all();
}

export function updateSourceCandidateStatus(db, id, action, jobsFound = null) {
  const row = db.prepare('SELECT * FROM source_candidates WHERE id = ?').get(id);
  if (!row) return null;
  const now = new Date().toISOString();

  if (action === 'approve') {
    const cfg = buildConfigForAts(row.type, row.board_token, row.url, row.name);
    db.prepare(`
      INSERT INTO sources (id, name, type, tier, config, enabled, scrape_interval_mins)
      VALUES (?, ?, ?, ?, ?, 1, 45)
      ON CONFLICT(id) DO UPDATE SET name = excluded.name, config = excluded.config, enabled = 1
    `).run(row.id, row.name, row.type, row.tier || 1, JSON.stringify(cfg));
    db.prepare(`
      UPDATE source_candidates
      SET status = 'approved', last_checked_at = ?, jobs_found = COALESCE(?, jobs_found)
      WHERE id = ?
    `).run(now, jobsFound, id);
  } else if (action === 'disable') {
    db.prepare('UPDATE sources SET enabled = 0 WHERE id = ?').run(row.id);
    db.prepare(`
      UPDATE source_candidates
      SET status = 'disabled', last_checked_at = ?, jobs_found = COALESCE(?, jobs_found)
      WHERE id = ?
    `).run(now, jobsFound, id);
  }

  return db.prepare('SELECT * FROM source_candidates WHERE id = ?').get(id);
}

export function getProfile(db) {
  const row = db.prepare('SELECT * FROM profile WHERE id = 1').get();
  if (!row) return null;
  return {
    id: row.id,
    name: row.name,
    headline: row.headline,
    resume_text: row.resume_text,
    target_titles: safeJsonParse(row.target_titles, []),
    primary_skills: safeJsonParse(row.primary_skills, []),
    secondary_skills: safeJsonParse(row.secondary_skills, []),
    excluded_skills: safeJsonParse(row.excluded_skills, []),
    excluded_companies: safeJsonParse(row.excluded_companies, []),
    target_companies: safeJsonParse(row.target_companies, []),
    experience_years: Number(row.experience_years ?? 4),
    preferred_seniority: safeJsonParse(row.preferred_seniority, []),
    work_modes: safeJsonParse(row.work_modes, []),
    preferred_locations: safeJsonParse(row.preferred_locations, []),
    min_salary: Number(row.min_salary ?? 0),
    require_visa: Boolean(row.require_visa),
    graduation_year: row.graduation_year ? Number(row.graduation_year) : defaultGraduationYear(),
    cgpa: row.cgpa === null || row.cgpa === undefined ? null : Number(row.cgpa),
    degree: row.degree || 'B.Tech',
    contact: safeJsonParse(row.contact, {}),
    answers: safeJsonParse(row.answers, []),
    weights: safeJsonParse(row.weights, { title: 30, skills: 35, location: 15, salary: 10, experience: 10 }),
    updated_at: row.updated_at,
  };
}

const CONTACT_KEYS = ['first_name', 'last_name', 'email', 'phone', 'city', 'college', 'branch', 'linkedin', 'github', 'portfolio', 'resume_link', 'notice'];

function cleanContact(input) {
  const out = {};
  for (const k of CONTACT_KEYS) {
    const v = String(input[k] ?? '').trim().slice(0, 300);
    if (v) out[k] = v;
  }
  return out;
}

function cleanAnswers(list) {
  return list
    .map((a) => ({ q: String(a?.q || '').trim().slice(0, 300), a: String(a?.a || '').trim().slice(0, 5000) }))
    .filter((a) => a.q || a.a)
    .slice(0, 40);
}

export function updateProfile(db, input) {
  const current = getProfile(db);
  const merged = {
    name: input.name ?? current.name,
    headline: input.headline ?? current.headline,
    resume_text: input.resume_text ?? current.resume_text,
    target_titles: Array.isArray(input.target_titles) ? input.target_titles : current.target_titles,
    primary_skills: Array.isArray(input.primary_skills) ? input.primary_skills : current.primary_skills,
    secondary_skills: Array.isArray(input.secondary_skills) ? input.secondary_skills : current.secondary_skills,
    excluded_skills: Array.isArray(input.excluded_skills) ? input.excluded_skills : current.excluded_skills,
    excluded_companies: Array.isArray(input.excluded_companies) ? input.excluded_companies : current.excluded_companies,
    target_companies: Array.isArray(input.target_companies) ? input.target_companies : current.target_companies,
    experience_years: input.experience_years !== undefined ? Number(input.experience_years) : current.experience_years,
    preferred_seniority: Array.isArray(input.preferred_seniority) ? input.preferred_seniority : current.preferred_seniority,
    work_modes: Array.isArray(input.work_modes) ? input.work_modes : current.work_modes,
    preferred_locations: Array.isArray(input.preferred_locations) ? input.preferred_locations : current.preferred_locations,
    min_salary: input.min_salary !== undefined ? Number(input.min_salary) : current.min_salary,
    require_visa: input.require_visa !== undefined ? (input.require_visa ? 1 : 0) : current.require_visa ? 1 : 0,
    weights: input.weights && typeof input.weights === 'object' ? input.weights : current.weights,
    graduation_year: /^20[2-3]\d$/.test(String(input.graduation_year ?? '')) ? Number(input.graduation_year) : current.graduation_year,
    cgpa: input.cgpa === undefined ? current.cgpa : input.cgpa === null || input.cgpa === '' ? null : Math.min(10, Math.max(0, Number(input.cgpa) || 0)),
    degree: input.degree ? String(input.degree).slice(0, 40) : current.degree,
    contact: input.contact && typeof input.contact === 'object' ? cleanContact(input.contact) : current.contact,
    answers: Array.isArray(input.answers) ? cleanAnswers(input.answers) : current.answers,
    updated_at: new Date().toISOString(),
  };

  db.prepare(`
    UPDATE profile SET
      name = ?, headline = ?, resume_text = ?, target_titles = ?, primary_skills = ?,
      secondary_skills = ?, excluded_skills = ?, excluded_companies = ?, target_companies = ?,
      experience_years = ?, preferred_seniority = ?, work_modes = ?, preferred_locations = ?,
      min_salary = ?, require_visa = ?, weights = ?, graduation_year = ?, cgpa = ?, degree = ?,
      contact = ?, answers = ?, updated_at = ?
    WHERE id = 1
  `).run(
    merged.name,
    merged.headline,
    merged.resume_text,
    JSON.stringify(merged.target_titles),
    JSON.stringify(merged.primary_skills),
    JSON.stringify(merged.secondary_skills),
    JSON.stringify(merged.excluded_skills),
    JSON.stringify(merged.excluded_companies),
    JSON.stringify(merged.target_companies),
    merged.experience_years,
    JSON.stringify(merged.preferred_seniority),
    JSON.stringify(merged.work_modes),
    JSON.stringify(merged.preferred_locations),
    merged.min_salary,
    merged.require_visa,
    JSON.stringify(merged.weights),
    merged.graduation_year,
    merged.cgpa,
    merged.degree,
    JSON.stringify(merged.contact),
    JSON.stringify(merged.answers),
    merged.updated_at
  );

  // Contact details and saved answers don't affect matching; skip re-scoring thousands of jobs for those
  const scoringKeys = Object.keys(merged).filter((k) => !['name', 'contact', 'answers', 'updated_at', 'require_visa', 'headline', 'resume_text'].includes(k));
  const changed = scoringKeys.some((k) => JSON.stringify(merged[k]) !== JSON.stringify(current[k])) || Boolean(merged.require_visa) !== current.require_visa;
  if (changed) recalculateAllJobScores(db);
  return getProfile(db);
}

export function recalculateAllJobScores(db) {
  const profile = getProfile(db);
  const rows = db
    .prepare(
      'SELECT id, title, company, department, location, work_mode, seniority, experience_min, salary_min, salary_max, skills, description_text, visa_sponsorship FROM jobs WHERE is_active = 1'
    )
    .all();

  const updateStmt = db.prepare('UPDATE jobs SET match_score = ?, match_breakdown = ? WHERE id = ?');
  db.exec('BEGIN IMMEDIATE');
  try {
    for (const row of rows) {
      const jobObj = {
        ...row,
        skills: safeJsonParse(row.skills, []),
        visa_sponsorship: Boolean(row.visa_sponsorship),
      };
      const scored = scoreJobAgainstProfile(jobObj, profile);
      updateStmt.run(scored.score, JSON.stringify(scored.breakdown), row.id);
    }
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
  return rows.length;
}

export function syncFresherProfileAndReclassify(db) {
  const current = getProfile(db);
  if (
    current &&
    current.name === 'Candidate Profile' &&
    Number(current.experience_years) === 4 &&
    !current.resume_text
  ) {
    db.prepare(`
      UPDATE profile SET
        name = ?, headline = ?, target_titles = ?, target_companies = ?,
        experience_years = ?, preferred_seniority = ?, work_modes = ?,
        preferred_locations = ?, min_salary = ?, updated_at = ?
      WHERE id = 1
    `).run(
      'Final-Year Student Profile',
      'Final-Year CS Student • Intern & Fresher SWE / AI Engineer',
      JSON.stringify([
        'Software Engineer Intern',
        'Software Engineer',
        'Software Development Engineer',
        'SDE 1',
        'New Grad Software Engineer',
        'Full-Stack Engineer',
        'Backend Engineer',
        'AI Engineer',
      ]),
      JSON.stringify(['Stripe', 'Anthropic', 'OpenAI', 'Linear', 'Vercel', 'Databricks', 'Figma', 'Supabase', 'Razorpay', 'Postman', 'HackerRank', 'Enterpret', 'SingleStore', 'CynLr']),
      0.5,
      JSON.stringify(['intern', 'junior']),
      JSON.stringify(['remote', 'hybrid', 'onsite']),
      JSON.stringify(['Bangalore', 'Bengaluru', 'Remote', 'India']),
      0,
      new Date().toISOString()
    );
  }

  const profile = getProfile(db);
  const rows = db
    .prepare(
      'SELECT id, source_type, title, company, department, location, work_mode, seniority, experience_min, experience_max, salary_min, salary_max, salary_currency, salary_period, salary_raw, is_salary_estimated, skills, description_text, visa_sponsorship FROM jobs WHERE is_active = 1'
    )
    .all();

  const updateStmt = db.prepare(
    'UPDATE jobs SET seniority = ?, experience_min = ?, experience_max = ?, work_mode = ?, location = ?, salary_min = ?, salary_max = ?, salary_currency = ?, salary_period = ?, salary_raw = ?, is_salary_estimated = ?, match_score = ?, match_breakdown = ?, green_flags = ?, red_flags = ? WHERE id = ?'
  );

  const fts = ftsWriter(db);
  db.exec('BEGIN IMMEDIATE');
  try {
    for (const row of rows) {
      const exp = extractExperience(row.description_text || '', row.title || '');
      // Keep source-provided levels (Internshala/Instahyre/YC "new grads ok") when the text alone is silent
      const seniority =
        exp.seniority === 'unknown' && (row.seniority === 'intern' || row.seniority === 'junior') ? row.seniority : exp.seniority;
      const cleanLoc =
        (row.location || '').length > 85
          ? `${row.location.split(/\.\s+|\n/)[0].slice(0, 82).trim()}`
          : row.location;
      // The board's own remote/hybrid field isn't in the text, so keep what was stored when the text is silent
      const derivedMode = extractWorkMode(row.description_text || '', cleanLoc || '', row.title || '');
      const workMode = derivedMode === 'unknown' ? row.work_mode || 'unknown' : derivedMode;

      let sal;
      if (row.salary_min && !row.is_salary_estimated) {
        sal = {
          min: row.salary_min,
          max: row.salary_max || row.salary_min,
          currency: row.salary_currency || 'USD',
          period: row.salary_period || 'year',
          raw: row.salary_raw || '',
          estimated: false,
        };
      } else {
        // Only ever store pay that the posting itself states — no synthetic estimates
        sal = extractSalary(row.description_text || '');
      }

      const jobObj = {
        ...row,
        department: row.department || '',
        location: cleanLoc,
        work_mode: workMode,
        seniority,
        experience_min: exp.min,
        experience_max: exp.max,
        salary_min: sal.min,
        salary_max: sal.max,
        salary_currency: sal.currency,
        salary_period: sal.period,
        salary_raw: sal.raw,
        is_salary_estimated: sal.estimated ? 1 : 0,
        salary_confidence: sal.confidence || (sal.estimated ? 'low' : 'high'),
        salary_basis: sal.basis || '',
        skills: safeJsonParse(row.skills, []),
        visa_sponsorship: Boolean(row.visa_sponsorship),
      };
      const scored = scoreJobAgainstProfile(jobObj, profile);
      const flags = extractFlags(
        { sourceType: row.source_type, title: row.title, salaryMin: sal.min, isSalaryEstimated: sal.estimated, workMode, visaSponsorship: Boolean(row.visa_sponsorship), experienceMin: exp.min },
        row.description_text || ''
      );
      // location is indexed: re-index if the cleanup below changes it
      const oldIndexed = (cleanLoc || '') !== (row.location || '') ? fts.read(row.id) : null;
      updateStmt.run(
        seniority,
        exp.min,
        exp.max,
        workMode,
        cleanLoc,
        sal.min,
        sal.max,
        sal.currency,
        sal.period,
        sal.raw,
        sal.estimated ? 1 : 0,
        scored.score,
        JSON.stringify(scored.breakdown),
        JSON.stringify(flags.greenFlags),
        JSON.stringify(flags.redFlags),
        row.id
      );
      if (oldIndexed) fts.replace(oldIndexed);
    }
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
  return rows.length;
}

/**
 * How likely the opening is still real. Old postings and ones that keep being re-listed are the two signals
 * job-seekers' studies of "ghost jobs" agree on; a listing its own career site still shows gets the benefit
 * of the doubt for longer.
 */
export function jobLiveness(row) {
  const reasons = [];
  const at = Date.parse(row.posted_at || row.first_seen_at || '');
  const age = Number.isFinite(at) ? Math.floor((Date.now() - at) / 864e5) : null;
  const direct = TIER1_SOURCE_TYPES.has(row.source_type);
  if (age !== null && age > (direct ? 60 : 30)) reasons.push(`Posted ${age} days ago`);
  if (Number(row.repost_count) > 0) reasons.push(`Re-posted ${row.repost_count === 1 ? 'once' : `${row.repost_count} times`}`);
  const level = reasons.length === 0 ? 'ok' : reasons.length > 1 || (age !== null && age > (direct ? 120 : 60)) ? 'doubtful' : 'aging';
  return { level, reasons };
}

export function hydrateJobRow(row, includeDescription = false) {
  if (!row) return null;
  const out = {
    id: row.id,
    dedupe_hash: row.dedupe_hash,
    external_id: row.external_id,
    source_id: row.source_id,
    source_type: row.source_type,
    title: row.title,
    company: row.company,
    company_logo: row.company_logo,
    department: row.department,
    location: row.location,
    work_mode: row.work_mode,
    seniority: row.seniority,
    employment_type: row.employment_type,
    experience_min: row.experience_min,
    experience_max: row.experience_max,
    salary_min: row.salary_min,
    salary_max: row.salary_max,
    salary_currency: row.salary_currency,
    salary_period: row.salary_period,
    salary_raw: row.salary_raw,
    is_salary_estimated: Boolean(row.is_salary_estimated),
    skills: safeJsonParse(row.skills, []),
    green_flags: safeJsonParse(row.green_flags, []),
    red_flags: safeJsonParse(row.red_flags, []),
    visa_sponsorship: Boolean(row.visa_sponsorship),
    apply_url: row.apply_url,
    canonical_url: row.canonical_url || '',
    company_url: row.company_url,
    posted_at: row.posted_at,
    first_seen_at: row.first_seen_at,
    last_seen_at: row.last_seen_at,
    is_active: Boolean(row.is_active),
    match_score: Number(row.match_score ?? 0),
    match_breakdown: safeJsonParse(row.match_breakdown, {}),
    status: row.status,
    user_notes: row.user_notes || '',
    applied_at: row.applied_at,
    also_on: Array.isArray(row.also_on) ? row.also_on : [],
    contacts: safeJsonParse(row.contacts, []),
    deadline_at: row.deadline_at || null,
    next_action_at: row.next_action_at || null,
    next_action_note: row.next_action_note || '',
    interview_at: row.interview_at || null,
    resume_label: row.resume_label || '',
    repost_count: Number(row.repost_count || 0),
    liveness: jobLiveness(row),
    is_direct_ats: TIER1_SOURCE_TYPES.has(row.source_type),
  };
  if (includeDescription) {
    out.description_html = row.description_html || '';
    out.description_text = row.description_text || '';
  } else {
    const txt = row.description_text || '';
    out.snippet = txt.length > 220 ? `${txt.slice(0, 220).trim()}...` : txt;
  }
  return out;
}

const FULL_SNAPSHOT_ATS = new Set([
  'keka',
  'zohorecruit',
  'greenhouse',
  'ashby',
  'lever',
  'workable',
  'recruitee',
  'rippling',
  'pinpoint',
]);

export const TIER1_SOURCE_TYPES = new Set([
  'eightfold',
  'keka',
  'zohorecruit',
  'freshteam',
  'greenhouse',
  'ashby',
  'lever',
  'smartrecruiters',
  'workable',
  'recruitee',
  'rippling',
  'pinpoint',
  'workday',
  'oracle_hcm',
  'personio',
  'teamtailor',
  'amazon',
  'google',
  'atlassian',
  'apple',
]);

const TIER2_SOURCE_TYPES = new Set([
  'offcampus',
  'simplify',
  'hackernews',
  'yc',
  'internshala',
  'instahyre',
  'unstop',
  'cutshort',
  'email_import',
  'linkedin_email',
  'naukri_email',
  'wellfound_email',
  'internshala_email',
  'linkedin_ext',
  'wellfound_ext',
  'naukri_ext',
  'instahyre_ext',
  'instahyre_email',
  'cutshort_ext',
  'browser_ext',
]);

const SOURCE_LABEL_MAP = {
  linkedin_guest: 'LinkedIn',
  linkedin_ext: 'LinkedIn',
  linkedin_email: 'LinkedIn',
  simplify: 'Simplify',
  wellfound_ext: 'Wellfound',
  wellfound_email: 'Wellfound',
  naukri_ext: 'Naukri',
  naukri_email: 'Naukri',
  instahyre: 'Instahyre',
  unstop: 'Unstop',
  instahyre_ext: 'Instahyre',
  instahyre_email: 'Instahyre',
  internshala: 'Internshala',
  internshala_email: 'Internshala',
  cutshort_ext: 'Cutshort',
  cutshort: 'Cutshort',
  remotive: 'Remotive',
  arbeitnow: 'Arbeitnow',
  remoteok: 'RemoteOK',
  himalayas: 'Himalayas',
  jobicy: 'Jobicy',
  wwr: 'WeWorkRemotely',
  hackernews: 'HN Hiring',
  yc: 'YC Jobs',
  offcampus: 'Off-campus drives',
  manual: 'Added by you',
};

function resolveSourceTier(db, sourceId, sourceType) {
  if (sourceId) {
    const s = db.prepare('SELECT tier FROM sources WHERE id = ?').get(sourceId);
    if (s?.tier) return Number(s.tier);
  }
  if (TIER1_SOURCE_TYPES.has(sourceType)) return 1;
  if (TIER2_SOURCE_TYPES.has(sourceType)) return 2;
  return 3;
}

function formatAlsoOnLabel(sourceType, sourceName) {
  if (SOURCE_LABEL_MAP[sourceType]) return SOURCE_LABEL_MAP[sourceType];
  if (sourceName && sourceName !== sourceType) return sourceName;
  return String(sourceType || 'Other').replace(/_/g, ' ');
}

export function expireStaleJobs(db, maxAgeDays = 14, sourceId = null) {
  const nowIso = new Date().toISOString(); // a passed application deadline expires a job too
  const cutoffIso = new Date(Date.now() - Math.max(1, Number(maxAgeDays)) * 86400 * 1000).toISOString();
  if (sourceId) {
    const res = db
      .prepare("UPDATE jobs SET is_active = 0 WHERE is_active = 1 AND status = 'new' AND source_id = ? AND (last_seen_at < ? OR deadline_at < ?)")
      .run(sourceId, cutoffIso, nowIso);
    return Number(res?.changes ?? 0);
  }
  const res = db
    .prepare("UPDATE jobs SET is_active = 0 WHERE is_active = 1 AND status = 'new' AND (last_seen_at < ? OR deadline_at < ?)")
    .run(cutoffIso, nowIso);
  return Number(res?.changes ?? 0);
}

function attachAlsoOn(db, jobsList) {
  if (!Array.isArray(jobsList) || jobsList.length === 0) return jobsList;
  const ids = jobsList.map((j) => j.id);
  const placeholders = ids.map(() => '?').join(',');
  const rows = db
    .prepare(`
      SELECT js.job_id, js.source_id, js.source_type, COALESCE(s.name, js.source_type) AS source_name, js.apply_url
      FROM job_sources js
      LEFT JOIN sources s ON s.id = js.source_id
      WHERE js.job_id IN (${placeholders})
    `)
    .all(...ids);

  const grouped = new Map();
  for (const r of rows) {
    if (!grouped.has(r.job_id)) grouped.set(r.job_id, []);
    grouped.get(r.job_id).push(r);
  }

  for (const job of jobsList) {
    const rawList = grouped.get(job.id) || [];
    const seenLabels = new Set();
    const primaryLabel = formatAlsoOnLabel(job.source_type, '');
    const extras = [];
    for (const r of rawList) {
      if (r.source_id === job.source_id && r.source_type === job.source_type) continue;
      const label = formatAlsoOnLabel(r.source_type, r.source_name);
      if (label === primaryLabel && r.source_id === job.source_id) continue;
      if (seenLabels.has(label)) continue;
      seenLabels.add(label);
      extras.push({ source_id: r.source_id, source_type: r.source_type, label, apply_url: r.apply_url });
    }
    job.also_on = extras;
  }
  return jobsList;
}

// Things you added yourself, and the startup lane where founders are flexible about location, are always kept
const ALWAYS_KEEP_RX = /(_ext|_email)$|^(manual|custom|yc|hackernews)$/;

/**
 * Whether a scraped posting is worth keeping. Nine in ten postings on big boards are experienced roles abroad
 * that an India-based fresher can't take; storing them made the database ~10x bigger and every query slower.
 * Kept: every tech role reachable from India, plus intern/new-grad tech roles abroad (the "Abroad" filter).
 */
export function isWorthStoring(job, breakdown) {
  if (ALWAYS_KEEP_RX.test(job.source_type || '')) return true;
  const early = job.seniority === 'intern' || job.seniority === 'junior';
  const tech = breakdown.roleCategory !== 'non_tech' && breakdown.roleCategory !== 'other';
  if (breakdown.locationTier === 'abroad' || breakdown.locationTier === 'remote_restricted') return early && tech;
  return tech || early || job.seniority === 'unknown';
}

export function upsertJobsBatch(db, normalizedJobs, sourceId, { fullSnapshot = false } = {}) {
  const now = new Date().toISOString();
  const profile = getProfile(db);
  let newCount = 0;
  let updatedCount = 0;
  const newIds = [];
  const seenJobIds = new Set();
  const srcMeta = sourceId ? db.prepare('SELECT tier, type FROM sources WHERE id = ?').get(sourceId) : null;
  const blockedCompanies = new Set(
    (Array.isArray(profile?.excluded_companies) ? profile.excluded_companies : []).map((c) => String(c).trim().toLowerCase()).filter(Boolean)
  );

  const findExistingByHash = db.prepare(
    'SELECT id, external_id, source_id, source_type, apply_url, last_seen_at, status, user_notes, applied_at, first_seen_at, title, location, work_mode, seniority, salary_min, salary_max, match_score, contacts, LENGTH(description_text) AS desc_len FROM jobs WHERE dedupe_hash = ? OR id = ?'
  );
  const findExistingByCanonical = db.prepare(
    "SELECT id, external_id, source_id, source_type, apply_url, last_seen_at, status, user_notes, applied_at, first_seen_at, title, location, work_mode, seniority, salary_min, salary_max, match_score, contacts, LENGTH(description_text) AS desc_len FROM jobs WHERE canonical_url = ? AND canonical_url != '' LIMIT 1"
  );
  const insertJob = db.prepare(`
    INSERT INTO jobs (
      id, dedupe_hash, canonical_url, external_id, source_id, source_type, title, company, company_logo,
      department, location, work_mode, seniority, employment_type, experience_min, experience_max,
      salary_min, salary_max, salary_currency, salary_period, salary_raw, is_salary_estimated,
      description_html, description_text, skills, green_flags, red_flags, visa_sponsorship,
      apply_url, company_url, posted_at, first_seen_at, last_seen_at, is_active,
      match_score, match_breakdown, status, user_notes, applied_at, contacts
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?, '', NULL, ?)
  `);
  const updateJob = db.prepare(`
    UPDATE jobs SET
      canonical_url = COALESCE(NULLIF(?, ''), canonical_url),
      external_id = ?, source_id = ?, source_type = ?, title = ?, company = ?, company_logo = ?,
      department = ?, location = ?, work_mode = ?, seniority = ?, employment_type = ?,
      experience_min = ?, experience_max = ?, salary_min = ?, salary_max = ?,
      salary_currency = ?, salary_period = ?, salary_raw = ?, is_salary_estimated = ?,
      description_html = ?, description_text = ?, skills = ?, green_flags = ?, red_flags = ?,
      visa_sponsorship = ?, apply_url = ?, company_url = ?, posted_at = COALESCE(?, posted_at),
      last_seen_at = ?, is_active = 1, match_score = ?, match_breakdown = ?, contacts = ?
    WHERE id = ?
  `);
  const touchExistingJob = db.prepare('UPDATE jobs SET last_seen_at = ?, is_active = 1 WHERE id = ?');
  const setDeadline = db.prepare('UPDATE jobs SET deadline_at = ? WHERE id = ?');
  const upsertJobSource = db.prepare(`
    INSERT INTO job_sources (job_id, source_id, source_type, apply_url, seen_at)
    VALUES (?, ?, ?, ?, ?)
    ON CONFLICT(job_id, source_id) DO UPDATE SET
      source_type = excluded.source_type,
      apply_url = excluded.apply_url,
      seen_at = excluded.seen_at
  `);
  const markRepost = db.prepare('UPDATE jobs SET repost_count = repost_count + 1, external_id = ? WHERE id = ?');
  const fts = ftsWriter(db);
  const batchIds = new Set(normalizedJobs.map((j) => String(j.external_id)));
  let skippedCount = 0;

  db.exec('BEGIN IMMEDIATE');
  try {
    for (const j of normalizedJobs) {
      const scored = scoreJobAgainstProfile(j, profile);
      const canonicalUrl = j.canonical_url || canonicalizeApplyUrl(j.apply_url || '');
      const existing =
        findExistingByHash.get(j.dedupe_hash, j.id) ||
        (canonicalUrl ? findExistingByCanonical.get(canonicalUrl) : null);
      if (!isWorthStoring(j, scored.breakdown) && (!existing || existing.status === 'new')) {
        skippedCount++;
        continue; // not marked as seen, so a stored copy that stopped qualifying ages out too
      }
      seenJobIds.add(existing ? existing.id : j.id);
      const skillsJson = JSON.stringify(j.skills || []);
      const contactsJson = JSON.stringify(Array.isArray(j.contacts) ? j.contacts : []);

      if (!existing) {
        const isBlocked = blockedCompanies.has(String(j.company || '').trim().toLowerCase());
        insertJob.run(
          j.id,
          j.dedupe_hash,
          canonicalUrl,
          j.external_id,
          j.source_id,
          j.source_type,
          j.title,
          j.company,
          j.company_logo || '',
          j.department || '',
          j.location || '',
          j.work_mode || 'unknown',
          j.seniority || 'unknown',
          j.employment_type || 'Full-Time',
          j.experience_min ?? null,
          j.experience_max ?? null,
          j.salary_min ?? null,
          j.salary_max ?? null,
          j.salary_currency || 'USD',
          j.salary_period || 'year',
          j.salary_raw || '',
          j.is_salary_estimated ? 1 : 0,
          j.description_html || '',
          j.description_text || '',
          skillsJson,
          JSON.stringify(j.green_flags || []),
          JSON.stringify(j.red_flags || []),
          j.visa_sponsorship ? 1 : 0,
          j.apply_url,
          j.company_url || '',
          j.posted_at || null,
          now,
          now,
          scored.score,
          JSON.stringify(scored.breakdown),
          isBlocked ? 'dismissed' : 'new',
          contactsJson
        );
        upsertJobSource.run(j.id, j.source_id, j.source_type, j.apply_url || '', now);
        fts.add(j.id);
        if (!isBlocked) newIds.push(j.id);
        newCount++;
      } else {
        if (existing.source_id && existing.source_id !== j.source_id) {
          upsertJobSource.run(
            existing.id,
            existing.source_id,
            existing.source_type || '',
            existing.apply_url || '',
            existing.last_seen_at || now
          );
        }
        upsertJobSource.run(existing.id, j.source_id, j.source_type, j.apply_url || '', now);

        // Same company, title and city under a new posting id, while the old id is gone from the board
        if (
          TIER1_SOURCE_TYPES.has(j.source_type) &&
          existing.source_id === j.source_id &&
          existing.external_id &&
          String(existing.external_id) !== String(j.external_id) &&
          !batchIds.has(String(existing.external_id)) &&
          Date.now() - Date.parse(existing.first_seen_at) > 7 * 864e5
        ) {
          markRepost.run(String(j.external_id), existing.id);
        }

        const existingTier = resolveSourceTier(db, existing.source_id, existing.source_type);
        const incomingTier = resolveSourceTier(db, j.source_id || sourceId, j.source_type);
        if (incomingTier <= existingTier) {
          const isUnchanged =
            existing.source_id === j.source_id &&
            existing.title === j.title &&
            (existing.location || '') === (j.location || '') &&
            (existing.work_mode || 'unknown') === (j.work_mode || 'unknown') &&
            (existing.seniority || 'unknown') === (j.seniority || 'unknown') &&
            (existing.salary_min ?? null) === (j.salary_min ?? null) &&
            (existing.salary_max ?? null) === (j.salary_max ?? null) &&
            (existing.apply_url || '') === (j.apply_url || '') &&
            Number(existing.match_score ?? 0) === scored.score &&
            (existing.contacts || '[]') === contactsJson &&
            Number(existing.desc_len ?? 0) === (j.description_text || '').length;
          // A run that didn't open the job page must not wipe the description an earlier run stored
          const wouldLoseText = !j.description_text && Number(existing.desc_len ?? 0) > 0 && existing.title === j.title;
          if (isUnchanged || wouldLoseText) {
            touchExistingJob.run(now, existing.id);
          } else {
            const oldIndexed = fts.read(existing.id);
            updateJob.run(
              canonicalUrl,
              j.external_id,
              j.source_id,
              j.source_type,
              j.title,
              j.company,
              j.company_logo || '',
              j.department || '',
              j.location || '',
              j.work_mode || 'unknown',
              j.seniority || 'unknown',
              j.employment_type || 'Full-Time',
              j.experience_min ?? null,
              j.experience_max ?? null,
              j.salary_min ?? null,
              j.salary_max ?? null,
              j.salary_currency || 'USD',
              j.salary_period || 'year',
              j.salary_raw || '',
              j.is_salary_estimated ? 1 : 0,
              j.description_html || '',
              j.description_text || '',
              skillsJson,
              JSON.stringify(j.green_flags || []),
              JSON.stringify(j.red_flags || []),
              j.visa_sponsorship ? 1 : 0,
              j.apply_url,
              j.company_url || '',
              j.posted_at || null,
              now,
              scored.score,
              JSON.stringify(scored.breakdown),
              contactsJson,
              existing.id
            );
            fts.replace(oldIndexed);
          }
        } else {
          touchExistingJob.run(now, existing.id);
        }
        updatedCount++;
      }
      if (j.deadline_at) setDeadline.run(j.deadline_at, existing ? existing.id : j.id);
    }

    if (sourceId) {
      // Per source, so one source's scrape never expires another's listings. Runs on an empty result too:
      // a board that now lists nothing still means its old postings went unseen. Sources that stop being
      // scraped entirely are covered by the daily sweep in maybePruneDatabase.
      expireStaleJobs(db, 14, sourceId);
      if ((fullSnapshot && normalizedJobs.length > 0) || (srcMeta?.tier === 1 && FULL_SNAPSHOT_ATS.has(srcMeta.type) && normalizedJobs.length >= 3)) {
        const activeRows = db
          .prepare("SELECT id FROM jobs WHERE source_id = ? AND is_active = 1 AND status = 'new'")
          .all(sourceId);
        const deactivateStmt = db.prepare('UPDATE jobs SET is_active = 0 WHERE id = ?');
        for (const r of activeRows) {
          if (!seenJobIds.has(r.id)) {
            deactivateStmt.run(r.id);
          }
        }
      }
      const cnt = db.prepare('SELECT COUNT(*) AS c FROM jobs WHERE source_id = ? AND is_active = 1').get(sourceId);
      const worth = db
        .prepare(`
          SELECT COUNT(*) AS reachable, SUM(CASE WHEN j.seniority IN ('intern', 'junior') THEN 1 ELSE 0 END) AS early
          FROM jobs j
          WHERE j.is_active = 1 AND (j.source_id = ? OR j.id IN (SELECT job_id FROM job_sources WHERE source_id = ?))
            AND j.location_tier IN ('bangalore', 'india', 'remote')
            AND ${aliasJobsSql(ROLE_CATEGORY_SQL)} NOT IN ('non_tech', 'other')
        `)
        .get(sourceId, sourceId);
      db.prepare('UPDATE sources SET total_active_jobs = ?, yield_early = ?, yield_reachable = ? WHERE id = ?').run(
        cnt?.c ?? 0,
        Number(worth?.early ?? 0),
        Number(worth?.reachable ?? 0),
        sourceId
      );
    }

    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }

  return { newCount, updatedCount, newIds, skippedCount };
}

/**
 * Of the given (newly inserted) job ids, the ones worth a desktop alert: active, untriaged, intern/fresher,
 * tech, reachable from India, and scoring at least `minScore`. Best first.
 */
export function getAlertableJobs(db, ids = [], minScore = 80) {
  if (!ids.length) return [];
  const out = [];
  const exInternshala = INTERNSHALA_SOURCE_TYPES.map(() => '?').join(',');
  for (let i = 0; i < ids.length; i += 500) {
    const chunk = ids.slice(i, i + 500);
    out.push(
      ...db
        .prepare(`
          SELECT id, title, company, location, match_score, apply_url FROM jobs
          WHERE id IN (${chunk.map(() => '?').join(',')})
            AND is_active = 1 AND status = 'new' AND seniority IN ('intern', 'junior')
            AND source_type NOT IN (${exInternshala})
            AND ${ROLE_CATEGORY_SQL} NOT IN ('non_tech', 'other') AND ${ELIGIBLE_COND_SQL} AND match_score >= ?
        `)
        .all(...chunk, ...INTERNSHALA_SOURCE_TYPES, minScore)
    );
  }
  return out.sort((a, b) => b.match_score - a.match_score);
}

function buildFtsQuery(rawQuery) {
  const tokens = String(rawQuery)
    .trim()
    .replace(/['"*()^{}[\]:]/g, ' ')
    .split(/\s+/)
    .filter((t) => t.length >= 2);
  if (tokens.length === 0) return null;
  return tokens.map((t) => `"${t}"*`).join(' AND ');
}

export function queryJobs(db, params = {}) {
  const {
    q = '',
    minScore = 0,
    workMode = '',
    seniority = '',
    lane = '',
    roleCategory = 'tech',
    specialization = '',
    batch = '',
    locationPriority = 'eligible',
    city = '',
    sourceType = '',
    excludeSourceType = '',
    sourceId = '',
    company = '',
    skills = '',
    minSalary = 0,
    status = '',
    maxAgeDays = 0,
    firstSeenHours = 0,
    firstSeenAfter = '',
    hideRisky = false,
    visaOnly = false,
    hasSalaryOnly = false,
    directOnly = false,
    hasContacts = false,
    hideDismissed = true,
    sortBy = 'match',
    limit = 40,
    offset = 0,
    includeStats = true,
  } = params;

  const where = ['j.is_active = 1'];
  const args = [];
  let joinFts = '';

  const ftsQuery = buildFtsQuery(q);
  if (ftsQuery) {
    joinFts = 'JOIN jobs_fts fts ON j.fts_rowid = fts.rowid';
    where.push('jobs_fts MATCH ?');
    args.push(ftsQuery);
  } else if (q && q.trim()) {
    where.push('(j.title LIKE ? OR j.company LIKE ? OR j.location LIKE ?)');
    const like = `%${q.trim()}%`;
    args.push(like, like, like);
  }

  if (Number(minScore) > 0) {
    where.push('j.match_score >= ?');
    args.push(Number(minScore));
  }

  if (workMode && workMode !== 'all') {
    const modes = String(workMode)
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    if (modes.length > 0) {
      where.push(`j.work_mode IN (${modes.map(() => '?').join(',')})`);
      args.push(...modes);
    }
  }

  const isStartupLane = lane === 'startups';
  const isInternshalaLane = lane === 'internshala';
  if (isStartupLane) {
    where.push(`j.source_type IN (${STARTUP_SOURCE_TYPES.map(() => '?').join(',')})`);
    args.push(...STARTUP_SOURCE_TYPES);
    // Founders rarely care about an unstated "mid" label, but 3+ years stated is a real bar
    where.push('(j.experience_min IS NULL OR j.experience_min < 3)');
  } else if (isInternshalaLane) {
    where.push(`j.source_type IN (${INTERNSHALA_SOURCE_TYPES.map(() => '?').join(',')})`);
    args.push(...INTERNSHALA_SOURCE_TYPES);
  }

  // 'unknown' = the posting never says what level it wants (the "maybe" bucket)
  const effectiveSeniority = seniority === '' ? (isStartupLane ? 'intern,junior,unknown' : 'intern,junior') : seniority;
  if (effectiveSeniority && effectiveSeniority !== 'all') {
    const levels = String(effectiveSeniority)
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    if (levels.length > 0) {
      where.push(`j.seniority IN (${levels.map(() => '?').join(',')})`);
      args.push(...levels);
    }
  }

  const roleExpr = aliasJobsSql(ROLE_CATEGORY_SQL);
  const specExpr = aliasJobsSql(SPECIALIZATION_SQL);
  const effectiveRoleCategory = roleCategory || 'tech';
  if (effectiveRoleCategory === 'tech') {
    // 'other' = couldn't tell it's a tech role (ops, admin, vague titles with no stack); "All Functions" still shows them
    where.push(`${roleExpr} NOT IN ('non_tech', 'other')`);
  } else if (effectiveRoleCategory !== 'all') {
    const cats = String(effectiveRoleCategory)
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    if (cats.length > 0) {
      where.push(`${roleExpr} IN (${cats.map(() => '?').join(',')})`);
      args.push(...cats);
    }
  }

  if (specialization && specialization !== 'all') {
    const specs = String(specialization)
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    if (specs.length > 0) {
      where.push(`${specExpr} IN (${specs.map(() => '?').join(',')})`);
      args.push(...specs);
    }
  }

  if (batch === 'eligible_only') {
    where.push("j.match_breakdown NOT LIKE '%\"fit\":\"%_mismatch\"%'");
  } else if (batch && /^202\d$/.test(String(batch).trim())) {
    const cleanBatch = String(batch).trim();
    where.push('(j.match_breakdown LIKE ? OR j.description_text LIKE ?)');
    args.push(`%"${cleanBatch}"%`, `%${cleanBatch}%`);
  }

  const blrCond = aliasJobsSql(BLR_COND_SQL);
  const remoteCond = aliasJobsSql(REMOTE_COND_SQL);
  const indiaCond = aliasJobsSql(INDIA_COND_SQL);

  const eligibleCond = aliasJobsSql(ELIGIBLE_COND_SQL);
  if (locationPriority === 'bangalore') {
    where.push(blrCond);
  } else if (locationPriority === 'remote') {
    where.push(remoteCond);
  } else if (locationPriority === 'india') {
    where.push(`(${blrCond} OR ${indiaCond} OR (${remoteCond} AND j.location LIKE '%India%'))`);
  } else if (locationPriority === 'global') {
    where.push(`NOT ${eligibleCond}`);
  } else if (locationPriority !== 'all' && !(isStartupLane && (locationPriority === '' || locationPriority === 'eligible'))) {
    // Default: only roles an India-based candidate can actually apply to
    where.push(eligibleCond);
  }

  if (city && city !== 'all') {
    const cityKey = String(city).trim().toLowerCase();
    const patterns = INDIAN_CITY_PATTERNS[cityKey] || [`%${cityKey}%`];
    where.push(`(${patterns.map(() => 'LOWER(j.location) LIKE ?').join(' OR ')})`);
    args.push(...patterns);
  }

  if (directOnly) {
    const tier1 = Array.from(TIER1_SOURCE_TYPES);
    where.push(`j.source_type IN (${tier1.map(() => '?').join(',')})`);
    args.push(...tier1);
  }

  if (hasContacts) {
    where.push("(j.contacts IS NOT NULL AND j.contacts != '' AND j.contacts != '[]')");
  }

  if (sourceType && sourceType !== 'all') {
    const types = String(sourceType)
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    if (types.length > 0) {
      const ph = types.map(() => '?').join(',');
      where.push(`(j.source_type IN (${ph}) OR EXISTS (SELECT 1 FROM job_sources js WHERE js.job_id = j.id AND js.source_type IN (${ph})))`);
      args.push(...types, ...types);
    }
  }

  const exTypes = excludeSourceType
    ? String(excludeSourceType)
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean)
    : [];
  if (exTypes.length > 0) {
    where.push(`j.source_type NOT IN (${exTypes.map(() => '?').join(',')})`);
    args.push(...exTypes);
  }

  if (sourceId) {
    where.push('j.source_id = ?');
    args.push(sourceId);
  }

  if (company) {
    where.push('j.company LIKE ?');
    args.push(`%${company.trim()}%`);
  }

  if (skills) {
    const skillList = String(skills)
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    for (const sk of skillList) {
      where.push('j.skills LIKE ?');
      args.push(`%"${sk}"%`);
    }
  }

  if (Number(minSalary) > 0) {
    where.push('COALESCE(j.salary_max, j.salary_min, 0) >= ?');
    args.push(Number(minSalary));
  }

  if (status && status !== 'all') {
    const statuses = String(status)
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    if (statuses.length > 0) {
      where.push(`j.status IN (${statuses.map(() => '?').join(',')})`);
      args.push(...statuses);
    }
  } else if (hideDismissed) {
    where.push("j.status != 'dismissed'");
  }

  if (Number(maxAgeDays) > 0) {
    const cutoff = new Date(Date.now() - Number(maxAgeDays) * 24 * 60 * 60 * 1000).toISOString();
    where.push('COALESCE(j.posted_at, j.first_seen_at) >= ?');
    args.push(cutoff);
  }

  if (Number(firstSeenHours) > 0) {
    const cutoff = new Date(Date.now() - Number(firstSeenHours) * 3600 * 1000).toISOString();
    where.push('j.first_seen_at >= ?');
    args.push(cutoff);
  }

  if (firstSeenAfter && Number.isFinite(Date.parse(firstSeenAfter))) {
    where.push('j.first_seen_at > ?');
    args.push(new Date(firstSeenAfter).toISOString());
  }

  if (hideRisky) {
    where.push("j.red_flags NOT LIKE '%Asks for money%' AND j.red_flags NOT LIKE '%WhatsApp%' AND j.red_flags NOT LIKE '%Unpaid%'");
  }

  if (visaOnly) {
    where.push('j.visa_sponsorship = 1');
  }

  if (hasSalaryOnly) {
    where.push('j.is_salary_estimated = 0 AND (j.salary_min IS NOT NULL OR j.salary_max IS NOT NULL)');
  }

  // Applications closed: hide at once rather than at the next scrape. Anything saved or applied to stays visible.
  where.push(OPEN_DEADLINE_SQL.replace(/\b(status|deadline_at)\b/g, 'j.$1'));

  const whereSql = where.length ? `WHERE ${where.join(' AND ')}` : '';

  // One blended rank: how well it fits, nudged by city, how fresh it is and warning signs. Sorting by city first
  // used to put a 40% Bengaluru match above a 95% one in Hyderabad.
  const ageDaysSql = "(julianday('now') - julianday(COALESCE(j.posted_at, j.first_seen_at)))";
  const rankSql = `(j.match_score
    + CASE j.location_tier WHEN 'bangalore' THEN 6 WHEN 'remote' THEN 3 WHEN 'india' THEN 0 WHEN 'unknown' THEN -6 ELSE -40 END
    + CASE WHEN ${ageDaysSql} <= 3 THEN 6 WHEN ${ageDaysSql} <= 7 THEN 3 WHEN ${ageDaysSql} > 60 THEN -25 WHEN ${ageDaysSql} > 30 THEN -15 WHEN ${ageDaysSql} > 20 THEN -8 ELSE 0 END
    - CASE WHEN j.repost_count > 0 THEN 4 ELSE 0 END
    - CASE WHEN j.red_flags = '[]' THEN 0 WHEN j.red_flags LIKE '%Asks for money%' THEN 40 WHEN j.red_flags LIKE '%WhatsApp%' THEN 15 WHEN j.red_flags LIKE '%Unpaid%' THEN 15 WHEN j.red_flags LIKE '%bond%' THEN 8 ELSE 0 END)`;

  const orderMap = {
    deadline: 'j.deadline_at IS NULL, j.deadline_at ASC, j.match_score DESC',
    match: `${rankSql} DESC, COALESCE(j.posted_at, j.first_seen_at) DESC`,
    score: 'j.match_score DESC, COALESCE(j.posted_at, j.first_seen_at) DESC',
    newest: 'COALESCE(j.posted_at, j.first_seen_at) DESC, j.match_score DESC',
    first_seen: 'j.first_seen_at DESC, j.match_score DESC',
    salary: 'COALESCE(j.salary_max, j.salary_min, 0) DESC, j.match_score DESC',
    company: 'j.company ASC, j.match_score DESC',
  };
  const orderSql = orderMap[sortBy] || orderMap.match;

  const countSql = `SELECT COUNT(*) AS total FROM jobs j ${joinFts} ${whereSql}`;
  const totalRow = db.prepare(countSql).get(...args);

  const safeLimit = Math.min(200, Math.max(1, Number(limit) || 40));
  const safeOffset = Math.max(0, Number(offset) || 0);

  const idSql = `
    SELECT j.id
    FROM jobs j
    ${joinFts}
    ${whereSql}
    ORDER BY ${orderSql}
    LIMIT ? OFFSET ?
  `;
  const pageIds = db.prepare(idSql).all(...args, safeLimit, safeOffset).map((r) => r.id);

  let rows = [];
  if (pageIds.length > 0) {
    const ph = pageIds.map(() => '?').join(',');
    const hydrateSql = `
      SELECT j.id, j.dedupe_hash, j.external_id, j.source_id, j.source_type, j.title, j.company,
             j.company_logo, j.department, j.location, j.work_mode, j.seniority, j.employment_type,
             j.experience_min, j.experience_max, j.salary_min, j.salary_max, j.salary_currency,
             j.salary_period, j.salary_raw, j.is_salary_estimated, substr(j.description_text, 1, 240) AS description_text, j.skills,
             j.green_flags, j.red_flags, j.visa_sponsorship, j.apply_url, j.canonical_url, j.company_url,
             j.posted_at, j.first_seen_at, j.last_seen_at, j.is_active, j.match_score,
             j.match_breakdown, j.status, j.user_notes, j.applied_at, j.contacts, j.deadline_at,
             j.next_action_at, j.next_action_note, j.interview_at, j.resume_label, j.repost_count
      FROM jobs j
      WHERE j.id IN (${ph})
    `;
    const fetchedRows = db.prepare(hydrateSql).all(...pageIds);
    const byId = new Map(fetchedRows.map((r) => [r.id, r]));
    rows = pageIds.map((id) => byId.get(id)).filter(Boolean);
  }

  const jobs = attachAlsoOn(db, rows.map((r) => hydrateJobRow(r, false)));
  const total = Number(totalRow?.total ?? 0);
  if (!includeStats) {
    return { jobs, total };
  }

  // Dashboard global stats (scoped to Intern & Fresher eligible tech roles; excludes Internshala when Feed hides it)
  const dayAgo = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();
  const excludesInternshala = exTypes.includes('internshala');
  const feedSourceGuard = excludesInternshala
    ? `AND source_type NOT IN (${INTERNSHALA_SOURCE_TYPES.map((t) => `'${t}'`).join(',')})`
    : '';
  const tier1SqlList = Array.from(TIER1_SOURCE_TYPES).map((t) => `'${t}'`).join(',');
  const internshalaSqlList = INTERNSHALA_SOURCE_TYPES.map((t) => `'${t}'`).join(',');
  const startupSqlList = STARTUP_SOURCE_TYPES.map((t) => `'${t}'`).join(',');
  const techGuard = `${effectiveRoleCategory === 'all' ? '' : `AND ${ROLE_CATEGORY_SQL} NOT IN ('non_tech', 'other')`} AND ${ELIGIBLE_COND_SQL}`;
  const mainGuard = `${techGuard} ${feedSourceGuard}`;
  const stats = db
    .prepare(`
      SELECT
        COUNT(*) AS totalAllActive,
        SUM(CASE WHEN seniority IN ('intern', 'junior') ${mainGuard} AND status != 'dismissed' THEN 1 ELSE 0 END) AS totalActive,
        SUM(CASE WHEN seniority = 'intern' ${mainGuard} AND status != 'dismissed' THEN 1 ELSE 0 END) AS internCount,
        SUM(CASE WHEN seniority = 'junior' ${mainGuard} AND status != 'dismissed' THEN 1 ELSE 0 END) AS fresherCount,
        SUM(CASE WHEN seniority IN ('intern', 'junior') ${mainGuard} AND ${BLR_COND_SQL} AND status != 'dismissed' THEN 1 ELSE 0 END) AS bangaloreCount,
        SUM(CASE WHEN seniority IN ('intern', 'junior') ${mainGuard} AND ${REMOTE_COND_SQL} AND status != 'dismissed' THEN 1 ELSE 0 END) AS remoteCount,
        SUM(CASE WHEN seniority IN ('intern', 'junior') ${mainGuard} AND match_score >= 80 AND status != 'dismissed' THEN 1 ELSE 0 END) AS highMatchCount,
        SUM(CASE WHEN seniority IN ('intern', 'junior') ${mainGuard} AND first_seen_at >= ? AND status != 'dismissed' THEN 1 ELSE 0 END) AS new24h,
        SUM(CASE WHEN seniority IN ('intern', 'junior') ${techGuard} AND source_type IN (${tier1SqlList}) AND status != 'dismissed' THEN 1 ELSE 0 END) AS directAtsCount,
        SUM(CASE WHEN seniority IN ('intern', 'junior') ${mainGuard} AND status = 'new' AND deadline_at >= ? AND deadline_at < ? THEN 1 ELSE 0 END) AS closingSoonCount,
        SUM(CASE WHEN seniority IN ('intern', 'junior') ${techGuard} AND source_type IN (${internshalaSqlList}) AND status IN ('new', 'saved') THEN 1 ELSE 0 END) AS internshalaCount,
        SUM(CASE WHEN seniority IN ('intern', 'junior') ${techGuard} AND source_type NOT IN (${internshalaSqlList}) AND status IN ('new', 'saved') THEN 1 ELSE 0 END) AS feedCount,
        SUM(CASE WHEN source_type IN (${startupSqlList}) AND seniority IN ('intern', 'junior', 'unknown') AND (experience_min IS NULL OR experience_min < 3) AND ${ROLE_CATEGORY_SQL} NOT IN ('non_tech', 'other') AND status = 'new' THEN 1 ELSE 0 END) AS startupsCount,
        SUM(CASE WHEN status IN ('saved', 'applied', 'screen', 'interview', 'offer') THEN 1 ELSE 0 END) AS trackedCount
      FROM jobs
      WHERE is_active = 1 AND ${OPEN_DEADLINE_SQL}
    `)
    .get(dayAgo, new Date().toISOString(), new Date(Date.now() + 3 * 864e5).toISOString());

  const sourceStats = db
    .prepare('SELECT COUNT(*) AS totalSources, SUM(CASE WHEN enabled = 1 THEN 1 ELSE 0 END) AS enabledSources FROM sources')
    .get();

  const facetSeniorityClause = effectiveSeniority === 'all' ? '' : "AND seniority IN ('intern', 'junior')";
  const sourceTypes = db
    .prepare(`
      SELECT source_type AS type, COUNT(*) AS count
      FROM jobs WHERE is_active = 1 AND ${OPEN_DEADLINE_SQL} AND status != 'dismissed' ${facetSeniorityClause} ${techGuard}
      GROUP BY source_type ORDER BY count DESC
    `)
    .all();

  const specializations = db
    .prepare(`
      SELECT ${SPECIALIZATION_SQL} AS spec, COUNT(*) AS count
      FROM jobs WHERE is_active = 1 AND ${OPEN_DEADLINE_SQL} AND status != 'dismissed' ${facetSeniorityClause} ${mainGuard}
      GROUP BY spec ORDER BY count DESC
    `)
    .all()
    .filter((r) => r.spec && r.spec !== 'other');

  return {
    jobs,
    total,
    stats: {
      totalAllActive: Number(stats?.totalAllActive ?? 0),
      totalActive: Number(stats?.totalActive ?? 0),
      internCount: Number(stats?.internCount ?? 0),
      fresherCount: Number(stats?.fresherCount ?? 0),
      bangaloreCount: Number(stats?.bangaloreCount ?? 0),
      remoteCount: Number(stats?.remoteCount ?? 0),
      highMatchCount: Number(stats?.highMatchCount ?? 0),
      new24h: Number(stats?.new24h ?? 0),
      directAtsCount: Number(stats?.directAtsCount ?? 0),
      closingSoonCount: Number(stats?.closingSoonCount ?? 0),
      internshalaCount: Number(stats?.internshalaCount ?? 0),
      feedCount: Number(stats?.feedCount ?? 0),
      startupsCount: Number(stats?.startupsCount ?? 0),
      trackedCount: Number(stats?.trackedCount ?? 0),
      totalSources: Number(sourceStats?.totalSources ?? 0),
      enabledSources: Number(sourceStats?.enabledSources ?? 0),
    },
    facets: {
      sourceTypes,
      specializations,
    },
  };
}

export function blockCompanyInProfile(db, companyName) {
  const clean = String(companyName || '').trim();
  if (!clean) return null;
  const profile = getProfile(db);
  const existing = Array.isArray(profile?.excluded_companies) ? profile.excluded_companies : [];
  if (!existing.some((c) => String(c).toLowerCase() === clean.toLowerCase())) {
    updateProfile(db, { excluded_companies: [...existing, clean] });
  }
  const res = db
    .prepare("UPDATE jobs SET status = 'dismissed' WHERE is_active = 1 AND status = 'new' AND LOWER(TRIM(company)) = LOWER(?)")
    .run(clean);
  return { company: clean, dismissedCount: Number(res?.changes ?? 0), profile: getProfile(db) };
}

export function getJobById(db, id) {
  const row = db.prepare('SELECT * FROM jobs WHERE id = ?').get(id);
  const job = hydrateJobRow(row, true);
  if (job) attachAlsoOn(db, [job]);
  return job;
}

/** Most common skills across the roles that actually show up in the default feed (excluding Internshala noise). */
export function getTopSkills(db, limit = 25, { excludeInternshala = true } = {}) {
  const exClause = excludeInternshala
    ? `AND source_type NOT IN (${INTERNSHALA_SOURCE_TYPES.map((t) => `'${t}'`).join(',')})`
    : '';
  const rows = db
    .prepare(
      `SELECT skill.value AS skill, COUNT(*) AS count
       FROM jobs, json_each(jobs.skills) AS skill
       WHERE is_active = 1 AND status != 'dismissed' AND seniority IN ('intern', 'junior') AND ${ELIGIBLE_COND_SQL} ${exClause}
       GROUP BY skill.value ORDER BY count DESC LIMIT ?`
    )
    .all(limit);
  return rows.map((r) => ({ skill: r.skill, count: Number(r.count) }));
}
