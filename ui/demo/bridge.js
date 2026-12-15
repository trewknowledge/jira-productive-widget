// Stand-in for Jira in `npm run demo`. Add ?view=settings for the admin page, ?fresh to start unconnected, ?noproject before an admin has set it up
// (with &notadmin to see what everyone else sees).
import { createHandlers } from '../../src/handlers.js';
import { createProductive } from '../../src/productive.js';
import { fakeProductive, fakeStore } from '../../test/fake-productive.js';

const params = new URLSearchParams(location.search);
const settings = params.get('view') === 'settings';
const api = fakeProductive();
const store = fakeStore(params.has('fresh') || params.has('noproject') || settings ? {} : { 'connection:1': { projects: [{ id: '900', name: 'Service Desk' }] } });
if (params.has('fresh')) store.plain.set('connection:1', { projects: [{ id: '900', name: 'Service Desk' }] });
else store.secret.set('token:demo', { token: 'good-token', personId: '11', name: 'Sam Sample' });

const handlers = createHandlers({
  store,
  jira: { askForAccess: async () => {}, addWorklog: async () => (params.has('noworklog') ? Promise.reject(new Error('demo')) : '1'), removeWorklog: async () => {}, isProjectAdmin: async () => !params.has('notadmin'), issueDetails: async () => ({ summary: 'Checkout button does nothing', status: 'In Progress', site: 'https://example.atlassian.net' }) },
  productive: (token) => createProductive({ fetch: api.fetch, token, orgId: '77' }),
});
const context = { accountId: 'demo', adminPanel: !params.has('notadmin'), extension: { project: { id: '1' }, issue: { id: '5001', key: 'DEMO-12' } } };

window.demo = { api, store, context };
export const invoke = async (name, payload) => {
  await new Promise((r) => setTimeout(r, 150));
  return structuredClone(await handlers[name]({ payload, context }));
};
export const view = {
  getContext: async () => ({ moduleKey: settings ? 'productive-project-settings' : 'productive-time-panel' }),
  theme: { enable: async () => {} },
};
export const router = { open: async (url) => void window.open(url) };
