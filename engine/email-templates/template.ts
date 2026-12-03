const variantValues = {
	property_type: ["building", "condo", "land"],
	financing: ["financed", "cash"],
	space: ["existing", "new_construction"],
	tone: ["warm", "cold"],
} as const;
type Axis = keyof typeof variantValues;
const axes = Object.keys(variantValues) as Axis[];
export type Variant = { [A in Axis]: (typeof variantValues)[A][number] | null };
export type VariantFacts = {
	[A in Axis]?: NonNullable<Variant[A]> | undefined;
};

export type TemplatePart =
	| { kind: "text"; text: string }
	| { kind: "fill"; label: string; fills_from: string | null }
	| { kind: "choose"; options: string[] };
export type FieldPart = TemplatePart & { field: "subject" | "body" };
type Field = FieldPart["field"];

export function findUnfilledTemplateSlots(
	input: Partial<Record<Field, string | undefined>>,
) {
	const fields: Field[] = ["subject", "body"];
	return fields.flatMap((field) =>
		Array.from(
			(input[field] ?? "").matchAll(
				/\[\[(?:FILL|CHOOSE):(?:[^[\]]*\]\]|(?:(?!\[\[(?:FILL|CHOOSE):)[^\n]){0,120})/g,
			),
			([marker]) => ({ field, marker }),
		),
	);
}

// Mirrors email_template_part.fills_from in schema/add-email-templates.sql.
const fillSource =
	/^(?:deal\.(?<deal>name|property_address|partner_name)|party\.(?<role>[a-z][a-z0-9_]*)\.(?<party>name|first_name|email)|date\.(?<date>[a-z][a-z0-9_]*))$/;

export class TemplateFileError extends Error {}

function isAxis(name: string): name is Axis {
	return Object.hasOwn(variantValues, name);
}

function variantFrom(line: string): Variant {
	const variant: Variant = {
		property_type: null,
		financing: null,
		space: null,
		tone: null,
	};
	for (const pair of line.split(",")) {
		if (!pair.trim()) continue;
		const [name = "", value = "", extra] = pair.split("=").map((s) => s.trim());
		const allowed: readonly string[] = isAxis(name) ? variantValues[name] : [];
		if (extra !== undefined || !isAxis(name) || !allowed.includes(value))
			throw new TemplateFileError(`Unknown variant "${pair.trim()}"`);
		Object.assign(variant, { [name]: value });
	}
	return variant;
}

// Red text is [[FILL: label]] or [[FILL: label = source]]; blue text is [[CHOOSE: a | b]].
function parseAnnotated(text: string): TemplatePart[] {
	const parts: TemplatePart[] = [];
	let rest = 0;
	for (const marker of text.matchAll(/\[\[(FILL|CHOOSE):([^[\]]*)\]\]/g)) {
		if (marker.index > rest)
			parts.push({ kind: "text", text: text.slice(rest, marker.index) });
		rest = marker.index + marker[0].length;
		const inside = marker[2]?.trim() ?? "";
		if (marker[1] === "CHOOSE") {
			const options = inside.split("|").map((option) => option.trim());
			if (options.length < 2 || options.some((option) => !option))
				throw new TemplateFileError(`Bad choice "${marker[0]}"`);
			parts.push({ kind: "choose", options });
			continue;
		}
		const eq = inside.indexOf("=");
		const label = (eq < 0 ? inside : inside.slice(0, eq)).trim();
		const source = eq < 0 ? null : inside.slice(eq + 1).trim();
		if (!label || (source !== null && !fillSource.test(source)))
			throw new TemplateFileError(`Bad fill "${marker[0]}"`);
		parts.push({ kind: "fill", label, fills_from: source });
	}
	if (rest < text.length) parts.push({ kind: "text", text: text.slice(rest) });
	if (parts.some((part) => part.kind === "text" && /\[\[|\]\]/.test(part.text)))
		throw new TemplateFileError("Unreadable [[ ]] marker");
	return parts;
}

function decodeWords(value: string) {
	return value.replace(
		/=\?([^?]+)\?([BbQq])\?([^?]*)\?=(?:\s+(?==\?))?/g,
		(_, charset: string, encoding: string, data: string) => {
			const bytes =
				encoding.toUpperCase() === "B"
					? Buffer.from(data, "base64")
					: Buffer.from(
							data
								.replaceAll("_", " ")
								.replace(/=([0-9A-Fa-f]{2})/g, (_m, hex: string) =>
									String.fromCharCode(Number.parseInt(hex, 16)),
								),
							"latin1",
						);
			return new TextDecoder(charset).decode(bytes);
		},
	);
}

function emltplSubject(emltpl: string) {
	const headers = emltpl.replaceAll("\r\n", "\n").split("\n\n", 1)[0] ?? "";
	const line = headers
		.replace(/\n[ \t]+/g, " ")
		.split("\n")
		.find((header) => /^subject:/i.test(header));
	return line ? decodeWords(line.slice("subject:".length).trim()) : null;
}

// The annotated .txt starts with key:, optional variant: and subject: lines, then a --- line and the body.
export function parseTemplateFiles(file: {
	name: string;
	emltpl: string;
	annotated: string;
}) {
	const text = file.annotated.replaceAll("\r\n", "\n");
	const split = text.indexOf("\n---\n");
	if (split < 0) throw new TemplateFileError("Missing --- after the header");
	const header = new Map<string, string>();
	for (const line of text.slice(0, split).split("\n")) {
		const [, name, value] = /^(key|variant|subject):\s*(.*)$/.exec(line) ?? [];
		if (!name || value === undefined || header.has(name))
			throw new TemplateFileError(`Bad header line "${line}"`);
		header.set(name, value.trim());
	}
	const key = header.get("key") ?? "";
	if (!/^[a-z][a-z0-9_]*$/.test(key))
		throw new TemplateFileError("Missing template key");
	const subject = header.get("subject") || emltplSubject(file.emltpl);
	if (!subject) throw new TemplateFileError("Missing subject");
	const body = text.slice(split + 5).trim();
	if (!body) throw new TemplateFileError("Missing body");
	return {
		key,
		variant: variantFrom(header.get("variant") ?? ""),
		source_file: file.name,
		parts: [
			...parseAnnotated(subject).map((part) => ({
				...part,
				field: "subject" as const,
			})),
			...parseAnnotated(body).map((part) => ({
				...part,
				field: "body" as const,
			})),
		],
	};
}

export type DealFacts = {
	name: string | null;
	property_address: string | null;
	partner_name: string | null;
	parties: {
		role: string;
		kind: "person" | "company";
		name: string;
		email: string | null;
		contact_name?: string | null;
	}[];
	confirmed_dates: { kind: string; due_on: string }[];
};

const longDate = new Intl.DateTimeFormat("en-US", {
	month: "long",
	day: "numeric",
	year: "numeric",
	timeZone: "UTC",
});

const honorific = /^(?:dr|mr|mrs|ms|mx)\.?$/i;
const credentialSuffix =
	/^(?:D\.?D\.?S|D\.?M\.?D|M\.?D|D\.?O|D\.?V\.?M|O\.?D|D\.?P\.?M|D\.?C|Ph\.?D|P\.?A(?:-C)?|N\.?P|R\.?N|M\.?S|M\.?B\.?A|C\.?P\.?A|FAGD|MAGD|II|III|IV)\.?$/;
const generationalSuffix = /^(?:jr|sr|esq)\.?$/i;

// Skip leading honorifics and trailing suffixes; leave single-token leftovers unfilled rather than guess a surname.
function firstName(raw: string): string | null {
	const parts = raw
		.trim()
		.replace(/\s*\([^)]*\)\s*$/u, "")
		.trim()
		.split(/\s+/)
		.filter(Boolean);
	let strippedSuffix = false;
	while (parts.length > 0) {
		const last = (parts.at(-1) ?? "").replace(/,+$/, "");
		if (!credentialSuffix.test(last) && !generationalSuffix.test(last)) break;
		parts.pop();
		strippedSuffix = true;
	}
	if (strippedSuffix && parts.length > 0) {
		const last = parts.at(-1) ?? "";
		parts[parts.length - 1] = last.replace(/,+$/, "");
	}
	let hadHonorific = false;
	while (parts.length > 0 && honorific.test(parts[0] ?? "")) {
		parts.shift();
		hadHonorific = true;
	}
	if ((hadHonorific || strippedSuffix) && parts.length < 2) return null;
	const candidate = parts[0];
	if (!candidate || !/^\p{L}[\p{L}'’-]+$/u.test(candidate)) return null;
	return candidate;
}

type RecordPartyContactFill = (party: DealFacts["parties"][number]) => void;

// A value comes from exactly one record; none or several leaves the slot for the partner.
function resolve(
	source: string,
	facts: DealFacts,
	recordPartyContactFill?: RecordPartyContactFill,
): string | null {
	const match = fillSource.exec(source)?.groups;
	if (!match) return null;
	if (match.deal === "name") return facts.name;
	if (match.deal === "property_address") return facts.property_address;
	if (match.deal === "partner_name") return facts.partner_name;
	if (match.date) {
		const dates = facts.confirmed_dates.filter((d) => d.kind === match.date);
		const only = dates.length === 1 ? dates[0] : undefined;
		return only ? longDate.format(new Date(`${only.due_on}T00:00:00Z`)) : null;
	}
	const people = facts.parties.filter((p) => p.role === match.role);
	const person = people.length === 1 ? people[0] : undefined;
	if (!person) return null;
	if (match.party === "email") {
		if (person.email) recordPartyContactFill?.(person);
		return person.email;
	}
	if (match.party === "first_name") {
		const name =
			person.contact_name ?? (person.kind === "person" ? person.name : null);
		const value = name === null ? null : firstName(name);
		if (value && person.contact_name != null) recordPartyContactFill?.(person);
		return value;
	}
	return person.name;
}

type Unfilled =
	| { kind: "fill"; field: "subject" | "body"; label: string }
	| { kind: "choose"; field: "subject" | "body"; options: string[] };

type Choice = {
	field?: Field | undefined;
	index?: number | undefined;
	chosen: string;
};
type CustomBlocks = Partial<
	Record<"after_opening" | "before_signoff" | "ps", string | undefined>
>;

export class TemplateDraftError extends Error {
	readonly code: "invalid_template_choice" | "invalid_field_value";
	constructor(code: TemplateDraftError["code"]) {
		super(code);
		this.code = code;
	}
}

function resolveChoices(parts: FieldPart[], choices: Choice[]) {
	const slots = parts.filter((part) => part.kind === "choose");
	const resolved = new Map<number, string>();
	for (const { index, field, chosen } of choices) {
		const matches = slots.flatMap((slot, position) =>
			(index === undefined || index === position) &&
			(field === undefined || field === slot.field) &&
			slot.options.includes(chosen)
				? [position]
				: [],
		);
		const [position] = matches;
		if (
			position === undefined ||
			matches.length !== 1 ||
			resolved.has(position)
		)
			throw new TemplateDraftError("invalid_template_choice");
		resolved.set(position, chosen);
	}
	return resolved;
}

function insertCustomBlocks(
	body: string,
	blocks: CustomBlocks,
	unfilled: Unfilled[],
) {
	for (const block of Object.values(blocks)) {
		if (block === undefined) continue;
		try {
			for (const part of parseAnnotated(block)) {
				if (part.kind === "fill")
					unfilled.push({ kind: "fill", field: "body", label: part.label });
				if (part.kind === "choose")
					unfilled.push({
						kind: "choose",
						field: "body",
						options: part.options,
					});
			}
		} catch (error) {
			if (!(error instanceof TemplateFileError)) throw error;
			throw new TemplateDraftError("invalid_field_value");
		}
	}
	const paragraphs = body.split("\n\n");
	const { after_opening, before_signoff, ps } = blocks;
	if (before_signoff)
		paragraphs.splice(
			paragraphs.length > 1 ? paragraphs.length - 1 : 1,
			0,
			before_signoff,
		);
	if (after_opening) paragraphs.splice(1, 0, after_opening);
	if (ps) paragraphs.push(/^P\.S\./i.test(ps) ? ps : `P.S. ${ps}`);
	return paragraphs.join("\n\n");
}

export function fillTemplate(
	parts: FieldPart[],
	facts: DealFacts,
	{
		resolved_choices = [],
		custom_blocks,
		recordUnfilledSlot,
		recordPartyContactFill,
	}: {
		resolved_choices?: Choice[] | undefined;
		custom_blocks?: CustomBlocks | undefined;
		recordUnfilledSlot?: (key: string) => void;
		recordPartyContactFill?: RecordPartyContactFill;
	} = {},
) {
	const text = { subject: "", body: "" };
	const unfilled: Unfilled[] = [];
	const resolved = resolveChoices(parts, resolved_choices);
	let choice = 0;
	for (const part of parts) {
		if (part.kind === "text") {
			text[part.field] += part.text;
			continue;
		}
		const value =
			part.kind === "choose"
				? resolved.get(choice++)
				: part.fills_from &&
					resolve(part.fills_from, facts, recordPartyContactFill);
		if (value) {
			text[part.field] += value;
		} else if (part.kind === "fill") {
			text[part.field] += `[[FILL: ${part.label}]]`;
			unfilled.push({ kind: "fill", field: part.field, label: part.label });
			if (part.fills_from)
				recordUnfilledSlot?.(part.fills_from.replaceAll(".", "-"));
		} else {
			text[part.field] += `[[CHOOSE: ${part.options.join(" | ")}]]`;
			unfilled.push({
				kind: "choose",
				field: part.field,
				options: part.options,
			});
		}
	}
	if (custom_blocks)
		text.body = insertCustomBlocks(text.body, custom_blocks, unfilled);
	return { ...text, unfilled };
}

export type VariantPick<V extends Variant> =
	| { kind: "picked"; variant: V }
	| {
			kind: "ask";
			questions: { axis: Axis; options: string[] }[];
	  }
	| { kind: "none" }
	| { kind: "ambiguous" };

// A deal fact narrows the variants; a fact the deal cannot decide between wordings becomes a question.
export function pickVariant<V extends Variant>(
	variants: V[],
	facts: VariantFacts,
): VariantPick<V> {
	const fits = variants.filter((variant) =>
		axes.every((axis) => {
			const value = variant[axis];
			return (
				value === null || facts[axis] === undefined || facts[axis] === value
			);
		}),
	);
	if (!fits.length) return { kind: "none" };
	const undecided = axes.filter((axis) => facts[axis] === undefined);
	const questions = undecided.flatMap((axis) => {
		const options = [
			...new Set(fits.flatMap((variant) => variant[axis] ?? [])),
		].toSorted();
		return options.length > 1 ? [{ axis, options }] : [];
	});
	if (questions.length) return { kind: "ask", questions };
	// An undecided fact keeps the wording written for any deal.
	const genericAxes = undecided.filter((axis) =>
		fits.some((variant) => variant[axis] === null),
	);
	const candidates = fits.filter((variant) =>
		genericAxes.every((axis) => variant[axis] === null),
	);
	const specificity = (variant: V) =>
		axes.filter((axis) => variant[axis] !== null).length;
	const [best, next] = candidates.toSorted(
		(a, b) => specificity(b) - specificity(a),
	);
	if (!best || (next && specificity(next) === specificity(best)))
		return { kind: "ambiguous" };
	return { kind: "picked", variant: best };
}

export const variantAxes = variantValues;

type StoredPart = {
	field: string;
	kind: string;
	text: string | null;
	label: string | null;
	fills_from: string | null;
	options: string[] | null;
};

// email_template_part_shape guarantees each kind's columns.
export function partFromRow(row: StoredPart): FieldPart {
	const field = row.field === "subject" ? "subject" : "body";
	if (row.kind === "fill" && row.label !== null)
		return {
			field,
			kind: "fill",
			label: row.label,
			fills_from: row.fills_from,
		};
	if (row.kind === "choose" && row.options !== null)
		return { field, kind: "choose", options: row.options };
	return { field, kind: "text", text: row.text ?? "" };
}

function axisValue<T extends string>(
	allowed: readonly T[],
	value: string | null,
) {
	return allowed.find((option) => option === value) ?? null;
}

export function variantFromRow<R extends Record<Axis, string | null>>(
	row: R,
): Omit<R, Axis> & Variant {
	return {
		...row,
		property_type: axisValue(variantValues.property_type, row.property_type),
		financing: axisValue(variantValues.financing, row.financing),
		space: axisValue(variantValues.space, row.space),
		tone: axisValue(variantValues.tone, row.tone),
	};
}
