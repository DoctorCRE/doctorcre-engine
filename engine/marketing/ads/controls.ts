import { type Context, Hono } from "hono";
import { sql, type Transaction } from "kysely";
import { z } from "zod";
import { spendKnown } from "../../../shared/marketing-ads.ts";
import type { JsonObject } from "../../database.d.ts";
import { nextTransaction } from "../../next-connection.ts";
import type { DB } from "../../next-database.d.ts";
import type { NextSaveEnv } from "../../next-door.ts";
import { ACTING_USER, type NextSave, runNextSave } from "../../next-save.ts";
import { DATABASE_UNAVAILABLE } from "../../reader.ts";
import { SaveRefusal } from "../../save.ts";
import { isUuid } from "../../uuid.ts";
import {
	overCeiling,
	type PendingControl,
	type SpendFigures,
	sendControls,
	spendFigures,
	supersedePending,
} from "./guard.ts";
import { metaAccess } from "./launcher.ts";
import { type MetaAdsAccess, setStatus } from "./meta-ads.ts";
import { moveAd, settleControl } from "./transitions.ts";

type ControlsEnv = NextSaveEnv & {
	Bindings: { META_ADS_TOKEN?: string; META_AD_ACCOUNT_ID?: string };
};

const uuid = z
	.string()
	.refine(isUuid)
	.transform((id) => id.toLowerCase());
const controlBody = z.strictObject({
	idempotency_key: uuid,
	action: z.enum(["pause", "resume", "stop"]),
});
const stopAllBody = z.strictObject({ idempotency_key: uuid });

const allowed = {
	pause: ["live"],
	resume: ["paused"],
	stop: ["approved", "launching", "live", "paused"],
} as const;

type Refused =
	| { error: "not_found"; status: 404 }
	| { error: "control_not_allowed"; status: 422; ad_status: string }
	| { error: "not_account_partner"; status: 403 }
	| { error: "meta_ads_unavailable"; status: 503 }
	| { error: "ad_rules"; status: 422; codes: string[] };

class ControlRefusal extends Error {
	readonly refused: Refused;
	constructor(refused: Refused) {
		super(refused.error);
		this.refused = refused;
	}
}

function refusalBody(refused: Refused) {
	switch (refused.error) {
		case "control_not_allowed":
			return { error: refused.error, status: refused.ad_status };
		case "ad_rules":
			return { error: refused.error, codes: refused.codes };
		default:
			return { error: refused.error };
	}
}

async function readJson(c: Context<ControlsEnv>): Promise<unknown> {
	try {
		return JSON.parse(await c.req.text());
	} catch (error) {
		if (!(error instanceof SyntaxError)) throw error;
		return undefined;
	}
}

// The id and body are checked before any binding is read.
async function admit<T>(c: Context<ControlsEnv>, body: z.ZodType<T>) {
	const id = c.req.param("id");
	if (id !== undefined && !isUuid(id))
		return c.json({ error: "not_found" }, 404);
	const parsed = body.safeParse(await readJson(c));
	if (!parsed.success) return c.json({ error: "invalid_control" }, 400);
	const connectionString = c.env?.DATABASE_WRITER?.connectionString;
	if (!connectionString) return c.json(DATABASE_UNAVAILABLE, 503);
	const user = c.get("stamp")?.user;
	if (!user) return c.json({ error: "unauthenticated" }, 422);
	return {
		connectionString,
		user,
		request: parsed.data,
		ad_id: id?.toLowerCase(),
	};
}

type Admitted = { connectionString: string; user: string; ad_id: string };

function controlSave(
	{ user, ad_id }: { user: string; ad_id?: string | undefined },
	args: JsonObject,
): NextSave {
	return {
		stamp: { user },
		verb: "marketing.ad.control",
		args: ad_id ? { ...args, ad_id } : args,
		partnerReceipt: true,
	};
}

