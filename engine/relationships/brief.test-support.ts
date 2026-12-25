import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { TestContext } from "node:test";
import { refBody } from "../../shared/relationships-ref.ts";
import { Refusal } from "../answer.ts";
import { nextPartnerRead } from "../next-connection.ts";
import { doorTest } from "../test-door.ts";
import { readCallBrief } from "./brief.ts";

export const partners = { joe: randomUUID(), dell: randomUUID() } as const;
type Slug = keyof typeof partners;
const callBrief = refBody.pick({
	brief: true,
	outcomes: true,
	outcome_version: true,
	off_system_version: true,
});

export async function briefScenario(t: TestContext) {
	const door = doorTest();
	await door.setup();
	t.after(door.cleanup);
	const { db } = door;
	const seed = (statement: string) => db.query(statement);
	await seed(`set engine.job = 'old_system';
		insert into party (id, kind, name) values
			('${partners.joe}', 'person', 'Example Joe'), ('${partners.dell}', 'person', 'Example Dell');
		insert into app_user (id, slug, is_account_partner) values
			('${partners.joe}', 'joe', true), ('${partners.dell}', 'dell', true);
		insert into how_found (slug, label) values ('example', 'Example');
		insert into role (slug, label) values ('client', 'Client'), ('vendor', 'Vendor');
		insert into phase (slug, label) values ('research', 'Research'), ('closed', 'Closed'), ('dead', 'Dead');
		reset engine.job;
		set engine.user_id = '${partners.joe}'`);

	const rows = async (query: string) =>
		(await db.query<Record<string, unknown>>(query)).rows;
	const party = async (name: string, role?: "vendor" | "client") => {
		const id = randomUUID();
		await seed(
			`insert into party (id, kind, name, how_found) values ('${id}', 'person', '${name}', 'example')`,
		);
		if (role)
			await seed(
				`insert into party_role (party_id, role) values ('${id}', '${role}')`,
			);
		return id;
	};
	/** A deal opened at noon Central on `opened` that `source` is credited with. */
	const referral = async (
		source: string,
		{
			name = "Example Office",
			opened = "2026-03-02",
			ended,
		}: {
			name?: string;
			opened?: string;
			ended?: { phase: "closed" | "dead"; on: string };
		} = {},
	) => {
		const deal = randomUUID();
		const client = await party("Dr. Tran", "client");
		await seed(`insert into deal (id, name, owner_user_id, created_at)
				values ('${deal}', '${name}', '${partners.joe}', '${opened} 18:00Z');
			insert into deal_party (deal_id, party_id, role) values ('${deal}', '${client}', 'client');
			insert into deal_origin (deal_id, kind, client_party_id, source_party_id)
				values ('${deal}', 'referred', '${client}', '${source}');
			insert into deal_phase_change (deal_id, phase, happened_at) values ('${deal}', 'research', '${opened} 18:00Z');`);
		if (ended)
			await seed(`insert into deal_phase_change (deal_id, phase, happened_at, reason)
				values ('${deal}', '${ended.phase}', '${ended.on} 18:00Z', 'Example reason')`);
		return { deal, client };
	};
	const introduction = async (
		vendor: string,
		introduced: string,
		{
			on = null,
			by = "vendor",
		}: { on?: string | null; by?: "vendor" | "team" } = {},
	) => {
		const id = randomUUID();
		await seed(`insert into introduction (id, vendor_id, introduced_party_id, made_by, introduced_by_user_id, introduced_on)
			values ('${id}', '${vendor}', '${introduced}', '${by}',
				${by === "team" ? `'${partners.dell}'` : "null"}, ${on ? `'${on}'` : "null"})`);
		return id;
	};
	const offer = async (source: string, about: string, on: string | null) => {
		const id = randomUUID();
		await seed(`insert into party_link (id, kind, party_id, other_party_id, started_on)
			values ('${id}', 'can_introduce', '${source}', '${about}', ${on ? `'${on}'` : "null"})`);
		return id;
	};
	const call = async (about: string, at: string) => {
		const id = randomUUID();
		await seed(`insert into activity (id, kind, happened_at, reached) values ('${id}', 'call', '${at}', true);
			insert into activity_about (activity_id, party_id) values ('${id}', '${about}');`);
		return id;
	};

	const read = (id: string, by: Slug = "joe") =>
		nextPartnerRead(door.readerUrl, by, (tx) =>
			readCallBrief(tx, { kind: "party", id, context: "vendor" }),
		);
	const brief = async (id: string, by?: Slug) => {
		const answer = await read(id, by);
		assert.ok(!(answer instanceof Refusal));
		return callBrief.parse(answer);
	};
	const saying = async (id: string) =>
		(await brief(id)).brief.lines.map(({ kind }) => kind);
	const post = (path: "outcome" | "off-system", fields: object, by: Slug) =>
		door.save({ user: by }, `relationships/${path}`, {
			idempotency_key: randomUUID(),
			...fields,
		});
	/** Saves what a chip carries, from the version the brief shows unless `fields` names one. */
	const outcome = async (
		party_id: string,
		answer: object,
		fields: object = {},
		by: Slug = "joe",
	) =>
		post(
			"outcome",
			{
				party_id,
				version: (await brief(party_id)).outcome_version,
				happened_on: "2026-12-24",
				...answer,
				...fields,
			},
			by,
		);
	const offSystem = async (
		party_id: string,
		off_system: boolean,
		fields: object = {},
	) =>
		post(
			"off-system",
			{
				party_id,
				off_system,
				version: (await brief(party_id)).off_system_version ?? "0".repeat(64),
				...fields,
			},
			"joe",
		);
	return {
		...door,
		seed,
		rows,
		party,
		referral,
		introduction,
		offer,
		call,
		read,
		brief,
		saying,
		outcome,
		offSystem,
	};
}
