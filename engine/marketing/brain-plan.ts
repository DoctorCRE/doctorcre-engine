import { sql, type Transaction } from "kysely";
import type { MarketingPlan } from "../../shared/marketing-plan-wire.ts";
import type { RadarStage } from "../../shared/territory-radar-wire.ts";
import type { DB } from "../next-database.d.ts";
import { radarEvidence } from "../territory-radar/noise.ts";
import { postTextLinks, scanPostIdentifierGroups } from "./identifier-scan.ts";

const audiences = {
	renewal: {
		label: "Practice owners approaching a lease renewal",
		format: "post",
		offer: "lease_timeline_audit",
	},
	ownership: {
		label: "Practice owners weighing ownership",
		format: "speaking_outreach",
		offer: "own_vs_lease_model",
	},
	development: {
		label: "Practice owners following local development",
		format: "reader_brief",
		offer: null,
	},
} as const;

type Audience = keyof typeof audiences;
type Evidence = {
	key: string;
	title: string;
	claim: string;
	url: string;
	audience: Audience;
};
type BrainEvidence = Evidence & { version: number };
type Offer = { label: string; copy: string };
type Draft = MarketingPlan["drafts"][number];

function sourceUrl(value: string) {
	const url = URL.parse(value);
	if (
		!url ||
		!["https:", "http:"].includes(url.protocol) ||
		url.username ||
		url.password
	)
		return;
	url.hash = "";
	for (const key of [...url.searchParams.keys()]) {
		if (/^(utm_.+|fbclid|gclid)$/i.test(key)) url.searchParams.delete(key);
	}
	url.searchParams.sort();
	return url.href;
}

function normalized(value: string) {
	return value
		.normalize("NFKC")
		.toLowerCase()
		.replace(/[^\p{L}\p{N}]+/gu, " ")
		.trim();
}

export async function readBrainEvidence(
	db: Transaction<DB>,
	week: string,
	items?: string[],
) {
	// Only evidence that can appear in the plan needs a second live-revision lookup.
	const { rows } = await sql<
		BrainEvidence & { kind: "evidence" | "story" | "voice" }
	>`
		with revisions as (
			select r.item_id, r.version, r.title, r.notes,
				array(select t.topic from knowledge_revision_topic t
					where (t.item_id, t.version) = (r.item_id, r.version)) as topics
			from knowledge_item i
			cross join lateral live_knowledge_revision(i.id) r
			where i.private_to_user_id is null
				and ${items ? sql`i.id = any(${items}::uuid[])` : sql`true`}
				and exists (select from knowledge_revision_topic t where t.item_id = i.id
					and t.topic in ('case_study', 'marketing_voice', 'marketing_claims',
						'client_education', 'lease_terms', 'site_selection', 'purchase_and_ground_up'))
				and r.last_checked_on + case when i.kind = 'lender_term'
					or r.measure in ('asking_rent', 'vacant_area') then 90 else 365 end
					> greatest(knowledge_business_day(), ${week}::date + 6)
		), candidates as materialized (
			select r.item_id as key, r.version, r.title, r.notes as claim, source.url,
				case when 'lease_terms' = any(r.topics) then 'renewal'
					when 'purchase_and_ground_up' = any(r.topics) then 'ownership' else 'development' end as audience,
				case when 'case_study' = any(r.topics) then 'story'
					when 'marketing_voice' = any(r.topics) then 'voice' else 'evidence' end as kind
			from revisions r
			left join lateral (
				select min(s.locator) as url
				from knowledge_source s
				where (s.item_id, s.version) = (r.item_id, r.version)
				having bool_and(s.locator is not null and s.locator ~ '^https?://')
			) source on true
			where 'case_study' = any(r.topics) or (
				not exists (select from knowledge_scope s
					where (s.item_id, s.version) = (r.item_id, r.version)
						and (s.deal_id is not null or s.client_party_id is not null))
				and ('marketing_voice' = any(r.topics) or (source.url is not null and r.notes is not null
					and r.topics && array['marketing_claims', 'client_education', 'lease_terms', 'site_selection', 'purchase_and_ground_up']))
			)
		)
		select c.* from candidates c
		where exists (select from live_knowledge_revision(c.key, greatest(knowledge_business_day(), ${week}::date + 6)) later
			where later.version = c.version)
		order by c.title, c.key
	`.execute(db);
	return {
		evidence: rows.filter(({ kind }) => kind === "evidence"),
		companyVoice: rows.some(({ kind }) => kind === "voice"),
		deferred: rows.filter(({ kind }) => kind === "story").length,
	};
}

export function resolvePlanSources(
	evidence: BrainEvidence[],
	sources: Draft["sources"],
) {
	const keys = new Map(
		evidence
			.toReversed()
			.map((item) => [JSON.stringify([item.title, sourceUrl(item.url)]), item]),
	);
	const items = new Set<BrainEvidence>();
	for (const { title, url } of sources) {
		const item = keys.get(JSON.stringify([title, url]));
		if (!item) return;
		items.add(item);
	}
	return [...items];
}

