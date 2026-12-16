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
