export function Icon({ path }: { path: string }) {
  return (
    <svg className="app-shell-icon" viewBox="0 0 24 24" aria-hidden="true">
      <path d={path} />
    </svg>
  );
}

export const icons = {
  chats: "M4 5h16v14H4zM9 5v14",
  newChat: "M12 4H6a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-6M18.4 2.6a2.1 2.1 0 0 1 3 3L12 15l-4 1 1-4z",
  deal: "M3 4h18v16H3zM9 4v16M15 4v16",
  person: "M13 8a4 4 0 1 1-8 0 4 4 0 0 1 8 0M2 21a7 7 0 0 1 14 0",
  mail: "M3 5h18v14H3zM3 7l9 6 9-6",
  spinner: "M12 3a9 9 0 1 0 9 9",
  at: "M16 8v5a2.5 2.5 0 0 0 5 0v-1a9 9 0 1 0-3.4 7M16 12a4 4 0 1 1-8 0 4 4 0 0 1 8 0Z",
  remove: "M6 6l12 12M18 6 6 18",
  paperclip: "m21.4 11.6-8.8 8.8a5 5 0 0 1-7-7l9.5-9.5a3.4 3.4 0 0 1 4.8 4.8l-9.5 9.5a1.7 1.7 0 0 1-2.4-2.4l8.8-8.8",
  send: "M12 19V5M5 12l7-7 7 7",
  stop: "M7 7h10v10H7z",
  check: "M5 12l5 5L20 7",
  clock: "M12 7v5l3 2M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0Z",
  copy: "M9 9h11v11H9zM5 15H4V4h11v1",
  find: "M11 18a7 7 0 1 1 0-14 7 7 0 0 1 0 14M20 20l-4-4",
  previous: "m6 15 6-6 6 6",
  next: "m6 9 6 6 6-6",
  latest: "M12 5v14M5 12l7 7 7-7",
  more: "M5 12h.01M12 12h.01M19 12h.01",
  pin: "M12 16v5M8 4h8l-1 6 3 3v3H6v-3l3-3z",
};
