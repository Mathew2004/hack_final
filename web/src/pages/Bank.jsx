import { useState } from 'react';
import { api } from '../api.js';
import { Badge, Problem, Table, Taka, Time, useData } from '../parts.jsx';

export function Freezes() {
  const { data, error } = useData('/freezes', 5000);
  return (
    <section>
      <h1>Freezes</h1>
      <Problem error={error} />
      <Table rows={data} onPick={(row) => (row.caseId ? `#/cases/${row.caseId}` : '#/freezes')} columns={[
        { title: 'Freeze', show: (row) => `${row.run} · ${row.freezeId}` }, { title: 'Account', show: (row) => row.accountId },
        { title: 'Amount', show: (row) => <Taka value={row.amount} /> }, { title: 'Kind', show: (row) => (row.permanent ? 'Permanent' : 'Temporary') },
        { title: 'State', show: (row) => <Badge>{row.status}</Badge> }, { title: 'Document', show: (row) => row.basis ?? '–' },
        { title: 'Expires', show: (row) => <Time at={row.expiresAt} /> },
      ]} />
    </section>
  );
}

export function Documents() {
  const { data, error } = useData('/documents');
  return (
    <section>
      <h1>Bank documents</h1>
      <p className="quiet">These are read-only. Only these documents can allow a freeze.</p>
      <Problem error={error} />
      {(data ?? []).map((/** @type {any} */ item) => (
        <details key={item.id} className="card">
          <summary><strong>{item.cityId}</strong> {item.title} <span className="quiet">in force from {item.effective}{item.run ? `, only in ${item.run}` : ''}</span></summary>
          <p className="lines">{item.body ?? 'The text of this PDF could not be read.'}</p>
        </details>
      ))}
    </section>
  );
}

export function Notices() {
  const { data, error, reload } = useData('/notices');
  const [problem, setProblem] = useState(/** @type {Error | null} */ (null));
  const [editing, setEditing] = useState(/** @type {{ id: number, body: string } | null} */ (null));
  /** @param {Promise<unknown>} work */
  const run = (work) => work.then(() => {
    setEditing(null);
    setProblem(null);
    return reload();
  }, setProblem);
  return (
    <section>
      <h1>Notices</h1>
      <p className="quiet">The next answer to a customer uses these at once. A notice can never allow a freeze.</p>
      <form className="card" key={editing?.id ?? 'new'} onSubmit={(event) => {
        event.preventDefault();
        const form = event.currentTarget;
        const body = { body: String(new FormData(form).get('body')) };
        void run(api(editing ? `/notices/${editing.id}` : '/notices', { method: editing ? 'PUT' : 'POST', body })).then(() => form.reset());
      }}>
        <label>{editing ? 'Change the notice' : 'New notice'}
          <textarea name="body" rows={3} minLength={3} maxLength={1000} required defaultValue={editing?.body} placeholder="On Thursday our branches close at 2 PM." />
        </label>
        <div className="bar"><button>Save</button>{editing && <button type="button" className="second" onClick={() => setEditing(null)}>Cancel</button>}</div>
      </form>
      <Problem error={problem ?? error} />
      <Table rows={data} empty="No notices." columns={[
        { title: 'Notice', show: (row) => row.body },
        { title: 'Change', show: (row) => (
          <div className="bar">
            <button type="button" className="second" onClick={() => setEditing(row)}>Edit</button>
            <button type="button" className="second" onClick={() => void run(api(`/notices/${row.id}`, { method: 'DELETE' }))}>Remove</button>
          </div>
        ) },
      ]} />
    </section>
  );
}

export function Activity() {
  const { data, error } = useData('/activity', 5000);
  return (
    <section>
      <h1>Replies and rule changes</h1>
      <Problem error={error} />
      <Table rows={data} columns={[
        { title: 'At', show: (row) => <Time at={row.cityAt} /> }, { title: 'Run', show: (row) => row.run }, { title: 'What', show: (row) => row.title },
        { title: 'Result', show: (row) => row.result }, { title: 'Why', show: (row) => row.reason ?? '–' }, { title: 'Sources', show: (row) => row.documents.join(', ') || '–' },
      ]} />
    </section>
  );
}
