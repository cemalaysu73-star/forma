// The overlay surface: a transparent view main raises above the page only while someone holds it
// (the palette, the deck and the shield as island surfaces, Studio, Peek). Closed, it renders
// nothing. A surface releases its holder only after its body is back on the capsule and one empty
// frame has been painted, so the next open never shows a stale frame.

import { useCallback, useEffect, useRef, useState } from 'react';
import type { PaletteMode, UiEvent } from '../../shared/types';
import { send, useAppearance, useSnapshot, useUiEvent } from '../lib/bridge';
import { Palette } from './Palette';
import { Deck } from './Deck';
import type { Command } from '../../shared/commands';
import { StudioLayer } from '../features/studio/StudioLayer';
import { PeekFrame } from '../features/desk/PeekFrame';
import { ShieldHost } from '../features/guard/Shield';
import { FlowQrLayer } from '../features/flow/FlowLayer';
import { listenAnchor } from '../lib/anchor';

interface PaletteState {
  mounted: boolean;
  mode: PaletteMode;
  initial: string;
  /** Changes on every open, so each open starts from a fresh field. */
  seq: number;
}

/** Run `f` after two painted frames: the compositor has shown what the last render drew. */
export function afterPaint(f: () => void): () => void {
  let a = 0;
  let b = 0;
  a = requestAnimationFrame(() => {
    b = requestAnimationFrame(f);
  });
  return () => {
    cancelAnimationFrame(a);
    cancelAnimationFrame(b);
  };
}

export function OverlayApp() {
  const s = useSnapshot();
  useAppearance(s);
  const [pal, setPal] = useState<PaletteState>({ mounted: false, mode: 'new-tab', initial: '', seq: 0 });
  const pendingRelease = useRef<null | (() => void)>(null);
  const [deck, setDeck] = useState({ mounted: false, seq: 0, closeReq: 0 });
  const deckRelease = useRef<null | (() => void)>(null);

  useUiEvent(
    useCallback((e: UiEvent) => {
      if (e.type === 'palette:open') {
        // An open during a close retargets the same body; a release not yet sent is dropped
        // (main still counts the palette as open).
        pendingRelease.current?.();
        pendingRelease.current = null;
        setPal((p) => ({ mounted: true, mode: e.mode, initial: e.initial, seq: p.seq + 1 }));
      } else if (e.type === 'island:open') {
        // main released the palette when the island took the overlay
        pendingRelease.current?.();
        pendingRelease.current = null;
        setPal((p) => ({ ...p, mounted: false }));
        if (e.surface === 'deck') {
          deckRelease.current?.();
          deckRelease.current = null;
          setDeck((d) => ({ mounted: true, seq: d.seq + 1, closeReq: d.closeReq }));
        } else setDeck((d) => ({ ...d, mounted: false })); // another surface took the island
      } else if (e.type === 'island:close') {
        if (e.released) setDeck((d) => ({ ...d, mounted: false }));
        else setDeck((d) => (d.mounted ? { ...d, closeReq: d.closeReq + 1 } : d));
      } else if (e.type === 'palette:close') {
        // Main already released the overlay (it is hidden): nothing left to animate.
        pendingRelease.current?.();
        pendingRelease.current = null;
        setPal((p) => ({ ...p, mounted: false }));
      }
    }, []),
  );

  const paletteClosed = useCallback((refocus: boolean) => {
    setPal((p) => ({ ...p, mounted: false }));
    pendingRelease.current?.();
    pendingRelease.current = afterPaint(() => {
      pendingRelease.current = null;
      void send({ type: 'palette.close', refocus });
    });
  }, []);

  const deckDone = useCallback((after: Command | null) => {
    setDeck((d) => ({ ...d, mounted: false }));
    deckRelease.current?.();
    deckRelease.current = afterPaint(() => {
      deckRelease.current = null;
      void send({ type: 'island.close', refocus: true }).then(() => {
        if (after) void send(after);
      });
    });
  }, []);

  useEffect(() => () => pendingRelease.current?.(), []);
  // The overlay draws nothing until the first open, so the browser has not fetched the faces
  // yet: load them now, or the first open shows a panel with blank labels (font-display: block).
  useEffect(() => {
    for (const f of ['400 13px Geist', '450 13.5px Geist', '500 13px Geist', '600 13px Geist', '400 17px Geist', '450 12.5px "Geist Mono"', '450 14px "Geist Mono"', '500 11px "Geist Mono"']) {
      void document.fonts.load(f);
    }
  }, []);
  // Learn where the capsule is before the first open (every surface grows out of it).
  useEffect(() => {
    if (s) listenAnchor(s.windowId);
  }, [s?.windowId]);

  if (!s) return null;
  return (
    <>
      <PeekFrame s={s} />
      <StudioLayer s={s} />
      <ShieldHost s={s} />
      <FlowQrLayer s={s} />
      {deck.mounted && <Deck s={s} seq={deck.seq} closeReq={deck.closeReq} onDone={deckDone} />}
      {pal.mounted && <Palette s={s} mode={pal.mode} initial={pal.initial} seq={pal.seq} onClosed={paletteClosed} />}
    </>
  );
}
