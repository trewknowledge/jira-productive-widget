import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHandlers, worklogStart } from '../src/handlers.js';
import { createProductive } from '../src/productive.js';
import { fakeProductive, fakeStore } from './fake-productive.js';

const NOW = new Date('2026-12-15T15:00:00Z');
const DEV = '1010'; // Acme Wealth (2026/12), Web Developer

function setup({ connected = true, admin = true, adminPanel = false } = {}) {
  const clock = { ms: NOW.getTime() };
  const api = fakeProductive({ now: NOW, ms: () => clock.ms });
  const store = fakeStore(connected ? { 'connection:1': { projects: [{ id: '900', name: 'Service Desk' }] } } : {});
  const worklogs = new Map();
  const fail = {};
  const jiraCall = (name, run) => async (...args) => { if (fail[name]) throw fail[name]; return run(...args); };
  const handlers = createHandlers({
    store,
    jira: {
      askForAccess: jiraCall('ask', () => {}),
      addWorklog: jiraCall('add', (issueId, w) => { const id = String(700 + worklogs.size); worklogs.set(id, { issueId, ...w }); return id; }),
      removeWorklog: jiraCall('remove', (_, id) => worklogs.delete(id)),
      isProjectAdmin: async () => admin,
      issueDetails: async () => ({ summary: 'Broken checkout', status: 'In Progress', site: 'https://example.atlassian.net' }),
    },
    productive: (token) => createProductive({ fetch: (...a) => api.fetch(...a), token, orgId: '77', wait: async () => {} }),
    now: () => clock.ms,
  });
  const as = (accountId, issueId = '5001') => (name, payload) =>
    handlers[name]({ payload, context: { accountId, adminPanel, extension: { project: { id: '1' }, issue: { id: issueId, key: `TKT-${issueId}` } } } });
  return { api, store, clock, as, worklogs, fail };
}

async function connected(options) {
  const env = setup(options);
  const sam = env.as('sam');
  assert.equal((await sam('connectAccount', { token: ' good-token ' })).ok, true);
  return { ...env, sam };
}

const log = { serviceId: DEV, date: '2026-12-15', minutes: 90, note: 'Fixed it' };

test('asks for a project connection, then for an account', async () => {
  assert.equal((await setup({ connected: false }).as('sam')('loadPanel')).code, 'notConnected');
  assert.equal((await setup().as('sam')('loadPanel')).code, 'needsToken');
});

test('rejects a bad token without saving it', async () => {
  const { as, store } = setup();
  const res = await as('sam')('connectAccount', { token: 'nope' });
  assert.equal(res.code, 'invalid');
  assert.equal(store.secret.size, 0);
});

test('lists only open budgets, and never returns the token', async () => {
  const { sam } = await connected();
  const { data } = await sam('loadPanel');
  assert.equal(data.person, 'Sam Sample');
  assert.ok(data.services.some((s) => s.id === DEV && s.section === 'Build'));
  assert.ok(!data.services.some((s) => s.budget.name.includes('OLD400')));
  assert.ok(!JSON.stringify(data).includes('good-token'));
});

test('asks only for open budgets with tracking on, and shows the month', async () => {
  const { sam, api } = await connected();
  const { data } = await sam('loadPanel');
  const q = new URL(api.requests.find((r) => r.url.includes('/services')).url).searchParams;
  assert.deepEqual(['for_tracking', 'budget_status', 'time_tracking_enabled'].map((f) => q.get(`filter[${f}]`)), ['true', '1', 'true']);
  assert.equal(data.services[0].budget.name, '[ACM101] - Acme Wealth (2026/12)');
});

test('notes go out as safe HTML and come back as plain text', async () => {
  const { sam, api } = await connected();
  const { data } = await sam('logTime', { ...log, note: 'Fix <header> & "nav"' });
  assert.equal(api.entries[0].attributes.note, 'Fix &lt;header&gt; &amp; "nav"');
  assert.equal(data.entries[0].note, 'Fix <header> & "nav"');
  api.entries[0].attributes.note = '<ul><li><p>One</p></li><li><p>Two &amp; three</p></li></ul>';
  assert.equal((await sam('loadPanel')).data.entries[0].note, 'One Two & three');
});

