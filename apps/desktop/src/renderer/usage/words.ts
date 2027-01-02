import type { Total } from "./data.ts";

const day = 86_400_000;

export const shortDate = (ms: number, { year = false, month = false } = {}) => new Date(ms).toLocaleDateString("en-US", {
  timeZone: "UTC", month: "short", ...(!month && { day: "numeric" }), ...(year && { year: "numeric" }),
});

/** From a start to just before an end. */
export function span(start: number, end: number) {
  if (end - start === day) return shortDate(start, { year: true });
  return `${shortDate(start, { year: new Date(start).getUTCFullYear() !== new Date(end - 1).getUTCFullYear() })} – ${shortDate(end - 1, { year: true })}`;
}

const palette = ["#6955cc", "#e28156", "#258f91", "#ae6898"];
export const colorAt = (index: number) => palette[index] ?? `hsl(${(48 + 137 * (index - palette.length)) % 360} 44% 46%)`;
export const sessionColor = palette[0]!;
export const agentColor = (index: number) => ["#6955cc", "#268989"][index] ?? colorAt(index + 1);

/** What stands for a metric without a value. Zero is a value. */
export const noTokens = ({ runs }: Total) => (runs ? "Unknown" : "—");
export const noCost = ({ runs }: Total) => (runs ? "No price" : "—");

export function formatChange(percent: number) {
  const rounded = Math.round(percent) || 0;
  return `${rounded > 0 ? "+" : ""}${rounded}%`;
}
