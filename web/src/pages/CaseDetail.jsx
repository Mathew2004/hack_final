import { Badge, Cost, Problem, Table, Taka, Time, useData } from '../parts.jsx';

/** The parts of the loss. Together they are always the whole loss. */
const PARTS = /** @type {const} */ ([
  ['confirmed', 'Frozen for good'], ['temporary', 'Frozen for now'], ['cash', 'Taken out as cash'],
  ['returned', 'Back with the victim'], ['atRisk', 'Still free to move'], ['hidden', 'Not visible'],
]);

/** @param {{ id: string }} props */
export function CaseDetail({ id }) {
  const { data, error } = useData(`/cases/${id}`, 5000);
  if (!data) return error ? <Problem error={error} /> : <p className="quiet">Loading…</p>;
  const latest = data.steps.findLast((/** @type {any} */ step) => step.kind === 'DECISION' || step.kind === 'CLOSE');
  const doubts = [...new Set(data.accounts.flatMap((/** @type {any} */ account) => account.unknown))];
  return (
    <section>
      <p><a href="#/cases">← All cases</a></p>
      <header className="bar">
        <h1>{data.run} · {data.cityCaseId ?? 'opening'}</h1>
        <Badge>{data.outcome && data.status === 'CLOSED' ? data.outcome : data.status}</Badge>
        {data.unsure && <Badge>UNSURE</Badge>}
        {data.urgentAt && <span>Hold expires at <Time at={data.urgentAt} /></span>}
        <span className="quiet">LLM cost <Cost value={data.cost} /></span>
      </header>

      {data.figures && (
        <div className="figures">
          <div className="total"><span>Verified loss</span><Taka value={data.figures.loss} /></div>
          {PARTS.map(([name, label]) => <div key={name}><span>{label}</span><Taka value={data.figures[name]} /></div>)}
        </div>
      )}

      <div className="columns">
        <div>
          <h2>What happened</h2>
          <ol className="timeline">
            {data.steps.map((/** @type {any} */ step) => (
              <li key={step.id}>
                <Time at={step.cityAt} />
                <div>
                  <strong>{step.title}</strong>{step.result && <span> · {step.result}</span>}
                  {step.reason && <p>{step.reason}</p>}
                  {step.doubts.length > 0 && <p className="doubt">Not certain: {step.doubts.join('; ')}</p>}
                  {(step.evidence.length > 0 || step.documents.length > 0) && (
                    <p className="quiet">{[...step.documents.map((/** @type {string} */ name) => `Document ${name}`), ...step.evidence].join(', ')}</p>
                  )}
                </div>
              </li>
            ))}
          </ol>
        </div>

        <aside>
          <div className="card">
            <h2>Decision</h2>
            <p>{latest ? <><strong>{latest.result}</strong>. {latest.reason}</> : 'No decision yet.'}</p>
            {doubts.length > 0 && <><h3>We do not know</h3><ul>{doubts.map((text) => <li key={String(text)}>{String(text)}</li>)}</ul></>}
          </div>
          {data.linked.length > 0 && (
            <div className="card">
              <h2>Linked cases</h2>
              <ul>{data.linked.map((/** @type {any} */ other) => <li key={other.id}><a href={`#/cases/${other.id}`}>{other.cityCaseId}</a>: same account {other.accounts.join(', ')}</li>)}</ul>
            </div>
          )}
          {data.messageToCaller && <div className="card"><h2>Told the caller</h2><p>{data.messageToCaller}</p></div>}
          {data.reportToBank && <div className="card"><h2>Told the bank</h2><p className="lines">{data.reportToBank}</p></div>}
        </aside>
      </div>

      <h2>Accounts the money reached</h2>
      <Table rows={data.accounts} empty="No account was traced." columns={[
        { title: 'Account', show: (row) => row.id }, { title: 'Bank', show: (row) => row.bank },
        { title: 'Decision', show: (row) => <Badge>{row.verdict}</Badge> },
        { title: 'Free', show: (row) => <Taka value={row.tracked} /> }, { title: 'Held', show: (row) => <Taka value={row.held} /> },
        { title: 'For', show: (row) => row.signs.join('; ') || '–' }, { title: 'Against', show: (row) => row.innocent.join('; ') || '–' },
        { title: 'Why not frozen', show: (row) => row.blocked ?? '–' },
      ]} />
      <h2>Freezes</h2>
      <Table rows={data.freezes} empty="No freeze." columns={[
        { title: 'Freeze', show: (row) => row.freezeId }, { title: 'Account', show: (row) => row.accountId },
        { title: 'Amount', show: (row) => <Taka value={row.amount} /> }, { title: 'Kind', show: (row) => (row.permanent ? 'Permanent' : 'Temporary') },
        { title: 'State', show: (row) => <Badge>{row.status}</Badge> }, { title: 'Document', show: (row) => row.basis ?? '–' },
        { title: 'Expires', show: (row) => <Time at={row.expiresAt} /> },
      ]} />
      <h2>Traced payments</h2>
      <Table rows={data.moves} empty="No payment was traced." columns={[
        { title: 'Payment', show: (row) => row.ref }, { title: 'At', show: (row) => <Time at={row.at} /> },
        { title: 'From', show: (row) => row.from ?? 'not visible' }, { title: 'To', show: (row) => row.to ?? 'not visible' },
        { title: 'Stolen part', show: (row) => <Taka value={row.amount} /> },
      ]} />
      <h2>Messages and answers</h2>
      <Table rows={[...data.messages.map((/** @type {any} */ item) => ({ ...item, info: 'Message' })), ...data.statements]} empty="No message from your bank's customers." columns={[
        { title: 'Id', show: (row) => row.id }, { title: 'At', show: (row) => <Time at={row.at} /> },
        { title: 'About', show: (row) => row.info }, { title: 'Text', show: (row) => row.text ?? '–' },
      ]} />
    </section>
  );
}
