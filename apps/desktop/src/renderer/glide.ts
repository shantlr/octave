/** Applies a synchronous update, and lets the elements glide from where they are on screen to their new places. */
export function glide(items: Element[], update: () => void, timing: KeyframeAnimationOptions) {
  if (matchMedia("(prefers-reduced-motion: reduce)").matches) {
    update();
    return [];
  }
  const positions = items.map(item => ({ item, top: item.getBoundingClientRect().top }));
  update();
  const changed = positions.filter(({ item, top }) => Math.abs(item.getBoundingClientRect().top - top) > 0.01);
  for (const { item } of changed) {
    for (const animation of item.getAnimations()) animation.cancel();
  }
  const moves = changed.map(({ item, top }) => ({ item, delta: top - item.getBoundingClientRect().top }));
  return moves.flatMap(({ item, delta }) => delta ? item.animate([{ transform: `translateY(${delta}px)` }, { transform: "none" }], timing) : []);
}
