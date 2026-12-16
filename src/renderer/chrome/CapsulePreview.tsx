// Settings › Appearance › Capsule: the four capsule styles side by side, each drawn with its own
// live tokens (island.css blocks are written for nested elements too), once over a dark site and
// once over a light one, so the choice is made by looking, not by reading. r6, D1.

import type { CSSProperties, KeyboardEvent } from 'react';
import { useRef } from 'react';
import type { CapsuleStyle } from '../../shared/types';
import { HostLabel, SiteMark } from '../island/face';
import { toneFrom } from './tone';

const STYLES: { value: CapsuleStyle; label: string; desc: string }[] = [
  { value: 'graphite', label: 'Graphite', desc: 'A lighter machined body on a calm band.' },
  { value: 'lit', label: 'Lit', desc: 'No band: the capsule floats on the site’s own colour.' },
  { value: 'glass', label: 'Glass', desc: 'The site’s colour comes through a tinted body.' },
  { value: 'ada', label: 'Ada', desc: 'The first island: near-black on near-black.' },
];

/** Two real top colours: Linear's near-black and Wikipedia's white. */
const SITES = [
  { host: 'linear.app', page: '#08090a', mode: 'dark' as const },
  { host: 'en.wikipedia.org', page: '#ffffff', mode: 'light' as const },
];

const SHIELD = 'M8 1.9 13 3.6v3.9c0 3-2.1 5.2-5 6.6-2.9-1.4-5-3.6-5-6.6V3.6Z';

function Strip({ style, site, theme }: { style: CapsuleStyle; site: (typeof SITES)[number]; theme: 'dark' | 'light' }) {
  const toned = style === 'lit' || style === 'glass';
  const t = toned ? toneFrom(site.page, theme) : { band: null, glass: null, mode: theme };
  const vars = { '--cap-tone': t.band ?? undefined, '--cap-glass': t.glass ?? undefined, '--cpv-page': site.page } as CSSProperties;
  return (
    <div className="cpv-strip" data-capsule={style} data-tone={t.mode} style={vars}>
      <div className="cpv-band">
        <div className="cpv-cap" data-row={style === 'ada' ? 'r5' : 'r6'}>
          <span className="cpv-site">
            <SiteMark favicon={null} url={`https://${site.host}/`} />
            <span className="cap-host"><HostLabel host={site.host} /></span>
          </span>
          <span className="cpv-div" />
          <span className="isl-count cpv-count">
            <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth={style === 'ada' ? 1.25 : 1.5} strokeLinejoin="round" aria-hidden><path d={SHIELD} /></svg>
            <b>0</b>
          </span>
        </div>
      </div>
      <div className="cpv-page" />
    </div>
  );
}

export function CapsulePicker({ value, onChange, labelledBy }: { value: CapsuleStyle; onChange: (v: CapsuleStyle) => void; labelledBy: string }) {
  const theme = (document.documentElement.dataset.theme === 'light' ? 'light' : 'dark') as 'dark' | 'light';
  const refs = useRef<(HTMLButtonElement | null)[]>([]);
  const idx = Math.max(0, STYLES.findIndex((o) => o.value === value));
  const move = (to: number) => {
    const n = (to + STYLES.length) % STYLES.length;
    onChange(STYLES[n]!.value);
    refs.current[n]?.focus();
  };
  const onKey = (e: KeyboardEvent, i: number) => {
    const step = { ArrowRight: 1, ArrowDown: 2, ArrowLeft: -1, ArrowUp: -2 }[e.key];
    if (step !== undefined) move(i + step);
    else if (e.key === 'Home') move(0);
    else if (e.key === 'End') move(STYLES.length - 1);
    else return;
    e.preventDefault();
  };
  return (
    <div className="cpv-grid" role="radiogroup" aria-labelledby={labelledBy}>
      {STYLES.map((o, i) => (
        <button
          key={o.value}
          ref={(el) => {
            refs.current[i] = el;
          }}
          type="button"
          role="radio"
          aria-checked={i === idx}
          tabIndex={i === idx ? 0 : -1}
          className="cpv-tile"
          onClick={() => onChange(o.value)}
          onKeyDown={(e) => onKey(e, i)}
        >
          <span className="cpv-frame" aria-hidden>
            {SITES.map((site) => (
              <Strip key={site.host} style={o.value} site={site} theme={theme} />
            ))}
          </span>
          <span className="cpv-text">
            <span className="cpv-label">
              {o.label}
              {o.value === 'ada' && <span className="cpv-tag">current default</span>}
            </span>
            <span className="cpv-desc">{o.desc}</span>
          </span>
          <span className="cpv-radio" aria-hidden />
        </button>
      ))}
    </div>
  );
}
