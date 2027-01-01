/** In the order of the ids. Those without a place in it stay as they are and follow. */
export function inOrder<Item extends { id: string }>(items: readonly Item[], ids: readonly string[]) {
  const places = new Map(ids.map((id, index) => [id, index]));
  const place = ({ id }: Item) => places.get(id) ?? ids.length;
  return items.toSorted((a, b) => place(a) - place(b));
}
