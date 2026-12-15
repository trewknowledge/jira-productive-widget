// Everything the widget can ask the backend to do. Storage, Jira and Productive are
// passed in, so the same code runs in Forge, in the tests and in the local demo.
import { ProductiveError } from './productive.js';

/** A problem the person can act on. `code` tells the UI which screen to show. */
class UserError extends Error {
  constructor(code, message, details = {}) {
    super(message);
    this.code = code;
    this.details = details;
  }
}

const keys = {
  token: (accountId) => `token:${accountId}`,
  connection: (jiraProjectId) => `connection:${jiraProjectId}`,
  last: (accountId, issueId) => `last:${accountId}:${issueId}`,
  timer: (accountId) => `timer:${accountId}`,
  logged: (timerId) => `logged:${timerId}`,
};

const isDate = (v) => {
  if (typeof v !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(v)) return false;
  const d = new Date(`${v}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().startsWith(v);
};

const needsConsent = (e) => e?.name === 'NEEDS_AUTHENTICATION_ERR';

/**
 * When a worklog started, in Jira's format. Time for today is stamped with the moment it's logged, so it
 * shows up with the newest entries on the ticket, which Jira orders by start. For another day it's noon
 * where the person is. `utcOffset` is minutes ahead of UTC.
 */
export function worklogStart(date, utcOffset, now) {
  const offset = (Number.isInteger(utcOffset) && Math.abs(utcOffset) <= 840 ? utcOffset : 0) * 60000;
  const isToday = new Date(now + offset).toISOString().startsWith(date);
  const started = isToday ? now : Date.parse(`${date}T12:00:00Z`) - offset;
  return new Date(started).toISOString().replace('Z', '+0000');
}

const covers = (budget, date) => (!budget.start || budget.start <= date) && (!budget.end || date <= budget.end);

export function createHandlers({ store, jira, productive, now = Date.now }) {
  // accountId, issue and project come from Forge's signed context, never from the browser's payload.
  const who = (context) => context.accountId;
  const projectOf = (context) => context.extension.project.id;

  async function account(context) {
    const saved = await store.getSecret(keys.token(who(context)));
    if (!saved) throw new UserError('needsToken', 'Connect your Productive account first.');
    return { ...saved, api: productive(saved.token) };
  }

  // Stored as a list so a Jira project can later connect to several Productive projects.
  async function connection(context) {
    const saved = await store.get(keys.connection(projectOf(context)));
    return saved?.projects?.[0] ?? null;
  }

  async function requireConnection(context) {
    const project = await connection(context);
    if (!project) throw new UserError('notConnected', 'This Jira project isn’t connected to Productive yet.');
    return project;
  }

  async function requireAdmin(context) {
    if (!(await jira.isAdmin(projectOf(context)))) {
      throw new UserError('notAdmin', 'Only a project admin or Jira admin can change this project’s Productive connection.');
    }
  }

  /** Checks everything that must be true before time goes to a service. Used for typed time and for timers. */
  async function checkedService(api, project, { serviceId, date, note }) {
    if (!/^\d+$/.test(String(serviceId ?? ''))) throw new UserError('invalid', 'Choose a service.');
    if (!isDate(date)) throw new UserError('invalid', 'Choose a date.');
    const service = await api.service(project.id, serviceId);
    if (!service) throw new UserError('invalid', 'You can’t track time to that service any more. Choose another.');
    if (!covers(service.budget, date)) throw new UserError('invalid', `${service.budget.name} doesn’t cover that date.`);
    if (service.budget.requires.includes('note') && !note) throw new UserError('invalid', 'This budget needs a note.');
    return service;
  }

  const remember = (context, service) =>
    store.set(keys.last(who(context), context.extension.issue.id), {
      serviceId: service.id,
      service: service.name,
      budget: service.budget.name,
    });

  const cleanNote = (note) => (typeof note === 'string' ? note.trim().slice(0, 5000) : '');
  const timerView = ({ issueId, issueKey, serviceId, note, startedAt }) => ({ issueId, issueKey, serviceId, note, elapsedMs: now() - startedAt });

  /**
   * The person's running timer. One that was stopped or deleted in Productive is tidied up, and described
   * in `finished` so the panel can say what happened.
   */
  async function currentTimer(context, api, note) {
    const saved = await store.get(keys.timer(who(context)));
    if (!saved) return { timer: null, finished: null };
    const live = await api.timer(saved.timerId);
    if (live && !live.stopped) return { timer: timerView(saved), finished: null };
    if (live) return { timer: null, finished: await finishTimer(context, api, saved, live, note) };
    await store.delete(keys.timer(who(context)));
    return { timer: null, finished: { issueKey: saved.issueKey, deleted: true } };
  }

  /** True for the first caller only, so two open tabs can't both add a worklog for the same timer. */
  async function claim(timerId) {
    const key = keys.logged(timerId);
    try {
      await store.set(key, true, { keyPolicy: 'FAIL_IF_EXISTS', ttl: { value: 30, unit: 'DAYS' } });
      return true;
    } catch (e) {
      if (await store.get(key)) return false;
      throw e;
    }
  }

  /** Turns a stopped timer into a logged entry by adding its Jira worklog. */
  async function finishTimer(context, api, saved, stopped, typedNote) {
    const { issueKey, entryId } = saved;
    // An unchanged note isn't sent, so it can't overwrite one that was edited in Productive.
    const typed = typeof typedNote === 'string' ? cleanNote(typedNote) : saved.note;
    const note = typed === saved.note ? undefined : typed;
    // Jira may stop here to ask for access. Nothing has been changed yet, so running this again is safe.
    await jira.askForAccess(projectOf(context));
    const entry = await api.entry(entryId);
    const minutes = entry ? entry.minutes || stopped.minutes : 0;
    if (!minutes) {
      await store.delete(keys.timer(who(context)));
      if (!entry) return { issueKey, deleted: true };
      await api.deleteEntry(entryId).catch((e) => console.error('deleteEntry failed:', e.message));
      return { issueKey, minutes: 0, warning: null };
    }

    const first = await claim(saved.timerId);
    await store.delete(keys.timer(who(context)));
    const save = (changes) =>
      api.updateEntry(entryId, changes).then(
        () => null,
        (e) => {
          console.error('updateEntry failed:', e.message);
          return 'The time is logged, but its last details couldn’t be saved. Check the note in Productive.';
        },
      );
    if (!first) return { issueKey, minutes, warning: note === undefined ? null : await save({ note }) };

    const started = new Date(saved.startedAt).toISOString().replace('Z', '+0000');
    const [worklogId, details] = await Promise.all([
      // Productive may have added the worklog itself when the timer stopped. If so, it isn't added again.
      entry.worklogId ?? jira.addWorklog(saved.issueId, { minutes, started }).catch((e) => void console.error('addWorklog failed:', e.message)),
      jira.issueDetails(saved.issueId).catch(() => ({})),
    ]);
    const unsaved = await save({ note, issue: { ...details, key: issueKey }, worklogId });
    const warning = worklogId ? unsaved : 'It’s in Productive, but Jira’s own time tracking couldn’t be updated.';
    return { issueKey, minutes, warning };
  }

  const handlers = {
    async loadPanel({ context }) {
      const project = await connection(context);
      if (!project) {
        const canConnect = context.adminPanel === true;
        throw new UserError('notConnected', 'This Jira project isn’t connected to Productive yet.', { canConnect });
      }
      const { api, personId, name } = await account(context);
      const { id: issueId, key: issueKey } = context.extension.issue;
      const { timer, finished } = await currentTimer(context, api); // Before the entries, which may gain one from it.
      const [services, entries, last] = await Promise.all([
        api.services(project.id),
        api.entriesForIssue(personId, issueKey),
        store.get(keys.last(who(context), issueId)),
      ]);
      const canManage = context.adminPanel === true;
      return { person: name, project: project.name, canManage, issueId, services, entries, last: last ?? null, timer, finished };
    },

    async connectAccount({ payload, context }) {
      const token = typeof payload?.token === 'string' ? payload.token.trim() : '';
      if (!token || token.length > 500) throw new UserError('invalid', 'Paste your Productive token.');
      let me;
      try {
        me = await productive(token).me();
      } catch (e) {
        if (e instanceof ProductiveError && [401, 403].includes(e.status)) {
          throw new UserError('invalid', 'Productive didn’t accept that token. Copy it again, or generate a new one.');
        }
        throw e;
      }
      if (!me) throw new UserError('invalid', 'Couldn’t tell which Productive person this token belongs to. Ask your admin for help.');
      await store.setSecret(keys.token(who(context)), { token, personId: me.id, name: me.name });
      await jira.askForAccess(projectOf(context));
      return { person: me.name };
    },

    async disconnectAccount({ context }) {
      await store.deleteSecret(keys.token(who(context)));
      return {};
    },

    async logTime({ payload, context }) {
      const { serviceId, date, minutes } = payload ?? {};
      const note = cleanNote(payload?.note);
      if (!Number.isInteger(minutes) || minutes < 1 || minutes > 1440) throw new UserError('invalid', 'Enter a time between 1m and 24h.');
      const project = await requireConnection(context);
      const { api, personId } = await account(context);
      const issue = context.extension.issue;
      const [service, details] = await Promise.all([
        checkedService(api, project, { serviceId, date, note }),
        jira.issueDetails(issue.id).catch(() => ({})),
      ]);

      // The worklog comes first for two reasons: Jira may stop here to ask for access, which must happen
      // before anything is saved, and its ID goes on the Productive entry to show the two belong together.
      let worklogId = null;
      try {
        worklogId = await jira.addWorklog(issue.id, { minutes, started: worklogStart(date, payload.utcOffset, now()) });
      } catch (e) {
        if (needsConsent(e)) throw e;
        console.error('addWorklog failed:', e.message);
      }

      try {
        await api.createEntry({
          personId,
          serviceId: service.id,
          date,
          minutes,
          note,
          issue: { ...details, key: issue.key },
          worklogId,
        });
      } catch (e) {
        if (e instanceof ProductiveError && e.status < 500) {
          // Productive said no, so take the Jira worklog back out.
          if (worklogId) {
            try {
              await jira.removeWorklog(issue.id, worklogId);
            } catch (undo) {
              console.error('removeWorklog failed:', undo.message);
              throw new UserError('invalid', `${e.message}. Jira’s time tracking still shows this time, so delete that worklog from the ticket.`);
            }
          }
          throw e;
        }
        // No clear answer: the entry may exist, so don't invite a second attempt.
        throw new UserError('uncertain', 'Productive didn’t confirm this entry. Reload the page to check whether it was logged before you try again.');
      }

      // The time is in Productive now. A failure below must not look like a failed log,
      // or the person would log it twice.
      await remember(context, service).catch(() => {});
      const entries = await api.entriesForIssue(personId, issue.key).catch(() => null);
      return {
        entries,
        warning: worklogId ? null : 'It’s in Productive, but Jira’s own time tracking couldn’t be updated.',
      };
    },

    /** Starts a timer in Productive, on an empty entry that receives the time when it stops. */
    async startTimer({ payload, context }) {
      const project = await requireConnection(context);
      const { api, personId } = await account(context);
      const { timer: existing } = await currentTimer(context, api);
      if (existing) return { timer: existing };
      const { serviceId, date } = payload ?? {};
      const note = cleanNote(payload?.note);
      const { id: issueId, key: issueKey } = context.extension.issue;
      const [service, details] = await Promise.all([
        checkedService(api, project, { serviceId, date, note }),
        jira.issueDetails(issueId).catch(() => ({})),
      ]);
      await jira.askForAccess(projectOf(context)); // Now, so stopping never has to wait for it.

      const entryId = await api.createEntry({ personId, serviceId: service.id, date, minutes: 0, note, issue: { ...details, key: issueKey } });
      const timer = { issueId, issueKey, serviceId: service.id, note, entryId, startedAt: now() };
      try {
        timer.timerId = await api.startTimer(entryId);
        await store.set(keys.timer(who(context)), timer);
      } catch (e) {
        await api.deleteEntry(entryId).catch((undo) => console.error('deleteEntry failed:', undo.message));
        throw e;
      }
      await remember(context, service).catch(() => {});
      return { timer: timerView(timer) };
    },

    /** Asked regularly while a timer runs, to notice when it's stopped in Productive. */
    async checkTimer({ payload, context }) {
      const { api, personId } = await account(context);
      const result = await currentTimer(context, api, payload?.note);
      const entries = result.finished ? await api.entriesForIssue(personId, context.extension.issue.key).catch(() => null) : null;
      return { ...result, entries };
    },

    /** Stops the timer, wherever it was started, and logs its time. Safe to repeat if the first try gets no answer. */
    async stopTimer({ payload, context }) {
      const { api, personId } = await account(context);
      const saved = await store.get(keys.timer(who(context)));
      const live = saved && (await api.timer(saved.timerId));
      if (!live) {
        await store.delete(keys.timer(who(context)));
        throw new UserError('timerGone', 'That timer was already stopped or deleted. Check your time in Productive.');
      }
      const stopped = live.stopped ? live : await api.stopTimer(saved.timerId);
      const result = await finishTimer(context, api, saved, stopped, payload?.note);
      const entries = await api.entriesForIssue(personId, context.extension.issue.key).catch(() => null);
      return { ...result, entries };
    },

    /** Deletes the timer and its empty entry. */
    async discardTimer({ context }) {
      const { api } = await account(context);
      const saved = await store.get(keys.timer(who(context)));
      if (saved) {
        const live = await api.timer(saved.timerId);
        if (live && !live.stopped) await api.stopTimer(saved.timerId);
        await api.deleteEntry(saved.entryId);
      }
      await store.delete(keys.timer(who(context)));
      return {};
    },

    async loadSettings({ context }) {
      await requireAdmin(context);
      const [project, saved] = await Promise.all([connection(context), store.getSecret(keys.token(who(context)))]);
      return { project, person: saved?.name ?? null };
    },

    async searchProjects({ payload, context }) {
      await requireAdmin(context);
      const { api } = await account(context);
      const query = typeof payload?.query === 'string' ? payload.query.trim().slice(0, 100) : '';
      return { projects: (await api.projects(query)).slice(0, 50) };
    },

    async saveProject({ payload, context }) {
      await requireAdmin(context);
      if (!/^\d+$/.test(String(payload?.projectId ?? ''))) throw new UserError('invalid', 'Choose a Productive project.');
      const { api } = await account(context);
      const project = await api.project(payload.projectId);
      await store.set(keys.connection(projectOf(context)), { projects: [project] });
      return { project };
    },

    /** Stops tracking for this Jira project. Logged time, people's tokens and remembered services all stay. */
    async disconnectProject({ context }) {
      await requireAdmin(context);
      await store.delete(keys.connection(projectOf(context)));
      return {};
    },
  };

  // Errors are returned, not thrown, because Forge hides thrown messages from the UI.
  return Object.fromEntries(
    Object.entries(handlers).map(([name, run]) => [
      name,
      async (req) => {
        try {
          // Without this, anonymous visitors to a public project would share one storage key.
          if (!req.context.accountId) throw new UserError('signedOut', 'Log in to Jira to track time.');
          return { ok: true, data: await run(req) };
        } catch (e) {
          // Forge has to see this one itself: it answers by asking the person to allow access.
          if (needsConsent(e)) throw e;
          if (e instanceof UserError) return { ok: false, code: e.code, message: e.message, ...e.details };
          if (e instanceof ProductiveError) {
            console.error(`${name}: Productive answered ${e.status}: ${e.message}`);
            if (e.status === 401) {
              return { ok: false, code: 'needsToken', message: 'Your Productive connection stopped working. Connect again with a new token.' };
            }
            return { ok: false, code: 'productive', message: e.message };
          }
          console.error(`${name} failed:`, e.message);
          return { ok: false, code: 'unexpected', message: 'Something went wrong. Try again.' };
        }
      },
    ]),
  );
}
