// A tiny in-memory Productive, shaped like the real API's JSON. Used by the tests and the demo.
const month = (offset, now) => {
  const first = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + offset, 1));
  const last = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + offset + 1, 0));
  const iso = (d) => d.toISOString().slice(0, 10);
  return { start: iso(first), end: iso(last), label: iso(first).slice(0, 7).replace('-', '/') };
};

export function fakeProductive({ now = new Date(), ms = Date.now } = {}) {
  const people = {
    'good-token': { id: '11', attributes: { first_name: 'Sam', last_name: 'Sample' } },
    'other-token': { id: '12', attributes: { first_name: 'Alex', last_name: 'Example' } },
  };
  const deals = [];
  const services = [];
  const sections = [{ id: '1', type: 'sections', attributes: { name: 'Build' } }];
  const add = (dealId, name, m, serviceNames, extra = {}) => {
    deals.push({
      id: dealId, type: 'deals',
      attributes: { name, suffix: m.label, date: m.start, end_date: m.end, budget: true, closed_at: null, delivered_on: null, time_entry_requirements: [], ...extra },
    });
    serviceNames.forEach((n, i) => services.push({
      id: `${dealId}${i}`, type: 'services', attributes: { name: n, position: i }, projectId: '900',
      relationships: { deal: { data: { type: 'deals', id: dealId } }, section: { data: i < 2 && dealId !== '104' ? { type: 'sections', id: '1' } : null } },
    }));
  };
  const roles = ['Web Developer', 'Technical Lead', 'Quality Assurance Analyst', 'Strategy and Oversight'];
  const [cur, next] = [month(0, now), month(1, now)];
  add('101', '[ACM101] - Acme Wealth', cur, roles);
  add('102', '[ACM101] - Acme Wealth', next, roles);
  add('103', '[BRD200] - Birch Foods Brands', cur, roles.slice(0, 2), { time_entry_requirements: ['note'] });
  add('104', '[CDR300] - Cedar Bank', cur, roles.slice(0, 3));
  add('105', '[OLD400] - Delivered client', cur, roles, { delivered_on: cur.start });

  const projects = ['Service Desk', 'Website Rebuild', 'Internal'].map((name, i) => ({ id: String(900 + i), type: 'projects', attributes: { name } }));
  const entries = [];
  const timers = [];
  const requests = [];
  const reply = (status, body) => ({ ok: status < 300, status, text: async () => JSON.stringify(body) });
  const page = (data, included = [], q) => {
    const size = Math.min(+q.get('page[size]'), fake.pageSize);
    const n = +q.get('page[number]');
    return reply(200, { data: data.slice((n - 1) * size, n * size), included, meta: { total_pages: Math.ceil(data.length / size) || 1 } });
  };

  let lastEntry = 0;
  const fake = {
    /** What Productive does when a timer stops, from here or from its own app. */
    stop(timer) {
      const minutes = Math.round((ms() - timer.ms) / 60000);
      Object.assign(timer.attributes, { stopped_at: new Date(ms()).toISOString(), total_time: minutes });
      const entry = entries.find((e) => e.id === timer.entryId);
      if (entry) entry.attributes.time = minutes;
    },
    entries, timers, requests, services, pageSize: 200,
    failNext: null,
    async fetch(url, { method, headers, body }) {
      const { pathname, searchParams: q } = new URL(url);
      requests.push({ method, url, headers, body: body && JSON.parse(body) });
      if (fake.failNext) {
        const f = fake.failNext;
        fake.failNext = null;
        return reply(f.status, { errors: [{ status: f.status, detail: f.detail }] });
      }
      const person = people[headers['X-Auth-Token']];
      if (!person) return reply(401, { errors: [{ status: 401, title: 'Unauthenticated' }] });
      const path = pathname.replace('/api/v2/', '');
      if (path === 'organization_memberships') {
        return page([{ id: '1', relationships: { person: { data: { id: person.id } }, organization: { data: { id: '77' } } } },
          // People can belong to a second Productive account. Only the configured one counts.
          { id: '2', relationships: { person: { data: { id: '99' } }, organization: { data: { id: '78' } } } }], [{ ...person, type: 'people' }], q);
      }
      if (path === 'services') {
        const list = services.filter((s) => s.projectId === q.get('filter[project_id]') && (!q.get('filter[id]') || s.id === q.get('filter[id]')));
        return page(list, [...deals, ...sections], q);
      }
      if (path === 'projects') return page(projects.filter((p) => p.attributes.name.toLowerCase().includes((q.get('filter[query]') ?? '').toLowerCase())), [], q);
      if (path.startsWith('projects/')) {
        const p = projects.find((x) => x.id === path.split('/')[1]);
        return p ? reply(200, { data: p }) : reply(404, { errors: [{ detail: 'Record Not Found' }] });
      }
      const [kind, id, action] = path.split('/');
      if (kind === 'timers') {
        if (method === 'POST') {
          const entryId = JSON.parse(body).data.relationships.time_entry.data.id;
          timers.push({ id: String(timers.length + 1), type: 'timers', entryId, ms: ms(), attributes: { started_at: new Date(ms()).toISOString(), stopped_at: null, total_time: 0 } });
          return reply(201, { data: timers.at(-1) });
        }
        const timer = timers.find((t) => t.id === id);
        if (!timer) return reply(404, { errors: [{ detail: 'Record Not Found' }] });
        if (method === 'PATCH' && action === 'stop') fake.stop(timer);
        return reply(200, { data: timer });
      }
      if (kind === 'time_entries' && id) {
        const at = entries.findIndex((e) => e.id === id);
        if (at < 0) return reply(404, { errors: [{ detail: 'Record Not Found' }] });
        if (method === 'DELETE') return entries.splice(at, 1), { ok: true, status: 204, text: async () => '' };
        if (method === 'PATCH') Object.assign(entries[at].attributes, JSON.parse(body).data.attributes);
        return reply(200, { data: entries[at] });
      }
      if (path === 'time_entries' && method === 'POST') {
        const { data } = JSON.parse(body);
        entries.unshift({ ...data, id: String(++lastEntry) });
        return reply(201, { data: entries[0] });
      }
      if (path === 'time_entries') {
        const mine = entries.filter((e) => e.relationships.person.data.id === q.get('filter[person_id]') && e.attributes.jira_issue_id === q.get('filter[jira_issue_id]'));
        return page(mine, services, q);
      }
      return reply(404, { errors: [{ detail: `No route for ${path}` }] });
    },
  };
  return fake;
}

export function fakeStore(initial = {}) {
  const plain = new Map(Object.entries(initial));
  const secret = new Map();
  const copy = (v) => (v === undefined ? undefined : structuredClone(v));
  return {
    plain, secret,
    get: async (k) => copy(plain.get(k)),
    set: async (k, v, { keyPolicy } = {}) => {
      if (keyPolicy === 'FAIL_IF_EXISTS' && plain.has(k)) throw new Error('Key already exists');
      plain.set(k, copy(v));
    },
    delete: async (k) => void plain.delete(k),
    getSecret: async (k) => copy(secret.get(k)),
    setSecret: async (k, v) => void secret.set(k, copy(v)),
    deleteSecret: async (k) => void secret.delete(k),
  };
}
