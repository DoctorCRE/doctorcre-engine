import { Hono } from "hono";
import { sql, type Transaction } from "kysely";
import type {
	PlaybookSnapshot,
	PlaybookSnapshotList,
	PlaybookSnapshotRelease,
} from "../../shared/knowledge.ts";
import { checkFields, isoMillis, Refusal, refuse } from "../answer.ts";
import { readWorkflowGuidance, workflowPlanOf } from "../deals/plan-read.ts";
import { nextPartnerRead } from "../next-connection.ts";
import type { DB } from "../next-database.d.ts";
import { answerNextSave, type NextSaveEnv } from "../next-door.ts";
import type { DatabaseEnv } from "../reader.ts";
import { fit, isUuid } from "../request-shape.ts";
import { SaveRefusal, sortedHash } from "../save.ts";

type Guidance = Awaited<ReturnType<typeof readWorkflowGuidance>>[number];

const measureLabels = new Map([
	["space_per_operatory", "Space per operatory"],
	["asking_rent", "Asking rent"],
	["vacant_area", "Vacancy"],
	["loan_amount", "Loan amount"],
	["loan_term", "Loan term"],
	["ltv", "Loan-to-value"],
	["minimum_dscr", "Minimum debt service coverage ratio"],
	["practice_count", "Practice locations"],
	["population", "Population"],
	["households", "Households"],
	["median_household_income", "Median household income"],
	["age_band_population", "Population by age"],
]);
const unitLabels = new Map([
	["square_feet_per_operatory", "sq ft per operatory"],
	["usd_per_square_foot_per_year", "USD per sq ft per year"],
	["usd", "USD"],
	["months", "months"],
	["people", "people"],
	["households", "households"],
	["practice_locations", "locations"],
	["ratio", "ratio"],
]);
const ageLabels = new Map([
	["0_17", "0–17"],
	["18_34", "18–34"],
	["35_54", "35–54"],
	["55_64", "55–64"],
	["65_plus", "65+"],
]);
const percent = new Intl.NumberFormat("en-US", {
	style: "percent",
	maximumFractionDigits: 8,
});

function renderValue({
	measure,
	unit,
	amount,
	upper_amount,
	ratio,
	age_band,
}: Guidance) {
	const label = measure && measureLabels.get(measure);
	if (!label || !amount) return null;
	const age = age_band && ageLabels.get(age_band);
	const values = upper_amount ? `${amount}–${upper_amount}` : amount;
	const units = unit && unitLabels.get(unit);
	const value =
		ratio !== null
			? percent.format(Number(ratio))
			: unit === "fraction"
				? [amount, upper_amount]
						.flatMap((number) =>
							number === null ? [] : [percent.format(Number(number))],
						)
						.join("–")
				: units
					? `${values} ${units}`
					: values;
	return `${label}${age ? ` (${age})` : ""}: ${value}`;
}