test('reads every page of services', async () => {
  const { sam, api } = await connected();
  const all = (await sam('loadPanel')).data.services.length;
  api.pageSize = 3;
  assert.equal((await sam('loadPanel')).data.services.length, all);
});

test('logs time as the token owner, linked to the ticket', async () => {
  const { sam, api } = await connected();
  const res = await sam('logTime', { ...log, personId: '12', issueId: '9999' });
  assert.equal(res.ok, true);
  const post = api.requests.find((r) => r.method === 'POST');
  assert.equal(post.headers['X-Organization-Id'], '77');
  assert.deepEqual(post.body.data, {
    type: 'time_entries',
    attributes: { date: '2026-12-15', time: 90, note: 'Fixed it', jira_issue_id: 'TKT-5001', jira_issue_summary: 'Broken checkout', jira_issue_status: 'In Progress', jira_organization: 'https://example.atlassian.net', jira_worklog_id: '700' },
    relationships: { person: { data: { type: 'people', id: '11' } }, service: { data: { type: 'services', id: DEV } } },
  });
  assert.equal(res.data.entries[0].minutes, 90);
});

test('remembers the last service per person and per ticket', async () => {
  const { sam, as } = await connected();
  const alex = as('alex');
  await alex('connectAccount', { token: 'other-token' });
  await sam('logTime', log);
  assert.equal((await sam('loadPanel')).data.last.serviceId, DEV);
  assert.equal((await alex('loadPanel')).data.last, null);
  assert.equal((await as('sam', '5002')('loadPanel')).data.last, null);
  assert.equal((await alex('loadPanel')).data.entries.length, 0);
});

test('refuses bad input before anything reaches Productive', async () => {
  const { sam, api } = await connected();
  for (const bad of [
    { serviceId: '999999' }, { serviceId: '1&x=2' }, { serviceId: undefined },
    { minutes: 0 }, { minutes: 1441 }, { minutes: 1.5 }, { minutes: '90' },
    { date: '2026-02-30' }, { date: 'today' }, { date: '2027-01-05' },
    { serviceId: '1030', note: ' ' },
  ]) {
    assert.equal((await sam('logTime', { ...log, ...bad })).code, 'invalid', JSON.stringify(bad));
  }
  assert.equal(api.entries.length, 0);
});

test('shows Productive’s own reason when it rejects an entry', async () => {
  const env = await connected();
  const real = env.api.fetch;
  env.api.fetch = null;
  const api = createProductive({ token: 'good-token', orgId: '77', fetch: async (url, o) => {
    if (o.method === 'POST') env.api.failNext = { status: 422, detail: 'Timesheet is locked' };
    return real(url, o);
  } });
  await assert.rejects(api.createEntry({ personId: '11', serviceId: DEV, date: '2026-12-15', minutes: 5, issue: { id: '1' } }), /Timesheet is locked/);
});

test('retries a rate-limited read but never a write', async () => {
  let calls = 0;
  const client = (method) => createProductive({ token: 't', orgId: '1', wait: async () => {}, fetch: async () => {
    calls++;
    return { ok: calls > 2, status: calls > 2 ? 200 : 429, text: async () => '{"data":[]}' };
  } });
  await client().projects('');
  assert.equal(calls, 3);
  calls = 0;
  await assert.rejects(client().createEntry({ issue: {} }));
  assert.equal(calls, 1);
});

