import { useState } from 'react';
import { Icon } from '../Brand.jsx';
import { Badge, Cost, Problem, Table, Taka, Time, useData } from '../parts.jsx';

const filters = [['', 'All cases'], ['?open=1', 'Open'], ['?unsure=1', 'Uncertain']];

export function Cases() {
  const [filter, setFilter] = useState('');
  const [query, setQuery] = useState('');
  const { data, error } = useData(`/cases${filter}`, 5000);
  const rows = data?.filter((/** @type {any} */ row) =>
    [row.run, row.cityCaseId, ...row.banks].join(' ').toLowerCase().includes(query.trim().toLowerCase()));
  return (
    <section>
      <h1>Cases</h1>
      <div className="toolbar">
        <div className="filters" role="group" aria-label="Filter cases">
          {filters.map(([value, label]) => <button key={value} aria-pressed={filter === value} onClick={() => setFilter(value)}>{label}</button>)}
        </div>
        <label className="search">
          <Icon name="search" />
          <input aria-label="Search loaded cases" type="search" placeholder="Search case, run or bank" value={query} onChange={(e) => setQuery(e.target.value)} />
        </label>
      </div>
      <Problem error={error} />
      <Table rows={rows} empty={query || filter ? 'No cases match these filters.' : 'No cases yet.'} onPick={(row) => `#/cases/${row.id}`} columns={[
        { title: 'Case', show: (row) => <>{row.cityCaseId ?? 'Opening'}<small>{row.run} · <Time at={row.openedAt} /></small></> },
        { title: 'Type', show: (row) => <>{row.kind === 'RELEASE' ? 'Release request' : 'Theft report'}<small>{row.banks.join(' · ')}</small></> },
        { title: 'Status', show: (row) => <><Badge>{row.outcome && row.status === 'CLOSED' ? row.outcome : row.status}</Badge>{row.unsure && <small className="doubt">Uncertain</small>}</> },
        { title: 'Hold expires', show: (row) => row.urgentAt ? <span className="expiry"><Icon name="clock" size={14} /><Time at={row.urgentAt} /></span> : '–' },
        { title: 'Verified loss', numeric: true, show: (row) => (row.kind === 'RELEASE' ? '–' : <Taka value={row.figures?.loss} />) },
        { title: 'Confirmed frozen', numeric: true, show: (row) => (row.kind === 'RELEASE' ? '–' : <Taka value={row.figures?.confirmed} />) },
        { title: 'LLM cost', numeric: true, show: (row) => <Cost value={row.cost} /> },
      ]} />
      {data && <p className="caption">{rows.length} of {data.length} loaded · Up to 100 cases per filter · Refreshes every 5 seconds</p>}
    </section>
  );
}
