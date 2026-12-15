import { useCallback, useEffect, useRef, useState } from 'react';
import { router } from '@forge/bridge';
import { call } from './call.js';
import { Connect } from './Connect.jsx';
import { Settings } from './Settings.jsx';
import { ServicePicker } from './ServicePicker.jsx';
import { covers, resolveLast } from './services.js';
import { formatClock, formatMinutes, parseMinutes, today } from './time.js';

export function Panel() {
  const [data, setData] = useState(null);
  const [problem, setProblem] = useState(null);
  const [managing, setManaging] = useState(false);

  const load = useCallback(async () => {
    setManaging(false);
    setData(null);
    setProblem(null);
    try {
      setData(await call('loadPanel'));
    } catch (e) {
      setProblem(e);
    }
  }, []);
  useEffect(() => void load(), [load]);

  if (problem?.code === 'needsToken') {
    return <Connect reason={/again/.test(problem.message) ? problem.message : ''} onConnected={load} />;
  }
  if (problem?.code === 'notConnected') {
    return <NotConnected canConnect={problem.canConnect} onConnected={load} />;
  }
  if (problem) {
    return (
      <>
        <p className="notice">{problem.message}</p>
        <button onClick={load}>Try again</button>
      </>
    );
  }
  if (!data) return <p className="hint" role="status">Loading your services…</p>;
  if (managing) return <Settings onSaved={load} onBack={load} />;
  return <LogForm data={data} onAccountProblem={setProblem} onDisconnected={load} onManage={() => setManaging(true)} />;
}

function NotConnected({ canConnect, onConnected }) {
  const [connecting, setConnecting] = useState(false);
  if (connecting) return <Settings onSaved={onConnected} />;
  return (
    <>
      <p>
        This Jira project isn’t connected to Productive yet.{' '}
        {canConnect
          ? 'Connect it once and everyone on the project can track time.'
          : 'Ask a project admin or Jira admin to connect it from this panel.'}
      </p>
      {canConnect && <button type="button" onClick={() => setConnecting(true)}>Connect this project</button>}
    </>
  );
}

