// Flow's part of Settings: environment labels, dev endpoints, saved sessions, space transfer.
// Mounted by the Settings page as one section (see notes/r2-flow.md). Everything here saves as
// you go through 'flow.*' commands; Flow's settings live in Flow's own file, not in core settings.

import { useEffect, useId, useMemo, useRef, useState } from 'react';
import type { WindowSnapshot } from '../../../shared/types';
import { ENV_KINDS, type DevEndpoint, type EnvKind, type EnvRule } from '../../../shared/features/flow';
import { DEFAULT_RULES, ENV_LABEL, ENV_SHORT, ENV_TINT, envFor, patternProblem } from '../../../shared/features/flow-env';
import { send } from '../../lib/bridge';
import { Icon } from '../../icons/Icon';
import { FIcon } from './icons';
import { count, fmtDateTime } from './format';

const uid = () => crypto.randomUUID();

export function FlowSettingsSection({ s }: { s: WindowSnapshot }) {
  return (
    <div className="flow-set">
      <Environments s={s} />
      <Endpoints s={s} />
      <Sessions s={s} />
      <SpaceTransfer s={s} />
      <LibrarySummary s={s} />
    </div>
  );
}

function Block({ id, title, desc, children }: { id: string; title: string; desc?: string; children: React.ReactNode }) {
  return (
    <section className="flow-block" aria-labelledby={`flow-h-${id}`}>
      <h3 id={`flow-h-${id}`} className="sgroup">{title}</h3>
      {desc && <p className="flow-desc">{desc}</p>}
      {children}
    </section>
  );
}

// ── environments ──────────────────────────────────────────────────────────────

function EnvBadgePreview({ env }: { env: EnvKind }) {
  const tint = ENV_TINT[env];
  return (
    <span className="env-badge" data-env={env} style={tint >= 0 ? { ['--env' as string]: `var(--tint-${tint})` } : undefined}>
      {ENV_SHORT[env]}
    </span>
  );
}

function Environments({ s }: { s: WindowSnapshot }) {
  const [draft, setDraft] = useState<EnvRule[]>(s.flow.envRules);
  const committed = useRef(JSON.stringify(s.flow.envRules));
  const [test, setTest] = useState('');
  const focusId = useRef<string | null>(null);

  useEffect(() => {
    const j = JSON.stringify(s.flow.envRules);
    if (j !== committed.current) {
      committed.current = j;
      setDraft(s.flow.envRules);
    }
  }, [s.flow.envRules]);

  const commit = (rules: EnvRule[]) => {
    const valid = rules.filter((r) => patternProblem(r.pattern) === null);
    const j = JSON.stringify(valid.map((r) => ({ id: r.id, pattern: r.pattern.trim().toLowerCase(), env: r.env })));
    void send({ type: 'flow.env.set', rules: valid.map((r) => ({ id: r.id, pattern: r.pattern.trim(), env: r.env })) });
    committed.current = j;
  };
  const change = (id: string, patch: Partial<EnvRule>, save: boolean) => {
    const next = draft.map((r) => (r.id === id ? { ...r, ...patch } : r));
    setDraft(next);
    if (save) commit(next);
  };
  const remove = (id: string) => {
    const next = draft.filter((r) => r.id !== id);
    setDraft(next);
    commit(next);
  };
  const add = () => {
    const id = uid();
    focusId.current = id;
    setDraft([...draft, { id, pattern: '', env: 'staging' }]);
  };

  const tested = useMemo(() => {
    const t = test.trim();
    if (!t) return null;
    const url = /^[a-z][a-z0-9+.-]*:\/\//i.test(t) ? t : `https://${t}`;
    return envFor(url, draft.filter((r) => patternProblem(r.pattern) === null)) ?? 'none';
  }, [test, draft]);

  return (
    <Block
      id="env"
      title="Environment labels"
      desc="A small label next to the address tells you which copy of a site you are on, so you never edit production by accident. Your rules are checked first, in order; the first match wins."
    >
      <ul className="flow-rules">
        {draft.map((r) => (
          <RuleRow
            key={r.id}
            rule={r}
            autoFocus={focusId.current === r.id}
            onPattern={(pattern, save) => change(r.id, { pattern }, save)}
            onEnv={(env) => change(r.id, { env }, true)}
            onRemove={() => remove(r.id)}
          />
        ))}
      </ul>
      {draft.length === 0 && <p className="flow-empty">No rules of your own yet. Add one for each staging or production address you work on.</p>}
      <div className="flow-row-actions">
        <button type="button" className="btn btn-secondary" disabled={draft.length >= 48} onClick={add}>
          <Icon name="plus" size={14} /> Add rule
        </button>
      </div>
      <p className="flow-desc flow-built">
        Built in: {DEFAULT_RULES.map((r) => r.pattern).join(', ')} are <EnvBadgePreview env="local" />. Patterns look like{' '}
        <code>staging.example.com</code>, <code>*.example.dev</code>, <code>localhost:8080</code> or <code>example.com/admin</code>.
        No address is ever contacted to decide this.
      </p>
      <label className="flow-test">
        <span className="flow-label">Test an address</span>
        <input className="flow-input mono" value={test} placeholder="https://staging.example.com/" spellCheck={false} onChange={(e) => setTest(e.target.value)} />
        <span className="flow-test-result" role="status">
          {tested === null ? '' : tested === 'none' ? 'No label' : (
            <>
              <EnvBadgePreview env={tested.env} /> {ENV_LABEL[tested.env]}
              <span className="flow-test-why mono">{tested.builtin ? 'built in' : tested.rule.pattern}</span>
            </>
          )}
        </span>
      </label>
    </Block>
  );
}

