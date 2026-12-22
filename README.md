# Jobby — Personal Fresher SDE Job Board (India)

Jobby is a local-first, zero-dependency Node.js job aggregator tuned for one person: a final-year CS student in India looking for intern / fresher SDE roles (frontend, backend, full-stack) in Bengaluru, elsewhere in India, or remote roles that are genuinely open to India.

It continuously pulls jobs, throws away what you can't apply to, ranks the rest, and lets you track what you've applied to.

## Where jobs come from

Ranked by how many India-reachable fresher roles each actually produces (measured on real data, Nov 2026):

1. **Indian boards** — Internshala (internship + fresher job category pages, with stipend/CTC), Unstop (public search API: campus and fresher roles with application deadlines), LinkedIn guest search (fresher/SDE-1 keywords, Bengaluru, India and two rotating cities, last 24h, rate-capped), Cutshort (sitemap + JSON-LD job pages). These produce the large majority of relevant roles.
2. **Direct ATS APIs** — Greenhouse, Ashby, Lever, SmartRecruiters, Workday, Oracle HCM, Rippling, etc. for ~240 companies, including India-heavy boards (Razorpay, Groww, Meesho, Paytm, CRED, Hevo, Tekion, Sigmoid, MindTickle, FamPay…). Fresh and authoritative, but most global companies hire few freshers in India.
3. **Startup feeds** — ycombinator.com/jobs (incl. company pages with founders' LinkedIn) and the full monthly HN "Who is hiring" thread (with hiring emails). These power the **Startups** tab.
4. **Remote boards** — RemoteOK, Himalayas, Jobicy, WWR, Remotive, Simplify lists. Only the remote-worldwide/APAC/India rows survive the filter.
5. **Manual inputs** — paste a career-page URL (ATS fingerprint / JSON-LD), connect your inbox so job-alert emails import themselves (Scrapers tab, read-only IMAP with an app password — the practical way to get Naukri/Wellfound/Instahyre roles in) or import `.eml`/mbox files by hand, or save from any page with the browser extension.

Auto-discovery mines ATS links out of India-reachable postings and only promotes a board if it lists at least one role you could apply to.

## What it does with them

- **Internshala separated by default** — Internshala listings live in their own dedicated **Internshala** tab (and are excluded from the main Feed, Fresh Drops, and desktop alerts by default) so direct ATS and startup openings aren't drowned out; you can still re-include Internshala in the Feed via the Source picker anytime.
- **Direct Careers (ATS) & freshness hygiene** — 1-click filter for official company career pages (`Direct ATS`), `Fresh (≤20d)` filter, and `20d+ · Verify` aging badges to avoid ghost listings.
- **Specializations & Indian City Hubs** — live-counted specialization pills (Full-Stack, Backend, Frontend, AI/ML, Data, DevOps, Mobile, QA, Embedded, Product) and city-level filtering (Bengaluru, Hyderabad, Pune, Mumbai, Delhi NCR, Chennai, etc.).
- **Location eligibility** — every job gets a tier: `bangalore`, `india`, `remote` (open to India), `remote_restricted` ("Remote – US"), `abroad`, `unknown`. The feed shows only the reachable ones by default; "Abroad" is one click away.
- **Seniority & role filtering** — intern/junior and tech roles by default; parses "0–1 years", "SDE 1", "fresher", batch/CGPA eligibility.
- **Ranking & Resume ATS check** — explainable 100-point match (`Strong Fit` / `Good Fit` / `Stretch`) plus JD keyword coverage % and 1-click copy of missing keywords.
- **Only real pay** — salary/stipend is shown only when the posting states it (`₹X–Y LPA` for Indian full-time roles with estimated take-home tooltip, `₹Xk/mo` for internships). No synthetic estimates.
- **Outreach & Prep kit** — every job drawer includes a Job/Req ID copy button, LinkedIn People referral/recruiter/founder finder links for that company, personalized Cold Email / Referral DM / Follow-Up drafts (`mailto:` ready), and a role-specific interview prep checklist.
- **Fresh Drops** — newest discoveries first; applying in the first few days matters.
- **Startups** — YC / HN roles regardless of listed location (India first), filterable by YC vs HN and direct contact/email, with CSV export.
- **"+ Maybe"** — roles that never state an experience level are kept as `unknown` instead of assumed mid-level; one click adds them to the feed.
- **Tracking & Pipeline** — save / applied / interview / dismissed with notes, 5+ day follow-up reminders, company blocking, and CSV export.

## Quick Start

Requires **Node.js >= 22.13** (built-in `node:sqlite`, `fetch`, `node:http` — no `npm install`).

```bash
npm start            # server + background scheduler at http://localhost:3456
npm run scrape       # one-shot scrape of all enabled sources
npm test
```

On first start after an upgrade, stored jobs are re-classified once (≈30 s on a 35k-job DB).

See [docs/SCRAPING_RESEARCH.md](docs/SCRAPING_RESEARCH.md) for the research behind the source mix.