test('an unclear reply to a write warns against trying again', async () => {
  const api = fakeProductive({ now: NOW });
  const store = fakeStore({ 'connection:1': { projects: [{ id: '900', name: 'SD' }] } });
  await store.setSecret('token:sam', { token: 'good-token', personId: '11', name: 'Sam' });
  const handlers = createHandlers({
    store,
    jira: { issueDetails: async () => { throw new Error('jira down'); }, addWorklog: async () => { throw new Error('jira down'); } },
    productive: (token) => createProductive({ token, orgId: '77', fetch: (url, o) => (o.method === 'POST' ? Promise.reject(new Error('timeout')) : api.fetch(url, o)) }),
  });
  const res = await handlers.logTime({ payload: log, context: { accountId: 'sam', extension: { project: { id: '1' }, issue: { id: '5001', key: 'T-1' } } } });
  assert.equal(res.code, 'uncertain');
});

test('a revoked token asks the person to reconnect', async () => {
  const { sam, api } = await connected();
  api.failNext = { status: 401, detail: 'Unauthenticated' };
  assert.equal((await sam('loadPanel')).code, 'needsToken');
});

const start = { serviceId: DEV, date: log.date, note: 'Call' };

test('stopping a timer logs its time in Productive and Jira, once', async () => {
  const { sam, as, clock, api, worklogs } = await connected();
  assert.equal((await sam('startTimer', start)).data.timer.serviceId, DEV);
  assert.equal(api.timers.length, 1, 'the timer runs in Productive');
  assert.equal(api.entries[0].attributes.jira_issue_id, 'TKT-5001', 'and shows its ticket from the start');
  clock.ms += 25 * 60000;
  const other = as('sam', '5002');
  assert.equal((await other('startTimer', start)).data.timer.issueId, '5001', 'a second timer must not replace the first');
  assert.equal((await sam('loadPanel')).data.timer.note, 'Call');

  const { data } = await sam('stopTimer', { note: 'Call & fix' });
  assert.equal(data.minutes, 25);
  assert.equal(data.warning, null);
  assert.deepEqual(data.entries.map((e) => [e.minutes, e.note]), [[25, 'Call & fix']]);
  assert.equal(worklogs.size, 1);
  assert.equal(worklogs.get('700').minutes, 25);
  assert.equal(api.entries[0].attributes.jira_worklog_id, '700');
  assert.equal((await sam('loadPanel')).data.timer, null);
  assert.equal((await sam('stopTimer', {})).code, 'timerGone');
  assert.equal(worklogs.size, 1);
});

test('a timer can be stopped from another ticket and still logs to its own', async () => {
  const { sam, as, clock, api, worklogs } = await connected();
  await sam('startTimer', start);
  clock.ms += 10 * 60000;
  assert.deepEqual((await as('sam', '5002')('stopTimer', {})).data.entries, []);
  assert.equal(worklogs.get('700').issueId, '5001');
  assert.equal(api.entries[0].attributes.jira_issue_id, 'TKT-5001');
  assert.equal(api.entries[0].attributes.note, 'Call');
});

test('a timer stopped in Productive is finished the next time a panel opens', async () => {
  const { sam, clock, api, worklogs } = await connected();
  await sam('startTimer', start);
  clock.ms += 15 * 60000;
  api.stop(api.timers[0]);
  const { data } = await sam('loadPanel');
  assert.equal(data.timer, null);
  assert.equal(data.entries[0].minutes, 15);
  assert.equal(worklogs.size, 1);
});

test('an open panel notices a timer stopped in Productive, and two tabs log it once', async () => {
  const { sam, clock, api, worklogs } = await connected();
  await sam('startTimer', start);
  assert.ok((await sam('checkTimer', {})).data.timer);
  clock.ms += 15 * 60000;
  api.stop(api.timers[0]);
  api.entries[0].attributes.note = 'Edited in Productive';
  const [a, b] = await Promise.all([sam('checkTimer', { note: 'Call' }), sam('checkTimer', { note: 'Call' })]);
  for (const { data } of [a, b]) {
    assert.equal(data.timer, null);
    assert.equal(data.finished.minutes, 15);
  }
  assert.equal(worklogs.size, 1);
  assert.equal(api.entries[0].attributes.jira_worklog_id, '700');
  assert.equal(api.entries[0].attributes.note, 'Edited in Productive');
});

