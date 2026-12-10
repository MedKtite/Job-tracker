// Run with:  node test/run-tests.js
const assert = require('node:assert/strict');
const L = require('../src/lib.js');

let passed = 0;
function test(name, fn) {
  try { fn(); passed++; console.log(`  ok   ${name}`); }
  catch (e) { console.error(`  FAIL ${name}\n       ${e.message}`); process.exitCode = 1; }
}

// Gmail Trigger "full" output shape (simple: false)
const mail = (o) => ({
  id: o.id || 'm1', threadId: o.threadId || 't1', labelIds: o.labels || ['INBOX'],
  from: { value: [{ address: o.from, name: '' }], text: o.from },
  to: { value: [{ address: 'me@example.com' }], text: 'me@example.com' },
  subject: o.subject, text: o.text || '', date: o.date,
});
const llm = (obj) => ({ choices: [{ message: { content: JSON.stringify(obj) } }] });

const linkedinConfirm = mail({ id: 'a', threadId: 'ta', from: 'jobs-noreply@linkedin.com', subject: 'Your application was sent to Acme Inc.', text: 'Your application was sent to Acme Inc. Data Analyst', date: '2026-11-01T09:00:00Z' });
const indeedConfirm = mail({ id: 'b', threadId: 'tb', from: 'indeedapply@indeed.com', subject: 'Indeed Application: Backend Developer', text: 'Your application has been submitted to Globex SARL', date: '2026-11-02T10:00:00Z' });
const workdayConfirm = mail({ id: 'c', threadId: 'tc', from: 'initech@myworkday.com', subject: 'Thank you for applying to Initech', text: 'Thank you for your interest in the Product Designer position', date: '2026-11-03T11:00:00Z' });
const frenchReject = mail({ id: 'd', threadId: 'td', from: 'rh@globex.ma', subject: 'Votre candidature', text: 'Malheureusement, nous ne donnerons pas suite à votre candidature.', date: '2026-11-12T08:30:00Z' });
const interview = mail({ id: 'e', threadId: 'te', from: 'talent@acme.com', subject: 'Interview invitation - Data Analyst', text: 'We would like to schedule an interview with you.', date: '2026-11-06T15:00:00Z' });
const jobAlert = mail({ id: 'f', threadId: 'tf', from: 'jobalerts-noreply@linkedin.com', subject: '30+ new jobs for you: Data Analyst', text: 'Recommended jobs, apply now', date: '2026-11-04T07:00:00Z' });
const orphanReply = mail({ id: 'g', threadId: 'tg', from: 'hr@umbrella.com', subject: 'Re: your profile', text: 'We would like to schedule an interview for the position.', date: '2026-11-07T12:00:00Z' });
const sentApplication = mail({ id: 'h', threadId: 'th', labels: ['SENT'], from: 'me@example.com', subject: 'Candidature - Développeur Full Stack', text: 'Veuillez trouver ci-joint mon CV pour le poste.', date: '2026-11-05T09:00:00Z' });
const sentThreadReply = mail({ id: 'i', threadId: 'th', from: 'recrutement@stark.ma', subject: 'Re: Candidature - Développeur Full Stack', text: 'Merci pour votre candidature, pouvez-vous passer un entretien ?', date: '2026-11-09T09:00:00Z' });

console.log('helpers');
test('normalizeCompany strips suffixes, accents, punctuation', () => {
  assert.equal(L.normalizeCompany('ACME Inc.'), 'acme');
  assert.equal(L.normalizeCompany('Acme'), 'acme');
  assert.equal(L.normalizeCompany('Globex SARL'), 'globex');
  assert.equal(L.normalizeCompany('Société Générale Group'), 'societe-generale');
  assert.equal(L.normalizeCompany('The Boring Company'), 'boring');
});
test('daysBetween on stored dates', () => {
  assert.equal(L.daysBetween('2026-11-01 09:00', '2026-11-06 15:00'), 5.3);
});

