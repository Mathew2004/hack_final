import { useCallback, useEffect, useRef, useState } from 'react';
import { Icon } from './Brand.jsx';
import { api, ApiError } from './api.js';

/** Load data and keep it fresh. @param {string} path @param {number} [everyMs] */
export function useData(path, everyMs = 0) {
  const [state, setState] = useState(/** @type {{ data: any, error: Error | null }} */ ({ data: null, error: null }));
  const request = useRef(0);
  const pending = useRef(false);
  const reload = useCallback(async () => {
    const current = ++request.current;
    pending.current = true;
    try {
      const data = await api(path);
      if (current === request.current) setState({ data, error: null });
    } catch (error) {
      if (current !== request.current) return;
      const denied = error instanceof ApiError && [401, 403, 404].includes(error.status);
      setState((old) => ({ data: denied ? null : old.data, error: /** @type {Error} */ (error) }));
    } finally {
      if (current === request.current) pending.current = false;
    }
  }, [path]);
  useEffect(() => {
    setState({ data: null, error: null });
    void reload();
    const timer = everyMs ? setInterval(() => { if (!pending.current) void reload(); }, everyMs) : undefined;
    return () => { request.current++; clearInterval(timer); };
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

const GOOD = ['RECOVERED', 'RELEASED', 'APPROVED', 'ACTIVE', 'FREEZE', 'DONE', 'RUNNING'];
const BAD = ['LOST', 'FAILED', 'SUSPENDED', 'LAPSED', 'REJECTED', 'UNKNOWN'];
const WARN = ['PENDING', 'UNSURE', 'PARTIAL', 'UNDER_REVIEW', 'CLOSING'];
/** Words first, colour second. @param {{ children: string | null | undefined }} props */
export function Badge({ children }) {
  if (!children) return <span className="quiet">–</span>;
  const tone = GOOD.includes(children) ? 'good' : BAD.includes(children) ? 'bad' : WARN.includes(children) ? 'warn' : children === 'OPEN' ? 'open' : 'plain';
  return <span className={`badge ${tone}`}>{children.toLowerCase().replaceAll('_', ' ')}</span>;
}

/**
 * @param {{
 *   columns: { title: string, numeric?: boolean, show: (row: any) => import('react').ReactNode }[], rows: any[] | null, empty?: string, onPick?: (row: any) => string | null
 * }} props `onPick` gives the link of a row
 */
export function Table({ columns, rows, empty = 'No records yet.', onPick }) {
  if (!rows) return <p className="quiet">Loading…</p>;
  if (!rows.length) return <div className="empty"><Icon name="cases" size={21} />{empty}</div>;
  return (
    <div className="scroll">
      <table>
        <thead><tr>{columns.map((column) => <th scope="col" className={column.numeric ? 'numeric' : undefined} key={column.title}>{column.title}</th>)}</tr></thead>
        <tbody>
          {rows.map((row, i) => {
            const href = onPick?.(row);
            return (
              <tr key={row.id ?? i} className={href ? 'linked' : undefined}
                onClick={href ? (e) => {
                  if (e.target instanceof Element && !e.target.closest('a') && !window.getSelection()?.toString()) window.location.hash = href;
                } : undefined}>
                {columns.map((column, at) => (
                  <td data-label={column.title} className={column.numeric ? 'numeric' : undefined} key={column.title}>
                    {at === 0 && href ? <a href={href}>{column.show(row)}</a> : column.show(row)}
                  </td>
                ))}
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

/** Every sign-up names a bank. */
export function BankChoice() {
  const { data: banks, error } = useData('/banks');
  return (
    <label>Bank
      <select name="bank" required defaultValue="">
        <option value="" disabled>Choose your bank</option>
        {(banks ?? []).map((/** @type {any} */ bank) => <option key={bank.id} value={bank.id}>{bank.name}</option>)}
      </select>
      <Problem error={error} />
    </label>
  );
}

/** @param {{ error: Error | null }} props */
export const Problem = ({ error }) => (error ? <p className="problem" role="alert">{error.message}</p> : null);
