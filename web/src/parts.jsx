import { useCallback, useEffect, useState } from 'react';
import { api } from './api.js';

/** Load data and keep it fresh. @param {string} path @param {number} [everyMs] */
export function useData(path, everyMs = 0) {
  const [state, setState] = useState(/** @type {{ data: any, error: Error | null }} */ ({ data: null, error: null }));
  const reload = useCallback(async () => {
    try {
      const data = await api(path);
      setState({ data, error: null });
    } catch (error) {
      setState((old) => ({ data: old.data, error: /** @type {Error} */ (error) }));
    }
  }, [path]);
  useEffect(() => {
    void reload();
    if (!everyMs) return undefined;
    const timer = setInterval(reload, everyMs);
    return () => clearInterval(timer);
  }, [reload, everyMs]);
  return { ...state, reload };
}

/** City time. The city is at UTC+6. @param {{ at: string | number | null, day?: boolean }} props `day` adds the date */
export function Time({ at, day = false }) {
  if (!at) return <span className="quiet">–</span>;
  const date = new Date(at);
  return <time dateTime={date.toISOString()}>{date.toLocaleString('en-GB', { timeZone: 'Asia/Dhaka', hour: '2-digit', minute: '2-digit', ...(day ? { day: 'numeric', month: 'short' } : {}) })}</time>;
}

/** Whole taka, exact. An unknown amount is never shown as zero. @param {{ value: string | null | undefined }} props */
export const Taka = ({ value }) => (value == null ? <span className="quiet">not visible</span>
  : <span className="amount">{String(value).replace(/\B(?=(\d{3})+(?!\d))/gu, ',')} Tk</span>);

/** @param {{ value: string | number | null | undefined }} props */
export const Cost = ({ value }) => <span className="amount">${Number(value ?? 0).toFixed(5)}</span>;

const GOOD = ['RECOVERED', 'RELEASED', 'APPROVED', 'ACTIVE', 'FREEZE', 'DONE'];
const BAD = ['LOST', 'FAILED', 'SUSPENDED', 'LAPSED', 'REJECTED', 'UNKNOWN'];
/** Words first, colour second. @param {{ children: string | null | undefined }} props */
export function Badge({ children }) {
  if (!children) return <span className="quiet">–</span>;
  const tone = GOOD.includes(children) ? 'good' : BAD.includes(children) ? 'bad' : 'plain';
  return <span className={`badge ${tone}`}>{children.toLowerCase().replaceAll('_', ' ')}</span>;
}

/**
 * @param {{
 *   columns: { title: string, show: (row: any) => import('react').ReactNode }[], rows: any[] | null, empty?: string, onPick?: (row: any) => string
 * }} props `onPick` gives the link of a row
 */
export function Table({ columns, rows, empty = 'Nothing here yet.', onPick }) {
  if (!rows) return <p className="quiet">Loading…</p>;
  if (!rows.length) return <p className="quiet">{empty}</p>;
  return (
    <div className="scroll">
      <table>
        <thead><tr>{columns.map((column) => <th key={column.title}>{column.title}</th>)}</tr></thead>
        <tbody>
          {rows.map((row, i) => (
            <tr key={row.id ?? i}>
              {columns.map((column, at) => (
                <td key={column.title}>{at === 0 && onPick ? <a href={onPick(row)}>{column.show(row)}</a> : column.show(row)}</td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** Every sign-up names a bank. */
export function BankChoice() {
  const { data: banks } = useData('/banks');
  return (
    <label>Bank
      <select name="bank" required defaultValue="">
        <option value="" disabled>Choose your bank</option>
        {(banks ?? []).map((/** @type {any} */ bank) => <option key={bank.id} value={bank.id}>{bank.name}</option>)}
      </select>
    </label>
  );
}

/** @param {{ error: Error | null }} props */
export const Problem = ({ error }) => (error ? <p className="problem" role="alert">{error.message}</p> : null);
