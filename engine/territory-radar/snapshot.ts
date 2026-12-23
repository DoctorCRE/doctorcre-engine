import { sql, type Transaction } from "kysely";
import {
	groundEdition,
	RADAR_COLLECTOR_STALE_HOURS,
	RADAR_CORRIDOR_LIMIT,
	RADAR_CORRIDORS,
	RADAR_EDITION_INPUT_VERSION,
	RADAR_RUMOR_LIMIT,
	RADAR_SEND_FROM,
	RADAR_SNAPSHOT_VERSION,
	RADAR_TOP_PICKS,
	type RadarCard,
	type RadarEdition,
	type RadarEditionInput,
	type RadarItem,
	type RadarPartnerState,
	type RadarSnapshot,
	type RadarSnapshotRead,
	type RadarWeeks,
} from "../../shared/territory-radar.ts";
import type { DB } from "../next-database.d.ts";
import { editionRead, fallbackEdition } from "./edition.ts";
import {
	type MatchInputs,
	radarMatchInputs,
	radarStoryReads,
} from "./match-read.ts";
import {
	hasDevelopmentEvidence,
	radarEvidence,
	radarItemEvidence,
} from "./noise.ts";
import { radarOpenEditionWeek, radarSnapshotWindow } from "./schedule.ts";

type SnapshotItem = Pick<
	RadarItem,
	| "id"
	| "story_key"
	| "detected_at"
	| "stage_changed_at"
	| "title"
	| "summary"
	| "corridor"
	| "category"
	| "stage"
	| "previous_stage"
	| "confidence"
	| "signal_tier"
	| "relevance"
	| "source_name"
	| "source_url"
	| "published_at"
> & { source_id?: string };
type PartnerStates = Readonly<Record<string, RadarPartnerState>>;
type Story = { card: RadarCard; detected_at: string };
type StoredPayload = RadarSnapshot & {
	items?: SnapshotItem[];
	edition?: RadarEdition;
};
type StoredSnapshot = { id: string; payload: StoredPayload };

const confidenceRank = { official: 0, reported: 1, rumor: 2 };
const scoreOrder = (a: SnapshotItem | RadarCard, b: SnapshotItem | RadarCard) =>
	b.relevance - a.relevance || a.signal_tier - b.signal_tier;
const newestFirst = (a: string | null, b: string | null) =>
	Date.parse(b ?? "") - Date.parse(a ?? "") ||
	Number(a === null) - Number(b === null);

function makeStory(
	items: SnapshotItem[],
	states: PartnerStates,
	inWindow: (at: string | null) => boolean,
): Story {
	const [lead] = items.toSorted(
		(a, b) =>
			confidenceRank[a.confidence] - confidenceRank[b.confidence] ||
			scoreOrder(a, b) ||
			a.id.localeCompare(b.id),
	);
	if (!lead) throw new Error("Cannot compose an empty radar story");
	return storyCard(lead, items, states, inWindow);
}

/** One report's card within its story: the report's own source, the story's latest move and corroboration. */
function storyCard(
	lead: SnapshotItem,
	items: SnapshotItem[],
	states: PartnerStates,
	inWindow: (at: string | null) => boolean,
): Story {
	const moved = items
		.filter(({ stage_changed_at }) => inWindow(stage_changed_at))
		.toSorted(
			(a, b) =>
				newestFirst(a.stage_changed_at, b.stage_changed_at) ||
				a.id.localeCompare(b.id),
		)[0];
	return {
		card: {
			item_id: lead.id,
			title: lead.title,
			summary: lead.summary,
			corridor: lead.corridor,
			category: lead.category,
			stage: moved?.stage ?? lead.stage,
			previous_stage: moved?.previous_stage ?? null,
			confidence: lead.confidence,
			signal_tier: lead.signal_tier,
			relevance: lead.relevance,
			source_name: lead.source_name,
			source_url: lead.source_url,
			published_at: lead.published_at,
			corroborations: items.length - 1,
			my_state: states[lead.id] ?? null,
		},
		detected_at: items.reduce(
			(latest, item) =>
				Date.parse(item.detected_at) > Date.parse(latest)
					? item.detected_at
					: latest,
			lead.detected_at,
		),
	};
}