console.log('readEmail / filter');
test('reads full Gmail output', () => {
  const e = L.readEmail(linkedinConfirm);
  assert.equal(e.from, 'jobs-noreply@linkedin.com');
  assert.equal(e.date, '2026-11-01 09:00');
  assert.equal(e.direction, 'inbox');
});
test('reads simple Gmail output', () => {
  const e = L.readEmail({ id: 'x', threadId: 'y', labels: [{ id: 'SENT', name: 'SENT' }], From: 'Me <ME@x.com>', Subject: 'CV', snippet: 'hello', internalDate: '1793955600000' });
  assert.equal(e.from, 'me@x.com');
  assert.equal(e.direction, 'sent');
  assert.equal(e.body, 'hello');
});
test('keeps confirmations, replies and sent applications', () => {
  for (const m of [linkedinConfirm, indeedConfirm, workdayConfirm, frenchReject, interview, orphanReply, sentApplication, sentThreadReply]) {
    assert.ok(L.isJobCandidate(L.readEmail(m)), m.subject);
  }
});
test('drops job alert digests', () => {
  assert.equal(L.isJobCandidate(L.readEmail(jobAlert)), false);
});

console.log('LLM parsing');
test('parses OpenAI-style JSON, with code fences', () => {
  const r = L.parseLlmResponse({ choices: [{ message: { content: '```json\n{"is_job_related":true,"status":"Interview","company":"Acme","role":"","job_url":""}\n```' } }] });
  assert.equal(r.status, 'interview');
  assert.equal(r.company, 'Acme');
});
test('garbage response becomes not_job', () => {
  assert.equal(L.parseLlmResponse({ choices: [{ message: { content: 'sorry' } }] }).is_job_related, false);
});
test('buildLlmBody truncates body', () => {
  const b = L.buildLlmBody({ ...L.readEmail(interview), body: 'x'.repeat(10000) }, 'm');
  assert.ok(b.messages[1].content.length < 3300);
});

console.log('merge');
const U = (m, cls) => L.toUpdate(L.readEmail(m), L.parseLlmResponse(llm(cls)));
const updates = [
  U(interview, { is_job_related: true, status: 'interview', company: 'Acme', role: '' }), // out of order on purpose
  U(linkedinConfirm, { is_job_related: true, status: 'applied', company: 'ACME Inc.', role: 'Data Analyst' }),
  U(indeedConfirm, { is_job_related: true, status: 'applied', company: 'Globex SARL', role: 'Backend Developer' }),
  U(workdayConfirm, { is_job_related: true, status: 'applied', company: 'Initech', role: 'Product Designer' }),
  U(frenchReject, { is_job_related: true, status: 'rejected', company: 'Globex', role: '' }),
  U(jobAlert, { is_job_related: false, status: 'not_job', company: '', role: '' }),
  U(orphanReply, { is_job_related: true, status: 'interview', company: 'Umbrella', role: '' }),
  U(sentApplication, { is_job_related: true, status: 'applied', company: 'Stark Industries', role: 'Développeur Full Stack' }),
  U(sentThreadReply, { is_job_related: true, status: 'interview', company: 'Stark', role: '' }),
];
const out = L.mergeUpdates([{}], updates); // [{}] = empty sheet read with alwaysOutputData
const byKey = Object.fromEntries(out.map((r) => [L.normalizeCompany(r.company), r])); // looked up by normalized company name

test('one row per company, no junk rows from empty sheet', () => {
  assert.deepEqual(Object.keys(byKey).sort(), ['acme', 'globex', 'initech', 'stark-industries', 'umbrella']);
});
test('applied then interview keeps applied_at and computes reply days', () => {
  assert.equal(byKey.acme.applied_at, '2026-11-01 09:00');
  assert.equal(byKey.acme.first_reply_at, '2026-11-06 15:00');
  assert.equal(byKey.acme.reply_days, '5.3');
  assert.equal(byKey.acme.status, 'Interview');
  assert.equal(byKey.acme.role, 'Data Analyst');
});
test('french rejection matches Globex SARL', () => {
  assert.equal(byKey.globex.status, 'Rejected');
  assert.equal(byKey.globex.reply_days, '9.9');
});
test('applied with no reply stays Applied', () => {
  assert.equal(byKey.initech.status, 'Applied');
  assert.equal(byKey.initech.first_reply_at, '');
});
test('reply without application is flagged', () => {
  assert.equal(byKey.umbrella.status, 'Interview');
  assert.equal(byKey.umbrella.applied_at, '');
  assert.match(byKey.umbrella.notes, /no application/);
});
test('reply in the same thread as a sent application matches it, even with a different company name', () => {
  assert.equal(byKey['stark-industries'].status, 'Interview');
  assert.equal(byKey['stark-industries'].reply_days, '4');
  assert.equal(byKey.stark, undefined);
});
test('second run does not overwrite applied_at / first_reply_at', () => {
  const later = L.mergeUpdates(out, [
    { ...updates[1], date: '2026-11-20 09:00' },
    U(mail({ id: 'z', threadId: 'tz', from: 'talent@acme.com', subject: 'Offer', text: 'offer', date: '2026-11-25T09:00:00Z' }), { is_job_related: true, status: 'offer', company: 'Acme' }),
  ]);
  assert.equal(later.length, 1);
  assert.equal(later[0].applied_at, '2026-11-01 09:00');
  assert.equal(later[0].first_reply_at, '2026-11-06 15:00');
  assert.equal(later[0].status, 'Offer');
});
test('sheet row_number column is dropped', () => {
  const r = L.mergeUpdates([{ row_number: 2, key: 'acme', company: 'Acme', status: 'Applied', applied_at: '2026-11-01 09:00' }], [updates[0]]);
  assert.equal(r[0].row_number, undefined);
  assert.deepEqual(Object.keys(r[0]), L.SHEET_COLUMNS);
});

