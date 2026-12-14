import { sql, type Transaction } from "kysely";
import { failureKind } from "../../failure.ts";
import { nextTransaction } from "../../next-connection.ts";
import type { DB } from "../../next-database.d.ts";
import type { WriterEnv } from "../../save.ts";
import { overCeiling, spendFigures } from "./guard.ts";
import {
	type ApprovedVersion,
	adBody,
	adSetBody,
	campaignBody,
	createObject,
	creativeBody,
	findByName,
	type MetaAdsAccess,
	type MetaOutcome,
	matchesApproval,
	matchesCreative,
	readBack,
	readInstagramAccount,
	type SpecialAdCategory,
	setStatus,
	uploadImage,
} from "./meta-ads.ts";
import { moveAd, settleControl } from "./transitions.ts";

const steps = [
	"campaign",
	"ad_set",
	"image",
	"creative",
	"ad",
	"verified",
	"activated",
] as const;
type Step = (typeof steps)[number];
type Handoff = Step | "archived";

const stepActions = {
	campaign: "create:campaign",
	ad_set: "create:ad_set",
	image: "upload:image",
	creative: "create:creative",
	ad: "create:ad",
	verified: "verify",
	activated: "activate",
} as const satisfies Record<Step, string>;
type StepAction = (typeof stepActions)[Step];

export type LaunchAction =
	| "skip"
	| "stop"
	| "fail:flight_passed"
	| "fail:launch_unconfirmed"
	| "claim"
	| StepAction
	| "live";

const unconfirmedAfterMs = 60 * 60_000;
// A step starts only while a minute of the lease remains, and no Graph call starts that could outlive it.
const stepBudgetMs = 60_000;
const pageSize = 20;

export function launchStep({
	status,
	now,
	ends_at,
	claimed_at,
	stop_requested,
	has_image,
	done,
}: {
	status: string;
	now: string;
	ends_at: string;
	claimed_at: string | null;
	stop_requested: boolean;
	has_image: boolean;
	done: readonly string[];
}): LaunchAction {
	if (status !== "approved" && status !== "launching") return "skip";
	if (stop_requested) return "stop";
	const at = Date.parse(now);
	if (at >= Date.parse(ends_at)) return "fail:flight_passed";
	if (status === "approved") return "claim";
	if (claimed_at !== null && at >= Date.parse(claimed_at) + unconfirmedAfterMs)
		return "fail:launch_unconfirmed";
	const next = steps.find(
		(step) => (step !== "image" || has_image) && !done.includes(step),
	);
	return next ? stepActions[next] : "live";
}

export type PaidAdsBindings = WriterEnv["Bindings"] & {
	META_ADS_TOKEN?: string;
	META_AD_ACCOUNT_ID?: string;
	OWN_CLAUDE_RESOURCE?: string;
	POST_MEDIA?: {
		get(key: string): Promise<Pick<R2ObjectBody, "arrayBuffer"> | null>;
	};
};

export function metaAccess(
	env: Pick<PaidAdsBindings, "META_ADS_TOKEN" | "META_AD_ACCOUNT_ID">,
	fetcher: typeof fetch,
): MetaAdsAccess | undefined {
	const { META_ADS_TOKEN: token, META_AD_ACCOUNT_ID: ad_account_id } = env;
	return token && ad_account_id ? { fetcher, token, ad_account_id } : undefined;
}

type LaunchAd = {
	id: string;
	status: string;
	claimed_at: string | null;
	stop_reason: string | null;
	stop_requested: boolean;
	image_document: string | null;
	page_id: string | null;
	message: string;
	code: string;
	done: Partial<Record<Handoff, string>>;
	version: ApprovedVersion & {
		special_ad_category: SpecialAdCategory;
		headline: string;
		call_to_action: "LEARN_MORE" | "CONTACT_US" | "SIGN_UP";
	};
};

