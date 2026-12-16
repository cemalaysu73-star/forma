// Importer's row for the command center: opens the import section of Settings.
// It only opens a page; nothing is read from any browser until Import is pressed there.

import type { FeatureCommands } from '../types';

export const importerCommands: FeatureCommands = (s) => {
  if (s.privateMode) return [];
  return [
    {
      key: 'importer.open', title: 'Import from Chrome…', icon: 'import', hint: 'Bookmarks, history, search engine',
      keywords: 'import chrome edge brave chromium bookmarks favorites history search engine move switch migrate browser profile',
      command: { type: 'importer.open' },
    },
  ];
};
