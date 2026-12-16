import { useEffect, useRef, useState } from 'react';
import type { DownloadSnapshot, WindowSnapshot } from '../../shared/types';
import { send } from '../lib/bridge';
import { Icon } from '../icons/Icon';
import { EmptySheet, PageHead } from '../lib/PageHead';
import { Tick } from '../lib/Tick';

const UNITS = ['B', 'KB', 'MB', 'GB', 'TB'] as const;
const locale = navigator.language;
const whole = new Intl.NumberFormat(locale, { maximumFractionDigits: 0 });
const one = new Intl.NumberFormat(locale, { minimumFractionDigits: 1, maximumFractionDigits: 1 });

function unitOf(bytes: number): number {
  let i = 0;
  let v = bytes;
  while (v >= 1024 && i < UNITS.length - 1) {
    v /= 1024;
    i++;
  }
  return i;
}

function num(bytes: number, unit: number): string {
  const v = bytes / 1024 ** unit;
  return (unit > 0 && v < 10 ? one : whole).format(v);
}

function size(bytes: number): string {
  const u = unitOf(bytes);
  return `${num(bytes, u)} ${UNITS[u]}`;
}

function eta(sec: number): string {
  if (!Number.isFinite(sec) || sec <= 0) return '';
  if (sec < 60) return `${Math.ceil(sec)} s left`;
  if (sec < 3600) return `${Math.ceil(sec / 60)} min left`;
  return `${Math.floor(sec / 3600)} h ${Math.ceil((sec % 3600) / 60)} min left`;
}

/** The type tag: the extension, as on a drawing's file label. */
function extOf(name: string): string {
  const m = /\.([a-z0-9]{1,5})$/i.exec(name);
  return m ? m[1]!.toUpperCase() : 'FILE';
}

/**
 * Speed from successive snapshots: bytes over time, smoothed (EMA) so the figure ticks
 * steadily instead of flickering with every network burst.
 */
function useSpeeds(items: DownloadSnapshot[]): Map<string, number> {
  const last = useRef(new Map<string, { t: number; r: number; v: number }>());
  const now = performance.now();
  const out = new Map<string, number>();
  for (const d of items) {
    if (d.state !== 'progressing' || d.paused) {
      last.current.delete(d.id);
      continue;
    }
    const p = last.current.get(d.id);
    if (!p) {
      last.current.set(d.id, { t: now, r: d.received, v: 0 });
      continue;
    }
    if (d.received !== p.r) {
      const dt = (now - p.t) / 1000;
      if (dt > 0.05) {
        const inst = (d.received - p.r) / dt;
        const v = p.v ? p.v * 0.6 + inst * 0.4 : inst;
        last.current.set(d.id, { t: now, r: d.received, v });
      }
    }
    out.set(d.id, last.current.get(d.id)!.v);
  }
  return out;
}

export function DownloadsPage({ s }: { s: WindowSnapshot }) {
  const items = [...s.downloads].sort((a, b) => b.startedAt - a.startedAt);
  const active = items.filter((d) => d.state === 'progressing');
  const done = items.filter((d) => d.state !== 'progressing');
  const speeds = useSpeeds(items);
  const pad = (n: number) => String(n).padStart(2, '0');

  return (
    <div className="page dls">
      <div className="page-inner">
        <PageHead
          icon="download"
          address="forma://downloads"
          title="Downloads"
          meta={
            items.length > 0 && (
              <>
                <Tick value={pad(active.length)} label={`${active.length} in progress`} /> active
                <span className="phead-sep" aria-hidden="true" />
                <Tick value={pad(done.length)} label={`${done.length} finished`} /> finished
              </>
            )
          }
        >
          {done.length > 0 && (
            <button type="button" className="btn btn-secondary" onClick={() => void send({ type: 'download.clear' })}>
              Clear finished
            </button>
          )}
        </PageHead>
      </div>

      <div className="page-scroll scroll">
        <div className="page-inner page-list">
          {items.length === 0 && (
            <EmptySheet icon="download" title="No downloads yet">
              Files you download appear here with their progress, and stay listed until you clear them. They are saved to your
              Downloads folder.
            </EmptySheet>
          )}
          {active.length > 0 && (
            <section className="dl-sec" aria-label="In progress">
              <h2 className="list-head">
                <span>In progress</span>
                <span className="list-head-count mono">{pad(active.length)}</span>
              </h2>
              <ul className="dl-list">
                {active.map((d) => (
                  <DownloadRow key={d.id} d={d} speed={speeds.get(d.id) ?? 0} />
                ))}
              </ul>
            </section>
          )}
          {done.length > 0 && (
            <section className="dl-sec" aria-label="Finished">
              <h2 className="list-head">
                <span>Finished</span>
                <span className="list-head-count mono">{pad(done.length)}</span>
              </h2>
              <ul className="dl-list">
                {done.map((d) => (
                  <DownloadRow key={d.id} d={d} speed={0} />
                ))}
              </ul>
            </section>
          )}
        </div>
      </div>
    </div>
  );
}

