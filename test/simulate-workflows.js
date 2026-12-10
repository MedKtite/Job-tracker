// Runs the Code nodes from the generated workflow JSON files, in order,
// with fake n8n globals ($input, $). Checks that the embedded code works.
// Usage:  node test/simulate-workflows.js   (run "node build.js" first)
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const load = (f) => JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'workflows', f), 'utf8'));
const cfg = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'config.json'), 'utf8'));

function runCode(wf, nodeName, inputItems, outputsByNode) {
  const node = wf.nodes.find((n) => n.name === nodeName);
  assert.ok(node, `node ${nodeName} exists`);
  const $input = { all: () => inputItems, first: () => inputItems[0] };
  const $ = (name) => ({ all: () => outputsByNode[name], first: () => outputsByNode[name][0] });
  const fn = new Function('$input', '$', node.parameters.jsCode);
  const out = fn($input, $);
  assert.ok(Array.isArray(out), `${nodeName} returns an array`);
  for (const item of out) assert.ok(item && typeof item.json === 'object', `${nodeName} returns {json} items`);
  return out;
}

const j = (arr) => arr.map((json) => ({ json }));
const mail = (o) => ({ id: o.id, threadId: o.id, labelIds: ['INBOX'], from: { value: [{ address: o.from }] }, subject: o.subject, text: o.text, date: o.date });

// --- workflow 1 ---
const wf1 = load('1-gmail-tracker.json');
const outs = {};
outs['Filter Job Emails'] = runCode(wf1, 'Filter Job Emails', j([
  mail({ id: '1', from: 'jobs-noreply@linkedin.com', subject: 'Your application was sent to Acme', text: 'Your application was sent to Acme', date: '2026-11-01T09:00:00Z' }),
  mail({ id: '2', from: 'jobalerts-noreply@linkedin.com', subject: 'New jobs for you', text: 'apply', date: '2026-11-01T09:00:00Z' }),
]), outs);
assert.equal(outs['Filter Job Emails'].length, 1, 'job alert filtered out');
assert.equal(outs['Filter Job Emails'][0].json.llmBody.model, cfg.llmModel);

// Fake HTTP response from the LLM
const llmOut = j([{ choices: [{ message: { content: '{"is_job_related":true,"status":"applied","company":"Acme","role":"Analyst","job_url":""}' } }] }]);
outs['Parse Classification'] = runCode(wf1, 'Parse Classification', llmOut, outs);
assert.equal(outs['Parse Classification'][0].json.status, 'applied');

const merged = runCode(wf1, 'Merge Into Rows', j([{}]), outs); // empty sheet
assert.equal(merged.length, 1);
assert.match(merged[0].json.key, /^J[0-9A-Z]{6}$/); assert.equal(merged[0].json.company, 'Acme');
assert.equal(merged[0].json.status, 'Applied');

// --- workflow 2 ---
const wf2 = load('2-daily-ghost-check.json');
const ghosts = runCode(wf2, 'Find Ghosted', j([{ key: 'acme', status: 'Applied', applied_at: '2020-01-01 09:00', row_number: 2 }]), {});
assert.equal(ghosts.length, 1);
assert.equal(ghosts[0].json.status, 'Ghosted');

// --- workflow 3 ---
const wf3 = load('3-bookmarklet-capture.json');
const outs3 = {};
outs3['Validate Capture'] = runCode(wf3, 'Validate Capture', j([{ query: { token: cfg.captureSecret, title: 'Backend Engineer - Hooli | LinkedIn', url: 'https://www.linkedin.com/jobs/view/9' } }]), outs3);
const rows3 = runCode(wf3, 'Merge Into Rows', j([{ key: 'acme', company: 'Acme', status: 'Applied', row_number: 2 }]), outs3);
assert.equal(rows3[0].json.company, 'Hooli'); assert.match(rows3[0].json.key, /^J[0-9A-Z]{6}$/);
assert.throws(() => runCode(wf3, 'Validate Capture', j([{ query: { token: 'wrong' } }]), {}));

// --- workflow 4 ---
const wf4 = load('4-job-search-telegram.json');
const o4 = {};
o4['Build Search'] = runCode(wf4, 'Build Search', j([{}]), o4);
assert.ok(cfg.jobSearch.queries.includes(o4['Build Search'][0].json.query));
o4['Search Jobs'] = j([{ status: 'OK', data: [
  { job_id: 'x1', job_title: 'Full Stack Developer', employer_name: 'Acme', job_publisher: 'LinkedIn', job_apply_link: 'https://linkedin.com/jobs/view/1', job_city: 'Rabat' },
  { job_id: 'x2', job_title: 'Seen Already', employer_name: 'Globex', job_publisher: 'Indeed', job_apply_link: 'https://indeed.com/2' },
] }]);
o4['Pick New Jobs'] = runCode(wf4, 'Pick New Jobs', j([{ job_id: 'x2', title: 'Seen Already', company: 'Globex' }]), o4);
assert.equal(o4['Pick New Jobs'][0].json.jobs.length, 1);
assert.equal(runCode(wf4, 'Pick New Jobs', j([{ job_id: 'x1' }, { job_id: 'x2' }]), o4).length, 0, 'nothing new -> stop');
o4['Apply Scores'] = runCode(wf4, 'Apply Scores', j([{ choices: [{ message: { content: '{"scores":[{"i":0,"score":8,"reason":"good"}]}' } }] }]), o4);
assert.equal(o4['Apply Scores'][0].json.notified, 'yes');
const msgs = runCode(wf4, 'Messages to Send', j([{}]), o4);
assert.match(msgs[0].json.text, /Full Stack Developer/);
assert.equal(wf4.nodes.find((n) => n.name === 'Send to Telegram').parameters.chatId, String(cfg.jobSearch.telegramChatId));

// --- structure checks ---
for (const wf of [wf1, wf2, wf3, wf4]) {
  const names = new Set(wf.nodes.map((n) => n.name));
  for (const [from, c] of Object.entries(wf.connections)) {
    assert.ok(names.has(from), `${wf.name}: connection from unknown node ${from}`);
    for (const t of c.main[0]) assert.ok(names.has(t.node), `${wf.name}: connection to unknown node ${t.node}`);
  }
}

// bookmarklet must be valid JavaScript
const bm = fs.readFileSync(path.join(__dirname, '..', 'bookmarklet.txt'), 'utf8').trim();
new Function(bm.replace(/^javascript:/, ''));

console.log('All workflow simulations passed.');