async function answered(
	c: Context<ControlsEnv>,
	save: Promise<JsonObject>,
): Promise<JsonObject | Response> {
	try {
		const { replayed: _replayed, ...saved } = await save;
		return saved;
	} catch (error) {
		if (error instanceof ControlRefusal)
			return c.json(refusalBody(error.refused), error.refused.status);
		if (error instanceof SaveRefusal) {
			if (error.refusal.error === "actor_not_provisioned")
				return c.json({ error: "unauthenticated" }, 422);
			return c.json({ error: error.refusal.error }, error.refusal.status);
		}
		throw error;
	}
}

async function lockAd(tx: Transaction<DB>, id: string) {
	const ad = await tx
		.selectFrom("ad")
		.select(["id", "status"])
		.where("id", "=", id)
		.forNoKeyUpdate()
		.executeTakeFirst();
	if (!ad) throw new ControlRefusal({ error: "not_found", status: 404 });
	return ad;
}

function requireStatus(
	ad: { status: string },
	statuses: readonly string[],
): void {
	if (!statuses.includes(ad.status))
		throw new ControlRefusal({
			error: "control_not_allowed",
			status: 422,
			ad_status: ad.status,
		});
}

function askControl(
	tx: Transaction<DB>,
	ad_id: string,
	action: "pause" | "resume" | "stop",
) {
	return tx
		.insertInto("ad_control")
		.values({ ad_id, action, requested_by_user_id: ACTING_USER })
		.returning("id")
		.executeTakeFirstOrThrow();
}

const savedControls = z.array(
	z.object({
		id: z.uuid(),
		ad_id: z.uuid(),
		action: z.enum(["pause", "stop"]),
	}),
);

async function pauseOrStop(
	c: Context<ControlsEnv>,
	admitted: Admitted,
	request: z.infer<typeof controlBody> & { action: "pause" | "stop" },
) {
	const { ad_id } = admitted;
	const { action } = request;
	const save = controlSave(admitted, request);
	const saved = await answered(
		c,
		runNextSave(admitted.connectionString, save, async (tx) => {
			const ad = await lockAd(tx, ad_id);
			requireStatus(ad, allowed[action]);
			await supersedePending(tx, [ad_id]);
			const control = await askControl(tx, ad_id, action);
			await moveAd(
				tx,
				action === "pause"
					? { status: "paused" }
					: {
							status: "stopped",
							reason: "partner_stop",
							final_at: sql`now()`,
						},
			)
				.where("id", "=", ad_id)
				.execute();
			const controls: PendingControl[] = [{ id: control.id, ad_id, action }];
			return {
				ad_id,
				status: action === "pause" ? "paused" : "stopped",
				controls,
			};
		}),
	);
	if (saved instanceof Response) return saved;
	const [control] = savedControls.parse(saved.controls);
	if (!control) throw new Error("Ad control is missing");
	const outcomes = await sendControls(
		admitted.connectionString,
		metaAccess(c.env, fetch),
		[control],
	);
	return c.json(
		{
			ad_id,
			status: saved.status,
			control: outcomes.get(control.id) ?? "pending",
		},
		202,
	);
}

function resumeRefusals(figures: SpendFigures, now: Date) {
	return [
		figures.spend_today_cents >= figures.daily_cap_cents && "daily_cap_reached",
		figures.spend_total_cents >= figures.lifetime_cap_cents &&
			"lifetime_cap_reached",
		overCeiling(figures) && "over_monthly_ceiling",
		now.getTime() >= Date.parse(figures.ends_at) && "flight_ended",
		!spendKnown(figures.measure) && "spend_unavailable",
	].filter((code) => code !== false);
}

