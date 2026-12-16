import { memo, useCallback, useLayoutEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type PointerEvent as ReactPointerEvent } from 'react';
import type { TabSnapshot, WindowSnapshot } from '../../shared/types';
import { hostOf } from '../../shared/url';
import { isMac, send } from '../lib/bridge';
import { keyParts } from '../../shared/shortcuts';
import { reduced, useListPhysics, usePresence, type ListPhysics } from '../lib/motion';
import { SPRINGS, springEasing } from '../lib/spring';
import { Icon, Pivot } from '../icons/Icon';
import { Tick } from '../lib/Tick';

const GLIDE = springEasing(SPRINGS.glide);

/**
 * The drawing index: one numbered row per tab, pinned first, then the rest —
 * the same order as Ctrl+1…8. Switching space slides the whole list sideways
 * in the direction of the space strip, the old list leaving as the new arrives.
 */
export function TabList({ s, rail }: { s: WindowSnapshot; rail: boolean }) {
  const prev = useRef(s.activeSpaceId);
  const dir = useRef(0);
  if (prev.current !== s.activeSpaceId) {
    const ids = s.spaces.map((x) => x.id);
    dir.current = Math.sign(ids.indexOf(s.activeSpaceId) - ids.indexOf(prev.current)) || 1;
    prev.current = s.activeSpaceId;
  }
  const ghosts = useRef<HTMLDivElement>(null);
  const stage = useRef<HTMLDivElement>(null);

  // The outgoing list, frozen as it was last seen, is pushed out by the new one: both travel
  // the full width of the stage on the same spring, so their text never overlaps.
  const leave = useCallback((el: HTMLElement) => {
    const host = ghosts.current;
    const st = stage.current;
    if (!host || !st || reduced() || !el.isConnected) return;
    const scroll = el.scrollTop;
    const clone = el.cloneNode(true) as HTMLElement;
    clone.classList.add('tabs--ghost');
    clone.removeAttribute('aria-label');
    clone.setAttribute('inert', '');
    host.replaceChildren(clone);
    clone.scrollTop = scroll;
    const w = st.offsetWidth;
    st.dataset.sliding = '';
    const anim = clone.animate([{ transform: 'translateX(0)' }, { transform: `translateX(${-dir.current * w}px)` }], {
      duration: GLIDE.ms,
      easing: GLIDE.easing,
      fill: 'forwards',
    });
    const done = () => {
      clone.remove();
      if (!host.childElementCount) delete st.dataset.sliding;
    };
    anim.finished.then(done, done);
  }, []);

  return (
    <div className="tabs-stage" data-rail={rail} ref={stage}>
      <div className="tabs-ghosts" ref={ghosts} aria-hidden="true" />
      <SpaceTabs key={s.activeSpaceId} s={s} rail={rail} enterDir={dir.current} onLeave={leave} />
    </div>
  );
}

