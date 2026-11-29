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
import { SaveRefusal, type WriterEnv } from "./save.ts";

const workflowKeys = {
	email_reply: "draft_length",
	deal_comparison: "deal_comparison_format",
} as const;

type PreferenceKey = (typeof workflowKeys)[keyof typeof workflowKeys];
type DocPreference = {
	key: PreferenceKey;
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

function docPreferencesForClaim(
	preferences: readonly Pick<DocPreference, "key" | "value">[],
	workflow: keyof typeof workflowKeys | "other",
): Partial<Record<PreferenceKey, string>> {
	if (workflow === "other") return {};
	const preference = preferences.find(
		({ key }) => key === workflowKeys[workflow],
	);
	return preference ? { [preference.key]: preference.value } : {};
}

async function preferenceStorage(tx: Transaction<DB>) {
	const {
		rows: [storage],
	} = await sql<{ installed: boolean }>`
		select to_regclass('next.doc_preference_key') is not null as installed
	`.execute(tx);
	return storage?.installed;
}

export async function readDocClaimPreferences(
	tx: Transaction<DB>,
	question: string,
	context: unknown,
) {
	const kind = z.object({ kind: z.string() }).safeParse(context).data?.kind;
	const comparison = /\b(?:compare|comparison|versus|vs\.?)\b/i.test(question);
	const draft =
		/\b(?:draft|write|compose|revise|rewrite|edit|shorten|expand)\b/i.test(
			question,
		);
	const reply =
		/\b(?:reply|replies|email|emails|draft|drafts|response)\b/i.test(question);
	const replyRequest =
		/^(?:(?:please,?|(?:can|could|would|will)\s+you)\s+)*(?:reply|respond|write\s+back|draft)\b/i.test(
			question,
		);
	const workflow =
		comparison && (kind === "deal" || /\bdeals?\b/i.test(question))
			? "deal_comparison"
			: kind === "reply_draft" || replyRequest || (draft && reply)
				? "email_reply"
				: "other";
	return workflow !== "other" && (await preferenceStorage(tx))
		? docPreferencesForClaim(await readDocPreferences(tx), workflow)
		: {};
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

async function listDocPreferences(c: Context<PartnerSessionEnv & WriterEnv>) {
	const writer = c.env.DATABASE_WRITER;
	if (!writer) return refuse(c, new Refusal(503, "database_unavailable"));
	try {
		const preferences = await nextTransaction(
			writer.connectionString,
			"job",
			async (tx) => {
				await stampNextSave(tx, { user: c.get("partner").slug });
				return readDocPreferences(tx);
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

export const docPreferenceRoutes = new Hono<PartnerSessionEnv & NextSaveEnv>()
	.get("/preferences", listDocPreferences)
	.post("/preferences", userStamp, saveDocPreference);
