import { useSyncExternalStore } from "react";
import type { Camera } from "./map-layout.ts";

/** For the few parts of the map that follow the camera through React. */
export class CameraStore {
  #camera: Camera = { x: 0, y: 0, scale: 0.5 };
  readonly #listeners = new Set<() => void>();

  readonly get = () => this.#camera;
  readonly subscribe = (listener: () => void) => {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  };
  set(camera: Camera) {
    if (camera.x === this.#camera.x && camera.y === this.#camera.y && camera.scale === this.#camera.scale) return;
    this.#camera = camera;
    for (const listener of this.#listeners) listener();
  }
}

export const useCamera = (store: CameraStore) => useSyncExternalStore(store.subscribe, store.get);
export function useCameraValue<Value extends string | number | boolean>(store: CameraStore, read: (camera: Camera) => Value) {
  return useSyncExternalStore(store.subscribe, () => read(store.get()));
}
