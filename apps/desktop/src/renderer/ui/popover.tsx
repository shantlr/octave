import { useRef, type ComponentProps, type RefObject } from "react";
import { useShortcuts } from "./keys.ts";
import type { Binding, Shortcut } from "./resolve.ts";

type Props = Omit<ComponentProps<"div">, "ref" | "popover"> & {
  ref?: RefObject<HTMLDivElement | null>;
  shortcuts?: readonly Binding[];
  allow?: readonly Shortcut[];
};

export function Popover({ ref, shortcuts = [], allow, ...props }: Props) {
  const local = useRef<HTMLDivElement>(null);
  useShortcuts(ref ?? local, shortcuts, allow);
  return <div {...props} ref={ref ?? local} popover="auto" />;
}
