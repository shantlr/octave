import type { OctaveBridge } from "@octave/contracts";

declare global {
  interface Window {
    octave: OctaveBridge;
  }
}