function SpaceTabs({
  s,
  rail,
  enterDir,
  onLeave,
}: {
  s: WindowSnapshot;
  rail: boolean;
  enterDir: number;
  onLeave: (el: HTMLElement) => void;
}) {
  const inSpace = s.tabs.filter((t) => t.spaceId === s.activeSpaceId);
  const ordered = [...inSpace.filter((t) => t.pinned), ...inSpace.filter((t) => !t.pinned)];
  const { list, release } = usePresence(ordered, (t) => t.id);
  const listRef = useRef<HTMLDivElement>(null);
  const phys = useListPhysics(listRef, s.activeTabId, release);
  const pending = new Set(s.permissionRequests.map((r) => r.tabId));
  const [focusId, setFocusId] = useState<string | null>(null);

  // Arrive from the side the space strip points to, pushing the old list out the other side.
  useLayoutEffect(() => {
    const el = listRef.current;
    if (!el) return;
    if (enterDir) {
      if (reduced()) {
        el.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 150, easing: 'cubic-bezier(0, 0, 0, 1)' });
      } else {
        const w = (el.parentElement as HTMLElement).offsetWidth;
        el.animate([{ transform: `translateX(${enterDir * w}px)` }, { transform: 'translateX(0)' }], {
          duration: GLIDE.ms,
          easing: GLIDE.easing,
        });
      }
    }
    return () => onLeave(el);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const index = new Map(ordered.map((t, i) => [t.id, i]));
  const pinnedIds = ordered.filter((t) => t.pinned).map((t) => t.id);
  const restIds = ordered.filter((t) => !t.pinned).map((t) => t.id);
  const pinnedP = list.filter((x) => x.item.pinned);
  const restP = list.filter((x) => !x.item.pinned);
  const roving = focusId && index.has(focusId) ? focusId : (s.activeTabId && index.has(s.activeTabId) ? s.activeTabId : ordered[0]?.id);
  const digits = ordered.length >= 100 ? 3 : 2;

  const focusRow = (id: string | undefined) => {
    if (!id) return;
    setFocusId(id);
    listRef.current?.querySelector<HTMLElement>(`[data-row="${CSS.escape(id)}"] .tab-row`)?.focus();
  };

  const onKey = (e: ReactKeyboardEvent, t: TabSnapshot) => {
    const i = index.get(t.id) ?? 0;
    const group = t.pinned ? pinnedIds : restIds;
    const gi = group.indexOf(t.id);
    if (e.altKey && e.shiftKey && (e.key === 'ArrowUp' || e.key === 'ArrowDown')) {
      e.preventDefault();
      const to = gi + (e.key === 'ArrowUp' ? -1 : 1);
      if (to >= 0 && to < group.length) void send({ type: 'tab.move', id: t.id, toIndex: to });
      return;
    }
    switch (e.key) {
      case 'Enter':
      case ' ':
        e.preventDefault();
        void send({ type: 'tab.activate', id: t.id });
        return;
      case 'Delete':
        e.preventDefault();
        void send({ type: 'tab.close', id: t.id });
        focusRow(ordered[i + 1]?.id ?? ordered[i - 1]?.id);
        return;
      case 'ArrowDown':
        e.preventDefault();
        focusRow(ordered[Math.min(ordered.length - 1, i + 1)]?.id);
        return;
      case 'ArrowUp':
        e.preventDefault();
        focusRow(ordered[Math.max(0, i - 1)]?.id);
        return;
      case 'Home':
        e.preventDefault();
        focusRow(ordered[0]?.id);
        return;
      case 'End':
        e.preventDefault();
        focusRow(ordered[ordered.length - 1]?.id);
        return;
    }
  };

  const row = (t: TabSnapshot, p: string) => {
    const i = index.get(t.id);
    const live = p === 'live';
    return (
      <div className="row-shell" data-row={t.id} data-p={p} key={t.id}>
        <TabRow
          tab={t}
          n={i === undefined ? '' : String(i + 1).padStart(digits, '0')}
          shortcut={i !== undefined && i < 8 ? `Control+${i + 1}` : undefined}
          active={t.id === s.activeTabId}
          focusable={live && t.id === roving}
          rail={rail}
          asking={pending.has(t.id)}
          phys={phys}
          group={t.pinned ? pinnedIds : restIds}
          live={live}
          onKey={onKey}
          onFocusRow={setFocusId}
        />
      </div>
    );
  };

  return (
    <div className="tabs scroll" ref={listRef} data-rail={rail} data-many={ordered.length > 40 || undefined} data-digits={digits} aria-label="Tabs" role="group">
      <div className="tab-indicator" data-indicator aria-hidden="true" />
      {pinnedP.length > 0 && (
        <section className="tab-group" aria-label="Pinned tabs">
          {!rail && (
            <h2 className="group-label" data-row="§pinned">
              <span>Pinned</span>
              <Tick className="group-count mono" value={String(pinnedIds.length).padStart(2, '0')} label={`${pinnedIds.length} pinned`} />
            </h2>
          )}
          {pinnedP.map(({ item, p }) => row(item, p))}
        </section>
      )}
      <section className="tab-group" aria-label="Tabs">
        {pinnedP.length > 0 && <hr className="group-rule" data-row="§rule" />}
        <div className="row-shell" data-row="§new">
          <button className="tab-row new-tab" onClick={() => void send({ type: 'tab.new' })} aria-label="New tab" title="New tab (Ctrl+T)">
            {!rail && <span className="tab-num tab-num--glyph" aria-hidden="true"><Icon name="plus" size={12} /></span>}
            {rail ? <Icon name="plus" /> : <span className="tab-title">New tab</span>}
            {!rail && (
              <span className="new-tab-key" aria-hidden="true">
                {keyParts('Mod+T', isMac).map((k) => <kbd key={k}>{k}</kbd>)}
              </span>
            )}
          </button>
        </div>
        {restP.map(({ item, p }) => row(item, p))}
      </section>
    </div>
  );
}

