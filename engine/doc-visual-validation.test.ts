import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { fileURLToPath, pathToFileURL, URL } from "node:url";
import { parseSync } from "oxc-parser";
import { ontologyKey } from "./doc-ontology.ts";
import {
	DocVisualRefusal,
	metricReadings,
	metricStatement,
	parseVisuals,
	type VisualSource,
	validateVisuals,
	validMermaid,
	visualKeys,
} from "./doc-visual-validation.ts";

const openDealsMetric = {
	release_key: "rel-2026-01",
	kind: "metric" as const,
	key: "open_deals",
	version: 1,
};
const openDealsKey = ontologyKey(openDealsMetric);

const dealRecord = { label: "Oak Clinic Lease", href: "/deals/deal-1" };
const secondRecord = { label: "Maple Dental Suite", href: "/deals/deal-2" };
const externalRecord = {
	label: "External Signal",
	href: "https://example.test/signal",
};
const metricRecord = {
	label: "Open deals",
	href: "/api/engine/doc/turns/turn-1/ontology/rel-2026-01/metric/open_deals/1",
};

const records: Record<string, { label: string; href: string }> = {
	"deal:11111111-1111-4111-8111-111111111111": dealRecord,
	"deal:22222222-2222-4222-8222-222222222222": secondRecord,
	"territory_radar_item:33333333-3333-4333-8333-333333333333": externalRecord,
	[openDealsKey]: metricRecord,
};

const resolvers = {
	visualSourceKey: (value: VisualSource) => {
		if (typeof value === "string") return value;
		if ("release_key" in value) return ontologyKey(value);
		if ("label" in value) {
			const matches = Object.entries(records).filter(
				([, candidate]) =>
					candidate.label === value.label && candidate.href === value.href,
			);
			return matches.length === 1 ? matches[0]?.[0] : undefined;
		}
		return value.ref.kind === "knowledge" && value.version
			? `knowledge:${value.ref.id.toLowerCase()}:${value.version}`
			: `${value.ref.kind}:${value.ref.id.toLowerCase()}`;
	},
	resolveRecord: (key: string) =>
		Object.hasOwn(records, key) ? records[key] : undefined,
	ontologyKey,
};

function assertRefusal(fn: () => unknown, field: string) {
	assert.throws(fn, (error: unknown) => {
		assert.ok(error instanceof DocVisualRefusal);
		assert.deepEqual(error.body, { status: 422, fields: [field] });
		return true;
	});
}

test("validMermaid accepts safe flowcharts and timelines", () => {
	for (const diagram of [
		'flowchart TD\nx --> A["Review lease (draft)"] -->|Ready| CALL{Choose} --> END(Tour);',
		"flowchart LR\n  %% Subgraph comment\n  subgraph Review [Lease review]\n    direction TB\n    A((Start)) -.-> B([Tour]) ==> C[[LOI]] --- D[(Signed)]\n  end\n  Review --> E[/Deliver/] --> F[\\Close\\]",
		"flowchart TD\nA(((Peak))) --> B(-Note-) --> C{{Check}} --> D[/Slope\\] --> E[\\Ramp/]",
		"timeline\n  %% Timeline comment\n  title Lease Milestones\n  section 2026\n  2026-Q1 : Qualify lead : Review lease\n    : Plan tour\n  section 2027\n  2027-Q1 : Sign renewal",
	]) {
		assert.equal(validMermaid(diagram), true, diagram);
	}
});

