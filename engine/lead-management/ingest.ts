import { sql, type Transaction } from "kysely";
import { z } from "zod";
import {
	emailCheckStatusSchema,
	LEAD_RADAR_BATCH_LIMIT,
	type LeadRadarIngest,
} from "../../shared/lead-management.ts";
import type { DB } from "../next-database.d.ts";
import {
	candidateField,
	candidateIdentity,
	prospectBlock,
	trimmed,
} from "../prospect-eligibility.ts";

export class LeadManagementError extends Error {
	readonly status: 400 | 404 | 409 | 422;
	readonly code: string;

	constructor(status: LeadManagementError["status"], code: string) {
		super(code);
		this.status = status;
		this.code = code;
	}
}

export const LEAD_RADAR_TERRITORY = {
	zip_prefixes: ["323", "324", "325", "363", "364", "365", "366"],
	counties: {
		FL: [
			"Escambia",
			"Santa Rosa",
			"Okaloosa",
			"Walton",
			"Bay",
			"Holmes",
			"Washington",
			"Jackson",
			"Calhoun",
			"Gulf",
			"Franklin",
			"Liberty",
			"Gadsden",
			"Leon",
			"Wakulla",
			"Jefferson",
		],
		AL: [
			"Mobile",
			"Baldwin",
			"Escambia",
			"Covington",
			"Geneva",
			"Houston",
			"Dale",
			"Henry",
			"Coffee",
			"Conecuh",
			"Monroe",
			"Washington",
		],
	},
};

export const leadRadarSourceStatus = sql`
	case when source.last_status = 'ok' and source.items_last_run = 0 and exists (
		select from lead_radar_run prior
		where prior.source_id = source.id and prior.id is distinct from source.last_run_id
			and prior.finished_at <= source.last_ok_at
			and (prior.items_new > 0 or prior.items_updated > 0 or prior.signals_added > 0)
	) then 'returned_nothing' else source.last_status end
`;

export function radarSources(tx: Transaction<DB>, enabledOnly: boolean) {
	return sql<{
		id: string;
		name: string;
		adapter: string;
		enabled: boolean;
		cadence: string;
		last_run_id: string | null;
		last_status: string | null;
		last_ok_at: string | null;
		items_last_run: number;
	}>`
		select source.id, name, adapter, enabled or radar.id is not null as enabled, cadence,
			coalesce(radar.id, last_run_id) as last_run_id,
			case when radar.id is not null then 'ok' else ${leadRadarSourceStatus} end as last_status,
			coalesce(radar.finished_at, last_ok_at) as last_ok_at,
			coalesce(radar.items_received, items_last_run) as items_last_run
		from lead_radar_source source
		left join (
			select id, finished_at, items_received from territory_radar_run
			order by finished_at desc, id desc limit 1
		) radar on source.id = 'territory-radar'
		where ${enabledOnly ? sql`enabled` : sql`true`} order by id limit 100
	`
		.execute(tx)
		.then(({ rows }) => rows);
}

const runColumns = sql`id as run_id, request_sha256, items_new, items_updated, signals_added`;
type Run = {
	run_id: string;
	request_sha256: string;
	items_new: number;
	items_updated: number;
	signals_added: number;
};

function captureRows(batch: LeadRadarIngest) {
	const normalized = new Map<string, LeadRadarIngest["items"][number]>();
	for (const input of batch.items) {
		const source_key = input.source_key.trim();
		const prior = normalized.get(source_key);
		normalized.set(source_key, {
			...(input.match_only && prior && !prior.match_only ? prior : input),
			source_key,
			signals: [...(prior?.signals ?? []), ...input.signals],
		});
	}
	return [...normalized.values()];
}

const inputRows = (rows: ReturnType<typeof captureRows>) => sql`
	jsonb_to_recordset(${JSON.stringify(rows)}::jsonb)
	as i(source_key text, source_row jsonb, name text, qualification text,
		estimated_lease_on date, lease_estimate_source text, match_only boolean, signals jsonb)`;

const sourceAddress = (row: ReturnType<typeof sql.ref>) =>
	sql`lower(${candidateField(row, ["street_address", "practice_address", "property_address", "address"])})`;

