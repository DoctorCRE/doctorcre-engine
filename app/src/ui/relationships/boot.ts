import { earlierQuery, mapView } from "./boot-query.ts";

function show(id: string) {
  for (const template of document.querySelectorAll<HTMLTemplateElement>("main > template"))
    if (template.id === id) template.replaceWith(template.content);
    else template.remove();
}

const query = mapView(location.search) ? null : earlierQuery(location.search);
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
