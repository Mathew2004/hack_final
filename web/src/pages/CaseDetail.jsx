import { Badge, Cost, Problem, Table, Taka, Time, useData } from '../parts.jsx';

/** The parts of the loss. Together they are always the whole loss. */
const PARTS = /** @type {const} */ ([
  ['confirmed', 'Confirmed'], ['temporary', 'Temporary'], ['cash', 'Cashed out'],
  ['returned', 'Returned'], ['atRisk', 'At risk'], ['hidden', 'Not visible'],
]);

/** @param {{ id: string }} props */
export function CaseDetail({ id }) {
  const { data, error } = useData(`/cases/${id}`, 5000);
  if (!data) return error ? <Problem error={error} /> : <p className="quiet">Loading…</p>;
  const latest = data.steps.findLast((/** @type {any} */ step) => step.kind === 'DECISION' || step.kind === 'CLOSE');
  const doubts = [...new Set([
    ...(latest?.doubts ?? []),
    ...data.accounts.flatMap((/** @type {any} */ account) => account.unknown),
  ])];
  return (
    <section>
      <a className="back" href="#/cases">← All cases</a>
      <Problem error={error} />
      <header className="bar">
        <h1>{data.cityCaseId ?? 'Opening'}</h1>
        <Badge>{data.outcome && data.status === 'CLOSED' ? data.outcome : data.status}</Badge>
        {data.unsure && <Badge>UNSURE</Badge>}
        {data.urgentAt && <span className="expiry">Hold expires at <Time at={data.urgentAt} /></span>}
      </header>
      <p className="case-meta">{data.run} · {data.kind === 'RELEASE' ? 'Release request' : 'Theft report'} · {data.banks.join(' / ')} · Opened <Time at={data.openedAt} /> · LLM cost <Cost value={data.cost} /></p>

      {data.figures && (
        <div className="figures">
          <div className="total"><span>Verified loss</span><Taka value={data.figures.loss} /></div>
          {PARTS.map(([name, label]) => <div key={name}><span>{label}</span><Taka value={data.figures[name]} /></div>)}
        </div>
      )}

      <div className="columns">
        <div>
          <h2>Case timeline</h2>
          {!data.steps.length && <p className="empty">No steps recorded yet.</p>}
          <ol className="timeline">
            {data.steps.map((/** @type {any} */ step) => (
              <li key={step.id}>
                <Time at={step.cityAt} />
                <div>
                  <strong>{step.title}</strong>{step.result && <span> · {step.result}</span>}
                  {step.reason && <p>{step.reason}</p>}
                  {step.doubts.length > 0 && <p className="doubt">Uncertain · {step.doubts.join('; ')}</p>}
                  {(step.evidence.length > 0 || step.documents.length > 0) && (
                    <p className="quiet">{[...step.documents.map((/** @type {string} */ name) => `Document ${name}`), ...step.evidence].join(', ')}</p>
                  )}
                </div>
              </li>
            ))}
          </ol>
        </div>

        <aside>
          <div className="card decision">
            <h2>Latest decision</h2>
            {latest ? (
              <>
                <strong>{latest.result}</strong>
                <p>{latest.reason}</p>
                {latest.documents.length > 0 && <p className="sources">Documents · {latest.documents.join(', ')}</p>}
                {latest.evidence.length > 0 && <p className="sources">Evidence · {latest.evidence.join(', ')}</p>}
              </>
            ) : <p>No decision recorded yet.</p>}
            {doubts.length > 0 && <><h3 className="doubt">Uncertainties</h3><ul>{doubts.map((text) => <li key={String(text)}>{String(text)}</li>)}</ul></>}
          </div>
          {data.linked.length > 0 && (
            <div className="card">
              <h2>Linked cases</h2>
              <ul>{data.linked.map((/** @type {any} */ other) => <li key={other.id}><a href={`#/cases/${other.id}`}>{other.cityCaseId}</a>: same account {other.accounts.join(', ')}</li>)}</ul>
            </div>
          )}
          {data.messageToCaller && <div className="card"><h2>Reply to caller</h2><p>{data.messageToCaller}</p></div>}
          {data.reportToBank && <div className="card"><h2>Bank report</h2><p className="lines">{data.reportToBank}</p></div>}
        </aside>
      </div>

      <h2>Traced accounts</h2>
      <Table rows={data.accounts} empty="No account was traced." columns={[
        { title: 'Account', show: (row) => row.id }, { title: 'Bank', show: (row) => row.bank },
        { title: 'Decision', show: (row) => <Badge>{row.verdict}</Badge> },
        { title: 'Free', numeric: true, show: (row) => <Taka value={row.tracked} /> }, { title: 'Held', numeric: true, show: (row) => <Taka value={row.held} /> },
        { title: 'For', show: (row) => row.signs.join('; ') || '–' }, { title: 'Against', show: (row) => row.innocent.join('; ') || '–' },
        { title: 'Why not frozen', show: (row) => row.blocked ?? '–' },
      ]} />
      <h2>Freezes</h2>
      <Table rows={data.freezes} empty="No freeze." columns={[
        { title: 'Freeze', show: (row) => row.freezeId }, { title: 'Account', show: (row) => row.accountId },
        { title: 'Amount', numeric: true, show: (row) => <Taka value={row.amount} /> }, { title: 'Kind', show: (row) => (row.permanent ? 'Permanent' : 'Temporary') },
        { title: 'State', show: (row) => <Badge>{row.status}</Badge> }, { title: 'Document', show: (row) => row.basis ?? '–' },
        { title: 'Expires', show: (row) => <Time at={row.expiresAt} /> },
      ]} />
      <h2>Traced payments</h2>
      <Table rows={data.moves} empty="No payment was traced." columns={[
        { title: 'Payment', show: (row) => row.ref }, { title: 'At', show: (row) => <Time at={row.at} /> },
        { title: 'From', show: (row) => row.from ?? 'not visible' }, { title: 'To', show: (row) => row.to ?? 'not visible' },
        { title: 'Stolen part', numeric: true, show: (row) => <Taka value={row.amount} /> },
      ]} />
      <h2>Messages and answers</h2>
      <Table rows={[...data.messages.map((/** @type {any} */ item) => ({ ...item, info: 'Message' })), ...data.statements]} empty="No message from your bank's customers." columns={[
        { title: 'Id', show: (row) => row.id }, { title: 'At', show: (row) => <Time at={row.at} /> },
        { title: 'About', show: (row) => row.info }, { title: 'Text', show: (row) => row.text ?? '–' },
      ]} />
    </section>
  );
}
