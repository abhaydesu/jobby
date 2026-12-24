# Jobby — Personal Fresher SDE Job Board (India)

Jobby is a local-first, zero-dependency Node.js job aggregator tuned for one person: a final-year CS student in India looking for intern / fresher SDE roles (frontend, backend, full-stack) in Bengaluru, elsewhere in India, or remote roles that are genuinely open to India.

It continuously pulls jobs, throws away what you can't apply to, ranks the rest, and lets you track what you've applied to.

## Where jobs come from

Ranked by how many reachable intern and fresher roles each produced in a full scan on 24 December 2026:

1. **Indian boards**: Internshala, Unstop (campus and fresher roles with deadlines), LinkedIn guest search (fresher keywords, Bengaluru, India and two rotating cities, rate-capped), Cutshort.
2. **Company hiring systems**: about 310 built-in boards. Indian companies on Greenhouse, Ashby, Lever, Keka, Zoho Recruit and Freshteam; multinationals with India offices on Workday, Oracle, SmartRecruiters and Eightfold. For the multinationals Jobby asks the site for India only and opens full details only for titles a fresher could hold.
3. **Off-campus drives**: headlines from four public RSS feeds, linked to the original post.
4. **Startups**: ycombinator.com/jobs with founders' LinkedIn, and the whole monthly HN "Who is hiring" thread with hiring emails.
5. **Remote boards**: RemoteOK, Himalayas, Jobicy, WWR, Remotive, Simplify lists. Only roles open to India survive.
6. **Programs**: fellowships, research internships and contests from [India-Tech-Internships](https://github.com/iitian-vibes/India-Tech-Internships) (CC BY 4.0).
7. **Your own finds**: paste a careers page, connect an inbox so job-alert emails import themselves (read-only, app password), add a job by hand, or use the browser extension.

Company boards with only experienced India roles are read every 4 hours, those with nothing in India once a day, and failing ones back off. For the multinationals, unchanged postings aren't downloaded again.

## The pages

- **Today**: interviews, due follow-ups, closing deadlines, the best new roles since your last visit, and your weekly goal.
- **Jobs / Startups / Internshala**: list beside the full posting. Filters live in the address, so any view can be bookmarked or saved with a "new since you looked" count. `J` `K` move, `S` saves, `X` hides, `A` opens the posting, `M` marks applied, `Z` undoes, `Ctrl/⌘ K` searches everything, `?` lists the rest.
- **Each job**: a fit score with its breakdown, your skills and the eligibility lines highlighted in the text, deadline, warnings (asks for money, service bond, unpaid, WhatsApp-only, reposted, may be closed), people to ask, message drafts, and your notes, stage, interview time and history.
- **Applications**: drag between Saved, Applied, Screening, Interview, Offer and Closed. Applying sets a follow-up reminder a week out. Exports to a calendar file and CSV.
- **Programs**: everything with a fixed deadline that isn't an ordinary job.
- **Sources**: what each site yields, how often it's read, what is failing, and the sites worth opening by hand.
- **Profile**: paste your resume to fill in skills, CGPA, graduation year and contact details. They drive matching, the message drafts and form autofill.

## What gets through

- **Location**: every job is `bangalore`, `india`, `remote` (open to India), `remote_restricted`, `abroad` or `unknown`. Only the first three show by default. Experienced roles abroad aren't stored at all.
- **Level and role**: intern and fresher tech roles by default. Reads "0-1 yrs", "SDE 1", batch years, CGPA cut-offs and PhD/MBA-only titles. Roles that state no level are one filter away.
- **Pay**: shown only when the posting states it.
- **Order**: "Best for you" blends fit, city and freshness; "Fit score only" is also there.

## Browser extension

In Chrome open `chrome://extensions`, turn on Developer mode, choose "Load unpacked" and pick the `extension` folder.

- **Fill this form** fills empty fields from your profile and saved answers. It never submits, never overwrites, and leaves gender, caste, salary, ID and password fields to you.
- **Save this job / I applied** adds whatever posting is open to Applications.
- **Capture every job on this page** works on LinkedIn, Naukri, Wellfound, Instahyre and Cutshort lists.

## Privacy

Everything stays in `data/jobby.db` on this computer. The interface loads nothing from other sites, and the server refuses requests that come from other websites.

## Quick Start

Requires **Node.js >= 22.13** (built-in `node:sqlite`, `fetch`, `node:http` — no `npm install`).

```bash
npm start            # server + background scheduler at http://localhost:3456
npm run scrape       # one-shot scrape of all enabled sources
npm test
```

The first start after an upgrade re-classifies stored jobs once. Going to the December 2026 version it also removes untouched experienced roles abroad and compacts the database, which took about a minute on a 650 MB copy. Anything you saved, applied to or wrote notes on is kept.

See [docs/SCRAPING_RESEARCH.md](docs/SCRAPING_RESEARCH.md) for the research behind the source mix.
