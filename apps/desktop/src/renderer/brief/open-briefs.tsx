const lists = new Intl.ListFormat("en-GB");

/** Names what a close would leave behind. */
export function OpenBriefs({ titles }: { titles: readonly string[] }) {
  if (!titles.length) return null;
  return (
    <p className="open-briefs">
      <strong>{titles.length} open {titles.length === 1 ? "brief" : "briefs"}</strong><br />
      {lists.format(titles.map(title => `“${title}”`))} {titles.length === 1 ? "hasn’t" : "haven’t"} been handed off yet.
    </p>
  );
}
