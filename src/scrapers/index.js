// Master Scraper Registry, Concurrency Pool, and Seeded 95+ Multi-Tier Sources

import {
  scrapeGreenhouse,
  scrapeAshby,
  scrapeLever,
  scrapeSmartRecruiters,
  scrapeWorkable,
  scrapeRecruitee,
  scrapeRippling,
  scrapePinpoint,
  scrapeWorkday,
  scrapeOracleHcm,
  scrapePersonio,
  scrapeTeamtailor,
} from './ats.js';
import {
  scrapeRemotive,
  scrapeArbeitnow,
  scrapeRemoteOK,
  scrapeTheMuse,
  scrapeHimalayas,
  scrapeJobicy,
  scrapeWeWorkRemotely,
  scrapeHackerNewsWhoIsHiring,
  scrapeSimplifyGithub,
  scrapeAmazonJobs,
  scrapeGoogleCareers,
  scrapeAtlassian,
  scrapeAppleCareers,
  scrapeInternshala,
  scrapeLinkedInGuest,
} from './aggregators.js';
import { scrapeCustomUrl } from './fingerprinter.js';
import { scrapeYCJobs } from './startups.js';
import { scrapeCutshort } from './india.js';
import { scrapeUnstop } from './unstop.js';
import { scrapeEmailAlerts } from '../mail-sync.js';
import { scrapeKeka, scrapeZohoRecruit, scrapeFreshteam } from './indian-ats.js';
import { resolveOffsiteAtsUrls, scanJobsForAtsCandidates } from './autodiscover.js';
import { upsertJobsBatch, recordSourceHealth, deleteJobsFtsWhere } from '../db.js';

