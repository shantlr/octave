import { Icon, Menu } from "../controls.tsx";
import type { StudioControl, Viewport } from "./use-studio.ts";

const widths = [
  { value: "auto", name: "Auto", title: "Auto, as wide as the Studio", icon: "panel" },
  { value: "desktop", name: "Desktop", title: "Desktop, 1280 pixels wide, made smaller to fit", icon: "desktop" },
  { value: "phone", name: "Phone", title: "Phone, with the screen of a device", icon: "phone" },
] as const satisfies { value: Viewport; name: string; title: string; icon: string }[];

/** Icons while the header has room, and one menu otherwise. The styles show one of the two. */
export function WidthControl({ control: { viewport, setViewport } }: { control: StudioControl }) {
  const current = widths.find(({ value }) => value === viewport)!;
  return (
    <>
      <div className="viewports" role="group" aria-label="Preview width">
        {widths.map(({ value, name, title, icon }) => (
          <button key={value} type="button" aria-label={name} title={title} aria-pressed={value === viewport} onClick={() => setViewport(value)}>
            <Icon name={icon} />
          </button>
        ))}
      </div>
      <div className="width-menu">
        <Menu label={`Preview width, ${current.name}`} className="outline" icon={<><Icon name={current.icon} /> <Icon name="down" small /></>}>
          {widths.map(({ value, name, title, icon }) => (
            <button key={value} type="button" title={title} aria-label={name} aria-pressed={value === viewport} onClick={() => setViewport(value)}>
              <Icon name={icon} /> {name} {value === viewport && <Icon name="check" small />}
            </button>
          ))}
        </Menu>
      </div>
    </>
  );
}
