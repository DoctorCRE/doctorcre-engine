import { Hono } from "hono";
import { sql } from "kysely";
import type { StepPurpose } from "../../shared/deals.ts";
import { PARTNERS } from "../../shared/directory.ts";
import {
	RELATIONSHIP_NETWORK_CONTRACT,
	type RelationshipNetwork,
} from "../../shared/relationships.ts";
import { Refusal, refuse } from "../answer.ts";
import { BusinessRefusal, refusalOf } from "../clients/read.ts";
import { checkInWording } from "../home-steps.ts";
import { nextPartnerRead, nextTransaction } from "../next-connection.ts";
import { answerNextSave, type NextSaveEnv } from "../next-door.ts";
import { stampNextSave } from "../next-save.ts";
import { readOldRecordNames } from "../old-record-names.ts";
import { type DatabaseEnv, readSnapshot } from "../reader.ts";
import { isOneOf, isUuid } from "../request-shape.ts";
import { SaveRefusal } from "../save.ts";
import { selectStepsWithOrigin } from "../step-origin.ts";
import { projectNetwork, readNetwork } from "./network.ts";
import { readNextNetwork } from "./next-network.ts";
import {
	confirmFiledIntroduction,
	filedIntroductionConfirmation,
	isIntroductionRecord,
	readFiledIntroductions,
} from "./next-network-introductions.ts";

export const relationships = new Hono<
	DatabaseEnv & { Bindings: { RELATIONSHIPS_READ_SCHEMA?: string } }
>();

export const relationshipMailIntroductions = new Hono<NextSaveEnv>()
	.get("/relationships/mail-introductions", async (c) => {
		c.header("Cache-Control", "private, no-store");
		const record = c.req.query("record");
		if (!isIntroductionRecord(record))
			return refuse(c, new Refusal(400, "invalid_field_value"));
		const database = c.env.DATABASE_WRITER;
		if (!database) return refuse(c, new Refusal(503, "database_unavailable"));
		try {
			return c.json(
				await nextTransaction(database.connectionString, "job", async (tx) => {
					await stampNextSave(tx, c.get("stamp"));
					return readFiledIntroductions(tx, record.toLowerCase());
				}),
			);
		} catch (error) {
			return refuse(
				c,
				error instanceof SaveRefusal
					? error.refusal
					: new Refusal(503, "database_unavailable"),
			);
		}
	})
	.post("/relationships/mail-introductions/:id/confirm", async (c) => {
		const id = c.req.param("id");
		if (!isUuid(id)) return refuse(c, new Refusal(404, "not_found"));
		return answerNextSave(
			c,
			"confirm-filed-introduction",
			(body) => {
				const parsed = filedIntroductionConfirmation.safeParse(body).data;
				return parsed
					? { ...parsed, id }
					: new Refusal(400, "invalid_field_value");
			},
			confirmFiledIntroduction,
		);
	});

// The old door checks the partner before the query.
relationships.get("/relationships", async (c) => {
	const database = c.env.DATABASE;
	const params = new URL(c.req.url).searchParams;
	try {
		if (!database)
			throw new BusinessRefusal({ error: "DEPENDENCY_UNAVAILABLE" });
		const partner = c.get("partner").slug;
		if (!isOneOf(PARTNERS, partner))
			throw new BusinessRefusal({ error: "AUTHORIZATION_REFUSED" });
		const fromNext = c.env.RELATIONSHIPS_READ_SCHEMA === "next";
		const step = params.get("step");
		const activity = params.get("activity");
		const focus = step ?? activity;
		if (
			params.get("contract") !== RELATIONSHIP_NETWORK_CONTRACT ||
			[...params].length !== (focus === null ? 1 : 2) ||
			(focus !== null && (!fromNext || !isUuid(focus)))
		)
			throw new BusinessRefusal({ error: "QUERY_INVALID" });
		if (fromNext) {
			return await nextPartnerRead(
				database.connectionString,
				partner,
				async (db, userId) => {
					const snapshot = await readNextNetwork(db);
					const focusedActivity =
						activity !== null && userId
							? await db
									.selectFrom("activity as a")
									.innerJoin(
										"activity_about as link",
										"link.activity_id",
										"a.id",
									)
									.leftJoin("party as author", (join) =>
										join.on((eb) =>
											eb(
												"author.id",
												"=",
												eb.fn.coalesce(
													"a.from_party_id",
													"a.changed_by_user_id",
												),
											),
										),
									)
									.select([
										"a.id",
										"a.kind",
										"a.summary",
										"a.happened_at as occurred_at",
										"author.name as author_name",
										"link.party_id",
									])
									.where("a.id", "=", activity)
									.where("a.kind", "=", "note")
									.where("link.party_id", "is not", null)
									.orderBy("link.party_id")
									.executeTakeFirst()
							: undefined;
					const focusedStep =
						step === null
							? undefined
							: await selectStepsWithOrigin(db)
									.innerJoin(
										"app_user as owner",
										"owner.id",
										"s.owner_party_id",
									)
									.select([
										"s.id",
										"s.party_id",
										"s.what",
										"s.status",
										"s.due_on",
										"s.repeat_cadence",
										// The next_step_purpose check holds the value to these four.
										sql<StepPurpose | null>`s.purpose`.as("purpose"),
										sql<number>`coalesce((select max(c.id) from change c where c.table_name = 'next_step'
											and c.record = jsonb_build_object('id', s.id)), 0)::float8`.as(
											"change_id",
										),
									])
									.where("s.id", "=", step)
									.where("owner.slug", "=", partner)
									.where("s.party_id", "is not", null)
									.where("s.status", "in", ["open", "done"])
									.executeTakeFirst();
					const names = await readOldRecordNames(db, [
						focusedStep?.what ?? null,
					]);
					return c.json({
						...projectNetwork(snapshot, new Date()),
						can_request_introductions: false,
						...(activity !== null && {
							focused_activity: focusedActivity ?? null,
						}),
						...(step !== null && {
							focused_step: focusedStep
								? {
										...focusedStep,
										what: checkInWording(focusedStep.what, names),
									}
								: null,
						}),
					} satisfies RelationshipNetwork);
				},
			);
		}
		const snapshot = await readSnapshot(database.connectionString, readNetwork);
		// The old clock is read after the query.
		return c.json(projectNetwork(snapshot, new Date()));
	} catch (error) {
		const refusal = refusalOf(error);
		return c.json(refusal.body, refusal.status);
	}
});