function refreshContactFields(primary: string, fallback: string) {
	const current = sql.ref(primary);
	const previous = sql.ref(fallback);
	const contacts = ["website_url", "email", "phone"].map(
		(key) =>
			sql`(${sql.lit(key)}, ${candidateField(current, [key])}, ${candidateField(previous, [key])})`,
	);
	return sql`${current} || coalesce((
		select jsonb_object_agg(key, value) from (
			select key, to_jsonb(saved) as value
			from (values ${sql.join(contacts)}) contact(key, incoming, saved)
			where incoming is null and saved is not null
			union all
			select key, ${previous} -> key
			from unnest(array['email_source', 'email_found_on']) field(key)
			where nullif(${trimmed(sql`${current} ->> key`)}, '') is null
				and nullif(${trimmed(sql`${previous} ->> key`)}, '') is not null
		) retained
	), '{}'::jsonb)`;
}

const candidateMatches = (
	rows: ReturnType<typeof captureRows>,
	sourceId: string,
) => {
	const incoming = sql.ref("i.source_row");
	const stored = sql.ref("c.source_row");
	return sql`
		candidate_keys as materialized (
			select c.id, c.source, ${candidateField(stored, ["npi"])} as npi,
				lower(btrim(c.name)) as name, ${sourceAddress(stored)} as address
			from candidate c
		), npi_matches as (
			select npi, case when count(*) = 1 then any_value(id) end as id
			from candidate_keys where npi is not null group by npi
		), address_matches as (
			select name, address, case when count(*) = 1 then any_value(id) end as id
			from candidate_keys
			where source <> ${sourceId} and address not like '%@%'
			group by name, address
		), matched as (
			select i.*, coalesce(exact.id, npi.id, address.id) as existing_id,
				case when exact.id is not null then true
					when coalesce(npi.id, address.id) is not null then false end as same_source
			from ${inputRows(rows)}
			left join candidate exact on exact.source = ${sourceId} and exact.source_key = i.source_key
			left join npi_matches npi on npi.npi = ${candidateField(incoming, ["npi"])}
			left join address_matches address on address.name = lower(btrim(i.name))
				and address.address = ${sourceAddress(incoming)}
		)`;
};

