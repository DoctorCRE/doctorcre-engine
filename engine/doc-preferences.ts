import { type Context, Hono } from "hono";
import { sql, type Transaction } from "kysely";
import { z } from "zod";
import type {
	DocActionPreference,
	DocPreference,
	DocPreferences,
} from "../shared/doc.ts";
import { Refusal, refuse } from "./answer.ts";
import {
	learningState,
	lockDraftLength,
	suggestion,
} from "./doc-preference-learning.ts";
import { failureKind } from "./failure.ts";
import { nextTransaction } from "./next-connection.ts";
import type { DB } from "./next-database.d.ts";
import { answerNextSave, type NextSaveEnv, userStamp } from "./next-door.ts";
import { ACTING_USER, stampNextSave } from "./next-save.ts";
import type { PartnerSessionEnv } from "./partner-session.ts";
import { fit, isUuid, orNull } from "./request-shape.ts";
import { SaveRefusal } from "./save.ts";

type StoredDocPreference = DocPreference & {
	key: z.infer<typeof preferenceProposal>["key"];
	updated_at: string | null;
};

async function readDocPreferences(tx: Transaction<DB>) {
	const { rows } = await sql<StoredDocPreference>`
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

async function readInstalledDocEnumPreferences(tx: Transaction<DB>) {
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

export async function readDocEnumPreferences(tx: Transaction<DB>) {
	return (await preferenceStorage(tx))
		? readInstalledDocEnumPreferences(tx)
		: [];
}

export async function readDocClaimPreferences(tx: Transaction<DB>) {
	const {
		rows: [claim],
	} = await sql<{ enum_installed: boolean; notes: string[] }>`
		select to_regclass('next.doc_preference_key') is not null as enum_installed,
			array(select note from doc_memory_note where owner_user_id = next.knowledge_partner()
				order by created_at desc, id desc) as notes
	`.execute(tx);
	const preferences = claim?.enum_installed
		? await readInstalledDocEnumPreferences(tx)
		: [];
	return [
		...preferences,
		...(claim?.notes ?? []).map((note) => ({
			key: memoryNoteKey,
			scope: "personal" as const,
			label: memoryNoteLabel,
			value: note,
			value_label: note,
		})),
	];
}

const memoryNoteKey = "memory_note";
const memoryNoteLabel = "Memory note";
const memoryNoteLimit = 500;
const memorySearchQuery = z
	.string()
	.trim()
	.min(1)
	.max(memoryNoteLimit)
	.refine((query) => !query.includes("\0"));
type MemoryNote = {
	id: string;
	key: typeof memoryNoteKey;
	scope: "personal";
	note: string;
	created_at: string;
};

async function memoryNoteStorage(tx: Transaction<DB>) {
	const {
		rows: [storage],
	} = await sql<{ installed: boolean }>`
		select to_regclass('next.doc_memory_note') is not null as installed
	`.execute(tx);
	return storage?.installed;
}

async function readMemoryNotes(tx: Transaction<DB>) {
	const { rows } = await sql<MemoryNote>`
		select id, key, scope, note, to_jsonb(created_at) #>> '{}' as created_at
		from doc_memory_note where owner_user_id = next.knowledge_partner()
		order by created_at desc, id desc
	`.execute(tx);
	return rows;
}

async function searchDocMemory(tx: Transaction<DB>, query: string) {
	const { rows } = await sql<{
		kind: "memory_note" | "turn";
		id: string;
		conversation_id: string | null;
		text: string;
		answer: string | null;
		created_at: string;
	}>`
		select kind, id, conversation_id, text, answer, to_jsonb(created_at) #>> '{}' as created_at
		from (
			select 'memory_note' as kind, id, null::uuid as conversation_id,
				note as text, null::text as answer, created_at
			from doc_memory_note where owner_user_id = next.knowledge_partner()
				and strpos(lower(note), lower(${query})) > 0
			union all
			select 'turn', id, conversation_id, question, answer ->> 'text', created_at
			from doc_turn where owner_user_id = next.knowledge_partner() and state = 'answered'
				and not coalesce(context @> '{"standing_job":true}'::jsonb, false)
				and (strpos(lower(question), lower(${query})) > 0
					or strpos(lower(answer ->> 'text'), lower(${query})) > 0)
		) matches order by matches.created_at desc, id desc limit 50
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
const memoryNoteProposal = preferenceProposal.extend({
	key: z.literal(memoryNoteKey),
	scope: z.literal("personal"),
	value: z.string(),
});
export const preferenceAnswer = z.object({
	proposal: z.union([preferenceProposal, memoryNoteProposal]),
});

const explicitRemember = /^(?:please\s+)?remember\b\s*(?:that\b\s*)?/i;
const lastingPreference = /^(?:i (?:always |usually )?prefer\b|from now on,)/i;
const dateMonth = String.raw`(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sept?(?:ember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\.?`;
const dateDay = String.raw`\d{1,2}(?:st|nd|rd|th)?`;
const recordFacts = [
	/\b(?:\d{4}[-/]\d{1,2}[-/]\d{1,2}|\d{1,2}[-/]\d{1,2}[-/]\d{2,4}|\d{1,2}\/\d{1,2})\b/,
	new RegExp(
		String.raw`\b(?:${dateMonth}\s+${dateDay}|${dateDay}\s+${dateMonth})\b`,
		"i",
	),
	/\$\s*\d|\bUSD\s*\d|\b\d[\d,.]*\s*(?:dollars?|USD)\b/i,
	/[^\s@]+@[^\s@.]+(?:\.[^\s@.]+)+/,
	/(?:\b1[ .-]?)?(?:\(\d{3}\)|\b\d{3})[ .-]?\d{3}[ .-]?\d{4}\b|\+[1-9]\d{7,14}\b|\b\d{3}[ .-]?\d{4}\b/,
];

function memoryNoteProblem(note: string) {
	if (!note || note.includes("\0") || [...note].length > memoryNoteLimit)
		return `A memory note needs 1 to ${memoryNoteLimit} characters.`;
	if (recordFacts.some((pattern) => pattern.test(note)))
		return "Dates, amounts and contact details belong on their records. Ask Doc to propose a record change instead.";
}

async function proposeMemoryNote(tx: Transaction<DB>, question: string) {
	const request = question.trim();
	const explicit = explicitRemember.exec(request);
	if (!explicit && !lastingPreference.test(request)) return null;
	if (!(await memoryNoteStorage(tx))) return null;
	const note = request.slice(explicit?.[0].length ?? 0).trim();
	const problem = memoryNoteProblem(note);
	if (problem)
		return { kind: "refusal", text: problem, sources: [], proposal: null };
	return {
		kind: "answer",
		text: "Confirm to save this personal memory note.",
		sources: [],
		proposal: {
			kind: "preference",
			key: memoryNoteKey,
			label: memoryNoteLabel,
			scope: "personal",
			value: note,
			value_label: note,
		} satisfies z.infer<typeof memoryNoteProposal>,
	};
}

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
	if (!name) return proposeMemoryNote(tx, question);
	if (!(await preferenceStorage(tx))) return null;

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

async function withPartnerPreferences<T>(
	c: Context<PartnerSessionEnv & NextSaveEnv>,
	run: (tx: Transaction<DB>) => Promise<T>,
	mode: "job" | "save" = "job",
) {
	const writer = c.env.DATABASE_WRITER;
	if (!writer) return refuse(c, new Refusal(503, "database_unavailable"));
	try {
		const result = await nextTransaction(
			writer.connectionString,
			mode,
			async (tx) => {
				await stampNextSave(tx, { user: c.get("partner").slug });
				return run(tx);
			},
		);
		return c.json(result);
	} catch (error) {
		if (error instanceof SaveRefusal) return refuse(c, error.refusal);
		console.warn("Doc preference request failed:", failureKind(error));
		return refuse(c, new Refusal(503, "database_unavailable"));
	}
}

const isCode = (value: unknown): value is string =>
	typeof value === "string" && /^[a-z][a-z_]{0,63}$/.test(value);
const edit = { idempotency_key: isUuid, key: isCode, value: orNull(isCode) };

export async function writeDocPreference(
	tx: Transaction<DB>,
	{
		key,
		value,
		kind,
	}: { key: string; value: string | null; kind?: "preference" },
) {
	if (key === memoryNoteKey && kind === "preference" && value !== null) {
		const note = value.trim();
		const problem = memoryNoteProblem(note);
		if (problem)
			throw new SaveRefusal(
				new Refusal(400, "invalid_field_value", { hint: problem }),
			);
		await sql`insert into doc_memory_note (note) values (${note})`.execute(tx);
		return;
	}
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

	if (key === "draft_length") await lockDraftLength(tx);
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
	if (key === "draft_length") {
		const {
			rows: [saved],
		} = await sql<{ preference_revision: string }>`
			insert into doc_preference_learning (preference_revision) values (gen_random_uuid())
			on conflict (user_id) do update set preference_revision = excluded.preference_revision
			returning preference_revision
		`.execute(tx);
		return saved?.preference_revision;
	}
}

const offerVersion = z.string().regex(/^[0-9a-f]{64}$/);
const suggestionKey = z.uuid().toLowerCase();
const docSuggestionAction = z.discriminatedUnion("action", [
	z.strictObject({
		action: z.enum(["use", "dismiss"]),
		offer_version: offerVersion,
		idempotency_key: suggestionKey,
	}),
	z.strictObject({
		action: z.literal("undo"),
		applied_revision: suggestionKey,
		idempotency_key: suggestionKey,
	}),
]);
const docSuggestion = z
	.discriminatedUnion("state", [
		z.strictObject({
			lesson: z.literal("shorter_drafts"),
			state: z.literal("offered"),
			offer_version: offerVersion,
			examples: z
				.array(
					z.strictObject({
						kind: z.enum(["reply", "doc_email", "daily"]),
						date: z.iso.date(),
					}),
				)
				.length(3),
		}),
		z.strictObject({
			lesson: z.literal("shorter_drafts"),
			state: z.literal("applied"),
			applied_revision: suggestionKey,
		}),
	])
	.nullable();

async function readSuggestion(tx: Transaction<DB>) {
	if (!(await preferenceStorage(tx))) return null;
	return docSuggestion.parse(await suggestion(tx, await learningState(tx)));
}

async function decideSuggestion(
	tx: Transaction<DB>,
	request: z.infer<typeof docSuggestionAction>,
) {
	await lockDraftLength(tx);
	const state = (await preferenceStorage(tx))
		? await learningState(tx)
		: undefined;
	const conflict = new SaveRefusal(new Refusal(409, "version_conflict"));
	if (request.action === "undo") {
		if (state?.applied_revision !== request.applied_revision)
			throw new SaveRefusal(new Refusal(404, "not_found"));
		if (
			state.decision !== "used" ||
			state.preference_revision !== request.applied_revision ||
			state.value !== "short"
		)
			throw conflict;
		await writeDocPreference(tx, {
			key: "draft_length",
			value: state.prior_value,
		});
		await sql`update doc_preference_learning set decision='undone' where user_id=next.knowledge_partner()`.execute(
			tx,
		);
		return { outcome: "undone" };
	}
	const current = await suggestion(tx, state);
	if (
		!state ||
		current?.state !== "offered" ||
		current.offer_version !== request.offer_version
	)
		throw conflict;
	if (request.action === "dismiss") {
		await sql`
			insert into doc_preference_learning (decision) values ('dismissed')
			on conflict (user_id) do update set decision = 'dismissed'
		`.execute(tx);
		return { outcome: "dismissed" };
	}
	const revision = await writeDocPreference(tx, {
		key: "draft_length",
		value: "short",
	});
	await sql`
		update doc_preference_learning set decision = 'used', prior_value = ${state.value}, applied_revision = ${revision}
		where user_id = next.knowledge_partner()
	`.execute(tx);
	return { outcome: "used" };
}

function saveSuggestion(c: Context<NextSaveEnv>) {
	return answerNextSave(
		c,
		"doc-preference-suggestion",
		(body) =>
			docSuggestionAction.safeParse(body).data ??
			new Refusal(400, "invalid_field_value"),
		decideSuggestion,
		200,
		undefined,
		{ partnerReceipt: true },
		async (tx, _input, { outcome }) => ({
			outcome,
			suggestion: await readSuggestion(tx),
		}),
	);
}

function saveDocPreference(c: Context<NextSaveEnv>) {
	return answerNextSave(
		c,
		"doc-preference",
		(body) => fit(body, edit, ["idempotency_key", "key", "value"]),
		async (tx, { key, value }) => {
			await writeDocPreference(tx, { key, value });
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
type ActionKind = DocActionPreference["action_kind"];
type ConfigurableActionPreference = Extract<
	DocActionPreference,
	{ fixed: false }
>;
const emailAction = {
	action_kind: "send_email",
	choice: "always_ask",
	locked: false,
	fixed: true,
} satisfies DocActionPreference;

const effectiveDocActions = sql`
	select a.action_kind, coalesce(a.locked_choice, p.choice, 'current_rules') as choice,
		a.locked_choice is not null as locked, false as fixed
	from doc_action_policy a left join doc_action_preference p on p.action_kind = a.action_kind
		and p.owner_user_id = ${ACTING_USER}`;

export async function readDocActionPreferences(tx: Transaction<DB>) {
	const { rows } = await sql<ConfigurableActionPreference>`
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
	} = await sql<ConfigurableActionPreference>`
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
	} = await sql<ConfigurableActionPreference>`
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
	.get("/preferences", (c) =>
		withPartnerPreferences<DocPreferences>(c, async (tx) => ({
			preferences: await readDocPreferences(tx),
		})),
	)
	.get("/preferences/memory-notes", (c) =>
		withPartnerPreferences(c, async (tx) => ({
			notes: await readMemoryNotes(tx),
		})),
	)
	.delete("/preferences/memory-notes/:id", async (c) => {
		const id = c.req.param("id");
		if (!isUuid(id)) return refuse(c, new Refusal(404, "not_found"));
		return withPartnerPreferences(
			c,
			async (tx) => {
				const { rows } = await sql`delete from doc_memory_note
				where id = ${id} and owner_user_id = next.knowledge_partner() returning id`.execute(
					tx,
				);
				if (!rows.length) throw new SaveRefusal(new Refusal(404, "not_found"));
				return { ok: true };
			},
			"save",
		);
	})
	.get("/preferences/search", async (c) => {
		const query = memorySearchQuery.safeParse(c.req.query("q"));
		if (!query.success)
			return refuse(
				c,
				new Refusal(400, "invalid_field_value", { fields: ["q"] }),
			);
		return withPartnerPreferences(c, async (tx) => ({
			results: await searchDocMemory(tx, query.data),
		}));
	})
	.use("/preferences/suggestion", async (c, next) => {
		c.header("Cache-Control", "no-store");
		await next();
	})
	.get("/preferences/suggestion", (c) =>
		withPartnerPreferences(c, async (tx) => ({
			suggestion: await readSuggestion(tx),
		})),
	)
	.post("/preferences/suggestion", userStamp, saveSuggestion)
	.post("/preferences", userStamp, saveDocPreference)
	.get("/action-preferences", (c) =>
		withPartnerPreferences<DocPreferences<DocActionPreference>>(
			c,
			async (tx) => ({
				preferences: await readDocActionPreferences(tx),
			}),
		),
	)
	.post("/action-preferences", userStamp, saveActionPreference);