interface RowProps {
  tab: TabSnapshot;
  n: string;
  shortcut: string | undefined;
  active: boolean;
  focusable: boolean;
  rail: boolean;
  asking: boolean;
  phys: React.RefObject<ListPhysics | null>;
  group: string[];
  live: boolean;
  onKey: (e: ReactKeyboardEvent, t: TabSnapshot) => void;
  onFocusRow: (id: string) => void;
}

const TabRow = memo(function TabRow({ tab, n, shortcut, active, focusable, rail, asking, phys, group, live, onKey, onFocusRow }: RowProps) {
  const title = tab.title || (tab.kind === 'web' ? hostOf(tab.url) || 'New page' : 'FORMA');
  const state = tab.crashed ? 'Stopped working' : tab.error ? 'Couldn’t load' : tab.sleeping ? 'Sleeping' : tab.loading ? 'Loading' : '';

  const onPointerDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    const p = phys.current;
    if (e.button !== 0 || !live || !p || !p.press(tab.id, group, e.clientY)) return;
    const rowEl = e.currentTarget;
    const shell = rowEl.parentElement as HTMLElement;
    const pid = e.pointerId;
    let dragging = false;
    const move = (ev: PointerEvent) => {
      if (ev.pointerId !== pid) return;
      if (p.move(ev.clientY) && !dragging) {
        dragging = true;
        rowEl.setPointerCapture?.(pid);
        shell.dataset.dragging = '';
        rowEl.classList.add('is-dragging');
      }
    };
    const end = (ev: Event) => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', end);
      window.removeEventListener('pointercancel', end);
      window.removeEventListener('keydown', esc, true);
      const cancel = ev.type === 'keydown' || ev.type === 'pointercancel';
      const res = p.release(cancel);
      if (!dragging) return;
      // Swallow the click that ends a drag.
      const swallow = (c: Event) => {
        c.stopPropagation();
        c.preventDefault();
      };
      rowEl.addEventListener('click', swallow, { capture: true, once: true });
      setTimeout(() => rowEl.removeEventListener('click', swallow, { capture: true }), 0);
      rowEl.classList.remove('is-dragging');
      delete shell.dataset.dragging;
      if (res) void send({ type: 'tab.move', id: tab.id, toIndex: res.to });
    };
    const esc = (k: KeyboardEvent) => {
      if (k.key === 'Escape' && dragging) {
        k.preventDefault();
        k.stopPropagation();
        end(k);
      }
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', end);
    window.addEventListener('pointercancel', end);
    window.addEventListener('keydown', esc, true);
  };

  return (
    <div
      role="button"
      tabIndex={focusable ? 0 : -1}
      className="tab-row"
      data-active={active}
      data-sleeping={tab.sleeping}
      data-loading={tab.loading || undefined}
      data-problem={!!(tab.crashed || tab.error)}
      aria-current={active ? 'page' : undefined}
      aria-label={`${title}${state ? `, ${state}` : ''}${tab.audible ? ', playing audio' : ''}${tab.muted ? ', muted' : ''}${asking ? ', asking for permission' : ''}`}
      aria-keyshortcuts={shortcut}
      title={rail ? title : undefined}
      onPointerDown={onPointerDown}
      onFocus={() => onFocusRow(tab.id)}
      onClick={() => void send({ type: 'tab.activate', id: tab.id })}
      onAuxClick={(e) => {
        if (e.button === 1) void send({ type: 'tab.close', id: tab.id });
      }}
      onContextMenu={(e) => {
        e.preventDefault();
        void send({ type: 'tab.menu', id: tab.id });
      }}
      onKeyDown={(e) => onKey(e, tab)}
    >
      {!rail && (
        <span className="tab-num mono" aria-hidden="true">
          <Tick value={n} />
        </span>
      )}
      <span className="tab-icon">
        {tab.loading ? (
          <Pivot />
        ) : tab.kind === 'internal' ? (
          <Icon name={tab.page === 'settings' ? 'settings' : tab.page === 'history' ? 'history' : tab.page === 'library' ? 'folder' : 'download'} />
        ) : tab.crashed || tab.error ? (
          <Icon name="broken" />
        ) : (
          <SiteIcon favicon={tab.favicon} url={tab.url} />
        )}
        {asking && <span className="tab-dot" aria-hidden="true" />}
      </span>
      {!rail && <span className="tab-title">{title}</span>}
      {!rail && (tab.audible || tab.muted) && (
        <button
          className="icon-btn tab-audio"
          aria-label={tab.muted ? 'Unmute tab' : 'Mute tab'}
          aria-pressed={tab.muted}
          tabIndex={-1}
          onPointerDown={(e) => e.stopPropagation()}
          onClick={(e) => {
            e.stopPropagation();
            void send({ type: 'tab.mute', id: tab.id, muted: !tab.muted });
          }}
        >
          <Icon name={tab.muted ? 'muted' : 'audio'} size={14} />
        </button>
      )}
      {!rail && (
        <button
          className="icon-btn tab-close"
          aria-label={`Close ${title}`}
          tabIndex={-1}
          onPointerDown={(e) => e.stopPropagation()}
          onClick={(e) => {
            e.stopPropagation();
            void send({ type: 'tab.close', id: tab.id });
          }}
        >
          <Icon name="close" size={14} />
        </button>
      )}
    </div>
  );
}, sameRow);

