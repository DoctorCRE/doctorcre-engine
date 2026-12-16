import { sql, type Transaction } from "kysely";
import { z } from "zod";
import { meetingsFromSnapshot } from "./calendar/meetings.ts";
import { comparisonContext, docMeetingId } from "./doc-reads.ts";
import { variantAxes } from "./email-templates/template.ts";
import type { DB } from "./next-database.d.ts";
import { UUID } from "./uuid.ts";

const id = z
	.string()
	.regex(UUID)
	.transform((value) => value.toLowerCase());
const number = z.number().int().min(1).max(2147483647);
const slug = z.string().regex(/^[a-z][a-z0-9_-]{0,62}$/);
const activeKind = z.enum(["party", "deal"]);
const hypothesisKind = z.enum(["party", "deal", "offer"]);
const businessKind = z.enum([
	"party",
	"deal",
	"offer",
	"activity_link",
	"email",
]);
const workingKind = z.enum([...businessKind.options, "knowledge"]);
const activeRef = z.strictObject({
	kind: activeKind,
	id,
	last_position: number,
});
const hypothesisRef = activeRef.extend({ kind: hypothesisKind });
const verifiedRef = z.union([
	hypothesisRef.extend({
		kind: businessKind,
		revision: z.strictObject({
			change_sha256: z.string().regex(/^[0-9a-f]{64}$/),
		}),
	}),
	hypothesisRef.extend({
		kind: z.literal("knowledge"),
		revision: z.strictObject({ version: number }),
	}),
]);
const decisionFields = {
	resolved_choices: z.array(z.strictObject({ key: slug, value: slug })),
	slot_keys: z.array(slug),
};
const pendingDecision = z.discriminatedUnion("kind", [
	z.strictObject({
		kind: z.literal("template"),
		key: z.string().regex(/^[a-z][a-z0-9_]{0,62}$/),
		...decisionFields,
	}),
	z.strictObject({ kind: z.literal("draft"), key: id, ...decisionFields }),
]);

const workingState = z.strictObject({
	version: z.literal(1),
	active_entities: z.array(activeRef),
	hypotheses: z.array(hypothesisRef),
	verified_refs: z.array(verifiedRef),
	pending_decisions: z.array(pendingDecision),
});
const ref = z.strictObject({ kind: z.string().regex(/^[a-z][a-z0-9_]*$/), id });
const accountableKind = z.enum([
	"party",
	"deal",
	"client",
	"lead",
	"contact",
	"vendor",
	"offer",
	"activity_link",
	"email",
	"document",
	"knowledge",
	"knowledge_source",
	"reply_draft",
	"doc_email_draft",
	"territory_radar_item",
	"meeting",
]);
const observation = ref.extend({ version: number.optional() });
const observations = z.array(observation);

export type DocWorkingState = z.infer<typeof workingState>;
export type DocSourceRef = z.infer<typeof ref>;
export type DocObservation = z.infer<typeof observation>;
export type DocVerifiedRef = z.infer<typeof verifiedRef>;
export type DocPendingDecision = z.infer<typeof pendingDecision>;

export type DocContinuityEvidence = {
	observed: DocObservation[];
	verified: DocVerifiedRef[];
	covered_reads: number;
	incomplete?: true;
	hypotheses?: DocSourceRef[];
	pending_decisions?: DocPendingDecision[];
	closed_decisions?: Pick<DocPendingDecision, "kind" | "key">[];
};

const ascii = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
export const docSourceKey = ({ kind, id }: DocSourceRef) => `${kind}:${id}`;

export function docWorkingSource(source: DocObservation): DocObservation {
	return ["client", "lead", "contact", "vendor"].includes(source.kind)
		? { kind: "party", id: source.id }
		: source;
}
const decisionKey = ({ kind, key }: Pick<DocPendingDecision, "kind" | "key">) =>
	`${kind}:${key}`;
const observationKey = (source: DocObservation) =>
	`${docSourceKey(source)}${source.version === undefined ? "" : `:${source.version}`}`;
const observationOrder = (a: DocObservation, b: DocObservation) =>
	ascii(observationKey(a), observationKey(b));

