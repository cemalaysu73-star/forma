// The detail panel for one library item: picture, source, palette, collection, tags, note.
// Edits save themselves; nothing here needs a Save button.

import { useEffect, useId, useRef, useState } from 'react';
import type { Collection, LibraryItem } from '../../../shared/features/flow';
import { LIMITS } from '../../../shared/features/flow';
import { normalizeTag } from '../../../shared/features/flow-library';
import { send } from '../../lib/bridge';
import { Icon } from '../../icons/Icon';
import { SiteIcon } from '../../chrome/TabList';
import { FIcon } from './icons';
import { fmtDateTime, hostOfUrl } from './format';
import { useThumb } from './thumbs';

interface Props {
  item: LibraryItem;
  collections: Collection[];
  allTags: string[];
  closing: boolean;
  onClose: () => void;
  onOpenSource: () => void;
  onRemove: () => void;
}

const update = (id: string, patch: { title?: string; note?: string; tags?: string[]; collectionId?: string | null }) =>
  void send({ type: 'flow.library.update', id, patch });

export function LibraryInspector({ item, collections, allTags, closing, onClose, onOpenSource, onRemove }: Props) {
  const thumb = useThumb(item);
  const [title, setTitle] = useState(item.title);
  const [note, setNote] = useState(item.note);
  const [draftTag, setDraftTag] = useState('');
  const [hex, setHex] = useState<string | null>(null);
  const noteTimer = useRef(0);
  const noteDirty = useRef(false);
  const noteRef = useRef(note);
  const idRef = useRef(item.id);
  const titleId = useId();
  const noteId = useId();
  const tagsId = useId();
  const collId = useId();
  const tagList = useId();

  noteRef.current = note;

  const flushNote = () => {
    clearTimeout(noteTimer.current);
    if (noteDirty.current) {
      noteDirty.current = false;
      update(idRef.current, { note: noteRef.current });
    }
  };

  // A different item: save what was typed for the old one, then show the new one.
  useEffect(() => {
    flushNote();
    idRef.current = item.id;
    setTitle(item.title);
    setNote(item.note);
    setDraftTag('');
    setHex(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [item.id]);
  useEffect(() => flushNote, []);

  const commitTitle = () => {
    const t = title.trim();
    if (!t) setTitle(item.title);
    else if (t !== item.title) update(item.id, { title: t });
  };

  const addTag = (raw: string) => {
    const tag = normalizeTag(raw);
    setDraftTag('');
    if (!tag || item.tags.includes(tag) || item.tags.length >= LIMITS.tags) return;
    update(item.id, { tags: [...item.tags, tag] });
  };

  const shown = hex ?? item.palette[0]?.hex ?? null;
  const shownWeight = item.palette.find((c) => c.hex === shown)?.weight ?? 0;
  const suggestions = allTags.filter((t) => !item.tags.includes(t)).slice(0, 40);

  return (
    <aside className="lib-inspector" data-closing={closing || undefined} aria-label="Item details">
      <header className="lib-insp-head">
        <span className="lib-insp-kind">
          <FIcon name={item.kind === 'text' ? 'quote' : item.kind === 'image' ? 'image' : 'page'} size={14} />
          {item.kind === 'text' ? 'Quote' : item.kind === 'image' ? 'Image' : 'Page'}
        </span>
        <button type="button" className="icon-btn" aria-label="Close details" title="Close (Esc)" onClick={onClose}>
          <Icon name="close" />
        </button>
      </header>

      <div className="lib-insp-body scroll">
        {item.kind === 'text' ? (
          <figure className="lib-insp-quote">
            <blockquote>{item.text}</blockquote>
          </figure>
        ) : (
          <div className="lib-insp-visual" style={{ aspectRatio: item.w && item.h ? `${item.w} / ${item.h}` : '4 / 3' }}>
            {thumb ? <img src={thumb} alt="" draggable={false} /> : <span className="lib-ph" aria-hidden />}
            <span className="lib-ring" aria-hidden />
          </div>
        )}

        <input
          id={titleId}
          className="lib-insp-title"
          value={title}
          maxLength={LIMITS.title}
          aria-label="Title"
          spellCheck={false}
          onChange={(e) => setTitle(e.target.value)}
          onBlur={commitTitle}
          onKeyDown={(e) => {
            if (e.key === 'Enter') (e.target as HTMLInputElement).blur();
            if (e.key === 'Escape') {
              e.stopPropagation();
              setTitle(item.title);
              (e.target as HTMLInputElement).blur();
            }
          }}
        />

        <section className="lib-insp-sec" aria-label="Source">
          <div className="lib-source">
            <SiteIcon favicon={item.favicon} url={item.url} size={16} />
            <div className="lib-source-text">
              <span className="lib-source-site">{item.site || hostOfUrl(item.url)}</span>
              <span className="lib-source-url mono" title={item.url}>{item.url}</span>
            </div>
          </div>
          <div className="lib-insp-actions">
            <button type="button" className="btn btn-secondary" onClick={onOpenSource}>
              <Icon name="external" size={14} /> Open source
            </button>
            <button
              type="button"
              className="icon-btn"
              aria-label="Copy address"
              title="Copy address"
              onClick={() => void send({ type: 'flow.copy', text: item.url, label: 'address' })}
            >
              <Icon name="copy" size={14} />
            </button>
            {item.kind === 'text' && (
              <button type="button" className="btn btn-quiet" onClick={() => void send({ type: 'flow.copy', text: item.text, label: 'quote' })}>
                <Icon name="copy" size={14} /> Copy quote
              </button>
            )}
          </div>
        </section>

        {item.palette.length > 0 && (
          <section className="lib-insp-sec" aria-label="Palette">
            <div className="lib-swatches" role="group" aria-label="Palette. Choose a colour to copy its value.">
              {item.palette.map((c) => (
                <button
                  key={c.hex}
                  type="button"
                  className="lib-swatch"
                  style={{ background: c.hex, flexGrow: Math.max(0.2, c.weight) }}
                  aria-label={`Copy ${c.hex}, ${Math.round(c.weight * 100)} percent`}
                  onMouseEnter={() => setHex(c.hex)}
                  onMouseLeave={() => setHex(null)}
                  onFocus={() => setHex(c.hex)}
                  onBlur={() => setHex(null)}
                  onClick={() => void send({ type: 'flow.copy', text: c.hex, label: c.hex })}
                />
              ))}
            </div>
            <p className="lib-swatch-readout mono" aria-hidden>
              {shown}
              <span>{Math.round(shownWeight * 100)}%</span>
            </p>
          </section>
        )}

        <section className="lib-insp-sec">
          <label className="lib-label" htmlFor={collId}>Collection</label>
          <span className="select lib-select">
            <select
              id={collId}
              value={item.collectionId ?? ''}
              onChange={(e) => update(item.id, { collectionId: e.target.value || null })}
            >
              <option value="">No collection</option>
              {collections.map((c) => (
                <option key={c.id} value={c.id}>{c.name}</option>
              ))}
            </select>
            <Icon name="chevronDown" size={14} className="select-icon" />
          </span>
        </section>

        <section className="lib-insp-sec">
          <label className="lib-label" htmlFor={tagsId}>Tags</label>
          <div className="lib-tags">
            {item.tags.map((t) => (
              <span key={t} className="lib-chip">
                {t}
                <button type="button" aria-label={`Remove tag ${t}`} onClick={() => update(item.id, { tags: item.tags.filter((x) => x !== t) })}>
                  <Icon name="close" size={12} />
                </button>
              </span>
            ))}
            <input
              id={tagsId}
              className="lib-tag-input"
              value={draftTag}
              placeholder={item.tags.length ? '' : 'Add a tag'}
              list={tagList}
              maxLength={LIMITS.tag + 1}
              spellCheck={false}
              onChange={(e) => {
                const v = e.target.value;
                if (v.endsWith(',')) addTag(v.slice(0, -1));
                else setDraftTag(v);
              }}
              onBlur={() => draftTag && addTag(draftTag)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault();
                  addTag(draftTag);
                } else if (e.key === 'Backspace' && !draftTag && item.tags.length) {
                  update(item.id, { tags: item.tags.slice(0, -1) });
                } else if (e.key === 'Escape' && draftTag) {
                  e.stopPropagation();
                  setDraftTag('');
                }
              }}
            />
            <datalist id={tagList}>
              {suggestions.map((t) => <option key={t} value={t} />)}
            </datalist>
          </div>
        </section>

        <section className="lib-insp-sec">
          <label className="lib-label" htmlFor={noteId}>Note</label>
          <textarea
            id={noteId}
            className="lib-note"
            rows={4}
            value={note}
            maxLength={LIMITS.note}
            placeholder="Why you kept it"
            spellCheck
            onChange={(e) => {
              setNote(e.target.value);
              noteDirty.current = true;
              clearTimeout(noteTimer.current);
              noteTimer.current = window.setTimeout(flushNote, 700);
            }}
            onBlur={flushNote}
            onKeyDown={(e) => e.key === 'Escape' && e.stopPropagation()}
          />
        </section>
      </div>

      <footer className="lib-insp-foot">
        <time className="mono lib-saved" dateTime={new Date(item.createdAt).toISOString()}>Saved {fmtDateTime(item.createdAt)}</time>
        <button type="button" className="btn btn-quiet lib-remove" onClick={onRemove}>
          <Icon name="trash" size={14} /> Remove
        </button>
      </footer>
    </aside>
  );
}