test("validMermaid rejects unsafe keywords, directives, URLs, and malformed syntax", () => {
	for (const diagram of [
		'flowchart LR\nA-->B\nclick A "https://example.test"',
		"timeline\n2026 : href",
		"flowchart TD\nA-->B\nstyle A fill:#fff",
		"flowchart TD\nA-->B\nclassDef bad fill:#fff",
		"flowchart TD\nA-->B\n%%{init: {}}%%",
		"flowchart TD\nA-->B\n%%",
		"flowchart TD\nA-->B %% trailing comment",
		"timeline\n2026 : <b>Review</b>",
		"flowchart TD\nA[https://example.test] --> B",
		"timeline\n2026 : javascript:alert",
		"timeline\n2026 : mailto:broker",
		"flowchart TD\nA --> B\u00a0",
		"flowchart TD\rA --> B",
		"flowchart TD\nsubgraph Review\nA --> B",
		"flowchart TD\nA --> B\nend",
		"flowchart TD\nsubgraph Review\nend",
		"flowchart TD\ndirection LR\nA --> B",
		"flowchart TD\nsubgraph Review [direction LR]\nA --> B\nend",
		"sequenceDiagram\nA->>B: Review",
		"graph TD\nA --> B",
		"flowchart RL\nA --> B",
		"flowchart TD\n   ",
		"flowchart TD\nA --> call",
		"flowchart TD\nA --> 1call",
		"flowchart TD\nA --> PARTICIPANT",
		"flowchart TD\nx-->B",
		"timeline\ntitle Review",
		"timeline\n: Plan tour",
		"timeline\n2026 : Review lease\nsection 2027\n  : Missing period",
		"timeline\n2026 : Review lease\n: Unindented continuation",
		"timeline\n2026 :",
		"timeline\n2026 : Review lease :",
		"timeline\ntimeline : Review lease",
		"timeline\n2026 : accDescr",
	]) {
		assert.equal(validMermaid(diagram), false, diagram);
	}
});

test("parseVisuals validates schemas and reports exact refusal field paths", () => {
	const dealKey = "deal:11111111-1111-4111-8111-111111111111";
	const table = {
		kind: "table",
		title: "Active deals",
		columns: ["Deal", "Stage"],
		rows: [[{ text: "Oak Clinic", source: dealKey }, { text: "Touring" }]],
	};
	const chart = {
		kind: "chart",
		title: "Deal count",
		chart: "bar",
		unit: null,
		points: [{ label: "Active", value: 1, sources: [dealRecord] }],
	};
	const diagram = {
		kind: "diagram",
		title: "Deal stages",
		mermaid: "flowchart TD\nA[Tour] --> B[LOI]",
		sources: [openDealsMetric],
	};

	const parsed = parseVisuals([table, chart, diagram]);
	assert.equal(parsed.length, 3);
	assert.deepEqual(visualKeys(parsed, resolvers.visualSourceKey), [
		dealKey,
		undefined,
		dealKey,
		openDealsKey,
	]);

	assertRefusal(() => parseVisuals("not-an-array"), "visuals");
	assertRefusal(
		() => parseVisuals([table, chart, diagram, table]),
		"visuals.3",
	);
	assertRefusal(
		() => parseVisuals([{ ...table, title: "" }]),
		"visuals.0.title",
	);
	assertRefusal(
		() => parseVisuals([table, { ...diagram, mermaid: "graph TD\nA-->B" }]),
		"visuals.1.mermaid",
	);
	assertRefusal(
		() =>
			parseVisuals([
				{
					...diagram,
					sources: [{ label: "Bad", href: "//evil.example/path" }],
				},
			]),
		"visuals.0.sources.0.href",
	);
});

