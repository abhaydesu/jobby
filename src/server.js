import http from 'node:http';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  initDb,
  getProfile,
  updateProfile,
  queryJobs,
  getJobById,
  getSourcesHealth,
  getTopSkills,
  getSourceCandidates,
  updateSourceCandidateStatus,
  buildConfigForAts,
  getSetting,
  setSetting,
  CLASSIFIER_VERSION,
  upsertJobsBatch,
  syncFresherProfileAndReclassify,
  deleteJobsFtsWhere,
  maybePruneDatabase,
  compactDatabaseOnce,
  dropUnreachableOnce,
  blockCompanyInProfile,
} from './db.js';
import { parseResumeText, generateOutreachKit } from './matcher.js';
import { seedDefaultSources, hydrateSourceRow } from './scrapers/index.js';
import { normalizeJobPayload } from './scrapers/normalize.js';
import { discoverCareerPage } from './scrapers/fingerprinter.js';
import { resolveOffsiteAtsUrls, scanJobsForAtsCandidates } from './scrapers/autodiscover.js';
import { parseJobAlertEmail } from './importer.js';
import {
  updateJob,
  getJobEvents,
  addManualJob,
  getToday,
  getInsights,
  listSavedSearches,
  createSavedSearch,
  touchSavedSearch,
  deleteSavedSearch,
  buildCalendar,
  setWeeklyGoal,
} from './tracker.js';
import { getPrograms, hideProgram } from './scrapers/offcampus.js';
import { ScrapeScheduler, effectiveIntervalMins } from './scheduler.js';
import { getEmailSyncStatus, saveEmailSyncConfig, clearEmailSyncConfig } from './mail-sync.js';
import { listManualChecks, markManualCheck, sourceCareersUrl } from './manual-checks.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.resolve(__dirname, '..');
const PUBLIC_DIR = path.join(ROOT_DIR, 'public');

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.md': 'text/markdown; charset=utf-8',
};

function sendJson(res, status, data, extraHeaders = {}) {
  const payload = JSON.stringify(data);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    ...extraHeaders,
  });
  res.end(payload);
}

function isLocalhostReq(req) {
  const remote = req.socket?.remoteAddress || '';
  const isLoopback = remote === '127.0.0.1' || remote === '::1' || remote === '::ffff:127.0.0.1';
  if (!isLoopback) return false;
  const origin = String(req.headers.origin || '');
  if (!origin) return true;
  if (origin.startsWith('chrome-extension://')) return true;
  return /^https?:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/i.test(origin);
}

function isTrustedCaller(req) {
  const host = String(req.headers.host || '').replace(/:\d+$/, '').toLowerCase();
  if (!['localhost', '127.0.0.1', '[::1]'].includes(host)) return false;
  return isLocalhostReq(req);
}

function getIngestCorsHeaders(req) {
  const origin = String(req.headers.origin || '');
  if (!origin) return {};
  return {
    'Access-Control-Allow-Origin': origin,
    'Access-Control-Allow-Headers': 'Content-Type, X-Jobby-Token',
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
  };
}