// A replayed key skips the save, so the rules are checked again before every ACTIVE.
const resumeState = (connection: string, ad_id: string, control_id: string) =>
	nextTransaction(connection, "job", async (tx) => {
		const state = await tx
			.selectFrom("ad_control as c")
			.leftJoin("ad_handoff as campaign", (join) =>
				join
					.onRef("campaign.ad_id", "=", "c.ad_id")
					.on("campaign.step", "=", "campaign"),
			)
			.select([
				"c.outcome",
				"c.requested_by_user_id",
				"campaign.external_id as campaign_id",
			])
			.where("c.id", "=", control_id)
			.executeTakeFirstOrThrow();
		if (state.outcome !== "pending") return { ...state, codes: [] };
		const now = new Date();
		const [figures] = await spendFigures(tx, now, [ad_id]);
		if (!figures) throw new Error("Ad spend figures are missing");
		return { ...state, codes: resumeRefusals(figures, now) };
	});

async function undoResume(
	connection: string,
	access: MetaAdsAccess,
	{
		ad_id,
		campaign,
		requested_by_user_id,
	}: { ad_id: string; campaign: string; requested_by_user_id: string | null },
) {
	const paused = await setStatus(access, {
		object_id: campaign,
		status: "PAUSED",
	});
	if (paused.outcome === "ok" || !requested_by_user_id) return;
	// The guard resends a pending pause every minute until Meta confirms it.
	await nextTransaction(connection, "save", (tx) =>
		tx
			.insertInto("ad_control")
			.values({
				ad_id,
				action: "pause",
				requested_by_user_id,
			})
			.onConflict((conflict) =>
				conflict.column("ad_id").where("outcome", "=", "pending").doNothing(),
			)
			.execute(),
	);
}

// Resume can start spending, so the ad changes only after Meta confirms, and an
// unclear answer settles refused before undoing so an overlapping replay cannot
// move the ad live after a pause is sent.
async function resumeAtMeta(
	connection: string,
	access: MetaAdsAccess,
	{ ad_id, control_id }: { ad_id: string; control_id: string },
): Promise<{ live: boolean; codes: string[] }> {
	const state = await resumeState(connection, ad_id, control_id);
	const { codes } = state;
	if (state.outcome !== "pending")
		return { live: state.outcome === "applied", codes };
	const campaign = state.campaign_id;
	const activated =
		campaign && !codes.length
			? await setStatus(access, { object_id: campaign, status: "ACTIVE" })
			: undefined;
	if (activated?.outcome === "ok") {
		const live = await nextTransaction(connection, "save", async (tx) => {
			const applied = await settleControl(tx, "applied")
				.where("id", "=", control_id)
				.executeTakeFirst();
			// A replay of the same request may have settled it first.
			if (!applied.numUpdatedRows)
				return (
					(
						await tx
							.selectFrom("ad_control")
							.select("outcome")
							.where("id", "=", control_id)
							.executeTakeFirstOrThrow()
					).outcome === "applied"
				);
			await moveAd(tx, { status: "live" })
				.where("id", "=", ad_id)
				.where("status", "=", "paused")
				.execute();
			return true;
		});
		if (live) return { live, codes };
		if (campaign)
			await undoResume(connection, access, {
				ad_id,
				campaign,
				requested_by_user_id: state.requested_by_user_id,
			});
		return { live, codes };
	}
	const outcome = await nextTransaction(connection, "save", async (tx) => {
		const refused = await settleControl(tx, "refused")
			.where("id", "=", control_id)
			.executeTakeFirst();
		if (refused.numUpdatedRows) return "refused" as const;
		return (
			await tx
				.selectFrom("ad_control")
				.select("outcome")
				.where("id", "=", control_id)
				.executeTakeFirstOrThrow()
		).outcome;
	});
	if (outcome === "applied") return { live: true, codes: [] };
	if (
		outcome === "refused" &&
		campaign &&
		activated &&
		!activated.outcome.startsWith("refused:")
	) {
		await undoResume(connection, access, {
			ad_id,
			campaign,
			requested_by_user_id: state.requested_by_user_id,
		});
	}
	return { live: false, codes };
}

