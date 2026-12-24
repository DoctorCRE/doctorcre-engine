const EARLIER_VIEW: Readonly<Record<string, string>> = { intro: "map", ref: "referrals" };

/** The query the earlier page reads, or null when the address opens Deal team. */
export function earlierQuery(search: string): string | null {
  const params = new URLSearchParams(search);
  const view = params.get("view");
  const focused = params.has("step") || params.has("activity");
  if (params.size === 0 || (view === "team" && !focused)) return null;
  const earlier = EARLIER_VIEW[view ?? ""];
  if (earlier) {
    params.set("view", earlier);
    for (const name of ["context", "deal", "service"]) params.delete(name);
  } else if (view === "team") params.delete("view");
  return params.toString();
}

function show(id: string) {
  for (const template of document.querySelectorAll<HTMLTemplateElement>("main > template"))
    if (template.id === id) template.replaceWith(template.content);
    else template.remove();
}

if (typeof document !== "undefined" && document.getElementById("relationshipsMap")) {
  const query = earlierQuery(location.search);
  if (query === null) {
    document.body.className = "relationships-map";
    show("relationshipsMap");
    const { mountRelationshipsMap } = await import("./page.tsx");
    mountRelationshipsMap();
  } else {
    const view = new URLSearchParams(location.search).get("view");
    if (view !== new URLSearchParams(query).get("view")) history.replaceState(history.state, "", `?${query}`);
    show("relationshipsNetwork");
    await import("../js/relationship-network.ts");
  }
}