const snapshotOrder = (a: RadarCard, b: RadarCard) =>
	scoreOrder(a, b) ||
	newestFirst(a.published_at, b.published_at) ||
	a.item_id.localeCompare(b.item_id);

type WeekItems = {
	week_of: string;
	items: readonly SnapshotItem[];
	states: PartnerStates;
};

function weekStories({ week_of, items, states }: WeekItems) {
	const window = radarSnapshotWindow(week_of);
	const from = Date.parse(window.from);
	const to = Date.parse(window.to);
	const inWindow = (value: string | null) => {
		const at = Date.parse(value ?? "");
		return at >= from && at < to;
	};
	const groups = new Map<string, SnapshotItem[]>();
	let itemCount = 0;
	let stageChanges = 0;
	for (const item of items) {
		const changed = inWindow(item.stage_changed_at);
		if (
			(!changed && !inWindow(item.detected_at)) ||
			states[item.id] === "dismissed" ||
			item.stage === "withdrawn" ||
			!hasDevelopmentEvidence(item)
		)
			continue;
		let group = groups.get(item.story_key);
		if (!group) {
			group = [];
			groups.set(item.story_key, group);
		}
		group.push(item);
		itemCount++;
		stageChanges += Number(changed);
	}
	const stories = [...groups.values()].map((group) => ({
		...makeStory(group, states, inWindow),
		group,
	}));
	return { window, stories, itemCount, stageChanges, inWindow };
}

/** Each signal of the week the partner has not dismissed, as its own card within its story. */
function storyCards(week: WeekItems) {
	const { stories, inWindow } = weekStories(week);
	return new Map(
		stories.flatMap(({ group }) =>
			group.map(
				(item) =>
					[
						item.id,
						storyCard(item, group, week.states, inWindow).card,
					] as const,
			),
		),
	);
}

export function composeSnapshot({
	latest_run_finished_at,
	...week
}: WeekItems & { latest_run_finished_at: string | null }): RadarSnapshot {
	const { week_of } = week;
	const { window, stories, itemCount, stageChanges } = weekStories(week);
	const to = Date.parse(window.to);
	const ranked = stories
		.filter(({ card }) => card.confidence !== "rumor")
		.map(({ card }) => card)
		.sort(snapshotOrder);
	const corridors = RADAR_CORRIDORS.flatMap((display) => {
		const cards = ranked
			.slice(RADAR_TOP_PICKS)
			.filter(({ corridor }) => corridor === display.corridor);
		cards.sort(
			(a, b) =>
				Number(b.my_state === "pinned") - Number(a.my_state === "pinned"),
		);
		return cards.length
			? [
					{
						...display,
						items: cards.slice(0, RADAR_CORRIDOR_LIMIT),
						more: Math.max(0, cards.length - RADAR_CORRIDOR_LIMIT),
					},
				]
			: [];
	});
	const rumor_watch = stories
		.filter(({ card }) => card.confidence === "rumor")
		.sort(
			(a, b) =>
				newestFirst(a.detected_at, b.detected_at) ||
				a.card.item_id.localeCompare(b.card.item_id),
		)
		.slice(0, RADAR_RUMOR_LIMIT)
		.map(({ card }) => card);
	const lastRun = Date.parse(latest_run_finished_at ?? "");
	return {
		schema_version: RADAR_SNAPSHOT_VERSION,
		week_of,
		window,
		collector: {
			last_run_finished_at: latest_run_finished_at,
			missing: !(
				lastRun >= to - RADAR_COLLECTOR_STALE_HOURS * 3_600_000 && lastRun <= to
			),
		},
		top: ranked.slice(0, RADAR_TOP_PICKS),
		corridors,
		rumor_watch,
		counts: {
			stories: stories.length,
			items: itemCount,
			stage_changes: stageChanges,
		},
	};
}