test('same Gmail thread but different companies stays as 2 rows', () => {
  const r = L.mergeUpdates([{}], [
    U(mail({ id: 'n1', threadId: 'shared', from: 'indeedapply@indeed.com', subject: 'Indeed Application: Backend Developer', text: 'applied', date: '2026-11-01T09:00:00Z' }), { is_job_related: true, status: 'applied', company: 'Globex' }),
    U(mail({ id: 'n2', threadId: 'shared', from: 'indeedapply@indeed.com', subject: 'Indeed Application: Backend Developer', text: 'applied', date: '2026-11-01T10:00:00Z' }), { is_job_related: true, status: 'applied', company: 'Hooli' }),
  ]);
  assert.deepEqual(r.map((x) => L.normalizeCompany(x.company)).sort(), ['globex', 'hooli']);
});
test('"application viewed" does not count as a reply', () => {
  const r = L.mergeUpdates(out.filter((x) => L.normalizeCompany(x.company) === 'initech'), [
    U(mail({ id: 'v', threadId: 'tv', from: 'jobs-noreply@linkedin.com', subject: 'Your application was viewed by Initech', text: 'viewed', date: '2026-11-08T09:00:00Z' }), { is_job_related: true, status: 'viewed', company: 'Initech' }),
  ]);
  assert.equal(r[0].status, 'Applied');
  assert.equal(r[0].first_reply_at, '');
  assert.equal(r[0].last_subject, 'Your application was viewed by Initech');
});
test('HTML-only email body is read', () => {
  const e = L.readEmail({ id: 'h', threadId: 'h', labelIds: ['INBOX'], from: 'a@b.com', subject: 'Update on your application', html: '<style>p{}</style><p>Unfortunately&nbsp;we will not move forward.</p>', date: '2026-11-01T09:00:00Z' });
  assert.equal(e.body, 'Unfortunately we will not move forward.');
});
test('AI API errors throw instead of being silently dropped', () => {
  assert.throws(() => L.parseLlmResponse({ error: { message: 'Incorrect API key' } }), /AI request failed/);
  assert.throws(() => L.parseLlmResponse({}), /AI request failed/);
});

