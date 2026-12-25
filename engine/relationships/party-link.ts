import { type RawBuilder, sql } from "kysely";
import {
	contexts,
	type PartyRole,
	type PartySubject,
	partyMapHref,
} from "../../shared/relationships-core-wire.ts";

const holds = (id: RawBuilder<unknown>, role: PartyRole) =>
	sql`${id} in (select held.party_id from party_role held where held.role = ${role})`;

/** The role a link opens. A party who holds several opens as a client, then as a lead. Each role's parties are read once, not per row. */
export const partyContext = (id: RawBuilder<unknown>) =>
	sql<PartySubject["context"]>`case
		when ${holds(id, "client")} then 'client'
		when ${holds(id, "lead")} then 'lead'
		when ${holds(id, "vendor")} then 'vendor'
		else 'contact'
	end`;

const PARTY = "{party}";
const hrefs = JSON.stringify(
	Object.fromEntries(
		contexts
			.filter((context) => context !== "deal")
			.map((context) => [context, partyMapHref(PARTY, context)]),
	),
);

/** `partyMapHref` for a query that builds its own links. */
export const partyMapUrl = (id: RawBuilder<unknown>) =>
	sql<string>`replace(${hrefs}::jsonb ->> (${partyContext(id)}), ${PARTY}, ${id}::text)`;
