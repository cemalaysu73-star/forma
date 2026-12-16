// Flow's floating layer (r5: no sidebar). Two parts:
// - FlowLayer, in the chrome: short notices sit in the band beside the capsule (the chrome is only
//   the 56 px band now; anything lower would be under the page view).
// - FlowQrLayer, in the overlay: the QR sheet hangs under the capsule. It needs the overlay raised
//   while `s.flow.qr` is set (main holds it for 'flow'; see notes/r5-tools.md).

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type RefObject } from 'react';
import { createPortal } from 'react-dom';
import type { TabSnapshot, WindowSnapshot } from '../../../shared/types';
import type { QrState } from '../../../shared/features/flow';
import { byteCapacity, encodeQr, qrPath } from '../../../shared/features/flow-qr';
import { send, useUiEvent } from '../../lib/bridge';
import { capsuleFor, onAnchor } from '../../lib/anchor';
import { Icon } from '../../icons/Icon';
import { FIcon } from './icons';

interface Notice {
  id: number;
  text: string;
  tone: 'ok' | 'warn';
  openLibrary: boolean;
}

const BAND = 56;
const NOTE_H = 32;

/** Notices from flow commands, in the band to the right of the capsule. */
export function FlowLayer({ s, tab, anchor }: { s: WindowSnapshot; tab: TabSnapshot; anchor: RefObject<HTMLElement | null> }) {
  const [notice, setNotice] = useState<Notice | null>(null);
  const [left, setLeft] = useState<number | null>(null);
  const timer = useRef(0);
  const onLibrary = tab.kind === 'internal' && tab.page === 'library';

  useUiEvent(
    useCallback((e) => {
      if (e.type !== 'flow:notice') return;
      clearTimeout(timer.current);
      setNotice({ id: Date.now(), text: e.text, tone: e.tone, openLibrary: !!e.openLibrary });
      timer.current = window.setTimeout(() => setNotice(null), e.openLibrary ? 6500 : e.tone === 'warn' ? 5000 : 3500);
    }, []),
  );
  useEffect(() => () => clearTimeout(timer.current), []);

  // beside the capsule's right edge
  useLayoutEffect(() => {
    if (!notice) return;
    const cap = anchor.current?.closest<HTMLElement>('.cap');
    if (!cap) return;
    const measure = () => setLeft(Math.round(cap.getBoundingClientRect().right + 10));
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(cap);
    window.addEventListener('resize', measure);
    document.addEventListener('forma:anchor', measure);
    return () => {
      ro.disconnect();
      window.removeEventListener('resize', measure);
      document.removeEventListener('forma:anchor', measure);
    };
  }, [anchor, notice !== null]);

  if (!notice || onLibrary || left === null) return null;
  return createPortal(
    <div
      className="flow-notice"
      role="status"
      data-tone={notice.tone}
      key={notice.id}
      style={{ left, top: (BAND - NOTE_H) / 2, maxWidth: Math.max(160, window.innerWidth - left - 10) }}
    >
      {notice.tone === 'warn' && <Icon name="caution" size={14} />}
      <span className="flow-notice-text">{notice.text}</span>
      {notice.openLibrary && (
        <button type="button" className="flow-notice-btn isl-ctl" onClick={() => void send({ type: 'tab.new', page: 'library' })}>Open</button>
      )}
    </div>,
    document.body,
  );
}

/** The QR sheet, in the overlay, hanging under the capsule. Mount once in the overlay. */
export function FlowQrLayer({ s }: { s: WindowSnapshot }) {
  const qr = s.flow.qr;
  const [cap, setCap] = useState(() => capsuleFor(s.windowId));
  useEffect(() => onAnchor(s.windowId, () => setCap(capsuleFor(s.windowId))), [s.windowId]);
  if (!qr) return null;
  const w = 300;
  const cx = cap ? cap.x + cap.width / 2 : window.innerWidth / 2;
  const top = cap ? cap.y + cap.height + 10 : BAND + 4;
  const left = Math.round(Math.min(Math.max(10, cx - w / 2), window.innerWidth - w - 10));
  return (
    <div className="flow-qr-root" onPointerDown={(e) => {
      if (e.target === e.currentTarget) void send({ type: 'flow.qr.hide' });
    }}>
      <QrSheet qr={qr} style={{ left, top, width: w, maxHeight: `calc(100vh - ${top + 12}px)` }} />
    </div>
  );
}

function QrSheet({ qr, style }: { qr: QrState; style: React.CSSProperties }) {
  const code = useMemo(() => encodeQr(qr.url, 'M'), [qr.url]);
  const path = useMemo(() => (code ? qrPath(code) : null), [code]);
  const copy = useRef<HTMLButtonElement>(null);
  const loopback = qr.alts.length > 0;
  const hide = () => void send({ type: 'flow.qr.hide' });

  useEffect(() => {
    copy.current?.focus();
  }, []);

  return (
    <div
      className="flow-sheet"
      role="dialog"
      aria-label="QR code"
      style={style}
      onKeyDown={(e) => {
        if (e.key === 'Escape') {
          e.preventDefault();
          e.stopPropagation();
          hide();
        }
      }}
    >
      <header className="flow-sheet-head">
        <h2 className="flow-sheet-title"><FIcon name="qr" size={14} /> QR code</h2>
        <button type="button" className="flow-x isl-ctl isl-focus" aria-label="Close" title="Close (Esc)" onClick={hide}>
          <Icon name="close" />
        </button>
      </header>

      {code && path ? (
        <div className="flow-qr-tile">
          <svg viewBox={`0 0 ${path.size} ${path.size}`} role="img" aria-label={`QR code for ${qr.url}`} shapeRendering="crispEdges">
            <path d={path.d} fill="currentColor" />
          </svg>
        </div>
      ) : (
        <p className="flow-sheet-note">This address is too long for a QR code. The limit is {byteCapacity('M')} characters.</p>
      )}
      <p className="flow-qr-url mono" title={qr.url}>{qr.url}</p>

      {loopback && (
        <fieldset className="flow-alts">
          <legend>A phone cannot open localhost. Use this computer’s address on your network:</legend>
          <label className="flow-alt">
            <input type="radio" name="qr-host" checked={qr.url === qr.source} onChange={() => void send({ type: 'flow.qr.show', url: qr.source })} />
            <span>As it is</span>
          </label>
          {qr.alts.map((a) => (
            <label key={a.url} className="flow-alt">
              <input type="radio" name="qr-host" checked={qr.url === a.url} onChange={() => void send({ type: 'flow.qr.show', url: a.url })} />
              <span className="mono">{new URL(a.url).hostname}</span>
              <span className="flow-alt-label">{a.label}</span>
            </label>
          ))}
        </fieldset>
      )}

      <div className="flow-sheet-actions">
        <button ref={copy} type="button" className="flow-btn flow-btn-accent isl-ctl isl-focus" disabled={!code} onClick={() => void send({ type: 'flow.qr.copy' })}>
          <Icon name="copy" size={14} /> Copy as image
        </button>
        <button type="button" className="flow-btn isl-ctl isl-focus" onClick={() => void send({ type: 'flow.copy', text: qr.url, label: 'address' })}>
          Copy address
        </button>
      </div>
    </div>
  );
}
