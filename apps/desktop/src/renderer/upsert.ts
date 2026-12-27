export function upsert<Item extends { id: string }>(items: Item[], item: Item) {
  return items.some(({ id }) => id === item.id) ? items.map((other) => (other.id === item.id ? item : other)) : [...items, item];
}
