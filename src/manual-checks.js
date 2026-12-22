// Places with real openings that Jobby can't read automatically, so they have to be checked by hand.
// Three kinds: job boards that forbid/obstruct scraping, company careers sites that aren't on a supported ATS
// (or sit behind bot walls / token-gated APIs), and things detected at runtime (sources that keep failing,
// discovered portals on ATS platforms Jobby can't parse). Each entry remembers when it was last checked.

const CURATED = [
  // Job boards & curated discovery tools
  { id: 'naukri', group: 'boards', name: 'Naukri', url: 'https://www.naukri.com/fresher-jobs', why: 'Private API. Turn on its job alerts and Jobby can sync the emails (Scrapers tab).' },
  { id: 'wellfound', group: 'boards', name: 'Wellfound', url: 'https://wellfound.com/role/l/software-engineer/india', why: 'Bot-protected, no API. Startup roles; alert emails can be imported.' },
  { id: 'instahyre', group: 'boards', name: 'Instahyre', url: 'https://www.instahyre.com/search-jobs/', why: 'Closed its public API in Dec 2026. Its alert emails can be synced (Scrapers tab).' },
  { id: 'rozgar', group: 'boards', name: 'Rozgar Jobs (BLR Freshers)', url: 'https://www.rozgarjobs.in/jobs/india/fresher-level/bengaluru', why: 'Daily-checked ≤20d Indian fresher roles straight from company career pages.' },
  { id: 'carrerlift', group: 'boards', name: 'Carrerlift', url: 'https://www.carrerlift.in/jobs', why: 'Curated Indian internships, research roles, and entry-level openings.' },
  { id: 'hiredmail', group: 'boards', name: 'Hiredmail (YC Emails)', url: 'https://gethiredmail.xyz/yc', why: 'Directory of verified YC hiring emails and team X handles for direct outreach.' },
  { id: 'hiringrightnow', group: 'boards', name: 'Backdoor (HiringRightNow)', url: 'https://hiringrightnow.com/', why: 'Matches your profile to growing startups and drafts direct founder emails.' },
  { id: 'svs', group: 'boards', name: 'SVS Recruiting', url: 'https://svsrecruiting.com/jobs', why: 'Boutique vetted startup engineering roles in India (mostly experienced, some early-career).' },
  { id: 'peerlist', group: 'boards', name: 'Peerlist', url: 'https://peerlist.io/jobs', why: 'Cloudflare bot challenge on every job page.' },
  { id: 'hirist', group: 'boards', name: 'Hirist', url: 'https://www.hirist.tech/', why: 'Captcha-protected API; mostly 1+ yrs roles, a few fresher ones.' },

  // Companies
  { id: 'microsoft', group: 'companies', name: 'Microsoft India', url: 'https://apply.careers.microsoft.com/careers?location=India', why: 'Eightfold portal; job API needs a session token.' },
  { id: 'flipkart', group: 'companies', name: 'Flipkart', url: 'https://www.flipkartcareers.com/', why: 'TurboHire portal; job list is token-gated.' },
  { id: 'swiggy', group: 'companies', name: 'Swiggy', url: 'https://careers.swiggy.in/', why: 'Custom careers app, no supported ATS.' },
  { id: 'zepto', group: 'companies', name: 'Zepto', url: 'https://www.zepto.com/careers', why: 'Bot challenge on the careers page.' },
  { id: 'phonepe', group: 'companies', name: 'PhonePe', url: 'https://www.phonepe.com/careers/', why: 'Custom careers site, no supported ATS.' },
  { id: 'eternal', group: 'companies', name: 'Zomato / Blinkit (Eternal)', url: 'https://www.eternal.com/careers/', why: 'Custom careers site, no supported ATS.' },
  { id: 'xai', group: 'companies', name: 'xAI / Grok Build (ex-Cursor)', url: 'https://x.ai/careers/open-roles', why: 'Cursor is now Grok Build; x.ai careers is behind Cloudflare.' },
  { id: 'myntra', group: 'companies', name: 'Myntra', url: 'https://careers.myntra.com/', why: 'Custom careers site, no supported ATS.' },
  { id: 'navi', group: 'companies', name: 'Navi', url: 'https://navi.com/careers', why: 'TurboHire portal; job list is token-gated.' },
  { id: 'dreamsports', group: 'companies', name: 'Dream11 (Dream Sports)', url: 'https://www.dreamsports.group/careers', why: 'Old Lever board is gone; custom site now.' },
  { id: 'postman', group: 'companies', name: 'Postman', url: 'https://www.postman.com/company/careers/', why: 'Left Greenhouse; custom careers site.' },
  { id: 'juspay', group: 'companies', name: 'Juspay', url: 'https://juspay.io/careers', why: 'Custom careers site; hires freshers in Bengaluru.' },
  { id: 'nykaa', group: 'companies', name: 'Nykaa', url: 'https://careers.nykaa.com/', why: 'Custom careers site, no supported ATS.' },
  { id: 'urbancompany', group: 'companies', name: 'Urban Company', url: 'https://careers.urbancompany.com/', why: 'Custom careers app, no supported ATS.' },
  { id: 'sharechat', group: 'companies', name: 'ShareChat', url: 'https://sharechat.com/careers', why: 'Custom careers site, no supported ATS.' },
  { id: 'inmobi', group: 'companies', name: 'InMobi', url: 'https://www.inmobi.com/company/careers', why: 'Custom careers site, no supported ATS.' },
  { id: 'lenskart', group: 'companies', name: 'Lenskart', url: 'https://ainterviews.com/job_board/lenskart_ho/', why: 'Hosted on an unsupported job board.' },
  { id: 'infoedge', group: 'companies', name: 'Info Edge (Naukri, 99acres)', url: 'https://careers.infoedge.com/', why: 'Careers site blocks automated requests (403).' },
  { id: 'delhivery', group: 'companies', name: 'Delhivery', url: 'https://www.delhivery.com/careers', why: 'Custom careers site, no supported ATS.' },
];

