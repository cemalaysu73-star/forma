import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent,
  type ReactNode,
} from 'react';
import type { PermissionKind, SearchEngineId, Settings, SitePermission, ThemePref, WindowSnapshot } from '../../shared/types';
import { SHORTCUTS } from '../../shared/shortcuts';
import { SEARCH_ENGINES } from '../../shared/url';
import {
  DOH_PROVIDERS, type DohMode, type DohProviderId, type ExceptionKind, type FingerprintLevel, type GuardPrefs,
} from '../../shared/features/guard';
import { query, send, useUiEvent } from '../lib/bridge';
import { Icon } from '../icons/Icon';
import { Keys } from '../chrome/StartPage';
import { FlowSettingsSection } from '../features/flow/SettingsSection';
import { ImportSettingsSection } from '../features/importer/SettingsSection';
import { Hi, PageHead } from '../lib/PageHead';
import { SpringStyle, SPRINGS, reduced } from '../lib/motion';
import { CapsulePicker } from '../chrome/CapsulePreview';

/** The search needle, so every row can mark what matched. */
const Needle = createContext('');
function NeedleText({ text }: { text: string }) {
  return <Hi text={text} q={useContext(Needle)} />;
}

// ── Controls ─────────────────────────────────────────────────────────────────

interface Opt<T> {
  value: T;
  label: string;
}