async function renderSnapshot(db: Transaction<DB>, deal: string) {
	const record = await db
		.selectFrom("deal")
		.select((eb) => workflowPlanOf(eb.ref("id")).as("workflow"))
		.where("id", "=", deal)
		.executeTakeFirst();
	if (!record) return new Refusal(404, "not_found");
	const { workflow } = record;
	if (workflow?.state !== "current")
		return new Refusal(409, "playbook_unavailable");

	const sharedItems = new Set(
		(
			await db
				.selectFrom("knowledge_item")
				.select("id")
				.where("private_to_user_id", "is", null)
				.execute()
		).map(({ id }) => id),
	);
	const guidance = await readWorkflowGuidance(db, deal, workflow);
	const workflowEvidence = guidance.find((entry) => entry.kind === "workflow");
	if (!workflowEvidence || !sharedItems.has(workflowEvidence.item_id))
		return new Refusal(409, "playbook_unavailable");

	const values = guidance.flatMap((entry) => {
		if (entry.freshness.stale || !sharedItems.has(entry.item_id)) return [];
		const line = renderValue(entry);
		return line ? [{ entry, line }] : [];
	});
	const byTodo = Map.groupBy(values, ({ entry }) => entry.todo_key);
	const lines = workflow.steps
		.flatMap(({ label, todo_key }) => [
			label,
			...(byTodo.get(todo_key) ?? []).map(({ line }) => `  ${line}`),
		])
		.concat((byTodo.get(null) ?? []).map(({ line }) => line));
	const content = `${lines.join("\n")}\n`;
	const evidence = new Map(
		[workflowEvidence, ...values.map(({ entry }) => entry)].map(
			({ item_id, version, sources, last_checked_on }) => [
				item_id,
				{ item_id, version, sources, last_checked_on },
			],
		),
	);
	const inputs = [...evidence.values()].sort((a, b) =>
		a.item_id.localeCompare(b.item_id),
	);
	const input_hash = sortedHash({ inputs });
	const revisions = inputs.map(({ item_id, version }) => ({
		item_id,
		version,
	}));
	return { content, input_hash, revisions };
}

const path = "/deals/:deal/playbook-snapshots";
const exactPath = `${path}/:snapshot`;
const saveShape = { idempotency_key: isUuid };
const notFound = () => new Refusal(404, "not_found");
const partnerOnly = () => new Refusal(403, "AUTHORIZATION_REFUSED");

