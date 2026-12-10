// Builds the n8n workflow files from src/lib.js and config.json.
// Usage:  node build.js
// Output: workflows/*.json (import into n8n) and bookmarklet.txt
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const root = __dirname;
const configPath = path.join(root, 'config.json');
if (!fs.existsSync(configPath)) {
  const example = JSON.parse(fs.readFileSync(path.join(root, 'config.example.json'), 'utf8'));
  example.captureSecret = crypto.randomBytes(18).toString('base64url');
  fs.writeFileSync(configPath, JSON.stringify(example, null, 2) + '\n');
  console.log('Created config.json (with a random captureSecret). Edit it, then run again.');
}
const cfg = JSON.parse(fs.readFileSync(configPath, 'utf8'));
if (!cfg.captureSecret || cfg.captureSecret === 'CHANGE_ME') {
  throw new Error('Set captureSecret in config.json to a random value.');
}

const libSource = fs.readFileSync(path.join(root, 'src', 'lib.js'), 'utf8');
const marker = libSource.indexOf('// @export');
if (marker < 0) throw new Error('src/lib.js is missing the "// @export" marker');
const LIB = libSource.slice(0, marker).trim();

const id = (seed) => {
  const h = crypto.createHash('sha1').update(seed).digest('hex');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-a${h.slice(17, 20)}-${h.slice(20, 32)}`;
};

const code = (wf, name, glue, pos) => ({
  id: id(`${wf}/${name}`), name, type: 'n8n-nodes-base.code', typeVersion: 2, position: pos,
  parameters: { jsCode: `${LIB}\n\n// ---------- node-specific code ----------\n${glue.trim()}\n` },
});

const sheetRef = {
  documentId: { __rl: true, mode: 'url', value: cfg.sheetUrl },
  sheetName: { __rl: true, mode: 'name', value: cfg.sheetTab },
};

const readSheet = (wf, pos) => ({
  id: id(`${wf}/Read Sheet`), name: 'Read Sheet', type: 'n8n-nodes-base.googleSheets', typeVersion: 4.5, position: pos,
  alwaysOutputData: true, executeOnce: true,
  parameters: { operation: 'read', ...sheetRef, options: {} },
});

const writeSheet = (wf, pos) => ({
  id: id(`${wf}/Write Sheet`), name: 'Write Sheet', type: 'n8n-nodes-base.googleSheets', typeVersion: 4.5, position: pos,
  parameters: {
    operation: 'appendOrUpdate', ...sheetRef,
    columns: { mappingMode: 'autoMapInputData', value: {}, matchingColumns: ['key'], schema: [] },
    options: { cellFormat: 'RAW' },
  },
});

const link = (...names) => {
  const c = {};
  for (let i = 0; i < names.length - 1; i++) {
    const targets = Array.isArray(names[i + 1]) ? names[i + 1] : [names[i + 1]];
    for (const from of Array.isArray(names[i]) ? names[i] : [names[i]]) {
      c[from] = c[from] || { main: [[]] };
      for (const t of targets) c[from].main[0].push({ node: t, type: 'main', index: 0 });
    }
  }
  return c;
};

const workflow = (name, nodes, connections) => ({
  name, nodes, connections, active: false, pinData: {},
  settings: { executionOrder: 'v1', timezone: 'DEFAULT' },
  meta: { templateCredsSetupCompleted: false },
});

// ---------- 1. Gmail tracker ----------
const W1 = 'gmail-tracker';
const gmailTrigger = (name, label, y) => ({
  id: id(`${W1}/${name}`), name, type: 'n8n-nodes-base.gmailTrigger', typeVersion: 1.2, position: [0, y],
  parameters: {
    pollTimes: { item: [{ mode: 'everyX', value: cfg.pollMinutes, unit: 'minutes' }] },
    simple: false, filters: { labelIds: [label] }, options: {},
  },
});

