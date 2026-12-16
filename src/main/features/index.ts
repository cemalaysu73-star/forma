// Feature registry: routes '<feature>.*' commands and queries and gathers snapshots.
// Core code calls only these functions; features own everything behind them.

import type { Session, WebContents } from 'electron';
import type { Command, Query } from '../../shared/commands';
import type { WindowSnapshot } from '../../shared/types';
import type { Tab } from '../tab';
import type { WindowController } from '../window';
import { studio } from './studio';
import { guard } from './guard';
import { flow } from './flow';
import { importer } from './importer';

const FEATURES = { studio, guard, flow, importer } as const;
type FeatureName = keyof typeof FEATURES;

function owner(type: string): FeatureName | null {
  const prefix = type.slice(0, type.indexOf('.'));
  return Object.hasOwn(FEATURES, prefix) ? (prefix as FeatureName) : null;
}

export function featuresInit(): void {
  for (const f of Object.values(FEATURES)) f.init();
}

export function featureRun(cmd: Command, w: WindowController): unknown {
  const name = owner(cmd.type);
  return name ? FEATURES[name].run(cmd as never, w) : undefined;
}

export function featureQuery(q: Query, w: WindowController | null): unknown {
  const name = owner(q.type);
  return name ? FEATURES[name].query(q as never, w) : undefined;
}

/** Every web session: the persistent one at start, and each private window's. */
export function featuresSession(ses: Session, privateSession: boolean): void {
  for (const f of Object.values(FEATURES)) f.sessionCreated(ses, privateSession);
}

export function featuresTabWired(tab: Tab, wc: WebContents): void {
  for (const f of Object.values(FEATURES)) f.tabWired(tab, wc);
}

export function featureSnapshots(w: WindowController): Pick<WindowSnapshot, FeatureName> {
  return { studio: studio.snapshot(w), guard: guard.snapshot(w), flow: flow.snapshot(w), importer: importer.snapshot(w) };
}
