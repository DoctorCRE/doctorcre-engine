import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { TestContext } from "node:test";
import type { Transaction } from "kysely";
import type { AskBasis } from "../../shared/relationships-intro.ts";
import { nextPartnerRead } from "../next-connection.ts";
import type { DB } from "../next-database.d.ts";
import { sortedHash } from "../save.ts";
import { doorTest } from "../test-door.ts";

export const partners = { joe: randomUUID(), dell: randomUUID() } as const;
type Slug = keyof typeof partners;
export const centralDay = "(now() at time zone 'America/Chicago')::date";

/** The versions the introduction decision sends, spelled out so a change to either side shows. */
export const askVersion = (
	connector: string,
	target: string,
	seen: {
		open_ask_id?: string;
		held_party_id?: string;
		basis?: AskBasis;
		link?: {
			id: string;
			ended_on?: string;
			recipient_user_id?: string;
		};
	} = {},
) =>
	sortedHash({
		kind: "connector_ask",
		connector_party_id: connector,
		target_party_id: target,
		held_party_id: seen.held_party_id ?? null,
		open_ask_id: seen.open_ask_id ?? null,
		basis: seen.basis ?? "roster",
		party_link_id: seen.link?.id ?? null,
		party_link_ended_on: seen.link?.ended_on ?? null,
		party_link_recipient_user_id: seen.link?.recipient_user_id ?? null,
	});
export const permissionVersion = (id: string, expires_on: string) =>
	sortedHash({
		kind: "name_permission",
		id,
		used_at: null,
		revoked_at: null,
		expires_on,
	});

export type Asked = { ask_id: string; next_step_id: string; version: string };

export async function askScenario(t: TestContext) {
	const door = doorTest();
	await door.setup();
	t.after(door.cleanup);
	const { db, save } = door;
	await db.query(`set engine.job = 'old_system';
		insert into party (id, kind, name) values
			('${partners.joe}', 'person', 'Example Joe'), ('${partners.dell}', 'person', 'Example Dell');
		insert into app_user (id, slug, is_account_partner) values
			('${partners.joe}', 'joe', true), ('${partners.dell}', 'dell', true);
		insert into how_found (slug, label) values ('example', 'Example');
		insert into role (slug, label) values ('client', 'Client'), ('vendor', 'Vendor'), ('lead', 'Lead');
		insert into stage (role, slug, label) values ('lead', 'new', 'New')`);

	const row = async (query: string): Promise<Record<string, unknown>> => {
		const { rows } = await db.query<Record<string, unknown>>(query);
		assert.equal(rows.length, 1, query);
		return rows[0] ?? {};
	};
	const day = async (offset = 0) =>
		String((await row(`select (${centralDay} + ${offset})::text as day`)).day);
	const party = async (name: string) => {
		const id = randomUUID();
		await db.query(
			`insert into party (id, kind, name, how_found) values ('${id}', 'person', '${name}', 'example')`,
		);
		return id;
	};
	const pair = async () => ({
		connector: await party("Avery"),
		target: await party("Dr. Tran"),
	});
	const ask = (
		connector: string,
		target: string,
		{
			by = "joe",
			to = by,
			basis = "roster",
			version = askVersion(connector, target),
			...fields
		}: {
			by?: Slug;
			to?: Slug;
			basis?: AskBasis;
			version?: string;
			party_link_id?: string;
			assigned_to_user_id?: string;
		} = {},
	) =>
		save({ user: by }, "relationships/ask", {
			idempotency_key: randomUUID(),
			connector_party_id: connector,
			target_party_id: target,
			assigned_to_user_id: partners[to],
			basis,
			version,
			...fields,
		});
	const asked = async (...args: Parameters<typeof ask>): Promise<Asked> => {
		const [status, body] = await ask(...args);
		assert.equal(status, 200, JSON.stringify(body));
		return body as Asked;
	};
	const answer = (
		{ ask_id, version }: Pick<Asked, "ask_id" | "version">,
		fields: object,
		by: Slug = "joe",
	) =>
		save({ user: by }, `relationships/ask/${ask_id}/response`, {
			idempotency_key: randomUUID(),
			version,
			...fields,
		});
	const evidence = async (id: string, by: Slug = "joe") => {
		const response = await door.request(
			{ user: by },
			`relationships/evidence/${id}`,
			{ method: "GET" },
		);
		const body: Record<string, unknown> = await response.json();
		return [response.status, body] as const;
	};
	const read = <T>(work: (tx: Transaction<DB>) => Promise<T>, by: Slug) =>
		nextPartnerRead(door.readerUrl, by, work);
	return {
		...door,
		row,
		day,
		party,
		pair,
		ask,
		asked,
		answer,
		evidence,
		read,
	};
}