export function unionDocObservations(
	...groups: DocObservation[][]
): DocObservation[] {
	return [
		...new Map(
			groups.flat().map((entry) => [observationKey(entry), entry]),
		).values(),
	].sort(observationOrder);
}

export function parseDocObservations(value: unknown): DocObservation[] | null {
	return observations.safeParse(value).data ?? null;
}

const deliveredSources = z.array(
	z.object({
		ref: ref.extend({ kind: accountableKind }),
		version: number.optional(),
	}),
);

export function docAnswerRefs(sources: unknown): DocObservation[] | null {
	return (
		deliveredSources
			.safeParse(sources)
			.data?.map(({ ref, version }) =>
				ref.kind === "knowledge" && version !== undefined
					? { ...ref, version }
					: ref,
			) ?? null
	);
}

export function parseProviderSources(value: unknown): DocSourceRef[] | null {
	return (
		z.array(ref.extend({ kind: accountableKind })).safeParse(value).data ?? null
	);
}

export function isAccountableDocSource(source: DocSourceRef) {
	return accountableKind.safeParse(source.kind).success;
}

export function docContextRefs(context: unknown): DocObservation[] | null {
	if (context == null) return [];
	const picks = comparisonContext.safeParse(context).data;
	if (picks) return picks.records;
	const record = ref
		.extend({
			clause: z.object({ document_id: id }).optional(),
			documents: z.array(z.object({ document_id: id })).optional(),
			deal_id: id.optional(),
			activity_id: id.optional(),
			email_revision: z.object({ draft_id: id }).optional(),
			version: number.optional(),
		})
		.strip()
		.safeParse(context).data;
	if (!record) return null;
	const {
		kind,
		id: recordId,
		clause,
		documents,
		deal_id,
		activity_id,
		email_revision,
		version,
	} = record;
	return [
		{
			kind,
			id: recordId,
			...(kind === "knowledge" && version !== undefined && { version }),
		},
		...(clause ? [{ kind: "document", id: clause.document_id }] : []),
		...(deal_id ? [{ kind: "deal", id: deal_id }] : []),
		...(kind === "reply_draft" && activity_id
			? [{ kind: "email", id: activity_id }]
			: []),
		...(email_revision
			? [{ kind: "doc_email_draft", id: email_revision.draft_id }]
			: []),
		...(documents ?? []).map(({ document_id }) => ({
			kind: "document",
			id: document_id,
		})),
	];
}

const mailbox = (
	source: ReturnType<typeof sql.ref>,
	owner: string,
) => sql`exists (
	select from email_mailbox m where m.activity_id = ${source} and m.user_id = ${owner}::uuid
)`;

function workingSourceCases(owner: string) {
	return sql`
		when 'deal' then exists (select from deal where id = wanted.id)
		when 'party' then exists (select from party where id = wanted.id)
			or exists (select from merged_party m join party p on p.id = m.survivor_id where m.id = wanted.id)
		when 'offer' then exists (select from offer o join deal d on d.id = o.deal_id where o.id = wanted.id)
		when 'activity_link' then exists (
			select from activity a join activity_about link on link.activity_id = a.id
			where a.id = wanted.id and (a.kind <> 'email' or ${mailbox(sql.ref("a.id"), owner)})
		)
		when 'email' then exists (
			select from email e join activity a on a.id = e.activity_id
			where e.activity_id = wanted.id and ${mailbox(sql.ref("e.activity_id"), owner)}
		)
		when 'knowledge' then exists (
			select from knowledge_revision r join knowledge_source s on (s.item_id, s.version) = (r.item_id, r.version)
			where r.item_id = wanted.id and r.status in ('approved', 'reference')
				and (wanted.version is null or r.version = wanted.version)
				and knowledge_source_accessible_to(${owner}::uuid, s.activity_id, s.document_id, s.deal_id)
		)`;
}

