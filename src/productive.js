// Productive.io API client. `fetch` is passed in so it can be tested without a network.
const HOSTS = {
  production: 'https://api.productive.io',
  sandbox: 'https://api-sandbox.productive.io',
};

export class ProductiveError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

// Productive stores notes as HTML. People type and read plain text here.
const toHtml = (text) => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const toText = (html) =>
  html
    .replace(/<\/(p|li|div|h\d)>|<br\s*\/?>/gi, ' ')
    .replace(/<[^>]*>/g, '')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/\s+/g, ' ')
    .trim();

// Monthly budgets keep their month in a separate field: "Acme" with suffix "2026/12".
const budgetName = ({ name, suffix }) => (suffix ? `${name.trim()} (${suffix})` : name.trim());

// Same format as Productive's own Jira widget, so reports link both the same way.
const jiraFields = (issue, worklogId) => ({
  jira_issue_id: issue.key,
  jira_issue_summary: issue.summary ?? null,
  jira_issue_status: issue.status ?? null,
  jira_organization: issue.site ?? null,
  jira_worklog_id: worklogId ?? null,
});

const orNull = (request) =>
  request.catch((e) => {
    if (e.status === 404) return null;
    throw e;
  });

const relId = (resource, name) => resource.relationships?.[name]?.data?.id ?? null;