async function readLaunchAd(tx: Transaction<DB>, id: string) {
	const {
		rows: [row],
	} = await sql<
		Omit<LaunchAd, "version"> & {
			version: Omit<
				LaunchAd["version"],
				"daily_cap_cents" | "lifetime_cap_cents"
			> & { daily_cap_cents: string; lifetime_cap_cents: string };
		}
	>`
		select a.id, a.status, to_jsonb(a.launch_claimed_at)#>>'{}' as claimed_at,
			stop.id is not null as stop_requested, stop.guard_reason as stop_reason,
			s.platform_account_id as page_id, t.body as message, l.code,
			(select document_id from post_media where post_id = a.post_id order by position limit 1) as image_document,
			(select coalesce(jsonb_object_agg(step, external_id), '{}') from ad_handoff where ad_id = a.id) as done,
			jsonb_build_object(
				'headline', v.headline, 'call_to_action', v.call_to_action,
				'special_ad_category', v.special_ad_category, 'audience', v.audience,
				'placements', to_jsonb(v.placements),
				'starts_at', to_char(v.starts_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"'),
				'ends_at', to_char(v.ends_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"'),
				'daily_cap_cents', v.daily_cap_cents::text,
				'lifetime_cap_cents', v.lifetime_cap_cents::text
			) as version
		from ad a
		join ad_approval ap on ap.ad_id = a.id
		join ad_version v on (v.ad_id, v.version) = (ap.ad_id, ap.version)
		join post p on p.id = a.post_id
		join social_account s on s.id = p.social_account_id
		join post_text t on (t.post_id, t.version) = (v.post_id, v.text_version)
		join tracked_link l on l.ad_id = a.id
		left join ad_control stop on stop.ad_id = a.id and stop.outcome = 'pending' and stop.action = 'stop'
		where a.id = ${id}
	`.execute(tx);
	if (!row) return undefined;
	const { version } = row;
	return {
		...row,
		version: {
			...version,
			daily_cap_cents: Number(version.daily_cap_cents),
			lifetime_cap_cents: Number(version.lifetime_cap_cents),
		},
	} satisfies LaunchAd;
}

function decide(ad: LaunchAd, at: Date) {
	return launchStep({
		status: ad.status,
		now: at.toISOString(),
		ends_at: ad.version.ends_at,
		claimed_at: ad.claimed_at,
		stop_requested: ad.stop_requested,
		has_image: ad.image_document !== null,
		done: Object.keys(ad.done),
	});
}

type StepResult =
	| { kind: "done"; step: Step; external_id: string }
	| { kind: "retry" }
	| { kind: "fail"; reason: string };

function unfinished({
	outcome,
}: {
	outcome: Exclude<MetaOutcome, "ok">;
}): StepResult {
	return outcome === "retry"
		? { kind: "retry" }
		: { kind: "fail", reason: outcome.slice("refused:".length) };
}

async function findOrCreate(
	access: MetaAdsAccess,
	step: "campaign" | "ad_set" | "creative" | "ad",
	edge: "campaigns" | "adsets" | "adcreatives" | "ads",
	body: { name: string },
): Promise<StepResult> {
	// A crash after Meta answered leaves the object behind, so look for it by its exact name first.
	const found = await findByName(access, { edge, name: body.name });
	if (found.outcome !== "ok") return unfinished(found);
	if (found.value.kind === "several")
		return { kind: "fail", reason: "launch_unconfirmed" };
	if (found.value.kind === "one")
		return { kind: "done", step, external_id: found.value.id };
	const created = await createObject(access, { edge, body });
	return created.outcome === "ok"
		? { kind: "done", step, external_id: created.value }
		: unfinished(created);
}

function trackedLink(env: PaidAdsBindings, code: string) {
	// The Engine serves /go/ on the host that serves its own Claude resource.
	const engine = URL.parse(env.OWN_CLAUDE_RESOURCE ?? "");
	if (!engine) throw new Error("Engine origin unavailable");
	return `${engine.origin}/go/${code}`;
}