async function resume(
	c: Context<ControlsEnv>,
	admitted: Admitted,
	request: z.infer<typeof controlBody>,
) {
	const { ad_id } = admitted;
	const access = metaAccess(c.env, fetch);
	const save = controlSave(admitted, request);
	const saved = await answered(
		c,
		runNextSave(admitted.connectionString, save, async (tx) => {
			const ad = await lockAd(tx, ad_id);
			requireStatus(ad, allowed.resume);
			const partner = await tx
				.selectFrom("app_user")
				.select("is_account_partner")
				.where("id", "=", ACTING_USER)
				.executeTakeFirstOrThrow();
			if (!partner.is_account_partner)
				throw new ControlRefusal({ error: "not_account_partner", status: 403 });
			if (!access)
				throw new ControlRefusal({
					error: "meta_ads_unavailable",
					status: 503,
				});
			const now = new Date();
			const [figures] = await spendFigures(tx, now, [ad_id]);
			if (!figures)
				throw new ControlRefusal({ error: "not_found", status: 404 });
			const codes = resumeRefusals(figures, now);
			if (codes.length)
				throw new ControlRefusal({ error: "ad_rules", status: 422, codes });
			await supersedePending(tx, [ad_id]);
			const control = await askControl(tx, ad_id, "resume");
			return { ad_id, control_id: control.id };
		}),
	);
	if (saved instanceof Response) return saved;
	if (!access) return c.json({ error: "meta_ads_unavailable" }, 503);
	const { live, codes } = await resumeAtMeta(
		admitted.connectionString,
		access,
		{ ad_id, control_id: z.uuid().parse(saved.control_id) },
	);
	if (live) return c.json({ ad_id, status: "live" }, 200);
	return codes.length
		? c.json(refusalBody({ error: "ad_rules", status: 422, codes }), 422)
		: c.json({ error: "meta_unconfirmed" }, 502);
}

export const adControls = new Hono<ControlsEnv>()
	.post("/marketing/ads/stop-all", async (c) => {
		const admitted = await admit(c, stopAllBody);
		if (admitted instanceof Response) return admitted;
		const save = controlSave(admitted, admitted.request);
		const saved = await answered(
			c,
			runNextSave(admitted.connectionString, save, async (tx) => {
				const stopped = await moveAd(tx, {
					status: "stopped",
					reason: "partner_stop_all",
					final_at: sql`now()`,
				})
					.where("status", "in", allowed.stop)
					.returning("id")
					.execute();
				const ids = stopped.map(({ id }) => id);
				if (!ids.length) return { stopped: 0, controls: [] };
				await supersedePending(tx, ids);
				const controls: PendingControl[] = (
					await tx
						.insertInto("ad_control")
						.values(
							ids.map((ad_id) => ({
								ad_id,
								action: "stop",
								requested_by_user_id: ACTING_USER,
							})),
						)
						.returning(["id", "ad_id"])
						.execute()
				).map(({ id, ad_id }) => ({ id, ad_id, action: "stop" }));
				return { stopped: controls.length, controls };
			}),
		);
		if (saved instanceof Response) return saved;
		const controls = savedControls.parse(saved.controls);
		const outcomes = await sendControls(
			admitted.connectionString,
			metaAccess(c.env, fetch),
			controls,
		);
		const applied = controls.filter(
			({ id }) => outcomes.get(id) === "applied",
		).length;
		return c.json(
			{ stopped: controls.length, pending: controls.length - applied },
			202,
		);
	})
	.post("/marketing/ads/:id/control", async (c) => {
		const admitted = await admit(c, controlBody);
		if (admitted instanceof Response) return admitted;
		const { ad_id, request } = admitted;
		if (!ad_id) return c.json({ error: "not_found" }, 404);
		const target = { ...admitted, ad_id };
		return request.action === "resume"
			? resume(c, target, request)
			: pauseOrStop(c, target, { ...request, action: request.action });
	});
