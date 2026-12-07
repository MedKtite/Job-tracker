// Shared logic for the job application tracker.
// This file is embedded into every n8n Code node by build.js
// (everything above the "@export" marker is copied), and is also
// loaded by test/run-tests.js so the logic can be tested with plain Node.

const SHEET_COLUMNS = [
  'key', 'company', 'role', 'location', 'work_mode', 'contact_email',
  'status', 'source', 'applied_at', 'first_reply_at', 'reply_days',
  'last_update', 'last_subject', 'job_url', 'thread_ids', 'notes',
];

const STATUS_LABELS = {
  applied: 'Applied',
  assessment: 'Assessment',
  interview: 'Interview',
  rejected: 'Rejected',
  offer: 'Offer',
  other_reply: 'Replied',
};

// ---------- small helpers ----------

const COMPANY_SUFFIXES = [
  'inc', 'incorporated', 'llc', 'ltd', 'limited', 'plc', 'corp', 'corporation',
  'co', 'company', 'sa', 'sas', 'sarl', 'sarlau', 'gmbh', 'ag', 'bv', 'nv',
  'srl', 'spa', 'group', 'groupe', 'holding', 'careers', 'jobs', 'recruiting',
  'recrutement', 'talent', 'team', 'hr', 'rh',
];

function normalizeCompany(name) {
  if (!name) return '';
  let s = String(name)
    .normalize('NFD').replace(/[̀-ͯ]/g, '') // strip accents
    .toLowerCase()
    .replace(/&/g, ' and ')
    .replace(/[^a-z0-9 ]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  const words = s.split(' ').filter(Boolean);
  while (words.length > 1 && COMPANY_SUFFIXES.includes(words[words.length - 1])) words.pop();
  while (words.length > 1 && words[0] === 'the') words.shift();
  return words.join('-');
}

// Dates are stored in the sheet as "YYYY-MM-DD HH:mm" in UTC.
function formatDate(d) {
  const date = d instanceof Date ? d : parseDate(d);
  if (!date || isNaN(date.getTime())) return '';
  return date.toISOString().slice(0, 16).replace('T', ' ');
}

function parseDate(value) {
  if (!value) return null;
  if (value instanceof Date) return value;
  const s = String(value).trim();
  const m = s.match(/^(\d{4}-\d{2}-\d{2})[ T](\d{2}:\d{2})$/);
  const d = m ? new Date(`${m[1]}T${m[2]}:00Z`) : new Date(s);
  return isNaN(d.getTime()) ? null : d;
}

function daysBetween(from, to) {
  const a = parseDate(from);
  const b = parseDate(to);
  if (!a || !b) return '';
  return Math.round(((b - a) / 86400000) * 10) / 10;
}

// Short opaque row id. It is derived from the normalized company so the same company
// always gets the same id, but it does not spell the company name.
function makeKey(seed) {
  let h = 5381;
  const s = String(seed || '');
  for (let i = 0; i < s.length; i++) h = ((h * 33) ^ s.charCodeAt(i)) >>> 0;
  return `J${h.toString(36).toUpperCase().padStart(7, '0').slice(-6)}`;
}

function isPrefixKey(a, b) {
  if (!a || !b) return false;
  return a === b || a.startsWith(`${b}-`) || b.startsWith(`${a}-`);
}

function splitList(s) {
  return String(s || '').split(',').map((x) => x.trim()).filter(Boolean);
}

// ---------- 1. read a Gmail Trigger item (simple or full output) ----------

function firstAddress(field) {
  if (!field) return '';
  if (typeof field === 'string') {
    const m = field.match(/<([^>]+)>/);
    return (m ? m[1] : field).trim().toLowerCase();
  }
  if (field.value && field.value[0]) return String(field.value[0].address || '').toLowerCase();
  if (field.text) return firstAddress(field.text);
  return '';
}

function readEmail(raw) {
  const labels = raw.labelIds || raw.labels || [];
  const labelIds = labels.map((l) => (typeof l === 'string' ? l : l.id || l.name));
  const from = firstAddress(raw.from || raw.From);
  const to = firstAddress(raw.to || raw.To);
  const subject = String(raw.subject || raw.Subject || '').trim();
  const html = typeof raw.html === 'string' ? raw.html
    .replace(/<(style|script)[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&#39;|&apos;/g, "'").replace(/&quot;/g, '"') : '';
  const rawBody = String(raw.text || html || raw.snippet || '');
  // Link addresses are noise for the AI (Indeed puts ~300 characters of token in each one).
  const body = rawBody
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/https?:\/\/\S+/g, ' ')
    .replace(/\s+/g, ' ').trim();
  const date = formatDate(raw.date || raw.internalDate && new Date(Number(raw.internalDate)) || new Date());
  const direction = labelIds.includes('SENT') ? 'sent' : 'inbox';
  const companyHint = extractCompanyHint(subject, rawBody);
  const companyStrong = companyFromCmpLink(rawBody, typeof raw.html === 'string' ? raw.html : '');
  return { id: raw.id || '', threadId: raw.threadId || '', from, to, subject, body, date, direction, companyHint, companyStrong };
}

// Indeed links the company name to its company page ("/cmp/..."), in the HTML part
// of the email and sometimes in the text part. This is the most reliable source.
function companyFromCmpLink(rawText, rawHtml) {
  const skip = /\/(reviews|salaries|jobs|interviews|faq|photos|benefits|questions)(\/|\?|$)/i;
  const md = /\[([^\]]{2,60})\]\((https?:\/\/[^)\s]*\/cmp\/[^)\s]*)\)/gi;
  let m;
  while ((m = md.exec(rawText))) if (!skip.test(m[2])) return m[1].trim();
  const re = /<a\b[^>]*href="(https?:\/\/[^"]*\/cmp\/[^"]*)"[^>]*>([\s\S]{1,200}?)<\/a>/gi;
  while ((m = re.exec(rawHtml))) {
    if (skip.test(m[1])) continue;
    const t = m[2].replace(/<[^>]+>/g, ' ').replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/\s+/g, ' ').trim();
    if (t && t.length <= 60 && !/\d[\d.,\s]*\s*(avis|reviews?)|^\d/.test(t)) return t;
  }
  return '';
}