const wf1 = workflow('Job Tracker - Gmail', [
  gmailTrigger('Gmail Inbox', 'INBOX', 0),
  gmailTrigger('Gmail Sent', 'SENT', 200),
  code(W1, 'Filter Job Emails', `
const LLM_MODEL = ${JSON.stringify(cfg.llmModel)};
const out = [];
for (const item of $input.all()) {
  const email = readEmail(item.json);
  if (isJobCandidate(email)) out.push({ json: { email, llmBody: buildLlmBody(email, LLM_MODEL) } });
}
return out;`, [240, 100]),
  {
    id: id(`${W1}/Classify with AI`), name: 'Classify with AI', type: 'n8n-nodes-base.httpRequest', typeVersion: 4.2,
    position: [480, 100], retryOnFail: true, maxTries: 3, waitBetweenTries: 5000,
    parameters: {
      method: 'POST', url: cfg.llmUrl,
      authentication: 'predefinedCredentialType', nodeCredentialType: 'openRouterApi',
      sendBody: true, specifyBody: 'json', jsonBody: '={{ JSON.stringify($json.llmBody) }}',
      options: { timeout: 60000 },
    },
  },
  code(W1, 'Parse Classification', `
const emails = $('Filter Job Emails').all();
return $input.all().map((item, i) => ({
  json: toUpdate(emails[i].json.email, parseLlmResponse(item.json)),
}));`, [720, 100]),
  readSheet(W1, [960, 100]),
  code(W1, 'Merge Into Rows', `
const updates = $('Parse Classification').all().map((i) => i.json);
const rows = $input.all().map((i) => i.json);
return mergeUpdates(rows, updates).map((json) => ({ json }));`, [1200, 100]),
  writeSheet(W1, [1440, 100]),
], link(['Gmail Inbox', 'Gmail Sent'], 'Filter Job Emails', 'Classify with AI', 'Parse Classification', 'Read Sheet', 'Merge Into Rows', 'Write Sheet'));

// ---------- 2. Daily ghost check ----------
const W2 = 'ghost-check';
const wf2 = workflow('Job Tracker - Daily Ghost Check', [
  {
    id: id(`${W2}/Every Day 9am`), name: 'Every Day 9am', type: 'n8n-nodes-base.scheduleTrigger', typeVersion: 1.2,
    position: [0, 0], parameters: { rule: { interval: [{ field: 'cronExpression', expression: '0 9 * * *' }] } },
  },
  readSheet(W2, [240, 0]),
  code(W2, 'Find Ghosted', `
const GHOST_DAYS = ${Number(cfg.ghostDays)};
const rows = $input.all().map((i) => i.json);
return findGhosted(rows, new Date(), GHOST_DAYS).map((json) => ({ json }));`, [480, 0]),
  writeSheet(W2, [720, 0]),
], link('Every Day 9am', 'Read Sheet', 'Find Ghosted', 'Write Sheet'));

// ---------- 3. Bookmarklet capture ----------
const W3 = 'manual-capture';
const wf3 = workflow('Job Tracker - Bookmarklet Capture', [
  {
    id: id(`${W3}/Webhook`), name: 'Webhook', type: 'n8n-nodes-base.webhook', typeVersion: 2, position: [0, 0],
    webhookId: id(`${W3}/webhookId`),
    parameters: { httpMethod: 'GET', path: 'job-capture', responseMode: 'responseNode', options: {} },
  },
  code(W3, 'Validate Capture', `
const SECRET = ${JSON.stringify(cfg.captureSecret)};
return [{ json: captureToUpdate($input.first().json.query || {}, SECRET, new Date()) }];`, [240, 0]),
  readSheet(W3, [480, 0]),
  code(W3, 'Merge Into Rows', `
const updates = $('Validate Capture').all().map((i) => i.json);
const rows = $input.all().map((i) => i.json);
return mergeUpdates(rows, updates).map((json) => ({ json }));`, [720, 0]),
  writeSheet(W3, [960, 0]),
  {
    id: id(`${W3}/Respond`), name: 'Respond', type: 'n8n-nodes-base.respondToWebhook', typeVersion: 1.1, position: [1200, 0],
    parameters: {
      respondWith: 'text',
      responseBody: "=Saved to your job tracker: {{ $('Validate Capture').first().json.company }} - {{ $('Validate Capture').first().json.role }}. You can close this window.",
      options: {},
    },
  },
], link('Webhook', 'Validate Capture', 'Read Sheet', 'Merge Into Rows', 'Write Sheet', 'Respond'));

