// Environment label for a tab (local / development / staging / production), drawn next to
// the address. Owned by the flow workstream. Returns no label when the URL matches no rule.
// It also hosts Flow's small floating layer (QR sheet, notices), anchored under the address,
// so mounting this one component is all the chrome has to do.

import { useRef } from 'react';
import type { TabSnapshot, WindowSnapshot } from '../../../shared/types';
import { ENV_LABEL, ENV_SHORT, ENV_TINT, envFor } from '../../../shared/features/flow-env';
import { FlowLayer } from './FlowLayer';

export function EnvBadge({ s, tab }: { s: WindowSnapshot; tab: TabSnapshot }) {
  const anchor = useRef<HTMLSpanElement>(null);
  const m = tab.kind === 'web' ? envFor(tab.url, s.flow.envRules) : null;
  const tint = m ? ENV_TINT[m.env] : -1;
  return (
    <>
      {m && (
        <span
          className="env-badge"
          data-env={m.env}
          style={tint >= 0 ? { ['--env' as string]: `var(--tint-${tint})` } : undefined}
          role="img"
          aria-label={`Environment: ${ENV_LABEL[m.env]}`}
          title={`${ENV_LABEL[m.env]}${m.builtin ? '' : ` · matches ${m.rule.pattern}`}`}
        >
          {ENV_SHORT[m.env]}
        </span>
      )}
      <span ref={anchor} className="env-anchor" aria-hidden />
      <FlowLayer s={s} tab={tab} anchor={anchor} />
    </>
  );
}