/** A radiogroup of equal-width options with one thumb that slides to the selection. */
export function Segmented<T extends string | number>({
  value,
  options,
  onChange,
  labelledBy,
}: {
  value: T;
  options: Opt<T>[];
  onChange: (v: T) => void;
  labelledBy?: string;
}) {
  const refs = useRef<(HTMLButtonElement | null)[]>([]);
  const found = options.findIndex((o) => o.value === value);
  const idx = found < 0 ? 0 : found;

  const move = (to: number) => {
    const n = (to + options.length) % options.length;
    const o = options[n];
    if (!o) return;
    onChange(o.value);
    refs.current[n]?.focus();
  };
  const onKey = (e: KeyboardEvent, i: number) => {
    switch (e.key) {
      case 'ArrowRight':
      case 'ArrowDown':
        move(i + 1);
        break;
      case 'ArrowLeft':
      case 'ArrowUp':
        move(i - 1);
        break;
      case 'Home':
        move(0);
        break;
      case 'End':
        move(options.length - 1);
        break;
      default:
        return;
    }
    e.preventDefault();
  };

  return (
    <div
      role="radiogroup"
      aria-labelledby={labelledBy}
      className="seg"
      style={{ ['--n' as string]: options.length, ['--i' as string]: idx } as CSSProperties}
    >
      <span className="seg-thumb" aria-hidden />
      {options.map((o, i) => (
        <button
          key={String(o.value)}
          ref={(el) => {
            refs.current[i] = el;
          }}
          type="button"
          role="radio"
          aria-checked={i === idx}
          tabIndex={i === idx ? 0 : -1}
          className="seg-opt"
          onClick={() => onChange(o.value)}
          onKeyDown={(e) => onKey(e, i)}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}

export function Switch({
  checked,
  onChange,
  labelledBy,
  disabled,
}: {
  checked: boolean;
  onChange: (v: boolean) => void;
  labelledBy: string;
  disabled?: boolean;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-labelledby={labelledBy}
      className="switch"
      disabled={disabled}
      onClick={() => onChange(!checked)}
    >
      <span className="switch-thumb" aria-hidden />
    </button>
  );
}

function Select<T extends string>({
  value,
  options,
  onChange,
  labelledBy,
}: {
  value: T;
  options: Opt<T>[];
  onChange: (v: T) => void;
  labelledBy: string;
}) {
  return (
    <span className="select">
      <select aria-labelledby={labelledBy} value={value} onChange={(e) => onChange(e.target.value as T)}>
        {options.map((o) => (
          <option key={o.value} value={o.value}>
            {o.label}
          </option>
        ))}
      </select>
      <Icon name="chevronDown" size={14} className="select-icon" />
    </span>
  );
}

/**
 * Destructive action in two steps: the first press asks, the second (within 4 s)
 * does it and the button says "Cleared" for a moment. Labels are stacked so the
 * button never changes width.
 */
export function ConfirmButton({
  what,
  label = 'Clear',
  disabled,
  onConfirm,
}: {
  what: string;
  label?: string;
  disabled?: boolean;
  onConfirm: () => void;
}) {
  const [state, setState] = useState<'idle' | 'confirm' | 'done'>('idle');
  const timer = useRef(0);
  useEffect(() => () => clearTimeout(timer.current), []);

  const reset = () => {
    clearTimeout(timer.current);
    setState('idle');
  };
  const click = () => {
    clearTimeout(timer.current);
    if (state === 'idle') {
      setState('confirm');
      timer.current = window.setTimeout(() => setState('idle'), 4000);
    } else if (state === 'confirm') {
      onConfirm();
      setState('done');
      timer.current = window.setTimeout(() => setState('idle'), 1500);
    }
  };

  const cls = state === 'confirm' ? 'btn-danger' : state === 'done' ? 'btn-quiet' : 'btn-secondary';
  return (
    <>
      <button
        type="button"
        className={`btn ${cls} confirm-btn`}
        data-state={state}
        disabled={disabled && state === 'idle'}
        aria-label={state === 'confirm' ? `Confirm: ${what}` : state === 'done' ? 'Cleared' : what}
        onClick={click}
        onBlur={() => state === 'confirm' && reset()}
        onKeyDown={(e) => {
          if (e.key === 'Escape' && state === 'confirm') {
            e.stopPropagation();
            reset();
          }
        }}
      >
        <span data-for="idle" aria-hidden>{label}</span>
        <span data-for="confirm" aria-hidden>Confirm</span>
        <span data-for="done" aria-hidden>
          <Icon name="check" size={14} /> Cleared
        </span>
      </button>
      <span className="visually-hidden" role="status">
        {state === 'confirm' ? 'Press again to confirm' : state === 'done' ? 'Cleared' : ''}
      </span>
    </>
  );
}

function Row({
  label,
  desc,
  control,
  dense,
  stack,
}: {
  label: string;
  desc?: string;
  control: (labelId: string) => ReactNode;
  dense?: boolean;
  /** The control takes the row's full width under the text (the capsule picker). */
  stack?: boolean;
}) {
  const id = useId();
  const q = useContext(Needle);
  return (
    <div className="srow" data-dense={dense || undefined} data-stack={stack || undefined}>
      <div className="srow-text">
        <span id={id} className="srow-label">
          <Hi text={label} q={q} />
        </span>
        {desc && (
          <span className="srow-desc">
            <Hi text={desc} q={q} />
          </span>
        )}
      </div>
      <div className="srow-ctl">{control(id)}</div>
    </div>
  );
}

// ── Page ─────────────────────────────────────────────────────────────────────

interface Item {
  key: string;
  text: string;
  node: ReactNode;
  group?: string;
}
interface Sec {
  id: string;
  title: string;
  items: Item[];
  footer?: ReactNode;
  /** Shown only when the search field is empty. */
  note?: ReactNode;
}

export const PERMISSION_LABEL: Record<PermissionKind, string> = {
  media: 'Camera and microphone',
  geolocation: 'Location',
  notifications: 'Notifications',
  'clipboard-read': 'Clipboard',
  midiSysex: 'MIDI devices',
  'idle-detection': 'Idle detection',
  'window-management': 'Window management',
  'storage-access': 'Storage access',
  openExternal: 'Open other apps',
};

const EXCEPTION_LABEL: Record<ExceptionKind, string> = {
  trackers: 'Tracking protection off',
  cookies: 'Third-party cookies allowed',
  http: 'Plain http allowed',
  fingerprint: 'Fingerprinting protection off',
};

const DOH_MODE_LABEL: Record<DohMode, string> = { off: 'Off', automatic: 'Automatic', secure: 'Strict' };

const FINGERPRINT_NOTE: Record<FingerprintLevel, string> = {
  off: 'Off: sites read your real canvas, WebGL, audio, GPU, screen and hardware values, which together can identify this computer.',
  standard:
    'Standard: canvas, WebGL and audio readouts get tiny noise that differs per site and per session, and sites see common values for the GPU, screen, CPU cores and memory. Image editors that read pixels may see a few pixels change by one shade; turn it off for such a site from the address bar.',
  strict:
    'Strict: as Standard, and canvas and WebGL readouts become a noise image and the GPU name is hidden. Drawing and image sites may break.',
};

const when = (ms: number) =>
  ms ? new Intl.DateTimeFormat(undefined, { dateStyle: 'medium' }).format(new Date(ms)) : 'unknown date';

const PLATFORM_LABEL: Record<string, string> = { win32: 'Windows', darwin: 'macOS', linux: 'Linux' };
const GROUPS = ['Tabs', 'Navigation', 'Window', 'Tools'] as const;

export function SettingsPage({ s }: { s: WindowSnapshot }) {
  const st = s.settings;
  const set = (patch: Partial<Settings>) => void send({ type: 'settings.set', patch });
  const g = s.guard;
  const gp = g.prefs;
  const setG = (patch: Partial<Omit<GuardPrefs, 'siteExceptions'>>) => void send({ type: 'guard.set', patch });
  const [listsNote, setListsNote] = useState('');
  useUiEvent(
    useCallback((e) => {
      if (e.type === 'guard:lists') setListsNote(e.message);
    }, []),
  );

  const [q, setQ] = useState('');
  const [active, setActive] = useState('appearance');
  const [perms, setPerms] = useState<SitePermission[] | null>(null);
  const mainRef = useRef<HTMLDivElement>(null);
  const lock = useRef(0);

  useEffect(() => {
    let live = true;
    void query<SitePermission[]>({ type: 'permissions.list' }).then((r) => {
      if (live) setPerms(r ?? []);
    });
    return () => {
      live = false;
    };
  }, []);

  const revoke = (p: SitePermission) => {
    void send({ type: 'permission.revoke', origin: p.origin, permission: p.permission });
    setPerms((list) => (list ?? []).filter((x) => !(x.origin === p.origin && x.permission === p.permission)));
  };

  const row = (label: string, desc: string, control: (id: string) => ReactNode): Item => ({
    key: label,
    text: label,
    node: <Row key={label} label={label} desc={desc} control={control} />,
  });
  const clearRow = (label: string, desc: string, what: string, run: () => void): Item =>
    row(label, desc, () => <ConfirmButton what={what} onConfirm={run} />);

  const sections: Sec[] = [
    {
      id: 'appearance',
      title: 'Appearance',
      items: [
        {
          key: 'Capsule',
          text: 'Capsule style band graphite lit glass ada',
          node: (
            <Row
              key="Capsule"
              stack
              label="Capsule"
              desc="How the capsule at the top of the window is made. Each preview sits over a dark site and a light one."
              control={(id) => <CapsulePicker labelledBy={id} value={st.capsuleStyle ?? 'graphite'} onChange={(capsuleStyle) => set({ capsuleStyle })} />}
            />
          ),
        },
        row('Theme', 'Match the system, or choose one.', (id) => (
          <Segmented<ThemePref>
            labelledBy={id}
            value={st.theme}
            onChange={(theme) => set({ theme })}
            options={[
              { value: 'system', label: 'System' },
              { value: 'dark', label: 'Dark' },
              { value: 'light', label: 'Light' },
            ]}
          />
        )),
        row('Density', 'Row height in lists and on internal pages.', (id) => (
          <Segmented<'default' | 'compact'>
            labelledBy={id}
            value={st.density}
            onChange={(density) => set({ density })}
            options={[
              { value: 'default', label: 'Default' },
              { value: 'compact', label: 'Compact' },
            ]}
          />
        )),
        row('Motion', 'Reduced replaces sliding with fading.', (id) => (
          <Segmented<'system' | 'full' | 'reduced'>
            labelledBy={id}
            value={st.motion}
            onChange={(motion) => set({ motion })}
            options={[
              { value: 'system', label: 'System' },
              { value: 'full', label: 'Full' },
              { value: 'reduced', label: 'Reduced' },
            ]}
          />
        )),
        row('Motion set', 'Which set of surface animations plays: the first island’s, or the new one being tried.', (id) => (
          <Segmented<'r5' | 'r6'>
            labelledBy={id}
            value={st.motionSet ?? 'r6'}
            onChange={(motionSet) => set({ motionSet })}
            options={[
              { value: 'r5', label: 'First' },
              { value: 'r6', label: 'New' },
            ]}
          />
        )),
        row('Show clock on start page', 'The time and date above your focus line.', (id) => (
          <Switch labelledBy={id} checked={st.showClock} onChange={(showClock) => set({ showClock })} />
        )),
      ],
    },
    {
      id: 'search',
      title: 'Search',
      items: [
        row('Search engine', 'Used when what you type is not an address.', (id) => (
          <Select<SearchEngineId>
            labelledBy={id}
            value={st.searchEngine}
            onChange={(searchEngine) => set({ searchEngine })}
            options={(Object.keys(SEARCH_ENGINES) as SearchEngineId[]).map((k) => ({ value: k, label: SEARCH_ENGINES[k].name }))}
          />
        )),
        row('HTTPS-first', 'Tries the secure version of an address first, and asks before using plain http.', (id) => (
          <Switch labelledBy={id} checked={st.httpsFirst} onChange={(httpsFirst) => set({ httpsFirst })} />
        )),
      ],
    },
    {
      id: 'performance',
      title: 'Performance',
      items: [
        row(
          'Sleep background tabs',
          'Frees the memory of tabs you have not opened for a while. They keep their place and history and wake when opened. Tabs playing sound, in a split, or holding typed text stay awake.',
          (id) => (
            <Segmented<0 | 15 | 30 | 60 | 240>
              labelledBy={id}
              value={st.sleepAfter}
              onChange={(sleepAfter) => set({ sleepAfter })}
              options={[
                { value: 0, label: 'Never' },
                { value: 15, label: '15 min' },
                { value: 30, label: '30 min' },
                { value: 60, label: '1 h' },
                { value: 240, label: '4 h' },
              ]}
            />
          ),
        ),
      ],
    },
    {
      id: 'startup',
      title: 'Startup',
      items: [
        row('When FORMA opens', 'Pick up your tabs, or begin on the start page.', (id) => (
          <Segmented<'restore' | 'start'>
            labelledBy={id}
            value={st.startup}
            onChange={(startup) => set({ startup })}
            options={[
              { value: 'restore', label: 'Previous session' },
              { value: 'start', label: 'Start page' },
            ]}
          />
        )),
      ],
    },
    {
      id: 'import',
      title: 'Import from Chrome',
      items: [
        {
          key: 'import',
          text: 'Import from Chrome Edge Brave Chromium bookmarks favorites history search engine browser profile',
          node: <ImportSettingsSection key="import" s={s} />,
        },
      ],
    },
    {
      id: 'privacy',
      title: 'Privacy',
      items: [
        clearRow('Clear last hour of history', 'Removes pages you visited in the past 60 minutes.', 'Clear last hour of history', () =>
          void send({ type: 'history.clear', since: Date.now() - 3600e3 }),
        ),
        clearRow('Clear all history', 'Removes every page from your history.', 'Clear all history', () =>
          void send({ type: 'history.clear', since: 0 }),
        ),
        clearRow('Clear cookies', 'Signs you out of most sites.', 'Clear cookies', () =>
          void send({ type: 'data.clear', what: 'cookies' }),
        ),
        clearRow('Clear cache', 'Frees disk space. Pages may load slower once.', 'Clear cache', () =>
          void send({ type: 'data.clear', what: 'cache' }),
        ),
        clearRow(
          'Clear all site data',
          'Cookies, cache, local storage and anything else sites saved here.',
          'Clear all site data',
          () => void send({ type: 'data.clear', what: 'all-site-data' }),
        ),
        row(
          'Clear history when FORMA quits',
          'Runs on a normal quit. A crash or a forced shutdown skips it. Open tabs are restored separately; see Startup.',
          (id) => (
            <Switch
              labelledBy={id}
              checked={gp.clearOnExit.history}
              onChange={(history) => setG({ clearOnExit: { ...gp.clearOnExit, history } })}
            />
          ),
        ),
        row('Clear cookies and site data when FORMA quits', 'Signs you out of sites each time. Includes local storage and the cache.', (id) => (
          <Switch
            labelledBy={id}
            checked={gp.clearOnExit.siteData}
            onChange={(siteData) => setG({ clearOnExit: { ...gp.clearOnExit, siteData } })}
          />
        )),
        row('Clear the cache when FORMA quits', 'Keeps cookies and site data; removes only stored copies of pages and images.', (id) => (
          <Switch
            labelledBy={id}
            checked={gp.clearOnExit.cache}
            onChange={(cache) => setG({ clearOnExit: { ...gp.clearOnExit, cache } })}
          />
        )),
        row('Fingerprinting protection', FINGERPRINT_NOTE[gp.fingerprinting], (id) => (
          <Segmented<FingerprintLevel>
            labelledBy={id}
            value={gp.fingerprinting}
            onChange={(fingerprinting) => setG({ fingerprinting })}
            options={[
              { value: 'off', label: 'Off' },
              { value: 'standard', label: 'Standard' },
              { value: 'strict', label: 'Strict' },
            ]}
          />
        )),
        row(
          'Language sites see',
          gp.commonLanguage
            ? 'Common: every site gets en-US (header and navigator.languages), the most widespread setting. Sites may show English.'
            : 'System: sites get your system languages. Choose Common with Strict to look like more people.',
          (id) => (
            <Segmented<'system' | 'common'>
              labelledBy={id}
              value={gp.commonLanguage ? 'common' : 'system'}
              onChange={(v) => setG({ commonLanguage: v === 'common' })}
              options={[
                { value: 'system', label: 'System' },
                { value: 'common', label: 'Common (en-US)' },
              ]}
            />
          ),
        ),
        row(
          'Ask before opening programs and scripts',
          'Before a downloaded program, installer, script or shortcut opens, FORMA asks in a system dialog.',
          (id) => (
            <Switch
              labelledBy={id}
              checked={gp.confirmDangerousDownloads}
              onChange={(confirmDangerousDownloads) => setG({ confirmDangerousDownloads })}
            />
          ),
        ),
      ],
    },
    {
      id: 'protection',
      title: 'Tracking and cookies',
      items: [
        row(
          'Block trackers and ads',
          'Stops other sites from loading known trackers and ad networks into the page. A site’s own resources are never blocked. You can switch this off for one site from the address bar.',
          (id) => <Switch labelledBy={id} checked={gp.trackerBlocking} onChange={(trackerBlocking) => setG({ trackerBlocking })} />,
        ),
        row(
          'Tracker lists',
          g.lists.source === 'none'
            ? 'No lists are installed in this build.'
            : `${g.lists.source === 'updated' ? 'Updated' : 'Bundled'} lists, ${g.lists.rules.toLocaleString('en-US')} rules, ${when(g.lists.builtAt)}. Nothing is fetched automatically; Update contacts raw.githubusercontent.com once, now.`,
          () => (
            <>
              <button
                type="button"
                className="btn btn-secondary"
                disabled={g.lists.updating}
                onClick={() => {
                  setListsNote('');
                  void send({ type: 'guard.updateLists' });
                }}
              >
                {g.lists.updating ? 'Updating…' : 'Update lists'}
              </button>
              <span className="visually-hidden" role="status">
                {listsNote || g.lists.error}
              </span>
            </>
          ),
        ),
        row('Third-party cookies', 'Block drops cookies on requests to a site other than the one in the address bar. Sign-in redirects and the sites you visit directly are unaffected.', (id) => (
          <Segmented<'block' | 'allow'>
            labelledBy={id}
            value={gp.thirdPartyCookies}
            onChange={(thirdPartyCookies) => setG({ thirdPartyCookies })}
            options={[
              { value: 'block', label: 'Block' },
              { value: 'allow', label: 'Allow' },
            ]}
          />
        )),
        row(
          'Remove tracking from links',
          'Drops parameters such as utm_source and fbclid that only follow you between sites. The page is the same.',
          (id) => <Switch labelledBy={id} checked={gp.stripTracking} onChange={(stripTracking) => setG({ stripTracking })} />,
        ),
        row(
          'Send Global Privacy Control',
          'Adds the Sec-GPC: 1 header to requests, which asks sites not to sell or share your data. Sites may ignore it.',
          (id) => <Switch labelledBy={id} checked={gp.gpc} onChange={(gpc) => setG({ gpc })} />,
        ),
      ],
      footer: (g.lists.error || listsNote) && (
        <p className="s-note" role="status" data-tone={g.lists.error ? 'caution' : undefined}>
          {g.lists.error || listsNote}
        </p>
      ),
    },
    {
      id: 'connection',
      title: 'Connection',
      items: [
        row(
          'HTTPS-Only mode',
          'Upgrades every http:// page to https:// and shows an error instead of loading it unencrypted. Allow plain http for one site at a time. Local and private-network addresses are never upgraded.',
          (id) => <Switch labelledBy={id} checked={gp.httpsOnly} onChange={(httpsOnly) => setG({ httpsOnly })} />,
        ),
        row(
          'Secure DNS',
          gp.dohMode === 'off'
            ? 'Off: names are looked up the way your system does it. Turning it on sends the name of every site you visit to the provider you choose, encrypted, instead of to your network’s resolver.'
            : gp.dohMode === 'automatic'
              ? `Automatic: tries ${DOH_PROVIDERS[gp.dohProvider].name} first and falls back to your system’s resolver if it fails.`
              : `Strict: only ${DOH_PROVIDERS[gp.dohProvider].name}. If it cannot be reached, sites do not load.`,
          (id) => (
            <Segmented<DohMode>
              labelledBy={id}
              value={gp.dohMode}
              onChange={(dohMode) => setG({ dohMode })}
              options={(Object.keys(DOH_MODE_LABEL) as DohMode[]).map((m) => ({ value: m, label: DOH_MODE_LABEL[m] }))}
            />
          ),
        ),
        ...(gp.dohMode === 'off'
          ? []
          : [
              row('DNS provider', DOH_PROVIDERS[gp.dohProvider].note, (id) => (
                <Select<DohProviderId>
                  labelledBy={id}
                  value={gp.dohProvider}
                  onChange={(dohProvider) => setG({ dohProvider })}
                  options={(Object.keys(DOH_PROVIDERS) as DohProviderId[]).map((k) => ({ value: k, label: DOH_PROVIDERS[k].name }))}
                />
              )),
            ]),
      ],
    },
    {
      id: 'encryption',
      title: 'Encryption',
      items: [
        row(
          'Data at rest',
          g.vault.state === 'unavailable'
            ? 'Not available on this system: FORMA found no operating-system secret store to protect a key. Your history, open tabs, notes and saved permissions are stored unencrypted.'
            : `Encrypted with AES-256-GCM. The key is kept by ${g.vault.keyStore}. Covers history, open tabs, notes, favorites, saved permissions, site icons and Studio palettes. Cached pages are managed by Chromium and are not covered.`,
          () => (
            <span className="srow-value" data-tone={g.vault.state === 'unavailable' ? 'caution' : undefined}>
              {g.vault.state === 'unavailable' ? 'Off' : 'On'}
            </span>
          ),
        ),
        row(
          'Cookies and site storage',
          g.vault.cookieEncryption === 'on'
            ? 'Chromium encrypts its cookie store with a key held by the operating system.'
            : g.vault.cookieEncryption === 'off'
              ? 'Not encrypted in this build: cookies are stored in the profile as Chromium writes them. A packaged FORMA turns Chromium’s cookie encryption on; development runs use the stock Electron binary, where it is off.'
              : 'Checking…',
          () => (
            <span className="srow-value" data-tone={g.vault.cookieEncryption === 'off' ? 'caution' : undefined}>
              {g.vault.cookieEncryption === 'on' ? 'On' : g.vault.cookieEncryption === 'off' ? 'Off' : '…'}
            </span>
          ),
        ),
        row(
          'Library',
          g.vault.library === 'sealed'
            ? 'Saved pages, images, notes, collections and saved sessions are encrypted with the same key, and so are the library’s image files.'
            : g.vault.library === 'plain'
              ? 'Stored unencrypted: no operating-system secret store is available.'
              : 'Opens when you first use the Library.',
          () => (
            <span className="srow-value" data-tone={g.vault.library === 'plain' ? 'caution' : undefined}>
              {g.vault.library === 'sealed' ? 'On' : g.vault.library === 'plain' ? 'Off' : '–'}
            </span>
          ),
        ),
        ...(g.vault.state === 'key-replaced'
          ? [
              row(
                'Key was replaced',
                'This profile held a key that this account could not open (a copied profile, or reset sign-in credentials). A new key was made; older data protected by the old key stays unreadable.',
                () => <span className="srow-value" data-tone="caution">Replaced</span>,
              ),
            ]
          : []),
        ...(g.vault.unreadable > 0
          ? [
              clearRow(
                `${g.vault.unreadable} stored ${g.vault.unreadable === 1 ? 'record' : 'records'} cannot be read`,
                'They were protected by a key this account no longer has. Deleting them frees the space; they cannot be recovered.',
                'Delete unreadable data',
                () => void send({ type: 'guard.purgeUnreadable' }),
              ),
            ]
          : []),
      ],
      note: (
        <p className="about-note">
          This protects against someone reading your profile files from another account or a copied disk. It does not protect
          against software already running as you, which can ask the operating system for the same key.
        </p>
      ),
    },
    {
      id: 'exceptions',
      title: 'Site exceptions',
      items: (Object.keys(EXCEPTION_LABEL) as ExceptionKind[]).flatMap((kind) =>
        gp.siteExceptions[kind].map((host) => ({
          key: `${kind}|${host}`,
          text: `${host} ${EXCEPTION_LABEL[kind]}`,
          node: (
            <li className="perm" key={`${kind}|${host}`}>
              <span className="perm-origin" title={host}>
                {host}
              </span>
              <span className="perm-what">{EXCEPTION_LABEL[kind]}</span>
              <span className="perm-state" />
              <button
                type="button"
                className="btn btn-quiet"
                aria-label={`Remove exception: ${EXCEPTION_LABEL[kind]} for ${host}`}
                onClick={() => void send({ type: 'guard.site', host, what: kind, allow: false })}
              >
                Remove
              </button>
            </li>
          ),
        })),
      ),
      footer: (Object.keys(EXCEPTION_LABEL) as ExceptionKind[]).every((k) => gp.siteExceptions[k].length === 0) ? (
        <p className="s-empty">
          No site has an exception. Use the site panel next to the address to change protection for one site; it covers that
          site and its subdomains.
        </p>
      ) : null,
    },
    {
      id: 'permissions',
      title: 'Site permissions',
      items: (perms ?? []).map((p) => {
        const what = PERMISSION_LABEL[p.permission] ?? p.permission;
        return {
          key: `${p.origin}|${p.permission}`,
          text: `${p.origin} ${what}`,
          node: (
            <li className="perm" key={`${p.origin}|${p.permission}`}>
              <span className="perm-origin" title={p.origin}>
                {p.origin}
              </span>
              <span className="perm-what">{what}</span>
              <span className="perm-state" data-decision={p.decision}>
                {p.decision === 'allow' ? 'Allowed' : 'Blocked'}
              </span>
              <button
                type="button"
                className="btn btn-quiet"
                aria-label={`Revoke ${what} for ${p.origin}`}
                onClick={() => revoke(p)}
              >
                Revoke
              </button>
            </li>
          ),
        };
      }),
      footer:
        perms && perms.length === 0 ? (
          <p className="s-empty">No site has saved permissions. When you allow or block one, it is listed here.</p>
        ) : null,
    },
    {
      id: 'workflow',
      title: 'Workflow',
      items: [
        {
          key: 'workflow',
          text: 'Workflow environment labels dev endpoints saved sessions space transfer library',
          node: <FlowSettingsSection key="workflow" s={s} />,
        },
      ],
    },
    {
      id: 'shortcuts',
      title: 'Keyboard shortcuts',
      items: GROUPS.flatMap((g) =>
        SHORTCUTS.filter((x) => x.group === g).map<Item>((x) => ({
          key: x.action,
          text: x.label,
          group: g,
          node: (
            <div className="srow" data-dense key={x.action}>
              <span className="srow-label srow-label--plain">
                <NeedleText text={x.label} />
              </span>
              <Keys k={x.keys} />
            </div>
          ),
        })),
      ),
    },
    {
      id: 'about',
      title: 'About',
      items: (
        [
          ['Version', s.versions.app],
          ['Engine', `Chromium ${s.versions.chrome}`],
          ['Electron', s.versions.electron],
          ['Node', s.versions.node],
          ['Platform', PLATFORM_LABEL[s.versions.platform] ?? s.versions.platform],
        ] as const
      ).map(([label, value]) => ({
        key: label,
        text: label,
        node: <Row key={label} dense label={label} control={() => <span className="mono srow-value">{value}</span>} />,
      })),
      note: (
        <p className="about-note">
          FORMA sends no telemetry and has no accounts. Your history, settings and site data stay on this computer. This is
          pre-release software and has not had an independent security review, so be careful with anything sensitive.
        </p>
      ),
    },
  ];

  const needle = q.trim().toLowerCase();
  const visible = sections
    .map((sec) => {
      const all = !needle || sec.title.toLowerCase().includes(needle);
      return { ...sec, items: all ? sec.items : sec.items.filter((i) => i.text.toLowerCase().includes(needle)), all };
    })
    .filter((sec) => sec.items.length > 0 || (!needle && sec.footer));

  const current = visible.some((v) => v.id === active) ? active : (visible[0]?.id ?? '');
  // Section numbers belong to the section (like sheet numbers), not to the filtered position.
  const numbers = new Map(sections.map((sec, i) => [sec.id, String(i + 1).padStart(2, '0')]));

  const onScroll = () => {
    const el = mainRef.current;
    if (!el || Date.now() < lock.current) return;
    const secs = Array.from(el.querySelectorAll<HTMLElement>('[data-sec]'));
    let id = secs[0]?.dataset.sec;
    const line = el.getBoundingClientRect().top + 64;
    for (const x of secs) if (x.getBoundingClientRect().top <= line) id = x.dataset.sec;
    if (el.scrollHeight > el.clientHeight && el.scrollTop + el.clientHeight >= el.scrollHeight - 2) {
      id = secs[secs.length - 1]?.dataset.sec;
    }
    if (id) setActive(id);
  };

  const go = (id: string) => {
    const el = mainRef.current;
    const target = document.getElementById(`sec-${id}`);
    setActive(id);
    if (!el || !target) return;
    lock.current = Date.now() + 700;
    const reduced = document.documentElement.dataset.motion === 'reduced';
    el.scrollTo({ top: Math.max(0, target.offsetTop - 24), behavior: reduced ? 'auto' : 'smooth' });
  };

  // 'Import from Chrome…' in the command center opens this page and asks for that section.
  useEffect(() => {
    if (!s.importer.focus) return;
    go('import');
    void send({ type: 'importer.ack' });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [s.importer.focus]);

  return (
    <div className="page settings">
      <aside className="settings-nav">
        <PageHead compact icon="settings" address="forma://settings" title="Settings" />
        <label className="field">
          <Icon name="search" size={14} className="field-icon" />
          <input
            type="search"
            value={q}
            placeholder="Search settings"
            aria-label="Search settings"
            spellCheck={false}
            onChange={(e) => setQ(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Escape' && q) {
                e.preventDefault();
                e.stopPropagation();
                setQ('');
              }
            }}
          />
          {needle && (
            <span className="field-count mono" aria-hidden="true">
              {visible.reduce((n, v) => n + v.items.length, 0)}
            </span>
          )}
        </label>
        <NavIndex items={visible} current={current} onGo={go} numbers={numbers} />
      </aside>

      <div className="settings-main scroll" ref={mainRef} onScroll={onScroll}>
        <Needle.Provider value={needle}>
        <div className="settings-body">
          {visible.length === 0 && <p className="s-empty">No settings match “{q.trim()}”.</p>}
          {visible.map((sec) => {
            const heading = `sec-h-${sec.id}`;
            const isList = sec.id === 'permissions' || sec.id === 'exceptions';
            return (
              <section key={sec.id} id={`sec-${sec.id}`} data-sec={sec.id} className="sec" aria-labelledby={heading}>
                <h2 id={heading} className="sec-title">
                  <span className="sec-no mono" aria-hidden="true">
                    {numbers.get(sec.id)}
                  </span>
                  <Hi text={sec.title} q={needle} />
                </h2>
                {isList ? (
                  sec.items.length > 0 && <ul className="perm-list sgrp">{sec.items.map((i) => i.node)}</ul>
                ) : (
                  // rows sit in rounded island groups; a group label starts a new group
                  chunks(sec.items).map((c) => (
                    <div key={c.items[0]!.key} className="schunk">
                      {c.head && <h3 className="sgroup">{c.head}</h3>}
                      <div className="sgrp">
                        {c.items.map((i) => (
                          <div key={i.key} className="sitem">{i.node}</div>
                        ))}
                      </div>
                    </div>
                  ))
                )}
                {!needle && sec.footer}
                {!needle && sec.note}
              </section>
            );
          })}
        </div>
        </Needle.Provider>
      </div>
    </div>
  );
}

/** Consecutive items under one group label (or none) form one rounded group. */
function chunks(items: Item[]): { head: string | null; items: Item[] }[] {
  const out: { head: string | null; items: Item[] }[] = [];
  let last: string | undefined;
  for (const i of items) {
    if (!out.length || (i.group && i.group !== last)) out.push({ head: i.group && i.group !== last ? i.group : null, items: [] });
    last = i.group ?? last;
    out[out.length - 1]!.items.push(i);
  }
  return out;
}

/**
 * The section index: numbered entries and one indicator that glides to the section in view,
 * on the snap spring (it keeps its speed when scrolling changes the target mid-flight).
 */
function NavIndex({
  items,
  current,
  onGo,
  numbers,
}: {
  items: { id: string; title: string }[];
  current: string;
  onGo: (id: string) => void;
  numbers: Map<string, string>;
}) {
  const list = useRef<HTMLElement>(null);
  const ind = useRef<HTMLSpanElement>(null);
  const spring = useRef<SpringStyle | null>(null);
  const shown = useRef(false);

  useEffect(() => {
    const el = ind.current;
    if (!el) return;
    spring.current = new SpringStyle(0, (y) => (el.style.transform = `translate3d(0, ${y}px, 0)`), SPRINGS.snap, 0.2);
    return () => spring.current?.dispose();
  }, []);

  useLayoutEffect(() => {
    const el = ind.current;
    const btn = list.current?.querySelector<HTMLElement>(`[data-nav="${current}"]`);
    if (!el || !spring.current) return;
    if (!btn) {
      el.style.opacity = '0';
      shown.current = false;
      return;
    }
    el.style.height = `${btn.offsetHeight}px`;
    if (!shown.current || reduced()) spring.current.jump(btn.offsetTop);
    else spring.current.set(btn.offsetTop);
    el.style.opacity = '1';
    shown.current = true;
  });

  return (
    <nav aria-label="Settings sections" className="settings-nav-list" ref={list}>
      <span className="nav-ind" ref={ind} aria-hidden="true" />
      {items.map((v) => (
        <button
          key={v.id}
          type="button"
          className="nav-item"
          data-nav={v.id}
          aria-current={v.id === current ? 'true' : undefined}
          onClick={() => onGo(v.id)}
        >
          <span className="nav-no mono" aria-hidden="true">
            {numbers.get(v.id)}
          </span>
          {v.title}
        </button>
      ))}
    </nav>
  );
}