function handoff(ad: LaunchAd, step: Step) {
	const id = ad.done[step];
	if (!id) throw new Error("Ad handoff missing");
	return id;
}

async function uploadAdImage(
	ad: LaunchAd,
	env: PaidAdsBindings,
	access: MetaAdsAccess,
): Promise<StepResult> {
	const file = ad.image_document
		? await env.POST_MEDIA?.get(ad.image_document)
		: null;
	if (!file) throw new Error("Post media unavailable");
	const bytes = new Uint8Array(await file.arrayBuffer());
	const uploaded = await uploadImage(access, {
		bytes_base64: bytes.toBase64(),
	});
	return uploaded.outcome === "ok"
		? { kind: "done", step: "image", external_id: uploaded.value }
		: unfinished(uploaded);
}

async function createAdCreative(
	ad: LaunchAd,
	env: PaidAdsBindings,
	access: MetaAdsAccess,
): Promise<StepResult> {
	const { page_id } = ad;
	if (!page_id) throw new Error("Facebook Page ID unavailable");
	const instagram = ad.version.placements.includes("instagram")
		? await readInstagramAccount(access, { page_id })
		: ({ outcome: "ok", value: null } as const);
	if (instagram.outcome !== "ok") return unfinished(instagram);
	// The creative is a Page post, so a timed-out create must not publish a second one.
	return findOrCreate(
		access,
		"creative",
		"adcreatives",
		creativeBody({
			ad_id: ad.id,
			page_id,
			instagram_user_id: instagram.value,
			message: ad.message,
			headline: ad.version.headline,
			call_to_action: ad.version.call_to_action,
			link: trackedLink(env, ad.code),
			image_hash: ad.done.image ?? null,
		}),
	);
}

// A creative found by name may be another one with that name, and Meta's copy can change
// before an interrupted activation is retried, so both steps read everything back.
async function mismatch(
	ad: LaunchAd,
	env: PaidAdsBindings,
	access: MetaAdsAccess,
	{ activating }: { activating: boolean },
): Promise<StepResult | null> {
	const read = await readBack(access, {
		campaign_id: handoff(ad, "campaign"),
		ad_set_id: handoff(ad, "ad_set"),
		ad_id: handoff(ad, "ad"),
	});
	if (read.outcome !== "ok") return unfinished(read);
	const { page_id } = ad;
	if (!page_id) throw new Error("Facebook Page ID unavailable");
	const link = trackedLink(env, ad.code);
	const expected = {
		id: handoff(ad, "creative"),
		page_id,
		message: ad.message,
		link,
		image_hash: ad.done.image ?? null,
		headline: ad.version.headline,
		call_to_action: ad.version.call_to_action,
		call_to_action_link: link,
	};
	// A retried activation may find some children already switched on.
	const fields = matchesApproval({
		approved: ad.version,
		read: read.value,
	}).filter((field) => !activating || field !== "status");
	return fields.length ||
		!matchesCreative({ expected, read: read.value.creative })
		? { kind: "fail", reason: "meta_mismatch" }
		: null;
}

async function verifyAd(
	ad: LaunchAd,
	env: PaidAdsBindings,
	access: MetaAdsAccess,
): Promise<StepResult> {
	return (
		(await mismatch(ad, env, access, { activating: false })) ?? {
			kind: "done",
			step: "verified",
			external_id: handoff(ad, "campaign"),
		}
	);
}

// Approval left room under the ceiling, but a stopped ad's late readings can use it up before launch.
async function activateAd(
	connection: string,
	ad: LaunchAd,
	{
		env,
		access,
		at,
	}: { env: PaidAdsBindings; access: MetaAdsAccess; at: Date },
): Promise<StepResult> {
	const [figures] = await nextTransaction(connection, "job", (tx) =>
		spendFigures(tx, at, [ad.id]),
	);
	if (!figures || overCeiling(figures))
		return { kind: "fail", reason: "monthly_ceiling" };
	const changed = await mismatch(ad, env, access, { activating: true });
	if (changed) return changed;
	const campaign_id = handoff(ad, "campaign");
	// The campaign goes last, so nothing delivers until every child is active.
	for (const object_id of [
		handoff(ad, "ad"),
		handoff(ad, "ad_set"),
		campaign_id,
	]) {
		const activated = await setStatus(access, { object_id, status: "ACTIVE" });
		if (activated.outcome !== "ok") return unfinished(activated);
	}
	return { kind: "done", step: "activated", external_id: campaign_id };
}