function accessibleSources(owner: string) {
	return sql`case wanted.kind
		${workingSourceCases(owner)}
		when 'client' then exists (select from client c join party p on p.id = c.party_id where c.party_id = wanted.id)
		when 'lead' then exists (
			select from party_role r join party p on p.id = r.party_id
			where r.party_id = wanted.id and r.role = 'lead'
				and r.stage not in ('active_deal', 'closed_won') and r.lead_client_id is null
				and not exists (select from client where party_id = wanted.id)
				and not exists (select from deal_party where party_id = wanted.id and role in ('client', 'client_contact'))
		)
		when 'contact' then exists (
			select from party_company pc join client c on c.party_id = pc.company_id
			join party p on p.id = pc.person_id where pc.person_id = wanted.id
			and (pc.started_on is null or pc.started_on <= current_date)
			and (pc.ended_on is null or pc.ended_on > current_date)
		)
		when 'vendor' then exists (
			select from party p join party_role r on r.party_id = p.id
			where p.id = wanted.id and r.role in ('vendor', 'corporate_vendor')
		)
		when 'reply_draft' then exists (
			select from reply_draft r where r.id = wanted.id and r.owner_user_id = ${owner}::uuid
				and r.status = 'pending' and ${mailbox(sql.ref("r.email_activity_id"), owner)}
		)
		when 'doc_email_draft' then exists (
			select from doc_email_draft d where d.id = wanted.id and d.owner_user_id = ${owner}::uuid
				and (case d.target_kind
					when 'deal' then exists (select from deal where id = d.target_id)
					else exists (select from party where id = d.target_id) end)
		)
		when 'document' then exists (
			select from document d where d.id = wanted.id and
				knowledge_source_accessible_to(${owner}::uuid, null, d.id, d.deal_id)
		)
		when 'knowledge_source' then exists (
			select from knowledge_source s join knowledge_revision r on (r.item_id, r.version) = (s.item_id, s.version)
			where s.id = wanted.id and r.status in ('approved', 'reference')
				and knowledge_source_accessible_to(${owner}::uuid, s.activity_id, s.document_id, s.deal_id)
		)
		when 'territory_radar_item' then
			exists (select from next.app_user u where u.id = ${owner}::uuid and u.is_account_partner)
			and exists (select from next.territory_radar_item i where i.id = wanted.id)
		else false end`;
}

function requestedSources(sources: DocObservation[]) {
	return sql`jsonb_to_recordset(${JSON.stringify(sources)}::jsonb) as wanted(kind text, id uuid, version int)`;
}

async function visibleMeetingSources(
	tx: Transaction<DB>,
	owner: string,
	sources: DocObservation[],
) {
	const wanted = new Set(
		sources.filter(({ kind }) => kind === "meeting").map(observationKey),
	);
	if (!wanted.size) return [];
	const { rows } = await sql<{ snapshot: unknown }>`
		select a.snapshot from calendar_agenda a
		join app_user u on u.id = a.user_id and u.is_account_partner
		where exists (select from app_user viewer where viewer.id = ${owner}::uuid and viewer.is_account_partner)
	`.execute(tx);
	const now = new Date();
	return rows.flatMap(({ snapshot }) =>
		(
			meetingsFromSnapshot(snapshot, now, {
				fromMs: Number.NEGATIVE_INFINITY,
				untilMs: Number.POSITIVE_INFINITY,
				reviews: false,
			})?.items ?? []
		)
			.map((meeting) =>
				docSourceKey({ kind: "meeting", id: docMeetingId(meeting) }),
			)
			.filter((key) => wanted.has(key)),
	);
}

export async function visibleDocSources(
	tx: Transaction<DB>,
	owner: string,
	sources: DocObservation[],
) {
	if (!sources.length) return new Set<string>();
	const { rows } = await sql<{
		kind: string;
		id: string;
		version: number | null;
	}>`
		select wanted.* from ${requestedSources(sources)} where ${accessibleSources(owner)}
	`.execute(tx);
	return new Set([
		...rows.map(({ version, ...source }) =>
			observationKey(version === null ? source : { ...source, version }),
		),
		...(await visibleMeetingSources(tx, owner, sources)),
	]);
}

export function hasDocSource(visible: Set<string>, source: DocObservation) {
	return visible.has(observationKey(source));
}

const ledgerMatch = (field: string) => sql`wanted.id::text in (
	c.record ->> ${field}::text, c.old_value ->> ${field}::text, c.new_value ->> ${field}::text
)`;

