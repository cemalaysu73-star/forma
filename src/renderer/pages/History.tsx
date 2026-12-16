import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from 'react';
import type { HistoryEntry } from '../../shared/types';
import { keyParts } from '../../shared/shortcuts';
import { isMac, query, send } from '../lib/bridge';
import { Icon } from '../icons/Icon';
import { SiteIcon } from '../chrome/TabList';
import { ConfirmButton } from './Settings';
import { EmptySheet, Hi, PageHead } from '../lib/PageHead';
import { Tick } from '../lib/Tick';

/** A removal waits this long for an undo before it reaches the store. */
const UNDO_MS = 6000;

function dayKey(d: Date): string {
  return `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`;
}

function dayLabel(d: Date, now: Date, locale: string): string {
  if (dayKey(d) === dayKey(now)) return 'Today';
  const y = new Date(now);
  y.setDate(y.getDate() - 1);
  if (dayKey(d) === dayKey(y)) return 'Yesterday';
  return d.toLocaleDateString(locale, { weekday: 'long' });
}

const pad = (n: number) => String(n).padStart(2, '0');

interface Pending {
  urls: string[];
  title: string;
  timer: number;
}

export function HistoryPage() {
  const [q, setQ] = useState('');
  const [rows, setRows] = useState<HistoryEntry[]>([]);
  const [loaded, setLoaded] = useState(false);
  // Removed rows are hidden at once; the store forgets them only when the undo window closes.
  const [hidden, setHidden] = useState<ReadonlySet<string>>(new Set());
  const [leaving, setLeaving] = useState<ReadonlySet<string>>(new Set());
  const [pending, setPending] = useState<Pending | null>(null);
  const pendingRef = useRef<Pending | null>(null);
  const [focusUrl, setFocusUrl] = useState<string | null>(null);
  const first = useRef(true);
  const listRef = useRef<HTMLDivElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);

  // The previous rows stay on screen while a new search is pending.
  useEffect(() => {
    let live = true;
    const term = q.trim();
    const t = window.setTimeout(
      () => {
        const p = term
          ? query<HistoryEntry[]>({ type: 'history.search', q: term, limit: 200 })
          : query<HistoryEntry[]>({ type: 'history.recent', limit: 200 });
        void p.then((r) => {
          if (!live) return;
          setRows(r ?? []);
          setLoaded(true);
        });
      },
      first.current ? 0 : 80,
    );
    first.current = false;
    return () => {
      live = false;
      clearTimeout(t);
    };
  }, [q]);

  const commit = useCallback((p: Pending | null) => {
    if (!p) return;
    clearTimeout(p.timer);
    for (const url of p.urls) void send({ type: 'history.remove', url });
  }, []);

  // Leaving the page keeps the removal: the undo window is a courtesy, not a draft.
  useEffect(() => () => commit(pendingRef.current), [commit]);

  const locale = navigator.language;
  const groups = useMemo(() => {
    const now = new Date();
    const out: { key: string; label: string; date: string; items: HistoryEntry[] }[] = [];
    const sorted = rows.filter((r) => !hidden.has(r.url)).sort((a, b) => b.lastVisit - a.lastVisit);
    for (const r of sorted) {
      const d = new Date(r.lastVisit);
      const key = dayKey(d);
      let g = out[out.length - 1];
      if (!g || g.key !== key) {
        g = {
          key,
          label: dayLabel(d, now, locale),
          date: `${pad(d.getDate())}.${pad(d.getMonth() + 1)}${d.getFullYear() === now.getFullYear() ? '' : `.${d.getFullYear()}`}`,
          items: [],
        };
        out.push(g);
      }
      g.items.push(r);
    }
    return out;
  }, [rows, hidden, locale]);

  const flat = useMemo(() => groups.flatMap((g) => g.items).filter((r) => !leaving.has(r.url)), [groups, leaving]);
  const current = focusUrl && flat.some((r) => r.url === focusUrl) ? focusUrl : (flat[0]?.url ?? null);

  const focusRow = (url: string | undefined) => {
    if (!url) return;
    setFocusUrl(url);
    requestAnimationFrame(() => {
      listRef.current?.querySelector<HTMLElement>(`[data-url="${CSS.escape(url)}"] .hrow-main`)?.focus();
    });
  };

  const remove = (r: HistoryEntry) => {
    const prev = pendingRef.current;
    if (prev) clearTimeout(prev.timer);
    const urls = [...(prev?.urls ?? []), r.url];
    const p: Pending = {
      urls,
      title: urls.length > 1 ? `${urls.length} pages` : `“${r.title || r.host || r.url}”`,
      timer: window.setTimeout(() => {
        commit(pendingRef.current);
        pendingRef.current = null;
        setPending(null);
      }, UNDO_MS),
    };
    pendingRef.current = p;
    setPending(p);
    // the row closes its gap first (CSS, 160 ms), then leaves the list
    setLeaving((s) => new Set(s).add(r.url));
    window.setTimeout(
      () => {
        setHidden((s) => new Set(s).add(r.url));
        setLeaving((s) => {
          const n = new Set(s);
          n.delete(r.url);
          return n;
        });
      },
      document.documentElement.dataset.motion === 'reduced' ? 0 : 240,
    );
  };

  const undo = useCallback(() => {
    const p = pendingRef.current;
    if (!p) return;
    clearTimeout(p.timer);
    pendingRef.current = null;
    setPending(null);
    setHidden((s) => {
      const n = new Set(s);
      for (const u of p.urls) n.delete(u);
      return n;
    });
    focusRow(p.urls[p.urls.length - 1]);
  }, []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((isMac ? e.metaKey : e.ctrlKey) && !e.shiftKey && e.key.toLowerCase() === 'z' && pendingRef.current) {
        const t = e.target as HTMLElement | null;
        if (t?.tagName === 'INPUT') return; // the field keeps its own undo
        e.preventDefault();
        undo();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [undo]);

  const clearAll = () => {
    commit(pendingRef.current);
    pendingRef.current = null;
    setPending(null);
    void send({ type: 'history.clear', since: 0 });
    setRows([]);
  };

  const onListKey = (e: ReactKeyboardEvent, r: HistoryEntry) => {
    const i = flat.findIndex((x) => x.url === r.url);
    const go = (j: number) => {
      e.preventDefault();
      focusRow(flat[Math.max(0, Math.min(flat.length - 1, j))]?.url);
    };
    switch (e.key) {
      case 'ArrowDown':
        return go(i + 1);
      case 'ArrowUp':
        if (i === 0) {
          e.preventDefault();
          searchRef.current?.focus();
          return;
        }
        return go(i - 1);
      case 'Home':
        return go(0);
      case 'End':
        return go(flat.length - 1);
      case 'PageDown':
        return go(i + 10);
      case 'PageUp':
        return go(i - 10);
      case 'Delete':
      case 'Backspace': {
        e.preventDefault();
        const next = flat[i + 1] ?? flat[i - 1];
        remove(r);
        if (next) focusRow(next.url);
        else searchRef.current?.focus();
        return;
      }
    }
  };

  const term = q.trim();
  const empty = loaded && groups.length === 0;
  const total = flat.length;
  let n = 0;

  return (
    <div className="page hist">
      <div className="page-inner">
        <PageHead
          icon="history"
          address="forma://history"
          title="History"
          meta={
            loaded && (
              <>
                <Tick value={pad(total)} label={`${total} ${term ? 'matches' : 'pages'}`} /> {term ? 'found' : 'pages'}
              </>
            )
          }
        >
          <ConfirmButton what="Clear all history" label="Clear all history" disabled={rows.length === 0} onConfirm={clearAll} />
        </PageHead>
        <label className="field">
          <Icon name="search" size={14} className="field-icon" />
          <input
            ref={searchRef}
            type="search"
            autoFocus
            value={q}
            placeholder="Search history"
            aria-label="Search history"
            spellCheck={false}
            onChange={(e) => setQ(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Escape' && q) {
                e.preventDefault();
                e.stopPropagation();
                setQ('');
              } else if (e.key === 'ArrowDown' && flat.length) {
                e.preventDefault();
                focusRow(current ?? flat[0]?.url);
              }
            }}
          />
        </label>
      </div>

      <div className="page-scroll scroll">
        <div className="page-inner page-list" ref={listRef}>
          {empty &&
            (term ? (
              <EmptySheet icon="search" title={`Nothing matches “${term}”`}>
                History is searched by title and address. Press Esc to clear the search.
              </EmptySheet>
            ) : (
              <EmptySheet icon="history" title="No pages yet">
                Pages you visit are listed here by day, newest first. History stays on this computer.
              </EmptySheet>
            ))}
          {groups.map((g, gi) => (
            <section key={g.key} className="hgroup" aria-label={g.label} style={{ ['--i' as string]: Math.min(gi, 2) }}>
              <h2 className="hgroup-title">
                <span className="hgroup-day">{g.label}</span>
                <span className="hgroup-date mono">{g.date}</span>
                <span className="hgroup-count mono" aria-label={`${g.items.length} pages`}>
                  {pad(g.items.length)}
                </span>
              </h2>
              <ul className="hlist">
                {g.items.map((r) => {
                  const title = r.title || r.host || r.url;
                  n++;
                  return (
                    <li key={r.url} className="hitem" data-url={r.url} data-leaving={leaving.has(r.url) || undefined}>
                      <div className="hrow">
                        <button
                          type="button"
                          className="hrow-main"
                          tabIndex={r.url === current ? 0 : -1}
                          aria-keyshortcuts="Delete"
                          aria-label={`${title}, ${r.host}, visited ${new Date(r.lastVisit).toLocaleTimeString(locale, { hour: '2-digit', minute: '2-digit' })}`}
                          onFocus={() => setFocusUrl(r.url)}
                          onKeyDown={(e) => onListKey(e, r)}
                          onClick={() => void send({ type: 'tab.new', url: r.url })}
                        >
                          <time className="mono hrow-time" dateTime={new Date(r.lastVisit).toISOString()}>
                            {new Date(r.lastVisit).toLocaleTimeString(locale, { hour: '2-digit', minute: '2-digit', hour12: false })}
                          </time>
                          <SiteIcon favicon={null} url={r.url} />
                          <span className="hrow-title">
                            <Hi text={title} q={term} />
                          </span>
                          <span className="hrow-host">
                            <Hi text={r.host} q={term} />
                          </span>
                        </button>
                        <button
                          type="button"
                          className="icon-btn hrow-remove"
                          aria-label={`Remove ${title} from history`}
                          tabIndex={-1}
                          onClick={() => remove(r)}
                        >
                          <Icon name="close" size={14} />
                        </button>
                      </div>
                    </li>
                  );
                })}
              </ul>
            </section>
          ))}
          {n > 0 && (
            <p className="page-keys" aria-hidden="true">
              <span className="keys">
                <kbd>↑</kbd>
                <kbd>↓</kbd>
              </span>
              Move
              <span className="keys">
                <kbd>Enter</kbd>
              </span>
              Open
              <span className="keys">
                <kbd>Delete</kbd>
              </span>
              Remove
            </p>
          )}
        </div>
      </div>

      <div className="undo-slot" role="status" aria-live="polite">
        {pending && (
          <div className="undo-bar" key={pending.urls.length}>
            <span className="undo-text">Removed {pending.title} from history</span>
            <button type="button" className="btn btn-quiet" onClick={undo}>
              Undo
              <span className="keys" aria-hidden="true">
                {keyParts('Mod+Z', isMac).map((k) => (
                  <kbd key={k}>{k}</kbd>
                ))}
              </span>
            </button>
          </div>
        )}
      </div>
    </div>
  );
}
