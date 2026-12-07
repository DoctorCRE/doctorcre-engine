const paths = {
  queue: "M2.5 9.5h3l1 1.5h3l1-1.5h3M4 3h8l1.5 6.5V12a1 1 0 0 1-1 1h-9a1 1 0 0 1-1-1V9.5z",
  moves: "M3.5 2.5h9a1 1 0 0 1 1 1v9a1 1 0 0 1-1 1h-9a1 1 0 0 1-1-1v-9a1 1 0 0 1 1-1zM5.5 8.25l1.75 1.75 3.25-3.5",
  deals: "M3 3h2.5v10H3zM6.75 3h2.5v7h-2.5zM10.5 3H13v4.5h-2.5z",
  leads: "M8 8a2.5 2.5 0 1 0 0-5 2.5 2.5 0 0 0 0 5zM3 13.5a5 5 0 0 1 10 0",
  schedule: "M8 2.5a5.5 5.5 0 1 1 0 11 5.5 5.5 0 0 1 0-11zM8 5v3l2 1.5",
  open: "M5.5 10.5l5-5M6.5 5.5h4v4",
} as const;

/** A 14px line mark drawn in the text colour; decoration only, so screen readers skip it. */
export function TileIcon({ name }: { name: keyof typeof paths }) {
  return (
    <svg className="home-tile-icon" viewBox="0 0 16 16" aria-hidden="true" focusable="false">
      <path d={paths[name]} />
    </svg>
  );
}