async function runStep(
	action: StepAction,
	ad: LaunchAd,
	{
		connection,
		env,
		access,
		at,
	}: {
		connection: string;
		env: PaidAdsBindings;
		access: MetaAdsAccess;
		at: Date;
	},
): Promise<StepResult> {
	switch (action) {
		case "create:campaign":
			return findOrCreate(
				access,
				"campaign",
				"campaigns",
				campaignBody({
					ad_id: ad.id,
					lifetime_cap_cents: ad.version.lifetime_cap_cents,
					special_ad_category: ad.version.special_ad_category,
				}),
			);
		case "create:ad_set":
			return findOrCreate(
				access,
				"ad_set",
				"adsets",
				adSetBody({
					ad_id: ad.id,
					campaign_id: handoff(ad, "campaign"),
					version: ad.version,
				}),
			);
		case "upload:image":
			return uploadAdImage(ad, env, access);
		case "create:creative":
			return createAdCreative(ad, env, access);
		case "create:ad":
			return findOrCreate(
				access,
				"ad",
				"ads",
				adBody({
					ad_id: ad.id,
					ad_set_id: handoff(ad, "ad_set"),
					creative_id: handoff(ad, "creative"),
				}),
			);
		case "verify":
			return verifyAd(ad, env, access);
		case "activate":
			return activateAd(connection, ad, { env, access, at });
	}
}

// The claim time is the run's own clock, which launchStep compares; the lease is the database's.
function claim(connection: string, id: string, at: Date) {
	return nextTransaction(connection, "save", (tx) =>
		moveAd(tx, {
			status: "launching",
			launch_claimed_at: sql`coalesce(launch_claimed_at, ${at.toISOString()}::timestamptz)`,
			launch_claimed_until: sql`now() + interval '2 minutes'`,
		})
			.where("id", "=", id)
			.where("status", "in", ["approved", "launching"])
			.where((eb) =>
				eb.or([
					eb("launch_claimed_until", "is", null),
					eb("launch_claimed_until", "<", sql<string>`now()`),
				]),
			)
			.returning(
				sql<number>`(extract(epoch from launch_claimed_until - now()) * 1000)::int`.as(
					"lease_ms",
				),
			)
			.executeTakeFirst(),
	);
}

function recordHandoff(
	tx: Transaction<DB>,
	ad_id: string,
	step: Handoff,
	external_id: string,
) {
	return tx
		.insertInto("ad_handoff")
		.values({ ad_id, step, external_id })
		.onConflict((conflict) => conflict.columns(["ad_id", "step"]).doNothing())
		.execute();
}

function goLive(connection: string, id: string) {
	return nextTransaction(connection, "save", (tx) =>
		moveAd(tx, { status: "live", launch_claimed_until: null })
			.where("id", "=", id)
			.where("status", "=", "launching")
			.execute(),
	);
}

async function finish(
	connection: string,
	access: MetaAdsAccess,
	ad: LaunchAd,
	end: { status: "stopped" | "failed"; reason: string },
) {
	const campaign = ad.done.campaign;
	const archive = campaign && !ad.done.archived;
	if (archive) {
		const archived = await setStatus(access, {
			object_id: campaign,
			status: "ARCHIVED",
		});
		// Nothing changes until Meta confirms; the next minute tries again.
		if (archived.outcome !== "ok") return;
	}
	await nextTransaction(connection, "save", async (tx) => {
		if (archive) await recordHandoff(tx, ad.id, "archived", campaign);
		const moved = await moveAd(tx, {
			...end,
			final_at: sql`now()`,
			launch_claimed_until: null,
		})
			.where("id", "=", ad.id)
			.where("status", "in", ["approved", "launching"])
			.executeTakeFirst();
		if (!moved.numUpdatedRows) return;
		await settleControl(tx, "applied")
			.where("ad_id", "=", ad.id)
			.where("action", "=", "stop")
			.execute();
	});
}