function ledgerRows(owner: string) {
	return sql`case wanted.kind
		when 'party' then
			(c.table_name in ('party', 'merged_party') and ${ledgerMatch("id")})
			or (c.table_name = 'party_role' and ${ledgerMatch("party_id")})
		when 'deal' then
			(c.table_name = 'deal' and ${ledgerMatch("id")})
			or (c.table_name in ('deal_phase_change', 'deal_party', 'deal_property') and ${ledgerMatch("deal_id")})
			or (c.table_name in ('offer', 'introduction') and c.record ->> 'id' in (
				select id::text from offer where deal_id = wanted.id and c.table_name = 'offer'
				union all select id::text from introduction where deal_id = wanted.id and c.table_name = 'introduction'
				union all select h.record ->> 'id' from change h where h.table_name = c.table_name
					and wanted.id::text in (h.old_value ->> 'deal_id', h.new_value ->> 'deal_id')
			))
		when 'offer' then
			(c.table_name = 'offer' and ${ledgerMatch("id")})
			or (c.table_name in ('offer_claim', 'offer_document') and ${ledgerMatch("offer_id")})
		when 'activity_link' then
			(c.table_name = 'activity' and ${ledgerMatch("id")})
			or (c.table_name = 'activity_about' and ${ledgerMatch("activity_id")})
		when 'email' then
			(c.table_name = 'activity' and ${ledgerMatch("id")})
			or (c.table_name in ('email', 'email_recipient') and ${ledgerMatch("activity_id")})
			or (c.table_name = 'email_mailbox' and exists (
				select from (values (c.record || coalesce(c.old_value, '{}'::jsonb)),
					(c.record || coalesce(c.new_value, '{}'::jsonb))) as side(key)
				where side.key ->> 'activity_id' = wanted.id::text
					and side.key ->> 'user_id' = ${owner}::text
			))
		else false end`;
}

type LiveRef = DocSourceRef & { marker: string | null; version: number | null };

const markerTables = [
	"party",
	"party_role",
	"merged_party",
	"deal",
	"deal_phase_change",
	"deal_party",
	"deal_property",
	"offer",
	"introduction",
	"offer_claim",
	"offer_document",
	"activity",
	"activity_about",
	"email",
	"email_recipient",
	"email_mailbox",
];

async function liveWorkingRefs(
	tx: Transaction<DB>,
	owner: string,
	sources: DocSourceRef[],
) {
	if (!sources.length) return new Map<string, LiveRef>();
	const { rows } = await sql<LiveRef>`
		select wanted.kind, wanted.id, case when wanted.kind <> 'knowledge' then (
			select encode(sha256(convert_to(array_to_string(array_agg(distinct c.id order by c.id), ','), 'UTF8')), 'hex')
			from change c where c.table_name = any(${markerTables}::text[]) and ${ledgerRows(owner)}
		) end as marker, case when wanted.kind = 'knowledge' then (
			select version from live_knowledge_revision(wanted.id) where status = 'approved'
		) end as version
		from ${requestedSources(sources)}
		cross join lateral (select case wanted.kind ${workingSourceCases(owner)} else false end as visible) access
		where case when wanted.kind = 'knowledge' then (
			exists (select from knowledge_item i where i.id = wanted.id)
			and (exists (select from live_knowledge_revision(wanted.id))
				or not exists (select from knowledge_source s where s.item_id = wanted.id)
					and not exists (select from knowledge_item i where i.id = wanted.id and i.private_to_user_id is not null)
				or access.visible)
		) else access.visible end
	`.execute(tx);
	return new Map(rows.map((source) => [docSourceKey(source), source]));
}

function verifiedPin(
	source: LiveRef,
	last_position: number,
): DocVerifiedRef | null {
	const kind = businessKind.safeParse(source.kind).data;
	if (kind && source.marker)
		return {
			kind,
			id: source.id,
			last_position,
			revision: { change_sha256: source.marker },
		};
	if (source.kind === "knowledge" && source.version !== null)
		return {
			kind: "knowledge",
			id: source.id,
			last_position,
			revision: { version: source.version },
		};
	return null;
}

