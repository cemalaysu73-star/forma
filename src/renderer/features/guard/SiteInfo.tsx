// Site information for the active tab (identity, connection, permissions, blocked
// trackers), shown in the trusted chrome when the security chip is opened.
// Owned by the guard workstream.
//
// Everything here is read from state main already holds. The certificate is the one Chromium
// verified for this connection; FORMA records it and never decides on Chromium's behalf.

import { useCallback, useEffect, useRef, useState } from 'react';
import type { CertInfo, ExceptionKind, SiteInfoData, TabGuard } from '../../../shared/features/guard';
import { EMPTY_TAB_GUARD } from '../../../shared/features/guard';
import type { SecurityState, SitePermission, TabSnapshot, WindowSnapshot } from '../../../shared/types';
import { Icon } from '../../icons/Icon';
import { query, send } from '../../lib/bridge';
import { ConfirmButton, PERMISSION_LABEL, Switch } from '../../pages/Settings';

const STATE: Record<SecurityState, { title: string; body: string; tone: 'ok' | 'warn' | 'quiet' }> = {
  secure: {
    title: 'Connection is encrypted',
    body: 'FORMA checked this site’s certificate. That shows who you are connected to, not that the site is trustworthy.',
    tone: 'ok',
  },
  insecure: {
    title: 'Connection is not encrypted',
    body: 'Anything you send or receive here can be read or changed by others on the network. Do not enter passwords or card details.',
    tone: 'warn',
  },
  local: { title: 'Local address', body: 'This page comes from a server on this computer or your own network.', tone: 'quiet' },
  file: { title: 'Local file', body: 'This page is a file on this computer. It was not loaded from the internet.', tone: 'quiet' },
  internal: { title: 'FORMA page', body: 'This page is part of FORMA. It is not a website.', tone: 'quiet' },
  none: { title: 'No connection details', body: 'Nothing is loaded in this tab.', tone: 'quiet' },
};

const date = (ms: number) => new Intl.DateTimeFormat(undefined, { dateStyle: 'medium' }).format(new Date(ms));

function who(p: CertInfo['subject']): string {
  return [p.commonName, p.organization].filter(Boolean).join(' · ') || 'Not stated';
}

