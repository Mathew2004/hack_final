import { useState } from 'react';
import { api } from '../api.js';
import { Brand, Icon } from '../Brand.jsx';
import { Landscape } from '../Landscape.jsx';
import { BankChoice, Problem } from '../parts.jsx';

/** @param {import('react').FormEvent<HTMLFormElement>} event */
export const fields = (event) => {
  event.preventDefault();
  return Object.fromEntries(new FormData(event.currentTarget));
};

/** @param {{ children: import('react').ReactNode, note?: string }} props */
export function Entrance({ children, note = 'Authorized bank staff and administrators only' }) {
  return (
    <main className="entrance">
      <div className="auth">
        <Brand />
        <div className="auth-body">{children}</div>
        <footer><Icon name="lock" size={15} />{note}</footer>
      </div>
      <div className="art"><Landscape /></div>
    </main>
  );
}

/** @param {{ signup?: boolean, work?: boolean }} props */
export function Credentials({ signup = false, work = true }) {
  const [visible, setVisible] = useState(false);
  return (
    <>
      <label>{work ? 'Work email' : 'Email'}<input name="email" type="email" autoComplete="username" placeholder={work ? 'name@bank.com' : 'name@example.com'} required /></label>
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
      <div className="auth-link">Bank customer? <a href="#/client">Customer sign-in</a></div>
    </Entrance>
  );
}

export function SignUp() {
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
          <BankChoice />
          <Credentials signup />
          <Problem error={error} />
          <button disabled={busy}>{busy ? 'Sending…' : 'Send request'}<Icon name="arrow" /></button>
        </form>
      )}
      <div className="auth-link"><a href="#/">Back to sign in</a></div>
    </Entrance>
  );
}
