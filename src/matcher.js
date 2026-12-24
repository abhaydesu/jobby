// 100-Point Multi-Dimensional Profile Matching Engine,
// Resume Text Parser & Job Tailoring Generator

import {
  extractSkills,
  extractExperience,
  extractEligibility,
  extractWorkMode,
  classifyLocationTier,
  classifyRoleCategory,
  classifySpecialization,
  SKILL_TAXONOMY,
} from './nlp.js';

const CANONICAL_SKILL_RX = new Map(SKILL_TAXONOMY.map(([name, , rx]) => [name.toLowerCase(), rx]));

function hasSkillInDescription(skillLower, descText) {
  if (!skillLower || !descText) return false;
  const canonicalRx = CANONICAL_SKILL_RX.get(skillLower);
  if (canonicalRx) return canonicalRx.test(descText);
  const escaped = skillLower.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`(?:^|[^a-z0-9])${escaped}(?:$|[^a-z0-9])`, 'i').test(descText);
}

const STOP_WORDS = new Set([
  'the', 'and', 'or', 'for', 'of', 'in', 'to', 'a', 'an', 'with', 'at', 'on', 'by', 'is', 'as', 'sr', 'jr',
]);

function tokenizeTitle(str = '') {
  return String(str)
    .toLowerCase()
    .replace(/[^\w\s+/#.-]/g, ' ')
    .split(/[\s/,-]+/)
    .map((t) => t.trim())
    .filter((t) => t.length > 1 && !STOP_WORDS.has(t));
}

function normalizeWeights(weights = {}) {
  const raw = {
    title: Number(weights.title ?? 30),
    skills: Number(weights.skills ?? 35),
    location: Number(weights.location ?? 15),
    salary: Number(weights.salary ?? 10),
    experience: Number(weights.experience ?? 10),
  };
  const sum = raw.title + raw.skills + raw.location + raw.salary + raw.experience || 100;
  return {
    title: (raw.title / sum) * 100,
    skills: (raw.skills / sum) * 100,
    location: (raw.location / sum) * 100,
    salary: (raw.salary / sum) * 100,
    experience: (raw.experience / sum) * 100,
  };
}

/** A final-year student graduates next summer: from July on that's next year. */
export function defaultGraduationYear(now = new Date()) {
  return now.getMonth() >= 6 ? now.getFullYear() + 1 : now.getFullYear();
}

export function scoreJobAgainstProfile(job, profile) {
  const w = normalizeWeights(profile?.weights);
  const jobTitle = String(job.title || '');
  const jobTitleLower = jobTitle.toLowerCase();
  const jobSkills = Array.isArray(job.skills) ? job.skills : [];
  const jobSkillsLower = new Set(jobSkills.map((s) => s.toLowerCase()));
  const jobDescRaw = String(job.description_text || '');
  const roleCategory = job.role_category || classifyRoleCategory(jobTitle, job.department, jobDescRaw);
  const specialization = job.specialization || classifySpecialization(jobTitle, job.department, jobDescRaw);

  // 1. Title & Role Alignment
  const targetTitles = Array.isArray(profile?.target_titles) ? profile.target_titles : [];
  let titleRatio = 0.35; // neutral baseline if no target titles set
  let bestMatchedTitle = '';
  if (targetTitles.length > 0) {
    const jobTokens = new Set(tokenizeTitle(jobTitle));
    let bestScore = 0;
    for (const t of targetTitles) {
      const targetLower = String(t).toLowerCase().trim();
      if (!targetLower) continue;
      if (jobTitleLower.includes(targetLower)) {
        bestScore = 1.0;
        bestMatchedTitle = t;
        break;
      }
      const tTokens = tokenizeTitle(targetLower);
      if (tTokens.length === 0) continue;
      const overlap = tTokens.filter((tok) => jobTokens.has(tok)).length;
      const jaccardLike = overlap / tTokens.length;
      if (jaccardLike > bestScore) {
        bestScore = jaccardLike;
        bestMatchedTitle = t;
      }
    }
    titleRatio = bestScore;
  }

  // Seniority alignment nudges titleRatio slightly
  const prefSeniority = Array.isArray(profile?.preferred_seniority) ? profile.preferred_seniority : [];
  let seniorityMatch = 'neutral';
  if (prefSeniority.length > 0 && job.seniority && job.seniority !== 'unknown') {
    if (prefSeniority.includes(job.seniority)) {
      seniorityMatch = 'exact';
      titleRatio = Math.min(1, titleRatio + 0.12);
    } else if (
      (job.seniority === 'intern' || job.seniority === 'executive') &&
      !prefSeniority.includes(job.seniority)
    ) {
      seniorityMatch = 'mismatch';
      titleRatio = Math.max(0, titleRatio - 0.35);
    } else {
      seniorityMatch = 'adjacent';
      titleRatio = Math.max(0, titleRatio - 0.1);
    }
  }

  if (roleCategory === 'non_tech') {
    titleRatio = 0;
  }

  // 2. Skills & Stack Alignment
  const primarySkills = Array.isArray(profile?.primary_skills) ? profile.primary_skills : [];
  const secondarySkills = Array.isArray(profile?.secondary_skills) ? profile.secondary_skills : [];
  const excludedSkills = Array.isArray(profile?.excluded_skills) ? profile.excluded_skills : [];

  const matchedPrimary = [];
  const matchedSecondary = [];
  const userAllSkillsLower = new Set();

  for (const s of primarySkills) {
    const lower = String(s).toLowerCase().trim();
    if (!lower) continue;
    userAllSkillsLower.add(lower);
    if (jobSkillsLower.has(lower) || hasSkillInDescription(lower, jobDescRaw)) {
      matchedPrimary.push(s);
    }
  }
  for (const s of secondarySkills) {
    const lower = String(s).toLowerCase().trim();
    if (!lower) continue;
    userAllSkillsLower.add(lower);
    if (jobSkillsLower.has(lower) || hasSkillInDescription(lower, jobDescRaw)) {
      matchedSecondary.push(s);
    }
  }

  const missingJobSkills = jobSkills.filter((s) => !userAllSkillsLower.has(s.toLowerCase()));

  let skillsRatio = 0.5;
  if (jobSkills.length > 0 && primarySkills.length > 0) {
    // Evaluate both: how much of the job's stack you cover + how many of your primary skills appear
    const jobCoverage = (matchedPrimary.length + matchedSecondary.length * 0.6) / Math.max(1, Math.min(jobSkills.length, 6));
    const userCoverage = matchedPrimary.length / Math.max(1, Math.min(primarySkills.length, 5));
    skillsRatio = Math.min(1, jobCoverage * 0.65 + userCoverage * 0.35 + (matchedSecondary.length > 0 ? 0.1 : 0));
  } else if (primarySkills.length > 0) {
    // Job didn't list standard tech skills (e.g. non-tech or sparse post)
    const descOverlap = matchedPrimary.length / Math.max(1, Math.min(primarySkills.length, 4));
    skillsRatio = Math.min(1, 0.25 + descOverlap * 0.75);
  }

  const excludedHits = [];
  for (const ex of excludedSkills) {
    const lower = String(ex).toLowerCase().trim();
    if (!lower) continue;
    if (jobTitleLower.includes(lower) || jobSkillsLower.has(lower)) {
      excludedHits.push(ex);
    }
  }

  // 3. Location & Work Mode Fit (with Bangalore & Remote Priority)
  const prefModes = Array.isArray(profile?.work_modes) ? profile.work_modes : ['remote', 'hybrid'];
  const prefLocations = Array.isArray(profile?.preferred_locations) ? profile.preferred_locations : [];
  const jobLocLower = String(job.location || '').toLowerCase();
  const locationTier = classifyLocationTier(job.location, job.work_mode, job.description_text);

  let locationRatio = 0.45;
  let modeFit = 'unknown';
  if (prefModes.includes(job.work_mode)) {
    locationRatio = job.work_mode === 'remote' ? 0.95 : 0.8;
    modeFit = 'matched';
  } else if (job.work_mode === 'unknown') {
    locationRatio = 0.55;
    modeFit = 'unknown';
  } else {
    locationRatio = 0.2;
    modeFit = 'mismatch';
  }

  let locationMatched = null;
  if (locationTier === 'bangalore') {
    locationRatio = 1.0;
    locationMatched = 'Bengaluru';
    modeFit = 'priority_bangalore';
  } else if (locationTier === 'remote') {
    locationRatio = 1.0;
    locationMatched = 'Remote';
    modeFit = 'priority_remote';
  } else if (locationTier === 'india') {
    locationRatio = Math.max(locationRatio, 0.8);
    locationMatched = 'India';
  } else if (locationTier === 'abroad' || locationTier === 'remote_restricted') {
    // Outside India / remote-but-country-locked: not realistically reachable for an India-based fresher
    locationRatio = 0;
    modeFit = locationTier;
  } else if (prefLocations.length > 0 && jobLocLower) {
    for (const loc of prefLocations) {
      const l = String(loc).toLowerCase().trim();
      if (!l) continue;
      if (jobLocLower.includes(l)) {
        locationRatio = 1.0;
        locationMatched = loc;
        break;
      }
    }
  }

  // 4. Compensation Fit
  const minSalary = Number(profile?.min_salary || 0);
  let salaryRatio = 0.65; // partial neutral credit when unlisted so unlisted ATS roles still rank fairly
  let salaryFit = 'unlisted';
  const jobMax = Number(job.salary_max || job.salary_min || 0);
  const jobMin = Number(job.salary_min || job.salary_max || 0);
  if (minSalary > 0 && jobMax > 0) {
    if (jobMax >= minSalary) {
      salaryRatio = jobMin >= minSalary ? 1.0 : 0.9;
      salaryFit = 'meets_target';
    } else {
      const ratio = jobMax / minSalary;
      salaryRatio = Math.max(0.1, Math.min(0.8, ratio * 0.85));
      salaryFit = 'below_target';
    }
  } else if (jobMax > 0) {
    salaryRatio = 1.0;
    salaryFit = 'listed';
  }

  // 5. Experience Fit
  const userYoe = Number(profile?.experience_years ?? 4);
  let expRatio = 0.75;
  let expFit = 'neutral';
  if (job.experience_min !== null && job.experience_min !== undefined) {
    const diff = userYoe - Number(job.experience_min);
    if (diff >= 0 && diff <= 5) {
      expRatio = 1.0;
      expFit = 'ideal';
    } else if (diff >= -1 && diff < 0) {
      expRatio = 0.85;
      expFit = 'stretch';
    } else if (diff < -1) {
      expRatio = Math.max(0.15, 0.7 + diff * 0.15);
      expFit = 'under_yoe';
    } else {
      expRatio = 0.8;
      expFit = 'overqualified';
    }
  } else if (seniorityMatch === 'exact') {
    expRatio = 1.0;
    expFit = 'ideal';
  } else if (seniorityMatch === 'mismatch') {
    expRatio = 0.25;
    expFit = 'seniority_mismatch';
  }

  // Compute Weighted Score
  const titlePts = Math.round(titleRatio * w.title);
  const skillsPts = Math.round(skillsRatio * w.skills);
  const locationPts = Math.round(locationRatio * w.location);
  const salaryPts = Math.round(salaryRatio * w.salary);
  const expPts = Math.round(expRatio * w.experience);

  let rawScore = titlePts + skillsPts + locationPts + salaryPts + expPts;

  // Target / Excluded Company Adjustments & Visa Requirement
  const companyLower = String(job.company || '').toLowerCase();
  const targetCompanies = Array.isArray(profile?.target_companies) ? profile.target_companies : [];
  const excludedCompanies = Array.isArray(profile?.excluded_companies) ? profile.excluded_companies : [];

  // Small tie-breaking nudges only — big bonuses saturate everything at 100 and destroy ranking
  let bonusPts = 0;
  if (locationTier === 'bangalore') {
    bonusPts += 4;
  } else if (locationTier === 'remote') {
    bonusPts += 3;
  } else if (locationTier === 'india') {
    bonusPts += 2;
  } else if (locationTier === 'abroad' || locationTier === 'remote_restricted') {
    bonusPts -= 30;
  }

  const isFresherProfile =
    prefSeniority.length > 0 &&
    prefSeniority.every((s) => s === 'intern' || s === 'junior');
  if (isFresherProfile && job.seniority && !prefSeniority.includes(job.seniority)) {
    // Unstated level is a "maybe", not a mismatch
    bonusPts -= job.seniority === 'unknown' ? 10 : 45;
  }

  if (roleCategory === 'non_tech') {
    bonusPts -= 38;
  }
  if (isFresherProfile && Number(job.experience_min) >= 2) {
    bonusPts -= 15;
  }

  if (targetCompanies.some((c) => c && companyLower.includes(String(c).toLowerCase().trim()))) {
    bonusPts += 8;
  }
  if (excludedCompanies.some((c) => c && companyLower.includes(String(c).toLowerCase().trim()))) {
    bonusPts -= 50;
  }
  if (excludedHits.length > 0) {
    bonusPts -= excludedHits.length * 12;
  }
  if (profile?.require_visa && !job.visa_sponsorship && job.work_mode !== 'remote') {
    bonusPts -= 10;
  }

  const eligibility = job.eligibility || extractEligibility(job.description_text || '', job.title || '');
  const profileBatch = String(profile?.graduation_year || defaultGraduationYear());
  const profileCgpa = profile?.cgpa != null ? Number(profile.cgpa) : null;
  const profileDegree = String(profile?.degree || 'B.Tech');

  let eligibilityFit = 'open';
  let eligibilityNote = '';
  if (eligibility.advancedOnly && !new RegExp(eligibility.advancedOnly, 'i').test(profileDegree)) {
    eligibilityFit = 'degree_mismatch';
    eligibilityNote = `${eligibility.advancedOnly} students only`;
    bonusPts -= 35;
  } else if (eligibility.batches?.length > 0 && !eligibility.batches.includes(profileBatch)) {
    eligibilityFit = 'batch_mismatch';
    eligibilityNote = `Requires batch ${eligibility.batches.join('/')}`;
    bonusPts -= 25;
  } else if (eligibility.minCgpa && profileCgpa !== null && profileCgpa < eligibility.minCgpa) {
    eligibilityFit = 'cgpa_mismatch';
    eligibilityNote = `Requires ${eligibility.minCgpa}+ CGPA`;
    bonusPts -= 20;
  } else if (
    eligibility.degrees?.length > 0 &&
    !eligibility.degrees.some((d) => ['B.Tech', 'B.E', 'Bachelor'].includes(d) || d.toLowerCase() === profileDegree.toLowerCase()) &&
    eligibility.degrees.some((d) => ['PhD', 'M.Tech', 'MCA'].includes(d))
  ) {
    eligibilityFit = 'degree_mismatch';
    eligibilityNote = `Requires ${eligibility.degrees.join('/')}`;
    bonusPts -= 20;
  } else if (eligibility.batches?.length || eligibility.minCgpa || eligibility.degrees?.length || eligibility.branches?.length) {
    eligibilityFit = 'fit';
  }

  const salaryConfidence = job.salary_confidence || (job.is_salary_estimated ? 'low' : job.salary_min ? 'high' : 'none');
  const salaryBasis = job.salary_basis || (job.is_salary_estimated ? 'Market estimate' : job.salary_min ? 'Listed in job post' : '');

  const finalScore = Math.max(0, Math.min(100, Math.round(rawScore + bonusPts)));
  const fitTier = finalScore >= 80 ? 'strong' : finalScore >= 65 ? 'good' : finalScore >= 50 ? 'stretch' : 'low';

  return {
    score: finalScore,
    breakdown: {
      locationTier,
      roleCategory,
      specialization,
      fitTier,
      eligibility: {
        ...eligibility,
        fit: eligibilityFit,
        note: eligibilityNote,
      },
      salaryConfidence,
      salaryBasis,
      dimensions: {
        title: { earned: titlePts, max: Math.round(w.title), matchedTitle: bestMatchedTitle || null, seniorityMatch },
        skills: { earned: skillsPts, max: Math.round(w.skills) },
        location: { earned: locationPts, max: Math.round(w.location), modeFit, locationMatched },
        salary: { earned: salaryPts, max: Math.round(w.salary), salaryFit },
        experience: { earned: expPts, max: Math.round(w.experience), expFit },
      },
      bonusPts,
      matchedPrimary,
      matchedSecondary,
      missingJobSkills: missingJobSkills.slice(0, 12),
      excludedHits,
    },
  };
}

/** The facts application forms keep asking for: name, email, phone, links, graduation year, CGPA. */
export function extractResumeDetails(text = '') {
  const lines = String(text).split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  const contact = {};
  const email = /[\w.+-]+@[\w-]+(?:\.[\w-]+)+/.exec(text)?.[0];
  if (email) contact.email = email;
  const phone = /(?:\+?91[\s-]?)?\b[6-9]\d{4}[\s-]?\d{5}\b/.exec(text)?.[0];
  if (phone) contact.phone = phone.trim();
  const link = (rx) => {
    const m = rx.exec(text)?.[0];
    return m ? `https://${m.replace(/^https?:\/\//i, '').replace(/[).,;|]+$/, '')}` : '';
  };
  const linkedin = link(/(?:https?:\/\/)?(?:www\.)?linkedin\.com\/in\/[\w%-]+/i);
  const github = link(/(?:https?:\/\/)?(?:www\.)?github\.com\/[\w-]+/i);
  if (linkedin) contact.linkedin = linkedin;
  if (github) contact.github = github;

  // The name is nearly always the first line that is just 2-4 words
  const nameLine = lines.slice(0, 4).find((l) => /^[A-Za-z][A-Za-z.'-]*(?:\s+[A-Za-z][A-Za-z.'-]*){1,3}$/.test(l) && !/\b(resume|curriculum|vitae|engineer|developer|student|profile|summary|education)\b/i.test(l));
  const out = { contact };
  if (nameLine) {
    const name = nameLine === nameLine.toUpperCase() ? nameLine.toLowerCase().replace(/\b\w/g, (c) => c.toUpperCase()) : nameLine;
    out.name = name;
    const parts = name.split(/\s+/);
    contact.first_name = parts[0];
    contact.last_name = parts.slice(1).join(' ');
  }
  const cgpa = /\b(?:cgpa|cpi|gpa)\b\s*[:\-–]?\s*(\d{1,2}(?:\.\d{1,2})?)|\b(\d(?:\.\d{1,2})?)\s*(?:\/\s*10)?\s*(?:cgpa|cpi)\b/i.exec(text);
  const g = cgpa ? Number(cgpa[1] || cgpa[2]) : NaN;
  if (g >= 4 && g <= 10) out.cgpa = g;
  // "2023 – 2027" next to the degree, "Expected 2027", "Class of 2027"
  const grad =
    /\b(?:expected|graduat\w*|class\s+of|batch(?:\s+of)?)\b[^\n]{0,25}?\b(20[23]\d)\b/i.exec(text) ||
    /\b20[12]\d\s*(?:-|–|—|to)\s*(?:[A-Za-z]{3,9}\.?\s*)?(20[23]\d)\b(?=[^\n]*(?:\n[^\n]*){0,2}\b(?:b\.?\s?tech|b\.?e\b|bachelor|m\.?\s?tech|mca|bca|b\.?sc|university|institute|college))/i.exec(text) ||
    /\b(?:b\.?\s?tech|b\.?e\b|bachelor|m\.?\s?tech|mca|bca|b\.?sc|university|institute|college)[^\n]*(?:\n[^\n]*){0,2}?\b20[12]\d\s*(?:-|–|—|to)\s*(?:[A-Za-z]{3,9}\.?\s*)?(20[23]\d)\b/i.exec(text);
  if (grad) out.graduation_year = Number(grad[1]);
  return out;
}

export function parseResumeText(resumeText = '') {
  const text = String(resumeText || '');
  const extractedSkills = extractSkills(text, []);
  const exp = extractExperience(text, '');
  const mode = extractWorkMode(text, '', '');

  // Only trust explicit "N years of experience" statements. Year ranges on a student resume are
  // almost always education (e.g. "B.Tech 2023 – 2027"), not work experience.
  const estimatedYoe = exp.min;

  // Infer target titles from extracted skills & title mentions
  const inferredTitles = new Set();
  const titleChecks = [
    ['Full-Stack Engineer', /\b(full[- ]stack)\b/i],
    ['Software Engineer', /\b(software\s+engineer|swe|sde)\b/i],
    ['Backend Engineer', /\b(backend|back-end|distributed\s+systems)\b/i],
    ['Frontend Engineer', /\b(frontend|front-end|ui\s+engineer)\b/i],
    ['AI / ML Engineer', /\b(ai\s+engineer|machine\s+learning|llm|ml\s+engineer)\b/i],
    ['Platform / DevOps Engineer', /\b(devops|sre|platform\s+engineer|site\s+reliability)\b/i],
    ['Data Engineer', /\b(data\s+engineer|etl|analytics\s+engineer)\b/i],
    ['Product Manager', /\b(product\s+manager)\b/i],
    ['Product Designer', /\b(product\s+designer|ux\s+designer)\b/i],
  ];
  for (const [label, rx] of titleChecks) {
    if (rx.test(text)) inferredTitles.add(label);
  }
  if (inferredTitles.size === 0) {
    if (extractedSkills.some((s) => ['PyTorch', 'LLMs', 'RAG', 'Machine Learning'].includes(s))) {
      inferredTitles.add('AI / ML Engineer');
    }
    if (extractedSkills.some((s) => ['React', 'Next.js', 'TypeScript'].includes(s))) {
      inferredTitles.add('Full-Stack Engineer');
    }
    inferredTitles.add('Software Engineer');
  }

  const isStudent = /\b(b\.?\s?tech|b\.?e\.?|bachelor|undergraduate|final[- ]year|student|expected\s+(graduation|20\d\d))\b/i.test(text);
  const yoe = estimatedYoe ?? (isStudent ? 0 : 2);
  let preferredSeniority = ['mid', 'senior'];
  if (yoe < 1 || isStudent) preferredSeniority = ['intern', 'junior'];
  else if (yoe <= 2) preferredSeniority = ['junior', 'mid'];
  else if (yoe >= 6) preferredSeniority = ['senior', 'staff', 'lead'];

  return {
    ...extractResumeDetails(text),
    primary_skills: extractedSkills.slice(0, 14),
    secondary_skills: extractedSkills.slice(14, 24),
    experience_years: yoe,
    target_titles: Array.from(inferredTitles),
    preferred_seniority: preferredSeniority,
    work_modes: mode === 'onsite' ? ['hybrid', 'onsite'] : ['remote', 'hybrid'],
  };
}

function extractReadableJobId(job = {}) {
  const ext = String(job.external_id || '').trim();
  const desc = String(job.description_text || '');
  const reqMatch = /\b(?:job\s*id|req(?:uisition)?\s*(?:id|#)|reference\s*(?:id|#))(?![a-z])\s*[:#-]?\s*((?=[A-Z_-]*\d)[A-Z0-9][A-Z0-9_-]{2,20})\b/i.exec(desc);
  if (reqMatch) return reqMatch[1];
  if (ext && !/^https?:\/\//i.test(ext) && ext.length <= 28 && !/\s/.test(ext)) {
    return ext;
  }
  const url = String(job.apply_url || '');
  const urlId = /(?:jobs|positions|view|jobdetails|careers)\/((?=[A-Za-z_-]*\d)[A-Za-z0-9_-]{4,24})(?:[/?#]|$)/i.exec(url);
  return urlId ? urlId[1] : '';
}

// A resume bullet that starts with one of these reads naturally after "Recently, I …"
const ACTION_VERB_RX = /^(built|designed|developed|shipped|architected|implemented|reduced|improved|scaled|created|deployed|led|wrote|automated|optimi[sz]ed|migrated|launched|contributed)\b/i;

function extractResumeHighlight(resumeText = '', matchedSkills = []) {
  const lines = String(resumeText || '')
    .split(/\n+/)
    .map((l) => l.replace(/^[\s•\-*–—]+/, '').trim())
    .filter((l) => l.length >= 28 && l.length <= 220 && !/^(education|skills|experience|projects|contact|summary|certifications)$/i.test(l));
  if (!lines.length) return '';
  const lowerSkills = matchedSkills.map((s) => s.toLowerCase());
  const scored = lines
    .map((line) => {
      const l = line.toLowerCase();
      let pts = 0;
      for (const sk of lowerSkills) if (l.includes(sk)) pts += 2;
      if (ACTION_VERB_RX.test(line)) pts += 3;
      else if (/\b(built|designed|developed|shipped|architected|implemented|reduced|improved|scaled|created|deployed)\b/i.test(line)) pts += 2;
      if (/\d+%|\d+x|\d+\+/.test(line)) pts += 1;
      return { line, pts };
    })
    .sort((a, b) => b.pts - a.pts);
  return scored[0]?.pts > 0 ? scored[0].line : '';
}

const PREP_TOPIC_MAP = [
  { rx: /\b(react|next\.?js|vue|angular|frontend|front-end)\b/i, tip: 'Frontend fundamentals: component state & rendering lifecycle, async data fetching, performance optimization, and building a small UI widget live.' },
  { rx: /\b(typescript|javascript)\b/i, tip: 'JS/TS internals: closures, event loop / microtasks, promises & async error handling, and TypeScript generics / type narrowing.' },
  { rx: /\b(node\.?js|express|nestjs|fastapi|django|spring|backend|rest\s+api|graphql)\b/i, tip: 'Backend & API design: REST/GraphQL contract design, auth (JWT/OAuth), pagination, rate limiting, and error handling.' },
  { rx: /\b(postgres|mysql|sql|mongodb|redis|clickhouse|dynamodb)\b/i, tip: 'Data & storage: indexing & query plans, SQL joins/window functions, schema modeling, and Redis caching trade-offs.' },
  { rx: /\b(llms?|rag|ai\s+agents?|pytorch|machine\s+learning|nlp|langchain)\b/i, tip: 'Applied AI/ML: prompt & eval design, RAG chunking/retrieval quality, latency/cost trade-offs, and debugging failure modes.' },
  { rx: /\b(docker|kubernetes|aws|gcp|azure|terraform|ci\/cd|linux|devops)\b/i, tip: 'Infra & deployment: containerizing services with Docker, CI/CD pipelines, cloud networking basics, and debugging production logs.' },
  { rx: /\b(distributed\s+systems|kafka|microservices|grpc|websockets)\b/i, tip: 'Systems fundamentals: idempotency, retries/backoff, message queues, horizontal scaling, and basic high-level design.' },
  { rx: /\b(qa|testing|playwright|cypress|selenium|jest)\b/i, tip: 'Testing & quality: test pyramid, writing deterministic integration/E2E tests, edge-case identification, and bug reproduction.' },
  { rx: /\b(android|ios|flutter|react\s+native|kotlin|swift)\b/i, tip: 'Mobile engineering: app lifecycle, offline storage/caching, state management, and smooth list/animation performance.' },
];

/**
 * Generates an actionable outreach, referral, ATS keyword-gap, and interview prep kit for any job.
 * Runs completely locally from stored job + profile data (no external API calls).
 */
export function generateOutreachKit(job = {}, profile = {}) {
  const bd = job.match_breakdown || {};
  const matched = [...(bd.matchedPrimary || []), ...(bd.matchedSecondary || [])];
  const jobSkills = Array.isArray(job.skills) ? job.skills : [];
  const profileSkills = new Set(
    [...(profile?.primary_skills || []), ...(profile?.secondary_skills || [])].map((s) => String(s).trim().toLowerCase())
  );
  // The stored breakdown caps missingJobSkills at 12, which overstates coverage on long JDs
  const missingAll = jobSkills.filter((s) => !profileSkills.has(String(s).toLowerCase()));
  const missing = missingAll.length ? missingAll : bd.missingJobSkills || [];
  const totalJobSkills = jobSkills.length;
  const matchedCount = totalJobSkills > 0 ? Math.max(0, totalJobSkills - missingAll.length) : matched.length;
  const coveragePct = totalJobSkills > 0 ? Math.min(100, Math.round((matchedCount / totalJobSkills) * 100)) : null;

  const contacts = Array.isArray(job.contacts) ? job.contacts : [];
  const emailContact = contacts.find((c) => c.kind === 'email' || /^mailto:/i.test(c.url || ''));
  const directEmail = emailContact ? String(emailContact.url || emailContact.name || '').replace(/^mailto:/i, '').trim() : '';
  const primaryContact =
    contacts.find((c) => c.kind === 'linkedin' || c.kind === 'email') ||
    contacts.find((c) => c.kind !== 'web') ||
    null;

  const candidateName =
    profile?.name && !/^final-year student profile$/i.test(profile.name.trim()) ? profile.name.trim() : '[Your Name]';
  // Only the first part of "Final-Year CS Student • SWE / AI Engineer" reads as a sentence
  const candidateHeadline = String(profile?.headline || 'final-year CS student & software engineer').split(/\s+[•|·—]\s+/)[0].trim().replace(/^final[- ]year(?= )/i, 'final-year').replace(/^(final-year .*)\bStudent\b/, '$1student');
  // "I'm a final-year CS student…" / "I'm an SDE…": keep acronyms and stack names as written
  const headlinePhrase = /^[A-Z][a-z]/.test(candidateHeadline)
    ? candidateHeadline.charAt(0).toLowerCase() + candidateHeadline.slice(1)
    : candidateHeadline;
  const startsWithAcronym = /^[A-Z]{2,}\b/.test(headlinePhrase); // "SDE", "ML", "CS": read letter by letter
  const useAn = startsWithAcronym
    ? /^[AEFHILMNORSX]/.test(headlinePhrase)
    : /^[aeiou]/i.test(headlinePhrase) && !/^(uni|use|eu)/i.test(headlinePhrase);
  const iAm = `I'm ${useAn ? 'an' : 'a'} ${headlinePhrase}`;
  const company = String(job.company || 'your team').trim();
  const title = String(job.title || 'Software Engineer').trim();
  const jobId = extractReadableJobId(job);
  const topStack = (matched.length ? matched : (profile?.primary_skills || [])).slice(0, 4).join(', ');
  const highlight = extractResumeHighlight(profile?.resume_text || '', matched);

  const greetingName =
    primaryContact && primaryContact.kind !== 'email' && primaryContact.kind !== 'hn' && primaryContact.name
      ? primaryContact.name.split(/\s+/)[0]
      : '';
  const salutation = greetingName ? `Hi ${greetingName},` : `Hi ${company} team,`;
  const idRef = jobId ? ` (Job ID: ${jobId})` : '';

  const coldSubject = `${title} at ${company} — ${candidateName}`;
  const coldLines = [
    salutation,
    '',
    `I came across the ${title} opening${idRef} at ${company} and wanted to reach out directly.`,
    topStack
      ? `${iAm} working primarily with ${topStack}.`
      : `${iAm} excited about what ${company} is building.`,
    highlight
      ? ACTION_VERB_RX.test(highlight)
        ? `Recently, I ${highlight.charAt(0).toLowerCase()}${highlight.slice(1).replace(/\.$/, '')}.`
        : `One thing I've worked on: ${highlight.replace(/\.$/, '')}.`
      : '',
    `I'd love to share my resume/GitHub and briefly chat if my background looks relevant for the role.`,
    '',
    `Best,`,
    candidateName,
  ].filter((l, i, arr) => l !== '' || (i > 0 && arr[i - 1] !== ''));
  const coldBody = coldLines.join('\n');

  const referralBody = [
    `Hi [Name],`,
    '',
    `Hope you're doing well! I noticed ${company} is hiring for ${title}${idRef} and my background in ${topStack || 'software engineering'} aligns closely with the stack.`,
    highlight ? `Quick highlight: ${highlight}` : '',
    `Would you be open to referring me or pointing me to the right person on the team? Here's the role link: ${job.apply_url || '[Job Link]'}`,
    '',
    `Thanks a lot either way!`,
    `— ${candidateName}`,
  ]
    .filter((l, i, arr) => l !== '' || (i > 0 && arr[i - 1] !== ''))
    .join('\n');

  const followUpSubject = `Following up: ${title} application — ${candidateName}`;
  const followUpBody = [
    salutation,
    '',
    `Following up on my application for the ${title}${idRef} role at ${company} submitted a few days ago.`,
    topStack
      ? `I remain very interested in the team — especially given the overlap with my work in ${topStack}.`
      : `I remain very interested in contributing to the engineering team at ${company}.`,
    `Happy to share any code samples or jump on a quick call whenever convenient.`,
    '',
    `Thanks,`,
    candidateName,
  ].join('\n');

  const mailtoUrl = directEmail
    ? `mailto:${encodeURIComponent(directEmail)}?subject=${encodeURIComponent(coldSubject)}&body=${encodeURIComponent(coldBody)}`
    : '';

  const companyQuery = company.replace(/\b(inc|llc|ltd|pvt|private|limited|technologies|tech)\b\.?/gi, '').trim() || company;
  const referralLinks = [
    {
      label: `Engineers at ${companyQuery}`,
      hint: 'Ask for an employee referral',
      url: `https://www.linkedin.com/search/results/people/?keywords=${encodeURIComponent(`${companyQuery} Software Engineer`)}`,
    },
    {
      label: `Recruiters at ${companyQuery}`,
      hint: 'Reach TA / campus recruiting',
      url: `https://www.linkedin.com/search/results/people/?keywords=${encodeURIComponent(`${companyQuery} Recruiter OR "Talent Acquisition"`)}`,
    },
    {
      label: `Founders / EMs at ${companyQuery}`,
      hint: 'Direct hiring-manager outreach',
      url: `https://www.linkedin.com/search/results/people/?keywords=${encodeURIComponent(`${companyQuery} Founder OR CTO OR "Engineering Manager"`)}`,
    },
  ];

  // Role-specific interview prep checklist
  const prepText = `${title} ${jobSkills.join(' ')} ${String(job.description_text || '').slice(0, 1500)}`;
  const interviewPrep = [];
  if (job.seniority === 'intern' || job.seniority === 'junior') {
    interviewPrep.push('Core DSA & problem solving: arrays, hash maps, trees/graphs, sliding window, and clean complexity analysis.');
  }
  for (const item of PREP_TOPIC_MAP) {
    if (item.rx.test(prepText) && interviewPrep.length < 5) {
      interviewPrep.push(item.tip);
    }
  }
  if (missing.length > 0) {
    interviewPrep.push(`Skill-gap brush-up: review fundamentals of ${missing.slice(0, 4).join(', ')} (listed in JD, missing from your profile).`);
  }
  interviewPrep.push(`Project deep-dive: prepare a 3-minute architecture walkthrough of your strongest ${topStack ? `(${topStack}) ` : ''}project and why you want to join ${company}.`);

  return {
    jobId,
    directEmail,
    primaryContact,
    atsCoverage: {
      matchedCount,
      totalJobSkills,
      coveragePct,
      matched,
      missing,
    },
    referralLinks,
    drafts: {
      coldEmail: { subject: coldSubject, body: coldBody, mailtoUrl },
      referralDm: { body: referralBody },
      followUp: { subject: followUpSubject, body: followUpBody },
    },
    interviewPrep,
  };
}