test('a worklog Productive already added is not added again', async () => {
  const { sam, clock, api, worklogs } = await connected();
  await sam('startTimer', start);
  clock.ms += 15 * 60000;
  api.stop(api.timers[0]);
  api.entries[0].attributes.jira_worklog_id = '555';
  assert.equal((await sam('checkTimer', {})).data.finished.warning, null);
  assert.equal(worklogs.size, 0);
  assert.equal(api.entries[0].attributes.jira_worklog_id, '555');
});

test('very short, discarded and deleted timers leave nothing behind', async () => {
  const { sam, clock, api, worklogs } = await connected();
  await sam('startTimer', start);
  clock.ms += 10000;
  assert.equal((await sam('stopTimer', {})).data.minutes, 0);
  await sam('startTimer', start);
  clock.ms += 600000;
  assert.equal((await sam('discardTimer')).ok, true);
  assert.equal(api.entries.length, 0);
  await sam('startTimer', start);
  api.timers.length = 0;
  api.entries.length = 0;
  assert.equal((await sam('loadPanel')).data.timer, null);
  assert.equal(worklogs.size, 0);
});

test('a timer that fails to start or stop can be tried again', async () => {
  const { sam, clock, api, worklogs, fail } = await connected();
  const real = api.fetch;
  const refuse = (match) => { api.fetch = (url, o) => (match(url, o) ? Promise.reject(new Error('timeout')) : real(url, o)); };
  refuse((url) => url.endsWith('/timers'));
  assert.equal((await sam('startTimer', start)).ok, false);
  assert.equal(api.entries.length, 0, 'its empty entry is removed');
  api.fetch = real;
  await sam('startTimer', start);
  clock.ms += 600000;
  refuse((url) => url.endsWith('/stop'));
  assert.equal((await sam('stopTimer', {})).ok, false);
  assert.equal(worklogs.size, 0);
  api.fetch = real;
  fail.add = new Error('jira down');
  const { data } = await sam('stopTimer', {});
  assert.equal(data.minutes, 10);
  assert.match(data.warning, /Jira/);
});

test('a timer needs a service, and a note where the budget asks for one', async () => {
  const { sam, api } = await connected();
  assert.equal((await sam('startTimer', {})).code, 'invalid');
  assert.match((await sam('startTimer', { serviceId: '1030', date: log.date })).message, /note/);
  assert.equal(api.entries.length, 0);
});

test('only project admins can see or change the connection', async () => {
  const { sam, store } = await connected({ admin: false, connected: false });
  for (const [name, payload] of [['loadSettings'], ['searchProjects', {}], ['saveProject', { projectId: '900' }], ['disconnectProject']]) {
    assert.equal((await sam(name, payload)).code, 'notAdmin', name);
  }
  assert.equal(store.plain.has('connection:1'), false);
});

test('an admin connects a project and the panel starts working', async () => {
  const { sam } = await connected({ connected: false });
  assert.deepEqual((await sam('searchProjects', { query: 'desk' })).data.projects, [{ id: '900', name: 'Service Desk' }]);
  assert.equal((await sam('saveProject', { projectId: '900' })).data.project.name, 'Service Desk');
  assert.equal((await sam('loadPanel')).data.project, 'Service Desk');
});

test('lets Forge ask for access, and never reports a failed check as "not an admin"', async () => {
  const run = (error) => createHandlers({
    store: fakeStore(), productive: () => ({}), jira: { isProjectAdmin: async () => { throw error; } },
  }).loadSettings({ context: { accountId: 'sam', extension: { project: { id: '1' } } } });
  await assert.rejects(run(Object.assign(new Error('Authentication Required'), { name: 'NEEDS_AUTHENTICATION_ERR' })));
  assert.equal((await run(new Error('Jira permission check failed (500)'))).code, 'unexpected');
});