function LogForm({ data, onAccountProblem, onDisconnected, onManage }) {
  const [entries, setEntries] = useState(data.entries);
  const [date, setDate] = useState(today);
  const startedHere = data.timer?.issueId === data.issueId ? data.timer : null;
  const [service, setService] = useState(() =>
    startedHere ? (data.services.find((s) => s.id === startedHere.serviceId) ?? null) : resolveLast(data.services, data.last, today()),
  );
  const [note, setNote] = useState(startedHere?.note ?? '');
  const [timer, setTimer] = useTimer(data.timer);
  const [time, setTime] = useState('');
  const [errors, setErrors] = useState({});
  const [done, setDone] = useState(() => (data.finished ? finishedText(data.finished) : ''));
  const [warning, setWarning] = useState(data.finished?.warning ?? '');
  const [busy, setBusy] = useState(false);

  const minutes = parseMinutes(time);
  const runningHere = timer?.issueId === data.issueId;
  const elsewhere = timer && timer.issueId !== data.issueId;
  const clear = (...names) => {
    setDone('');
    setWarning('');
    setErrors((e) => Object.fromEntries(Object.entries(e).filter(([k]) => k !== 'form' && !names.includes(k))));
  };

  const actions = useRef(0); // Counts what the person does, so a late answer from checkTimer can be ignored.
  async function run(action) {
    actions.current++;
    setBusy(true);
    setDone('');
    setWarning('');
    try {
      await action();
    } catch (e) {
      if (e.code === 'needsToken') onAccountProblem(e);
      else setErrors({ form: e.message });
    } finally {
      setBusy(false);
    }
  }

  function changeDate(value) {
    clear('date', 'service');
    setDate(value);
    if (service && value && !covers(service, value)) {
      const replacement = resolveLast(data.services, { serviceId: service.id, service: service.name, budget: service.budget.name }, value);
      setService(replacement);
      if (!replacement) setErrors({ service: `${service.budget.name} doesn’t cover that date. Choose another service.` });
    }
  }

  function submit(e) {
    e.preventDefault();
    if (busy) return;
    const starting = !time.trim() && !elsewhere;
    const found = {};
    if (runningHere) {
      if (service?.budget.requires.includes('note') && !note.trim()) return setErrors({ note: 'This budget needs a note.' });
      return stop({ note });
    }
    if (!service) found.service = 'Choose a service.';
    if (starting) {
      if (date && date !== today()) found.date = 'A timer logs to today. Change the date, or enter a time.';
    } else if (!(minutes > 0)) found.time = 'Enter a time, like 1h 30m, 1.5 or 1:30.';
    else if (minutes > 1440) found.time = /^\s*\d+\s*$/.test(time) ? `That’s ${time.trim()} hours. For minutes, type ${time.trim()}m.` : 'Enter 24h or less.';
    if (!date) found.date = 'Choose a date.';
    if (service?.budget.requires.includes('note') && !note.trim()) found.note = 'This budget needs a note.';
    setErrors(found);
    if (Object.keys(found).length) return;
    if (starting) {
      return run(async () => {
        const { timer: started } = await call('startTimer', { serviceId: service.id, date, note });
        setTimer(started);
      });
    }
    run(async () => {
      const res = await call('logTime', { serviceId: service.id, date, minutes, note, utcOffset: -new Date(`${date}T12:00`).getTimezoneOffset() });
      setEntries(res.entries ?? [{ id: 'new', date, minutes, note, service: service.name }, ...entries]);
      setTime('');
      setNote('');
      setDone(`Logged ${formatMinutes(minutes)} to ${service.name}`);
      setWarning(res.warning ?? '');
    });
  }

  async function checkTimer() {
    const before = actions.current;
    try {
      const res = await call('checkTimer', runningHere ? { note } : {});
      if (res.timer || actions.current !== before || busy) return;
      setTimer(null);
      if (runningHere) setNote('');
      if (res.entries) setEntries(res.entries);
      if (res.finished) setDone(finishedText(res.finished));
      setWarning(res.finished?.warning ?? '');
    } catch {
      // Asked again shortly. Stopping the timer will show any lasting problem.
    }
  }
  useWhileVisible(checkTimer, !!timer && !busy);

  /** Stops the timer, which also logs its time. The note only applies to the ticket the timer is on. */
  const stop = (changes) =>
    run(async () => {
      try {
        const res = await call('stopTimer', changes);
        setTimer(null);
        if (res.entries) setEntries(res.entries);
        if (runningHere) setNote('');
        setDone(res.minutes ? `Logged ${formatMinutes(res.minutes)} to ${runningHere && service ? service.name : timer.issueKey}` : res.deleted ? finishedText(res) : 'Stopped. That was under a minute, so nothing was logged.');
        setWarning(res.warning ?? '');
      } catch (e) {
        if (e.code === 'timerGone') setTimer(null);
        throw e;
      }
    });

  const discard = () =>
    run(async () => {
      await call('discardTimer');
      setTimer(null);
    });

  const label = runningHere
    ? `Stop and log (${formatClock(timer.elapsedMs)})`
    : time.trim() || elsewhere
      ? minutes > 0 && minutes <= 1440 ? `Log ${formatMinutes(minutes)}` : 'Log time'
      : 'Start timer';

  return (
    <form onSubmit={submit} noValidate>
      {elsewhere && (
        <div className="notice">
          Your timer is running ({formatClock(timer.elapsedMs)}) on{' '}
          <button type="button" className="link" onClick={() => router.open(`/browse/${timer.issueKey}`).catch(() => {})}>{timer.issueKey}</button>.{' '}
          <button type="button" className="link" disabled={busy} onClick={() => stop({})}>Stop and log it</button>{' or '}
          <button type="button" className="link" disabled={busy} onClick={discard}>discard it</button>
        </div>
      )}

      <ServicePicker services={data.services} date={date} value={service} error={errors.service} disabled={runningHere}
        onChange={(s) => (setService(s), clear('service', 'note'))} />

      <div className="row">
        <Field id="time" label="Time" error={errors.time}>
          <input id="time" type="text" autoComplete="off" placeholder="1h 30m" value={time} disabled={runningHere}
            onChange={(e) => (setTime(e.target.value), clear('time'))} aria-invalid={!!errors.time} aria-describedby="time-error" />
        </Field>
        <Field id="date" label="Date" error={errors.date}>
          <input id="date" type="date" value={date} disabled={runningHere} onChange={(e) => changeDate(e.target.value)}
            aria-invalid={!!errors.date} aria-describedby="date-error" />
        </Field>
      </div>

      <Field id="note" label={service?.budget.requires.includes('note') ? 'Note (required)' : 'Note'} error={errors.note}>
        <input id="note" type="text" placeholder="Fixed checkout bug" maxLength={5000} value={note}
          onChange={(e) => (setNote(e.target.value), clear('note'))} aria-invalid={!!errors.note} aria-describedby="note-error" />
      </Field>

      {errors.form && <p className="error" role="alert">{errors.form}</p>}
      <button className="primary" disabled={busy}>{busy ? 'Working…' : label}</button>
      {runningHere && (
        <p><button type="button" className="link" disabled={busy} onClick={discard}>Discard timer</button></p>
      )}
      <p className="done" role="status">{done}</p>
      {warning && <p className="notice spaced" role="alert">{warning}</p>}

      <Entries entries={entries} />
      <p className="account">
        {data.person} in {data.project}.{' '}
        {data.canManage && <><button type="button" className="link" disabled={busy} onClick={onManage}>Change or disconnect project</button>{', '}</>}
        <button type="button" className="link" disabled={busy}
          onClick={() => run(async () => { await call('disconnectAccount'); onDisconnected(); })}>{data.canManage ? 'disconnect my account' : 'Disconnect my account'}</button>
      </p>
    </form>
  );
}