// ATS platforms Jobby can detect but not read; a discovered portal on one of these is worth a manual look
const UNREADABLE_ATS = {
  darwinbox: (token) => `https://${token}.darwinbox.in/ms/candidatev2/main/careers/allJobs`,
  eightfold: (token) => (/^https?:\/\//.test(token) ? token : `https://${token}/careers`),
};

/** Public careers URL for a configured source, so a broken one can be opened by hand. */
export function sourceCareersUrl(type, cfg = {}) {
  const s = cfg.slug;
  switch (type) {
    case 'greenhouse': return s && `https://job-boards.greenhouse.io/${s}`;
    case 'lever': return s && `https://jobs.lever.co/${s}`;
    case 'ashby': return s && `https://jobs.ashbyhq.com/${s}`;
    case 'smartrecruiters': return s && `https://careers.smartrecruiters.com/${s}`;
    case 'workable': return s && `https://apply.workable.com/${s}/`;
    case 'recruitee': return s && `https://${s}.recruitee.com/`;
    case 'workday': return cfg.tenant && `https://${cfg.tenant}.wd${cfg.wdNum}.myworkdayjobs.com/${cfg.site}`;
    case 'oracle_hcm': return cfg.host && `https://${cfg.host}/hcmUI/CandidateExperience/en/sites/${cfg.site}`;
    case 'keka': return s && `https://${s}.keka.com/careers/`;
    case 'zohorecruit': return cfg.host && `https://${cfg.host}/jobs/Careers`;
    case 'freshteam': return s && `https://${s}.freshteam.com/jobs`;
    default: return cfg.url || null;
  }
}

export function ensureManualChecksTable(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS manual_checks (
      id TEXT PRIMARY KEY,
      checked_at TEXT,
      hidden INTEGER NOT NULL DEFAULT 0
    );
  `);
}

function safeParse(str) {
  try {
    return JSON.parse(str || '{}');
  } catch {
    return {};
  }
}

/** Every manual-check entry with its last-checked time; hidden ones are left out unless asked for. */
export function listManualChecks(db, { includeHidden = false } = {}) {
  ensureManualChecksTable(db);
  const state = new Map(db.prepare('SELECT id, checked_at, hidden FROM manual_checks').all().map((r) => [r.id, r]));
  const items = CURATED.map((c) => ({ ...c, auto: false }));

  // Sources that keep failing: their openings are real but Jobby isn't getting them
  const failing = db
    .prepare(`
      SELECT s.id, s.name, s.type, s.config, s.last_error, h.error_streak
      FROM sources s JOIN source_health h ON h.source_id = s.id
      WHERE h.error_streak >= 3
      ORDER BY h.error_streak DESC
      LIMIT 25
    `)
    .all();
  for (const f of failing) {
    const url = sourceCareersUrl(f.type, safeParse(f.config));
    if (!url) continue;
    items.push({
      id: `source:${f.id}`,
      group: 'broken',
      name: f.name,
      url,
      why: `Failing ${f.error_streak} runs in a row: ${String(f.last_error || 'unknown error').slice(0, 90)}`,
      auto: true,
    });
  }

  // Portals discovered in job descriptions on platforms Jobby can't parse
  const cands = db
    .prepare(`SELECT id, name, type, board_token FROM source_candidates WHERE type IN (${Object.keys(UNREADABLE_ATS).map(() => '?').join(',')}) LIMIT 25`)
    .all(...Object.keys(UNREADABLE_ATS));
  for (const c of cands) {
    items.push({
      id: `candidate:${c.id}`,
      group: 'broken',
      name: c.name || c.board_token,
      url: UNREADABLE_ATS[c.type](c.board_token),
      why: `Found on ${c.type === 'darwinbox' ? 'Darwinbox' : 'Eightfold'}, which Jobby can't read.`,
      auto: true,
    });
  }

  return items
    .map((it) => {
      const st = state.get(it.id);
      return { ...it, checkedAt: st?.checked_at || null, hidden: Boolean(st?.hidden) };
    })
    .filter((it) => includeHidden || !it.hidden);
}

export function markManualCheck(db, id, { checked = true, hidden } = {}) {
  ensureManualChecksTable(db);
  const now = checked ? new Date().toISOString() : null;
  db.prepare(`
    INSERT INTO manual_checks (id, checked_at, hidden) VALUES (?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET
      checked_at = CASE WHEN ? THEN excluded.checked_at ELSE manual_checks.checked_at END,
      hidden = COALESCE(?, manual_checks.hidden)
  `).run(id, now, hidden ? 1 : 0, checked ? 1 : 0, hidden === undefined ? null : hidden ? 1 : 0);
  return db.prepare('SELECT id, checked_at, hidden FROM manual_checks WHERE id = ?').get(id);
}