export function createProductive({ fetch, token, orgId, env = 'production', wait = (ms) => new Promise((r) => setTimeout(r, ms)) }) {
  const host = HOSTS[env];
  if (!host) throw new Error(`Unknown PRODUCTIVE_ENV "${env}"`);

  async function request(method, path, { params, body } = {}) {
    const query = params ? `?${new URLSearchParams(params)}` : '';
    for (let attempt = 0; ; attempt++) {
      const res = await fetch(`${host}/api/v2/${path}${query}`, {
        method,
        headers: {
          'X-Auth-Token': token,
          'X-Organization-Id': String(orgId),
          'Content-Type': 'application/vnd.api+json',
        },
        ...(body ? { body: JSON.stringify(body) } : {}),
      });
      // Only reads are retried, so a slow reply can never log the same time twice.
      if (res.status === 429 && method === 'GET' && attempt < 2) {
        await wait(1000 * (attempt + 1));
        continue;
      }
      const text = await res.text();
      let json = {};
      try {
        json = text ? JSON.parse(text) : {};
      } catch {
        // A proxy or outage page. The status code below still describes the failure.
      }
      if (!res.ok) {
        const detail = (json.errors ?? []).map((e) => e.detail || e.title).filter(Boolean).join('. ');
        throw new ProductiveError(res.status, detail || `Productive returned an error (${res.status})`);
      }
      return json;
    }
  }

  async function list(path, params) {
    const data = [];
    const included = new Map();
    for (let page = 1; ; page++) {
      const json = await request('GET', path, { params: { ...params, 'page[number]': page, 'page[size]': 200 } });
      data.push(...json.data);
      for (const r of json.included ?? []) included.set(`${r.type}:${r.id}`, r);
      if (page >= (json.meta?.total_pages ?? 1)) return { data, included };
    }
  }

  const toService = (included) => (s) => {
    const deal = included.get(`deals:${relId(s, 'deal')}`);
    const section = included.get(`sections:${relId(s, 'section')}`);
    return {
      id: s.id,
      name: s.attributes.name.trim(),
      position: s.attributes.position ?? 0,
      section: section?.attributes.name ?? null,
      budget: deal && {
        id: deal.id,
        name: budgetName(deal.attributes),
        start: deal.attributes.date ?? null,
        end: deal.attributes.end_date ?? null,
        requires: deal.attributes.time_entry_requirements ?? [],
        open: !deal.attributes.closed_at && !deal.attributes.delivered_on && deal.attributes.budget !== false,
      },
    };
  };

  async function services(projectId, extra = {}) {
    const { data, included } = await list('services', {
      'filter[project_id]': projectId,
      'filter[for_tracking]': true,
      // for_tracking alone also returns closed budgets and services with tracking turned off.
      'filter[budget_status]': 1,
      'filter[time_tracking_enabled]': true,
      include: 'deal,section',
      ...extra,
    });
    return data
      .map(toService(included))
      .filter((s) => s.budget?.open)
      .map(({ budget: { open, ...budget }, ...s }) => ({ ...s, budget }))
      .sort((a, b) => a.budget.name.localeCompare(b.budget.name) || a.position - b.position);
  }

  return {
    services,

    async service(projectId, serviceId) {
      const found = await services(projectId, { 'filter[id]': serviceId });
      return found.find((s) => s.id === String(serviceId)) ?? null;
    },

    /** The person the token belongs to. Refuses to guess if Productive's answer is ambiguous. */
    async me() {
      const { data, included } = await list('organization_memberships', { include: 'person,organization' });
      const matches = data.filter((m) => {
        const org = relId(m, 'organization');
        return relId(m, 'person') && (org === null || org === String(orgId));
      });
      if (new Set(matches.map((m) => relId(m, 'person'))).size !== 1) return null;
      const id = relId(matches[0], 'person');
      const a = included.get(`people:${id}`)?.attributes ?? {};
      return { id, name: [a.first_name, a.last_name].filter(Boolean).join(' ') || a.email || 'your account' };
    },

    async projects(query) {
      const { data } = await list('projects', {
        'filter[status]': 1,
        sort: 'name',
        ...(query ? { 'filter[query]': query } : {}),
      });
      return data.map((p) => ({ id: p.id, name: p.attributes.name }));
    },

    async project(id) {
      const { data } = await request('GET', `projects/${encodeURIComponent(id)}`);
      return { id: data.id, name: data.attributes.name };
    },

    async entriesForIssue(personId, issueKey) {
      const { data, included } = await list('time_entries', {
        'filter[person_id]': personId,
        'filter[jira_issue_id]': issueKey,
        include: 'service',
        sort: '-date',
      });
      // Productive's own running timers show up as entries with no time yet.
      return data.filter((e) => e.attributes.time > 0).map((e) => ({
        id: e.id,
        date: e.attributes.date,
        minutes: e.attributes.time,
        note: toText(e.attributes.note ?? ''),
        service: included.get(`services:${relId(e, 'service')}`)?.attributes.name ?? '',
      }));
    },

    async createEntry({ personId, serviceId, date, minutes, note, issue, worklogId }) {
      const { data } = await request('POST', 'time_entries', {
        body: {
          data: {
            type: 'time_entries',
            attributes: { date, time: minutes, note: note ? toHtml(note) : null, ...(issue ? jiraFields(issue, worklogId) : {}) },
            relationships: {
              person: { data: { type: 'people', id: personId } },
              service: { data: { type: 'services', id: serviceId } },
            },
          },
        },
      });
      return data.id;
    },

    /** Changes only what's given: the ticket and worklog, the note, or both. */
    async updateEntry(id, { note, issue, worklogId }) {
      const attributes = { ...(issue ? jiraFields(issue, worklogId) : {}), ...(note === undefined ? {} : { note: note ? toHtml(note) : null }) };
      await request('PATCH', `time_entries/${id}`, { body: { data: { type: 'time_entries', id, attributes } } });
    },

    /** Null if the entry was deleted in Productive. */
    async entry(id) {
      const found = await orNull(request('GET', `time_entries/${id}`));
      return found && { minutes: found.data.attributes.time ?? 0, worklogId: found.data.attributes.jira_worklog_id || null };
    },

    async deleteEntry(id) {
      await orNull(request('DELETE', `time_entries/${id}`));
    },

    /** Starts a timer that saves its time to the given entry when it stops. */
    async startTimer(entryId) {
      const { data } = await request('POST', 'timers', {
        body: { data: { type: 'timers', relationships: { time_entry: { data: { type: 'time_entries', id: entryId } } } } },
      });
      return data.id;
    },

    /** Null if the timer was deleted in Productive. */
    async timer(id) {
      const found = await orNull(request('GET', `timers/${id}`));
      return found && { stopped: !!found.data.attributes.stopped_at, minutes: found.data.attributes.total_time ?? 0 };
    },

    async stopTimer(id) {
      const { data } = await request('PATCH', `timers/${id}/stop`);
      return { stopped: true, minutes: data.attributes.total_time ?? 0 };
    },
  };
}
