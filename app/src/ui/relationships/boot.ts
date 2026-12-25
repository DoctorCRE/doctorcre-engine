import { currentQuery, isEarlier } from "./boot-query.ts";

function show(id: string) {
  for (const template of document.querySelectorAll<HTMLTemplateElement>("main > template"))
    if (template.id === id) template.replaceWith(template.content);
    else template.remove();
}

if (isEarlier(location.search)) {
  show("relationshipsNetwork");
  await import("../js/relationship-network.ts");
} else {
  const query = currentQuery(location.search);
  if (query !== new URLSearchParams(location.search).toString()) history.replaceState(history.state, "", `?${query}`);
  document.body.className = "relationships-map";
  show("relationshipsMap");
  const { mountRelationshipsMap } = await import("./page.tsx");
  mountRelationshipsMap();
}
