import { StrictMode, useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { api } from './api.js';
import { useData } from './parts.jsx';
import { Overview, People } from './pages/Admin.jsx';
import { Activity, Documents, Freezes, Notices } from './pages/Bank.jsx';
import { CaseDetail } from './pages/CaseDetail.jsx';
import { Cases } from './pages/Cases.jsx';
import { SignIn, SignUp } from './pages/SignIn.jsx';
import './style.css';

/** Each page with its menu name. The server checks every request again. */
const PAGES = {
  ADMIN: [['overview', 'Overview', Overview], ['cases', 'Cases', Cases], ['freezes', 'Freezes', Freezes], ['people', 'Banks', People], ['activity', 'Activity', Activity], ['documents', 'Documents', Documents]],
  OFFICER: [['cases', 'Cases', Cases], ['freezes', 'Freezes', Freezes], ['notices', 'Notices', Notices], ['activity', 'Activity', Activity], ['documents', 'Documents', Documents]],
};

/** The page is in the address after #, so links and the back button work. */
function useRoute() {
  const read = () => window.location.hash.replace(/^#\/?/u, '').split('/');
  const [route, setRoute] = useState(read);
  useEffect(() => {
    const change = () => setRoute(read());
    window.addEventListener('hashchange', change);
    return () => window.removeEventListener('hashchange', change);
  }, []);
  return route;
}

function App() {
  const { data: viewer, error, reload } = useData('/me');
  const [name, id] = useRoute();
  const [left, setLeft] = useState(false);
  if (!viewer && !error) return <p className="quiet">Loading…</p>;
  if (!viewer || left) return name === 'signup' ? <SignUp /> : <SignIn onDone={() => { setLeft(false); void reload(); }} />;

  const pages = PAGES[/** @type {'ADMIN' | 'OFFICER'} */ (viewer.role)];
  const Page = (pages.find(([key]) => key === name) ?? pages[0])[2];
  return (
    <>
      <nav>
        <strong>Golden Hour</strong>
        {pages.map(([key, title]) => <a key={String(key)} href={`#/${key}`} aria-current={key === name ? 'page' : undefined}>{String(title)}</a>)}
        <span className="quiet">{viewer.bank ?? 'Admin'} · {viewer.email}</span>
        <button type="button" className="second" onClick={() => void api('/logout', { method: 'POST' }).finally(() => setLeft(true))}>Sign out</button>
      </nav>
      <main>{name === 'cases' && id ? <CaseDetail id={id} /> : <Page />}</main>
    </>
  );
}

const root = document.getElementById('root');
if (!root) throw new Error('Missing application root');
createRoot(root).render(<StrictMode><App /></StrictMode>);