function Field({ id, label, error, children }) {
  return (
    <div className="field">
      <label htmlFor={id}>{label}</label>
      {children}
      <p className="error" id={`${id}-error`} role="alert">{error}</p>
    </div>
  );
}

function Entries({ entries }) {
  if (!entries.length) return null;
  const total = entries.reduce((sum, e) => sum + e.minutes, 0);
  return (
    <section className="entries" aria-label="Your time on this ticket">
      <h3><span>Your time on this ticket</span><span>{formatMinutes(total)}</span></h3>
      <ul>
        {entries.map((e) => (
          <li key={e.id}>
            <span>
              <span className="service">{e.note || e.service}</span>
              <span className="budget">{[e.note && e.service, e.date].filter(Boolean).join(', ')}</span>
            </span>
            <span>{formatMinutes(e.minutes)}</span>
          </li>
        ))}
      </ul>
    </section>
  );
}

/** What happened to a timer that was stopped or deleted in Productive instead of here. */
function finishedText({ issueKey, minutes, deleted }) {
  if (deleted) return `Your timer on ${issueKey} was deleted in Productive, so nothing was logged.`;
  if (!minutes) return `Your timer on ${issueKey} was stopped in Productive. It was under a minute, so nothing was logged.`;
  return `Your timer on ${issueKey} was stopped in Productive. Logged ${formatMinutes(minutes)}.`;
}

/** Runs `check` every 20 seconds while the page is in view, and as soon as the person comes back to it. */
function useWhileVisible(check, on) {
  const latest = useRef(check);
  useEffect(() => void (latest.current = check));
  useEffect(() => {
    if (!on) return;
    const look = () => document.hidden || latest.current();
    const id = setInterval(look, 20000);
    document.addEventListener('visibilitychange', look);
    return () => {
      clearInterval(id);
      document.removeEventListener('visibilitychange', look);
    };
  }, [on]);
}

/** Keeps a running timer ticking from the server's elapsed time, so a wrong computer clock doesn't matter. */
function useTimer(initial) {
  const [state, setState] = useState(() => ({ timer: initial, at: performance.now() }));
  const [, tick] = useState(0);
  const running = !!state.timer;
  useEffect(() => {
    if (!running) return;
    const id = setInterval(() => tick((n) => n + 1), 1000);
    return () => clearInterval(id);
  }, [running]);
  const timer = running ? { ...state.timer, elapsedMs: state.timer.elapsedMs + performance.now() - state.at } : state.timer;
  return [timer, (t) => setState({ timer: t, at: performance.now() })];
}