const indeedReal = {
  id: 'ind1', threadId: 'tind1', labelIds: ['INBOX'],
  from: { value: [{ address: 'indeedapply@indeed.com' }] },
  subject: 'Candidatures via Indeed : Développeur Full-Stack – Projets Publics & Privés',
  date: '2026-12-07T12:59:00Z',
  text: `Candidature envoyée

[Développeur Full-Stack – Projets Publics & Privés](https://apply.indeed.com/indeedapply/confirmemail/viewjob?iaUid=TESTUID&apiToken=TESTTOKEN&next=http%3A%2F%2Fma.indeed.com%2Fjob%2Fd)
[Medeclipse](http://ma.indeed.com/cmp/Medeclipse?campaignid=IAconfirm) - Remote

Les éléments suivants ont été envoyés à Medeclipse. Bonne chance !

Prochaines étapes
L'employeur ou l'annonceur peut vous contacter à propos de votre candidature.`,
};
test('real Indeed confirmation: company is found even when the AI returns none', () => {
  const e = L.readEmail(indeedReal);
  assert.equal(e.companyHint, 'Medeclipse');
  assert.ok(!/https?:|apiToken/.test(e.body), 'links are stripped from the AI text');
  const r = L.mergeUpdates([{}], [L.toUpdate(e, L.parseLlmResponse(llm({ is_job_related: true, status: 'applied', company: '', role: 'Développeur Full-Stack' })))]);
  assert.equal(r.length, 1);
  assert.equal(L.normalizeCompany(r[0].company), 'medeclipse');
  assert.equal(r[0].company, 'Medeclipse');
  assert.equal(r[0].status, 'Applied');
});
test('real Indeed email #2: company only in the HTML link, AI answers "été envoyée"', () => {
  const raw = {
    id: 'ind2', threadId: 'tind2', labelIds: ['INBOX'],
    from: { value: [{ address: 'indeedapply@indeed.com' }] },
    subject: 'Candidatures via Indeed : Développeur Full Stack Junior – SEO Technique (H/F) | Télétravail',
    date: '2026-12-07T14:25:17Z',
    text: 'Votre candidature a été envoyée. Bonne chance !\nSi vous constatez une erreur, merci de contacter Indeed <https://apply.indeed.com/indeedapply/confirmemail/contactus?iaUid=x&apiToken=y>',
    html: '<p><a href="http://ma.indeed.com/cmp/Tp-8f723eaf?campaignid=IAconfirm" style="text-decoration:underline;color:#2A2226;">majorel </a></p><a style="color:#2557a7;" href="http://ma.indeed.com/cmp/Tp-8f723eaf/reviews?campaignid=IAconfirm">51.640 avis</a>',
  };
  const e = L.readEmail(raw);
  assert.equal(e.companyStrong, 'majorel');
  const u = L.toUpdate(e, L.parseLlmResponse(llm({ is_job_related: true, status: 'applied', company: 'été envoyée', role: 'Développeur Full Stack Junior' })));
  assert.equal(u.company, 'majorel');
  const r = L.mergeUpdates([{}], [u]);
  assert.equal(L.normalizeCompany(r[0].company), 'majorel');
});
test('a sensible AI company is kept when there is no certain link', () => {
  const e = L.readEmail(mail({ id: 'k1', threadId: 'tk1', from: 'jobs-noreply@linkedin.com', subject: 'Your application was sent to Globex Corp', text: 'x', date: '2026-12-07T10:00:00Z' }));
  assert.equal(L.chooseCompany('Globex Corporation', e), 'Globex Corporation');
  assert.equal(L.chooseCompany('Your application', e), 'Globex Corp');
  assert.equal(L.chooseCompany('', e), 'Globex Corp');
});
test('company hint patterns', () => {
  assert.equal(L.extractCompanyHint('Your application was sent to Globex Corp', ''), 'Globex Corp');
  assert.equal(L.extractCompanyHint('x', 'Les éléments suivants ont été envoyés à Medeclipse. Bonne chance'), 'Medeclipse');
  assert.equal(L.extractCompanyHint('Thank you for applying to Initech', ''), 'Initech');
  assert.equal(L.extractCompanyHint('Hello', 'nothing here'), '');
});
test('an application with no company anywhere is kept as a flagged row, not dropped', () => {
  const e = L.readEmail(mail({ id: 'u1', threadId: 'tu1', from: 'noreply@jobs.example', subject: 'Application received', text: 'We received your application', date: '2026-12-07T10:00:00Z' }));
  const r = L.mergeUpdates([{}], [L.toUpdate(e, L.parseLlmResponse(llm({ is_job_related: true, status: 'applied', company: '', role: 'Analyst' })))]);
  assert.equal(r.length, 1);
  assert.equal(r[0].key, 'unknown-tu1');
  assert.equal(r[0].company, '(not detected)');
  assert.match(r[0].notes, /Company not detected/);
});

