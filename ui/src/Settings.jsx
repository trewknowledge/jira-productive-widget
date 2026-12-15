import { useCallback, useEffect, useState } from 'react';
import { call } from './call.js';
import { Connect } from './Connect.jsx';

/** The project settings page. Admins also get it inside the ticket panel, to connect or change the project. */
export function Settings({ onSaved, onBack }) {
  const [data, setData] = useState(null);
  const [problem, setProblem] = useState(null);

  const load = useCallback(async () => {
    setProblem(null);
    try {
      setData(await call('loadSettings'));
    } catch (e) {
      setProblem(e);
    }
  }, []);
  useEffect(() => void load(), [load]);

  const changed = (project) => (onSaved ? onSaved() : setData({ ...data, project }));

  let body;
  if (problem?.code === 'needsToken' || (data && !data.person)) {
    body = <Connect reason={problem?.message} onConnected={load} />;
  } else if (problem) {
    body = <p className="notice">{problem.message}</p>;
  } else if (!data) {
    body = <p className="hint" role="status">Loading…</p>;
  } else {
    body = <ProjectForm data={data} onProblem={setProblem} onSaved={changed} />;
  }
  return (
    <main className="settings">
      {onBack && <p><button type="button" className="link" onClick={onBack}>Back to time tracking</button></p>}
      {data?.project && <DisconnectProject project={data.project} onDone={() => changed(null)} />}
      {body}
    </main>
  );
}

function DisconnectProject({ project, onDone }) {
  const [asking, setAsking] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  async function disconnect() {
    setBusy(true);
    setError('');
    try {
      await call('disconnectProject');
      onDone();
    } catch (e) {
      setError(e.message);
      setBusy(false);
    }
  }

  return (
    <section className="disconnect">
      {asking ? (
        <>
          <p>
            Disconnect from <strong>{project.name}</strong>? Nobody can track time from this Jira project until an admin
            connects it again. Time already logged stays in Productive and Jira.
          </p>
          <div className="actions">
            <button type="button" className="danger" disabled={busy} onClick={disconnect}>{busy ? 'Disconnecting…' : 'Disconnect project'}</button>
            <button type="button" disabled={busy} onClick={() => setAsking(false)}>Cancel</button>
          </div>
        </>
      ) : (
        <>
          <p>Connected to: <strong>{project.name}</strong></p>
          <button type="button" onClick={() => setAsking(true)}>Disconnect this project</button>
        </>
      )}
      <p className="error" role="alert">{error}</p>
    </section>
  );
}

function ProjectForm({ data, onProblem, onSaved }) {
  const [query, setQuery] = useState('');
  const [projects, setProjects] = useState(null);
  const [error, setError] = useState('');
  const [saved, setSaved] = useState('');
  const [busy, setBusy] = useState(false);

  const fail = useCallback((e) => (e.code === 'needsToken' ? onProblem(e) : setError(e.message)), [onProblem]);

  useEffect(() => {
    let stale = false;
    const id = setTimeout(async () => {
      try {
        const res = await call('searchProjects', { query });
        if (!stale) setProjects(res.projects);
      } catch (e) {
        if (!stale) fail(e);
      }
    }, query ? 300 : 0);
    return () => { stale = true; clearTimeout(id); };
  }, [query, fail]);

  async function choose(project) {
    setBusy(true);
    setError('');
    setSaved('');
    try {
      const res = await call('saveProject', { projectId: project.id });
      onSaved(res.project);
      setSaved(`Connected to ${res.project.name}`);
    } catch (e) {
      fail(e);
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <p className="hint">
        Choose the Productive project this Jira project tracks time to. Each person sees the budgets they can already use
        in Productive.
      </p>
      <label htmlFor="search">{data.project ? 'Change project' : 'Productive project'}</label>
      <input id="search" type="text" autoComplete="off" placeholder="Search projects" value={query}
        onChange={(e) => (setQuery(e.target.value), setError(''))} />
      <div className="options boxed">
        {projects?.map((p) => (
          <button type="button" className="option" key={p.id} disabled={busy} aria-current={p.id === data.project?.id || undefined} onClick={() => choose(p)}>
            {p.name}
          </button>
        ))}
        {projects && !projects.length && <p className="hint">No matching projects.</p>}
        {!projects && !error && <p className="hint">Loading projects…</p>}
      </div>
      <p className="error" role="alert">{error}</p>
      <p className="done" role="status">{data.project && saved}</p>
    </>
  );
}
