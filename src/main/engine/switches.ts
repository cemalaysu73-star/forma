// Chromium command-line feature switches FORMA uses, in one reviewed place. Rules: a switch may
// change how something looks or tighten a protection; it never weakens a security control and
// never turns on a network feature. scripts/qa-guard.mjs reads the effective command line back
// and fails on anything in FORBIDDEN_SWITCHES.
//
// They must be on the real command line (LAUNCH_ARGS): Electron 45 initialises Chromium's feature
// list before the main script runs, so app.commandLine.appendSwitch('enable-features', ...) from
// index.ts has no effect. Measured on a long page: appendSwitch -> scrollbar takes 15 px of layout
// with arrow buttons; --enable-features=OverlayScrollbar on the command line -> 0 px, thin
// overlay thumb. The dev and start scripts and a packaged launcher have to pass LAUNCH_ARGS.
//
// Feature names are Chromium 156's (Electron 45). They were read from the Electron binary, where
// a feature is stored under its C++ name ("kOverlayScrollbar" = feature "OverlayScrollbar").
// The earlier "FluentScrollbar" and "FluentOverlayScrollbar" no longer exist in this Chromium
// (Fluent scrollbars are the default on Windows now), so asking for them did nothing.

export const FEATURE_SWITCHES = {
  /**
   * OverlayScrollbar: thin scrollbars drawn over the page that appear while scrolling or on
   * hover, without arrow buttons, as in Chrome and Edge with overlay scrollbars on. Visual only.
   * Pages that style their own scrollbars (::-webkit-scrollbar) keep their style.
   */
  enable: ['OverlayScrollbar'] as string[],
} as const;

/** The arguments a launcher passes to Electron (dev script, npm start, a packaged shortcut). */
export const LAUNCH_ARGS: readonly string[] = FEATURE_SWITCHES.enable.length ? [`--enable-features=${FEATURE_SWITCHES.enable.join(',')}`] : [];

/** Switches that would weaken FORMA's protections (or keep background tabs running at full
 *  speed); none may ever be present. */
export const FORBIDDEN_SWITCHES = [
  'no-sandbox',
  'disable-web-security',
  'ignore-certificate-errors',
  'allow-insecure-localhost',
  'disable-site-isolation-trials',
  'disable-features=IsolateOrigins',
  'remote-debugging-port',
  'inspect',
  'inspect-brk',
  'js-flags',
  'allow-running-insecure-content',
  'disable-renderer-backgrounding',
] as const;