const readAd = (connection: string, id: string) =>
	nextTransaction(connection, "job", (tx) => readLaunchAd(tx, id));

async function advanceLaunch(
	connection: string,
	env: PaidAdsBindings,
	access: MetaAdsAccess,
	ad: LaunchAd,
	at: Date,
	deadline: number,
): Promise<boolean> {
	const action = decide(ad, at);
	if (action === "skip" || action === "claim") return false;
	if (action === "live") {
		await goLive(connection, ad.id);
		return false;
	}
	if (action === "stop") {
		await finish(connection, access, ad, {
			status: "stopped",
			reason: ad.stop_reason ?? "partner_stop",
		});
		return false;
	}
	if (action === "fail:flight_passed" || action === "fail:launch_unconfirmed") {
		await finish(connection, access, ad, {
			status: "failed",
			reason: action.slice("fail:".length),
		});
		return false;
	}
	if (Date.now() > deadline) return false;
	const result = await runStep(action, ad, { connection, env, access, at });
	if (result.kind === "retry") return false;
	if (result.kind === "fail") {
		await finish(connection, access, ad, {
			status: "failed",
			reason: result.reason,
		});
		return false;
	}
	await nextTransaction(connection, "save", (tx) =>
		recordHandoff(tx, ad.id, result.step, result.external_id),
	);
	return true;
}

async function launchAd(
	connection: string,
	env: PaidAdsBindings,
	access: MetaAdsAccess,
	id: string,
	at: Date,
) {
	const candidate = await readAd(connection, id);
	if (!candidate || decide(candidate, at) === "skip") return;
	const lease = await claim(connection, id, at);
	if (!lease) return;
	const until = Date.now() + lease.lease_ms;
	const deadline = until - stepBudgetMs;
	const leased = { ...access, until };
	for (;;) {
		const ad = await readAd(connection, id);
		if (!ad) return;
		const more = await advanceLaunch(connection, env, leased, ad, at, deadline);
		if (!more) return;
	}
}

function candidatePage(
	connection: string,
	after: { created_at: string; id: string } | undefined,
) {
	return nextTransaction(connection, "job", (tx) => {
		const page = tx
			.selectFrom("ad")
			.select(["id", "created_at"])
			.where("status", "in", ["approved", "launching"])
			.orderBy("created_at")
			.orderBy("id")
			.limit(pageSize);
		return (
			after
				? page.where(({ eb, refTuple, tuple }) =>
						eb(
							refTuple("created_at", "id"),
							">",
							tuple(after.created_at, after.id),
						),
					)
				: page
		).execute();
	});
}

async function launchOneAd(
	connection: string,
	env: PaidAdsBindings,
	access: MetaAdsAccess,
	id: string,
	now: Date,
) {
	try {
		await launchAd(connection, env, access, id, now);
	} catch (error) {
		console.warn("Ad launch failed:", {
			ad_id: id,
			error: failureKind(error),
		});
	}
}

export async function runAdLauncher(
	env: PaidAdsBindings,
	at?: Date,
	fetcher: typeof fetch = fetch,
) {
	const connection = env.DATABASE_WRITER?.connectionString;
	const access = metaAccess(env, fetcher);
	if (!connection || !access) return;
	const now = at ?? new Date();
	let after: { created_at: string; id: string } | undefined;
	for (;;) {
		const candidates = await candidatePage(connection, after);
		for (const { id } of candidates)
			await launchOneAd(connection, env, access, id, now);
		if (candidates.length < pageSize) return;
		after = candidates.at(-1);
	}
}
