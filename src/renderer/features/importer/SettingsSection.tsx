// Import from Chrome, as a Settings section. Looks for Chrome, Edge, Brave and Chromium profile
// folders when the page opens (a directory listing and profile names; no bookmark or history is
// read), and imports only when Import is pressed.

import { useCallback, useEffect, useId, useState } from 'react';
import { IMPORT_LIMITS, type ImportDetection, type ImportResult, type SourceProfile } from '../../../shared/features/importer';
import type { WindowSnapshot } from '../../../shared/types';
import { SEARCH_ENGINES } from '../../../shared/url';
import { query, send } from '../../lib/bridge';
import { Icon } from '../../icons/Icon';

const n = (x: number) => x.toLocaleString();
const plural = (x: number, one: string, many: string) => `${n(x)} ${x === 1 ? one : many}`;

/** The result as one line of real counts, then what was left out and why. */
export function describeResult(r: ImportResult): { line: string; details: string[] } {
  const parts: string[] = [];
  const details: string[] = [];
  if (r.favorites) {
    parts.push(plural(r.favorites.added, 'favorite', 'favorites'));
    if (r.favorites.duplicates) details.push(`${plural(r.favorites.duplicates, 'bookmark was', 'bookmarks were')} already there or repeated, and skipped.`);
    if (r.favorites.capped) details.push(`Bookmarks stop at ${n(IMPORT_LIMITS.bookmarksMax)}; the rest were not imported.`);
  }
  if (r.history) {
    parts.push(plural(r.history.added, 'history entry', 'history entries'));
    if (r.history.merged) details.push(`${plural(r.history.merged, 'page already in FORMA was', 'pages already in FORMA were')} updated, not duplicated.`);
    if (r.history.capped) details.push(`History stops at the newest ${n(IMPORT_LIMITS.historyMax)} pages from the last ${IMPORT_LIMITS.historyDays} days, or at FORMA’s own limit.`);
  }
  const se = r.searchEngine;
  if (se) {
    if (se.status === 'set') parts.push(`search engine ${SEARCH_ENGINES[se.engine].name}`);
    else if (se.status === 'same') details.push(`Search engine is already ${SEARCH_ENGINES[se.engine].name}.`);
    else if (se.status === 'unmapped') details.push(`Search engine not changed: FORMA does not offer ${se.name}.`);
    else details.push('Search engine not changed: the profile does not record a custom one.');
  }
  details.push(...r.notes);
  const added = (r.favorites?.added ?? 0) + (r.history?.added ?? 0);
  const changed = added > 0 || r.searchEngine?.status === 'set';
  const line = changed ? parts.join(', ') : 'Nothing new: everything was already in FORMA.';
  return { line, details };
}

const NOT_IMPORTED: [string, string][] = [
  ['Passwords', 'FORMA stores no passwords, by design.'],
  ['Cookies and sign-ins', 'Chrome encrypts them in a way FORMA will not try to open, so you sign in to each site again.'],
  ['Extensions', 'FORMA does not run Chrome extensions.'],
  ['Open tabs', 'Only bookmarks and history are read.'],
];