// ---------- 4. Job search (JSearch) -> Telegram ----------
const JS = {
  queries: ['développeur full stack in Morocco'],
  country: 'ma',
  datePosted: 'today',
  publishers: ['LinkedIn', 'Indeed'],
  schedule: '0 8,13,18 * * *',
  timezone: 'Africa/Casablanca',
  profile: '',
  minScore: 6,
  maxPerRun: 10,
  telegramChatId: 'PASTE_CHAT_ID',
  ...(cfg.jobSearch || {}),
};
const runsPerDay = (String(JS.schedule).split(' ')[1] || '').split(',').length || 1;
const W4 = 'job-search';
const jobsSheet = (name, pos, extra) => ({
  id: id(`${W4}/${name}`), name, type: 'n8n-nodes-base.googleSheets', typeVersion: 4.5, position: pos, ...extra.node,
  parameters: {
    documentId: sheetRef.documentId,
    sheetName: { __rl: true, mode: 'name', value: 'Jobs' },
    ...extra.params,
  },
});
const wf4 = workflow('Job Tracker - Job Search to Telegram', [
  {
    id: id(`${W4}/Schedule`), name: 'Schedule', type: 'n8n-nodes-base.scheduleTrigger', typeVersion: 1.2,
    position: [0, 0], parameters: { rule: { interval: [{ field: 'cronExpression', expression: JS.schedule }] } },
  },
  code(W4, 'Build Search', `
const QUERIES = ${JSON.stringify(JS.queries)};
return [{ json: {
  query: pickQuery(QUERIES, new Date(), ${runsPerDay}),
  country: ${JSON.stringify(JS.country)},
  date_posted: ${JSON.stringify(JS.datePosted)},
} }];`, [220, 0]),
  {
    id: id(`${W4}/Search Jobs`), name: 'Search Jobs', type: 'n8n-nodes-base.httpRequest', typeVersion: 4.2,
    position: [440, 0], retryOnFail: true, maxTries: 2, waitBetweenTries: 5000,
    parameters: {
      method: 'GET', url: 'https://jsearch.p.rapidapi.com/search',
      authentication: 'genericCredentialType', genericAuthType: 'httpHeaderAuth',
      sendQuery: true, specifyQuery: 'keypair',
      queryParameters: { parameters: [
        { name: 'query', value: '={{ $json.query }}' },
        { name: 'country', value: '={{ $json.country }}' },
        { name: 'date_posted', value: '={{ $json.date_posted }}' },
        { name: 'page', value: '1' },
        { name: 'num_pages', value: '1' },
      ] },
      sendHeaders: true, specifyHeaders: 'keypair',
      headerParameters: { parameters: [{ name: 'x-rapidapi-host', value: 'jsearch.p.rapidapi.com' }] },
      options: { timeout: 60000 },
    },
  },
  jobsSheet('Read Seen Jobs', [660, 0], { node: { alwaysOutputData: true, executeOnce: true }, params: { operation: 'read', options: {} } }),
  code(W4, 'Pick New Jobs', `
const found = jobsFromJSearch($('Search Jobs').first().json, ${JSON.stringify(JS.publishers)});
const seen = $input.all().map((i) => i.json);
const jobs = newJobs(found, seen).slice(0, ${Number(JS.maxPerRun)});
if (!jobs.length) return [];
const PROFILE = ${JSON.stringify(JS.profile)};
return [{ json: { jobs, llmBody: buildScoreBody(jobs, PROFILE || 'No profile given: score every job 10.', ${JSON.stringify(cfg.llmModel)}) } }];`, [880, 0]),
  {
    id: id(`${W4}/Score with AI`), name: 'Score with AI', type: 'n8n-nodes-base.httpRequest', typeVersion: 4.2,
    position: [1100, 0], retryOnFail: true, maxTries: 2, waitBetweenTries: 5000, onError: 'continueRegularOutput',
    parameters: {
      method: 'POST', url: cfg.llmUrl,
      authentication: 'predefinedCredentialType', nodeCredentialType: 'openRouterApi',
      sendBody: true, specifyBody: 'json', jsonBody: '={{ JSON.stringify($json.llmBody) }}',
      options: { timeout: 90000 },
    },
  },
  code(W4, 'Apply Scores', `
const jobs = $('Pick New Jobs').first().json.jobs;
const scored = applyScores(jobs, ${JS.profile ? '$input.first().json' : 'null'}, ${Number(JS.minScore)});
return scored.map((j) => ({ json: jobRow(j, new Date()) }));`, [1320, 0]),
  jobsSheet('Save Jobs', [1540, 0], { node: {}, params: {
    operation: 'append',
    columns: { mappingMode: 'autoMapInputData', value: {}, matchingColumns: [], schema: [] },
    options: { cellFormat: 'RAW' },
  } }),
  code(W4, 'Messages to Send', `
return $('Apply Scores').all()
  .filter((i) => i.json.notified === 'yes')
  .map((i) => ({ json: { text: telegramText(i.json) } }));`, [1760, 0]),
  {
    id: id(`${W4}/Send to Telegram`), name: 'Send to Telegram', type: 'n8n-nodes-base.telegram', typeVersion: 1.2,
    position: [1980, 0], webhookId: id(`${W4}/telegram-webhook`),
    parameters: {
      chatId: String(JS.telegramChatId),
      text: '={{ $json.text }}',
      additionalFields: { appendAttribution: false, parse_mode: 'HTML', disable_web_page_preview: true },
    },
  },
], link('Schedule', 'Build Search', 'Search Jobs', 'Read Seen Jobs', 'Pick New Jobs', 'Score with AI', 'Apply Scores', 'Save Jobs', 'Messages to Send', 'Send to Telegram'));
wf4.settings.timezone = JS.timezone;

