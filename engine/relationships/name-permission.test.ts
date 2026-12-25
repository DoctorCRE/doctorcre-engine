import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { type TestContext, test } from "node:test";
import {
	askScenario,
	centralDay,
	partners,
	permissionVersion,
} from "./ask.test-support.ts";

async function scenario(t: TestContext) {
	const s = await askScenario(t);
	/** Dell's permission, first unusable `lastsFor` days from today. */
	const grant = async (lastsFor: number) => {
		const { connector, target } = await s.pair();
		const opened = await s.asked(connector, target, { to: "dell" });
		const id = randomUUID();
		await s.db.query(`insert into name_permission (id, ask_id, connector_party_id, target_party_id,
				granted_to_user_id, channel, granted_on, expires_on)
			values ('${id}', '${opened.ask_id}', '${connector}', '${target}', '${partners.dell}', 'email',
				${centralDay} + ${lastsFor} - 60, ${centralDay} + ${lastsFor})`);
		return { id, version: permissionVersion(id, await s.day(lastsFor)) };
	};
	const end = (
		{ id, version }: { id: string; version: string },
		as: "used" | "revoked",
		by: "joe" | "dell" = "dell",
	) =>
		s.save({ user: by }, `relationships/name-permission/${id}/end`, {
			idempotency_key: randomUUID(),
			version,
			as,
		});
	const ends = (id: string) =>
		s.row(`select used_at is not null as used, revoked_at is not null as revoked
			from name_permission where id = '${id}'`);
	return { ...s, grant, end, ends };
}
const untouched = { used: false, revoked: false };

test("a name is used or withdrawn once, and never again", async (t) => {
	const { grant, end, ends } = await scenario(t);
	for (const [as, other, result] of [
		["used", "revoked", { used: true, revoked: false }],
		["revoked", "used", { used: false, revoked: true }],
	] as const) {
		const permission = await grant(60);
		const [status, body] = await end(permission, as);
		assert.equal(status, 200, JSON.stringify(body));
		assert.deepEqual(await ends(permission.id), result);
		assert.notEqual(body.version, permission.version);
		const [stale, conflict] = await end(permission, other);
		assert.deepEqual(
			[stale, conflict.error, conflict.current_version],
			[409, "version_conflict", body.version],
		);
		const again = await end(
			{ ...permission, version: String(body.version) },
			other,
		);
		assert.deepEqual([again[0], again[1].error], [409, "permission_ended"], as);
		assert.deepEqual(await ends(permission.id), result);
	}
});

test("the last usable day is the day before it expires", async (t) => {
	const { grant, end, ends } = await scenario(t);
	assert.equal((await end(await grant(1), "used"))[0], 200);
	const over = await grant(0);
	for (const as of ["used", "revoked"] as const) {
		const [status, body] = await end(over, as);
		assert.deepEqual([status, body.error], [409, "permission_ended"]);
	}
	assert.deepEqual(await ends(over.id), untouched);
});

test("two uses at once spend the name once", async (t) => {
	const { grant, end, row } = await scenario(t);
	const { id, version } = await grant(60);
	const results = await Promise.all([
		end({ id, version }, "used"),
		end({ id, version }, "used"),
	]);
	assert.deepEqual(results.map(([status]) => status).sort(), [200, 409]);
	assert.deepEqual(
		await row(`select count(*)::int as uses from change where table_name = 'name_permission'
			and record = jsonb_build_object('id', '${id}'::uuid) and new_value ? 'used_at' and action = 'update'`),
		{ uses: 1 },
	);
});

test("the other partner sees the permission and cannot use it", async (t) => {
	const { grant, end, ends, evidence, day } = await scenario(t);
	const permission = await grant(60);
	for (const [target, by] of [
		[permission, "joe"],
		[{ ...permission, id: randomUUID() }, "dell"],
	] as const) {
		const [status, body] = await end(target, "used", by);
		assert.deepEqual([status, body.error], [404, "not_found"]);
	}
	assert.deepEqual(await ends(permission.id), untouched);
	const [status, seen] = await evidence(`permission:${permission.id}`, "joe");
	assert.equal(status, 200);
	assert.partialDeepStrictEqual(seen, {
		id: `permission:${permission.id}`,
		on: await day(),
		precision: "day",
		trust: "recorded",
		partner: "dell",
		disagreement: null,
	});
	assert.deepEqual(seen.corrections, []);
	const [, own] = await evidence(`permission:${permission.id}`, "dell");
	assert.deepEqual(own.corrections, [
		{
			command: "name-permission-end",
			label: "Record use or withdraw",
			blocked: null,
		},
	]);
	assert.equal((await evidence(`permission:${randomUUID()}`))[0], 404);
});

test("permission evidence names the partner, how it was given and its last day", async (t) => {
	const { db, grant, end, evidence } = await scenario(t);
	const label = async (offset: number) => {
		const { rows } = await db.query<{ day: string }>(
			`select to_char(${centralDay} + ${offset}, 'FMMon FMDD, YYYY') as day`,
		);
		return rows[0]?.day;
	};
	const read = async (id: string) =>
		(await evidence(`permission:${id}`, "dell"))[1];
	const live = await grant(60);
	assert.partialDeepStrictEqual(await read(live.id), {
		sentence: `Dell can use Avery's name with Dr. Tran once, through ${await label(59)}.`,
		provenance: `Avery told Dell by email on ${await label(0)}.`,
	});
	const over = async (id: string, sentence: string) => {
		const { corrections, ...told } = await read(id);
		assert.deepEqual([told.sentence, corrections], [sentence, []]);
	};
	await over(
		(await grant(0)).id,
		`Dell could use Avery's name with Dr. Tran through ${await label(-1)}.`,
	);
	for (const [as, sentence] of [
		["used", "Dell used Avery's name with Dr. Tran."],
		["revoked", "Dell can no longer use Avery's name with Dr. Tran."],
	] as const) {
		const permission = await grant(30);
		await end(permission, as);
		await over(permission.id, sentence);
	}
});
