// Studio rows for the command center. Owned by the studio workstream.
// Icons are names from icons/Icon.tsx (Studio's own glyphs live there).
import type { FeatureCommand, FeatureCommands } from '../types';

const ICON = {
  pick: 'studioPick',
  inspect: 'studioInspect',
  capture: 'studioCapture',
  overlay: 'studioOverlay',
  export: 'download',
  copy: 'copy',
  lock: 'lock',
  stop: 'close',
} as const;

export const studioCommands: FeatureCommands = (s) => {
  const st = s.studio;
  const rows: FeatureCommand[] = [];
  const live = !!st.view;
  // Tools keep the keyboard in the overlay, so these rows do not refocus the page.
  const tool = (key: string, title: string, keywords: string, icon: string, command: FeatureCommand['command'], hint?: string): FeatureCommand => ({
    key: `studio.${key}`, title, keywords: `studio ${keywords}`, icon, command, hint, refocus: false,
  });

  if (live) {
    rows.push(
      tool('pick', 'Pick a colour', 'colour color picker eyedropper pixel hex rgb hsl oklch', ICON.pick, { type: 'studio.tool', tool: 'pick' }, 'From the page'),
      tool('inspect', 'Inspect element', 'inspector element box margin padding font typography css layout flex grid', ICON.inspect, { type: 'studio.tool', tool: 'inspect' }),
      tool('typography', 'Inspect typography', 'font family size weight line height letter spacing type', ICON.inspect, { type: 'studio.tool', tool: 'inspect' }),
      tool('shot-visible', 'Screenshot visible area', 'screenshot capture visible viewport image png', ICON.capture, { type: 'studio.capture', mode: 'visible' }),
      tool('shot-full', 'Screenshot full page', 'screenshot capture full page entire long scrolling', ICON.capture, { type: 'studio.capture', mode: 'full' }),
      // Choosing a capture mode opens the capture bar in that mode.
      tool('shot-region', 'Screenshot a region', 'screenshot capture region area selection crop', ICON.capture, { type: 'studio.captureMode', mode: 'region' }, 'Drag to select'),
      tool('shot-element', 'Screenshot an element', 'screenshot capture element component node', ICON.capture, { type: 'studio.captureMode', mode: 'element' }, 'Click an element'),
    );
  }
  if (st.tool) rows.unshift(tool('stop', 'Stop Studio tool', 'exit close stop quit studio tool', ICON.stop, { type: 'studio.tool', tool: null }, 'Esc'));

  if (!st.design) {
    if (live) rows.push(tool('overlay-load', 'Overlay a design…', 'design overlay mock compare pixel perfect png jpg figma', ICON.overlay, { type: 'studio.design.load' }));
  } else {
    const d = st.design;
    rows.push(
      tool('overlay-toggle', d.visible ? 'Hide design overlay' : 'Show design overlay', 'design overlay mock compare pixel perfect', ICON.overlay, { type: 'studio.design.set', patch: { visible: !d.visible } }),
      tool('overlay-load', 'Replace design overlay…', 'design overlay open another image', ICON.overlay, { type: 'studio.design.load' }),
    );
    if (d.visible) {
      rows.push(
        tool('overlay-lock', d.locked ? 'Unlock design overlay' : 'Lock design overlay', 'design overlay lock click through pass pointer', ICON.lock, { type: 'studio.design.set', patch: { locked: !d.locked } }),
        tool('overlay-blend', d.blend === 'difference' ? 'Design overlay: normal blend' : 'Design overlay: difference blend', 'design overlay difference blend compare', ICON.overlay, { type: 'studio.design.set', patch: { blend: d.blend === 'difference' ? 'normal' : 'difference' } }),
      );
    }
    rows.push(tool('overlay-remove', 'Remove design overlay', 'design overlay remove close clear', ICON.stop, { type: 'studio.design.remove' }));
  }

  if (st.palette.length) {
    const n = st.palette.length;
    const hint = `${n} ${n === 1 ? 'colour' : 'colours'}`;
    rows.push(
      { ...tool('palette-css', 'Copy palette as CSS variables', 'palette export css variables custom properties colours', ICON.copy, { type: 'studio.palette.export', format: 'css', target: 'copy' }, hint), refocus: true },
      { ...tool('palette-tokens', 'Copy palette as design tokens', 'palette export design tokens json w3c dtcg colours', ICON.copy, { type: 'studio.palette.export', format: 'tokens', target: 'copy' }, hint), refocus: true },
      { ...tool('palette-css-save', 'Save palette as CSS file', 'palette export css save download file', ICON.export, { type: 'studio.palette.export', format: 'css', target: 'save' }, 'To Downloads'), refocus: true },
      { ...tool('palette-tokens-save', 'Save palette as design tokens file', 'palette export tokens json save download file', ICON.export, { type: 'studio.palette.export', format: 'tokens', target: 'save' }, 'To Downloads'), refocus: true },
    );
  }
  return rows;
};
