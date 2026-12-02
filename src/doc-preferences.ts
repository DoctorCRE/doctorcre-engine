import { type Context, Hono } from "hono";
import { sql, type Transaction } from "kysely";
import { z } from "zod";
import { Refusal, refuse } from "./answer.ts";
import { failureKind } from "./failure.ts";
import { nextTransaction } from "./next-connection.ts";
import type { DB } from "./next-database.d.ts";
import { answerNextSave, type NextSaveEnv, userStamp } from "./next-door.ts";
import { ACTING_USER, stampNextSave } from "./next-save.ts";
import type { PartnerSessionEnv } from "./partner-session.ts";
import { fit, isUuid, orNull } from "./request-shape.ts";
import { SaveRefusal } from "./save.ts";

export const DEFAULT_SWEEP_SLOTS = ["08:00", "12:30", "16:30"] as const;

export const isNotificationClock = (value: unknown): value is string =>
	typeof value === "string" && /^([01]\d|2[0-3]):[0-5]\d$/.test(value);

export function isSweepSlots(value: unknown): value is string[] {
	return (
		Array.isArray(value) &&
		value.length > 0 &&
		value.length <= 24 * 60 &&
		value.every(isNotificationClock) &&
		new Set(value).size === value.length
	);
}

type DocPreference = {
	key: z.infer<typeof preferenceProposal>["key"];
	label: string;
	scope: "personal" | "team";
	value: string;
	default_value: string;
	options: { value: string; label: string }[];
	saved: boolean;
	updated_at: string | null;
};

async function readDocPreferences(tx: Transaction<DB>) {
	const { rows } = await sql<DocPreference>`
		select k.key, k.label, k.scope, coalesce(p.value, k.default_value) as value,
			k.default_value, p.value is not null as saved, to_jsonb(p.updated_at) #>> '{}' as updated_at,
			(select jsonb_agg(jsonb_build_object('value', o.value, 'label', o.label) order by o.position)
				from doc_preference_option o where o.key = k.key) as options
		from doc_preference_key k left join doc_preference p on p.key = k.key
			and (p.owner_user_id is null or p.owner_user_id = ${ACTING_USER})
		order by k.key
	`.execute(tx);
	return rows;
}

async function preferenceStorage(tx: Transaction<DB>) {
	const {
		rows: [storage],
	} = await sql<{ installed: boolean }>`
		select to_regclass('next.doc_preference_key') is not null as installed
	`.execute(tx);
	return storage?.installed;
}

export async function readDocClaimPreferences(tx: Transaction<DB>) {
	if (!(await preferenceStorage(tx))) return [];
	const { rows } = await sql<{
		key: string;
		label: string;
		scope: DocPreference["scope"];
		value: string;
		value_label: string;
	}>`
		select k.key, k.label, k.scope, o.value, o.label as value_label
		from doc_preference_key k left join doc_preference p on p.key = k.key
			and (p.owner_user_id is null or p.owner_user_id = ${ACTING_USER})
		join doc_preference_option o on o.key = k.key
			and o.value = coalesce(p.value, k.default_value)
		order by k.key
	`.execute(tx);
	return rows;
}

const preferenceName = "(draft length|deal comparison format)";
const preferenceOwner = "(?:(?:my|our|the|the team['’]s) )?";
const remember = new RegExp(
	`^(?:please )?remember (?:that )?${preferenceOwner}${preferenceName} (?:as |is |should be )?(.+)$`,
	"i",
);
const rememberValueFirst = new RegExp(
	`^(?:please )?remember (.+) as ${preferenceOwner}${preferenceName}$`,
	"i",
);
const forget = new RegExp(
	`^(?:please )?(?:forget|reset) (?:(?:my|our|the) )?${preferenceName}$`,
	"i",
);
const preferDrafts =
	/^(?:please )?remember (?:that )?i prefer (short|standard|detailed) (?:email )?(?:drafts|replies)$/i;

const preferenceProposal = z.object({
	kind: z.literal("preference"),
	key: z.enum(["draft_length", "deal_comparison_format"]),
	label: z.string(),
	scope: z.enum(["personal", "team"]),
	value: z.string().nullable(),
	value_label: z.string(),
});
export const preferenceAnswer = z.object({ proposal: preferenceProposal });

