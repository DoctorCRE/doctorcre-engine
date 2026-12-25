import { currentQuery } from "./boot-query.ts";

const query = currentQuery(location.search);
if (query !== new URLSearchParams(location.search).toString()) history.replaceState(history.state, "", `?${query}`);
const { mountRelationshipsMap } = await import("./page.tsx");
mountRelationshipsMap();
