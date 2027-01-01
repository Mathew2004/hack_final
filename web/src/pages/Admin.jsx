import { useState } from 'react';
import { api } from '../api.js';
import { Badge, Cost, Problem, Table, Time, useData } from '../parts.jsx';

export function Overview() {
  const { data, error } = useData('/admin/overview', 5000);
  if (!data) return error ? <Problem error={error} /> : <p className="quiet">Loading…</p>;
  const total = data.runs.reduce((/** @type {number} */ n, /** @type {any} */ run) => n + run.cases, 0);
  const open = data.runs.reduce((/** @type {number} */ n, /** @type {any} */ run) => n + run.open, 0);
  return (
    <section>
      <h1>Overview</h1>
      <Problem error={error} />
      <div className="figures metrics">
        <div><span>Cases</span><strong>{total}</strong></div>
        <div><span>Open</span><strong>{open}</strong></div>
        <div><span>Closed</span><strong>{total - open}</strong></div>
        <div><span>Total LLM cost</span><Cost value={data.totalCost} /></div>
      </div>
      <p className="caption">Case counts cover the latest 20 runs. Cost includes all runs.</p>
      <h2>Recent runs</h2>
      <Table rows={data.runs} columns={[
        { title: 'Run', show: (row) => row.run }, { title: 'City server', show: (row) => row.instance }, { title: 'State', show: (row) => <Badge>{row.status}</Badge> },
        { title: 'Cases', numeric: true, show: (row) => row.cases }, { title: 'Still open', numeric: true, show: (row) => row.open }, { title: 'Ends', show: (row) => <Time at={row.endsAt} /> },
      ]} />
      <h2>Failed and unresolved requests</h2>
      <Table rows={data.actions} empty="No failed or unresolved requests." onPick={(row) => row.caseId ? `#/cases/${row.caseId}` : null} columns={[
        { title: 'Request', show: (row) => `${row.run} · ${row.type.toLowerCase().replaceAll('_', ' ')}` }, { title: 'State', show: (row) => <Badge>{row.status}</Badge> },
        { title: 'Reason', show: (row) => row.reason ?? '–' }, { title: 'Times sent', numeric: true, show: (row) => row.tries },
      ]} />
      <h2>Failures and retries</h2>
      <Table rows={data.problems} empty="No failed or retrying jobs." columns={[
        { title: 'Work', show: (row) => `${row.run} · ${row.kind.toLowerCase().replaceAll('_', ' ')}` }, { title: 'State', show: (row) => <Badge>{row.status}</Badge> },
        { title: 'Error', show: (row) => row.error }, { title: 'Tries', numeric: true, show: (row) => row.attempts },
      ]} />
      <h2>Model usage</h2>
      <Table rows={data.spending} empty="No model calls recorded." columns={[
        { title: 'Run', show: (row) => row.run ?? 'Client portal' }, { title: 'Task', show: (row) => row.task.replaceAll('_', ' ') }, { title: 'Model', show: (row) => row.model },
        { title: 'Calls', numeric: true, show: (row) => row.calls }, { title: 'Failed', numeric: true, show: (row) => row.failed }, { title: 'Cost', numeric: true, show: (row) => <Cost value={row.cost} /> },
      ]} />
    </section>
  );
}

export function People() {
  const { data, error, reload } = useData('/admin/people');
  const [problem, setProblem] = useState(/** @type {Error | null} */ (null));
  /** @param {string} path @param {string} status */
  const set = (path, status) => api(path, { method: 'PUT', body: { status } }).then(() => reload(), setProblem);
  /** @param {string} path @param {string} status */
  const buttons = (path, status) => (
    <div className="bar">
      {status !== 'APPROVED' && <button type="button" onClick={() => void set(path, 'APPROVED')}>Approve</button>}
      {status !== 'SUSPENDED' && <button type="button" className="second" onClick={() => void set(path, 'SUSPENDED')}>Suspend</button>}
    </div>
  );
  return (
    <section>
      <h1>Banks, officers and clients</h1>
      <p className="quiet">Suspension blocks portal access. Case processing continues automatically.</p>
      <Problem error={problem ?? error} />
      <h2>Banks</h2>
      <Table rows={data?.banks ?? null} columns={[
        { title: 'Bank', show: (row) => row.name }, { title: 'Portal', show: (row) => <Badge>{row.status}</Badge> }, { title: 'Cases', numeric: true, show: (row) => row.cases },
        { title: 'Change', show: (row) => buttons(`/admin/banks/${row.id}`, row.status) },
      ]} />
      <h2>Officers</h2>
      <Table rows={data?.officers ?? null} empty="Nobody has signed up." columns={[
        { title: 'Email', show: (row) => row.email }, { title: 'Bank', show: (row) => row.bank }, { title: 'State', show: (row) => <Badge>{row.status}</Badge> },
        { title: 'Change', show: (row) => buttons(`/admin/officers/${row.id}`, row.status) },
      ]} />
      <h2>Clients</h2>
      <Table rows={data?.clients ?? null} empty="Nobody has signed up." columns={[
        { title: 'Email', show: (row) => row.email }, { title: 'Name', show: (row) => row.name }, { title: 'Says they use', show: (row) => row.bank }, { title: 'State', show: (row) => <Badge>{row.status}</Badge> },
        { title: 'Change', show: (row) => buttons(`/admin/clients/${row.id}`, row.status) },
      ]} />
    </section>
  );
}