export const DEFAULT_SOURCES = [
  // Tier 2: Dedicated Early-Career & Intern/New-Grad Repositories + Startup Feeds
  // Simplify lists are US-centric and ~12 MB each; only a handful of rows are India/remote-reachable, so poll rarely.
  { id: 'simplify-internships', name: 'SimplifyJobs Summer Internships', type: 'simplify', tier: 2, config: { repo: 'Summer2027-Internships', defaultSeniority: 'intern', category: 'Internships', pollIntervalMinutes: 360 } },
  { id: 'simplify-newgrad', name: 'SimplifyJobs New Grad Roles', type: 'simplify', tier: 2, config: { repo: 'New-Grad-Positions', defaultSeniority: 'junior', category: 'New Grad', pollIntervalMinutes: 360 } },
  { id: 'agg-hn-hiring', name: "HN 'Who is Hiring?' (Monthly)", type: 'hackernews', tier: 2, config: { category: 'Startups' } },
  { id: 'agg-yc-jobs', name: 'Y Combinator Jobs (ycombinator.com/jobs)', type: 'yc', tier: 2, config: { category: 'YC Startups', timeoutMs: 25000, weight: 2, pollIntervalMinutes: 180 } },

  // Tier 3: Global & Remote Aggregators (Broadest reach across thousands of companies)
  { id: 'agg-remotive', name: 'Remotive (Global Remote)', type: 'remotive', tier: 3, config: { category: 'Global Remote' } },
  { id: 'agg-remoteok', name: 'RemoteOK (Tech Remote)', type: 'remoteok', tier: 3, config: { category: 'Tech Remote' } },
  { id: 'agg-himalayas', name: 'Himalayas (Remote Tech)', type: 'himalayas', tier: 3, config: { category: 'Remote Tech' } },
  { id: 'agg-jobicy', name: 'Jobicy (Remote Jobs)', type: 'jobicy', tier: 3, config: { category: 'Remote' } },
  { id: 'agg-wwr', name: 'We Work Remotely (RSS)', type: 'wwr', tier: 3, config: { category: 'Remote' } },

  // Tier 1: Indian-startup ATS platforms (Keka / Zoho Recruit / Freshteam). Tenants found by probing ~240
  // Indian product-company slugs in Dec 2026; only portals with live openings are listed. Darwinbox is not
  // scrapable (Cloudflare-blocked API). See src/scrapers/indian-ats.js.
  { id: 'keka-jupiter', name: 'Jupiter Money', type: 'keka', tier: 1, config: { slug: 'jupiter', companyName: 'Jupiter Money' } },
  { id: 'keka-niyo', name: 'Niyo', type: 'keka', tier: 1, config: { slug: 'niyo', companyName: 'Niyo' } },
  { id: 'keka-teachmint', name: 'Teachmint', type: 'keka', tier: 1, config: { slug: 'teachmint', companyName: 'Teachmint' } },
  { id: 'keka-signzy', name: 'Signzy', type: 'keka', tier: 1, config: { slug: 'signzy', companyName: 'Signzy' } },
  { id: 'keka-furlenco', name: 'Furlenco', type: 'keka', tier: 1, config: { slug: 'furlenco', companyName: 'Furlenco' } },
  { id: 'keka-ekacare', name: 'Eka.care', type: 'keka', tier: 1, config: { slug: 'ekacare', companyName: 'Eka.care' } },
  { id: 'keka-loop', name: 'Loop', type: 'keka', tier: 1, config: { slug: 'loop', companyName: 'Loop' } },
  { id: 'keka-kukufm', name: 'Kuku FM', type: 'keka', tier: 1, config: { slug: 'kukufm', companyName: 'Kuku FM' } },
  { id: 'keka-workindia', name: 'WorkIndia', type: 'keka', tier: 1, config: { slug: 'workindia', companyName: 'WorkIndia' } },
  { id: 'zoho-zohocorp', name: 'Zoho', type: 'zohorecruit', tier: 1, config: { host: 'careers.zohocorp.com', companyName: 'Zoho', pollIntervalMinutes: 360 } },
  // Big India engineering employers on ATS types we already support (found Dec 2026 by fingerprinting careers pages)
  { id: 'wd-browserstack', name: 'BrowserStack', type: 'workday', tier: 1, config: { tenant: 'browserstack', wdNum: 3, site: 'External', companyName: 'BrowserStack', timeoutMs: 35000, pollIntervalMinutes: 60 } },
  { id: 'wd-sprinklr', name: 'Sprinklr', type: 'workday', tier: 1, config: { tenant: 'sprinklr', wdNum: 1, site: 'careers', companyName: 'Sprinklr', timeoutMs: 35000, pollIntervalMinutes: 60 } },
  { id: 'oracle-uber', name: 'Uber', type: 'oracle_hcm', tier: 1, config: { host: 'iaziqy.fa.ocs.oraclecloud.com', site: 'UberCareers', companyName: 'Uber', timeoutMs: 30000, weight: 2, pollIntervalMinutes: 60 } },
  { id: 'sr-freshworks', name: 'Freshworks', type: 'smartrecruiters', tier: 1, config: { slug: 'Freshworks', companyName: 'Freshworks' } },
  { id: 'zoho-leegality', name: 'Leegality', type: 'zohorecruit', tier: 1, config: { host: 'leegality.zohorecruit.in', companyName: 'Leegality', pollIntervalMinutes: 120 } },
  { id: 'zoho-springworks', name: 'Springworks', type: 'zohorecruit', tier: 1, config: { host: 'springworks.zohorecruit.in', companyName: 'Springworks', pollIntervalMinutes: 120 } },
  { id: 'zoho-stage', name: 'STAGE', type: 'zohorecruit', tier: 1, config: { host: 'stage.zohorecruit.in', companyName: 'STAGE', pollIntervalMinutes: 120 } },
  { id: 'zoho-fyers', name: 'FYERS', type: 'zohorecruit', tier: 1, config: { host: 'fyers.zohorecruit.in', companyName: 'FYERS', pollIntervalMinutes: 120 } },
  { id: 'zoho-vedantu', name: 'Vedantu', type: 'zohorecruit', tier: 1, config: { host: 'vedantu.zohorecruit.in', companyName: 'Vedantu', pollIntervalMinutes: 120 } },
  { id: 'zoho-onsurity', name: 'Onsurity', type: 'zohorecruit', tier: 1, config: { host: 'onsurity.zohorecruit.in', companyName: 'Onsurity', pollIntervalMinutes: 120 } },
  { id: 'zoho-dhan-ai', name: 'Dhan AI', type: 'zohorecruit', tier: 1, config: { host: 'dhan.zohorecruit.com', companyName: 'Dhan AI', pollIntervalMinutes: 120 } },
  { id: 'freshteam-zetwerk', name: 'Zetwerk', type: 'freshteam', tier: 1, config: { slug: 'zetwerk', companyName: 'Zetwerk', pollIntervalMinutes: 120 } },
  { id: 'freshteam-bharatpe', name: 'BharatPe', type: 'freshteam', tier: 1, config: { slug: 'bharatpe', companyName: 'BharatPe', pollIntervalMinutes: 120 } },
  { id: 'freshteam-haptik', name: 'Haptik', type: 'freshteam', tier: 1, config: { slug: 'haptik', companyName: 'Haptik', pollIntervalMinutes: 120 } },
  { id: 'freshteam-spotdraft', name: 'SpotDraft', type: 'freshteam', tier: 1, config: { slug: 'spotdraft', companyName: 'SpotDraft', pollIntervalMinutes: 120 } },
  { id: 'freshteam-housing', name: 'Housing.com', type: 'freshteam', tier: 1, config: { slug: 'housing', companyName: 'Housing.com', pollIntervalMinutes: 120 } },

  // Tier 1: Direct Greenhouse ATS Boards (Global Leaders + Bengaluru/India Engineering Hubs)
  { id: 'gh-stripe', name: 'Stripe', type: 'greenhouse', tier: 1, config: { slug: 'stripe', companyName: 'Stripe' } },
  { id: 'gh-anthropic', name: 'Anthropic', type: 'greenhouse', tier: 1, config: { slug: 'anthropic', companyName: 'Anthropic' } },
  { id: 'gh-cloudflare', name: 'Cloudflare', type: 'greenhouse', tier: 1, config: { slug: 'cloudflare', companyName: 'Cloudflare' } },
  { id: 'gh-vercel', name: 'Vercel', type: 'greenhouse', tier: 1, config: { slug: 'vercel', companyName: 'Vercel' } },
  { id: 'gh-figma', name: 'Figma', type: 'greenhouse', tier: 1, config: { slug: 'figma', companyName: 'Figma' } },
  { id: 'gh-databricks', name: 'Databricks', type: 'greenhouse', tier: 1, config: { slug: 'databricks', companyName: 'Databricks' } },
  { id: 'gh-scaleai', name: 'Scale AI', type: 'greenhouse', tier: 1, config: { slug: 'scaleai', companyName: 'Scale AI' } },
  { id: 'gh-discord', name: 'Discord', type: 'greenhouse', tier: 1, config: { slug: 'discord', companyName: 'Discord' } },
  { id: 'gh-coinbase', name: 'Coinbase', type: 'greenhouse', tier: 1, config: { slug: 'coinbase', companyName: 'Coinbase' } },
  { id: 'gh-brex', name: 'Brex', type: 'greenhouse', tier: 1, config: { slug: 'brex', companyName: 'Brex' } },
  { id: 'gh-gusto', name: 'Gusto', type: 'greenhouse', tier: 1, config: { slug: 'gusto', companyName: 'Gusto' } },
  { id: 'gh-hackerrank', name: 'HackerRank', type: 'greenhouse', tier: 1, config: { slug: 'hackerrank', companyName: 'HackerRank' } },
  { id: 'gh-enterpret', name: 'Enterpret', type: 'greenhouse', tier: 1, config: { slug: 'enterpret', companyName: 'Enterpret' } },
  { id: 'gh-singlestore', name: 'SingleStore', type: 'greenhouse', tier: 1, config: { slug: 'singlestore', companyName: 'SingleStore' } },
  { id: 'gh-rubrik', name: 'Rubrik', type: 'greenhouse', tier: 1, config: { slug: 'rubrik', companyName: 'Rubrik' } },
  { id: 'gh-datadog', name: 'Datadog', type: 'greenhouse', tier: 1, config: { slug: 'datadog', companyName: 'Datadog' } },
  { id: 'gh-gitlab', name: 'GitLab', type: 'greenhouse', tier: 1, config: { slug: 'gitlab', companyName: 'GitLab' } },
  { id: 'gh-reddit', name: 'Reddit', type: 'greenhouse', tier: 1, config: { slug: 'reddit', companyName: 'Reddit' } },
  { id: 'gh-robinhood', name: 'Robinhood', type: 'greenhouse', tier: 1, config: { slug: 'robinhood', companyName: 'Robinhood' } },
  { id: 'gh-duolingo', name: 'Duolingo', type: 'greenhouse', tier: 1, config: { slug: 'duolingo', companyName: 'Duolingo' } },
  { id: 'gh-instacart', name: 'Instacart', type: 'greenhouse', tier: 1, config: { slug: 'instacart', companyName: 'Instacart' } },
  { id: 'gh-asana', name: 'Asana', type: 'greenhouse', tier: 1, config: { slug: 'asana', companyName: 'Asana' } },
  { id: 'gh-airtable', name: 'Airtable', type: 'greenhouse', tier: 1, config: { slug: 'airtable', companyName: 'Airtable' } },
  { id: 'gh-grafanalabs', name: 'Grafana Labs', type: 'greenhouse', tier: 1, config: { slug: 'grafanalabs', companyName: 'Grafana Labs' } },
  { id: 'gh-mongodb', name: 'MongoDB', type: 'greenhouse', tier: 1, config: { slug: 'mongodb', companyName: 'MongoDB' } },
  { id: 'gh-elastic', name: 'Elastic', type: 'greenhouse', tier: 1, config: { slug: 'elastic', companyName: 'Elastic' } },
  { id: 'gh-cockroachlabs', name: 'Cockroach Labs', type: 'greenhouse', tier: 1, config: { slug: 'cockroachlabs', companyName: 'Cockroach Labs' } },
  { id: 'gh-sourcegraph', name: 'Sourcegraph', type: 'greenhouse', tier: 1, config: { slug: 'sourcegraph91', companyName: 'Sourcegraph' } },
  { id: 'gh-okta', name: 'Okta', type: 'greenhouse', tier: 1, config: { slug: 'okta', companyName: 'Okta' } },
  { id: 'gh-zscaler', name: 'Zscaler', type: 'greenhouse', tier: 1, config: { slug: 'zscaler', companyName: 'Zscaler' } },
  { id: 'gh-purestorage', name: 'Pure Storage', type: 'greenhouse', tier: 1, config: { slug: 'purestorage', companyName: 'Pure Storage' } },
  { id: 'gh-inmobi', name: 'InMobi', type: 'greenhouse', tier: 1, config: { slug: 'inmobi', companyName: 'InMobi' } },
  { id: 'gh-fivetran', name: 'Fivetran', type: 'greenhouse', tier: 1, config: { slug: 'fivetran', companyName: 'Fivetran' } },
  { id: 'gh-twilio', name: 'Twilio', type: 'greenhouse', tier: 1, config: { slug: 'twilio', companyName: 'Twilio' } },
  { id: 'gh-druva', name: 'Druva', type: 'greenhouse', tier: 1, config: { slug: 'druva', companyName: 'Druva' } },
  { id: 'gh-toast', name: 'Toast', type: 'greenhouse', tier: 1, config: { slug: 'toast', companyName: 'Toast' } },
  { id: 'gh-groww', name: 'Groww', type: 'greenhouse', tier: 1, config: { slug: 'groww', companyName: 'Groww' } },
  { id: 'gh-devrev', name: 'DevRev', type: 'greenhouse', tier: 1, config: { slug: 'devrev', companyName: 'DevRev' } },
  { id: 'gh-highradius', name: 'HighRadius', type: 'greenhouse', tier: 1, config: { slug: 'highradius', companyName: 'HighRadius' } },
  { id: 'gh-zenoti', name: 'Zenoti', type: 'greenhouse', tier: 1, config: { slug: 'zenoti', companyName: 'Zenoti' } },
  { id: 'gh-observeai', name: 'Observe.AI', type: 'greenhouse', tier: 1, config: { slug: 'observeai', companyName: 'Observe.AI' } },
  { id: 'gh-coursera', name: 'Coursera', type: 'greenhouse', tier: 1, config: { slug: 'coursera', companyName: 'Coursera' } },
  { id: 'gh-togetherai', name: 'Together AI', type: 'greenhouse', tier: 1, config: { slug: 'togetherai', companyName: 'Together AI' } },
  { id: 'gh-tenstorrent', name: 'Tenstorrent', type: 'greenhouse', tier: 1, config: { slug: 'tenstorrent', companyName: 'Tenstorrent' } },
  { id: 'gh-newrelic', name: 'New Relic', type: 'greenhouse', tier: 1, config: { slug: 'newrelic', companyName: 'New Relic' } },
  { id: 'gh-mixpanel', name: 'Mixpanel', type: 'greenhouse', tier: 1, config: { slug: 'mixpanel', companyName: 'Mixpanel' } },
  { id: 'gh-waymo', name: 'Waymo', type: 'greenhouse', tier: 1, config: { slug: 'waymo', companyName: 'Waymo' } },
  { id: 'gh-canonical', name: 'Canonical', type: 'greenhouse', tier: 1, config: { slug: 'canonical', companyName: 'Canonical' } },
  { id: 'gh-tailscale', name: 'Tailscale', type: 'greenhouse', tier: 1, config: { slug: 'tailscale', companyName: 'Tailscale' } },
  { id: 'gh-arizeai', name: 'Arize AI', type: 'greenhouse', tier: 1, config: { slug: 'arizeai', companyName: 'Arize AI' } },
  { id: 'gh-intercom', name: 'Intercom', type: 'greenhouse', tier: 1, config: { slug: 'intercom', companyName: 'Intercom' } },
  { id: 'gh-pinterest', name: 'Pinterest', type: 'greenhouse', tier: 1, config: { slug: 'pinterest', companyName: 'Pinterest' } },
  { id: 'gh-lyft', name: 'Lyft', type: 'greenhouse', tier: 1, config: { slug: 'lyft', companyName: 'Lyft' } },
  { id: 'gh-affirm', name: 'Affirm', type: 'greenhouse', tier: 1, config: { slug: 'affirm', companyName: 'Affirm' } },
  // India-heavy boards verified Nov 2026 (most of their openings are in India)
  { id: 'gh-sigmoid', name: 'Sigmoid', type: 'greenhouse', tier: 1, config: { slug: 'sigmoid', companyName: 'Sigmoid' } },
  { id: 'gh-commvault', name: 'Commvault', type: 'greenhouse', tier: 1, config: { slug: 'commvault', companyName: 'Commvault' } },
  { id: 'gh-razorpay', name: 'Razorpay', type: 'greenhouse', tier: 1, config: { slug: 'razorpaysoftwareprivatelimited', companyName: 'Razorpay', timeoutMs: 25000, weight: 2, pollIntervalMinutes: 30 } },

  // Tier 1: Direct Ashby HQ ATS Boards
  { id: 'ashby-openai', name: 'OpenAI', type: 'ashby', tier: 1, config: { slug: 'openai', companyName: 'OpenAI' } },
  { id: 'ashby-linear', name: 'Linear', type: 'ashby', tier: 1, config: { slug: 'linear', companyName: 'Linear' } },
  { id: 'ashby-ramp', name: 'Ramp', type: 'ashby', tier: 1, config: { slug: 'ramp', companyName: 'Ramp' } },
  { id: 'ashby-perplexity', name: 'Perplexity AI', type: 'ashby', tier: 1, config: { slug: 'perplexity', companyName: 'Perplexity AI' } },
  { id: 'ashby-supabase', name: 'Supabase', type: 'ashby', tier: 1, config: { slug: 'supabase', companyName: 'Supabase' } },
  { id: 'ashby-notion', name: 'Notion', type: 'ashby', tier: 1, config: { slug: 'notion', companyName: 'Notion' } },
  { id: 'ashby-posthog', name: 'PostHog', type: 'ashby', tier: 1, config: { slug: 'posthog', companyName: 'PostHog' } },
  { id: 'ashby-elevenlabs', name: 'ElevenLabs', type: 'ashby', tier: 1, config: { slug: 'elevenlabs', companyName: 'ElevenLabs' } },
  { id: 'ashby-vanta', name: 'Vanta', type: 'ashby', tier: 1, config: { slug: 'vanta', companyName: 'Vanta' } },
  { id: 'ashby-modal', name: 'Modal Labs', type: 'ashby', tier: 1, config: { slug: 'modal', companyName: 'Modal' } },
  { id: 'ashby-replit', name: 'Replit', type: 'ashby', tier: 1, config: { slug: 'replit', companyName: 'Replit' } },
  { id: 'ashby-langchain', name: 'LangChain', type: 'ashby', tier: 1, config: { slug: 'langchain', companyName: 'LangChain' } },
  { id: 'ashby-cohere', name: 'Cohere', type: 'ashby', tier: 1, config: { slug: 'cohere', companyName: 'Cohere' } },
  { id: 'ashby-aiprise', name: 'AiPrise', type: 'ashby', tier: 1, config: { slug: 'aiprise', companyName: 'AiPrise' } },
  { id: 'ashby-cynlr', name: 'CynLr', type: 'ashby', tier: 1, config: { slug: 'cynlr', companyName: 'CynLr' } },
  { id: 'ashby-commure', name: 'Commure', type: 'ashby', tier: 1, config: { slug: 'commure', companyName: 'Commure' } },
  { id: 'ashby-composio', name: 'Composio', type: 'ashby', tier: 1, config: { slug: 'composio', companyName: 'Composio' } },
  { id: 'ashby-sarvam', name: 'Sarvam AI', type: 'ashby', tier: 1, config: { slug: 'sarvam', companyName: 'Sarvam AI' } },
  { id: 'ashby-bolna', name: 'Bolna AI', type: 'ashby', tier: 1, config: { slug: 'bolna', companyName: 'Bolna AI' } },
  { id: 'ashby-smallest', name: 'Smallest.ai', type: 'ashby', tier: 1, config: { slug: 'Smallest', companyName: 'Smallest.ai' } },
  { id: 'ashby-broccoli', name: 'Broccoli AI', type: 'ashby', tier: 1, config: { slug: 'broccoli', companyName: 'Broccoli AI' } },
  { id: 'ashby-harvey', name: 'Harvey AI', type: 'ashby', tier: 1, config: { slug: 'harvey', companyName: 'Harvey AI' } },
  { id: 'ashby-clickhouse', name: 'ClickHouse', type: 'ashby', tier: 1, config: { slug: 'clickhouse', companyName: 'ClickHouse' } },
  { id: 'ashby-cognition', name: 'Cognition', type: 'ashby', tier: 1, config: { slug: 'cognition', companyName: 'Cognition' } },
  { id: 'ashby-sierra', name: 'Sierra AI', type: 'ashby', tier: 1, config: { slug: 'sierra', companyName: 'Sierra AI' } },
  { id: 'ashby-baseten', name: 'Baseten', type: 'ashby', tier: 1, config: { slug: 'baseten', companyName: 'Baseten' } },
  { id: 'ashby-exa', name: 'Exa AI', type: 'ashby', tier: 1, config: { slug: 'exa', companyName: 'Exa AI' } },
  { id: 'ashby-deepgram', name: 'Deepgram', type: 'ashby', tier: 1, config: { slug: 'deepgram', companyName: 'Deepgram' } },
  { id: 'ashby-livekit', name: 'LiveKit', type: 'ashby', tier: 1, config: { slug: 'livekit', companyName: 'LiveKit' } },
  { id: 'ashby-twenty', name: 'Twenty', type: 'ashby', tier: 1, config: { slug: 'twenty', companyName: 'Twenty' } },
  { id: 'ashby-render', name: 'Render', type: 'ashby', tier: 1, config: { slug: 'render', companyName: 'Render' } },
  { id: 'ashby-tekion', name: 'Tekion', type: 'ashby', tier: 1, config: { slug: 'tekion', companyName: 'Tekion' } },
  { id: 'ashby-atlan', name: 'Atlan', type: 'ashby', tier: 1, config: { slug: 'atlan', companyName: 'Atlan' } },
  { id: 'ashby-firecrawl', name: 'Firecrawl', type: 'ashby', tier: 1, config: { slug: 'firecrawl', companyName: 'Firecrawl' } },

  // Tier 1: Direct Lever ATS Boards
  { id: 'lever-palantir', name: 'Palantir', type: 'lever', tier: 1, config: { slug: 'palantir', companyName: 'Palantir' } },
  { id: 'lever-spotify', name: 'Spotify', type: 'lever', tier: 1, config: { slug: 'spotify', companyName: 'Spotify' } },
  { id: 'lever-zoox', name: 'Zoox', type: 'lever', tier: 1, config: { slug: 'zoox', companyName: 'Zoox' } },
  { id: 'lever-zeta', name: 'Zeta Suite', type: 'lever', tier: 1, config: { slug: 'zeta', companyName: 'Zeta' } },
  { id: 'lever-hevo', name: 'Hevo Data', type: 'lever', tier: 1, config: { slug: 'hevodata', companyName: 'Hevo Data' } },
  { id: 'lever-meesho', name: 'Meesho', type: 'lever', tier: 1, config: { slug: 'meesho', companyName: 'Meesho' } },
  { id: 'lever-cred', name: 'CRED', type: 'lever', tier: 1, config: { slug: 'cred', companyName: 'CRED' } },
  { id: 'lever-mindtickle', name: 'MindTickle', type: 'lever', tier: 1, config: { slug: 'mindtickle', companyName: 'MindTickle' } },
  { id: 'lever-fampay', name: 'FamPay', type: 'lever', tier: 1, config: { slug: 'fampay', companyName: 'FamPay' } },
  { id: 'lever-paytm', name: 'Paytm', type: 'lever', tier: 1, config: { slug: 'paytm', companyName: 'Paytm' } },

  // Tier 1: Direct SmartRecruiters & Rippling Boards
  { id: 'sr-servicenow', name: 'ServiceNow', type: 'smartrecruiters', tier: 1, config: { slug: 'ServiceNow', companyName: 'ServiceNow' } },
  { id: 'sr-grab', name: 'Grab', type: 'smartrecruiters', tier: 1, config: { slug: 'Grab', companyName: 'Grab' } },
  { id: 'sr-bosch', name: 'Bosch', type: 'smartrecruiters', tier: 1, config: { slug: 'BoschGroup', companyName: 'Bosch' } },
  { id: 'sr-wise', name: 'Wise', type: 'smartrecruiters', tier: 1, config: { slug: 'Wise', companyName: 'Wise' } },
  { id: 'sr-westerndigital', name: 'Western Digital', type: 'smartrecruiters', tier: 1, config: { slug: 'WesternDigital', companyName: 'Western Digital' } },
  { id: 'sr-nielseniq', name: 'NielsenIQ', type: 'smartrecruiters', tier: 1, config: { slug: 'NielsenIQ', companyName: 'NielsenIQ' } },
  { id: 'rippling-main', name: 'Rippling', type: 'rippling', tier: 1, config: { slug: 'rippling', companyName: 'Rippling' } },

  { id: 'wd-nvidia', name: 'NVIDIA', type: 'workday', tier: 1, config: { tenant: 'nvidia', wdNum: 5, site: 'NVIDIAExternalCareerSite', companyName: 'NVIDIA', timeoutMs: 35000, weight: 3, pollIntervalMinutes: 45 } },
  { id: 'wd-intel', name: 'Intel', type: 'workday', tier: 1, config: { tenant: 'intel', wdNum: 1, site: 'External', companyName: 'Intel', timeoutMs: 35000, weight: 3, pollIntervalMinutes: 45 } },
  { id: 'wd-cisco', name: 'Cisco', type: 'workday', tier: 1, config: { tenant: 'cisco', wdNum: 5, site: 'Cisco_Careers', companyName: 'Cisco', timeoutMs: 35000, weight: 3, pollIntervalMinutes: 45 } },
  { id: 'wd-salesforce', name: 'Salesforce', type: 'workday', tier: 1, config: { tenant: 'salesforce', wdNum: 12, site: 'External_Career_Site', companyName: 'Salesforce', timeoutMs: 35000, weight: 3, pollIntervalMinutes: 45 } },
  { id: 'wd-walmart', name: 'Walmart Global Tech', type: 'workday', tier: 1, config: { tenant: 'walmart', wdNum: 504, site: 'WalmartExternal', companyName: 'Walmart', timeoutMs: 35000, weight: 3, pollIntervalMinutes: 45 } },
  { id: 'wd-adobe', name: 'Adobe', type: 'workday', tier: 1, config: { tenant: 'adobe', wdNum: 5, site: 'external_experienced', companyName: 'Adobe', timeoutMs: 35000, weight: 3, pollIntervalMinutes: 45 } },
  { id: 'wd-target', name: 'Target', type: 'workday', tier: 1, config: { tenant: 'target', wdNum: 5, site: 'targetcareers', companyName: 'Target', timeoutMs: 35000, weight: 2, pollIntervalMinutes: 45 } },
  { id: 'wd-broadcom', name: 'Broadcom', type: 'workday', tier: 1, config: { tenant: 'broadcom', wdNum: 1, site: 'External_Career', companyName: 'Broadcom', timeoutMs: 35000, weight: 2, pollIntervalMinutes: 45 } },
  { id: 'wd-morganstanley', name: 'Morgan Stanley', type: 'workday', tier: 1, config: { tenant: 'ms', wdNum: 5, site: 'External', companyName: 'Morgan Stanley', timeoutMs: 35000, weight: 3, pollIntervalMinutes: 45 } },
  { id: 'wd-hp', name: 'HP', type: 'workday', tier: 1, config: { tenant: 'hp', wdNum: 5, site: 'ExternalCareerSite', companyName: 'HP', timeoutMs: 35000, weight: 2, pollIntervalMinutes: 45 } },
  { id: 'wd-mastercard', name: 'Mastercard', type: 'workday', tier: 1, config: { tenant: 'mastercard', wdNum: 1, site: 'CorporateCareers', companyName: 'Mastercard', timeoutMs: 35000, weight: 2, pollIntervalMinutes: 45 } },
  { id: 'wd-paypal', name: 'PayPal', type: 'workday', tier: 1, config: { tenant: 'paypal', wdNum: 1, site: 'jobs', companyName: 'PayPal', timeoutMs: 35000, weight: 2, pollIntervalMinutes: 45 } },

  { id: 'oracle-jpmc', name: 'JPMorgan Chase', type: 'oracle_hcm', tier: 1, config: { host: 'jpmc.fa.oraclecloud.com', site: 'CX_1001', companyName: 'JPMorgan Chase', timeoutMs: 30000, weight: 3, pollIntervalMinutes: 45 } },
  { id: 'oracle-dell', name: 'Dell Technologies', type: 'oracle_hcm', tier: 1, config: { host: 'enterpriseplatform.dell.com', site: 'careers', companyName: 'Dell Technologies', timeoutMs: 30000, weight: 2, pollIntervalMinutes: 45 } },
  { id: 'oracle-corp', name: 'Oracle', type: 'oracle_hcm', tier: 1, config: { host: 'eeho.fa.us2.oraclecloud.com', site: 'CX_45001', companyName: 'Oracle', timeoutMs: 30000, weight: 3, pollIntervalMinutes: 45 } },
  { id: 'sr-bosch-india', name: 'Bosch India', type: 'smartrecruiters', tier: 1, config: { slug: 'BoschGroup', query: 'Bengaluru', companyName: 'Bosch', timeoutMs: 25000, weight: 2, pollIntervalMinutes: 45 } },

  { id: 'bigtech-amazon', name: 'Amazon Jobs (India & Interns)', type: 'amazon', tier: 1, config: { companyName: 'Amazon', timeoutMs: 30000, weight: 3, pollIntervalMinutes: 45 } },
  { id: 'bigtech-google', name: 'Google Careers (India)', type: 'google', tier: 1, config: { companyName: 'Google', timeoutMs: 30000, weight: 3, pollIntervalMinutes: 45 } },
  { id: 'bigtech-atlassian', name: 'Atlassian (India & Remote)', type: 'atlassian', tier: 1, config: { companyName: 'Atlassian', timeoutMs: 35000, weight: 3, pollIntervalMinutes: 45 } },
  { id: 'india-internshala', name: 'Internshala (CS Bengaluru & Remote)', type: 'internshala', tier: 2, config: { category: 'India Internships', timeoutMs: 25000, weight: 2, pollIntervalMinutes: 30 } },
  { id: 'india-cutshort', name: 'Cutshort (India Startups)', type: 'cutshort', tier: 2, config: { category: 'India Tech', timeoutMs: 60000, weight: 2, pollIntervalMinutes: 120, maxPages: 40 } },
  { id: 'india-unstop', name: 'Unstop (Campus & Fresher)', type: 'unstop', tier: 2, config: { category: 'India Freshers', timeoutMs: 60000, weight: 2, pollIntervalMinutes: 180, maxPages: 2 } },
  { id: 'agg-linkedin-guest', name: 'LinkedIn Guest (Fresher BLR/India/Remote)', type: 'linkedin_guest', tier: 3, config: { category: 'Global & India', timeoutMs: 90000, weight: 3, pollIntervalMinutes: 360 } },
];

