import { useState } from 'react';
import { api } from '../api.js';
import { Brand, Icon } from '../Brand.jsx';
import { Landscape } from '../Landscape.jsx';
import { Problem, useData } from '../parts.jsx';

/** @param {import('react').FormEvent<HTMLFormElement>} event */
const fields = (event) => {
  event.preventDefault();
  return Object.fromEntries(new FormData(event.currentTarget));
};

/** @param {{ children: import('react').ReactNode }} props */
function Entrance({ children }) {
  return (
    <main className="entrance">
      <div className="auth">
        <Brand />
        <div className="auth-body">{children}</div>
        <footer><Icon name="lock" size={15} />Authorized bank staff and administrators only</footer>
      </div>
      <div className="art"><Landscape /></div>
    </main>
  );
}

/** @param {{ signup?: boolean }} props */
function Credentials({ signup = false }) {
  const [visible, setVisible] = useState(false);
  return (
    <>
      <label>Work email<input name="email" type="email" autoComplete="username" placeholder="name@bank.com" required /></label>
      <div>
        <label htmlFor="password">Password</label>
        <div className="password">
          <input id="password" name="password" type={visible ? 'text' : 'password'} minLength={signup ? 12 : undefined}
            autoComplete={signup ? 'new-password' : 'current-password'} placeholder={signup ? 'At least 12 characters' : 'Enter your password'} required />
          <button type="button" aria-label={visible ? 'Hide password' : 'Show password'} onClick={() => setVisible(!visible)}>
            <Icon name={visible ? 'hidden' : 'eye'} size={20} />
          </button>
        </div>
      </div>
    </>
  );
}

/** @param {{ onDone: () => void }} props */
export function SignIn({ onDone }) {
  const [error, setError] = useState(/** @type {Error | null} */ (null));
  const [busy, setBusy] = useState(false);
  return (
    <Entrance>
      <h1>Sign in</h1>
      <p>Access your fraud operations workspace.</p>
      <form onSubmit={(event) => {
        setBusy(true);
        api('/login', { method: 'POST', body: fields(event) }).then(onDone, setError).finally(() => setBusy(false));
      }}>
        <Credentials />
        <Problem error={error} />
        <button disabled={busy}>{busy ? 'Signing in…' : 'Sign in'}<Icon name="arrow" /></button>
      </form>
      <div className="auth-link">New fraud officer? <a href="#/signup">Request access</a></div>
    </Entrance>
  );
}

export function SignUp() {
  const { data: banks, error: bankError } = useData('/banks');
  const [error, setError] = useState(/** @type {Error | null} */ (null));
  const [sent, setSent] = useState(false);
  const [busy, setBusy] = useState(false);
  return (
    <Entrance>
      <h1>{sent ? 'Request sent' : 'Request access'}</h1>
      <p>{sent ? 'You can sign in once an administrator approves your account.' : 'Register as a fraud officer at your bank.'}</p>
      {!sent && (
        <form onSubmit={(event) => {
          setBusy(true);
          api('/signup', { method: 'POST', body: fields(event) }).then(() => setSent(true), setError).finally(() => setBusy(false));
        }}>
          <label>Bank
            <select name="bank" required defaultValue="">
              <option value="" disabled>Choose your bank</option>
              {(banks ?? []).map((/** @type {any} */ bank) => <option key={bank.id} value={bank.id}>{bank.name}</option>)}
            </select>
          </label>
          <Credentials signup />
          <Problem error={error ?? bankError} />
          <button disabled={busy || !banks}>{busy ? 'Sending…' : 'Send request'}<Icon name="arrow" /></button>
        </form>
      )}
      <div className="auth-link"><a href="#/">Back to sign in</a></div>
    </Entrance>
  );
}
