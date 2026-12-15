import Resolver from '@forge/resolver';
import api, { fetch, route } from '@forge/api';
import { kvs } from '@forge/kvs';
import { createProductive } from './productive.js';
import { createHandlers } from './handlers.js';

const needsConsent = (e) => e?.name === 'NEEDS_AUTHENTICATION_ERR';

const jira = {
  /** Makes Jira ask the person to allow access now, during setup, rather than halfway through logging time. */
  async askForAccess(projectId) {
    try {
      await api.asUser().requestJira(route`/rest/api/3/mypermissions?projectId=${projectId}&permissions=WORK_ON_ISSUES`);
    } catch (e) {
      if (needsConsent(e)) throw e;
    }
  },
  // Worklogs are written as the person, so Jira shows their name on them.
  async addWorklog(issueId, { minutes, started }) {
    const res = await api.asUser().requestJira(route`/rest/api/3/issue/${issueId}/worklog`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ timeSpentSeconds: minutes * 60, started }),
    });
    if (!res.ok) throw new Error(`Jira worklog failed (${res.status})`);
    return (await res.json()).id;
  },
  async removeWorklog(issueId, worklogId) {
    const res = await api.asUser().requestJira(route`/rest/api/3/issue/${issueId}/worklog/${worklogId}`, { method: 'DELETE' });
    if (!res.ok) throw new Error(`Removing the Jira worklog failed (${res.status})`);
  },
  /** True for admins of the project and for Jira admins, who may not be an admin of every project. */
  async isAdmin(projectId) {
    const res = await api
      .asUser()
      .requestJira(route`/rest/api/3/mypermissions?projectId=${projectId}&permissions=ADMINISTER_PROJECTS,ADMINISTER`);
    // A failed check is an error, not a "no", so a real admin is never told they aren't one.
    if (!res.ok) throw new Error(`Jira permission check failed (${res.status})`);
    const { permissions } = await res.json();
    return ['ADMINISTER_PROJECTS', 'ADMINISTER'].some((key) => permissions?.[key]?.havePermission === true);
  },
  async issueDetails(issueId) {
    const [issue, server] = await Promise.all([
      api.asApp().requestJira(route`/rest/api/3/issue/${issueId}?fields=summary,status`),
      api.asApp().requestJira(route`/rest/api/3/serverInfo`),
    ]);
    const { fields } = issue.ok ? await issue.json() : {};
    return {
      summary: fields?.summary,
      status: fields?.status?.name,
      site: server.ok ? (await server.json()).baseUrl : undefined,
    };
  },
};

const handlers = createHandlers({
  store: kvs,
  jira,
  productive: (token) => {
    const orgId = process.env.PRODUCTIVE_ORG_ID;
    if (!orgId) throw new Error('PRODUCTIVE_ORG_ID is not set. See README.');
    return createProductive({ fetch, token, orgId, env: process.env.PRODUCTIVE_ENV || 'production' });
  },
});

/**
 * Each panel in the manifest has its own function, which is how the code knows which one Jira chose to show.
 * `adminPanel` only decides whether to offer the Connect button; `isAdmin` guards the connection itself.
 */
function resolverFor({ adminPanel }) {
  const resolver = new Resolver();
  for (const [name, run] of Object.entries(handlers)) {
    resolver.define(name, (req) => run({ ...req, context: { ...req.context, adminPanel } }));
  }
  return resolver.getDefinitions();
}

export const handler = resolverFor({ adminPanel: false });
export const adminHandler = resolverFor({ adminPanel: true });