export async function storedSnapshot(tx: Transaction<DB>, weekOf?: string) {
	const {
		rows: [row],
	} = await sql<StoredSnapshot>`
		select id, payload from territory_radar_snapshot
		where ${weekOf ? sql`week_of = ${weekOf}::date` : sql`true`}
		order by week_of desc limit 1`.execute(tx);
	const items = row?.payload.items;
	if (row && items?.length) {
		const { rows } = await sql<{ id: string; source_id: string }>`
			select i.id, i.source_id from territory_radar_item i where i.id = any(${items.map((item) => item.id)}::uuid[]) and ${radarEvidence}
		`.execute(tx);
		const sources = new Map(rows.map((item) => [item.id, item.source_id]));
		row.payload.items = items.flatMap((item) => {
			const source_id = sources.get(item.id);
			return source_id &&
				item.stage !== "withdrawn" &&
				hasDevelopmentEvidence({ ...item, source_id })
				? [{ ...item, source_id }]
				: [];
		});
	}
	return row;
}

export async function storeSnapshot(
	tx: Transaction<DB>,
	weekOf: string,
	at: Date,
) {
	return (
		(await storedSnapshot(tx, weekOf)) ??
		insertSnapshot(tx, weekOf, at, await snapshotCandidates(tx, weekOf))
	);
}

type SnapshotCandidates = {
	latest_run: { id: string; finished_at: string } | null;
	items: SnapshotItem[];
};

async function snapshotCandidates(
	tx: Transaction<DB>,
	weekOf: string,
): Promise<SnapshotCandidates> {
	const { from, to } = radarSnapshotWindow(weekOf);
	const {
		rows: [candidates],
	} = await sql<SnapshotCandidates>`
		select
			(select to_jsonb(run) from (
				select id, finished_at from territory_radar_run where finished_at <= ${to}::timestamptz
				order by finished_at desc, id desc limit 1
			) run) as latest_run,
			(select coalesce(jsonb_agg(item order by item.id), '[]'::jsonb) from (
				select id, source_id, story_key, corridor, category, stage, previous_stage, stage_changed_at,
					confidence, signal_tier, relevance, title, summary, source_name, source_url,
					published_at, detected_at
				from territory_radar_item i
				where ${radarEvidence} and ((detected_at >= ${from}::timestamptz and detected_at < ${to}::timestamptz)
					or (stage_changed_at >= ${from}::timestamptz and stage_changed_at < ${to}::timestamptz))
			) item) as items`.execute(tx);
	if (!candidates)
		throw new Error("Territory Radar snapshot candidates unavailable");
	const { items, latest_run } = candidates;
	for (const item of items) {
		item.detected_at = radarTimestamp(item.detected_at);
		item.stage_changed_at =
			item.stage_changed_at && radarTimestamp(item.stage_changed_at);
		item.published_at = item.published_at && radarTimestamp(item.published_at);
	}
	return { items, latest_run };
}

async function insertSnapshot(
	tx: Transaction<DB>,
	weekOf: string,
	at: Date,
	{ items, latest_run }: SnapshotCandidates,
) {
	const snapshot = composeSnapshot({
		week_of: weekOf,
		items,
		states: {},
		latest_run_finished_at: latest_run
			? radarTimestamp(latest_run.finished_at)
			: null,
	});
	// Keep the week's full candidate set so personalisation can refill a dismissed card.
	const payload = JSON.stringify({
		...snapshot,
		items: items.map(({ source_id: _source, ...item }) => item),
	});
	const {
		rows: [inserted],
	} = await sql<StoredSnapshot>`
		insert into territory_radar_snapshot (week_of, composed_at, latest_run_id, payload, item_count)
		values (${weekOf}::date, ${at}, ${latest_run?.id ?? null}, ${payload}::jsonb, ${snapshot.counts.items})
		on conflict (week_of) do nothing returning id, payload`.execute(tx);
	if (inserted) inserted.payload.items = items;
	return inserted ?? (await storedSnapshot(tx, weekOf));
}