const LARGE_BOARD_IDS = new Set([
  'gh-stripe', 'gh-databricks', 'gh-cloudflare', 'gh-coinbase', 'gh-gitlab',
  'gh-robinhood', 'gh-elastic', 'gh-anthropic', 'gh-datadog', 'gh-mongodb',
  'gh-zscaler', 'gh-okta', 'gh-purestorage', 'gh-toast', 'gh-waymo', 'gh-canonical',
  'ashby-openai', 'ashby-notion', 'ashby-harvey', 'lever-spotify', 'lever-zoox',
  'lever-palantir', 'lever-paytm', 'rippling-main', 'simplify-internships', 'simplify-newgrad',
]);

export function resolveSourceScheduleMeta(s) {
  const isLarge = LARGE_BOARD_IDS.has(s.id);
  const timeoutMs = s.timeoutMs ?? s.config?.timeoutMs ?? (isLarge ? 45000 : 20000);
  const weight = s.weight ?? s.config?.weight ?? (isLarge ? 3 : s.tier === 1 ? 2 : 1);
  const pollIntervalMinutes = s.pollIntervalMinutes ?? s.config?.pollIntervalMinutes ?? (s.tier === 1 ? 30 : 20);
  return { timeoutMs, weight, pollIntervalMinutes };
}

