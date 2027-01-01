import { useState } from 'react';
import { Badge, Cost, Problem, Table, Taka, Time, useData } from '../parts.jsx';

export function Cases() {
  const [filter, setFilter] = useState('');
  const { data, error } = useData(`/cases${filter}`, 5000);
  return (
    <section>
      <header className="bar">
        <h1>Cases</h1>
        <label>Show
          <select value={filter} onChange={(event) => setFilter(event.target.value)}>
            <option value="">All cases</option>
            <option value="?open=1">Open cases</option>
            <option value="?unsure=1">Cases we are unsure about</option>
          </select>
        </label>
      </header>
      <Problem error={error} />
      <Table rows={data} onPick={(row) => `#/cases/${row.id}`} columns={[
        { title: 'Case', show: (row) => `${row.run} · ${row.cityCaseId ?? 'opening'}` },
        { title: 'About', show: (row) => (row.kind === 'RELEASE' ? 'Unfreeze request' : 'Theft report') },
        { title: 'State', show: (row) => <Badge>{row.outcome && row.status === 'CLOSED' ? row.outcome : row.status}</Badge> },
        { title: 'Hold expires', show: (row) => <Time at={row.urgentAt} /> },
        { title: 'Unsure', show: (row) => (row.unsure ? 'Yes' : '') },
        { title: 'Loss', show: (row) => (row.kind === 'RELEASE' ? '–' : <Taka value={row.figures?.loss} />) },
        { title: 'Frozen', show: (row) => (row.kind === 'RELEASE' ? '–' : <Taka value={row.figures?.confirmed} />) },
        { title: 'Banks', show: (row) => row.banks.join(', ') },
        { title: 'Opened', show: (row) => <Time at={row.openedAt} /> },
        { title: 'LLM cost', show: (row) => <Cost value={row.cost} /> },
      ]} />
    </section>
  );
}