export async function proposeDocPreference(
	tx: Transaction<DB>,
	question: string,
) {
	const request = question.replace(/[.!]$/, "");
	const named = remember.exec(request);
	const valueFirst = rememberValueFirst.exec(request);
	const removal = forget.exec(request);
	const draft = preferDrafts.exec(request);
	const name =
		named?.[1] ?? valueFirst?.[2] ?? removal?.[1] ?? (draft && "draft length");
	if (!name || !(await preferenceStorage(tx))) return null;

	const preferences = await readDocPreferences(tx);
	const definition = preferences.find(
		({ label }) => label.toLowerCase() === name.toLowerCase(),
	);
	const choice = named?.[2] ?? valueFirst?.[1] ?? draft?.[1];
	const option = definition?.options.find(({ value, label }) =>
		removal
			? value === definition.default_value
			: label.toLowerCase() === choice?.toLowerCase(),
	);
	if (!definition || !option)
		return {
			kind: "refusal",
			text: definition
				? `Choose ${definition.options.map(({ label }) => label).join(", ")} for ${definition.label.toLowerCase()}.`
				: "That preference is unavailable.",
			sources: [],
			proposal: null,
		};
	return {
		kind: "answer",
		text: "Confirm to change your Doc preference.",
		sources: [],
		proposal: {
			kind: "preference",
			key: definition.key,
			label: definition.label,
			scope: definition.scope,
			value: removal ? null : option.value,
			value_label: option.label,
		} satisfies z.infer<typeof preferenceProposal>,
	};
}

async function listDocPreferences<T>(
	c: Context<PartnerSessionEnv & NextSaveEnv>,
	read: (tx: Transaction<DB>) => Promise<T>,
) {
	const writer = c.env.DATABASE_WRITER;
	if (!writer) return refuse(c, new Refusal(503, "database_unavailable"));
	try {
		const preferences = await nextTransaction(
			writer.connectionString,
			"job",
			async (tx) => {
				await stampNextSave(tx, { user: c.get("partner").slug });
				return read(tx);
			},
		);
		return c.json({ preferences });
	} catch (error) {
		if (error instanceof SaveRefusal) return refuse(c, error.refusal);
		console.warn("Doc preference read failed:", failureKind(error));
		return refuse(c, new Refusal(503, "database_unavailable"));
	}
}

const isCode = (value: unknown): value is string =>
	typeof value === "string" && /^[a-z][a-z_]{0,63}$/.test(value);
const edit = { idempotency_key: isUuid, key: isCode, value: orNull(isCode) };

export async function writeDocPreference(
	tx: Transaction<DB>,
	{ key, value }: { key: string; value: string | null },
) {
	const {
		rows: [definition],
	} = await sql<{ scope: DocPreference["scope"]; allowed: boolean }>`
		select k.scope, exists (
			select from doc_preference_option o where o.key = k.key and o.value = ${value}
		) as allowed from doc_preference_key k where k.key = ${key}
	`.execute(tx);
	if (!definition || (value !== null && !definition.allowed))
		throw new SaveRefusal(
			new Refusal(400, "invalid_field_value", {
				fields: [definition ? "value" : "key"],
			}),
		);

	const owner = definition.scope === "personal" ? ACTING_USER : sql`null::uuid`;
	if (value === null) {
		await sql`delete from doc_preference where key = ${key}
			and owner_user_id is not distinct from ${owner}`.execute(tx);
	} else {
		await sql`insert into doc_preference (key, scope, owner_user_id, value)
			values (${key}, ${definition.scope}, ${owner}, ${value})
			on conflict (key, owner_user_id) do update
			set value = excluded.value, updated_at = excluded.updated_at,
				changed_by_user_id = excluded.changed_by_user_id
			where doc_preference.value <> excluded.value`.execute(tx);
	}
}

function saveDocPreference(c: Context<NextSaveEnv>) {
	return answerNextSave(
		c,
		"doc-preference",
		(body) => fit(body, edit, ["idempotency_key", "key", "value"]),
		async (tx, change) => {
			await writeDocPreference(tx, change);
			return { ok: true };
		},
	);
}

const actionChoice = z.enum(["current_rules", "always_ask"]);
const configurableAction = z.enum(["filing", "next_step"]);
const actionEdit = z.strictObject({
	action_kind: configurableAction,
	choice: actionChoice.nullable(),
});
type ActionKind = z.infer<typeof configurableAction> | "send_email";
type ActionPreference = {
	action_kind: ActionKind;
	choice: z.infer<typeof actionChoice>;
	locked: boolean;
	fixed: boolean;
};
const emailAction = {
	action_kind: "send_email",
	choice: "always_ask",
	locked: false,
	fixed: true,
} satisfies ActionPreference;