test('refuses anonymous visitors', async () => {
  const { as, store } = setup();
  assert.equal((await as(undefined)('connectAccount', { token: 'good-token' })).code, 'signedOut');
  assert.equal(store.secret.size, 0);
});

const consent = () => Object.assign(new Error('Authentication Required'), { name: 'NEEDS_AUTHENTICATION_ERR' });

test('adds a matching Jira worklog', async () => {
  const { sam, worklogs } = await connected();
  const res = await sam('logTime', { ...log, utcOffset: -300 });
  assert.equal(res.data.warning, null);
  assert.deepEqual([...worklogs.values()], [{ issueId: '5001', minutes: 90, started: '2026-12-15T15:00:00.000+0000' }]);
});

test('takes the worklog back out when Productive rejects the entry', async () => {
  const { sam, api, worklogs, fail } = await connected();
  const real = api.fetch;
  api.fetch = (url, o) => {
    if (o.method === 'POST') api.failNext = { status: 422, detail: 'Timesheet is locked' };
    return real(url, o);
  };
  const res = await sam('logTime', log);
  assert.equal(res.message, 'Timesheet is locked');
  assert.equal(worklogs.size, 0);
  fail.remove = new Error('403');
  assert.match((await sam('logTime', log)).message, /Timesheet is locked.*delete that worklog/);
});

test('still logs to Productive, with a warning, when Jira refuses the worklog', async () => {
  const { sam, api, fail } = await connected();
  fail.add = new Error('Jira worklog failed (400)');
  const res = await sam('logTime', log);
  assert.equal(res.ok, true);
  assert.match(res.data.warning, /Jira/);
  assert.equal(api.entries[0].attributes.jira_worklog_id, null);
});

test('saves nothing while Jira is still asking for access', async () => {
  const { sam, api, fail } = await connected();
  fail.add = consent();
  await assert.rejects(sam('logTime', log));
  assert.equal(api.entries.length, 0);
});

test('asks for Jira access during setup, after the account is saved', async () => {
  const { as, store, fail } = setup();
  fail.ask = consent();
  await assert.rejects(as('sam')('connectAccount', { token: 'good-token' }));
  assert.equal(store.secret.has('token:sam'), true);
});

test('worklogs land on the chosen day wherever the person is', () => {
  const now = Date.parse('2026-12-15T15:00:00Z');
  assert.equal(worklogStart('2026-12-14', -300, now), '2026-12-14T17:00:00.000+0000');
  assert.equal(worklogStart('2026-12-15', -300, now), '2026-12-15T15:00:00.000+0000', 'still morning in Toronto');
  assert.equal(worklogStart('2026-12-16', 780, now), '2026-12-15T15:00:00.000+0000', 'already tomorrow in Auckland');
  const afternoon = Date.parse('2026-12-15T19:51:00Z');
  assert.equal(worklogStart('2026-12-15', -300, afternoon), '2026-12-15T19:51:00.000+0000', 'not back at noon, below newer entries');
  assert.equal(worklogStart('2026-12-14', 'x', now), '2026-12-14T12:00:00.000+0000');
});

test('offers to connect only in the admin panel, and saving is still checked', async () => {
  const connect = (adminPanel) => setup({ connected: false, admin: false, adminPanel }).as('sam');
  assert.equal((await connect(false)('loadPanel')).canConnect, false);
  assert.equal((await connect(true)('loadPanel')).canConnect, true);
  assert.equal((await connect(true)('saveProject', { projectId: '900' })).code, 'notAdmin');
});

test('an admin can disconnect the project, and everyone keeps their own account', async () => {
  const { sam, store } = await connected({ adminPanel: true });
  assert.equal((await sam('loadPanel')).data.canManage, true);
  assert.equal((await sam('disconnectProject')).ok, true);
  assert.equal((await sam('loadPanel')).code, 'notConnected');
  assert.ok(store.secret.get('token:sam'));
  assert.equal((await sam('saveProject', { projectId: '900' })).ok, true);
  assert.equal((await sam('loadPanel')).ok, true);
});
