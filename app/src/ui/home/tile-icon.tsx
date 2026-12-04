const paths = {
  queue: "M2.5 9.5h3l1 1.5h3l1-1.5h3M4 3h8l1.5 6.5V12a1 1 0 0 1-1 1h-9a1 1 0 0 1-1-1V9.5z",
  moves: "M3.5 2.5h9a1 1 0 0 1 1 1v9a1 1 0 0 1-1 1h-9a1 1 0 0 1-1-1v-9a1 1 0 0 1 1-1zM5.5 8.25l1.75 1.75 3.25-3.5",
  attention: "M3.5 14V2.5M3.5 3h8.5l-1.75 3 1.75 3H3.5",
  schedule: "M8 2.5a5.5 5.5 0 1 1 0 11 5.5 5.5 0 0 1 0-11zM8 5v3l2 1.5",
  dates: "M3.5 3.5h9a1 1 0 0 1 1 1v8a1 1 0 0 1-1 1h-9a1 1 0 0 1-1-1v-8a1 1 0 0 1 1-1zM2.5 7h11M5.5 2v3M10.5 2v3",
  waiting: "M4.5 2.5h7M4.5 13.5h7M5.5 2.5v1.75L8 8l2.5-3.75V2.5M5.5 13.5v-1.75L8 8l2.5 3.75v1.75",
} as const;

/** A 14px line mark drawn in the text colour; decoration only, so screen readers skip it. */
export function TileIcon({ name }: { name: keyof typeof paths }) {
  return (
    <svg className="home-tile-icon" viewBox="0 0 16 16" aria-hidden="true" focusable="false">
      <path d={paths[name]} />
    </svg>
  );
}