test('keys are opaque ids that do not contain the company name', () => {
  for (const r of out) {
    if (/^unknown-/.test(r.key)) continue;
    assert.match(r.key, /^J[0-9A-Z]{6}$/);
    assert.ok(!r.key.toLowerCase().includes(L.normalizeCompany(r.company).slice(0, 4)), r.key + ' leaks ' + r.company);
  }
  assert.equal(new Set(out.map((r) => r.key)).size, out.length, 'keys are unique');
  assert.equal(L.makeKey('acme'), L.makeKey('acme'), 'same company gives the same key');
});
test('rows are matched by company name, so an older row with a readable key still works', () => {
  const r = L.mergeUpdates([{ key: 'acme', company: 'Acme', status: 'Applied', applied_at: '2026-11-01 09:00' }], [updates[0]]);
  assert.equal(r.length, 1);
  assert.equal(r[0].key, 'acme');
  assert.equal(r[0].status, 'Interview');
});
test('location, work mode and contact email are filled in and never overwritten', () => {
  const e1 = L.readEmail(mail({ id: 'l1', threadId: 'tl1', from: 'indeedapply@indeed.com', subject: 'Candidatures via Indeed : Dev | Télétravail', text: 'candidature envoyée', date: '2026-12-01T10:00:00Z' }));
  const u1 = L.toUpdate(e1, L.parseLlmResponse(llm({ is_job_related: true, status: 'applied', company: 'Wayne Tech', role: 'Dev', location: 'Casablanca, Maroc', work_mode: 'Télétravail' })));
  assert.equal(u1.work_mode, 'remote');
  assert.equal(u1.contact_email, '');
  const e2 = L.readEmail(mail({ id: 'l2', threadId: 'tl2', from: 'sara.benali@waynetech.com', subject: 'Votre candidature', text: 'Nous souhaitons un entretien', date: '2026-12-03T10:00:00Z' }));
  const u2 = L.toUpdate(e2, L.parseLlmResponse(llm({ is_job_related: true, status: 'interview', company: 'Wayne Tech', location: 'Rabat' })));
  assert.equal(u2.contact_email, 'sara.benali@waynetech.com');
  const r = L.mergeUpdates([{}], [u1, u2]);
  assert.equal(r.length, 1);
  assert.equal(r[0].location, 'Casablanca, Maroc');
  assert.equal(r[0].work_mode, 'remote');
  assert.equal(r[0].contact_email, 'sara.benali@waynetech.com');
});

console.log('ghost check');
test('flags Applied rows with no reply after N days', () => {
  const g = L.findGhosted(out, new Date('2026-11-20T09:00:00Z'), 14);
  assert.deepEqual(g.map((r) => L.normalizeCompany(r.company)), ['initech']);
  assert.equal(g[0].status, 'Ghosted');
});
test('a reply after Ghosted updates the status', () => {
  const ghost = L.findGhosted(out, new Date('2026-11-20T09:00:00Z'), 14);
  const r = L.mergeUpdates(ghost, [U(mail({ id: 'q', threadId: 'tq', from: 'hr@initech.com', subject: 'Your application', text: 'unfortunately', date: '2026-11-21T09:00:00Z' }), { is_job_related: true, status: 'rejected', company: 'Initech' })]);
  assert.equal(r[0].status, 'Rejected');
  assert.equal(r[0].reply_days, '17.9');
});

console.log('bookmarklet capture');
test('parses LinkedIn page title', () => {
  const u = L.captureToUpdate({ token: 's', title: 'Data Engineer - Wayne Enterprises | LinkedIn', url: 'https://www.linkedin.com/jobs/view/1' }, 's', new Date('2026-11-10T10:00:00Z'));
  assert.equal(u.company, 'Wayne Enterprises');
  assert.equal(u.role, 'Data Engineer');
  assert.equal(u.status, 'applied');
});
test('falls back to the site name', () => {
  const u = L.captureToUpdate({ token: 's', title: 'Careers', url: 'https://jobs.hooli.com/123' }, 's', new Date());
  assert.equal(u.company, 'hooli');
});
test('extension capture keeps location, work mode, contact and notes', () => {
  const u = L.captureToUpdate({ token: 's', via: 'extension', company: 'Umbrella', role: 'QA', location: 'Casablanca, MA', work_mode: 'Hybrid', contact_email: 'HR@Umbrella.com', notes: 'referral', url: 'https://careers.umbrella.com/1' }, 's', new Date('2026-11-10T10:00:00Z'));
  assert.equal(u.source, 'Extension (careers.umbrella.com)');
  assert.equal(u.work_mode, 'hybrid');
  assert.equal(u.contact_email, 'hr@umbrella.com');
  const [row] = L.mergeUpdates([], [u]);
  assert.match(row.key, /^J[0-9A-Z]{6}$/);
  assert.equal(row.location, 'Casablanca, MA');
  assert.equal(row.notes, 'referral');
  assert.equal(row.status, 'Applied');
});
test('rejects a wrong token', () => {
  assert.throws(() => L.captureToUpdate({ token: 'bad' }, 's', new Date()));
});