test("validateVisuals validates table row widths and cell source citations", () => {
	const dealKey = "deal:11111111-1111-4111-8111-111111111111";
	const valid = parseVisuals([
		{
			kind: "table",
			title: "Active deals",
			columns: ["Deal", "Stage"],
			rows: [[{ text: "Oak Clinic", source: dealKey }, { text: "Touring" }]],
		},
	]);
	assert.deepEqual(validateVisuals(valid, {}, "", resolvers), [
		{
			kind: "table",
			title: "Active deals",
			columns: ["Deal", "Stage"],
			rows: [[{ text: "Oak Clinic", source: dealRecord }, { text: "Touring" }]],
		},
	]);

	const shortRow = parseVisuals([
		{
			kind: "table",
			title: "Active deals",
			columns: ["Deal", "Stage"],
			rows: [[{ text: "Oak Clinic" }]],
		},
	]);
	assertRefusal(
		() => validateVisuals(shortRow, {}, "", resolvers),
		"visuals.0.rows.0",
	);

	const externalSource = parseVisuals([
		{
			kind: "table",
			title: "Signals",
			columns: ["Signal", "Note"],
			rows: [
				[
					{
						text: "Permit",
						source: "territory_radar_item:33333333-3333-4333-8333-333333333333",
					},
					{ text: "Filed" },
				],
			],
		},
	]);
	assertRefusal(
		() => validateVisuals(externalSource, {}, "", resolvers),
		"visuals.0.rows.0.0.source",
	);
});

test("validateVisuals enforces line chart date labels and non-decreasing order", () => {
	const deal1 = "deal:11111111-1111-4111-8111-111111111111";
	const deal2 = "deal:22222222-2222-4222-8222-222222222222";
	const validLine = parseVisuals([
		{
			kind: "chart",
			title: "Activity trend",
			chart: "line",
			unit: null,
			points: [
				{ label: "2026-09", value: 0, sources: [] },
				{ label: "2026-10-01", value: 1, sources: [deal1, deal1] },
				{ label: "2026-10-01", value: 2, sources: [deal1, deal2] },
			],
		},
	]);
	assert.deepEqual(validateVisuals(validLine, {}, "", resolvers), [
		{
			kind: "chart",
			title: "Activity trend",
			chart: "line",
			unit: null,
			points: [
				{ label: "2026-09", value: 0, sources: [] },
				{ label: "2026-10-01", value: 1, sources: [dealRecord] },
				{
					label: "2026-10-01",
					value: 2,
					sources: [dealRecord, secondRecord],
				},
			],
		},
	]);

	const badDate = parseVisuals([
		{
			kind: "chart",
			title: "Activity trend",
			chart: "line",
			unit: null,
			points: [{ label: "2026-13", value: 0, sources: [] }],
		},
	]);
	assertRefusal(
		() => validateVisuals(badDate, {}, "", resolvers),
		"visuals.0.points.0.label",
	);

	const outOfOrder = parseVisuals([
		{
			kind: "chart",
			title: "Activity trend",
			chart: "line",
			unit: null,
			points: [
				{ label: "2026-10", value: 0, sources: [] },
				{ label: "2026-09", value: 0, sources: [] },
			],
		},
	]);
	assertRefusal(
		() => validateVisuals(outOfOrder, {}, "", resolvers),
		"visuals.0.points.1.label",
	);
});

