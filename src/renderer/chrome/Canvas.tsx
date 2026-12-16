import type { RefObject } from 'react';
import type { TabSnapshot, WindowSnapshot } from '../../shared/types';
import { hostOf } from '../../shared/url';
import { send } from '../lib/bridge';
import { Icon } from '../icons/Icon';
import { StartPage } from './StartPage';
import { SettingsPage } from '../pages/Settings';
import { HistoryPage } from '../pages/History';
import { DownloadsPage } from '../pages/Downloads';
import { LibraryPage } from '../features/flow/LibraryPage';

/**
 * The framed canvas. For a live web tab it stays empty: the page's native view
 * is placed exactly over it. Everything else drawn here is trusted UI.
 */
export function Canvas({
  s,
  canvasRef,
  width,
}: {
  s: WindowSnapshot;
  canvasRef: RefObject<HTMLDivElement | null>;
  /** A fixed sheet width in screen px, or null to fill the table. */
  width: number | null;
}) {
  const tab = s.tabs.find((t) => t.id === s.activeTabId) ?? null;
  let body: React.ReactNode = null;
  let kind = 'web';

  if (!tab) {
    kind = 'start';
    body = <StartPage s={s} />;
  } else if (tab.kind === 'internal') {
    kind = 'page';
    body =
      tab.page === 'settings' ? <SettingsPage s={s} />
      : tab.page === 'history' ? <HistoryPage />
      : tab.page === 'library' ? <LibraryPage s={s} />
      : <DownloadsPage s={s} />;
  } else if (tab.crashed) {
    kind = 'state';
    body = <Crashed tab={tab} />;
  } else if (tab.error) {
    kind = 'state';
    body = <LoadError tab={tab} httpsOnlyFailed={!!s.guard.tabs[tab.id]?.httpsFailed} />;
  }

  return (
    <div
      className="canvas"
      ref={canvasRef}
      data-kind={kind}
      key={kind === 'page' ? tab?.page : kind}
      style={width !== null ? { width } : undefined}
    >
      {body}
    </div>
  );
}

function Crashed({ tab }: { tab: TabSnapshot }) {
  return (
    <div className="state-panel" role="alert">
      <Icon name="broken" size={24} className="state-icon" />
      <h1 className="state-title">This tab stopped working</h1>
      <p className="state-text">
        The page on {hostOf(tab.url) || 'this tab'} ended unexpectedly. Other tabs are fine. Reloading starts it again; anything not
        saved on the page is lost.
      </p>
      <div className="state-actions">
        <button className="btn btn-primary" onClick={() => void send({ type: 'tab.reload', id: tab.id })} autoFocus>
          Reload page
        </button>
      </div>
    </div>
  );
}

const ERRORS: Record<number, string> = {
  [-105]: 'The address doesn’t lead anywhere. Check the spelling, or whether you’re online.',
  [-106]: 'You seem to be offline. Pages you open again once connected will load normally.',
  [-102]: 'The server refused the connection. If it’s your own dev server, it may not be running.',
  [-118]: 'The server took too long to answer.',
  [-7]: 'The server took too long to answer.',
  [-109]: 'The address is unreachable from this network.',
  [-21]: 'The network changed while loading. Trying again usually works.',
  [-6]: 'There is no file at that location.',
  [-10]: 'Access to that file was denied.',
};

function LoadError({ tab, httpsOnlyFailed }: { tab: TabSnapshot; httpsOnlyFailed: boolean }) {
  const e = tab.error!;
  const host = hostOf(e.url) || e.url;
  const back = tab.canGoBack;

  if (e.certificate) {
    return (
      <div className="state-panel" role="alert">
        <Icon name="lock" size={24} className="state-icon state-icon--caution" />
        <h1 className="state-title">This connection isn’t private</h1>
        <p className="state-text">
          FORMA stopped loading <strong>{host}</strong> because its certificate couldn’t be verified. Nothing was sent to the site.
          Someone may be trying to impersonate it, or it is misconfigured.
        </p>
        <p className="state-code mono">{e.description}</p>
        <div className="state-actions">
          {back && (
            <button className="btn btn-primary" onClick={() => void send({ type: 'tab.back', id: tab.id })} autoFocus>
              Go back
            </button>
          )}
          <button className="btn btn-secondary" onClick={() => void send({ type: 'tab.reload', id: tab.id })}>
            Try again
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="state-panel" role="alert">
      <Icon name={e.code === -106 ? 'offline' : 'broken'} size={24} className="state-icon" />
      <h1 className="state-title">Can’t reach {host}</h1>
      <p className="state-text">{ERRORS[e.code] ?? 'The page couldn’t be loaded.'}</p>
      {(e.canRetryHttp || httpsOnlyFailed) && (
        <p className="state-text">
          FORMA tried a private (HTTPS) connection first. The site may only offer an unencrypted one.
        </p>
      )}
      <p className="state-code mono">{e.description}</p>
      <div className="state-actions">
        <button className="btn btn-primary" onClick={() => void send({ type: 'tab.reload', id: tab.id })} autoFocus>
          Try again
        </button>
        {e.canRetryHttp && !httpsOnlyFailed && (
          <button className="btn btn-secondary" onClick={() => void send({ type: 'tab.retryHttp', id: tab.id })}>
            Load without HTTPS
          </button>
        )}
        {httpsOnlyFailed && (
          <button className="btn btn-secondary" onClick={() => loadOverHttp(tab)}>
            Load without HTTPS for this site
          </button>
        )}
        {back && (
          <button className="btn btn-quiet" onClick={() => void send({ type: 'tab.back', id: tab.id })}>
            Go back
          </button>
        )}
      </div>
    </div>
  );
}

/** HTTPS-Only refused this site: allow plain HTTP for its host, then load it that way. */
function loadOverHttp(tab: TabSnapshot): void {
  let url: URL;
  try {
    url = new URL(tab.error?.url || tab.url);
  } catch {
    return;
  }
  url.protocol = 'http:';
  void send({ type: 'guard.site', host: url.hostname, what: 'http', allow: true });
  void send({ type: 'tab.navigate', id: tab.id, input: url.toString() });
}
