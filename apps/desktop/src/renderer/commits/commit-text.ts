const [minute, hour, day] = [60_000, 3_600_000, 86_400_000];

/** As short as a column of a list needs it. */
export function shortAge(at: number, now: number) {
  const age = now - at;
  if (age < minute) return "now";
  if (age < hour) return `${Math.floor(age / minute)}m`;
  if (age < day) return `${Math.floor(age / hour)}h`;
  if (age < 30 * day) return `${Math.floor(age / day)}d`;
  if (age < 365 * day) return `${Math.floor(age / (30 * day))}mo`;
  return `${Math.floor(age / (365 * day))}y`;
}

export function agoText(at: number, now: number) {
  const age = shortAge(at, now);
  return age === "now" ? "just now" : `${age} ago`;
}

export const exactTime = (at: number) => new Date(at).toLocaleString("en", { dateStyle: "medium", timeStyle: "short" });