test("metricStatement, metricReadings, and metric chart validation match open and parked counts", () => {
	const homeBinding = {
		kind: "metric" as const,
		scope: { surface: "home" as const },
		business_day: "2026-06-15",
		count: 1,
		parked_count: 2,
	};
	const localBinding = {
		kind: "metric" as const,
		scope: {
			surface: "local_deals" as const,
			owner: "joe" as const,
			shortcut: "all" as const,
		},
		business_day: "2026-06-15",
		count: 3,
		parked_count: 1,
	};
	const nationalBinding = {
		kind: "metric" as const,
		scope: {
			surface: "national_accounts" as const,
			account_client_id: null,
		},
		business_day: "2026-06-15",
		count: 0,
		parked_count: 0,
	};

	assert.equal(
		metricStatement(homeBinding),
		"Home has 1 open deal and 2 parked deals on 2026-06-15",
	);
	assert.equal(
		metricStatement(localBinding),
		"Local Deals (owner joe, shortcut all) has 3 open deals and 1 parked deal on 2026-06-15",
	);
	assert.equal(
		metricStatement(nationalBinding),
		"National Accounts (account all) has 0 open deals and 0 parked deals on 2026-06-15",
	);

	const state = {
		ontology_observed: [
			{ definition: openDealsMetric, binding: homeBinding },
			{ definition: openDealsMetric, binding: localBinding },
			{
				definition: { ...openDealsMetric, version: 2 },
				binding: nationalBinding,
			},
		],
	};
	assert.deepEqual(metricReadings(state, openDealsKey, ontologyKey), [
		homeBinding,
		localBinding,
	]);

	const answerText = `${metricStatement(homeBinding)}. ${metricStatement(localBinding)}.`;

	const bar = parseVisuals([
		{
			kind: "chart",
			title: "Open and parked deals",
			chart: "bar",
			unit: "deals",
			points: [
				{ label: "Home", value: 1, sources: [openDealsMetric] },
				{ label: "Home open", value: 1, sources: [openDealsMetric] },
				{ label: "Home parked", value: 2, sources: [openDealsMetric] },
				{
					label: "Local Deals (owner joe, shortcut all)",
					value: 3,
					sources: [openDealsMetric],
				},
			],
		},
	]);
	assert.equal(validateVisuals(bar, state, answerText, resolvers).length, 1);

	const parkedOnlyBar = parseVisuals([
		{
			kind: "chart",
			title: "Parked deals by scope",
			chart: "bar",
			unit: "deals",
			points: [{ label: "Home", value: 2, sources: [openDealsMetric] }],
		},
	]);
	assert.equal(
		validateVisuals(parkedOnlyBar, state, answerText, resolvers).length,
		1,
	);

	const lineMetric = parseVisuals([
		{
			kind: "chart",
			title: "Home parked deals",
			chart: "line",
			unit: "deals",
			points: [{ label: "2026-06", value: 2, sources: [openDealsMetric] }],
		},
	]);
	assert.equal(
		validateVisuals(lineMetric, state, answerText, resolvers).length,
		1,
	);

	const openLineMetric = parseVisuals([
		{
			kind: "chart",
			title: "Home open deals",
			chart: "line",
			unit: "deals",
			points: [{ label: "2026-06-15", value: 1, sources: [openDealsMetric] }],
		},
	]);
	assert.equal(
		validateVisuals(openLineMetric, state, answerText, resolvers).length,
		1,
	);

	assertRefusal(
		() => validateVisuals(bar, state, "Home has 1 open deal.", resolvers),
		"visuals.0.points.0.value",
	);

	const wrongUnit = parseVisuals([
		{
			kind: "chart",
			title: "Open deals",
			chart: "bar",
			unit: null,
			points: [{ label: "Home", value: 1, sources: [openDealsMetric] }],
		},
	]);
	assertRefusal(
		() => validateVisuals(wrongUnit, state, answerText, resolvers),
		"visuals.0.points.0.value",
	);

	const wrongValue = parseVisuals([
		{
			kind: "chart",
			title: "Open and parked deals",
			chart: "bar",
			unit: "deals",
			points: [{ label: "Home", value: 2, sources: [openDealsMetric] }],
		},
	]);
	assertRefusal(
		() => validateVisuals(wrongValue, state, answerText, resolvers),
		"visuals.0.points.0.value",
	);

	const multiSource = parseVisuals([
		{
			kind: "chart",
			title: "Open deals",
			chart: "bar",
			unit: "deals",
			points: [
				{
					label: "Home",
					value: 1,
					sources: [
						openDealsMetric,
						"deal:11111111-1111-4111-8111-111111111111",
					],
				},
			],
		},
	]);
	assertRefusal(
		() => validateVisuals(multiSource, state, answerText, resolvers),
		"visuals.0.points.0.value",
	);
});