// ---------- write files ----------
const outDir = path.join(root, 'workflows');
fs.mkdirSync(outDir, { recursive: true });
const files = {
  '1-gmail-tracker.json': wf1,
  '2-daily-ghost-check.json': wf2,
  '3-bookmarklet-capture.json': wf3,
  '4-job-search-telegram.json': wf4,
};
for (const [file, wf] of Object.entries(files)) {
  fs.writeFileSync(path.join(outDir, file), JSON.stringify(wf, null, 2) + '\n');
  console.log(`wrote workflows/${file}`);
}

const webhookUrl = `${cfg.n8nBaseUrl.replace(/\/$/, '')}/webhook/job-capture`;
const bookmarklet = `javascript:(()=>{const u=new URL(${JSON.stringify(webhookUrl)});const q=u.searchParams;q.set('token',${JSON.stringify(cfg.captureSecret)});q.set('title',document.title);q.set('url',location.href);let c='';for(const s of document.querySelectorAll('script[type="application/ld+json"]')){try{const j=[].concat(JSON.parse(s.textContent));const p=j.find(x=>x&&x['@type']==='JobPosting');if(p){c=(p.hiringOrganization&&p.hiringOrganization.name)||'';if(p.title)q.set('role',p.title);break;}}catch(e){}}if(c)q.set('company',c);else{const h=document.querySelector('h1');if(h&&!q.get('role'))q.set('role',h.innerText.trim().slice(0,150));}window.open(u.toString(),'_blank','width=480,height=200');})();`;
fs.writeFileSync(path.join(root, 'bookmarklet.txt'), bookmarklet + '\n');
console.log('wrote bookmarklet.txt');
// Browser extension: first-run settings (contains the secret, git-ignored).
fs.writeFileSync(path.join(root, 'extension', 'defaults.json'), JSON.stringify({ webhookUrl, token: cfg.captureSecret, sheetUrl: cfg.sheetUrl }, null, 2) + '\n');
console.log('wrote extension/defaults.json');
if (cfg.sheetUrl.startsWith('PASTE_')) console.log('\nNote: sheetUrl is still a placeholder in config.json. Set it and run "node build.js" again.');