export function ImportSettingsSection({ s }: { s: WindowSnapshot }) {
  const uid = useId();
  const [found, setFound] = useState<SourceProfile[] | null>(null);
  const [profileId, setProfileId] = useState('');
  const [bookmarks, setBookmarks] = useState(true);
  const [history, setHistory] = useState(true);
  const [engine, setEngine] = useState(true);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<ImportResult | null>(null);

  const detect = useCallback(() => {
    void query<ImportDetection>({ type: 'importer.detect' }).then((d) => {
      const list = d?.profiles ?? [];
      setFound(list);
      setProfileId((cur) => (list.some((p) => p.id === cur) ? cur : (list[0]?.id ?? '')));
    });
  }, []);
  useEffect(detect, [detect]);

  const profile = found?.find((p) => p.id === profileId) ?? null;
  const space = s.spaces.find((x) => x.id === s.activeSpaceId)?.name ?? 'this space';
  const useB = !!profile?.hasBookmarks && bookmarks;
  const useH = !!profile?.hasHistory && history;
  const useE = !!profile?.hasPreferences && engine;
  const can = !!profile && !busy && !s.privateMode && (useB || useH || useE);

  const run = async () => {
    if (!profile || !can) return;
    setBusy(true);
    setResult(null);
    try {
      const r = (await send({ type: 'importer.run', profile: profile.id, bookmarks: useB, history: useH, searchEngine: useE })) as ImportResult | null;
      setResult(r ?? { error: 'The import did not run.', favorites: null, history: null, searchEngine: null, notes: [] });
    } catch {
      setResult({ error: 'The import did not run.', favorites: null, history: null, searchEngine: null, notes: [] });
    } finally {
      setBusy(false);
    }
  };

  const described = result && !result.error ? describeResult(result) : null;

  return (
    <div className="imp">
      <p className="imp-desc">
        Bring your bookmarks, history and search engine from Chrome, Edge, Brave or Chromium. Nothing is read until you press
        Import, nothing leaves this computer, and your browser’s own data is not changed.
      </p>

      {s.privateMode ? (
        <p className="imp-state">Private windows keep nothing, so importing is not available here. Open a normal window.</p>
      ) : found === null ? (
        <p className="imp-state" role="status">Looking for browsers…</p>
      ) : found.length === 0 ? (
        <div className="imp-state" role="status">
          <strong>Chrome not found.</strong> No Chrome, Edge, Brave or Chromium profile with bookmarks or history was found on this
          computer.
          <div className="imp-actions">
            <button type="button" className="btn btn-secondary" onClick={detect}>Look again</button>
          </div>
        </div>
      ) : (
        <>
          <div className="imp-field">
            <span id={`${uid}-p`} className="imp-label">Profile</span>
            {found.length === 1 ? (
              <span className="imp-one" aria-labelledby={`${uid}-p`}>{found[0]!.browserName} / {found[0]!.name}</span>
            ) : (
              <span className="select">
                <select aria-labelledby={`${uid}-p`} value={profileId} onChange={(e) => { setProfileId(e.target.value); setResult(null); }}>
                  {found.map((p) => (
                    <option key={p.id} value={p.id}>{p.browserName} / {p.name}</option>
                  ))}
                </select>
                <Icon name="chevronDown" size={14} className="select-icon" />
              </span>
            )}
          </div>

          <fieldset className="imp-checks">
            <legend className="visually-hidden">What to import</legend>
            {profile?.hasBookmarks && (
              <label className="imp-check">
                <input type="checkbox" checked={bookmarks} onChange={(e) => setBookmarks(e.target.checked)} />
                <span>
                  <span className="imp-check-title">Bookmarks</span>
                  <span className="imp-check-desc">
                    Become favorites of {space}. Folders are flattened into the title (“Design / Inspiration / Site”), repeated
                    addresses are skipped, and only http and https links are kept. Up to {n(IMPORT_LIMITS.bookmarksMax)}.
                  </span>
                </span>
              </label>
            )}
            {profile?.hasHistory && (
              <label className="imp-check">
                <input type="checkbox" checked={history} onChange={(e) => setHistory(e.target.checked)} />
                <span>
                  <span className="imp-check-title">History</span>
                  <span className="imp-check-desc">
                    The last {IMPORT_LIMITS.historyDays} days, newest {n(IMPORT_LIMITS.historyMax)} pages at most. A page FORMA
                    already knows is not duplicated. Chrome’s file is copied to a temporary folder to read it, and the copy is
                    deleted right after.
                  </span>
                </span>
              </label>
            )}
            {profile?.hasPreferences && (
              <label className="imp-check">
                <input type="checkbox" checked={engine} onChange={(e) => setEngine(e.target.checked)} />
                <span>
                  <span className="imp-check-title">Search engine</span>
                  <span className="imp-check-desc">
                    Taken only if it is one FORMA offers ({Object.values(SEARCH_ENGINES).map((x) => x.name).join(', ')}).
                  </span>
                </span>
              </label>
            )}
          </fieldset>

          <div className="imp-actions">
            <button type="button" className="btn btn-primary" disabled={!can} onClick={() => void run()}>
              {busy ? 'Importing…' : 'Import'}
            </button>
          </div>

          <div className="imp-result" role="status" aria-live="polite">
            {result?.error && <p className="imp-error">{result.error}</p>}
            {described && (
              <>
                <p className="imp-ok">{described.line}</p>
                {described.details.map((d) => (
                  <p key={d} className="imp-note">{d}</p>
                ))}
              </>
            )}
          </div>
        </>
      )}

      <div className="imp-not">
        <h3 className="sgroup">Not imported</h3>
        <ul>
          {NOT_IMPORTED.map(([what, why]) => (
            <li key={what}><strong>{what}.</strong> {why}</li>
          ))}
        </ul>
      </div>
    </div>
  );
}