export function SiteInfo({ s, tab, onClose }: { s: WindowSnapshot; tab: TabSnapshot; onClose: () => void }) {
  const [info, setInfo] = useState<SiteInfoData | null>(null);
  const [changed, setChanged] = useState(false);
  const ref = useRef<HTMLElement>(null);
  const live: TabGuard = s.guard.tabs[tab.id] ?? EMPTY_TAB_GUARD;
  const web = tab.kind === 'web' && /^https?:/.test(tab.url);

  const refresh = useCallback(() => {
    void query<SiteInfoData | null>({ type: 'guard.siteInfo', tabId: tab.id }).then((r) => setInfo(r));
  }, [tab.id]);

  // Fetch on open and whenever the page changes; counters arrive through the snapshot instead.
  useEffect(() => {
    setInfo(null);
    setChanged(false);
    if (web) refresh();
  }, [tab.id, tab.url, web, refresh]);

  useEffect(() => {
    ref.current?.querySelector<HTMLElement>('button, [role="switch"]')?.focus();
    const key = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        onClose();
      }
    };
    // Outside press closes it, but not on the address chip itself (that would close and re-open).
    const down = (e: PointerEvent) => {
      const t = e.target as Element | null;
      if (t && !ref.current?.contains(t) && !t.closest('.address')) onClose();
    };
    window.addEventListener('keydown', key);
    window.addEventListener('pointerdown', down);
    return () => {
      window.removeEventListener('keydown', key);
      window.removeEventListener('pointerdown', down);
    };
  }, [onClose]);

  const security = info?.security ?? tab.security;
  const st = STATE[security] ?? STATE.none;
  const host = info?.host || tab.url.replace(/^\w+:\/\//, '').split('/')[0] || 'This page';

  const setSite = (what: ExceptionKind, allow: boolean) => {
    if (!info) return;
    void send({ type: 'guard.site', host: info.host, what, allow }).then(refresh);
    setChanged(true);
  };
  const revoke = (p: SitePermission) => {
    void send({ type: 'permission.revoke', origin: p.origin, permission: p.permission }).then(refresh);
  };
  const reload = () => {
    void send({ type: 'tab.reload', id: tab.id });
    setChanged(false);
  };
  const allowHttp = () => {
    if (!info) return;
    void send({ type: 'guard.site', host: info.host, what: 'http', allow: true }).then(() => {
      void send({ type: 'tab.navigate', id: tab.id, input: tab.url.replace(/^https:/, 'http:') });
      onClose();
    });
  };

  return (
    <section ref={ref} className="siteinfo" role="dialog" aria-label={`Site information for ${host}`}>
      <header className="si-head">
        <div className="si-title">
          <span className="si-host" title={tab.url}>{host}</span>
          <button type="button" className="icon-btn" aria-label="Close site information" onClick={onClose}>
            <Icon name="close" size={14} />
          </button>
        </div>
        <div className="si-state" data-tone={st.tone}>
          <Icon name={security === 'insecure' ? 'caution' : 'lock'} size={14} />
          <span>{st.title}</span>
        </div>
        <p className="si-body">{st.body}</p>
      </header>

      {live.httpsFailed && info && (
        <div className="si-block" data-tone="warn" role="alert">
          <p className="si-body">This site could not be loaded over HTTPS, and HTTPS-Only mode did not fall back to http.</p>
          <button type="button" className="btn btn-secondary" onClick={allowHttp}>
            Allow plain http for {info.host}
          </button>
        </div>
      )}

      {web && security === 'secure' && (
        <div className="si-sec">
          <h3 className="si-h">Certificate</h3>
          {info?.cert ? (
            <dl className="si-dl">
              <dt>Issued to</dt>
              <dd>{who(info.cert.subject)}</dd>
              <dt>Issued by</dt>
              <dd>{who(info.cert.issuer)}</dd>
              <dt>Valid</dt>
              <dd>
                {date(info.cert.validFrom)} to {date(info.cert.validTo)}
              </dd>
              <dt>Fingerprint</dt>
              <dd className="mono si-fp" title={info.cert.fingerprint}>{info.cert.fingerprint}</dd>
            </dl>
          ) : (
            <p className="si-body">
              {info ? 'Details are not available for this connection (the browser reused an earlier one).' : 'Loading…'}
            </p>
          )}
        </div>
      )}

      {web && (
        <div className="si-sec">
          <h3 className="si-h">On this page</h3>
          <div className="si-stats">
            <div className="si-stat">
              <span className="si-num tabular">{live.trackers}</span>
              <span className="si-lbl">trackers blocked</span>
            </div>
            <div className="si-stat">
              <span className="si-num tabular">{live.cookies}</span>
              <span className="si-lbl">third-party cookie transfers blocked</span>
            </div>
            {live.fingerprint > 0 && (
              <div className="si-stat">
                <span className="si-num tabular">{live.fingerprint}</span>
                <span className="si-lbl">fingerprinting reads randomised</span>
              </div>
            )}
            {live.upgraded && (
              <div className="si-stat">
                <span className="si-num"><Icon name="lock" size={14} /></span>
                <span className="si-lbl">upgraded to https</span>
              </div>
            )}
          </div>
          {live.domains.length > 0 && (
            <ul className="si-domains" aria-label="Blocked tracker domains">
              {live.domains.map((d) => (
                <li key={d.domain}>
                  <span className="si-dom" title={d.domain}>{d.domain}</span>
                  <span className="tabular si-cnt">{d.count}</span>
                </li>
              ))}
            </ul>
          )}
          {info && (
            <>
              <SiteSwitch
                label="Tracking protection for this site"
                note={!info.trackerProtection.globallyOn ? 'Off for all sites in Settings.' : undefined}
                checked={info.trackerProtection.on}
                disabled={!info.trackerProtection.globallyOn}
                onChange={(on) => setSite('trackers', !on)}
              />
              <SiteSwitch
                label="Block third-party cookies here"
                note={!info.thirdPartyCookies.globallyBlocking ? 'Allowed for all sites in Settings.' : undefined}
                checked={info.thirdPartyCookies.blocked}
                disabled={!info.thirdPartyCookies.globallyBlocking}
                onChange={(on) => setSite('cookies', !on)}
              />
              <SiteSwitch
                label="Fingerprinting protection here"
                note={info.fingerprinting.globalLevel === 'off' ? 'Off for all sites in Settings.' : undefined}
                checked={info.fingerprinting.level !== 'off'}
                disabled={info.fingerprinting.globalLevel === 'off'}
                onChange={(on) => setSite('fingerprint', !on)}
              />
              {changed && (
                <button type="button" className="btn btn-secondary si-reload" onClick={reload}>
                  <Icon name="reload" size={14} /> Reload to apply
                </button>
              )}
            </>
          )}
        </div>
      )}

      {web && info && (
        <div className="si-sec">
          <h3 className="si-h">Permissions</h3>
          {info.permissions.length === 0 ? (
            <p className="si-body">No saved permissions for this site.</p>
          ) : (
            <ul className="si-perms">
              {info.permissions.map((p) => (
                <li key={p.permission}>
                  <span className="si-pname">{PERMISSION_LABEL[p.permission] ?? p.permission}</span>
                  <span className="si-pstate" data-decision={p.decision}>{p.decision === 'allow' ? 'Allowed' : 'Blocked'}</span>
                  <button
                    type="button"
                    className="btn btn-quiet"
                    aria-label={`Revoke ${PERMISSION_LABEL[p.permission] ?? p.permission}`}
                    onClick={() => revoke(p)}
                  >
                    Revoke
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}

      {web && info && (
        <div className="si-sec">
          <h3 className="si-h">Cookies and site data</h3>
          <div className="si-line">
            <span className="si-body">
              {info.cookieCount === 0 ? 'No cookies stored for this site.' : `${info.cookieCount} ${info.cookieCount === 1 ? 'cookie' : 'cookies'} stored for this site.`}
            </span>
            <ConfirmButton
              what="Clear cookies and data for this site"
              label="Clear for this site"
              onConfirm={() => void send({ type: 'guard.clearSite', tabId: tab.id }).then(refresh)}
            />
          </div>
          <p className="si-fine">Also removes local storage and other data this site saved. You will be signed out of it.</p>
        </div>
      )}
    </section>
  );
}

function SiteSwitch({
  label, note, checked, disabled, onChange,
}: { label: string; note?: string; checked: boolean; disabled?: boolean; onChange: (v: boolean) => void }) {
  const id = `si-${label.replace(/\W+/g, '-')}`;
  return (
    <div className="si-switch" data-disabled={disabled || undefined}>
      <div className="si-switch-text">
        <span id={id}>{label}</span>
        {note && <span className="si-fine">{note}</span>}
      </div>
      <Switch labelledBy={id} checked={checked} disabled={disabled} onChange={onChange} />
    </div>
  );
}