function RuleRow({
  rule, autoFocus, onPattern, onEnv, onRemove,
}: { rule: EnvRule; autoFocus: boolean; onPattern: (p: string, save: boolean) => void; onEnv: (e: EnvKind) => void; onRemove: () => void }) {
  const [touched, setTouched] = useState(false);
  const problem = patternProblem(rule.pattern);
  const err = useId();
  return (
    <li className="flow-rule">
      <div className="flow-rule-field">
        <input
          className="flow-input mono"
          value={rule.pattern}
          autoFocus={autoFocus}
          placeholder="staging.example.com"
          spellCheck={false}
          maxLength={120}
          aria-label="Address pattern"
          aria-invalid={touched && !!problem}
          aria-describedby={touched && problem ? err : undefined}
          onChange={(e) => onPattern(e.target.value, false)}
          onBlur={() => {
            setTouched(true);
            if (!patternProblem(rule.pattern)) onPattern(rule.pattern.trim().toLowerCase(), true);
          }}
          onKeyDown={(e) => e.key === 'Enter' && (e.target as HTMLInputElement).blur()}
        />
        {touched && problem && <span id={err} className="flow-error">{problem}</span>}
      </div>
      <span className="select flow-env-select">
        <select aria-label="Environment" value={rule.env} onChange={(e) => onEnv(e.target.value as EnvKind)}>
          {ENV_KINDS.map((k) => <option key={k} value={k}>{ENV_LABEL[k]}</option>)}
        </select>
        <Icon name="chevronDown" size={14} className="select-icon" />
      </span>
      <button type="button" className="icon-btn" aria-label={`Remove rule ${rule.pattern || 'without a pattern'}`} title="Remove rule" onClick={onRemove}>
        <Icon name="trash" size={14} />
      </button>
    </li>
  );
}

// ── endpoints ─────────────────────────────────────────────────────────────────

const endpointProblem = (e: DevEndpoint): string | null => {
  if (!e.name.trim()) return 'Give it a name';
  try {
    const u = new URL(e.url.trim());
    return u.protocol === 'http:' || u.protocol === 'https:' ? null : 'Use an http or https address';
  } catch {
    return 'Enter a full address, such as http://localhost:3000';
  }
};

function Endpoints({ s }: { s: WindowSnapshot }) {
  const [draft, setDraft] = useState<DevEndpoint[]>(s.flow.endpoints);
  const committed = useRef(JSON.stringify(s.flow.endpoints));
  const focusId = useRef<string | null>(null);

  useEffect(() => {
    const j = JSON.stringify(s.flow.endpoints);
    if (j !== committed.current) {
      committed.current = j;
      setDraft(s.flow.endpoints);
    }
  }, [s.flow.endpoints]);

  const commit = (list: DevEndpoint[]) => {
    const valid = list.filter((e) => !endpointProblem(e)).map((e) => ({ id: e.id, name: e.name.trim(), url: e.url.trim() }));
    void send({ type: 'flow.endpoints.set', endpoints: valid });
    committed.current = JSON.stringify(valid.map((e) => ({ ...e, url: safeHref(e.url) })));
  };
  const change = (id: string, patch: Partial<DevEndpoint>) => setDraft((d) => d.map((e) => (e.id === id ? { ...e, ...patch } : e)));

  return (
    <Block
      id="endpoints"
      title="Dev endpoints"
      desc="Servers you open often. They appear in the command center, together with localhost addresses from your history. FORMA never scans your network or ports."
    >
      <ul className="flow-rules">
        {draft.map((e) => (
          <EndpointRow
            key={e.id}
            e={e}
            autoFocus={focusId.current === e.id}
            onChange={(p) => change(e.id, p)}
            onCommit={() => commit(draft)}
            onRemove={() => {
              const next = draft.filter((x) => x.id !== e.id);
              setDraft(next);
              commit(next);
            }}
          />
        ))}
      </ul>
      {draft.length === 0 && <p className="flow-empty">Add the address of a dev server, a preview deploy or an API and open it from Ctrl+K.</p>}
      <div className="flow-row-actions">
        <button
          type="button"
          className="btn btn-secondary"
          disabled={draft.length >= 24}
          onClick={() => {
            const id = uid();
            focusId.current = id;
            setDraft([...draft, { id, name: '', url: 'http://localhost:3000' }]);
          }}
        >
          <Icon name="plus" size={14} /> Add endpoint
        </button>
      </div>
    </Block>
  );
}

