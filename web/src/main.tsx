import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App';
import { PickPage } from './components/PickPage';
import './styles.css';
import { initTheme } from './lib/theme';

initTheme();

// ?pick=<id>: the desktop app opened this page in the system browser to choose from Google Drive.
const pick = new URLSearchParams(window.location.search).get('pick');

createRoot(document.getElementById('root')!).render(<StrictMode>{pick ? <PickPage id={pick} /> : <App />}</StrictMode>);
