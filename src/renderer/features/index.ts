import type { WindowSnapshot } from '../../shared/types';
import type { FeatureCommand } from './types';
import { studioCommands } from './studio/commands';
import { guardCommands } from './guard/commands';
import { flowCommands } from './flow/commands';
import { importerCommands } from './importer/commands';
import { deskCommands } from './desk';

export function featureCommands(s: WindowSnapshot): FeatureCommand[] {
  return [...deskCommands(s), ...studioCommands(s), ...guardCommands(s), ...flowCommands(s), ...importerCommands(s)];
}
