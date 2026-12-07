// Runs inside the job page (injected by popup.js). Must be self-contained.
// Returns { company, role, location, work_mode, url, title }.
function extractJob() {
  const text = (el) => (el && el.innerText ? el.innerText.replace(/\s+/g, ' ').trim() : '');
  const first = (sels) => {
    for (const s of sels) {
      const v = text(document.querySelector(s));
      if (v) return v;
    }
    return '';
  };
  const out = { company: '', role: '', location: '', work_mode: '', url: location.href, title: document.title };

  // 1. Structured data (schema.org JobPosting): used by most job boards and ATS pages.
  const flat = (x) => (Array.isArray(x) ? x.flatMap(flat) : x && x['@graph'] ? flat(x['@graph']) : [x]);
  for (const s of document.querySelectorAll('script[type="application/ld+json"]')) {
    let posting;
    try { posting = flat(JSON.parse(s.textContent)).find((x) => x && [].concat(x['@type']).includes('JobPosting')); } catch (e) { continue; }
    if (!posting) continue;
    const org = [].concat(posting.hiringOrganization || [])[0];
    out.company = (org && (org.name || org)) || '';
    out.role = posting.title || '';
    const loc = [].concat(posting.jobLocation || [])[0];
    const a = loc && loc.address;
    if (a && typeof a === 'object') out.location = [a.addressLocality, a.addressRegion, a.addressCountry && (a.addressCountry.name || a.addressCountry)].filter(Boolean).join(', ');
    else if (typeof a === 'string') out.location = a;
    if (/TELECOMMUTE/i.test(posting.jobLocationType || '')) out.work_mode = 'remote';
    break;
  }

  // 2. Known sites (their markup changes often, so these are best-effort).
  const host = location.hostname;
  if (/linkedin\./.test(host)) {
    out.role = out.role || first(['.job-details-jobs-unified-top-card__job-title', '.jobs-unified-top-card__job-title', '.top-card-layout__title', 'h1']);
    out.company = out.company || first(['.job-details-jobs-unified-top-card__company-name', '.jobs-unified-top-card__company-name', '.topcard__org-name-link']);
    out.location = out.location || first(['.job-details-jobs-unified-top-card__primary-description-container .tvm__text', '.topcard__flavor--bullet']);
  } else if (/indeed\./.test(host)) {
    out.role = out.role || first(['[data-testid="jobsearch-JobInfoHeader-title"]', 'h1']);
    out.company = out.company || first(['[data-testid="inlineHeader-companyName"]', '[data-company-name]']);
    out.location = out.location || first(['[data-testid="inlineHeader-companyLocation"]', '[data-testid="job-location"]']);
  } else if (/welcometothejungle\./.test(host)) {
    out.company = out.company || first(['[data-testid="job-header-organization-title"]']);
  }

  // 3. Generic fallbacks.
  if (!out.company) {
    const og = document.querySelector('meta[property="og:site_name"]');
    if (og && og.content && !/linkedin|indeed|glassdoor|jobs?|careers?/i.test(og.content)) out.company = og.content.trim();
  }
  if (!out.role) out.role = first(['h1']).slice(0, 150);
  if (!out.work_mode) {
    const body = (document.body && document.body.innerText || '').slice(0, 20000);
    if (/\b(hybrid|hybride)\b/i.test(body)) out.work_mode = 'hybrid';
    else if (/\b(full[ -]?remote|100\s?% remote|t[ée]l[ée]travail complet|remote)\b/i.test(body)) out.work_mode = 'remote';
  }
  for (const k of Object.keys(out)) out[k] = String(out[k] || '').trim().slice(0, 300);
  return out;
}
