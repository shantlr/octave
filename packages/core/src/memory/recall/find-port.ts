import type { Store } from "../../store.ts";
import type { MemoryPort } from "../contract.ts";

/** Until the storage of knowledge is merged, a store has none. Remove this file then, and use `store.memory`. */
export function findMemoryPort(store: Store): MemoryPort | undefined {
  return (store as { memory?: MemoryPort }).memory;
}
