import { sql, type Transaction } from "kysely";
import { z } from "zod";
import type { KnowledgeRevisionKey } from "../../shared/knowledge.ts";
import type {
	KnowledgeDistilledUnit,
	KnowledgeManifest,
	KnowledgeManifestRehearsal,
	KnowledgeRehearsedFile,
	KnowledgeRuleConflict,
} from "../../shared/knowledge-manifest.ts";
import type { DB } from "../next-database.d.ts";
import { createSharedKnowledgeDraft, knowledgeDraftFields } from "./drafts.ts";

const { revision, scopes, sources, topics, supersedes_item_ids } =
	knowledgeDraftFields.shape;
const { title: text } = revision.shape;
const { deal_kind, practice_type, phase } = scopes.element.shape;
const day = sources.element.shape.observed_on.unwrap().unwrap();

// One source row names the exact file version, so a replay can tell an unchanged file from a changed one.
const fileVersion = / sha256:[0-9a-f]{64}$/;
const locator = text.refine((value) => !fileVersion.test(value));
const distinct = (values: readonly string[]) =>
	new Set(values).size === values.length;

// A rule of thumb holds only a measured value, so a written preference is a rubric.
const kindOf = ({
	lesson_class,
	unit,
}: Pick<KnowledgeDistilledUnit, "lesson_class" | "unit">) => {
	if (lesson_class === "lesson") return "lesson";
	if (lesson_class === "preference") return "rubric";
	return unit === "procedure" ? "procedure" : "company_rule";
};

const unit = z
	.strictObject({
		child_key: topics.element,
		lesson_class: z.enum(["lesson", "preference", "rule"]),
		unit: z.enum(["recording", "procedure"]),
		title: text,
		topic: topics.element,
		actions: z.array(text).min(1),
		applies_to: z.strictObject({ deal_kind, practice_type, phase }),
		timing: text.nullable(),
		exceptions: z.array(text),
		citations: z
			.array(z.strictObject({ locator, observed_on: day.nullable() }))
			.min(1)
			.refine((cited) => distinct(cited.map((entry) => entry.locator))),
		supersedes_item_ids: supersedes_item_ids.unwrap(),
	})
	.refine(
		(distilled) =>
			distilled.lesson_class !== "lesson" ||
			!distilled.supersedes_item_ids.length,
		{ path: ["supersedes_item_ids"] },
	)
	.refine(
		(distilled) =>
			kindOf(distilled) !== "company_rule" ||
			Object.values(distilled.applies_to).some(Boolean),
		{ path: ["applies_to"] },
	);

const file = z.discriminatedUnion("access", [
	z.strictObject({
		locator,
		access: z.literal("obtained"),
		fingerprint: z.string().regex(/^[0-9a-f]{64}$/),
		units: z
			.array(unit)
			.min(1)
			.refine((units) => distinct(units.map((entry) => entry.child_key))),
	}),
	z.strictObject({ locator, access: z.literal("blocked"), reason: text }),
]);

export const knowledgeManifest = z
	.strictObject({ manifest_on: day, files: z.array(file).min(1) })
	.refine(
		({ files }) =>
			distinct(files.map((entry) => entry.locator)) &&
			distinct(
				files.flatMap((entry) =>
					entry.access === "obtained" ? [entry.fingerprint] : [],
				),
			),
		{ path: ["files"] },
	) satisfies z.ZodType<KnowledgeManifest>;
type Manifest = z.infer<typeof knowledgeManifest>;
type Unit = z.infer<typeof unit>;

const classLines = {
	lesson: "Lesson: an example to learn from, not a requirement.",
	preference: "Preference: how Joe and Dell usually choose; not binding.",
	rule: "Rule: binding once a partner approves this exact version.",
} as const;

function distilledNotes(distilled: KnowledgeDistilledUnit) {
	const procedure = distilled.unit === "procedure";
	return [
		`${classLines[distilled.lesson_class]} From a ${distilled.unit}.`,
		procedure ? "Steps:" : "Actions:",
		...distilled.actions.map((action, index) =>
			procedure ? `${index + 1}. ${action}` : `- ${action}`,
		),
		...(distilled.timing ? [`Timing: ${distilled.timing}`] : []),
		...(distilled.exceptions.length
			? ["Exceptions:", ...distilled.exceptions.map((entry) => `- ${entry}`)]
			: []),
	].join("\n");
}

const ruleKinds = ["company_rule", "procedure", "rubric", "doctrine"];
const unitRef = (fileLocator: string, distilled: Unit) =>
	JSON.stringify([fileLocator, distilled.child_key]);

async function liveRuleConflicts(
	db: Transaction<DB>,
	units: readonly { ref: string; unit: Unit }[],
) {
	const wanted = units
		.filter(({ unit }) => unit.lesson_class !== "lesson")
		.map(({ ref, unit }) => ({
			ref,
			topic: unit.topic,
			...unit.applies_to,
			supersedes: unit.supersedes_item_ids,
		}));
	if (!wanted.length) return [];
	const { rows } = await sql<KnowledgeRuleConflict & { ref: string }>`
		select u.ref, r.item_id, r.version, r.title, i.kind
		from jsonb_to_recordset(${JSON.stringify(wanted)}::jsonb) as u(ref text, topic text,
			deal_kind text, practice_type text, phase text, supersedes uuid[])
		join knowledge_item i on i.private_to_user_id is null and (i.id = any(u.supersedes)
			or i.kind = any(${ruleKinds}::text[]) and exists (
				select from knowledge_revision_topic t where t.item_id = i.id and t.topic = u.topic))
		cross join lateral live_knowledge_revision(i.id) r
		where i.id = any(u.supersedes) or exists (
			select from knowledge_revision_topic t
			where (t.item_id, t.version, t.topic) = (r.item_id, r.version, u.topic)
		) and (not exists (
			select from knowledge_scope s where (s.item_id, s.version) = (r.item_id, r.version)
		) or exists (
			select from knowledge_scope s where (s.item_id, s.version) = (r.item_id, r.version)
				and (s.deal_kind is null or u.deal_kind is null or s.deal_kind = u.deal_kind)
				and (s.practice_type is null or u.practice_type is null or s.practice_type = u.practice_type)
				and (s.phase is null or u.phase is null or s.phase = u.phase)
		))
		order by r.title, r.item_id
	`.execute(db);
	return rows;
}