export async function ingestLeadRadar(
	tx: Transaction<DB>,
	batch: LeadRadarIngest,
	requestHash: string,
) {
	if (Date.parse(batch.finished_at) < Date.parse(batch.started_at))
		throw new LeadManagementError(400, "invalid_batch");
	await sql`select pg_advisory_xact_lock(hashtextextended(${`lead radar ${batch.run_key}`}, 0))`.execute(
		tx,
	);
	const rows = captureRows(batch);
	const prior = (
		await sql<Run>`
		select ${runColumns} from lead_radar_run where run_key = ${batch.run_key} limit 1
	`.execute(tx)
	).rows[0];
	if (prior) {
		const { request_sha256, ...receipt } = prior;
		if (request_sha256 !== requestHash)
			throw new LeadManagementError(409, "run_conflict");
		if (batch.status === "failed")
			return { ...receipt, items_unmatched: 0, replayed: true };
		const {
			rows: [unmatched],
		} = await sql<{ items_unmatched: number }>`
			with ${candidateMatches(rows, batch.source_id)}
			select count(*)::int as items_unmatched from matched
			where match_only and existing_id is null
		`.execute(tx);
		return {
			...receipt,
			items_unmatched: unmatched?.items_unmatched ?? 0,
			replayed: true,
		};
	}

	const source =
		await sql`select id from lead_radar_source where id = ${batch.source_id} and enabled limit 1`.execute(
			tx,
		);
	if (!source.rows.length) throw new LeadManagementError(422, "unknown_source");
	await sql`select pg_advisory_xact_lock(hashtextextended(${`lead radar source ${batch.source_id}`}, 0))`.execute(
		tx,
	);
	const counts = rows.length
		? (
				await sql<
					Omit<Run, "run_id" | "request_sha256"> & { items_unmatched: number }
				>`
		with ${candidateMatches(rows, batch.source_id)}, facts as (
			select i.*, ${prospectBlock({
				party: sql`null`,
				...candidateIdentity(sql.ref("i.source_row")),
			})} as reason
			from matched i
		), inserted as (
			insert into candidate (source, source_key, source_row, name, qualification,
				estimated_lease_on, lease_estimate_source, status, reason)
			select ${batch.source_id}, source_key, source_row, name, qualification,
				estimated_lease_on, lease_estimate_source, case when reason is null then 'unreviewed' else 'suppressed' end, reason
			from facts where existing_id is null and match_only is not true order by source_key
			on conflict (source, source_key) do nothing
			returning id, source_key
		), updated as (
			update candidate c set
				source_row = case when f.same_source then ${refreshContactFields("f.source_row", "c.source_row")}
					else ${refreshContactFields("c.source_row", "f.source_row")} end,
				name = case when f.same_source then f.name else c.name end,
				qualification = case when f.same_source then f.qualification else c.qualification end,
				estimated_lease_on = coalesce(f.estimated_lease_on, c.estimated_lease_on),
				lease_estimate_source = coalesce(f.lease_estimate_source, c.lease_estimate_source),
				status = case when f.reason is null then 'unreviewed' else 'suppressed' end,
				reason = f.reason
			from (
				select distinct on (existing_id) * from facts
				where existing_id is not null and not match_only
				order by existing_id, (reason = 'do_not_contact') desc nulls last, same_source desc, source_key
			) f where c.id = f.existing_id and c.status = 'unreviewed'
			returning c.id
		), signalled as (
			insert into candidate_signal (candidate_id, source_id, signal_kind, signal_date, summary, source_url, payload)
			select coalesce(f.existing_id, n.id), ${batch.source_id}, s.signal_kind, s.signal_date, s.summary, s.source_url, s.payload
			from facts f left join inserted n on n.source_key = f.source_key
			cross join lateral jsonb_to_recordset(f.signals)
				as s(signal_kind text, signal_date date, summary text, source_url text, payload jsonb)
			where coalesce(f.existing_id, n.id) is not null
			on conflict do nothing
			returning 1
		), captured as (
			insert into candidate_signal (candidate_id, source_id, signal_kind, signal_date, summary, payload)
			select f.existing_id, ${batch.source_id}, 'source_capture:' || md5(jsonb_build_array(f.source_key, ${batch.run_key}::uuid)::text),
				${batch.finished_at}::timestamptz::date, 'Matched source capture',
				jsonb_build_object('source_key', f.source_key, 'source_row', f.source_row)
			from facts f where not f.same_source
			on conflict do nothing
		)
		select (select count(*)::int from inserted) as items_new,
			(select count(*)::int from updated) as items_updated,
			(select count(*)::int from signalled) as signals_added,
			(select count(*)::int from facts where match_only and existing_id is null) as items_unmatched
	`.execute(tx)
			).rows[0]
		: undefined;
	const receipt = (
		await sql<Run>`
		insert into lead_radar_run (run_key, source_id, request_sha256, started_at, finished_at,
			items_new, items_updated, signals_added)
		values (${batch.run_key}, ${batch.source_id}, ${requestHash}, ${batch.started_at}, ${batch.finished_at},
			${counts?.items_new ?? 0}, ${counts?.items_updated ?? 0}, ${counts?.signals_added ?? 0})
		on conflict (run_key) do nothing
		returning ${runColumns}
	`.execute(tx)
	).rows[0];
	if (!receipt) throw new Error("Lead radar run insert returned no row");
	const { request_sha256: _hash, ...result } = receipt;
	await sql`update lead_radar_source source set last_run_id = ${receipt.run_id},
		last_status = ${batch.status ?? "ok"},
		last_ok_at = ${batch.status === "failed" ? sql`last_ok_at` : sql`${batch.finished_at}::timestamptz`},
		items_last_run = ${rows.length}
		where id = ${batch.source_id} and coalesce(
			(select finished_at from lead_radar_run where id = source.last_run_id),
			last_ok_at, '-infinity'::timestamptz
		) <= ${batch.finished_at}`.execute(tx);
	return {
		...result,
		items_unmatched: counts?.items_unmatched ?? 0,
		replayed: false,
	};
}

const emailCheck = z
	.strictObject({
		email: z
			.string()
			.trim()
			.toLowerCase()
			.min(1)
			.max(320)
			.refine((value) => !/[\s\0]/.test(value)),
		status: emailCheckStatusSchema,
		provider: z.string().trim().min(1),
		checked_at: z.iso.datetime({ offset: true }),
		mx_host: z.string().nullable().optional(),
		reason: z.string().nullable().optional(),
	})
	.refine(
		({ email, status }) =>
			status === "invalid" || z.email().safeParse(email).success,
	);
export const emailChecksSchema = z.strictObject({
	checks: z.array(emailCheck).max(LEAD_RADAR_BATCH_LIMIT),
});