function DownloadRow({ d, speed }: { d: DownloadSnapshot; speed: number }) {
  const live = d.state === 'progressing';
  const known = d.total > 0;
  const p = known ? Math.min(1, Math.max(0, d.received / d.total)) : 0;
  const pct = Math.floor(p * 100);
  const u = unitOf(d.total || d.received);

  // A row that finishes while you watch draws its check; one that was finished before stays still.
  const [justDone, setJustDone] = useState(false);
  const was = useRef(d.state);
  useEffect(() => {
    if (was.current === 'progressing' && d.state === 'completed') setJustDone(true);
    was.current = d.state;
  }, [d.state]);

  const status = d.paused ? 'paused' : d.state;
  return (
    <li className="dl-row" data-state={status} data-just-done={justDone || undefined}>
      <span className="dl-tag mono" aria-hidden="true">
        {d.state === 'completed' ? (
          <svg className="dl-check" width="16" height="16" viewBox="0 0 16 16">
            <path d="M3.5 8.25 6.5 11.25 12.5 4.75" pathLength={1} />
          </svg>
        ) : (
          extOf(d.filename)
        )}
      </span>
      <div className="dl-text">
        <span className="dl-name" title={d.filename}>
          {d.filename}
        </span>
        <span className="dl-state">
          {live ? (
            <>
              {known && (
                <span className="dl-pct mono">
                  <Tick value={String(pct)} label={`${pct} percent`} />%
                </span>
              )}
              <span className="mono">
                {known ? `${num(d.received, u)} / ${num(d.total, u)} ${UNITS[u]}` : size(d.received)}
              </span>
              {d.paused ? (
                <span className="dl-flag">Paused</span>
              ) : (
                speed > 0 && (
                  <>
                    <span className="mono">{size(speed)}/s</span>
                    {known && <span>{eta((d.total - d.received) / speed)}</span>}
                  </>
                )
              )}
            </>
          ) : d.state === 'completed' ? (
            <>
              <span className="mono">{size(d.total || d.received)}</span>
              <span>Saved to Downloads</span>
            </>
          ) : d.state === 'interrupted' ? (
            <span className="dl-flag">Failed — the download stopped before it finished</span>
          ) : (
            <span>Cancelled</span>
          )}
        </span>
        {live && (
          <span
            className="dl-bar"
            role="progressbar"
            aria-label={`Downloading ${d.filename}`}
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={known ? pct : undefined}
            data-paused={d.paused || undefined}
            data-unknown={!known || undefined}
          >
            <span className="dl-bar-fill" style={known ? { transform: `scaleX(${p})` } : undefined} />
          </span>
        )}
      </div>
      <div className="dl-actions">
        {d.state === 'completed' && (
          <>
            <button type="button" className="btn btn-quiet" aria-label={`Open ${d.filename}`} onClick={() => void send({ type: 'download.open', id: d.id })}>
              Open
            </button>
            <button type="button" className="btn btn-quiet" aria-label={`Show ${d.filename} in folder`} onClick={() => void send({ type: 'download.show', id: d.id })}>
              <Icon name="folder" size={14} />
              Show
            </button>
          </>
        )}
        {live && (
          <>
            <button
              type="button"
              className={d.paused ? 'btn btn-secondary' : 'btn btn-quiet'}
              aria-label={`${d.paused ? 'Resume' : 'Pause'} ${d.filename}`}
              onClick={() => void send({ type: 'download.pause', id: d.id, paused: !d.paused })}
            >
              <Icon name={d.paused ? 'play' : 'pause'} size={14} />
              {d.paused ? 'Resume' : 'Pause'}
            </button>
            <button type="button" className="btn btn-quiet" aria-label={`Cancel ${d.filename}`} onClick={() => void send({ type: 'download.cancel', id: d.id })}>
              Cancel
            </button>
          </>
        )}
      </div>
    </li>
  );
}
