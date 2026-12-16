// forma://library: the local inspiration library. Owned by the flow workstream.
//
// Items are saved from the command center (page, selection) or the page context menu (image),
// each with its source, a thumbnail and a palette extracted on this computer. Nothing here is
// collected in the background and nothing leaves the machine except an explicit export to a folder.

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { WindowSnapshot } from '../../../shared/types';
import type { LibraryItem, LibraryListing } from '../../../shared/features/flow';
import { FAMILY_LABEL, averageColor, familiesOf, familyOf } from '../../../shared/features/flow-palette';
import { NO_FILTERS, filterItems, isFiltered, tagCounts, type Filters } from '../../../shared/features/flow-library';
import { keyParts, shortcutFor } from '../../../shared/shortcuts';
import { isMac, query, send, useUiEvent } from '../../lib/bridge';
import { Icon } from '../../icons/Icon';
import { EmptySheet, PageHead } from '../../lib/PageHead';
import { FIcon } from './icons';
import { LibraryGrid, type GridHandle } from './LibraryGrid';
import { LibraryInspector } from './LibraryInspector';
import { LibraryRail } from './LibraryRail';
import { count } from './format';
import { useEnsureThumbs } from './thumbs';

const LEAVE_MS = 150;
const TOAST_MS = 7000;

interface Toast {
  id: number;
  text: string;
  tone: 'ok' | 'warn';
  undo?: string;
}

function useListing(rev: number): LibraryListing | null {
  const [data, setData] = useState<LibraryListing | null>(null);
  useEffect(() => {
    let live = true;
    void query<LibraryListing>({ type: 'flow.library.list' }).then((r) => {
      if (live && r) setData(r);
    });
    return () => {
      live = false;
    };
  }, [rev]);
  return data;
}