const medicalUse =
	/\b(?:medical|clinics?|hospitals?|surg(?:ery|ical)|outpatient|inpatient|ambulatory|urgent care|dental|dentistry|dialysis|physicians?|health ?care|behavioral health|emergency department|catheterization)\b/i;
const routineNotice =
	/\b(?:dumpsters?|solid[- ]waste|liquor|alcohol(?:ic beverages?)?|noise permits?|sign permits?)\b/i;
const stageClaim: Record<
	Exclude<RadarStage, "rumored" | "withdrawn">,
	string
> = {
	announced: "The project has been announced.",
	pre_application: "The project is in early review.",
	filed: "An application has been filed.",
	hearing_scheduled: "A hearing has been scheduled.",
	approved: "The project has been approved.",
	permitted: "A permit has been issued.",
	under_construction: "The project is under construction.",
	land_sold: "The property has been sold.",
};

function radarPublicPage(value: string, externalId: string) {
	const url = URL.parse(value);
	const tenant = url?.hostname.match(/^([\w-]+)\.api\.civicclerk\.com$/)?.[1];
	if (!tenant) return value;
	const event = /^(\d+):\d+(?:#|$)/.exec(externalId)?.[1];
	return event
		? `https://${tenant}.portal.civicclerk.com/event/${event}/overview`
		: undefined;
}

async function readRadarEvidence(
	db: Transaction<DB>,
	owner: string,
	week: string,
): Promise<Evidence[]> {
	const { rows } = await sql<
		Pick<Evidence, "key" | "title" | "url"> & {
			external_id: string;
			stage: keyof typeof stageClaim;
		}
	>`
		select key, title, url, stage, external_id from (
			select distinct on (i.story_key) i.story_key as key, i.title,
				i.source_url as url, i.stage, i.external_id, i.relevance, i.updated_at
			from territory_radar_item i
			left join territory_radar_partner_state s on s.item_id = i.id and s.user_id = ${owner}::uuid
			where s.state is distinct from 'dismissed'
				and i.category = 'medical' and i.confidence = 'official'
				and i.stage <> 'rumored' and ${radarEvidence}
				and i.detected_at <= least(now(), (${week}::date + 7)::timestamp at time zone 'America/Chicago')
				and i.detected_at > least(now(), (${week}::date + 7)::timestamp at time zone 'America/Chicago') - interval '14 days'
			order by i.story_key, i.updated_at desc, i.relevance desc, i.id
		) ranked
		order by relevance desc, updated_at desc, key
		limit 200
	`.execute(db);
	return rows.flatMap(({ key, title, url, stage, external_id }) => {
		if (!medicalUse.test(title) || routineNotice.test(title)) return [];
		const page = radarPublicPage(url, external_id);
		return page
			? [
					{
						key,
						title,
						claim: stageClaim[stage],
						url: page,
						audience: "development",
					},
				]
			: [];
	});
}

async function readPlanContext(
	db: Transaction<DB>,
	owner: string,
	week: string,
	company: boolean,
) {
	const offerSlugs = Object.values(audiences).flatMap(({ offer }) =>
		offer ? [offer] : [],
	);
	const {
		rows: [history],
	} = await sql<{
		rotation: {
			rule_id: number;
			locked: {
				social_account_id?: string;
				format?: string;
				hook?: string;
				item_id?: string;
				spike_key?: string;
			}[];
		}[];
		accounts: string[];
		offers: { slug: string; label: string; ask: string }[];
		recent: {
			angle: string | null;
			hook: string | null;
			body: string | null;
			links: string[];
			keys: string[];
		}[];
	}>`
		select marketing_week(${owner}::uuid, ${week}::date) -> 'rotation' -> 'locks' as rotation,
			array(
				select a.id from social_account a join party p on p.id = a.owner_party_id
				join platform_format f on f.platform = a.platform and f.format = 'text'
				where ${company ? sql`p.kind = 'company'` : sql`a.owner_party_id = ${owner}::uuid`}
				order by case a.platform when 'linkedin' then 0 when 'facebook' then 1 else 2 end, a.id
			) as accounts,
			coalesce((
				select jsonb_agg(post) from (
					select i.angle, i.hook,
						(select t.body from post_text t where t.post_id = p.id order by version desc limit 1) as body,
						array(select l.destination from tracked_link l where l.post_id = p.id) as links,
						array(select coalesce(s.item_id::text, s.spike_key) from idea_source s where s.idea_id = i.id) as keys
					from post p left join idea i on i.id = p.idea_id
					where p.status not in ('cancelled', 'failed')
						and p.scheduled_at >= (${week}::date - 28)::timestamp at time zone 'America/Chicago'
						and p.scheduled_at < (${week}::date + 7)::timestamp at time zone 'America/Chicago'
				) post
			), '[]') as recent,
			coalesce((
				select jsonb_agg(offer) from (
					select slug, label, ask from inquiry_offer
					where active and slug = any(${offerSlugs}::text[])
				) offer
			), '[]') as offers
	`.execute(db);
	const locked = (rule: number) =>
		history?.rotation.find(({ rule_id }) => rule_id === rule)?.locked ?? [];
	const recent = history?.recent ?? [];
	const topics = new Set(
		recent.flatMap(({ angle, hook }) =>
			[angle, hook].flatMap((text) => (text ? [normalized(text)] : [])),
		),
	);
	const links = new Set(
		recent.flatMap(({ body, links }) =>
			[...links, ...postTextLinks(body ?? "")].map(sourceUrl),
		),
	);
	const keys = new Set([
		...recent.flatMap(({ keys }) => keys),
		...locked(6).map(({ item_id, spike_key }) => item_id ?? spike_key),
	]);
	const full = new Set(
		locked(2)
			.filter(({ format }) => format === "text")
			.map(({ social_account_id }) => social_account_id),
	);
	return {
		topics,
		links,
		keys,
		accounts: (history?.accounts ?? []).filter((account) => !full.has(account)),
		hookLocks: locked(5),
		offers: history?.offers ?? [],
	};
}

function draftsByAudience(
	evidence: Evidence[],
	history: Awaited<ReturnType<typeof readPlanContext>>,
) {
	const clusters = new Map<Audience, Evidence[]>();
	const seen = new Set<string>();
	for (const candidate of evidence) {
		const url = sourceUrl(candidate.url);
		if (
			!url ||
			seen.has(url) ||
			history.links.has(url) ||
			history.keys.has(candidate.key) ||
			history.topics.has(normalized(candidate.title))
		)
			continue;
		seen.add(url);
		const cluster = clusters.get(candidate.audience) ?? [];
		cluster.push({ ...candidate, url });
		clusters.set(candidate.audience, cluster);
	}
	return clusters;
}

function makeDraft(
	audience: Audience,
	lead: Evidence,
	evidence: Evidence[],
	voice: Draft["voice"],
	offer: Offer | undefined,
	account: string | undefined,
): Draft {
	const choice = audiences[audience];
	const format =
		choice.format === "post" && !account ? "reader_brief" : choice.format;
	const angle = lead.title;
	const claim = lead.claim;
	const sources = evidence.map(({ title, url }) => ({ title, url }));
	const next = offer ?? { label: "", copy: "" };
	const speaker = voice === "Company" ? "We" : "I";
	const paragraphs =
		format === "speaking_outreach"
			? [
					"Would your audience be interested in a short session on this question?",
					angle,
					`${speaker} can walk through the public evidence and how owners can apply it. ${claim}`,
				]
			: [angle, claim];
	const body = [...paragraphs, next.copy].filter(Boolean).join("\n\n");
	return {
		audience: choice.label,
		angle,
		format,
		voice,
		approval_mode: "explicit_required",
		recipient_scope:
			format === "post"
				? "public"
				: format === "speaking_outreach"
					? "event_organizer"
					: "opted_in",
		social_account_id: format === "post" ? (account ?? null) : null,
		claim,
		offer: next,
		body,
		sources,
	};
}

export async function readWeeklyContentPlan(
	db: Transaction<DB>,
	owner: string,
	week: string,
	voice: Draft["voice"],
): Promise<MarketingPlan | undefined> {
	const brain = await readBrainEvidence(db, week);
	if (voice === "Company" && !brain.companyVoice) return;
	const history = await readPlanContext(db, owner, week, voice === "Company");
	const radar = await readRadarEvidence(db, owner, week);
	const clusters = draftsByAudience([...radar, ...brain.evidence], history);
	const drafts: Draft[] = [];
	for (const audience of ["renewal", "ownership", "development"] as const) {
		const evidence = clusters.get(audience) ?? [];
		const lead = evidence[0];
		if (!lead) continue;
		const offer = history.offers.find(
			({ slug }) => slug === audiences[audience].offer,
		);
		const account = history.accounts.find(
			(id) =>
				!history.hookLocks.some(
					({ social_account_id, hook }) =>
						id === social_account_id &&
						hook &&
						normalized(hook) === normalized(lead.title),
				),
		);
		drafts.push(
			makeDraft(
				audience,
				lead,
				audience === "development" ? [lead] : evidence,
				voice,
				offer && { label: offer.label, copy: offer.ask },
				account,
			),
		);
	}
	const identifiers = drafts.length
		? await scanPostIdentifierGroups(
				db,
				drafts.map(({ body, sources }) => [
					body,
					...sources.flatMap(({ title, url }) => [title, url]),
				]),
			)
		: [];
	const blocked = new Set(identifiers.map(({ group_id }) => group_id));
	return {
		week_start: week,
		company_voice_available: brain.companyVoice,
		deferred_client_stories: brain.deferred,
		drafts: drafts.filter((_, index) => !blocked.has(index)),
	};
}