const safeHref = (u: string) => {
  try {
    return new URL(u.trim()).href;
  } catch {
    return u;
  }
};

function EndpointRow({
  e, autoFocus, onChange, onCommit, onRemove,
}: { e: DevEndpoint; autoFocus: boolean; onChange: (p: Partial<DevEndpoint>) => void; onCommit: () => void; onRemove: () => void }) {
  const [touched, setTouched] = useState(false);
  const problem = endpointProblem(e);
  const err = useId();
  const blur = () => {
    setTouched(true);
    onCommit();
  };
  return (
    <li className="flow-rule flow-rule--endpoint">
      <div className="flow-rule-field">
        <input
          className="flow-input" value={e.name} autoFocus={autoFocus} placeholder="Name" aria-label="Endpoint name" maxLength={40} spellCheck={false}
          onChange={(ev) => onChange({ name: ev.target.value })} onBlur={blur} onKeyDown={(ev) => ev.key === 'Enter' && (ev.target as HTMLInputElement).blur()}
        />
      </div>
      <div className="flow-rule-field">
        <input
          className="flow-input mono" value={e.url} placeholder="http://localhost:3000" aria-label="Endpoint address" maxLength={512} spellCheck={false}
          aria-invalid={touched && !!problem} aria-describedby={touched && problem ? err : undefined}
          onChange={(ev) => onChange({ url: ev.target.value })} onBlur={blur} onKeyDown={(ev) => ev.key === 'Enter' && (ev.target as HTMLInputElement).blur()}
        />
        {touched && problem && <span id={err} className="flow-error">{problem}</span>}
      </div>
      <button type="button" className="icon-btn" aria-label={`Remove ${e.name || 'endpoint'}`} title="Remove endpoint" onClick={onRemove}>
        <Icon name="trash" size={14} />
      </button>
    </li>
  );
}

// ── sessions ──────────────────────────────────────────────────────────────────

/** A quiet button that asks once more before doing something that cannot be undone. */
function TwoStep({ label, confirm, onConfirm }: { label: string; confirm: string; onConfirm: () => void }) {
  const [asking, setAsking] = useState(false);
  const t = useRef(0);
  useEffect(() => () => clearTimeout(t.current), []);
  return (
    <button
      type="button"
      className={`btn ${asking ? 'btn-danger' : 'btn-quiet'}`}
      onBlur={() => setAsking(false)}
      onClick={() => {
        clearTimeout(t.current);
        if (!asking) {
          setAsking(true);
          t.current = window.setTimeout(() => setAsking(false), 4000);
        } else {
          setAsking(false);
          onConfirm();
        }
      }}
    >
      {asking ? confirm : label}
    </button>
  );
}

