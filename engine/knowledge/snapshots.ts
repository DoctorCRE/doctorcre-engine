import { type Context, Hono } from "hono";
import { sql, type Transaction } from "kysely";
import {
	type ClientProgressEmail,
	type ClientProgressPortalRelease,
	type ClientProgressPreview,
	dateLabels,
	emptyProgress,
	type ProgressSection,
	progressChanges,
	readUpdate,
	renderUpdate,
} from "../../shared/client-progress.ts";
import type {
	PlaybookSnapshotList,
	PlaybookSnapshotRelease,
} from "../../shared/knowledge.ts";
import { checkFields, isoMillis, Refusal, refuse } from "../answer.ts";
import type { JsonObject } from "../database.d.ts";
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
	const revisions = inputs.map(({ item_id, version }) => ({
		item_id,
		version,
	}));
	return { content, inputs, revisions };
}

const day = new Intl.DateTimeFormat("en-US", {
	month: "short",
	day: "numeric",
	year: "numeric",
	timeZone: "UTC",
});
const dayOf = (date: string) => day.format(new Date(`${date}T00:00:00Z`));
const dateName = (kind: string) => dateLabels[kind] ?? kind;
const progressLine: Record<
	ProgressSection,
	(label: string, date: string | null) => string
> = {
	achievements: (what) => what,
	next_actions: (what, date) => (date ? `${what}, due ${date}` : what),
	open_questions: (kind, date) =>
		`${dateName(kind)} on ${date}: to be confirmed`,
	confirmed_dates: (kind, date) => `${dateName(kind)}: ${date}`,
};

/** Only items a partner already shared with every contact on the deal, and only their client-facing fields. */
async function readProgress(tx: Transaction<DB>, deal: string) {
	const { rows } = await sql<{
		section: ProgressSection;
		label: string;
		due_on: string | null;
	}>`
		select case when s.status = 'done' then 'achievements' else 'next_actions' end as section,
			s.what as label, case when s.status = 'open' then s.due_on::text end as due_on
		from portal_release r join next_step s on (s.id, s.deal_id) = (r.subject_id, r.deal_id)
		where r.deal_id = ${deal} and r.kind = 'next_step' and r.withdrawn_at is null
			and s.status in ('open', 'done')
		union all
		select case when d.status = 'proposed' then 'open_questions' else 'confirmed_dates' end,
			d.kind, d.due_on::text
		from portal_release r join critical_date d on (d.id, d.deal_id) = (r.subject_id, r.deal_id)
		where r.deal_id = ${deal} and r.kind = 'critical_date' and r.withdrawn_at is null
			and d.status in ('proposed', 'open', 'done')
		order by section, due_on nulls last, label
	`.execute(tx);
	const progress = emptyProgress();
	for (const { section, label, due_on } of rows)
		progress[section].push(
			progressLine[section](label, due_on && dayOf(due_on)),
		);
	return progress;
}

/** The contacts who can open a portal release on this deal right now, each with the mailbox they sign in with. */
function readAudience(tx: Transaction<DB>, deal: string) {
	return tx
		.selectFrom("portal_enrollment as enrollment")
		.innerJoin(
			"portal_contact as contact",
			"contact.party_id",
			"enrollment.party_id",
		)
		.select((eb) => [
			"enrollment.party_id",
			eb
				.fn<string>("encode", ["contact.mailbox_digest", sql.lit("hex")])
				.as("mailbox"),
		])
		.where("enrollment.deal_id", "=", deal)
		.where("enrollment.revoked_at", "is", null)
		.where("contact.revoked_at", "is", null)
		.orderBy("enrollment.party_id")
		.execute();
}

/** The client copy as it would read now, bound to its evidence, shared progress and audience. */
async function renderCopy(
	tx: Transaction<DB>,
	reader: string,
	user: string,
	deal: string,
) {
	const plan = await nextPartnerRead(reader, user, (db) =>
		renderSnapshot(db, deal),
	);
	if (plan instanceof Refusal) return plan;
	const progress = await readProgress(tx, deal);
	const audience = await readAudience(tx, deal);
	return {
		content: renderUpdate(progress, plan.content),
		input_hash: sortedHash({ inputs: plan.inputs, progress, audience }),
		revisions: plan.revisions,
		progress,
		plan: plan.content,
	};
}

function lastReleased(tx: Transaction<DB>, deal: string) {
	return tx
		.selectFrom("playbook_snapshot")
		.select((eb) => [
			"id",
			"content",
			"input_hash",
			isoMillis(eb.ref("released_at")).as("released_at"),
		])
		.where("deal_id", "=", deal)
		.where("released_at", "is not", null)
		.orderBy("released_at", "desc")
		.orderBy("id", "desc")
		.executeTakeFirst();
}

type Bound = { content: string; input_hash: string };
/** The approved update already says this, from these same inputs, to these same contacts. */
const sameAsApproved = (last: Bound | undefined, copy: Bound) =>
	last?.content === copy.content && last.input_hash === copy.input_hash;

const notFound = () => new Refusal(404, "not_found");
const noMaterialChange = () => new Refusal(409, "no_material_change");
const previewChanged = () => new Refusal(409, "preview_changed");

type Approved = {
	reader: string;
	user: string;
	deal_id: string;
	snapshot_id: string;
};