/** @public */
export async function captureDocReadEvidence(
	tx: Transaction<DB>,
	owner: string,
	position: number,
	evidence: DocContinuityEvidence,
	read: {
		observed: DocObservation[];
		verified?: DocObservation[];
		complete: boolean;
		reads?: number;
	},
): Promise<void> {
	const observed = parseDocObservations(read.observed);
	const verified = parseDocObservations(read.verified ?? []);
	if (!read.complete || !observed?.every(isAccountableDocSource) || !verified)
		evidence.incomplete = true;
	const supplied = verified ?? [];
	const workingRefs = supplied
		.map(docWorkingSource)
		.filter(({ kind }) => workingKind.safeParse(kind).success);
	const live = await liveWorkingRefs(tx, owner, workingRefs);
	for (const source of workingRefs) {
		const current = live.get(docSourceKey(source));
		const pin = current && verifiedPin(current, position);
		if (
			pin &&
			(source.version === undefined ||
				("version" in pin.revision && pin.revision.version === source.version))
		)
			evidence.verified.push(pin);
	}
	evidence.observed = unionDocObservations(
		evidence.observed,
		observed ?? [],
		supplied,
	);
	evidence.covered_reads += read.reads ?? 1;
}

const newest = (
	a: z.infer<typeof hypothesisRef> | DocVerifiedRef,
	b: z.infer<typeof hypothesisRef> | DocVerifiedRef,
) =>
	b.last_position - a.last_position || ascii(docSourceKey(a), docSourceKey(b));
function latestRefs<T extends z.infer<typeof hypothesisRef> | DocVerifiedRef>(
	entries: T[],
): T[] {
	return [
		...new Map(
			[...entries]
				.sort(newest)
				.reverse()
				.map((entry) => [docSourceKey(entry), entry]),
		).values(),
	].sort(newest);
}

function jsonbBytes(state: DocWorkingState) {
	// Every string in the closed shape is ASCII and contains no JSON punctuation.
	return new TextEncoder().encode(JSON.stringify(state).replace(/[:,]/g, "$& "))
		.length;
}

type FitRefusal = "working_state_too_large" | "working_state_conflict";
type FitResult = { state: DocWorkingState } | { error: FitRefusal };
type WorkingStateResolver = {
	revision: (source: DocSourceRef) => Promise<DocVerifiedRef | null>;
	decision: (decision: DocPendingDecision) => Promise<boolean>;
};

export async function fitDocWorkingState(
	input: DocWorkingState,
	selection: DocSourceRef | undefined,
	resolve: WorkingStateResolver,
): Promise<FitResult> {
	const parsed = workingState.safeParse(input).data;
	if (!parsed) return { error: "working_state_conflict" };
	const { active_entities, hypotheses, verified_refs, pending_decisions } =
		parsed;
	const active = latestRefs(active_entities);
	const first = active.findIndex(
		(entry) => selection && docSourceKey(entry) === docSourceKey(selection),
	);
	if (first > 0) active.unshift(...active.splice(first, 1));

	const verified = latestRefs(verified_refs);
	const revisions = new Map<string, string>();
	const conflicts = new Set<string>();
	for (const pin of verified_refs) {
		const key = `${docSourceKey(pin)}:${pin.last_position}`;
		const marker = JSON.stringify(pin.revision);
		const previous = revisions.get(key);
		if (previous && previous !== marker) conflicts.add(key);
		revisions.set(key, marker);
	}
	for (const key of conflicts) {
		const candidate = verified_refs.find(
			(pin) => `${docSourceKey(pin)}:${pin.last_position}` === key,
		);
		if (!candidate) continue;
		const live = await resolve.revision(candidate);
		if (
			!live ||
			!verified_refs.some(
				(pin) =>
					`${docSourceKey(pin)}:${pin.last_position}` === key &&
					JSON.stringify(pin.revision) === JSON.stringify(live.revision),
			)
		)
			return { error: "working_state_conflict" };
		const index = verified.findIndex(
			(pin) => `${docSourceKey(pin)}:${pin.last_position}` === key,
		);
		if (index >= 0)
			verified[index] = { ...live, last_position: candidate.last_position };
	}

	const decisions = new Map<string, DocPendingDecision>();
	for (const decision of pending_decisions) {
		const choices = new Map<string, string>();
		for (const { key, value } of decision.resolved_choices) {
			const previous = choices.get(key);
			if (previous !== undefined && previous !== value)
				return { error: "working_state_conflict" };
			choices.set(key, value);
		}
		const resolved_choices = [...choices]
			.sort(([x], [y]) => ascii(x, y))
			.map(([key, value]) => ({ key, value }));
		const slots = [...new Set(decision.slot_keys)].sort(ascii);
		if (slots.some((slot) => choices.has(slot)))
			return { error: "working_state_conflict" };
		if (resolved_choices.length > 8 || slots.length > 8)
			return { error: "working_state_too_large" };
		const normalized = {
			...decision,
			resolved_choices,
			slot_keys: slots,
		};
		const key = decisionKey(decision);
		const previous = decisions.get(key);
		if (
			(previous && JSON.stringify(previous) !== JSON.stringify(normalized)) ||
			!(await resolve.decision(normalized))
		)
			return { error: "working_state_conflict" };
		decisions.set(key, normalized);
	}

	if (decisions.size > 8) return { error: "working_state_too_large" };
	const verifiedKeys = new Set(verified.map(docSourceKey));
	let knowledge = 0;
	const state: DocWorkingState = {
		version: 1,
		active_entities: active.slice(0, 8),
		hypotheses: latestRefs(hypotheses)
			.filter((entry) => !verifiedKeys.has(docSourceKey(entry)))
			.slice(0, 8),
		verified_refs: verified
			.filter(({ kind }) => kind !== "knowledge" || ++knowledge <= 6)
			.slice(0, 16),
		pending_decisions: [...decisions.values()].sort((a, b) =>
			ascii(decisionKey(a), decisionKey(b)),
		),
	};
	while (jsonbBytes(state) > 2048) {
		if (state.hypotheses.length) state.hypotheses.pop();
		else if (state.active_entities.length > 1) state.active_entities.pop();
		else if (state.verified_refs.length) state.verified_refs.pop();
		else return { error: "working_state_too_large" };
	}
	return { state };
}