// Use the rules-based company when it is certain, or when the AI gave nothing or
// something that is clearly not a company ("été envoyée", "Your application"...).
function chooseCompany(aiCompany, email) {
  if (email.companyStrong) return email.companyStrong;
  const ai = String(aiCompany || '').trim();
  const junk = /^(ete|a-ete|envoy|sent|candidature|application|votre|your|thank|merci|indeed|linkedin|bonne|good)(-|$)/;
  if (ai && !junk.test(normalizeCompany(ai))) return ai;
  return email.companyHint || ai;
}

// Company name found by plain rules, used when the AI returns none.
function extractCompanyHint(subject, rawBody) {
  const stop = '[^\\n.,!|:;()\\[\\]<>]{2,60}';
  // Indeed: "[Medeclipse](http://ma.indeed.com/cmp/Medeclipse?...)"
  let m = rawBody.match(/\[([^\]]{2,60})\]\(https?:\/\/[^)\s]*\/cmp\/[^)\s]*\)/i);
  if (m) return m[1].trim();
  const text = `${subject}\n${rawBody.replace(/\[([^\]]*)\]\([^)]*\)/g, '$1').replace(/https?:\/\/\S+/g, ' ')}`;
  const patterns = [
    new RegExp(`application (?:was )?sent to (${stop})`, 'i'),
    new RegExp(`(?:ont|a) (?:été|ete) envoy(?:é|e)s? (?:à|a) (${stop})`, 'i'),
    new RegExp(`envoy(?:é|e)s? (?:à|a) (${stop})`, 'i'),
    new RegExp(`thank you for applying (?:to|at|with) (${stop})`, 'i'),
    new RegExp(`merci d'avoir postul(?:é|e) (?:chez|à|a) (${stop})`, 'i'),
    new RegExp(`your application (?:to|at|with) (${stop})`, 'i'),
    new RegExp(`votre candidature (?:chez|à|a|pour) (${stop})`, 'i'),
  ];
  for (const re of patterns) {
    const hit = text.match(re);
    if (hit) return hit[1].replace(/\s+(test|position|role|job)\s*$/i, '').trim();
  }
  return '';
}

// ---------- 2. cheap filter before calling the LLM ----------