function verifySecretToken(provided, expected) {
  if (!provided || !expected) return false;
  const a = Buffer.from(String(provided));
  const b = Buffer.from(String(expected));
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

async function readRawBody(req, maxBytes = 5 * 1024 * 1024) {
  const chunks = [];
  let totalBytes = 0;
  for await (const chunk of req) {
    totalBytes += chunk.length;
    if (totalBytes > maxBytes) {
      throw new Error('Request payload too large');
    }
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString('utf8');
}

async function readJsonBody(req) {
  const raw = (await readRawBody(req, 2 * 1024 * 1024)).trim();
  if (!raw) return {};
  return JSON.parse(raw);
}

export function createApp({ dbPath } = {}) {
  const db = initDb(dbPath);
  seedDefaultSources(db);
  dropUnreachableOnce(db);
  if (getSetting(db, 'classifier_version') !== CLASSIFIER_VERSION) {
    syncFresherProfileAndReclassify(db);
    setSetting(db, 'classifier_version', CLASSIFIER_VERSION);
  }
  if (!dbPath || dbPath !== ':memory:') {
    maybePruneDatabase(db);
    compactDatabaseOnce(db);
  }
  const scheduler = new ScrapeScheduler(db);
  const sseClients = new Set();

  function broadcastSse(evt) {
    const line = `data: ${JSON.stringify(evt)}\n\n`;
    for (const client of sseClients) {
      try {
        client.write(line);
      } catch {
        sseClients.delete(client);
      }
    }
  }

  scheduler.on('event', broadcastSse);

  const server = http.createServer(async (req, res) => {
    const reqUrl = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);
    const pathname = reqUrl.pathname;
    const method = req.method || 'GET';

    // Your resume, contact details and notes live behind this port. Only this machine may talk to it: a page on
    // another site can't post to it (Origin), nor reach it by pointing its own domain at 127.0.0.1 (Host).
    if (pathname.startsWith('/api/') && !isTrustedCaller(req)) {
      return sendJson(res, 403, { error: 'Forbidden' });
    }

    try {
      // SSE Live Events Stream
      if (method === 'GET' && pathname === '/api/events') {
        res.writeHead(200, {
          'Content-Type': 'text/event-stream; charset=utf-8',
          'Cache-Control': 'no-cache, no-transform',
          Connection: 'keep-alive',
        });
        res.write(`data: ${JSON.stringify({ type: 'connected', data: scheduler.getStatus() })}\n\n`);
        sseClients.add(res);
        req.on('close', () => sseClients.delete(res));
        return;
      }

      // Jobs Query & Faceted Search
      if (method === 'GET' && pathname === '/api/jobs') {
        const sp = reqUrl.searchParams;
        const result = queryJobs(db, {
          q: sp.get('q') || '',
          minScore: Number(sp.get('minScore') || 0),
          workMode: sp.get('workMode') || '',
          seniority: sp.get('seniority') ?? '',
          lane: sp.get('lane') || '',
          roleCategory: sp.get('roleCategory') ?? 'tech',
          specialization: sp.get('specialization') || '',
          batch: sp.get('batch') || '',
          locationPriority: sp.get('locationPriority') || '',
          city: sp.get('city') || '',
          sourceType: sp.get('sourceType') || '',
          excludeSourceType: sp.get('excludeSourceType') || '',
          sourceId: sp.get('sourceId') || '',
          company: sp.get('company') || '',
          skills: sp.get('skills') || '',
          minSalary: Number(sp.get('minSalary') || 0),
          status: sp.get('status') || '',
          maxAgeDays: Number(sp.get('maxAgeDays') || 0),
          firstSeenHours: Number(sp.get('firstSeenHours') || 0),
          firstSeenAfter: sp.get('firstSeenAfter') || '',
          hideRisky: sp.get('hideRisky') === 'true' || sp.get('hideRisky') === '1',
          visaOnly: sp.get('visaOnly') === 'true' || sp.get('visaOnly') === '1',
          hasSalaryOnly: sp.get('hasSalaryOnly') === 'true' || sp.get('hasSalaryOnly') === '1',
          directOnly: sp.get('directOnly') === 'true' || sp.get('directOnly') === '1',
          hasContacts: sp.get('hasContacts') === 'true' || sp.get('hasContacts') === '1',
          hideDismissed: sp.get('hideDismissed') !== 'false',
          sortBy: sp.get('sortBy') || 'match',
          limit: Number(sp.get('limit') || 40),
          offset: Number(sp.get('offset') || 0),
          includeStats: sp.get('includeStats') !== '0' && sp.get('includeStats') !== 'false',
        });
        return sendJson(res, 200, result);
      }

      if (method === 'POST' && pathname === '/api/jobs') {
        return sendJson(res, 201, { job: addManualJob(db, await readJsonBody(req)) });
      }

      if (method === 'GET' && pathname === '/api/today') return sendJson(res, 200, getToday(db));
      if (method === 'GET' && pathname === '/api/insights') return sendJson(res, 200, getInsights(db));
      if (method === 'PUT' && pathname === '/api/goal') {
        const body = await readJsonBody(req);
        return sendJson(res, 200, { goal: setWeeklyGoal(db, body.goal) });
      }

      if (method === 'GET' && pathname === '/api/programs') return sendJson(res, 200, await getPrograms(db));
      const programMatch = /^\/api\/programs\/([^/]+)$/.exec(pathname);
      if (programMatch && method === 'DELETE') return sendJson(res, 200, { hidden: hideProgram(db, decodeURIComponent(programMatch[1])) });

      if (pathname === '/api/searches') {
        if (method === 'GET') return sendJson(res, 200, { searches: listSavedSearches(db) });
        if (method === 'POST') return sendJson(res, 201, { search: createSavedSearch(db, await readJsonBody(req)) });
      }
      const searchMatch = /^\/api\/searches\/([^/]+)(\/viewed)?$/.exec(pathname);
      if (searchMatch) {
        const id = decodeURIComponent(searchMatch[1]);
        const ok = method === 'DELETE' ? deleteSavedSearch(db, id) : method === 'POST' && searchMatch[2] ? touchSavedSearch(db, id) : null;
        if (ok !== null) return sendJson(res, ok ? 200 : 404, ok ? { ok } : { error: 'Saved search not found' });
      }

      if (method === 'GET' && pathname === '/api/calendar.ics') {
        res.writeHead(200, { 'Content-Type': 'text/calendar; charset=utf-8', 'Content-Disposition': 'attachment; filename="jobby.ics"', 'Cache-Control': 'no-store' });
        return res.end(buildCalendar(db));
      }

      // CSV Export (Pipeline / Startups / Feed)
      if (method === 'GET' && pathname === '/api/export/csv') {
        const sp = reqUrl.searchParams;
        const scope = sp.get('scope') || 'pipeline';
        let queryParams = { limit: 200, offset: 0, includeStats: false };
        if (scope === 'pipeline') {
          queryParams = {
            ...queryParams,
            seniority: 'all',
            roleCategory: 'all',
            locationPriority: 'all',
            status: 'saved,applied,screen,interview,offer,rejected',
            hideDismissed: false,
            sortBy: 'match',
          };
        } else if (scope === 'startups') {
          queryParams = {
            ...queryParams,
            lane: 'startups',
            roleCategory: 'tech',
            locationPriority: sp.get('locationPriority') || '',
            sourceType: sp.get('sourceType') || '',
            hasContacts: sp.get('hasContacts') === 'true' || sp.get('hasContacts') === '1',
            q: sp.get('q') || '',
            status: sp.get('status') || '',
            hideDismissed: true,
            sortBy: 'match',
          };
        } else {
          queryParams = {
            ...queryParams,
            q: sp.get('q') || '',
            lane: sp.get('lane') || '',
            seniority: sp.get('seniority') ?? '',
            roleCategory: sp.get('roleCategory') ?? 'tech',
            specialization: sp.get('specialization') || '',
            locationPriority: sp.get('locationPriority') || '',
            city: sp.get('city') || '',
            sourceType: sp.get('sourceType') || '',
            excludeSourceType: sp.get('excludeSourceType') || '',
            directOnly: sp.get('directOnly') === 'true' || sp.get('directOnly') === '1',
            hasContacts: sp.get('hasContacts') === 'true' || sp.get('hasContacts') === '1',
            maxAgeDays: Number(sp.get('maxAgeDays') || 0),
            sortBy: sp.get('sortBy') || 'match',
          };
        }
        const { jobs } = queryJobs(db, queryParams);
        const csvCell = (val) => {
          let s = String(val ?? '').replace(/\r?\n/g, ' ').trim();
          if (/^[=+\-@]/.test(s)) s = `'${s}`;
          return `"${s.replace(/"/g, '""')}"`;
        };
        const header = ['Company', 'Title', 'Location', 'Work Mode', 'Level', 'Specialization', 'Match Score', 'Pay', 'Source', 'Direct ATS', 'Status', 'Applied At', 'Contacts', 'Apply URL', 'Notes'];
        const lines = [header.map(csvCell).join(',')];
        for (const j of jobs) {
          const contactsStr = (j.contacts || [])
            .map((c) => `${c.name}${c.role ? ` (${c.role})` : ''}: ${String(c.url || '').replace(/^mailto:/i, '')}`)
            .join(' | ');
          const payStr = j.salary_raw || (j.salary_min ? `${j.salary_currency} ${j.salary_min}-${j.salary_max || j.salary_min}` : '');
          lines.push(
            [
              j.company,
              j.title,
              j.location,
              j.work_mode,
              j.seniority,
              j.match_breakdown?.specialization || '',
              j.match_score,
              payStr,
              j.source_type,
              j.is_direct_ats ? 'Yes' : 'No',
              j.status,
              j.applied_at || '',
              contactsStr,
              j.apply_url,
              j.user_notes || '',
            ]
              .map(csvCell)
              .join(',')
          );
        }
        const filename = `jobby-${scope}-${new Date().toISOString().slice(0, 10)}.csv`;
        res.writeHead(200, {
          'Content-Type': 'text/csv; charset=utf-8',
          'Content-Disposition': `attachment; filename="${filename}"`,
          'Cache-Control': 'no-store',
        });
        return res.end(lines.join('\n'));
      }

      // Single Job Detail
      const jobMatch = /^\/api\/jobs\/([^/]+)$/.exec(pathname);
      if (jobMatch) {
        const jobId = decodeURIComponent(jobMatch[1]);
        if (method === 'GET') {
          const job = getJobById(db, jobId);
          if (!job) return sendJson(res, 404, { error: 'Job not found' });
          const outreach = generateOutreachKit(job, getProfile(db));
          return sendJson(res, 200, { job, outreach, events: getJobEvents(db, jobId) });
        }
        if (method === 'PATCH') {
          const body = await readJsonBody(req);
          const updated = updateJob(db, jobId, body);
          if (!updated) return sendJson(res, 404, { error: 'Job not found' });
          return sendJson(res, 200, { job: updated, events: getJobEvents(db, jobId) });
        }
      }

      // Profile Endpoints
      if (pathname === '/api/profile') {
        if (method === 'GET') {
          return sendJson(res, 200, { profile: getProfile(db) });
        }
        if (method === 'PUT') {
          const body = await readJsonBody(req);
          const updated = updateProfile(db, body);
          return sendJson(res, 200, { profile: updated });
        }
      }

      if (method === 'POST' && pathname === '/api/profile/block-company') {
        const body = await readJsonBody(req);
        const companyName = String(body.company || '').trim();
        if (!companyName) return sendJson(res, 400, { error: 'company is required' });
        const result = blockCompanyInProfile(db, companyName);
        return sendJson(res, 200, result);
      }

      if (method === 'POST' && pathname === '/api/profile/parse-resume') {
        const body = await readJsonBody(req);
        const extracted = parseResumeText(body.resume_text || '');
        return sendJson(res, 200, { extracted });
      }

      if (method === 'OPTIONS' && pathname.startsWith('/api/ingest')) {
        if (!isLocalhostReq(req)) {
          return sendJson(res, 403, { error: 'Forbidden' });
        }
        res.writeHead(204, getIngestCorsHeaders(req));
        res.end();
        return;
      }

      if (method === 'GET' && pathname === '/api/ingest/config') {
        if (!isLocalhostReq(req)) {
          return sendJson(res, 403, { error: 'Forbidden' });
        }
        return sendJson(res, 200, { ingestToken: getSetting(db, 'ingest_token', '') }, getIngestCorsHeaders(req));
      }

      if (method === 'POST' && pathname === '/api/ingest') {
        const corsHeaders = getIngestCorsHeaders(req);
        if (!isLocalhostReq(req)) {
          return sendJson(res, 403, { error: 'Forbidden' }, corsHeaders);
        }
        const expectedToken = getSetting(db, 'ingest_token', '');
        const providedToken = req.headers['x-jobby-token'] || '';
        if (!verifySecretToken(providedToken, expectedToken)) {
          return sendJson(res, 401, { error: 'Unauthorized ingest token' }, corsHeaders);
        }

        const body = await readJsonBody(req);
        const rawTag = String(body.sourceTag || body.source || 'browser_ext')
          .toLowerCase()
          .replace(/[^a-z0-9_]+/g, '_')
          .replace(/^_+|_+$/g, '')
          .slice(0, 32) || 'browser_ext';
        const sourceId = rawTag.startsWith('ext-') ? rawTag : `ext-${rawTag.replace(/_/g, '-')}`;
        const rawJobs = Array.isArray(body.jobs) ? body.jobs : [];
        if (rawJobs.length === 0) {
          return sendJson(res, 400, { error: 'jobs array is required' }, corsHeaders);
        }

        db.prepare(`
          INSERT OR IGNORE INTO sources (id, name, type, tier, config, enabled, scrape_interval_mins)
          VALUES (?, ?, ?, 2, '{}', 1, 60)
        `).run(sourceId, `Extension (${rawTag})`, rawTag);

        const normalized = rawJobs
          .filter((item) => item && typeof item === 'object' && String(item.title || '').trim())
          .map((item) =>
            normalizeJobPayload({
              sourceId,
              sourceType: rawTag,
              externalId: item.externalId || item.id || item.applyUrl || item.url || `${item.company || 'unknown'}-${item.title}`,
              title: String(item.title).trim(),
              company: String(item.company || 'Unknown').trim(),
              location: String(item.location || 'India').trim(),
              explicitRemote: item.explicitRemote,
              employmentType: item.employmentType || '',
              descriptionHtml: item.descriptionHtml || '',
              descriptionText: item.descriptionText || '',
              structuredSalary: item.structuredSalary || null,
              applyUrl: item.applyUrl || item.url || body.pageUrl || '',
              companyUrl: item.companyUrl || '',
              postedAt: item.postedAt || null,
            })
          );

        resolveOffsiteAtsUrls(normalized);
        const stats = upsertJobsBatch(db, normalized, sourceId);
        scanJobsForAtsCandidates(db, normalized, sourceId);
        db.prepare(`
          UPDATE sources
          SET last_scraped_at = ?, last_status = 'ok', jobs_found_last = ?,
              total_active_jobs = (SELECT COUNT(*) FROM jobs WHERE source_id = ? AND is_active = 1)
          WHERE id = ?
        `).run(new Date().toISOString(), normalized.length, sourceId, sourceId);

        broadcastSse({
          type: 'ingest:complete',
          sourceId,
          sourceTag: rawTag,
          received: normalized.length,
          newCount: stats.newCount,
          updatedCount: stats.updatedCount,
        });

        return sendJson(
          res,
          200,
          {
            ok: true,
            sourceId,
            received: normalized.length,
            count: normalized.length,
            newCount: stats.newCount,
            updatedCount: stats.updatedCount,
          },
          corsHeaders
        );
      }

      if (method === 'POST' && pathname === '/api/import/url') {
        const body = await readJsonBody(req);
        const targetUrl = String(body.url || '').trim();
        if (!targetUrl) {
          return sendJson(res, 400, { error: 'url is required' });
        }
        const discovery = await discoverCareerPage(targetUrl);
        if (discovery.detectedAts) {
          const { type, slug } = discovery.detectedAts;
          const companyName =
            body.name?.trim() ||
            slug.split('.')[0].replace(/[-_]+/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());
          const sourceId = `${type}-${slug.toLowerCase().replace(/[^a-z0-9]+/g, '-').slice(0, 48)}`;
          const cfg = buildConfigForAts(type, slug, discovery.targetUrl, companyName);
          db.prepare(`
            INSERT INTO sources (id, name, type, tier, config, enabled, scrape_interval_mins)
            VALUES (?, ?, ?, 1, ?, 1, 30)
            ON CONFLICT(id) DO UPDATE SET enabled = 1, config = excluded.config
          `).run(sourceId, companyName, type, JSON.stringify(cfg));
          const row = db.prepare('SELECT * FROM sources WHERE id = ?').get(sourceId);
          const scrapeResult = await scheduler.triggerScrape({ mode: 'source', sourceId });
          return sendJson(res, 200, {
            ok: true,
            outcome: 'ats_detected',
            detectedAts: discovery.detectedAts,
            source: hydrateSourceRow(row),
            scrapeResult,
          });
        }
        if (discovery.jsonLdJobs.length > 0) {
          const hostname = new URL(discovery.targetUrl).hostname.replace(/^www\./, '');
          const sourceId = `custom-${hostname.replace(/[^a-z0-9]+/g, '-')}`;
          db.prepare(`
            INSERT INTO sources (id, name, type, tier, config, enabled, scrape_interval_mins)
            VALUES (?, ?, 'custom', 3, ?, 1, 60)
            ON CONFLICT(id) DO UPDATE SET enabled = 1
          `).run(sourceId, body.name?.trim() || hostname, JSON.stringify({ url: discovery.targetUrl, companyName: hostname }));
          const jobs = discovery.jsonLdJobs.map((j) => ({ ...j, source_id: sourceId }));
          resolveOffsiteAtsUrls(jobs);
          const stats = upsertJobsBatch(db, jobs, sourceId);
          scanJobsForAtsCandidates(db, jobs, sourceId);
          db.prepare(`
            UPDATE sources
            SET last_scraped_at = ?, last_status = 'success', jobs_found_last = ?,
                total_active_jobs = (SELECT COUNT(*) FROM jobs WHERE source_id = ? AND is_active = 1)
            WHERE id = ?
          `).run(new Date().toISOString(), jobs.length, sourceId, sourceId);
          broadcastSse({ type: 'import:complete', sourceId, jobsFound: jobs.length, ...stats });
          return sendJson(res, 200, {
            ok: true,
            outcome: 'json_ld_ingested',
            targetUrl: discovery.targetUrl,
            sourceId,
            jobsFound: jobs.length,
            ...stats,
          });
        }
        return sendJson(res, 200, {
          ok: false,
          outcome: 'not_detected',
          targetUrl: discovery.targetUrl,
          message: 'Could not detect ATS endpoint or Schema.org JobPosting JSON-LD on that page.',
        });
      }

      // Job-alert mailbox (IMAP). The password is stored locally and never sent back to the browser.
      if (pathname === '/api/email-sync') {
        if (!isLocalhostReq(req)) return sendJson(res, 403, { error: 'Forbidden' });
        if (method === 'GET') return sendJson(res, 200, getEmailSyncStatus(db));
        if (method === 'DELETE') return sendJson(res, 200, clearEmailSyncConfig(db));
        if (method === 'PUT') {
          const body = await readJsonBody(req);
          try {
            return sendJson(res, 200, await saveEmailSyncConfig(db, body));
          } catch (err) {
            return sendJson(res, 400, { error: err.message });
          }
        }
      }

      if (method === 'POST' && pathname === '/api/import/eml') {
        const contentType = String(req.headers['content-type'] || '').toLowerCase();
        const rawBody = await readRawBody(req, 5 * 1024 * 1024);
        let emailText = rawBody;
        if (contentType.includes('application/json')) {
          const parsed = JSON.parse(rawBody || '{}');
          emailText = String(parsed.content || parsed.eml || '');
        }
        if (!emailText || !emailText.trim()) {
          return sendJson(res, 400, { error: 'Non-empty .eml or mbox content is required' });
        }
        const sourceId = 'email-import';
        const jobs = parseJobAlertEmail(emailText, { sourceId });
        db.prepare(`
          INSERT OR IGNORE INTO sources (id, name, type, tier, config, enabled, scrape_interval_mins)
          VALUES (?, 'Email Alerts (.eml / mbox)', 'email_import', 2, '{}', 1, 60)
        `).run(sourceId);
        resolveOffsiteAtsUrls(jobs);
        const stats = upsertJobsBatch(db, jobs, sourceId);
        scanJobsForAtsCandidates(db, jobs, sourceId);
        db.prepare(`
          UPDATE sources
          SET last_scraped_at = ?, last_status = 'success', jobs_found_last = ?,
              total_active_jobs = (SELECT COUNT(*) FROM jobs WHERE source_id = ? AND is_active = 1)
          WHERE id = ?
        `).run(new Date().toISOString(), jobs.length, sourceId, sourceId);
        broadcastSse({ type: 'import:complete', sourceId, parsedCount: jobs.length, ...stats });
        return sendJson(res, 200, {
          ok: true,
          sourceId,
          parsedCount: jobs.length,
          ...stats,
        });
      }

      if (pathname === '/api/sources') {
        if (method === 'GET') {
          const rows = db
            .prepare(`
              SELECT s.*, COALESCE(h.error_streak, 0) AS error_streak FROM sources s LEFT JOIN source_health h ON h.source_id = s.id
              ORDER BY COALESCE(s.yield_early, 0) DESC, COALESCE(s.yield_reachable, 0) DESC, s.name ASC
            `)
            .all();
          return sendJson(res, 200, {
            sources: rows.map((r) => ({ ...hydrateSourceRow(r), effective_interval_mins: effectiveIntervalMins(r), careers_url: sourceCareersUrl(r.type, hydrateSourceRow(r).config) || null })),
          });
        }
        if (method === 'POST') {
          const body = await readJsonBody(req);
          const type = String(body.type || '').trim().toLowerCase();
          const name = String(body.name || '').trim();
          const slug = String(body.slug || '').trim();
          const url = String(body.url || '').trim();
          if (!type || !name || (!slug && !url)) {
            return sendJson(res, 400, { error: 'name, type, and slug (or url) are required' });
          }
          const cleanId = `${type}-${(slug || name).toLowerCase().replace(/[^a-z0-9]+/g, '-').slice(0, 40)}`;
          const config = {
            slug,
            url,
            companyName: body.companyName || name,
          };
          const tier = ['greenhouse', 'ashby', 'lever', 'smartrecruiters', 'workable', 'recruitee', 'rippling', 'pinpoint'].includes(type) ? 1 : type === 'simplify' ? 2 : 3;
          db.prepare(`
            INSERT INTO sources (id, name, type, tier, config, enabled, scrape_interval_mins)
            VALUES (?, ?, ?, ?, ?, 1, 30)
            ON CONFLICT(id) DO UPDATE SET name = excluded.name, config = excluded.config, enabled = 1
          `).run(cleanId, name, type, tier, JSON.stringify(config));

          const row = db.prepare('SELECT * FROM sources WHERE id = ?').get(cleanId);
          // Optionally scrape immediately in background
          if (body.scrapeNow !== false) {
            scheduler.triggerScrape({ mode: 'source', sourceId: cleanId }).catch(() => {});
          }
          return sendJson(res, 201, { source: hydrateSourceRow(row) });
        }
      }

      if (method === 'POST' && pathname === '/api/sources/discover') {
        const body = await readJsonBody(req);
        const targetUrl = String(body.url || '').trim();
        const discovery = await discoverCareerPage(targetUrl);

        if (discovery.detectedAts) {
          const { type, slug } = discovery.detectedAts;
          const companyName =
            body.name?.trim() ||
            slug.replace(/[-_]+/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());
          const sourceId = `${type}-${slug.toLowerCase().replace(/[^a-z0-9]+/g, '-')}`;
          db.prepare(`
            INSERT INTO sources (id, name, type, tier, config, enabled, scrape_interval_mins)
            VALUES (?, ?, ?, 1, ?, 1, 30)
            ON CONFLICT(id) DO UPDATE SET enabled = 1
          `).run(sourceId, companyName, type, JSON.stringify({ slug, companyName }));
          const row = db.prepare('SELECT * FROM sources WHERE id = ?').get(sourceId);
          const scrapeResult = await scheduler.triggerScrape({ mode: 'source', sourceId });
          return sendJson(res, 200, {
            outcome: 'ats_detected',
            detectedAts: discovery.detectedAts,
            source: hydrateSourceRow(row),
            scrapeResult,
          });
        }

        if (discovery.jsonLdJobs.length > 0) {
          const hostname = new URL(discovery.targetUrl).hostname.replace(/^www\./, '');
          const sourceId = `custom-${hostname.replace(/[^a-z0-9]+/g, '-')}`;
          db.prepare(`
            INSERT INTO sources (id, name, type, tier, config, enabled, scrape_interval_mins)
            VALUES (?, ?, 'custom', 3, ?, 1, 60)
            ON CONFLICT(id) DO UPDATE SET enabled = 1
          `).run(sourceId, body.name?.trim() || hostname, JSON.stringify({ url: discovery.targetUrl, companyName: hostname }));
          const scrapeResult = await scheduler.triggerScrape({ mode: 'source', sourceId });
          return sendJson(res, 200, {
            outcome: 'json_ld_detected',
            targetUrl: discovery.targetUrl,
            jobsFound: discovery.jsonLdJobs.length,
            scrapeResult,
          });
        }

        return sendJson(res, 200, {
          outcome: 'not_detected',
          targetUrl: discovery.targetUrl,
          message:
            'Could not automatically fingerprint Greenhouse, Ashby, Lever, Workable, SmartRecruiters, Recruitee, Rippling, Pinpoint, or Schema.org JobPosting JSON-LD on that page. Try entering the direct ATS slug manually.',
        });
      }

      if (method === 'GET' && pathname === '/api/sources/health') {
        return sendJson(res, 200, { health: getSourcesHealth(db) });
      }

      if (method === 'GET' && pathname === '/api/sources/candidates') {
        const statusFilter = reqUrl.searchParams.get('status') || null;
        return sendJson(res, 200, { candidates: getSourceCandidates(db, statusFilter) });
      }

      const candidateMatch = /^\/api\/sources\/candidates\/([^/]+)$/.exec(pathname);
      if (candidateMatch && method === 'PATCH') {
        const candidateId = decodeURIComponent(candidateMatch[1]);
        const body = await readJsonBody(req);
        const action = String(body.action || '').trim().toLowerCase();
        if (action !== 'approve' && action !== 'disable') {
          return sendJson(res, 400, { error: 'action must be approve or disable' });
        }
        const updated = updateSourceCandidateStatus(db, candidateId, action);
        if (!updated) return sendJson(res, 404, { error: 'Candidate not found' });
        if (action === 'approve' && body.scrapeNow !== false) {
          scheduler.triggerScrape({ mode: 'source', sourceId: updated.id }).catch(() => {});
        }
        return sendJson(res, 200, { candidate: updated });
      }

      const sourceMatch = /^\/api\/sources\/([^/]+)$/.exec(pathname);
      if (sourceMatch) {
        const sourceId = decodeURIComponent(sourceMatch[1]);
        if (method === 'PATCH') {
          const body = await readJsonBody(req);
          const existing = db.prepare('SELECT * FROM sources WHERE id = ?').get(sourceId);
          if (!existing) return sendJson(res, 404, { error: 'Source not found' });
          if (body.enabled !== undefined) {
            db.prepare('UPDATE sources SET enabled = ? WHERE id = ?').run(body.enabled ? 1 : 0, sourceId);
          }
          if (body.scrape_interval_mins !== undefined) {
            db.prepare('UPDATE sources SET scrape_interval_mins = ? WHERE id = ?').run(
              Math.max(5, Number(body.scrape_interval_mins) || 30),
              sourceId
            );
          }
          const updated = db.prepare('SELECT * FROM sources WHERE id = ?').get(sourceId);
          return sendJson(res, 200, { source: hydrateSourceRow(updated) });
        }
        if (method === 'DELETE') {
          // Anything saved, applied to or annotated outlives its source
          const own = "source_id = ? AND status IN ('new', 'dismissed') AND user_notes = ''";
          deleteJobsFtsWhere(db, own, sourceId);
          db.prepare(`DELETE FROM jobs WHERE ${own}`).run(sourceId);
          db.prepare('DELETE FROM job_sources WHERE source_id = ? OR job_id NOT IN (SELECT id FROM jobs)').run(sourceId);
          db.prepare('DELETE FROM sources WHERE id = ?').run(sourceId);
          return sendJson(res, 200, { deleted: sourceId });
        }
      }

      // Scraper Control Endpoints
      if (method === 'POST' && pathname === '/api/scrape/run') {
        const body = await readJsonBody(req);
        const mode = body.mode || 'all';
        const sourceId = body.sourceId || null;

        if (scheduler.isRunning) {
          return sendJson(res, 202, { status: 'already_running', currentRun: scheduler.currentRun });
        }

        // Launch asynchronously so HTTP request returns immediately and SSE streams progress
        const runPromise = scheduler.triggerScrape({ mode, sourceId });
        if (body.wait) {
          const result = await runPromise;
          return sendJson(res, 200, result);
        }
        runPromise.catch((err) => console.error('[Scrape Run Error]', err.message));
        return sendJson(res, 202, { status: 'started', mode, sourceId });
      }

      if (method === 'GET' && pathname === '/api/scrape/status') {
        return sendJson(res, 200, scheduler.getStatus());
      }

      if (method === 'GET' && pathname === '/api/manual-checks') {
        return sendJson(res, 200, { items: listManualChecks(db, { includeHidden: reqUrl.searchParams.get('all') === '1' }) });
      }

      if (method === 'POST' && pathname === '/api/manual-checks/mark') {
        const body = await readJsonBody(req);
        if (!body.id || typeof body.id !== 'string') return sendJson(res, 400, { error: 'id is required' });
        const row = markManualCheck(db, body.id, { checked: body.checked !== false, hidden: body.hidden });
        return sendJson(res, 200, { item: row });
      }

      if (method === 'GET' && pathname === '/api/alerts') {
        return sendJson(res, 200, { minScore: Number(getSetting(db, 'notify_min_score', '80')) || 80 });
      }

      if (method === 'PUT' && pathname === '/api/alerts') {
        const body = await readJsonBody(req);
        const minScore = Math.max(50, Math.min(100, Math.round(Number(body.minScore) || 80)));
        setSetting(db, 'notify_min_score', String(minScore));
        return sendJson(res, 200, { minScore });
      }

      if (method === 'PUT' && pathname === '/api/scrape/schedule') {
        const body = await readJsonBody(req);
        const cfg = scheduler.updateConfig({
          enabled: body.enabled,
          intervalMins: body.intervalMins,
        });
        return sendJson(res, 200, cfg);
      }

      if (method === 'GET' && pathname === '/api/skills') {
        return sendJson(res, 200, { topSkills: getTopSkills(db) });
      }

      if (method === 'GET' && pathname === '/api/health') {
        return sendJson(res, 200, { ok: true, time: new Date().toISOString() });
      }

      // Static Frontend Serving
      if (method === 'GET' && !pathname.startsWith('/api/')) {
        const safeRel = pathname === '/' ? 'index.html' : pathname.replace(/^\/+/, '');
        const filePath = path.resolve(PUBLIC_DIR, safeRel);
        if (!filePath.startsWith(PUBLIC_DIR)) {
          res.writeHead(403);
          return res.end('Forbidden');
        }
        if (fs.existsSync(filePath) && fs.statSync(filePath).isFile()) {
          const ext = path.extname(filePath).toLowerCase();
          res.writeHead(200, { 'Content-Type': MIME_TYPES[ext] || 'application/octet-stream' });
          return fs.createReadStream(filePath).on('error', () => res.destroy()).pipe(res);
        }
        // Fallback to index.html for SPA paths
        const indexPath = path.join(PUBLIC_DIR, 'index.html');
        if (fs.existsSync(indexPath)) {
          res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
          return fs.createReadStream(indexPath).on('error', () => res.destroy()).pipe(res);
        }
      }

      return sendJson(res, 404, { error: 'Route not found' });
    } catch (err) {
      if (err.statusCode) return sendJson(res, err.statusCode, { error: err.message });
      console.error(`[HTTP Error] ${method} ${pathname}:`, err);
      return sendJson(res, 500, { error: err.message || 'Internal Server Error' });
    }
  });

  return { db, scheduler, server };
}

// CLI Entrypoint (src/cli.js checks the Node version first, then calls main)
export async function main(args = process.argv.slice(2)) {
  // A stray rejection or exception inside one scraper must not take the whole server down
  process.on('unhandledRejection', (err) => {
    console.error('[Unhandled Rejection]', err?.stack || err);
  });
  process.on('uncaughtException', (err) => {
    console.error('[Uncaught Exception]', err?.stack || err);
  });

  if (args.includes('--scrape-once')) {
    const { db, scheduler } = createApp();
    console.log('🚀 Jobby: Starting one-shot multi-tier scrape across all enabled sources...');
    const summary = await scheduler.triggerScrape({ mode: 'all' });
    const stats = queryJobs(db, { limit: 1 }).stats;
    console.log('\n✅ Scrape Complete:');
    console.log(`   Sources Attempted: ${summary.total}`);
    console.log(`   Succeeded: ${summary.succeeded} | Failed: ${summary.failed}`);
    console.log(`   Fetched Jobs: ${summary.fetchedTotal}`);
    console.log(`   New Jobs Added: ${summary.newJobs} | Updated: ${summary.updatedJobs}`);
    console.log(`   Total Active Jobs in DB: ${stats.totalActive} (80%+ Matches: ${stats.highMatchCount})`);
    const failedList = (summary.results || []).filter((r) => r.status === 'error');
    if (failedList.length > 0) {
      console.log('\n⚠️  Source errors:');
      for (const f of failedList.slice(0, 10)) {
        console.log(`   - ${f.name} (${f.type}): ${f.error}`);
      }
    }
    db.close();
    process.exit(0);
  }

  const port = Number(process.env.PORT || 3456);
  const { db, scheduler, server } = createApp();

  // Close the DB on Ctrl+C so SQLite checkpoints its WAL instead of replaying it on the next start
  let shuttingDown = false;
  const shutdown = (signal) => {
    if (shuttingDown) return;
    shuttingDown = true;
    console.log(`\n${signal} received, closing Jobby...`);
    scheduler.stopDaemon();
    server.close();
    server.closeAllConnections?.();
    try {
      db.close();
    } catch {}
    process.exit(0);
  };
  for (const sig of ['SIGINT', 'SIGTERM', 'SIGBREAK', 'SIGHUP']) {
    process.on(sig, () => shutdown(sig));
  }

  server.on('error', (err) => {
    if (err.code === 'EADDRINUSE') {
      console.error(`\n❌ Port ${port} is already in use (is Jobby already running in another terminal?).`);
      console.error('   Close it, or pick another port: set PORT=4000 (cmd) / $env:PORT=4000 (PowerShell), then npm start.');
    } else if (err.code === 'EACCES') {
      console.error(`\n❌ Not allowed to listen on port ${port}. Windows often reserves port ranges (Hyper-V/WSL);`);
      console.error('   check with: netsh interface ipv4 show excludedportrange protocol=tcp, then use another PORT.');
    } else {
      console.error('\n❌ Server error:', err);
    }
    try {
      db.close();
    } catch {}
    process.exit(1);
  });

  server.listen(port, '127.0.0.1', () => {
    console.log(`\n⚡ Jobby Job Board running at http://127.0.0.1:${port}`);
    scheduler.startDaemon();
    const countRow = db.prepare('SELECT COUNT(*) AS c FROM jobs WHERE is_active = 1').get();
    if ((countRow?.c ?? 0) === 0 && process.env.JOBBY_NO_AUTO_SCRAPE !== '1') {
      console.log('📡 Database is empty — kicking off initial multi-source scrape in background...');
      scheduler.triggerScrape({ mode: 'all' }).catch((err) => {
        console.error('[Initial Scrape Error]', err.message);
      });
    }
  });
}

const isDirectMain =
  process.argv[1] && path.resolve(process.argv[1]).toLowerCase() === fileURLToPath(import.meta.url).toLowerCase();
if (isDirectMain) {
  await main();
}