export function radarTimestamp(value: string) {
	return value.replace(" ", "T").replace(/\+00(?::00)?$/, "Z");
}

export async function personalSnapshot(
	tx: Transaction<DB>,
	{ items, edition, ...snapshot }: StoredPayload,
	userId: string,
): Promise<RadarSnapshotRead> {
	const ids =
		items?.map(({ id }) => id) ??
		[
			...snapshot.top,
			...snapshot.corridors.flatMap((corridor) => corridor.items),
			...snapshot.rumor_watch,
		].map(({ item_id }) => item_id);
	const {
		rows: [current],
	} = await sql<
		MatchInputs & {
			states: { item_id: string; state: RadarPartnerState }[];
		}
	>`
		with related as (
			select i.* from territory_radar_item i where i.story_key in (
				select story_key from territory_radar_item where id = any(${ids}::uuid[])
			)
		), radar_scope as (
			select * from related i where ${radarEvidence}
		), story_state as (
			select distinct on (i.story_key) i.story_key, s.state
			from related i join territory_radar_partner_state s on s.item_id = i.id
			where s.user_id = ${userId}::uuid
			order by i.story_key, s.updated_at desc, s.item_id
		)
		select (select coalesce(jsonb_agg(jsonb_build_object('item_id', i.id, 'state', s.state)), '[]')
			from radar_scope i join story_state s using (story_key)) as states, ${radarMatchInputs}`.execute(
		tx,
	);
	const states: PartnerStates = Object.fromEntries(
		(current?.states ?? []).map(({ item_id, state }) => [item_id, state]),
	);
	const live = current ? radarStoryReads(current) : new Map();
	const keys = new Map(
		current?.signals.map(({ id, story_key }) => [id, story_key]),
	);
	const week = items && {
		week_of: snapshot.week_of,
		items: items
			.filter((item) => keys.has(item.id))
			.map((item) => ({
				...item,
				story_key: keys.get(item.id) ?? item.story_key,
			})),
		states,
	};
	const selected = week
		? composeSnapshot({
				...week,
				latest_run_finished_at: snapshot.collector.last_run_finished_at,
			})
		: snapshot;
	const shown = (card: RadarCard) => ({
		...card,
		my_state: states[card.item_id] ?? null,
		live_matches: live.get(card.item_id)?.live_matches,
		source_item_ids: live.get(card.item_id)?.source_item_ids,
	});
	const cards = (entries: RadarCard[]) =>
		entries
			.filter(
				({ item_id }) => live.has(item_id) && states[item_id] !== "dismissed",
			)
			.map(shown);
	const cited = week
		? storyCards(week)
		: new Map(
				[
					...snapshot.top,
					...snapshot.corridors.flatMap((corridor) => corridor.items),
					...snapshot.rumor_watch,
				].map((card) => [card.item_id, card]),
			);
	return {
		...selected,
		edition: editionRead(edition ?? fallbackEdition(selected), (id) => {
			const card = cited.get(id);
			return card && live.has(id) ? shown(card) : undefined;
		}),
		top: cards(selected.top),
		rumor_watch: cards(selected.rumor_watch),
		corridors: selected.corridors.map((corridor) => ({
			...corridor,
			items: cards(corridor.items),
		})),
	};
}

/** The signals an editor may cite: the open week's candidates before Monday stores them, else the latest stored week. */
export async function editionInput(
	tx: Transaction<DB>,
	at: Date,
): Promise<RadarEditionInput | null> {
	const open = radarOpenEditionWeek({ at });
	const stored = await storedSnapshot(tx, open ?? undefined);
	const week_of = stored?.payload.week_of ?? open;
	if (!week_of) return null;
	const items =
		stored?.payload.items ?? (await snapshotCandidates(tx, week_of)).items;
	return {
		schema_version: RADAR_EDITION_INPUT_VERSION,
		week_of,
		items: items.map((item) => ({
			id: item.id,
			story_key: item.story_key,
			corridor: item.corridor,
			category: item.category,
			stage: item.stage,
			previous_stage: item.previous_stage,
			confidence: item.confidence,
			relevance: item.relevance,
			title: item.title,
			summary: item.summary,
			source_name: item.source_name,
			published_at: item.published_at,
		})),
	};
}