export const playbookSnapshots = new Hono<DatabaseEnv & NextSaveEnv>()
	.post(path, async (c): Promise<Response> => {
		const stamp = c.get("stamp");
		if (!stamp?.user) return refuse(c, partnerOnly());
		const deal_id = c.req.param("deal");
		if (!isUuid(deal_id)) return refuse(c, notFound());
		const reader = c.env.DATABASE;
		if (!reader) return refuse(c, new Refusal(503, "database_unavailable"));
		return answerNextSave(
			c,
			"prepare-playbook-snapshot",
			(body) => {
				const request = fit(body, saveShape, ["idempotency_key"]);
				return request instanceof Refusal ? request : { ...request, deal_id };
			},
			async (tx) => {
				const copy = await nextPartnerRead(
					reader.connectionString,
					stamp.user,
					(db) => renderSnapshot(db, deal_id),
				);
				if (copy instanceof Refusal) throw new SaveRefusal(copy);
				const { content, input_hash, revisions } = copy;
				const { id } = await tx
					.insertInto("playbook_snapshot")
					.values({ deal_id, content, input_hash })
					.returning("id")
					.executeTakeFirstOrThrow();
				await tx
					.insertInto("playbook_snapshot_revision")
					.values(
						revisions.map((revision) => ({
							...revision,
							snapshot_id: id,
						})),
					)
					.execute();
				return { snapshot_id: id, content } satisfies PlaybookSnapshot;
			},
			201,
			undefined,
			{ partnerReceipt: true },
		);
	})
	.post(`${exactPath}/release`, async (c): Promise<Response> => {
		const stamp = c.get("stamp");
		if (!stamp?.user) return refuse(c, partnerOnly());
		const deal_id = c.req.param("deal");
		const snapshot_id = c.req.param("snapshot");
		if (!isUuid(deal_id) || !isUuid(snapshot_id)) return refuse(c, notFound());
		const reader = c.env.DATABASE;
		if (!reader) return refuse(c, new Refusal(503, "database_unavailable"));
		return answerNextSave(
			c,
			"release-playbook-snapshot",
			(body) => {
				const request = fit(body, saveShape, ["idempotency_key"]);
				return request instanceof Refusal
					? request
					: { ...request, deal_id, snapshot_id };
			},
			async (tx) => {
				const saved = await tx
					.selectFrom("playbook_snapshot")
					.select("released_at")
					.where("id", "=", snapshot_id)
					.where("deal_id", "=", deal_id)
					.executeTakeFirst();
				if (!saved) throw new SaveRefusal(notFound());
				if (saved.released_at)
					return { snapshot_id } satisfies PlaybookSnapshotRelease;
				const copy = await nextPartnerRead(
					reader.connectionString,
					stamp.user,
					(db) => renderSnapshot(db, deal_id),
				);
				if (!(copy instanceof Refusal)) {
					const {
						rows: [result],
					} = await sql<{ released: boolean }>`
					select release_playbook_snapshot(${deal_id}::uuid, ${snapshot_id}::uuid, ${copy.content}, ${copy.input_hash}) as released
				`.execute(tx);
					if (result?.released)
						return { snapshot_id } satisfies PlaybookSnapshotRelease;
				}
				throw new SaveRefusal(new Refusal(409, "preview_changed"));
			},
			200,
			undefined,
			{ partnerReceipt: true },
		);
	})
	.get(path, async (c): Promise<Response> => {
		const stamp = c.get("stamp");
		if (!stamp?.user) return refuse(c, partnerOnly());
		const deal = c.req.param("deal");
		if (!isUuid(deal)) return refuse(c, notFound());
		const invalid = checkFields(new URL(c.req.url).searchParams, []);
		if (invalid) return refuse(c, invalid);
		const reader = c.env.DATABASE;
		if (!reader) return refuse(c, new Refusal(503, "database_unavailable"));
		try {
			const snapshots = await nextPartnerRead(
				reader.connectionString,
				stamp.user,
				async (db) => {
					const visibleDeal = await db
						.selectFrom("deal")
						.select("id")
						.where("id", "=", deal)
						.executeTakeFirst();
					if (!visibleDeal) return;
					return db
						.selectFrom("playbook_snapshot as snapshot")
						.innerJoin(
							"app_user as releaser",
							"releaser.id",
							"snapshot.released_by_user_id",
						)
						.select((eb) => [
							"snapshot.id as snapshot_id",
							isoMillis(eb.ref("snapshot.released_at")).as("released_at"),
							"releaser.slug as released_by",
						])
						.where("snapshot.deal_id", "=", visibleDeal.id)
						.where("snapshot.released_at", "is not", null)
						.orderBy("snapshot.released_at", "desc")
						.orderBy("snapshot.id", "desc")
						.execute();
				},
			);
			if (!snapshots) return refuse(c, notFound());
			return c.json({ snapshots } satisfies PlaybookSnapshotList, 200, {
				"Cache-Control": "no-store",
			});
		} catch {
			return refuse(c, new Refusal(503, "database_unavailable"));
		}
	})
	.get(exactPath, async (c): Promise<Response> => {
		const stamp = c.get("stamp");
		if (!stamp?.user) return refuse(c, partnerOnly());
		const deal = c.req.param("deal");
		const snapshot = c.req.param("snapshot");
		if (!isUuid(deal) || !isUuid(snapshot)) return refuse(c, notFound());
		const invalid = checkFields(new URL(c.req.url).searchParams, []);
		if (invalid) return refuse(c, invalid);
		if (!c.env.DATABASE)
			return refuse(c, new Refusal(503, "database_unavailable"));
		try {
			const saved = await nextPartnerRead(
				c.env.DATABASE.connectionString,
				stamp.user,
				(db) =>
					db
						.selectFrom("playbook_snapshot")
						.select("content")
						.where("deal_id", "=", deal)
						.where("id", "=", snapshot)
						.where("released_at", "is not", null)
						.executeTakeFirst(),
			);
			if (!saved) return refuse(c, notFound());
			return c.body(saved.content, 200, {
				"Cache-Control": "no-store",
				"Content-Type": "text/plain; charset=utf-8",
				"Content-Disposition": 'attachment; filename="playbook.txt"',
			});
		} catch {
			return refuse(c, new Refusal(503, "database_unavailable"));
		}
	});
