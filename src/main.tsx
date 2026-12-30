import { createRoot } from 'react-dom/client';
import './styles.css';
import { startSession } from './state/session.ts';
import { set } from './state/store.ts';
import { App, Guard } from './ui/App.tsx';

// Open as many panels as leave the editor room to breathe. The switches above the editor bring the others in.
set({ leftOpen: innerWidth >= 1180, rightOpen: innerWidth >= 1360, bottomOpen: innerHeight >= 740, ...(innerWidth < 760 ? { tab: 'create' } : {}) });

const root = document.getElementById('root');
if (root) createRoot(root).render(<Guard><App /></Guard>);
void startSession();
