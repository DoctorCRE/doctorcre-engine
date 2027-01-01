import { sql, type Transaction } from "kysely";
import type { DocEventKind } from "../shared/doc-work.ts";
import type { DB } from "./next-database.d.ts";
import { activityDay, shortDay } from "./plain-activity.ts";

export const docEventLabels = {
	date_ahead: "Upcoming date",
	development_match: "Development match",
	deal_no_next_step: "Missing next step",
	deal_quiet: "Quiet deal",
	email_filed: "Filed deal email",
	email_unanswered: "Unanswered email",
	signed_document_filed: "Signed document",
	call_finished: "Finished call",
	portal_upload: "Portal upload",
	website_inquiry: "Website inquiry",
	collector_failed: "Failed data check",
	weekly_practice_list: "Weekly practice list",
	weekly_call: "Weekly call",
	weekly_update: "Weekly update",
	deal_note_added: "New deal note",
	outreach_followup_draft: "Outreach follow-up draft",
} satisfies Record<DocEventKind, string>;

const uuid = "[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}";
const recordId = new RegExp(uuid, "gi");
const recordLink = new RegExp(
	String.raw`(?<!\w)(?:https?:/)?/\S*${uuid}[^\s.,;)]*`,
	"gi",
);
// An ID with the word that introduces it, as in "deal <id>", "deal_id=<id>" or "(id: <id>)".
const recordMention = new RegExp(
	String.raw`( *\()?(?:\b([a-z]+)(?:[_ ]ids?)?(?:\s*[:=]\s*|\s+))?(${uuid})(\))?`,
	"gi",
);
const eventKind = new RegExp(
	String.raw`(?<![\w@])(?:${Object.keys(docEventLabels).join("|").replaceAll("_", "[_-]")})(?![\w@])`,
	"gi",
);
// Stored values such as site_selection, but not links, addresses or file names.
const storedValue =
	/https?:\/\/\S+|(?<![\w.@])[a-z][a-z0-9]*(?:_[a-z0-9]+)+(?!\w|@|\.[a-z0-9])/gi;
// ISO days and timestamps, but not those inside links or file names.
const storedDay =
	/https?:\/\/\S+|(?<![\w./-])\d{4}-\d{2}-\d{2}(?:T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2})?)?(?![\w/-]|\.\w)/g;
const sentenceStart = /(?:^|[.!?]\s+|\n)$/;
const recordWords = new Map([
	["deal", "deal"],
	["client", "client"],
	["contact", "contact"],
	["party", "contact"],
	["lead", "lead"],
	["candidate", "lead"],
	["vendor", "vendor"],
	["property", "property"],
]);
const sourceWord =
	/^(?:activity|call|document|draft|email|event|id|item|meeting|message|note|proposal|step|thread|work)$/i;

const lowerFirst = (text: string) =>
	text.charAt(0).toLowerCase() + text.slice(1);
const upperFirst = (text: string) =>
	text.charAt(0).toUpperCase() + text.slice(1);

function eventLabel(slug: string, startsSentence: boolean) {
	const kind = slug.toLowerCase().replaceAll("-", "_");
	const label =
		Object.entries(docEventLabels).find(([key]) => key === kind)?.[1] ?? slug;
	return startsSentence ? label : lowerFirst(label);
}

function recordLabel(word: string | undefined, name: string | undefined) {
	const record = recordWords.get(word?.toLowerCase() ?? "");
	if (record && word) {
		const label = name ? `${record} ${name}` : `linked ${record}`;
		return /^[A-Z]/.test(word) ? upperFirst(label) : label;
	}
	if (word && /^id$/i.test(word)) return name ?? "linked record";
	if (word && sourceWord.test(word)) return word;
	return `${word ? `${word} ` : ""}${name ?? "linked record"}`;
}

/** Doc's saved evidence as a partner reads it: event kinds, stored values, record IDs and dates become words. */
export function plainDocText(
	text: string,
	names: ReadonlyMap<string, string> = new Map(),
	today = activityDay(new Date().toISOString()),
) {
	return text
		.replace(recordLink, "linked record")
		.replace(storedDay, (value) =>
			value.includes("://") || Number.isNaN(Date.parse(value))
				? value
				: shortDay(activityDay(value), today),
		)
		.replace(
			/\b(is|was) (?:still )?in (?:the )?pending phase\b/gi,
			"$1 still a prospect",
		)
		.replace(/\bpending phase\b/gi, "Prospects phase")
		.replace(eventKind, (slug, at: number, before: string) =>
			eventLabel(slug, sentenceStart.test(before.slice(0, at))),
		)
		.replace(storedValue, (value) =>
			value.includes("://") ? value : value.replaceAll("_", " "),
		)
		.replace(
			recordMention,
			(
				_mention,
				open: string | undefined,
				word: string | undefined,
				id: string,
				close: string | undefined,
				at: number,
			) => {
				// An aside holding only an ID, or only the ID of a source, tells a partner nothing.
				if (open && close && (!word || sourceWord.test(word))) return "";
				const label = recordLabel(word, names.get(id.toLowerCase()));
				return `${open ?? ""}${at === 0 ? upperFirst(label) : label}${close ?? ""}`;
			},
		);
}

export async function readRecordNames(
	tx: Transaction<DB>,
	texts: readonly string[],
): Promise<ReadonlyMap<string, string>> {
	const ids = new Set(
		texts.flatMap((text) => text.toLowerCase().match(recordId) ?? []),
	);
	if (!ids.size) return new Map();
	const mentioned = sql`any(${[...ids]}::uuid[])`;
	const { rows } = await sql<{ id: string; name: string }>`
		select id, name from deal where id = ${mentioned}
		union all select id, name from party where id = ${mentioned}
		union all select id, coalesce(name, address) from property where id = ${mentioned}
		union all select id, 'linked ' || kind from activity where id = ${mentioned}
	`.execute(tx);
	return new Map(rows.map(({ id, name }) => [id, name]));
}