/** A channel delivers only an approved copy that still matches its sources and audience. */
async function currentApproved(
	tx: Transaction<DB>,
	{ reader, user, deal_id, snapshot_id }: Approved,
) {
	const saved = await tx
		.selectFrom("playbook_snapshot")
		.select(["content", "input_hash", "released_at"])
		.where("id", "=", snapshot_id)
		.where("deal_id", "=", deal_id)
		.executeTakeFirst();
	if (!saved?.released_at) throw new SaveRefusal(notFound());
	const copy = await renderCopy(tx, reader, user, deal_id);
	if (
		copy instanceof Refusal ||
		copy.content !== saved.content ||
		copy.input_hash !== saved.input_hash
	)
		throw new SaveRefusal(previewChanged());
	return copy;
}

/** Each delivery channel is its own partner confirmation of one exact approved copy. */
async function answerChannel(
	c: Context<DatabaseEnv & NextSaveEnv>,
	verb: string,
	deliver: (tx: Transaction<DB>, approved: Approved) => Promise<JsonObject>,
): Promise<Response> {
	const stamp = c.get("stamp");
	if (!stamp?.user) return refuse(c, partnerOnly());
	const deal_id = c.req.param("deal");
	const snapshot_id = c.req.param("snapshot");
	if (!isUuid(deal_id) || !isUuid(snapshot_id)) return refuse(c, notFound());
	const reader = c.env.DATABASE;
	if (!reader) return refuse(c, new Refusal(503, "database_unavailable"));
	const approved = {
		reader: reader.connectionString,
		user: stamp.user,
		deal_id,
		snapshot_id,
	};
	return answerNextSave(
		c,
		verb,
		(body) => {
			const request = fit(body, saveShape, ["idempotency_key"]);
			return request instanceof Refusal
				? request
				: { ...request, deal_id, snapshot_id };
		},
		(tx) => deliver(tx, approved),
		200,
		undefined,
		{ partnerReceipt: true },
	);
}

const path = "/deals/:deal/playbook-snapshots";
const exactPath = `${path}/:snapshot`;
const saveShape = { idempotency_key: isUuid };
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
				const copy = await renderCopy(
					tx,
					reader.connectionString,
					stamp.user,
					deal_id,
				);
				if (copy instanceof Refusal) throw new SaveRefusal(copy);
				const { content, input_hash, revisions } = copy;
				const last = await lastReleased(tx, deal_id);
				if (sameAsApproved(last, copy))
					throw new SaveRefusal(noMaterialChange());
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
				const previous = readUpdate(last?.content ?? "");
				return {
					snapshot_id: id,
					content,
					since: last?.released_at ?? null,
					changes: progressChanges(previous.progress, copy.progress),
					plan_changed: previous.plan !== copy.plan,
				} satisfies ClientProgressPreview;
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
					.select(["released_at", "content", "input_hash"])
					.where("id", "=", snapshot_id)
					.where("deal_id", "=", deal_id)
					.executeTakeFirst();
				if (!saved) throw new SaveRefusal(notFound());
				if (saved.released_at)
					return { snapshot_id } satisfies PlaybookSnapshotRelease;
				if (sameAsApproved(await lastReleased(tx, deal_id), saved))
					throw new SaveRefusal(noMaterialChange());
				const copy = await renderCopy(
					tx,
					reader.connectionString,
					stamp.user,
					deal_id,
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
				throw new SaveRefusal(previewChanged());
			},
			200,
			undefined,
			{ partnerReceipt: true },
		);
	})
	.post(`${exactPath}/email-draft`, (c) =>
		answerChannel(c, "draft-client-update-email", async (tx, approved) => {
			const copy = await currentApproved(tx, approved);
			return {
				snapshot_id: approved.snapshot_id,
				subject: "Progress update",
				body: copy.content,
			} satisfies ClientProgressEmail;
		}),
	)
	.post(`${exactPath}/portal-release`, (c) =>
		answerChannel(c, "release-client-update", async (tx, approved) => {
			const { deal_id, snapshot_id } = approved;
			// Replacements on one deal queue here, so each revalidates after the previous one has committed.
			await sql`select pg_advisory_xact_lock(hashtextextended('client copy release ' || ${deal_id}::uuid::text, 0))`.execute(
				tx,
			);
			await currentApproved(tx, approved);
			await tx
				.updateTable("portal_release")
				.set({ withdrawn_at: sql`statement_timestamp()` })
				.where("deal_id", "=", deal_id)
				.where("kind", "=", "client_copy")
				.where("withdrawn_at", "is", null)
				.where("subject_id", "<>", snapshot_id)
				.execute();
			const live =
				(await tx
					.selectFrom("portal_release")
					.select("id")
					.where("deal_id", "=", deal_id)
					.where("kind", "=", "client_copy")
					.where("subject_id", "=", snapshot_id)
					.where("withdrawn_at", "is", null)
					.executeTakeFirst()) ??
				(await tx
					.insertInto("portal_release")
					.values({
						deal_id,
						kind: "client_copy",
						subject_id: snapshot_id,
						released_by: sql`knowledge_partner()`,
					})
					.returning("id")
					.executeTakeFirstOrThrow());
			return {
				snapshot_id,
				release_id: live.id,
			} satisfies ClientProgressPortalRelease;
		}),
	)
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