test("validateVisuals verifies numeric_facts and count-unit charts and deduplicates diagram sources", () => {
	const deal1 = "deal:11111111-1111-4111-8111-111111111111";
	const deal2 = "deal:22222222-2222-4222-8222-222222222222";
	const state = {
		numeric_facts: {
			[deal1]: [
				{ value: 3200, unit: "sqft" as const },
				{ value: 45, unit: "usd" as const },
			],
		},
	};

	const exactFact = parseVisuals([
		{
			kind: "chart",
			title: "Suite size",
			chart: "bar",
			unit: "sqft",
			points: [{ label: "Oak Clinic", value: 3200, sources: [deal1, deal1] }],
		},
	]);
	assert.deepEqual(validateVisuals(exactFact, state, "", resolvers), [
		{
			kind: "chart",
			title: "Suite size",
			chart: "bar",
			unit: "sqft",
			points: [{ label: "Oak Clinic", value: 3200, sources: [dealRecord] }],
		},
	]);

	const wrongFactUnit = parseVisuals([
		{
			kind: "chart",
			title: "Suite rent",
			chart: "bar",
			unit: "usd",
			points: [{ label: "Oak Clinic", value: 3200, sources: [deal1] }],
		},
	]);
	assertRefusal(
		() => validateVisuals(wrongFactUnit, state, "", resolvers),
		"visuals.0.points.0.value",
	);

	const wrongCount = parseVisuals([
		{
			kind: "chart",
			title: "Deals found",
			chart: "bar",
			unit: null,
			points: [{ label: "Active", value: 2, sources: [deal1, deal1] }],
		},
	]);
	assertRefusal(
		() => validateVisuals(wrongCount, state, "", resolvers),
		"visuals.0.points.0.value",
	);

	const diagram = parseVisuals([
		{
			kind: "diagram",
			title: "Deal path",
			mermaid: "flowchart LR\nA[Tour] --> B[LOI]",
			sources: [deal1, deal2, deal1],
		},
	]);
	assert.deepEqual(validateVisuals(diagram, state, "", resolvers), [
		{
			kind: "diagram",
			title: "Deal path",
			mermaid: "flowchart LR\nA[Tour] --> B[LOI]",
			sources: [dealRecord, secondRecord],
		},
	]);

	const unknownDiagramSource = parseVisuals([
		{
			kind: "diagram",
			title: "Deal path",
			mermaid: "flowchart LR\nA[Tour] --> B[LOI]",
			sources: [deal1, "deal:99999999-9999-4999-8999-999999999999"],
		},
	]);
	assertRefusal(
		() => validateVisuals(unknownDiagramSource, state, "", resolvers),
		"visuals.0.sources.1",
	);
});

test("doc-visual-validation has no transitive runtime import back to doc-tools", () => {
	const entry = fileURLToPath(
		new URL("./doc-visual-validation.ts", import.meta.url),
	);
	const docTools = fileURLToPath(new URL("./doc-tools.ts", import.meta.url));
	const visited = new Set<string>();
	const queue = [entry];

	while (queue.length) {
		const current = queue.pop();
		if (!current || visited.has(current)) continue;
		visited.add(current);
		const source = readFileSync(current, "utf8");
		const { module } = parseSync(current, source);
		const specifiers = [
			...module.staticImports
				.filter(
					({ entries }) =>
						entries.length === 0 || entries.some((entry) => !entry.isType),
				)
				.map(({ moduleRequest }) => moduleRequest.value),
			...module.staticExports
				.flatMap(({ entries }) => entries)
				.flatMap(({ isType, moduleRequest }) =>
					!isType && moduleRequest ? [moduleRequest.value] : [],
				),
			...module.dynamicImports.flatMap(({ moduleRequest }) => {
				const raw = source.slice(moduleRequest.start, moduleRequest.end);
				const match = /^["'](\.[^"']+)["']$/.exec(raw);
				return match?.[1] ? [match[1]] : [];
			}),
		];
		for (const specifier of specifiers) {
			if (!specifier.startsWith(".")) continue;
			const target = fileURLToPath(new URL(specifier, pathToFileURL(current)));
			if (!visited.has(target)) queue.push(target);
		}
	}

	assert.equal(visited.has(docTools), false);
});
