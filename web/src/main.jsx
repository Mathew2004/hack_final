import { StrictMode, useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { Brand, Icon } from './Brand.jsx';
import { api } from './api.js';
import { Problem, useData } from './parts.jsx';
import { Overview, People } from './pages/Admin.jsx';
import { Activity, Documents, Freezes, Notices } from './pages/Bank.jsx';
import { CaseDetail } from './pages/CaseDetail.jsx';
import { Cases } from './pages/Cases.jsx';
import { ClientSignIn, ClientSignUp, NewReport, ReportDetail, Reports } from './pages/Client.jsx';
import { SignIn, SignUp } from './pages/SignIn.jsx';
import './style.css';

/** Each page with its menu name. The server checks every request again. */
const PAGES = /** @type {const} */ ({
  ADMIN: [['overview', 'Overview', Overview], ['cases', 'Cases', Cases], ['freezes', 'Freezes', Freezes], ['reports', 'Client reports', Reports], ['people', 'Banks', People], ['activity', 'Activity', Activity], ['documents', 'Documents', Documents]],
  OFFICER: [['cases', 'Cases', Cases], ['freezes', 'Freezes', Freezes], ['reports', 'Client reports', Reports], ['notices', 'Notices', Notices], ['activity', 'Activity', Activity], ['documents', 'Documents', Documents]],
  CLIENT: [['reports', 'My cases', Reports], ['new', 'New case', NewReport]],
});

/** The page is in the address after #, so links and the back button work. */
function useRoute() {
  const read = () => window.location.hash.replace(/^#\/?/u, '').split('/');
  const [route, setRoute] = useState(read);
  useEffect(() => {
    const change = () => { setRoute(read()); window.scrollTo(0, 0); };
    window.addEventListener('hashchange', change);
    return () => window.removeEventListener('hashchange', change);
  }, []);
  return route;
}

function App() {
  const { data: viewer, error, reload } = useData('/me');
  const [name, id] = useRoute();
  const [logoutError, setLogoutError] = useState(/** @type {Error | null} */ (null));
  const client = viewer?.role === 'CLIENT';
  async function signOut() {
    try {
      await api('/logout', { method: 'POST' });
      window.history.replaceState(null, '', client ? '/#/client' : '/');
      window.location.reload();
    } catch (failure) {
      setLogoutError(/** @type {Error} */ (failure));
    }
  }
  if (!viewer && !error) return <p className="quiet">Loading…</p>;
  if (!viewer) {
    const enter = () => void reload();
    if (name === 'client') return <ClientSignIn onDone={enter} />;
    if (name === 'client-signup') return <ClientSignUp onDone={enter} />;
    return name === 'signup' ? <SignUp /> : <SignIn onDone={enter} />;
  }

  const pages = PAGES[/** @type {'ADMIN' | 'OFFICER' | 'CLIENT'} */ (viewer.role)];
  const [active, , Page] = [...pages].find(([key]) => key === name) ?? pages[0];
  return (
    <div className="shell">
      <div className="rail">
        <Brand />
        <nav aria-label="Main">
          {pages.map(([key, title]) => (
            <a key={key} href={`#/${key}`} aria-current={key === active ? 'page' : undefined}>
              <Icon name={key} />{title}
            </a>
          ))}
        </nav>
        <div className="account">
          <div className="identity">
            <strong>{client ? 'Customer' : viewer.bank ? `${viewer.bank} · Fraud officer` : 'Administrator'}</strong>
            <span title={viewer.email}>{viewer.email}</span>
          </div>
          <button type="button" className="signout" title="Sign out" aria-label="Sign out"
            onClick={() => void signOut()}><Icon name="exit" /></button>
        </div>
      </div>
      <main className="workspace">
        <div className="context">
          <span><Icon name="people" size={16} />{client ? 'Customer portal' : viewer.bank ? `${viewer.bank} bank portal` : 'Admin console'}</span>
          <span><Icon name="clock" size={15} />City time (UTC+6)</span>
        </div>
        <Problem error={logoutError} />
        {name === 'cases' && id && !client ? <CaseDetail key={id} id={id} /> : name === 'reports' && id ? <ReportDetail key={id} id={id} viewer={viewer} /> : <Page viewer={viewer} />}
      </main>
    </div>
  );
}

const root = document.getElementById('root');
if (!root) throw new Error('Missing application root');
createRoot(root).render(<StrictMode><App /></StrictMode>);
