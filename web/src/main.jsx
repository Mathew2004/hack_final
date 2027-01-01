import { StrictMode, useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { api } from './api.js';
import { useData } from './parts.jsx';
import { Overview, People } from './pages/Admin.jsx';
import { Activity, Documents, Freezes, Notices } from './pages/Bank.jsx';
import { CaseDetail } from './pages/CaseDetail.jsx';
import { Cases } from './pages/Cases.jsx';
import { ClientSignIn, ClientSignUp, NewReport, ReportDetail, Reports } from './pages/Client.jsx';
import { SignIn, SignUp } from './pages/SignIn.jsx';
import './style.css';

/** Each page with its menu name. The server checks every request again. */
const PAGES = {
  ADMIN: [['overview', 'Overview', Overview], ['cases', 'Cases', Cases], ['freezes', 'Freezes', Freezes], ['reports', 'Client reports', Reports], ['people', 'Banks', People], ['activity', 'Activity', Activity], ['documents', 'Documents', Documents]],
  OFFICER: [['cases', 'Cases', Cases], ['freezes', 'Freezes', Freezes], ['reports', 'Client reports', Reports], ['notices', 'Notices', Notices], ['activity', 'Activity', Activity], ['documents', 'Documents', Documents]],
  CLIENT: [['reports', 'My cases', Reports], ['new', 'New case', NewReport]],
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
  const enter = () => { void reload().then(() => setLeft(false)); };
  if (!viewer || left) {
    if (name === 'client') return <ClientSignIn onDone={enter} />;
    if (name === 'client-signup') return <ClientSignUp onDone={enter} />;
    return name === 'signup' ? <SignUp /> : <SignIn onDone={enter} />;
  }

  const pages = PAGES[/** @type {'ADMIN' | 'OFFICER' | 'CLIENT'} */ (viewer.role)];
  const Page = (pages.find(([key]) => key === name) ?? pages[0])[2];
  return (
    <>
      <nav>
        <strong>Golden Hour</strong>
        {pages.map(([key, title]) => <a key={String(key)} href={`#/${key}`} aria-current={key === name ? 'page' : undefined}>{String(title)}</a>)}
        <span className="quiet">{viewer.bank ?? 'Admin'} · {viewer.email}</span>
        <button type="button" className="second" onClick={() => void api('/logout', { method: 'POST' }).finally(() => {
          window.location.hash = viewer.role === 'CLIENT' ? '#/client' : '#/';
          setLeft(true);
        })}>Sign out</button>
      </nav>
      <main>{name === 'cases' && id && viewer.role !== 'CLIENT' ? <CaseDetail id={id} /> : name === 'reports' && id ? <ReportDetail key={id} id={id} viewer={viewer} /> : <Page viewer={viewer} />}</main>
    </>
  );
}

const root = document.getElementById('root');
if (!root) throw new Error('Missing application root');
createRoot(root).render(<StrictMode><App /></StrictMode>);