/** Stores a grounded edition on its week, storing the open week's snapshot first; posting again replaces it. */
export async function saveEdition(
	tx: Transaction<DB>,
	{ week_of, edition }: { week_of: string; edition: RadarEdition },
	at: Date,
) {
	const row =
		(await storedSnapshot(tx, week_of)) ??
		(radarOpenEditionWeek({ at }) === week_of
			? await storeSnapshot(tx, week_of, at)
			: undefined);
	if (!row) return { error: "edition_closed" } as const;
	const grounded = groundEdition(edition, row.payload.items ?? []);
	if (!grounded) return { error: "ungrounded_edition" } as const;
	await sql`
		update territory_radar_snapshot
		set payload = payload || jsonb_build_object('edition', ${JSON.stringify(grounded.edition)}::jsonb)
		where id = ${row.id}`.execute(tx);
	return { week_of, dropped_item_ids: grounded.dropped };
}

/** Stored weeks newest first, reconciling each week's story count against live evidence, story keys and partner dismissals. */
export async function storedWeeks(
	tx: Transaction<DB>,
	userId: string,
): Promise<RadarWeeks["weeks"]> {
	// One row per Monday; a century bound keeps the list query bounded while returning every stored edition.
	const { rows } = await sql<RadarWeeks["weeks"][number]>`
		with snapshots as (
			select week_of, payload
			from territory_radar_snapshot
			order by week_of desc
			limit 5200
		), story_state as (
			select distinct on (r.story_key) r.story_key, ps.state
			from territory_radar_partner_state ps
			join territory_radar_item r on r.id = ps.item_id
			where ps.user_id = ${userId}::uuid
			order by r.story_key, ps.updated_at desc, ps.item_id
		), live_counts as (
			select s.week_of, count(distinct i.story_key)::int as stories
			from snapshots s
			cross join lateral (
				select ((s.week_of - 7) + ${RADAR_SEND_FROM}::time) at time zone 'America/Chicago' as window_from,
					(s.week_of + ${RADAR_SEND_FROM}::time) at time zone 'America/Chicago' as window_to
			) w
			cross join lateral jsonb_to_recordset(
				case when jsonb_typeof(s.payload->'items') = 'array' then s.payload->'items' else '[]'::jsonb end
			) as entry(
				id uuid,
				stage text,
				confidence text,
				relevance integer,
				title text,
				summary text,
				published_at timestamptz,
				detected_at timestamptz,
				stage_changed_at timestamptz
			)
			join territory_radar_item i on i.id = entry.id and ${radarEvidence}
			cross join lateral (
				select entry.stage, entry.confidence, coalesce(entry.relevance, 1) as relevance, entry.title,
					coalesce(entry.summary, '') as summary, entry.published_at, entry.detected_at, i.source_id
			) e
			left join story_state st on st.story_key = i.story_key
			where ${radarItemEvidence("e")}
				and st.state is distinct from 'dismissed'
				and (
					(entry.detected_at >= w.window_from and entry.detected_at < w.window_to)
					or (entry.stage_changed_at >= w.window_from and entry.stage_changed_at < w.window_to)
				)
			group by s.week_of
		)
		select s.week_of::text,
			case
				when jsonb_typeof(s.payload->'items') = 'array' then coalesce(c.stories, 0)
				else coalesce((s.payload->'counts'->>'stories')::int, 0)
			end as stories
		from snapshots s
		left join live_counts c on c.week_of = s.week_of
		order by s.week_of desc`.execute(tx);
	return rows;
}
