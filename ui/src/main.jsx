import { createRoot } from 'react-dom/client';
import { view } from '@forge/bridge';
import { Panel } from './Panel.jsx';
import { Settings } from './Settings.jsx';
import './style.css';

const root = createRoot(document.getElementById('root'));
const [context] = await Promise.all([view.getContext(), view.theme.enable().catch(() => {})]);
root.render(context.moduleKey === 'productive-project-settings' ? <Settings /> : <Panel />);