const ALERT_SENDERS = /(jobalerts?-noreply|jobs-listings|alert@indeed|alerts?@|noreply@glassdoor|digest|newsletter|news@|marketing@)/i;
const ALERT_SUBJECTS = /(job alert|jobs? for you|new jobs|recommended jobs|jobs you may|people are looking|top job picks|alerte emploi|offres? (d'emploi )?recommand|nouvelles offres|weekly digest|is hiring|are hiring|who viewed your profile|new message from linkedin|your network)/i;
const JOB_WORDS = /(applica|applied|apply|candidat|postul|interview|entretien|unfortunately|malheureusement|regret|not (be )?moving forward|next steps|offer letter|job offer|offre d'emploi|proposition|recruit|recrut|position|poste|hiring|assessment|coding (test|challenge)|test technique|thank you for (your )?(interest|applying)|merci (pour|de) votre|cv|resume|r[ée]sum[ée])/i;

function isJobCandidate(email) {
  const text = `${email.subject} ${email.body.slice(0, 1500)}`;
  if (email.direction === 'inbox') {
    if (ALERT_SENDERS.test(email.from) && !/application|candidature/i.test(email.subject)) return false;
    if (ALERT_SUBJECTS.test(email.subject)) return false;
  }
  return JOB_WORDS.test(text);
}

// ---------- 3. LLM request + response ----------

const LLM_SYSTEM_PROMPT = [
  'You classify emails from a job seeker\'s mailbox. Emails may be in English or French.',
  'Reply with JSON only: {"is_job_related": boolean, "status": string, "company": string, "role": string, "location": string, "work_mode": string, "job_url": string}.',
  'status must be one of:',
  '- "applied": confirmation that the candidate applied (e.g. "Your application was sent to X", "Thank you for applying"), or an email the candidate SENT to apply for a job.',
  '- "assessment": invitation to a test, coding challenge or questionnaire.',
  '- "interview": invitation to schedule or attend an interview / call.',
  '- "rejected": the company is not moving forward.',
  '- "offer": a job offer.',
  '- "other_reply": a human reply from a recruiter or company that is none of the above.',
  '- "viewed": an automatic notice that the application was viewed/seen by the company (e.g. "Your application was viewed by X").',
  '- "followup": an email the candidate SENT that is not an application (thank-you, scheduling reply...).',
  '- "not_job": job alerts, newsletters, ads, anything not about a specific application.',
  'company is the hiring company (not LinkedIn/Indeed/Workday/Greenhouse). role is the job title if stated, else "". job_url only if present, else "".',
  'location is the city, region, country or address of the job if stated (e.g. "Casablanca, Maroc"), else "". work_mode is "remote", "hybrid" or "on-site" if stated (Télétravail = remote), else "".',
].join('\n');

function buildLlmBody(email, model) {
  const user = [
    `Direction: ${email.direction === 'sent' ? 'SENT by the candidate' : 'RECEIVED by the candidate'}`,
    `From: ${email.from}`,
    `To: ${email.to}`,
    `Subject: ${email.subject}`,
    `Body: ${email.body.slice(0, 3000)}`,
  ].join('\n');
  return {
    model,
    temperature: 0,
    response_format: { type: 'json_object' },
    messages: [
      { role: 'system', content: LLM_SYSTEM_PROMPT },
      { role: 'user', content: user },
    ],
  };
}

function parseLlmResponse(response) {
  // Fail loudly on API errors (wrong key, model, URL) so the n8n execution
  // turns red and can be retried, instead of silently losing the email.
  if (!response || response.error || (!response.choices && !response.message && typeof response !== 'string')) {
    const detail = response && response.error ? JSON.stringify(response.error).slice(0, 300) : JSON.stringify(response).slice(0, 300);
    throw new Error(`AI request failed or returned an unexpected response: ${detail}`);
  }
  let content = '';
  if (response && response.choices && response.choices[0]) {
    content = response.choices[0].message ? response.choices[0].message.content : response.choices[0].text;
  } else if (response && response.message && response.message.content) {
    content = response.message.content; // native Ollama /api/chat
  } else if (typeof response === 'string') {
    content = response;
  }
  const match = String(content || '').match(/\{[\s\S]*\}/);
  if (!match) return { is_job_related: false, status: 'not_job', company: '', role: '', location: '', work_mode: '', job_url: '' };
  let parsed;
  try { parsed = JSON.parse(match[0]); } catch (e) { parsed = {}; }
  const status = String(parsed.status || 'not_job').toLowerCase().trim();
  return {
    is_job_related: parsed.is_job_related !== false && status !== 'not_job',
    status,
    company: String(parsed.company || '').trim(),
    role: String(parsed.role || '').trim(),
    location: String(parsed.location || '').trim(),
    work_mode: normalizeWorkMode(parsed.work_mode),
    job_url: String(parsed.job_url || '').trim(),
  };
}

function normalizeWorkMode(v) {
  const s = String(v || '').toLowerCase();
  if (/remote|t[ée]l[ée]travail|distance/.test(s)) return 'remote';
  if (/hybrid|hybride/.test(s)) return 'hybrid';
  if (/on-?site|sur ?site|pr[ée]sentiel|office/.test(s)) return 'on-site';
  return '';
}

// The person or company that wrote to you (or that you wrote to), if it is not a robot.
function contactEmail(email) {
  const addr = email.direction === 'sent' ? email.to : email.from;
  if (!addr) return '';
  if (/(no-?reply|do-?not-?reply|notification|mailer|bounce|indeed|linkedin|workday|greenhouse|lever\.co|smartrecruiters|jobs?@|alerts?@|careers?@)/i.test(addr)) return '';
  return addr;
}

function sourceFromEmail(email) {
  const f = email.from;
  if (email.direction === 'sent') return 'Email (sent)';
  if (/linkedin/.test(f)) return 'LinkedIn';
  if (/indeed/.test(f)) return 'Indeed';
  if (/workday|myworkday/.test(f)) return 'Workday';
  if (/greenhouse/.test(f)) return 'Greenhouse';
  if (/lever\.co/.test(f)) return 'Lever';
  if (/smartrecruiters/.test(f)) return 'SmartRecruiters';
  return 'Email';
}

// One "update" = one classified email (or one bookmarklet capture).
function toUpdate(email, cls) {
  return {
    is_job_related: cls.is_job_related,
    status: cls.status,
    company: chooseCompany(cls.company, email),
    role: cls.role,
    location: cls.location || '',
    work_mode: cls.work_mode || '',
    contact_email: contactEmail(email),
    job_url: cls.job_url,
    source: sourceFromEmail(email),
    date: email.date,
    subject: email.subject,
    threadId: email.threadId,
    direction: email.direction,
  };
}

// ---------- 4. merge updates into the sheet rows ----------

function emptyRow() {
  const row = {};
  for (const c of SHEET_COLUMNS) row[c] = '';
  return row;
}

function cleanRow(r) {
  const row = emptyRow();
  for (const c of SHEET_COLUMNS) if (r[c] !== undefined && r[c] !== null) row[c] = String(r[c]);
  return row;
}

// existingRows: rows read from the sheet. updates: list of toUpdate() results.
// Returns only the rows that changed, ready for "Append or Update" on column "key".
function mergeUpdates(existingRows, updates) {
  const rows = existingRows.filter((r) => r && r.key).map(cleanRow);
  const byKey = new Map(rows.map((r) => [r.key, r]));
  // Rows are matched by company name (normalized), not by the opaque key.
  const byCompany = new Map();
  const isUnknownRow = (r) => /^unknown-/.test(r.key);
  for (const r of rows) {
    const c = isUnknownRow(r) ? '' : normalizeCompany(r.company);
    if (c && !byCompany.has(c)) byCompany.set(c, r);
  }
  const byThread = new Map();
  for (const r of rows) for (const t of splitList(r.thread_ids)) byThread.set(t, r);
  const changed = new Set();

  const sorted = updates
    .filter((u) => u && u.is_job_related && u.status && u.status !== 'not_job')
    .sort((a, b) => String(a.date).localeCompare(String(b.date)));

  for (const u of sorted) {
    let key = normalizeCompany(u.company);
    // Company first. Gmail can group notifications for different companies
    // into one thread, so the thread is only used when the company is unknown
    // or when one name is a shorter form of the other ("stark" / "stark-industries").
    let row = key ? (byCompany.get(key) || byKey.get(key)) : undefined;
    const threadRow = u.threadId ? byThread.get(u.threadId) : undefined;
    if (!row && threadRow && (!key || isPrefixKey(key, isUnknownRow(threadRow) ? '' : normalizeCompany(threadRow.company)))) row = threadRow;
    let companyMissing = false;
    if (!row && !key) {
      // Never drop an application silently: keep it as a row the user can fix by hand.
      if (u.status === 'followup' || u.status === 'viewed') continue;
      key = `unknown-${String(u.threadId || normalizeCompany(u.subject) || u.date).slice(0, 24)}`;
      row = byKey.get(key);
      companyMissing = true;
      if (row) companyMissing = false; // already created earlier: just update it
    }

    if (u.status === 'followup' || u.status === 'viewed') {
      if (!row) continue;
    } else if (!row) {
      row = emptyRow();
      if (companyMissing) {
        row.key = key;
      } else {
        let k = makeKey(key);
        for (let n = 2; byKey.has(k); n++) k = makeKey(`${key}#${n}`); // different company, same id: pick another
        row.key = k;
      }
      row.company = u.company || (companyMissing ? '(not detected)' : '');
      row.role = u.role;
      row.source = u.source;
      row.job_url = u.job_url;
      if (u.status === 'applied') {
        row.applied_at = u.date;
        row.status = STATUS_LABELS.applied;
        if (companyMissing) row.notes = 'Company not detected: please edit company and key';
      } else {
        row.notes = companyMissing
          ? 'Company not detected, and no application was tracked'
          : 'Reply received, but no application was tracked';
      }
      rows.push(row);
      byKey.set(row.key, row);
      if (!companyMissing && key) byCompany.set(key, row);
    }

    if (!row.role && u.role) row.role = u.role;
    if (!row.location && u.location) row.location = u.location;
    if (!row.work_mode && u.work_mode) row.work_mode = u.work_mode;
    if (!row.contact_email && u.contact_email) row.contact_email = u.contact_email;
    if (!row.job_url && u.job_url) row.job_url = u.job_url;
    if (!row.source && u.source) row.source = u.source;
    if (u.notes && !String(row.notes).includes(u.notes)) row.notes = row.notes ? `${row.notes}; ${u.notes}` : u.notes;

    if (u.status === 'applied') {
      if (!row.applied_at) row.applied_at = u.date;
      if (!row.status || row.status === 'Ghosted') row.status = STATUS_LABELS.applied;
    } else if (u.status !== 'followup' && u.status !== 'viewed' && u.direction === 'inbox') {
      if (!row.first_reply_at) {
        row.first_reply_at = u.date;
        row.reply_days = row.applied_at ? String(daysBetween(row.applied_at, u.date)) : '';
      }
      if (u.status === 'other_reply') {
        if (!row.status || row.status === 'Applied' || row.status === 'Ghosted') row.status = STATUS_LABELS.other_reply;
      } else if (STATUS_LABELS[u.status]) {
        row.status = STATUS_LABELS[u.status];
      }
    }

    if (u.threadId) {
      const threads = splitList(row.thread_ids);
      if (!threads.includes(u.threadId)) threads.push(u.threadId);
      row.thread_ids = threads.join(',');
      byThread.set(u.threadId, row);
    }
    row.last_update = u.date;
    row.last_subject = u.subject;
    changed.add(row);
  }
  return [...changed];
}

// ---------- 5. daily ghost check ----------

function findGhosted(existingRows, now, ghostDays) {
  const out = [];
  for (const r of existingRows.filter((x) => x && x.key).map(cleanRow)) {
    if (r.status !== 'Applied' || r.first_reply_at || !r.applied_at) continue;
    const days = daysBetween(r.applied_at, now);
    if (days !== '' && days >= ghostDays) {
      r.status = 'Ghosted';
      r.notes = `No reply after ${Math.floor(days)} days`;
      r.last_update = formatDate(now);
      out.push(r);
    }
  }
  return out;
}

// ---------- 6. bookmarklet capture ----------

function captureToUpdate(query, secret, now) {
  if (!secret || query.token !== secret) throw new Error('Invalid or missing token');
  const title = String(query.title || '').trim();
  let company = String(query.company || '').trim();
  let role = String(query.role || '').trim();
  // Typical page titles: "Data Analyst - Acme | LinkedIn", "Data Analyst at Acme"
  if ((!company || !role) && title) {
    const cleaned = title.replace(/\s*[|–—-]\s*(linkedin|indeed|glassdoor|careers?|jobs?)\s*$/i, '');
    const m = cleaned.match(/^(.+?)\s+(?:at|chez|@|-|–|—|\|)\s+(.+)$/i);
    if (m) {
      if (!role) role = m[1].trim();
      if (!company) company = m[2].trim();
    } else if (!role) {
      role = cleaned;
    }
  }
  let host = '';
  try { host = new URL(query.url).hostname.replace(/^www\./, ''); } catch (e) { /* ignore */ }
  if (!company && host) company = host.split('.').slice(-2, -1)[0] || host;
  const tool = query.via === 'extension' ? 'Extension' : 'Bookmarklet';
  const field = (k, max) => String(query[k] || '').replace(/\s+/g, ' ').trim().slice(0, max || 200);
  const email = field('contact_email').toLowerCase();
  return {
    is_job_related: true,
    status: 'applied',
    company,
    role,
    location: field('location'),
    work_mode: normalizeWorkMode(field('work_mode')),
    contact_email: /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) ? email : '',
    notes: field('notes', 500),
    job_url: String(query.url || ''),
    source: host ? `${tool} (${host})` : tool,
    date: formatDate(now),
    subject: `(saved with ${tool.toLowerCase()})`,
    threadId: '',
    direction: 'inbox',
  };
}

// @export -- everything below is only for Node tests, not copied into n8n
module.exports = {
  extractCompanyHint, companyFromCmpLink, chooseCompany, makeKey, contactEmail, normalizeWorkMode, SHEET_COLUMNS, normalizeCompany, formatDate, parseDate, daysBetween,
  readEmail, isJobCandidate, buildLlmBody, parseLlmResponse, toUpdate,
  mergeUpdates, findGhosted, captureToUpdate,
};
