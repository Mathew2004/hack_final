import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import './style.css';

function App() {
  return (
    <main>
      <span>BYTE CITY / DEVELOPMENT</span>
      <h1>Golden Hour</h1>
      <p>The portal is under construction. Event processing is disabled.</p>
      <a href="/health/live">Check API health →</a>
    </main>
  );
}

const root = document.getElementById('root');
if (!root) throw new Error('Missing application root');
createRoot(root).render(<StrictMode><App /></StrictMode>);
