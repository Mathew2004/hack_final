import { useState } from 'react';
import { api } from '../api.js';
import { Problem, useData } from '../parts.jsx';

/** @param {import('react').FormEvent<HTMLFormElement>} event */
const fields = (event) => {
  event.preventDefault();
  return Object.fromEntries(new FormData(event.currentTarget));
};

/** @param {{ onDone: () => void }} props */
export function SignIn({ onDone }) {
  const [error, setError] = useState(/** @type {Error | null} */ (null));
  return (
    <form className="card narrow" onSubmit={(event) => {
      api('/login', { method: 'POST', body: fields(event) }).then(onDone, setError);
    }}>
      <h1>Golden Hour</h1>
      <label>Email <input name="email" type="email" autoComplete="username" required /></label>
      <label>Password <input name="password" type="password" autoComplete="current-password" required /></label>
      <Problem error={error} />
      <button>Sign in</button>
      <p className="quiet">New fraud officer? <a href="#/signup">Ask for access</a></p>
    </form>
  );
}

export function SignUp() {
  const { data: banks } = useData('/banks');
  const [error, setError] = useState(/** @type {Error | null} */ (null));
  const [sent, setSent] = useState(false);
  if (sent) {
    return <div className="card narrow"><h1>Request sent</h1><p>An admin has to approve your account before you can sign in.</p><a href="#/">Back to sign in</a></div>;
  }
  return (
    <form className="card narrow" onSubmit={(event) => {
      api('/signup', { method: 'POST', body: fields(event) }).then(() => setSent(true), setError);
    }}>
      <h1>Ask for access</h1>
      <label>Bank
        <select name="bank" required defaultValue="">
          <option value="" disabled>Choose your bank</option>
          {(banks ?? []).map((/** @type {any} */ bank) => <option key={bank.id} value={bank.id}>{bank.name}</option>)}
        </select>
      </label>
      <label>Work email <input name="email" type="email" autoComplete="username" required /></label>
      <label>Password, at least 12 characters <input name="password" type="password" minLength={12} autoComplete="new-password" required /></label>
      <Problem error={error} />
      <button>Send request</button>
      <p className="quiet"><a href="#/">Back to sign in</a></p>
    </form>
  );
}
