// What a feature contributes to the command center. Rows run a validated command.
import type { Command } from '../../shared/commands';
import type { WindowSnapshot } from '../../shared/types';

export interface FeatureCommand {
  key: string; // unique, prefixed with the feature name
  title: string;
  keywords: string;
  icon: string; // an Icon name from icons/Icon.tsx
  command: Command;
  /** Shown right-aligned instead of a shortcut, e.g. "Pick a pixel". */
  hint?: string;
  /** Keep the page focused after running (default true). */
  refocus?: boolean;
}

export type FeatureCommands = (s: WindowSnapshot) => FeatureCommand[];