console.log('job search');
const JS = {
  status: 'OK',
  data: [
    { job_id: 'a1', job_title: 'Développeur Full Stack', employer_name: 'Capgemini', job_publisher: 'LinkedIn', job_apply_link: 'https://www.linkedin.com/jobs/view/1', job_city: 'Casablanca', job_country: 'MA', job_is_remote: false, job_description: 'Poste en mode hybride, React Node', job_posted_at_datetime_utc: '2026-12-07T08:00:00.000Z' },
    { job_id: 'b2', job_title: 'Data Engineer', employer_name: 'Hooli', job_publisher: 'Glassdoor', job_apply_link: 'https://glassdoor.com/x', apply_options: [{ publisher: 'Indeed', apply_link: 'https://ma.indeed.com/viewjob?jk=2' }], job_is_remote: true },
    { job_id: 'c3', job_title: 'Chef', employer_name: 'Resto', job_publisher: 'Company site', job_apply_link: 'https://resto.ma/jobs' },
  ],
};
test('JSearch: keeps LinkedIn/Indeed jobs and their link', () => {
  const jobs = L.jobsFromJSearch(JS, ['LinkedIn', 'Indeed']);
  assert.equal(jobs.length, 2);
  assert.equal(jobs[0].work_mode, 'hybrid');
  assert.equal(jobs[0].location, 'Casablanca, MA');
  assert.equal(jobs[1].publisher, 'Indeed');
  assert.equal(jobs[1].url, 'https://ma.indeed.com/viewjob?jk=2');
  assert.equal(jobs[1].work_mode, 'remote');
  assert.equal(L.jobsFromJSearch(JS, []).length, 3);
  assert.throws(() => L.jobsFromJSearch({ status: 'ERROR', error: { message: 'quota' } }, []));
});
test('JSearch: skips jobs already seen (id or title+company)', () => {
  const jobs = L.jobsFromJSearch(JS, []);
  const fresh = L.newJobs(jobs.concat(jobs), [{ job_id: 'a1' }, { title: 'DATA engineer', company: 'Hooli' }]);
  assert.deepEqual(fresh.map((j) => j.job_id), ['c3']);
});
test('JSearch: rotates queries, one per run', () => {
  const q = ['a', 'b'];
  const day = Date.UTC(2026, 11, 7);
  const got = [7, 12, 17].map((h) => L.pickQuery(q, new Date(day + h * 3600e3), 3));
  const next = L.pickQuery(q, new Date(day + 86400e3 + 7 * 3600e3), 3);
  assert.deepEqual(got.concat(next), ['a', 'b', 'a', 'b']);
});
test('AI scores filter jobs; a failed AI call still sends everything', () => {
  const jobs = L.jobsFromJSearch(JS, []);
  const s = L.applyScores(jobs, { choices: [{ message: { content: '```json\n{"scores":[{"i":0,"score":9,"reason":"React/Node"},{"i":1,"score":3},{"i":2,"score":0}]}\n```' } }] }, 6);
  assert.deepEqual(s.map((j) => j.notify), [true, false, false]);
  assert.equal(s[0].reason, 'React/Node');
  assert.ok(L.applyScores(jobs, { error: 'rate limit' }, 6).every((j) => j.notify && j.score === ''));
});
test('Telegram text escapes HTML and the sheet row has every column', () => {
  const [j] = L.applyScores([{ ...L.jobsFromJSearch(JS, [])[0], title: 'Dev <C#> & co' }], { choices: [{ message: { content: '{"scores":[{"i":0,"score":8}]}' } }] }, 6);
  const t = L.telegramText(j);
  assert.match(t, /Dev &lt;C#&gt; &amp; co/);
  assert.match(t, /Match 8\/10/);
  const row = L.jobRow(j, new Date('2026-12-07T10:00:00Z'));
  assert.deepEqual(Object.keys(row), L.JOB_COLUMNS);
  assert.equal(row.notified, 'yes');
});

console.log(`\n${passed} passed${process.exitCode ? ', some FAILED' : ''}`);
