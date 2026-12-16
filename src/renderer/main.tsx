import { createRoot } from 'react-dom/client';
import './styles/tokens.css';
import './styles/base.css';
import './styles/chrome.css';
import './styles/pages.css';
import './styles/palette.css';
import './styles/deck.css';
import './styles/desk.css';
import './styles/peek.css';
import './styles/studio.css';
import './styles/guard.css';
import './styles/flow.css';
import './island/island.css';
import { ChromeApp } from './chrome/App';
import { OverlayApp } from './overlay/OverlayApp';

const surface = new URLSearchParams(location.search).get('surface');
document.body.classList.toggle('overlay-surface', surface === 'overlay');
// Theme before first paint, from the OS, until the first snapshot arrives.
document.documentElement.dataset.theme = matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';

createRoot(document.getElementById('root')!).render(surface === 'overlay' ? <OverlayApp /> : <ChromeApp />);