export function seedDefaultSources(db) {
  const deadIds = [
    'gh-retool', 'lever-plaid', 'lever-mistral', 'gh-postman',
    'gh-confluent', 'gh-browserstack', 'ashby-truefoundry', 'ashby-cal',
    'lever-hasura', 'lever-appsmith', 'agg-themuse', 'ashby-deel',
    'sr-visa', 'workable-canonical',
    // Retired Nov 2026: zero India-reachable fresher roles across their whole history
    'agg-arbeitnow', 'personio-main', 'teamtailor-main', 'bigtech-apple',
    // Dec 2026: Cursor became Grok Build (xAI); its Ashby board is gone and x.ai/careers is Cloudflare-walled
    'ashby-cursor',
    // Dec 2026: public API removed and the whole site put behind a Cloudflare challenge (now in the manual list)
    'india-instahyre',
  ];
  const placeholders = deadIds.map(() => '?').join(',');
  // One transaction: hundreds of separate autocommits are slow, especially on Windows
  db.exec('BEGIN IMMEDIATE');
  try {
    // Untriaged jobs go; anything saved/applied/noted is kept
    deleteJobsFtsWhere(db, `source_id IN (${placeholders}) AND status = 'new'`, ...deadIds);
    db.prepare(`DELETE FROM jobs WHERE source_id IN (${placeholders}) AND status = 'new'`).run(...deadIds);
    db.prepare(`DELETE FROM sources WHERE id IN (${placeholders})`).run(...deadIds);

    // One-time: 'agg-yc-jobs' used to hold HN "X (YC S22) is hiring" ads; it now holds ycombinator.com/jobs postings
    deleteJobsFtsWhere(db, "source_id = 'agg-yc-jobs' AND status = 'new' AND apply_url NOT LIKE 'https://www.ycombinator.com/companies/%'");
    db.prepare(`DELETE FROM jobs WHERE source_id = 'agg-yc-jobs' AND status = 'new' AND apply_url NOT LIKE 'https://www.ycombinator.com/companies/%'`).run();

    const upsert = db.prepare(`
      INSERT INTO sources (id, name, type, tier, config, enabled, scrape_interval_mins)
      VALUES (?, ?, ?, ?, ?, 1, ?)
      ON CONFLICT(id) DO UPDATE SET
        name = excluded.name,
        config = excluded.config,
        scrape_interval_mins = excluded.scrape_interval_mins
    `);
    for (const s of DEFAULT_SOURCES) {
      const meta = resolveSourceScheduleMeta(s);
      const enrichedConfig = { ...s.config, ...meta };
      upsert.run(s.id, s.name, s.type, s.tier, JSON.stringify(enrichedConfig), meta.pollIntervalMinutes);
    }
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
}

export const ADAPTER_MAP = {
  greenhouse: scrapeGreenhouse,
  ashby: scrapeAshby,
  lever: scrapeLever,
  smartrecruiters: scrapeSmartRecruiters,
  workable: scrapeWorkable,
  recruitee: scrapeRecruitee,
  rippling: scrapeRippling,
  pinpoint: scrapePinpoint,
  workday: scrapeWorkday,
  oracle_hcm: scrapeOracleHcm,
  personio: scrapePersonio,
  teamtailor: scrapeTeamtailor,
  remotive: scrapeRemotive,
  arbeitnow: scrapeArbeitnow,
  remoteok: scrapeRemoteOK,
  themuse: scrapeTheMuse,
  himalayas: scrapeHimalayas,
  jobicy: scrapeJobicy,
  wwr: scrapeWeWorkRemotely,
  hackernews: scrapeHackerNewsWhoIsHiring,
  yc: scrapeYCJobs,
  keka: scrapeKeka,
  zohorecruit: scrapeZohoRecruit,
  freshteam: scrapeFreshteam,
  simplify: scrapeSimplifyGithub,
  amazon: scrapeAmazonJobs,
  google: scrapeGoogleCareers,
  atlassian: scrapeAtlassian,
  apple: scrapeAppleCareers,
  internshala: scrapeInternshala,
  unstop: scrapeUnstop,
  email_import: scrapeEmailAlerts,
  cutshort: scrapeCutshort,
  linkedin_guest: scrapeLinkedInGuest,
  custom: scrapeCustomUrl,
};

export function hydrateSourceRow(row) {
  if (!row) return null;
  let config = {};
  try {
    config = typeof row.config === 'string' ? JSON.parse(row.config) : row.config || {};
  } catch {
    config = {};
  }
  const meta = resolveSourceScheduleMeta({ ...row, config });
  return {
    ...row,
    config,
    ...meta,
    enabled: Boolean(row.enabled),
  };
}

export async function scrapeBySourceObject(sourceRow) {
  const source = hydrateSourceRow(sourceRow);
  source.db = sourceRow.db;
  const adapter = ADAPTER_MAP[source.type];
  if (!adapter) return [];
  const jobs = await adapter(source);
  const validJobs = Array.isArray(jobs) ? jobs.filter((j) => j && j.title && j.apply_url) : [];
  resolveOffsiteAtsUrls(validJobs);
  return validJobs;
}

export async function scrapeSingleSource(db, sourceRow, runId = 'manual') {
  const source = hydrateSourceRow(sourceRow);
  source.db = db;
  const adapter = ADAPTER_MAP[source.type];
  const startedAt = new Date().toISOString();
  const t0 = Date.now();

  if (!adapter) {
    const errMsg = `No adapter registered for source type "${source.type}"`;
    db.prepare(
      'UPDATE sources SET last_scraped_at = ?, last_status = ?, last_error = ?, last_duration_ms = ? WHERE id = ?'
    ).run(startedAt, 'error', errMsg, 0, source.id);
    recordSourceHealth(db, { sourceId: source.id, ok: false, error: errMsg, durationMs: 0 });
    return { sourceId: source.id, name: source.name, status: 'error', fetched: 0, newCount: 0, updatedCount: 0, error: errMsg, durationMs: 0 };
  }

  try {
    const jobs = await adapter(source);
    const validJobs = Array.isArray(jobs) ? jobs.filter((j) => j && j.title && j.apply_url) : [];
    resolveOffsiteAtsUrls(validJobs);
    const { newCount, updatedCount, newIds } = upsertJobsBatch(db, validJobs, source.id);
    scanJobsForAtsCandidates(db, validJobs, source.id);
    const finishedAt = new Date().toISOString();
    const durationMs = Date.now() - t0;

    db.prepare(`
      UPDATE sources SET
        last_scraped_at = ?, last_status = 'success', last_error = '',
        last_duration_ms = ?, jobs_found_last = ?
      WHERE id = ?
    `).run(finishedAt, durationMs, validJobs.length, source.id);

    recordSourceHealth(db, {
      sourceId: source.id,
      ok: true,
      jobsCount: validJobs.length,
      durationMs,
    });

    db.prepare(`
      INSERT INTO scrape_logs (run_id, source_id, source_name, started_at, finished_at, duration_ms, status, fetched_count, new_count, updated_count, error_message)
      VALUES (?, ?, ?, ?, ?, ?, 'success', ?, ?, ?, '')
    `).run(runId, source.id, source.name, startedAt, finishedAt, durationMs, validJobs.length, newCount, updatedCount);

    return {
      sourceId: source.id,
      name: source.name,
      type: source.type,
      status: 'success',
      fetched: validJobs.length,
      newCount,
      newIds,
      updatedCount,
      durationMs,
      error: '',
    };
  } catch (err) {
    const finishedAt = new Date().toISOString();
    const durationMs = Date.now() - t0;
    const errMsg = err?.message ? String(err.message).slice(0, 300) : 'Unknown scrape error';

    db.prepare(`
      UPDATE sources SET
        last_scraped_at = ?, last_status = 'error', last_error = ?,
        last_duration_ms = ?, jobs_found_last = COALESCE(NULLIF(jobs_found_last, 0), total_active_jobs)
      WHERE id = ?
    `).run(finishedAt, errMsg, durationMs, source.id);

    recordSourceHealth(db, {
      sourceId: source.id,
      ok: false,
      error: errMsg,
      durationMs,
    });

    db.prepare(`
      INSERT INTO scrape_logs (run_id, source_id, source_name, started_at, finished_at, duration_ms, status, fetched_count, new_count, updated_count, error_message)
      VALUES (?, ?, ?, ?, ?, ?, 'error', 0, 0, 0, ?)
    `).run(runId, source.id, source.name, startedAt, finishedAt, durationMs, errMsg);

    return {
      sourceId: source.id,
      name: source.name,
      type: source.type,
      status: 'error',
      fetched: 0,
      newCount: 0,
      updatedCount: 0,
      durationMs,
      error: errMsg,
    };
  }
}

export async function runConcurrentPool(items, concurrency, fn) {
  const ordered = [...items].sort((a, b) => {
    const wa = resolveSourceScheduleMeta(hydrateSourceRow(a) || a).weight;
    const wb = resolveSourceScheduleMeta(hydrateSourceRow(b) || b).weight;
    return wb - wa;
  });
  const results = [];
  let idx = 0;

  async function worker() {
    while (idx < ordered.length) {
      const current = ordered[idx++];
      results.push(await fn(current));
    }
  }

  const workers = Array.from({ length: Math.min(concurrency, ordered.length) }, () => worker());
  await Promise.all(workers);
  return results;
}