export function LibraryPage({ s }: { s: WindowSnapshot }) {
  const listing = useListing(s.flow.library.rev);
  const items = useMemo(() => listing?.items ?? [], [listing]);
  const collections = useMemo(() => listing?.collections ?? [], [listing]);
  const layout = s.flow.prefs.layout;

  const [filters, setFilters] = useState<Filters>(NO_FILTERS);
  const [selId, setSelId] = useState<string | null>(null);
  const [shownId, setShownId] = useState<string | null>(null);
  const [closing, setClosing] = useState(false);
  const [leaving, setLeaving] = useState<ReadonlySet<string>>(new Set());
  const [fresh, setFresh] = useState<ReadonlySet<string>>(new Set());
  const [toast, setToast] = useState<Toast | null>(null);
  const [adding, setAdding] = useState(false);
  const [addUrl, setAddUrl] = useState('');
  const removed = useRef<LibraryItem[]>([]);
  const known = useRef<Set<string> | null>(null);
  const toastTimer = useRef(0);
  const grid = useRef<GridHandle>(null);
  const search = useRef<HTMLInputElement>(null);
  const addField = useRef<HTMLInputElement>(null);

  useEnsureThumbs(items);

  // Items that arrive after the first load fade in.
  useEffect(() => {
    if (!listing) return;
    const ids = new Set(items.map((i) => i.id));
    if (known.current) {
      const added = [...ids].filter((id) => !known.current!.has(id));
      if (added.length && added.length < 12) {
        setFresh(new Set(added));
        window.setTimeout(() => setFresh(new Set()), 600);
      }
    }
    known.current = ids;
  }, [listing, items]);

  // The inspector keeps its place while it fades out.
  useEffect(() => {
    if (selId) {
      setShownId(selId);
      setClosing(false);
      return;
    }
    if (!shownId) return;
    setClosing(true);
    const t = window.setTimeout(() => {
      setShownId(null);
      setClosing(false);
    }, LEAVE_MS);
    return () => clearTimeout(t);
  }, [selId, shownId]);

  const showToast = useCallback((t: Omit<Toast, 'id'>) => {
    clearTimeout(toastTimer.current);
    setToast({ ...t, id: Date.now() });
    toastTimer.current = window.setTimeout(() => setToast(null), TOAST_MS);
  }, []);
  useEffect(() => () => clearTimeout(toastTimer.current), []);

  useUiEvent(
    useCallback(
      (e) => {
        if (e.type === 'flow:notice') showToast({ text: e.text, tone: e.tone });
      },
      [showToast],
    ),
  );

  const selected = shownId ? (items.find((i) => i.id === shownId) ?? null) : null;
  useEffect(() => {
    if (selId && listing && !items.some((i) => i.id === selId)) setSelId(null);
  }, [selId, listing, items]);

  const visible = useMemo(() => filterItems(items, filters, collections), [items, filters, collections]);
  const allTags = useMemo(() => tagCounts(items).map((t) => t.tag), [items]);
  const filtered = isFiltered(filters);

  const openSource = (item: LibraryItem) => void send({ type: 'tab.new', url: item.url });

  const remove = (item: LibraryItem) => {
    if (leaving.has(item.id)) return;
    setLeaving((l) => new Set(l).add(item.id));
    window.setTimeout(() => {
      void send({ type: 'flow.library.remove', id: item.id });
      setLeaving((l) => {
        const n = new Set(l);
        n.delete(item.id);
        return n;
      });
      removed.current = [item, ...removed.current].slice(0, 12);
      if (selId === item.id) setSelId(null);
      showToast({ text: `Removed “${item.title || item.site}”`, tone: 'ok', undo: item.id });
    }, document.documentElement.dataset.motion === 'reduced' ? 0 : LEAVE_MS);
  };

  const undo = useCallback(() => {
    const last = removed.current.shift();
    if (!last) return;
    void send({ type: 'flow.library.restore', id: last.id });
    setToast(null);
  }, []);

  // Page-level keys: / searches, Ctrl+Z restores the last removed item, Esc steps back.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const el = e.target as HTMLElement | null;
      const typing = !!el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.tagName === 'SELECT' || el.isContentEditable);
      if (e.key === '/' && !typing && !e.ctrlKey && !e.metaKey && !e.altKey) {
        e.preventDefault();
        search.current?.focus();
        search.current?.select();
      } else if ((e.key === 'z' || e.key === 'Z') && (isMac ? e.metaKey : e.ctrlKey) && !e.shiftKey && !typing) {
        if (removed.current.length) {
          e.preventDefault();
          undo();
        }
      } else if (e.key === 'Escape' && !typing && selId) {
        e.preventDefault();
        setSelId(null);
        grid.current?.focus();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [selId, undo]);

  useEffect(() => {
    if (adding) addField.current?.focus();
  }, [adding]);

  const submitAdd = () => {
    const url = addUrl.trim();
    if (!url) return;
    void send({ type: 'flow.library.saveImage', url });
    setAddUrl('');
    setAdding(false);
  };

  const activeCollection = collections.find((c) => c.id === filters.collection) ?? null;
  const exportLabel = activeCollection ? `Export “${activeCollection.name}”` : 'Export all';
  const cmdKey = keyParts(shortcutFor('palette.command') ?? 'Mod+K', isMac);

  const chips: { key: string; label: string; clear: () => void; dot?: string | null }[] = [];
  if (filters.collection === 'none') chips.push({ key: 'c', label: 'Unsorted', clear: () => setFilters({ ...filters, collection: null }) });
  else if (activeCollection) chips.push({ key: 'c', label: activeCollection.name, clear: () => setFilters({ ...filters, collection: null }) });
  if (filters.tag) chips.push({ key: 't', label: `#${filters.tag}`, clear: () => setFilters({ ...filters, tag: null }) });
  if (filters.family) {
    const fam = filters.family;
    const dot = averageColor(items.flatMap((i) => (familiesOf(i.palette).has(fam) ? i.palette.filter((c) => familyOf(c.hex) === fam) : [])));
    chips.push({ key: 'f', label: FAMILY_LABEL[fam], dot, clear: () => setFilters({ ...filters, family: null }) });
  }

  const loading = !listing;
  // The grid's first appearance is composed (cards arrive in three waves); later changes are not.
  const [arrive, setArrive] = useState(false);
  const arrived = useRef(false);
  useEffect(() => {
    if (loading || arrived.current) return;
    arrived.current = true;
    setArrive(true);
    const t = window.setTimeout(() => setArrive(false), 700);
    return () => clearTimeout(t);
  }, [loading]);
  const libraryEmpty = !loading && items.length === 0;

  return (
    <div className="page lib" data-inspector={shownId ? '' : undefined}>
      <LibraryRail items={items} collections={collections} filters={filters} onFilters={setFilters} />

      <section className="lib-main" aria-label="Library">
        <header className="lib-head">
          <PageHead
            icon="folder"
            address="forma://library"
            title="Library"
            meta={
              <span className="lib-count" aria-live="polite">
                {loading ? '' : filtered ? `${visible.length} of ${count(items.length, 'item')}` : count(items.length, 'item')}
              </span>
            }
          />
          <div className="lib-tools">
            <label className="field lib-search">
              <Icon name="search" size={14} className="field-icon" />
              <input
                ref={search}
                type="search"
                value={filters.q}
                placeholder="Search titles, sites, notes, #tags"
                aria-label="Search the library"
                spellCheck={false}
                disabled={libraryEmpty}
                onChange={(e) => setFilters({ ...filters, q: e.target.value })}
                onKeyDown={(e) => {
                  if (e.key === 'Escape' && filters.q) {
                    e.preventDefault();
                    e.stopPropagation();
                    setFilters({ ...filters, q: '' });
                  } else if (e.key === 'ArrowDown' || e.key === 'Enter') {
                    e.preventDefault();
                    grid.current?.focus();
                  }
                }}
              />
            </label>
            <div className="lib-view" role="group" aria-label="Layout">
              <button type="button" className="icon-btn" aria-pressed={layout === 'grid'} aria-label="Grid" title="Grid" onClick={() => void send({ type: 'flow.prefs.set', layout: 'grid' })}>
                <FIcon name="grid" />
              </button>
              <button type="button" className="icon-btn" aria-pressed={layout === 'list'} aria-label="List" title="List" onClick={() => void send({ type: 'flow.prefs.set', layout: 'list' })}>
                <FIcon name="list" />
              </button>
            </div>
            <button type="button" className="btn btn-secondary" aria-expanded={adding} onClick={() => setAdding((v) => !v)}>
              <Icon name="plus" size={14} /> Add image
            </button>
            <button
              type="button"
              className="btn btn-secondary"
              disabled={libraryEmpty || (!!filters.collection && !activeCollection)}
              onClick={() => void send({ type: 'flow.library.export', collectionId: activeCollection?.id ?? null })}
            >
              <Icon name="download" size={14} /> {exportLabel}
            </button>
          </div>
        </header>

        {adding && (
          <form
            className="lib-add"
            onSubmit={(e) => {
              e.preventDefault();
              submitAdd();
            }}
          >
            <label className="field">
              <FIcon name="image" size={14} className="field-icon" />
              <input
                ref={addField}
                type="text"
                inputMode="url"
                value={addUrl}
                placeholder="Paste the address of an image"
                aria-label="Image address"
                spellCheck={false}
                onChange={(e) => setAddUrl(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Escape') {
                    e.preventDefault();
                    e.stopPropagation();
                    setAdding(false);
                  }
                }}
              />
            </label>
            <button type="submit" className="btn btn-primary" disabled={!addUrl.trim()}>Save image</button>
            <button type="button" className="btn btn-quiet" onClick={() => setAdding(false)}>Cancel</button>
          </form>
        )}

        {(chips.length > 0 || filters.q.trim()) && (
          <div className="lib-filterbar" role="group" aria-label="Active filters">
            {chips.map((c) => (
              <span key={c.key} className="lib-chip lib-chip--active">
                {c.dot && <i className="lib-dot" style={{ background: c.dot }} aria-hidden />}
                {c.label}
                <button type="button" aria-label={`Remove filter ${c.label}`} onClick={c.clear}>
                  <Icon name="close" size={12} />
                </button>
              </span>
            ))}
            <button type="button" className="btn btn-quiet lib-clear" onClick={() => setFilters(NO_FILTERS)}>Clear filters</button>
          </div>
        )}

        <div className="lib-body" data-arrive={arrive || undefined}>
          {loading ? null : libraryEmpty ? (
            <EmptySheet icon="image" title="Your library is empty">
              On a page you like, press {cmdKey.map((k) => <kbd key={k}>{k}</kbd>)} and choose Save page to Library. Images
              can be saved from the page's menu, or added by address with Add image.
            </EmptySheet>
          ) : visible.length === 0 ? (
            <EmptySheet
              icon="search"
              title="Nothing matches"
              action={
                <button type="button" className="btn btn-secondary" onClick={() => setFilters(NO_FILTERS)}>
                  Clear filters
                </button>
              }
            >
              {filters.q.trim() ? `No item matches “${filters.q.trim()}” with these filters.` : 'No item matches these filters.'}
            </EmptySheet>
          ) : (
            <LibraryGrid
              ref={grid}
              items={visible}
              layout={layout}
              selectedId={selId}
              fresh={fresh}
              leaving={leaving}
              label="Saved items"
              onSelect={setSelId}
              onOpenSource={openSource}
              onRemove={remove}
            />
          )}
        </div>

        {visible.length > 0 && (
          <footer className="lib-hints" aria-hidden>
            <span><kbd>←</kbd><kbd>↑</kbd><kbd>↓</kbd><kbd>→</kbd> Move</span>
            <span><kbd>↵</kbd> Details</span>
            <span><kbd>O</kbd> Open source</span>
            <span><kbd>⌫</kbd> Remove</span>
            <span><kbd>/</kbd> Search</span>
          </footer>
        )}

        <div className="lib-toast-slot" role="status" aria-live="polite">
          {toast && (
            <div className="lib-toast" key={toast.id} data-tone={toast.tone}>
              {toast.tone === 'warn' && <Icon name="caution" size={14} />}
              <span>{toast.text}</span>
              {toast.undo && removed.current.length > 0 && (
                <button type="button" className="btn btn-quiet" onClick={undo}>
                  <FIcon name="undo" size={14} /> Undo
                </button>
              )}
            </div>
          )}
        </div>
      </section>

      {shownId && selected && (
        <LibraryInspector
          key={selected.id}
          item={selected}
          collections={collections}
          allTags={allTags}
          closing={closing}
          onClose={() => {
            setSelId(null);
            grid.current?.focus();
          }}
          onOpenSource={() => openSource(selected)}
          onRemove={() => remove(selected)}
        />
      )}
    </div>
  );
}