const effectiveDocActions = sql`
	select a.action_kind, coalesce(a.locked_choice, p.choice, 'current_rules') as choice,
		a.locked_choice is not null as locked, false as fixed
	from doc_action_policy a left join doc_action_preference p on p.action_kind = a.action_kind
		and p.owner_user_id = ${ACTING_USER}`;

export async function readDocActionPreferences(tx: Transaction<DB>) {
	const { rows } = await sql<ActionPreference>`
		${effectiveDocActions} order by a.action_kind
	`.execute(tx);
	return [...rows, emailAction];
}

export async function docActionAsks(
	tx: Transaction<DB>,
	action: ActionKind,
	currentRulesAsk: boolean,
) {
	if (action === "send_email" || currentRulesAsk) return true;
	const {
		rows: [storage],
	} = await sql<{ installed: boolean }>`
		select to_regclass('next.doc_action_policy') is not null as installed
	`.execute(tx);
	if (!storage?.installed) return false;
	const {
		rows: [policy],
	} = await sql<ActionPreference>`
		${effectiveDocActions} where a.action_kind = ${action}
	`.execute(tx);
	return policy?.choice !== "current_rules";
}

const lockActionWrites = (tx: Transaction<DB>, action: string) =>
	sql`select pg_advisory_xact_lock(hashtextextended('doc-action:' || ${action}, 0))`.execute(
		tx,
	);

export async function setDocActionPreference(
	tx: Transaction<DB>,
	input: unknown,
) {
	const parsed = actionEdit.safeParse(input);
	if (!parsed.success) return "invalid";
	const { action_kind, choice } = parsed.data;
	await lockActionWrites(tx, action_kind);
	const {
		rows: [action],
	} = await sql<ActionPreference>`
		${effectiveDocActions} where a.action_kind = ${action_kind}
	`.execute(tx);
	if (!action) return "forbidden";
	if (action.locked) return "locked";

	if (choice === null) {
		await sql`delete from doc_action_preference
			where owner_user_id = ${ACTING_USER} and action_kind = ${action_kind}`.execute(
			tx,
		);
	} else {
		await sql`insert into doc_action_preference (owner_user_id, action_kind, choice)
			values (${ACTING_USER}, ${action_kind}, ${choice})
			on conflict (owner_user_id, action_kind) do update set choice = excluded.choice`.execute(
			tx,
		);
	}
	return "saved";
}

export async function setDocActionLock(tx: Transaction<DB>, input: unknown) {
	const parsed = actionEdit.safeParse(input);
	if (!parsed.success) return "invalid";
	const { action_kind, choice } = parsed.data;
	await lockActionWrites(tx, action_kind);
	const { rows } =
		await sql`update doc_action_policy set locked_choice = ${choice}
		where action_kind = ${action_kind} returning action_kind`.execute(tx);
	return rows.length ? "saved" : "forbidden";
}

async function saveActionPreference(
	c: Context<PartnerSessionEnv & NextSaveEnv>,
) {
	const writer = c.env.DATABASE_WRITER;
	if (!writer) return refuse(c, new Refusal(503, "database_unavailable"));
	const input: unknown = await c.req.json().catch(() => undefined);
	try {
		const result = await nextTransaction(
			writer.connectionString,
			"save",
			async (tx) => {
				await stampNextSave(tx, c.get("stamp"));
				return setDocActionPreference(tx, input);
			},
		);
		switch (result) {
			case "saved":
				return c.json({ ok: true });
			case "invalid":
				return refuse(c, new Refusal(400, "invalid_field_value"));
			case "locked":
				return refuse(c, new Refusal(409, "locked"));
			case "forbidden":
				return refuse(c, new Refusal(403, "user_decides"));
		}
	} catch (error) {
		if (error instanceof SaveRefusal) return refuse(c, error.refusal);
		console.warn("Doc action preference save failed:", failureKind(error));
		return refuse(c, new Refusal(503, "database_unavailable"));
	}
}

export const docPreferenceRoutes = new Hono<PartnerSessionEnv & NextSaveEnv>()
	.get("/preferences", (c) => listDocPreferences(c, readDocPreferences))
	.post("/preferences", userStamp, saveDocPreference)
	.get("/action-preferences", (c) =>
		listDocPreferences(c, readDocActionPreferences),
	)
	.post("/action-preferences", userStamp, saveActionPreference);
