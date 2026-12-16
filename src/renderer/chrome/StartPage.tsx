import { useEffect, useRef, useState } from 'react';
import type { HistoryEntry, WindowSnapshot } from '../../shared/types';
import { keyParts } from '../../shared/shortcuts';
import { isMac, query, send } from '../lib/bridge';
import { Mark } from '../icons/Icon';
import { SiteIcon } from './TabList';
import { Tick } from '../lib/Tick';

let arrivedOn = '';

/**
 * A space's home. The one dominant thing is what you are working on today,
 * typed by you; the clock is small and exact. No feed, no network requests.
 */
export function StartPage({ s }: { s: WindowSnapshot }) {
  const space = s.spaces.find((x) => x.id === s.activeSpaceId);
  const favorites = s.favorites.filter((f) => f.spaceId === s.activeSpaceId).slice(0, 8);
  const [recent, setRecent] = useState<HistoryEntry[]>([]);
  /** null until the history query answered: the invitation waits for it. */
  const [anyHistory, setAnyHistory] = useState<boolean | null>(null);
  const now = useMinute();
  const today = now.toDateString();
  const [arrive] = useState(() => arrivedOn !== today);
  // The arrival is composed with the type: it waits (invisible, at most 400 ms) for the faces,
  // so the headline never pops in after the choreography has started.
  const [ready, setReady] = useState(() => !arrive || document.fonts.status === 'loaded');
  useEffect(() => {
    arrivedOn = today;
  }, [today]);
  useEffect(() => {
    if (ready) return;
    let on = true;
    const go = () => on && setReady(true);
    void document.fonts.ready.then(go);
    const t = window.setTimeout(go, 400);
    return () => {
      on = false;
      clearTimeout(t);
    };
  }, [ready]);

  useEffect(() => {
    if (s.privateMode) return;
    void query<HistoryEntry[]>({ type: 'history.recent', limit: 60 }).then((rows) => {
      setAnyHistory((rows ?? []).length > 0);
      const seen = new Set<string>();
      setRecent(
        (rows ?? []).filter((r) => {
          if (!r.host || seen.has(r.host)) return false;
          seen.add(r.host);
          return true;
        }).slice(0, 6),
      );
    });
  }, [s.privateMode, s.activeSpaceId]);

  // Offered once: nothing saved yet, a browser profile folder exists, and it was not dismissed.
  const invite = !s.privateMode && !!s.importer.found && !s.importer.dismissed && s.favorites.length === 0 && anyHistory === false;

  const locale = navigator.language;
  const date = now.toLocaleDateString(locale, { weekday: 'long', day: 'numeric', month: 'long' });
  const time = now.toLocaleTimeString(locale, { hour: '2-digit', minute: '2-digit', hour12: false });

  return (
    <div className="start" data-arrive={arrive ? (ready ? 'true' : 'wait') : 'false'} style={{ ['--tint' as string]: `var(--tint-${(space?.tint ?? 0) % 6})` }}>
      <header className="start-top">
        <span className="start-space">
          <Mark size={12} className="start-space-mark" sweep={arrive} />
          {s.privateMode ? 'Private window' : space?.name}
        </span>
        {s.settings.showClock && (
          <span className="start-clock">
            <span className="start-date">{date}</span>
            <time className="mono" dateTime={now.toISOString()}>
              <Tick value={time} label={time} />
            </time>
          </span>
        )}
      </header>

      <div className="start-body">
      <FocusLine spaceId={s.activeSpaceId} value={s.notes[s.activeSpaceId] ?? ''} />

      <div className="start-grid">
        <section className="start-col" aria-labelledby="fav-h">
          <h2 id="fav-h" className="start-label">Favorites</h2>
          {favorites.length ? (
            <div className="start-favs">
              {favorites.map((f) => (
                <button key={f.id} className="start-fav" onClick={() => void send({ type: 'favorite.open', id: f.id })}>
                  <SiteIcon favicon={f.favicon} url={f.url} size={20} />
                  <span className="start-fav-title">{f.title || f.url}</span>
                </button>
              ))}
            </div>
          ) : (
            <p className="start-empty">
              Sites you favorite in {space?.name ?? 'this space'} wait here. Open one and press <Keys k="Mod+D" />.
            </p>
          )}
        </section>

        <section className="start-col" aria-labelledby="recent-h">
          <h2 id="recent-h" className="start-label">{s.privateMode ? 'Private' : 'Recently visited'}</h2>
          {s.privateMode ? (
            <p className="start-empty">
              Nothing you do here is saved: no history, no cookies after the window closes. Your downloads stay. Sites still see
              your IP address.
            </p>
          ) : recent.length ? (
            <ul className="start-recent">
              {recent.map((r) => (
                <li key={r.url}>
                  <button className="start-recent-row" onClick={() => void send({ type: 'tab.new', url: r.url })}>
                    <SiteIcon favicon={null} url={r.url} />
                    <span className="start-recent-title">{r.title || r.host}</span>
                    <span className="start-recent-host">{r.host}</span>
                  </button>
                </li>
              ))}
            </ul>
          ) : (
            <p className="start-empty">Where you’ve been lately will show here. History stays on this computer.</p>
          )}
        </section>
      </div>
      {invite && (
        <aside className="start-invite" aria-label="Import from Chrome">
          <p className="start-invite-text">
            {s.importer.found} is on this computer. Bring over your bookmarks and history; nothing is read until you choose.
          </p>
          <button type="button" className="btn btn-secondary" onClick={() => void send({ type: 'importer.open' })}>Import from Chrome</button>
          <button type="button" className="btn btn-quiet" onClick={() => void send({ type: 'importer.dismiss' })}>Dismiss</button>
        </aside>
      )}
      </div>

      <footer className="start-hints" aria-label="Keyboard shortcuts">
        <span>
          <Keys k="Mod+T" /> Open
        </span>
        <span>
          <Keys k="Mod+K" /> Commands
        </span>
        <span>
          <Keys k="Mod+\" /> Focus
        </span>
      </footer>
    </div>
  );
}

function FocusLine({ spaceId, value }: { spaceId: string; value: string }) {
  const [text, setText] = useState(value);
  const timer = useRef(0);
  useEffect(() => setText(value), [value, spaceId]);
  const save = (t: string) => {
    clearTimeout(timer.current);
    timer.current = window.setTimeout(() => void send({ type: 'note.set', spaceId, text: t }), 400);
  };
  return (
    <div className="start-focus">
      <label htmlFor="focus" className="start-label">
        Today
      </label>
      <textarea
        id="focus"
        className="focus-input"
        rows={2}
        maxLength={140}
        spellCheck
        value={text}
        placeholder="What are you shaping today?"
        onChange={(e) => {
          setText(e.target.value);
          save(e.target.value);
        }}
        onKeyDown={(e) => {
          if (e.key === 'Enter') {
            e.preventDefault();
            (e.target as HTMLTextAreaElement).blur();
          }
        }}
      />
    </div>
  );
}

export function Keys({ k }: { k: string }) {
  return (
    <span className="keys">
      {keyParts(k, isMac).map((p) => (
        <kbd key={p}>{p}</kbd>
      ))}
    </span>
  );
}

function useMinute(): Date {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    let t = 0;
    const tick = () => {
      setNow(new Date());
      t = window.setTimeout(tick, 60_000 - (Date.now() % 60_000) + 20);
    };
    t = window.setTimeout(tick, 60_000 - (Date.now() % 60_000) + 20);
    return () => clearTimeout(t);
  }, []);
  return now;
}
