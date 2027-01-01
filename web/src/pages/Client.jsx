import { useState } from 'react';
import { api } from '../api.js';
import { BankChoice, Problem, Table, Time, useData } from '../parts.jsx';
import { Icon } from '../Brand.jsx';
import { Credentials, Entrance, fields } from './SignIn.jsx';

const WARNING = 'This page cannot freeze money. If money is leaving your account now, report it in your bank\'s own app or helpline first.';

const NOTE = 'Golden Hour never asks for your PIN or one-time code';

/** The same session as the staff sign-in, behind its own page. @param {{ onDone: () => void }} props */
export function ClientSignIn({ onDone }) {
  const [error, setError] = useState(/** @type {Error | null} */ (null));
  const [busy, setBusy] = useState(false);
  return (
    <Entrance note={NOTE}>
      <h1>Customer sign-in</h1>
      <p>Report a problem with your money and read our answers.</p>
      <form onSubmit={(event) => {
        setBusy(true);
        api('/login', { method: 'POST', body: fields(event) }).then(onDone, setError).finally(() => setBusy(false));
      }}>
        <Credentials work={false} />
        <Problem error={error} />
        <button disabled={busy}>{busy ? 'Signing in…' : 'Sign in'}<Icon name="arrow" /></button>
      </form>
      <div className="auth-link">New here? <a href="#/client-signup">Create an account</a></div>
      <div className="auth-link">Work at a bank? <a href="#/">Staff sign-in</a></div>
    </Entrance>
  );
}

/** @param {{ onDone: () => void }} props */
export function ClientSignUp({ onDone }) {
  const [error, setError] = useState(/** @type {Error | null} */ (null));
  const [busy, setBusy] = useState(false);
  return (
    <Entrance note={NOTE}>
      <h1>Create an account</h1>
      <p>For customers of the five city banks.</p>
      <form onSubmit={(event) => {
        const body = fields(event);
        setBusy(true);
        api('/client/signup', { method: 'POST', body })
          .then(() => api('/login', { method: 'POST', body: { email: body.email, password: body.password } })).then(onDone, setError).finally(() => setBusy(false));
      }}>
        <label>Your name<input name="name" autoComplete="name" minLength={2} maxLength={100} required /></label>
        <BankChoice />
        <Credentials signup work={false} />
        <Problem error={error} />
        <button disabled={busy}>{busy ? 'Creating…' : 'Create account'}<Icon name="arrow" /></button>
      </form>
      <div className="auth-link"><a href="#/client">I already have an account</a></div>
    </Entrance>
  );
}

/** @param {{ viewer: any }} props */
export function Reports({ viewer }) {
  const client = viewer.role === 'CLIENT';
  const { data, error } = useData('/reports', 5000);
  return (
    <section>
      <h1>{client ? 'My cases' : 'Client reports'}</h1>
      <p className="quiet">{client ? WARNING : 'Written in our own customer portal. Nobody checked who the writer is, and these never lead to a freeze.'}</p>
      <Problem error={error} />
      <Table rows={data} empty={client ? 'You have no cases yet.' : 'No reports.'} onPick={(row) => `#/reports/${row.id}`} columns={[
        { title: 'Case', show: (row) => row.title },
        { title: 'State', show: (row) => (row.waiting ? 'Waiting for an answer' : 'Answered') },
        ...(client ? [] : [{ title: 'Client', show: (/** @type {any} */ row) => row.client }]),
        { title: 'Bank', show: (row) => row.bank }, { title: 'Opened', show: (row) => <Time at={row.createdAt} day /> },
      ]} />
    </section>
  );
}

/** Sending again after an error uses the same key, so nothing is saved twice. */
function useSend() {
  const [key, setKey] = useState(() => crypto.randomUUID());
  const [error, setError] = useState(/** @type {Error | null} */ (null));
  const [busy, setBusy] = useState(false);
  /** @param {string} path @param {object} body @param {(result: any) => void} done */
  const send = async (path, body, done) => {
    setBusy(true);
    try {
      const result = await api(path, { method: 'POST', body: { ...body, key } });
      setKey(crypto.randomUUID());
      setError(null);
      done(result);
    } catch (problem) {
      setError(/** @type {Error} */ (problem));
    } finally {
      setBusy(false);
    }
  };
  return { send, error, busy };
}

export function NewReport() {
  const { send, error, busy } = useSend();
  return (
    <section>
      <h1>New case</h1>
      <p className="quiet">{WARNING}</p>
      <form className="card" onSubmit={(event) => void send('/reports', fields(event), ({ id }) => { window.location.hash = `#/reports/${id}`; })}>
      <label>Title <input name="title" minLength={3} maxLength={120} required placeholder="Money left my account" /></label>
      <label>What happened? Bangla, Banglish or English
        <textarea name="text" rows={6} minLength={3} maxLength={4000} required />
      </label>
      <p className="quiet">Add the amount, the time and the transaction ID if you know them. Never write your PIN or one-time code.</p>
      <Problem error={error} />
      <div className="bar"><button disabled={busy}>Send</button><a href="#/reports">Cancel</a></div>
      </form>
    </section>
  );
}

/** @param {{ id: string, viewer: any }} props */
export function ReportDetail({ id, viewer }) {
  const client = viewer.role === 'CLIENT';
  const { data, error, reload } = useData(`/reports/${id}`, 2000);
  const { send, error: problem, busy } = useSend();
  if (!data) return error ? <Problem error={error} /> : <p className="quiet">Loading…</p>;
  return (
    <section>
      <a className="back" href="#/reports">← All cases</a>
      <h1>{data.title}</h1>
      <p className="quiet">{client ? WARNING : `${data.client} says they use ${data.bank}. Nobody checked this. LLM cost $${Number(data.cost).toFixed(5)}`}</p>
      <ol className="thread" aria-live="polite">
        {data.messages.map((/** @type {any} */ message) => (
          <li key={message.id} className={message.fromClient ? 'card mine' : 'card'}>
            <strong>{message.fromClient ? (client ? 'You' : data.client) : 'Golden Hour'}</strong> <span className="quiet"><Time at={message.at} day /></span>
            <p className="lines">{message.text}</p>
            {message.reason && <p className="quiet">Why: {message.reason}{message.documents.length > 0 && ` (${message.documents.join(', ')})`}</p>}
            {message.doubts?.map((/** @type {string} */ doubt) => <p key={doubt} className="doubt">Unsure: {doubt}</p>)}
          </li>
        ))}
      </ol>
      {data.waiting && <p className="quiet" role="status">Writing an answer…</p>}
      <Problem error={problem ?? error} />
      {client && (
        <form className="card" onSubmit={(event) => {
          const form = event.currentTarget;
          void send(`/reports/${id}/messages`, fields(event), () => { form.reset(); void reload(); });
        }}>
          <label>Add a message <textarea name="text" rows={3} minLength={3} maxLength={4000} required /></label>
          <div className="bar"><button disabled={busy}>Send</button></div>
        </form>
      )}
    </section>
  );
}