async function citedFileVersions(db: Transaction<DB>, manifest: Manifest) {
	const locators = manifest.files.map((entry) => entry.locator);
	const fingerprints = manifest.files.flatMap((entry) =>
		entry.access === "obtained" ? [entry.fingerprint] : [],
	);
	const { rows } = await sql<{
		versions: { locator: string; fingerprint: string }[] | null;
	}>`
		select jsonb_agg(distinct jsonb_build_object('locator', cited.locator, 'fingerprint', cited.fingerprint)) as versions
		from knowledge_source s
		cross join lateral (select substring(s.locator from '^(.+) sha256:[0-9a-f]{64}$') as locator,
			substring(s.locator from ' sha256:([0-9a-f]{64})$') as fingerprint) cited
		where s.locator ~ ' sha256:[0-9a-f]{64}$'
			and (cited.locator = any(${locators}::text[]) or cited.fingerprint = any(${fingerprints}::text[]))
	`.execute(db);
	return rows[0]?.versions ?? [];
}

export async function rehearseManifest(
	db: Transaction<DB>,
	manifest: Manifest,
): Promise<KnowledgeManifestRehearsal> {
	const cited = await citedFileVersions(db, manifest);
	const known = new Set(cited.map((version) => version.fingerprint));
	const fresh = manifest.files.flatMap((entry) =>
		entry.access === "obtained" && !known.has(entry.fingerprint)
			? entry.units.map((unit) => ({ ref: unitRef(entry.locator, unit), unit }))
			: [],
	);
	const conflicts = await liveRuleConflicts(db, fresh);
	const files = manifest.files.map((entry): KnowledgeRehearsedFile => {
		if (entry.access === "blocked")
			return {
				locator: entry.locator,
				outcome: "blocked",
				reason: entry.reason,
				units: [],
			};
		const prior = cited
			.filter((version) => version.locator === entry.locator)
			.map((version) => version.fingerprint);
		const unchanged = known.has(entry.fingerprint);
		return {
			locator: entry.locator,
			outcome: unchanged ? "unchanged" : prior.length ? "changed" : "new",
			fingerprint: entry.fingerprint,
			prior_fingerprints: prior,
			units: unchanged
				? []
				: entry.units.map((distilled) => ({
						...distilled,
						kind: kindOf(distilled),
						notes: distilledNotes(distilled),
						conflicts: conflicts
							.filter(({ ref }) => ref === unitRef(entry.locator, distilled))
							.map(({ ref: _ref, ...conflict }) => conflict),
						draft: null,
					})),
		};
	});
	return { manifest_on: manifest.manifest_on, committed: false, files };
}

type Obtained = Extract<Manifest["files"][number], { access: "obtained" }>;

const draftUnit = (
	tx: Transaction<DB>,
	manifest_on: string,
	entry: Obtained,
	distilled: Unit,
) =>
	createSharedKnowledgeDraft(tx, {
		kind: kindOf(distilled),
		revision: { title: distilled.title, notes: distilledNotes(distilled) },
		sources: [
			...distilled.citations,
			{
				locator: `${entry.locator} sha256:${entry.fingerprint}`,
				observed_on: manifest_on,
			},
		],
		scopes: Object.values(distilled.applies_to).some(Boolean)
			? [distilled.applies_to]
			: [],
		topics: [distilled.topic],
		supersedes_item_ids: distilled.supersedes_item_ids,
	});

export async function importManifest(
	tx: Transaction<DB>,
	manifest: Manifest,
): Promise<KnowledgeManifestRehearsal> {
	// Partners importing the same file version at once must see each other's drafts.
	const fingerprints = manifest.files.flatMap((entry) =>
		entry.access === "obtained" ? [entry.fingerprint] : [],
	);
	await sql`select pg_advisory_xact_lock(hashtextextended('knowledge file ' || f, 0))
		from unnest(${fingerprints}::text[]) f order by f`.execute(tx);
	const rehearsal = await rehearseManifest(tx, manifest);
	const files: KnowledgeRehearsedFile[] = [];
	for (const [index, planned] of rehearsal.files.entries()) {
		const entry = manifest.files[index];
		if (
			entry?.access !== "obtained" ||
			(planned.outcome !== "new" && planned.outcome !== "changed")
		) {
			files.push(planned);
			continue;
		}
		const drafts: KnowledgeRevisionKey[] = [];
		for (const distilled of entry.units)
			drafts.push(await draftUnit(tx, manifest.manifest_on, entry, distilled));
		files.push({
			...planned,
			units: planned.units.map((unit, at) => ({
				...unit,
				draft: drafts[at] ?? null,
			})),
		});
	}
	return { ...rehearsal, committed: true, files };
}
