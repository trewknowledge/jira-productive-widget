import { useState } from 'react';
import { router } from '@forge/bridge';
import { call } from './call.js';

export function Connect({ reason, onConnected }) {
  const [token, setToken] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  async function submit(e) {
    e.preventDefault();
    if (!token.trim()) return setError('Paste your Productive token.');
    setBusy(true);
    try {
      await call('connectAccount', { token });
      setToken('');
      onConnected();
    } catch (err) {
      setError(err.message);
      setBusy(false);
    }
  }

  return (
    <form onSubmit={submit}>
      <h2>Connect your Productive account</h2>
      {reason && <p className="notice">{reason}</p>}
      <p className="hint">
        You only do this once. In Productive, go to Settings, then API integrations, and generate a token with
        read/write access.
      </p>
      <p>
        <button type="button" className="link" onClick={() => router.open('https://app.productive.io').catch(() => {})}>
          Open Productive
        </button>
      </p>
      <label htmlFor="token">Access token</label>
      <input
        id="token"
        type="password"
        autoComplete="off"
        value={token}
        onChange={(e) => (setToken(e.target.value), setError(''))}
        aria-invalid={!!error}
        aria-describedby="token-error"
      />
      <p className="error" id="token-error" role="alert">{error}</p>
      <button className="primary" disabled={busy}>{busy ? 'Connecting…' : 'Connect'}</button>
    </form>
  );
}
