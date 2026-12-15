import { invoke } from '@forge/bridge';

/** Calls the backend. Throws an Error with a readable message, a `code` and any details sent with it. */
export async function call(name, payload) {
  let res;
  try {
    res = await invoke(name, payload);
  } catch {
    res = { ok: false, code: 'unexpected', message: 'That didn’t go through. If Jira asks you to allow access, allow it, then try again.' };
  }
  if (res.ok) return res.data;
  const { ok, message, ...details } = res;
  throw Object.assign(new Error(message), details);
}