async function liveDecision(
	tx: Transaction<DB>,
	owner: string,
	decision: DocPendingDecision,
) {
	if (decision.kind === "draft") {
		if (decision.resolved_choices.length || decision.slot_keys.length)
			return false;
		return Boolean(
			await tx
				.selectFrom("doc_email_draft")
				.select("id")
				.where("id", "=", decision.key)
				.where("owner_user_id", "=", owner)
				.where("approval_id", "is", null)
				.where(sql<boolean>`case target_kind
					when 'deal' then exists (select from deal where id = target_id)
					else exists (select from party where id = target_id)
				end`)
				.executeTakeFirst(),
		);
	}
	const { rows } = await sql<{
		property_type: string | null;
		financing: string | null;
		space: string | null;
		tone: string | null;
		slot_keys: string[];
	}>`
		select v.property_type, v.financing, v.space, v.tone,
			coalesce(array_agg(distinct replace(p.fills_from, '.', '-')) filter (where p.fills_from is not null), '{}') as slot_keys
		from email_template_variant v left join email_template_part p on p.variant_id = v.id and p.kind = 'fill'
		where v.template_key = ${decision.key}
		group by v.id
	`.execute(tx);
	const axes = Object.entries(variantAxes);
	const variants = rows.filter((row) =>
		decision.resolved_choices.every(({ key, value }) =>
			axes.some(
				([axis, options]) =>
					axis === key &&
					options.some((option) => option === value) &&
					(row[axis as keyof typeof variantAxes] === value ||
						row[axis as keyof typeof variantAxes] === null),
			),
		),
	);
	return variants.some(({ slot_keys }) =>
		decision.slot_keys.every((slot) => slot_keys.includes(slot)),
	);
}

