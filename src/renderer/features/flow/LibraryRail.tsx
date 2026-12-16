// The library's left rail: where items live (all, unsorted, collections) and the ways to
// narrow them (tags, colour families).

import { useMemo, useRef, useState, type KeyboardEvent } from 'react';
import type { Collection, LibraryItem } from '../../../shared/features/flow';
import { LIMITS } from '../../../shared/features/flow';
import { familyCounts, tagCounts, type Filters } from '../../../shared/features/flow-library';
import {
  COLOR_FAMILIES, FAMILY_LABEL, averageColor, familiesOf, familyOf, type ColorFamily, type PaletteColor,
} from '../../../shared/features/flow-palette';
import { send } from '../../lib/bridge';
import { Icon } from '../../icons/Icon';

interface Props {
  items: LibraryItem[];
  collections: Collection[];
  filters: Filters;
  onFilters: (f: Filters) => void;
}

const TAGS_SHOWN = 14;

export function LibraryRail({ items, collections, filters, onFilters }: Props) {
  const [creating, setCreating] = useState(false);
  const [renaming, setRenaming] = useState<string | null>(null);
  const [removing, setRemoving] = useState<string | null>(null);
  const [allTags, setAllTags] = useState(false);

  const perCollection = useMemo(() => {
    const m = new Map<string, number>();
    for (const i of items) if (i.collectionId) m.set(i.collectionId, (m.get(i.collectionId) ?? 0) + 1);
    return m;
  }, [items]);
  const unsorted = items.filter((i) => !i.collectionId).length;
  const tags = useMemo(() => tagCounts(items), [items]);
  const families = useMemo(() => familyCounts(items), [items]);
  const swatch = useMemo(() => {
    const by = new Map<ColorFamily, PaletteColor[]>();
    for (const i of items) {
      const present = familiesOf(i.palette);
      for (const c of i.palette) {
        const f = familyOf(c.hex);
        if (present.has(f)) (by.get(f) ?? by.set(f, []).get(f)!).push(c);
      }
    }
    return new Map([...by].map(([f, cs]) => [f, averageColor(cs)]));
  }, [items]);

  const set = (patch: Partial<Filters>) => onFilters({ ...filters, ...patch });
  const nav = (collection: string | null) => set({ collection: filters.collection === collection ? null : collection });

  return (
    <aside className="lib-rail scroll" aria-label="Library filters">
      <nav className="lib-rail-sec" aria-label="Where">
        <button type="button" className="lib-nav" aria-current={filters.collection === null ? 'true' : undefined} onClick={() => set({ collection: null })}>
          <span>All items</span>
          <span className="mono lib-n">{items.length}</span>
        </button>
        <button type="button" className="lib-nav" aria-current={filters.collection === 'none' ? 'true' : undefined} onClick={() => nav('none')}>
          <span>Unsorted</span>
          <span className="mono lib-n">{unsorted}</span>
        </button>
      </nav>

      <section className="lib-rail-sec" aria-labelledby="lib-h-coll">
        <div className="lib-rail-head">
          <h2 id="lib-h-coll" className="lib-h">Collections</h2>
          <button
            type="button"
            className="icon-btn"
            aria-label="New collection"
            title="New collection"
            disabled={collections.length >= LIMITS.collections}
            onClick={() => setCreating(true)}
          >
            <Icon name="plus" size={14} />
          </button>
        </div>
        {creating && (
          <NameField
            label="Collection name"
            placeholder="Name the collection"
            onCommit={(name) => {
              setCreating(false);
              if (name) void send({ type: 'flow.collection.create', name });
            }}
            onCancel={() => setCreating(false)}
          />
        )}
        {collections.length === 0 && !creating && <p className="lib-rail-note">Group items by project, client or mood.</p>}
        {collections.map((c) =>
          renaming === c.id ? (
            <NameField
              key={c.id}
              label={`Rename ${c.name}`}
              initial={c.name}
              onCommit={(name) => {
                setRenaming(null);
                if (name && name !== c.name) void send({ type: 'flow.collection.rename', id: c.id, name });
              }}
              onCancel={() => setRenaming(null)}
            />
          ) : removing === c.id ? (
            <div key={c.id} className="lib-confirm" role="group" aria-label={`Remove ${c.name}`}>
              <span>Remove “{c.name}”? Its items stay in the library.</span>
              <span className="lib-confirm-actions">
                <button
                  type="button"
                  className="btn btn-danger"
                  autoFocus
                  onClick={() => {
                    setRemoving(null);
                    if (filters.collection === c.id) set({ collection: null });
                    void send({ type: 'flow.collection.remove', id: c.id });
                  }}
                >
                  Remove
                </button>
                <button type="button" className="btn btn-quiet" onClick={() => setRemoving(null)}>Keep</button>
              </span>
            </div>
          ) : (
            <div key={c.id} className="lib-coll">
              <button type="button" className="lib-nav" aria-current={filters.collection === c.id ? 'true' : undefined} onClick={() => nav(c.id)}>
                <span className="lib-nav-name">{c.name}</span>
                <span className="mono lib-n">{perCollection.get(c.id) ?? 0}</span>
              </button>
              <span className="lib-coll-actions">
                <button type="button" className="icon-btn" aria-label={`Rename ${c.name}`} title="Rename" onClick={() => setRenaming(c.id)}>
                  <Icon name="note" size={14} />
                </button>
                <button type="button" className="icon-btn" aria-label={`Remove ${c.name}`} title="Remove collection" onClick={() => setRemoving(c.id)}>
                  <Icon name="trash" size={14} />
                </button>
              </span>
            </div>
          ),
        )}
      </section>

      {tags.length > 0 && (
        <section className="lib-rail-sec" aria-labelledby="lib-h-tags">
          <h2 id="lib-h-tags" className="lib-h">Tags</h2>
          <div className="lib-tagcloud">
            {(allTags ? tags : tags.slice(0, TAGS_SHOWN)).map((t) => (
              <button
                key={t.tag}
                type="button"
                className="lib-chip lib-chip--filter"
                aria-pressed={filters.tag === t.tag}
                onClick={() => set({ tag: filters.tag === t.tag ? null : t.tag })}
              >
                {t.tag}
                <span className="mono lib-n">{t.count}</span>
              </button>
            ))}
          </div>
          {tags.length > TAGS_SHOWN && (
            <button type="button" className="btn btn-quiet lib-more" onClick={() => setAllTags((v) => !v)}>
              {allTags ? 'Show fewer' : `Show all ${tags.length}`}
            </button>
          )}
        </section>
      )}

      {families.size > 0 && (
        <section className="lib-rail-sec" aria-labelledby="lib-h-col">
          <h2 id="lib-h-col" className="lib-h">Colour</h2>
          <div className="lib-families" role="group" aria-label="Filter by colour">
            {COLOR_FAMILIES.filter((f) => families.has(f)).map((f) => (
              <button
                key={f}
                type="button"
                className="lib-family"
                style={{ background: swatch.get(f) ?? undefined }}
                aria-pressed={filters.family === f}
                aria-label={`${FAMILY_LABEL[f]}, ${families.get(f)} ${families.get(f) === 1 ? 'item' : 'items'}`}
                title={`${FAMILY_LABEL[f]} · ${families.get(f)}`}
                onClick={() => set({ family: filters.family === f ? null : f })}
              />
            ))}
          </div>
        </section>
      )}
    </aside>
  );
}

function NameField({
  label, placeholder, initial = '', onCommit, onCancel,
}: { label: string; placeholder?: string; initial?: string; onCommit: (name: string) => void; onCancel: () => void }) {
  const [v, setV] = useState(initial);
  const done = useRef(false);
  const finish = (name: string | null) => {
    if (done.current) return;
    done.current = true;
    if (name === null) onCancel();
    else onCommit(name.trim());
  };
  const onKey = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      finish(v);
    } else if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      finish(null);
    }
  };
  return (
    <input
      className="lib-name"
      value={v}
      autoFocus
      aria-label={label}
      placeholder={placeholder}
      maxLength={LIMITS.collection}
      spellCheck={false}
      onFocus={(e) => e.currentTarget.select()}
      onChange={(e) => setV(e.target.value)}
      onKeyDown={onKey}
      onBlur={() => finish(v)}
    />
  );
}
