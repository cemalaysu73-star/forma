// Prompts that must be answered in trusted chrome: a site asking for a username and password
// (HTTP authentication) and a site asking to capture a screen or window. Mount once, next to
// PermissionPrompt. While mounted it tells main it can show them; unmounted, main refuses such
// requests instead of waiting on a prompt nobody can see.
//
// Credentials are typed here, sent once on an explicit "Sign in", and never stored by FORMA.

import { useEffect, useRef, useState } from 'react';
import type { CaptureSource, GuardPrompt, GuardSnapshot } from '../../../shared/features/guard';
import { query, send } from '../../lib/bridge';

type Login = Extract<GuardPrompt, { kind: 'login' }>;
type Capture = Extract<GuardPrompt, { kind: 'capture' }>;

export function GuardPrompts({ guard }: { guard: GuardSnapshot }) {
  useEffect(() => {
    void send({ type: 'guard.uiReady', ready: true });
    const off = () => void send({ type: 'guard.uiReady', ready: false });
    window.addEventListener('pagehide', off);
    return () => {
      window.removeEventListener('pagehide', off);
      off();
    };
  }, []);

  const first = guard.prompts[0];
  if (!first) return null;
  // One at a time: answering reveals the next.
  return first.kind === 'login' ? <LoginPrompt key={first.id} p={first} /> : <CapturePrompt key={first.id} p={first} />;
}

function LoginPrompt({ p }: { p: Login }) {
  const [user, setUser] = useState('');
  const [pass, setPass] = useState('');
  const who = p.proxy ? `The proxy ${p.host}` : p.host;
  const submit = () => {
    void send({ type: 'guard.authRespond', id: p.id, username: user, password: pass });
    setPass('');
  };
  const cancel = () => void send({ type: 'guard.authRespond', id: p.id, cancel: true });

  return (
    <section
      className="prompt gprompt"
      role="alertdialog"
      aria-labelledby={`g-${p.id}`}
      onKeyDown={(e) => {
        if (e.key === 'Escape') {
          e.stopPropagation();
          cancel();
        }
      }}
    >
      <form
        onSubmit={(e) => {
          e.preventDefault();
          submit();
        }}
      >
        <p id={`g-${p.id}`} className="prompt-text">
          <strong>{who}</strong> asks for a username and password{p.realm ? <> for “{p.realm}”</> : null}.
        </p>
        {!p.secure && (
          <p className="gprompt-warn" role="note">
            {p.proxy
              ? 'This request is not known to be encrypted.'
              : 'This connection is not encrypted: anyone on the network could read what you type here.'}
          </p>
        )}
        <label className="gprompt-field">
          <span>Username</span>
          <input
            type="text"
            value={user}
            autoFocus
            autoComplete="off"
            spellCheck={false}
            onChange={(e) => setUser(e.target.value)}
          />
        </label>
        <label className="gprompt-field">
          <span>Password</span>
          <input type="password" value={pass} autoComplete="off" onChange={(e) => setPass(e.target.value)} />
        </label>
        <p className="gprompt-hint">Sent only to this site, only now. FORMA does not save it.</p>
        <div className="prompt-actions">
          <button type="button" className="btn btn-secondary" onClick={cancel}>
            Cancel
          </button>
          <button type="submit" className="btn btn-primary">
            Sign in
          </button>
        </div>
      </form>
    </section>
  );
}

function CapturePrompt({ p }: { p: Capture }) {
  const [sources, setSources] = useState<CaptureSource[] | null>(null);
  const [picked, setPicked] = useState<string | null>(null);
  const [audio, setAudio] = useState(false);
  const refs = useRef<(HTMLButtonElement | null)[]>([]);

  useEffect(() => {
    let live = true;
    void query<CaptureSource[]>({ type: 'guard.sources', id: p.id }).then((r) => {
      if (!live) return;
      setSources(r ?? []);
      setPicked(r?.[0]?.id ?? null);
    });
    return () => {
      live = false;
    };
  }, [p.id]);

  const cancel = () => void send({ type: 'guard.capturePick', id: p.id, cancel: true });
  const share = () => picked && void send({ type: 'guard.capturePick', id: p.id, sourceId: picked, audio });
  const move = (i: number, d: number) => {
    if (!sources?.length) return;
    const n = (i + d + sources.length) % sources.length;
    setPicked(sources[n]!.id);
    refs.current[n]?.focus();
  };

  return (
    <section
      className="prompt gprompt"
      role="alertdialog"
      aria-labelledby={`g-${p.id}`}
      onKeyDown={(e) => {
        if (e.key === 'Escape') {
          e.stopPropagation();
          cancel();
        }
      }}
    >
      <p id={`g-${p.id}`} className="prompt-text">
        <strong>{p.origin.replace(/^https?:\/\//, '')}</strong> wants to see your screen or a window. Choose what to share.
      </p>
      <div className="gsrc-list" role="radiogroup" aria-label="What to share">
        {(sources ?? []).map((s, i) => (
          <button
            key={s.id}
            ref={(el) => {
              refs.current[i] = el;
            }}
            type="button"
            role="radio"
            aria-checked={picked === s.id}
            tabIndex={picked === s.id || (!picked && i === 0) ? 0 : -1}
            className="gsrc"
            onClick={() => setPicked(s.id)}
            onKeyDown={(e) => {
              if (e.key === 'ArrowRight' || e.key === 'ArrowDown') {
                e.preventDefault();
                move(i, 1);
              } else if (e.key === 'ArrowLeft' || e.key === 'ArrowUp') {
                e.preventDefault();
                move(i, -1);
              }
            }}
          >
            {s.thumbnail ? <img src={s.thumbnail} alt="" className="gsrc-thumb" /> : <span className="gsrc-thumb" />}
            <span className="gsrc-name" title={s.name}>
              {s.kind === 'screen' ? s.name : s.name || 'Untitled window'}
            </span>
          </button>
        ))}
        {sources && sources.length === 0 && <p className="gprompt-hint">Nothing is available to share.</p>}
      </div>
      {p.audio && (
        <label className="prompt-remember">
          <input type="checkbox" checked={audio} onChange={(e) => setAudio(e.target.checked)} />
          Also share this computer’s sound
        </label>
      )}
      <p className="gprompt-hint">The site sees this until you stop sharing or close the tab. It is asked every time.</p>
      <div className="prompt-actions">
        <button type="button" className="btn btn-secondary" onClick={cancel}>
          Cancel
        </button>
        <button type="button" className="btn btn-primary" disabled={!picked} onClick={share}>
          Share
        </button>
      </div>
    </section>
  );
}
