import { useState } from 'react';
import { Icon } from '../Brand.jsx';
import { api } from '../api.js';
import { Badge, Problem, Table, Taka, Time, useData } from '../parts.jsx';

export function Freezes() {
  const { data, error } = useData('/freezes', 5000);
  return (
    <section>
      <h1>Freezes</h1>
      <Problem error={error} />
      <Table rows={data} onPick={(row) => (row.caseId ? `#/cases/${row.caseId}` : null)} columns={[
        { title: 'Freeze', show: (row) => `${row.run} · ${row.freezeId}` }, { title: 'Account', show: (row) => row.accountId },
        { title: 'Amount', numeric: true, show: (row) => <Taka value={row.amount} /> }, { title: 'Kind', show: (row) => (row.permanent ? 'Permanent' : 'Temporary') },
        { title: 'State', show: (row) => <Badge>{row.status}</Badge> }, { title: 'Document', show: (row) => row.basis ?? '–' },
        { title: 'Expires', show: (row) => <Time at={row.expiresAt} /> },
      ]} />
    </section>
  );
}

export function Documents() {
  const { data, error } = useData('/documents');
  const [query, setQuery] = useState('');
  const matches = data?.filter((/** @type {any} */ item) =>
    [item.cityId, item.title, item.issuer].join(' ').toLowerCase().includes(query.trim().toLowerCase()));
  return (
    <section>
      <h1>Bank documents</h1>
      <p className="quiet">Read-only policies and circulars. Only bank documents can authorize a freeze.</p>
      <Problem error={error} />
      <div className="toolbar">
        <label className="search">
          <Icon name="search" />
          <input type="search" value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search title, ID or issuer" aria-label="Search documents" />
        </label>
        {matches && <span className="quiet">{matches.length} documents</span>}
      </div>
      {matches?.length === 0 && <div className="empty">{query ? 'No matching documents.' : 'No documents available.'}</div>}
      {!data && !error && <p className="quiet">Loading…</p>}
      {(matches ?? []).map((/** @type {any} */ item) => (
        <details key={item.id} className="card">
          <summary><strong>{item.cityId}</strong> {item.title} <small>{item.issuer} · Effective {item.effective}{item.run ? `, only in ${item.run}` : ''}</small></summary>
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
  const [busy, setBusy] = useState(false);
  /** @param {Promise<unknown>} work @param {HTMLFormElement} [form] */
  async function run(work, form) {
    setBusy(true);
    try {
      await work;
      form?.reset();
      setEditing(null);
      setProblem(null);
      await reload();
    } catch (failure) {
      setProblem(/** @type {Error} */ (failure));
    } finally {
      setBusy(false);
    }
  }
  return (
    <section>
      <h1>Notices</h1>
      <p className="quiet">Changes apply to the next customer reply. Notices cannot authorize a freeze.</p>
      <form className="card" key={editing?.id ?? 'new'} onSubmit={(event) => {
        event.preventDefault();
        const form = event.currentTarget;
        const body = { body: String(new FormData(form).get('body')) };
        void run(api(editing ? `/notices/${editing.id}` : '/notices', { method: editing ? 'PUT' : 'POST', body }), form);
      }}>
        <label>{editing ? 'Change the notice' : 'New notice'}
          <textarea disabled={busy} name="body" rows={3} minLength={3} maxLength={1000} required defaultValue={editing?.body} placeholder="On Thursday our branches close at 2 PM." />
        </label>
        <div className="bar"><button disabled={busy}>{editing ? 'Save changes' : 'Save notice'}</button>{editing && <button disabled={busy} type="button" className="second" onClick={() => setEditing(null)}>Cancel</button>}</div>
      </form>
      <Problem error={problem ?? error} />
      <Table rows={data} empty="No notices." columns={[
        { title: 'Notice', show: (row) => row.body },
        { title: 'Change', show: (row) => (
          <div className="bar">
            <button disabled={busy} type="button" className="second" onClick={() => setEditing(row)}>Edit</button>
            <button disabled={busy} type="button" className="second" onClick={() => void run(api(`/notices/${row.id}`, { method: 'DELETE' }))}>Remove</button>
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
      <h1>Activity</h1>
      <p className="quiet">Customer replies and rule changes across runs.</p>
      <Problem error={error} />
      <Table rows={data} columns={[
        { title: 'Time', show: (row) => <Time at={row.cityAt} /> }, { title: 'Run', show: (row) => row.run }, { title: 'Event', show: (row) => row.title },
        { title: 'Result', show: (row) => row.result }, { title: 'Reason', show: (row) => row.reason ?? '–' }, { title: 'Sources', show: (row) => row.documents.join(', ') || '–' },
      ]} />
    </section>
  );
}
