import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import App from './App';
import { initServerTarget } from './api';
import { applyDevicePrefs, loadDevicePrefs } from './prefs';
import './styles.css';
import './styles-black.css';
import './styles-phone.css';

applyDevicePrefs(loadDevicePrefs());

const root = document.getElementById('root');
if (root) {
  const container = root;
  // Read the desktop app's server target before the first API call.
  void initServerTarget().finally(() => {
    createRoot(container).render(
      <StrictMode>
        <App />
      </StrictMode>,
    );
  });
}