function sameRow(a: RowProps, b: RowProps): boolean {
  if (a.n !== b.n || a.shortcut !== b.shortcut || a.active !== b.active || a.focusable !== b.focusable) return false;
  if (a.rail !== b.rail || a.asking !== b.asking || a.live !== b.live || a.onKey !== b.onKey) return false;
  if (a.group.join() !== b.group.join()) return false;
  const x = a.tab;
  const y = b.tab;
  return (
    x === y ||
    (x.id === y.id && x.title === y.title && x.url === y.url && x.favicon === y.favicon && x.loading === y.loading &&
      x.audible === y.audible && x.muted === y.muted && x.sleeping === y.sleeping && x.crashed === y.crashed &&
      !!x.error === !!y.error && x.kind === y.kind && x.page === y.page && x.pinned === y.pinned)
  );
}

export function SiteIcon({ favicon, url, size = 16 }: { favicon: string | null; url: string; size?: number }) {
  const [broken, setBroken] = useState(false);
  if (favicon && !broken) {
    return <img className="favicon" src={favicon} alt="" width={size} height={size} style={{ width: size, height: size }} onError={() => setBroken(true)} draggable={false} />;
  }
  const letter = (hostOf(url) || '·').charAt(0);
  return (
    <span className="monogram" style={{ width: size, height: size }} aria-hidden="true">
      {letter}
    </span>
  );
}