function Sessions({ s }: { s: WindowSnapshot }) {
  const list = s.flow.sessions;
  const webTabs = s.tabs.filter((t) => t.spaceId === s.activeSpaceId && t.kind === 'web').length;
  const space = s.spaces.find((x) => x.id === s.activeSpaceId)?.name ?? '';
  const [renaming, setRenaming] = useState<string | null>(null);

  return (
    <Block
      id="sessions"
      title="Saved sessions"
      desc="Keep the tabs of a space under a name and bring them back later, into this space or a new one. Restored tabs stay asleep until you open them."
    >
      {s.privateMode ? (
        <p className="flow-empty">Private windows keep nothing, so sessions are not available here.</p>
      ) : (
        <>
          <div className="flow-row-actions flow-row-actions--top">
            <button type="button" className="btn btn-secondary" disabled={webTabs === 0} onClick={() => void send({ type: 'flow.session.save' })}>
              <FIcon name="session" size={14} /> Save {count(webTabs, 'tab')} from {space || 'this space'}
            </button>
          </div>
          {list.length === 0 ? (
            <p className="flow-empty">No sessions yet. Save one before you close a project’s tabs.</p>
          ) : (
            <ul className="flow-sessions">
              {list.map((x) => (
                <li key={x.id} className="flow-session">
                  <div className="flow-session-text">
                    {renaming === x.id ? (
                      <input
                        className="flow-input"
                        defaultValue={x.name}
                        autoFocus
                        maxLength={60}
                        aria-label={`Rename ${x.name}`}
                        onFocus={(e) => e.currentTarget.select()}
                        onBlur={(e) => {
                          const name = e.currentTarget.value.trim();
                          setRenaming(null);
                          if (name && name !== x.name) void send({ type: 'flow.session.rename', id: x.id, name });
                        }}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter') (e.target as HTMLInputElement).blur();
                          if (e.key === 'Escape') {
                            e.stopPropagation();
                            setRenaming(null);
                          }
                        }}
                      />
                    ) : (
                      <span className="flow-session-name">{x.name}</span>
                    )}
                    <span className="flow-session-meta">
                      <span className="mono">{count(x.tabs, 'tab')}</span>
                      {x.hosts.length > 0 && <span> · {x.hosts.join(', ')}</span>}
                      <span> · </span>
                      <time className="mono" dateTime={new Date(x.createdAt).toISOString()}>{fmtDateTime(x.createdAt)}</time>
                    </span>
                  </div>
                  <div className="flow-session-actions">
                    <button type="button" className="btn btn-secondary" onClick={() => void send({ type: 'flow.session.restore', id: x.id, into: 'current' })}>Restore here</button>
                    <button type="button" className="btn btn-quiet" onClick={() => void send({ type: 'flow.session.restore', id: x.id, into: 'new' })}>In a new space</button>
                    <button type="button" className="icon-btn" aria-label={`Rename ${x.name}`} title="Rename" onClick={() => setRenaming(x.id)}>
                      <FIcon name="edit" size={14} />
                    </button>
                    <TwoStep label="Delete" confirm="Delete?" onConfirm={() => void send({ type: 'flow.session.delete', id: x.id })} />
                  </div>
                </li>
              ))}
            </ul>
          )}
        </>
      )}
    </Block>
  );
}

// ── spaces and library ────────────────────────────────────────────────────────

function SpaceTransfer({ s }: { s: WindowSnapshot }) {
  const space = s.spaces.find((x) => x.id === s.activeSpaceId)?.name ?? 'this space';
  return (
    <Block
      id="spaces"
      title="Space files"
      desc="A space as a JSON file: its name, colour, favorites, pinned tabs and note. Cookies, sign-ins and history are never included, so a file is safe to share with a collaborator."
    >
      {s.privateMode ? (
        <p className="flow-empty">Private windows keep nothing, so space files are not available here.</p>
      ) : (
        <div className="flow-row-actions flow-row-actions--top">
          <button type="button" className="btn btn-secondary" onClick={() => void send({ type: 'flow.space.export' })}>
            <Icon name="download" size={14} /> Export “{space}”
          </button>
          <button type="button" className="btn btn-secondary" onClick={() => void send({ type: 'flow.space.import' })}>
            <FIcon name="import" size={14} /> Import a space…
          </button>
        </div>
      )}
    </Block>
  );
}

function LibrarySummary({ s }: { s: WindowSnapshot }) {
  const l = s.flow.library;
  return (
    <Block
      id="library"
      title="Library"
      desc="Pages, quotes and images you saved, kept in a file on this computer. FORMA reads a page only when you save it, and sends nothing anywhere."
    >
      <div className="flow-row-actions flow-row-actions--top">
        <span className="flow-stat">
          <span className="mono">{l.count}</span> {l.count === 1 ? 'item' : 'items'}, <span className="mono">{l.collections}</span> {l.collections === 1 ? 'collection' : 'collections'}
        </span>
        <button type="button" className="btn btn-secondary" onClick={() => void send({ type: 'tab.new', page: 'library' })}>Open Library</button>
        <button type="button" className="btn btn-quiet" disabled={l.count === 0} onClick={() => void send({ type: 'flow.library.export', collectionId: null })}>Export all</button>
      </div>
    </Block>
  );
}
