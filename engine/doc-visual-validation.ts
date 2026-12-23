import { z } from "zod";
import type { OntologyObservation } from "./doc-ontology.ts";
import { definitionIdentity } from "./ontology/connections.ts";
import { UUID } from "./uuid.ts";

const source = z.string().max(64);
const visualCitation = z.strictObject({
	label: z.string(),
	href: z.string().regex(/^\/(?!\/)[^\\\s]*$/),
});
const visualSource = z.union([
	source,
	definitionIdentity,
	visualCitation,
	z.object({
		ref: z.object({
			kind: z.enum(["knowledge", "knowledge_source"]),
			id: z.string().regex(UUID),
		}),
		version: z.int().positive().optional(),
	}),
]);
export type VisualSource = z.infer<typeof visualSource>;

const visualTitle = z.string().min(1).max(80);
const chartUnit = z
	.enum(["usd", "sqft", "percent", "days", "deals"])
	.nullable();
export type NumericFact = { value: number; unit: z.infer<typeof chartUnit> };

const month = /^\d{4}-(?:0[1-9]|1[0-2])$/;
const day = z.iso.date();

const diagramText = /(?:[^"()[\]{}|;#<>`@~\p{Cc}]+|"[^"#<>`\p{Cc}]+")/u.source;
const flowKeyword =
	/(?:class|classDef|click|default|end|flowchart|graph|href|interpolate|linkStyle|style|subgraph|swimlane-beta|_blank|_parent|_self|_top)\b/
		.source;
// Sequence and state lexers fold case, while flowchart keywords preserve it.
const reservedId =
	/(?:accDescr|accTitle|call|direction|(?i:activate|actor|alt|and|as|autonumber|box|break|create|critical|deactivate|destroy|details|else|link|links|loop|note|off|opt|option|over|par|par_over|participant|properties|rect|scale|sequenceDiagram|state|stateDiagram|stateDiagram-v2|title|width))(?![\w-])/
		.source;
const link = /(?:-->|---(?![ox])|-\.->|==>)/.source;
// Mermaid tokenizes a leading number before looking for a node name or keyword.
const nodeId = `(?![0-9]*(?:${flowKeyword}|${reservedId}))[a-zA-Z0-9_]+(?:-[a-zA-Z0-9_]+)*`;
const square = `${/\[(?![/\\])/.source}${diagramText}\\]`;
const nodeShapes = [
	[/\((?!-)/.source, /\)/.source],
	[/\{/.source, /\}/.source],
	[/\(\((?!-)/.source, /\)\)/.source],
	[/\(\(\(/.source, /\)\)\)/.source],
	[/\(-/.source, /-\)/.source],
	[/\{\{/.source, /\}\}/.source],
	[/\(\[/.source, /\]\)/.source],
	[/\[\[/.source, /\]\]/.source],
	[/\[\(/.source, /\)\]/.source],
	[/\[\//.source, /\/\]/.source],
	[/\[\//.source, /\\\]/.source],
	[/\[\\/.source, /\/\]/.source],
	[/\[\\/.source, /\\\]/.source],
]
	.map(([open, close]) => `${open}${diagramText}${close}`)
	.join("|");
// A bare x or o touching the next link becomes part of that link.
const node = `(?![xo]${link})${nodeId}(?:${square}|${nodeShapes})?`;
const edge = `${link}(?:[ \\t]*\\|${diagramText}\\|)?`;
const flowStatement = new RegExp(
	`^${node}(?:[ \\t]*${edge}[ \\t]*${node})*$`,
	"u",
);
const subgraph = new RegExp(
	`^subgraph[ \\t]+${nodeId}(?:[ \\t]*${square})?$`,
	"u",
);

function validFlowchart(lines: string[]) {
	const groups: number[] = [];
	let statements = 0;
	for (const line of lines) {
		const trimmed = line.trim();
		const statement = trimmed.endsWith(";")
			? trimmed.slice(0, -1).trimEnd()
			: trimmed;
		if (groups.length && /^direction[ \t]+(?:TD|TB|BT|LR|RL)$/.test(statement))
			continue;
		if (/direction\s+(?:TD|TB|BT|LR|RL)/.test(statement)) return false;
		if (subgraph.test(statement)) groups.push(statements);
		else if (statement === "end") {
			const openedAt = groups.pop();
			if (openedAt === undefined || openedAt === statements) return false;
		} else if (flowStatement.test(statement)) statements++;
		else return false;
	}
	return statements > 0 && groups.length === 0;
}

const timelineKeyword =
	/^(?:timeline|title|section|accTitle|accDescr|end|subgraph|direction|click|call|href|style|linkStyle|classDef|class|interpolate|flowchart|graph)\b/i;
const timelineText =
	/^(?!%)(?=.*[\p{L}\p{N}])[\p{L}\p{M}\p{N} .,!?'"’“”&+/$%_()–—-]+$/u;

function validTimelineLabel(label: string) {
	return timelineText.test(label) && !timelineKeyword.test(label);
}

function validTimeline(lines: string[]) {
	let hasPeriod = false;
	let hasEvents = false;
	for (const line of lines) {
		const statement = line.trim();
		const heading = /^(title|section)[ \t]+(.+)$/i.exec(statement);
		if (heading?.[2]) {
			if (!validTimelineLabel(heading[2])) return false;
			if (heading[1]?.toLowerCase() === "section") hasPeriod = false;
			continue;
		}
		const [time = "", ...events] = statement.split(":");
		if (time) {
			if (!validTimelineLabel(time.trimEnd())) return false;
			hasPeriod = true;
		} else if (!hasPeriod || !/^[ \t]/.test(line)) return false;
		if (
			!events.length ||
			!events.every(
				(event) => /^[ \t]/.test(event) && validTimelineLabel(event.trim()),
			)
		)
			return false;
		hasEvents = true;
	}
	return hasEvents;
}

export function validMermaid(mermaid: string) {
	if (
		/[^\S \t\r\n]|\r(?!\n)/u.test(mermaid) ||
		/\b(?:click|href|style|classDef)\b|%%\{|<|[a-z][\w+.-]*:\/\/|\b(?:blob|data|file|javascript|mailto|sms|tel):/i.test(
			mermaid,
		)
	)
		return false;
	const [header, ...body] = mermaid.split(/\r?\n/);
	// Mermaid strips full-line comments that have text after the marker.
	const lines = body.filter(
		(line) => line.trim() && !/^[ \t]*%%.+$/.test(line),
	);
	if (lines.some((line) => line.includes("%%"))) return false;
	if (header === "timeline") return validTimeline(lines);
	return (
		(header === "flowchart TD" || header === "flowchart LR") &&
		validFlowchart(lines)
	);
}

const visual = z.discriminatedUnion("kind", [
	z.strictObject({
		kind: z.literal("table"),
		title: visualTitle,
		columns: z.array(z.string()).min(2).max(6),
		rows: z
			.array(
				z.array(
					z.strictObject({
						text: z.string().max(120),
						source: visualSource.optional(),
					}),
				),
			)
			.min(1)
			.max(20),
	}),
	z.strictObject({
		kind: z.literal("chart"),
		title: visualTitle,
		chart: z.enum(["bar", "line"]),
		unit: chartUnit,
		points: z
			.array(
				z.strictObject({
					label: z.string(),
					value: z.number(),
					sources: z.array(visualSource),
				}),
			)
			.min(1)
			.max(24),
	}),
	z.strictObject({
		kind: z.literal("diagram"),
		title: visualTitle,
		mermaid: z.string().max(2000).pipe(z.string().refine(validMermaid)),
		sources: z.array(visualSource),
	}),
]);
const visualsSchema = z.array(visual).max(3);

export class DocVisualRefusal extends Error {
	readonly body;

	constructor(path: string) {
		super(`Invalid Doc answer at ${path}`);
		this.body = { status: 422, fields: [path] };
	}
}

export function parseVisuals(payload: unknown) {
	const parsed = visualsSchema.safeParse(payload);
	if (parsed.success) return parsed.data;
	const issue = parsed.error.issues[0];
	const path = issue?.path ?? [];
	const field = path.length
		? `.${path.join(".")}`
		: issue?.code === "too_big"
			? ".3"
			: "";
	throw new DocVisualRefusal(`visuals${field}`);
}

export function visualKeys(
	visuals: z.infer<typeof visualsSchema>,
	visualSourceKey: (value: VisualSource) => string | undefined,
) {
	return visuals.flatMap((block) => {
		switch (block.kind) {
			case "table":
				return block.rows.flatMap((row) =>
					row.map(({ source }) =>
						source === undefined ? undefined : visualSourceKey(source),
					),
				);
			case "chart":
				return block.points.flatMap(({ sources }) =>
					sources.map((value) => visualSourceKey(value)),
				);
			case "diagram":
				return block.sources.map((value) => visualSourceKey(value));
			default:
				return block satisfies never;
		}
	});
}

type VisualClaimState = {
	ontology_observed?: OntologyObservation[];
	numeric_facts?: Record<string, NumericFact[]>;
};

type VisualSourceRecord = {
	label: string;
	href: string;
};

type VisualResolvers = {
	visualSourceKey: (value: VisualSource) => string | undefined;
	resolveRecord: (key: string) => VisualSourceRecord | undefined;
	ontologyKey: (definition: OntologyObservation["definition"]) => string;
};

type MetricReading = Extract<
	OntologyObservation["binding"],
	{ kind: "metric" }
>;

function metricScopeLabel(scope: MetricReading["scope"]) {
	switch (scope.surface) {
		case "home":
			return "Home";
		case "local_deals":
			return `Local Deals (owner ${scope.owner}, shortcut ${scope.shortcut})`;
		case "national_accounts":
			return `National Accounts (account ${scope.account_client_id ?? "all"})`;
	}
}

export function metricReadings(
	state: Pick<VisualClaimState, "ontology_observed">,
	key: string,
	keyFor: (definition: OntologyObservation["definition"]) => string,
) {
	return (state.ontology_observed ?? []).flatMap(({ definition, binding }) =>
		binding.kind === "metric" && keyFor(definition) === key ? [binding] : [],
	);
}

export function metricStatement({
	scope,
	count,
	parked_count,
	business_day,
}: MetricReading) {
	return `${metricScopeLabel(scope)} has ${count} open ${count === 1 ? "deal" : "deals"} and ${parked_count} parked ${parked_count === 1 ? "deal" : "deals"} on ${business_day}`;
}

function supportedMetricPoint(
	readings: MetricReading[],
	text: string,
	block: Extract<z.infer<typeof visualsSchema>[number], { kind: "chart" }>,
	label: string,
	value: number,
) {
	if (block.unit !== "deals") return false;
	const caption = label.toLowerCase();
	const title = block.title.toLowerCase();
	const parkedTitle = /\bparked\b/.test(title);
	const parkedOnlyTitle = parkedTitle && !/\bopen\b/.test(title);
	const line = block.chart === "line";
	return readings.some((reading) => {
		const scope = metricScopeLabel(reading.scope).toLowerCase();
		const parkedLabel = caption === `${scope} parked`;
		const matchesLabel = line
			? title.includes(scope) &&
				(caption === reading.business_day ||
					caption === reading.business_day.slice(0, 7))
			: caption === scope || caption === `${scope} open` || parkedLabel;
		const parked = line
			? parkedTitle
			: parkedLabel || (caption === scope && parkedOnlyTitle);
		return (
			matchesLabel &&
			text.toLowerCase().includes(metricStatement(reading).toLowerCase()) &&
			value === (parked ? reading.parked_count : reading.count)
		);
	});
}

export function validateVisuals(
	visuals: z.infer<typeof visualsSchema>,
	state: VisualClaimState,
	text: string,
	resolvers: VisualResolvers,
) {
	function resolve(value: VisualSource, path: string) {
		const key = resolvers.visualSourceKey(value);
		const record = key ? resolvers.resolveRecord(key) : undefined;
		const link =
			record &&
			visualCitation.safeParse({ label: record.label, href: record.href });
		if (!key || !link?.success) throw new DocVisualRefusal(path);
		return { key, link: link.data };
	}

	function resolveSources(sources: VisualSource[], path: string) {
		const distinct = new Map<string, z.infer<typeof visualCitation>>();
		for (const [index, source] of sources.entries()) {
			const { key, link } = resolve(source, `${path}.${index}`);
			distinct.set(key, link);
		}
		return distinct;
	}

	return visuals.map((block, index) => {
		const path = `visuals.${index}`;
		switch (block.kind) {
			case "table":
				return {
					...block,
					rows: block.rows.map((row, rowIndex) => {
						const rowPath = `${path}.rows.${rowIndex}`;
						if (row.length !== block.columns.length)
							throw new DocVisualRefusal(rowPath);
						return row.map(({ text, source }, cellIndex) => ({
							text,
							...(source !== undefined && {
								source: resolve(source, `${rowPath}.${cellIndex}.source`).link,
							}),
						}));
					}),
				};
			case "chart":
				return {
					...block,
					points: block.points.map(({ label, value, sources }, pointIndex) => {
						const pointPath = `${path}.points.${pointIndex}`;
						if (
							block.chart === "line" &&
							((!month.test(label) && !day.safeParse(label).success) ||
								(block.points[pointIndex - 1]?.label ?? "") > label)
						)
							throw new DocVisualRefusal(`${pointPath}.label`);
						const distinct = resolveSources(sources, `${pointPath}.sources`);
						const [key] = distinct.keys();
						const metrics = [...distinct.keys()].flatMap((key) =>
							metricReadings(state, key, resolvers.ontologyKey),
						);
						if (metrics.length) {
							if (
								distinct.size !== 1 ||
								!supportedMetricPoint(metrics, text, block, label, value)
							)
								throw new DocVisualRefusal(`${pointPath}.value`);
							return { label, value, sources: [...distinct.values()] };
						}
						const facts = key && state.numeric_facts?.[key];
						const exact =
							distinct.size === 1 &&
							facts &&
							facts.some(
								(fact) => fact.value === value && fact.unit === block.unit,
							);
						const count = block.unit === null && value === distinct.size;
						if (!exact && !count)
							throw new DocVisualRefusal(`${pointPath}.value`);
						return { label, value, sources: [...distinct.values()] };
					}),
				};
			case "diagram":
				return {
					...block,
					sources: [
						...resolveSources(block.sources, `${path}.sources`).values(),
					],
				};
			default:
				block satisfies never;
				throw new DocVisualRefusal(path);
		}
	});
}