export async function projectDocWorkingState(
	tx: Transaction<DB>,
	owner: string,
	frozen: unknown,
	context: DocObservation[],
): Promise<{
	working_state: DocWorkingState | null;
	stale_refs: string[];
	required_refs: string[];
}> {
	const state = workingState.safeParse(frozen).data;
	const required = context
		.map(docWorkingSource)
		.filter(({ kind }) => workingKind.safeParse(kind).success);
	const pins = state?.verified_refs ?? [];
	const live = await liveWorkingRefs(
		tx,
		owner,
		unionDocObservations(
			required,
			pins,
			state?.active_entities ?? [],
			state?.hypotheses ?? [],
		),
	);
	const stale = new Set<string>();
	const kept = pins.filter((pin) => {
		const key = docSourceKey(pin);
		const source = live.get(key);
		if (!source) return false;
		const current = verifiedPin(source, pin.last_position);
		if (
			current &&
			JSON.stringify(current.revision) === JSON.stringify(pin.revision)
		)
			return true;
		stale.add(key);
		return false;
	});
	const keptKeys = new Set(kept.map(docSourceKey));
	const requiredKeys = [
		...new Set(required.map(docSourceKey).filter((key) => live.has(key))),
	].sort(ascii);
	for (const key of requiredKeys) if (!keptKeys.has(key)) stale.add(key);
	const pending =
		state &&
		(await Promise.all(
			state.pending_decisions.map((entry) => liveDecision(tx, owner, entry)),
		));
	return {
		working_state: state
			? {
					...state,
					active_entities: state.active_entities.filter((entry) =>
						live.has(docSourceKey(entry)),
					),
					hypotheses: state.hypotheses.filter((entry) =>
						live.has(docSourceKey(entry)),
					),
					verified_refs: kept,
					pending_decisions: state.pending_decisions.filter(
						(_, index) => pending?.[index],
					),
				}
			: null,
		stale_refs: [...stale].sort(ascii),
		required_refs: requiredKeys,
	};
}

export async function buildDocWorkingState(
	tx: Transaction<DB>,
	owner: string,
	position: number,
	prior: DocWorkingState | null,
	selection: DocSourceRef | undefined,
	evidence: DocContinuityEvidence,
	createdDraft?: string,
): Promise<FitResult> {
	const active = (source: DocSourceRef) =>
		activeRef.safeParse({
			kind: source.kind,
			id: source.id,
			last_position: position,
		}).data;
	const explicit = selection && active(selection);
	const pinnedActive = evidence.verified.flatMap((source) => {
		const entry = active(source);
		return entry ? [entry] : [];
	});
	const selected = explicit ?? prior?.active_entities[0];
	const refreshed = new Set(evidence.pending_decisions?.map(decisionKey));
	const closed = new Set(evidence.closed_decisions?.map(decisionKey));
	const resolved = new Set(
		[...(explicit ? [explicit] : []), ...evidence.verified].map(docSourceKey),
	);
	const resolvedPositions = new Set(
		prior?.hypotheses
			.filter((entry) => resolved.has(docSourceKey(entry)))
			.map(({ last_position }) => last_position),
	);
	const priorDecisions = (prior?.pending_decisions ?? []).filter(
		(entry) =>
			!refreshed.has(decisionKey(entry)) && !closed.has(decisionKey(entry)),
	);
	const livePrior = await Promise.all(
		priorDecisions.map((entry) => liveDecision(tx, owner, entry)),
	);
	return fitDocWorkingState(
		{
			version: 1,
			active_entities: [
				...(prior?.active_entities ?? []),
				...pinnedActive,
				...(explicit ? [explicit] : []),
			],
			hypotheses: [
				...(prior?.hypotheses ?? []).filter(
					({ last_position }) => !resolvedPositions.has(last_position),
				),
				...(evidence.hypotheses ?? []).flatMap((source) => {
					const entry = hypothesisRef.safeParse({
						...docWorkingSource(source),
						last_position: position,
					}).data;
					return entry ? [entry] : [];
				}),
			],
			verified_refs: [...(prior?.verified_refs ?? []), ...evidence.verified],
			pending_decisions: [
				...priorDecisions.filter((_, index) => livePrior[index]),
				...(evidence.pending_decisions ?? []),
			],
		},
		selected && { kind: selected.kind, id: selected.id },
		{
			revision: async (source) => {
				const live = (await liveWorkingRefs(tx, owner, [source])).get(
					docSourceKey(source),
				);
				return live ? verifiedPin(live, position) : null;
			},
			decision: (decision) =>
				decision.kind === "draft" && decision.key === createdDraft
					? Promise.resolve(
							!decision.resolved_choices.length && !decision.slot_keys.length,
						)
					: liveDecision(tx, owner, decision),
		},
	);
}
